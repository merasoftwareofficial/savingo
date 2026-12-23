import {getMessagesPage} from './chatDatabase';
import {getLedgerTransactionsPage} from './ledgerDatabase';
import {compareChatTimelineItems} from './chatTimelineUpdates';

const mapMergedRows = (messages, transactions) =>
  [
    ...messages.map(data => ({id: `msg-${data.message_id}`, type: 'message', timestamp: Number(data.timestamp) || 0, data})),
    ...transactions.map(data => ({id: `txn-${data.id}`, type: 'transaction', timestamp: Number(data.transaction_date) || 0, data})),
  ].sort(compareChatTimelineItems);

// Both stores use the same cursor and tie-breaker; an offset cannot skip rows
// when a newer message arrives while the user scrolls older history.
export const loadChatHistoryPage = ({contactRecordId, conversationId, limit = 50, before = null}) => {
  const size = Math.max(1, Math.floor(Number(limit) || 50));
  const messages = conversationId ? getMessagesPage(conversationId, size + 1, before) : [];
  const transactions = getLedgerTransactionsPage(contactRecordId, size + 1, before);
  const merged = mapMergedRows(messages, transactions);
  const items = merged.slice(0, size);
  const last = items[items.length - 1];
  return {items, hasMore: merged.length > size, cursor: last ? {timestamp: last.timestamp, id: last.id} : before};
};

export const loadNewerChatHistoryPage = ({contactRecordId, conversationId, limit = 50, after}) => {
  if (!after) {
    return {items: [], hasNewer: false, newerCursor: null};
  }
  const size = Math.max(1, Math.floor(Number(limit) || 50));
  const messages = conversationId ? getMessagesPage(conversationId, size + 1, null, {after}) : [];
  const transactions = getLedgerTransactionsPage(contactRecordId, size + 1, null, {after});
  const merged = mapMergedRows(messages, transactions);
  // Keep the `size` items closest to `after` (which are at the tail of DESC-sorted `merged`).
  const hasNewer = merged.length > size;
  const items = hasNewer ? merged.slice(merged.length - size) : merged;
  const newest = items[0];
  return {
    items,
    hasNewer,
    newerCursor: newest ? {timestamp: newest.timestamp, id: newest.id} : after,
  };
};

export const loadChatHistoryWindow = ({contactRecordId, conversationId, anchor, halfLimit = 20}) => {
  if (!anchor?.anchorId) {
    const page = loadChatHistoryPage({contactRecordId, conversationId, limit: halfLimit * 2});
    return {
      items: page.items,
      anchorIndex: 0,
      hasMore: page.hasMore,
      cursor: page.cursor,
      hasNewer: false,
      newerCursor: null,
    };
  }
  const cursor = {timestamp: Number(anchor.anchorTimestamp) || 0, id: String(anchor.anchorId)};
  const size = Math.max(5, Math.floor(Number(halfLimit) || 20));
  const olderMsgs = conversationId ? getMessagesPage(conversationId, size + 1, cursor, {inclusive: true}) : [];
  const olderTxns = getLedgerTransactionsPage(contactRecordId, size + 1, cursor, {inclusive: true});
  const olderMerged = mapMergedRows(olderMsgs, olderTxns);
  const hasMore = olderMerged.length > size;
  const olderItems = olderMerged.slice(0, size);

  const newerMsgs = conversationId ? getMessagesPage(conversationId, size + 1, null, {after: cursor}) : [];
  const newerTxns = getLedgerTransactionsPage(contactRecordId, size + 1, null, {after: cursor});
  const newerMerged = mapMergedRows(newerMsgs, newerTxns);
  const hasNewer = newerMerged.length > size;
  const newerItems = hasNewer ? newerMerged.slice(newerMerged.length - size) : newerMerged;

  const items = [...newerItems, ...olderItems];
  const exactIdx = items.findIndex(item => item.id === cursor.id);
  const anchorIndex = exactIdx >= 0 ? exactIdx : Math.min(newerItems.length, Math.max(0, items.length - 1));
  const oldest = items[items.length - 1];
  const newest = items[0];
  return {
    items,
    anchorIndex,
    hasMore,
    cursor: oldest ? {timestamp: oldest.timestamp, id: oldest.id} : cursor,
    hasNewer,
    newerCursor: newest ? {timestamp: newest.timestamp, id: newest.id} : cursor,
  };
};
