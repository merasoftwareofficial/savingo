import messaging from '@react-native-firebase/messaging';
import auth from '@react-native-firebase/auth';
import {deliveryFetch, deliveryRetryDelay} from './deliveryTransport';
import {isComposerOwnerCurrent} from './chatComposerHandoff';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { chatStore } from '../context/ChatStore';
import { getVerifiedAuthToken } from '../utils/tokenManager';
import {DeviceEventEmitter, AppState, Platform, NativeModules} from 'react-native';
import {
  initLedgerDatabase,
  createTransaction as createLedgerTransaction,
  updateLedgerTransactionNoteByOriginKey,
  deleteTransactionByOriginKey,
  updateLedgerTransactionParchiiData,
  findLedgerTransactionIdBySlip,
  hasLedgerTransactionByOriginKey,
} from './ledgerDatabase';
import {
  parseParchiiPayload,
  serializeParchiiPayload,
} from '../utils/parchiiPayload';
import {
  CHAT_IMAGES_DIR,
  CHAT_VOICE_DIR,
  ackMediaBlob,
  downloadAndSaveMediaBlob,
  guessMimeTypeFromPath,
  mediaFileExists,
  uploadMediaBlob,
} from './mediaStorageService';
import {
  initChatDatabase,
  saveOutgoingMessage,
  requeueOutgoingMessage,
  saveIncomingMessage,
  getNextDeliveryRetryAt,
  removeMessageFromQueue,
  recoverOutgoingQueue,
  queueDeliveryReceipt,
  getPendingReceipts,
  completeDeliveryReceipt,
  deferDeliveryReceipt,
  createConversation,
  updateMessageStatus,
  getPendingMessages,
  incrementRetryCount,
  getMessageById,
  updateMessage,
  getMessagesAwaitingRead,
  deleteMessagesHardForSender,
  recalculateConversationUnreadCount,
  getLatestConversationMessage,
  updateConversation,
  getConversation,
  getCachedUser,
  updateMessageVoiceReceipt,
} from './chatDatabase';
import {syncBlockedUsersFromServer} from './blockedUserService';
import {upsertIncomingChatThreadNotification} from './chatNotificationV2Service';
import {evaluateIncomingMessage} from './chatSystem';
import {
  displayPhoneClaimRequestNotification,
  displayPhoneClaimResultNotification,
} from './phoneClaimNotificationService';
import {storePendingPhoneClaimNavigation} from './phoneClaimNavigationService';
import {
  deriveCanonicalRecordId,
  derivePeerUserId,
  normalizeInstallState,
} from './ledgerChatIdentityService';
import {resolveInitialContactIdentity} from './ledgerContactBootstrapService';
import {
  readLedgerContacts as readStoredLedgerContacts,
  saveLedgerContacts,
} from './ledgerContactStore';

// Backend API base URL
const API_URL = 'https://account-android-app-backend.vercel.app/api';

const incomingMessageListeners = new Set();
let fcmListenersInitialized = false;
let tokenRefreshListenerInitialized = false;
let networkListenerInitialized = false;
let appStateTokenListenerInitialized = false;
let tokenRecoveryTimer = null;
let tokenHealInFlight = false;
let pendingMessageProcessingInFlight = false;
let receiptProcessingInFlight = false;
let receiptDrainRequested = false;
let deliveryRetryTimer = null;
let inboxRecoveryInFlight = false;
let lastInboxRecoveryAt = 0;
const INBOX_RECOVERY_COOLDOWN_MS = 10_000;
const STATUS_RECOVERY_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_OUTBOX_RETRIES = 15;
const PLACEHOLDER_MIGRATION_DONE_KEY = 'ledgerPlaceholderMigrationDone:v1';
const inFlightIncomingMessageIds = new Set();
const activeMessageSends = new Set();
let chatDbInitialized = false;
const processedIncomingMessageIds = new Set();
const processedIncomingMessageIdQueue = [];
const MAX_PROCESSED_INCOMING_IDS = 500;

const PROCESSED_LEDGER_EVENTS_KEY = 'processedLedgerEvents:v1';
const LEDGER_CHAT_CACHE_PREFIX = 'ledgerChatCache:';
const LEDGER_SYNC_ALL_ENTRIES_PREFIX = 'ledgerSyncAllEntries:';
const PARCHII_ACTION_QUEUE_KEY = 'parchiiActionQueue:v1';
const DEVICE_CONTACTS_CACHE_KEY = 'ledgerDeviceContacts';
const FCM_TOKEN_KEY = 'fcmToken';
const FCM_TOKEN_LAST_SYNC_KEY = 'fcmTokenLastSync';
const FCM_TOKEN_LAST_SYNC_AT_KEY = 'fcmTokenLastSyncAt';
const FCM_SYNC_DEDUPE_WINDOW_MS = 2 * 60 * 60 * 1000;
const PLACEHOLDER_CONTACT_NAMES = new Set(['contact', 'app user', 'user']);

const normalizeValidContactName = value => {
  const raw = String(value || '').trim();
  if (!raw) {
    return '';
  }
  if (PLACEHOLDER_CONTACT_NAMES.has(raw.toLowerCase())) {
    return '';
  }
  return raw;
};

const normalizePhoneForLookup = value => {
  if (!value) return '';
  const digits = String(value).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length > 10) return digits.slice(-10);
  if (digits.length < 8) return '';
  return digits;
};

const normalizeIncomingMessageId = (remoteMessage, data) => {
  const directId = String(
    data?.messageId || data?.message_id || data?.id || remoteMessage?.messageId || '',
  ).trim();
  if (directId) {
    return directId;
  }

  const conversationId = String(data?.conversationId || data?.conversation_id || '').trim();
  const senderId = String(data?.senderId || data?.sender_id || '').trim();
  const timestamp = Number.parseInt(
    String(data?.timestamp || remoteMessage?.sentTime || Date.now()),
    10,
  );
  const text = String(data?.messageText || data?.message_text || '').slice(0, 40);

  return `fcm_${conversationId}_${senderId}_${timestamp}_${text}`;
};

const markIncomingMessageProcessed = messageId => {
  if (!messageId) {
    return;
  }

  processedIncomingMessageIds.add(messageId);
  processedIncomingMessageIdQueue.push(messageId);

  if (processedIncomingMessageIdQueue.length > MAX_PROCESSED_INCOMING_IDS) {
    const oldest = processedIncomingMessageIdQueue.shift();
    if (oldest) {
      processedIncomingMessageIds.delete(oldest);
    }
  }
};

const hasIncomingMessageBeenProcessed = messageId => {
  if (!messageId) {
    return false;
  }
  return processedIncomingMessageIds.has(messageId);
};

export const resetMessagingServiceDatabaseState = () => {
  chatDbInitialized = false;
  clearTimeout(deliveryRetryTimer);
  deliveryRetryTimer = null;
  processedIncomingMessageIds.clear();
  processedIncomingMessageIdQueue.length = 0;
};

const ensureChatDatabaseInitialized = () => {
  if (chatDbInitialized) {
    return;
  }
  try {
    initChatDatabase();
    chatDbInitialized = true;
  } catch (error) {
    chatDbInitialized = false;
    throw error;
  }
};

const emitIncomingChatUpdate = normalizedData => {
  chatStore.emitIncomingMessage(normalizedData);
  incomingMessageListeners.forEach(listener => {
    try {
      listener(normalizedData);
    } catch (listenerError) {
      console.error('Incoming message listener error:', listenerError);
    }
  });
};

const logChatLatency = (stage, payload = {}) => {
  if (!__DEV__) {
    return;
  }
  console.log(`[CHAT_LATENCY][${stage}]`, payload);
};

const applyIncomingChatMessage = async ({
  conversationId,
  senderId,
  senderName = '',
  senderPhone = '',
  contactRecordId = '',
  messageId,
  messageText = '',
  messageType = 'text',
  imageUri = null,
  mediaDurationMs = 0,
  mediaSizeBytes = 0,
  transactionRequestData = null,
  replyToMessageId = null,
  replyToText = null,
  replyToSenderId = null,
  replyToMessageType = null,
  timestamp = Date.now(),
  skipNotification = false,
  data = {},
}) => {
  const applyStartedAt = Date.now();
  const convId = String(conversationId || '').trim();
  const incomingSenderId = String(senderId || '').trim();
  const incomingMessageId = String(messageId || '').trim();
  if (!convId || !incomingSenderId || !incomingMessageId) {
    return {applied: false, reason: 'invalid'};
  }
  if (getMessageById(incomingMessageId)) {
    return {applied: false, reason: 'duplicate'};
  }

  const policy = evaluateIncomingMessage({
    conversationId: convId,
    contactRecordId: String(contactRecordId || '').trim(),
  });

  saveIncomingMessage({
    messageId: incomingMessageId,
    conversationId: convId,
    senderId: incomingSenderId,
    receiverId: auth().currentUser?.uid,
    messageText,
    messageType,
    imageUri,
    mediaDurationMs,
    mediaSizeBytes,
    transactionRequestData,
    replyToMessageId: replyToMessageId || null,
    replyToText: replyToText || null,
    replyToSenderId: replyToSenderId || null,
    replyToMessageType: replyToMessageType || null,
    timestamp,
    deliveryStatus: 'delivered',
    isRead: policy.markReadNow,
  }, policy);

  logChatLatency('LOCAL_APPLY', {
    messageId: incomingMessageId,
    conversationId: convId,
    senderId: incomingSenderId,
    applyMs: Date.now() - applyStartedAt,
    endToEndMs: Math.max(0, Date.now() - Number(timestamp || applyStartedAt)),
  });

  const normalizedData = {
    ...data,
    type: 'chat_message',
    messageId: incomingMessageId,
    conversationId: convId,
    senderId: incomingSenderId,
    senderName,
    messageText,
    timestamp,
  };
  emitIncomingChatUpdate(normalizedData);

  if (!skipNotification && policy.showNotification) {
    const senderCanonicalRecordId = incomingSenderId
      ? `app_${String(incomingSenderId).trim()}`
      : '';
    let resolvedNotificationSenderName = senderName || 'Contact';
    let resolvedNotificationContactRecordId = senderCanonicalRecordId;
    let resolvedNotificationPhotoURL = '';
    try {
      const resolvedIdentity = await resolveInitialContactIdentity({
        recordID: senderCanonicalRecordId,
        userId: incomingSenderId,
        senderName: senderName || 'Contact',
        conversationId: convId,
      });
      const resolvedName = normalizeValidContactName(
        resolvedIdentity?.savedName || resolvedIdentity?.displayName,
      );
      if (resolvedName) {
        resolvedNotificationSenderName = resolvedName;
      }
      const resolvedRecordId = String(resolvedIdentity?.recordID || '').trim();
      if (resolvedRecordId) {
        resolvedNotificationContactRecordId = resolvedRecordId;
      }
      resolvedNotificationPhotoURL = String(
        resolvedIdentity?.photoURL ||
          resolvedIdentity?.photo_url ||
          resolvedIdentity?.thumbnailPath ||
          getConversation(convId)?.other_user_photo ||
          (incomingSenderId ? getCachedUser(incomingSenderId)?.photo_url : '') ||
          '',
      ).trim();
    } catch (resolveIdentityError) {
      console.error('[CHAT_NOTIF_V2] resolve notification sender failed:', resolveIdentityError);
    }

    await upsertIncomingChatThreadNotification({
      conversationId: convId,
      senderId: incomingSenderId,
      senderPhone,
      senderName: resolvedNotificationSenderName,
      senderPhotoURL: resolvedNotificationPhotoURL,
      contactRecordId: resolvedNotificationContactRecordId,
      messageId: incomingMessageId,
      messageText,
      timestamp,
    });
  } else if (__DEV__ && policy.dismissNotification) {
    console.log('[NOTIF_SUPPRESS] Active conversation open, skipping chat notification', {
      conversationId: convId,
    });
  }

  // Display first, then keep the headless FCM task alive until the bounded
  // acknowledgement attempt finishes. Failure remains in the durable queue.
  await processPendingReceipts();

  return {
    applied: true,
    policy,
    normalizedData,
  };
};

