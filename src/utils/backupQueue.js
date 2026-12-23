import AsyncStorage from '@react-native-async-storage/async-storage';
import {DeviceEventEmitter} from 'react-native';
import {
  BACKUP_DIRTY_AT_KEY,
  BACKUP_FREQUENCY_KEY,
  BACKUP_LAST_ATTEMPT_AT_KEY,
  BACKUP_SNAPSHOT_AT_KEY,
  BACKUP_TIMES_PER_PERIOD_KEY,
  getActiveFirebaseUid,
  performBackup,
  readMediaBackupPreferences,
} from '../services/backupService';
import {
  ensureDriveScopesSilent,
  getDriveAccountEmail,
  hasDriveAccount,
} from '../services/driveService';
import {BACKUP_RESTORE_PENDING_KEY} from '../services/startupCoordinator';
import {getBackupProfileGateState} from './profileSetupGate';

const BACKUP_ENABLED_KEY = 'backup.enabled';
export const AUTO_BACKUP_STATUS_EVENT = 'backup:autoStatus';

const DAY_MS = 24 * 60 * 60 * 1000;
export const BACKUP_FREQUENCY_PERIOD_MS = {
  daily: DAY_MS,
  weekly: 7 * DAY_MS,
  monthly: 30 * DAY_MS,
};
export const BACKUP_FREQUENCY_OPTIONS = ['daily', 'weekly', 'monthly'];
export const BACKUP_TIMES_PER_PERIOD_OPTIONS = [1, 2];
export const DEFAULT_BACKUP_FREQUENCY = 'daily';
export const DEFAULT_BACKUP_TIMES_PER_PERIOD = 1;
// A failed auto backup (offline, token expired) is retried at most once per hour.
const FAILED_ATTEMPT_RETRY_GAP_MS = 60 * 60 * 1000;
// Lets startup / resume work finish before a due backup starts.
const AUTO_BACKUP_CHECK_DELAY_MS = 10 * 1000;

let checkTimer = null;
let running = false;
let suspended = false;

const emitAutoStatus = active => {
  DeviceEventEmitter.emit(AUTO_BACKUP_STATUS_EVENT, Boolean(active));
};

const readTimestamp = async key => {
  const value = Number(await AsyncStorage.getItem(key));
  return Number.isFinite(value) && value > 0 ? value : 0;
};

export const isAutoBackupEnabled = async () => {
  const value = await AsyncStorage.getItem(BACKUP_ENABLED_KEY);
  if (value === null) {
    return true;
  }
  return value === 'true';
};

export const setAutoBackupEnabled = async enabled => {
  await AsyncStorage.setItem(BACKUP_ENABLED_KEY, enabled ? 'true' : 'false');
};

const normalizeFrequency = value =>
  BACKUP_FREQUENCY_OPTIONS.includes(value) ? value : DEFAULT_BACKUP_FREQUENCY;

const normalizeTimesPerPeriod = value => {
  const numeric = Number(value);
  return BACKUP_TIMES_PER_PERIOD_OPTIONS.includes(numeric)
    ? numeric
    : DEFAULT_BACKUP_TIMES_PER_PERIOD;
};

export const getBackupIntervalMs = (frequency, timesPerPeriod) =>
  Math.round(
    BACKUP_FREQUENCY_PERIOD_MS[normalizeFrequency(frequency)] /
      normalizeTimesPerPeriod(timesPerPeriod),
  );

export const getAutoBackupSchedule = async () => {
  const [[, rawFrequency], [, rawTimes]] = await AsyncStorage.multiGet([
    BACKUP_FREQUENCY_KEY,
    BACKUP_TIMES_PER_PERIOD_KEY,
  ]);
  const frequency = normalizeFrequency(rawFrequency);
  const timesPerPeriod = normalizeTimesPerPeriod(rawTimes);
  return {
    frequency,
    timesPerPeriod,
    intervalMs: getBackupIntervalMs(frequency, timesPerPeriod),
  };
};

export const setAutoBackupFrequency = async frequency => {
  const normalized = normalizeFrequency(frequency);
  await AsyncStorage.setItem(BACKUP_FREQUENCY_KEY, normalized);
  const saved = (await getAutoBackupSchedule()).frequency;
  if (saved !== normalized) {
    throw new Error('backup_frequency_save_failed');
  }
  return saved;
};

export const setAutoBackupTimesPerPeriod = async timesPerPeriod => {
  const normalized = normalizeTimesPerPeriod(timesPerPeriod);
  await AsyncStorage.setItem(BACKUP_TIMES_PER_PERIOD_KEY, String(normalized));
  const saved = (await getAutoBackupSchedule()).timesPerPeriod;
  if (saved !== normalized) {
    throw new Error('backup_times_per_period_save_failed');
  }
  return saved;
};

