// No imports on purpose: backupService reads these while its module loads, and
// settingsSync sits on an import cycle with backupService (via startupCoordinator).

// User choices that must survive logout and uninstall. They are mirrored to
// settings_<uid>.json in the Drive appDataFolder, separate from the data backup.
// Keys tied to local row ids (accounts, ledger contacts) or to transaction data
// (strict eco) stay out: they travel with the data backup only.
export const SYNCED_SETTING_KEYS = [
  'backup.enabled',
  'backup.versionCount',
  'backup.frequency',
  'backup.timesPerPeriod',
  'backup.includeReceipts',
  'app.colorScheme.v1',
  'monthStartDay',
  'dashboard_show_savings_balance_in_net',
  'dashboard_hide_saving_accounts',
  'home_default_tab',
  'home_default_tab.autoMigrated.v1',
  'notificationSettings',
];

// Device-local sync state. Never part of a backup, never overwritten by a restore.
export const SETTINGS_SYNC_READY_UID_KEY = 'settingsSync.readyUid';
export const SETTINGS_SYNC_HASH_KEY = 'settingsSync.lastUploadedHash';
export const SETTINGS_SYNC_FILE_ID_KEY = 'settingsSync.fileId';
export const SETTINGS_SYNC_STATE_KEYS = [
  SETTINGS_SYNC_READY_UID_KEY,
  SETTINGS_SYNC_HASH_KEY,
  SETTINGS_SYNC_FILE_ID_KEY,
];
