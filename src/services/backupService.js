import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import {isTabSwipeHintKey} from '../utils/tabSwipe';
import RNFS from 'react-native-fs';
import {zip, unzip} from 'react-native-zip-archive';
import {QuickSQLite} from 'react-native-quick-sqlite';
import {
  deleteAppDataFile,
  downloadAppDataFile,
  ensureDriveScopes,
  listAppDataFiles,
  uploadAppDataFile,
} from './driveService';
import {
  BACKUP_RESTORE_PENDING_KEY,
  POST_LOGIN_REQUIRED_ROUTE_KEY,
} from './startupCoordinator';
import {
  initializeCoreDatabases,
  reinitializeCoreDatabasesAfterRestore,
  resetCoreDatabaseConnections,
} from './dbLifecycleManager';
import {runPostRestoreRepair} from './postRestoreRepairService';
import {getBackupProfileGateState} from '../utils/profileSetupGate';
import {readCachedSessionUser, writeCachedSessionUser} from './sessionService';
import {publishAccountsChanged} from './accountsChangeBus';
import {publishBackupRestored} from './backupRestoreEvents';
import {readSettingsToKeepOnRestore} from './settingsSync';
import {SETTINGS_SYNC_STATE_KEYS} from './settingsSyncKeys';
import {
  ARCHIVE_NAME_PREFIX,
  getBackupCreatedAt,
  getBackupDataScore,
  selectBackupFilesForUser,
  selectBackupsToPrune,
  shouldSkipDuplicateBackup,
} from './backupFiles';

const DB_FILE_BASES = ['accountsDB.db', 'ledgerDB.db', 'accountApp.db', 'chatDB.db'];
const BACKUP_DIR = `${RNFS.CachesDirectoryPath}/backup_tmp`;
export const BACKUP_VERSION_OPTIONS = [1, 2, 3];
export const DEFAULT_BACKUP_VERSION_COUNT = 2;
export const BACKUP_VERSION_COUNT_KEY = 'backup.versionCount';
const DEFAULT_ONLY_ACCOUNT_LIMIT = 4;
const BACKUP_META_KEY = 'backup.meta';
// Auto-backup schedule state (owned by utils/backupQueue). Device-local:
// never written into a backup and never overwritten by a restore.
export const BACKUP_FREQUENCY_KEY = 'backup.frequency';
export const BACKUP_TIMES_PER_PERIOD_KEY = 'backup.timesPerPeriod';
export const BACKUP_DIRTY_AT_KEY = 'backup.dirtyAt';
export const BACKUP_SNAPSHOT_AT_KEY = 'backup.lastSnapshotAt';
export const BACKUP_SNAPSHOT_HASH_KEY = 'backup.lastSnapshotHash';
export const BACKUP_LAST_ATTEMPT_AT_KEY = 'backup.lastAttemptAt';
const AUTO_BACKUP_SCHEDULE_KEYS = [
  BACKUP_FREQUENCY_KEY,
  BACKUP_TIMES_PER_PERIOD_KEY,
  BACKUP_DIRTY_AT_KEY,
  BACKUP_SNAPSHOT_AT_KEY,
  BACKUP_SNAPSHOT_HASH_KEY,
  BACKUP_LAST_ATTEMPT_AT_KEY,
];
const RECEIPTS_DIR_NAME = 'receipts';
const CHAT_DB_NAME = 'chatDB.db';
const CHAT_BACKUP_DIAG = '[CHAT_BACKUP_DIAG]';
export const BACKUP_INCLUDE_RECEIPTS_KEY = 'backup.includeReceipts';
export const BACKUP_INCLUDE_VOICE_KEY = 'backup.includeVoiceNotes';

export const readMediaBackupPreferences = async () => {
  const pairs = await AsyncStorage.multiGet([
    BACKUP_INCLUDE_RECEIPTS_KEY,
    BACKUP_INCLUDE_VOICE_KEY,
  ]);
  return {
    includeReceipts: pairs[0]?.[1] !== 'false',
    includeVoiceNotes: pairs[1]?.[1] !== 'false',
  };
};

const EXCLUDED_ASYNC_KEYS = new Set([
  'firebaseToken',
  'firebaseUid',
  'user',
  'backup.fileId',
  'backup.lastSuccessAt',
  'backup.accountEmail',
  'backup.enabled',
  'home.notificationPermissionPrompt.v1',
  BACKUP_META_KEY,
  ...AUTO_BACKUP_SCHEDULE_KEYS,
  ...SETTINGS_SYNC_STATE_KEYS,
]);

const PROTECTED_ASYNC_KEYS = new Set([
  'firebaseToken',
  'firebaseUid',
  'user',
  'backup.fileId',
  'backup.lastSuccessAt',
  'backup.accountEmail',
  'backup.enabled',
  BACKUP_RESTORE_PENDING_KEY,
  POST_LOGIN_REQUIRED_ROUTE_KEY,
  BACKUP_META_KEY,
  ...AUTO_BACKUP_SCHEDULE_KEYS,
  ...SETTINGS_SYNC_STATE_KEYS,
]);

// Backups are named and found by this uid. The signed-in Firebase session is
// the source of truth; the stored copy is only a fallback before it is ready.
export const getActiveFirebaseUid = async () =>
  String(auth().currentUser?.uid || '').trim() ||
  String((await AsyncStorage.getItem('firebaseUid')) || '').trim();

