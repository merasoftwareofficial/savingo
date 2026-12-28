import AsyncStorage from '@react-native-async-storage/async-storage';
import {DeviceEventEmitter} from 'react-native';
import {subscribeToBackupRestored} from './backupRestoreEvents';

const DEVICE_CONTACTS_CACHE_KEY = 'ledgerDeviceContacts';
let cachedDevicePhoneByDigits = null;
let deviceContactsWarmInFlight = null;

const normalizePhoneDigits = phone => {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  if (!digits) return '';
  return digits.length > 10 ? digits.slice(-10) : digits;
};

const indexDeviceContactsPhones = list => {
  const map = new Map();
  if (!Array.isArray(list)) {
    return map;
  }
  for (let i = 0; i < list.length; i += 1) {
    const dc = list[i];
    const numbers = [
      String(dc?.phoneComputed || '').trim(),
      ...(Array.isArray(dc?.phoneNumbers)
        ? dc.phoneNumbers.map(item => String(item?.number || '').trim())
        : []),
    ].filter(Boolean);
    for (let j = 0; j < numbers.length; j += 1) {
      const normalized = normalizePhoneDigits(numbers[j]);
      if (normalized && !map.has(normalized)) {
        map.set(normalized, numbers[j]);
      }
    }
  }
  return map;
};

export const isDeviceContactsPhoneCacheReady = () =>
  cachedDevicePhoneByDigits instanceof Map;

export const warmDeviceContactsPhoneCache = () => {
  if (cachedDevicePhoneByDigits instanceof Map) {
    return Promise.resolve(cachedDevicePhoneByDigits);
  }
  if (deviceContactsWarmInFlight) {
    return deviceContactsWarmInFlight;
  }
  deviceContactsWarmInFlight = AsyncStorage.getItem(DEVICE_CONTACTS_CACHE_KEY)
    .then(raw => {
      const parsed = raw ? JSON.parse(raw) : [];
      cachedDevicePhoneByDigits = indexDeviceContactsPhones(parsed);
      return cachedDevicePhoneByDigits;
    })
    .catch(() => {
      cachedDevicePhoneByDigits = new Map();
      return cachedDevicePhoneByDigits;
    })
    .finally(() => {
      deviceContactsWarmInFlight = null;
    });
  return deviceContactsWarmInFlight;
};

export const resolveHeaderPhoneSync = contactObj => {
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
  if (!(cachedDevicePhoneByDigits instanceof Map) || cachedDevicePhoneByDigits.size === 0) {
    return '';
  }
  for (let i = 0; i < contactPhones.length; i += 1) {
    const normalized = normalizePhoneDigits(contactPhones[i]);
    if (normalized && cachedDevicePhoneByDigits.has(normalized)) {
      return cachedDevicePhoneByDigits.get(normalized) || '';
    }
  }
  return '';
};

export const CONTACT_CACHE_TTL_MS = 20000;
const CONTACT_IDENTITY_CACHE_TTL_MS = Number.POSITIVE_INFINITY;
const CONTACT_BASE_CACHE_MAX_ENTRIES = 15;
const CONTACT_IDENTITY_CACHE_MAX_ENTRIES = 15;
const CONTACT_SCROLL_ANCHOR_MAX_ENTRIES = 15;
const CONTACT_SCROLL_ANCHOR_TTL_MS = 30 * 60 * 1000;

const CONTACT_BASE_CACHE = new Map();
const CONTACT_IDENTITY_CACHE = new Map();
const CONTACT_SCROLL_ANCHOR_CACHE = new Map();

const getContactCacheKey = contactRecordId => String(contactRecordId || '').trim();

const pruneBoundedCache = (cache, maxEntries) => {
  while (cache.size > maxEntries) {
    const oldestKey = cache.keys().next().value;
    if (!oldestKey) {
      break;
    }
    cache.delete(oldestKey);
  }
};

const removeStaleContactCacheEntries = (
  cache,
  maxAgeMs = CONTACT_CACHE_TTL_MS,
) => {
  if (!Number.isFinite(maxAgeMs)) {
    return;
  }
  const now = Date.now();
  Array.from(cache.entries()).forEach(([key, value]) => {
    const updatedAt = Number(value?.updatedAt || 0);
    if (!updatedAt || now - updatedAt >= maxAgeMs) {
      cache.delete(key);
    }
  });
};

const readBoundedContactCache = (cache, contactRecordId, options = {}) => {
  removeStaleContactCacheEntries(cache, options.maxAgeMs);
  const key = getContactCacheKey(contactRecordId);
  if (!key) {
    return null;
  }
  const value = cache.get(key) || null;
  if (!value) {
    return null;
  }
  cache.delete(key);
  cache.set(key, value);
  return value;
};

