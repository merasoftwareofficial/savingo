import React, {useEffect, useRef, useState} from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Animated,
  Easing,
  DeviceEventEmitter,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import {GoogleSignin} from '@react-native-google-signin/google-signin';
import Icon from 'react-native-vector-icons/Ionicons';
import {spacing, fontSize, fontWeight} from '../utils/theme';
import ToggleSwitch from '../components/ui/ToggleSwitch';
import PageHeader from '../components/ui/PageHeader';
import {
  ensureDriveScopes,
} from '../services/driveService';
import {
  BACKUP_INCLUDE_RECEIPTS_KEY,
  BACKUP_INCLUDE_VOICE_KEY,
  BACKUP_VERSION_OPTIONS,
  DEFAULT_BACKUP_VERSION_COUNT,
  getRecentBackupsForCurrentUser,
  getBackupVersionCount,
  getRestoreImpact,
  readMediaBackupPreferences,
  restoreBackupByIdFlow,
  runManualBackupNow,
  setBackupVersionCount,
} from '../services/backupService';
import {formatRestoreWarning} from '../services/backupFiles';
import RNRestart from 'react-native-restart';
import {
  BACKUP_FREQUENCY_OPTIONS,
  BACKUP_TIMES_PER_PERIOD_OPTIONS,
  DEFAULT_BACKUP_FREQUENCY,
  DEFAULT_BACKUP_TIMES_PER_PERIOD,
  getAutoBackupSchedule,
  getBackupIntervalMs,
  getNextAutoBackupAt,
  isAutoBackupEnabled,
  setAutoBackupEnabled,
  setAutoBackupFrequency,
  setAutoBackupTimesPerPeriod,
} from '../utils/backupQueue';
import {listAppDataFiles} from '../services/driveService';
import {useToast} from '../hooks/useToast';
import {getBackupProfileGateState} from '../utils/profileSetupGate';
import BackupProgressModal from '../components/BackupProgressModal';
import {useTheme} from '../context/ThemeContext';
import {useAppAlert} from '../context/AppAlertContext';
import BackupRestoreSelect from '../ui/BackupRestoreSelect';

