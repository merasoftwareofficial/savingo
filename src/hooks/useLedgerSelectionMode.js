import {useCallback, useMemo, useState} from 'react';
import {DeviceEventEmitter} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';
import {showAppAlert} from '../context/AppAlertBridge';
import {cancelComposerSend} from '../services/chatComposerHandoff';
import {deleteMessagesForEveryone} from '../services/messagingService';
import {formatParchiiForClipboard} from '../utils/parchiiPayload';

const haveSameSelectedKeys = (left = {}, right = {}) => {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  for (let i = 0; i < leftKeys.length; i += 1) {
    if (!right[leftKeys[i]]) {
      return false;
    }
  }
  return true;
};

const useLedgerSelectionMode = ({
  timelineForList,
  currentUserId,
  getContactFirstName,
  formatTimeLabel,
  formatDateLabel,
  formatCurrency,
  showToast,
  setLoading,
  deleteMessagesHard,
  deleteTransaction,
  hardDeleteTransaction,
  canDeleteTransaction,
  canSyncDeleteForEveryone = false,
  syncTransactionMutationEvent,
  syncSelectedTransactions,
  contactRecordId,
  conversationId,
  resolvePeerUserId,
  getLatestConversationMessage,
  updateConversation,
  loadData,
  loadUnifiedTimeline,
  onMessagesDeleted,
}) => {
  const [selectionState, setSelectionState] = useState({
    type: null, // null | 'message' | 'transaction'
    ids: {},
  });
  const selectionType = selectionState.type;
  const selectedIds = selectionState.ids;
  const isSelectionMode = selectionType !== null;
  const timelineItems = useMemo(
    () => (Array.isArray(timelineForList) ? timelineForList : []),
    [timelineForList],
  );

  const getItemId = useCallback(item => {
    if (!item) return '';
    if (item.type === 'message') {
      return String(item.data?.message_id || item.data?.id || '').trim();
    }
    if (item.type === 'transaction') {
      return String(item.data?.id || '').trim();
    }
    return '';
  }, []);

  const clearSelectionMode = useCallback(() => {
    setSelectionState({type: null, ids: {}});
  }, []);

  const enterSelectionMode = useCallback((type, itemId) => {
    const id = String(itemId || '').trim();
    if (!id || (type !== 'message' && type !== 'transaction')) {
      return;
    }
    setSelectionState(prev =>
      prev.type === type
        ? {type: prev.type, ids: {...prev.ids, [id]: true}}
        : {type, ids: {[id]: true}},
    );
  }, []);

  const selectRange = useCallback((type, ids = [], baseIds = null) => {
    if (type !== 'message' && type !== 'transaction') {
      return;
    }
    const next = baseIds && typeof baseIds === 'object' ? {...baseIds} : {};
    ids.forEach(rawId => {
      const id = String(rawId || '').trim();
      if (id) next[id] = true;
    });
    if (Object.keys(next).length === 0) {
      return;
    }
    setSelectionState(prev =>
      prev.type === type && haveSameSelectedKeys(prev.ids, next)
        ? prev
        : {type, ids: next},
    );
  }, []);

  const toggleItemSelection = useCallback((type, itemId) => {
    const id = String(itemId || '').trim();
    if (!id || (type !== 'message' && type !== 'transaction')) {
      return;
    }
    setSelectionState(prev => {
      const nextIds = {...prev.ids};
      if (nextIds[id]) {
        delete nextIds[id];
      } else {
        nextIds[id] = true;
      }
      if (Object.keys(nextIds).length === 0) {
        return {type: null, ids: {}};
      }
      return {type: prev.type || type, ids: nextIds};
    });
  }, []);

  const selectedEntries = useMemo(() => {
    if (!selectionType) return [];
    const selected = [];
    timelineItems.forEach(item => {
      if (item?.type !== selectionType) return;
      const id = getItemId(item);
      if (id && selectedIds[id]) {
        selected.push(item.data);
      }
    });
    return selected;
  }, [getItemId, selectedIds, selectionType, timelineItems]);

  const selectedCount = selectedEntries.length;

  const selectableIdsForActiveType = useMemo(() => {
    if (!selectionType) return [];
    const ids = [];
    timelineItems.forEach(item => {
      if (item?.type !== selectionType) return;
      const id = getItemId(item);
      if (id) ids.push(id);
    });
    return ids;
  }, [getItemId, selectionType, timelineItems]);

  const allSelected =
    selectableIdsForActiveType.length > 0 &&
    selectedCount === selectableIdsForActiveType.length;

  const handleToggleSelectAll = useCallback(() => {
    if (!selectionType || selectableIdsForActiveType.length === 0) {
      return;
    }
    if (allSelected) {
      clearSelectionMode();
      return;
    }
    const nextIds = {};
    selectableIdsForActiveType.forEach(id => {
      nextIds[id] = true;
    });
    setSelectionState({type: selectionType, ids: nextIds});
  }, [allSelected, clearSelectionMode, selectableIdsForActiveType, selectionType]);

  const handleSyncSelected = useCallback(async () => {
    if (selectionType !== 'transaction') {
      return;
    }
    if (selectedEntries.length === 0) {
      showToast('Nothing selected', 'error');
      return;
    }
    if (typeof syncSelectedTransactions !== 'function') {
      return;
    }
    const ordered = [...selectedEntries].sort(
      (a, b) => Number(a?.transaction_date || 0) - Number(b?.transaction_date || 0),
    );
    const result = await syncSelectedTransactions(ordered);
    if (result?.completed !== false) {
      clearSelectionMode();
    }
  }, [
    clearSelectionMode,
    selectedEntries,
    selectionType,
    showToast,
    syncSelectedTransactions,
  ]);

  const copyMessageList = useCallback(
    messagesToCopy => {
      if (!Array.isArray(messagesToCopy) || messagesToCopy.length === 0) {
        showToast('Nothing selected', 'error');
        return;
      }
      const ordered = [...messagesToCopy].sort(
        (a, b) => (a?.timestamp || 0) - (b?.timestamp || 0),
      );
      const payload = ordered
        .map(message => {
          const isSent = String(message?.sender_id || '') === String(currentUserId || '');
          const senderName = isSent ? 'You' : getContactFirstName();
          const timeLabel = formatTimeLabel(message?.timestamp);
          const textValue =
            message?.message_type === 'parchii'
              ? (formatParchiiForClipboard(message?.transaction_request_data, formatCurrency) ||
                  String(message?.message_text || '').trim())
              : String(message?.message_text || '').trim() ||
                (message?.message_type === 'voice'
                  ? '[Voice message]'
                  : message?.message_type === 'image'
                    ? '[Photo]'
                    : '');
          return `${senderName} • ${timeLabel}\n${textValue}`;
        })
        .join('\n\n');

      Clipboard.setString(payload);
      showToast(`${ordered.length} message${ordered.length > 1 ? 's' : ''} copied`, 'success');
    },
    [currentUserId, formatCurrency, formatTimeLabel, getContactFirstName, showToast],
  );

  const handleCopySelected = useCallback(() => {
    if (selectedEntries.length === 0) {
      showToast('Nothing selected', 'error');
      return;
    }
    if (selectionType === 'transaction') {
      const ordered = [...selectedEntries].sort(
        (a, b) => Number(a?.transaction_date || 0) - Number(b?.transaction_date || 0),
      );
      const payload = ordered
        .map(txn => {
          const isPaid = txn?.type === 'paid';
          const amt = formatCurrency ? formatCurrency(Number(txn?.amount) || 0) : String(txn?.amount || 0);
          const dateStr = formatDateLabel ? formatDateLabel(txn?.transaction_date) : '';
          const timeStr = formatTimeLabel(txn?.transaction_date);
          const note = String(txn?.note || '').trim();
          return `${isPaid ? '-' : '+'} ${amt} • ${dateStr} ${timeStr}${note ? `\n${note}` : ''}`;
        })
        .join('\n\n');
      Clipboard.setString(payload);
      showToast(`${ordered.length} entr${ordered.length > 1 ? 'ies' : 'y'} copied`, 'success');
      clearSelectionMode();
      return;
    }

    copyMessageList(selectedEntries);
    clearSelectionMode();
  }, [
    clearSelectionMode,
    copyMessageList,
    formatCurrency,
    formatDateLabel,
    formatTimeLabel,
    selectedEntries,
    selectionType,
    showToast,
  ]);

  const executeLocalMessageDelete = useCallback(
    async targetIds => {
      let cancelledLocalIds = [];
      try {
        setLoading(true);
        const outgoing = timelineItems.filter(
          item =>
            item.type === 'message' &&
            item.data?.sender_id === currentUserId &&
            targetIds.includes(getItemId(item)),
        );
        await Promise.all(
          outgoing.map(item => cancelComposerSend(getItemId(item), currentUserId)),
        );
        cancelledLocalIds = outgoing
          .filter(item => item.data?.local_only)
          .map(item => getItemId(item));
        if (cancelledLocalIds.length) onMessagesDeleted?.(cancelledLocalIds);
        deleteMessagesHard(targetIds);
        const persistedIds = targetIds.filter(id => !cancelledLocalIds.includes(id));
        if (persistedIds.length) onMessagesDeleted?.(persistedIds);

        if (conversationId) {
          const latestMessage = getLatestConversationMessage(conversationId);
          updateConversation(conversationId, {
            lastMessageText: latestMessage?.message_text || '',
            lastMessageTimestamp: latestMessage?.timestamp || 0,
          });
          await loadUnifiedTimeline(conversationId, {force: true});
        }
        showToast(
          `${targetIds.length} message${targetIds.length > 1 ? 's' : ''} deleted`,
          'success',
        );
        clearSelectionMode();
      } catch (error) {
        console.error('Failed to delete selected messages:', error);
        if (cancelledLocalIds.length === targetIds.length) clearSelectionMode();
        showToast(
          cancelledLocalIds.length
            ? 'Pending sends cancelled. Some history could not be deleted.'
            : 'Failed to delete selected messages',
          'error',
        );
      } finally {
        setLoading(false);
      }
    },
    [
      clearSelectionMode,
      conversationId,
      currentUserId,
      deleteMessagesHard,
      getItemId,
      getLatestConversationMessage,
      loadUnifiedTimeline,
      onMessagesDeleted,
      setLoading,
      showToast,
      timelineItems,
      updateConversation,
    ],
  );

  const executeDeleteForEveryone = useCallback(
    async ownIds => {
      const peerUid = resolvePeerUserId ? await resolvePeerUserId() : '';
      if (!conversationId || !peerUid) {
        showToast('Cannot delete for everyone right now', 'error');
        return;
      }
      try {
        setLoading(true);
        const outgoing = timelineItems.filter(
          item =>
            item.type === 'message' &&
            item.data?.sender_id === currentUserId &&
            ownIds.includes(getItemId(item)),
        );
        await Promise.all(
          outgoing.map(item => cancelComposerSend(getItemId(item), currentUserId)),
        );
        const serverIds = outgoing
          .filter(item => !item.data?.local_only)
          .map(item => getItemId(item));
        if (serverIds.length > 0) {
          await deleteMessagesForEveryone({
            conversationId,
            receiverId: peerUid,
            messageIds: serverIds,
          });
        }
        onMessagesDeleted?.(ownIds);
        deleteMessagesHard(ownIds);
        const latestMessage = getLatestConversationMessage(conversationId);
        updateConversation(conversationId, {
          lastMessageText: latestMessage?.message_text || '',
          lastMessageTimestamp: latestMessage?.timestamp || 0,
        });
        await loadUnifiedTimeline(conversationId, {force: true});
        showToast(
          `${ownIds.length} message${ownIds.length > 1 ? 's' : ''} deleted for everyone`,
          'success',
        );
        clearSelectionMode();
      } catch (error) {
        console.error('Failed to delete for everyone:', error);
        showToast(error?.message || 'Failed to delete for everyone', 'error');
      } finally {
        setLoading(false);
      }
    },
    [
      clearSelectionMode,
      conversationId,
      currentUserId,
      deleteMessagesHard,
      getItemId,
      getLatestConversationMessage,
      loadUnifiedTimeline,
      onMessagesDeleted,
      resolvePeerUserId,
      setLoading,
      showToast,
      timelineItems,
      updateConversation,
    ],
  );

  const deleteMessageList = useCallback(
    messagesToDelete => {
      const ownIds = [];
      const peerIds = [];
      (messagesToDelete || []).forEach(msg => {
        const id = String(msg?.message_id || msg?.id || '').trim();
        if (!id) return;
        if (String(msg?.sender_id || '') === String(currentUserId || '')) {
          ownIds.push(id);
        } else {
          peerIds.push(id);
        }
      });

      const visibleTargetIds = [...ownIds, ...peerIds];
      const count = visibleTargetIds.length;
      if (count === 0) {
        showToast('Nothing selected', 'error');
        return;
      }
      const buttons = [{text: 'Cancel', style: 'cancel'}];
      if (ownIds.length > 0 && peerIds.length === 0) {
        buttons.push({
          text: 'Delete for everyone',
          style: 'destructive',
          onPress: () => executeDeleteForEveryone(ownIds),
        });
      } else if (ownIds.length > 0 && peerIds.length > 0) {
        buttons.push({
          text: `Delete my ${ownIds.length} for everyone`,
          style: 'destructive',
          onPress: () => executeDeleteForEveryone(ownIds),
        });
      }
      buttons.push({
        text: 'Delete for me',
        style: 'destructive',
        onPress: () => executeLocalMessageDelete(visibleTargetIds),
      });

      showAppAlert(
        'Delete Messages',
        peerIds.length > 0 && ownIds.length > 0
          ? `${count} messages selected (only your ${ownIds.length} can be deleted for everyone).`
          : `Delete ${count} selected message${count > 1 ? 's' : ''}?`,
        buttons,
      );
    },
    [currentUserId, executeDeleteForEveryone, executeLocalMessageDelete, showToast],
  );

  const handleDeleteSelected = useCallback(() => {
    const ids = Object.keys(selectedIds);
    if (ids.length === 0) {
      showToast('Nothing selected', 'error');
      return;
    }

    if (selectionType === 'transaction') {
      const candidates = selectedEntries.filter(txn =>
        canDeleteTransaction ? canDeleteTransaction(txn) : true,
      );
      if (candidates.length === 0) {
        showToast('Selected entries cannot be deleted', 'error');
        return;
      }
      const liveTxns = candidates.filter(t => Number(t?.is_deleted) !== 1);
      const alreadyDeletedTxns = candidates.filter(t => Number(t?.is_deleted) === 1);

      const executeBatchTxnDelete = async mode => {
        try {
          setLoading(true);
          if (mode === 'hard_local') {
            for (const txn of alreadyDeletedTxns) {
              await hardDeleteTransaction?.(txn.id);
            }
          } else {
            for (const txn of liveTxns) {
              await deleteTransaction(txn.id);
              if (mode === 'everyone') {
                await syncTransactionMutationEvent?.(txn, 'delete');
              }
            }
            if (mode === 'me') {
              for (const txn of alreadyDeletedTxns) {
                await hardDeleteTransaction?.(txn.id);
              }
            }
          }
          await loadData?.({force: true});
          await loadUnifiedTimeline?.(conversationId || null, {force: true});
          DeviceEventEmitter.emit('ledger:updated', {contactRecordId});
          const count = mode === 'hard_local' ? alreadyDeletedTxns.length : liveTxns.length;
          const label =
            mode === 'hard_local'
              ? `${count} deleted entr${count > 1 ? 'ies' : 'y'} removed from phone`
              : mode === 'everyone'
                ? `${count} entr${count > 1 ? 'ies' : 'y'} deleted for everyone`
                : `${count} entr${count > 1 ? 'ies' : 'y'} deleted for you`;
          showToast(label, 'success');
          clearSelectionMode();
        } catch (error) {
          console.error('Failed to delete selected entries:', error);
          showToast('Failed to delete selected entries', 'error');
        } finally {
          setLoading(false);
        }
      };

      if (liveTxns.length === 0 && alreadyDeletedTxns.length > 0) {
        showAppAlert(
          'Remove Deleted Entries',
          `Remove ${alreadyDeletedTxns.length} deleted entr${
            alreadyDeletedTxns.length > 1 ? 'ies' : 'y'
          } from your phone? The other user will still keep their copy.`,
          [
            {text: 'Cancel', style: 'cancel'},
            {
              text: 'Remove from my phone',
              style: 'destructive',
              onPress: () => executeBatchTxnDelete('hard_local'),
            },
          ],
        );
        return;
      }

      const txnButtons = [{text: 'Cancel', style: 'cancel'}];
      if (canSyncDeleteForEveryone) {
        txnButtons.push({
          text: 'Delete for everyone',
          style: 'destructive',
          onPress: () => executeBatchTxnDelete('everyone'),
        });
      }
      txnButtons.push({
        text: canSyncDeleteForEveryone ? 'Delete for me' : 'Delete',
        style: 'destructive',
        onPress: () => executeBatchTxnDelete('me'),
      });

      showAppAlert(
        'Delete Entries',
        canSyncDeleteForEveryone
          ? `Delete ${liveTxns.length} selected entr${liveTxns.length > 1 ? 'ies' : 'y'}?`
          : `Delete ${liveTxns.length} selected entr${liveTxns.length > 1 ? 'ies' : 'y'} from your phone?`,
        txnButtons,
      );
      return;
    }

    deleteMessageList(selectedEntries);
  }, [
    canDeleteTransaction,
    canSyncDeleteForEveryone,
    clearSelectionMode,
    contactRecordId,
    conversationId,
    deleteMessageList,
    deleteTransaction,
    hardDeleteTransaction,
    loadData,
    loadUnifiedTimeline,
    selectedEntries,
    selectedIds,
    selectionType,
    setLoading,
    showToast,
    syncTransactionMutationEvent,
  ]);

  return {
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
  };
};

export default useLedgerSelectionMode;
