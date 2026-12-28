import React, {useEffect, useRef, useState, useCallback, useMemo} from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Pressable,
  FlatList,
  Platform,
  TextInput,
  Animated,
  DeviceEventEmitter,
  InteractionManager,
} from 'react-native';
import AppModal from '../components/ui/AppModal';
import Icon from 'react-native-vector-icons/Ionicons';
import MaterialIcon from 'react-native-vector-icons/MaterialIcons'; // For push-pin icon
import AsyncStorage from '@react-native-async-storage/async-storage';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {spacing, fontSize, fontWeight, radius, typography} from '../utils/theme';
import Card from '../components/ui/Card';
import EmptyState from '../components/ui/EmptyState';
import SectionHeader from '../components/ui/SectionHeader';
import Skeleton from '../components/ui/Skeleton';
import {useToast} from '../hooks/useToast';
import {useCurrencySymbol} from '../hooks/useCurrencySymbol';
import {markBackupDirty} from '../utils/backupQueue';
import {
  getAllContactBalances,
  getLedgerStatistics,
  deleteContactAndTransactions,
  setContactName,
  getContactName,
  deleteContactName,
  getLatestTransactionDateByContact,
  getLatestTransactionByContact,
  readLedgerContactRows,
} from '../services/ledgerDatabase';
import {
  deleteConversationCascade,
  deleteConversationsByOtherUserId,
  getUnreadCountForOtherUserId,
  getCachedUser,
  getLatestMessagePerUser,
} from '../services/chatDatabase';
import {
  clearContactScrollAnchor,
  invalidateContactDetailCache,
  invalidateContactIdentityCache,
  warmDeviceContactsPhoneCache,
} from '../services/ledgerDetailCache';
import {ensureLedgerFeatureDatabasesReady} from '../services/dbLifecycleManager';
import TapEffect from '../components/ui/TapEffect';
import SetupRequirePopup from '../components/setuprequirepopup';
import LedgerSummaryHeader from '../ui/LedgerSummaryHeader';
import LedgerContactRow from '../ui/LedgerContactRow';
import {useChatStore} from '../context/ChatStore';
import {useTheme} from '../context/ThemeContext';
import {useAppAlert} from '../context/AppAlertContext';
import {createPerfTimer, perfLog, perfNow} from '../utils/perfLogger';
import {readCachedSessionUser} from '../services/sessionService';
import {getLedgerNetOutstandingLabel} from '../utils/ledgerBalanceLabel';
import {
  deriveIsAppUser,
  derivePeerUserId,
  mergeInstallState,
  normalizeInstallState,
  normalizeLedgerContactIdentity,
} from '../services/ledgerChatIdentityService';
import {resolveInitialContactIdentity} from '../services/ledgerContactBootstrapService';
import {
  PLACEHOLDER_CONTACT_NAMES,
  deleteLedgerContact,
  readLedgerContacts,
  readPinnedLedgerContactIds,
  saveLedgerContacts,
  selfHealLedgerContactsSync,
  writePinnedLedgerContactIds,
} from '../services/ledgerContactStore';

const LEDGER_CHAT_CACHE_PREFIX = 'ledgerChatCache:';
// The contact fields kept in the Ledger list (savedName lives in contact_names).
const toStoredContact = contact => {
  const phone = contact.phoneNumbers?.find(item => String(item.number || '').trim())?.number;
  return {
    recordID: contact.recordID,
    displayName: contact.displayName || '',
    givenName: contact.givenName || '',
    familyName: contact.familyName || '',
    phoneNumbers: phone ? [{number: phone}] : [],
    isAppUser: contact.isAppUser === true || Number(contact.isAppUser) === 1 ? 1 : 0,
    userId: String(contact.userId || '').trim(),
    username: String(contact.username || '').trim(),
    appInstallState: normalizeInstallState(contact.appInstallState),
    addedAt: Math.max(0, Number(contact.addedAt) || 0),
    lastChatActivityAt: Math.max(0, Number(contact.lastChatActivityAt) || 0),
  };
};

const logLedgerScreenDiag = (stage, payload = {}) => {
  if (!__DEV__) {
    return;
  }
  console.log(`[LEDGER_SCREEN_DIAG][${stage}]`, payload);
};
const formatRelativeTime = ts => {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
};

const getActivityTimestampForContact = (contact, latestDates = {}) => {
  const recordId = String(contact?.recordID || '');
  const transactionAt = Math.max(0, Number(latestDates?.[recordId]) || 0);
  const chatAt = Math.max(0, Number(contact?.lastChatActivityAt) || 0);
  const addedAt = Math.max(0, Number(contact?.addedAt) || 0);
  return Math.max(transactionAt, chatAt, addedAt);
};

// Pure helper for sorting contacts by pinned status & recent activity.
const sortContactsByPinned = (contactsList, pinnedIds, latestDates = {}) => {
  if (!contactsList || contactsList.length === 0) {
    return [];
  }
  const pinnedOrder = new Map();
  pinnedIds.forEach((id, index) => {
    pinnedOrder.set(id, index);
  });

  const pinned = contactsList.filter(contact => pinnedOrder.has(contact.recordID));
  const unpinned = contactsList.filter(contact => !pinnedOrder.has(contact.recordID));

  pinned.sort((a, b) => pinnedOrder.get(a.recordID) - pinnedOrder.get(b.recordID));
  unpinned.sort((a, b) => {
    const dateA = getActivityTimestampForContact(a, latestDates);
    const dateB = getActivityTimestampForContact(b, latestDates);
    if (dateB !== dateA) {
      return dateB - dateA;
    }
    const nameA = String(a?.savedName || a?.displayName || '').toLowerCase();
    const nameB = String(b?.savedName || b?.displayName || '').toLowerCase();
    return nameA.localeCompare(nameB);
  });

  return [...pinned, ...unpinned];
};

