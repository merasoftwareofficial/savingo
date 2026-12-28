// Run: node --test __tests__/ledger-talk-ssot.node.cjs
// Verifies Ledger Talk SSOT invariants: single-pass balance & running balance,
// WeakMap-cached timeline formatters/slip deduplication, and zero-churn drag selection.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const {DatabaseSync} = require('node:sqlite');

function loadModule(relPath, deps = {}) {
  const filename = path.join(__dirname, relPath);
  const code = babel.transformSync(readFileSync(filename, 'utf8'), {
    filename,
    babelrc: false,
    configFile: false,
    plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
  }).code;
  const module = {exports: {}};
  vm.runInNewContext(
    code,
    {
      module,
      exports: module.exports,
      require: key => {
        if (!(key in deps)) throw new Error('Unexpected import: ' + key);
        return deps[key];
      },
      Object,
      String,
      Number,
      Boolean,
      Array,
      Math,
      Date,
      Promise,
      Error,
      JSON,
      Map,
      Set,
      WeakMap,
      Intl,
      setTimeout,
      clearTimeout,
      console: {...console, log: () => {}, warn: () => {}, error: () => {}},
    },
    {filename},
  );
  return module.exports;
}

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
        const st = db.prepare(sql);
        if (/^\s*(SELECT|PRAGMA)/i.test(sql)) {
          return {rows: {_array: st.all(...params).map(r => ({...r}))}, rowsAffected: 0};
        }
        const res = st.run(...params);
        return {
          insertId: Number(res.lastInsertRowid),
          rows: {_array: []},
          rowsAffected: Number(res.changes || 0),
        };
      },
      close: () => {},
    };
  },
});

test('computeContactBalanceSnapshot computes totals and running balance in one pass while excluding deleted and unapproved entries', () => {
  const files = new Map();
  const parchiiPayload = loadModule('../src/utils/parchiiPayload.js', {});
  const ledgerDb = loadModule('../src/services/ledgerDatabase.js', {
    'react-native-quick-sqlite': quickSqlite(files),
    './mediaStorageService': {deleteLocalMedia: () => {}},
    '../utils/parchiiPayload': parchiiPayload,
  });
  ledgerDb.initLedgerDatabase();
  const commandSvc = loadModule('../src/services/ledgerCommandService.js', {
    './ledgerDatabase': ledgerDb,
    '../utils/parchiiPayload': parchiiPayload,
    './ledgerSyncService': {
      buildLedgerCreateEvent: x => x,
      sendLedgerEvent: async () => ({}),
    },
  });

  const t1 = ledgerDb.createTransaction('app_U1', 500, 'paid', 'Advance', {
    transactionDate: 1000,
  }).insertId;
  const t2 = ledgerDb.createTransaction('app_U1', 200, 'get', 'Partial return', {
    transactionDate: 2000,
  }).insertId;
  const t3Unapproved = ledgerDb.createTransaction('app_U1', 999, 'paid', 'Pending slip', {
    transactionDate: 3000,
    isApproved: 0,
  }).insertId;
  const t4Deleted = ledgerDb.createTransaction('app_U1', 400, 'paid', 'Mistake', {
    transactionDate: 4000,
  }).insertId;
  ledgerDb.deleteTransaction(t4Deleted);
  const t5 = ledgerDb.createTransaction('app_U1', 350, 'get', 'Final payment', {
    transactionDate: 5000,
  }).insertId;

  const {balance, balanceAfterById} = commandSvc.computeContactBalanceSnapshot('app_U1');
  assert.deepEqual({...balance}, {
    netBalance: -50,
    totalPaid: 500,
    totalGet: 550,
    transactionCount: 3,
  });
  assert.equal(balanceAfterById[t1], 500);
  assert.equal(balanceAfterById[t2], 300);
  assert.equal(balanceAfterById[t3Unapproved], 300);
  assert.equal(balanceAfterById[t4Deleted], 300);
  assert.equal(balanceAfterById[t5], -50);
  assert.deepEqual({...commandSvc.buildBalanceSnapshot('app_U1')}, {...balance});
});

