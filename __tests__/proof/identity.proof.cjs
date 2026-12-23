// Proof: how the app reads the server users-by-phones answer (app.md P2/P3).
// Run (from Frontend/): node --test __tests__/proof/identity.proof.cjs
// PROOF FILE: tests PASS while the problem exists; flip them when item 13 is fixed.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const FRONTEND = path.join(__dirname, '../..');
const r = createRequire(path.join(FRONTEND, 'package.json'));
const babel = r('@babel/core');
const load = rel => {
  const filename = path.join(FRONTEND, rel);
  const code = babel.transformSync(readFileSync(filename, 'utf8'), {filename, babelrc: false, configFile: false,
    plugins: [r.resolve('@babel/plugin-transform-modules-commonjs')]}).code;
  const module = {exports: {}};
  vm.runInNewContext(code, {module, exports: module.exports, require: () => { throw new Error('no deps'); },
    Object, String, Number, Array, Map, Set, Boolean}, {filename});
  return module.exports;
};
const rec = load('src/services/appUserRecognition.js');
const RAJU_OLD = '9811111111', RAJU_NEW = '9722222222';
// Shapes exactly as backend routes/auth.js users-by-phones builds them.
const numberChanged = {userId: 'RAJU', firebaseUid: 'RAJU', mobile: '+91' + RAJU_NEW, normalizedMobile: RAJU_NEW,
  status: 'number_changed', queriedPhone: RAJU_OLD, currentPhone: '+91' + RAJU_NEW, oldPhone: RAJU_OLD};
const vikas = {userId: 'VIKAS', firebaseUid: 'VIKAS', mobile: '+91' + RAJU_OLD, normalizedMobile: RAJU_OLD,
  status: 'app_user', queriedPhone: RAJU_OLD, currentPhone: '+91' + RAJU_OLD};

test('A: Raju changed number, old number unused -> phone-book "Raju 98111" finds nobody (Invite shown)', () => {
  const map = rec.buildUsersByPhoneMap([numberChanged]);
  assert.equal(rec.pickMatchedUserForPhones(map, [RAJU_OLD]), null);
});
test('B: old number now Vikas -> phone-book "Raju 98111" is matched to Vikas; Raju answer ignored', () => {
  const map = rec.buildUsersByPhoneMap([numberChanged, vikas]);
  assert.equal(rec.pickMatchedUserForPhones(map, [RAJU_OLD]).user.userId, 'VIKAS');
});
test('C: "Number changed: now on ..." label can only show if the phone book already has the NEW number', () => {
  const map = rec.buildUsersByPhoneMap([numberChanged]);
  assert.equal(rec.pickMatchedUserForPhones(map, [RAJU_NEW]).user.status, 'number_changed');
});
