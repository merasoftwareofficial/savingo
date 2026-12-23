// Proof (app.md P4): Sandeep (uid S) and Amit (uid A) swapped numbers; Sandeep messages from 9356, which B's phone
// book saves as "Amit". The stored displayName of Sandeep's khata becomes "Amit" and both numbers pile up. The VISIBLE
// name stays, because list, chat header and notifications prefer the saved name (contact_names). PASSES while true.
// Run (from Frontend/): node --test __tests__/proof/name-swap.proof.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const FRONTEND = path.join(__dirname, '../..');
const r = createRequire(path.join(FRONTEND, 'package.json'));
const babel = r('@babel/core');
const deep = () => new Proxy(function () {}, {get: (t, k) => (k === '__esModule' ? false : k === 'then' ? undefined : deep()), apply: () => deep()});
test('incoming message from a swapped number: stored displayName follows the phone book', async () => {
  const filename = path.join(FRONTEND, 'src/services/messagingService.js');
  const src = readFileSync(filename, 'utf8') + '\nexport const __upsert = upsertLedgerContactByUser;\n';
  const code = babel.transformSync(src, {filename, babelrc: false, configFile: false,
    plugins: [r.resolve('@babel/plugin-transform-modules-commonjs')]}).code;
  let list = [
    {recordID: 'app_S', userId: 'S', isAppUser: 1, displayName: 'Sandeep', phoneNumbers: [{number: '9256537003'}]},
    {recordID: 'app_A', userId: 'A', isAppUser: 1, displayName: 'Amit', phoneNumbers: [{number: '9356393094'}]},
  ];
  const store = new Map([['ledgerDeviceContacts', JSON.stringify([
    {displayName: 'Sandeep', phoneNumbers: [{number: '+91 92565 37003'}]},
    {displayName: 'Amit', phoneNumbers: [{number: '+91 93563 93094'}]},
  ])]]);
  const AS = {getItem: async k => store.get(k) ?? null, setItem: async (k, v) => store.set(k, v),
    getAllKeys: async () => [...store.keys()], multiGet: async ks => ks.map(k => [k, store.get(k) ?? null])};
  const deps = {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AS},
    '@react-native-firebase/auth': {__esModule: true, default: () => ({currentUser: {uid: 'B'}})},
    './ledgerContactStore': {readLedgerContacts: async () => list.map(c => ({...c})),
      saveLedgerContacts: async next => { list = next.map(c => ({...c})); return true; }},
    'react-native': {DeviceEventEmitter: {emit() {}, addListener: () => ({remove() {}})}, AppState: {currentState: 'active', addEventListener: () => ({remove() {}})}, Platform: {OS: 'android'}, NativeModules: {}},
  };
  const module = {exports: {}};
  vm.runInNewContext(code, {module, exports: module.exports,
    require: k => (k in deps ? deps[k] : deep()),
    Object, String, Number, Boolean, Array, Math, Date, Promise, Error, JSON, Map, Set, RegExp, setTimeout, clearTimeout, setInterval, clearInterval,
    console: {...console, log() {}, warn() {}, error() {}}}, {filename});
  await module.exports.__upsert('S', 'Sandeep', {senderPhone: '+919356393094', phoneCandidates: ['+919356393094']});
  const s = list.find(c => c.userId === 'S');
  assert.equal(s.displayName, 'Amit');
  assert.deepEqual(s.phoneNumbers.map(p => p.number), ['9256537003', '9356393094']);
});