test('ledgerTimelineFormatters caches row metadata per object reference and deduplicates confirmed slip messages', () => {
  const parchiiPayload = loadModule('../src/utils/parchiiPayload.js', {});
  const formatters = loadModule('../src/utils/ledgerTimelineFormatters.js', {
    './parchiiPayload': parchiiPayload,
  });

  const msgObj = {
    message_id: 'm1',
    message_type: 'text',
    message_text: 'Hello',
    sender_id: 'A',
    timestamp: new Date('2026-12-26T10:30:00+05:30').getTime(),
    edit_history: JSON.stringify([{text: 'Hi', editedAt: 1}]),
  };
  const meta1 = formatters.getMessageRenderMeta(msgObj);
  const meta2 = formatters.getMessageRenderMeta(msgObj);
  assert.equal(meta1, meta2); // exact same cached object from WeakMap
  assert.equal(meta1.isEdited, true);
  assert.ok(meta1.timeLabel.length > 0);

  const slipJson = parchiiPayload.serializeParchiiPayload({
    entryType: 'paid',
    title: 'Groceries',
    items: [{name: 'Milk', price: 60}],
    messageId: 'slip_msg_1',
    ledgerTxnId: 42,
    confirmedByReceiver: true,
    createdAt: 2000,
  });

  const timeline = [
    {
      id: 'msg-m2',
      type: 'message',
      timestamp: new Date('2026-12-26T11:05:00+05:30').getTime(),
      data: {message_id: 'm2', message_type: 'text', sender_id: 'A', timestamp: new Date('2026-12-26T11:05:00+05:30').getTime()},
    },
    {
      id: 'msg-m1',
      type: 'message',
      timestamp: msgObj.timestamp,
      data: msgObj,
    },
    {
      id: 'txn-42',
      type: 'transaction',
      timestamp: new Date('2026-12-25T18:00:00+05:30').getTime(),
      data: {id: 42, type: 'paid', amount: 60, is_deleted: 0, parchii_data: slipJson, transaction_date: new Date('2026-12-25T18:00:00+05:30').getTime()},
    },
    {
      id: 'msg-slip_msg_1',
      type: 'message',
      timestamp: new Date('2026-12-25T18:00:00+05:30').getTime(),
      data: {message_id: 'slip_msg_1', message_type: 'parchii', sender_id: 'A', transaction_request_data: slipJson, timestamp: new Date('2026-12-25T18:00:00+05:30').getTime()},
    },
  ];

  const prepared = formatters.buildPreparedTimelineList({
    unifiedTimeline: timeline,
    selectionType: null,
    currentUserId: 'A',
  });

  // Duplicate slip chat bubble is filtered out because active txn-42 already renders it
  assert.deepEqual(prepared.map(item => item.id), ['msg-m2', 'msg-m1', 'txn-42']);
  // Consecutive same-day same-sender messages are grouped
  assert.equal(prepared[0].timelineSpacing, 'grouped');
  assert.equal(prepared[0].showDate, false);
  // m1 is the oldest item of 26 Dec (before 25 Dec txn-42), so it shows the 26 Dec date pill
  assert.equal(prepared[1].showDate, true);
  assert.equal(prepared[1].timelineSpacing, 'spaced');
  // Oldest item in list shows its date pill and 'none' spacing
  assert.equal(prepared[2].showDate, true);
  assert.equal(prepared[2].timelineSpacing, 'none');

  // Selection mode filters strictly to active selectionType
  const onlyMessages = formatters.buildPreparedTimelineList({
    unifiedTimeline: timeline,
    selectionType: 'message',
    currentUserId: 'A',
  });
  assert.deepEqual(onlyMessages.map(item => item.id), ['msg-m2', 'msg-m1', 'msg-slip_msg_1']);
});

test('useLedgerSelectionMode selectRange skips state update when selected ID set is unchanged', () => {
  let state = {type: 'message', ids: {m1: true, m2: true}};
  let setterInvocations = 0;
  const setState = updater => {
    setterInvocations += 1;
    state = typeof updater === 'function' ? updater(state) : updater;
  };
  const selection = loadModule('../src/hooks/useLedgerSelectionMode.js', {
    react: {
      useCallback: fn => fn,
      useMemo: fn => fn(),
      useState: () => [state, setState],
    },
    'react-native': {DeviceEventEmitter: {emit() {}}},
    '@react-native-clipboard/clipboard': {},
    '../context/AppAlertBridge': {showAppAlert() {}},
    '../services/chatComposerHandoff': {cancelComposerSend: async () => {}},
    '../services/messagingService': {deleteMessagesForEveryone: async () => ({})},
    '../utils/parchiiPayload': {formatParchiiForClipboard: () => ''},
  });

  const hook = selection.default({
    timelineForList: [],
    currentUserId: 'A',
    getContactFirstName: () => 'Peer',
    formatTimeLabel: () => '',
    showToast() {},
    setLoading() {},
  });

  const prevRef = state;
  hook.selectRange('message', ['m2'], {m1: true});
  assert.equal(setterInvocations, 1);
  assert.equal(state, prevRef); // exact same reference -> React bails out with 0 re-renders!

  hook.selectRange('message', ['m2', 'm3'], {m1: true});
  assert.deepEqual({type: state.type, ids: {...state.ids}}, {type: 'message', ids: {m1: true, m2: true, m3: true}});
});
