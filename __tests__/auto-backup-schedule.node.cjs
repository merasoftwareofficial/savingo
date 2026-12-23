// Run: node --test __tests__/auto-backup-schedule.node.cjs
// Auto backup runs on the user's schedule (daily/weekly/monthly x 1/2), never per change.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function load({gateReady = true, backupFails = false, driveSignedIn = true, sessionUid = 'uid-1'} = {}) {
  const store = new Map();
  const backups = [];
  const events = [];
  const AsyncStorage = {
    getItem: async key => (store.has(key) ? store.get(key) : null),
    setItem: async (key, value) => { store.set(key, String(value)); },
    multiGet: async keys => keys.map(key => [key, store.has(key) ? store.get(key) : null]),
  };
  const deps = {
    '@react-native-async-storage/async-storage': {__esModule: true, default: AsyncStorage},
    'react-native': {DeviceEventEmitter: {emit: (name, value) => events.push([name, value])}},
    '../services/backupService': {
      BACKUP_DIRTY_AT_KEY: 'backup.dirtyAt',
      BACKUP_FREQUENCY_KEY: 'backup.frequency',
      BACKUP_LAST_ATTEMPT_AT_KEY: 'backup.lastAttemptAt',
      BACKUP_SNAPSHOT_AT_KEY: 'backup.lastSnapshotAt',
      BACKUP_TIMES_PER_PERIOD_KEY: 'backup.timesPerPeriod',
      getActiveFirebaseUid: async () => sessionUid || store.get('firebaseUid') || '',
      performBackup: async payload => {
        if (backupFails) throw new Error('offline');
        backups.push(payload);
        store.set('backup.lastSuccessAt', String(Date.now()));
        store.set('backup.lastSnapshotAt', String(Date.now()));
      },
    },
    '../services/driveService': {
      ensureDriveScopesSilent: async () => true,
      hasDriveAccount: () => driveSignedIn,
      getDriveAccountEmail: () => (driveSignedIn ? 'user@example.com' : ''),
    },
    '../services/startupCoordinator': {BACKUP_RESTORE_PENDING_KEY: 'startup.restorePending'},
    './profileSetupGate': {getBackupProfileGateState: async () => ({ready: gateReady})},
  };
  const filename = path.join(__dirname, '../src/utils/backupQueue.js');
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
    Object, String, Number, Boolean, Array, Math, Date, Promise, Error,
    setTimeout, clearTimeout, console: {...console, error: () => {}, warn: () => {}},
  }, {filename});
  store.set('backup.accountEmail', 'user@example.com');
  store.set('firebaseUid', 'uid-1');
  return {q: module.exports, store, backups, events};
}

test('interval = period / times for every choice', () => {
  const {q} = load();
  assert.equal(q.getBackupIntervalMs('daily', 1), 24 * HOUR);
  assert.equal(q.getBackupIntervalMs('daily', 2), 12 * HOUR);
  assert.equal(q.getBackupIntervalMs('weekly', 1), 7 * DAY);
  assert.equal(q.getBackupIntervalMs('weekly', 2), 3.5 * DAY);
  assert.equal(q.getBackupIntervalMs('monthly', 1), 30 * DAY);
  assert.equal(q.getBackupIntervalMs('monthly', 2), 15 * DAY);
});

test('new and existing users default to daily x1; invalid values fall back', async () => {
  const {q, store} = load();
  assert.deepEqual({...(await q.getAutoBackupSchedule())},
    {frequency: 'daily', timesPerPeriod: 1, intervalMs: DAY});
  store.set('backup.frequency', 'yearly');
  store.set('backup.timesPerPeriod', '5');
  assert.equal((await q.getAutoBackupSchedule()).intervalMs, DAY);
  await q.setAutoBackupFrequency('monthly');
  await q.setAutoBackupTimesPerPeriod(2);
  assert.equal((await q.getAutoBackupSchedule()).intervalMs, 15 * DAY);
});

test('a data change only marks dirty, it never uploads', async () => {
  const {q, store, backups} = load();
  q.markBackupDirty();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(Number(store.get('backup.dirtyAt')) > 0);
  assert.equal(backups.length, 0);
});