const LedgerScreen = ({navigation}) => {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  const {showAlert} = useAppAlert();
  const styles = React.useMemo(() => createStyles(colors), [colors]);
  const themedAlert = useCallback(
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
  const screenMountedAtRef = useRef(perfNow());
  const {showToast} = useToast();
  const currencySymbol = useCurrencySymbol();
  const chatStoreState = useChatStore();
  const ledgerPerfLog = () => {};
  const logLedgerPerf = useCallback((event, payload = {}) => {
    perfLog('ledger-screen', event, payload);
  }, []);
  const ZERO_BALANCE = useMemo(() => Object.freeze({netBalance: 0}), []);
  const initialListSnapshotRef = useRef(null);
  if (!initialListSnapshotRef.current) {
    try {
      ensureLedgerFeatureDatabasesReady();
      selfHealLedgerContactsSync();
      const rows = readLedgerContactRows();
      if (Array.isArray(rows) && rows.length > 0) {
        const initialPinned = rows
          .filter(row => row.pinOrder !== null)
          .sort((a, b) => a.pinOrder - b.pinOrder)
          .map(row => row.recordId);
        const balances = getAllContactBalances();
        const stats = getLedgerStatistics();
        const latestDates = getLatestTransactionDateByContact();
        const normalized = rows.map(row => {
          const contact = row.data || {};
          const canonicalIdentity = normalizeLedgerContactIdentity(contact);
          const resolvedRecordId = canonicalIdentity.recordID || String(row.recordId || '').trim();
          const rawName = String(contact.displayName || '').trim();
          const displayName =
            rawName && !PLACEHOLDER_CONTACT_NAMES.has(rawName.toLowerCase()) ? rawName : '';
          const savedNameRaw = getContactName(resolvedRecordId);
          const savedNameTrimmed = String(savedNameRaw || '').trim();
          const savedName =
            savedNameTrimmed && !PLACEHOLDER_CONTACT_NAMES.has(savedNameTrimmed.toLowerCase())
              ? savedNameTrimmed
              : null;
          return {
            ...contact,
            recordID: resolvedRecordId,
            displayName,
            savedName,
            isAppUser: canonicalIdentity.isAppUser,
            userId: canonicalIdentity.userId,
            username: canonicalIdentity.username,
            appInstallState: canonicalIdentity.appInstallState,
            addedAt: Math.max(0, Number(contact.addedAt) || 0),
            lastChatActivityAt: Math.max(0, Number(contact.lastChatActivityAt) || 0),
          };
        });
        const rowIdMatchedSet = new Set(
          rows
            .filter(row => {
              const canonicalIdentity = normalizeLedgerContactIdentity(row.data || {});
              const resolvedId = canonicalIdentity.recordID || String(row.recordId || '').trim();
              return resolvedId && resolvedId === String(row.recordId || '').trim();
            })
            .map(row => String(row.recordId || '').trim()),
        );
        const sorted = sortContactsByPinned(normalized, initialPinned, latestDates);
        const photoMap = {};
        const nameMap = {};
        const activityMap = {};
        const unreadMap = {};
        const chatMap = getLatestMessagePerUser();
        const ledgerMap = getLatestTransactionByContact();
        sorted.forEach(c => {
          const isApp =
            deriveIsAppUser({
              userId: c.userId || c.firebaseUid,
              appInstallState: c.appInstallState,
            }) === 1;
          const installed = normalizeInstallState(c.appInstallState) === 'installed';
          if (isApp && installed && c.userId) {
            const cached = getCachedUser(c.userId);
            if (cached?.photo_url) photoMap[c.recordID] = cached.photo_url;
            if (cached?.display_name) nameMap[c.recordID] = cached.display_name;
          }
          if (c.userId) {
            unreadMap[c.recordID] = getUnreadCountForOtherUserId(c.userId);
          }
          const chatEntry = c.userId ? chatMap[c.userId] : null;
          const ledgerEntry = ledgerMap[c.recordID];
          const chatTs = chatEntry?.timestamp || 0;
          const ledgerTs = ledgerEntry?.timestamp || 0;
          if (chatEntry && ledgerEntry) {
            activityMap[c.recordID] =
              chatTs >= ledgerTs
                ? {kind: 'chat', ...chatEntry, timestamp: chatTs}
                : {kind: 'ledger', ...ledgerEntry};
          } else if (chatEntry) {
            activityMap[c.recordID] = {kind: 'chat', ...chatEntry, timestamp: chatTs};
          } else if (ledgerEntry) {
            activityMap[c.recordID] = {kind: 'ledger', ...ledgerEntry};
          }
        });
        initialListSnapshotRef.current = {
          hydrated: true,
          contacts: sorted,
          pinned: initialPinned,
          balances,
          stats,
          latestDates,
          photoMap,
          nameMap,
          activityMap,
          unreadMap,
          persistedContacts: new Map(
            sorted
              .filter(contact => rowIdMatchedSet.has(String(contact.recordID)))
              .map(contact => [
                String(contact.recordID),
                JSON.stringify(toStoredContact(contact)),
              ]),
          ),
          persistedPinned: JSON.stringify(initialPinned),
        };
      } else {
        initialListSnapshotRef.current = {hydrated: false};
      }
    } catch (snapshotError) {
      console.warn('LedgerScreen Frame-0 snapshot hydration failed:', snapshotError);
      initialListSnapshotRef.current = {hydrated: false};
    }
  }
  const initialListSnapshot = initialListSnapshotRef.current;
  const [contacts, setContacts] = useState(() => initialListSnapshot.contacts || []);
  const [contactsHydrated, setContactsHydrated] = useState(() => Boolean(initialListSnapshot.hydrated));
  const [contactBalances, setContactBalances] = useState(() => initialListSnapshot.balances || {});
  const [overallBalance, setOverallBalance] = useState(
    () =>
      initialListSnapshot.stats || {
        totalPaid: 0,
        totalGet: 0,
        netBalance: 0,
      },
  );
  const [latestTransactionDates, setLatestTransactionDates] = useState(
    () => initialListSnapshot.latestDates || {},
  );
  const hasStartupBalancesRefreshRun = useRef(Boolean(initialListSnapshot.hydrated));
  const persistedContactsRef = useRef(
    initialListSnapshot.persistedContacts instanceof Map
      ? initialListSnapshot.persistedContacts
      : new Map(),
  );
  const persistedPinnedRef = useRef(
    typeof initialListSnapshot.persistedPinned === 'string'
      ? initialListSnapshot.persistedPinned
      : null,
  );
  const skipInitialVisualMapsRef = useRef(Boolean(initialListSnapshot.hydrated));
  const loadStoredDataRef = useRef(null);
  const handleAddContactRef = useRef(null);

  // For context menu
  const [contextMenuVisible, setContextMenuVisible] = useState(false);
  const [selectedContact, setSelectedContact] = useState(null);
  const [pinnedContactIds, setPinnedContactIds] = useState(() => initialListSnapshot.pinned || []);
  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const contentTranslateY = useRef(new Animated.Value(300)).current;

  // For rename modal
  const [renameModalVisible, setRenameModalVisible] = useState(false);
  const [newName, setNewName] = useState('');
  const [renameContact, setRenameContact] = useState(null);
  const [originalContactName, setOriginalContactName] = useState('');
  const [showSetupRequiredPopup, setShowSetupRequiredPopup] = useState(false);
  const [setupPopupUser, setSetupPopupUser] = useState({});
  const [contactPhotoURLs, setContactPhotoURLs] = useState(() => initialListSnapshot.photoMap || {});
  const [contactCachedNames, setContactCachedNames] = useState(() => initialListSnapshot.nameMap || {});
  const [contactLastActivity, setContactLastActivity] = useState(
    () => initialListSnapshot.activityMap || {},
  );
  const [contactUnreadCounts, setContactUnreadCounts] = useState(
    () => initialListSnapshot.unreadMap || {},
  );

  useEffect(() => {
    logLedgerPerf('screen-mounted');
    const warmTask = InteractionManager.runAfterInteractions(() => {
      warmDeviceContactsPhoneCache();
    });
    return () => {
      warmTask.cancel();
      logLedgerPerf('screen-unmounted', {
        aliveMs: Math.max(0, perfNow() - screenMountedAtRef.current),
      });
    };
  }, [logLedgerPerf]);

  const normalizeValidContactName = useCallback((value) => {
    const raw = String(value || '').trim();
    if (!raw) {
      return '';
    }
    if (PLACEHOLDER_CONTACT_NAMES.has(raw.toLowerCase())) {
      return '';
    }
    return raw;
  }, []);

  const normalizeStoredContact = useCallback((contact = {}) => {
    const canonicalIdentity = normalizeLedgerContactIdentity(contact);
    const displayName = normalizeValidContactName(contact.displayName);
    const addedAt = Math.max(0, Number(contact.addedAt) || 0);
    const lastChatActivityAt = Math.max(0, Number(contact.lastChatActivityAt) || 0);

    return {
      ...contact,
      recordID: canonicalIdentity.recordID || String(contact.recordID || '').trim(),
      displayName,
      isAppUser: canonicalIdentity.isAppUser,
      userId: canonicalIdentity.userId,
      username: canonicalIdentity.username,
      appInstallState: canonicalIdentity.appInstallState,
      addedAt,
      lastChatActivityAt,
    };
  }, [normalizeValidContactName]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('ledger:addContact', contact => {
      handleAddContactRef.current?.(contact);
    });
    return () => {
      sub.remove();
    };
  }, []);


  const buildContactVisualMaps = useCallback(contactList => {
    const photoMap = {};
    const nameMap = {};
    const activityMap = {};
    const unreadMap = {};
    const list = Array.isArray(contactList) ? contactList : [];
    list.forEach(c => {
      const isApp =
        deriveIsAppUser({
          userId: c.userId || c.firebaseUid,
          appInstallState: c.appInstallState,
        }) === 1;
      const installed = normalizeInstallState(c.appInstallState) === 'installed';
      if (isApp && installed && c.userId) {
        const cached = getCachedUser(c.userId);
        if (cached?.photo_url) {
          photoMap[c.recordID] = cached.photo_url;
        }
        if (cached?.display_name) {
          nameMap[c.recordID] = cached.display_name;
        }
      }
      if (c.userId) {
        unreadMap[c.recordID] = getUnreadCountForOtherUserId(c.userId);
      }
    });
    try {
      const chatMap = getLatestMessagePerUser();
      const ledgerMap = getLatestTransactionByContact();
      list.forEach(c => {
        const chatEntry = c.userId ? chatMap[c.userId] : null;
        const ledgerEntry = ledgerMap[c.recordID];
        const chatTs = chatEntry?.timestamp || 0;
        const ledgerTs = ledgerEntry?.timestamp || 0;
        if (!chatEntry && !ledgerEntry) return;
        if (chatEntry && ledgerEntry) {
          if (chatTs >= ledgerTs) {
            activityMap[c.recordID] = {kind: 'chat', ...chatEntry, timestamp: chatTs};
          } else {
            activityMap[c.recordID] = {kind: 'ledger', ...ledgerEntry};
          }
        } else if (chatEntry) {
          activityMap[c.recordID] = {kind: 'chat', ...chatEntry, timestamp: chatTs};
        } else if (ledgerEntry) {
          activityMap[c.recordID] = {kind: 'ledger', ...ledgerEntry};
        }
      });
    } catch (_) {}
    return {photoMap, nameMap, activityMap, unreadMap};
  }, []);

  useEffect(() => {
    const loadStoredData = async () => {
      const perf = createPerfTimer('ledger-screen', 'load-stored-data');
      try {
        ensureLedgerFeatureDatabasesReady();
        const storedContacts = await readLedgerContacts();
        const normalizedStoredContacts = storedContacts.map(contact =>
          normalizeStoredContact(contact),
        );

        // Fetch Names for reconciled contacts
        const contactsWithNames = await Promise.all(
          normalizedStoredContacts.map(async contact => {
            const savedNameRaw = await getContactName(contact.recordID);
            const savedName = normalizeValidContactName(savedNameRaw);
            if (savedName) {
              return {...contact, savedName};
            }
            const deviceName = normalizeValidContactName(getContactNameFromDevice(contact));
            if (deviceName) {
              await setContactName(contact.recordID, deviceName);
              return {...contact, savedName: deviceName};
            }
            if (savedNameRaw && !savedName) {
              await deleteContactName(contact.recordID);
            }
            return {...contact, savedName: null};
          }),
        );
        const storedPinned = await readPinnedLedgerContactIds();
        const balances = getAllContactBalances();
        const stats = getLedgerStatistics();
        const latestDates = getLatestTransactionDateByContact();
        const sortedContacts = sortContactsByPinned(contactsWithNames, storedPinned, latestDates);
        const {photoMap, nameMap, activityMap, unreadMap} = buildContactVisualMaps(sortedContacts);

        // What is stored now; later saves only write contacts that changed.
        persistedContactsRef.current = new Map(
          sortedContacts.map(contact => [
            String(contact.recordID),
            JSON.stringify(toStoredContact(contact)),
          ]),
        );
        persistedPinnedRef.current = JSON.stringify(storedPinned);
        hasStartupBalancesRefreshRun.current = true;
        setContactBalances(balances);
        setOverallBalance(stats);
        setLatestTransactionDates(latestDates);
        setContactPhotoURLs(photoMap);
        setContactCachedNames(nameMap);
        setContactLastActivity(activityMap);
        setContactUnreadCounts(unreadMap);
        setPinnedContactIds(storedPinned);
        setContacts(sortedContacts);
        setContactsHydrated(true);
        perf.end({
          contactsCount: sortedContacts.length,
        });
      } catch (error) {
        // Stay unhydrated: nothing is saved from an empty list, and the next
        // focus retries the load.
        console.error('Failed to load stored data:', error);
        perf.fail(error);
      }
    };
    loadStoredDataRef.current = loadStoredData;
    if (!initialListSnapshotRef.current?.hydrated) {
      loadStoredData();
    }
  }, [buildContactVisualMaps, normalizeStoredContact, normalizeValidContactName]);




  const getContactDisplayName = useCallback(async (contact) => {
    const savedName = await getContactName(contact.recordID);
    if (savedName) {
        return savedName;
    }
    const fullName = [contact.givenName, contact.familyName]
      .filter(Boolean)
      .join(' ')
      .trim();
    return fullName || contact.displayName || 'Unnamed Contact';
  }, []);

  const loadBalances = useCallback(async (contactsOverride) => {
    const perf = createPerfTimer('ledger-screen', 'load-balances');
    try {
      const baseContacts = Array.isArray(contactsOverride)
        ? contactsOverride
        : (await readLedgerContacts()).map(c => normalizeStoredContact(c));
      const balances = getAllContactBalances();
      setContactBalances(balances);
      const stats = getLedgerStatistics();
      setOverallBalance(stats);
      const latestDates = getLatestTransactionDateByContact();
      setLatestTransactionDates(latestDates);

      // Fetch Names for current contacts to ensure display names are updated
      const contactsWithUpdatedNames = await Promise.all(
        baseContacts.map(async (contact) => {
          const savedName = await getContactName(contact.recordID);
          return { ...contact, savedName: savedName || null };
        })
      );
      const sorted = sortContactsByPinned(contactsWithUpdatedNames, pinnedContactIds, latestDates);
      persistedContactsRef.current = new Map(
        sorted.map(c => [
          String(c.recordID),
          JSON.stringify(toStoredContact(c)),
        ]),
      );
      setContacts(sorted);
      perf.end({
        contactsCount: contactsWithUpdatedNames.length,
        balancesCount: Object.keys(balances || {}).length,
      });
    } catch (error) {
      perf.fail(error);
      throw error;
    }
  }, [pinnedContactIds, normalizeStoredContact]);

  useEffect(() => {
    let focusTask = null;
    const cancelFocusTask = () => {
      if (focusTask && typeof focusTask.cancel === 'function') {
        focusTask.cancel();
      }
      focusTask = null;
    };
    const unsubscribeFocus = navigation.addListener('focus', () => {
      cancelFocusTask();
      if (!contactsHydrated) {
        loadStoredDataRef.current?.();
        return;
      }
      // Refresh metrics synchronously on focus so returning from an entry edit never lags behind animation.
      try {
        setContactBalances(getAllContactBalances());
        setOverallBalance(getLedgerStatistics());
      } catch (err) {
        console.warn('Immediate focus metrics refresh failed:', err);
      }
      focusTask = InteractionManager.runAfterInteractions(async () => {
        focusTask = null;
        const perf = createPerfTimer('ledger-screen', 'focus-load-balances');
        try {
          await loadBalances();
          perf.end();
        } catch (error) {
          perf.fail(error);
        }
      });
    });
    const unsubscribeBlur = navigation.addListener('blur', cancelFocusTask);
    return () => {
      cancelFocusTask();
      unsubscribeFocus();
      unsubscribeBlur();
    };
  }, [navigation, contactsHydrated, loadBalances]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('ledger:updated', () => {
      try {
        setContactBalances(getAllContactBalances());
        setOverallBalance(getLedgerStatistics());
        setLatestTransactionDates(getLatestTransactionDateByContact());
      } catch (err) {
        console.warn('ledger:updated metrics refresh failed:', err);
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!contactsHydrated) {
      return;
    }
    if (!navigation?.isFocused?.()) {
      return;
    }
    if (hasStartupBalancesRefreshRun.current) {
      return;
    }

    hasStartupBalancesRefreshRun.current = true;
    loadBalances().catch(error => {
      hasStartupBalancesRefreshRun.current = false;
      console.error('Failed to refresh startup ledger balances:', error);
    });
  }, [contactsHydrated, navigation, loadBalances]);


  // Saves only contacts whose stored fields changed. Contacts missing from
  // this screen's state are never removed from storage; Delete does that.
  useEffect(() => {
    const persistContacts = async () => {
      try {
        const changed = [];
        contacts.forEach(contact => {
          const stored = toStoredContact(contact);
          const serialized = JSON.stringify(stored);
          const key = String(stored.recordID);
          if (persistedContactsRef.current.get(key) !== serialized) {
            persistedContactsRef.current.set(key, serialized);
            changed.push(stored);
          }
        });
        if (changed.length && (await saveLedgerContacts(changed))) {
          markBackupDirty();
        }
      } catch (error) {
        console.error('Failed to store contacts:', error);
      }
    };
    if (contactsHydrated) {
      persistContacts();
    }
  }, [contacts, contactsHydrated]);

  useEffect(() => {
    // Persist pinned IDs
    const persistPinnedIds = async () => {
      try {
        const serialized = JSON.stringify(pinnedContactIds);
        if (persistedPinnedRef.current === serialized) {
          return;
        }
        persistedPinnedRef.current = serialized;
        await writePinnedLedgerContactIds(pinnedContactIds);
        markBackupDirty();
      } catch (error) {
        console.error('Failed to save pinned contact IDs:', error);
      }
    };
    if (contactsHydrated) { // Only persist once contacts are loaded to avoid overwriting initial state
      persistPinnedIds();
      // Also resort contacts whenever pinnedContactIds change
      setContacts(current =>
        sortContactsByPinned(current, pinnedContactIds, latestTransactionDates)
      );
    }
  }, [pinnedContactIds, contactsHydrated, latestTransactionDates]);




  const getContactNameFromDevice = contact => {
    const fullName = [contact.givenName, contact.familyName]
      .filter(Boolean)
      .join(' ')
      .trim();
    return fullName || contact.displayName || 'Unnamed Contact';
  };











  const handleAddContact = async contact => {
    logLedgerScreenDiag('ADD_CONTACT_EVENT', {
      incomingRecordId: String(contact?.recordID || '').trim(),
      incomingUserId: String(
        contact?.userId || contact?.firebaseUid || contact?.appUser?.firebaseUid || '',
      ).trim(),
      incomingInstallState: String(contact?.appInstallState || '').trim().toLowerCase(),
      incomingIsAppUser: Number(contact?.isAppUser || 0),
    });
    const canonicalIdentity = normalizeLedgerContactIdentity(contact);
    const rawIncomingUserId = canonicalIdentity.userId;
    const canonicalRecordId =
      canonicalIdentity.recordID || String(contact?.recordID || '').trim();
    const normalizedContact = {
      ...contact,
      recordID: canonicalRecordId || String(contact?.recordID || ''),
      userId: rawIncomingUserId,
      appInstallState: normalizeInstallState(contact?.appInstallState),
      orderNeutralUpdate: contact?.orderNeutralUpdate === true,
      isAppUser: canonicalIdentity.isAppUser,
    };

    const existingNameRaw = await getContactName(normalizedContact.recordID);
    const existingName = normalizeValidContactName(existingNameRaw);
    const incomingName = normalizeValidContactName(getContactNameFromDevice(normalizedContact));
    const displayName = existingName || incomingName || null;

    if (incomingName && (!existingName || (existingNameRaw && !existingName))) {
      await setContactName(normalizedContact.recordID, displayName);
    }

    const contactAddedAt = Math.max(0, Number(normalizedContact?.addedAt) || Date.now());
    const contactWithName = {
      ...normalizedContact,
      savedName: displayName || null,
      addedAt: contactAddedAt,
      lastChatActivityAt: Math.max(0, Number(normalizedContact?.lastChatActivityAt) || 0),
    };

    const currentStored = (await readLedgerContacts()).map(c => normalizeStoredContact(c));
    const incomingId = String(normalizedContact.recordID);
    const incomingUserId = String(normalizedContact.userId || '').trim();
    const existing = currentStored.find(item => {
      if (String(item.recordID) === incomingId) {
        return true;
      }
      return Boolean(incomingUserId && String(item.userId || '').trim() === incomingUserId);
    });

    let persistedContact = contactWithName;
    if (existing) {
      const existingAddedAt = Math.max(0, Number(existing?.addedAt) || 0);
      const incomingAddedAt = Math.max(0, Number(normalizedContact?.addedAt) || 0);
      const merged = {
        ...existing,
        ...normalizedContact,
        savedName: normalizeValidContactName(existing.savedName) || displayName || null,
        addedAt: normalizedContact.orderNeutralUpdate
          ? existingAddedAt || incomingAddedAt
          : Math.max(0, existingAddedAt, incomingAddedAt),
        lastChatActivityAt: Math.max(
          0,
          Number(existing?.lastChatActivityAt) || 0,
          Number(normalizedContact?.lastChatActivityAt) || 0,
        ),
        userId: String(existing.userId || normalizedContact.userId || '').trim(),
        username: String(existing.username || normalizedContact.username || '').trim(),
        appInstallState: mergeInstallState({
          previousState: existing.appInstallState,
          nextState: normalizedContact.appInstallState,
          allowInstalledRecovery: normalizedContact.orderNeutralUpdate !== true,
        }),
      };
      const mergedIdentity = normalizeLedgerContactIdentity(merged, {
        previousInstallState: existing.appInstallState,
        allowInstalledRecovery: normalizedContact.orderNeutralUpdate !== true,
      });
      merged.isAppUser = mergedIdentity.isAppUser;
      merged.userId = mergedIdentity.userId;
      merged.appInstallState = mergedIdentity.appInstallState;
      persistedContact = merged;
      logLedgerScreenDiag('MERGE_EXISTING', {
        recordId: String(merged?.recordID || '').trim(),
        userId: String(merged?.userId || '').trim(),
        appInstallState: String(merged?.appInstallState || '').trim().toLowerCase(),
        isAppUser: Number(merged?.isAppUser || 0),
      });
    } else {
      logLedgerScreenDiag('MERGE_NEW', {
        recordId: String(contactWithName?.recordID || '').trim(),
        userId: String(contactWithName?.userId || '').trim(),
        appInstallState: String(contactWithName?.appInstallState || '').trim().toLowerCase(),
        isAppUser: Number(contactWithName?.isAppUser || 0),
      });
    }

    // Persist to SSOT store first, then reload authoritative full list
    try {
      const phone = normalizedContact.phoneNumbers?.find(item =>
        String(item.number || '').trim()
      )?.number;
      const payload = {
        recordID: persistedContact.recordID,
        displayName: normalizeValidContactName(persistedContact.displayName),
        givenName: persistedContact.givenName || '',
        familyName: persistedContact.familyName || '',
        phoneNumbers: phone ? [{number: phone}] : persistedContact.phoneNumbers || [],
        isAppUser:
          persistedContact.isAppUser === true || Number(persistedContact.isAppUser) === 1
            ? 1
            : 0,
        userId: String(persistedContact.userId || '').trim(),
        username: String(persistedContact.username || '').trim(),
        appInstallState: normalizeInstallState(persistedContact.appInstallState),
        addedAt: Math.max(0, Number(persistedContact?.addedAt) || 0),
        lastChatActivityAt: Math.max(0, Number(persistedContact?.lastChatActivityAt) || 0),
      };
      if (await saveLedgerContacts([payload])) {
        markBackupDirty();
      }
      logLedgerScreenDiag('PERSISTED_CONTACT', {
        recordId: String(payload?.recordID || '').trim(),
        userId: String(payload?.userId || '').trim(),
        appInstallState: String(payload?.appInstallState || '').trim().toLowerCase(),
        isAppUser: Number(payload?.isAppUser || 0),
      });
    } catch (error) {
      console.error('Failed to persist added contact:', error);
    }

    await loadBalances();
    if (!normalizedContact?.silent) {
      showToast('Contact added successfully', 'success');
    }
  };
  handleAddContactRef.current = handleAddContact;

  useEffect(() => {
    if (skipInitialVisualMapsRef.current) {
      skipInitialVisualMapsRef.current = false;
      return;
    }
    const {photoMap, nameMap, activityMap, unreadMap} = buildContactVisualMaps(contacts);
    setContactPhotoURLs(photoMap);
    setContactCachedNames(nameMap);
    setContactLastActivity(activityMap);
    setContactUnreadCounts(unreadMap);
    // chatStore version bumps on every chat update/receipt, so the last-message status & unread badge stay in sync.
  }, [buildContactVisualMaps, contacts, chatStoreState.version]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('ledger:chatActivity', payload => {
      const activityAt = Math.max(0, Number(payload?.timestamp) || Date.now());
      const eventRecordId = String(payload?.contactRecordId || '').trim();
      const eventUserId = String(payload?.userId || '').trim();
      if (!eventRecordId && !eventUserId) {
        return;
      }

      setContacts(prev => {
        if (!Array.isArray(prev) || prev.length === 0) {
          return prev;
        }

        const idx = prev.findIndex(item => {
          if (eventRecordId && String(item?.recordID || '') === eventRecordId) {
            return true;
          }
          if (eventUserId && String(item?.userId || '').trim() === eventUserId) {
            return true;
          }
          return false;
        });

        if (idx < 0) {
          return prev;
        }

        const current = prev[idx];
        const nextChatAt = Math.max(0, Number(current?.lastChatActivityAt) || 0, activityAt);
        if (nextChatAt === Number(current?.lastChatActivityAt || 0)) {
          return prev;
        }

        const next = [...prev];
        next[idx] = {
          ...current,
          lastChatActivityAt: nextChatAt,
          addedAt: Math.max(0, Number(current?.addedAt) || 0),
        };

        return sortContactsByPinned(next, pinnedContactIds, latestTransactionDates);
      });
    });

    return () => {
      sub.remove();
    };
  }, [pinnedContactIds, latestTransactionDates]);

  const formatCurrency = useCallback(
    amount => `${currencySymbol}${Math.abs(amount).toLocaleString('en-IN')}`,
    [currencySymbol],
  );

  const formatSignedBalance = useCallback(
    amount => {
      if (amount < 0) {
        return `- ${formatCurrency(amount)}`;
      }
      return formatCurrency(amount);
    },
    [formatCurrency],
  );

  const netOutstandingLabel = getLedgerNetOutstandingLabel(overallBalance.netBalance);

  const getPeerUserIdFromContact = contact => {
    return derivePeerUserId(contact);
  };

  const deleteContactChatData = async contact => {
    try {
      const peerUserId = getPeerUserIdFromContact(contact);
      const deletedConversationIds = new Set();

      if (peerUserId) {
        const byPeer = deleteConversationsByOtherUserId(peerUserId);
        (byPeer?.deletedConversations || []).forEach(id => deletedConversationIds.add(String(id)));
      }

      const recordId = String(contact?.recordID || '').trim();
      const cacheKeysToDelete = [];
      if (recordId) {
        const cacheKey = `${LEDGER_CHAT_CACHE_PREFIX}${recordId}`;
        cacheKeysToDelete.push(cacheKey);
        const cachedRaw = await AsyncStorage.getItem(cacheKey);
        if (cachedRaw) {
          try {
            const cached = JSON.parse(cachedRaw);
            const cacheConvId = String(cached?.conversationId || '').trim();
            if (cacheConvId) {
              deletedConversationIds.add(cacheConvId);
            }
            const cacheUserId = String(cached?.userId || cached?.firebaseUid || '').trim();
            if (cacheUserId) {
              cacheKeysToDelete.push(`${LEDGER_CHAT_CACHE_PREFIX}app_${cacheUserId}`);
            }
          } catch {
            // Ignore malformed cache entry.
          }
        }
      }
      if (peerUserId) {
        cacheKeysToDelete.push(`${LEDGER_CHAT_CACHE_PREFIX}app_${peerUserId}`);
      }

      deletedConversationIds.forEach(convId => {
        deleteConversationCascade(convId);
      });

      if (cacheKeysToDelete.length) {
        await AsyncStorage.multiRemove(Array.from(new Set(cacheKeysToDelete)));
      }
    } catch (error) {
      console.error('Failed to delete chat data for contact:', error);
      throw error;
    }
  };

  const openContextMenu = async (contact) => {
    setSelectedContact(contact);
    setOriginalContactName(await getContactDisplayName(contact)); // Store original name for context menu header
    setContextMenuVisible(true);
    Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 1,
        duration: 250,
        useNativeDriver: true,
      }),
      Animated.spring(contentTranslateY, {
        toValue: 0,
        tension: 65,
        friction: 10,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const closeContextMenu = () => {
    Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.timing(contentTranslateY, {
        toValue: 300,
        duration: 200,
        useNativeDriver: true,
      }),
    ]).start(() => {
      setContextMenuVisible(false);
      setSelectedContact(null);
      setOriginalContactName('');
    });
  };

  const handleDeleteContact = () => {
    if (!selectedContact) {
      return;
    }
    themedAlert(
      'Delete Contact',
      `Are you sure you want to delete ${selectedContact.savedName || getContactNameFromDevice(selectedContact)} and all its transactions? This action cannot be undone.`,
      [
        {text: 'Cancel', style: 'cancel'},
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              // Remove from pinned list if present
              setPinnedContactIds(prev => prev.filter(id => id !== selectedContact.recordID));
              // Delete from database
              await deleteContactAndTransactions(selectedContact.recordID);
              await deleteContactChatData(selectedContact);
              await deleteLedgerContact(selectedContact.recordID);
              invalidateContactDetailCache(selectedContact.recordID);
              invalidateContactIdentityCache(selectedContact.recordID);
              clearContactScrollAnchor(selectedContact.recordID);
              persistedContactsRef.current.delete(String(selectedContact.recordID));
              markBackupDirty();
              await loadBalances(); // Refresh contacts, balances, and stats from SSOT
              closeContextMenu();
              showToast('Contact, transactions, and chat deleted.', 'success');
            } catch (error) {
              console.error('Failed to delete contact:', error);
              themedAlert('Error', 'Failed to delete contact, transactions, and chat.');
            }
          },
        },
      ]
    );
  };

  const openRenameModal = async () => {
    if (!selectedContact) {
      return;
    }
    setRenameContact(selectedContact);
    const currentName = await getContactName(selectedContact.recordID);
    setNewName(currentName || getContactNameFromDevice(selectedContact));
    setRenameModalVisible(true);
    closeContextMenu(); // Close context menu when rename modal opens
  };

  const closeRenameModal = () => {
    setRenameModalVisible(false);
    setNewName('');
    setRenameContact(null);
  };

  const handleSaveName = async () => {
    if (!renameContact || !newName.trim()) {
      themedAlert('Invalid Name', 'Name cannot be empty.');
      return;
    }
    try {
      await setContactName(renameContact.recordID, newName.trim());
      invalidateContactDetailCache(renameContact.recordID);
      invalidateContactIdentityCache(renameContact.recordID);
      await loadBalances(); // Refresh contacts, balances, and stats from SSOT
      closeRenameModal();
      themedAlert('Success', 'Contact renamed successfully.');
    } catch (error) {
      console.error('Failed to save name:', error);
      themedAlert('Error', 'Failed to save name.');
    }
  };

  const togglePinContact = () => {
    if (!selectedContact) {
      return;
    }
    const isPinned = pinnedContactIds.includes(selectedContact.recordID);
    setPinnedContactIds(prev => {
      if (isPinned) {
        return prev.filter(id => id !== selectedContact.recordID);
      } else {
        return [selectedContact.recordID, ...prev];
      }
    });
    closeContextMenu();
  };


  const handleContactPress = useCallback(
    item => {
      const tapAt = Date.now();
      const perfTraceId = `${String(item?.recordID || 'unknown')}:${tapAt}`;
      ledgerPerfLog('ledger-list:contact-tap', {
        contactId: String(item?.recordID || ''),
        perfTraceId,
        tapAt,
      });
      navigation.navigate('LedgerContactDetail', {
        contact: item,
        perfTraceId,
        tapAt,
      });
      ledgerPerfLog('ledger-list:navigate-called', {
        contactId: String(item?.recordID || ''),
        perfTraceId,
        calledAt: Date.now(),
      });
    },
    [navigation],
  );

  const openContextMenuRef = useRef(null);
  openContextMenuRef.current = openContextMenu;

  const handleContactLongPress = useCallback(item => {
    openContextMenuRef.current?.(item);
  }, []);

  const pinnedSet = useMemo(() => new Set(pinnedContactIds), [pinnedContactIds]);

  const listExtraData = useMemo(
    () => ({
      contactPhotoURLs,
      contactCachedNames,
      contactLastActivity,
      contactUnreadCounts,
      contactBalances,
      pinnedContactIds,
    }),
    [
      contactPhotoURLs,
      contactCachedNames,
      contactLastActivity,
      contactUnreadCounts,
      contactBalances,
      pinnedContactIds,
    ],
  );

  const keyExtractor = useCallback(item => String(item.recordID), []);

  const renderContact = useCallback(
    ({item, index}) => {
      const unreadCount = Number(contactUnreadCounts[item.recordID]) || 0;
      const balance = contactBalances[item.recordID] || ZERO_BALANCE;

      return (
        <LedgerContactRow
          item={item}
          isFirst={index === 0}
          isLast={index === contacts.length - 1}
          styles={styles}
          colors={colors}
          photoUri={contactPhotoURLs[item.recordID]}
          cachedApiName={String(contactCachedNames[item.recordID] || '').trim()}
          lastActivity={contactLastActivity[item.recordID]}
          unreadCount={unreadCount}
          balance={balance}
          isPinned={pinnedSet.has(item.recordID)}
          formatCurrency={formatCurrency}
          formatRelativeTime={formatRelativeTime}
          onPress={handleContactPress}
          onLongPress={handleContactLongPress}
        />
      );
    },
    [
      ZERO_BALANCE,
      colors,
      contactBalances,
      contactCachedNames,
      contactLastActivity,
      contactPhotoURLs,
      contactUnreadCounts,
      contacts.length,
      formatCurrency,
      handleContactLongPress,
      handleContactPress,
      pinnedSet,
      styles,
    ],
  );

  const getLatestLocalUser = async () => {
    try {
      const parsed = await readCachedSessionUser();
      if (Object.keys(parsed || {}).length === 0) {
        return {};
      }
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (error) {
      console.error('Failed to read user for ledger add-contact gate:', error);
      return {};
    }
  };

  const isProfileReadyForAddContact = userData => {
    const username = String(userData?.username || '').trim();
    const phone = String(userData?.phoneNumber || userData?.mobile || '').trim();
    const country = String(userData?.country || '').trim();
    return Boolean(username) && Boolean(phone) && Boolean(country);
  };

  const handleAddContactFabPress = async () => {
    const userData = await getLatestLocalUser();
    if (isProfileReadyForAddContact(userData)) {
      navigation.navigate('LedgerAddContact');
      return;
    }
    setSetupPopupUser(userData);
    setShowSetupRequiredPopup(true);
  };

  const handleOpenProfileSetupFromPopup = () => {
    setShowSetupRequiredPopup(false);
    navigation.navigate('ProfileSetup', {
      user: setupPopupUser || {},
    });
  };

  const renderLedgerListHeader = useCallback(
    () => (
      <SectionHeader title="Contacts" style={styles.listHeaderSection} />
    ),
    [styles],
  );

  const renderLedgerListEmpty = useCallback(() => {
    if (!contactsHydrated) {
      return (
        <View style={styles.listEmptySection}>
          <Card padded={false}>
            {[0, 1, 2].map(item => (
              <View key={`ledger-loading-${item}`} style={styles.loadingRow}>
                <Skeleton width={46} height={46} radius={23} />
                <View style={styles.loadingContent}>
                  <Skeleton width="55%" height={14} />
                  <Skeleton width="35%" height={10} style={styles.loadingGap} />
                </View>
                <Skeleton width={56} height={14} />
              </View>
            ))}
          </Card>
        </View>
      );
    }

    return (
      <View style={styles.listEmptySection}>
        <Card padded={false}>
          <EmptyState
            icon="people-outline"
            title="No contacts yet"
            message="Add a contact to track money you give and get."
            actionLabel="Add contact"
            onAction={handleAddContactFabPress}
          />
        </Card>
      </View>
    );
  }, [contactsHydrated, handleAddContactFabPress, styles]);

  return (
    <View style={styles.container}>
      <LedgerSummaryHeader
        overallBalance={overallBalance}
        formatCurrency={formatCurrency}
        formatSignedBalance={formatSignedBalance}
        netOutstandingLabel={netOutstandingLabel}
      />
      
      <View style={styles.listArea}>
        <FlatList
          style={styles.contactsListWrapper}
          contentContainerStyle={styles.contactsListContentContainer}
          data={contactsHydrated ? contacts : []}
          keyExtractor={keyExtractor}
          renderItem={renderContact}
          extraData={listExtraData}
          ListHeaderComponent={renderLedgerListHeader}
          ListEmptyComponent={renderLedgerListEmpty}
          showsVerticalScrollIndicator={false}
          removeClippedSubviews={Platform.OS === 'android'}
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
        />
      </View>


      <TapEffect
        onPress={handleAddContactFabPress}
        style={styles.fab}>
        <Icon name="person-add" size={22} color={colors.onPrimary} />
      </TapEffect>

      <SetupRequirePopup
        visible={showSetupRequiredPopup}
        title="Complete your basic details"
        description="You must complete your profile setup to use ledger system"
        primaryText="Update Profile Setup"
        secondaryText="Remind me later"
        navigation={navigation}
        user={setupPopupUser}
        targetScreen="ProfileSetup"
        onPrimaryPress={handleOpenProfileSetupFromPopup}
        onSecondaryPress={() => setShowSetupRequiredPopup(false)}
        onClose={() => setShowSetupRequiredPopup(false)}
      />

      {/* Context Menu Modal */}
      <AppModal
        visible={contextMenuVisible}
        onRequestClose={closeContextMenu}>
        <Animated.View
          style={[
            styles.contextMenuOverlay,
            {opacity: overlayOpacity},
          ]}>
          <TouchableOpacity
            style={styles.contextMenuOverlayTouchable}
            activeOpacity={1}
            onPress={closeContextMenu}
          />
          <Animated.View
            style={[
              styles.contextMenuContainer,
              {paddingBottom: Math.max(spacing.lg, insets.bottom + spacing.xs)},
              {transform: [{translateY: contentTranslateY}]},
            ]}>
            <View style={styles.contextMenuHeader}>
              <Text style={styles.contextMenuTitle}>
                {originalContactName}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.contextMenuItem}
              onPress={togglePinContact}>
              <MaterialIcon
                name="push-pin"
                size={22}
                color={colors.text.primary}
              />
              <Text style={styles.contextMenuItemText}>
                {pinnedContactIds.includes(selectedContact?.recordID)
                  ? 'Unpin from Top'
                  : 'Pin to Top'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.contextMenuItem}
              onPress={openRenameModal}>
              <Icon name="create-outline" size={22} color={colors.text.primary} />
              <Text style={styles.contextMenuItemText}>Rename</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.contextMenuItem}
              onPress={handleDeleteContact}>
              <Icon name="trash-outline" size={22} color={colors.error} />
              <Text style={[styles.contextMenuItemText, {color: colors.error}]}>
                Delete
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.contextMenuItem, styles.contextMenuItemCancel]}
              onPress={closeContextMenu}>
              <Icon name="close" size={22} color={colors.text.secondary} />
              <Text style={styles.contextMenuItemTextCancel}>Cancel</Text>
            </TouchableOpacity>
          </Animated.View>
        </Animated.View>
      </AppModal>

      {/* Rename Contact Modal */}
      <AppModal
        visible={renameModalVisible}
        animationType="fade"
        onRequestClose={closeRenameModal}>
        <View style={styles.modalOverlay}>
          <TouchableOpacity
            style={styles.modalBackdrop}
            activeOpacity={1}
            onPress={closeRenameModal}
          />
          <View style={styles.renameModalContainer}>
            <Text style={styles.renameModalTitle}>Rename Contact</Text>
            <Text style={styles.renameModalLabel}>Name</Text>
            <TextInput
              style={styles.renameModalInput}
              value={newName}
              onChangeText={setNewName}
              placeholder="Enter new name"
              placeholderTextColor={colors.text.light}
              autoFocus
            />
            <View style={styles.renameModalButtons}>
              <TouchableOpacity
                style={[styles.renameModalButton, styles.renameModalCancelButton]}
                onPress={closeRenameModal}>
                <Text style={styles.renameModalButtonText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.renameModalButton, styles.renameModalSaveButton]}
                onPress={handleSaveName}>
                <Text style={styles.renameModalButtonText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </AppModal>
    </View>
  );
};

