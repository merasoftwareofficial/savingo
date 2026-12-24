// Pure rules for the backup archives listed from the Drive appDataFolder.
// No imports on purpose, so restore, prune and the Backup screen share them
// and tests can load them directly.

export const ARCHIVE_NAME_PREFIX = 'backup_';

const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Drive's server time decides which backup is newest. The number in the file
// name comes from the phone clock, which can be wrong (a phone set ahead would
// keep an old backup "latest" for ever), so it is only a fallback.
export const getBackupCreatedAt = file => {
  const serverTime = new Date(file?.modifiedTime || 0).getTime();
  if (serverTime > 0) {
    return serverTime;
  }
  const match = String(file?.name || '').match(/_(\d+)\.zip$/);
  return match ? Number(match[1]) || 0 : 0;
};

export const sortBackupFilesNewestFirst = files =>
  (files || [])
    .slice()
    .sort((a, b) => getBackupCreatedAt(b) - getBackupCreatedAt(a));

// How much user data a backup holds. Stored on the Drive file (appProperties)
// so prune can compare backups without downloading them.
export const getBackupDataScore = counts =>
  ['accounts', 'transactions', 'recurringSchedules', 'ledgerTransactions',
    'ledgerListContacts', 'chatMessages']
    .reduce((sum, key) => sum + Math.max(0, Number(counts?.[key]) || 0), 0);

const readDataScore = file => {
  const value = Number(file?.appProperties?.dataScore);
  return Number.isFinite(value) ? value : -1;
};

// Keep the newest `keepLimit` backups, the one just uploaded, and the backup
// holding the most data. A newer backup with less data (a wiped or freshly
// installed phone) therefore can never prune away the last full copy.
// Older backups without a stored score cannot be compared and follow keepLimit.
export const selectBackupsToPrune = ({files, keepLimit, latestFileId}) => {
  const sorted = sortBackupFilesNewestFirst(files);
  const keep = new Set(sorted.slice(0, keepLimit).map(file => String(file.id || '')));
  if (latestFileId) {
    keep.add(String(latestFileId));
  }
  const largest = sorted.reduce(
    (best, file) => (readDataScore(file) > readDataScore(best) ? file : best),
    null,
  );
  if (largest && readDataScore(largest) >= 0) {
    keep.add(String(largest.id || ''));
  }
  return sorted.filter(file => !keep.has(String(file.id || '')));
};

// backup_<uid>.zip (legacy) and backup_<uid>_<ms>.zip, newest first.
export const selectBackupFilesForUser = (files, firebaseUid) => {
  const normalizedUid = String(firebaseUid || '').trim();
  if (!normalizedUid) {
    return [];
  }
  const namePattern = new RegExp(
    `^${escapeRegExp(ARCHIVE_NAME_PREFIX)}${escapeRegExp(normalizedUid)}(?:_\\d+)?\\.zip$`,
  );
  return sortBackupFilesNewestFirst(
    (files || []).filter(file => namePattern.test(String(file?.name || ''))),
  );
};

// Confirmation text for replacing this phone's data with a backup.
export const formatRestoreWarning = impact => {
  const base = 'This will replace your current local data.';
  if (impact?.hasMoreData) {
    return `${base}\n\nThis phone has more data than this backup ` +
      `(${impact.localScore} vs ${impact.backupScore} records). The extra data will be lost.`;
  }
  if (impact?.changedAfterBackup) {
    return `${base}\n\nThis phone has changes made after this backup. They will be lost.`;
  }
  return base;
};

// Skip uploading a duplicate archive only when the snapshot content hash matches
// the last backed-up hash AND Drive still holds at least one backup file.
export const shouldSkipDuplicateBackup = ({
  currentHash,
  lastLocalHash,
  latestDriveFile,
}) => {
  const normalizedCurrent = String(currentHash || '').trim();
  if (!normalizedCurrent || !latestDriveFile?.id) {
    return false;
  }
  const normalizedLocal = String(lastLocalHash || '').trim();
  const driveHash = String(latestDriveFile?.appProperties?.snapshotHash || '').trim();
  return (
    (Boolean(normalizedLocal) && normalizedLocal === normalizedCurrent) ||
    (Boolean(driveHash) && driveHash === normalizedCurrent)
  );
};
