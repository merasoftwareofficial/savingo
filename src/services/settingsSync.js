import AsyncStorage from '@react-native-async-storage/async-storage';
import RNFS from 'react-native-fs';
import {
  downloadAppDataFile,
  ensureDriveScopesSilent,
  listAppDataFiles,
  uploadAppDataFile,
} from './driveService';
import {publishBackupRestored} from './backupRestoreEvents';
import {BACKUP_RESTORE_PENDING_KEY} from './startupCoordinator';
import {
  SETTINGS_SYNC_FILE_ID_KEY,
  SETTINGS_SYNC_HASH_KEY,
  SETTINGS_SYNC_READY_UID_KEY,
  SYNCED_SETTING_KEYS,
} from './settingsSyncKeys';

const SETTINGS_FILE_VERSION = 1;
const SETTINGS_TMP_DIR = `${RNFS.CachesDirectoryPath}/settings_sync_tmp`;
const LOGOUT_FLUSH_TIMEOUT_MS = 4000;

let activeSync = null;

const getSettingsFileName = uid => `settings_${uid}.json`;

const readUid = async () =>
  String((await AsyncStorage.getItem('firebaseUid')) || '').trim();

const pickSyncedSettings = source => {
  const picked = {};
  SYNCED_SETTING_KEYS.forEach(key => {
    const value = source?.[key];
    if (typeof value === 'string') {
      picked[key] = value;
    }
  });
  return picked;
};

// Settings are a few KB, so the canonical JSON itself is the change signature.
export const hashSettings = settings =>
  JSON.stringify(SYNCED_SETTING_KEYS.map(key => [key, settings?.[key] ?? null]));

export const readLocalSettings = async () => {
  const pairs = await AsyncStorage.multiGet(SYNCED_SETTING_KEYS);
  return pickSyncedSettings(Object.fromEntries(pairs));
};

const isReadyForUid = async uid =>
  Boolean(uid) && (await AsyncStorage.getItem(SETTINGS_SYNC_READY_UID_KEY)) === uid;

const markReady = async (uid, settings) => {
  await AsyncStorage.multiSet([
    [SETTINGS_SYNC_READY_UID_KEY, uid],
    [SETTINGS_SYNC_HASH_KEY, hashSettings(settings)],
  ]);
};

const ensureTmpDir = async () => {
  if (!(await RNFS.exists(SETTINGS_TMP_DIR))) {
    await RNFS.mkdir(SETTINGS_TMP_DIR);
  }
};

// Returns the remote settings, or null when the user has no settings file yet.
// Network / auth errors throw, so a failed read is never mistaken for "no file".
const downloadRemoteSettings = async uid => {
  const files = await listAppDataFiles(getSettingsFileName(uid));
  const file = files[0];
  if (!file?.id) {
    return null;
  }
  await ensureTmpDir();
  const path = `${SETTINGS_TMP_DIR}/download.json`;
  await downloadAppDataFile(file.id, path);
  const parsed = JSON.parse(await RNFS.readFile(path, 'utf8'));
  await RNFS.unlink(path).catch(() => {});
  if (!parsed || typeof parsed !== 'object' || parsed.uid !== uid) {
    throw new Error('settings_sync_file_invalid');
  }
  await AsyncStorage.setItem(SETTINGS_SYNC_FILE_ID_KEY, String(file.id));
  return pickSyncedSettings(parsed.settings);
};

const uploadToDrive = async ({path, fileName, existingFileId}) => {
  const result = await uploadAppDataFile({
    filePath: path,
    fileName,
    mimeType: 'application/json',
    existingFileId,
  });
  if (!result?.id) {
    throw new Error('settings_sync_upload_failed');
  }
  return result.id;
};

const uploadSettings = async (uid, settings) => {
  await ensureTmpDir();
  const path = `${SETTINGS_TMP_DIR}/upload.json`;
  const fileName = getSettingsFileName(uid);
  await RNFS.writeFile(
    path,
    JSON.stringify({
      version: SETTINGS_FILE_VERSION,
      uid,
      updatedAt: Date.now(),
      settings,
    }),
    'utf8',
  );
  try {
    const cachedFileId = await AsyncStorage.getItem(SETTINGS_SYNC_FILE_ID_KEY);
    let fileId = null;
    if (cachedFileId) {
      try {
        fileId = await uploadToDrive({path, fileName, existingFileId: cachedFileId});
      } catch (error) {
        // Cached id is stale (file removed from Drive); resolve it by name below.
        fileId = null;
      }
    }
    if (!fileId) {
      const existing = (await listAppDataFiles(fileName))[0];
      fileId = await uploadToDrive({
        path,
        fileName,
        existingFileId: existing?.id || null,
      });
    }
    await AsyncStorage.setItem(SETTINGS_SYNC_FILE_ID_KEY, String(fileId));
  } finally {
    await RNFS.unlink(path).catch(() => {});
  }
  await markReady(uid, settings);
};