// Shared SSOT for FCM, /inbox, and /pending-sync so incoming media always downloads before ack/save.
const resolveAndStoreIncomingChatMessage = async (
  data,
  {
    receiveStartedAt = Date.now(),
    skipNotification = false,
    skipContactUpsert = false,
  } = {},
) => {
  const messageId = String(data?.messageId || data?.message_id || '').trim();
  const conversationId = String(data?.conversationId || data?.conversation_id || '').trim();
  const senderId = String(data?.senderId || data?.sender_id || '').trim();
  const senderName = String(data?.senderName || data?.sender_name || '');
  const senderPhone = String(data?.senderPhone || data?.sender_phone || '').trim();
  const payloadContactRecordId = String(
    data?.contactRecordId || data?.contact_record_id || '',
  ).trim();
  const messageText = String(data?.messageText || data?.message_text || '');
  const messageType = String(data?.messageType || data?.message_type || 'text');
  const timestamp =
    Number.parseInt(String(data?.timestamp || Date.now()), 10) || Date.now();
  const receivingUid = auth().currentUser?.uid;

  if (
    !messageId ||
    !conversationId ||
    !senderId ||
    !receivingUid ||
    senderId === receivingUid ||
    !conversationId.split('_').includes(receivingUid)
  ) {
    return {applied: false, reason: 'invalid'};
  }

  if (inFlightIncomingMessageIds.has(messageId)) {
    return {applied: false, reason: 'in_flight'};
  }
  inFlightIncomingMessageIds.add(messageId);

  const incomingMediaId = String(data?.mediaId || '').trim();
  const isMediaType = messageType === 'image' || messageType === 'voice';
  const mediaMimeType = String(
    data?.mediaMimeType || (messageType === 'voice' ? 'audio/ogg' : 'image/jpeg'),
  );
  const mediaFolder = messageType === 'voice' ? CHAT_VOICE_DIR : CHAT_IMAGES_DIR;
  const mediaPrefix = messageType === 'voice' ? 'voice' : 'chat_img';

  let incomingResult = {applied: false, reason: 'skipped'};
  const optimisticContactRecordId = String(
    payloadContactRecordId || `app_${senderId}`,
  ).trim();

  try {
    const existingMessage = getMessageById(messageId);
    if (existingMessage) {
      if (isMediaType && incomingMediaId) {
        const hasLocalFile =
          Boolean(existingMessage.image_uri) &&
          (await mediaFileExists(existingMessage.image_uri));
        if (!hasLocalFile) {
          try {
            const healedUri = await downloadAndSaveMediaBlob({
              mediaId: incomingMediaId,
              mimeType: mediaMimeType,
              folder: mediaFolder,
              prefix: mediaPrefix,
            });
            if (healedUri) {
              updateMessage(messageId, {imageUri: healedUri});
              void ackMediaBlob(incomingMediaId);
              emitIncomingChatUpdate({
                type: 'media_hydrated',
                messageId,
                conversationId,
              });
            }
          } catch (err) {
            console.warn(
              '[CHAT_MEDIA] Failed to heal missing incoming media:',
              err?.message || err,
            );
            return {applied: false, reason: 'media_heal_failed'};
          }
        } else {
          void ackMediaBlob(incomingMediaId);
        }
      }
      if (existingMessage.receiver_id === receivingUid) {
        await sendDeliveryReceipt(
          senderId,
          messageId,
          existingMessage.is_read ? 'read' : 'delivered',
        );
      }
      console.log('Duplicate message skipped (db):', messageId);
      return {applied: false, reason: 'duplicate'};
    }

    let resolvedIncomingImageUri = data?.imageUri || data?.image_uri || null;
    if (isMediaType && incomingMediaId) {
      try {
        resolvedIncomingImageUri = await downloadAndSaveMediaBlob({
          mediaId: incomingMediaId,
          mimeType: mediaMimeType,
          folder: mediaFolder,
          prefix: mediaPrefix,
        });
      } catch (err) {
        console.warn(
          '[CHAT_MEDIA] Failed to download incoming media, deferring delivery ack:',
          err?.message || err,
        );
        return {applied: false, reason: 'media_download_failed'};
      }
    }

    incomingResult = await applyIncomingChatMessage({
      conversationId,
      senderId,
      senderName,
      senderPhone,
      contactRecordId: optimisticContactRecordId,
      messageId,
      messageText,
      messageType,
      imageUri: resolvedIncomingImageUri,
      mediaDurationMs: Number(data?.mediaDurationMs || 0),
      mediaSizeBytes: Number(data?.mediaSizeBytes || 0),
      transactionRequestData:
        data?.transactionRequestData || data?.transaction_request_data || null,
      replyToMessageId:
        String(data?.replyToMessageId || data?.reply_to_message_id || '').trim() || null,
      replyToText:
        String(data?.replyToText || data?.reply_to_text || '').trim() || null,
      replyToSenderId:
        String(data?.replyToSenderId || data?.reply_to_sender_id || '').trim() || null,
      replyToMessageType:
        String(data?.replyToMessageType || data?.reply_to_message_type || '').trim() || null,
      timestamp,
      skipNotification,
      data,
    });

    logChatLatency('HANDLE_COMPLETE', {
      messageId,
      conversationId,
      senderId,
      totalHandleMs: Date.now() - receiveStartedAt,
      endToEndMs: Math.max(0, Date.now() - timestamp),
    });

    if (incomingResult?.applied) {
      if (isMediaType && incomingMediaId) {
        void ackMediaBlob(incomingMediaId);
      }
      markIncomingMessageProcessed(messageId);
      DeviceEventEmitter.emit('ledger:chatActivity', {
        contactRecordId: optimisticContactRecordId,
        userId: senderId,
        timestamp,
      });
    }
  } finally {
    inFlightIncomingMessageIds.delete(messageId);
  }

  if (incomingResult?.applied && !skipContactUpsert) {
    void (async () => {
      try {
        const upsertedContact = await upsertLedgerContactByUser(
          senderId,
          senderName || 'Contact',
          {
            autoAdded: true,
            silent: true,
            senderPhone,
            phoneCandidates: [senderPhone],
          },
        );
        if (upsertedContact?.changed && upsertedContact?.contact) {
          DeviceEventEmitter.emit('ledger:addContact', upsertedContact.contact);
        }
      } catch (upsertError) {
        console.error('Failed to finish incoming contact upsert:', upsertError);
      }
    })();
  }

  return incomingResult;
};

/**
 * Get Firebase auth token
 */
const getAuthToken = async (expectedOwner = null) => {
  const currentUser = auth().currentUser;
  if (!currentUser) {
    throw new Error('User not authenticated');
  }
  const owner = expectedOwner || currentUser.uid;
  if (!isComposerOwnerCurrent(owner)) throw new Error('Session changed');
  const token = await getVerifiedAuthToken(owner);
  if (!isComposerOwnerCurrent(owner)) throw new Error('Session changed');
  return token;
};

const waitMs = ms => new Promise(resolve => setTimeout(resolve, ms));

const maskTokenForLog = token =>
  token && token.length > 16 ? `${token.substring(0, 10)}...${token.substring(token.length - 6)}` : token || 'null';

const getStoredSyncMeta = async () => {
  const pairs = await AsyncStorage.multiGet([
    FCM_TOKEN_KEY,
    FCM_TOKEN_LAST_SYNC_KEY,
    FCM_TOKEN_LAST_SYNC_AT_KEY,
  ]);
  const data = Object.fromEntries(pairs);
  return {
    localToken: String(data[FCM_TOKEN_KEY] || ''),
    syncedToken: String(data[FCM_TOKEN_LAST_SYNC_KEY] || ''),
    syncedAt: Number.parseInt(String(data[FCM_TOKEN_LAST_SYNC_AT_KEY] || '0'), 10) || 0,
  };
};

const markTokenSyncSuccess = async fcmToken => {
  const now = String(Date.now());
  await AsyncStorage.multiSet([
    [FCM_TOKEN_KEY, String(fcmToken || '')],
    [FCM_TOKEN_LAST_SYNC_KEY, String(fcmToken || '')],
    [FCM_TOKEN_LAST_SYNC_AT_KEY, now],
  ]);
};

const setLocalToken = async fcmToken => {
  await AsyncStorage.setItem(FCM_TOKEN_KEY, String(fcmToken || ''));
};

