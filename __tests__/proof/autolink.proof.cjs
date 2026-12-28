// Proof (app.md P6): when B opens a phone-book khata whose number is now an app user, the khata is linked
// silently; LedgerScreen saves it as app_<uid> without the old id, so the store keeps the entries on the old
// phone-book row and a second, empty linked khata appears. PASSES while the problem exists (flip with items 16/17).
// Run (from Frontend/): node --test __tests__/proof/autolink.proof.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const {DatabaseSync} = require('node:sqlite');
const FRONTEND = path.join(__dirname, '../..');
const r = createRequire(path.join(FRONTEND, 'package.json'));
const babel = r('@babel/core');
const load = (rel, deps = {}) => {
  const filename = path.join(FRONTEND, rel);
  const code = babel.transformSync(readFileSync(filename, 'utf8'), {filename, babelrc: false, configFile: false,
    plugins: [r.resolve('@babel/plugin-transform-modules-commonjs')]}).code;
  const module = {exports: {}};
  vm.runInNewContext(code, {module, exports: module.exports, require: k => { if (!(k in deps)) throw new Error('import ' + k); return deps[k]; },
    Object, String, Number, Boolean, Array, Math, Date, Promise, Error, JSON, Map, Set, setTimeout, clearTimeout,
    console: {...console, log() {}, warn() {}}}, {filename});
  return module.exports;
};
const quick = dbs => ({open: ({name}) => {
  if (!dbs.has(name)) dbs.set(name, new DatabaseSync(':memory:'));
  const db = dbs.get(name);
  return {execute: (sql, p = []) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) { db.exec(sql); return {rows: {_array: []}, rowsAffected: 0}; }
    const st = db.prepare(sql);
    if (/^\s*(SELECT|PRAGMA)/i.test(sql)) return {rows: {_array: st.all(...p).map(x => ({...x}))}, rowsAffected: 0};
    return {rows: {_array: []}, rowsAffected: Number(st.run(...p).changes || 0)};
  }, close() {}};
}});
function setup() {
  const dbs = new Map(); const store = new Map();
  const AS = {getItem: async k => store.get(k) ?? null, setItem: async (k, v) => { store.set(k, String(v)); }};
  const ledgerDb = load('src/services/ledgerDatabase.js', {
    'react-native-quick-sqlite': quick(dbs),
    './mediaStorageService': {deleteLocalMedia: () => {}},
    '../utils/parchiiPayload': load('src/utils/parchiiPayload.js', {}),
  });
  ledgerDb.initLedgerDatabase();
  const contactStore = load('src/services/ledgerContactStore.js', {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AS},
    '@react-native-firebase/auth': {__esModule: true, default: () => ({currentUser: {uid: 'me'}})},
    './ledgerDatabase': ledgerDb,
    './chatDatabase': {getConversations: () => [], getLatestMessagePerUser: () => ({})},
    './dbLifecycleManager': {ensureLedgerFeatureDatabasesReady: () => ledgerDb.initLedgerDatabase()},
    './ledgerChatIdentityService': load('src/services/ledgerChatIdentityService.js', {}),
  });
  const sql = q => dbs.get('ledgerDB.db').prepare(q).all().map(x => ({...x}));
  return {ledgerDb, contactStore, sql, dbs};
}
test('linking a phone-book khata through LedgerScreen leaves entries on the old row (two khatas)', async () => {
  const {contactStore, sql, dbs} = setup();
  await contactStore.saveLedgerContacts([{recordID: 'dev1', displayName: 'Sunny', phoneNumbers: [{number: '9870000000'}]}]);
  dbs.get('ledgerDB.db').prepare(`INSERT INTO ledger_transactions (contact_record_id, amount, type, transaction_date, created_at)
    VALUES ('dev1', 5000, 'paid', 1, 1)`).run();
  // What handleAddContact saves after emitInstalledContactRecovery: recordID canonicalised, raw id gone.
  await contactStore.saveLedgerContacts([{recordID: 'app_SUNNY', userId: 'SUNNY', isAppUser: 1, displayName: 'Sunny',
    phoneNumbers: [{number: '9870000000'}]}]);
  const list = (await contactStore.readLedgerContacts()).map(c => c.recordID).sort();
  const entries = sql('SELECT contact_record_id FROM ledger_transactions').map(x => x.contact_record_id);
  assert.deepEqual(list, ['app_SUNNY', 'dev1']); // two khatas
  assert.deepEqual(entries, ['dev1']);           // hisaab stays on the phone-book khata
});