const assertBackupAccessOrThrow = async () => {
  const gate = await getBackupProfileGateState();
  if (gate.ready) {
    return;
  }
  throw new Error(gate.message || 'Complete profile setup to use backup and restore');
};

const safeUnlink = async path => {
  try {
    const exists = await RNFS.exists(path);
    if (exists) {
      await RNFS.unlink(path);
    }
  } catch (error) {
    // Ignore cleanup errors
  }
};

const ensureDir = async path => {
  const exists = await RNFS.exists(path);
  if (!exists) {
    await RNFS.mkdir(path);
  }
};

const safeJsonParse = (raw, fallback = {}) => {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
};

const getDbPath = dbName => `${RNFS.DocumentDirectoryPath}/${dbName}`;

const getVersionedArchiveName = firebaseUid =>
  `${ARCHIVE_NAME_PREFIX}${firebaseUid || 'unknown'}_${Date.now()}.zip`;

const getLegacyArchiveName = firebaseUid =>
  `${ARCHIVE_NAME_PREFIX}${firebaseUid || 'unknown'}.zip`;

const normalizeBackupVersionCount = value => {
  const numeric = Number(value);
  if (BACKUP_VERSION_OPTIONS.includes(numeric)) {
    return numeric;
  }
  return DEFAULT_BACKUP_VERSION_COUNT;
};

export const getBackupVersionCount = async () => {
  const stored = await AsyncStorage.getItem(BACKUP_VERSION_COUNT_KEY);
  return normalizeBackupVersionCount(stored);
};

export const setBackupVersionCount = async count => {
  const normalized = normalizeBackupVersionCount(count);
  await AsyncStorage.setItem(BACKUP_VERSION_COUNT_KEY, String(normalized));
  const saved = await getBackupVersionCount();
  if (saved !== normalized) {
    throw new Error('backup_version_count_save_failed');
  }
  return saved;
};

const getBackupFilesForUser = async firebaseUid => {
  if (!String(firebaseUid || '').trim()) {
    return [];
  }
  return selectBackupFilesForUser(await listAppDataFiles(), firebaseUid);
};

// Runs on the connection the app already uses for this file. Opening and
// closing another handle by the same name would close the app's own handle
// (quick-sqlite keys connections by name) and leak a connection each time.
const executeOnAppDatabase = (dbName, query) => {
  try {
    return QuickSQLite.execute(dbName, query);
  } catch (error) {
    if (!/not open/i.test(String(error?.message || error))) {
      throw error;
    }
    initializeCoreDatabases();
    return QuickSQLite.execute(dbName, query);
  }
};

const getTableCount = (dbName, tableName) => {
  try {
    const result = executeOnAppDatabase(dbName, `SELECT COUNT(*) as total FROM ${tableName}`);
    return Number(result.rows?._array?.[0]?.total || 0);
  } catch {
    return 0;
  }
};

const collectBackupDataCounts = () => ({
  accounts: getTableCount('accountsDB.db', 'accounts'),
  transactions: getTableCount('accountsDB.db', 'transactions'),
  recurringSchedules: getTableCount('accountsDB.db', 'recurring_schedules'),
  ledgerTransactions: getTableCount('ledgerDB.db', 'ledger_transactions'),
  ledgerContacts: getTableCount('ledgerDB.db', 'contact_names'),
  chatMessages: getTableCount('chatDB.db', 'messages'),
  chatConversations: getTableCount('chatDB.db', 'conversations'),
  localUsers: getTableCount('accountApp.db', 'user_data'),
});

const assertSnapshotSafeForBackup = ({source, counts}) => {
  if (source !== 'auto') {
    return;
  }
  const realActivityCount =
    Number(counts?.transactions || 0) +
    Number(counts?.recurringSchedules || 0) +
    Number(counts?.ledgerTransactions || 0) +
    Number(counts?.ledgerContacts || 0) +
    Number(counts?.chatMessages || 0) +
    Number(counts?.chatConversations || 0);
  const accountCount = Number(counts?.accounts || 0);
  const isEmptyOrDefaultOnly =
    accountCount <= DEFAULT_ONLY_ACCOUNT_LIMIT && realActivityCount === 0;
  if (isEmptyOrDefaultOnly) {
    throw new Error('backup_empty_snapshot_blocked');
  }
};

const getDbPathFromPragma = dbName => {
  try {
    const result = executeOnAppDatabase(dbName, 'PRAGMA database_list');
    const rows = result.rows?._array || [];
    const mainRow = rows.find(row => row.name === 'main');
    if (mainRow?.file) {
      return mainRow.file;
    }
  } catch (error) {
    console.warn(`Backup path lookup failed for ${dbName}:`, error);
  }
  return null;
};

const checkpointDatabase = dbName => {
  try {
    executeOnAppDatabase(dbName, 'PRAGMA wal_checkpoint(TRUNCATE);');
  } catch (error) {
    console.warn(`Backup checkpoint skipped for ${dbName}:`, error);
  }
};

const logFileSize = async label => {
  try {
    const stats = await RNFS.stat(label);
    console.log('Backup file size:', label, stats.size);
  } catch (error) {
    // Ignore stat errors
  }
};

