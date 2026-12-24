import React, {useState, useEffect, useMemo, useRef, useCallback} from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  Image,
  TextInput,
  Animated,
  Keyboard,
  ActivityIndicator,
  DeviceEventEmitter,
  AppState,
  BackHandler,
  InteractionManager,
  Dimensions,
  Easing,
  Share,
} from 'react-native';
import AppModal from '../components/ui/AppModal';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getAuth} from '@react-native-firebase/auth';
import Icon from 'react-native-vector-icons/Ionicons';
import {AvoidSoftInput} from 'react-native-avoid-softinput';
import ToggleSwitch from '../components/ui/ToggleSwitch';
import DropdownPopup from '../components/ui/popups/DropdownPopup';
import TapEffect from '../components/ui/TapEffect';
import ChatComposer from '../components/ledger/ChatComposer';
import LedgerMessageBubble from '../components/ledger/LedgerMessageBubble';
import MediaImagePreviewModal from '../components/ledger/MediaImagePreviewModal';
import ParchiiModal from '../components/ledger/ParchiiModal';
import {toAbsoluteMediaPath, toMediaFileUri} from '../services/mediaStorageService';
import {
  stopVoicePlayback,
  subscribeVoicePlaybackComplete,
  toggleVoicePlayback,
} from '../services/voicePlayerManager';
import {LEDGER_CHAT_BUBBLE_COLORS} from '../services/chatMessageStatus';
import {
  getDeletedTapEffectProps,
  withDeletedStyle,
  useDeletedUi,
} from '../components/ui/deleteui';
import {spacing, fontSize, fontWeight} from '../utils/theme';
import {useToast} from '../hooks/useToast';
import {useCurrencySymbol} from '../hooks/useCurrencySymbol';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import TexturedSurface from '../components/TexturedSurface';
import EditRemarkModalSheet from '../components/EditRemarkModalSheet';
import EditAmountModal from '../components/ui/editamount';
import LedgerBottomActions from '../components/ledger/LedgerBottomActions';
import LedgerConversationTimeline from '../components/ledger/LedgerConversationTimeline';
import LedgerContactHeader from '../components/ledger/LedgerContactHeader';
import LedgerMetricsBar from '../components/ledger/LedgerMetricsBar';
import LedgerSelectionToolbar from '../components/ledger/LedgerSelectionToolbar';
import {
  updateLedgerTransactionAmount,
  updateLedgerTransactionNote,
  updateLedgerTransactionFromSlip,
  updateLedgerTransactionParchiiData,
  findLedgerTransactionIdBySlip,
  deleteTransaction,
  hardDeleteTransaction,
  getTransactionById as getLedgerTransactionById,
  getTransactionsByContact,
  setLedgerTransactionOriginKey,
  upsertParchiiCatalogItems,
} from '../services/ledgerDatabase';
import {
  buildParchiiSummaryText,
  formatParchiiAmount,
  parseParchiiPayload,
  serializeParchiiPayload,
} from '../utils/parchiiPayload';
import {
  getCachedUser,
  getMessageById,
  updateMessage,
  updateConversation,
  deleteMessagesHard,
  getLatestConversationMessage,
  markMessagePlayed,
} from '../services/chatDatabase';
import {ensureLedgerDetailDatabasesReady} from '../services/dbLifecycleManager';
import {
  recoverDeliveryInbox,
  sendDeliveryReceipt,
  sendParchiiAction,
  syncPendingMessagesForConversation,
  subscribeToIncomingMessages,
} from '../services/messagingService';
import {
  handleConversationSeen,
  resolveDirectBackBehavior,
} from '../services/chatSystem';
import {useConversationVersion, chatStore} from '../context/ChatStore';
import {upsertChatTimelineMessage, sameChatTimeline, reconcileChatTimeline, appendChatHistoryPage} from '../services/chatTimelineUpdates';
import {
  loadChatHistoryPage,
  loadChatHistoryWindow,
  loadNewerChatHistoryPage,
} from '../services/chatHistoryPage';
import useChatComposerLayout from '../hooks/useChatComposerLayout';
import useLedgerChatController from '../hooks/useLedgerChatController';
import {derivePeerUserId, isInstalledAppUser} from '../services/ledgerChatIdentityService';
import {buildBalanceSnapshot} from '../services/ledgerCommandService';
import useLedgerSelectionMode from '../hooks/useLedgerSelectionMode';
import useLedgerTransactionsController from '../hooks/useLedgerTransactionsController';
import useDraftLedgerContact from '../hooks/useDraftLedgerContact';
import {useTheme} from '../context/ThemeContext';
import {useAppAlert} from '../context/AppAlertContext';

const INVITE_MESSAGE = `Hey! I've been using Savingo to track expenses, manage credit records and chat for acknowledgements — all in one app. You should try it too!

Download: https://play.google.com/store/apps/details?id=com.jasmeet.accountapp`;

const canDeleteTransaction = txn =>
  Boolean(txn && txn.id !== null && txn.id !== undefined);
import {
  buildLedgerCreateEvent,
  buildLedgerUpdateEvent,
  buildLedgerDeleteEvent,
  sendLedgerEvent,
  removeQueuedLedgerEventsForContact,
} from '../services/ledgerSyncService';
import {
  dispatchLedgerDomainAction,
  selectLedgerContactBase,
  selectLedgerContactTimeline,
  subscribeLedgerDomainState,
} from '../services/ledgerDomain';
import {LEDGER_ACTION_TYPES} from '../services/ledgerDomain/ledgerDomainContract';
import useLedgerConversationFocus from '../hooks/useLedgerConversationFocus';
import {
  CONTACT_CACHE_TTL_MS,
  readContactBaseCache,
  writeContactBaseCache,
  readContactTimelineCache,
  writeContactTimelineCache,
  readContactIdentityCache,
  writeContactIdentityCache,
  readContactScrollAnchor,
  writeContactScrollAnchor,
  clearContactScrollAnchor,
} from '../services/ledgerDetailCache';

const LEDGER_CHAT_CACHE_PREFIX = 'ledgerChatCache:';
const LEDGER_SYNC_ALL_ENTRIES_PREFIX = 'ledgerSyncAllEntries:';
const DEVICE_CONTACTS_CACHE_KEY = 'ledgerDeviceContacts';
const PENDING_SYNC_RECENT_WINDOW_MS = 2 * 60 * 1000;
const PENDING_SYNC_MAX_BATCH = 20;
let cachedDeviceContactsList = null;

const normalizePhoneDigits = phone => {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
};

const resolveHeaderPhoneFromList = (contactObj, deviceContacts) => {
  const contactPhones = [
    ...(Array.isArray(contactObj?.phoneNumbers)
      ? contactObj.phoneNumbers.map(item => String(item?.number || '').trim()).filter(Boolean)
      : []),
    String(contactObj?.phoneComputed || '').trim(),
  ].filter(Boolean);
  if (!contactPhones.length) {
    return '';
  }
  const recordId = String(contactObj?.recordID || '').trim();
  if (recordId && !recordId.startsWith('app_')) {
    return contactPhones[0];
  }
  if (!Array.isArray(deviceContacts) || !deviceContacts.length) {
    return '';
  }
  const normalizedCandidates = new Set(
    contactPhones.map(phone => normalizePhoneDigits(phone)).filter(Boolean),
  );
  if (!normalizedCandidates.size) {
    return '';
  }
  for (const deviceContact of deviceContacts) {
    const deviceNumbers = [
      String(deviceContact?.phoneComputed || '').trim(),
      ...(Array.isArray(deviceContact?.phoneNumbers)
        ? deviceContact.phoneNumbers.map(item => String(item?.number || '').trim())
        : []),
    ].filter(Boolean);
    if (!deviceNumbers.length) continue;
    const matched = deviceNumbers.find(number =>
      normalizedCandidates.has(normalizePhoneDigits(number)),
    );
    if (matched) return matched;
  }
  return '';
};

const buildInitialDetailSnapshot = (contactObj, routeInitialConversationId) => {
  const recordId = String(contactObj?.recordID || '').trim();
  const emptyBalance = {netBalance: 0, totalPaid: 0, totalGet: 0, transactionCount: 0};
  const selfUid = String(getAuth().currentUser?.uid || '').trim() || null;
  const peerUid = String(derivePeerUserId(contactObj) || '').trim();
  const cachedIdentity = recordId ? readContactIdentityCache(recordId) : null;
  const installStateRaw = String(
    cachedIdentity?.appInstallState || contactObj?.appInstallState || '',
  ).trim().toLowerCase();
  let initialIsAppUser =
    installStateRaw === 'installed' ? true : installStateRaw === 'uninstalled' ? false : null;
  const preferredConv = String(routeInitialConversationId || '').trim();
  const cachedConv = String(cachedIdentity?.conversationId || '').trim();
  const deterministicConv =
    selfUid && peerUid && selfUid !== peerUid
      ? [selfUid, peerUid].sort().join('_')
      : '';
  const initialConversationId = preferredConv || cachedConv || deterministicConv || null;
  const initialHeaderPhone = resolveHeaderPhoneFromList(contactObj, cachedDeviceContactsList);

  let initialAppUser = null;
  let initialTransactions = [];
  let initialBalance = emptyBalance;
  let initialTimeline = [];
  let initialHasMore = false;
  let initialCursor = null;
  let initialHasNewer = false;
  let initialNewerCursor = null;
  let initialAnchorIndex = 0;
  let initialHasLoaded = false;

  if (recordId) {
    try {
      ensureLedgerDetailDatabasesReady();
      const cachedSqlUser = peerUid ? getCachedUser(peerUid) : null;
      if (initialIsAppUser === null) {
        const hasFlaggedAppUser =
          contactObj?.isAppUser === true || Number(contactObj?.isAppUser) === 1;
        if (hasFlaggedAppUser || (peerUid && cachedSqlUser)) {
          initialIsAppUser = true;
        }
      }
      if (initialIsAppUser === true && peerUid) {
        const photoURL = String(
          cachedIdentity?.appUser?.photoURL ||
            cachedIdentity?.appUser?.photo_url ||
            cachedSqlUser?.photo_url ||
            contactObj?.photoURL ||
            contactObj?.photo_url ||
            '',
        ).trim();
        initialAppUser = cachedIdentity?.appUser
          ? {...cachedIdentity.appUser, ...(photoURL ? {photoURL} : {})}
          : {
              userId: peerUid,
              firebaseUid: peerUid,
              displayName:
                cachedSqlUser?.display_name ||
                contactObj?.displayName ||
                contactObj?.savedName ||
                'Contact',
              appInstallState: 'installed',
              ...(photoURL ? {photoURL} : {}),
            };
      }
      const cachedBase = readContactBaseCache(recordId);
      if (cachedBase) {
        initialTransactions = cachedBase.transactions || [];
        initialBalance = cachedBase.balance || emptyBalance;
      } else {
        initialTransactions = getTransactionsByContact(recordId);
        initialBalance = buildBalanceSnapshot(recordId, initialTransactions);
      }
      const savedAnchor = readContactScrollAnchor(recordId);
      const savedAnchorConv = String(savedAnchor?.conversationId || '').trim() || null;
      const cachedTimeline = readContactTimelineCache(recordId);
      const cachedTimelineConv = String(cachedTimeline?.conversationId || '').trim() || null;
      if (savedAnchor?.anchorId && (!savedAnchorConv || savedAnchorConv === initialConversationId)) {
        const win = loadChatHistoryWindow({
          contactRecordId: recordId,
          conversationId: initialConversationId,
          anchor: savedAnchor,
          halfLimit: 20,
        });
        initialTimeline = Array.isArray(win?.items) ? win.items : [];
        initialHasMore = Boolean(win?.hasMore);
        initialCursor = win?.cursor || null;
        initialHasNewer = Boolean(win?.hasNewer);
        initialNewerCursor = win?.newerCursor || null;
        initialAnchorIndex = Number(win?.anchorIndex || 0);
        initialHasLoaded = true;
      } else if (cachedTimeline && cachedTimelineConv === initialConversationId) {
        initialTimeline = Array.isArray(cachedTimeline.timeline)
          ? cachedTimeline.timeline.slice(0, 50)
          : [];
        initialHasLoaded = true;
      } else {
        const page = loadChatHistoryPage({
          contactRecordId: recordId,
          conversationId: initialConversationId,
          limit: 50,
        });
        initialTimeline = Array.isArray(page?.items) ? page.items : [];
        initialHasMore = Boolean(page?.hasMore);
        initialCursor = page?.cursor || null;
        initialHasLoaded = true;
      }
    } catch (_) {
      // Fall back cleanly to mount effects if DB is not yet ready.
    }
  }

  return {
    contactRecordId: recordId,
    currentUserId: selfUid,
    appUser: initialAppUser,
    isAppUser: initialIsAppUser,
    conversationId: initialConversationId,
    transactions: initialTransactions,
    balance: initialBalance,
    timeline: initialTimeline,
    hasMore: initialHasMore,
    cursor: initialCursor,
    hasNewer: initialHasNewer,
    newerCursor: initialNewerCursor,
    anchorIndex: initialAnchorIndex,
    hasLoaded: initialHasLoaded,
    loadedConversationId: initialHasLoaded ? initialConversationId : null,
    headerPhone: initialHeaderPhone,
    timelineKey: recordId ? `${recordId}:${String(initialConversationId || 'null')}` : '',
    conversationVersion: initialConversationId
      ? chatStore.getState().conversationVersion?.[initialConversationId] || 0
      : 0,
  };
};