const syncFcmTokenToBackend = async (fcmToken, reason = 'unknown') => {
  const token = await getAuthToken();
  const currentUser = auth().currentUser;
  const firebaseUid = currentUser?.uid;
  const displayName = currentUser?.displayName || 'User';

  if (!firebaseUid || !fcmToken) {
    return false;
  }

  const primaryResp = await fetch(`${API_URL}/users/update-fcm-token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      fcmToken,
      reason,
      platform: Platform.OS,
      // Lets the backend tell app versions apart (older builds send nothing).
      appVersion: String(NativeModules?.VersionInfo?.versionName || '') || undefined,
    }),
  });

  if (primaryResp.ok) {
    await markTokenSyncSuccess(fcmToken);
    return true;
  }

  // Fallback to keep compatibility with existing backend flows.
  const fallbackResp = await fetch(`${API_URL}/auth/update-profile`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      firebaseUid,
      displayName,
      fcmToken,
    }),
  });

  if (fallbackResp.ok) {
    await markTokenSyncSuccess(fcmToken);
    return true;
  }

  return false;
};

const scheduleTokenRecovery = (reason = 'retry', delayMs = 30000) => {
  if (tokenRecoveryTimer) {
    clearTimeout(tokenRecoveryTimer);
  }

  tokenRecoveryTimer = setTimeout(() => {
    tokenRecoveryTimer = null;
    ensureValidFcmToken({ reason: `${reason}:timer`, forceRotateIfNeeded: true });
  }, Math.max(5000, delayMs));
};

const getNetworkSnapshot = async () => {
  try {
    const NetInfo = require('@react-native-community/netinfo');
    const state = await NetInfo.fetch();
    return {
      type: state?.type || 'unknown',
      isConnected: state?.isConnected,
      isInternetReachable: state?.isInternetReachable,
      details: state?.details || null,
    };
  } catch (error) {
    return {
      error: String(error?.message || error || 'netinfo_unavailable'),
    };
  }
};

const captureFcmDiagnostics = async ({reason, stage, error}) => {
  const currentUser = auth().currentUser;
  const network = await getNetworkSnapshot();
  const localMeta = await getStoredSyncMeta().catch(() => ({
    localToken: '',
    syncedToken: '',
    syncedAt: 0,
  }));

  let permissionStatus = 'unknown';
  try {
    const status = await messaging().hasPermission();
    permissionStatus = String(status);
  } catch (permError) {
    permissionStatus = `error:${String(permError?.message || permError)}`;
  }

  return {
    reason,
    stage,
    platform: Platform.OS,
    platformVersion: Platform.Version,
    appState: AppState.currentState,
    userSignedIn: Boolean(currentUser?.uid),
    firebaseUid: String(currentUser?.uid || ''),
    isDeviceRegisteredForRemoteMessages: Boolean(
      messaging()?.isDeviceRegisteredForRemoteMessages
    ),
    permissionStatus,
    tokenMeta: {
      localTokenMasked: maskTokenForLog(localMeta?.localToken),
      syncedTokenMasked: maskTokenForLog(localMeta?.syncedToken),
      syncedAt: localMeta?.syncedAt || 0,
    },
    network,
    error: {
      code: String(error?.code || ''),
      message: String(error?.message || error || ''),
      name: String(error?.name || ''),
      nativeErrorCode: String(error?.nativeErrorCode || ''),
      stackTop: String(error?.stack || '').split('\n').slice(0, 2).join(' | '),
    },
    timestamp: Date.now(),
  };
};

/**
 * Request notification permissions from user
 */
export const requestNotificationPermission = async () => {
  try {
    const authStatus = await messaging().requestPermission();
    const enabled =
      authStatus === messaging.AuthorizationStatus.AUTHORIZED ||
      authStatus === messaging.AuthorizationStatus.PROVISIONAL;

    if (enabled) {
      const fcmToken = await messaging().getToken();
      console.log('FCM Token:', fcmToken);
      return fcmToken;
    }

    console.log('Notification permission denied');
    return null;
  } catch (error) {
    console.error('Error requesting notification permission:', error);
    return null;
  }
};


export const subscribeToIncomingMessages = (listener) => {
  incomingMessageListeners.add(listener);
  return () => {
    incomingMessageListeners.delete(listener);
  };
};

const parseJsonResponseSafely = async response => {
  const raw = await response.text();
  if (!raw) {
    return {};
  }
  try {
    return JSON.parse(raw);
  } catch {
    return {message: raw};
  }
};

const normalizeBackendMessage = value =>
  String(value || '')
    .trim()
    .toLowerCase();

const normalizeBackendCode = value =>
  String(value || '')
    .trim()
    .toUpperCase();

const isReceiverUnavailableMessage = message =>
  normalizeBackendMessage(message).includes('receiver not found') ||
  normalizeBackendMessage(message).includes('receiver unavailable');

const isExplicitReceiverUnavailable = payload =>
  normalizeBackendCode(payload?.code) === 'RECEIVER_UNAVAILABLE' ||
  isReceiverUnavailableMessage(payload?.message || payload?.error || payload?.note);

const buildReceiverUnavailableError = (message = 'Receiver unavailable', extra = {}) => {
  const error = new Error(message);
  error.code = 'RECEIVER_UNAVAILABLE';
  Object.assign(error, extra);
  return error;
};

// Retry execution is bounded and active only while the app is foregrounded.
// Android persistent background scheduling is integrated in the next stage.
const scheduleDeliveryRetry = () => {
  if (deliveryRetryTimer || AppState.currentState !== 'active' || !auth().currentUser) return;
  const uid = auth().currentUser.uid;
  const nextAt = getNextDeliveryRetryAt(uid);
  if (nextAt === null) return;
  const delayMs = Math.max(10_000, Math.min(300_000, nextAt - Date.now()));
  deliveryRetryTimer = setTimeout(() => {
    deliveryRetryTimer = null;
    if (AppState.currentState !== 'active' || !auth().currentUser) return;
    void processPendingMessages().catch(error => console.error('Message retry failed:', error));
    void processPendingReceipts().catch(error => console.error('Receipt retry failed:', error));
  }, delayMs);
};

const transmitQueuedMessage = async (messageId, receiverId, payload, ownerUid) => {
  const saved = getMessageById(messageId);
  if (!saved) {
    removeMessageFromQueue(messageId);
    return true;
  }
  if (saved?.sender_id === ownerUid && ['delivered', 'read'].includes(saved.delivery_status)) {
    removeMessageFromQueue(messageId);
    return true;
  }
  const token = await getAuthToken(ownerUid);
  if (auth().currentUser?.uid !== ownerUid) throw new Error('Session changed');
  // A user may delete the queued row while token acquisition is in progress.
  const current = getMessageById(messageId);
  if (!current || ['delivered', 'read'].includes(current.delivery_status)) {
    removeMessageFromQueue(messageId);
    return true;
  }
  const normalizedMediaType = String(payload?.messageType || 'text').toLowerCase();
  const resolvedMediaId = String(payload?.mediaId || messageId).trim();
  if ((normalizedMediaType === 'image' || normalizedMediaType === 'voice') && payload?.imageUri) {
    await uploadMediaBlob({
      mediaId: resolvedMediaId,
      storedPath: payload.imageUri,
      receiverId,
      conversationId: String(payload?.conversationId || ''),
      mimeType:
        payload?.mediaMimeType ||
        guessMimeTypeFromPath(
          payload.imageUri,
          normalizedMediaType === 'voice' ? 'audio/ogg' : 'image/jpeg',
        ),
    });
  }
  const {response, body} = await deliveryFetch(`${API_URL}/messages/send`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
    body: JSON.stringify({
      ...payload,
      mediaId: ['image', 'voice'].includes(normalizedMediaType) ? resolvedMediaId : '',
      receiverId,
      senderId: ownerUid,
      messageId,
      protocolVersion: 2,
    }),
  });
  if (auth().currentUser?.uid !== ownerUid) throw new Error('Session changed');
  if (!response.ok && isExplicitReceiverUnavailable(body)) {
    updateMessageStatus(messageId, 'failed');
    removeMessageFromQueue(messageId);
    throw buildReceiverUnavailableError('Receiver unavailable', {responseData: body, receiverId});
  }
  if (response.status === 403 || normalizeBackendCode(body?.code) === 'USER_BLOCKED') {
    updateMessageStatus(messageId, 'failed');
    removeMessageFromQueue(messageId);
    const err = new Error(body?.message || 'Messaging unavailable because contact is blocked');
    err.status = 403;
    err.code = 'USER_BLOCKED';
    throw err;
  }
  const status = String(body?.status || '').toLowerCase();
  if (!response.ok || body?.success !== true || !['accepted', 'pushed', 'delivered', 'read'].includes(status)) {
    const err = new Error(body?.message || body?.error || `Delivery response ${response.status}`);
    err.status = response.status;
    throw err;
  }
  // The current backend has no persistent delivery worker. Keep an accepted-only
  // message locally until push succeeds; do not trust its queued flag as handoff.
  if (body.durable !== true && (body.queued === true || status === 'accepted')) {
    updateMessageStatus(messageId, 'queued');
    return false;
  }
  updateMessageStatus(messageId, status === 'read' ? 'read' : status === 'delivered' ? 'delivered' : 'sent');
  removeMessageFromQueue(messageId);
  emitIncomingChatUpdate({type: 'message_status_update', messageId, conversationId: payload.conversationId, status});
  return true;
};

export const sendMessageToUser = async (receiverId, messageData) => {
  const {onPersisted, expectedSenderId, ...wireData} = messageData;
  const ownerUid = auth().currentUser?.uid;
  if (!ownerUid) throw new Error('User not authenticated');
  if (!isComposerOwnerCurrent(ownerUid)) throw new Error('Session changed');
  if (expectedSenderId && expectedSenderId !== ownerUid) {
    throw new Error('Composer session changed');
  }
  if (expectedSenderId && messageData.conversationId !== [ownerUid, receiverId].sort().join('_')) {
    throw new Error('Composer conversation changed');
  }
  ensureChatDatabaseInitialized();
  const messageId = messageData.messageId || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
  const timestamp = Number(messageData.timestamp) || Date.now();
  const payload = {...wireData, messageId, senderId: ownerUid, receiverId, timestamp};
  const existing = getMessageById(messageId);
  if (existing && (existing.sender_id !== ownerUid || existing.receiver_id !== receiverId ||
    existing.conversation_id !== messageData.conversationId || existing.message_text !== messageData.messageText)) {
    throw new Error('Message identity mismatch');
  }
  if (existing && (activeMessageSends.has(messageId) ||
    ['sent', 'accepted', 'pushed', 'delivered', 'read'].includes(existing.delivery_status))) {
    if (onPersisted) await onPersisted(messageId);
    return messageId;
  }
  activeMessageSends.add(messageId);
  try {
    // A disk/transaction failure is reported to the caller, never converted into
    // a phantom queued message that was not actually saved.
    if (!existing) saveOutgoingMessage({
      ...payload,
      deliveryStatus: 'sending',
      isRead: 0,
    }, payload);
    else if (existing.delivery_status === 'failed') requeueOutgoingMessage(messageId, receiverId, payload);
    // Only a committed outbox row can release the native handoff snapshot.
    if (onPersisted) await onPersisted(messageId);
    DeviceEventEmitter.emit('ledger:chatActivity', {
      contactRecordId: String(messageData.contactRecordId || ''), userId: receiverId, timestamp,
    });
    try {
      await transmitQueuedMessage(messageId, receiverId, payload, ownerUid);
    } catch (error) {
      if (error?.code === 'RECEIVER_UNAVAILABLE' || error?.code === 'USER_BLOCKED') throw error;
      updateMessageStatus(messageId, 'queued');
    }
    return messageId;
  } finally {
    activeMessageSends.delete(messageId);
    scheduleDeliveryRetry();
  }
};

export const ensureValidFcmToken = async ({
  reason = 'init',
  forceRotateIfNeeded = true,
  background = false,
} = {}) => {
  if (tokenHealInFlight) {
    return null;
  }

  const currentUser = auth().currentUser;
  if (!currentUser) {
    return null;
  }

  tokenHealInFlight = true;
  try {
    // Fast-path: on background/app_active wakes, check recent sync meta BEFORE calling
    // requestPermission() or getToken().
    if (reason !== 'init') {
      const meta = await getStoredSyncMeta();
      if (meta.syncedToken && Date.now() - meta.syncedAt < FCM_SYNC_DEDUPE_WINDOW_MS) {
        return meta.syncedToken;
      }
    }

    await messaging().requestPermission();
    let lastTokenError = null;
    let obtainedLiveToken = false;

    const syncIfNeeded = async (candidateToken, sourceLabel) => {
      const fcmToken = String(candidateToken || '').trim();
      if (!fcmToken) {
        return false;
      }

      await setLocalToken(fcmToken);
      const meta = await getStoredSyncMeta();
      const sameAsSynced = meta.syncedToken && meta.syncedToken === fcmToken;
      const freshSync = sameAsSynced && Date.now() - meta.syncedAt < FCM_SYNC_DEDUPE_WINDOW_MS;
      if (freshSync) {
        console.log(`[FCM] token already synced recently (${sourceLabel})`, maskTokenForLog(fcmToken));
        return true;
      }

      const saved = await syncFcmTokenToBackend(fcmToken, reason);
      if (saved) {
        console.log(`[FCM] backend token sync ok (${sourceLabel})`, {
          token: maskTokenForLog(fcmToken),
          reason,
          background,
          sourceLabel,
        });
      } else {
        console.warn(`[FCM] backend token sync failed (${sourceLabel})`, {
          token: maskTokenForLog(fcmToken),
          reason,
          background,
          sourceLabel,
        });
      }
      return saved;
    };

    const quickTryDelays = [0, 1200, 2500];
    for (let i = 0; i < quickTryDelays.length; i += 1) {
      if (quickTryDelays[i] > 0) {
        await waitMs(quickTryDelays[i]);
      }
      let token = null;
      try {
        token = await messaging().getToken();
      } catch (attemptError) {
        lastTokenError = attemptError;
        console.warn(
          `[FCM] getToken attempt ${i + 1} failed:`,
          attemptError?.code || '',
          attemptError?.message || attemptError
        );
        continue;
      }
      if (token) {
        obtainedLiveToken = true;
      }
      if (await syncIfNeeded(token, `getToken:${i + 1}`)) {
        console.log('[FCM] live token fetched', {
          token: maskTokenForLog(token),
          attempt: i + 1,
          reason,
        });
        return token;
      }
      // Backend sync failed for a valid live token — do not hammer or rotate the token.
      if (obtainedLiveToken) {
        break;
      }
    }

    // Only rotate FCM token when getToken() itself failed — never destroy a valid token due to HTTP errors.
    if (forceRotateIfNeeded && !obtainedLiveToken) {
      try {
        await messaging().deleteToken();
        await waitMs(1200);
        const rotatedToken = await messaging().getToken();
        if (await syncIfNeeded(rotatedToken, 'rotate:getToken')) {
          console.log('[FCM] rotated live token fetched', {
            token: maskTokenForLog(rotatedToken),
            reason,
          });
          return rotatedToken;
        }
      } catch (rotateError) {
        lastTokenError = rotateError;
        console.warn('[FCM] token rotate attempt failed:', rotateError?.message || rotateError);
      }
    }

    console.warn('[FCM] unable to obtain/sync token now; scheduling recovery retry');
    const diag = await captureFcmDiagnostics({
      reason,
      stage: 'token-unavailable',
      error: lastTokenError,
    });
    console.warn('[FCM][DIAG]', JSON.stringify(diag));
    if (!background) {
      scheduleTokenRecovery(reason, 30000);
    }
    return null;
  } catch (error) {
    console.error('[FCM] ensure token failed:', error?.message || error);
    const diag = await captureFcmDiagnostics({
      reason,
      stage: 'ensure-token-catch',
      error,
    });
    console.error('[FCM][DIAG]', JSON.stringify(diag));
    if (!background) {
      scheduleTokenRecovery(reason, 45000);
    }
    return null;
  } finally {
    tokenHealInFlight = false;
  }
};

export const syncPendingMessagesForConversation = async ({
  conversationId,
  sinceTimestamp = 0,
  limit = 100,
} = {}) => {
  const convId = String(conversationId || '').trim();
  if (!convId) {
    return {synced: 0};
  }

  try {
    const token = await getAuthToken();
    const query = new URLSearchParams({
      conversationId: convId,
      sinceTimestamp: String(Math.max(0, Number(sinceTimestamp) || 0)),
      limit: String(Math.min(200, Math.max(1, Number(limit) || 100))),
    }).toString();

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const response = await fetch(`${API_URL}/messages/pending-sync?${query}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const responseData = await parseJsonResponseSafely(response);
    if (!response.ok) {
      throw new Error(String(responseData?.message || responseData?.error || `HTTP ${response.status}`));
    }

    const messages = Array.isArray(responseData?.messages) ? responseData.messages : [];
    if (!messages.length) {
      return {synced: 0};
    }

    let synced = 0;
    for (const message of messages) {
      const messageId = String(message?.messageId || '').trim();
      if (!messageId) {
        continue;
      }

      const result = await resolveAndStoreIncomingChatMessage(
        {
          ...message,
          conversationId: convId,
          messageId,
        },
        {
          skipNotification: true,
          skipContactUpsert: true,
        },
      );
      if (result?.applied) {
        synced += 1;
      }
    }

    return {synced};
  } catch (error) {
    console.error('[PENDING_SYNC] Failed to sync pending messages:', error?.message || error);
    return {synced: 0, error: String(error?.message || error)};
  }
};