export const getNextAutoBackupAt = async () => {
  const lastSuccessAt = await readTimestamp('backup.lastSuccessAt');
  if (!lastSuccessAt) {
    return 0;
  }
  const {intervalMs} = await getAutoBackupSchedule();
  return lastSuccessAt + intervalMs;
};

// Pure due rule, kept separate so it can be tested without AsyncStorage.
export const evaluateAutoBackupDue = ({
  now,
  intervalMs,
  lastSuccessAt,
  lastAttemptAt,
  dirtyAt,
  snapshotAt,
}) => {
  if (!dirtyAt || dirtyAt <= snapshotAt) {
    return {due: false, reason: 'no_changes'};
  }
  if (lastSuccessAt && now - lastSuccessAt < intervalMs) {
    return {due: false, reason: 'interval_not_reached'};
  }
  if (lastAttemptAt && now - lastAttemptAt < FAILED_ATTEMPT_RETRY_GAP_MS) {
    return {due: false, reason: 'retry_gap'};
  }
  return {due: true, reason: 'due'};
};

// Called after every local data change. Only records the time; the upload
// happens later from runScheduledBackupIfDue on the user's chosen schedule.
export const markBackupDirty = () => {
  AsyncStorage.setItem(BACKUP_DIRTY_AT_KEY, String(Date.now())).catch(error => {
    console.warn('Failed to mark backup dirty:', error);
  });
};

export const runScheduledBackupIfDue = async () => {
  if (running || suspended) {
    return false;
  }
  running = true;
  let started = false;
  try {
    if (!(await isAutoBackupEnabled())) {
      return false;
    }
    const gate = await getBackupProfileGateState();
    if (!gate.ready) {
      return false;
    }
    const restorePending = await AsyncStorage.getItem(BACKUP_RESTORE_PENDING_KEY);
    if (restorePending === 'true') {
      return false;
    }
    // The Google account itself decides whether Drive is set up; the stored
    // email label can be missing after local data was cleared.
    if (!hasDriveAccount()) {
      return false;
    }
    const {intervalMs} = await getAutoBackupSchedule();
    const now = Date.now();
    const {due} = evaluateAutoBackupDue({
      now,
      intervalMs,
      lastSuccessAt: await readTimestamp('backup.lastSuccessAt'),
      lastAttemptAt: await readTimestamp(BACKUP_LAST_ATTEMPT_AT_KEY),
      dirtyAt: await readTimestamp(BACKUP_DIRTY_AT_KEY),
      snapshotAt: await readTimestamp(BACKUP_SNAPSHOT_AT_KEY),
    });
    if (!due || suspended) {
      return false;
    }
    started = true;
    emitAutoStatus(true);
    await AsyncStorage.setItem(BACKUP_LAST_ATTEMPT_AT_KEY, String(now));
    await ensureDriveScopesSilent();
    const firebaseUid = await getActiveFirebaseUid();
    const accountEmail =
      getDriveAccountEmail() || (await AsyncStorage.getItem('backup.accountEmail'));
    const mediaPrefs = await readMediaBackupPreferences();
    await performBackup({
      firebaseUid,
      accountEmail,
      includeReceipts: mediaPrefs.includeReceipts,
      includeVoiceNotes: mediaPrefs.includeVoiceNotes,
      source: 'auto',
    });
    return true;
  } catch (error) {
    console.error('Auto-backup failed:', error);
    return false;
  } finally {
    running = false;
    if (started) {
      emitAutoStatus(false);
    }
  }
};

// Entry point for app start / app resume. Repeated calls collapse into one check.
export const scheduleAutoBackupCheck = () => {
  if (suspended) {
    return;
  }
  if (checkTimer) {
    clearTimeout(checkTimer);
  }
  checkTimer = setTimeout(() => {
    checkTimer = null;
    runScheduledBackupIfDue();
  }, AUTO_BACKUP_CHECK_DELAY_MS);
};

export const suspendBackupQueue = ({cancelQueued = true} = {}) => {
  suspended = true;
  if (cancelQueued && checkTimer) {
    clearTimeout(checkTimer);
    checkTimer = null;
  }
};

export const resumeBackupQueue = () => {
  suspended = false;
};

export const isBackupQueueRunning = () => running;

export const waitForBackupQueueIdle = async (timeoutMs = 30000) => {
  const startedAt = Date.now();
  while (running) {
    if (Date.now() - startedAt >= timeoutMs) {
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return true;
};
