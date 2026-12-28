// Run: node --test __tests__/ledger-contact-store.node.cjs
// The Ledger list lives in ledgerDB (ledger_contacts). Runs the real
// ledgerDatabase.js SQL on node:sqlite.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const {DatabaseSync} = require('node:sqlite');

function loadModule(relPath, deps) {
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
    Object, String, Number, Boolean, Array, Math, Date, Promise, Error, JSON, Map, Set,
    setTimeout, clearTimeout,
    console: {...console, log: () => {}, warn: () => {}},
  }, {filename});
  return module.exports;
}

// react-native-quick-sqlite on top of node:sqlite.
const quickSqlite = files => ({
  open: ({name}) => {
    if (!files.has(name)) files.set(name, new DatabaseSync(':memory:'));
    const db = files.get(name);
    return {
      execute: (sql, params = []) => {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) {
          db.exec(sql);
          return {rows: {_array: []}, rowsAffected: 0};
        }
        const statement = db.prepare(sql);
        if (/^\s*(SELECT|PRAGMA)/i.test(sql)) {
          return {rows: {_array: statement.all(...params).map(row => ({...row}))}, rowsAffected: 0};
        }
        const result = statement.run(...params);
        return {rows: {_array: []}, rowsAffected: Number(result.changes || 0)};
      },
      close: () => {},
    };
  },
});

function setup({legacy = {}, conversations = [], latest = {}, selfUid = 'me', preInit = true} = {}) {
  const setupCalls = {count: 0};
  const files = new Map();
  const store = new Map(Object.entries(legacy));
  const AsyncStorage = {
    getItem: async key => (store.has(key) ? store.get(key) : null),
    setItem: async (key, value) => { store.set(key, String(value)); },
  };
  const parchiiPayload = loadModule('../src/utils/parchiiPayload.js', {});
  const ledgerDb = loadModule('../src/services/ledgerDatabase.js', {
    'react-native-quick-sqlite': quickSqlite(files),
    './mediaStorageService': {deleteLocalMedia: () => {}},
    '../utils/parchiiPayload': parchiiPayload,
  });
  if (preInit) ledgerDb.initLedgerDatabase();
  const identityService = loadModule('../src/services/ledgerChatIdentityService.js', {});
  const contactStore = loadModule('../src/services/ledgerContactStore.js', {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    '@react-native-firebase/auth': {__esModule: true, default: () => ({currentUser: selfUid ? {uid: selfUid} : null})},
    './ledgerDatabase': ledgerDb,
    './chatDatabase': {getConversations: () => conversations, getLatestMessagePerUser: () => latest},
    './dbLifecycleManager': {ensureLedgerFeatureDatabasesReady: () => {
      setupCalls.count += 1;
      ledgerDb.initLedgerDatabase();
    }},
    './ledgerChatIdentityService': identityService,
  });
  const sql = (query, params = []) => files.get('ledgerDB.db').prepare(query).all(...params).map(r => ({...r}));
  return {ledgerDb, contactStore, store, sql, files, setupCalls};
}

const entry = (_sql, ctx, recordId, amount = 10) =>
  ctx.files.get('ledgerDB.db').prepare(
    `INSERT INTO ledger_transactions (contact_record_id, amount, type, transaction_date, created_at)
     VALUES (?, ?, 'paid', 1, 1)`,
  ).run(recordId, amount);

const ids = list => list.map(c => c.recordID).sort();

test('first use imports the old AsyncStorage list and its pins', async () => {
  const ctx = setup({legacy: {
    ledgerContacts: JSON.stringify([
      {recordID: 'app_A', userId: 'A', displayName: 'Deep'},
      {recordID: 'dev1', displayName: 'Shop'},
    ]),
    pinnedLedgerContactIds: JSON.stringify(['dev1']),
  }});
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_A', 'dev1']);
  assert.deepEqual([...await ctx.contactStore.readPinnedLedgerContactIds()], ['dev1']);
});