const locateDbPath = async dbName => {
  const pragmaPath = getDbPathFromPragma(dbName);
  if (pragmaPath && (await RNFS.exists(pragmaPath))) {
    return pragmaPath;
  }
  const primary = getDbPath(dbName);
  if (await RNFS.exists(primary)) {
    return primary;
  }
  const fallback = `${RNFS.LibraryDirectoryPath}/${dbName}`;
  if (await RNFS.exists(fallback)) {
    return fallback;
  }
  return primary;
};

const locateRestoreTarget = async dbName => {
  const pragmaPath = getDbPathFromPragma(dbName);
  if (pragmaPath) {
    return pragmaPath;
  }
  return getDbPath(dbName);
};

const countStoredList = raw => {
  const parsed = safeJsonParse(raw || '[]', []);
  return Array.isArray(parsed) ? parsed.length : 0;
};

const collectAsyncStorageSnapshot = async () => {
  const keys = await AsyncStorage.getAllKeys();
  const filtered = keys
    .filter(key => !EXCLUDED_ASYNC_KEYS.has(key) && !isTabSwipeHintKey(key))
    .sort();
  if (filtered.length === 0) {
    return {};
  }
  const entries = await AsyncStorage.multiGet(filtered);
  return entries.reduce((acc, [key, value]) => {
    acc[key] = value;
    return acc;
  }, {});
};

const VOLATILE_FINGERPRINT_ASYNC_KEYS = new Set([
  'home_last_tab',
  'fcmTokenLastSyncAt',
  'startup.cache.meta.v1',
  'restore.repair.v1.doneAt',
  'welcome.sessionCount.v1',
]);

const computeSnapshotFingerprint = async ({
  dataDir,
  firebaseUid,
  dbFiles,
  receiptFiles,
  asyncData,
  includeReceipts,
  includeVoiceNotes,
}) => {
  const parts = [
    `uid:${String(firebaseUid || '').trim()}`,
    `prefs:receipts=${Boolean(includeReceipts)},voice=${Boolean(includeVoiceNotes)}`,
  ];

  const sortedDbs = (dbFiles || [])
    .filter(name => !String(name).endsWith('-shm'))
    .slice()
    .sort();
  for (const dbFile of sortedDbs) {
    const filePath = `${dataDir}/${dbFile}`;
    if (String(dbFile).endsWith('-wal')) {
      const stats = await RNFS.stat(filePath).catch(() => null);
      if (!stats || Number(stats.size || 0) === 0) {
        continue;
      }
      parts.push(`wal:${dbFile}:${await RNFS.hash(filePath, 'sha256')}`);
    } else {
      parts.push(`db:${dbFile}:${await RNFS.hash(filePath, 'sha256')}`);
    }
  }

  const stableAsyncData = Object.keys(asyncData || {})
    .filter(key => !VOLATILE_FINGERPRINT_ASYNC_KEYS.has(key))
    .sort()
    .reduce((acc, key) => {
      acc[key] = asyncData[key];
      return acc;
    }, {});
  const asyncFingerprintPath = `${BACKUP_DIR}/async_fp.json`;
  await RNFS.writeFile(asyncFingerprintPath, JSON.stringify(stableAsyncData), 'utf8');
  try {
    parts.push(`async:${await RNFS.hash(asyncFingerprintPath, 'sha256')}`);
  } finally {
    await safeUnlink(asyncFingerprintPath);
  }

  const sortedMedia = (receiptFiles || []).slice().sort();
  for (const relPath of sortedMedia) {
    parts.push(`media:${relPath}:${await RNFS.hash(`${dataDir}/${relPath}`, 'sha256')}`);
  }

  const fingerprintPath = `${BACKUP_DIR}/fingerprint.txt`;
  await RNFS.writeFile(fingerprintPath, parts.join('\n'), 'utf8');
  try {
    return await RNFS.hash(fingerprintPath, 'sha256');
  } finally {
    await safeUnlink(fingerprintPath);
  }
};


const readManifestFromRestoreDir = async dataDir => {
  const manifestPath = `${dataDir}/manifest.json`;
  if (!(await RNFS.exists(manifestPath))) {
    throw new Error('restore_manifest_missing');
  }
  const rawManifest = await RNFS.readFile(manifestPath, 'utf8');
  const manifest = safeJsonParse(rawManifest, null);
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('restore_manifest_invalid');
  }
  if (Number(manifest.backupVersion || 0) < 1) {
    throw new Error('restore_manifest_version_invalid');
  }
  return manifest;
};

const validateRestoreManifest = async manifest => {
  const activeFirebaseUid = await getActiveFirebaseUid();
  const backupFirebaseUid = String(manifest?.firebaseUid || '').trim();

  if (activeFirebaseUid && backupFirebaseUid && activeFirebaseUid !== backupFirebaseUid) {
    throw new Error('restore_wrong_account_blocked');
  }

  return {
    activeFirebaseUid,
    backupFirebaseUid,
  };
};

