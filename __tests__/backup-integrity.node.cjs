// Run: node --test __tests__/backup-integrity.node.cjs
// Backups are only "done" when Drive really stored them, and "latest" is
// decided by Drive's server time, not by the phone clock.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

function loadModule(relPath, deps = {}) {
  const filename = path.join(__dirname, relPath);
  const code = babel.transformSync(readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false,
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
  }).code;
  const module = {exports: {}};
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: key => {
      if (!(key in deps)) throw new Error('Unexpected import: ' + key);
      return deps[key];
    },
    Object, String, Number, Boolean, Array, Math, Date, Promise, Error, JSON, RegExp,
    URLSearchParams, setTimeout, clearTimeout,
    console: {...console, log: () => {}, warn: () => {}},
  }, {filename});
  return module.exports;
}

const files = loadModule('../src/services/backupFiles.js');

test('newest backup is chosen by Drive server time, not the phone clock in the name', () => {
  const list = [
    // Made on a phone set one year ahead, uploaded long ago.
    {id: 'old-wrong-clock', name: 'backup_u1_1823000000000.zip', modifiedTime: '2026-10-01T10:00:00Z'},
    {id: 'new', name: 'backup_u1_1791900000000.zip', modifiedTime: '2026-10-14T09:00:00Z'},
    {id: 'mid', name: 'backup_u1_1791800000000.zip', modifiedTime: '2026-10-12T09:00:00Z'},
  ];
  assert.deepEqual(files.sortBackupFilesNewestFirst(list).map(f => f.id), ['new', 'mid', 'old-wrong-clock']);
});

test('the name timestamp is only a fallback when Drive gives no time', () => {
  const list = [
    {id: 'a', name: 'backup_u1_100.zip'},
    {id: 'b', name: 'backup_u1_200.zip'},
  ];
  assert.deepEqual(files.sortBackupFilesNewestFirst(list).map(f => f.id), ['b', 'a']);
});

test('only this user\'s archives are selected, legacy name included', () => {
  const list = [
    {id: 'mine', name: 'backup_u1_5.zip', modifiedTime: '2026-10-02T00:00:00Z'},
    {id: 'legacy', name: 'backup_u1.zip', modifiedTime: '2026-10-01T00:00:00Z'},
    {id: 'other', name: 'backup_u10_5.zip', modifiedTime: '2026-10-03T00:00:00Z'},
    {id: 'unknown', name: 'backup_unknown_5.zip', modifiedTime: '2026-10-03T00:00:00Z'},
    {id: 'settings', name: 'settings_u1.json', modifiedTime: '2026-10-03T00:00:00Z'},
  ];
  assert.deepEqual(files.selectBackupFilesForUser(list, 'u1').map(f => f.id), ['mine', 'legacy']);
  assert.equal(files.selectBackupFilesForUser(list, '').length, 0);
});

function loadDrive(uploadReply) {
  const calls = [];
  const RNBlobUtil = {
    wrap: p => p,
    fetch: (method, url) => {
      calls.push(method);
      if (method === 'PUT') {
        const response = {
          info: () => ({status: uploadReply.status}),
          json: () => uploadReply.body,
        };
        const promise = Promise.resolve(response);
        promise.uploadProgress = () => promise;
        return promise;
      }
      return Promise.resolve({info: () => ({headers: {Location: 'https://session'}})});
    },
  };
  const drive = loadModule('../src/services/driveService.js', {
    '@react-native-google-signin/google-signin': {
      GoogleSignin: {getTokens: async () => ({accessToken: 't'})},
    },
    'react-native-fs': {__esModule: true, default: {stat: async () => ({size: 10})}},
    'react-native-blob-util': {__esModule: true, default: RNBlobUtil},
  });
  return {drive, calls};
}

test('a stored file (2xx with id) is returned', async () => {
  const {drive} = loadDrive({status: 200, body: {id: 'f1', name: 'x'}});
  assert.equal((await drive.uploadAppDataFile({filePath: 'p', fileName: 'x'})).id, 'f1');
});

test('a Drive error reply is a failure, not a success', async () => {
  const {drive} = loadDrive({status: 403, body: {error: {message: 'storageQuotaExceeded'}}});
  await assert.rejects(
    drive.uploadAppDataFile({filePath: 'p', fileName: 'x'}),
    /Drive upload failed: 403 storageQuotaExceeded/,
  );
});

test('a 2xx reply without a file id is a failure', async () => {
  const {drive} = loadDrive({status: 200, body: {}});
  await assert.rejects(drive.uploadAppDataFile({filePath: 'p', fileName: 'x'}), /no file id/);
});

test('updating an existing file (settings sync) is checked the same way', async () => {
  const ok = loadDrive({status: 200, body: {id: 'same'}});
  assert.equal((await ok.drive.uploadAppDataFile({filePath: 'p', fileName: 'x', existingFileId: 'same'})).id, 'same');
  assert.deepEqual(ok.calls, ['PATCH', 'PUT']);
  const bad = loadDrive({status: 500, body: {error: {message: 'backendError'}}});
  await assert.rejects(bad.drive.uploadAppDataFile({filePath: 'p', fileName: 'x', existingFileId: 'same'}), /500/);
});

