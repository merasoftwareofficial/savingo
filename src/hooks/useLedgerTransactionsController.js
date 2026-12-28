import {useCallback} from 'react';
import {DeviceEventEmitter} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  approveLedgerTransaction,
  createTransaction as createLedgerTransaction,
  deleteTransaction,
  findLedgerTransactionIdBySlip,
  getTransactionById as getLedgerTransactionById,
  hardDeleteTransaction,
  setLedgerTransactionOriginKey,
  updateLedgerTransactionAmount,
  updateLedgerTransactionFromSlip,
  updateLedgerTransactionNote,
  upsertParchiiCatalogItems,
} from '../services/ledgerDatabase';
import {
  getLatestConversationMessage,
  getMessageById,
  updateConversation,
  updateMessage,
} from '../services/chatDatabase';
import {
  commitLedgerEntryCommand,
  hydrateLedgerContactBaseFromDb,
} from '../services/ledgerCommandService';
import {
  buildLedgerCreateEvent,
  buildLedgerDeleteEvent,
  buildLedgerUpdateEvent,
  sendLedgerEvent,
} from '../services/ledgerSyncService';
import {sendParchiiAction} from '../services/messagingService';
import {isInstalledAppUser} from '../services/ledgerChatIdentityService';
import {upsertChatTimelineMessage} from '../services/chatTimelineUpdates';
import {
  buildParchiiSummaryText,
  serializeParchiiPayload,
} from '../utils/parchiiPayload';
import {parseLedgerEditHistory} from '../utils/ledgerTimelineFormatters';

export const canDeleteLedgerTransaction = txn =>
  Boolean(txn && txn.id !== null && txn.id !== undefined);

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

const encodeCanonicalOriginTxnId = (sourceUserIdValue, originTxnIdValue) =>
  `canon#${encodeURIComponent(sourceUserIdValue)}#${encodeURIComponent(originTxnIdValue)}`;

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
    // eslint-disable-next-line no-bitwise
    hash = (hash * 31 + payload.charCodeAt(i)) >>> 0;
  }
  return `${prefix}:${sourceUserId}:${canonicalSourceUserId}:${canonicalOriginTxnId}:${op}:v${editCountVal}:${hash.toString(36)}`;
};

