// Run: node --test __tests__/settings-sync.node.cjs
// User settings survive logout and uninstall via settings_<uid>.json in Drive appData.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

function load({uid = 'uid-A', driveDown = false} = {}) {
  const store = new Map();
  const fs = new Map();
  const drive = new Map(); // id -> {name, content}
  const calls = {signIn: 0, uploads: 0, creates: 0, events: 0};
  let nextId = 1;
  const AsyncStorage = {
    getItem: async key => (store.has(key) ? store.get(key) : null),
    setItem: async (key, value) => { store.set(key, String(value)); },
    multiGet: async keys => keys.map(key => [key, store.has(key) ? store.get(key) : null]),
    multiSet: async pairs => pairs.forEach(([key, value]) => store.set(key, String(value))),
    multiRemove: async keys => keys.forEach(key => store.delete(key)),
  };
  const RNFS = {
    CachesDirectoryPath: '/cache',
    exists: async p => fs.has(p),
    mkdir: async p => { fs.set(p, '<dir>'); },
    writeFile: async (p, content) => { fs.set(p, content); },
    readFile: async p => fs.get(p),
    unlink: async p => { fs.delete(p); },
  };
  const ctx = {drive, driveDown};
  const driveService = {
    ensureDriveScopesSilent: async () => { calls.signIn += 1; return true; },
    listAppDataFiles: async name => {
      if (ctx.driveDown) throw new Error('Drive API error: 503');
      return [...drive.entries()].filter(([, f]) => f.name === name).map(([id, f]) => ({id, name: f.name}));
    },
    downloadAppDataFile: async (id, dest) => {
      if (ctx.driveDown) throw new Error('Drive download failed: 503');
      fs.set(dest, drive.get(id).content);
    },
    uploadAppDataFile: async ({filePath, fileName, existingFileId}) => {
      if (ctx.driveDown) throw new Error('Drive API error: 503');
      calls.uploads += 1;
      if (existingFileId) {
        if (!drive.has(existingFileId)) throw new Error('Missing resumable upload URL');
        drive.set(existingFileId, {name: fileName, content: fs.get(filePath)});
        return {id: existingFileId};
      }
      calls.creates += 1;
      const id = `f${nextId++}`;
      drive.set(id, {name: fileName, content: fs.get(filePath)});
      return {id};
    },
  };
  const deps = {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    'react-native-fs': {__esModule: true, default: RNFS},
    './driveService': driveService,
    './backupRestoreEvents': {publishBackupRestored: () => { calls.events += 1; }},
    './startupCoordinator': {BACKUP_RESTORE_PENDING_KEY: 'backup.restorePending'},
    './settingsSyncKeys': compile('settingsSyncKeys.js', {}),
  };
  const settingsSync = compile('settingsSync.js', deps);
  if (uid) store.set('firebaseUid', uid);
  const putRemote = (forUid, settings) => {
    const id = `f${nextId++}`;
    drive.set(id, {name: `settings_${forUid}.json`, content: JSON.stringify({version: 1, uid: forUid, settings})});
    return id;
  };
  const remoteOf = forUid => {
    const file = [...drive.values()].find(f => f.name === `settings_${forUid}.json`);
    return file ? JSON.parse(file.content).settings : null;
  };
  return {s: settingsSync, store, drive, calls, ctx, putRemote, remoteOf};
}

function compile(file, deps) {
  const filename = path.join(__dirname, '../src/services', file);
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
    Object, String, Number, Boolean, Array, JSON, Math, Date, Promise, Error,
    setTimeout, clearTimeout, console: {...console, warn: () => {}},
  }, {filename});
  return module.exports;
}

const plain = value => JSON.parse(JSON.stringify(value));

test('uninstall / new phone: login brings back every saved setting', async () => {
  const t = load();
  t.putRemote('uid-A', {'backup.enabled': 'false', 'backup.versionCount': '3', 'app.colorScheme.v1': 'dark', 'home_default_tab': 'Ledger', 'home_default_tab.autoMigrated.v1': 'true'});
  t.store.set('backup.enabled', 'true'); // login default
  t.store.set('monthStartDay', '1');      // not in the saved file -> removed (mirror)
  const result = await t.s.applyRemoteSettingsForLogin();
  assert.equal(result.status, 'applied');
  assert.equal(t.store.get('backup.enabled'), 'false');
  assert.equal(t.store.get('backup.versionCount'), '3');
  assert.equal(t.store.get('app.colorScheme.v1'), 'dark');
  assert.equal(t.store.get('home_default_tab'), 'Ledger');
  assert.equal(t.store.has('monthStartDay'), false);
  assert.equal(t.store.get('settingsSync.readyUid'), 'uid-A');
  assert.equal(t.calls.events, 1);
  assert.equal(t.calls.uploads, 0);
});

test('login with no saved file yet changes nothing, so a zip restore still decides', async () => {
  const t = load();
  t.store.set('backup.enabled', 'true');
  assert.equal((await t.s.applyRemoteSettingsForLogin()).status, 'no_remote');
  assert.equal(t.store.has('settingsSync.readyUid'), false);
  assert.equal(t.calls.uploads, 0);
  assert.deepEqual(plain(await t.s.readSettingsToKeepOnRestore()), []);
});