const createStyles = colors => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  listArea: {
    flex: 1,
    padding: 0,
  },
  listHeaderSection: {
    marginTop: spacing.md,
  },
  listEmptySection: {
    paddingBottom: spacing.lg,
  },
  contactsListWrapper: {
    flex: 1,
  },
  contactsListContentContainer: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl + 88,
  },
  rowPressed: {
    backgroundColor: colors.surfaceMuted,
  },
  contactItem: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    backgroundColor: colors.card,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  firstContactItem: {
    borderTopWidth: 1,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
  },
  lastContactItem: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.lg,
    borderBottomRightRadius: radius.lg,
  },
  contactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarWrapper: {
    position: 'relative',
    marginRight: 2,
  },
  contactAvatar: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  contactAvatarAppUser: {
    backgroundColor: colors.success,
  },
  contactAvatarPhoto: {
    backgroundColor: 'transparent',
    overflow: 'hidden',
  },
  contactAvatarImage: {
    width: 46,
    height: 46,
    borderRadius: 23,
  },
  contactAvatarText: {
    color: colors.onPrimary,
    fontSize: fontSize.large,
    fontWeight: fontWeight.bold,
  },
  pinnedBadge: {
    position: 'absolute',
    top: -2,
    right: -2,
    backgroundColor: colors.primary, // Or any distinct color for pinned
    borderRadius: 8,
    padding: 2,
  },
  contactDetails: {
    flex: 1,
    minWidth: 0,
  },
  contactName: {
    ...typography.bodyStrong,
    color: colors.text.primary,
    marginBottom: 2,
  },
  contactNameNoMargin: {
    marginBottom: 1,
  },
  contactPhone: {
    fontSize: 13,
    color: colors.text.secondary,
  },
  balanceInfo: {
    alignItems: 'flex-end',
  },
  chatUnreadBadge: {
    position: 'absolute',
    bottom: -4,
    right: -4,
    minWidth: 20,
    paddingHorizontal: 5,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.background,
  },
  chatUnreadBadgeText: {
    color: colors.onPrimary,
    fontSize: 11,
    fontWeight: fontWeight.bold,
  },
  balanceAmount: {
    fontSize: 16,
    fontWeight: fontWeight.bold,
    marginBottom: 4,
  },
  balanceText: {
    fontSize: 12,
    fontWeight: fontWeight.medium,
  },
  usernameInline: {
    fontSize: 12,
    fontWeight: '400',
    color: colors.text.secondary,
    marginBottom: 4,
    textTransform: 'capitalize',
    opacity: 0.6,
  },
  lastActivityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  lastActivityText: {
    fontSize: 13,
    fontWeight: '500',
    color: colors.text.secondary,
    marginTop: 2,
  },
  lastActivityTime: {
    fontSize: 11,
    color: colors.text.secondary,
    opacity: 0.7,
  },
  balance_positive: {
    color: colors.success,
  },
  balance_negative: {
    color: colors.error,
  },
  balance_neutral: {
    color: colors.text.secondary,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: spacing.md,
    gap: 12,
  },
  loadingGap: {
    marginTop: 6,
  },
  loadingContent: {
    flex: 1,
    gap: 8,
  },
  fabPressed: {
    transform: [{scale: 0.98}],
  },
  fab: {
    position: 'absolute',
    right: spacing.lg,
    bottom: spacing.lg,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 6,
    shadowColor: colors.shadow,
    shadowOffset: {width: 0, height: 3},
    shadowOpacity: 0.25,
    shadowRadius: 6,
  },
  // Context Menu Styles (from Dashboard)
  contextMenuOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  contextMenuOverlayTouchable: {
    flex: 1,
  },
  contextMenuContainer: {
    backgroundColor: colors.modal,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    paddingBottom: spacing.lg,
    elevation: 10,
    shadowColor: colors.black,
    shadowOffset: {width: 0, height: -4},
    shadowOpacity: 0.3,
    shadowRadius: 8,
  },
  contextMenuHeader: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  contextMenuTitle: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
    textAlign: 'center',
  },
  contextMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    gap: 12,
  },
  contextMenuItemText: {
    fontSize: fontSize.regular,
    color: colors.text.primary,
    fontWeight: fontWeight.medium,
  },
  contextMenuItemCancel: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    marginTop: spacing.sm,
  },
  contextMenuItemTextCancel: {
    fontSize: fontSize.regular,
    color: colors.text.secondary,
    fontWeight: fontWeight.medium,
  },

  // Rename Modal Styles
  renameModalContainer: {
    backgroundColor: colors.modal,
    borderRadius: 12,
    padding: spacing.lg,
    margin: spacing.md,
    alignSelf: 'center',
    width: '90%',
    maxWidth: 400,
    elevation: 10,
    shadowColor: colors.black,
    shadowOffset: {width: 0, height: 4},
    shadowOpacity: 0.3,
    shadowRadius: 8,
  },
  renameModalTitle: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
    marginBottom: spacing.md,
    textAlign: 'center',
  },
  renameModalLabel: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
    marginBottom: spacing.xs,
  },
  renameModalInput: {
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: spacing.md,
    paddingVertical: Platform.OS === 'ios' ? spacing.sm : 8,
    fontSize: fontSize.regular,
    color: colors.text.primary,
    marginBottom: spacing.lg,
  },
  renameModalButtons: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.md,
  },
  renameModalButton: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  renameModalCancelButton: {
    backgroundColor: colors.surfaceMuted,
  },
  renameModalSaveButton: {
    backgroundColor: colors.primary,
  },
  renameModalButtonText: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.bold,
    color: colors.onPrimary,
  },
  renameModalCancelButtonText: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
  },

  // Modal contact picker styles - prefixed to avoid conflicts
  modalOverlay: {
    flex: 1,
    backgroundColor: colors.overlay, // Darken background for all modals
    justifyContent: 'flex-end', // Align contact picker modal to bottom
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
});

export default LedgerScreen;





