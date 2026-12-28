import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import {DeviceEventEmitter} from 'react-native';
import {deliveryFetch} from './deliveryTransport';
import {getAuthToken} from '../utils/tokenManager';
import {
  getBlockedUserIds,
  initLedgerDatabase,
  registerLedgerResetListener,
  replaceBlockedUsersLocal,
  setUserBlockedLocal,
} from './ledgerDatabase';

const API_URL = 'https://account-android-app-backend.vercel.app/api';

let cachedBlockedIds = null;
let cacheUid = '';
let syncInFlight = null;

const getActiveUid = async () =>
  String(auth().currentUser?.uid || (await AsyncStorage.getItem('firebaseUid')) || '').trim();

const ensureCacheLoaded = () => {
  const uid = String(auth().currentUser?.uid || '').trim();
  if (!uid) {
    cachedBlockedIds = null;
    cacheUid = '';
    return new Set();
  }
  if (cachedBlockedIds && cacheUid === uid) {
    return cachedBlockedIds;
  }
  try {
    initLedgerDatabase();
    cachedBlockedIds = new Set(getBlockedUserIds());
    cacheUid = uid;
  } catch {
    cachedBlockedIds = new Set();
    cacheUid = '';
  }
  return cachedBlockedIds;
};

export const resetBlockedUserCache = () => {
  cachedBlockedIds = null;
  cacheUid = '';
  syncInFlight = null;
};

registerLedgerResetListener(resetBlockedUserCache);

export const isUserBlocked = userId => {
  const target = String(userId || '').trim();
  if (!target) {
    return false;
  }
  return ensureCacheLoaded().has(target);
};

export const listBlockedUsersLocal = () => Array.from(ensureCacheLoaded());

export const applyLocalBlockedState = (userId, blocked) => {
  const target = String(userId || '').trim();
  if (!target) {
    return false;
  }
  initLedgerDatabase();
  setUserBlockedLocal(target, Boolean(blocked));
  const set = ensureCacheLoaded();
  if (blocked) {
    set.add(target);
  } else {
    set.delete(target);
  }
  DeviceEventEmitter.emit('ledger:blockChanged', {
    userId: target,
    blocked: Boolean(blocked),
  });
  return true;
};

export const subscribeBlockChanges = listener => {
  const sub = DeviceEventEmitter.addListener('ledger:blockChanged', payload => {
    listener?.(payload);
  });
  return () => sub.remove();
};

export const syncBlockedUsersFromServer = async () => {
  if (syncInFlight) {
    return syncInFlight;
  }
  syncInFlight = (async () => {
    const uid = await getActiveUid();
    if (!uid) {
      return [];
    }
    const token = await getAuthToken();
    if (!token) {
      return listBlockedUsersLocal();
    }
    const {response, body} = await deliveryFetch(`${API_URL}/users/blocked`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!response.ok || body?.success !== true || !Array.isArray(body?.blockedUserIds)) {
      return listBlockedUsersLocal();
    }
    const latestUid = await getActiveUid();
    if (!latestUid || latestUid !== uid) {
      return [];
    }
    initLedgerDatabase();
    replaceBlockedUsersLocal(body.blockedUserIds);
    cachedBlockedIds = new Set(body.blockedUserIds.map(id => String(id || '').trim()).filter(Boolean));
    cacheUid = latestUid;
    DeviceEventEmitter.emit('ledger:blockChanged', {synced: true});
    return Array.from(cachedBlockedIds);
  })().finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
};

export const blockContactUser = async targetUserId => {
  const target = String(targetUserId || '').trim();
  if (!target) {
    throw new Error('Invalid contact user ID');
  }
  const token = await getAuthToken();
  if (!token) {
    throw new Error('Authentication required');
  }
  const {response, body} = await deliveryFetch(`${API_URL}/users/block`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({targetUserId: target}),
  });
  if (!response.ok || body?.success !== true) {
    throw new Error(body?.message || 'Failed to block contact');
  }
  applyLocalBlockedState(target, true);
  return true;
};

export const unblockContactUser = async targetUserId => {
  const target = String(targetUserId || '').trim();
  if (!target) {
    throw new Error('Invalid contact user ID');
  }
  const token = await getAuthToken();
  if (!token) {
    throw new Error('Authentication required');
  }
  const {response, body} = await deliveryFetch(`${API_URL}/users/unblock`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({targetUserId: target}),
  });
  if (!response.ok || body?.success !== true) {
    throw new Error(body?.message || 'Failed to unblock contact');
  }
  applyLocalBlockedState(target, false);
  return true;
};