const restoreAsyncStorageSnapshot = async payload => {
  const normalizedPayload =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? payload
      : {};

  const preservedPairs = await AsyncStorage.multiGet(
    Array.from(PROTECTED_ASYNC_KEYS),
  );
  const syncedSettingsToKeep = await readSettingsToKeepOnRestore();
  const currentKeys = await AsyncStorage.getAllKeys();
  const removableKeys = currentKeys.filter(key => !PROTECTED_ASYNC_KEYS.has(key) && !isTabSwipeHintKey(key));

  if (removableKeys.length > 0) {
    await AsyncStorage.multiRemove(removableKeys);
  }

  const restoreEntries = Object.entries(normalizedPayload)
    .filter(([key, value]) => !PROTECTED_ASYNC_KEYS.has(key) && !isTabSwipeHintKey(key) && value != null)
    .map(([key, value]) => [key, String(value)]);

  if (restoreEntries.length > 0) {
    await AsyncStorage.multiSet(restoreEntries);
  }

  const preservedEntries = preservedPairs.filter(([, value]) => value != null);
  if (preservedEntries.length > 0) {
    await AsyncStorage.multiSet(preservedEntries);
  }
  if (syncedSettingsToKeep.length > 0) {
    await AsyncStorage.multiSet(syncedSettingsToKeep);
  }
};

const writeSnapshotFiles = async ({
  firebaseUid,
  includeReceipts = true,
  includeVoiceNotes = true,
  source = 'manual',
}) => {
  await safeUnlink(BACKUP_DIR);
  await ensureDir(BACKUP_DIR);

  const dataDir = `${BACKUP_DIR}/data`;
  await ensureDir(dataDir);

  const dbFiles = [];
  logChatDbStats('pre_backup_scan');
  for (const dbName of DB_FILE_BASES) {
    checkpointDatabase(dbName);
    const sourcePath = await locateDbPath(dbName);
    console.log('📦 [BACKUP] Checking DB:', dbName);
    console.log('📦 [BACKUP] Source path:', sourcePath);

    const sourceExists = await RNFS.exists(sourcePath);
    if (dbName === CHAT_DB_NAME) {
      console.log(`${CHAT_BACKUP_DIAG} source_path=${sourcePath}`);
      console.log(`${CHAT_BACKUP_DIAG} source_exists=${sourceExists}`);
    }
    console.log('📦 [BACKUP] File exists?', sourceExists);

    const target = `${dataDir}/${dbName}`;
    if (sourceExists) {
      await RNFS.copyFile(sourcePath, target);
      if (dbName === CHAT_DB_NAME) {
        let copiedSize = -1;
        try {
          const stats = await RNFS.stat(target);
          copiedSize = Number(stats?.size || 0);
        } catch {
          // Ignore stat error for diagnostics.
        }
        console.log(`${CHAT_BACKUP_DIAG} backup_copy_ok=true copied_size=${copiedSize}`);
      }
      dbFiles.push(dbName);
      console.log('✅ [BACKUP] Copied successfully:', dbName);
      await logFileSize(target);
      if (dbName === CHAT_DB_NAME) {
        const targetExists = await RNFS.exists(target);
        let targetSize = -1;
        try {
          const stats = await RNFS.stat(target);
          targetSize = Number(stats?.size || 0);
        } catch {
          // Ignore stat error for diagnostics.
        }
        console.log(`${CHAT_BACKUP_DIAG} copied=true target_exists=${targetExists} size=${targetSize}`);
      }
    } else {
      console.log('❌ [BACKUP] File not found, skipping:', dbName);
      if (dbName === CHAT_DB_NAME) {
        console.log(`${CHAT_BACKUP_DIAG} copied=false reason=source_missing`);
      }
    }
    const walName = `${dbName}-wal`;
    const shmName = `${dbName}-shm`;
    const walSource = `${sourcePath}-wal`;
    const shmSource = `${sourcePath}-shm`;
    if (await RNFS.exists(walSource)) {
      await RNFS.copyFile(walSource, `${dataDir}/${walName}`);
      dbFiles.push(walName);
      await logFileSize(`${dataDir}/${walName}`);
    }
    if (await RNFS.exists(shmSource)) {
      await RNFS.copyFile(shmSource, `${dataDir}/${shmName}`);
      dbFiles.push(shmName);
      await logFileSize(`${dataDir}/${shmName}`);
    }
  }

  const asyncData = await collectAsyncStorageSnapshot();
  await RNFS.writeFile(
    `${dataDir}/asyncStorage.json`,
    JSON.stringify(asyncData),
    'utf8',
  );

  let receiptFiles = [];
  if (includeReceipts) {
    const receiptsSource = `${RNFS.DocumentDirectoryPath}/${RECEIPTS_DIR_NAME}`;
    if (await RNFS.exists(receiptsSource)) {
      const receiptsTarget = `${dataDir}/${RECEIPTS_DIR_NAME}`;
      await ensureDir(receiptsTarget);
      const files = await RNFS.readDir(receiptsSource);
      for (const file of files) {
        if (file.isFile()) {
          const target = `${receiptsTarget}/${file.name}`;
          await RNFS.copyFile(file.path, target);
          receiptFiles.push(file.name);
        }
      }
    }
    const chatMediaImagesSource = `${RNFS.DocumentDirectoryPath}/chat_media/images`;
    if (await RNFS.exists(chatMediaImagesSource)) {
      const chatMediaTarget = `${dataDir}/chat_media/images`;
      await ensureDir(chatMediaTarget);
      const mediaFiles = await RNFS.readDir(chatMediaImagesSource);
      for (const file of mediaFiles) {
        if (file.isFile()) {
          await RNFS.copyFile(file.path, `${chatMediaTarget}/${file.name}`);
          receiptFiles.push(`chat_media/images/${file.name}`);
        }
      }
    }
  }
  if (includeVoiceNotes) {
    const chatMediaVoiceSource = `${RNFS.DocumentDirectoryPath}/chat_media/voice`;
    if (await RNFS.exists(chatMediaVoiceSource)) {
      const chatMediaTarget = `${dataDir}/chat_media/voice`;
      await ensureDir(chatMediaTarget);
      const mediaFiles = await RNFS.readDir(chatMediaVoiceSource);
      for (const file of mediaFiles) {
        if (file.isFile()) {
          await RNFS.copyFile(file.path, `${chatMediaTarget}/${file.name}`);
          receiptFiles.push(`chat_media/voice/${file.name}`);
        }
      }
    }
  }
  console.log(
    `${CHAT_BACKUP_DIAG} media_backup receipts_and_images=${includeReceipts} voice=${includeVoiceNotes} count=${receiptFiles.length}`,
  );

  const dataCounts = {
    ...collectBackupDataCounts(),
    // The Ledger list itself (ledger_contacts; the old AsyncStorage list
    // before that table exists).
    ledgerListContacts:
      getTableCount('ledgerDB.db', 'ledger_contacts') ||
      countStoredList(asyncData.ledgerContacts),
  };
  assertSnapshotSafeForBackup({source, counts: dataCounts});

  const snapshotHash = await computeSnapshotFingerprint({
    dataDir,
    firebaseUid,
    dbFiles,
    receiptFiles,
    asyncData,
    includeReceipts,
    includeVoiceNotes,
  });

  const manifest = {
    backupVersion: 1,
    createdAt: Date.now(),
    firebaseUid: firebaseUid || null,
    dbFiles,
    receiptFiles,
    dataCounts,
    snapshotHash,
    source,
  };

  console.log('📦 [BACKUP] Total files added to backup:', dbFiles.length);
  console.log('📦 [BACKUP] Files list:', dbFiles);
  console.log(`${CHAT_BACKUP_DIAG} manifest_has_chatdb=${dbFiles.includes(CHAT_DB_NAME)}`);

  await RNFS.writeFile(
    `${dataDir}/manifest.json`,
    JSON.stringify(manifest),
    'utf8',
  );

  return {dataDir, manifest};
};