const hexToRgba = (hexColor, alpha = 1) => {
  const hex = String(hexColor || '').replace('#', '');
  if (hex.length !== 6) {
    return `rgba(79, 142, 247, ${alpha})`;
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const LedgerContactDetailScreen = ({route, navigation}) => {
  const {colors, isDark} = useTheme();
  const {deletedUiStyles, renderDeletedBadge, renderDeletedNote} =
    useDeletedUi();
  const {showAlert} = useAppAlert();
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
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const {
    contact,
    perfTraceId,
    tapAt,
    openMode,
    returnTo,
    fallbackRoute,
    isDraftContact,
  } = route.params || {};
  const contactRecordId = String(contact?.recordID || '').trim();
  const {emitContactUpdate, persistDraftContactOnce} = useDraftLedgerContact({
    contact,
    isDraftContact,
  });
  const {showToast} = useToast();
  const currencySymbol = useCurrencySymbol();
  const insets = useSafeAreaInsets();

  const initialSnapshotRef = useRef(null);
  if (!initialSnapshotRef.current) {
    initialSnapshotRef.current = buildInitialDetailSnapshot(
      contact,
      route?.params?.initialConversationId,
    );
  }
  const initialSnapshot = initialSnapshotRef.current;

  const [transactions, setTransactions] = useState(initialSnapshot.transactions);
  const [balance, setBalance] = useState(initialSnapshot.balance);
  const [transactionModalVisible, setTransactionModalVisible] = useState(false);
  const [parchiiModalVisible, setParchiiModalVisible] = useState(false);
  const [parchiiModalMode, setParchiiModalMode] = useState('create');
  const [activeSlip, setActiveSlip] = useState(null);
  const [transactionType, setTransactionType] = useState('paid'); // 'paid' or 'get'
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [optionsVisible, setOptionsVisible] = useState(false);
  const [selectedTransaction, setSelectedTransaction] = useState(null);
  const [editAmountVisible, setEditAmountVisible] = useState(false);
  const [editRemarkVisible, setEditRemarkVisible] = useState(false);
  const [editAmount, setEditAmount] = useState('');
  const [editRemark, setEditRemark] = useState('');
  const [syncingSelectedEntry, setSyncingSelectedEntry] = useState(false);
  const [headerMenuVisible, setHeaderMenuVisible] = useState(false);
  const [syncAllEntriesEnabled, setSyncAllEntriesEnabled] = useState(true);
  const [selfMirrorEnabled, setSelfMirrorEnabled] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState({x: 0, y: 0, width: 36, height: 36});

  // Chat-related states
  const [appUser, setAppUser] = useState(initialSnapshot.appUser);
  const [conversationId, setConversationId] = useState(initialSnapshot.conversationId);
  const [isAppUser, setIsAppUser] = useState(initialSnapshot.isAppUser);
  const [unifiedTimeline, setUnifiedTimeline] = useState(initialSnapshot.timeline);
  const chatDraftRef = useRef('');
  const historyPageRef = useRef(
    initialSnapshot.hasLoaded && initialSnapshot.timelineKey
      ? {
          key: initialSnapshot.timelineKey,
          epoch: 1,
          loading: false,
          loadingNewer: false,
          cursor: initialSnapshot.cursor,
          hasMore: initialSnapshot.hasMore,
          newerCursor: initialSnapshot.newerCursor,
          hasNewer: initialSnapshot.hasNewer,
        }
      : null,
  );
  const scrollStateRef = useRef({offset: 0, anchor: null});
  const timelineRowsRef = useRef(unifiedTimeline);
  timelineRowsRef.current = unifiedTimeline;
  const [hasMoreHistory, setHasMoreHistory] = useState(initialSnapshot.hasMore);
  const [hasNewerHistory, setHasNewerHistory] = useState(Boolean(initialSnapshot.hasNewer));
  const [loadingOlderHistory, setLoadingOlderHistory] = useState(false);
  const [loadingChat, setLoadingChat] = useState(false);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [hasLoadedTimeline, setHasLoadedTimeline] = useState(initialSnapshot.hasLoaded);
  const hasLoadedTimelineRef = useRef(initialSnapshot.hasLoaded);
  const [loadedTimelineConversationId, setLoadedTimelineConversationId] = useState(
    initialSnapshot.loadedConversationId,
  );
  const loadedTimelineConversationIdRef = useRef(initialSnapshot.loadedConversationId);
  const hydratedContactRecordIdRef = useRef(
    initialSnapshot.hasLoaded ? initialSnapshot.contactRecordId : '',
  );
  const [currentUserId, setCurrentUserId] = useState(initialSnapshot.currentUserId);
  const [headerPhone, setHeaderPhone] = useState(initialSnapshot.headerPhone);
  const {width: screenWidth, height: screenHeight} = Dimensions.get('window');
  const conversationVersion = useConversationVersion(conversationId);

  // Animation values
  const modalSlideAnim = useRef(new Animated.Value(300)).current;
  const optionsOverlayOpacity = useRef(new Animated.Value(0)).current;
  const optionsContentTranslateY = useRef(new Animated.Value(300)).current;
  const headerMenuAnim = useRef(new Animated.Value(0)).current;
  const listRef = useRef(null);
  const amountInputRef = useRef(null);
  const noteInputRef = useRef(null);
  const chatInputRef = useRef(null);
  const perfSeqRef = useRef(0);
  const lastTimelineKeyRef = useRef(initialSnapshot.hasLoaded ? initialSnapshot.timelineKey : '');
  const lastTimelineAtRef = useRef(initialSnapshot.hasLoaded ? Date.now() : 0);
  const screenOpenAtRef = useRef(Date.now());
  const emptyVisibleRef = useRef(false);
  const firstDataVisibleRef = useRef(false);
  const firstHeaderLayoutAtRef = useRef(0);
  const lastHeaderHeightRef = useRef(0);
  const inputTapAtRef = useRef(0);
  const actionButtonsChangedAtRef = useRef(0);
  const [previewImageUri, setPreviewImageUri] = useState('');
  const [failedTxnImageIds, setFailedTxnImageIds] = useState({});
  const processedAmountEntryResultRef = useRef('');

  useEffect(() => () => {
    void stopVoicePlayback();
  }, []);
  const isScreenFocusedRef = useRef(true);
  const menuButtonRef = useRef(null);
  const lastPendingSyncAtRef = useRef(0);
  const dataLoadInFlightRef = useRef(false);
  const lastDataLoadAtRef = useRef(0);
  const lastConversationVersionLoadedRef = useRef(initialSnapshot.conversationVersion);
  const menuWidth = 280;
  const menuLeft = Math.min(
    Math.max(spacing.md, menuAnchor.x + menuAnchor.width - menuWidth),
    Math.max(spacing.md, screenWidth - menuWidth - spacing.md),
  );
  const menuTop = Math.max(spacing.md, menuAnchor.y + menuAnchor.height + spacing.xs);
  const restoredTabBarStyle = useMemo(
    () => ({
      backgroundColor: 'transparent',
      borderTopWidth: 1,
      borderTopColor: '#5A7468',
      height: 60 + insets.bottom,
      paddingBottom: Math.max(8, insets.bottom),
      paddingTop: 8,
    }),
    [insets.bottom],
  );
  const perfLog = useCallback(() => {}, []);

  const applyTimelineState = useCallback((timeline, hasLoaded = true, loadedConvId = null) => {
    const normalizedLoadedConvId = hasLoaded ? (String(loadedConvId || '').trim() || null) : null;
    setUnifiedTimeline(prev => reconcileChatTimeline(prev, Array.isArray(timeline) ? (historyPageRef.current ? timeline : timeline.slice(0, 50)) : []));
    hasLoadedTimelineRef.current = Boolean(hasLoaded);
    loadedTimelineConversationIdRef.current = normalizedLoadedConvId;
    setHasLoadedTimeline(Boolean(hasLoaded));
    setLoadedTimelineConversationId(normalizedLoadedConvId);
    setTimelineLoading(false);
  }, []);

  const publishedTimelineRef = useRef(
    initialSnapshot.hasLoadedTimeline ? initialSnapshot.timeline : null,
  );
  useEffect(() => {
    if (!contactRecordId || !hasLoadedTimeline) return;
    const activeConv = String(conversationId || '').trim() || null;
    if (activeConv && loadedTimelineConversationId !== activeConv) return;
    publishedTimelineRef.current = unifiedTimeline;
    if (!historyPageRef.current?.hasNewer) {
      writeContactTimelineCache(contactRecordId, unifiedTimeline, activeConv);
    }
    dispatchLedgerDomainAction({type: LEDGER_ACTION_TYPES.UPSERT_TIMELINE,
      payload: {timeline: {recordId: contactRecordId, conversationId: activeConv,
        hasLoaded: true, updatedAt: Date.now(), items: unifiedTimeline}}});
  }, [contactRecordId, conversationId, hasLoadedTimeline, loadedTimelineConversationId, unifiedTimeline]);

  useEffect(() => subscribeToIncomingMessages(event => {
    if (!event?.messageId || !conversationId) return;
    const message = getMessageById(event.messageId);
    if (!message || message.conversation_id !== conversationId) return;
    setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, message,
      {insertMissing: event.type === 'chat_message'}));
    lastConversationVersionLoadedRef.current =
      chatStore.getState().conversationVersion?.[conversationId] || 0;
  }), [conversationId]);

  const hydrateTimelineFromCache = useCallback(cachedTimeline => {
    if (cachedTimeline) {
      applyTimelineState(cachedTimeline.timeline || [], true, cachedTimeline.conversationId || null);
      return true;
    }
    applyTimelineState([], false, null);
    if (!hasLoadedTimelineRef.current) {
      setTimelineLoading(true);
    }
    return false;
  }, [applyTimelineState]);

  const {
    chatInputAvoidOffset,
    listKeyboardSpacerHeight,
    setShouldHideActionButtons,
    setSoftInputHeight,
    shouldHideActionButtons,
    softInputHeight,
    handleComposerLayout,
    handleInputBlur,
    handleInputFocus,
    handleInputTouchStart,
    handleSoftInputHeightChange,
    handleSoftInputHidden,
    handleSoftInputShown,
  } = useChatComposerLayout({
    isAppUser,
    insetsBottom: insets.bottom,
    screenHeight,
    chatInputRef,
    inputTapAtRef,
    actionButtonsChangedAtRef,
    perfLog,
  });

  const blinkLog = useCallback(() => {}, []);

  const loadUnifiedTimelineRef = useRef(null);
  const loadDataRef = useRef(null);
  const hydratePersistedConversationTimelineRef = useRef(null);
  const syncTransactionMutationEventRef = useRef(null);
  const syncSelectedTransactionsRef = useRef(null);
  const scrollToLatestTimerRef = useRef(null);

  useEffect(() => () => {
    if (scrollToLatestTimerRef.current) {
      clearTimeout(scrollToLatestTimerRef.current);
      scrollToLatestTimerRef.current = null;
    }
  }, []);

  const scrollToLatest = useCallback((reason, delayMs = 0) => {
    const isSmooth = reason === 'jump-button';
    const run = () => {
      if (historyPageRef.current?.hasNewer) {
        clearContactScrollAnchor(contactRecordId);
        const maybePromise = loadUnifiedTimelineRef.current?.(conversationId || null, {
          force: true,
          forceLatest: true,
        });
        if (isSmooth) {
          Promise.resolve(maybePromise).then(() => {
            requestAnimationFrame(() => {
              listRef.current?.scrollToOffset?.({offset: 0, animated: true});
            });
          });
        } else {
          Promise.resolve(maybePromise).then(() => {
            requestAnimationFrame(() => {
              listRef.current?.scrollToOffset?.({offset: 0, animated: false});
            });
          });
        }
      } else {
        listRef.current?.scrollToOffset?.({offset: 0, animated: isSmooth});
      }
      perfLog('list:scroll-latest', {reason, delayMs, animated: isSmooth});
    };
    if (delayMs > 0) {
      if (scrollToLatestTimerRef.current) {
        clearTimeout(scrollToLatestTimerRef.current);
      }
      scrollToLatestTimerRef.current = setTimeout(() => {
        scrollToLatestTimerRef.current = null;
        run();
      }, delayMs);
      return;
    }
    requestAnimationFrame(run);
  }, [contactRecordId, conversationId, perfLog]);

  const normalizePhoneNumber = useCallback((phone) => {
    if (!phone) return '';
    const digits = String(phone).replace(/\D/g, '');
    if (digits.length > 10) {
      return digits.slice(-10);
    }
    return digits.length >= 8 ? digits : '';
  }, []);

  const getContactPhone = useCallback(() => {
    const phone = contact?.phoneNumbers?.find(item =>
      String(item.number || '').trim()
    )?.number;
    return phone || 'No phone number';
  }, [contact?.phoneNumbers]);

  const handleDirectBackNavigation = useCallback(() => {
    const backBehavior = resolveDirectBackBehavior({
      openMode,
      returnTo,
      fallbackRoute,
      canGoBack: navigation.canGoBack(),
    });

    if (backBehavior.action === 'return_to' && backBehavior.target?.name) {
      navigation.replace(backBehavior.target.name, backBehavior.target.params || {});
      return true;
    }

    if (backBehavior.action === 'go_back') {
      navigation.goBack();
      return true;
    }

    if (backBehavior.target?.name) {
      navigation.reset({
        index: 0,
        routes: [
          {
            name: backBehavior.target.name,
            params: backBehavior.target.params || {},
          },
        ],
      });
      return true;
    }

    return false;
  }, [fallbackRoute, navigation, openMode, returnTo]);

  const markActiveConversationRead = useCallback(async reason => {
    if (!conversationId || isAppUser !== true || !isScreenFocusedRef.current || AppState.currentState !== 'active') {
      return;
    }

    try {
      const selfUserId =
        String(currentUserId || '').trim() ||
        String((await AsyncStorage.getItem('firebaseUid')) || '').trim();

      if (!selfUserId) {
        return;
      }

      // Focus can change while the identity read above is awaiting storage.
      if (!isScreenFocusedRef.current || AppState.currentState !== 'active') return;

      const result = await handleConversationSeen({
        conversationId,
        selfUserId,
        sendReadReceipt: sendDeliveryReceipt,
        receiptLimit: 100,
      });

      perfLog('conversation:mark-read', {
        reason,
        conversationId,
        unreadCount: Number(result?.unreadCount || 0),
      });
    } catch (error) {
      console.error('Failed to mark active conversation as read:', error);
    }
  }, [conversationId, currentUserId, isAppUser, perfLog]);

  const runPendingSync = async (reason = 'manual') => {
    try {
      if (!conversationId || isAppUser !== true) {
        return;
      }
      const now = Date.now();
      if (now - lastPendingSyncAtRef.current < 3000) {
        return;
      }
      lastPendingSyncAtRef.current = now;

      const latestTimelineTimestamp = (unifiedTimeline || [])
        .filter(item => item?.type === 'message')
        .reduce((maxTs, item) => {
          const ts = Number(item?.data?.timestamp || item?.timestamp || 0);
          return ts > maxTs ? ts : maxTs;
        }, 0);
      const latestDbTimestamp = Number(
        getLatestConversationMessage(conversationId)?.timestamp || 0,
      );
      const latestKnownTimestamp = Math.max(latestTimelineTimestamp, latestDbTimestamp);
      const effectiveSinceTimestamp =
        latestKnownTimestamp > 0
          ? latestKnownTimestamp
          : now - PENDING_SYNC_RECENT_WINDOW_MS;

      const result = await syncPendingMessagesForConversation({
        conversationId,
        sinceTimestamp: effectiveSinceTimestamp,
        limit: PENDING_SYNC_MAX_BATCH,
      });

      if ((result?.synced || 0) > 0) {
        perfLog('pending-sync:applied', {
          reason,
          synced: result.synced,
          sinceTimestamp: effectiveSinceTimestamp,
          conversationId,
        });
        if (isScreenFocusedRef.current) {
          await markActiveConversationRead(`${reason}-after-sync`);
        }
      }
    } catch (error) {
      console.error('Pending sync failed:', error);
    }
  };

  const handleScreenFocusSync = async () => {
    await markActiveConversationRead('screen-focus');
    await runPendingSync('screen-focus');
  };

  useLedgerConversationFocus({
    navigation,
    conversationId,
    contactRecordId,
    restoredTabBarStyle,
    isScreenFocusedRef,
    onScreenFocusSync: handleScreenFocusSync,
  });

  useEffect(() => {
    if (optionsVisible) {
      optionsOverlayOpacity.setValue(0);
      optionsContentTranslateY.setValue(300);
      Animated.parallel([
        Animated.timing(optionsOverlayOpacity, {
          toValue: 1,
          duration: 200,
          useNativeDriver: true,
        }),
        Animated.timing(optionsContentTranslateY, {
          toValue: 0,
          duration: 220,
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      Animated.parallel([
        Animated.timing(optionsOverlayOpacity, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
        Animated.timing(optionsContentTranslateY, {
          toValue: 300,
          duration: 180,
          useNativeDriver: true,
        }),
      ]).start();
    }
  }, [optionsVisible, optionsOverlayOpacity, optionsContentTranslateY]);

  const getSyncAllEntriesStorageKey = useCallback(() => {
    if (!contact?.recordID) {
      return null;
    }
    return `${LEDGER_SYNC_ALL_ENTRIES_PREFIX}${contact.recordID}`;
  }, [contact?.recordID]);

  const openHeaderMenu = () => {
    setHeaderMenuVisible(true);
    requestAnimationFrame(() => {
      headerMenuAnim.setValue(0);
      Animated.timing(headerMenuAnim, {
        toValue: 1,
        duration: 220,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    });
  };

  const closeHeaderMenu = () => {
    Animated.timing(headerMenuAnim, {
      toValue: 0,
      duration: 160,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      setHeaderMenuVisible(false);
    });
  };

  const handleHeaderMenuPress = () => {
    if (!isSelfContact) {
      const next = !syncAllEntriesEnabled;
      toggleSyncAllEntries();
      showToast(next ? 'Entry sync ON' : 'Entry sync OFF', 'success');
      return;
    }
    if (menuButtonRef.current?.measureInWindow) {
      menuButtonRef.current.measureInWindow((x, y, width, height) => {
        setMenuAnchor({x, y, width, height});
        openHeaderMenu();
      });
      return;
    }
    openHeaderMenu();
  };

  const handleHeaderLayout = useCallback(event => {
    const nextHeight = Math.ceil(event?.nativeEvent?.layout?.height || 0);
    const prevHeight = lastHeaderHeightRef.current;
    if (nextHeight === prevHeight) {
      return;
    }
    lastHeaderHeightRef.current = nextHeight;
    if (!firstHeaderLayoutAtRef.current) {
      firstHeaderLayoutAtRef.current = Date.now();
      blinkLog('header-layout-first', {
        contactId: contactRecordId,
        height: nextHeight,
        sinceMountMs: firstHeaderLayoutAtRef.current - screenOpenAtRef.current,
      });
      return;
    }
    blinkLog('header-layout-change', {
      contactId: contactRecordId,
      previousHeight: prevHeight,
      nextHeight,
      sinceMountMs: Date.now() - screenOpenAtRef.current,
    });
  }, [contactRecordId]);

  const persistSyncAllEntries = useCallback(
    async enabled => {
      const key = getSyncAllEntriesStorageKey();
      if (!key) {
        return;
      }
      try {
        await AsyncStorage.setItem(key, enabled ? '1' : '0');
      } catch (error) {
        console.error('Failed to save sync entries preference:', error);
      }
    },
    [getSyncAllEntriesStorageKey],
  );

  const isSelfContact = Boolean(
    currentUserId && derivePeerUserId(appUser || contact) === currentUserId,
  );

  const getSelfMirrorStorageKey = useCallback(() => {
    if (!contact?.recordID) {
      return null;
    }
    return `ledgerSelfMirrorMode:${contact.recordID}`;
  }, [contact?.recordID]);

  const persistSelfMirror = useCallback(
    async enabled => {
      const key = getSelfMirrorStorageKey();
      if (!key) {
        return;
      }
      try {
        await AsyncStorage.setItem(key, enabled ? '1' : '0');
      } catch (error) {
        console.error('Failed to save self-mirror preference:', error);
      }
    },
    [getSelfMirrorStorageKey],
  );

  const toggleSelfMirror = useCallback(async () => {
    const next = !selfMirrorEnabled;
    setSelfMirrorEnabled(next);
    await persistSelfMirror(next);
    if (!next && contact?.recordID) {
      try {
        await removeQueuedLedgerEventsForContact(contact.recordID);
      } catch (error) {
        console.error('Failed to clear queued self-mirror events:', error);
      }
    }
  }, [selfMirrorEnabled, persistSelfMirror, contact?.recordID]);

  const toggleSyncAllEntries = useCallback(async () => {
    const next = !syncAllEntriesEnabled;
    setSyncAllEntriesEnabled(next);
    await persistSyncAllEntries(next);
    if (!next && contact?.recordID) {
      try {
        const removed = await removeQueuedLedgerEventsForContact(contact.recordID);
        console.log('[LEDGER_SYNC] Cleared queued events after disabling sync', {
          contactRecordId: contact.recordID,
          removed,
        });
      } catch (error) {
        console.error('Failed to clear queued ledger events for contact:', error);
      }
    }
  }, [syncAllEntriesEnabled, persistSyncAllEntries, contact?.recordID]);

  useEffect(() => {
    ensureLedgerDetailDatabasesReady();
    perfLog('trigger:mount -> init only');
    perfLog('ledger-detail:mount', {
      contactId: String(contact?.recordID || ''),
      perfTraceId: perfTraceId || null,
      sinceTapMs: tapAt ? Date.now() - Number(tapAt) : null,
    });
  }, []);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('ledger:updated', payload => {
      const incomingId = String(payload?.contactRecordId || '');
      const currentId = String(contact?.recordID || '');
      if (!incomingId || incomingId === currentId) {
        perfLog('trigger:ledger:updated -> loadData', {incomingId, currentId});
        loadData();
        loadUnifiedTimeline(conversationId || null);
      }
    });

    return () => sub.remove();
  }, [contact?.recordID, conversationId]);


  useEffect(() => {
    const onFocus = navigation.addListener('focus', () => {
      perfLog('ledger-detail:focus', {
        contactId: String(contact?.recordID || ''),
        perfTraceId: perfTraceId || null,
        sinceTapMs: tapAt ? Date.now() - Number(tapAt) : null,
        sinceMountMs: Date.now() - screenOpenAtRef.current,
      });
      isScreenFocusedRef.current = true;
      inputTapAtRef.current = 0;
      chatInputRef.current?.blur?.();
      Keyboard.dismiss();
      setSoftInputHeight(0);
      setShouldHideActionButtons(false);
      const cachedBase = readContactBaseCache(contactRecordId);
      const cachedTimeline = readContactTimelineCache(contactRecordId);
      blinkLog('contact-change-cache-hydrate', {
        contactId: contactRecordId,
        hasBaseCache: Boolean(cachedBase),
        hasTimelineCache: Boolean(cachedTimeline),
      });
      if (cachedBase) {
        setTransactions(cachedBase.transactions || []);
        setBalance(
          cachedBase.balance || {
            netBalance: 0,
            totalPaid: 0,
            totalGet: 0,
            transactionCount: 0,
          },
        );
      }
      if (cachedTimeline && !historyPageRef.current?.hasNewer) {
        hydrateTimelineFromCache(cachedTimeline);
      }
      const cacheUpdatedAt = Math.max(
        Number(cachedBase?.updatedAt || 0),
        Number(cachedTimeline?.updatedAt || 0),
      );
      const cacheFresh = Boolean(
        cachedBase &&
          cachedTimeline &&
          cacheUpdatedAt > 0 &&
          Date.now() - cacheUpdatedAt < CONTACT_CACHE_TTL_MS,
      );
      const conversationVersionChanged =
        conversationVersion !== lastConversationVersionLoadedRef.current;
      blinkLog('focus-cache-check', {
        contactId: contactRecordId,
        hasBaseCache: Boolean(cachedBase),
        hasTimelineCache: Boolean(cachedTimeline),
        cacheAgeMs: cacheUpdatedAt ? Date.now() - cacheUpdatedAt : null,
        cacheFresh,
        conversationVersion,
        lastConversationVersionLoaded: lastConversationVersionLoadedRef.current,
        conversationVersionChanged,
      });
      perfLog('trigger:focus -> loadData');
      if (!cacheFresh || conversationVersionChanged) {
        blinkLog('focus-load-path', {mode: 'fresh-load', contactId: contactRecordId});
        loadDataRef.current?.();
        hydratePersistedConversationTimelineRef.current?.('focus')?.catch(error => {
          if (__DEV__) {
            console.log('[LEDGER_IDENTITY_DIAG][TIMELINE_HYDRATE_ERROR]', {
              reason: 'focus',
              message: error?.message || String(error),
            });
          }
        });
      } else {
        perfLog('focus:using-fresh-cache', {
          contactId: contactRecordId,
          cacheAgeMs: Date.now() - cacheUpdatedAt,
          conversationVersion,
        });
        blinkLog('focus-load-path', {mode: 'cache-only', contactId: contactRecordId});
      }
    });

    const onBlur = navigation.addListener('blur', () => {
      isScreenFocusedRef.current = false;
      Keyboard.dismiss();
      perfLog('ledger-detail:blur-reset');
    });

    return () => {
      onFocus();
      onBlur();
    };
  }, [
    navigation,
    contactRecordId,
    perfTraceId,
    tapAt,
    conversationVersion,
    hydrateTimelineFromCache,
  ]);


  useEffect(() => {
    // Auto-focus keyboard when modal opens
    if (transactionModalVisible && amountInputRef.current) {
      setTimeout(() => {
        amountInputRef.current?.focus();
      }, 300);
    }
  }, [transactionModalVisible]);

  useEffect(() => {
    if (conversationId && isAppUser === true) {
      const currentVersion = chatStore.getState().conversationVersion?.[conversationId] || 0;
      markActiveConversationRead('conversation-effect');
      const cachedTimeline = readContactTimelineCache(contactRecordId);
      const cachedTimelineConversationId = String(
        cachedTimeline?.conversationId || '',
      ).trim();
      const timelineCacheAge = cachedTimeline?.updatedAt
        ? Date.now() - Number(cachedTimeline.updatedAt)
        : Number.POSITIVE_INFINITY;
      const timelineCacheFresh = Boolean(
        cachedTimeline &&
          cachedTimelineConversationId === String(conversationId || '').trim() &&
          timelineCacheAge < CONTACT_CACHE_TTL_MS &&
          currentVersion === lastConversationVersionLoadedRef.current
      );
      perfLog('trigger:conversation/effect -> loadUnifiedTimeline', {
        conversationId,
        conversationVersion: currentVersion,
        isAppUser,
      });
      if (!timelineCacheFresh) {
        loadUnifiedTimeline(conversationId);
      } else {
        blinkLog('conversation-effect:skip-timeline-load', {
          contactId: contactRecordId,
          conversationId,
          cachedConversationId: cachedTimelineConversationId || null,
          timelineCacheAge,
          conversationVersion: currentVersion,
        });
      }
      InteractionManager.runAfterInteractions(() => {
        runPendingSync('conversation-effect');
      });
    }
  }, [
    conversationId,
    isAppUser,
    contactRecordId,
    markActiveConversationRead,
  ]);

  useEffect(() => {
    if (isAppUser !== false) {
      return;
    }
    let isActive = true;
    (async () => {
      const preservedConversationId = await hydratePersistedConversationTimelineRef.current?.(
        'non-app-user-fallback',
      );
      if (!isActive || preservedConversationId) {
        return;
      }
      loadUnifiedTimelineRef.current?.(null);
    })();
    return () => {
      isActive = false;
    };
  }, [conversationId, isAppUser]);


  useEffect(() => {
    const syncIfActive = () => {
      if (!isScreenFocusedRef.current || AppState.currentState !== 'active') {
        return;
      }
      if (conversationId && isAppUser === true) {
        void recoverDeliveryInbox().catch(error => {
          console.warn('Active chat inbox sync failed:', error?.message || error);
        });
      }
      runPendingSync('app-active');
    };
    if (conversationId && isAppUser === true && isScreenFocusedRef.current && AppState.currentState === 'active') {
      void recoverDeliveryInbox().catch(error => {
        console.warn('Active chat inbox sync failed:', error?.message || error);
      });
    }
    const appStateSub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        syncIfActive();
      }
    });
    return () => {
      appStateSub.remove();
    };
  }, [conversationId, isAppUser]);

  useEffect(() => {
    let unsubscribe = null;
    let lastConnected = null;
    try {
      const NetInfo = require('@react-native-community/netinfo');
      unsubscribe = NetInfo.addEventListener(state => {
        const isConnected = Boolean(state?.isConnected);
        const wasOffline = lastConnected === false;
        lastConnected = isConnected;
        if (isConnected && wasOffline) {
          runPendingSync('network-reconnect');
        }
      });
    } catch (error) {
      console.warn('NetInfo listener init failed for pending sync:', error);
    }
    return () => {
      if (typeof unsubscribe === 'function') {
        unsubscribe();
      }
    };
  }, [conversationId, isAppUser]);

  useEffect(() => {
    AvoidSoftInput.setEnabled(false);
    AvoidSoftInput.setShouldMimicIOSBehavior(false);
    return () => {
      AvoidSoftInput.setEnabled(false);
    };
  }, []);

  useEffect(() => {
    if (!shouldHideActionButtons) {
      return;
    }
    // After action-buttons hide + keyboard transition, force latest item visibility.
    scrollToLatest('buttons-hidden-sync', 50);
  }, [shouldHideActionButtons, scrollToLatest]);

  useEffect(() => {
    const loadSyncPreference = async () => {
      const key = getSyncAllEntriesStorageKey();
      if (!key) {
        setSyncAllEntriesEnabled(true);
      } else {
        try {
          const stored = await AsyncStorage.getItem(key);
          setSyncAllEntriesEnabled(stored === null ? true : stored !== '0');
        } catch (error) {
          console.error('Failed to load sync entries preference:', error);
          setSyncAllEntriesEnabled(true);
        }
      }

      const selfMirrorKey = getSelfMirrorStorageKey();
      if (!selfMirrorKey) {
        setSelfMirrorEnabled(false);
      } else {
        try {
          const storedMirror = await AsyncStorage.getItem(selfMirrorKey);
          setSelfMirrorEnabled(storedMirror === '1');
        } catch (error) {
          console.error('Failed to load self-mirror preference:', error);
          setSelfMirrorEnabled(false);
        }
      }
    };
    loadSyncPreference();
  }, [getSyncAllEntriesStorageKey, getSelfMirrorStorageKey]);
  const loadUnifiedTimeline = async (convId = null, {force = false, forceLatest = false} = {}) => {
    if (!contactRecordId) {
      return;
    }

    const timelineKey = `${contactRecordId}:${String(convId || 'null')}`;
    const now = Date.now();
    if (!forceLatest && historyPageRef.current?.key === timelineKey && historyPageRef.current?.hasNewer) {
      lastConversationVersionLoadedRef.current = conversationVersion;
      return;
    }
    if (!force && lastTimelineKeyRef.current === timelineKey &&
        conversationVersion === lastConversationVersionLoadedRef.current &&
        now - lastTimelineAtRef.current < 220) {
      perfLog('loadUnifiedTimeline:skip-duplicate', {
        timelineKey,
        sinceMs: now - lastTimelineAtRef.current,
      });
      return;
    }
    lastTimelineKeyRef.current = timelineKey;
    lastTimelineAtRef.current = now;
    const previousPage = historyPageRef.current;
    const ticket = {key: timelineKey, epoch: (previousPage?.epoch || 0) + 1, loading: false};
    const pageSize = previousPage?.key === timelineKey
      ? Math.max(50, timelineRowsRef.current.filter(item => !item.data?.local_only).length) : 50;
    historyPageRef.current = ticket;
    setLoadingOlderHistory(false);

    const perfId = ++perfSeqRef.current;
    const startedAt = now;
    blinkLog('timeline-load-start', {
      contactId: contactRecordId,
      convId: convId || null,
      perfId,
      previousCount: unifiedTimeline.length,
    });
    if (!hasLoadedTimelineRef.current) {
      setTimelineLoading(true);
    }
    perfLog('loadUnifiedTimeline:start', {perfId, convId: convId || null, timelineKey});

    try {
      const page = loadChatHistoryPage({contactRecordId, conversationId: convId, limit: pageSize});
      if (historyPageRef.current !== ticket) return;
      historyPageRef.current = {
        ...ticket,
        loadingNewer: false,
        cursor: page.cursor,
        hasMore: page.hasMore,
        newerCursor: null,
        hasNewer: false,
      };
      setHasMoreHistory(page.hasMore);
      setHasNewerHistory(false);
      const sorted = page.items;
      applyTimelineState(sorted, true, convId || null);
      dispatchLedgerDomainAction({
        type: LEDGER_ACTION_TYPES.UPSERT_TIMELINE,
        payload: {
          timeline: {
            recordId: contactRecordId,
            conversationId: String(convId || '').trim() || null,
            hasLoaded: true,
            updatedAt: Date.now(),
            items: sorted,
          },
        },
      });
      writeContactTimelineCache(contactRecordId, sorted, convId);
      lastConversationVersionLoadedRef.current = conversationVersion;
      blinkLog('timeline-load-success', {
        contactId: contactRecordId,
        convId: convId || null,
        perfId,
        nextCount: sorted.length,
        durationMs: Date.now() - startedAt,
      });
      perfLog('loadUnifiedTimeline:end', {
        perfId,
        convId: convId || null,
        messageCount: sorted.filter(item => item.type === 'message').length,
        timelineCount: sorted.length,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      console.error('Failed to load unified timeline:', error);
      showToast('Could not load history. Your current messages are kept.', 'error');
      perfLog('loadUnifiedTimeline:error', {
        perfId,
        convId: convId || null,
        durationMs: Date.now() - startedAt,
        message: error?.message || String(error),
      });
    } finally {
      setTimelineLoading(false);
    }
  };
  loadUnifiedTimelineRef.current = loadUnifiedTimeline;

  const queueLedgerStateRefresh = useCallback(
    (reason = 'submit-transaction') => {
      const nextConversationId = String(conversationId || '').trim() || null;
      InteractionManager.runAfterInteractions(() => {
        loadDataRef.current?.().catch(error => {
          console.error('Failed to refresh ledger base after submit:', error);
        });
        if (nextConversationId) {
          loadUnifiedTimelineRef.current?.(nextConversationId).catch(error => {
            console.error('Failed to refresh ledger timeline after submit:', error);
          });
        }
        perfLog('ledger-detail:refresh-queued', {
          reason,
          contactId: contactRecordId,
          conversationId: nextConversationId,
        });
      });
    },
    [contactRecordId, conversationId, perfLog],
  );

  const {
    loadCachedChatIdentity,
    handleSendMessage: chatHandleSendMessage,
    handleSendMediaMessage: chatHandleSendMediaMessage,
    handleSendParchiiMessage: chatHandleSendParchiiMessage,
    mapContactToAppUser: chatMapContactToAppUser,
    resolvePeerUserIdForSync: chatResolvePeerUserIdForSync,
  } = useLedgerChatController({
    conversationId,
    contact,
    routeInitialConversationId: route?.params?.initialConversationId,
    perfTraceId,
    contactRecordId,
    chatCachePrefix: LEDGER_CHAT_CACHE_PREFIX,
    readContactIdentityCache,
    currentUserId,
    setCurrentUserId,
    appUser,
    setAppUser,
    setIsAppUser,
    setConversationId,
    setLoadingChat,
    setUnifiedTimeline,
    showToast,
    loadUnifiedTimeline,
    writeContactIdentityCache,
    getContactPhone,
    normalizePhoneNumber,
    perfLog,
    emitContactUpdate,
    persistDraftContactOnce,
    onCanonicalContactUpgrade: upgradedContact => {
      if (upgradedContact?.recordID) {
        navigation.setParams({contact: upgradedContact});
      }
    },
  });
  const chatSendHandlerRef = useRef(chatHandleSendMessage);
  chatSendHandlerRef.current = chatHandleSendMessage;
  const chatSendMediaHandlerRef = useRef(chatHandleSendMediaMessage);
  chatSendMediaHandlerRef.current = chatHandleSendMediaMessage;
  const chatSendParchiiHandlerRef = useRef(chatHandleSendParchiiMessage);
  chatSendParchiiHandlerRef.current = chatHandleSendParchiiMessage;
  const retryChatMessage = useCallback(record => {
    if (record?.messageType === 'parchii') {
      return chatSendParchiiHandlerRef.current?.({
        conversationId: record.conversationId,
        messageId: record.messageId,
        summaryText: record.text,
        parchiiJson: record.transactionRequestData,
        pressedAt: record.pressedAt,
      });
    }
    if (record?.messageType === 'image' || record?.messageType === 'voice') {
      return chatSendMediaHandlerRef.current?.({
        conversationId: record.conversationId,
        messageId: record.messageId,
        messageType: record.messageType,
        mediaPath: record.imageUri,
        text: record.text,
        mediaDurationMs: record.mediaDurationMs || 0,
        pressedAt: record.pressedAt,
      });
    }
    return chatSendHandlerRef.current?.(record);
  }, []);

  const loadOlderHistory = useCallback(async () => {
    const pageState = historyPageRef.current;
    const key = `${contactRecordId}:${String(conversationId || 'null')}`;
    if (!pageState || pageState.key !== key || !pageState.hasMore || pageState.loading) return;
    pageState.loading = true;
    setLoadingOlderHistory(true);
    try {
      const page = loadChatHistoryPage({contactRecordId, conversationId, before: pageState.cursor, limit: 50});
      if (historyPageRef.current !== pageState) return;
      historyPageRef.current = {...pageState, cursor: page.cursor, hasMore: page.hasMore, loading: false};
      setHasMoreHistory(page.hasMore);
      setUnifiedTimeline(prev => appendChatHistoryPage(prev, page.items));
    } catch (error) {
      console.error('Older history load failed:', error);
      showToast('Could not load older history. Try again.', 'error');
    } finally {
      pageState.loading = false;
      setLoadingOlderHistory(false);
    }
  }, [contactRecordId, conversationId, showToast]);

  const loadNewerHistory = useCallback(async () => {
    const pageState = historyPageRef.current;
    const key = `${contactRecordId}:${String(conversationId || 'null')}`;
    if (!pageState || pageState.key !== key || !pageState.hasNewer || pageState.loadingNewer) return;
    pageState.loadingNewer = true;
    try {
      const page = loadNewerChatHistoryPage({
        contactRecordId,
        conversationId,
        after: pageState.newerCursor,
        limit: 50,
      });
      if (historyPageRef.current !== pageState) return;
      historyPageRef.current = {
        ...pageState,
        newerCursor: page.newerCursor,
        hasNewer: page.hasNewer,
        loadingNewer: false,
      };
      setHasNewerHistory(page.hasNewer);
      if (page.items.length) {
        setUnifiedTimeline(prev => appendChatHistoryPage(prev, page.items));
      }
    } catch (error) {
      console.error('Newer history load failed:', error);
    } finally {
      pageState.loadingNewer = false;
    }
  }, [contactRecordId, conversationId]);

  const conversationIdForAnchorRef = useRef(conversationId);
  conversationIdForAnchorRef.current = conversationId;

  useEffect(() => {
    const saveAnchorIfScrolled = () => {
      const {offset, anchor} = scrollStateRef.current || {};
      if (offset >= 120 && anchor?.anchorId) {
        writeContactScrollAnchor(contactRecordId, {
          ...anchor,
          conversationId: conversationIdForAnchorRef.current || null,
        });
      } else {
        clearContactScrollAnchor(contactRecordId);
      }
    };
    const blurSub = navigation.addListener('blur', saveAnchorIfScrolled);
    return () => {
      blurSub?.();
      saveAnchorIfScrolled();
    };
  }, [contactRecordId, navigation]);

  const mappedContactRecordIdRef = useRef('');
  const chatMapContactToAppUserRef = useRef(chatMapContactToAppUser);
  chatMapContactToAppUserRef.current = chatMapContactToAppUser;

  // Map contact to app user once per contact record on screen open or contact change
  useEffect(() => {
    const nextRecordId = String(contact?.recordID || '').trim();
    if (!nextRecordId || mappedContactRecordIdRef.current === nextRecordId) {
      return;
    }
    mappedContactRecordIdRef.current = nextRecordId;
    chatMapContactToAppUserRef.current?.();
  }, [contact?.recordID]);

  const hydratePersistedConversationTimeline = useCallback(async reason => {
    const activeConversationId = String(conversationId || '').trim();
    if (activeConversationId) {
      return activeConversationId;
    }

    const cachedTimeline = readContactTimelineCache(contactRecordId);
    const cachedTimelineConversationId = String(
      cachedTimeline?.conversationId || '',
    ).trim();
    if (cachedTimelineConversationId) {
      setConversationId(prev => String(prev || '').trim() || cachedTimelineConversationId);
      await loadUnifiedTimeline(cachedTimelineConversationId);
      perfLog('timeline:hydrate-persisted', {
        reason,
        source: 'bounded-timeline-cache',
        conversationId: cachedTimelineConversationId,
      });
      return cachedTimelineConversationId;
    }

    const cachedIdentity = await loadCachedChatIdentity();
    const persistedConversationId = String(
      cachedIdentity?.conversationId || route?.params?.initialConversationId || '',
    ).trim();
    if (!persistedConversationId) {
      return '';
    }

    setConversationId(prev => String(prev || '').trim() || persistedConversationId);
    await loadUnifiedTimeline(persistedConversationId);
    perfLog('timeline:hydrate-persisted', {
      reason,
      source: 'async-chat-cache',
      conversationId: persistedConversationId,
    });
    return persistedConversationId;
  }, [
    contactRecordId,
    conversationId,
    loadCachedChatIdentity,
    loadUnifiedTimeline,
    perfLog,
    route?.params?.initialConversationId,
    setConversationId,
  ]);
  hydratePersistedConversationTimelineRef.current = hydratePersistedConversationTimeline;

  const {
    loadLedgerBaseData,
    submitTransaction: ledgerSubmitTransaction,
  } = useLedgerTransactionsController({
    contact,
    contactRecordId,
    currentUserId,
    getContactName: () => getContactName(),
    getSyncAllEntriesEnabled: () =>
      syncAllEntriesEnabled && (!isSelfContact || selfMirrorEnabled),
    parseEntryDateToTimestamp: value => parseEntryDateToTimestamp(value),
    parseLedgerEditHistory: txn => parseLedgerEditHistory(txn),
    resolvePeerUserIdForSync: () => chatResolvePeerUserIdForSync(),
    writeContactBaseCache,
    setTransactions,
    setBalance,
    blinkLog,
    perfLog,
    persistDraftContactOnce,
  });

  useEffect(() => {
    let lastBase = null;
    let lastTimeline = null;
    const syncFromDomainStore = () => {
      if (!contactRecordId) {
        return;
      }
      const baseState = selectLedgerContactBase(contactRecordId);
      if (baseState?.updatedAt && baseState !== lastBase) {
        lastBase = baseState;
        setTransactions(Array.isArray(baseState.transactions) ? baseState.transactions : []);
        setBalance(
          baseState.balance || {
            netBalance: 0,
            totalPaid: 0,
            totalGet: 0,
            transactionCount: 0,
          },
        );
      }

      const timelineState = selectLedgerContactTimeline(contactRecordId);
      if ((timelineState?.updatedAt || timelineState?.hasLoaded) && timelineState !== lastTimeline) {
        lastTimeline = timelineState;
        if (sameChatTimeline(timelineState.items, publishedTimelineRef.current || [])) return;
        applyTimelineState(
          Array.isArray(timelineState.items) ? timelineState.items : [],
          timelineState.hasLoaded === true,
          timelineState.conversationId || null,
        );
      }
    };

    syncFromDomainStore();
    const unsubscribe = subscribeLedgerDomainState(() => {
      syncFromDomainStore();
    });
    return () => {
      unsubscribe();
    };
  }, [applyTimelineState, contactRecordId]);

  const onMessagesDeleted = useCallback(ids => {
    const deleted = new Set(ids);
    setUnifiedTimeline(prev => prev.filter(item => item.type !== 'message' ||
      !deleted.has(String(item.data?.message_id || item.data?.id || '').trim())));
  }, []);

  const getTimelineItemTimestamp = item => {
    if (!item) {
      return null;
    }
    if (item.type === 'transaction') {
      return item?.data?.transaction_date || item?.timestamp || null;
    }
    if (item.type === 'message') {
      return item?.data?.timestamp || item?.timestamp || null;
    }
    return item?.timestamp || null;
  };

  const dragSelectControllerRef = useRef(null);

  const {
    isSelectionMode,
    selectionType,
    selectedIds,
    selectedCount,
    allSelected,
    clearSelectionMode,
    enterSelectionMode,
    selectRange,
    toggleItemSelection,
    handleToggleSelectAll,
    handleSyncSelected,
    handleCopySelected,
    handleDeleteSelected,
  } = useLedgerSelectionMode({
    onMessagesDeleted,
    timelineForList: unifiedTimeline,
    currentUserId,
    getContactFirstName: () => getContactFirstName(),
    formatTimeLabel: value => formatTimeLabel(value),
    formatDateLabel: value => formatDateLabel(value),
    formatCurrency: value => formatCurrency(value),
    showToast,
    setLoading,
    deleteMessagesHard,
    deleteTransaction,
    hardDeleteTransaction,
    canDeleteTransaction,
    canSyncDeleteForEveryone: Boolean(
      syncAllEntriesEnabled &&
        (!isSelfContact || selfMirrorEnabled) &&
        isAppUser === true &&
        isInstalledAppUser(appUser),
    ),
    syncTransactionMutationEvent: (txn, op) => syncTransactionMutationEventRef.current?.(txn, op),
    syncSelectedTransactions: txns => syncSelectedTransactionsRef.current?.(txns),
    contactRecordId,
    conversationId,
    resolvePeerUserId: () => chatResolvePeerUserIdForSync(),
    getLatestConversationMessage,
    updateConversation,
    loadData: opts => loadDataRef.current?.(opts),
    loadUnifiedTimeline,
  });

  const startDragSelection = useCallback(
    (type, itemId) => {
      const isEntering = selectionType === null;
      const baseIds = selectionType === type ? selectedIds : {};
      enterSelectionMode(type, itemId);
      if (isEntering) {
        const filtered = (unifiedTimeline || []).filter(item => item?.type === type);
        const anchorIdx = filtered.findIndex(item => {
          const id =
            type === 'message'
              ? String(item?.data?.message_id || item?.data?.id || '').trim()
              : String(item?.data?.id || '').trim();
          return id === String(itemId || '').trim();
        });
        if (anchorIdx >= 0) {
          requestAnimationFrame(() => {
            try {
              listRef?.current?.scrollToIndex?.({
                index: anchorIdx,
                viewPosition: 0.45,
                animated: false,
              });
            } catch (_) {
              // Handled by onScrollToIndexFailed fallback.
            }
          });
        }
      }
      dragSelectControllerRef.current?.beginDrag?.(type, itemId, baseIds);
    },
    [enterSelectionMode, listRef, selectedIds, selectionType, unifiedTimeline],
  );

  const timelineForList = useMemo(() => {
    const rawItems = unifiedTimeline || [];
    let items = rawItems;
    if (selectionType) {
      items = rawItems.filter(item => item?.type === selectionType);
    } else {
      const txnSlipMessageIds = new Set();
      const txnIdsWithSlip = new Set();
      for (let i = 0; i < rawItems.length; i += 1) {
        const entry = rawItems[i];
        if (
          entry?.type === 'transaction' &&
          Number(entry.data?.is_deleted) !== 1 &&
          entry.data?.parchii_data
        ) {
          const parsedTxnSlip = parseParchiiPayload(entry.data.parchii_data);
          if (parsedTxnSlip) {
            const msgId = String(parsedTxnSlip.messageId || '').trim();
            if (msgId) {
              txnSlipMessageIds.add(msgId);
            }
            const txnId = String(entry.data?.id || '').trim();
            if (txnId) {
              txnIdsWithSlip.add(txnId);
            }
          }
        }
      }
      if (txnSlipMessageIds.size > 0 || txnIdsWithSlip.size > 0) {
        items = rawItems.filter(entry => {
          if (entry?.type !== 'message' || entry.data?.message_type !== 'parchii') {
            return true;
          }
          const msgId = String(entry.data?.message_id || '').trim();
          if (msgId && txnSlipMessageIds.has(msgId)) {
            return false;
          }
          const parsedMsgSlip = parseParchiiPayload(entry.data?.transaction_request_data);
          const senderId = String(entry.data?.sender_id || '').trim();
          const isOwnMsg = !currentUserId || !senderId || senderId === currentUserId;
          if (
            isOwnMsg &&
            parsedMsgSlip?.ledgerTxnId &&
            txnIdsWithSlip.has(String(parsedMsgSlip.ledgerTxnId))
          ) {
            return false;
          }
          return true;
        });
      }
    }
    return items.map((item, index) => {
      const currentTs = getTimelineItemTimestamp(item);
      const nextItem = items[index + 1];
      const nextTs = getTimelineItemTimestamp(nextItem);
      const currentDateKey = currentTs ? new Date(currentTs).toDateString() : null;
      const nextDateKey = nextTs ? new Date(nextTs).toDateString() : null;
      const showDate = Boolean(currentTs) && (!nextDateKey || currentDateKey !== nextDateKey);
      const isOldestItem = index === items.length - 1;
      const isGroupedWithPrev =
        !isOldestItem &&
        item?.type === 'message' &&
        nextItem?.type === 'message' &&
        !showDate &&
        Boolean(item.data?.sender_id) &&
        item.data.sender_id === nextItem.data?.sender_id;
      const timelineSpacing = isOldestItem ? 'none' : isGroupedWithPrev ? 'grouped' : 'spaced';
      return {...item, showDate, timelineSpacing};
    });
  }, [currentUserId, selectionType, unifiedTimeline]);

  useEffect(() => {
    const backSub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (isSelectionMode) {
        clearSelectionMode();
        return true;
      }
      const inputFocused = Boolean(chatInputRef.current?.isFocused?.());
      const hasDraftMessage = Boolean(chatDraftRef.current.trim());
      perfLog('back:hardware-press', {
        inputFocused,
        hasDraftMessage,
      });
      if (inputFocused && hasDraftMessage) {
        chatInputRef.current?.blur?.();
        setShouldHideActionButtons(false);
        Keyboard.dismiss();
        return true;
      }
      return handleDirectBackNavigation();
    });

    return () => backSub.remove();
  }, [
    navigation,
    isSelectionMode,
    clearSelectionMode,
    handleDirectBackNavigation,
  ]);

  // Load current user ID on mount
  useEffect(() => {
    const loadCurrentUserId = async () => {
      try {
        const uid = await AsyncStorage.getItem('firebaseUid');
        setCurrentUserId(uid);
      } catch (error) {
        console.error('Failed to load current user ID:', error);
      }
    };
    loadCurrentUserId();
  }, []);

  // Seed local cached state, then run a single contact-state verification.
  useEffect(() => {
    if (!contactRecordId) {
      return;
    }
    if (hydratedContactRecordIdRef.current === contactRecordId) {
      writeContactBaseCache(contactRecordId, initialSnapshot.transactions, initialSnapshot.balance);
      if (!initialSnapshot.hasNewer) {
        writeContactTimelineCache(
          contactRecordId,
          initialSnapshot.timeline,
          initialSnapshot.loadedConversationId,
        );
      }
      return;
    }
    hydratedContactRecordIdRef.current = contactRecordId;
    const cachedBase = readContactBaseCache(contactRecordId);
    const cachedTimeline = readContactTimelineCache(contactRecordId);
    lastTimelineKeyRef.current = '';
    lastTimelineAtRef.current = 0;
    if (cachedBase) {
      setTransactions(cachedBase.transactions || []);
      setBalance(
        cachedBase.balance || {
          netBalance: 0,
          totalPaid: 0,
          totalGet: 0,
          transactionCount: 0,
        },
      );
    } else {
      loadData();
    }
    if (cachedTimeline && !historyPageRef.current?.hasNewer) {
      hydrateTimelineFromCache(cachedTimeline);
    } else if (!historyPageRef.current?.hasNewer) {
      loadUnifiedTimeline(conversationId || null);
    }
  }, [
    contactRecordId,
    hydrateTimelineFromCache,
  ]);

  const loadData = useCallback(async ({force = false} = {}) => {
    if (!contactRecordId) {
      return;
    }
    const now = Date.now();
    if (!force && dataLoadInFlightRef.current) {
      perfLog('loadData:skip-in-flight', {
        contactId: String(contact?.recordID || ''),
      });
      blinkLog('loadData-skip', {reason: 'in-flight', contactId: contactRecordId});
      return;
    }
    if (!force && now - lastDataLoadAtRef.current < 200) {
      perfLog('loadData:skip-cooldown', {
        contactId: String(contact?.recordID || ''),
        sinceMs: now - lastDataLoadAtRef.current,
      });
      blinkLog('loadData-skip', {
        reason: 'cooldown',
        contactId: contactRecordId,
        sinceMs: now - lastDataLoadAtRef.current,
      });
      return;
    }
    dataLoadInFlightRef.current = true;
    lastDataLoadAtRef.current = now;

    try {
      const perfId = ++perfSeqRef.current;
      const startedAt = Date.now();
      perfLog('loadData:start', {
        perfId,
        contactId: contactRecordId,
        conversationId: conversationId || null,
      });

      const {txns} = loadLedgerBaseData();

      perfLog('loadData:base-done', {
        perfId,
        txCount: txns.length,
        durationMs: Date.now() - startedAt,
      });
    } finally {
      dataLoadInFlightRef.current = false;
    }
  }, [contact, contactRecordId, conversationId, loadLedgerBaseData, perfLog]);
  loadDataRef.current = loadData;

  const getContactName = () => {
    if (contact?.savedName) {
      return contact.savedName;
    }
    const fullName = [contact?.givenName, contact?.familyName]
      .filter(Boolean)
      .join(' ')
      .trim();
    return fullName || contact?.displayName || 'Unknown Contact';
  };

  const getContactFirstName = () => {
    const fullName = String(getContactName() || '').trim();
    if (!fullName) {
      return 'Contact';
    }
    const first = fullName.split(/\s+/)[0];
    return first || fullName;
  };

  const handleInviteContact = useCallback(async () => {
    try {
      const name = getContactName();
      const message = name ? `${INVITE_MESSAGE} - ${name}` : INVITE_MESSAGE;
      await Share.share({message});
    } catch (error) {
      console.error('Failed to open invite share:', error);
      showToast('Failed to open invite', 'error');
    }
  }, [getContactName, showToast]);

  const normalizePhoneForMatch = (phone) => {
    if (!phone) return '';
    const digits = String(phone).replace(/\D/g, '');
    if (!digits) return '';
    if (digits.length > 10) {
      return digits.slice(-10);
    }
    return digits.length >= 8 ? digits : '';
  };

  const parseEntryDateToTimestamp = value => {
    if (value == null || value === '') {
      return null;
    }
    const numValue = Number(value);
    if (Number.isFinite(numValue) && numValue > 0) {
      return Math.floor(numValue);
    }
    const parsed = new Date(value).getTime();
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
    return null;
  };
  const openContactProfileScreen = () => {
    const rawPhone = String(headerPhone || '').trim();
    const fallbackPhone = getContactPhone();
    const resolvedPhone = rawPhone || (fallbackPhone !== 'No phone number' ? fallbackPhone : '');
    navigation.navigate('contactprofilescreen', {
      contact,
      contactName: getContactName(),
      phone: resolvedPhone,
      bio: String(appUser?.bio || '').trim(),
      userId: String(appUser?.firebaseUid || appUser?.userId || contact?.userId || '').trim(),
      balance,
    });
  };

  useEffect(() => {
    let isActive = true;

    const resolveHeaderPhone = async () => {
      try {
        const contactPhones = [
          ...(Array.isArray(contact?.phoneNumbers)
            ? contact.phoneNumbers.map(item => String(item?.number || '').trim()).filter(Boolean)
            : []),
          String(contact?.phoneComputed || '').trim(),
        ].filter(Boolean);

        if (!contactPhones.length) {
          if (isActive) {
            setHeaderPhone('');
          }
          return;
        }

        const recordId = String(contact?.recordID || '').trim();
        if (recordId && !recordId.startsWith('app_')) {
          if (isActive) {
            setHeaderPhone(contactPhones[0]);
          }
          return;
        }

        const normalizedCandidates = new Set(
          contactPhones.map(phone => normalizePhoneForMatch(phone)).filter(Boolean),
        );
        if (!normalizedCandidates.size) {
          if (isActive) {
            setHeaderPhone('');
          }
          return;
        }

        let cachedContacts = cachedDeviceContactsList;
        if (!Array.isArray(cachedContacts)) {
          const cachedRaw = await AsyncStorage.getItem(DEVICE_CONTACTS_CACHE_KEY);
          cachedContacts = cachedRaw ? JSON.parse(cachedRaw) : [];
          if (Array.isArray(cachedContacts)) {
            cachedDeviceContactsList = cachedContacts;
          }
        }
        if (!Array.isArray(cachedContacts) || !cachedContacts.length) {
          if (isActive) {
            setHeaderPhone('');
          }
          return;
        }

        for (const deviceContact of cachedContacts) {
          const deviceNumbers = [
            String(deviceContact?.phoneComputed || '').trim(),
            ...(Array.isArray(deviceContact?.phoneNumbers)
              ? deviceContact.phoneNumbers.map(item => String(item?.number || '').trim())
              : []),
          ].filter(Boolean);
          if (!deviceNumbers.length) {
            continue;
          }

          const matched = deviceNumbers.find(number =>
            normalizedCandidates.has(normalizePhoneForMatch(number)),
          );
          if (matched) {
            if (isActive) {
              setHeaderPhone(matched);
            }
            return;
          }
        }

        if (isActive) {
          setHeaderPhone('');
        }
      } catch (error) {
        console.error('Failed to resolve header phone:', error);
        if (isActive) {
          setHeaderPhone('');
        }
      }
    };

    resolveHeaderPhone();
    return () => {
      isActive = false;
    };
  }, [contact?.recordID, contact?.phoneNumbers, contact?.phoneComputed]);

  const openTransactionEntryScreen = type => {
    isScreenFocusedRef.current = false;
    inputTapAtRef.current = 0;
    chatInputRef.current?.blur?.();
    Keyboard.dismiss();
    setShouldHideActionButtons(false);

    navigation.navigate('AmountEntry', {
      returnOnly: true,
      ledgerAction: type,
      prevRouteKey: route.key,
      ledgerContactRecordId: String(contact?.recordID || ''),
      ledgerContactName: getContactName(),
      initialEntryDate: new Date().toISOString(),
    });
  };

  const openTransactionModal = type => {
    const startedAt = Date.now();
    perfLog('actions:open-transaction-modal', {
      type,
      shouldHideActionButtons,
    });
    setTransactionType(type);
    setAmount('');
    setNote('');
    setTransactionModalVisible(true);
    Animated.spring(modalSlideAnim, {
      toValue: 0,
      tension: 65,
      friction: 10,
      useNativeDriver: true,
    }).start(({finished}) => {
      perfLog('actions:open-transaction-modal:end', {
        type,
        finished,
        elapsedMs: Date.now() - startedAt,
      });
    });
  };

  const closeTransactionModal = () => {
    Keyboard.dismiss();
    Animated.timing(modalSlideAnim, {
      toValue: 300,
      duration: 200,
      useNativeDriver: true,
    }).start(() => {
      setTransactionModalVisible(false);
      setAmount('');
      setNote('');
    });
  };

  const submitTransaction = async (overrides = null) => {
    setLoading(true);
    try {
      const {entryType, committed} = await ledgerSubmitTransaction({
        overrides: {
          ...overrides,
          transactionType: overrides?.transactionType || transactionType,
          note: overrides?.note ?? note,
          amount: Number(overrides?.amount ?? amount),
        },
      });

      if (!committed) {
        throw new Error('ledger_commit_not_confirmed');
      }

      // Update UI immediately - don't wait for background refresh
      setAmount('');
      setNote('');
      setLoading(false);

      // Show toast instantly
      showToast(
        `${entryType === 'paid' ? 'Payment' : 'Receipt'} recorded successfully`,
        'success'
      );

      // Queue refresh in background (fire-and-forget, don't await)
      queueLedgerStateRefresh(entryType === 'paid' ? 'paid-submit' : 'get-submit');
    } catch (error) {
      console.error('Failed to add transaction:', error);
      showToast('Failed to record transaction', 'error');
      setLoading(false);
    }
  };

  const openCreateSlipModal = useCallback(() => {
    setParchiiModalMode('create');
    setActiveSlip(null);
    setParchiiModalVisible(true);
  }, []);

  const handleChatSlipPress = useCallback(
    slipInfo => {
      const parsed = parseParchiiPayload(slipInfo?.transactionRequestData);
      if (!parsed) {
        return;
      }
      const messageId = String(slipInfo?.messageId || parsed.messageId || '').trim();
      const isSender = slipInfo?.isSent === true;
      const localLedgerTxnId = isSender
        ? (parsed.ledgerTxnId ??
          findLedgerTransactionIdBySlip({
            contactRecordId,
            messageId,
          }))
        : findLedgerTransactionIdBySlip({
            contactRecordId,
            sourceUserId: appUser?.firebaseUid || appUser?.userId || '',
            remoteTxnId: parsed.ledgerTxnId,
            messageId,
          });
      setParchiiModalMode('view');
      setActiveSlip({
        messageId,
        ledgerTxnId: localLedgerTxnId,
        isSender,
        payload: parsed,
        timestamp: Number(slipInfo?.timestamp || parsed.createdAt || 0),
      });
      setParchiiModalVisible(true);
    },
    [appUser?.firebaseUid, appUser?.userId, contactRecordId],
  );

  const handleConfirmParchii = async ({
    entryType,
    title = '',
    items = [],
    totalAmount = 0,
  }) => {
    const cleanItems = Array.isArray(items) ? items : [];
    const safeTotal = Number(totalAmount) || 0;
    if (cleanItems.length === 0 || safeTotal <= 0) {
      showToast('Add at least one valid item and price', 'error');
      return;
    }
    const now = Date.now();
    const resolvedType = entryType === 'paid' ? 'paid' : 'get';
    const itemCountLabel = `${cleanItems.length} ${cleanItems.length === 1 ? 'item' : 'items'}`;
    const noteText = title
      ? `Slip: ${title} (${itemCountLabel})`
      : `Slip (${itemCountLabel})`;
    const canSendChatParchii = Boolean(
      isAppUser === true &&
        conversationId &&
        appUser &&
        isInstalledAppUser(appUser),
    );
    const plannedMessageId = canSendChatParchii
      ? `msg_${now}_${Math.random().toString(36).substr(2, 9)}`
      : '';
    const baseParchiiJson = serializeParchiiPayload({
      entryType: resolvedType,
      title,
      items: cleanItems,
      messageId: plannedMessageId,
      createdAt: now,
    });

    setLoading(true);
    try {
      const {committed, createdTxn} = await ledgerSubmitTransaction({
        overrides: {
          transactionType: resolvedType,
          amount: safeTotal,
          note: noteText,
          parchiiData: baseParchiiJson,
          transactionDate: now,
        },
      });
      if (!committed) {
        throw new Error('parchii_ledger_commit_not_confirmed');
      }

      upsertParchiiCatalogItems(cleanItems);

      const finalParchiiJson = serializeParchiiPayload({
        entryType: resolvedType,
        title,
        items: cleanItems,
        ledgerTxnId: createdTxn?.insertId || null,
        messageId: plannedMessageId,
        createdAt: now,
      });
      if (createdTxn?.insertId) {
        updateLedgerTransactionParchiiData(createdTxn.insertId, finalParchiiJson);
      }

      if (canSendChatParchii) {
        const summaryText = buildParchiiSummaryText(
          finalParchiiJson,
          currencySymbol,
        );
        await chatHandleSendParchiiMessage({
          conversationId,
          messageId: plannedMessageId,
          summaryText,
          parchiiJson: finalParchiiJson,
          pressedAt: now,
        });
      }

      setParchiiModalVisible(false);
      setActiveSlip(null);
      setLoading(false);
      showToast(
        canSendChatParchii
          ? `Slip (${resolvedType === 'paid' ? 'Paid' : 'Get'}) recorded & sent`
          : `Slip (${resolvedType === 'paid' ? 'Paid' : 'Get'}) recorded`,
        'success',
      );
      queueLedgerStateRefresh(
        resolvedType === 'paid' ? 'parchii-paid-submit' : 'parchii-get-submit',
      );
      scrollToLatest('parchii-submit');
    } catch (error) {
      console.error('Failed to submit Slip:', error);
      setLoading(false);
      showToast('Failed to save Slip', 'error');
    }
  };

  const handleUpdateSlip = async ({
    initialSlip,
    entryType,
    title = '',
    items = [],
    totalAmount = 0,
  }) => {
    const cleanItems = Array.isArray(items) ? items : [];
    const safeTotal = Number(totalAmount) || 0;
    if (!initialSlip || cleanItems.length === 0 || safeTotal <= 0) {
      showToast('Add at least one valid item and price', 'error');
      return;
    }
    const now = Date.now();
    const resolvedType = entryType === 'paid' ? 'paid' : 'get';
    const itemCountLabel = `${cleanItems.length} ${cleanItems.length === 1 ? 'item' : 'items'}`;
    const noteText = title
      ? `Slip: ${title} (${itemCountLabel})`
      : `Slip (${itemCountLabel})`;

    const targetMessageId = String(
      initialSlip.messageId || initialSlip.payload?.messageId || '',
    ).trim();
    const targetTxnId =
      initialSlip.ledgerTxnId ?? initialSlip.payload?.ledgerTxnId ?? null;

    const updatedJson = serializeParchiiPayload({
      entryType: resolvedType,
      title,
      items: cleanItems,
      ledgerTxnId: targetTxnId,
      messageId: targetMessageId,
      confirmedByReceiver: initialSlip.payload?.confirmedByReceiver === true,
      confirmedAt: initialSlip.payload?.confirmedAt || 0,
      editedAt: now,
      createdAt: initialSlip.payload?.createdAt || initialSlip.timestamp || now,
    });
    const summaryText = buildParchiiSummaryText(updatedJson, currencySymbol);

    setLoading(true);
    try {
      let updatedSlipTxn = null;
      if (targetTxnId) {
        const res = updateLedgerTransactionFromSlip(targetTxnId, {
          amount: safeTotal,
          type: resolvedType,
          note: noteText,
          parchiiData: updatedJson,
        });
        if (res?.success) {
          updatedSlipTxn = getLedgerTransactionById(targetTxnId);
        }
      }

      upsertParchiiCatalogItems(cleanItems);

      if (targetMessageId) {
        const existingMsg = getMessageById(targetMessageId);
        if (existingMsg) {
          updateMessage(targetMessageId, {
            messageText: summaryText,
            transactionRequestData: updatedJson,
          });
          const latestMessage = conversationId
            ? getLatestConversationMessage(conversationId)
            : null;
          if (latestMessage?.message_id === targetMessageId && conversationId) {
            updateConversation(conversationId, {
              lastMessageText: summaryText,
              lastMessageTimestamp: latestMessage.timestamp,
            });
          }
          const updatedMsg = getMessageById(targetMessageId);
          if (updatedMsg) {
            setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, updatedMsg));
          }
        }
      }

      // Refresh local metrics and timeline immediately before network sync.
      await loadData({force: true});
      await loadUnifiedTimeline(conversationId || null);
      DeviceEventEmitter.emit('ledger:updated', {contactRecordId});
      setParchiiModalVisible(false);
      setActiveSlip(null);
      showToast('Slip updated', 'success');

      if (updatedSlipTxn) {
        await syncTransactionMutationEvent(updatedSlipTxn, 'update');
      }

      const receiverId = appUser?.firebaseUid || appUser?.userId || '';
      if (
        isAppUser === true &&
        conversationId &&
        receiverId &&
        targetMessageId &&
        isInstalledAppUser(appUser)
      ) {
        await sendParchiiAction({
          conversationId,
          receiverId,
          targetMessageId,
          action: 'edit',
          messageText: summaryText,
          transactionRequestData: updatedJson,
        });
      }
    } catch (error) {
      console.error('Failed to update Slip:', error);
      showToast('Failed to update Slip', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleReceiverConfirmSlip = async slipInfo => {
    const targetMessageId = String(
      slipInfo?.messageId || slipInfo?.payload?.messageId || '',
    ).trim();
    const payload = slipInfo?.payload;
    if (!payload) {
      return;
    }
    const confirmedAt = Date.now();
    const updatedJson = serializeParchiiPayload({
      ...payload,
      ...(targetMessageId ? {messageId: targetMessageId} : {}),
      confirmedByReceiver: true,
      confirmedAt,
    });

    try {
      if (targetMessageId) {
        const existingMsg = getMessageById(targetMessageId);
        if (existingMsg) {
          updateMessage(targetMessageId, {
            transactionRequestData: updatedJson,
          });
          const updatedMsg = getMessageById(targetMessageId);
          if (updatedMsg) {
            setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, updatedMsg));
          }
        }
      }

      const localTxnId =
        slipInfo?.ledgerTxnId ??
        findLedgerTransactionIdBySlip({
          contactRecordId,
          sourceUserId: appUser?.firebaseUid || appUser?.userId || '',
          remoteTxnId: payload?.ledgerTxnId,
          messageId: targetMessageId,
        });
      if (localTxnId) {
        updateLedgerTransactionParchiiData(localTxnId, updatedJson);
        await loadData();
      }

      const senderPeerId = appUser?.firebaseUid || appUser?.userId || '';
      if (
        isAppUser === true &&
        conversationId &&
        senderPeerId &&
        targetMessageId &&
        isInstalledAppUser(appUser)
      ) {
        await sendParchiiAction({
          conversationId,
          receiverId: senderPeerId,
          targetMessageId,
          action: 'confirm',
          confirmedAt,
        });
      }

      setParchiiModalVisible(false);
      setActiveSlip(null);
      showToast('Slip confirmed', 'success');
    } catch (error) {
      console.error('Failed to confirm Slip:', error);
      showToast('Failed to confirm Slip', 'error');
    }
  };

  const processAmountEntryResult = async result => {
    if (!result) {
      return;
    }

    const resultKey = String(
      result.resultId ||
      [result.action || '', result.amount || '', result.note || '', result.entryDateIso || ''].join(':')
    );

    if (processedAmountEntryResultRef.current === resultKey) {
      perfLog('trigger:amount-entry-result:skip-duplicate', {resultKey});
      return;
    }
    processedAmountEntryResultRef.current = resultKey;

    const action = result.action;
    const amountValue = Number(result.amount);
    const noteText = String(result.note || '');
    const imageUri = String(result.imageUri || '');
    const entryDateIso = result.entryDateIso ? String(result.entryDateIso) : null;

    if ((action !== 'paid' && action !== 'get') || !amountValue || amountValue <= 0) {
      perfLog('trigger:amount-entry-result:invalid', {action, amountValue});
      return;
    }

    perfLog('trigger:amount-entry-result', {
      resultKey,
      action,
      amountValue,
      hasNote: Boolean(noteText.trim()),
      hasImage: Boolean(imageUri),
    });

    // Match dashboard AmountEntry behavior: direct ledger entry save, no modal/default branching.
    chatInputRef.current?.blur?.();
    Keyboard.dismiss();
    setShouldHideActionButtons(false);

    if (action === 'get') {
      await submitTransaction({
        transactionType: 'get',
        amount: amountValue,
        note: noteText,
        imageUri,
        entryDateIso,
      });
      return;
    }

    await submitTransaction({
      transactionType: 'paid',
      amount: amountValue,
      note: noteText,
      imageUri,
      entryDateIso,
    });
  };

  useEffect(() => {
    const result = route.params?.amountEntryResult;
    if (!result) {
      return;
    }

    navigation.setParams({amountEntryResult: undefined});
    processAmountEntryResult(result);
  }, [
    route.params?.amountEntryResult,
    navigation,
  ]);

  
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('ledger:amountEntryResult', payload => {
      const incomingContactId = String(payload?.contactRecordId || '');
      const currentContactId = String(contact?.recordID || '');
      if (incomingContactId && incomingContactId !== currentContactId) {
        return;
      }
      perfLog('trigger:amount-entry-result:event', {
        incomingContactId,
        currentContactId,
        resultId: payload?.resultId || null,
      });
      processAmountEntryResult(payload);
    });

    return () => sub.remove();
  }, [contact?.recordID]);
  const handleAddTransaction = async () => {
    if (!amount || Number(amount) <= 0) {
      showToast('Please enter a valid amount greater than 0', 'error');
      return;
    }

    if (!contact?.recordID) {
      showToast('Contact information not found', 'error');
      return;
    }

    if (transactionType === 'get') {
      await submitTransaction({transactionType: 'get'});
      return;
    }

    if (transactionType === 'paid') {
      await submitTransaction({transactionType: 'paid'});
      return;
    }

    await submitTransaction();
  };

  const formatCurrency = amount => {
    return `${currencySymbol} ${Math.abs(amount).toLocaleString('en-IN')}`;
  };

  const formatSignedBalance = amount => {
    if (amount < 0) {
      return `- ${formatCurrency(amount)}`;
    }
    return formatCurrency(amount);
  };

  const formatDateLabel = timestamp => {
    const date = new Date(timestamp);
    return date.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  };

  const canEditTransaction = txn => {
    if (!txn) {
      return false;
    }
    const txnSourceUserId = String(txn.source_user_id || '').trim();
    const currentUserIdValue = String(currentUserId || '').trim();
    if (!txnSourceUserId || !currentUserIdValue || txnSourceUserId !== currentUserIdValue) {
      return false;
    }
    if (Number(txn.is_deleted) === 1) {
      return false;
    }
    if (Number(txn.edit_count) >= 3) {
      return false;
    }
    return txn.id !== null && txn.id !== undefined;
  };

  const canEditRemarkTransaction = txn => {
    if (!txn) {
      return false;
    }
    const txnSourceUserId = String(txn.source_user_id || '').trim();
    const currentUserIdValue = String(currentUserId || '').trim();
    if (!txnSourceUserId || !currentUserIdValue || txnSourceUserId !== currentUserIdValue) {
      return false;
    }
    if (Number(txn.is_deleted) === 1) {
      return false;
    }
    return txn.id !== null && txn.id !== undefined;
  };

  const isCreatorRestrictedEdit = txn => {
    if (!txn) {
      return false;
    }
    const txnSourceUserId = String(txn.source_user_id || '').trim();
    const currentUserIdValue = String(currentUserId || '').trim();
    if (!txnSourceUserId || !currentUserIdValue) {
      return false;
    }
    return txnSourceUserId !== currentUserIdValue;
  };

  const showCreatorOnlyAmountEditWarning = () => {
    themedAlert(
      'Edit Restricted',
      "Amount can't be edited because you are not the creator."
    );
  };

  const showCreatorOnlyRemarkEditWarning = () => {
    themedAlert(
      'Edit Restricted',
      "Remark can't be edited because you are not the creator."
    );
  };

  const isOwnLedgerTransaction = txn => {
    if (!txn) {
      return false;
    }
    const txnSourceUserId = String(txn.source_user_id || '').trim();
    if (!txnSourceUserId) {
      return true;
    }
    const currentUserIdValue = String(currentUserId || '').trim();
    if (currentUserIdValue && txnSourceUserId === currentUserIdValue) {
      return true;
    }
    const contactUserIds = new Set(
      [
        appUser?.firebaseUid,
        appUser?.userId,
        contact?.firebaseUid,
        contact?.userId,
      ]
        .map(value => String(value || '').trim())
        .filter(Boolean),
    );
    if (contactUserIds.has(txnSourceUserId)) {
      return false;
    }
    if (!currentUserIdValue) {
      return false;
    }
    return false;
  };

  const canSyncTransaction = txn => {
    if (!txn) {
      return false;
    }
    if (Number(txn.is_deleted) === 1) {
      return false;
    }
    if (
      !syncAllEntriesEnabled ||
      (isSelfContact && !selfMirrorEnabled) ||
      syncingSelectedEntry
    ) {
      return false;
    }
    return true;
  };

  const parseSourceOriginKey = value => {
    const raw = String(value || '').trim();
    if (!raw) {
      return null;
    }
    const normalized = raw.startsWith('mirror:')
      ? raw.slice('mirror:'.length).trim()
      : raw;
    const separatorIndex = normalized.indexOf(':');
    if (separatorIndex <= 0 || separatorIndex >= normalized.length - 1) {
      return null;
    }
    const sourceId = normalized.slice(0, separatorIndex).trim();
    const originId = normalized.slice(separatorIndex + 1).trim();
    if (!sourceId || !originId) {
      return null;
    }
    return {sourceId, originId};
  };

  const buildDeterministicLedgerIdempotencyKey = ({
    prefix = 'ledger',
    sourceUserId,
    canonicalSourceUserId,
    canonicalOriginTxnId,
    op = 'create',
    txn = null,
  }) => {
    const amountVal = Math.abs(Number(txn?.amount || 0));
    const typeVal = txn?.type === 'get' ? 'get' : 'paid';
    const editCountVal = Number(txn?.edit_count || 0);
    const noteStr = String(txn?.note || '');
    const parchiiStr = String(txn?.parchii_data || '');
    const payload = `${typeVal}|${amountVal}|${editCountVal}|${noteStr}|${parchiiStr}`;
    let hash = 0;
    for (let i = 0; i < payload.length; i += 1) {
      hash = (hash * 31 + payload.charCodeAt(i)) >>> 0;
    }
    return `${prefix}:${sourceUserId}:${canonicalSourceUserId}:${canonicalOriginTxnId}:${op}:v${editCountVal}:${hash.toString(36)}`;
  };

  const resolveCanonicalOriginForTransaction = async txn => {
    const parsedOrigin = parseSourceOriginKey(txn?.source_origin_key);
    if (parsedOrigin?.sourceId && parsedOrigin?.originId) {
      return {
        canonicalSourceUserId: parsedOrigin.sourceId,
        canonicalOriginTxnId: parsedOrigin.originId,
      };
    }

    const fallbackSourceUserId = String(
      currentUserId || (await AsyncStorage.getItem('firebaseUid')) || '',
    ).trim();
    const fallbackOriginTxnId = String(txn?.id || '').trim();

    if (!fallbackSourceUserId || !fallbackOriginTxnId) {
      return null;
    }

    return {
      canonicalSourceUserId: fallbackSourceUserId,
      canonicalOriginTxnId: fallbackOriginTxnId,
    };
  };

  const encodeCanonicalOriginTxnId = (sourceUserIdValue, originTxnIdValue) => {
    return `canon#${encodeURIComponent(sourceUserIdValue)}#${encodeURIComponent(originTxnIdValue)}`;
  };

  const parseLedgerEditHistory = txn => {
    try {
      const raw = String(txn?.edit_history || '').trim();
      if (!raw) {
        return [];
      }
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed
        .map(value => Number(value))
        .filter(value => Number.isFinite(value) && value >= 0);
    } catch (error) {
      return [];
    }
  };

  const openTransactionMenu = txn => {
    if (!txn) {
      return;
    }
    setSelectedTransaction(txn);
    setOptionsVisible(true);
  };

  const closeTransactionMenu = () => {
    setOptionsVisible(false);
    setSelectedTransaction(null);
  };

  const handleEditAmount = () => {
    if (!selectedTransaction || !canEditTransaction(selectedTransaction)) {
      return;
    }
    const currentAbs = Math.abs(Number(selectedTransaction.amount) || 0);
    setEditAmount(String(currentAbs || ''));
    setEditAmountVisible(true);
    setOptionsVisible(false);
  };

  const handleEditRemark = () => {
    if (!selectedTransaction || !canEditRemarkTransaction(selectedTransaction)) {
      return;
    }
    setEditRemark(selectedTransaction.note || '');
    setEditRemarkVisible(true);
    setOptionsVisible(false);
  };

  const syncTransactionMutationEvent = async (txn, op = 'update') => {
    try {
      if (
        !syncAllEntriesEnabled ||
        (isSelfContact && !selfMirrorEnabled) ||
        !contact?.recordID ||
        !txn
      ) {
        return;
      }
      const resolvedSourceUserId = String(
        currentUserId || (await AsyncStorage.getItem('firebaseUid')) || '',
      ).trim();
      const resolvedPeerUserId = await chatResolvePeerUserIdForSync();
      if (!resolvedSourceUserId || !resolvedPeerUserId) {
        return;
      }
      const canonicalOrigin = await resolveCanonicalOriginForTransaction(txn);
      if (
        !canonicalOrigin?.canonicalSourceUserId ||
        !canonicalOrigin?.canonicalOriginTxnId
      ) {
        return;
      }
      if (!String(txn?.source_origin_key || '').trim() && txn?.id) {
        setLedgerTransactionOriginKey(
          txn.id,
          `${canonicalOrigin.canonicalSourceUserId}:${canonicalOrigin.canonicalOriginTxnId}`,
        );
      }
      const encodedOriginTxnId = encodeCanonicalOriginTxnId(
        canonicalOrigin.canonicalSourceUserId,
        canonicalOrigin.canonicalOriginTxnId,
      );
      const builder =
        op === 'delete'
          ? buildLedgerDeleteEvent
          : op === 'create'
          ? buildLedgerCreateEvent
          : buildLedgerUpdateEvent;
      const syncEvent = builder({
        originTxnId: encodedOriginTxnId,
        sourceUserId: resolvedSourceUserId,
        peerUserId: resolvedPeerUserId,
        contactRecordId: contact.recordID,
        type: txn.type === 'get' ? 'get' : 'paid',
        amount: Math.abs(Number(txn.amount || 0)),
        note: String(txn.note || ''),
        parchiiData: String(txn.parchii_data || ''),
        editHistory: parseLedgerEditHistory(txn),
        timestamp: Number(txn.transaction_date || Date.now()) || Date.now(),
        createdAt: Number(txn.created_at || 0) || Date.now(),
      });
      await sendLedgerEvent({
        ...syncEvent,
        idempotencyKey: buildDeterministicLedgerIdempotencyKey({
          prefix: `ledger-${op}`,
          sourceUserId: resolvedSourceUserId,
          canonicalSourceUserId: canonicalOrigin.canonicalSourceUserId,
          canonicalOriginTxnId: canonicalOrigin.canonicalOriginTxnId,
          op,
          txn,
        }),
        syncMode: 'single_entry',
        silentSync: true,
      });
    } catch (syncError) {
      console.error(`[LEDGER_SYNC] failed to sync ${op} event:`, syncError);
    }
  };
  syncTransactionMutationEventRef.current = syncTransactionMutationEvent;

  const handleSaveEditAmount = async () => {
    if (!selectedTransaction) {
      return;
    }
    const parsed = parseFloat(String(editAmount).replace(/[^0-9.]/g, ''));
    if (!parsed || parsed <= 0) {
      showToast('Please enter a valid amount.', 'error');
      return;
    }
    if (!canEditTransaction(selectedTransaction)) {
      showToast('Edit not allowed.', 'error');
      return;
    }
    const nextAmount = selectedTransaction.type === 'paid' ? parsed : parsed;
    const nextEditCount = Number(selectedTransaction.edit_count || 0) + 1;
    setLoading(true);
    try {
      await updateLedgerTransactionAmount(selectedTransaction.id, nextAmount, nextEditCount);
      const updatedTxn = getLedgerTransactionById(selectedTransaction.id) || selectedTransaction;

      setEditAmountVisible(false);
      setEditAmount('');
      setSelectedTransaction(null);
      await loadData({force: true});
      await loadUnifiedTimeline(conversationId || null);
      DeviceEventEmitter.emit('ledger:updated', {contactRecordId});

      await syncTransactionMutationEvent(updatedTxn, 'update');
    } catch (error) {
      console.error('Failed to update amount:', error);
      themedAlert('Error', 'Failed to update amount. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveEditRemark = async () => {
    if (!selectedTransaction) {
      return;
    }
    if (!canEditRemarkTransaction(selectedTransaction)) {
      showToast('Edit not allowed.', 'error');
      return;
    }
    const nextRemark = editRemark.trim();
    setLoading(true);
    try {
      await updateLedgerTransactionNote(selectedTransaction.id, nextRemark);
      const updatedTxn = getLedgerTransactionById(selectedTransaction.id) || {
        ...selectedTransaction,
        note: nextRemark,
      };
      setEditRemarkVisible(false);
      setEditRemark('');
      setSelectedTransaction(null);
      await loadData({force: true});
      await loadUnifiedTimeline(conversationId || null);
      DeviceEventEmitter.emit('ledger:updated', {contactRecordId});

      await syncTransactionMutationEvent(updatedTxn, 'update');
    } catch (error) {
      console.error('Failed to update remark:', error);
      themedAlert('Error', 'Failed to update remark. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteTransaction = () => {
    if (!selectedTransaction || !canDeleteTransaction(selectedTransaction)) {
      return;
    }
    const targetTxn = selectedTransaction;
    const isAlreadyDeleted = Number(targetTxn.is_deleted) === 1;

    const executeSingleDelete = async mode => {
      setLoading(true);
      try {
        if (mode === 'hard_local') {
          await hardDeleteTransaction(targetTxn.id);
        } else {
          await deleteTransaction(targetTxn.id);
        }
        closeTransactionMenu();
        await loadData({force: true});
        await loadUnifiedTimeline(conversationId || null);
        DeviceEventEmitter.emit('ledger:updated', {contactRecordId});

        if (mode === 'everyone') {
          await syncTransactionMutationEvent(targetTxn, 'delete');
        }
      } catch (error) {
        console.error('Failed to delete transaction:', error);
        themedAlert('Error', 'Failed to delete entry.');
      } finally {
        setLoading(false);
      }
    };

    if (isAlreadyDeleted) {
      themedAlert(
        'Remove Deleted Entry',
        'Remove this deleted entry from your phone? The other user will still keep their copy.',
        [
          {text: 'Cancel', style: 'cancel'},
          {
            text: 'Remove from my phone',
            style: 'destructive',
            onPress: () => executeSingleDelete('hard_local'),
          },
        ],
      );
      return;
    }

    const canDeleteForEveryone = Boolean(
      syncAllEntriesEnabled &&
        (!isSelfContact || selfMirrorEnabled) &&
        isAppUser === true &&
        isInstalledAppUser(appUser),
    );
    const buttons = [{text: 'Cancel', style: 'cancel'}];
    if (canDeleteForEveryone) {
      buttons.push({
        text: 'Delete for everyone',
        style: 'destructive',
        onPress: () => executeSingleDelete('everyone'),
      });
    }
    buttons.push({
      text: canDeleteForEveryone ? 'Delete for me' : 'Delete',
      style: 'destructive',
      onPress: () => executeSingleDelete('me'),
    });

    themedAlert(
      'Delete Entry',
      canDeleteForEveryone
        ? 'Delete this entry for yourself or for everyone?'
        : 'Are you sure you want to delete this entry?',
      buttons,
    );
  };

  const syncSingleTransactionPayload = async (
    txn,
    {resolvedSourceUserId, resolvedPeerUserId},
  ) => {
    const amountValue = Math.abs(Number(txn?.amount || 0));
    if (!amountValue) {
      return {skipped: true, reason: 'invalid_amount'};
    }
    const timestamp =
      Number(txn.transaction_date || txn.created_at || Date.now()) || Date.now();
    const entryType = txn.type === 'get' ? 'get' : 'paid';
    const canonicalOrigin = await resolveCanonicalOriginForTransaction(txn);
    if (!canonicalOrigin?.canonicalSourceUserId || !canonicalOrigin?.canonicalOriginTxnId) {
      throw new Error('Unable to resolve canonical origin');
    }
    // Persist canonical origin key on legacy local rows so future syncs/returns never duplicate.
    if (!String(txn?.source_origin_key || '').trim() && txn?.id) {
      setLedgerTransactionOriginKey(
        txn.id,
        `${canonicalOrigin.canonicalSourceUserId}:${canonicalOrigin.canonicalOriginTxnId}`,
      );
    }
    const encodedOriginTxnId = encodeCanonicalOriginTxnId(
      canonicalOrigin.canonicalSourceUserId,
      canonicalOrigin.canonicalOriginTxnId,
    );
    const manualIdempotencyKey = buildDeterministicLedgerIdempotencyKey({
      prefix: 'ledger-manual',
      sourceUserId: resolvedSourceUserId,
      canonicalSourceUserId: canonicalOrigin.canonicalSourceUserId,
      canonicalOriginTxnId: canonicalOrigin.canonicalOriginTxnId,
      op: 'create',
      txn,
    });

    const eventPayload = {
      ...buildLedgerCreateEvent({
        originTxnId: encodedOriginTxnId,
        sourceUserId: resolvedSourceUserId,
        peerUserId: resolvedPeerUserId,
        contactRecordId: contact.recordID,
        type: entryType,
        amount: amountValue,
        note: String(txn.note || ''),
        parchiiData: String(txn.parchii_data || ''),
        editHistory: parseLedgerEditHistory(txn),
        timestamp,
        createdAt: Number(txn.created_at || 0) || Date.now(),
      }),
      idempotencyKey: manualIdempotencyKey,
      syncMode: 'single_entry',
      silentSync: true,
    };

    return sendLedgerEvent(eventPayload, {withResult: true});
  };

  const syncSpecificTransactionWithUser = async (txn, {closeOptions = false} = {}) => {
    if (!txn) {
      return;
    }
    if (!contact?.recordID) {
      showToast('Contact information not found', 'error');
      return;
    }
    if (!syncAllEntriesEnabled) {
      showToast('Turn on sync enteries with user first', 'error');
      return;
    }
    if (isSelfContact && !selfMirrorEnabled) {
      showToast('Turn on Mirror self entries first', 'error');
      return;
    }
    const amountValue = Math.abs(Number(txn.amount || 0));
    if (!amountValue) {
      showToast('Invalid transaction amount', 'error');
      return;
    }

    setSyncingSelectedEntry(true);
    try {
      const resolvedSourceUserId = String(
        currentUserId || (await AsyncStorage.getItem('firebaseUid')) || '',
      ).trim();
      if (!resolvedSourceUserId) {
        throw new Error('Current user not found');
      }

      const resolvedPeerUserId = await chatResolvePeerUserIdForSync();
      if (!resolvedPeerUserId) {
        throw new Error('Could not resolve contact app user');
      }

      const result = await syncSingleTransactionPayload(txn, {
        resolvedSourceUserId,
        resolvedPeerUserId,
      });
      if (closeOptions) {
        closeTransactionMenu();
      }

      if (result?.delivered) {
        showToast('Entry synced with user', 'success');
      } else if (result?.queued) {
        showToast('Entry queued for sync', 'success');
      } else if (result?.skipped && result?.reason === 'sync_disabled') {
        showToast('Sync is disabled for this contact', 'error');
      } else {
        showToast('Sync not confirmed. Please retry.', 'error');
      }
    } catch (error) {
      console.error('Failed to sync selected transaction:', error);
      showToast('Failed to sync this entry', 'error');
    } finally {
      setSyncingSelectedEntry(false);
    }
  };

  const syncSelectedTransactions = async txns => {
    const list = Array.isArray(txns)
      ? txns.filter(t => t && Number(t?.is_deleted) !== 1)
      : [];
    if (list.length === 0) {
      showToast('No active entries selected to sync', 'error');
      return {completed: false};
    }
    if (!contact?.recordID) {
      showToast('Contact information not found', 'error');
      return {completed: false};
    }
    if (!syncAllEntriesEnabled) {
      showToast('Turn on sync enteries with user first', 'error');
      return {completed: false};
    }
    if (isSelfContact && !selfMirrorEnabled) {
      showToast('Turn on Mirror self entries first', 'error');
      return {completed: false};
    }

    setSyncingSelectedEntry(true);
    try {
      const resolvedSourceUserId = String(
        currentUserId || (await AsyncStorage.getItem('firebaseUid')) || '',
      ).trim();
      if (!resolvedSourceUserId) {
        throw new Error('Current user not found');
      }
      const resolvedPeerUserId = await chatResolvePeerUserIdForSync();
      if (!resolvedPeerUserId) {
        throw new Error('Could not resolve contact app user');
      }

      let deliveredCount = 0;
      let queuedCount = 0;
      let failedCount = 0;
      let cursor = 0;
      const CONCURRENCY = 3;
      const workerCount = Math.min(CONCURRENCY, list.length);

      const worker = async () => {
        while (cursor < list.length) {
          const idx = cursor;
          cursor += 1;
          const item = list[idx];
          try {
            const res = await syncSingleTransactionPayload(item, {
              resolvedSourceUserId,
              resolvedPeerUserId,
            });
            if (res?.delivered) {
              deliveredCount += 1;
            } else if (res?.queued) {
              queuedCount += 1;
            } else if (!res?.skipped) {
              failedCount += 1;
            }
          } catch (err) {
            console.warn('Batch entry sync failed for id:', item?.id, err);
            failedCount += 1;
          }
        }
      };

      await Promise.all(Array.from({length: workerCount}, () => worker()));

      if (deliveredCount > 0 && queuedCount === 0 && failedCount === 0) {
        showToast(
          `${deliveredCount} entr${deliveredCount > 1 ? 'ies' : 'y'} synced`,
          'success',
        );
      } else if (deliveredCount + queuedCount > 0) {
        const parts = [];
        if (deliveredCount > 0) parts.push(`${deliveredCount} synced`);
        if (queuedCount > 0) parts.push(`${queuedCount} queued`);
        if (failedCount > 0) parts.push(`${failedCount} failed`);
        showToast(parts.join(', '), failedCount > 0 ? 'error' : 'success');
      } else {
        showToast('Sync not confirmed. Please retry.', 'error');
      }

      return {completed: true, deliveredCount, queuedCount, failedCount};
    } catch (error) {
      console.error('Failed to sync selected entries:', error);
      showToast('Failed to sync selected entries', 'error');
      return {completed: false};
    } finally {
      setSyncingSelectedEntry(false);
    }
  };
  syncSelectedTransactionsRef.current = syncSelectedTransactions;

  const handleSyncSlipWithUser = async slipInfo => {
    const localTxnId = slipInfo?.ledgerTxnId ?? null;
    if (!localTxnId) {
      showToast('Local slip entry not found', 'error');
      return;
    }
    const targetTxn = getLedgerTransactionById(localTxnId);
    if (!targetTxn) {
      showToast('Local slip entry not found', 'error');
      return;
    }
    await syncSpecificTransactionWithUser(targetTxn, {closeOptions: false});
  };

  const formatTimeLabel = timestamp => {
    const date = new Date(timestamp);
    return date.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const isBackdatedTransaction = txn => {
    const transactionDate = Number(txn?.transaction_date || 0);
    const createdAt = Number(txn?.created_at || 0);
    if (!Number.isFinite(transactionDate) || transactionDate <= 0) {
      return false;
    }
    if (!Number.isFinite(createdAt) || createdAt <= 0) {
      return false;
    }
    return new Date(transactionDate).toDateString() !== new Date(createdAt).toDateString();
  };

  const balanceAfterById = useMemo(() => {
    const map = {};
    let running = 0;
    const ordered = [...(transactions || [])].sort(
      (a, b) => (a.transaction_date || 0) - (b.transaction_date || 0)
    );
    ordered.forEach(txn => {
      if (Number(txn.is_deleted) === 1) {
        map[txn.id] = running;
        return;
      }
      const amountValue = Number(txn.amount) || 0;
      const isPaid = txn.type === 'paid';
      running += isPaid ? amountValue : -amountValue;
      map[txn.id] = running;
    });
    return map;
  }, [transactions]);

  const getMessageId = useCallback(message => {
    const resolvedId = message?.message_id || message?.id;
    return String(resolvedId || '').trim();
  }, []);

  useEffect(() => {
    if (!isSelectionMode) {
      return;
    }
    setShouldHideActionButtons(false);
    chatInputRef.current?.blur?.();
    Keyboard.dismiss();
  }, [isSelectionMode]);

  useEffect(() => {
    const timelineCount = timelineForList.length;
    const appUserEmptyReady =
      isAppUser === true &&
      !loadingChat &&
      hasLoadedTimeline &&
      Boolean(conversationId);
    const nonAppUserEmptyReady =
      isAppUser === false &&
      hasLoadedTimeline;
    const emptyVisible =
      timelineCount === 0 && (appUserEmptyReady || nonAppUserEmptyReady);

    if (emptyVisible && !emptyVisibleRef.current) {
      emptyVisibleRef.current = true;
      perfLog('render:empty-visible', {
        contactId: String(contact?.recordID || ''),
        timelineCount,
        isAppUser,
        loadingChat,
        hasLoadedTimeline,
        conversationId: conversationId || null,
        sinceMountMs: Date.now() - screenOpenAtRef.current,
      });
    }

    if (!emptyVisible && emptyVisibleRef.current) {
      perfLog('render:empty-hidden', {
        contactId: String(contact?.recordID || ''),
        timelineCount,
        isAppUser,
        loadingChat,
        hasLoadedTimeline,
        conversationId: conversationId || null,
        sinceMountMs: Date.now() - screenOpenAtRef.current,
      });
      emptyVisibleRef.current = false;
    }

    if (timelineCount > 0 && !firstDataVisibleRef.current) {
      firstDataVisibleRef.current = true;
      perfLog('render:first-data-visible', {
        contactId: String(contact?.recordID || ''),
        timelineCount,
        isAppUser,
        loadingChat,
        hasLoadedTimeline,
        conversationId: conversationId || null,
        sinceMountMs: Date.now() - screenOpenAtRef.current,
      });
    }
  }, [
    timelineForList.length,
    isAppUser,
    loadingChat,
    hasLoadedTimeline,
    conversationId,
    contact?.recordID,
  ]);

  const handleBubbleImagePress = useCallback(uri => {
    setPreviewImageUri(uri);
  }, []);

  const handleBubbleEnterSelection = useCallback(
    id => {
      startDragSelection('message', id);
    },
    [startDragSelection],
  );

  const handleBubbleToggleSelection = useCallback(
    id => {
      toggleItemSelection('message', id);
    },
    [toggleItemSelection],
  );

  const handleVoicePlayed = useCallback(messageId => {
    const id = String(messageId || '').trim();
    if (!id) {
      return;
    }
    try {
      markMessagePlayed(id);
    } catch {
      // Ignore DB update errors
    }
    setUnifiedTimeline(prev => {
      if (!Array.isArray(prev)) {
        return prev;
      }
      let changed = false;
      const next = prev.map(item => {
        if (
          item?.type === 'message' &&
          getMessageId(item.data) === id &&
          !item.data?.is_played
        ) {
          changed = true;
          return {...item, data: {...item.data, is_played: 1}};
        }
        return item;
      });
      return changed ? next : prev;
    });
  }, [getMessageId]);

  useEffect(() => {
    return subscribeVoicePlaybackComplete(async completedAbsPath => {
      if (!isScreenFocusedRef.current || !completedAbsPath) {
        return;
      }
      const rows = timelineRowsRef.current;
      if (!Array.isArray(rows) || rows.length === 0) {
        return;
      }
      const currentIdx = rows.findIndex(
        item =>
          item?.type === 'message' &&
          item?.data?.message_type === 'voice' &&
          item?.data?.image_uri &&
          toAbsoluteMediaPath(item.data.image_uri) === completedAbsPath,
      );
      if (currentIdx <= 0) {
        return;
      }
      const currentUid = getAuth().currentUser?.uid || '';
      for (let i = currentIdx - 1; i >= 0; i -= 1) {
        const candidate = rows[i];
        if (
          candidate?.type === 'message' &&
          candidate?.data?.message_type === 'voice' &&
          candidate?.data?.image_uri
        ) {
          const res = await toggleVoicePlayback(candidate.data.image_uri);
          if (res?.ok) {
            const nextId = getMessageId(candidate.data);
            if (nextId && candidate.data.sender_id !== currentUid && !candidate.data.is_played) {
              handleVoicePlayed(nextId);
            }
            break;
          }
          if (res?.reason !== 'missing_file') {
            break;
          }
        }
      }
    });
  }, [getMessageId, handleVoicePlayed]);

  const renderChatMessage = useCallback(
    (message, userId, showDate, timelineSpacing) => {
      const messageId = getMessageId(message);
      return (
        <LedgerMessageBubble
          messageId={messageId}
          timestamp={message.timestamp}
          text={message.message_text}
          messageType={message.message_type || 'text'}
          imageUri={message.image_uri || ''}
          mediaDurationMs={Number(message.media_duration_ms) || 0}
          isPlayed={Boolean(message.is_played)}
          transactionRequestData={message.transaction_request_data || ''}
          currencySymbol={currencySymbol}
          deliveryStatusValue={message.delivery_status}
          onRetry={retryChatMessage}
          onImagePress={handleBubbleImagePress}
          onVoicePlayed={handleVoicePlayed}
          onSlipPress={handleChatSlipPress}
          ownerId={message.sender_id}
          receiverId={message.receiver_id}
          conversationId={message.conversation_id || conversationId}
          isSent={message.sender_id === userId}
          isSelected={Boolean(messageId && selectedIds[messageId])}
          isSelectionMode={isSelectionMode}
          showDate={showDate}
          timelineSpacing={timelineSpacing}
          styles={styles}
          colors={colors}
          enterSelectionMode={handleBubbleEnterSelection}
          toggleMessageSelection={handleBubbleToggleSelection}
        />
      );
    },
    [
      colors,
      conversationId,
      currencySymbol,
      getMessageId,
      handleBubbleEnterSelection,
      handleBubbleImagePress,
      handleBubbleToggleSelection,
      handleChatSlipPress,
      handleVoicePlayed,
      isSelectionMode,
      retryChatMessage,
      selectedIds,
      styles,
    ],
  );

  const handleClosePreviewModal = useCallback(() => {
    setPreviewImageUri('');
  }, []);

  const handleHeaderBackPress = useCallback(() => {
    perfLog('back:header-press', {
      shouldHideActionButtons,
    });
    chatInputRef.current?.blur?.();
    Keyboard.dismiss();
    setShouldHideActionButtons(false);
    handleDirectBackNavigation();
  }, [handleDirectBackNavigation, perfLog, setShouldHideActionButtons, shouldHideActionButtons]);

  const handleSoftInputHeightChangeWithScroll = useCallback(
    event => {
      handleSoftInputHeightChange(event);
      const nextHeight = Math.max(0, event?.nativeEvent?.softInputHeight || 0);
      if (nextHeight > 0) {
        scrollToLatest('softinput-height-change');
      } else {
        setShouldHideActionButtons(false);
      }
    },
    [handleSoftInputHeightChange, scrollToLatest, setShouldHideActionButtons],
  );

  const handleSoftInputShownWithScroll = useCallback(() => {
    handleSoftInputShown();
    scrollToLatest('softinput-shown-sync');
  }, [handleSoftInputShown, scrollToLatest]);

  const handleSendTextWithScroll = useCallback(
    record => {
      const result = chatHandleSendMessage(record);
      if (record?.consumed && !record?.failure) {
        scrollToLatest('send-message');
      }
      return result;
    },
    [chatHandleSendMessage, scrollToLatest],
  );

  const handleSendMediaWithScroll = useCallback(
    payload => {
      const result = chatHandleSendMediaMessage(payload);
      scrollToLatest('send-media');
      return result;
    },
    [chatHandleSendMediaMessage, scrollToLatest],
  );

  const renderTimelineItem = useCallback((item) => {
    if (!item) {
      return null;
    }

    if (item.type === 'message') {
      return renderChatMessage(item.data, currentUserId, item.showDate, item.timelineSpacing);
    }

    const transaction = item.data;
    if (!transaction) {
      return null;
    }

    const amountValue = Number(transaction.amount) || 0;
    const isPaid = transaction.type === 'paid';
    const isDeleted = Number(transaction.is_deleted) === 1;
    const txnId = String(transaction?.id || '').trim();
    const isTxnSelected = Boolean(selectionType === 'transaction' && txnId && selectedIds[txnId]);
    const isOwnTransaction = isOwnLedgerTransaction(transaction);
    const ownerBadgeLabel = isOwnTransaction ? 'You' : getContactFirstName();
    const hasSyncedTag = String(transaction.sync_tag || '').toLowerCase() === 'synced';
    const hasBackdatedTag = isBackdatedTransaction(transaction);
    const editHistory = parseLedgerEditHistory(transaction);
    const txnImageFileUri = toMediaFileUri(transaction.image_uri);
    const isTxnImageMissing = Boolean(txnImageFileUri && failedTxnImageIds[txnId]);
    const linkedSlipPayload = transaction.parchii_data
      ? parseParchiiPayload(transaction.parchii_data)
      : null;
    const handleTxnSinglePress = () => {
      if (selectionType === 'transaction') {
        if (txnId) toggleItemSelection('transaction', txnId);
        return;
      }
      if (!isDeleted && linkedSlipPayload) {
        const linkedMessageId = String(linkedSlipPayload.messageId || '').trim();
        const isSlipSender =
          isOwnLedgerTransaction(transaction) ||
          !String(transaction.source_user_id || '').trim();
        setParchiiModalMode('view');
        setActiveSlip({
          messageId: linkedMessageId,
          ledgerTxnId: transaction.id,
          isSender: isSlipSender,
          payload: linkedSlipPayload,
          timestamp: Number(
            transaction.transaction_date || linkedSlipPayload.createdAt || 0,
          ),
        });
        setParchiiModalVisible(true);
        return;
      }
      openTransactionMenu(transaction);
    };
    const createdOnLabel = hasBackdatedTag
      ? formatDateLabel(transaction.created_at)
      : '';

    return (
      <View style={item.timelineSpacing === 'spaced' ? styles.timelineItemSpaced : null}>
        {item.showDate && (
          <View style={styles.datePill}>
            <Text style={styles.datePillText}>
              {formatDateLabel(transaction.transaction_date)}
            </Text>
          </View>
        )}
        <TapEffect
          style={[styles.chatRow, isPaid && styles.chatRowDebit]}
          {...getDeletedTapEffectProps(false, handleTxnSinglePress)}
          onLongPress={
            txnId ? () => startDragSelection('transaction', txnId) : undefined
          }
          onPress={handleTxnSinglePress}
          delayLongPress={250}>
          <View
            style={[
              styles.messageSelectableRow,
              isPaid ? styles.messageSelectableRowReceived : styles.messageSelectableRowSent,
            ]}>
            {selectionType === 'transaction' ? (
              <View
                style={[
                  styles.messageSelectionDot,
                  isTxnSelected && styles.messageSelectionDotSelected,
                ]}>
                {isTxnSelected ? (
                  <Icon name="checkmark" size={12} color={colors.white} />
                ) : null}
              </View>
            ) : null}
          <View
            style={[
              styles.chatBubble,
              isPaid ? styles.chatBubbleDebit : styles.chatBubbleCredit,
              isDeleted && deletedUiStyles.bubble,
              isTxnSelected && styles.txnBubbleSelected,
            ]}>
            <View style={styles.chatHeader}>
              <Text
                style={withDeletedStyle(
                  isDeleted,
                  [styles.chatAmount, isPaid && styles.chatAmountDebit],
                  deletedUiStyles.amount,
                )}>
                {`${isPaid ? '-' : '+'} ${formatCurrency(amountValue)}`}
              </Text>
              <View style={styles.chatHeaderRight}>
                <Text
                  style={withDeletedStyle(
                    isDeleted,
                    [styles.chatTime, styles.chatTimeSent],
                    deletedUiStyles.mutedText,
                  )}>
                  {`${ownerBadgeLabel} • ${formatTimeLabel(transaction.transaction_date)}${
                    hasSyncedTag ? ' • synced' : ''
                  }${hasBackdatedTag ? ' • backdated' : ''}`}
                </Text>
                {renderDeletedBadge(isDeleted)}
                {hasBackdatedTag ? (
                  <View style={styles.backdatedMetaWrap}>
                    <Text
                      style={withDeletedStyle(
                        isDeleted,
                        [styles.backdatedCreatedOnText],
                        deletedUiStyles.mutedMetaText,
                      )}>
                      {`created on ${createdOnLabel}`}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
            {isDeleted ? renderDeletedNote(isDeleted) : null}
            {linkedSlipPayload ? (
              <View
                style={[
                  styles.txnParchiiBox,
                  isDeleted && {borderTopColor: 'rgba(15, 23, 42, 0.12)'},
                ]}>
                {linkedSlipPayload.title ? (
                  <Text
                    style={withDeletedStyle(
                      isDeleted,
                      [styles.txnParchiiTitle],
                      deletedUiStyles.mutedText,
                    )}>
                    {linkedSlipPayload.title}
                  </Text>
                ) : null}
                {linkedSlipPayload.items.slice(0, 4).map((parchiiItem, idx) => (
                  <View key={`${parchiiItem.name}_${idx}`} style={styles.txnParchiiRow}>
                    <Text
                      style={withDeletedStyle(
                        isDeleted,
                        [styles.txnParchiiItem],
                        deletedUiStyles.mutedText,
                      )}
                      numberOfLines={1}>
                      {`${idx + 1}. ${parchiiItem.name}`}
                    </Text>
                    <Text
                      style={withDeletedStyle(
                        isDeleted,
                        [styles.txnParchiiPrice],
                        deletedUiStyles.mutedText,
                      )}>
                      {`${currencySymbol}${formatParchiiAmount(parchiiItem.price)}`}
                    </Text>
                  </View>
                ))}
                {linkedSlipPayload.items.length > 4 ? (
                  <Text
                    style={withDeletedStyle(
                      isDeleted,
                      [styles.txnParchiiMore],
                      deletedUiStyles.mutedMetaText,
                    )}>
                    {`+${linkedSlipPayload.items.length - 4} more items`}
                  </Text>
                ) : null}
              </View>
            ) : transaction.note ? (
              <Text
                style={withDeletedStyle(
                  isDeleted,
                  [styles.chatRemark],
                  deletedUiStyles.mutedText,
                )}>
                {transaction.note}
              </Text>
            ) : null}
            {!isDeleted && linkedSlipPayload ? (
              <View style={styles.txnSlipHintRow}>
                <Icon
                  name={
                    linkedSlipPayload.confirmedByReceiver
                      ? 'checkmark-circle'
                      : 'receipt-outline'
                  }
                  size={12}
                  color={
                    linkedSlipPayload.confirmedByReceiver
                      ? '#A7F3D0'
                      : 'rgba(255,255,255,0.88)'
                  }
                />
                <Text
                  style={[
                    styles.txnSlipHintText,
                    linkedSlipPayload.confirmedByReceiver && {
                      color: '#A7F3D0',
                    },
                  ]}>
                  {linkedSlipPayload.confirmedByReceiver
                    ? 'Confirmed • Tap to view'
                    : isOwnTransaction || !String(transaction.source_user_id || '').trim()
                      ? 'Tap to view / edit'
                      : 'Tap to view & confirm'}
                </Text>
              </View>
            ) : null}
            {txnImageFileUri ? (
              isTxnImageMissing ? (
                <View style={styles.txnReceiptMissing}>
                  <Icon name="image-outline" size={14} color={colors.text.secondary} />
                  <Text style={styles.txnReceiptMissingText}>Bill photo unavailable</Text>
                </View>
              ) : (
                <TouchableOpacity
                  activeOpacity={0.88}
                  style={styles.txnReceiptWrap}
                  onPress={() => {
                    if (selectionType === 'transaction') {
                      if (txnId) toggleItemSelection('transaction', txnId);
                      return;
                    }
                    setPreviewImageUri(txnImageFileUri);
                  }}>
                  <Image
                    source={{uri: txnImageFileUri}}
                    style={styles.txnReceiptImage}
                    resizeMode="cover"
                    onError={() => {
                      if (txnId) {
                        setFailedTxnImageIds(prev => (prev[txnId] ? prev : {...prev, [txnId]: true}));
                      }
                    }}
                  />
                </TouchableOpacity>
              )
            ) : null}
            {editHistory.length > 1 ? (
              <Text
                style={withDeletedStyle(
                  isDeleted,
                  [styles.editHistoryText],
                  deletedUiStyles.mutedMetaText,
                )}>
                {`edited amount: ${editHistory
                  .map(value => formatCurrency(Math.abs(Number(value) || 0)))
                  .join(' -> ')}`}
              </Text>
            ) : null}
          </View>
          </View>
          <View style={[styles.chatMeta, isPaid && styles.chatMetaDebit]}>
            <Text style={styles.chatBalance}>
              {formatSignedBalance(balanceAfterById[transaction.id] || 0)}
            </Text>
          </View>
        </TapEffect>
      </View>
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    balanceAfterById,
    colors,
    currencySymbol,
    currentUserId,
    failedTxnImageIds,
    isAppUser,
    renderChatMessage,
    selectedIds,
    selectionType,
    startDragSelection,
    styles,
    toggleItemSelection,
  ]);

  const shouldShowEmptyHistory =
    !timelineLoading &&
    transactions.length === 0 &&
    timelineForList.length === 0 &&
    ((isAppUser === true &&
      hasLoadedTimeline &&
      Boolean(conversationId) &&
      loadedTimelineConversationId === String(conversationId || '').trim()) ||
      (isAppUser === false && hasLoadedTimeline));
  const headerAvatarUri = String(
    contact?.thumbnailPath || appUser?.photoURL || appUser?.photo_url || ''
  ).trim();
  const contactStructuredName = [contact?.givenName, contact?.familyName].filter(Boolean).join(' ').trim();
  const isEmailLike = s => Boolean(s) && String(s).includes('@');
  const isUsernameLike = s => Boolean(s) && !String(s).includes(' ') && String(s) === String(s).toLowerCase() && String(s).length > 5;
  const appUserDisplayName = String(appUser?.displayName || '').trim();
  const contactNameForInitial = contactStructuredName
    || (!isEmailLike(contact?.savedName) && !isUsernameLike(contact?.savedName) && contact?.savedName)
    || (!isEmailLike(contact?.displayName) && !isUsernameLike(contact?.displayName) && contact?.displayName)
    || (!isEmailLike(appUserDisplayName) && appUserDisplayName)
    || '?';
  const headerInitial = (contactNameForInitial.charAt(0) || '?').toUpperCase();
  const activeSlipTxn =
    parchiiModalVisible && activeSlip?.ledgerTxnId
      ? getLedgerTransactionById(activeSlip.ledgerTxnId)
      : null;
  const canSyncActiveSlip = Boolean(
    activeSlipTxn &&
      Number(activeSlipTxn.is_deleted) !== 1 &&
      syncAllEntriesEnabled &&
      (!isSelfContact || selfMirrorEnabled),
  );

  return (
    <View style={styles.container}>
      <View style={styles.content}>
      {/* Header + Totals */}
      <TexturedSurface
        style={[
          styles.headerBlock,
          {
            paddingTop: spacing.sm + insets.top,
          },
        ]}>
        <View style={styles.headerRow} onLayout={handleHeaderLayout}>
          {isSelectionMode ? (
            <LedgerSelectionToolbar
              styles={styles}
              selectionType={selectionType}
              selectedCount={selectedCount}
              allSelected={allSelected}
              syncingSelectedEntry={syncingSelectedEntry}
              onClearSelection={clearSelectionMode}
              onToggleSelectAll={handleToggleSelectAll}
              onSyncSelected={handleSyncSelected}
              onCopySelected={handleCopySelected}
              onDeleteSelected={handleDeleteSelected}
            />
          ) : (
            <LedgerContactHeader
              styles={styles}
              onBackPress={handleHeaderBackPress}
              onProfilePress={openContactProfileScreen}
              headerAvatarUri={headerAvatarUri}
              headerInitial={headerInitial}
              contactName={getContactName()}
              headerPhone={headerPhone}
            />
          )}
        </View>
      </TexturedSurface>
      <LedgerMetricsBar
        styles={styles}
        balance={balance}
        formatCurrency={formatCurrency}
        formatSignedBalance={formatSignedBalance}
      />
      
      <LedgerConversationTimeline
        listRef={listRef}
        timelineForList={timelineForList}
        styles={styles}
        listKeyboardSpacerHeight={listKeyboardSpacerHeight}
        footerSpacing={spacing.md}
        shouldShowEmptyHistory={shouldShowEmptyHistory}
        hasMoreHistory={hasMoreHistory}
        loadingOlderHistory={loadingOlderHistory}
        onLoadOlder={loadOlderHistory}
        hasNewerHistory={hasNewerHistory}
        onLoadNewer={loadNewerHistory}
        initialScrollAnchorIndex={initialSnapshot.anchorIndex}
        scrollStateRef={scrollStateRef}
        onJumpToLatest={scrollToLatest}
        showFloatingSlip={!shouldHideActionButtons}
        onFloatingSlipPress={() => {
          perfLog('actions:slip-press', {
            shouldHideActionButtons,
          });
          openCreateSlipModal();
        }}
        renderTimelineItem={renderTimelineItem}
        selectionType={selectionType}
        dragSelectControllerRef={dragSelectControllerRef}
        onDragSelectRange={selectRange}
      />

      {/* Bottom Buttons */}
      {!shouldHideActionButtons && (
        <LedgerBottomActions
          styles={styles}
          bottomPadding={spacing.md + insets.bottom}
          onPaidPress={() => {
            perfLog('actions:paid-press', {
              shouldHideActionButtons,
            });
            openTransactionEntryScreen('paid');
          }}
          onGetPress={() => {
            perfLog('actions:get-press', {
              shouldHideActionButtons,
            });
            openTransactionEntryScreen('get');
          }}
        />
      )}

      {/* Chat Input (only if app user) */}
      {isAppUser === true && (
        <ChatComposer
          styles={styles}
          insetsBottom={insets.bottom}
          chatInputRef={chatInputRef}
          draftRef={chatDraftRef}
          ownerId={currentUserId}
          receiverId={appUser?.firebaseUid || appUser?.userId}
          conversationId={conversationId}
          sendAllowed={Boolean(currentUserId && conversationId && appUser && isInstalledAppUser(appUser))}
          onSendPress={handleSendTextWithScroll}
          onSendMedia={handleSendMediaWithScroll}
          showToast={showToast}
          avoidOffset={chatInputAvoidOffset}
          onComposerLayout={handleComposerLayout}
          onSoftInputHeightChange={handleSoftInputHeightChangeWithScroll}
          onSoftInputShown={handleSoftInputShownWithScroll}
          onSoftInputHidden={handleSoftInputHidden}
          onInputTouchStart={handleInputTouchStart}
          onInputFocus={handleInputFocus}
          onInputBlur={handleInputBlur}
        />
      )}

      {/* Invite Banner (if not app user) */}
      {isAppUser === false && (
        <View style={[styles.inviteBanner, {paddingBottom: spacing.md + insets.bottom}]}>
          <Text style={styles.inviteText}>
            Invite {getContactName()} to enable chat feature.
          </Text>
          <TouchableOpacity style={styles.inviteButton} onPress={handleInviteContact}>
            <Text style={styles.inviteButtonText}>Invite</Text>
          </TouchableOpacity>
        </View>
      )}

      <DropdownPopup
        visible={headerMenuVisible}
        onClose={closeHeaderMenu}
        cardStyle={[
          styles.menuCard,
          {
            width: menuWidth,
            top: menuTop,
            left: menuLeft,
            opacity: headerMenuAnim,
            transform: [
              {
                translateY: headerMenuAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [-14, 0],
                }),
              },
            ],
          },
        ]}>
            <View style={styles.menuRow}>
              <View style={styles.menuItemLeft}>
                <Icon name="sync-outline" size={22} color={colors.text.primary} />
                <Text style={styles.menuRowLabel}>sync enteries with user</Text>
              </View>
              <ToggleSwitch
                value={syncAllEntriesEnabled}
                onValueChange={toggleSyncAllEntries}
              />
            </View>
            {isSelfContact ? (
              <>
                <View style={styles.menuDivider} />
                <View style={styles.menuRow}>
                  <View style={styles.menuItemLeft}>
                    <Icon name="repeat-outline" size={22} color={colors.text.primary} />
                    <Text style={styles.menuRowLabel}>Mirror self entries</Text>
                  </View>
                  <ToggleSwitch
                    value={selfMirrorEnabled}
                    onValueChange={toggleSelfMirror}
                  />
                </View>
              </>
            ) : null}
            <View style={styles.menuDivider} />
            <View style={styles.menuStateRow}>
              <Text style={styles.menuStateLabel}>sync mode</Text>
              <Text style={styles.menuStateValue}>
                {syncAllEntriesEnabled ? 'ON' : 'OFF'}
              </Text>
            </View>
      </DropdownPopup>

      {/* Entry Options */}
      <AppModal
        visible={optionsVisible}
        onRequestClose={closeTransactionMenu}>
        <Animated.View
          style={[styles.optionsOverlay, {opacity: optionsOverlayOpacity}]}
        >
          <TouchableOpacity
            style={styles.optionsOverlayTouchable}
            activeOpacity={1}
            onPress={closeTransactionMenu}
          />
          <Animated.View
            style={[
              styles.optionsContainer,
              {paddingBottom: Math.max(spacing.md, insets.bottom + spacing.xs)},
              {transform: [{translateY: optionsContentTranslateY}]},
            ]}>
            <View style={styles.optionsHeader}>
              <Text style={styles.optionsTitle}>
                {selectedTransaction
                  ? `Options for ${formatCurrency(
                      Math.abs(Number(selectedTransaction.amount) || 0)
                    )}`
                  : 'Options'}
              </Text>
            </View>
            <View style={styles.optionRowWithWarning}>
              <TouchableOpacity
                style={[
                  styles.optionButton,
                  styles.optionButtonTightRight,
                  !canEditTransaction(selectedTransaction) &&
                    styles.optionButtonDisabled,
                ]}
                disabled={!canEditTransaction(selectedTransaction)}
                onPress={handleEditAmount}>
                <View style={styles.optionItemRow}>
                  <Icon
                    name="create-outline"
                    size={20}
                    color={
                      canEditTransaction(selectedTransaction)
                        ? colors.text.primary
                        : colors.text.light
                    }
                  />
                  <Text
                    style={[
                      styles.optionText,
                      !canEditTransaction(selectedTransaction) &&
                        styles.optionTextDisabled,
                    ]}>
                    Edit Amount
                  </Text>
                </View>
              </TouchableOpacity>
              {!canEditTransaction(selectedTransaction) &&
                isCreatorRestrictedEdit(selectedTransaction) ? (
                  <TouchableOpacity
                    style={styles.optionWarningButton}
                    onPress={showCreatorOnlyAmountEditWarning}
                    hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
                    <Icon name="information-circle" size={18} color={colors.warning} />
                  </TouchableOpacity>
                ) : null}
            </View>
            <View style={styles.optionRowWithWarning}>
              <TouchableOpacity
                style={[
                  styles.optionButton,
                  styles.optionButtonTightRight,
                  !canEditRemarkTransaction(selectedTransaction) &&
                    styles.optionButtonDisabled,
                ]}
                disabled={!canEditRemarkTransaction(selectedTransaction)}
                onPress={handleEditRemark}>
                <View style={styles.optionItemRow}>
                  <Icon
                    name="chatbubble-ellipses-outline"
                    size={20}
                    color={
                      canEditRemarkTransaction(selectedTransaction)
                        ? colors.text.primary
                        : colors.text.light
                    }
                  />
                  <Text
                    style={[
                      styles.optionText,
                      !canEditRemarkTransaction(selectedTransaction) &&
                        styles.optionTextDisabled,
                    ]}>
                    Edit Remark
                  </Text>
                </View>
              </TouchableOpacity>
              {!canEditRemarkTransaction(selectedTransaction) &&
                isCreatorRestrictedEdit(selectedTransaction) ? (
                  <TouchableOpacity
                    style={styles.optionWarningButton}
                    onPress={showCreatorOnlyRemarkEditWarning}
                    hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
                    <Icon name="information-circle" size={18} color={colors.warning} />
                  </TouchableOpacity>
                ) : null}
            </View>
            <TouchableOpacity
              style={[
                styles.optionButton,
                styles.optionDelete,
                !canDeleteTransaction(selectedTransaction) &&
                  styles.optionButtonDisabled,
              ]}
              disabled={!canDeleteTransaction(selectedTransaction)}
              onPress={handleDeleteTransaction}>
              <View style={styles.optionItemRow}>
                <Icon
                  name="trash-outline"
                  size={20}
                  color={
                    canDeleteTransaction(selectedTransaction)
                      ? colors.error
                      : colors.text.light
                  }
                />
                <Text
                  style={[
                    styles.optionText,
                    styles.optionDeleteText,
                    !canDeleteTransaction(selectedTransaction) &&
                      styles.optionTextDisabled,
                  ]}>
                  Delete Entry
                  {Number(selectedTransaction?.is_deleted) === 1
                    ? ' (Remove from my phone)'
                    : ''}
                </Text>
              </View>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.optionButton, styles.optionButtonCancel]}
              onPress={closeTransactionMenu}>
              <View style={styles.optionItemRow}>
                <Icon name="close" size={20} color={colors.text.secondary} />
                <Text style={styles.optionTextCancel}>Cancel</Text>
              </View>
            </TouchableOpacity>
          </Animated.View>
        </Animated.View>
      </AppModal>

      <EditAmountModal
        visible={editAmountVisible}
        value={editAmount}
        onChangeText={setEditAmount}
        onSave={handleSaveEditAmount}
        onClose={() => setEditAmountVisible(false)}
        loading={loading}
      />

      <EditRemarkModalSheet
        visible={editRemarkVisible}
        onClose={() => {
          setEditRemarkVisible(false);
          setSelectedTransaction(null);
        }}
        value={editRemark}
        onChangeText={setEditRemark}
        onSave={handleSaveEditRemark}
        loading={loading}
      />

      <MediaImagePreviewModal
        visible={Boolean(previewImageUri)}
        imageUri={previewImageUri}
        title="Bill Photo"
        onClose={handleClosePreviewModal}
      />

      <ParchiiModal
        visible={parchiiModalVisible}
        contactName={getContactName()}
        initialMode={parchiiModalMode}
        initialSlip={activeSlip}
        canSyncSlip={canSyncActiveSlip}
        syncingEntry={syncingSelectedEntry}
        onClose={() => {
          setParchiiModalVisible(false);
          setActiveSlip(null);
        }}
        onConfirmParchii={handleConfirmParchii}
        onUpdateSlip={handleUpdateSlip}
        onReceiverConfirmSlip={handleReceiverConfirmSlip}
        onSyncSlip={handleSyncSlipWithUser}
      />

      {/* Transaction Modal */}
      <AppModal
        visible={transactionModalVisible}
        onRequestClose={closeTransactionModal}>
        <View style={styles.modalOverlay}>
          <TouchableOpacity
            style={styles.modalBackdrop}
            activeOpacity={1}
            onPress={closeTransactionModal}
          />
          <Animated.View
            style={[
              styles.modalContainer,
              {transform: [{translateY: modalSlideAnim}]},
            ]}>
            <View style={[styles.modalContent, {paddingBottom: Math.max(spacing.md, insets.bottom + spacing.xs)}]}>
              <View style={styles.modalHandle} />
              <Text style={styles.modalTitle}>
                {transactionType === 'paid' ? 'Paid' : 'Get'}
              </Text>
              <TextInput
                ref={amountInputRef}
                style={styles.modalAmountInput}
                value={amount}
                onChangeText={setAmount}
                keyboardType="numeric"
                editable={!loading}
                onSubmitEditing={() => noteInputRef.current?.focus()}
              />
              <Text style={styles.modalNoteLabel}>Note (Optional)</Text>
              <TextInput
                ref={noteInputRef}
                style={styles.modalNoteInput}
                value={note}
                onChangeText={setNote}
                placeholder="Add a note"
                placeholderTextColor={colors.text.light}
                multiline
                numberOfLines={3}
                editable={!loading}
              />
              <TouchableOpacity
                style={[
                  styles.modalAddButton,
                  transactionType === 'paid'
                    ? styles.modalAddButtonPaid
                    : styles.modalAddButtonGet,
                  loading && styles.buttonDisabled,
                ]}
                onPress={handleAddTransaction}
                disabled={loading}>
                {loading ? (
                  <ActivityIndicator color={colors.white} />
                ) : (
                  <Text style={styles.modalAddButtonText}>
                    {transactionType === 'paid'
                      ? 'Record Payment'
                      : 'Record Receipt'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </Animated.View>
        </View>
      </AppModal>

      </View>
    </View>
  );
};

const createStyles = (colors, isDark) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    flex: 1,
  },
  headerBlock: {
    // Non-white fallback to avoid white flash before textured header paints.
    backgroundColor: colors.headerBg,
    borderBottomWidth: 1,
    borderBottomColor: colors.headerBorder,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    elevation: 2,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 64,
    marginBottom: 0,
  },
  backButton: {
    padding: 6,
  },
  headerIdentity: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 0,
  },
  headerAvatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: 'rgba(240,253,244,0.38)',
    justifyContent: 'center',
    alignItems: 'center',
    marginLeft: spacing.xs,
    marginRight: spacing.sm,
    overflow: 'hidden',
  },
  headerAvatarImage: {
    width: '100%',
    height: '100%',
  },
  headerAvatarText: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
  },
  headerTitle: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.semibold,
    color: colors.headerText,
    textAlign: 'left',
  },
  headerSubtitle: {
    marginTop: 2,
    fontSize: fontSize.small,
    color: colors.headerSubtext,
    textAlign: 'left',
  },
  headerTitleBlock: {
    flex: 1,
    minHeight: 44,
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  backupButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: spacing.xs,
  },
  backupIconWrapper: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backupSpinner: {
    position: 'absolute',
    width: 26,
    height: 26,
  },
  menuButton: {
    width: 34,
    height: 34,
    marginLeft: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectionHeaderTitle: {
    flex: 1,
    marginLeft: spacing.sm,
    fontSize: fontSize.large,
    fontWeight: fontWeight.semibold,
    color: colors.headerText,
  },
  selectionHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  selectionHeaderActionButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metricsSection: {
    backgroundColor: colors.card,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    padding: spacing.md,
    paddingBottom: spacing.md,
  },
  contactCard: {
    backgroundColor: colors.card,
    alignItems: 'center',
    paddingVertical: spacing.xl,
    marginBottom: spacing.sm,
  },
  contactAvatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  contactAvatarText: {
    fontSize: 36,
    fontWeight: fontWeight.bold,
    color: colors.onPrimary,
  },
  contactName: {
    fontSize: fontSize.xxlarge,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
    marginBottom: spacing.xs,
  },
  contactPhone: {
    fontSize: fontSize.regular,
    color: colors.text.secondary,
  },
  metricsRow: {
    flexDirection: 'row',
  },
  metricColumn: {
    flex: 1,
    alignItems: 'center',
  },
  metricDivider: {
    width: 1,
    height: 44,
    backgroundColor: colors.border,
    marginHorizontal: spacing.sm,
  },
  metricLabelRow: {
    marginBottom: 4,
  },
  metricLabel: {
    fontSize: 13,
    color: colors.text.secondary,
    fontWeight: fontWeight.bold,
  },
  metricValue: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.bold,
  },
  metricPositive: {
    color: '#10B981',
  },
  metricNegative: {
    color: colors.error,
  },
  historySection: {
    marginTop: spacing.lg,
    marginBottom: 0,
  },
  chatList: {},
  timelineItemGrouped: {
    marginTop: 2,
  },
  timelineItemSpaced: {
    marginTop: 12,
  },
  datePill: {
    alignSelf: 'center',
    backgroundColor: colors.surfaceMuted,
    paddingVertical: 4,
    paddingHorizontal: 12,
    borderRadius: 999,
    marginBottom: spacing.sm,
  },
  datePillText: {
    fontSize: fontSize.small,
    color: colors.text.secondary,
    fontWeight: fontWeight.semibold,
  },
  chatRow: {
    width: '100%',
    alignItems: 'flex-end',
    marginBottom: 0,
  },
  chatRowDebit: {
    alignItems: 'flex-start',
  },
  chatBubble: {
    backgroundColor: colors.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 10,
    width: '72%',
  },
  chatBubbleCredit: {
    alignSelf: 'flex-end',
    backgroundColor: isDark ? '#047857' : '#059669',
    borderColor: isDark ? '#065F46' : '#047857',
  },
  chatBubbleDebit: {
    alignSelf: 'flex-start',
    backgroundColor: colors.error,
    borderColor: colors.error,
  },
  chatHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 6,
  },
  chatHeaderRight: {
    marginLeft: 'auto',
    alignItems: 'flex-end',
    flexShrink: 1,
    gap: 4,
  },
  chatAmount: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.bold,
    color: '#FFFFFF',
    flex: 1,
    minWidth: 0,
  },
  chatAmountDebit: {
    color: '#FFFFFF',
  },
  chatTime: {
    fontSize: fontSize.small,
    color: colors.text.secondary,
  },
  chatTimeSent: {
    color: 'rgba(255, 255, 255, 0.82)',
  },
  syncedTagBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: '#DCFCE7',
  },
  syncedTagText: {
    fontSize: 10,
    fontWeight: fontWeight.semibold,
    color: '#166534',
    textTransform: 'lowercase',
  },
  backdatedMetaWrap: {
    alignSelf: 'flex-end',
    alignItems: 'flex-end',
    marginTop: 2,
    marginBottom: 4,
  },
  backdatedTagBadge: {
    alignSelf: 'flex-end',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: '#FEF3C7',
  },
  backdatedTagText: {
    fontSize: 10,
    fontWeight: fontWeight.semibold,
    color: '#92400E',
    textTransform: 'lowercase',
  },
  backdatedCreatedOnText: {
    fontSize: 10,
    fontWeight: fontWeight.medium,
    color: 'rgba(255, 255, 255, 0.85)',
    textTransform: 'lowercase',
    textAlign: 'right',
  },
  chatMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-end',
    gap: 4,
  },
  chatTickIcon: {
    marginTop: 1,
  },
  chatRemark: {
    fontSize: fontSize.medium,
    color: '#FFFFFF',
    width: '100%',
    flexShrink: 1,
  },
  editHistoryText: {
    marginTop: 4,
    fontSize: fontSize.small,
    color: 'rgba(255, 255, 255, 0.82)',
    lineHeight: 16,
  },
  chatMeta: {
    alignItems: 'flex-end',
    gap: 6,
  },
  chatMetaDebit: {
    alignItems: 'flex-start',
  },
  chatBalance: {
    marginTop: 6,
    fontSize: fontSize.small,
    color: colors.text.secondary,
  },
  chatMessageText: {
    fontSize: fontSize.medium,
    color: colors.text.primary,
    marginBottom: spacing.xs,
  },
  chatMessageTextSent: {
    color: '#FFFFFF',
  },
  chatBubbleSent: {
    backgroundColor: isDark ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.bg : LEDGER_CHAT_BUBBLE_COLORS.sent.light.bg,
    alignSelf: 'flex-end',
    borderBottomRightRadius: 6,
  },
  // Sent-bubble status tones read by LedgerMessageBubble: unified Mera Software brand teal across all states.
  chatBubbleSentPending: {
    backgroundColor: isDark ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.bg : LEDGER_CHAT_BUBBLE_COLORS.sent.light.bg,
    borderColor: isDark ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.border : LEDGER_CHAT_BUBBLE_COLORS.sent.light.border,
  },
  chatBubbleSentDelivered: {
    backgroundColor: isDark ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.bg : LEDGER_CHAT_BUBBLE_COLORS.sent.light.bg,
    borderColor: isDark ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.border : LEDGER_CHAT_BUBBLE_COLORS.sent.light.border,
  },
  chatBubbleSentRead: {
    backgroundColor: isDark ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.bg : LEDGER_CHAT_BUBBLE_COLORS.sent.light.bg,
    borderColor: isDark ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.border : LEDGER_CHAT_BUBBLE_COLORS.sent.light.border,
  },
  chatBubbleReceived: {
    backgroundColor: isDark ? colors.surface : colors.card,
    alignSelf: 'flex-start',
    borderBottomLeftRadius: 6,
  },
  messageSelectableRow: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  messageSelectableRowSent: {
    justifyContent: 'flex-end',
  },
  messageSelectableRowReceived: {
    justifyContent: 'flex-start',
  },
  messageSelectionDot: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  messageSelectionDotSelected: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  chatBubbleSelected: {
    borderColor: colors.primary,
    backgroundColor: isDark ? hexToRgba(colors.primary, 0.34) : '#E6F0FF',
  },
  txnBubbleSelected: {
    borderWidth: 2.5,
    borderColor: colors.primary,
  },
  txnReceiptWrap: {
    marginTop: spacing.xs,
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  txnReceiptImage: {
    width: '100%',
    height: 132,
    backgroundColor: colors.surfaceMuted,
  },
  txnReceiptMissing: {
    marginTop: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.surfaceMuted,
  },
  txnReceiptMissingText: {
    fontSize: fontSize.xs,
    color: colors.text.secondary,
  },
  txnParchiiBox: {
    marginTop: 4,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.22)',
    gap: 2,
  },
  txnParchiiTitle: {
    fontSize: fontSize.small + 1,
    fontWeight: fontWeight.semibold,
    color: '#FFFFFF',
    marginBottom: 2,
  },
  txnParchiiRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  txnParchiiItem: {
    flex: 1,
    fontSize: fontSize.medium,
    color: 'rgba(255,255,255,0.95)',
  },
  txnParchiiPrice: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.semibold,
    color: '#FFFFFF',
  },
  txnParchiiMore: {
    fontSize: 11,
    fontWeight: fontWeight.medium,
    color: 'rgba(255,255,255,0.85)',
    marginTop: 2,
  },
  txnSlipHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
  },
  txnSlipHintText: {
    fontSize: 11,
    fontWeight: fontWeight.semibold,
    color: 'rgba(255,255,255,0.88)',
  },
  chatInputContainer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.card,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  chatInput: {
    flex: 1,
    backgroundColor: colors.input,
    borderRadius: 22,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: fontSize.medium,
    maxHeight: 100,
    color: colors.text.primary,
  },
  sendButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.panelMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inviteBanner: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    backgroundColor: isDark ? colors.surfaceMuted : '#FFF3CD',
    borderTopWidth: 1,
    borderTopColor: isDark ? colors.border : '#FFE69C',
  },
  inviteText: {
    fontSize: fontSize.small,
    color: isDark ? colors.warning : '#856404',
    flex: 1,
  },
  inviteButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    backgroundColor: isDark ? colors.warning : '#FFC107',
    borderRadius: 8,
  },
  inviteButtonText: {
    fontSize: fontSize.small,
    fontWeight: fontWeight.semibold,
    color: isDark ? colors.black : '#856404',
  },
  emptyHistory: {
    backgroundColor: colors.card,
    borderRadius: 12,
    padding: 40,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: fontSize.medium,
    color: colors.text.secondary,
    marginTop: 12,
  },
  bottomButtons: {
    flexDirection: 'row',
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    gap: spacing.md,
    backgroundColor: colors.card,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  actionButton: {
    flex: 1,
    zIndex: 999,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: colors.overlay,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  optionsOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  optionsOverlayTouchable: {
    flex: 1,
  },
  optionsContainer: {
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
  optionsHeader: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  optionsTitle: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
    textAlign: 'center',
  },
  optionButton: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  optionButtonTightRight: {
    paddingRight: spacing.sm,
  },
  optionRowWithWarning: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
  },
  optionWarningButton: {
    width: 26,
    height: 26,
    marginLeft: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  menuModalRoot: {
    flex: 1,
  },
  menuBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.2)',
  },
  menuCard: {
    position: 'absolute',
    backgroundColor: colors.modal,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    shadowColor: colors.black,
    shadowOffset: {width: 0, height: 6},
    shadowOpacity: 0.2,
    shadowRadius: 10,
    elevation: 8,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
  },
  menuItemLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    paddingRight: spacing.sm,
  },
  menuRowLabel: {
    fontSize: 15,
    color: colors.text.primary,
    fontWeight: fontWeight.medium,
    marginRight: spacing.sm,
    marginLeft: 10,
  },
  menuDivider: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 8,
  },
  menuStateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  menuStateLabel: {
    fontSize: fontSize.small,
    color: colors.text.secondary,
  },
  menuStateValue: {
    fontSize: fontSize.small,
    color: colors.text.primary,
    fontWeight: fontWeight.semibold,
  },
  optionText: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.medium,
    color: colors.text.primary,
  },
  optionTextDisabled: {
    color: colors.text.light,
  },
  optionDelete: {
    backgroundColor: 'transparent',
  },
  optionDeleteText: {
    color: colors.error,
  },
  optionButtonDisabled: {
    opacity: 0.6,
  },
  optionButtonCancel: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    marginTop: spacing.sm,
  },
  optionTextCancel: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.medium,
    color: colors.text.secondary,
  },
  modalContainer: {
    backgroundColor: colors.modal,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: spacing.md,
    paddingBottom: spacing.lg,
    elevation: 5,
    shadowColor: colors.black,
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.25,
    shadowRadius: 8,
  },
  modalContent: {
    position: 'relative',
    zIndex: 2,
  },
  transferDismissOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 1,
  },
  modalHandle: {
    alignSelf: 'center',
    width: 44,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    marginBottom: spacing.sm,
  },
  modalTitle: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
    marginBottom: spacing.sm,
  },
  modalAmountInput: {
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 14,
    fontSize: 22,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
    marginBottom: spacing.md,
  },
  modeToggle: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceMuted,
    borderRadius: 999,
    padding: 4,
    marginBottom: spacing.sm,
    gap: 8,
  },
  modeOption: {
    flex: 1,
  },
  modeButton: {
    paddingVertical: 12,
    alignItems: 'center',
    borderRadius: 999,
  },
  modeButtonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  modeButtonActive: {
    backgroundColor: colors.surface,
    shadowColor: colors.black,
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.1,
    shadowRadius: 3,
    elevation: 2,
  },
  modeButtonText: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.semibold,
    color: colors.text.secondary,
  },
  modeButtonTextActive: {
    color: colors.text.primary,
  },
  setDefaultButton: {
    alignItems: 'center',
    paddingTop: 6,
  },
  setDefaultText: {
    fontSize: fontSize.small,
    fontWeight: fontWeight.semibold,
    color: '#10B981',
  },
  defaultBadge: {
    marginLeft: 6,
    backgroundColor: '#DCFCE7',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  defaultBadgeText: {
    fontSize: 10,
    fontWeight: fontWeight.semibold,
    color: '#166534',
  },
  amountFieldWrapper: {
    position: 'relative',
    zIndex: 5,
    marginBottom: spacing.md,
    overflow: 'visible',
  },
  amountFieldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.input,
    paddingLeft: 14,
  },
  amountInputBare: {
    flex: 75,
    fontSize: 22,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
    paddingVertical: 14,
    paddingRight: 8,
  },
  amountFieldDivider: {
    width: 1,
    height: 32,
    backgroundColor: colors.border,
  },
  amountAccountButton: {
    flex: 25,
    paddingVertical: 12,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  amountAccountText: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
  },
  floatingAccountList: {
    position: 'absolute',
    right: 0,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    backgroundColor: colors.modal,
    zIndex: 10,
    elevation: 8,
    overflow: 'hidden',
  },
  floatingAccountScroll: {
    maxHeight: 180,
  },
  floatingAccountItem: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  floatingAccountItemSelected: {
    backgroundColor: colors.surfaceMuted,
  },
  floatingAccountText: {
    fontSize: 13,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
  },
  floatingAccountTextSelected: {
    fontWeight: fontWeight.bold,
  },
  modalNoteLabel: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
    marginBottom: spacing.xs,
  },
  modalNoteInput: {
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
    fontSize: fontSize.medium,
    color: colors.text.primary,
    marginBottom: spacing.md,
    textAlignVertical: 'top',
  },
  modalAddButton: {
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  modalAddButtonPaid: {
    backgroundColor: colors.error,
  },
  modalAddButtonGet: {
    backgroundColor: colors.success,
  },
  modalAddButtonText: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.bold,
    color: colors.white,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  promptOverlay: {
    flex: 1,
    backgroundColor: colors.overlay,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
  },
  promptBackdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  promptCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: colors.modal,
    borderRadius: 12,
    padding: spacing.md,
    position: 'relative',
  },
  promptCloseButton: {
    position: 'absolute',
    right: 8,
    top: 8,
    padding: 6,
  },
  promptTitle: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
    marginBottom: spacing.xs,
  },
  promptMessage: {
    fontSize: fontSize.medium,
    color: colors.text.secondary,
    marginBottom: spacing.md,
  },
  promptAccountName: {
    fontWeight: fontWeight.semibold,
  },
  promptAmount: {
    fontWeight: fontWeight.bold,
    color: colors.text.primary,
  },
  promptRemember: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: spacing.md,
  },
  promptCheckbox: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  promptCheckboxChecked: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  promptRememberText: {
    fontSize: fontSize.medium,
    color: colors.text.primary,
    flex: 1,
  },
  promptActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  promptButton: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 8,
  },
  promptButtonSecondary: {
    backgroundColor: colors.surfaceMuted,
  },
  promptButtonPrimary: {
    backgroundColor: colors.primary,
  },
  promptButtonTextSecondary: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
  },
  promptButtonTextPrimary: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.semibold,
    color: colors.onPrimary,
  },
});

export default LedgerContactDetailScreen;