// ---- Phase 3: backup history safety ----

const scored = (id, iso, score) => ({
  id, name: `backup_u1_${id}.zip`, modifiedTime: iso,
  ...(score === undefined ? {} : {appProperties: {dataScore: String(score)}}),
});
const pruneIds = args => files.selectBackupsToPrune(args).map(f => f.id).join(',');

test('data score counts accounts, entries, list contacts and messages', () => {
  assert.equal(files.getBackupDataScore({
    accounts: 4, transactions: 81, recurringSchedules: 0, ledgerTransactions: 1,
    ledgerListContacts: 6, chatMessages: 496, chatConversations: 7, ledgerContacts: 6,
  }), 588);
  assert.equal(files.getBackupDataScore(null), 0);
});

test('a smaller newer backup never prunes the backup with the most data', () => {
  // Full backup, then two backups from a wiped / fresh phone.
  const list = [
    scored('wiped2', '2026-10-14T10:00:00Z', 90),
    scored('wiped1', '2026-10-14T09:00:00Z', 90),
    scored('full', '2026-10-13T09:00:00Z', 600),
  ];
  assert.equal(pruneIds({files: list, keepLimit: 2, latestFileId: 'wiped2'}), '');
});

test('normal growth keeps only the newest backups', () => {
  const list = [
    scored('c', '2026-10-14T10:00:00Z', 620),
    scored('b', '2026-10-13T10:00:00Z', 610),
    scored('a', '2026-10-12T10:00:00Z', 600),
  ];
  assert.equal(pruneIds({files: list, keepLimit: 2, latestFileId: 'c'}), 'a');
});

test('backups without a stored score follow keepLimit; the new upload is always kept', () => {
  const list = [
    scored('legacy3', '2026-10-14T10:00:00Z'),
    scored('legacy2', '2026-10-13T10:00:00Z'),
    scored('legacy1', '2026-10-12T10:00:00Z'),
  ];
  assert.equal(pruneIds({files: list, keepLimit: 1, latestFileId: 'legacy3'}), 'legacy2,legacy1');
  assert.equal(pruneIds({files: list, keepLimit: 1, latestFileId: 'legacy1'}), 'legacy2');
});

test('a new backup is uploaded with its data score', async () => {
  let metadata = null;
  const drive = loadModule('../src/services/driveService.js', {
    '@react-native-google-signin/google-signin': {GoogleSignin: {getTokens: async () => ({accessToken: 't'})}},
    'react-native-fs': {__esModule: true, default: {stat: async () => ({size: 10})}},
    'react-native-blob-util': {__esModule: true, default: {
      wrap: p => p,
      fetch: (method, url, headers, body) => {
        if (method === 'POST') {
          metadata = JSON.parse(body);
          return Promise.resolve({info: () => ({headers: {location: 'https://s'}})});
        }
        const p = Promise.resolve({info: () => ({status: 200}), json: () => ({id: 'n'})});
        p.uploadProgress = () => p;
        return p;
      },
    }},
  });
  await drive.uploadAppDataFile({filePath: 'p', fileName: 'x', appProperties: {dataScore: '588'}});
  assert.equal(metadata.appProperties.dataScore, '588');
  assert.equal(metadata.parents[0], 'appDataFolder');
});

function loadBackupService({download, tableCounts = {}, executed = []}) {
  const store = new Map([['firebaseUid', 'u1']]);
  const AsyncStorage = {
    getItem: async k => (store.has(k) ? store.get(k) : null),
    setItem: async (k, v) => { store.set(k, String(v)); },
    removeItem: async k => { store.delete(k); },
    getAllKeys: async () => [...store.keys()],
    multiGet: async keys => keys.map(k => [k, store.has(k) ? store.get(k) : null]),
  };
  const RNFS = {
    CachesDirectoryPath: '/cache', DocumentDirectoryPath: '/docs',
    exists: async () => false, mkdir: async () => {}, unlink: async () => {},
  };
  const svc = loadModule('../src/services/backupService.js', {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    '@react-native-firebase/auth': {__esModule: true, default: () => ({currentUser: {uid: 'u1'}})},
    '../utils/tabSwipe': {isTabSwipeHintKey: () => false},
    'react-native-fs': {__esModule: true, default: RNFS},
    'react-native-zip-archive': {zip: async () => {}, unzip: async () => {}},
    // Only name-based execute on the app's open connection is provided:
    // backup code must not open or close its own handles.
    'react-native-quick-sqlite': {QuickSQLite: {execute: (dbName, query) => {
      executed.push([dbName, query]);
      const table = (query.match(/FROM (\w+)/) || [])[1];
      return {rows: {_array: [{total: tableCounts[table] || 0}]}};
    }}},
    './driveService': {
      deleteAppDataFile: async () => {}, downloadAppDataFile: download,
      ensureDriveScopes: async () => {}, listAppDataFiles: async () => [],
      uploadAppDataFile: async () => ({id: 'x'}),
    },
    './startupCoordinator': {BACKUP_RESTORE_PENDING_KEY: 'r', POST_LOGIN_REQUIRED_ROUTE_KEY: 'p'},
    './dbLifecycleManager': {
      initializeCoreDatabases: () => ({ok: true}),
      reinitializeCoreDatabasesAfterRestore: () => ({ok: true}),
      resetCoreDatabaseConnections: () => ({ok: true}),
    },
    './postRestoreRepairService': {runPostRestoreRepair: async () => ({success: true})},
    '../utils/profileSetupGate': {getBackupProfileGateState: async () => ({ready: true})},
    './sessionService': {readCachedSessionUser: async () => null, writeCachedSessionUser: async u => u},
    './accountsChangeBus': {publishAccountsChanged: () => {}},
    './backupRestoreEvents': {publishBackupRestored: () => {}},
    './settingsSync': {readSettingsToKeepOnRestore: async () => []},
    './settingsSyncKeys': {SETTINGS_SYNC_STATE_KEYS: []},
    './backupFiles': files,
  });
  return {svc, store};
}