/**
 * Handle incoming FCM messages (foreground & background)
 */
const readLedgerContacts = async () => {
  try {
    return await readStoredLedgerContacts();
  } catch (error) {
    console.error('Failed to read ledger contacts:', error);
    return [];
  }
};

// Merge-save through the Ledger list store: contacts are added or updated,
// never removed, and an id change carries the contact's entries with it.
const writeLedgerContacts = async contacts => {
  try {
    await saveLedgerContacts(contacts);
  } catch (error) {
    console.error('Failed to write ledger contacts:', error);
  }
};

const findLedgerRecordIdFromChatCache = async sourceUserId => {
  try {
    const expectedId = String(sourceUserId || '');
    if (!expectedId) {
      return null;
    }

    const keys = await AsyncStorage.getAllKeys();
    const cacheKeys = keys.filter(key => key.startsWith(LEDGER_CHAT_CACHE_PREFIX));
    if (!cacheKeys.length) {
      return null;
    }

    const pairs = await AsyncStorage.multiGet(cacheKeys);
    for (const [key, raw] of pairs) {
      if (!raw) {
        continue;
      }

      try {
        const parsed = JSON.parse(raw);
        const cachedUserId = String(parsed?.userId || parsed?.firebaseUid || '');
        if (cachedUserId && cachedUserId === expectedId) {
          return String(key).slice(LEDGER_CHAT_CACHE_PREFIX.length);
        }
      } catch {
        // Ignore malformed cache entries.
      }
    }
  } catch (error) {
    console.error('Failed to resolve ledger record from chat cache:', error);
  }

  return null;
};

const resolveLedgerContactRecordId = async (sourceUserId, sourceName = 'App User') => {
  const contacts = await readLedgerContacts();
  const sourceId = derivePeerUserId({userId: sourceUserId});
  const canonicalRecordId = deriveCanonicalRecordId({userId: sourceId});
  const normalizedSourceName = normalizeValidContactName(sourceName);
  if (!sourceId) return null;

  const existing = contacts.find(item => derivePeerUserId(item) === sourceId);
  if (existing?.recordID) {
    if (String(existing.recordID) === canonicalRecordId) {
      return canonicalRecordId;
    }
    const next = contacts.map(item => {
      if (item !== existing) {
        return item;
      }
      return {
        ...item,
        recordID: canonicalRecordId,
        userId: sourceId,
        firebaseUid: sourceId,
        appInstallState: normalizeInstallState(item?.appInstallState),
        isAppUser: 1,
        displayName: normalizeValidContactName(item?.displayName) || normalizedSourceName || '',
      };
    });
    await writeLedgerContacts(next);
    return canonicalRecordId;
  }

  const mappedRecordId = await findLedgerRecordIdFromChatCache(sourceId);
  if (mappedRecordId) {
    const mappedIdx = contacts.findIndex(item => {
      const recordId = String(item?.recordID || '');
      return recordId === mappedRecordId || recordId === canonicalRecordId;
    });
    if (mappedIdx >= 0) {
      const existingValidName = normalizeValidContactName(contacts[mappedIdx]?.displayName);
      contacts[mappedIdx] = {
        ...contacts[mappedIdx],
        recordID: canonicalRecordId,
        userId: sourceId,
        firebaseUid: sourceId,
        appInstallState: normalizeInstallState(contacts[mappedIdx]?.appInstallState),
        isAppUser: 1,
        displayName: existingValidName || normalizedSourceName || '',
      };
    } else {
      contacts.push({
        recordID: canonicalRecordId,
        displayName: normalizedSourceName || '',
        givenName: '',
        familyName: '',
        phoneNumbers: [],
        isAppUser: 1,
        userId: sourceId,
        firebaseUid: sourceId,
        appInstallState: 'installed',
      });
    }
    await writeLedgerContacts(contacts);
    return canonicalRecordId;
  }

  const recordID = canonicalRecordId;
  contacts.push({
    recordID,
    displayName: normalizedSourceName || '',
    givenName: '',
    familyName: '',
    phoneNumbers: [],
    isAppUser: 1,
    userId: sourceId,
    firebaseUid: sourceId,
    appInstallState: 'installed',
  });
  await writeLedgerContacts(contacts);
  return recordID;
};

const resolveNameFromChatCache = async (contact = {}) => {
  const recordId = String(contact?.recordID || '').trim();
  const explicitUserId = String(contact?.userId || contact?.firebaseUid || '').trim();
  const inferredUserId =
    explicitUserId || (recordId.startsWith('app_') ? recordId.slice(4).trim() : '');
  const keyCandidates = [recordId, inferredUserId ? `app_${inferredUserId}` : '']
    .filter(Boolean)
    .map(key => `${LEDGER_CHAT_CACHE_PREFIX}${key}`);

  if (!keyCandidates.length) {
    return '';
  }

  try {
    const pairs = await AsyncStorage.multiGet(Array.from(new Set(keyCandidates)));
    for (const [, raw] of pairs) {
      if (!raw) {
        continue;
      }
      try {
        const parsed = JSON.parse(raw);
        const candidate = normalizeValidContactName(parsed?.displayName);
        if (candidate) {
          return candidate;
        }
      } catch {
        // Ignore malformed cache data.
      }
    }
  } catch (error) {
    console.error('Failed to resolve contact name from chat cache:', error);
  }

  return '';
};

const resolveNameFromDeviceContactsByPhones = async phoneCandidates => {
  const normalizedPhoneSet = new Set(
    (Array.isArray(phoneCandidates) ? phoneCandidates : [])
      .map(phone => normalizePhoneForLookup(phone))
      .filter(Boolean),
  );

  if (!normalizedPhoneSet.size) {
    return '';
  }

  try {
    const raw = await AsyncStorage.getItem(DEVICE_CONTACTS_CACHE_KEY);
    const contacts = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(contacts) || !contacts.length) {
      return '';
    }

    for (const item of contacts) {
      const deviceName = normalizeValidContactName(
        item?.displayNameComputed ||
          item?.displayName ||
          [item?.givenName, item?.familyName].filter(Boolean).join(' ').trim(),
      );
      if (!deviceName) {
        continue;
      }

      const phones = [
        item?.phoneComputed,
        ...(Array.isArray(item?.phoneNumbers) ? item.phoneNumbers.map(entry => entry?.number) : []),
      ];
      const matched = phones.some(phone => normalizedPhoneSet.has(normalizePhoneForLookup(phone)));
      if (matched) {
        return deviceName;
      }
    }
  } catch (error) {
    console.error('Failed to resolve contact name from cached device contacts:', error);
  }

  return '';
};

const migrateLedgerContactPlaceholders = async () => {
  try {
    if ((await AsyncStorage.getItem(PLACEHOLDER_MIGRATION_DONE_KEY)) === '1') {
      return;
    }
  } catch {
    // Continue migration if AsyncStorage read fails.
  }
  const contacts = await readLedgerContacts();
  if (!Array.isArray(contacts) || contacts.length === 0) {
    return;
  }

  const bestNameByUserId = new Map();
  contacts.forEach(item => {
    const userId = String(item?.userId || item?.firebaseUid || '').trim();
    const validName = normalizeValidContactName(item?.displayName);
    if (userId && validName && !bestNameByUserId.has(userId)) {
      bestNameByUserId.set(userId, validName);
    }
  });

  let changed = false;
  const nextContacts = [];
  for (const item of contacts) {
    const recordID = String(item?.recordID || '').trim();
    const explicitUserId = String(item?.userId || item?.firebaseUid || '').trim();
    const inferredUserId =
      explicitUserId || (recordID.startsWith('app_') ? recordID.slice(4).trim() : '');

    const currentValidName = normalizeValidContactName(item?.displayName);
    const mappedValidName = inferredUserId ? bestNameByUserId.get(inferredUserId) || '' : '';
    const cacheValidName =
      !currentValidName && !mappedValidName ? await resolveNameFromChatCache(item) : '';
    const resolvedName = currentValidName || mappedValidName || cacheValidName || '';

    const nextItem = {
      ...item,
      userId: inferredUserId || '',
      isAppUser:
        item?.isAppUser === true ||
        Number(item?.isAppUser) === 1 ||
        Boolean(inferredUserId) ||
        recordID.startsWith('app_')
          ? 1
          : 0,
      displayName: resolvedName,
    };

    if (
      String(item?.displayName || '').trim() !== nextItem.displayName ||
      String(item?.userId || '').trim() !== nextItem.userId ||
      (item?.isAppUser === true || Number(item?.isAppUser) === 1 ? 1 : 0) !==
        nextItem.isAppUser
    ) {
      changed = true;
    }

    if (inferredUserId && resolvedName && !bestNameByUserId.has(inferredUserId)) {
      bestNameByUserId.set(inferredUserId, resolvedName);
    }
    nextContacts.push(nextItem);
  }

  if (changed) {
    await writeLedgerContacts(nextContacts);
  }
  await AsyncStorage.setItem(PLACEHOLDER_MIGRATION_DONE_KEY, '1').catch(() => {});
};

const ensureConversationForLedgerEvent = async (
  sourceUserId,
  sourceName,
  contactRecordId = '',
) => {
  const peerUserId = String(sourceUserId || '').trim();
  if (!peerUserId) {
    return '';
  }

  const selfUserId = String(
    auth().currentUser?.uid || (await AsyncStorage.getItem('firebaseUid')) || '',
  ).trim();
  if (!selfUserId || selfUserId === peerUserId) {
    return '';
  }

  try {
    initChatDatabase();
    const convId = createConversation(
      peerUserId,
      {
        userId: peerUserId,
        firebaseUid: peerUserId,
        displayName: normalizeValidContactName(sourceName) || '',
      },
      selfUserId,
    );

    if (convId) {
      const cachePayload = JSON.stringify({
        userId: peerUserId,
        firebaseUid: peerUserId,
        displayName: normalizeValidContactName(sourceName) || '',
        conversationId: convId,
      });
      const cacheKeys = [String(contactRecordId || '').trim(), `app_${peerUserId}`]
        .filter(Boolean)
        .map(recordId => `${LEDGER_CHAT_CACHE_PREFIX}${recordId}`);
      if (cacheKeys.length) {
        await AsyncStorage.multiSet(cacheKeys.map(key => [key, cachePayload]));
      }
    }

    return String(convId || '');
  } catch (error) {
    console.error('Failed to ensure conversation for ledger event:', error);
    return '';
  }
};