const writeBoundedContactCache = (
  cache,
  contactRecordId,
  value,
  maxEntries,
  options = {},
) => {
  removeStaleContactCacheEntries(cache, options.maxAgeMs);
  const key = getContactCacheKey(contactRecordId);
  if (!key) {
    return;
  }
  if (cache.has(key)) {
    cache.delete(key);
  }
  cache.set(key, {
    ...value,
    updatedAt: Date.now(),
  });
  pruneBoundedCache(cache, maxEntries);
};

export const readContactBaseCache = contactRecordId =>
  readBoundedContactCache(CONTACT_BASE_CACHE, contactRecordId, {
    maxAgeMs: CONTACT_CACHE_TTL_MS,
  });

export const writeContactBaseCache = (
  contactRecordId,
  balance,
  balanceAfterById = {},
) => {
  writeBoundedContactCache(
    CONTACT_BASE_CACHE,
    contactRecordId,
    {
      balance: balance || {
        netBalance: 0,
        totalPaid: 0,
        totalGet: 0,
        transactionCount: 0,
      },
      balanceAfterById:
        balanceAfterById && typeof balanceAfterById === 'object'
          ? balanceAfterById
          : {},
    },
    CONTACT_BASE_CACHE_MAX_ENTRIES,
  );
};

export const readContactIdentityCache = contactRecordId =>
  readBoundedContactCache(CONTACT_IDENTITY_CACHE, contactRecordId, {
    maxAgeMs: CONTACT_IDENTITY_CACHE_TTL_MS,
  });

export const writeContactIdentityCache = (contactRecordId, identity) => {
  if (!identity) {
    return;
  }
  writeBoundedContactCache(
    CONTACT_IDENTITY_CACHE,
    contactRecordId,
    identity,
    CONTACT_IDENTITY_CACHE_MAX_ENTRIES,
    {
      maxAgeMs: CONTACT_IDENTITY_CACHE_TTL_MS,
    },
  );
};

export const readContactScrollAnchor = contactRecordId =>
  readBoundedContactCache(CONTACT_SCROLL_ANCHOR_CACHE, contactRecordId, {
    maxAgeMs: CONTACT_SCROLL_ANCHOR_TTL_MS,
  });

export const writeContactScrollAnchor = (contactRecordId, anchor) => {
  const anchorId = String(anchor?.anchorId || '').trim();
  const anchorTimestamp = Number(anchor?.anchorTimestamp || 0);
  if (!anchorId || !Number.isFinite(anchorTimestamp)) {
    return;
  }
  writeBoundedContactCache(
    CONTACT_SCROLL_ANCHOR_CACHE,
    contactRecordId,
    {
      anchorId,
      anchorTimestamp,
      conversationId: String(anchor?.conversationId || '').trim() || null,
    },
    CONTACT_SCROLL_ANCHOR_MAX_ENTRIES,
    {
      maxAgeMs: CONTACT_SCROLL_ANCHOR_TTL_MS,
    },
  );
};

export const clearContactScrollAnchor = contactRecordId => {
  const key = getContactCacheKey(contactRecordId);
  if (!key) {
    return;
  }
  CONTACT_SCROLL_ANCHOR_CACHE.delete(key);
};

/**
 * Invalidate base cache for a single contact (or all if omitted).
 * Keeps identity cache intact unless full clear is requested.
 */
export const invalidateContactDetailCache = contactRecordId => {
  const key = getContactCacheKey(contactRecordId);
  if (!key) {
    CONTACT_BASE_CACHE.clear();
    return;
  }
  CONTACT_BASE_CACHE.delete(key);
};

export const invalidateContactIdentityCache = contactRecordId => {
  const key = getContactCacheKey(contactRecordId);
  if (!key) {
    CONTACT_IDENTITY_CACHE.clear();
    return;
  }
  CONTACT_IDENTITY_CACHE.delete(key);
};

/**
 * Clear all contact detail caches (base, identity, scroll anchor) on logout or restore.
 */
export const clearAllContactDetailCaches = () => {
  CONTACT_BASE_CACHE.clear();
  CONTACT_IDENTITY_CACHE.clear();
  CONTACT_SCROLL_ANCHOR_CACHE.clear();
  cachedDevicePhoneByDigits = null;
};

// Keep caches coherent when ledger mutations or backup restores happen.
DeviceEventEmitter.addListener('ledger:updated', payload => {
  const contactRecordId = String(payload?.contactRecordId || '').trim();
  invalidateContactDetailCache(contactRecordId || null);
});
subscribeToBackupRestored(() => {
  clearAllContactDetailCaches();
});