const FREQUENCY_LABELS = {daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly'};
const FREQUENCY_PERIOD_LABELS = {daily: 'day', weekly: 'week', monthly: 'month'};
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const RECENT_BACKUPS_CACHE_TTL_MS = 5 * 60 * 1000;
const BACKUP_SCREEN_CACHE = new Map();

const getCurrentBackupCacheKey = () =>
  String(auth().currentUser?.uid || '').trim() || 'local';

const readBackupScreenCache = () =>
  BACKUP_SCREEN_CACHE.get(getCurrentBackupCacheKey()) || null;

const writeBackupScreenCache = patch => {
  const key = getCurrentBackupCacheKey();
  const prev = BACKUP_SCREEN_CACHE.get(key) || {};
  BACKUP_SCREEN_CACHE.set(key, {...prev, ...patch});
};

const formatBackupInterval = (frequency, timesPerPeriod) => {
  const intervalMs = getBackupIntervalMs(frequency, timesPerPeriod);
  if (intervalMs < DAY_MS) {
    return `Every ${Math.round(intervalMs / HOUR_MS)} hours`;
  }
  const days = Math.round((intervalMs / DAY_MS) * 10) / 10;
  return `Every ${days} days`;
};

const BackupScreen = ({navigation}) => {
  const {showToast} = useToast();
  const {colors} = useTheme();
  const {showAlert} = useAppAlert();
  const styles = React.useMemo(() => createStyles(colors), [colors]);
  const themedAlert = React.useCallback(
    (title, message, actions) => {
      const safeActions =
        Array.isArray(actions) && actions.length
          ? actions.map(action => ({
              text: String(action?.text || 'OK'),
              style: action?.style || 'default',
              onPress: action?.onPress,
            }))
          : [{text: 'OK'}];
      showAlert({
        title: String(title || ''),
        message: String(message || ''),
        actions: safeActions,
      });
    },
    [showAlert],
  );
  const initialCacheRef = useRef(undefined);
  if (initialCacheRef.current === undefined) {
    initialCacheRef.current = readBackupScreenCache();
  }
  const initialCache = initialCacheRef.current;

  const [accountEmail, setAccountEmail] = useState(
    () => initialCache?.accountEmail || '',
  );
  const [backupEnabled, setBackupEnabled] = useState(() =>
    typeof initialCache?.backupEnabled === 'boolean'
      ? initialCache.backupEnabled
      : true,
  );
  const [lastBackupAt, setLastBackupAt] = useState(
    () => initialCache?.lastBackupAt || '',
  );
  const [includeReceipts, setIncludeReceipts] = useState(() =>
    typeof initialCache?.includeReceipts === 'boolean'
      ? initialCache.includeReceipts
      : true,
  );
  const [includeVoiceNotes, setIncludeVoiceNotes] = useState(() =>
    typeof initialCache?.includeVoiceNotes === 'boolean'
      ? initialCache.includeVoiceNotes
      : true,
  );
  const [busy, setBusy] = useState(false);
  const [progressVisible, setProgressVisible] = useState(false);
  const [progressTitle, setProgressTitle] = useState('Backup in progress');
  const [progressSubtitle, setProgressSubtitle] = useState('Please wait...');
  const [progressPercent, setProgressPercent] = useState(0);
  const [backupLocked, setBackupLocked] = useState(() =>
    Boolean(initialCache?.backupLocked),
  );
  const [backupVersionCount, setBackupVersionCountState] = useState(
    () => initialCache?.backupVersionCount ?? DEFAULT_BACKUP_VERSION_COUNT,
  );
  const [backupVersionSaved, setBackupVersionSaved] = useState(false);
  const [backupFrequency, setBackupFrequencyState] = useState(
    () => initialCache?.backupFrequency || DEFAULT_BACKUP_FREQUENCY,
  );
  const [backupTimesPerPeriod, setBackupTimesPerPeriodState] = useState(
    () => initialCache?.backupTimesPerPeriod ?? DEFAULT_BACKUP_TIMES_PER_PERIOD,
  );
  const [nextBackupAt, setNextBackupAt] = useState(
    () => initialCache?.nextBackupAt || 0,
  );
  const [recentBackups, setRecentBackups] = useState(
    () => initialCache?.recentBackups || [],
  );
  const [backupLockMessage, setBackupLockMessage] = useState(
    () =>
      initialCache?.backupLockMessage ||
      'Complete profile setup to use backup and restore',
  );
  const progressStartRef = useRef(0);
  const progressAnim = useRef(new Animated.Value(0)).current;
  const progressTimerRef = useRef(null);
  const recentBackupsLoadRef = useRef(null);

  const loadSettings = async () => {
    const [
      storedEmail,
      enabled,
      last,
      mediaPrefs,
      versionCount,
      schedule,
      nextAt,
      gate,
    ] = await Promise.all([
      AsyncStorage.getItem('backup.accountEmail'),
      isAutoBackupEnabled(),
      AsyncStorage.getItem('backup.lastSuccessAt'),
      readMediaBackupPreferences(),
      getBackupVersionCount(),
      getAutoBackupSchedule(),
      getNextAutoBackupAt(),
      getBackupProfileGateState(),
    ]);
    const formattedLast = last ? new Date(Number(last)).toLocaleString() : '';
    const lockMsg =
      gate.message || 'Complete profile setup to use backup and restore';

    setAccountEmail(storedEmail || '');
    setBackupEnabled(enabled);
    setIncludeReceipts(mediaPrefs.includeReceipts);
    setIncludeVoiceNotes(mediaPrefs.includeVoiceNotes);
    setBackupVersionCountState(versionCount);
    setBackupFrequencyState(schedule.frequency);
    setBackupTimesPerPeriodState(schedule.timesPerPeriod);
    setNextBackupAt(nextAt);
    setBackupLocked(!gate.ready);
    setBackupLockMessage(lockMsg);
    setLastBackupAt(formattedLast);

    writeBackupScreenCache({
      accountEmail: storedEmail || '',
      backupEnabled: enabled,
      includeReceipts: mediaPrefs.includeReceipts,
      includeVoiceNotes: mediaPrefs.includeVoiceNotes,
      backupVersionCount: versionCount,
      backupFrequency: schedule.frequency,
      backupTimesPerPeriod: schedule.timesPerPeriod,
      nextBackupAt: nextAt,
      backupLocked: !gate.ready,
      backupLockMessage: lockMsg,
      lastBackupAt: formattedLast,
    });
    return gate;
  };

  const loadRecentBackups = async ({force = false, gate: resolvedGate = null} = {}) => {
    if (recentBackupsLoadRef.current) {
      return recentBackupsLoadRef.current;
    }
    const cached = readBackupScreenCache();
    if (
      !force &&
      cached &&
      Array.isArray(cached.recentBackups) &&
      Date.now() - Number(cached.recentBackupsFetchedAt || 0) < RECENT_BACKUPS_CACHE_TTL_MS
    ) {
      setRecentBackups(cached.recentBackups);
      return;
    }
    const loadPromise = (async () => {
      try {
        const gate = resolvedGate || (await getBackupProfileGateState());
        if (!gate.ready) {
          setRecentBackups([]);
          writeBackupScreenCache({
            recentBackups: [],
            recentBackupsFetchedAt: Date.now(),
          });
          return;
        }
        const {backups, versionCount} = await getRecentBackupsForCurrentUser();
        const safeBackups = backups || [];
        setBackupVersionCountState(versionCount);
        setRecentBackups(safeBackups);
        writeBackupScreenCache({
          backupVersionCount: versionCount,
          recentBackups: safeBackups,
          recentBackupsFetchedAt: Date.now(),
        });
      } catch (error) {
        console.warn('Failed to load recent backups:', error);
      } finally {
        recentBackupsLoadRef.current = null;
      }
    })();
    recentBackupsLoadRef.current = loadPromise;
    return loadPromise;
  };

  useEffect(() => {
    const unsubscribe = navigation.addListener('focus', () => {
      void (async () => {
        const gate = await loadSettings();
        await loadRecentBackups({gate});
      })();
    });
    return unsubscribe;
  }, [navigation]);

  const handleChangeAccount = async () => {
    if (backupLocked) {
      return;
    }
    try {
      setBusy(true);
      await GoogleSignin.hasPlayServices();
      await GoogleSignin.signOut();
      const userInfo = await GoogleSignin.signIn();
      const nextEmail = userInfo?.data?.user?.email || userInfo?.user?.email;
      if (nextEmail) {
        setAccountEmail(nextEmail);
        await AsyncStorage.setItem('backup.accountEmail', nextEmail);
        writeBackupScreenCache({
          accountEmail: nextEmail,
          recentBackupsFetchedAt: 0,
        });
        await loadRecentBackups({force: true});
      }
    } catch (error) {
      console.error('Failed to change backup account:', error);
      themedAlert('Error', 'Failed to change backup account');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBackup = async value => {
    if (backupLocked) {
      return;
    }
    const previous = backupEnabled;
    setBackupEnabled(value);
    try {
      await setAutoBackupEnabled(value);
      const saved = await isAutoBackupEnabled();
      if (saved !== value) {
        throw new Error('auto_backup_setting_mismatch');
      }
      showToast(value ? 'Auto backup enabled' : 'Auto backup disabled', 'success');
    } catch (error) {
      console.error('Failed to update auto backup setting:', error);
      setBackupEnabled(previous);
      showToast('Unable to save auto backup setting', 'error');
    }
  };

  const updateMediaSetting = async ({
    key,
    value,
    setter,
    previous,
    enabledMessage,
    disabledMessage,
    errorMessage,
  }) => {
    if (backupLocked) {
      return;
    }
    setter(value);
    try {
      await AsyncStorage.setItem(key, value ? 'true' : 'false');
      const saved = await AsyncStorage.getItem(key);
      if ((saved !== 'false') !== value) {
        throw new Error('media_backup_setting_mismatch');
      }
      showToast(value ? enabledMessage : disabledMessage, 'success');
    } catch (error) {
      console.error('Failed to update media backup setting:', error);
      setter(previous);
      showToast(errorMessage, 'error');
    }
  };

  const handleToggleReceipts = value =>
    updateMediaSetting({
      key: BACKUP_INCLUDE_RECEIPTS_KEY,
      value,
      setter: setIncludeReceipts,
      previous: includeReceipts,
      enabledMessage: 'Photos & receipts backup enabled',
      disabledMessage: 'Photos & receipts backup disabled',
      errorMessage: 'Unable to save photos & receipts setting',
    });

  const handleToggleVoiceNotes = value =>
    updateMediaSetting({
      key: BACKUP_INCLUDE_VOICE_KEY,
      value,
      setter: setIncludeVoiceNotes,
      previous: includeVoiceNotes,
      enabledMessage: 'Voice notes backup enabled',
      disabledMessage: 'Voice notes backup disabled',
      errorMessage: 'Unable to save voice notes setting',
    });

  const handleBackupFrequencyChange = async value => {
    if (backupLocked || busy || value === backupFrequency) {
      return;
    }
    const previous = backupFrequency;
    setBackupFrequencyState(value);
    try {
      const saved = await setAutoBackupFrequency(value);
      setBackupFrequencyState(saved);
      setNextBackupAt(await getNextAutoBackupAt());
      showToast('Backup frequency updated', 'success');
    } catch (error) {
      console.error('Failed to update backup frequency:', error);
      setBackupFrequencyState(previous);
      showToast('Unable to update backup frequency', 'error');
    }
  };

  const handleBackupTimesChange = async value => {
    if (backupLocked || busy || value === backupTimesPerPeriod) {
      return;
    }
    const previous = backupTimesPerPeriod;
    setBackupTimesPerPeriodState(value);
    try {
      const saved = await setAutoBackupTimesPerPeriod(value);
      setBackupTimesPerPeriodState(saved);
      setNextBackupAt(await getNextAutoBackupAt());
      showToast('Backup frequency updated', 'success');
    } catch (error) {
      console.error('Failed to update backup times per period:', error);
      setBackupTimesPerPeriodState(previous);
      showToast('Unable to update backup frequency', 'error');
    }
  };

  const handleBackupVersionChange = async value => {
    if (backupLocked || busy || value === backupVersionCount) {
      return;
    }
    const previous = backupVersionCount;
    setBackupVersionCountState(value);
    setBackupVersionSaved(false);
    try {
      const saved = await setBackupVersionCount(value);
      setBackupVersionCountState(saved);
      const {backups} = await getRecentBackupsForCurrentUser();
      const safeBackups = backups || [];
      setRecentBackups(safeBackups);
      writeBackupScreenCache({
        backupVersionCount: saved,
        recentBackups: safeBackups,
        recentBackupsFetchedAt: Date.now(),
      });
      setBackupVersionSaved(true);
      showToast('Backup version setting updated', 'success');
      setTimeout(() => setBackupVersionSaved(false), 1200);
    } catch (error) {
      console.error('Failed to update backup version count:', error);
      setBackupVersionCountState(previous);
      showToast('Unable to update backup version setting', 'error');
    }
  };

  const openProgressModal = () => {
    setProgressVisible(true);
    progressAnim.setValue(0);
    Animated.timing(progressAnim, {
      toValue: 1,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  };

  const closeProgressModal = () => {
    Animated.timing(progressAnim, {
      toValue: 0,
      duration: 180,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      setProgressVisible(false);
    });
  };

  const waitMinVisible = async (minMs = 1200) => {
    const elapsed = Date.now() - progressStartRef.current;
    const remaining = Math.max(0, minMs - elapsed);
    if (remaining > 0) {
      await new Promise(resolve => setTimeout(resolve, remaining));
    }
  };

  const clearProgressTimer = () => {
    if (progressTimerRef.current) {
      clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  };

  const startFakeProgress = () => {
    clearProgressTimer();
    setProgressPercent(0);
    let current = 0;
    progressTimerRef.current = setInterval(() => {
      if (current < 90) {
        current += 2;
      } else if (current < 98) {
        current += 0.4;
      } else {
        current += 0.1;
      }
      if (current > 99.2) {
        current = 99.2;
      }
      setProgressPercent(current);
    }, 80);
  };

  const finishFakeProgress = () => {
    clearProgressTimer();
    setProgressPercent(100);
  };

  const handleBackupNow = async () => {
    if (backupLocked) {
      return;
    }
    try {
      setBusy(true);
      progressStartRef.current = Date.now();
      setProgressTitle('Backup in progress');
      setProgressSubtitle('Please wait...');
      openProgressModal();
      startFakeProgress();
      DeviceEventEmitter.emit('backup:manualStatus', true);
      await new Promise(resolve => requestAnimationFrame(resolve));
      await new Promise(resolve => setTimeout(resolve, 100));
      const result = await runManualBackupNow({
        accountEmail,
        includeReceipts,
        includeVoiceNotes,
      });
      if (result?.skipped) {
        setProgressTitle('Already backed up');
        setProgressSubtitle('No new changes since last backup.');
        finishFakeProgress();
        await waitMinVisible();
        closeProgressModal();
        showToast('Everything is already backed up', 'success');
        return;
      }
      const gate = await loadSettings();
      await loadRecentBackups({force: true, gate});
      setProgressTitle('Backup finished');
      setProgressSubtitle('Backup completed.');
      finishFakeProgress();
      await waitMinVisible();
      closeProgressModal();
      showToast('Backup completed to Google Drive', 'success');
    } catch (error) {
      console.error('Manual backup failed:', error);
      setProgressTitle('Backup failed');
      setProgressSubtitle('Unable to backup right now.');
      finishFakeProgress();
      await waitMinVisible();
      closeProgressModal();
      themedAlert('Backup Failed', 'Unable to backup right now.');
    } finally {
      clearProgressTimer();
      DeviceEventEmitter.emit('backup:manualStatus', false);
      setBusy(false);
    }
  };

  const handleDebugInfo = async () => {
    if (backupLocked) {
      return;
    }
    try {
      setBusy(true);
      console.log('🐛 [DEBUG] ===== Debug Info =====');

      await ensureDriveScopes();

      const firebaseUid = await AsyncStorage.getItem('firebaseUid');
      const backupFileId = await AsyncStorage.getItem('backup.fileId');
      const backupEmail = await AsyncStorage.getItem('backup.accountEmail');
      const lastBackup = await AsyncStorage.getItem('backup.lastSuccessAt');

      console.log('🐛 [DEBUG] FirebaseUid:', firebaseUid);
      console.log('🐛 [DEBUG] Backup FileId:', backupFileId);
      console.log('🐛 [DEBUG] Backup Email:', backupEmail);
      console.log('🐛 [DEBUG] Last Backup:', lastBackup);

      const files = await listAppDataFiles();

      console.log('🐛 [DEBUG] ===== End Debug Info =====');

      const fileNames = files.map(f => `${f.name} (${f.size} bytes)`).join('\n');
      themedAlert(
        'Debug Info',
        `FirebaseUid: ${firebaseUid}\n\nBackup FileId: ${backupFileId}\n\nFiles in Drive (${files.length}):\n${fileNames || 'None'}`,
        [{text: 'OK'}]
      );
    } catch (error) {
      console.error('🐛 [DEBUG] Error:', error);
      themedAlert('Debug Error', error.message);
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreBackup = async backup => {
    if (backupLocked || !backup?.id) {
      return;
    }
    let warning = formatRestoreWarning(null);
    try {
      warning = formatRestoreWarning(await getRestoreImpact(backup));
    } catch (error) {
      console.warn('Restore impact check failed:', error);
    }
    themedAlert(
      'Restore Backup',
      warning,
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Restore',
          style: 'destructive',
          onPress: async () => {
            try {
              setBusy(true);
              await restoreBackupByIdFlow({fileId: backup.id});
              themedAlert('Restore Complete', 'Backup restored successfully.', [
                {
                  text: 'OK',
                  onPress: () => RNRestart.Restart(),
                },
              ]);
            } catch (restoreError) {
              console.error('Restore failed:', restoreError);
              themedAlert('Restore Failed', 'Unable to restore backup.');
            } finally {
              setBusy(false);
            }
          },
        },
      ],
    );
  };

  const formatBackupLabel = (backup, index) => {
    const ordinal = ['2nd', '3rd'][index - 1] || `${index + 1}th`;
    return index === 0 ? 'Latest Backup' : `${ordinal} Latest Backup`;
  };

  const formatBackupMeta = backup => {
    const when = backup?.modifiedTime
      ? new Date(backup.modifiedTime).toLocaleString()
      : 'Unknown time';
    const size = Number(backup?.size || 0);
    const sizeLabel = size > 0
      ? `${Math.max(1, Math.round(size / 1024))} KB`
      : 'Unknown size';
    return `${when} • ${sizeLabel}`;
  };

  const backupCountOptions = BACKUP_VERSION_OPTIONS.map(option => ({
    id: String(option),
    title: `${option} ${option === 1 ? 'backup' : 'backups'}`,
    value: option,
  }));

  const backupFrequencyOptions = BACKUP_FREQUENCY_OPTIONS.map(option => ({
    id: option,
    title: FREQUENCY_LABELS[option],
    value: option,
  }));

  const frequencyPeriodLabel = FREQUENCY_PERIOD_LABELS[backupFrequency];
  const backupTimesOptions = BACKUP_TIMES_PER_PERIOD_OPTIONS.map(option => ({
    id: String(option),
    title: `${option} ${option === 1 ? 'time' : 'times'} a ${frequencyPeriodLabel}`,
    subtitle: formatBackupInterval(backupFrequency, option),
    value: option,
  }));

  const nextBackupLabel =
    nextBackupAt > Date.now()
      ? `Next backup after ${new Date(nextBackupAt).toLocaleString()}`
      : 'Next backup when you open the app';

  const backupRestoreOptions = recentBackups.map((backup, index) => ({
    id: backup.id || backup.name || String(index),
    title: formatBackupLabel(backup, index),
    subtitle: formatBackupMeta(backup),
    backup,
  }));

  const latestDriveBackup = recentBackups[0] || null;
  const latestSizeKb = Number(latestDriveBackup?.size || 0) > 0
    ? `${Math.max(1, Math.round(Number(latestDriveBackup.size) / 1024))} KB`
    : '';
  const lastBackupDisplay = lastBackupAt
    ? (latestSizeKb ? `${lastBackupAt} • ${latestSizeKb}` : lastBackupAt)
    : (latestDriveBackup ? formatBackupMeta(latestDriveBackup) : 'No backups yet');

  return (
    <View style={styles.container}>
      <PageHeader title="Backup & Restore" onBackPress={() => navigation.goBack()} />

      <ScrollView
        style={styles.contentWrapper}
        contentContainerStyle={styles.contentContainer}
        pointerEvents={backupLocked ? 'none' : 'auto'}>
        <View style={[styles.section, backupLocked && styles.sectionInactive]}>
          <View style={styles.heroRow}>
            <View style={styles.heroIconWrap}>
              <Icon
                name={latestDriveBackup || lastBackupAt ? 'cloud-done-outline' : 'cloud-outline'}
                size={24}
                color={colors.primary}
              />
            </View>
            <View style={styles.heroMeta}>
              <Text style={styles.heroTitle}>Last Backup</Text>
              <Text style={styles.heroTime}>{lastBackupDisplay}</Text>
              <Text style={styles.heroAccount} numberOfLines={1}>
                Google Drive: {accountEmail || 'Not selected'}
              </Text>
            </View>
          </View>
          <TouchableOpacity
            style={styles.heroButton}
            onPress={handleBackupNow}
            disabled={busy || backupLocked}>
            {busy ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <Text style={styles.primaryText}>Back Up Now</Text>
            )}
          </TouchableOpacity>
        </View>

        <View style={[styles.section, backupLocked && styles.sectionInactive]}>
          <View style={styles.settingRowTop}>
            <View style={styles.settingTextCol}>
              <Text style={styles.sectionTitle}>Auto Backup</Text>
              <Text style={styles.subText}>
                {backupEnabled
                  ? `Backs up when data changes. ${nextBackupLabel}.`
                  : 'Auto backup is off. Use Back Up Now anytime.'}
              </Text>
            </View>
            <ToggleSwitch
              value={backupEnabled}
              onValueChange={handleToggleBackup}
              disabled={backupLocked}
            />
          </View>
          {backupEnabled ? (
            <View style={styles.autoScheduleGrid}>
              <View style={styles.selectWrap}>
                <BackupRestoreSelect
                  label="Frequency"
                  selectedId={backupFrequency}
                  valueLabel={FREQUENCY_LABELS[backupFrequency]}
                  options={backupFrequencyOptions}
                  disabled={busy || backupLocked}
                  onSelect={option => handleBackupFrequencyChange(option.value)}
                />
              </View>
              <View style={styles.selectWrap}>
                <BackupRestoreSelect
                  label={`Times per ${frequencyPeriodLabel}`}
                  selectedId={String(backupTimesPerPeriod)}
                  valueLabel={`${backupTimesPerPeriod} ${
                    backupTimesPerPeriod === 1 ? 'time' : 'times'
                  }`}
                  options={backupTimesOptions}
                  disabled={busy || backupLocked}
                  onSelect={option => handleBackupTimesChange(option.value)}
                />
              </View>
            </View>
          ) : null}

          <View style={styles.settingDivider} />

          <View style={styles.settingRow}>
            <View style={styles.settingTextCol}>
              <Text style={styles.sectionTitle}>Include Voice Notes</Text>
              <Text style={styles.subText}>Include chat voice recordings in backup.</Text>
            </View>
            <ToggleSwitch
              value={includeVoiceNotes}
              onValueChange={handleToggleVoiceNotes}
              disabled={backupLocked}
            />
          </View>

          <View style={styles.settingDivider} />

          <View style={styles.settingRow}>
            <View style={styles.settingTextCol}>
              <Text style={styles.sectionTitle}>Include Photos & Receipts</Text>
              <Text style={styles.subText}>Include bill receipts and chat photos in backup.</Text>
            </View>
            <ToggleSwitch
              value={includeReceipts}
              onValueChange={handleToggleReceipts}
              disabled={backupLocked}
            />
          </View>

          <View style={styles.settingDivider} />

          <View style={styles.copiesWrap}>
            <BackupRestoreSelect
              label="Backup Copies to Keep"
              selectedId={String(backupVersionCount)}
              valueLabel={`${backupVersionCount} ${
                backupVersionCount === 1 ? 'backup copy' : 'backup copies'
              }`}
              helperText="Choose how many backup copies to keep on Google Drive."
              options={backupCountOptions}
              disabled={busy || backupLocked}
              onSelect={option => handleBackupVersionChange(option.value)}
            />
            {backupVersionSaved ? (
              <Text style={styles.savedText}>Saved</Text>
            ) : null}
          </View>
        </View>

        <View style={[styles.section, styles.actions, backupLocked && styles.sectionInactive]}>
          <BackupRestoreSelect
            label="Recent Backups"
            options={backupRestoreOptions}
            disabled={busy || backupLocked}
            onSelect={option => handleRestoreBackup(option.backup)}
            renderTrigger={({onPress, disabled: triggerDisabled}) => (
              <TouchableOpacity
                activeOpacity={0.85}
                style={[styles.recentBackupsBtn, triggerDisabled && styles.sectionInactive]}
                onPress={onPress}
                disabled={triggerDisabled}>
                <View style={styles.recentBackupsLeft}>
                  <View style={styles.recentBackupsTextCol}>
                    <Text style={styles.recentBackupsTitle}>
                      Check Recent Backups{recentBackups.length > 0 ? ` (${recentBackups.length})` : ''}
                    </Text>
                    <Text style={styles.recentBackupsSub}>
                      {recentBackups.length > 0
                        ? 'View and restore from your saved Google Drive backups'
                        : 'No backups found on Google Drive'}
                    </Text>
                  </View>
                </View>
                <Icon name="chevron-forward" size={18} color={colors.text.secondary} />
              </TouchableOpacity>
            )}
          />
        </View>
      </ScrollView>
      {backupLocked ? (
        <View style={styles.lockMessageWrap}>
          <Text style={styles.lockMessageText}>{backupLockMessage || 'Complete profile setup to use backup and restore'}</Text>
        </View>
      ) : null}

      <BackupProgressModal
        visible={progressVisible}
        progressAnim={progressAnim}
        progressPercent={progressPercent}
        title={progressTitle}
        subtitle={progressSubtitle}
      />
    </View>
  );
};

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.headerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.headerBorder,
  },
  backButton: {
    padding: 6,
  },
  title: {
    flex: 1,
    textAlign: 'center',
    fontSize: fontSize.large,
    fontWeight: fontWeight.semibold,
    color: colors.headerText,
  },
  headerSpacer: {
    width: 34,
  },
  contentWrapper: {
    flex: 1,
  },
  contentContainer: {
    paddingTop: spacing.sm,
    paddingBottom: spacing.lg,
  },
  sectionInactive: {
    opacity: 0.45,
  },
  section: {
    backgroundColor: colors.card,
    marginTop: spacing.sm,
    marginHorizontal: spacing.md,
    padding: spacing.md,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
  },
  heroRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  heroIconWrap: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.surfaceMuted || colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.md,
  },
  heroMeta: {
    flex: 1,
  },
  heroTitle: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
  },
  heroTime: {
    marginTop: 2,
    fontSize: fontSize.small,
    color: colors.text.secondary,
    fontWeight: fontWeight.medium,
  },
  heroAccount: {
    marginTop: 2,
    fontSize: fontSize.small,
    color: colors.text.secondary,
  },
  heroButton: {
    marginTop: spacing.md,
    backgroundColor: colors.primary,
    paddingVertical: 13,
    borderRadius: 999,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.primary,
  },
  settingRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  settingTextCol: {
    flex: 1,
    marginRight: spacing.md,
  },
  autoScheduleGrid: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  copiesWrap: {
    position: 'relative',
  },
  recentBackupsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  recentBackupsLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: spacing.sm,
  },
  recentBackupsTextCol: {
    flex: 1,
  },
  recentBackupsTitle: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
  },
  recentBackupsSub: {
    marginTop: 2,
    fontSize: fontSize.small,
    color: colors.text.secondary,
  },
  sectionTitle: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
  },
  emailDisplay: {
    marginTop: spacing.sm,
    padding: spacing.sm,
    backgroundColor: colors.input,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
  },
  emailText: {
    fontSize: fontSize.regular,
    color: colors.text.primary,
    fontWeight: fontWeight.medium,
  },
  storageText: {
    marginTop: spacing.xs,
    fontSize: fontSize.small,
    color: colors.text.secondary,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.sm,
  },
  rowText: {
    fontSize: fontSize.regular,
    color: colors.text.primary,
    flex: 1,
    marginRight: spacing.sm,
  },
  selectWrap: {
    flex: 1,
  },
  linkButton: {
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  linkText: {
    fontSize: fontSize.small,
    color: colors.primary,
    fontWeight: fontWeight.semibold,
  },
  subText: {
    marginTop: spacing.xs,
    fontSize: fontSize.small,
    color: colors.text.secondary,
  },
  settingDivider: {
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
    height: 1,
    backgroundColor: colors.border,
  },
  actions: {
    marginBottom: spacing.sm,
  },
  lockMessageWrap: {
    marginHorizontal: spacing.md,
    marginBottom: spacing.lg,
    marginTop: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    backgroundColor: colors.card,
  },
  lockMessageText: {
    fontSize: fontSize.small,
    color: colors.text.secondary,
    textAlign: 'center',
    fontWeight: fontWeight.medium,
  },
  primaryButton: {
    backgroundColor: colors.primary,
    paddingVertical: 14,
    borderRadius: 999,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.primary,
  },
  primaryText: {
    color: colors.onPrimary,
    fontWeight: fontWeight.semibold,
  },
  secondaryButton: {
    marginTop: spacing.sm,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
  },
  secondaryText: {
    color: colors.text.primary,
    fontWeight: fontWeight.semibold,
  },
  savedText: {
    color: colors.success,
    fontSize: fontSize.small,
    fontWeight: fontWeight.semibold,
  },
  debugButton: {
    marginTop: spacing.sm,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: colors.surfaceMuted,
    borderRadius: 8,
  },
  debugText: {
    color: colors.text.secondary,
    fontWeight: fontWeight.semibold,
    fontSize: fontSize.small,
  },
});

export default BackupScreen;