const upsertLedgerContactByUser = async (
  sourceUserId,
  sourceName = 'App User',
  options = {},
) => {
  const sourceId = String(sourceUserId || '').trim();
  if (!sourceId) {
    return {recordID: null, contact: null, changed: false};
  }

  const selfUserId = String(auth().currentUser?.uid || '').trim();
  if (selfUserId && sourceId === selfUserId) {
    return {recordID: null, contact: null, changed: false};
  }

  const contacts = await readLedgerContacts();
  const canonicalRecordId = 'app_' + sourceId;
  const targetRecordId = canonicalRecordId;

  const optionPhones = Array.from(
    new Set(
      (Array.isArray(options?.phoneCandidates) ? options.phoneCandidates : [options?.senderPhone || ''])
        .map(item => String(item || '').trim())
        .filter(Boolean),
    ),
  );
  const normalizedOptionPhones = optionPhones
    .map(phone => normalizePhoneForLookup(phone))
    .filter(Boolean);
  const optionPhoneSet = new Set(normalizedOptionPhones);

  let existingIndex = contacts.findIndex(item => {
    const sameUser = String(item?.userId || item?.firebaseUid || '').trim() === sourceId;
    if (sameUser) {
      return true;
    }
    const recordId = String(item?.recordID || '').trim();
    return recordId === targetRecordId;
  });

  if (existingIndex < 0) {
    const mappedRecordId = await findLedgerRecordIdFromChatCache(sourceId);
    if (mappedRecordId) {
      existingIndex = contacts.findIndex(
        item => String(item?.recordID || '').trim() === mappedRecordId,
      );
    }
  }

  if (existingIndex < 0 && optionPhoneSet.size > 0) {
    existingIndex = contacts.findIndex(item => {
      const existingUid = String(item?.userId || item?.firebaseUid || '').trim();
      if (existingUid && existingUid !== sourceId) {
        return false;
      }
      const phones = Array.isArray(item?.phoneNumbers) ? item.phoneNumbers : [];
      return phones.some(entry => {
        const normalized = normalizePhoneForLookup(entry?.number || entry);
        return normalized && optionPhoneSet.has(normalized);
      });
    });
  }

  const existing = existingIndex >= 0 ? contacts[existingIndex] : null;
  const existingPhoneNumbers = Array.isArray(existing?.phoneNumbers)
    ? existing.phoneNumbers.filter(item => String(item?.number || '').trim())
    : [];
  const existingPhoneSet = new Set(
    existingPhoneNumbers
      .map(item => normalizePhoneForLookup(item?.number))
      .filter(Boolean),
  );
  normalizedOptionPhones.forEach(phone => existingPhoneSet.add(phone));
  const mergedPhoneNumbers = Array.from(existingPhoneSet).map(number => ({number}));

  const existingValidName = normalizeValidContactName(existing?.displayName);
  const incomingValidName = normalizeValidContactName(sourceName);
  const localDeviceName =
    !existingValidName && optionPhones.length > 0
      ? await resolveNameFromDeviceContactsByPhones(optionPhones)
      : '';
  const chatCacheName = !existingValidName && !incomingValidName
    ? await resolveNameFromChatCache(existing || {recordID: targetRecordId, userId: sourceId})
    : '';
  const resolvedDisplayName =
    localDeviceName || existingValidName || incomingValidName || chatCacheName || '';
  const merged = {
    ...(existing || {}),
    recordID: targetRecordId,
    displayName: resolvedDisplayName,
    givenName: existing?.givenName || '',
    familyName: existing?.familyName || '',
    phoneNumbers: mergedPhoneNumbers,
    isAppUser: 1,
    userId: sourceId,
    appInstallState: 'installed',
  };

  const existingRecordID = String(existing?.recordID || '').trim();
  const existingDisplayName = normalizeValidContactName(existing?.displayName);
  const existingIsAppUser =
    existing?.isAppUser === true || Number(existing?.isAppUser) === 1 ? 1 : 0;
  const existingUserId = String(existing?.userId || existing?.firebaseUid || '').trim();
  const existingPhoneSignature = JSON.stringify(
    existingPhoneNumbers.map(item => normalizePhoneForLookup(item?.number)).filter(Boolean).sort(),
  );
  const mergedPhoneSignature = JSON.stringify(
    mergedPhoneNumbers.map(item => normalizePhoneForLookup(item?.number)).filter(Boolean).sort(),
  );

  const changed =
    !existing ||
    existingRecordID !== String(merged.recordID || '').trim() ||
    existingDisplayName !== normalizeValidContactName(merged.displayName) ||
    existingIsAppUser !== 1 ||
    existingUserId !== sourceId ||
    existingPhoneSignature !== mergedPhoneSignature;

  if (changed) {
    if (existingIndex >= 0) {
      contacts[existingIndex] = merged;
    } else {
      contacts.push(merged);
    }
    await writeLedgerContacts(contacts);
  }

  return {
    recordID: String(merged.recordID || ''),
    contact: {
      ...merged,
      autoAdded: options.autoAdded === true,
      silent: options.silent === true,
    },
    changed,
  };
};

