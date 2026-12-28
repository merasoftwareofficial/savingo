// Run: node --test __tests__/auth-no-wipe.node.cjs
// A rejected or unrenewable token must never clear local data (ledger list,
// backup settings, uid). Only the user's Logout clears storage.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const axios = require('axios');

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
    Object, String, Number, Boolean, Array, Math, Date, Promise, Error, JSON,
    setTimeout, clearTimeout, __DEV__: false,
    console: {...console, log: () => {}, warn: () => {}, error: () => {}},
  }, {filename});
  return module.exports;
}

const makeStore = initial => {
  const store = new Map(Object.entries(initial));
  return {
    store,
    AsyncStorage: {
      getItem: async key => (store.has(key) ? store.get(key) : null),
      setItem: async (key, value) => { store.set(key, String(value)); },
      removeItem: async key => { store.delete(key); },
    },
  };
};

function loadTokenManager({currentUser, stored = {}}) {
  const {store, AsyncStorage} = makeStore(stored);
  const tm = loadModule('../src/utils/tokenManager.js', {
    '@react-native-firebase/auth': {__esModule: true, default: () => ({currentUser})},
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    '../services/sessionService': {writeCachedSessionUser: async user => user},
    '../services/startupCoordinator': {clearStartupStateForLogout: async () => {}},
    '../services/ledgerDetailCache': {clearAllContactDetailCaches: () => {}},
    '../context/ChatStore': {chatStore: {reset: () => {}}},
  });
  return {tm, store};
}

function loadApi({refreshResult, authToken = 'session-token'}) {
  const calls = {refresh: 0};
  let current = authToken;
  const api = loadModule('../src/services/api.js', {
    axios: {__esModule: true, default: axios},
    '../utils/tokenManager': {
      // Like Firebase: after a forced refresh the cached token is the new one.
      getAuthToken: async () => current,
      refreshToken: async () => {
        calls.refresh += 1;
        if (refreshResult) current = refreshResult;
        return refreshResult;
      },
    },
    '../utils/perfLogger': {perfLog: () => {}, perfNow: () => Date.now()},
  }).default;
  return {api, calls};
}

const reply = (config, status) => {
  const response = {status, data: {status}, headers: {}, config};
  if (status >= 400) {
    return Promise.reject(Object.assign(new Error(String(status)), {config, response}));
  }
  return Promise.resolve(response);
};

test('api.js no longer imports any storage-clearing code', () => {
  const source = readFileSync(path.join(__dirname, '../src/services/api.js'), 'utf8');
  assert.equal(/clearStorageKeepingOnboarding|AsyncStorage/.test(source), false);
});

test('requests carry the live session token', async () => {
  const {api} = loadApi({refreshResult: null});
  const seen = [];
  api.defaults.adapter = config => {
    seen.push(config.headers.Authorization);
    return reply(config, 200);
  };
  await api.get('/users/bootstrap');
  assert.deepEqual(seen, ['Bearer session-token']);
});

test('401 is retried once with a fresh token', async () => {
  const {api, calls} = loadApi({refreshResult: 'fresh-token'});
  const seen = [];
  api.defaults.adapter = config => {
    seen.push(config.headers.Authorization);
    return reply(config, seen.length === 1 ? 401 : 200);
  };
  const response = await api.get('/users/bootstrap');
  assert.equal(response.status, 200);
  assert.equal(calls.refresh, 1);
  assert.deepEqual(seen, ['Bearer session-token', 'Bearer fresh-token']);
});

test('401 with a failed refresh only fails that request', async () => {
  const {api, calls} = loadApi({refreshResult: null});
  let hits = 0;
  api.defaults.adapter = config => { hits += 1; return reply(config, 401); };
  await assert.rejects(api.get('/users/bootstrap'), error => error.response.status === 401);
  assert.equal(calls.refresh, 1);
  assert.equal(hits, 1);
});

test('a second 401 after the retry is not retried again', async () => {
  const {api, calls} = loadApi({refreshResult: 'fresh-token'});
  let hits = 0;
  api.defaults.adapter = config => { hits += 1; return reply(config, 401); };
  await assert.rejects(api.get('/users/bootstrap'));
  assert.equal(calls.refresh, 1);
  assert.equal(hits, 2);
});

test('token comes from the Firebase session and is stored when it changes', async () => {
  const {tm, store} = loadTokenManager({
    currentUser: {getIdToken: async force => (force ? 'forced' : 'cached')},
    stored: {firebaseToken: 'old'},
  });
  assert.equal(await tm.getAuthToken(), 'cached');
  assert.equal(store.get('firebaseToken'), 'cached');
  assert.equal(await tm.refreshToken(), 'forced');
  assert.equal(store.get('firebaseToken'), 'forced');
});

test('a failed refresh returns null and leaves every key in place', async () => {
  const stored = {
    firebaseToken: 'old', firebaseUid: 'uid-1',
    ledgerContacts: '[{"recordID":"app_x"}]', 'backup.accountEmail': 'a@b.c',
  };
  const {tm, store} = loadTokenManager({
    currentUser: {getIdToken: async () => { throw new Error('network'); }},
    stored,
  });
  assert.equal(await tm.refreshToken(), null);
  assert.equal(await tm.getAuthToken(), 'old');
  assert.deepEqual(Object.fromEntries(store), stored);
});

test('without a session the stored token is used, a forced refresh gives null', async () => {
  const {tm} = loadTokenManager({currentUser: null, stored: {firebaseToken: 'old'}});
  assert.equal(await tm.getAuthToken(), 'old');
  assert.equal(await tm.refreshToken(), null);
});