const zipSnapshotDir = async ({dataDir, firebaseUid, manifest}) => {
  const archiveName = getVersionedArchiveName(firebaseUid);
  const archivePath = `${BACKUP_DIR}/${archiveName}`;
  await safeUnlink(archivePath);
  await zip(dataDir, archivePath);
  await logFileSize(archivePath);
  console.log(
    `${CHAT_BACKUP_DIAG} archive_created chatdb_in_manifest=${manifest.dbFiles?.includes(CHAT_DB_NAME)}`,
  );
  return {archivePath, archiveName, manifest};
};

export const createBackupArchive = async ({
  firebaseUid,
  includeReceipts,
  includeVoiceNotes,
  source,
}) => {
  const {dataDir, manifest} = await writeSnapshotFiles({
    firebaseUid,
    includeReceipts,
    includeVoiceNotes,
    source,
  });
  return zipSnapshotDir({dataDir, firebaseUid, manifest});
};

let restoreInProgress = false;

export const performBackup = async ({
  firebaseUid,
  accountEmail,
  includeReceipts,
  includeVoiceNotes,
  onProgress,
  source = 'manual',
}) => {
  await assertBackupAccessOrThrow();
  // Without the uid the archive would be named backup_unknown_* and restore
  // would never find it.
  if (!String(firebaseUid || '').trim()) {
    throw new Error('backup_uid_missing');
  }
  // A snapshot taken mid-restore would mix old and restored data, and its
  // upload would prune real backups.
  if (restoreInProgress) {
    throw new Error('backup_blocked_restore_in_progress');
  }
  // Changes made after this moment are not in this snapshot and stay pending.
  const snapshotStartedAt = Date.now();
  if (__DEV__) {
    console.log('📦 [BACKUP] ===== Starting Backup =====', {source});
  }

  const {dataDir, manifest} = await writeSnapshotFiles({
    firebaseUid,
    includeReceipts,
    includeVoiceNotes,
    source,
  });

  const [lastLocalHash, latestDriveFile] = await Promise.all([
    AsyncStorage.getItem(BACKUP_SNAPSHOT_HASH_KEY),
    findLatestBackupFile(firebaseUid).catch(() => null),
  ]);
  if (
    shouldSkipDuplicateBackup({
      currentHash: manifest.snapshotHash,
      lastLocalHash,
      latestDriveFile,
    })
  ) {
    await safeUnlink(BACKUP_DIR);
    console.log('📦 [BACKUP] Skipped duplicate backup (no changes since last backup)');
    return {
      skipped: true,
      reason: 'no_changes',
      latestBackup: latestDriveFile,
      snapshotHash: manifest.snapshotHash,
    };
  }

  const {archivePath, archiveName} = await zipSnapshotDir({
    dataDir,
    firebaseUid,
    manifest,
  });

  console.log('📦 [BACKUP] Archive created:', archiveName);
  console.log('📦 [BACKUP] Archive path:', archivePath);

  const uploadResult = await uploadAppDataFile({
    filePath: archivePath,
    fileName: archiveName,
    existingFileId: null,
    onProgress,
    appProperties: {
      dataScore: String(getBackupDataScore(manifest.dataCounts)),
      snapshotHash: String(manifest.snapshotHash || ''),
    },
  });

  console.log('✅ [BACKUP] Upload successful! Result:', uploadResult);

  await AsyncStorage.setItem('backup.fileId', uploadResult.id);
  await AsyncStorage.setItem('backup.lastSuccessAt', String(Date.now()));
  if (accountEmail) {
    await AsyncStorage.setItem('backup.accountEmail', accountEmail);
  }
  await AsyncStorage.setItem(BACKUP_META_KEY, JSON.stringify(manifest));
  await AsyncStorage.setItem(BACKUP_SNAPSHOT_AT_KEY, String(snapshotStartedAt));
  if (manifest.snapshotHash) {
    await AsyncStorage.setItem(BACKUP_SNAPSHOT_HASH_KEY, String(manifest.snapshotHash));
  }
  await pruneOldBackups(firebaseUid, uploadResult.id);

  console.log('📦 [BACKUP] ===== Backup Complete =====');
  return {...uploadResult, skipped: false};
};

