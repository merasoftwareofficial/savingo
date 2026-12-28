import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AppState,
  BackHandler,
  DeviceEventEmitter,
  Dimensions,
  InteractionManager,
  Share,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Reanimated from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getAuth} from '@react-native-firebase/auth';
import {AvoidSoftInput} from 'react-native-avoid-softinput';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import ChatComposer from '../components/ledger/ChatComposer';
import LedgerBottomActions from '../components/ledger/LedgerBottomActions';
import LedgerContactHeader from '../components/ledger/LedgerContactHeader';
import LedgerConversationTimeline from '../components/ledger/LedgerConversationTimeline';
import LedgerEntryOptionsModal from '../components/ledger/LedgerEntryOptionsModal';
import LedgerMetricsBar from '../components/ledger/LedgerMetricsBar';
import LedgerSelectionToolbar from '../components/ledger/LedgerSelectionToolbar';
import MediaImagePreviewModal from '../components/ledger/MediaImagePreviewModal';
import MessageActionModal from '../components/ledger/MessageActionModal';
import MessageDetailsModal from '../components/ledger/MessageDetailsModal';
import ParchiiModal from '../components/ledger/ParchiiModal';
import SelectionOverflowMenu from '../components/ledger/SelectionOverflowMenu';
import EditRemarkModalSheet from '../components/EditRemarkModalSheet';
import TexturedSurface from '../components/TexturedSurface';
import EditAmountModal from '../components/ui/editamount';
import {useDeletedUi} from '../components/ui/deleteui';

import {useAppAlert} from '../context/AppAlertContext';
import {chatStore, useConversationVersion} from '../context/ChatStore';
import {useTheme} from '../context/ThemeContext';

import useChatComposerLayout from '../hooks/useChatComposerLayout';
import {useCurrencySymbol} from '../hooks/useCurrencySymbol';
import useDraftLedgerContact from '../hooks/useDraftLedgerContact';
import useLedgerChatController from '../hooks/useLedgerChatController';
import useLedgerConversationFocus from '../hooks/useLedgerConversationFocus';
import useLedgerSelectionMode from '../hooks/useLedgerSelectionMode';
import useLedgerTransactionsController, {
  canDeleteLedgerTransaction,
} from '../hooks/useLedgerTransactionsController';
import {useToast} from '../hooks/useToast';

import {
  isUserBlocked,
  subscribeBlockChanges,
  unblockContactUser,
} from '../services/blockedUserService';
import {
  deleteMessagesHard,
  getCachedUser,
  getLatestConversationMessage,
  getMessageById,
  markMessagePlayCompleted,
  markMessagePlayed,
  updateConversation,
  updateMessage,
} from '../services/chatDatabase';
import {
  loadChatHistoryPage,
  loadChatHistoryWindow,
  loadNewerChatHistoryPage,
} from '../services/chatHistoryPage';
import {
  handleConversationSeen,
  resolveDirectBackBehavior,
} from '../services/chatSystem';
import {
  appendChatHistoryPage,
  reconcileChatTimeline,
  upsertChatTimelineMessage,
} from '../services/chatTimelineUpdates';
import {ensureLedgerDetailDatabasesReady} from '../services/dbLifecycleManager';
import {
  derivePeerUserId,
  isInstalledAppUser,
} from '../services/ledgerChatIdentityService';
import {computeContactBalanceSnapshot} from '../services/ledgerCommandService';
import {
  deleteTransaction,
  findLedgerTransactionIdBySlip,
  getTransactionById as getLedgerTransactionById,
  getTransactionByOriginKey as getLedgerTransactionByOriginKey,
  hardDeleteTransaction,
} from '../services/ledgerDatabase';
import {
  clearContactScrollAnchor,
  CONTACT_CACHE_TTL_MS,
  isDeviceContactsPhoneCacheReady,
  readContactBaseCache,
  readContactIdentityCache,
  readContactScrollAnchor,
  resolveHeaderPhoneSync,
  warmDeviceContactsPhoneCache,
  writeContactBaseCache,
  writeContactIdentityCache,
  writeContactScrollAnchor,
} from '../services/ledgerDetailCache';
import {toAbsoluteMediaPath} from '../services/mediaStorageService';
import {
  recoverDeliveryInbox,
  sendDeliveryReceipt,
  sendMessageEdit,
  subscribeToIncomingMessages,
  syncPendingMessagesForConversation,
} from '../services/messagingService';
import {
  stopVoicePlayback,
  subscribeVoicePlaybackComplete,
  toggleVoicePlayback,
} from '../services/voicePlayerManager';

import {
  buildPreparedTimelineList,
  formatIndianNumber,
  formatTimelineDate,
  formatTimelineTime,
} from '../utils/ledgerTimelineFormatters';
import {parseParchiiPayload} from '../utils/parchiiPayload';
import {spacing} from '../utils/theme';

import createLedgerContactDetailStyles from './ledgerDetail/ledgerContactDetailStyles';

const INVITE_MESSAGE = `Hey! I've been using Savingo to track expenses, manage credit records and chat for acknowledgements — all in one app. You should try it too!

Download: https://play.google.com/store/apps/details?id=com.jasmeet.accountapp`;

const LEDGER_CHAT_CACHE_PREFIX = 'ledgerChatCache:';
const LEDGER_SYNC_ALL_ENTRIES_PREFIX = 'ledgerSyncAllEntries:';
const PENDING_SYNC_RECENT_WINDOW_MS = 2 * 60 * 1000;
const PENDING_SYNC_MAX_BATCH = 20;
const INBOX_RECOVERY_MIN_GAP_MS = 3000;

const perfLog = () => {};
const blinkLog = () => {};

const normalizePhoneForMatch = phone => {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length > 10) {
    return digits.slice(-10);
  }
  return digits.length >= 8 ? digits : '';
};

const buildInitialDetailSnapshot = (contactObj, routeInitialConversationId) => {
  const recordId = String(contactObj?.recordID || '').trim();
  const emptyBalance = {netBalance: 0, totalPaid: 0, totalGet: 0, transactionCount: 0};
  const selfUid = String(getAuth().currentUser?.uid || '').trim() || null;
  const peerUid = String(derivePeerUserId(contactObj) || '').trim();
  const cachedIdentity = recordId ? readContactIdentityCache(recordId) : null;
  const installStateRaw = String(
    cachedIdentity?.appInstallState || contactObj?.appInstallState || '',
  )
    .trim()
    .toLowerCase();
  let initialIsAppUser =
    installStateRaw === 'installed' ? true : installStateRaw === 'uninstalled' ? false : null;
  const preferredConv = String(routeInitialConversationId || '').trim();
  const cachedConv = String(cachedIdentity?.conversationId || '').trim();
  const deterministicConv =
    selfUid && peerUid && selfUid !== peerUid
      ? [selfUid, peerUid].sort().join('_')
      : '';
  const initialConversationId = preferredConv || cachedConv || deterministicConv || null;
  const initialHeaderPhone = resolveHeaderPhoneSync(contactObj);

  let initialAppUser = null;
  let initialBalance = emptyBalance;
  let initialBalanceAfterById = {};
  let initialTimeline = [];
  let initialHasMore = false;
  let initialCursor = null;
  let initialHasNewer = false;
  let initialNewerCursor = null;
  let initialAnchorIndex = 0;
  let initialAnchorId = null;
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
      if (cachedBase?.balance && cachedBase?.balanceAfterById) {
        initialBalance = cachedBase.balance;
        initialBalanceAfterById = cachedBase.balanceAfterById;
      } else {
        const computed = computeContactBalanceSnapshot(recordId);
        initialBalance = computed.balance;
        initialBalanceAfterById = computed.balanceAfterById;
      }
      const savedAnchor = readContactScrollAnchor(recordId);
      const savedAnchorConv = String(savedAnchor?.conversationId || '').trim() || null;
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
        initialAnchorId = String(savedAnchor.anchorId);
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
    balance: initialBalance,
    balanceAfterById: initialBalanceAfterById,
    timeline: initialTimeline,
    hasMore: initialHasMore,
    cursor: initialCursor,
    hasNewer: initialHasNewer,
    newerCursor: initialNewerCursor,
    anchorIndex: initialAnchorIndex,
    anchorId: initialAnchorId,
    hasLoaded: initialHasLoaded,
    loadedConversationId: initialHasLoaded ? initialConversationId : null,
    headerPhone: initialHeaderPhone,
    timelineKey: recordId ? `${recordId}:${String(initialConversationId || 'null')}` : '',
    conversationVersion: initialConversationId
      ? chatStore.getState().conversationVersion?.[initialConversationId] || 0
      : 0,
  };
};

const isEmailLike = s => Boolean(s) && String(s).includes('@');
const isUsernameLike = s =>
  Boolean(s) &&
  !String(s).includes(' ') &&
  String(s) === String(s).toLowerCase() &&
  String(s).length > 5;