test('after logout clear(): nothing is uploaded over the saved settings', async () => {
  const t = load({uid: null});
  t.putRemote('uid-A', {'backup.enabled': 'false'});
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'no_user');
  // Same user logs in again: login defaults must not replace the Drive copy.
  t.store.set('firebaseUid', 'uid-A');
  t.store.set('backup.enabled', 'true');
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'applied');
  assert.equal(t.remoteOf('uid-A')['backup.enabled'], 'false');
  assert.equal(t.store.get('backup.enabled'), 'false');
  assert.equal(t.calls.uploads, 0);
});

test('a Drive error is never treated as "no file": nothing is uploaded', async () => {
  const t = load({driveDown: true});
  t.store.set('backup.enabled', 'true');
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'error');
  assert.equal((await t.s.applyRemoteSettingsForLogin()).status, 'error');
  t.ctx.driveDown = false;
  assert.equal(t.calls.uploads, 0);
});

test('first sync of an existing user uploads local settings, but never while restore is pending', async () => {
  const t = load();
  t.store.set('backup.frequency', 'weekly');
  t.store.set('backup.restorePending', 'true');
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'restore_pending');
  assert.equal(t.calls.uploads, 0);
  t.store.set('backup.restorePending', 'false');
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'uploaded');
  assert.equal(t.remoteOf('uid-A')['backup.frequency'], 'weekly');
});

test('unchanged settings make no network call; a change is uploaded to the same file', async () => {
  const t = load();
  t.store.set('backup.enabled', 'false');
  await t.s.syncSettingsIfChanged();
  const signInsAfterFirst = t.calls.signIn;
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'unchanged');
  assert.equal(t.calls.signIn, signInsAfterFirst);
  t.store.set('notificationSettings', '{"a":1}');
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'uploaded');
  assert.equal(t.calls.creates, 1);
  assert.equal(t.remoteOf('uid-A').notificationSettings, '{"a":1}');
});

test('stale cached file id falls back to the file found by name (no duplicate)', async () => {
  const t = load();
  const id = t.putRemote('uid-A', {'backup.enabled': 'true'});
  await t.s.applyRemoteSettingsForLogin();
  t.store.set('settingsSync.fileId', 'deleted-id');
  t.store.set('backup.enabled', 'false');
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'uploaded');
  assert.equal(t.drive.size, 1);
  assert.equal(t.store.get('settingsSync.fileId'), id);
  assert.equal(t.remoteOf('uid-A')['backup.enabled'], 'false');
});

test('same-device re-login keeps a change that was not uploaded yet', async () => {
  const t = load();
  t.putRemote('uid-A', {'app.colorScheme.v1': 'light'});
  await t.s.applyRemoteSettingsForLogin();
  t.store.set('app.colorScheme.v1', 'dark');
  assert.equal((await t.s.applyRemoteSettingsForLogin()).status, 'uploaded');
  assert.equal(t.store.get('app.colorScheme.v1'), 'dark');
  assert.equal(t.remoteOf('uid-A')['app.colorScheme.v1'], 'dark');
});

test('another user on the same phone gets their own settings; first user file untouched', async () => {
  const t = load();
  t.putRemote('uid-A', {'app.colorScheme.v1': 'dark'});
  t.putRemote('uid-B', {'app.colorScheme.v1': 'light'});
  await t.s.applyRemoteSettingsForLogin();
  t.store.set('firebaseUid', 'uid-B');
  assert.equal((await t.s.syncSettingsIfChanged()).status, 'applied');
  assert.equal(t.store.get('app.colorScheme.v1'), 'light');
  assert.equal(t.remoteOf('uid-A')['app.colorScheme.v1'], 'dark');
});

test('restore keeps synced settings only when this device is synced for the user', async () => {
  const t = load();
  t.putRemote('uid-A', {'backup.versionCount': '3'});
  await t.s.applyRemoteSettingsForLogin();
  assert.deepEqual(plain(await t.s.readSettingsToKeepOnRestore()), [['backup.versionCount', '3']]);
  t.store.set('firebaseUid', 'uid-B');
  assert.deepEqual(plain(await t.s.readSettingsToKeepOnRestore()), []);
});

test('data-bound keys are never synced', async () => {
  const t = load();
  t.store.set('app.strictEco.enabled', 'false');
  t.store.set('earningShowTransferEntries_3', 'true');
  t.store.set('pinnedLedgerContactIds', '["x"]');
  t.store.set('monthStartDay', '5');
  await t.s.syncSettingsIfChanged();
  assert.deepEqual(plain(t.remoteOf('uid-A')), {monthStartDay: '5'});
});

test('logout flush waits at most a few seconds', async () => {
  const t = load();
  t.store.set('monthStartDay', '7');
  const result = await t.s.flushSettingsSyncForLogout();
  assert.equal(result.status, 'uploaded');
  assert.equal(t.remoteOf('uid-A').monthStartDay, '7');
});