const pruneOldBackups = async (firebaseUid, latestFileId) => {
  const stale = selectBackupsToPrune({
    files: await getBackupFilesForUser(firebaseUid),
    keepLimit: await getBackupVersionCount(),
    latestFileId,
  });
  for (const file of stale) {
    try {
      await deleteAppDataFile(file.id);
    } catch (error) {
      console.warn('Failed to prune old backup:', file?.name, error);
    }
  }
};

const resolveManualBackupParams = async ({
  accountEmail,
  includeReceipts,
  includeVoiceNotes,
} = {}) => {
  const firebaseUid = await getActiveFirebaseUid();
  const resolvedEmail =
    accountEmail || (await AsyncStorage.getItem('backup.accountEmail'));
  const storedMediaPrefs = await readMediaBackupPreferences();
  const resolvedIncludeReceipts =
    typeof includeReceipts === 'boolean'
      ? includeReceipts
      : storedMediaPrefs.includeReceipts;
  const resolvedIncludeVoiceNotes =
    typeof includeVoiceNotes === 'boolean'
      ? includeVoiceNotes
      : storedMediaPrefs.includeVoiceNotes;
  return {
    firebaseUid,
    accountEmail: resolvedEmail,
    includeReceipts: resolvedIncludeReceipts,
    includeVoiceNotes: resolvedIncludeVoiceNotes,
  };
};

const logChatDbStats = stage => {
  try {
    const tableCheck = executeOnAppDatabase(
      CHAT_DB_NAME,
      "SELECT name FROM sqlite_master WHERE type='table' AND name='messages'",
    );
    const hasMessagesTable = Boolean(tableCheck.rows?._array?.length);
    if (!hasMessagesTable) {
      console.log(`${CHAT_BACKUP_DIAG} ${stage} messages_table=false`);
      return;
    }
    const messageCountResult = executeOnAppDatabase(CHAT_DB_NAME, 'SELECT COUNT(*) as total FROM messages');
    const convCountResult = executeOnAppDatabase(CHAT_DB_NAME, 'SELECT COUNT(*) as total FROM conversations');
    const messageCount = Number(messageCountResult.rows?._array?.[0]?.total || 0);
    const conversationCount = Number(convCountResult.rows?._array?.[0]?.total || 0);
    console.log(
      `${CHAT_BACKUP_DIAG} ${stage} messages=${messageCount} conversations=${conversationCount}`,
    );
  } catch (error) {
    console.log(
      `${CHAT_BACKUP_DIAG} ${stage} stats_error=${error?.message || String(error)}`,
    );
  }
};

export const runManualBackupNow = async ({
  accountEmail,
  includeReceipts,
  includeVoiceNotes,
} = {}) => {
  await assertBackupAccessOrThrow();
  await ensureDriveScopes();
  const payload = await resolveManualBackupParams({
    accountEmail,
    includeReceipts,
    includeVoiceNotes,
  });
  const result = await performBackup({...payload, source: 'manual'});
  return {...payload, ...result};
};

export const getLatestBackupForCurrentUser = async () => {
  await assertBackupAccessOrThrow();
  await ensureDriveScopes();
  const firebaseUid = await getActiveFirebaseUid();
  const latest = await findLatestBackupFile(firebaseUid);
  return {firebaseUid, latest};
};

export const getRecentBackupsForCurrentUser = async () => {
  await assertBackupAccessOrThrow();
  await ensureDriveScopes();
  const firebaseUid = await getActiveFirebaseUid();
  const versionCount = await getBackupVersionCount();
  // Exactly the backups prune keeps, so the one holding the most data can be
  // chosen for restore even when newer, smaller backups exist.
  const files = await getBackupFilesForUser(firebaseUid);
  const pruned = new Set(
    selectBackupsToPrune({files, keepLimit: versionCount}).map(file => file.id),
  );
  const backups = files.filter(file => !pruned.has(file.id));
  return {firebaseUid, backups, versionCount};
};

// What restoring `file` would replace on this phone. Uses Drive's time and the
// stored data score, so nothing is downloaded.
export const getRestoreImpact = async file => {
  const localScore = getBackupDataScore({
    ...collectBackupDataCounts(),
    ledgerListContacts: getTableCount('ledgerDB.db', 'ledger_contacts'),
  });
  const rawScore = file?.appProperties?.dataScore;
  const backupScore = rawScore === undefined || rawScore === null || rawScore === ''
    ? null
    : Number(rawScore);
  const backupAt = getBackupCreatedAt(file);
  const dirtyAt = Number(await AsyncStorage.getItem(BACKUP_DIRTY_AT_KEY)) || 0;
  return {
    localScore,
    backupScore,
    hasMoreData: Number.isFinite(backupScore) && localScore > backupScore,
    changedAfterBackup: backupAt > 0 && dirtyAt > backupAt,
  };
};