const LedgerContactDetailScreen = ({route, navigation}) => {
  const {colors, isDark} = useTheme();
  const {deletedUiStyles, renderDeletedBadge, renderDeletedNote} = useDeletedUi();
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
  const styles = useMemo(() => createLedgerContactDetailStyles(colors, isDark), [colors, isDark]);

  const {
    contact: routeContact,
    ledgerContact,
    perfTraceId,
    openMode,
    returnTo,
    fallbackRoute,
    isDraftContact,
  } = route.params || {};
  const initialRouteContact = routeContact || ledgerContact || null;
  const [contact, setContact] = useState(initialRouteContact);

  useEffect(() => {
    const nextRouteContact = routeContact || ledgerContact || null;
    if (nextRouteContact?.recordID && nextRouteContact.recordID !== contact?.recordID) {
      setContact(nextRouteContact);
    }
  }, [routeContact, ledgerContact, contact?.recordID]);

  const contactRecordId = String(contact?.recordID || '').trim();
  const {emitContactUpdate, persistDraftContactOnce} = useDraftLedgerContact({
    contact,
    isDraftContact,
  });
  const {showToast} = useToast();
  const currencySymbol = useCurrencySymbol();
  const insets = useSafeAreaInsets();
  const {height: screenHeight} = Dimensions.get('window');

  const initialSnapshotRef = useRef(null);
  if (!initialSnapshotRef.current) {
    initialSnapshotRef.current = buildInitialDetailSnapshot(
      contact,
      route?.params?.initialConversationId,
    );
  }
  const initialSnapshot = initialSnapshotRef.current;

  const [balance, setBalance] = useState(initialSnapshot.balance);
  const [balanceAfterById, setBalanceAfterById] = useState(initialSnapshot.balanceAfterById);
  const [parchiiModalVisible, setParchiiModalVisible] = useState(false);
  const [hasOpenedParchii, setHasOpenedParchii] = useState(false);
  const [parchiiModalMode, setParchiiModalMode] = useState('create');
  const [activeSlip, setActiveSlip] = useState(null);
  const [loading, setLoading] = useState(false);
  const [optionsVisible, setOptionsVisible] = useState(false);
  const [selectedTransaction, setSelectedTransaction] = useState(null);
  const [editAmountVisible, setEditAmountVisible] = useState(false);
  const [editRemarkVisible, setEditRemarkVisible] = useState(false);
  const [editAmount, setEditAmount] = useState('');
  const [editRemark, setEditRemark] = useState('');
  const [syncingSelectedEntry, setSyncingSelectedEntry] = useState(false);
  const [syncAllEntriesEnabled, setSyncAllEntriesEnabled] = useState(true);
  const [selfMirrorEnabled, setSelfMirrorEnabled] = useState(false);
  const [isContactBlocked, setIsContactBlocked] = useState(false);
  const [replyTarget, setReplyTarget] = useState(null);
  const replyTargetRef = useRef(null);
  replyTargetRef.current = replyTarget;
  const [highlightedMessageId, setHighlightedMessageId] = useState('');
  const highlightTimerRef = useRef(null);
  const [selectedChatMessage, setSelectedChatMessage] = useState(null);
  const [messageDetailsTarget, setMessageDetailsTarget] = useState(null);
  const [editingChatMessage, setEditingChatMessage] = useState(null);
  const [editChatMessageText, setEditChatMessageText] = useState('');
  const [selectionOverflowVisible, setSelectionOverflowVisible] = useState(false);
  const [previewImageUri, setPreviewImageUri] = useState('');
  const [failedTxnImageIds, setFailedTxnImageIds] = useState({});

  const [appUser, setAppUser] = useState(initialSnapshot.appUser);
  const [conversationId, setConversationId] = useState(initialSnapshot.conversationId);
  const [isAppUser, setIsAppUser] = useState(initialSnapshot.isAppUser);
  const [currentUserId, setCurrentUserId] = useState(initialSnapshot.currentUserId);
  const [headerPhone, setHeaderPhone] = useState(initialSnapshot.headerPhone);
  const conversationVersion = useConversationVersion(conversationId);

  const [unifiedTimeline, setUnifiedTimeline] = useState(initialSnapshot.timeline);
  const [hasMoreHistory, setHasMoreHistory] = useState(initialSnapshot.hasMore);
  const [hasNewerHistory, setHasNewerHistory] = useState(Boolean(initialSnapshot.hasNewer));
  const [loadingOlderHistory, setLoadingOlderHistory] = useState(false);
  const [, setLoadingChat] = useState(false);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [hasLoadedTimeline, setHasLoadedTimeline] = useState(initialSnapshot.hasLoaded);
  const [loadedTimelineConversationId, setLoadedTimelineConversationId] = useState(
    initialSnapshot.loadedConversationId,
  );

  const hasLoadedTimelineRef = useRef(initialSnapshot.hasLoaded);
  const loadedTimelineConversationIdRef = useRef(initialSnapshot.loadedConversationId);
  const hydratedContactRecordIdRef = useRef(
    initialSnapshot.hasLoaded ? initialSnapshot.contactRecordId : '',
  );
  const didInitialNavigationFocusRef = useRef(false);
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
  const scrollStateRef = useRef({offset: 0, distanceFromBottom: 0, anchor: null});
  const timelineRowsRef = useRef(unifiedTimeline);
  timelineRowsRef.current = unifiedTimeline;

  const listRef = useRef(null);
  const chatInputRef = useRef(null);
  const lastTimelineKeyRef = useRef(initialSnapshot.hasLoaded ? initialSnapshot.timelineKey : '');
  const lastTimelineAtRef = useRef(initialSnapshot.hasLoaded ? Date.now() : 0);
  const inputTapAtRef = useRef(0);
  const actionButtonsChangedAtRef = useRef(0);
  const processedAmountEntryResultRef = useRef('');
  const isScreenFocusedRef = useRef(true);
  const lastPendingSyncAtRef = useRef(0);
  const lastInboxRecoveryAtRef = useRef(0);
  const dataLoadInFlightRef = useRef(false);
  const lastDataLoadAtRef = useRef(0);
  const lastConversationVersionLoadedRef = useRef(initialSnapshot.conversationVersion);

  const loadUnifiedTimelineRef = useRef(null);
  const loadDataRef = useRef(null);
  const hydratePersistedConversationTimelineRef = useRef(null);

  const clearReplyTarget = useCallback(() => {
    replyTargetRef.current = null;
    setReplyTarget(null);
    if (highlightTimerRef.current) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlightedMessageId('');
  }, []);

  useEffect(
    () => () => {
      if (highlightTimerRef.current) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      stopVoicePlayback();
    },
    [],
  );

  useEffect(() => {
    AvoidSoftInput.setEnabled(false);
    AvoidSoftInput.setShouldMimicIOSBehavior(false);
    return () => {
      AvoidSoftInput.setEnabled(false);
    };
  }, []);

  const resolvedBlockTargetUid = String(
    appUser?.firebaseUid || appUser?.userId || contact?.userId || '',
  ).trim();

  useEffect(() => {
    if (!resolvedBlockTargetUid) {
      setIsContactBlocked(false);
      return undefined;
    }
    const syncBlockedUi = () => {
      const blocked = isUserBlocked(resolvedBlockTargetUid);
      setIsContactBlocked(blocked);
      if (blocked) {
        replyTargetRef.current = null;
        setReplyTarget(null);
        setEditingChatMessage(null);
        setEditChatMessageText('');
      }
    };
    syncBlockedUi();
    return subscribeBlockChanges(syncBlockedUi);
  }, [resolvedBlockTargetUid]);

  const formatCurrency = useCallback(
    amount => `${currencySymbol} ${formatIndianNumber(amount)}`,
    [currencySymbol],
  );

  const formatSignedBalance = useCallback(
    amount => (Number(amount) < 0 ? `- ${formatCurrency(amount)}` : formatCurrency(amount)),
    [formatCurrency],
  );

  const getMessageId = useCallback(message => {
    const resolvedId = message?.message_id || message?.id;
    return String(resolvedId || '').trim();
  }, []);

  const getContactName = useCallback(() => {
    if (contact?.savedName) {
      return contact.savedName;
    }
    const fullName = [contact?.givenName, contact?.familyName]
      .filter(Boolean)
      .join(' ')
      .trim();
    return fullName || contact?.displayName || 'Unknown Contact';
  }, [contact?.displayName, contact?.familyName, contact?.givenName, contact?.savedName]);

  const contactNameValue = getContactName();
  const contactFirstNameValue = useMemo(() => {
    const fullName = String(contactNameValue || '').trim();
    if (!fullName) {
      return 'Contact';
    }
    return fullName.split(/\s+/)[0] || fullName;
  }, [contactNameValue]);

  const getContactFirstName = useCallback(() => contactFirstNameValue, [contactFirstNameValue]);

  const getContactPhone = useCallback(() => {
    const phone = contact?.phoneNumbers?.find(item => String(item.number || '').trim())?.number;
    return phone || 'No phone number';
  }, [contact?.phoneNumbers]);

  const normalizePhoneNumber = useCallback(phone => normalizePhoneForMatch(phone), []);

  const isSelfContact = Boolean(
    currentUserId && derivePeerUserId(appUser || contact) === currentUserId,
  );

  const applyTimelineState = useCallback((timeline, hasLoaded = true, loadedConvId = null) => {
    const normalizedLoadedConvId = hasLoaded ? String(loadedConvId || '').trim() || null : null;
    const nextRows = Array.isArray(timeline) ? timeline : [];
    setUnifiedTimeline(prev => reconcileChatTimeline(prev, nextRows));
    hasLoadedTimelineRef.current = Boolean(hasLoaded);
    loadedTimelineConversationIdRef.current = normalizedLoadedConvId;
    setHasLoadedTimeline(Boolean(hasLoaded));
    setLoadedTimelineConversationId(normalizedLoadedConvId);
    setTimelineLoading(false);
  }, []);

  useEffect(
    () =>
      subscribeToIncomingMessages(event => {
        if (!event?.messageId || !conversationId) return;
        const message = getMessageById(event.messageId);
        if (!message || message.conversation_id !== conversationId) return;
        setUnifiedTimeline(prev =>
          upsertChatTimelineMessage(prev, message, {
            insertMissing: event.type === 'chat_message',
          }),
        );
        lastConversationVersionLoadedRef.current =
          chatStore.getState().conversationVersion?.[conversationId] || 0;
      }),
    [conversationId],
  );

  const {
    chatInputAvoidOffset,
    isKeyboardOpen,
    shouldHideActionButtons,
    animatedKeyboardSpacerStyle,
    handleInputBlur,
    handleInputFocus,
    handleInputTouchStart,
    handleSoftInputProgress,
    handleSoftInputHeightChange,
    handleSoftInputHidden,
    handleSoftInputShown,
    handleWindowFocusGain,
    focusComposer,
    resetKeyboardLayout,
  } = useChatComposerLayout({
    isAppUser,
    insetsBottom: insets.bottom,
    screenHeight,
    chatInputRef,
    inputTapAtRef,
    actionButtonsChangedAtRef,
    perfLog,
  });

  const scrollToLatest = useCallback(
    (reason = 'manual') => {
      const isSmooth = reason === 'jump-button';
      requestAnimationFrame(() => {
        if (historyPageRef.current?.hasNewer) {
          clearContactScrollAnchor(contactRecordId);
          const maybePromise = loadUnifiedTimelineRef.current?.(conversationId || null, {
            force: true,
            forceLatest: true,
          });
          Promise.resolve(maybePromise).then(() => {
            requestAnimationFrame(() => {
              if ((timelineForListRef.current || []).length > 0) {
                listRef.current?.scrollToOffset?.({offset: 0, animated: isSmooth});
              }
            });
          });
        } else if ((timelineForListRef.current || []).length > 0) {
          listRef.current?.scrollToOffset?.({offset: 0, animated: isSmooth});
        }
      });
    },
    [contactRecordId, conversationId],
  );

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
        routes: [{name: backBehavior.target.name, params: backBehavior.target.params || {}}],
      });
      return true;
    }
    return false;
  }, [fallbackRoute, navigation, openMode, returnTo]);

  const markActiveConversationRead = useCallback(async () => {
    if (
      !conversationId ||
      isAppUser !== true ||
      !isScreenFocusedRef.current ||
      AppState.currentState !== 'active'
    ) {
      return;
    }
    try {
      const selfUserId =
        String(currentUserId || getAuth().currentUser?.uid || '').trim() ||
        String((await AsyncStorage.getItem('firebaseUid')) || '').trim();
      if (!selfUserId || !isScreenFocusedRef.current || AppState.currentState !== 'active') {
        return;
      }
      await handleConversationSeen({
        conversationId,
        selfUserId,
        sendReadReceipt: sendDeliveryReceipt,
        receiptLimit: 100,
      });
    } catch (error) {
      console.error('Failed to mark active conversation as read:', error);
    }
  }, [conversationId, currentUserId, isAppUser]);

  const runPendingSync = useCallback(
    async (reason = 'manual') => {
      try {
        if (!conversationId || isAppUser !== true) {
          return;
        }
        const now = Date.now();
        if (now - lastPendingSyncAtRef.current < 3000) {
          return;
        }
        lastPendingSyncAtRef.current = now;

        const latestTimelineTimestamp = (timelineRowsRef.current || []).reduce((maxTs, item) => {
          if (item?.type !== 'message') return maxTs;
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

        if ((result?.synced || 0) > 0 && isScreenFocusedRef.current) {
          await markActiveConversationRead(`${reason}-after-sync`);
        }
      } catch (error) {
        console.error('Pending sync failed:', error);
      }
    },
    [conversationId, isAppUser, markActiveConversationRead],
  );

  const runUnifiedConversationSync = useCallback(
    async (reason = 'screen-focus') => {
      if (
        !conversationId ||
        isAppUser !== true ||
        !isScreenFocusedRef.current ||
        AppState.currentState !== 'active'
      ) {
        return;
      }
      await markActiveConversationRead();
      const now = Date.now();
      if (now - lastInboxRecoveryAtRef.current >= INBOX_RECOVERY_MIN_GAP_MS) {
        lastInboxRecoveryAtRef.current = now;
        recoverDeliveryInbox().catch(error => {
          console.warn('Active chat inbox sync failed:', error?.message || error);
        });
      }
      await runPendingSync(reason);
    },
    [conversationId, isAppUser, markActiveConversationRead, runPendingSync],
  );

  useLedgerConversationFocus({
    conversationId,
    contactRecordId,
    isScreenFocusedRef,
    onScreenFocusSync: runUnifiedConversationSync,
  });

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
  }, [runPendingSync]);

  useEffect(() => {
    if (!contact?.recordID) {
      setSyncAllEntriesEnabled(true);
      setSelfMirrorEnabled(false);
      return;
    }
    let active = true;
    const syncKey = `${LEDGER_SYNC_ALL_ENTRIES_PREFIX}${contact.recordID}`;
    const mirrorKey = `ledgerSelfMirrorMode:${contact.recordID}`;
    AsyncStorage.multiGet([syncKey, mirrorKey])
      .then(entries => {
        if (!active) return;
        const syncStored = entries?.[0]?.[1];
        const mirrorStored = entries?.[1]?.[1];
        setSyncAllEntriesEnabled(syncStored === null ? true : syncStored !== '0');
        setSelfMirrorEnabled(mirrorStored === '1');
      })
      .catch(() => {
        if (!active) return;
        setSyncAllEntriesEnabled(true);
        setSelfMirrorEnabled(false);
      });
    return () => {
      active = false;
    };
  }, [contact?.recordID]);

  const loadUnifiedTimeline = useCallback(
    async (convId = null, {force = false, forceLatest = false} = {}) => {
      if (!contactRecordId) {
        return;
      }
      const activeVersion = convId
        ? chatStore.getState().conversationVersion?.[convId] || 0
        : 0;
      const timelineKey = `${contactRecordId}:${String(convId || 'null')}`;
      const now = Date.now();
      if (
        !forceLatest &&
        historyPageRef.current?.key === timelineKey &&
        historyPageRef.current?.hasNewer
      ) {
        lastConversationVersionLoadedRef.current = activeVersion;
        return;
      }
      if (
        !force &&
        lastTimelineKeyRef.current === timelineKey &&
        activeVersion === lastConversationVersionLoadedRef.current &&
        now - lastTimelineAtRef.current < 220
      ) {
        return;
      }
      lastTimelineKeyRef.current = timelineKey;
      lastTimelineAtRef.current = now;
      const previousPage = historyPageRef.current;
      const ticket = {key: timelineKey, epoch: (previousPage?.epoch || 0) + 1, loading: false};
      const pageSize =
        previousPage?.key === timelineKey
          ? Math.max(50, timelineRowsRef.current.filter(item => !item.data?.local_only).length)
          : 50;
      historyPageRef.current = ticket;
      setLoadingOlderHistory(false);

      if (!hasLoadedTimelineRef.current) {
        setTimelineLoading(true);
      }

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
        applyTimelineState(page.items, true, convId || null);
        lastConversationVersionLoadedRef.current = activeVersion;
      } catch (error) {
        console.error('Failed to load unified timeline:', error);
        showToast('Could not load history. Your current messages are kept.', 'error');
      } finally {
        setTimelineLoading(false);
      }
    },
    [applyTimelineState, contactRecordId, showToast],
  );
  loadUnifiedTimelineRef.current = loadUnifiedTimeline;

  const queueLedgerStateRefresh = useCallback(() => {
    const nextConversationId = String(conversationId || '').trim() || null;
    InteractionManager.runAfterInteractions(() => {
      loadDataRef.current?.().catch(error => {
        console.error('Failed to refresh ledger base after submit:', error);
      });
      loadUnifiedTimelineRef.current?.(nextConversationId, {force: true}).catch(error => {
        console.error('Failed to refresh ledger timeline after submit:', error);
      });
    });
  }, [conversationId]);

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
        setContact(upgradedContact);
      }
    },
    replyTargetRef,
    onClearReplyTarget: clearReplyTarget,
  });

  const {
    loadLedgerBaseData,
    submitTransaction,
    isOwnLedgerTransaction,
    canEditTransaction,
    canEditRemarkTransaction,
    isCreatorRestrictedEdit,
    syncTransactionMutationEvent,
    syncSelectedTransactions,
    handleSyncSlipWithUser,
    saveEditedTransactionAmount,
    saveEditedTransactionRemark,
    promptDeleteTransaction,
    handleConfirmParchii,
    handleUpdateSlip,
    handleReceiverConfirmSlip,
  } = useLedgerTransactionsController({
    contact,
    contactRecordId,
    currentUserId,
    appUser,
    isAppUser,
    conversationId,
    currencySymbol,
    syncAllEntriesEnabled,
    isSelfContact,
    selfMirrorEnabled,
    isContactBlocked,
    resolvePeerUserIdForSync: chatResolvePeerUserIdForSync,
    writeContactBaseCache,
    setBalance,
    setBalanceAfterById,
    setUnifiedTimeline,
    setLoading,
    setSyncingSelectedEntry,
    loadUnifiedTimeline,
    queueLedgerStateRefresh,
    scrollToLatest,
    chatHandleSendParchiiMessage,
    showToast,
    themedAlert,
    persistDraftContactOnce,
    blinkLog,
    perfLog,
  });

  const loadData = useCallback(
    async ({force = false} = {}) => {
      if (!contactRecordId) {
        return;
      }
      const now = Date.now();
      if (!force && (dataLoadInFlightRef.current || now - lastDataLoadAtRef.current < 200)) {
        return;
      }
      dataLoadInFlightRef.current = true;
      lastDataLoadAtRef.current = now;
      try {
        loadLedgerBaseData();
      } finally {
        dataLoadInFlightRef.current = false;
      }
    },
    [contactRecordId, loadLedgerBaseData],
  );
  loadDataRef.current = loadData;

  const hydratePersistedConversationTimeline = useCallback(
    async () => {
      const activeConversationId = String(conversationId || '').trim();
      if (activeConversationId) {
        return activeConversationId;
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
      return persistedConversationId;
    },
    [
      conversationId,
      loadCachedChatIdentity,
      loadUnifiedTimeline,
      route?.params?.initialConversationId,
    ],
  );
  hydratePersistedConversationTimelineRef.current = hydratePersistedConversationTimeline;

  // Seed cache once on mount for the initial contact; refresh cleanly if contactRecordId switches.
  useEffect(() => {
    if (!contactRecordId) {
      return;
    }
    if (hydratedContactRecordIdRef.current === contactRecordId) {
      writeContactBaseCache(
        contactRecordId,
        initialSnapshot.balance,
        initialSnapshot.balanceAfterById,
      );
      return;
    }
    hydratedContactRecordIdRef.current = contactRecordId;
    const cachedBase = readContactBaseCache(contactRecordId);
    lastTimelineKeyRef.current = '';
    lastTimelineAtRef.current = 0;
    if (cachedBase?.balance && cachedBase?.balanceAfterById) {
      setBalance(cachedBase.balance);
      setBalanceAfterById(cachedBase.balanceAfterById);
    } else {
      loadDataRef.current?.();
    }
    if (!historyPageRef.current?.hasNewer) {
      loadUnifiedTimelineRef.current?.(conversationId || null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactRecordId]);

  // Refresh only on subsequent navigation re-focus (skip duplicate initial mount focus pass).
  useEffect(() => {
    const onFocus = navigation.addListener('focus', () => {
      isScreenFocusedRef.current = true;
      inputTapAtRef.current = 0;
      resetKeyboardLayout();

      if (!didInitialNavigationFocusRef.current) {
        didInitialNavigationFocusRef.current = true;
        if (!initialSnapshot.hasLoaded) {
          loadDataRef.current?.();
          hydratePersistedConversationTimelineRef.current?.()?.catch(() => {});
        }
        return;
      }

      const cachedBase = readContactBaseCache(contactRecordId);
      if (cachedBase?.balance && cachedBase?.balanceAfterById) {
        setBalance(cachedBase.balance);
        setBalanceAfterById(cachedBase.balanceAfterById);
      }
      const cacheUpdatedAt = Number(cachedBase?.updatedAt || 0);
      const baseCacheFresh = Boolean(
        cachedBase &&
          cacheUpdatedAt > 0 &&
          Date.now() - cacheUpdatedAt < CONTACT_CACHE_TTL_MS,
      );
      const conversationVersionChanged =
        conversationVersion !== lastConversationVersionLoadedRef.current;
      if (!baseCacheFresh || conversationVersionChanged) {
        loadDataRef.current?.();
      }
      if (conversationVersionChanged || !historyPageRef.current) {
        if (conversationId) {
          loadUnifiedTimelineRef.current?.(conversationId);
        } else {
          hydratePersistedConversationTimelineRef.current?.()?.catch(() => {});
        }
      }
    });

    const onBlur = navigation.addListener('blur', () => {
      isScreenFocusedRef.current = false;
      resetKeyboardLayout();
    });

    return () => {
      onFocus();
      onBlur();
    };
  }, [
    contactRecordId,
    conversationId,
    conversationVersion,
    initialSnapshot.hasLoaded,
    navigation,
    resetKeyboardLayout,
  ]);

  // Reconcile timeline when conversationId or appUser state transitions after mount.
  useEffect(() => {
    if (conversationId && isAppUser === true) {
      const timelineKey = `${contactRecordId}:${String(conversationId || 'null')}`;
      const isMatchingPageLoaded =
        historyPageRef.current?.key === timelineKey &&
        loadedTimelineConversationIdRef.current === conversationId;
      if (!isMatchingPageLoaded) {
        loadUnifiedTimelineRef.current?.(conversationId);
      }
      InteractionManager.runAfterInteractions(() => {
        runUnifiedConversationSync('conversation-ready');
      });
    } else if (isAppUser === false) {
      let isActive = true;
      (async () => {
        const preservedConvId = await hydratePersistedConversationTimelineRef.current?.();
        if (isActive && !preservedConvId) {
          loadUnifiedTimelineRef.current?.(null);
        }
      })();
      return () => {
        isActive = false;
      };
    }
    return undefined;
  }, [contactRecordId, conversationId, isAppUser, runUnifiedConversationSync]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('ledger:updated', payload => {
      const incomingId = String(payload?.contactRecordId || '');
      const currentId = String(contactRecordId || '');
      if (!incomingId || incomingId === currentId) {
        loadDataRef.current?.({force: true});
        loadUnifiedTimelineRef.current?.(conversationId || null);
      }
    });
    return () => sub.remove();
  }, [contactRecordId, conversationId]);

  const mappedContactRecordIdRef = useRef('');
  const chatMapContactToAppUserRef = useRef(chatMapContactToAppUser);
  chatMapContactToAppUserRef.current = chatMapContactToAppUser;

  useEffect(() => {
    const nextRecordId = String(contact?.recordID || '').trim();
    if (!nextRecordId || mappedContactRecordIdRef.current === nextRecordId) {
      return undefined;
    }
    let cancelled = false;
    const task = InteractionManager.runAfterInteractions(() => {
      if (cancelled || mappedContactRecordIdRef.current === nextRecordId) {
        return;
      }
      mappedContactRecordIdRef.current = nextRecordId;
      chatMapContactToAppUserRef.current?.();
    });
    return () => {
      cancelled = true;
      task.cancel();
    };
  }, [contact?.recordID]);

  // Resolve header phone synchronously when cache is already warmed; fall back asynchronously on deep-link cold start.
  useEffect(() => {
    const resolvedSync = resolveHeaderPhoneSync(contact);
    const recordId = String(contact?.recordID || '').trim();
    if (resolvedSync || (recordId && !recordId.startsWith('app_')) || isDeviceContactsPhoneCacheReady()) {
      setHeaderPhone(resolvedSync);
      return undefined;
    }

    let isActive = true;
    const task = InteractionManager.runAfterInteractions(() => {
      warmDeviceContactsPhoneCache().then(() => {
        if (isActive) {
          setHeaderPhone(resolveHeaderPhoneSync(contact));
        }
      });
    });

    return () => {
      isActive = false;
      task.cancel();
    };
  }, [contact]);

  // Persist scroll anchor on blur/unmount.
  const conversationIdForAnchorRef = useRef(conversationId);
  conversationIdForAnchorRef.current = conversationId;

  useEffect(() => {
    const saveAnchorIfScrolled = () => {
      const {distanceFromBottom, anchor} = scrollStateRef.current || {};
      if (Number(distanceFromBottom || 0) >= 120 && anchor?.anchorId) {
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

  const loadOlderHistory = useCallback(() => {
    const pageState = historyPageRef.current;
    const key = `${contactRecordId}:${String(conversationId || 'null')}`;
    if (!pageState || pageState.key !== key || !pageState.hasMore || pageState.loading) return;
    pageState.loading = true;
    try {
      const page = loadChatHistoryPage({
        contactRecordId,
        conversationId,
        before: pageState.cursor,
        limit: 50,
      });
      if (historyPageRef.current !== pageState) return;
      historyPageRef.current = {
        ...pageState,
        cursor: page.cursor,
        hasMore: page.hasMore,
        loading: false,
      };
      setHasMoreHistory(page.hasMore);
      setUnifiedTimeline(prev => appendChatHistoryPage(prev, page.items));
    } catch (error) {
      console.error('Older history load failed:', error);
      showToast('Could not load older history. Try again.', 'error');
    } finally {
      pageState.loading = false;
    }
  }, [contactRecordId, conversationId, showToast]);

  const loadNewerHistory = useCallback(async () => {
    const pageState = historyPageRef.current;
    const key = `${contactRecordId}:${String(conversationId || 'null')}`;
    if (!pageState || pageState.key !== key || !pageState.hasNewer || pageState.loadingNewer) {
      return;
    }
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

  const onMessagesDeleted = useCallback(ids => {
    const deleted = new Set(ids);
    setUnifiedTimeline(prev =>
      prev.filter(
        item =>
          item.type !== 'message' ||
          !deleted.has(String(item.data?.message_id || item.data?.id || '').trim()),
      ),
    );
  }, []);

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
    copyMessageList,
    deleteMessageList,
  } = useLedgerSelectionMode({
    onMessagesDeleted,
    timelineForList: unifiedTimeline,
    currentUserId,
    getContactFirstName,
    formatTimeLabel: formatTimelineTime,
    formatDateLabel: formatTimelineDate,
    formatCurrency,
    showToast,
    setLoading,
    deleteMessagesHard,
    deleteTransaction,
    hardDeleteTransaction,
    canDeleteTransaction: canDeleteLedgerTransaction,
    canSyncDeleteForEveryone: Boolean(
      syncAllEntriesEnabled &&
        (!isSelfContact || selfMirrorEnabled) &&
        isAppUser === true &&
        isInstalledAppUser(appUser),
    ),
    syncTransactionMutationEvent,
    syncSelectedTransactions,
    contactRecordId,
    conversationId,
    resolvePeerUserId: chatResolvePeerUserIdForSync,
    getLatestConversationMessage,
    updateConversation,
    loadData: opts => loadDataRef.current?.(opts),
    loadUnifiedTimeline,
  });

  useEffect(() => {
    if (isSelectionMode) {
      resetKeyboardLayout();
    } else if (selectionOverflowVisible) {
      setSelectionOverflowVisible(false);
    }
  }, [isSelectionMode, resetKeyboardLayout, selectionOverflowVisible]);

  const startDragSelection = useCallback(
    (type, itemId) => {
      const isEntering = selectionType === null;
      const baseIds = selectionType === type ? selectedIds : {};
      enterSelectionMode(type, itemId);
      if (isEntering) {
        const filtered = (timelineRowsRef.current || []).filter(item => item?.type === type);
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
              // Ignore out-of-range scroll jump errors.
            }
          });
        }
      }
      dragSelectControllerRef.current?.beginDrag?.(type, itemId, baseIds);
    },
    [enterSelectionMode, selectedIds, selectionType],
  );

  const timelineForList = useMemo(
    () =>
      buildPreparedTimelineList({
        unifiedTimeline,
        selectionType,
        currentUserId,
      }),
    [currentUserId, selectionType, unifiedTimeline],
  );

  const timelineForListRef = useRef(timelineForList);
  timelineForListRef.current = timelineForList;

  useEffect(() => {
    const backSub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (isSelectionMode) {
        clearSelectionMode();
        return true;
      }
      if (isKeyboardOpen || Boolean(chatInputRef.current?.isFocused?.())) {
        resetKeyboardLayout();
        return true;
      }
      return handleDirectBackNavigation();
    });
    return () => backSub.remove();
  }, [
    clearSelectionMode,
    handleDirectBackNavigation,
    isKeyboardOpen,
    isSelectionMode,
    resetKeyboardLayout,
  ]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('ledger:amountEntryResult', payload => {
      const incomingContactId = String(payload?.contactRecordId || '');
      const currentContactId = String(contactRecordId || '');
      if (incomingContactId && incomingContactId !== currentContactId) {
        return;
      }
      InteractionManager.runAfterInteractions(() => {
        if (!payload) return;
        const resultKey = String(
          payload.resultId ||
            [
              payload.action || '',
              payload.amount || '',
              payload.note || '',
              payload.entryDateIso || '',
            ].join(':'),
        );
        if (processedAmountEntryResultRef.current === resultKey) {
          return;
        }
        processedAmountEntryResultRef.current = resultKey;
        const action = payload.action;
        const amountValue = Number(payload.amount);
        if ((action !== 'paid' && action !== 'get') || !amountValue || amountValue <= 0) {
          return;
        }
        resetKeyboardLayout();
        submitTransaction({
          transactionType: action,
          amount: amountValue,
          note: String(payload.note || ''),
          imageUri: String(payload.imageUri || ''),
          entryDateIso: payload.entryDateIso ? String(payload.entryDateIso) : null,
        });
      });
    });
    return () => sub.remove();
  }, [contactRecordId, resetKeyboardLayout, submitTransaction]);

  const findTimelineMessageById = useCallback(targetId => {
    const id = String(targetId || '').trim();
    if (!id) return null;
    const rows = timelineRowsRef.current || [];
    const found = rows.find(
      item =>
        item?.type === 'message' &&
        String(item?.data?.message_id || item?.data?.id || '').trim() === id,
    );
    return found?.data || null;
  }, []);

  const handleVoicePlayed = useCallback(
    messageId => {
      const id = String(messageId || '').trim();
      if (!id) return;
      const existingRow = findTimelineMessageById(id) || getMessageById(id);
      const alreadyRecordedStart = Number(existingRow?.play_started_at) > 0;
      const playedAt = Number(existingRow?.play_started_at) || Date.now();
      if (!existingRow?.is_played || !alreadyRecordedStart) {
        try {
          markMessagePlayed(id, playedAt);
        } catch {
          // Ignore DB update errors.
        }
      }
      setUnifiedTimeline(prev => {
        if (!Array.isArray(prev)) return prev;
        let changed = false;
        const next = prev.map(item => {
          if (item?.type === 'message' && getMessageId(item.data) === id) {
            if (!item.data?.is_played || !Number(item.data?.play_started_at)) {
              changed = true;
              return {
                ...item,
                data: {
                  ...item.data,
                  is_played: 1,
                  play_started_at: Number(item.data?.play_started_at) || playedAt,
                },
              };
            }
          }
          return item;
        });
        return changed ? next : prev;
      });
      const resolvedSenderId = String(existingRow?.sender_id || '').trim();
      if (
        !alreadyRecordedStart &&
        !isSelfContact &&
        resolvedSenderId &&
        resolvedSenderId !== String(currentUserId || '')
      ) {
        sendDeliveryReceipt(resolvedSenderId, id, 'play_started', playedAt).catch(() => {});
      }
    },
    [currentUserId, findTimelineMessageById, getMessageId, isSelfContact],
  );

  useEffect(() => {
    return subscribeVoicePlaybackComplete(async completedAbsPath => {
      if (!isScreenFocusedRef.current || !completedAbsPath) return;
      const rows = timelineRowsRef.current;
      if (!Array.isArray(rows) || rows.length === 0) return;
      const currentIdx = rows.findIndex(
        item =>
          item?.type === 'message' &&
          item?.data?.message_type === 'voice' &&
          item?.data?.image_uri &&
          toAbsoluteMediaPath(item.data.image_uri) === completedAbsPath,
      );
      if (currentIdx < 0) return;
      const currentUid = getAuth().currentUser?.uid || '';
      const completedItem = rows[currentIdx];
      const completedId = getMessageId(completedItem?.data);
      const completedSenderId = String(completedItem?.data?.sender_id || '').trim();
      if (
        completedId &&
        !isSelfContact &&
        completedSenderId &&
        completedSenderId !== currentUid &&
        !Number(completedItem?.data?.play_completed_at)
      ) {
        const completedAt = Date.now();
        try {
          markMessagePlayCompleted(completedId, completedAt);
        } catch {
          // Ignore DB update errors.
        }
        setUnifiedTimeline(prev =>
          Array.isArray(prev)
            ? prev.map(item =>
                item?.type === 'message' && getMessageId(item.data) === completedId
                  ? {
                      ...item,
                      data: {
                        ...item.data,
                        is_played: 1,
                        play_started_at: Number(item.data?.play_started_at) || completedAt,
                        play_completed_at: Number(item.data?.play_completed_at) || completedAt,
                      },
                    }
                  : item,
              )
            : prev,
        );
        sendDeliveryReceipt(completedSenderId, completedId, 'play_completed', completedAt).catch(
          () => {},
        );
      }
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
            if (
              nextId &&
              candidate.data.sender_id !== currentUid &&
              (!candidate.data.is_played || !Number(candidate.data.play_started_at))
            ) {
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
  }, [getMessageId, handleVoicePlayed, isSelfContact]);

  const buildReplyPreviewText = useCallback(msg => {
    if (!msg) return '';
    const type = String(msg.message_type || 'text').toLowerCase();
    const rawText = String(msg.message_text || '').trim();
    if (type === 'voice') return 'Voice message';
    if (type === 'image') return rawText && rawText !== 'Photo' ? rawText : 'Photo';
    if (type === 'parchii') return rawText || 'Slip';
    return rawText || 'Message';
  }, []);

  const startReplyToMessage = useCallback(
    (targetId, options = {}) => {
      if (isContactBlocked) return;
      const msg = findTimelineMessageById(targetId);
      if (!msg) return;
      const isSent = String(msg.sender_id || '') === String(currentUserId || '');
      setReplyTarget({
        messageId: String(msg.message_id || msg.id || '').trim(),
        senderId: String(msg.sender_id || ''),
        senderName: isSent ? 'You' : contactFirstNameValue,
        messageType: String(msg.message_type || 'text'),
        previewText: buildReplyPreviewText(msg),
      });
      focusComposer(options);
    },
    [
      buildReplyPreviewText,
      contactFirstNameValue,
      currentUserId,
      findTimelineMessageById,
      focusComposer,
      isContactBlocked,
    ],
  );

  const startReplyToTransaction = useCallback(
    txn => {
      if (isContactBlocked || !txn || Number(txn.is_deleted) === 1) return;
      const originKey = String(txn.source_origin_key || '').trim();
      const targetId = originKey ? `txn:${originKey}` : `txn_id:${String(txn.id || '').trim()}`;
      if (!targetId || targetId === 'txn_id:') return;
      const isOwn = isOwnLedgerTransaction(txn);
      const isPaidTxn = txn.type === 'paid';
      const amtLabel = formatCurrency(Number(txn.amount) || 0);
      const noteText = String(txn.note || '').trim();
      setReplyTarget({
        messageId: targetId,
        senderId: isOwn
          ? String(currentUserId || '')
          : String(appUser?.firebaseUid || appUser?.userId || ''),
        senderName: isOwn ? 'You' : contactFirstNameValue,
        messageType: 'transaction',
        previewText: `${isPaidTxn ? 'Paid' : 'Received'} ${amtLabel}${noteText ? ` · ${noteText}` : ''}`,
      });
      focusComposer();
    },
    [
      appUser,
      contactFirstNameValue,
      currentUserId,
      focusComposer,
      formatCurrency,
      isContactBlocked,
      isOwnLedgerTransaction,
    ],
  );

  const handleReplyQuotePress = useCallback(
    targetMessageId => {
      const targetId = String(targetMessageId || '').trim();
      if (!targetId) return;
      const rows = timelineForListRef.current || [];
      let index = -1;
      let nextHighlightKey = targetId;
      if (targetId.startsWith('txn:') || targetId.startsWith('txn_id:')) {
        const rawKey = targetId.startsWith('txn:') ? targetId.slice(4) : targetId.slice(7);
        index = rows.findIndex(item => {
          if (item?.type !== 'transaction' || !item?.data) return false;
          return targetId.startsWith('txn:')
            ? String(item.data.source_origin_key || '').trim() === rawKey
            : String(item.data.id || '').trim() === rawKey;
        });
        if (index >= 0) {
          nextHighlightKey = `txn_row:${String(rows[index].data.id || '').trim()}`;
        }
      } else {
        index = rows.findIndex(
          item =>
            item?.type === 'message' &&
            String(item?.data?.message_id || item?.data?.id || '').trim() === targetId,
        );
      }

      const triggerHighlight = key => {
        if (highlightTimerRef.current) {
          clearTimeout(highlightTimerRef.current);
        }
        setHighlightedMessageId(key);
        highlightTimerRef.current = setTimeout(() => {
          highlightTimerRef.current = null;
          setHighlightedMessageId('');
        }, 1200);
      };

      if (index >= 0) {
        try {
          listRef.current?.scrollToIndex?.({
            index,
            animated: true,
            viewPosition: 0.5,
          });
        } catch (_) {
          // Ignore scroll jump errors.
        }
        triggerHighlight(nextHighlightKey);
        return;
      }

      let anchor = null;
      if (targetId.startsWith('txn:') || targetId.startsWith('txn_id:')) {
        const rawKey = targetId.startsWith('txn:') ? targetId.slice(4) : targetId.slice(7);
        const foundTxn = targetId.startsWith('txn:')
          ? getLedgerTransactionByOriginKey(contactRecordId, rawKey)
          : getLedgerTransactionById(rawKey);
        if (foundTxn?.id && Number(foundTxn.is_deleted) !== 1) {
          anchor = {
            anchorId: `txn-${foundTxn.id}`,
            anchorTimestamp: Number(foundTxn.transaction_date) || 0,
          };
          nextHighlightKey = `txn_row:${String(foundTxn.id).trim()}`;
        }
      } else {
        const foundMsg = getMessageById(targetId);
        if (foundMsg?.message_id && Number(foundMsg.is_deleted) !== 1) {
          anchor = {
            anchorId: `msg-${foundMsg.message_id}`,
            anchorTimestamp: Number(foundMsg.timestamp) || 0,
          };
          nextHighlightKey = String(foundMsg.message_id);
        }
      }

      if (!anchor) {
        showToast('Original item is no longer on this device', 'info');
        return;
      }

      const win = loadChatHistoryWindow({
        contactRecordId,
        conversationId: conversationId || null,
        anchor,
        halfLimit: 20,
      });
      const winItems = Array.isArray(win?.items) ? win.items : [];
      if (!winItems.length) {
        showToast('Original item not found in history', 'info');
        return;
      }
      const timelineKey = `${contactRecordId}:${String(conversationId || 'null')}`;
      historyPageRef.current = {
        key: timelineKey,
        epoch: (historyPageRef.current?.epoch || 0) + 1,
        loading: false,
        loadingNewer: false,
        cursor: win.cursor,
        hasMore: Boolean(win.hasMore),
        newerCursor: win.newerCursor,
        hasNewer: Boolean(win.hasNewer),
      };
      setHasMoreHistory(Boolean(win.hasMore));
      setHasNewerHistory(Boolean(win.hasNewer));
      applyTimelineState(winItems, true, conversationId || null);

      requestAnimationFrame(() => {
        const currentRows = timelineForListRef.current || [];
        const targetIdx = currentRows.findIndex(item => item?.id === anchor.anchorId);
        const listIdx = targetIdx >= 0 ? targetIdx : Number(win.anchorIndex || 0);
        try {
          listRef.current?.scrollToIndex?.({
            index: listIdx,
            animated: true,
            viewPosition: 0.5,
          });
        } catch (_) {
          // Ignore scroll jump errors.
        }
        triggerHighlight(nextHighlightKey);
      });
    },
    [applyTimelineState, contactRecordId, conversationId, showToast],
  );

  const handleSingleTapMessage = useCallback(
    messageId => {
      const msg = findTimelineMessageById(messageId);
      if (msg) {
        setSelectedChatMessage(msg);
      }
    },
    [findTimelineMessageById],
  );

  const openEditChatMessage = useCallback(
    msg => {
      if (isContactBlocked || !msg) return;
      const msgType = String(msg.message_type || 'text').toLowerCase();
      if (msgType !== 'text' && msgType !== 'image') return;
      const rawText = String(msg.message_text || '').trim();
      const initialInput = msgType === 'image' && rawText === 'Photo' ? '' : rawText;
      setEditingChatMessage(msg);
      setEditChatMessageText(initialInput);
    },
    [isContactBlocked],
  );

  const handleSaveEditChatMessage = useCallback(async () => {
    if (!editingChatMessage) return;
    const targetMsg = editingChatMessage;
    const targetId = getMessageId(targetMsg);
    if (!targetId) return;
    const msgType = String(targetMsg.message_type || 'text').toLowerCase();
    const trimmed = String(editChatMessageText || '').trim();
    if (msgType === 'text' && !trimmed) {
      showToast('Message cannot be empty', 'error');
      return;
    }
    const nextStoredText = msgType === 'image' ? trimmed || 'Photo' : trimmed;
    const currentStoredText = String(targetMsg.message_text || '').trim();
    if (nextStoredText === currentStoredText) {
      setEditingChatMessage(null);
      setEditChatMessageText('');
      return;
    }

    setLoading(true);
    try {
      updateMessage(targetId, {messageText: nextStoredText});
      if (conversationId) {
        const latestMessage = getLatestConversationMessage(conversationId);
        if (latestMessage?.message_id === targetId) {
          updateConversation(conversationId, {
            lastMessageText: nextStoredText,
            lastMessageTimestamp: latestMessage.timestamp,
          });
        }
      }
      const updatedMsg = getMessageById(targetId);
      if (updatedMsg) {
        setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, updatedMsg));
      }
      setEditingChatMessage(null);
      setEditChatMessageText('');
      showToast(msgType === 'image' ? 'Caption updated' : 'Message updated', 'success');

      const receiverId = appUser?.firebaseUid || appUser?.userId || '';
      if (
        isAppUser === true &&
        conversationId &&
        receiverId &&
        isInstalledAppUser(appUser) &&
        !targetMsg.local_only
      ) {
        sendMessageEdit({
          conversationId,
          receiverId,
          targetMessageId: targetId,
          messageText: nextStoredText,
        }).catch(err => {
          console.warn('Message edit sync deferred/failed:', err?.message || err);
        });
      }
    } catch (error) {
      console.error('Failed to edit message:', error);
      showToast('Failed to update message', 'error');
    } finally {
      setLoading(false);
    }
  }, [
    appUser,
    conversationId,
    editChatMessageText,
    editingChatMessage,
    getMessageId,
    isAppUser,
    showToast,
  ]);

  const handleBubbleImagePress = useCallback(uri => {
    setPreviewImageUri(uri);
  }, []);

  const handleClosePreviewModal = useCallback(() => {
    setPreviewImageUri('');
  }, []);

  const handleBubbleEnterSelection = useCallback(
    id => startDragSelection('message', id),
    [startDragSelection],
  );

  const handleBubbleToggleSelection = useCallback(
    id => toggleItemSelection('message', id),
    [toggleItemSelection],
  );

  const handleToggleTxnSelection = useCallback(
    txnId => toggleItemSelection('transaction', txnId),
    [toggleItemSelection],
  );

  const handleStartTxnDragSelection = useCallback(
    txnId => startDragSelection('transaction', txnId),
    [startDragSelection],
  );

  const handleTxnImageError = useCallback(txnId => {
    if (txnId) {
      setFailedTxnImageIds(prev => (prev[txnId] ? prev : {...prev, [txnId]: true}));
    }
  }, []);

  const openCreateSlipModal = useCallback(() => {
    setHasOpenedParchii(true);
    setParchiiModalMode('create');
    setActiveSlip(null);
    setParchiiModalVisible(true);
  }, []);

  const closeParchiiModal = useCallback(() => {
    setParchiiModalVisible(false);
    setActiveSlip(null);
  }, []);

  const handleChatSlipPress = useCallback(
    slipInfo => {
      const parsed = parseParchiiPayload(slipInfo?.transactionRequestData);
      if (!parsed) return;
      const messageId = String(slipInfo?.messageId || parsed.messageId || '').trim();
      const isSender = slipInfo?.isSent === true;
      const localLedgerTxnId = isSender
        ? parsed.ledgerTxnId ??
          findLedgerTransactionIdBySlip({
            contactRecordId,
            messageId,
          })
        : findLedgerTransactionIdBySlip({
            contactRecordId,
            sourceUserId: appUser?.firebaseUid || appUser?.userId || '',
            remoteTxnId: parsed.ledgerTxnId,
            messageId,
          });
      setHasOpenedParchii(true);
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

  const handleOpenTxnSlip = useCallback(
    (transaction, linkedSlipPayload) => {
      const linkedMessageId = String(linkedSlipPayload.messageId || '').trim();
      const isSlipSender =
        isOwnLedgerTransaction(transaction) ||
        !String(transaction.source_user_id || '').trim();
      setHasOpenedParchii(true);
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
    },
    [isOwnLedgerTransaction],
  );

  const openTransactionMenu = useCallback(txn => {
    if (!txn) return;
    setSelectedTransaction(txn);
    setOptionsVisible(true);
  }, []);

  const closeTransactionMenu = useCallback(() => {
    setOptionsVisible(false);
    setSelectedTransaction(null);
  }, []);

  const handleEditAmount = useCallback(() => {
    if (!selectedTransaction || !canEditTransaction(selectedTransaction)) return;
    const currentAbs = Math.abs(Number(selectedTransaction.amount) || 0);
    setEditAmount(String(currentAbs || ''));
    setEditAmountVisible(true);
    setOptionsVisible(false);
  }, [canEditTransaction, selectedTransaction]);

  const handleEditRemark = useCallback(() => {
    if (!selectedTransaction || !canEditRemarkTransaction(selectedTransaction)) return;
    setEditRemark(selectedTransaction.note || '');
    setEditRemarkVisible(true);
    setOptionsVisible(false);
  }, [canEditRemarkTransaction, selectedTransaction]);

  const handleHeaderBackPress = useCallback(() => {
    resetKeyboardLayout();
    handleDirectBackNavigation();
  }, [handleDirectBackNavigation, resetKeyboardLayout]);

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

  const openTransactionEntryScreen = useCallback(
    type => {
      isScreenFocusedRef.current = false;
      inputTapAtRef.current = 0;
      resetKeyboardLayout();
      navigation.navigate('AmountEntry', {
        returnOnly: true,
        ledgerAction: type,
        prevRouteKey: route.key,
        ledgerContactRecordId: String(contact?.recordID || ''),
        ledgerContactName: contactNameValue,
        initialEntryDate: new Date().toISOString(),
      });
    },
    [contact?.recordID, contactNameValue, navigation, resetKeyboardLayout, route.key],
  );

  const handlePaidPress = useCallback(
    () => openTransactionEntryScreen('paid'),
    [openTransactionEntryScreen],
  );

  const handleGetPress = useCallback(
    () => openTransactionEntryScreen('get'),
    [openTransactionEntryScreen],
  );

  const headerAvatarUri = String(
    contact?.thumbnailPath || appUser?.photoURL || appUser?.photo_url || '',
  ).trim();

  const openContactProfileScreen = useCallback(() => {
    const rawPhone = String(headerPhone || '').trim();
    const fallbackPhone = getContactPhone();
    const resolvedPhone =
      rawPhone || (fallbackPhone !== 'No phone number' ? fallbackPhone : '');
    navigation.navigate('contactprofilescreen', {
      contact,
      contactName: contactNameValue,
      phone: resolvedPhone,
      bio: String(appUser?.bio || '').trim(),
      userId: String(appUser?.firebaseUid || appUser?.userId || contact?.userId || '').trim(),
      photoURL: headerAvatarUri,
      balance,
    });
  }, [
    appUser?.bio,
    appUser?.firebaseUid,
    appUser?.userId,
    balance,
    contact,
    contactNameValue,
    getContactPhone,
    headerAvatarUri,
    headerPhone,
    navigation,
  ]);

  const handleInviteContact = useCallback(async () => {
    try {
      const message = contactNameValue
        ? `${INVITE_MESSAGE} - ${contactNameValue}`
        : INVITE_MESSAGE;
      await Share.share({message});
    } catch (error) {
      console.error('Failed to open invite share:', error);
      showToast('Failed to open invite', 'error');
    }
  }, [contactNameValue, showToast]);

  const shouldShowEmptyHistory =
    !timelineLoading &&
    Number(balance?.transactionCount || 0) === 0 &&
    timelineForList.length === 0 &&
    !hasMoreHistory &&
    ((isAppUser === true &&
      hasLoadedTimeline &&
      Boolean(conversationId) &&
      loadedTimelineConversationId === String(conversationId || '').trim()) ||
      (isAppUser === false && hasLoadedTimeline));

  const contactStructuredName = [contact?.givenName, contact?.familyName]
    .filter(Boolean)
    .join(' ')
    .trim();
  const appUserDisplayName = String(appUser?.displayName || '').trim();
  const contactNameForInitial =
    contactStructuredName ||
    (!isEmailLike(contact?.savedName) && !isUsernameLike(contact?.savedName) && contact?.savedName) ||
    (!isEmailLike(contact?.displayName) &&
      !isUsernameLike(contact?.displayName) &&
      contact?.displayName) ||
    (!isEmailLike(appUserDisplayName) && appUserDisplayName) ||
    '?';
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

  const canEditSelectedSingleMessage = useMemo(() => {
    if (isContactBlocked || selectedCount !== 1 || selectionType !== 'message') {
      return false;
    }
    const onlyId = Object.keys(selectedIds)[0];
    const msg = onlyId ? findTimelineMessageById(onlyId) : null;
    return Boolean(
      msg &&
        String(msg.sender_id || '') === String(currentUserId || '') &&
        ['text', 'image'].includes(String(msg.message_type || 'text').toLowerCase()),
    );
  }, [
    currentUserId,
    findTimelineMessageById,
    isContactBlocked,
    selectedCount,
    selectedIds,
    selectionType,
  ]);

  return (
    <View style={styles.container}>
      <View style={styles.content}>
        <TexturedSurface
          style={[
            styles.headerBlock,
            {
              paddingTop: spacing.sm + insets.top,
            },
          ]}>
          <View style={styles.headerRow}>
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
                showMoreAction={selectionType === 'message'}
                onMorePress={() => setSelectionOverflowVisible(true)}
              />
            ) : (
              <LedgerContactHeader
                styles={styles}
                onBackPress={handleHeaderBackPress}
                onProfilePress={openContactProfileScreen}
                headerAvatarUri={headerAvatarUri}
                headerInitial={headerInitial}
                contactName={contactNameValue}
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
          footerSpacing={spacing.md}
          shouldShowEmptyHistory={shouldShowEmptyHistory}
          hasMoreHistory={hasMoreHistory}
          loadingOlderHistory={loadingOlderHistory}
          onLoadOlder={loadOlderHistory}
          hasNewerHistory={hasNewerHistory}
          onLoadNewer={loadNewerHistory}
          initialScrollAnchorId={initialSnapshot.anchorId}
          initialScrollAnchorIndex={initialSnapshot.anchorIndex}
          scrollStateRef={scrollStateRef}
          onJumpToLatest={scrollToLatest}
          showFloatingSlip={!shouldHideActionButtons}
          onFloatingSlipPress={openCreateSlipModal}
          selectionType={selectionType}
          selectedIds={selectedIds}
          highlightedMessageId={highlightedMessageId}
          balanceAfterById={balanceAfterById}
          failedTxnImageIds={failedTxnImageIds}
          currentUserId={currentUserId}
          conversationId={conversationId}
          contactFirstName={contactFirstNameValue}
          isAppUser={isAppUser}
          isContactBlocked={isContactBlocked}
          currencySymbol={currencySymbol}
          deletedUiStyles={deletedUiStyles}
          renderDeletedBadge={renderDeletedBadge}
          renderDeletedNote={renderDeletedNote}
          isOwnLedgerTransaction={isOwnLedgerTransaction}
          onRetryMessage={retryChatMessage}
          onPreviewImage={handleBubbleImagePress}
          onVoicePlayed={handleVoicePlayed}
          onChatSlipPress={handleChatSlipPress}
          onOpenTxnSlip={handleOpenTxnSlip}
          onOpenTxnOptions={openTransactionMenu}
          onSwipeReplyMessage={startReplyToMessage}
          onSwipeReplyTransaction={startReplyToTransaction}
          onReplyQuotePress={handleReplyQuotePress}
          onSingleTapMessage={handleSingleTapMessage}
          onEnterMessageSelection={handleBubbleEnterSelection}
          onToggleMessageSelection={handleBubbleToggleSelection}
          onStartTxnDragSelection={handleStartTxnDragSelection}
          onToggleTxnSelection={handleToggleTxnSelection}
          onTxnImageError={handleTxnImageError}
          dragSelectControllerRef={dragSelectControllerRef}
          onDragSelectRange={selectRange}
        />

        {!shouldHideActionButtons && (
          <LedgerBottomActions
            styles={styles}
            bottomPadding={isAppUser === true ? spacing.sm : spacing.md + insets.bottom}
            onPaidPress={handlePaidPress}
            onGetPress={handleGetPress}
          />
        )}

        {isAppUser === true && !isContactBlocked && (
          <>
            <ChatComposer
              styles={styles}
              chatInputRef={chatInputRef}
              draftRef={chatDraftRef}
              ownerId={currentUserId}
              receiverId={appUser?.firebaseUid || appUser?.userId}
              conversationId={conversationId}
              sendAllowed={Boolean(
                currentUserId && conversationId && appUser && isInstalledAppUser(appUser),
              )}
              onSendPress={handleSendTextWithScroll}
              onSendMedia={handleSendMediaWithScroll}
              showToast={showToast}
              avoidOffset={chatInputAvoidOffset}
              onSoftInputProgress={handleSoftInputProgress}
              onSoftInputHeightChange={handleSoftInputHeightChange}
              onSoftInputShown={handleSoftInputShown}
              onSoftInputHidden={handleSoftInputHidden}
              onWindowFocusGain={handleWindowFocusGain}
              onInputTouchStart={handleInputTouchStart}
              onInputFocus={handleInputFocus}
              onInputBlur={handleInputBlur}
              replyTarget={replyTarget}
              onCancelReply={clearReplyTarget}
            />
            <Reanimated.View style={[{backgroundColor: colors.card}, animatedKeyboardSpacerStyle]} />
          </>
        )}

        {isAppUser === true && isContactBlocked && (
          <TouchableOpacity
            activeOpacity={0.85}
            style={[styles.inviteBanner, {paddingBottom: spacing.md + insets.bottom}]}
            onPress={() => {
              const peerId = String(appUser?.firebaseUid || appUser?.userId || '').trim();
              if (!peerId) return;
              themedAlert(
                `Unblock ${contactNameValue}?`,
                'Unblock this contact to resume sending messages and syncing ledger entries.',
                [
                  {text: 'Cancel', style: 'cancel'},
                  {
                    text: 'Unblock',
                    onPress: async () => {
                      try {
                        await unblockContactUser(peerId);
                        showToast(`${contactNameValue} unblocked`, 'success');
                      } catch (err) {
                        showToast(err?.message || 'Failed to unblock contact', 'error');
                      }
                    },
                  },
                ],
              );
            }}>
            <Text style={styles.inviteText}>
              You blocked {contactNameValue}. Tap to unblock.
            </Text>
          </TouchableOpacity>
        )}

        {isAppUser === false && (
          <View style={[styles.inviteBanner, {paddingBottom: spacing.md + insets.bottom}]}>
            <Text style={styles.inviteText}>
              Invite {contactNameValue} to enable chat feature.
            </Text>
            <TouchableOpacity style={styles.inviteButton} onPress={handleInviteContact}>
              <Text style={styles.inviteButtonText}>Invite</Text>
            </TouchableOpacity>
          </View>
        )}

        {selectionOverflowVisible ? (
          <SelectionOverflowMenu
            visible={selectionOverflowVisible}
            selectedCount={selectedCount}
            canReply={!isContactBlocked}
            canEditSingle={canEditSelectedSingleMessage}
            styles={styles}
            onClose={() => setSelectionOverflowVisible(false)}
            onReply={() => {
              const onlyId = Object.keys(selectedIds)[0];
              setSelectionOverflowVisible(false);
              clearSelectionMode();
              if (onlyId) {
                startReplyToMessage(onlyId, {afterModalClose: true});
              }
            }}
            onEdit={() => {
              const onlyId = Object.keys(selectedIds)[0];
              const msg = onlyId ? findTimelineMessageById(onlyId) : null;
              setSelectionOverflowVisible(false);
              clearSelectionMode();
              if (msg) {
                openEditChatMessage(msg);
              }
            }}
            onDetails={() => {
              const onlyId = Object.keys(selectedIds)[0];
              const msg = onlyId ? findTimelineMessageById(onlyId) : null;
              setSelectionOverflowVisible(false);
              clearSelectionMode();
              if (msg) {
                setMessageDetailsTarget(msg);
              }
            }}
            onCopy={() => {
              setSelectionOverflowVisible(false);
              handleCopySelected();
            }}
            onDelete={() => {
              setSelectionOverflowVisible(false);
              handleDeleteSelected();
            }}
          />
        ) : null}

        {selectedChatMessage ? (
          <MessageActionModal
            message={selectedChatMessage}
            currentUserId={currentUserId}
            previewText={buildReplyPreviewText(selectedChatMessage)}
            canReply={!isContactBlocked}
            canEditAllowed={!isContactBlocked}
            styles={styles}
            onClose={() => setSelectedChatMessage(null)}
            onReply={() => {
              const targetId = getMessageId(selectedChatMessage);
              setSelectedChatMessage(null);
              if (targetId) {
                startReplyToMessage(targetId, {afterModalClose: true});
              }
            }}
            onViewPhoto={uri => {
              setSelectedChatMessage(null);
              setPreviewImageUri(uri);
            }}
            onToggleVoice={async () => {
              const target = selectedChatMessage;
              setSelectedChatMessage(null);
              if (target?.image_uri) {
                const res = await toggleVoicePlayback(target.image_uri);
                const targetId = getMessageId(target);
                if (
                  res?.ok &&
                  targetId &&
                  target.sender_id !== currentUserId &&
                  (!target.is_played || !Number(target.play_started_at))
                ) {
                  handleVoicePlayed(targetId);
                }
              }
            }}
            onCopy={() => {
              const target = selectedChatMessage;
              setSelectedChatMessage(null);
              if (target) {
                copyMessageList([target]);
              }
            }}
            onEdit={() => {
              const target = selectedChatMessage;
              setSelectedChatMessage(null);
              if (target) {
                openEditChatMessage(target);
              }
            }}
            onDetails={() => {
              const target = selectedChatMessage;
              setSelectedChatMessage(null);
              if (target) {
                setMessageDetailsTarget(target);
              }
            }}
            onDelete={() => {
              const target = selectedChatMessage;
              setSelectedChatMessage(null);
              if (target) {
                deleteMessageList([target]);
              }
            }}
          />
        ) : null}

        {messageDetailsTarget ? (
          <MessageDetailsModal
            message={
              findTimelineMessageById(getMessageId(messageDetailsTarget)) ||
              messageDetailsTarget
            }
            currentUserId={currentUserId}
            contactName={contactNameValue}
            formatDateLabel={formatTimelineDate}
            formatTimeLabel={formatTimelineTime}
            styles={styles}
            onClose={() => setMessageDetailsTarget(null)}
          />
        ) : null}

        {optionsVisible ? (
          <LedgerEntryOptionsModal
            visible={optionsVisible}
            transaction={selectedTransaction}
            formattedAmountLabel={
              selectedTransaction
                ? formatCurrency(Math.abs(Number(selectedTransaction.amount) || 0))
                : ''
            }
            canEditAmount={canEditTransaction(selectedTransaction)}
            canEditRemark={canEditRemarkTransaction(selectedTransaction)}
            canDelete={canDeleteLedgerTransaction(selectedTransaction)}
            isCreatorRestricted={isCreatorRestrictedEdit(selectedTransaction)}
            styles={styles}
            onClose={closeTransactionMenu}
            onEditAmount={handleEditAmount}
            onEditRemark={handleEditRemark}
            onDelete={() =>
              promptDeleteTransaction({
                transaction: selectedTransaction,
                onCloseMenu: closeTransactionMenu,
              })
            }
            onShowAmountRestrictedWarning={() =>
              themedAlert(
                'Edit Restricted',
                "Amount can't be edited because you are not the creator.",
              )
            }
            onShowRemarkRestrictedWarning={() =>
              themedAlert(
                'Edit Restricted',
                "Remark can't be edited because you are not the creator.",
              )
            }
          />
        ) : null}

        {editAmountVisible ? (
          <EditAmountModal
            visible={editAmountVisible}
            value={editAmount}
            onChangeText={setEditAmount}
            onSave={() =>
              saveEditedTransactionAmount({
                transaction: selectedTransaction,
                rawAmount: editAmount,
                onDone: () => {
                  setEditAmountVisible(false);
                  setEditAmount('');
                  setSelectedTransaction(null);
                },
              })
            }
            onClose={() => setEditAmountVisible(false)}
            loading={loading}
          />
        ) : null}

        {editRemarkVisible ? (
          <EditRemarkModalSheet
            visible={editRemarkVisible}
            onClose={() => {
              setEditRemarkVisible(false);
              setSelectedTransaction(null);
            }}
            value={editRemark}
            onChangeText={setEditRemark}
            onSave={() =>
              saveEditedTransactionRemark({
                transaction: selectedTransaction,
                rawRemark: editRemark,
                onDone: () => {
                  setEditRemarkVisible(false);
                  setEditRemark('');
                  setSelectedTransaction(null);
                },
              })
            }
            loading={loading}
          />
        ) : null}

        {editingChatMessage ? (
          <EditRemarkModalSheet
            visible
            title={
              String(editingChatMessage.message_type || '').toLowerCase() === 'image'
                ? 'Photo Caption'
                : 'Edit Message'
            }
            placeholder={
              String(editingChatMessage.message_type || '').toLowerCase() === 'image'
                ? 'Add a caption...'
                : 'Type message...'
            }
            onClose={() => {
              setEditingChatMessage(null);
              setEditChatMessageText('');
            }}
            value={editChatMessageText}
            onChangeText={setEditChatMessageText}
            onSave={handleSaveEditChatMessage}
            loading={loading}
          />
        ) : null}

        {previewImageUri ? (
          <MediaImagePreviewModal
            visible
            imageUri={previewImageUri}
            title="Bill Photo"
            onClose={handleClosePreviewModal}
          />
        ) : null}

        {hasOpenedParchii || parchiiModalVisible ? (
          <ParchiiModal
            visible={parchiiModalVisible}
            contactName={contactNameValue}
            initialMode={parchiiModalMode}
            initialSlip={activeSlip}
            canSyncSlip={canSyncActiveSlip}
            syncingEntry={syncingSelectedEntry}
            onClose={closeParchiiModal}
            onConfirmParchii={params =>
              handleConfirmParchii({...params, onClosed: closeParchiiModal})
            }
            onUpdateSlip={params =>
              handleUpdateSlip({...params, onClosed: closeParchiiModal})
            }
            onReceiverConfirmSlip={slipInfo =>
              handleReceiverConfirmSlip({slipInfo, onClosed: closeParchiiModal})
            }
            onSyncSlip={handleSyncSlipWithUser}
          />
        ) : null}
      </View>
    </View>
  );
};

export default LedgerContactDetailScreen;