const wasLedgerEventProcessed = async idempotencyKey => {
  try {
    const raw = await AsyncStorage.getItem(PROCESSED_LEDGER_EVENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return false;
    return parsed.includes(idempotencyKey);
  } catch {
    return false;
  }
};

const markLedgerEventProcessed = async idempotencyKey => {
  try {
    const raw = await AsyncStorage.getItem(PROCESSED_LEDGER_EVENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    const list = Array.isArray(parsed) ? parsed : [];
    if (!list.includes(idempotencyKey)) {
      list.push(idempotencyKey);
    }
    const trimmed = list.slice(-500);
    await AsyncStorage.setItem(PROCESSED_LEDGER_EVENTS_KEY, JSON.stringify(trimmed));
  } catch (error) {
    console.error('Failed to mark ledger event processed:', error);
  }
};

const isLedgerSyncEnabledForContact = async contactRecordId => {
  const recordId = String(contactRecordId || '').trim();
  if (!recordId) {
    return true;
  }
  try {
    const stored = await AsyncStorage.getItem(`${LEDGER_SYNC_ALL_ENTRIES_PREFIX}${recordId}`);
    return stored !== '0';
  } catch (error) {
    console.error('Failed to read sync entries preference:', error);
    return true;
  }
};

const decodeCanonicalOriginTxn = rawOriginTxnId => {
  const raw = String(rawOriginTxnId || '').trim();
  if (!raw || !raw.startsWith('canon#')) {
    return null;
  }
  const parts = raw.split('#');
  if (parts.length < 3) {
    return null;
  }
  let decodedSource = '';
  let decodedOrigin = '';
  try {
    decodedSource = decodeURIComponent(String(parts[1] || '')).trim();
    decodedOrigin = decodeURIComponent(String(parts.slice(2).join('#') || '')).trim();
  } catch (error) {
    return null;
  }
  if (!decodedSource || !decodedOrigin) {
    return null;
  }
  return {
    canonicalSourceUserId: decodedSource,
    canonicalOriginTxnId: decodedOrigin,
  };
};

const unpackOriginTxnIdEnvelope = rawOriginTxnId => {
  const raw = String(rawOriginTxnId || '').trim();
  if (!raw) {
    return {originTxnId: '', createdAt: 0};
  }
  const marker = '|ca=';
  const markerIndex = raw.lastIndexOf(marker);
  if (markerIndex <= 0) {
    return {originTxnId: raw, createdAt: 0};
  }
  const base = String(raw.slice(0, markerIndex) || '').trim();
  const createdAtRaw = String(raw.slice(markerIndex + marker.length) || '').trim();
  const createdAtValue = Number(createdAtRaw || 0);
  if (!base || !Number.isFinite(createdAtValue) || createdAtValue <= 0) {
    return {originTxnId: raw, createdAt: 0};
  }
  return {
    originTxnId: base,
    createdAt: Math.floor(createdAtValue),
  };
};

const normalizeLedgerEditHistory = value => {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
    ? (() => {
        try {
          const parsed = JSON.parse(value);
          return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
          return [];
        }
      })()
    : [];

  return list
    .map(item => Number(item))
    .filter(item => Number.isFinite(item) && item >= 0);
};

const handleLedgerEvent = async data => {
  const sourceUserId = String(data?.sourceUserId || data?.senderId || '');
  const sourceUserPhone = String(
    data?.sourceUserPhone || data?.source_user_phone || data?.senderPhone || data?.sender_phone || ''
  ).trim();
  const incomingOriginTxnId = String(data?.originTxnId || data?.transactionId || '');
  const unpackedOrigin = unpackOriginTxnIdEnvelope(incomingOriginTxnId);
  const originTxnId = String(unpackedOrigin?.originTxnId || '').trim();
  const op = String(data?.op || 'create');
  const syncMode = String(data?.syncMode || '').toLowerCase();
  const isOldEntriesSync = String(data?.syncMode || '').toLowerCase() === 'old_entries';
  const idempotencyKey = String(
    data?.idempotencyKey || ('ledger:' + sourceUserId + ':' + incomingOriginTxnId + ':' + op)
  );
  const isManualSingleSync =
    syncMode === 'single_entry' || idempotencyKey.startsWith('ledger-manual:');

  if (!sourceUserId || !originTxnId) {
    return;
  }

  const ledgerEventId = String(data?.eventId || '').trim();
  const ackLedgerDelivery = async () => {
    if (!ledgerEventId) {
      return;
    }
    try {
      await sendDeliveryReceipt(sourceUserId, ledgerEventId, 'delivered');
    } catch {
      // Delivery receipt queue retries automatically.
    }
  };

  if (!isOldEntriesSync && (await wasLedgerEventProcessed(idempotencyKey))) {
    await ackLedgerDelivery();
    return;
  }

  if (op !== 'create' && op !== 'update' && op !== 'delete') {
    if (!isOldEntriesSync) {
      await markLedgerEventProcessed(idempotencyKey);
    }
    await ackLedgerDelivery();
    return;
  }

  initLedgerDatabase();

  const amount = Math.abs(Number(data?.amount || 0));
  if (op === 'create' && !amount) {
    await markLedgerEventProcessed(idempotencyKey);
    await ackLedgerDelivery();
    return;
  }

  const sourceType =
    data?.entryType === 'get' || data?.transactionType === 'get' || data?.type === 'get'
      ? 'get'
      : 'paid';
  const mirroredType = sourceType === 'paid' ? 'get' : 'paid';
  const sourceName = data?.sourceUserName || data?.senderName || 'App User';
  const incomingEditHistory = normalizeLedgerEditHistory(
    data?.editHistory ??
      data?.edit_history ??
      data?.editHistoryJson ??
      data?.edit_history_json ??
      '',
  );
  const upsertedContact = await upsertLedgerContactByUser(sourceUserId, sourceName, {
    autoAdded: true,
    silent: true,
    senderPhone: sourceUserPhone,
    phoneCandidates: [sourceUserPhone],
  });
  const contactRecordId =
    String(upsertedContact?.recordID || '').trim() ||
    (await resolveLedgerContactRecordId(sourceUserId, sourceName));

  if (!contactRecordId) {
    return;
  }

  if (upsertedContact?.changed && upsertedContact?.contact) {
    DeviceEventEmitter.emit('ledger:addContact', upsertedContact.contact);
  }

  await ensureConversationForLedgerEvent(
    sourceUserId,
    sourceName,
    contactRecordId,
  );

  const syncEnabled = await isLedgerSyncEnabledForContact(contactRecordId);
  if (!syncEnabled) {
    if (!isOldEntriesSync) {
      await markLedgerEventProcessed(idempotencyKey);
    }
    await ackLedgerDelivery();
    console.log('[LEDGER_SYNC] Incoming ledger event skipped - disabled for contact', {
      contactRecordId,
      sourceUserId,
      originTxnId,
    });
    return;
  }

  const currentUid = String(auth().currentUser?.uid || '').trim();
  const isSelfMirrorEvent = Boolean(currentUid && sourceUserId === currentUid);
  if (isSelfMirrorEvent) {
    const selfMirrorRaw = await AsyncStorage.getItem(`ledgerSelfMirrorMode:${contactRecordId}`);
    if (selfMirrorRaw !== '1') {
      if (!isOldEntriesSync) {
        await markLedgerEventProcessed(idempotencyKey);
      }
      await ackLedgerDelivery();
      return;
    }
  }

  const incomingTimestampRaw = Number(
    data?.timestamp || data?.transactionDate || data?.transaction_date || 0
  );
  const incomingTimestamp =
    Number.isFinite(incomingTimestampRaw) && incomingTimestampRaw > 0
      ? Math.floor(incomingTimestampRaw)
      : Date.now();
  const forwardedCreatedAt = Number(unpackedOrigin?.createdAt || 0);
  const createdAtTimestamp =
    Number.isFinite(forwardedCreatedAt) && forwardedCreatedAt > 0
      ? Math.floor(forwardedCreatedAt)
      : 0;
  const canonicalOrigin = decodeCanonicalOriginTxn(originTxnId);
  const originSourceUserId =
    String(canonicalOrigin?.canonicalSourceUserId || sourceUserId || '').trim();
  const originTxnKey =
    String(canonicalOrigin?.canonicalOriginTxnId || originTxnId || '').trim();
  const sourceOriginKey = `${originSourceUserId}:${originTxnKey}`;
  const effectiveSourceOriginKey =
    isSelfMirrorEvent && !sourceOriginKey.startsWith('mirror:')
      ? `mirror:${sourceOriginKey}`
      : sourceOriginKey;

  if (op === 'delete') {
    deleteTransactionByOriginKey(sourceOriginKey);
  } else if (op === 'update' && !amount) {
    updateLedgerTransactionNoteByOriginKey(sourceOriginKey, String(data?.note || ''));
  } else {
    let incomingLedgerImageUri = '';
    const incomingLedgerMediaId = String(data?.mediaId || '').trim();
    if (incomingLedgerMediaId) {
      try {
        incomingLedgerImageUri = await downloadAndSaveMediaBlob({
          mediaId: incomingLedgerMediaId,
          mimeType: String(data?.mediaMimeType || 'image/jpeg'),
          folder: CHAT_IMAGES_DIR,
          prefix: 'ledger_bill',
        });
      } catch (err) {
        console.warn('[LEDGER_SYNC] Failed to download ledger bill image:', err?.message || err);
      }
    }
    const incomingParchiiData = String(data?.parchiiData || data?.parchii_data || '').trim();
    const parsedIncomingSlip = incomingParchiiData ? parseParchiiPayload(incomingParchiiData) : null;
    const isUnapprovedIncomingSlip =
      !isSelfMirrorEvent && Boolean(parsedIncomingSlip) && !parsedIncomingSlip.confirmedByReceiver;
    const hasExistingApprovedRow = isUnapprovedIncomingSlip
      ? hasLedgerTransactionByOriginKey(effectiveSourceOriginKey)
      : false;
    // Unapproved Slips stay in Chat only until Receiver taps Confirm Slip (no premature ledger entry).
    if (!isUnapprovedIncomingSlip || hasExistingApprovedRow) {
      createLedgerTransaction(contactRecordId, amount, mirroredType, String(data?.note || ''), {
        sourceUserId: originSourceUserId,
        sourceOriginKey: effectiveSourceOriginKey,
        transactionDate: incomingTimestamp,
        createdAt: createdAtTimestamp,
        allowUpsertByOrigin: true,
        syncTag: isManualSingleSync ? 'synced' : null,
        isApproved: 1,
        editHistory: incomingEditHistory,
        imageUri: incomingLedgerImageUri,
        parchiiData: incomingParchiiData,
      });
      if (incomingLedgerMediaId && incomingLedgerImageUri) {
        void ackMediaBlob(incomingLedgerMediaId);
      }
    }
  }
  if (!isOldEntriesSync) {
    await markLedgerEventProcessed(idempotencyKey);
  }
  await ackLedgerDelivery();

  DeviceEventEmitter.emit('ledger:updated', {
    contactRecordId,
    sourceUserId,
    originTxnId,
    op,
  });
};

export const handleIncomingMessage = async (remoteMessage) => {
  try {
    const receiveStartedAt = Date.now();
    ensureChatDatabaseInitialized();
    const {data} = remoteMessage;

    if (!data || !data.type) {
      console.log('Invalid message data');
      return;
    }

    if (data.receiverId && data.receiverId !== auth().currentUser?.uid) return;
    if (data.type === 'delivery_sync') {
      await recoverDeliveryInbox({force: true});
      return;
    }

    if (data.type === 'ledger_event') {
      await handleLedgerEvent(data);
      return;
    }

    if (data.type === 'chat_edit') {
      const conversationId = String(data?.conversationId || data?.conversation_id || '').trim();
      const senderId = String(data?.senderId || data?.sender_id || '').trim();
      const targetMessageId = String(data?.targetMessageId || data?.target_message_id || '').trim();
      const nextText = String(data?.messageText || data?.message_text || '').trim();
      const eventId = String(data?.eventId || data?.event_id || '').trim();
      const receivingUid = auth().currentUser?.uid;
      if (
        !conversationId ||
        !senderId ||
        !targetMessageId ||
        !nextText ||
        !receivingUid ||
        senderId === receivingUid ||
        !conversationId.split('_').includes(receivingUid)
      ) {
        return;
      }
      ensureChatDatabaseInitialized();
      const targetMessage = getMessageById(targetMessageId);
      if (
        targetMessage &&
        targetMessage.conversation_id === conversationId &&
        targetMessage.sender_id === senderId
      ) {
        updateMessage(targetMessageId, {messageText: nextText});
        const latestMessage = getLatestConversationMessage(conversationId);
        if (latestMessage?.message_id === targetMessageId) {
          updateConversation(conversationId, {
            lastMessageText: nextText,
            lastMessageTimestamp: latestMessage.timestamp,
          });
        }
        emitIncomingChatUpdate({
          type: 'chat_edit',
          messageId: targetMessageId,
          conversationId,
        });
        DeviceEventEmitter.emit('ledger:updated', {
          conversationId,
          reason: 'chat_edit',
        });
      }
      if (eventId) {
        void sendDeliveryReceipt(senderId, eventId, 'delivered');
      }
      return;
    }

    if (data.type === 'chat_delete') {
      const conversationId = String(data?.conversationId || data?.conversation_id || '').trim();
      const senderId = String(data?.senderId || data?.sender_id || '').trim();
      const eventId = String(data?.eventId || data?.event_id || '').trim();
      const receivingUid = auth().currentUser?.uid;
      if (
        !conversationId ||
        !senderId ||
        !receivingUid ||
        senderId === receivingUid ||
        !conversationId.split('_').includes(receivingUid)
      ) {
        return;
      }
      let messageIds = [];
      try {
        const rawIds = Array.isArray(data?.messageIds)
          ? data.messageIds
          : JSON.parse(String(data?.messageIds || '[]'));
        messageIds = (Array.isArray(rawIds) ? rawIds : [])
          .map(id => String(id || '').trim())
          .filter(Boolean);
      } catch (_) {
        messageIds = [];
      }
      if (messageIds.length > 0) {
        ensureChatDatabaseInitialized();
        const deleteResult = deleteMessagesHardForSender(conversationId, senderId, messageIds);
        if (deleteResult.deletedIds.length > 0) {
          const latestMessage = getLatestConversationMessage(conversationId);
          updateConversation(conversationId, {
            lastMessageText: latestMessage?.message_text || '',
            lastMessageTimestamp: latestMessage?.timestamp || 0,
          });
          recalculateConversationUnreadCount(conversationId, receivingUid);
          emitIncomingChatUpdate({
            type: 'chat_delete',
            conversationId,
            messageIds: deleteResult.deletedIds,
          });
          DeviceEventEmitter.emit('ledger:updated', {
            conversationId,
            reason: 'chat_delete',
          });
        }
      }
      if (eventId) {
        void sendDeliveryReceipt(senderId, eventId, 'delivered');
      }
      return;
    }

    if (data.type === 'parchii_action') {
      const conversationId = String(data?.conversationId || data?.conversation_id || '').trim();
      const senderId = String(data?.senderId || data?.sender_id || '').trim();
      const targetMessageId = String(data?.targetMessageId || data?.target_message_id || '').trim();
      const action = String(data?.action || '').trim();
      const eventId = String(data?.eventId || data?.event_id || '').trim();
      const receivingUid = auth().currentUser?.uid;
      if (
        !conversationId ||
        !senderId ||
        !targetMessageId ||
        !receivingUid ||
        senderId === receivingUid ||
        !conversationId.split('_').includes(receivingUid)
      ) {
        return;
      }

      ensureChatDatabaseInitialized();
      const targetMessage = getMessageById(targetMessageId);
      if (targetMessage && targetMessage.conversation_id === conversationId) {
        if (action === 'edit' && targetMessage.sender_id === senderId) {
          const nextJson = String(
            data?.transactionRequestData || data?.transaction_request_data || '',
          ).trim();
          const parsedEdit = parseParchiiPayload(nextJson);
          if (parsedEdit) {
            const nextText = String(data?.messageText || data?.message_text || '').trim();
            const existingParsed = parseParchiiPayload(targetMessage.transaction_request_data);
            const mergedJson = serializeParchiiPayload({
              ...parsedEdit,
              messageId: targetMessageId,
              confirmedByReceiver: existingParsed?.confirmedByReceiver === true,
              confirmedAt: existingParsed?.confirmedAt || 0,
            });
            updateMessage(targetMessageId, {
              ...(nextText ? {messageText: nextText} : {}),
              transactionRequestData: mergedJson,
            });
            const localSyncedTxnId = findLedgerTransactionIdBySlip({
              sourceUserId: senderId,
              remoteTxnId: parsedEdit.ledgerTxnId,
              messageId: targetMessageId,
            });
            if (localSyncedTxnId) {
              updateLedgerTransactionParchiiData(localSyncedTxnId, mergedJson);
            }
            const latestMessage = getLatestConversationMessage(conversationId);
            if (latestMessage?.message_id === targetMessageId && nextText) {
              updateConversation(conversationId, {
                lastMessageText: nextText,
                lastMessageTimestamp: latestMessage.timestamp,
              });
            }
            emitIncomingChatUpdate({
              type: 'parchii_action',
              action: 'edit',
              messageId: targetMessageId,
              conversationId,
            });
            DeviceEventEmitter.emit('ledger:updated', {
              conversationId,
              reason: 'parchii_edit',
            });
          }
        } else if (action === 'confirm' && targetMessage.sender_id === receivingUid) {
          const existingParsed = parseParchiiPayload(targetMessage.transaction_request_data);
          if (existingParsed) {
            const confirmedAt = Number(data?.confirmedAt) || Date.now();
            const updatedJson = serializeParchiiPayload({
              ...existingParsed,
              messageId: targetMessageId,
              confirmedByReceiver: true,
              confirmedAt,
            });
            updateMessage(targetMessageId, {
              transactionRequestData: updatedJson,
            });
            if (existingParsed.ledgerTxnId) {
              updateLedgerTransactionParchiiData(existingParsed.ledgerTxnId, updatedJson);
            }
            emitIncomingChatUpdate({
              type: 'parchii_action',
              action: 'confirm',
              messageId: targetMessageId,
              conversationId,
            });
            DeviceEventEmitter.emit('ledger:updated', {
              conversationId,
              reason: 'parchii_confirm',
            });
          }
        }
      }
      if (eventId) {
        void sendDeliveryReceipt(senderId, eventId, 'delivered');
      }
      return;
    }

    if (data.type === 'phone_claim_request') {
      const payload = {
        type: 'phone_claim_request',
        claimId: String(data?.claimId || data?.claim_id || '').trim(),
        requesterId: String(data?.requesterId || data?.requester_id || '').trim(),
        requesterName: String(data?.requesterName || data?.requester_name || '').trim(),
        phoneNormalized: String(data?.phoneNormalized || data?.phone_normalized || '').trim(),
        phoneLastFour: String(data?.phoneLastFour || data?.phone_last_four || '').trim(),
        eventId: String(data?.eventId || data?.event_id || '').trim(),
        notifVersion: String(data?.notifVersion || data?.notif_version || '').trim(),
      };
      await storePendingPhoneClaimNavigation(payload);
      if (String(AppState.currentState || '').trim().toLowerCase() !== 'active') {
        await displayPhoneClaimRequestNotification(payload);
      }
      return;
    }

    if (data.type === 'phone_claim_result') {
      await displayPhoneClaimResultNotification({
        type: 'phone_claim_result',
        status: String(data?.status || '').trim(),
        claimId: String(data?.claimId || data?.claim_id || '').trim(),
        phoneNormalized: String(data?.phoneNormalized || data?.phone_normalized || '').trim(),
        phoneLastFour: String(data?.phoneLastFour || data?.phone_last_four || '').trim(),
        eventId: String(data?.eventId || data?.event_id || '').trim(),
        notifVersion: String(data?.notifVersion || data?.notif_version || '').trim(),
      });
      return;
    }

    if (data.type === 'chat_message') {
      const messageId = normalizeIncomingMessageId(remoteMessage, data);
      const conversationId = String(data?.conversationId || data?.conversation_id || '');
      const senderId = String(data?.senderId || data?.sender_id || '');
      const senderName = String(data?.senderName || data?.sender_name || '');
      const messageText = String(data?.messageText || data?.message_text || '');
      const timestamp = Number.parseInt(
        String(data?.timestamp || remoteMessage?.sentTime || Date.now()),
        10,
      );

      const receivingUid = auth().currentUser?.uid;
      if (!conversationId || !senderId || !receivingUid ||
          senderId === receivingUid || !conversationId.split('_').includes(receivingUid)) {
        console.log('Invalid chat message payload - missing conversationId/senderId');
        return;
      }

      console.log('Incoming chat message received:', {
        messageId,
        conversationId,
        senderName,
        messageText: messageText.substring(0, 50) + '...',
      });
      logChatLatency('FCM_RECEIVED', {
        messageId,
        conversationId,
        senderId,
        appState: AppState.currentState,
        receiveDelayMs: Math.max(0, receiveStartedAt - timestamp),
        sentTimeSkewMs: Math.max(
          0,
          receiveStartedAt -
            Number(remoteMessage?.sentTime || data?.timestamp || receiveStartedAt),
        ),
      });

      await resolveAndStoreIncomingChatMessage(
        {
          ...data,
          messageId,
          conversationId,
          senderId,
          senderName,
          messageText,
          timestamp,
        },
        {
          receiveStartedAt,
          skipNotification: false,
          skipContactUpsert: false,
        },
      );
    }

    if (data.type === 'delivery_receipt') {
      const ownedMessage = getMessageById(data.messageId);
      if (!ownedMessage || ownedMessage.sender_id !== auth().currentUser?.uid) return;
      const playStartedAt = Number(data?.playStartedAt || 0) || 0;
      const playCompletedAt = Number(data?.playCompletedAt || 0) || 0;
      console.log('📦 [RECEIPT] Delivery receipt received:', {
        messageId: data.messageId,
        status: data.status,
        playStartedAt,
        playCompletedAt,
      });
      // Update message delivery status and any voice play receipt timestamps
      await updateMessageStatus(data.messageId, data.status);
      if (playStartedAt > 0 || playCompletedAt > 0) {
        updateMessageVoiceReceipt(data.messageId, {playStartedAt, playCompletedAt});
      }
      console.log('✅ [RECEIPT] Message status updated to:', data.status);
      emitIncomingChatUpdate({
        type: 'delivery_receipt',
        messageId: data.messageId,
        status: data.status,
        playStartedAt,
        playCompletedAt,
        conversationId: data.conversationId || '',
      });
    }

    if (data.type === 'read_receipt') {
      const ownedMessage = getMessageById(data.messageId);
      if (!ownedMessage || ownedMessage.sender_id !== auth().currentUser?.uid) return;
      console.log('👁️ [RECEIPT] Read receipt received:', {
        messageId: data.messageId,
      });
      // Update message read status
      await updateMessageStatus(data.messageId, 'read');
      console.log('✅ [RECEIPT] Message status updated to: read');
      emitIncomingChatUpdate({
        type: 'read_receipt',
        messageId: data.messageId,
        status: 'read',
        conversationId: data.conversationId || '',
      });
    }
  } catch (error) {
    console.error('Error handling incoming message:', error);
  }
};

// Recovery is owned by the account lifecycle, never by the currently open chat.
export const recoverDeliveryInbox = async ({force = false} = {}) => {
  const uid = auth().currentUser?.uid;
  if (!uid || inboxRecoveryInFlight) return;
  const now = Date.now();
  if (!force && now - lastInboxRecoveryAt < INBOX_RECOVERY_COOLDOWN_MS) return;
  inboxRecoveryInFlight = true;
  try {
    ensureChatDatabaseInitialized();
    const token = await getAuthToken();
    if (auth().currentUser?.uid !== uid) return;
    const headers = {'Content-Type': 'application/json', Authorization: `Bearer ${token}`};
    let cursor = '';
    do {
      const {response, body} = await deliveryFetch(`${API_URL}/messages/inbox?after=${encodeURIComponent(cursor)}`, {headers});
      if (auth().currentUser?.uid !== uid) return;
      if (response.status === 404) return; // Backend-first rollout compatibility.
      if (!response.ok || body?.success !== true) throw new Error('Inbox recovery failed');
      for (const event of body.events || []) {
        if (auth().currentUser?.uid !== uid) return;
        await handleIncomingMessage({data: event.data});
      }
      cursor = body.nextCursor || '';
    } while (cursor && auth().currentUser?.uid === uid);
    let afterId = 0;
    const statusMinTimestamp = Date.now() - STATUS_RECOVERY_MAX_AGE_MS;
    while (auth().currentUser?.uid === uid) {
      const rows = getMessagesAwaitingRead(uid, afterId, {minTimestamp: statusMinTimestamp});
      if (!rows.length) break;
      const {response, body} = await deliveryFetch(`${API_URL}/messages/statuses`, {
        method: 'POST', headers, body: JSON.stringify({messageIds: rows.map(row => row.message_id)}),
      });
      if (auth().currentUser?.uid !== uid) return;
      if (!response.ok || body?.success !== true) throw new Error('Status recovery failed');
      for (const receipt of body.statuses || []) {
        const local = getMessageById(receipt.messageId);
        if (!local || local.sender_id !== uid) continue;
        const status = ['read', 'delivered'].includes(receipt.status) ? receipt.status : 'sent';
        const playStartedAt = Number(receipt.playStartedAt || 0) || 0;
        const playCompletedAt = Number(receipt.playCompletedAt || 0) || 0;
        updateMessageStatus(receipt.messageId, status);
        const voiceChanged =
          (playStartedAt > 0 || playCompletedAt > 0) &&
          updateMessageVoiceReceipt(receipt.messageId, {playStartedAt, playCompletedAt});
        if (local.delivery_status !== status || voiceChanged) {
          emitIncomingChatUpdate({
            type: 'message_status_update',
            messageId: receipt.messageId,
            conversationId: local.conversation_id,
            status,
            playStartedAt,
            playCompletedAt,
          });
        }
      }
      afterId = rows[rows.length - 1].id;
    }
    lastInboxRecoveryAt = Date.now();
  } finally {
    inboxRecoveryInFlight = false;
  }
};

/**
 * Send delivery receipt back to sender
 */
const RECEIPT_BATCH_SIZE = 50;

const processSingleReceiptsLegacy = async (receipts, ownerUid) => {
  for (const receipt of receipts) {
    if (auth().currentUser?.uid !== ownerUid) break;
    try {
      const token = await getAuthToken();
      if (auth().currentUser?.uid !== ownerUid) break;
      const {response, body} = await deliveryFetch(`${API_URL}/messages/delivery-receipt`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
        body: JSON.stringify({
          senderId: receipt.sender_id,
          messageId: receipt.message_id,
          status: receipt.status,
          ...(Number(receipt.event_at) > 0 ? {eventAt: Number(receipt.event_at)} : {}),
        }),
      });
      if (!response.ok || body?.success !== true) {
        if (response.status === 400 || response.status === 404) {
          completeDeliveryReceipt(receipt);
          continue;
        }
        throw new Error(`Receipt rejected: ${response.status}`);
      }
      if (auth().currentUser?.uid !== ownerUid) break;
      completeDeliveryReceipt(receipt);
    } catch {
      deferDeliveryReceipt(receipt, deliveryRetryDelay(receipt.retry_count));
    }
  }
};

export const processPendingReceipts = async () => {
  const ownerUid = auth().currentUser?.uid;
  if (!ownerUid) return;
  if (receiptProcessingInFlight) {
    receiptDrainRequested = true;
    return;
  }
  receiptProcessingInFlight = true;
  try {
    ensureChatDatabaseInitialized();
    do {
      receiptDrainRequested = false;
      const pending = getPendingReceipts(ownerUid);
      for (let offset = 0; offset < pending.length; offset += RECEIPT_BATCH_SIZE) {
        if (auth().currentUser?.uid !== ownerUid) break;
        const chunk = pending.slice(offset, offset + RECEIPT_BATCH_SIZE);
        try {
          const token = await getAuthToken();
          if (auth().currentUser?.uid !== ownerUid) break;
          const {response, body} = await deliveryFetch(`${API_URL}/messages/delivery-receipts/batch`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Authorization: `Bearer ${token}`},
            body: JSON.stringify({
              receipts: chunk.map(item => ({
                messageId: item.message_id,
                status: item.status,
                ...(Number(item.event_at) > 0 ? {eventAt: Number(item.event_at)} : {}),
              })),
            }),
          });
          if (response.status === 404 && !Array.isArray(body?.results)) {
            await processSingleReceiptsLegacy(chunk, ownerUid);
            continue;
          }
          if (!response.ok || body?.success !== true || !Array.isArray(body?.results)) {
            throw new Error(`Batch receipt rejected: ${response.status}`);
          }
          if (auth().currentUser?.uid !== ownerUid) break;
          chunk.forEach((receipt, index) => {
            const itemResult = body.results[index];
            if (itemResult?.ok || itemResult?.code === 400 || itemResult?.code === 404) {
              completeDeliveryReceipt(receipt);
            } else {
              deferDeliveryReceipt(receipt, deliveryRetryDelay(receipt.retry_count));
            }
          });
        } catch {
          chunk.forEach(receipt => {
            deferDeliveryReceipt(receipt, deliveryRetryDelay(receipt.retry_count));
          });
        }
      }
      // Drain further pages and read upgrades queued while a delivered request
      // was in flight. Failed rows have a future retry date, so cannot spin here.
    } while (auth().currentUser?.uid === ownerUid &&
      (receiptDrainRequested || getPendingReceipts(ownerUid).length > 0));
  } finally {
    receiptProcessingInFlight = false;
    scheduleDeliveryRetry();
  }
};

