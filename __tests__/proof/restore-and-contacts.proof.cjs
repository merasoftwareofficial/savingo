// Proof tests for the backup.md open-items plan. Each test PASSES when the
// claimed problem really exists in the current code. Nothing in the repo is changed.
// Run (from Frontend/): node --test __tests__/proof/restore-and-contacts.proof.cjs
// PROOF FILE: every test PASSES while the problem exists. When an item is fixed, flip its test
// into a normal __tests__/*.node.cjs test asserting the fixed behaviour (see src/docs/app.md).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {DatabaseSync} = require('node:sqlite');

const FRONTEND = path.join(__dirname, '../..');
const frontRequire = createRequire(path.join(FRONTEND, 'package.json'));
const babel = frontRequire('@babel/core');
const cjsPlugin = frontRequire.resolve('@babel/plugin-transform-modules-commonjs');

function loadModule(relPath, deps = {}, extraGlobals = {}) {
  const filename = path.join(FRONTEND, relPath);
  const code = babel.transformSync(readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false, plugins: [cjsPlugin],
  }).code;
  const module = {exports: {}};
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: key => {
      if (!(key in deps)) throw new Error('Unexpected import: ' + key);
      return deps[key];
    },
    Object, String, Number, Boolean, Array, Math, Date, Promise, Error, JSON, RegExp, Map, Set,
    TypeError, URLSearchParams, setTimeout, clearTimeout, setImmediate,
    console: {...console, log: () => {}, warn: () => {}, error: () => {}},
    ...extraGlobals,
  }, {filename});
  return module.exports;
}

const src = rel => readFileSync(path.join(FRONTEND, rel), 'utf8');
const files = loadModule('src/services/backupFiles.js');

