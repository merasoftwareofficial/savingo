// Run: node --test __tests__/tab-swipe.node.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const filename = path.join(__dirname, '../src/utils/tabSwipe.js');
const code = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
  filename, babelrc: false, configFile: false,
  plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
}).code;
const mod = {exports: {}};
vm.runInNewContext(code, {module: mod, exports: mod.exports});
const {isTabSwipe, shouldCaptureTabSwipe, resolveTabSwipeAxis, getSwipeDestination, getTabSwipeHintKey, isTabSwipeHintKey} = mod.exports;

test('gesture locks its initial axis until the finger lifts', () => {
  assert.equal(resolveTabSwipeAxis(null, {dx: 3, dy: 2}), null);
  const vertical = resolveTabSwipeAxis(null, {dx: 2, dy: 8});
  assert.equal(vertical, 'vertical');
  assert.equal(resolveTabSwipeAxis(vertical, {dx: 100, dy: 12}), 'vertical');
  const horizontal = resolveTabSwipeAxis(null, {dx: -8, dy: 2});
  assert.equal(horizontal, 'horizontal');
  assert.equal(resolveTabSwipeAxis(horizontal, {dx: -30, dy: 100}), 'horizontal');
  assert.equal(resolveTabSwipeAxis(null, {dx: 12, dy: 10}), 'vertical');
  assert.equal(resolveTabSwipeAxis(null, {dx: 20, dy: 0, numberActiveTouches: 2}), 'vertical');
  assert.equal(resolveTabSwipeAxis(null, {dx: 10, dy: 1}), 'horizontal');
});

test('swipes follow the visible tab order in both directions without wrapping', () => {
  assert.equal(getSwipeDestination('Dashboard', -100), 'Accounts');
  assert.equal(getSwipeDestination('Accounts', -100), 'Ledger');
  assert.equal(getSwipeDestination('Ledger', -100), 'More');
  assert.equal(getSwipeDestination('More', 100), 'Ledger');
  assert.equal(getSwipeDestination('Ledger', 100), 'Accounts');
  assert.equal(getSwipeDestination('Accounts', 100), 'Dashboard');
  assert.equal(getSwipeDestination('Dashboard', 100), null);
  assert.equal(getSwipeDestination('More', -100), null);
  assert.equal(getSwipeDestination('AccountDetail', -100), null);
});

test('taps, vertical scrolls, diagonal movements and multi-touch do not switch tabs', () => {
  assert.equal(isTabSwipe({dx: 10, dy: 2}), false);
  assert.equal(isTabSwipe({dx: 60, dy: 100}), false);
  assert.equal(isTabSwipe({dx: 60, dy: 40}), false);
  assert.equal(isTabSwipe({dx: 100, dy: 0, numberActiveTouches: 2}), false);
  assert.equal(isTabSwipe({dx: -80, dy: 10}), true);
  assert.equal(isTabSwipe({dx: 80, dy: -10}), true);
});

test('new feature hint is separate per user and only hint keys survive logout/restore', () => {
  const a = getTabSwipeHintKey('user-A');
  const b = getTabSwipeHintKey('user-B');
  assert.notEqual(a, b);
  const keys = [a, b, 'firebaseUid', 'accessToken', 'home_default_tab'];
  assert.deepEqual(keys.filter(isTabSwipeHintKey), [a, b]);
  assert.deepEqual(keys.filter(key => !isTabSwipeHintKey(key)), ['firebaseUid', 'accessToken', 'home_default_tab']);
});

test('short drags and quick flicks work without a long swipe', () => {
  assert.equal(shouldCaptureTabSwipe({dx: 12, dy: 3}), true);
  assert.equal(isTabSwipe({dx: 12, dy: 3}), false);
  assert.equal(isTabSwipe({dx: 28, dy: 8}), true);
  assert.equal(isTabSwipe({dx: -28, dy: 8}), true);
  assert.equal(isTabSwipe({dx: 20, dy: 3, vx: 0.5}), true);
  assert.equal(isTabSwipe({dx: -20, dy: 3, vx: -0.5}), true);
  assert.equal(isTabSwipe({dx: 20, dy: 3, vx: 0.1}), false);
  assert.equal(isTabSwipe({dx: 20, dy: 3, vx: -0.5}), false);
  assert.equal(shouldCaptureTabSwipe({dx: 15, dy: 25}), false);
  assert.equal(shouldCaptureTabSwipe({dx: 15, dy: 0, numberActiveTouches: 2}), false);
});

test('actual logout cleanup preserves seen hints for all users but removes credentials', async () => {
  const hint = getTabSwipeHintKey('user-A');
  const otherHint = getTabSwipeHintKey('user-B');
  const store = new Map([[hint, 'true'], [otherHint, 'true'], ['firebaseUid', 'user-A'], ['accessToken', 'secret']]);
  const storage = {
    getAllKeys: async () => [...store.keys()],
    multiRemove: async keys => keys.forEach(key => store.delete(key)),
  };
  const cleanupFile = path.join(__dirname, '../src/services/localOnboardingStorage.js');
  const cleanupCode = babel.transformSync(fs.readFileSync(cleanupFile, 'utf8'), {
    filename: cleanupFile, babelrc: false, configFile: false,
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
  }).code;
  const cleanupModule = {exports: {}};
  vm.runInNewContext(cleanupCode, {module: cleanupModule, exports: cleanupModule.exports,
    require: key => {
      if (key === '@react-native-async-storage/async-storage') return {__esModule: true, default: storage};
      if (key === '../utils/tabSwipe') return mod.exports;
      throw new Error('Unexpected import: ' + key);
    },
  });
  await cleanupModule.exports.clearStorageKeepingOnboarding();
  assert.equal(store.get(hint), 'true');
  assert.equal(store.get(otherHint), 'true');
  assert.equal(store.has('firebaseUid'), false);
  assert.equal(store.has('accessToken'), false);
  await cleanupModule.exports.clearStorageKeepingOnboarding();
  assert.equal(store.size, 2);
});