test('no backup can start while a restore is running', async () => {
  let failDownload;
  const {svc} = loadBackupService({
    download: () => new Promise((_, reject) => { failDownload = reject; }),
  });
  const restore = svc.restoreFromBackup({fileId: 'f'});
  await new Promise(r => setImmediate(r));
  await assert.rejects(
    svc.performBackup({firebaseUid: 'u1', source: 'auto'}),
    /backup_blocked_restore_in_progress/,
  );
  failDownload(new Error('offline'));
  await assert.rejects(restore, /offline/);
  // After the restore ended (even by failing) backups are allowed again.
  await assert.rejects(
    svc.performBackup({firebaseUid: 'u1', source: 'auto'}),
    error => !/restore_in_progress/.test(error.message),
  );
});

test('a backup without a uid is refused instead of being named backup_unknown', async () => {
  const {svc} = loadBackupService({download: async () => {}});
  await assert.rejects(svc.performBackup({firebaseUid: '', source: 'manual'}), /backup_uid_missing/);
});

test('restore warning: plain, changes after the backup, or more data on the phone', () => {
  assert.equal(files.formatRestoreWarning(null), 'This will replace your current local data.');
  assert.match(files.formatRestoreWarning({changedAfterBackup: true}), /changes made after this backup/);
  assert.match(
    files.formatRestoreWarning({hasMoreData: true, localScore: 600, backupScore: 90, changedAfterBackup: true}),
    /more data than this backup \(600 vs 90 records\)/,
  );
});

test('restore impact compares this phone with the backup without downloading it', async () => {
  const executed = [];
  const {svc, store} = loadBackupService({
    download: async () => { throw new Error('must not download'); },
    tableCounts: {accounts: 4, transactions: 81, ledger_transactions: 1, ledger_contacts: 6, messages: 496},
    executed,
  });
  const backup = {id: 'b', modifiedTime: '2026-10-14T09:00:00Z', appProperties: {dataScore: '90'}};
  store.set('backup.dirtyAt', String(Date.parse('2026-10-14T10:00:00Z')));
  const impact = await svc.getRestoreImpact(backup);
  assert.equal(impact.localScore, 588);
  assert.equal(impact.backupScore, 90);
  assert.equal(impact.hasMoreData, true);
  assert.equal(impact.changedAfterBackup, true);
  assert.ok(executed.length > 0 && executed.every(([name]) => /\.db$/.test(name)));

  const legacy = await svc.getRestoreImpact({id: 'old', modifiedTime: '2026-10-14T11:00:00Z'});
  assert.equal(legacy.backupScore, null);
  assert.equal(legacy.hasMoreData, false);
  assert.equal(legacy.changedAfterBackup, false);
});

test('backup code never opens or closes its own database handles', () => {
  const source = readFileSync(path.join(__dirname, '../src/services/backupService.js'), 'utf8');
  assert.equal(/\bopen\(\{|\.close\(\)/.test(source), false);
});

test('shouldSkipDuplicateBackup skips only when hash matches and Drive backup exists', () => {
  assert.equal(
    files.shouldSkipDuplicateBackup({
      currentHash: 'hash_abc',
      lastLocalHash: 'hash_abc',
      latestDriveFile: {id: 'drive_1'},
    }),
    true,
  );
  assert.equal(
    files.shouldSkipDuplicateBackup({
      currentHash: 'hash_abc',
      lastLocalHash: '',
      latestDriveFile: {id: 'drive_1', appProperties: {snapshotHash: 'hash_abc'}},
    }),
    true,
  );
  assert.equal(
    files.shouldSkipDuplicateBackup({
      currentHash: 'hash_changed',
      lastLocalHash: 'hash_abc',
      latestDriveFile: {id: 'drive_1', appProperties: {snapshotHash: 'hash_abc'}},
    }),
    false,
  );
  assert.equal(
    files.shouldSkipDuplicateBackup({
      currentHash: 'hash_abc',
      lastLocalHash: 'hash_abc',
      latestDriveFile: null,
    }),
    false,
  );
});
