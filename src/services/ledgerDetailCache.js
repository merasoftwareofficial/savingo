import {DeviceEventEmitter} from 'react-native';
import {subscribeToBackupRestored} from './backupRestoreEvents';

export const CONTACT_CACHE_TTL_MS = 20000;
const CONTACT_IDENTITY_CACHE_TTL_MS = Number.POSITIVE_INFINITY;
const CONTACT_BASE_CACHE_MAX_ENTRIES = 15;
const CONTACT_TIMELINE_CACHE_MAX_ENTRIES = 8;
const CONTACT_IDENTITY_CACHE_MAX_ENTRIES = 15;
const CONTACT_SCROLL_ANCHOR_MAX_ENTRIES = 15;
const CONTACT_SCROLL_ANCHOR_TTL_MS = 30 * 60 * 1000;
const CONTACT_TIMELINE_CACHE_MAX_ITEMS = 80;

const CONTACT_BASE_CACHE = new Map();
const CONTACT_TIMELINE_CACHE = new Map();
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

export const writeContactBaseCache = (contactRecordId, transactions, balance) => {
  writeBoundedContactCache(
    CONTACT_BASE_CACHE,
    contactRecordId,
    {
      transactions: Array.isArray(transactions) ? transactions : [],
      balance: balance || {
        netBalance: 0,
        totalPaid: 0,
        totalGet: 0,
        transactionCount: 0,
      },
    },
    CONTACT_BASE_CACHE_MAX_ENTRIES,
  );
};

export const readContactTimelineCache = contactRecordId =>
  readBoundedContactCache(CONTACT_TIMELINE_CACHE, contactRecordId, {
    maxAgeMs: CONTACT_CACHE_TTL_MS,
  });

export const writeContactTimelineCache = (
  contactRecordId,
  timeline,
  conversationId = null,
) => {
  const nextTimeline = Array.isArray(timeline)
    ? timeline.slice(0, CONTACT_TIMELINE_CACHE_MAX_ITEMS)
    : [];
  writeBoundedContactCache(
    CONTACT_TIMELINE_CACHE,
    contactRecordId,
    {
      timeline: nextTimeline,
      conversationId: String(conversationId || '').trim() || null,
    },
    CONTACT_TIMELINE_CACHE_MAX_ENTRIES,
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
 * Invalidate base & timeline caches for a single contact (or all if omitted).
 * Keeps identity cache intact unless full clear is requested.
 */
export const invalidateContactDetailCache = contactRecordId => {
  const key = getContactCacheKey(contactRecordId);
  if (!key) {
    CONTACT_BASE_CACHE.clear();
    CONTACT_TIMELINE_CACHE.clear();
    return;
  }
  CONTACT_BASE_CACHE.delete(key);
  CONTACT_TIMELINE_CACHE.delete(key);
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
 * Invalidate cached timeline entries matching a conversationId when
 * background chat messages/deletes/statuses arrive.
 */
export const invalidateContactTimelineByConversationId = conversationId => {
  const cleanConvId = String(conversationId || '').trim();
  if (!cleanConvId) {
    return;
  }
  Array.from(CONTACT_TIMELINE_CACHE.entries()).forEach(([key, entry]) => {
    if (String(entry?.conversationId || '').trim() === cleanConvId) {
      CONTACT_TIMELINE_CACHE.delete(key);
    }
  });
};

/**
 * Clear all contact detail caches (base, timeline, identity) on logout or restore.
 */
export const clearAllContactDetailCaches = () => {
  CONTACT_BASE_CACHE.clear();
  CONTACT_TIMELINE_CACHE.clear();
  CONTACT_IDENTITY_CACHE.clear();
  CONTACT_SCROLL_ANCHOR_CACHE.clear();
};

// Keep caches coherent when ledger mutations or backup restores happen.
DeviceEventEmitter.addListener('ledger:updated', payload => {
  const contactRecordId = String(payload?.contactRecordId || '').trim();
  invalidateContactDetailCache(contactRecordId || null);
});
subscribeToBackupRestored(() => {
  clearAllContactDetailCaches();
});