test('contacts lost from the list come back from their entries, saved name or chat', async () => {
  const ctx = setup({
    legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_A', userId: 'A'}])},
    conversations: [
      {conversation_id: 'me_M', other_user_id: 'M', other_user_name: 'Lakhwinder', other_user_phone: '98'},
      {conversation_id: 'me_Q', other_user_id: 'Q', other_user_name: 'No messages'},
      {conversation_id: 'other_Z', other_user_id: 'Z', other_user_name: 'Previous user chat'},
    ],
    latest: {M: {timestamp: 5}, Z: {timestamp: 6}},
  });
  ctx.ledgerDb.setContactName('app_S', 'Sunny');
  entry(ctx.sql, ctx, 'app_J');
  const list = await ctx.contactStore.readLedgerContacts();
  assert.deepEqual(ids(list), ['app_A', 'app_J', 'app_M', 'app_S']);
  const mamu = list.find(c => c.recordID === 'app_M');
  assert.equal(mamu.displayName, 'Lakhwinder');
  assert.equal(mamu.userId, 'M');
  assert.equal(mamu.lastChatActivityAt, 5);
});

test('an id change moves the contact\'s entries, name and pin with it', async () => {
  const ctx = setup({legacy: {
    ledgerContacts: JSON.stringify([{recordID: 'dev7', displayName: 'Mamu'}]),
    pinnedLedgerContactIds: JSON.stringify(['dev7']),
  }});
  entry(ctx.sql, ctx, 'dev7', 50);
  ctx.ledgerDb.setContactName('dev7', 'Mamu');
  await ctx.contactStore.readLedgerContacts();
  // Mamu installs the app: the same contact now has a user id.
  await ctx.contactStore.saveLedgerContacts([{recordID: 'dev7', userId: 'U7', isAppUser: 1}]);
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_U7']);
  assert.equal(ctx.sql('SELECT COUNT(*) n FROM ledger_transactions WHERE contact_record_id = ?', ['app_U7'])[0].n, 1);
  assert.equal(ctx.sql('SELECT COUNT(*) n FROM ledger_transactions WHERE contact_record_id = ?', ['dev7'])[0].n, 0);
  assert.equal(ctx.ledgerDb.getContactName('app_U7'), 'Mamu');
  assert.deepEqual([...await ctx.contactStore.readPinnedLedgerContactIds()], ['app_U7']);
});

test('two writers with stale lists never drop each other\'s contacts', async () => {
  const ctx = setup();
  const staleA = await ctx.contactStore.readLedgerContacts();
  const staleB = await ctx.contactStore.readLedgerContacts();
  await ctx.contactStore.saveLedgerContacts([...staleA, {recordID: 'app_X', userId: 'X'}]);
  await ctx.contactStore.saveLedgerContacts([...staleB, {recordID: 'app_Y', userId: 'Y'}]);
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_X', 'app_Y']);
});

test('two rows of the same user merge into one, keeping all entries', async () => {
  const ctx = setup({legacy: {ledgerContacts: JSON.stringify([
    {recordID: 'dev1', displayName: 'Jasmeet'},
    {recordID: 'app_J', userId: 'J', displayName: 'Jasmeet N'},
  ])}});
  entry(ctx.sql, ctx, 'dev1', 20);
  entry(ctx.sql, ctx, 'app_J', 30);
  await ctx.contactStore.readLedgerContacts();
  await ctx.contactStore.saveLedgerContacts([{recordID: 'dev1', userId: 'J'}]);
  const list = await ctx.contactStore.readLedgerContacts();
  assert.deepEqual(ids(list), ['app_J']);
  assert.equal(ctx.sql("SELECT SUM(amount) s FROM ledger_transactions WHERE contact_record_id = 'app_J'")[0].s, 50);
});

test('Delete removes the contact for good; drafts never appear', async () => {
  const ctx = setup({legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_D', userId: 'D'}])}});
  ctx.ledgerDb.setContactName('app_D', 'Del');
  entry(ctx.sql, ctx, 'app_D');
  await ctx.contactStore.readLedgerContacts();
  ctx.ledgerDb.deleteContactAndTransactions('app_D');
  await ctx.contactStore.deleteLedgerContact('app_D');
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), []);
});