const applySettings = async (uid, remote) => {
  const toSet = Object.entries(remote);
  const toRemove = SYNCED_SETTING_KEYS.filter(key => !(key in remote));
  if (toSet.length > 0) {
    await AsyncStorage.multiSet(toSet);
  }
  if (toRemove.length > 0) {
    await AsyncStorage.multiRemove(toRemove);
  }
  await markReady(uid, remote);
  // Same refresh signal a restore uses: Theme, session user and currency reload.
  publishBackupRestored({source: 'settings-sync'});
};

const hasUnsyncedLocalChanges = async () => {
  const local = await readLocalSettings();
  const lastHash = await AsyncStorage.getItem(SETTINGS_SYNC_HASH_KEY);
  return {local, changed: hashSettings(local) !== lastHash};
};

const runExclusive = task => {
  if (activeSync) {
    return activeSync;
  }
  activeSync = (async () => {
    try {
      return await task();
    } catch (error) {
      console.warn('Settings sync skipped:', error?.message || error);
      return {status: 'error'};
    } finally {
      activeSync = null;
    }
  })();
  return activeSync;
};

// Login (PreparingApp): bring the user's saved settings onto this device before
// the restore choice. Does nothing when no settings file exists yet, so a later
// zip restore can still supply settings the old way.
export const applyRemoteSettingsForLogin = () =>
  runExclusive(async () => {
    const uid = await readUid();
    if (!uid) {
      return {status: 'no_user'};
    }
    await ensureDriveScopesSilent();
    if (await isReadyForUid(uid)) {
      const {local, changed} = await hasUnsyncedLocalChanges();
      if (changed) {
        await uploadSettings(uid, local);
        return {status: 'uploaded'};
      }
    }
    const remote = await downloadRemoteSettings(uid);
    if (!remote) {
      return {status: 'no_remote'};
    }
    await applySettings(uid, remote);
    return {status: 'applied'};
  });

// App start / app background: upload when settings changed. On a device that
// has not synced for this user yet, the Drive copy wins; with no Drive copy the
// local settings become the first upload (never while a restore is pending, so
// login defaults cannot overwrite the user's real settings).
export const syncSettingsIfChanged = () =>
  runExclusive(async () => {
    const uid = await readUid();
    if (!uid) {
      return {status: 'no_user'};
    }
    if (await isReadyForUid(uid)) {
      const {local, changed} = await hasUnsyncedLocalChanges();
      if (!changed) {
        return {status: 'unchanged'};
      }
      await ensureDriveScopesSilent();
      await uploadSettings(uid, local);
      return {status: 'uploaded'};
    }
    await ensureDriveScopesSilent();
    const remote = await downloadRemoteSettings(uid);
    if (remote) {
      await applySettings(uid, remote);
      return {status: 'applied'};
    }
    if ((await AsyncStorage.getItem(BACKUP_RESTORE_PENDING_KEY)) === 'true') {
      return {status: 'restore_pending'};
    }
    await uploadSettings(uid, await readLocalSettings());
    return {status: 'uploaded'};
  });

// Logout: push the last unsynced change before the session is cleared.
export const flushSettingsSyncForLogout = async () => {
  let timer = null;
  try {
    return await Promise.race([
      syncSettingsIfChanged(),
      new Promise(resolve => {
        timer = setTimeout(
          () => resolve({status: 'timeout'}),
          LOGOUT_FLUSH_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

// Restore: once this device holds the user's synced settings, they beat the
// (possibly older) values inside a backup zip. Returns pairs to write back.
export const readSettingsToKeepOnRestore = async () => {
  const uid = await readUid();
  if (!(await isReadyForUid(uid))) {
    return [];
  }
  const pairs = await AsyncStorage.multiGet(SYNCED_SETTING_KEYS);
  return pairs.filter(([, value]) => value != null);
};