// ---------- fake phone: file system + sqlite connections ----------
function fakePhone({local, zip, reinitOk = true, download}) {
  const fs = new Map(Object.entries(local));
  const dirs = new Set(['/docs', '/cache']);
  const events = [];
  let closed = false;
  const RNFS = {
    CachesDirectoryPath: '/cache', DocumentDirectoryPath: '/docs', LibraryDirectoryPath: '/lib',
    exists: async p => fs.has(p) || dirs.has(p),
    mkdir: async p => { dirs.add(p); },
    unlink: async p => {
      for (const k of [...fs.keys()]) if (k === p || k.startsWith(p + '/')) fs.delete(k);
      for (const d of [...dirs]) if (d === p || d.startsWith(p + '/')) dirs.delete(d);
      events.push('unlink ' + p);
    },
    readDir: async p => {
      const names = new Set();
      for (const k of [...fs.keys(), ...dirs]) {
        if (k.startsWith(p + '/')) names.add(k.slice(p.length + 1).split('/')[0]);
      }
      return [...names].map(name => ({name, path: `${p}/${name}`, isFile: () => fs.has(`${p}/${name}`)}));
    },
    readFile: async p => fs.get(p),
    writeFile: async (p, v) => { fs.set(p, v); },
    copyFile: async (a, b) => { fs.set(b, fs.get(a)); events.push(`copy ${path.posix.basename(b)}`); },
    stat: async p => ({size: String(fs.get(p) || '').length}),
  };
  const zipArchive = {
    zip: async () => {},
    unzip: async (_archive, dir) => {
      dirs.add(dir); dirs.add(`${dir}/data`);
      for (const [name, value] of Object.entries(zip)) fs.set(`${dir}/data/${name}`, value);
    },
  };
  const QuickSQLite = {execute: (dbName, query) => {
    if (closed) throw new Error(`Database ${dbName} is not open`);
    if (/database_list/.test(query)) return {rows: {_array: [{name: 'main', file: `/docs/${dbName}`}]}};
    return {rows: {_array: [{total: 0}]}};
  }};
  const store = new Map([['firebaseUid', 'u1']]);
  const AsyncStorage = {
    getItem: async k => (store.has(k) ? store.get(k) : null),
    setItem: async (k, v) => { store.set(k, String(v)); },
    removeItem: async k => { store.delete(k); },
    getAllKeys: async () => [...store.keys()],
    multiGet: async keys => keys.map(k => [k, store.has(k) ? store.get(k) : null]),
    multiSet: async pairs => pairs.forEach(([k, v]) => store.set(k, v)),
    multiRemove: async keys => keys.forEach(k => store.delete(k)),
  };
  const svc = loadModule('src/services/backupService.js', {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    '@react-native-firebase/auth': {__esModule: true, default: () => ({currentUser: {uid: 'u1'}})},
    '../utils/tabSwipe': {isTabSwipeHintKey: () => false},
    'react-native-fs': {__esModule: true, default: RNFS},
    'react-native-zip-archive': zipArchive,
    'react-native-quick-sqlite': {QuickSQLite},
    './driveService': {
      deleteAppDataFile: async () => {},
      downloadAppDataFile: download || (async (_id, p) => { fs.set(p, 'zip'); }),
      ensureDriveScopes: async () => {}, listAppDataFiles: async () => [],
      uploadAppDataFile: async () => ({id: 'x'}),
    },
    './startupCoordinator': {BACKUP_RESTORE_PENDING_KEY: 'backup.restorePending', POST_LOGIN_REQUIRED_ROUTE_KEY: 'p'},
    './dbLifecycleManager': {
      initializeCoreDatabases: () => { closed = false; events.push('REOPEN app DBs'); return {ok: true}; },
      reinitializeCoreDatabasesAfterRestore: () => { closed = false; events.push('reinit'); return {ok: reinitOk}; },
      resetCoreDatabaseConnections: () => { closed = true; events.push('close app DBs'); return {ok: true}; },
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
  return {svc, fs, events, store};
}

const ALL_DBS = ['accountsDB.db', 'ledgerDB.db', 'accountApp.db', 'chatDB.db'];
const manifest = (dbFiles = ALL_DBS) =>
  JSON.stringify({backupVersion: 1, firebaseUid: 'u1', dbFiles, dataCounts: {}});
const localPhone = {
  '/docs/accountsDB.db': 'LOCAL-accounts', '/docs/ledgerDB.db': 'LOCAL-ledger',
  '/docs/accountApp.db': 'LOCAL-app', '/docs/chatDB.db': 'LOCAL-chat',
};

// ---------- Issue #1: restore safety ----------

test('#1a manifest lists ledgerDB but zip lacks it -> restore "succeeds" with mixed data', async () => {
  const {svc, fs} = fakePhone({local: localPhone, zip: {
    'manifest.json': manifest(), 'accountsDB.db': 'BK-accounts', 'accountApp.db': 'BK-app', 'chatDB.db': 'BK-chat',
  }});
  assert.equal(await svc.restoreFromBackup({fileId: 'f'}), true);
  assert.equal(fs.get('/docs/chatDB.db'), 'BK-chat');        // backup chat
  assert.equal(fs.get('/docs/ledgerDB.db'), 'LOCAL-ledger'); // old phone ledger -> mixed
});

test('#1b a corrupt DB file in the zip is copied over good local data, restore reports success', async () => {
  const {svc, fs} = fakePhone({local: localPhone, zip: {
    'manifest.json': manifest(), 'accountsDB.db': 'BK-accounts', 'ledgerDB.db': '%%GARBAGE-not-sqlite%%',
    'accountApp.db': 'BK-app', 'chatDB.db': 'BK-chat',
  }});
  assert.equal(await svc.restoreFromBackup({fileId: 'f'}), true);
  assert.equal(fs.get('/docs/ledgerDB.db'), '%%GARBAGE-not-sqlite%%');
});

test('#1c reopen fails after files were replaced -> error, and no copy of the old data exists anywhere', async () => {
  const {svc, fs} = fakePhone({reinitOk: false, local: localPhone, zip: {
    'manifest.json': manifest(), 'accountsDB.db': 'BK-accounts', 'ledgerDB.db': 'BK-ledger',
    'accountApp.db': 'BK-app', 'chatDB.db': 'BK-chat',
  }});
  await assert.rejects(svc.restoreFromBackup({fileId: 'f'}), /restore_db_reinitialize_failed/);
  const values = [...fs.values()];
  for (const old of ['LOCAL-accounts', 'LOCAL-ledger', 'LOCAL-app', 'LOCAL-chat']) {
    assert.equal(values.includes(old), false, old + ' should be gone (no rollback copy)');
  }
});

test('#1d zip without ledgerDB: local ledgerDB is kept but its -wal is deleted', async () => {
  const {svc, fs} = fakePhone({
    local: {...localPhone, '/docs/ledgerDB.db-wal': 'LOCAL-uncheckpointed-entries'},
    zip: {'manifest.json': manifest(['chatDB.db']), 'chatDB.db': 'BK-chat'},
  });
  await svc.restoreFromBackup({fileId: 'f'});
  assert.equal(fs.get('/docs/ledgerDB.db'), 'LOCAL-ledger');
  assert.equal(fs.has('/docs/ledgerDB.db-wal'), false);
});

test('#1e (new) app DBs are reopened by the path lookup BEFORE files are copied over them', async () => {
  const {svc, events} = fakePhone({local: localPhone, zip: {
    'manifest.json': manifest(), 'accountsDB.db': 'a', 'ledgerDB.db': 'l', 'accountApp.db': 'p', 'chatDB.db': 'c',
  }});
  await svc.restoreFromBackup({fileId: 'f'});
  const closeAt = events.indexOf('close app DBs');
  const reopenAt = events.indexOf('REOPEN app DBs');
  const firstCopy = events.findIndex(e => e.startsWith('copy ') && e.endsWith('.db'));
  assert.ok(closeAt >= 0 && reopenAt > closeAt && reopenAt < firstCopy, events.join(' | '));
});

// ---------- Issue #2: writes during restore / killed mid restore ----------

test('#2a restore lock lives only in memory: nothing is persisted while a restore runs', async () => {
  let release;
  const {svc, store} = fakePhone({local: localPhone, zip: {}, download: () => new Promise(r => { release = r; })});
  const before = new Map(store);
  const running = svc.restoreFromBackup({fileId: 'f'}).catch(() => {});
  await new Promise(r => setImmediate(r));
  assert.deepEqual(new Map(store), before); // app killed now -> next start knows nothing
  release(); await running;
});

test('#2b incoming-message and background entry points never check for a running restore', () => {
  assert.equal(/restore/i.test(src('index.js')), false);
  const msg = src('src/services/messagingService.js');
  const handler = msg.slice(msg.indexOf('export const handleIncomingMessage'), msg.indexOf('export const recoverDeliveryInbox'));
  assert.ok(handler.length > 1000);
  assert.equal(/restore/i.test(handler), false);
  assert.equal(/restore/i.test(src('src/services/chatNotificationActionService.js')), false);
});

test('#2c backend: inbox returns only un-acked rows, so an acked message is not re-sent', () => {
  const route = readFileSync(path.join(FRONTEND, '../backend/routes/messages.js'), 'utf8');
  const inbox = route.slice(route.indexOf("router.get('/inbox'"), route.indexOf("router.post('/statuses'"));
  assert.match(inbox, /status: \{\$in: \['accepted', 'pushed', 'failed'\]\}/);
  // the receipt queue that sends the ack lives inside chatDB (replaced by restore)
  assert.match(src('src/services/chatDatabase.js'), /CREATE TABLE IF NOT EXISTS receipt_queue/);
});

// ---------- Issue #3: number now belongs to someone else ----------

const quickSqlite = dbs => ({
  open: ({name}) => {
    if (!dbs.has(name)) dbs.set(name, new DatabaseSync(':memory:'));
    const db = dbs.get(name);
    return {
      execute: (sql, params = []) => {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) { db.exec(sql); return {rows: {_array: []}, rowsAffected: 0}; }
        const st = db.prepare(sql);
        if (/^\s*(SELECT|PRAGMA)/i.test(sql)) return {rows: {_array: st.all(...params).map(r => ({...r}))}, rowsAffected: 0};
        const res = st.run(...params);
        return {rows: {_array: []}, rowsAffected: Number(res.changes || 0)};
      },
      close: () => {},
    };
  },
});

test('#3 number now owned by Vikas: repair creates a second Raju that is Vikas; entries stay', async () => {
  const dbs = new Map();
  const store = new Map();
  const AsyncStorage = {
    getItem: async k => (store.has(k) ? store.get(k) : null),
    setItem: async (k, v) => { store.set(k, String(v)); },
    getAllKeys: async () => [...store.keys()],
    multiRemove: async keys => keys.forEach(k => store.delete(k)),
  };
  const ledgerDb = loadModule('src/services/ledgerDatabase.js', {
    'react-native-quick-sqlite': quickSqlite(dbs),
    './mediaStorageService': {deleteLocalMedia: () => {}},
    '../utils/parchiiPayload': loadModule('src/utils/parchiiPayload.js', {}),
  });
  ledgerDb.initLedgerDatabase();
  const contactStore = loadModule('src/services/ledgerContactStore.js', {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    '@react-native-firebase/auth': {__esModule: true, default: () => ({currentUser: {uid: 'me'}})},
    './ledgerDatabase': ledgerDb,
    './chatDatabase': {getConversations: () => [], getLatestMessagePerUser: () => ({})},
    './dbLifecycleManager': {ensureLedgerFeatureDatabasesReady: () => ledgerDb.initLedgerDatabase()},
    './ledgerChatIdentityService': loadModule('src/services/ledgerChatIdentityService.js', {}),
  });
  await contactStore.saveLedgerContacts([{
    recordID: 'app_A', userId: 'A', isAppUser: 1, displayName: 'Raju',
    phoneNumbers: [{number: '+919876543210'}],
  }]);
  dbs.get('ledgerDB.db').prepare(
    `INSERT INTO ledger_transactions (contact_record_id, amount, type, transaction_date, created_at)
     VALUES ('app_A', 5000, 'paid', 1, 1)`).run();

  const repair = loadModule('src/services/postRestoreRepairService.js', {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    // Server: this number now belongs to Vikas (uid B).
    './api': {fetchUsersByPhones: async () => ({users: [{firebaseUid: 'B', username: 'vikas', mobile: '+919876543210'}]})},
    './ledgerDatabase': ledgerDb,
    './ledgerContactStore': contactStore,
  });
  const result = await repair.runPostRestoreRepair();
  assert.equal(result.success, true);
  const rows = dbs.get('ledgerDB.db').prepare('SELECT contact_record_id, amount FROM ledger_transactions').all();
  // Corrected finding: entries are NOT moved; they stay with app_A.
  assert.deepEqual(rows.map(r => r.contact_record_id), ['app_A']);
  // But a second "Raju" is created that is really Vikas (uid B):
  // chats sent to this "Raju" go to Vikas.
  const list = await contactStore.readLedgerContacts();
  assert.deepEqual(
    list.map(c => [c.recordID, c.userId, c.displayName]).sort(),
    [['app_A', 'A', 'Raju'], ['app_B', 'B', 'Raju']],
  );
  assert.equal(result.repairedContacts.deduped, -1); // repair reports a negative "deduped"
});

// ---------- Issue #6: Drive listing ----------

test('#6 Drive listing reads only the first page (no pageToken loop, no orderBy)', async () => {
  const urls = [];
  const fetch = async url => {
    urls.push(url);
    return {ok: true, json: async () => ({files: [{id: 'page1-file'}], nextPageToken: 'P2'})};
  };
  const drive = loadModule('src/services/driveService.js', {
    '@react-native-google-signin/google-signin': {GoogleSignin: {getTokens: async () => ({accessToken: 't'})}},
    'react-native-fs': {__esModule: true, default: {}},
    'react-native-blob-util': {__esModule: true, default: {}},
  }, {fetch});
  const list = await drive.listAppDataFiles();
  assert.equal(urls.length, 1);
  assert.deepEqual(list.map(f => f.id), ['page1-file']);
  assert.equal(/pageToken|orderBy/.test(urls[0]), false);
});

// ---------- Issue #7: logout ----------

test('#7 logout clears accounts/ledger/local data but never chatDB (clearChatData unused)', () => {
  const more = src('src/screens/MoreScreen.js');
  const logout = more.slice(more.indexOf('const cleanupResults'), more.indexOf('const cleanupFailed'));
  assert.match(logout, /clearAllLedgerData\(\)/);
  assert.equal(/clearChatData|chatDB/.test(logout), false);
  const {execSync} = require('node:child_process');
  // live (non-comment) uses of clearChatData, backup copies ignored
  const hits = execSync('grep -rn --include=*.js "clearChatData" src', {cwd: FRONTEND, shell: 'bash'})
    .toString().trim().split('\n')
    .map(l => {
      const [file, , ...rest] = l.split(':');
      return {file, text: rest.join(':').trim()};
    })
    .filter(h => !/\/backup\/|\.backup\.js/.test(h.file) && !h.text.startsWith('//'));
  assert.deepEqual([...new Set(hits.map(h => h.file))], ['src/services/chatDatabase.js']);
});

// ---------- Issue #8: silent auto-backup failure ----------

test('#8 a failed auto-backup only logs: nothing stored or shown about the failure', async () => {
  const store = new Map([['backup.enabled', 'true'], ['backup.dirtyAt', String(Date.now() - 1000)]]);
  const emitted = [];
  const AsyncStorage = {
    getItem: async k => (store.has(k) ? store.get(k) : null),
    setItem: async (k, v) => { store.set(k, String(v)); },
    removeItem: async k => { store.delete(k); },
    multiGet: async keys => keys.map(k => [k, store.has(k) ? store.get(k) : null]),
  };
  let performCalls = 0;
  const queue = loadModule('src/utils/backupQueue.js', {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    'react-native': {DeviceEventEmitter: {emit: (...a) => emitted.push(a)}, AppState: {addEventListener: () => ({remove() {}})}},
    '../services/backupService': {
      BACKUP_DIRTY_AT_KEY: 'backup.dirtyAt', BACKUP_FREQUENCY_KEY: 'backup.frequency',
      BACKUP_LAST_ATTEMPT_AT_KEY: 'backup.lastAttemptAt', BACKUP_SNAPSHOT_AT_KEY: 'backup.lastSnapshotAt',
      BACKUP_TIMES_PER_PERIOD_KEY: 'backup.timesPerPeriod',
      getActiveFirebaseUid: async () => 'u1',
      performBackup: async () => { performCalls += 1; throw new Error('Drive upload failed: 403 storageQuotaExceeded'); },
    },
    '../services/driveService': {ensureDriveScopesSilent: async () => {}, getDriveAccountEmail: () => 'a@b', hasDriveAccount: () => true},
    '../services/startupCoordinator': {BACKUP_RESTORE_PENDING_KEY: 'backup.restorePending'},
    './profileSetupGate': {getBackupProfileGateState: async () => ({ready: true})},
  });
  assert.equal(await queue.runScheduledBackupIfDue(), false);
  assert.equal(performCalls, 1); // the backup really ran and failed
  assert.deepEqual([...store.keys()].sort(), ['backup.dirtyAt', 'backup.enabled', 'backup.lastAttemptAt']);
  assert.equal(JSON.stringify(emitted).includes('403'), false);
});