test('due rule: needs a change, a passed interval and the retry gap', () => {
  const {q} = load();
  const now = 100 * DAY;
  const base = {now, intervalMs: DAY, lastAttemptAt: 0, snapshotAt: now - 2 * DAY};
  assert.equal(q.evaluateAutoBackupDue({...base, dirtyAt: 0, lastSuccessAt: 0}).reason, 'no_changes');
  assert.equal(q.evaluateAutoBackupDue({...base, dirtyAt: now - 3 * DAY, lastSuccessAt: 0}).reason, 'no_changes');
  assert.equal(q.evaluateAutoBackupDue({...base, dirtyAt: now - HOUR, lastSuccessAt: now - HOUR}).reason, 'interval_not_reached');
  assert.equal(q.evaluateAutoBackupDue({...base, dirtyAt: now - HOUR, lastSuccessAt: now - 2 * DAY, lastAttemptAt: now - 10 * 60 * 1000}).reason, 'retry_gap');
  assert.equal(q.evaluateAutoBackupDue({...base, dirtyAt: now - HOUR, lastSuccessAt: now - 2 * DAY}).due, true);
  assert.equal(q.evaluateAutoBackupDue({...base, dirtyAt: now - HOUR, lastSuccessAt: 0}).due, true);
});

test('runs once when due, then waits for the next interval', async () => {
  const {q, store, backups, events} = load();
  store.set('backup.dirtyAt', String(Date.now() - HOUR));
  assert.equal(await q.runScheduledBackupIfDue(), true);
  assert.equal(backups.length, 1);
  assert.equal(backups[0].source, 'auto');
  assert.equal(backups[0].accountEmail, 'user@example.com');
  assert.deepEqual(events.map(([, value]) => value), [true, false]);
  store.set('backup.dirtyAt', String(Date.now() + 1));
  assert.equal(await q.runScheduledBackupIfDue(), false);
  assert.equal(backups.length, 1);
});

test('skips when off, gate not ready, restore pending, no Drive account or suspended', async () => {
  const dirty = ({store}) => store.set('backup.dirtyAt', String(Date.now() - HOUR));
  let ctx = load();
  dirty(ctx); ctx.store.set('backup.enabled', 'false');
  assert.equal(await ctx.q.runScheduledBackupIfDue(), false);
  ctx = load({gateReady: false});
  dirty(ctx);
  assert.equal(await ctx.q.runScheduledBackupIfDue(), false);
  ctx = load();
  dirty(ctx); ctx.store.set('startup.restorePending', 'true');
  assert.equal(await ctx.q.runScheduledBackupIfDue(), false);
  ctx = load({driveSignedIn: false});
  dirty(ctx);
  assert.equal(await ctx.q.runScheduledBackupIfDue(), false);
  ctx = load();
  dirty(ctx); ctx.q.suspendBackupQueue();
  assert.equal(await ctx.q.runScheduledBackupIfDue(), false);
  ctx.q.resumeBackupQueue();
  assert.equal(await ctx.q.runScheduledBackupIfDue(), true);
});

test('a failed backup is not retried before one hour', async () => {
  const {q, store, backups, events} = load({backupFails: true});
  store.set('backup.dirtyAt', String(Date.now() - HOUR));
  assert.equal(await q.runScheduledBackupIfDue(), false);
  assert.ok(Number(store.get('backup.lastAttemptAt')) > 0);
  assert.deepEqual(events.map(([, value]) => value), [true, false]);
  assert.equal(await q.runScheduledBackupIfDue(), false);
  assert.equal(backups.length, 0);
});

test('still backs up after local storage lost the email and uid labels', async () => {
  const {q, store, backups} = load();
  store.delete('backup.accountEmail');
  store.delete('firebaseUid');
  store.set('backup.dirtyAt', String(Date.now() - HOUR));
  assert.equal(await q.runScheduledBackupIfDue(), true);
  assert.equal(backups[0].firebaseUid, 'uid-1');
  assert.equal(backups[0].accountEmail, 'user@example.com');
});
