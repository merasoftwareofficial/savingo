import {parseParchiiPayload} from './parchiiPayload';

const createTimeFormatter = () => {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      return new Intl.DateTimeFormat('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  } catch {
    // Fall back to Date#toLocaleTimeString below.
  }
  return null;
};

const createDateFormatter = () => {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      return new Intl.DateTimeFormat('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    }
  } catch {
    // Fall back to Date#toLocaleDateString below.
  }
  return null;
};

const createIndianNumberFormatter = () => {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
      return new Intl.NumberFormat('en-IN');
    }
  } catch {
    // Fall back to Number#toLocaleString below.
  }
  return null;
};

const TIME_FORMATTER = createTimeFormatter();
const DATE_FORMATTER = createDateFormatter();
const INDIAN_NUMBER_FORMATTER = createIndianNumberFormatter();

const messageMetaCache = new WeakMap();
const transactionMetaCache = new WeakMap();

export const getLocalDayKey = timestamp => {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) {
    return 0;
  }
  const date = new Date(ts);
  const year = date.getFullYear();
  if (!Number.isFinite(year)) {
    return 0;
  }
  return year * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
};

export const formatTimelineTime = timestamp => {
  const ts = Number(timestamp);
  const date = new Date(Number.isFinite(ts) ? ts : 0);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  if (TIME_FORMATTER) {
    return TIME_FORMATTER.format(date);
  }
  return date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const formatTimelineDate = timestamp => {
  const ts = Number(timestamp);
  const date = new Date(Number.isFinite(ts) ? ts : 0);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  if (DATE_FORMATTER) {
    return DATE_FORMATTER.format(date);
  }
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

export const formatIndianNumber = amount => {
  const absVal = Math.abs(Number(amount) || 0);
  if (INDIAN_NUMBER_FORMATTER) {
    return INDIAN_NUMBER_FORMATTER.format(absVal);
  }
  return absVal.toLocaleString('en-IN');
};

export const parseLedgerEditHistory = txn => {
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
  } catch {
    return [];
  }
};

export const parseMessageIsEdited = editHistoryRaw => {
  if (!editHistoryRaw) {
    return false;
  }
  try {
    const parsed = JSON.parse(editHistoryRaw);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
};

export const getMessageRenderMeta = message => {
  if (!message || typeof message !== 'object') {
    return {
      messageId: '',
      messageType: 'text',
      timestamp: 0,
      dayKey: 0,
      timeLabel: '',
      dateLabel: '',
      isEdited: false,
      parsedParchii: null,
      replyToId: '',
      replySenderId: '',
    };
  }
  const cached = messageMetaCache.get(message);
  if (cached) {
    return cached;
  }

  const messageId = String(message.message_id || message.id || '').trim();
  const messageType = String(message.message_type || 'text');
  const timestamp = Number(message.timestamp) || 0;
  const meta = {
    messageId,
    messageType,
    timestamp,
    dayKey: getLocalDayKey(timestamp),
    timeLabel: formatTimelineTime(timestamp),
    dateLabel: formatTimelineDate(timestamp),
    isEdited: parseMessageIsEdited(message.edit_history),
    parsedParchii:
      messageType === 'parchii'
        ? parseParchiiPayload(message.transaction_request_data)
        : null,
    replyToId: String(message.reply_to_message_id || '').trim(),
    replySenderId: String(message.reply_to_sender_id || '').trim(),
  };
  messageMetaCache.set(message, meta);
  return meta;
};

export const getTransactionRenderMeta = transaction => {
  if (!transaction || typeof transaction !== 'object') {
    return {
      txnId: '',
      transactionDate: 0,
      createdAt: 0,
      dayKey: 0,
      timeLabel: '',
      dateLabel: '',
      hasBackdatedTag: false,
      createdOnLabel: '',
      editHistory: [],
      linkedSlipPayload: null,
      amountAbsFormatted: '0',
    };
  }
  const cached = transactionMetaCache.get(transaction);
  if (cached) {
    return cached;
  }

  const txnId = String(transaction.id ?? '').trim();
  const transactionDate = Number(transaction.transaction_date) || 0;
  const createdAt = Number(transaction.created_at) || 0;
  const txnDayKey = getLocalDayKey(transactionDate);
  const createdDayKey = getLocalDayKey(createdAt);
  const hasBackdatedTag =
    txnDayKey > 0 && createdDayKey > 0 && txnDayKey !== createdDayKey;

  const meta = {
    txnId,
    transactionDate,
    createdAt,
    dayKey: txnDayKey,
    timeLabel: formatTimelineTime(transactionDate),
    dateLabel: formatTimelineDate(transactionDate),
    hasBackdatedTag,
    createdOnLabel: hasBackdatedTag ? formatTimelineDate(createdAt) : '',
    editHistory: parseLedgerEditHistory(transaction),
    linkedSlipPayload: transaction.parchii_data
      ? parseParchiiPayload(transaction.parchii_data)
      : null,
    amountAbsFormatted: formatIndianNumber(transaction.amount),
  };
  transactionMetaCache.set(transaction, meta);
  return meta;
};

const getTimelineEntryDayKey = item => {
  if (!item) {
    return 0;
  }
  if (item.type === 'message') {
    return getMessageRenderMeta(item.data).dayKey || getLocalDayKey(item.timestamp);
  }
  if (item.type === 'transaction') {
    return getTransactionRenderMeta(item.data).dayKey || getLocalDayKey(item.timestamp);
  }
  return getLocalDayKey(item.timestamp);
};

/**
 * Prepares the timeline list with date-header flags, grouping spacing, and
 * duplicate confirmed-slip deduplication using WeakMap-cached metadata.
 */
export const buildPreparedTimelineList = ({
  unifiedTimeline,
  selectionType,
  currentUserId,
}) => {
  const rawItems = Array.isArray(unifiedTimeline) ? unifiedTimeline : [];
  if (rawItems.length === 0) {
    return [];
  }

  let items = rawItems;
  if (selectionType) {
    items = rawItems.filter(item => item?.type === selectionType);
  } else {
    let txnSlipMessageIds = null;
    let txnIdsWithSlip = null;

    for (let i = 0; i < rawItems.length; i += 1) {
      const entry = rawItems[i];
      if (
        entry?.type === 'transaction' &&
        Number(entry.data?.is_deleted) !== 1 &&
        entry.data?.parchii_data
      ) {
        const meta = getTransactionRenderMeta(entry.data);
        if (meta.linkedSlipPayload) {
          const msgId = String(meta.linkedSlipPayload.messageId || '').trim();
          if (msgId) {
            if (!txnSlipMessageIds) txnSlipMessageIds = new Set();
            txnSlipMessageIds.add(msgId);
          }
          if (meta.txnId) {
            if (!txnIdsWithSlip) txnIdsWithSlip = new Set();
            txnIdsWithSlip.add(meta.txnId);
          }
        }
      }
    }

    if (txnSlipMessageIds || txnIdsWithSlip) {
      items = rawItems.filter(entry => {
        if (entry?.type !== 'message' || entry.data?.message_type !== 'parchii') {
          return true;
        }
        const msgMeta = getMessageRenderMeta(entry.data);
        if (msgMeta.messageId && txnSlipMessageIds?.has(msgMeta.messageId)) {
          return false;
        }
        const senderId = String(entry.data?.sender_id || '').trim();
        const isOwnMsg = !currentUserId || !senderId || senderId === currentUserId;
        if (
          isOwnMsg &&
          msgMeta.parsedParchii?.ledgerTxnId &&
          txnIdsWithSlip?.has(String(msgMeta.parsedParchii.ledgerTxnId))
        ) {
          return false;
        }
        return true;
      });
    }
  }

  const len = items.length;
  const prepared = new Array(len);
  for (let index = 0; index < len; index += 1) {
    const item = items[index];
    const nextItem = index + 1 < len ? items[index + 1] : null;
    const currentDayKey = getTimelineEntryDayKey(item);
    const nextDayKey = nextItem ? getTimelineEntryDayKey(nextItem) : 0;
    const showDate = currentDayKey > 0 && (!nextDayKey || currentDayKey !== nextDayKey);
    const isOldestItem = index === len - 1;
    const isGroupedWithPrev =
      !isOldestItem &&
      item?.type === 'message' &&
      nextItem?.type === 'message' &&
      !showDate &&
      Boolean(item.data?.sender_id) &&
      item.data.sender_id === nextItem.data?.sender_id;
    const timelineSpacing = isOldestItem
      ? 'none'
      : isGroupedWithPrev
        ? 'grouped'
        : 'spaced';
    prepared[index] =
      item.showDate === showDate && item.timelineSpacing === timelineSpacing
        ? item
        : {...item, showDate, timelineSpacing};
  }
  return prepared;
};