const useLedgerTransactionsController = ({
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
  resolvePeerUserIdForSync,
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
}) => {
  const loadLedgerBaseData = useCallback(() => {
    const result = hydrateLedgerContactBaseFromDb({recordId: contactRecordId});
    const bal = result?.balance || {
      netBalance: 0,
      totalPaid: 0,
      totalGet: 0,
      transactionCount: 0,
    };
    const afterMap = result?.balanceAfterById || {};
    setBalance(bal);
    setBalanceAfterById(afterMap);
    writeContactBaseCache(contactRecordId, bal, afterMap);
    blinkLog?.('base-load-success', {
      contactId: contactRecordId,
      txCount: Number(bal?.transactionCount || 0),
      netBalance: Number(bal?.netBalance || 0),
    });

    return {bal, balanceAfterById: afterMap};
  }, [
    blinkLog,
    contactRecordId,
    setBalance,
    setBalanceAfterById,
    writeContactBaseCache,
  ]);

  const isOwnLedgerTransaction = useCallback(
    txn => {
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
      return false;
    },
    [
      appUser?.firebaseUid,
      appUser?.userId,
      contact?.firebaseUid,
      contact?.userId,
      currentUserId,
    ],
  );

  const canEditTransaction = useCallback(
    txn => {
      if (!txn) {
        return false;
      }
      const txnSourceUserId = String(txn.source_user_id || '').trim();
      const currentUserIdValue = String(currentUserId || '').trim();
      if (!txnSourceUserId || !currentUserIdValue || txnSourceUserId !== currentUserIdValue) {
        return false;
      }
      if (Number(txn.is_deleted) === 1 || Number(txn.edit_count) >= 3) {
        return false;
      }
      return txn.id !== null && txn.id !== undefined;
    },
    [currentUserId],
  );

  const canEditRemarkTransaction = useCallback(
    txn => {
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
    },
    [currentUserId],
  );

  const isCreatorRestrictedEdit = useCallback(
    txn => {
      if (!txn) {
        return false;
      }
      const txnSourceUserId = String(txn.source_user_id || '').trim();
      const currentUserIdValue = String(currentUserId || '').trim();
      if (!txnSourceUserId || !currentUserIdValue) {
        return false;
      }
      return txnSourceUserId !== currentUserIdValue;
    },
    [currentUserId],
  );

  const resolveCanonicalOriginForTransaction = useCallback(
    async txn => {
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
    },
    [currentUserId],
  );

  const submitCoreEntry = useCallback(
    async ({overrides = null}) => {
      const entryType = overrides?.transactionType || 'paid';
      const noteValue = overrides?.note ?? '';
      const imageUri = String(overrides?.imageUri || '').trim();
      const parchiiData = String(overrides?.parchiiData || '').trim();
      const amountValue = Number(overrides?.amount ?? 0);
      const overrideTransactionDate = parseEntryDateToTimestamp(
        overrides?.entryDateIso ?? overrides?.transactionDate ?? null,
      );
      const resolvedSourceUserId =
        currentUserId || (await AsyncStorage.getItem('firebaseUid'));
      const resolvedPeerUserId = await resolvePeerUserIdForSync();
      const syncEnabled = Boolean(
        syncAllEntriesEnabled && (!isSelfContact || selfMirrorEnabled),
      );
      const commandResult = await commitLedgerEntryCommand({
        recordId: contact?.recordID,
        entryType,
        amountValue,
        noteValue,
        imageUri,
        parchiiData,
        transactionDate: overrideTransactionDate,
        syncEnabled,
        sourceUserId: resolvedSourceUserId,
        peerUserId: resolvedPeerUserId,
        parseLedgerEditHistory,
      });

      if (commandResult?.committed === true) {
        persistDraftContactOnce?.();
      }

      if (syncEnabled && commandResult?.localTxn?.id) {
        perfLog?.('[LEDGER_SYNC] queued after local commit', {
          originTxnId: commandResult.localTxn.id,
          sourceUserId: resolvedSourceUserId,
          peerUserId: resolvedPeerUserId,
          type: entryType,
          amount: amountValue,
        });
      }

      return {
        committed: commandResult?.committed === true,
        createdTxn: commandResult?.createdTxn,
        entryType,
        amountValue,
        noteValue,
        resolvedSourceUserId,
      };
    },
    [
      contact?.recordID,
      currentUserId,
      isSelfContact,
      perfLog,
      persistDraftContactOnce,
      resolvePeerUserIdForSync,
      selfMirrorEnabled,
      syncAllEntriesEnabled,
    ],
  );

  const submitTransaction = useCallback(
    async (overrides = null) => {
      setLoading(true);
      try {
        const {entryType, committed} = await submitCoreEntry({
          overrides: {
            ...overrides,
            transactionType: overrides?.transactionType || 'paid',
            note: overrides?.note ?? '',
            amount: Number(overrides?.amount ?? 0),
          },
        });
        if (!committed) {
          throw new Error('ledger_commit_not_confirmed');
        }
        setLoading(false);
        showToast(
          `${entryType === 'paid' ? 'Payment' : 'Receipt'} recorded successfully`,
          'success',
        );
        queueLedgerStateRefresh(entryType === 'paid' ? 'paid-submit' : 'get-submit');
      } catch (error) {
        console.error('Failed to add transaction:', error);
        showToast('Failed to record transaction', 'error');
        setLoading(false);
      }
    },
    [queueLedgerStateRefresh, setLoading, showToast, submitCoreEntry],
  );

  const syncTransactionMutationEvent = useCallback(
    async (txn, op = 'update') => {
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
        const resolvedPeerUserId = await resolvePeerUserIdForSync();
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
    },
    [
      contact?.recordID,
      currentUserId,
      isSelfContact,
      resolveCanonicalOriginForTransaction,
      resolvePeerUserIdForSync,
      selfMirrorEnabled,
      syncAllEntriesEnabled,
    ],
  );

  const syncSingleTransactionPayload = useCallback(
    async (txn, {resolvedSourceUserId, resolvedPeerUserId}) => {
      const amountValue = Math.abs(Number(txn?.amount || 0));
      if (!amountValue) {
        return {skipped: true, reason: 'invalid_amount'};
      }
      const timestamp =
        Number(txn.transaction_date || txn.created_at || Date.now()) || Date.now();
      const entryType = txn.type === 'get' ? 'get' : 'paid';
      const canonicalOrigin = await resolveCanonicalOriginForTransaction(txn);
      if (
        !canonicalOrigin?.canonicalSourceUserId ||
        !canonicalOrigin?.canonicalOriginTxnId
      ) {
        throw new Error('Unable to resolve canonical origin');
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
    },
    [contact?.recordID, resolveCanonicalOriginForTransaction],
  );

  const syncSpecificTransactionWithUser = useCallback(
    async txn => {
      if (!txn) return;
      if (!contact?.recordID) {
        showToast('Contact information not found', 'error');
        return;
      }
      if (!syncAllEntriesEnabled) {
        showToast('Turn on sync enteries with user first', 'error');
        return;
      }
      if (isContactBlocked) {
        showToast('Unblock this contact to sync entries', 'error');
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
        const resolvedPeerUserId = await resolvePeerUserIdForSync();
        if (!resolvedPeerUserId) {
          throw new Error('Could not resolve contact app user');
        }
        const result = await syncSingleTransactionPayload(txn, {
          resolvedSourceUserId,
          resolvedPeerUserId,
        });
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
    },
    [
      contact?.recordID,
      currentUserId,
      isContactBlocked,
      isSelfContact,
      resolvePeerUserIdForSync,
      selfMirrorEnabled,
      setSyncingSelectedEntry,
      showToast,
      syncAllEntriesEnabled,
      syncSingleTransactionPayload,
    ],
  );

  const syncSelectedTransactions = useCallback(
    async txns => {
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
      if (isContactBlocked) {
        showToast('Unblock this contact to sync entries', 'error');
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
        const resolvedPeerUserId = await resolvePeerUserIdForSync();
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
    },
    [
      contact?.recordID,
      currentUserId,
      isContactBlocked,
      isSelfContact,
      resolvePeerUserIdForSync,
      selfMirrorEnabled,
      setSyncingSelectedEntry,
      showToast,
      syncAllEntriesEnabled,
      syncSingleTransactionPayload,
    ],
  );

  const handleSyncSlipWithUser = useCallback(
    async slipInfo => {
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
      await syncSpecificTransactionWithUser(targetTxn);
    },
    [showToast, syncSpecificTransactionWithUser],
  );

  const saveEditedTransactionAmount = useCallback(
    async ({transaction, rawAmount, onDone}) => {
      if (!transaction) return;
      const parsed = parseFloat(String(rawAmount).replace(/[^0-9.]/g, ''));
      if (!parsed || parsed <= 0) {
        showToast('Please enter a valid amount.', 'error');
        return;
      }
      if (!canEditTransaction(transaction)) {
        showToast('Edit not allowed.', 'error');
        return;
      }
      const nextEditCount = Number(transaction.edit_count || 0) + 1;
      setLoading(true);
      try {
        await updateLedgerTransactionAmount(transaction.id, parsed, nextEditCount);
        const updatedTxn = getLedgerTransactionById(transaction.id) || transaction;
        onDone?.();
        loadLedgerBaseData();
        await loadUnifiedTimeline(conversationId || null, {force: true});
        DeviceEventEmitter.emit('ledger:updated', {contactRecordId});
        await syncTransactionMutationEvent(updatedTxn, 'update');
      } catch (error) {
        console.error('Failed to update amount:', error);
        themedAlert('Error', 'Failed to update amount. Please try again.');
      } finally {
        setLoading(false);
      }
    },
    [
      canEditTransaction,
      contactRecordId,
      conversationId,
      loadLedgerBaseData,
      loadUnifiedTimeline,
      setLoading,
      showToast,
      syncTransactionMutationEvent,
      themedAlert,
    ],
  );

  const saveEditedTransactionRemark = useCallback(
    async ({transaction, rawRemark, onDone}) => {
      if (!transaction) return;
      if (!canEditRemarkTransaction(transaction)) {
        showToast('Edit not allowed.', 'error');
        return;
      }
      const nextRemark = String(rawRemark || '').trim();
      setLoading(true);
      try {
        await updateLedgerTransactionNote(transaction.id, nextRemark);
        const updatedTxn = getLedgerTransactionById(transaction.id) || {
          ...transaction,
          note: nextRemark,
        };
        onDone?.();
        loadLedgerBaseData();
        await loadUnifiedTimeline(conversationId || null, {force: true});
        DeviceEventEmitter.emit('ledger:updated', {contactRecordId});
        await syncTransactionMutationEvent(updatedTxn, 'update');
      } catch (error) {
        console.error('Failed to update remark:', error);
        themedAlert('Error', 'Failed to update remark. Please try again.');
      } finally {
        setLoading(false);
      }
    },
    [
      canEditRemarkTransaction,
      contactRecordId,
      conversationId,
      loadLedgerBaseData,
      loadUnifiedTimeline,
      setLoading,
      showToast,
      syncTransactionMutationEvent,
      themedAlert,
    ],
  );

  const promptDeleteTransaction = useCallback(
    ({transaction, onCloseMenu}) => {
      if (!transaction || !canDeleteLedgerTransaction(transaction)) {
        return;
      }
      const isAlreadyDeleted = Number(transaction.is_deleted) === 1;

      const executeSingleDelete = async mode => {
        setLoading(true);
        try {
          if (mode === 'hard_local') {
            await hardDeleteTransaction(transaction.id);
          } else {
            await deleteTransaction(transaction.id);
          }
          onCloseMenu?.();
          loadLedgerBaseData();
          await loadUnifiedTimeline(conversationId || null, {force: true});
          DeviceEventEmitter.emit('ledger:updated', {contactRecordId});
          if (mode === 'everyone') {
            await syncTransactionMutationEvent(transaction, 'delete');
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
    },
    [
      appUser,
      contactRecordId,
      conversationId,
      isAppUser,
      isSelfContact,
      loadLedgerBaseData,
      loadUnifiedTimeline,
      selfMirrorEnabled,
      setLoading,
      syncAllEntriesEnabled,
      syncTransactionMutationEvent,
      themedAlert,
    ],
  );

  const handleConfirmParchii = useCallback(
    async ({entryType, title = '', items = [], totalAmount = 0, onClosed}) => {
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
        !isContactBlocked &&
          isAppUser === true &&
          conversationId &&
          appUser &&
          isInstalledAppUser(appUser),
      );
      const plannedMessageId = canSendChatParchii
        ? `msg_${now}_${Math.random().toString(36).slice(2, 11)}`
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
        const {committed, createdTxn} = await submitCoreEntry({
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

        onClosed?.();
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
    },
    [
      appUser,
      chatHandleSendParchiiMessage,
      conversationId,
      currencySymbol,
      isAppUser,
      isContactBlocked,
      queueLedgerStateRefresh,
      scrollToLatest,
      setLoading,
      showToast,
      submitCoreEntry,
    ],
  );

  const handleUpdateSlip = useCallback(
    async ({
      initialSlip,
      entryType,
      title = '',
      items = [],
      totalAmount = 0,
      onClosed,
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
        createdAt:
          initialSlip.payload?.createdAt || initialSlip.timestamp || now,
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
              setUnifiedTimeline(prev =>
                upsertChatTimelineMessage(prev, updatedMsg),
              );
            }
          }
        }

        loadLedgerBaseData();
        await loadUnifiedTimeline(conversationId || null, {force: true});
        DeviceEventEmitter.emit('ledger:updated', {contactRecordId});
        onClosed?.();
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
    },
    [
      appUser,
      contactRecordId,
      conversationId,
      currencySymbol,
      isAppUser,
      loadLedgerBaseData,
      loadUnifiedTimeline,
      setLoading,
      setUnifiedTimeline,
      showToast,
      syncTransactionMutationEvent,
    ],
  );

  const handleReceiverConfirmSlip = useCallback(
    async ({slipInfo, onClosed}) => {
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
              setUnifiedTimeline(prev =>
                upsertChatTimelineMessage(prev, updatedMsg),
              );
            }
          }
        }

        const senderPeerId = appUser?.firebaseUid || appUser?.userId || '';
        const localTxnId =
          slipInfo?.ledgerTxnId ??
          findLedgerTransactionIdBySlip({
            contactRecordId,
            sourceUserId: senderPeerId,
            remoteTxnId: payload?.ledgerTxnId,
            messageId: targetMessageId,
          });
        if (localTxnId) {
          approveLedgerTransaction(localTxnId, updatedJson);
        } else {
          const mirroredType = payload?.entryType === 'paid' ? 'get' : 'paid';
          const slipAmount = Number(payload?.totalAmount) || 0;
          const slipTimestamp =
            Number(slipInfo?.timestamp || payload?.createdAt || confirmedAt) ||
            confirmedAt;
          const remoteTxnId = String(payload?.ledgerTxnId || '').trim();
          const originKey =
            senderPeerId && remoteTxnId ? `${senderPeerId}:${remoteTxnId}` : '';
          const slipNote = String(payload?.title || '').trim()
            ? `Slip: ${String(payload.title).trim()}`
            : '';
          if (slipAmount > 0 && contactRecordId) {
            createLedgerTransaction(
              contactRecordId,
              slipAmount,
              mirroredType,
              slipNote,
              {
                sourceUserId: senderPeerId,
                sourceOriginKey: originKey,
                transactionDate: slipTimestamp,
                createdAt:
                  Number(payload?.createdAt || slipTimestamp) || slipTimestamp,
                allowUpsertByOrigin: true,
                isApproved: 1,
                parchiiData: updatedJson,
              },
            );
          }
        }
        loadLedgerBaseData();
        await loadUnifiedTimeline(conversationId || null, {force: true});
        DeviceEventEmitter.emit('ledger:updated', {
          contactRecordId,
          source: 'slip-confirm',
        });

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

        onClosed?.();
        showToast('Slip confirmed', 'success');
      } catch (error) {
        console.error('Failed to confirm Slip:', error);
        showToast('Failed to confirm Slip', 'error');
      }
    },
    [
      appUser,
      contactRecordId,
      conversationId,
      isAppUser,
      loadLedgerBaseData,
      loadUnifiedTimeline,
      setUnifiedTimeline,
      showToast,
    ],
  );

  return {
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
  };
};

export default useLedgerTransactionsController;