export const restoreBackupByIdFlow = async ({fileId}) => {
  await assertBackupAccessOrThrow();
  await ensureDriveScopes();
  await restoreFromBackup({fileId});
  return true;
};

export const findLatestBackupFile = async firebaseUid => {
  console.log('🔍 [BACKUP] ===== Searching for Backup =====');
  console.log('🔍 [BACKUP] firebaseUid:', firebaseUid);
  console.log('🔍 [BACKUP] Expected filename:', getLegacyArchiveName(firebaseUid));
  const normalizedUid = String(firebaseUid || '').trim();
  if (!normalizedUid) {
    console.log('❌ [BACKUP] Missing firebaseUid, skipping restore discovery');
    return null;
  }

  const candidates = await getBackupFilesForUser(normalizedUid);
  console.log('🔍 [BACKUP] Candidate files count:', candidates.length);
  console.log('🔍 [BACKUP] Candidate files:', JSON.stringify(candidates, null, 2));
  if (candidates.length === 0) {
    console.log('❌ [BACKUP] No backup file found for active firebaseUid');
    return null;
  }

  const latest = candidates[0];

  console.log('✅ [BACKUP] Latest backup selected:', JSON.stringify(latest, null, 2));
  console.log('🔍 [BACKUP] ===== Search Complete =====');
  return latest;
};

// Auto and manual backups are refused until the restore has finished.
export const restoreFromBackup = async ({fileId}) => {
  restoreInProgress = true;
  try {
    return await runRestore({fileId});
  } finally {
    restoreInProgress = false;
  }
};