test('a lost AsyncStorage list does not touch the stored list', async () => {
  const ctx = setup({legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_A', userId: 'A'}])}});
  await ctx.contactStore.readLedgerContacts();
  ctx.store.clear(); // the old api.js wipe
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_A']);
});

test('updates only touch contacts already in the list', async () => {
  const ctx = setup({legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_A', userId: 'A', appInstallState: 'uninstalled'}])}});
  assert.equal(await ctx.contactStore.updateLedgerContact('app_A', {appInstallState: 'installed'}), true);
  assert.equal(await ctx.contactStore.updateLedgerContact('app_NEW', {appInstallState: 'installed'}), false);
  const list = await ctx.contactStore.readLedgerContacts();
  assert.deepEqual(ids(list), ['app_A']);
  assert.equal(list[0].appInstallState, 'installed');
});

test('saving keeps the first addedAt and the latest chat time; screen-only fields are not stored', async () => {
  const ctx = setup();
  await ctx.contactStore.saveLedgerContacts([{recordID: 'app_A', userId: 'A', addedAt: 100, lastChatActivityAt: 5}]);
  await ctx.contactStore.saveLedgerContacts([{recordID: 'app_A', userId: 'A', addedAt: 0, lastChatActivityAt: 3, savedName: 'x', silent: true}]);
  const [contact] = await ctx.contactStore.readLedgerContacts();
  assert.equal(contact.addedAt, 100);
  assert.equal(contact.lastChatActivityAt, 5);
  assert.equal('savedName' in contact || 'silent' in contact, false);
});

test('logout clears the list; a restored pre-table backup is imported again', async () => {
  const ctx = setup({legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_A', userId: 'A'}])}});
  await ctx.contactStore.readLedgerContacts();
  await ctx.ledgerDb.clearAllLedgerData();
  ctx.store.set('ledgerContacts', JSON.stringify([{recordID: 'app_B', userId: 'B'}]));
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_B']);
});

test('without a signed-in uid chats are not imported yet; the next call finishes', async () => {
  const conversations = [{conversation_id: 'me_M', other_user_id: 'M', other_user_name: 'Mamu'}];
  const ctx = setup({selfUid: '', conversations, latest: {M: {timestamp: 1}}});
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), []);
  ctx.store.set('firebaseUid', 'me');
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_M']);
});

test('after the first use, store calls do not rerun the database setup', async () => {
  const ctx = setup({legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_A', userId: 'A'}])}});
  await ctx.contactStore.readLedgerContacts();
  const afterFirstUse = ctx.setupCalls.count;
  for (let i = 0; i < 20; i += 1) {
    await ctx.contactStore.readLedgerContacts();
    await ctx.contactStore.saveLedgerContacts([{recordID: 'app_A', userId: 'A', lastChatActivityAt: i + 1}]);
    await ctx.contactStore.updateLedgerContact('app_A', {appInstallState: 'installed'});
    await ctx.contactStore.readPinnedLedgerContactIds();
  }
  assert.equal(ctx.setupCalls.count, afterFirstUse);
});

test('a database without the list tables (new install or just restored) is set up on first use', async () => {
  const ctx = setup({preInit: false, legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_A', userId: 'A'}])}});
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_A']);
  assert.ok(ctx.setupCalls.count >= 1);
});

test('a restored pre-table database file is set up and imported again', async () => {
  const ctx = setup({legacy: {ledgerContacts: JSON.stringify([{recordID: 'app_A', userId: 'A'}])}});
  await ctx.contactStore.readLedgerContacts();
  // Restore swaps in an old ledgerDB file: no list tables at all.
  const db = ctx.files.get('ledgerDB.db');
  db.exec('DROP TABLE ledger_contacts; DROP TABLE ledger_meta;');
  ctx.store.set('ledgerContacts', JSON.stringify([{recordID: 'app_B', userId: 'B'}]));
  const before = ctx.setupCalls.count;
  assert.deepEqual(ids(await ctx.contactStore.readLedgerContacts()), ['app_B']);
  assert.ok(ctx.setupCalls.count > before);
});
