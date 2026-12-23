import {useCallback, useMemo, useState} from 'react';
import Clipboard from '@react-native-clipboard/clipboard';
import {showAppAlert} from '../context/AppAlertBridge';
import {cancelComposerSend} from '../services/chatComposerHandoff';
import {deleteMessagesForEveryone} from '../services/messagingService';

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
  canDeleteTransaction,
  syncTransactionMutationEvent,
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
    setSelectionState({type, ids: next});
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

    const ordered = [...selectedEntries].sort(
      (a, b) => (a?.timestamp || 0) - (b?.timestamp || 0),
    );
    const payload = ordered
      .map(message => {
        const isSent = String(message?.sender_id || '') === String(currentUserId || '');
        const senderName = isSent ? 'You' : getContactFirstName();
        const timeLabel = formatTimeLabel(message?.timestamp);
        const textValue =
          String(message?.message_text || '').trim() ||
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
    clearSelectionMode();
  }, [
    clearSelectionMode,
    currentUserId,
    formatCurrency,
    formatDateLabel,
    formatTimeLabel,
    getContactFirstName,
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

  const handleDeleteSelected = useCallback(() => {
    const ids = Object.keys(selectedIds);
    if (ids.length === 0) {
      showToast('Nothing selected', 'error');
      return;
    }

    if (selectionType === 'transaction') {
      const deletable = selectedEntries.filter(txn =>
        canDeleteTransaction ? canDeleteTransaction(txn) : true,
      );
      if (deletable.length === 0) {
        showToast('Selected entries cannot be deleted', 'error');
        return;
      }
      showAppAlert(
        'Delete Entries',
        `Delete ${deletable.length} selected entr${deletable.length > 1 ? 'ies' : 'y'}?`,
        [
          {text: 'Cancel', style: 'cancel'},
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              try {
                setLoading(true);
                for (const txn of deletable) {
                  await deleteTransaction(txn.id);
                  await syncTransactionMutationEvent?.(txn, 'delete');
                }
                await loadData?.();
                await loadUnifiedTimeline?.(conversationId || null, {force: true});
                showToast(
                  `${deletable.length} entr${deletable.length > 1 ? 'ies' : 'y'} deleted`,
                  'success',
                );
                clearSelectionMode();
              } catch (error) {
                console.error('Failed to delete selected entries:', error);
                showToast('Failed to delete selected entries', 'error');
              } finally {
                setLoading(false);
              }
            },
          },
        ],
      );
      return;
    }

    const ownIds = [];
    const peerIds = [];
    selectedEntries.forEach(msg => {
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
  }, [
    canDeleteTransaction,
    clearSelectionMode,
    conversationId,
    currentUserId,
    deleteTransaction,
    executeDeleteForEveryone,
    executeLocalMessageDelete,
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
    clearSelectionMode,
    enterSelectionMode,
    selectRange,
    toggleItemSelection,
    handleCopySelected,
    handleDeleteSelected,
  };
};

export default useLedgerSelectionMode;