const runRestore = async ({fileId}) => {
  await assertBackupAccessOrThrow();
  console.log('🔄 [RESTORE] ===== Starting Restore =====');
  console.log('🔄 [RESTORE] fileId:', fileId);

  await safeUnlink(BACKUP_DIR);
  await ensureDir(BACKUP_DIR);

  const preRestoreReset = resetCoreDatabaseConnections();
  console.log('🔄 [RESTORE] Pre-restore DB reset:', preRestoreReset);

  const archivePath = `${BACKUP_DIR}/restore.zip`;
  console.log('🔄 [RESTORE] Downloading to:', archivePath);

  try {
    await downloadAppDataFile(fileId, archivePath);
    console.log('✅ [RESTORE] Download successful');
  } catch (error) {
    console.error('❌ [RESTORE] Download failed:', error);
    console.error('❌ [RESTORE] Error details:', error.message);
    throw error;
  }

  const restoreDir = `${BACKUP_DIR}/restore`;
  await safeUnlink(restoreDir);
  await ensureDir(restoreDir);

  console.log('🔄 [RESTORE] Unzipping archive...');
  try {
    await unzip(archivePath, restoreDir);
    console.log('✅ [RESTORE] Unzip successful');
  } catch (error) {
    console.error('❌ [RESTORE] Unzip failed:', error);
    throw error;
  }

  // Debug: List all files in restore directory
  console.log('🔍 [RESTORE] Checking extracted contents...');
  const restoreDirContents = await RNFS.readDir(restoreDir);
  console.log('🔍 [RESTORE] Root files/folders:', restoreDirContents.map(f => f.name));

  // Check if files are in 'data' subfolder or directly in root
  let dataDir = `${restoreDir}/data`;
  const dataDirExists = await RNFS.exists(dataDir);

  if (!dataDirExists) {
    console.log('🔍 [RESTORE] Data folder not found, using root directory');
    dataDir = restoreDir;  // Use root directory instead
  }

  console.log('🔄 [RESTORE] Using directory:', dataDir);
  const finalContents = await RNFS.readDir(dataDir);
  const restoredFileNames = finalContents.map(f => String(f.name || ''));
  const manifest = await readManifestFromRestoreDir(dataDir);
  const manifestCheck = await validateRestoreManifest(manifest);
  console.log('🔄 [RESTORE] Manifest validation:', manifestCheck);
  console.log(`${CHAT_BACKUP_DIAG} restore_zip_has_chatdb=${restoredFileNames.includes(CHAT_DB_NAME)}`);
  console.log('🔍 [RESTORE] Files to restore:', finalContents.map(f => f.name));

  // Resolve all DB file paths before closing connections so path lookup never
  // re-opens handles after close, then close all SQLite handles & WAL mmaps
  // before overwriting or unlinking any .db / -wal / -shm file on disk.
  const restoreTargets = new Map();
  for (const dbName of DB_FILE_BASES) {
    restoreTargets.set(dbName, await locateRestoreTarget(dbName));
  }
  const preCopyReset = resetCoreDatabaseConnections();
  console.log('🔄 [RESTORE] Pre-copy DB close result:', preCopyReset);

  for (const dbName of DB_FILE_BASES) {
    const source = `${dataDir}/${dbName}`;
    const target = restoreTargets.get(dbName) || getDbPath(dbName);
    console.log(`🔄 [RESTORE] Restoring ${dbName} from ${source} to ${target}`);
    const sourceExists = await RNFS.exists(source);
    if (dbName === CHAT_DB_NAME) {
      console.log(`${CHAT_BACKUP_DIAG} restore_source_exists=${sourceExists}`);
      console.log(`${CHAT_BACKUP_DIAG} restore_target_path=${target}`);
    }
    if (sourceExists) {
      await RNFS.copyFile(source, target);
      if (dbName === CHAT_DB_NAME) {
        let restoredSize = -1;
        try {
          const stats = await RNFS.stat(target);
          restoredSize = Number(stats?.size || 0);
        } catch {
          // Ignore stat error for diagnostics.
        }
        console.log(`${CHAT_BACKUP_DIAG} restore_copy_ok=true restored_size=${restoredSize}`);
      }
      console.log(`✅ [RESTORE] ${dbName} restored successfully`);
    } else {
      console.log(`⚠️ [RESTORE] ${dbName} not found in backup`);
      if (dbName === CHAT_DB_NAME) {
        console.log(`${CHAT_BACKUP_DIAG} restore_copy_ok=false reason=missing_in_zip`);
      }
    }
    const walName = `${dbName}-wal`;
    const shmName = `${dbName}-shm`;
    const walSource = `${dataDir}/${walName}`;
    const shmSource = `${dataDir}/${shmName}`;
    const walTarget = `${target}-wal`;
    const shmTarget = `${target}-shm`;
    if (await RNFS.exists(walSource)) {
      await RNFS.copyFile(walSource, walTarget);
    } else {
      await safeUnlink(walTarget);
    }
    if (await RNFS.exists(shmSource)) {
      await RNFS.copyFile(shmSource, shmTarget);
    } else {
      await safeUnlink(shmTarget);
    }
  }

  const asyncPath = `${dataDir}/asyncStorage.json`;
  if (await RNFS.exists(asyncPath)) {
    const raw = await RNFS.readFile(asyncPath, 'utf8');
    const payload = safeJsonParse(raw || '{}', {});
    await restoreAsyncStorageSnapshot(payload);
  }

  const receiptsSource = `${dataDir}/${RECEIPTS_DIR_NAME}`;
  if (await RNFS.exists(receiptsSource)) {
    const receiptsTarget = `${RNFS.DocumentDirectoryPath}/${RECEIPTS_DIR_NAME}`;
    await ensureDir(receiptsTarget);
    const receiptFiles = await RNFS.readDir(receiptsSource);
    for (const file of receiptFiles) {
      if (file.isFile()) {
        const target = `${receiptsTarget}/${file.name}`;
        await RNFS.copyFile(file.path, target);
      }
    }
  }
  const restoredMediaCounts = {images: 0, voice: 0};
  for (const subDir of ['images', 'voice']) {
    const chatMediaSource = `${dataDir}/chat_media/${subDir}`;
    if (await RNFS.exists(chatMediaSource)) {
      const chatMediaTarget = `${RNFS.DocumentDirectoryPath}/chat_media/${subDir}`;
      await ensureDir(chatMediaTarget);
      const mediaFiles = await RNFS.readDir(chatMediaSource);
      for (const file of mediaFiles) {
        if (file.isFile()) {
          await RNFS.copyFile(file.path, `${chatMediaTarget}/${file.name}`);
          restoredMediaCounts[subDir] += 1;
        }
      }
    }
  }
  console.log(
    `${CHAT_BACKUP_DIAG} media_restore images=${restoredMediaCounts.images} voice=${restoredMediaCounts.voice}`,
  );

  if (fileId) {
    await AsyncStorage.setItem('backup.fileId', String(fileId));
  }
  await AsyncStorage.setItem(BACKUP_META_KEY, JSON.stringify(manifest));

  // Restore may bring stale derived caches and outdated contact mappings.
  // Rehydrate with fresh resolution before user starts messaging.
  const dbReinit = reinitializeCoreDatabasesAfterRestore();
  console.log('🔄 [RESTORE] DB reinitialize result:', dbReinit);
  const repairResult = await runPostRestoreRepair();
  console.log('🔧 [RESTORE] Post-repair result:', repairResult);
  logChatDbStats('post_restore_reopen');

  if (!dbReinit.ok) {
    throw new Error('restore_db_reinitialize_failed');
  }

  // The restored data is exactly what Drive already holds, so nothing is
  // pending; uploading it again would only push older backups out.
  await AsyncStorage.setItem(BACKUP_SNAPSHOT_AT_KEY, String(Date.now()));
  await AsyncStorage.removeItem(BACKUP_DIRTY_AT_KEY);
  if (manifest?.snapshotHash) {
    await AsyncStorage.setItem(BACKUP_SNAPSHOT_HASH_KEY, String(manifest.snapshotHash));
  } else {
    await AsyncStorage.removeItem(BACKUP_SNAPSHOT_HASH_KEY);
  }

  publishAccountsChanged({
    reason: 'backup-restored',
    source: 'backup-restore',
    changeTypes: [
      'accounts-restored',
      'transactions-restored',
      'preferences-restored',
    ],
  });
  publishBackupRestored({source: 'backup-restore'});

  console.log('✅ [RESTORE] ===== Restore Complete =====');
  return true;
};

export const deleteBackup = async fileId => {
  await deleteAppDataFile(fileId);
  await AsyncStorage.removeItem('backup.fileId');
  return true;
};