export const sendDeliveryReceipt = async (
  senderId,
  messageId,
  status,
  eventAt = Date.now(),
) => {
  const ownerUid = auth().currentUser?.uid;
  if (!ownerUid) throw new Error('User not authenticated');
  ensureChatDatabaseInitialized();
  // Persist synchronously before yielding, including headless FCM execution.
  queueDeliveryReceipt(ownerUid, senderId, messageId, status, eventAt);
  await processPendingReceipts();
};

/**
 * Setup FCM listeners (foreground only).
 * Background handler is registered at entry point (index.js) for killed-state reliability.
 */
export const setupFCMListeners = () => {
  if (fcmListenersInitialized) {
    console.log('FCM listeners already setup, skipping duplicate registration');
    return;
  }
  fcmListenersInitialized = true;

  // Foreground message handler
  messaging().onMessage(async remoteMessage => {
    console.log('Foreground message received:', remoteMessage);
    await handleIncomingMessage(remoteMessage);
  });

  console.log('FCM listeners setup complete (foreground only; background handler entry-registered)');
};

/**
 * Process pending messages (retry failed sends)
 */
export const processPendingMessages = async () => {
  const ownerUid = auth().currentUser?.uid;
  if (!ownerUid || pendingMessageProcessingInFlight) return;
  pendingMessageProcessingInFlight = true;
  try {
    ensureChatDatabaseInitialized();
    recoverOutgoingQueue(ownerUid);
    for (const item of getPendingMessages(ownerUid)) {
      if (auth().currentUser?.uid !== ownerUid) break;
      if (activeMessageSends.has(item.message_id)) continue;
      activeMessageSends.add(item.message_id);
      try {
        const payload = JSON.parse(item.message_data);
        if (payload.senderId && payload.senderId !== ownerUid) continue;
        // Legacy queue entries are owned by their matching messages.sender_id.
        const sent = await transmitQueuedMessage(item.message_id, item.receiver_id, payload, ownerUid);
        if (!sent) incrementRetryCount(item.queue_id, {delayMs: deliveryRetryDelay(item.retry_count)});
      } catch (error) {
        if (error?.code !== 'RECEIVER_UNAVAILABLE' && error?.code !== 'USER_BLOCKED') {
          const status = Number(error?.status || 0);
          const isPermanent =
            status === 400 ||
            status === 403 ||
            status === 404 ||
            String(error?.message || '').includes('Local media file missing');
          if (isPermanent || Number(item.retry_count || 0) + 1 >= MAX_OUTBOX_RETRIES) {
            updateMessageStatus(item.message_id, 'failed');
            removeMessageFromQueue(item.message_id);
          } else {
            incrementRetryCount(item.queue_id, {delayMs: deliveryRetryDelay(item.retry_count)});
          }
        }
      } finally {
        activeMessageSends.delete(item.message_id);
      }
    }
  } finally {
    pendingMessageProcessingInFlight = false;
    scheduleDeliveryRetry();
  }
};

/**
 * Setup network state listener for auto-retry
 */
export const setupNetworkListener = () => {
  if (networkListenerInitialized) {
    return;
  }
  networkListenerInitialized = true;

  const NetInfo = require('@react-native-community/netinfo');
  let lastNetConnected = null;

  NetInfo.addEventListener(state => {
    const isConnected = Boolean(state?.isConnected);
    const wasOffline = lastNetConnected === false;
    lastNetConnected = isConnected;
    if (isConnected && wasOffline) {
      void recoverDeliveryInbox().catch(error => console.error('Inbox recovery failed:', error));
      console.log('Online - processing pending messages');
      void processPendingMessages().catch(error => console.error('Message retry failed:', error));
      void processPendingReceipts().catch(error => console.error('Receipt retry failed:', error));
      const {processPendingLedgerEvents} = require('./ledgerSyncService');
      void processPendingLedgerEvents().catch(error => console.error('Ledger retry failed:', error));
      void processPendingParchiiActions().catch(error => console.error('Parchii retry failed:', error));
    }
  });
};

/**
 * Update FCM token on token refresh
 */
export const setupTokenRefreshListener = () => {
  if (tokenRefreshListenerInitialized) {
    return;
  }
  tokenRefreshListenerInitialized = true;

  messaging().onTokenRefresh(async fcmToken => {
    console.log('FCM token refreshed:', fcmToken);

    try {
      await setLocalToken(fcmToken);
      const saved = await syncFcmTokenToBackend(fcmToken, 'token_refresh');
      if (!saved) {
        scheduleTokenRecovery('token_refresh_failed', 25000);
      }
    } catch (error) {
      console.error('Error updating FCM token:', error);
      scheduleTokenRecovery('token_refresh_exception', 25000);
    }
  });
};

export const setupAppStateTokenListener = () => {
  if (appStateTokenListenerInitialized) {
    return;
  }
  appStateTokenListenerInitialized = true;

  AppState.addEventListener('change', async nextState => {
    if (nextState !== 'active') {
      clearTimeout(deliveryRetryTimer);
      deliveryRetryTimer = null;
    } else {
      void recoverDeliveryInbox().catch(error => console.error('Inbox recovery failed:', error));
      void processPendingMessages().catch(error => console.error('Message retry failed:', error));
      void processPendingReceipts().catch(error => console.error('Receipt retry failed:', error));
      const {processPendingLedgerEvents} = require('./ledgerSyncService');
      void processPendingLedgerEvents().catch(error => console.error('Ledger retry failed:', error));
      void processPendingParchiiActions().catch(error => console.error('Parchii retry failed:', error));
      await ensureValidFcmToken({
        reason: 'app_active',
        forceRotateIfNeeded: false,
        background: true,
      });
    }
  });
};

/**
 * Initialize messaging service
 */
export const initMessagingService = async () => {
  try {
    // Initialize chat database first (creates all tables)
    console.log('🗄️ Initializing chat database...');
    ensureChatDatabaseInitialized();
    console.log('✅ Chat database initialized');
    await migrateLedgerContactPlaceholders();

    setupFCMListeners();
    setupTokenRefreshListener();
    setupAppStateTokenListener();
    setupNetworkListener();
    void recoverDeliveryInbox().catch(error => console.error('Inbox recovery failed:', error));
    void syncBlockedUsersFromServer().catch(error =>
      console.warn('Blocked user sync skipped:', error?.message || error),
    );

    // Request/sync token with retry + self-heal path.
    const fcmToken = await ensureValidFcmToken({ reason: 'init', forceRotateIfNeeded: true });
    console.log('FCM Token obtained:', fcmToken ? `${fcmToken.substring(0, 20)}...` : 'null');

    if (!fcmToken) {
      console.warn('No FCM token received');
    }


    console.log('✅ Messaging service initialized');
  } catch (error) {
    console.error('❌ Error initializing messaging service:', error);
  }
};

export const sendMessageEdit = async ({
  conversationId,
  receiverId,
  targetMessageId,
  messageText,
}) => {
  const uid = auth().currentUser?.uid;
  const cleanTargetId = String(targetMessageId || '').trim();
  const cleanText = String(messageText || '').trim();
  if (!uid || !conversationId || !receiverId || !cleanTargetId || !cleanText) {
    throw new Error('Invalid message edit parameters');
  }
  const token = await getAuthToken();
  if (!token || auth().currentUser?.uid !== uid) {
    throw new Error('Authentication required');
  }
  const {response, body} = await deliveryFetch(`${API_URL}/messages/edit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      conversationId: String(conversationId),
      receiverId: String(receiverId),
      targetMessageId: cleanTargetId,
      messageText: cleanText,
    }),
  });
  if (!response.ok || body?.success !== true) {
    const err = new Error(body?.message || `Edit message failed (${response.status})`);
    err.status = response.status;
    err.code = body?.code;
    throw err;
  }
  return body;
};

export const deleteMessagesForEveryone = async ({conversationId, receiverId, messageIds}) => {
  const uid = auth().currentUser?.uid;
  const cleanIds = Array.isArray(messageIds)
    ? messageIds.map(id => String(id || '').trim()).filter(Boolean)
    : [];
  if (!uid || !conversationId || !receiverId || cleanIds.length === 0) {
    throw new Error('Invalid delete-for-everyone parameters');
  }
  const token = await getAuthToken();
  if (!token || auth().currentUser?.uid !== uid) {
    throw new Error('Authentication required');
  }
  const {response, body} = await deliveryFetch(`${API_URL}/messages/delete-for-everyone`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      conversationId: String(conversationId),
      receiverId: String(receiverId),
      messageIds: cleanIds,
    }),
  });
  if (!response.ok || body?.success !== true) {
    throw new Error(body?.message || `Delete for everyone failed (${response.status})`);
  }
  return body;
};

let parchiiActionQueueLock = Promise.resolve();

const readParchiiActionQueue = async () => {
  try {
    const raw = await AsyncStorage.getItem(PARCHII_ACTION_QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const mutateParchiiActionQueue = operation => {
  const nextTask = parchiiActionQueueLock.then(async () => {
    const current = await readParchiiActionQueue();
    const {next, result} = operation(current);
    await AsyncStorage.setItem(PARCHII_ACTION_QUEUE_KEY, JSON.stringify(next));
    return result;
  });
  parchiiActionQueueLock = nextTask.catch(() => {});
  return nextTask;
};

const transmitParchiiAction = async item => {
  const uid = auth().currentUser?.uid;
  if (!uid || uid !== item.senderId) {
    throw new Error('Session changed');
  }
  const token = await getAuthToken(uid);
  if (!token || auth().currentUser?.uid !== uid) {
    throw new Error('Auth token unavailable');
  }
  const {response, body} = await deliveryFetch(`${API_URL}/messages/parchii-action`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      conversationId: item.conversationId,
      receiverId: item.receiverId,
      targetMessageId: item.targetMessageId,
      action: item.action,
      messageText: item.messageText || '',
      transactionRequestData: item.transactionRequestData || '',
      confirmedAt: item.confirmedAt || 0,
      eventId: item.eventId,
    }),
  });
  if (!response.ok || body?.success !== true) {
    const err = new Error(body?.message || `Parchii action failed (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return body;
};

export const processPendingParchiiActions = async () => {
  const uid = auth().currentUser?.uid;
  if (!uid) {
    return;
  }
  const queue = await readParchiiActionQueue();
  for (const item of queue) {
    if (auth().currentUser?.uid !== uid) {
      break;
    }
    if (item.senderId !== uid) {
      continue;
    }
    try {
      await transmitParchiiAction(item);
      await mutateParchiiActionQueue(curr => ({
        next: curr.filter(entry => entry.eventId !== item.eventId),
        result: true,
      }));
    } catch (error) {
      if (error?.status === 400 || error?.status === 403 || error?.status === 404) {
        await mutateParchiiActionQueue(curr => ({
          next: curr.filter(entry => entry.eventId !== item.eventId),
          result: false,
        }));
      }
    }
  }
};

export const sendParchiiAction = async ({
  conversationId,
  receiverId,
  targetMessageId,
  action,
  messageText = '',
  transactionRequestData = '',
  confirmedAt = 0,
}) => {
  const uid = auth().currentUser?.uid;
  if (!uid || !conversationId || !receiverId || !targetMessageId || !action) {
    throw new Error('Invalid parchii action parameters');
  }
  const eventId = `parchii_${action}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const item = {
    eventId,
    senderId: uid,
    conversationId: String(conversationId),
    receiverId: String(receiverId),
    targetMessageId: String(targetMessageId),
    action: String(action),
    messageText: String(messageText || ''),
    transactionRequestData: String(transactionRequestData || ''),
    confirmedAt: Number(confirmedAt) || Date.now(),
    createdAt: Date.now(),
  };
  await mutateParchiiActionQueue(curr => ({
    next: [...curr, item],
    result: item,
  }));
  try {
    const result = await transmitParchiiAction(item);
    await mutateParchiiActionQueue(curr => ({
      next: curr.filter(entry => entry.eventId !== item.eventId),
      result: true,
    }));
    return result;
  } catch (error) {
    if (error?.status === 400 || error?.status === 403 || error?.status === 404) {
      await mutateParchiiActionQueue(curr => ({
        next: curr.filter(entry => entry.eventId !== item.eventId),
        result: false,
      }));
      throw error;
    }
    return {success: false, queued: true, eventId};
  }
};

export default {
  requestNotificationPermission,
  sendMessageToUser,
  handleIncomingMessage,
  sendDeliveryReceipt,
  sendMessageEdit,
  deleteMessagesForEveryone,
  setupFCMListeners,
  subscribeToIncomingMessages,
  processPendingMessages,
  setupNetworkListener,
  setupTokenRefreshListener,
  setupAppStateTokenListener,
  ensureValidFcmToken,
  syncPendingMessagesForConversation,
  initMessagingService,
};
