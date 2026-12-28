import {
  createTransaction as createLedgerTransaction,
  getContactBalanceRows,
  getTransactionById as getLedgerTransactionById,
  setLedgerTransactionOriginKey,
  updateLedgerTransactionParchiiData,
} from './ledgerDatabase';
import {
  parseParchiiPayload,
  serializeParchiiPayload,
} from '../utils/parchiiPayload';
import {buildLedgerCreateEvent, sendLedgerEvent} from './ledgerSyncService';

const normalizeNumber = value => Number(value) || 0;

/**
 * Single-pass SSOT computation of contact balance totals and per-transaction running balance.
 * Uses narrow numeric rows ordered chronologically so full transaction payloads need not be loaded.
 */
export const computeContactBalanceSnapshot = (recordId, rows = null) => {
  const txns = Array.isArray(rows)
    ? rows
    : recordId
      ? getContactBalanceRows(recordId)
      : [];

  let totalPaid = 0;
  let totalGet = 0;
  let transactionCount = 0;
  let running = 0;
  const balanceAfterById = {};

  for (let i = 0; i < txns.length; i += 1) {
    const txn = txns[i];
    if (!txn) {
      continue;
    }
    const isInactive =
      Number(txn.is_deleted) === 1 || Number(txn.is_approved ?? 1) === 0;
    if (isInactive) {
      if (txn.id !== undefined && txn.id !== null) {
        balanceAfterById[txn.id] = running;
      }
      continue;
    }
    const amount = normalizeNumber(txn.amount);
    const isPaid = String(txn.type || '') === 'paid';
    if (isPaid) {
      totalPaid += amount;
      running += amount;
    } else if (String(txn.type || '') === 'get') {
      totalGet += amount;
      running -= amount;
    }
    transactionCount += 1;
    if (txn.id !== undefined && txn.id !== null) {
      balanceAfterById[txn.id] = running;
    }
  }

  return {
    balance: {
      netBalance: totalPaid - totalGet,
      totalPaid,
      totalGet,
      transactionCount,
    },
    balanceAfterById,
  };
};

export const buildBalanceSnapshot = (recordId, transactions = null) =>
  computeContactBalanceSnapshot(recordId, transactions).balance;

export const hydrateLedgerContactBaseFromDb = ({recordId}) => {
  const resolvedRecordId = String(recordId || '').trim();
  if (!resolvedRecordId) {
    return {
      committed: false,
      reason: 'missing-record-id',
    };
  }

  const {balance, balanceAfterById} = computeContactBalanceSnapshot(resolvedRecordId);

  return {
    committed: true,
    recordId: resolvedRecordId,
    balance,
    balanceAfterById,
  };
};

export const commitLedgerEntryCommand = async ({
  recordId,
  entryType,
  amountValue,
  noteValue = '',
  imageUri = '',
  parchiiData = '',
  transactionDate = null,
  syncEnabled = false,
  sourceUserId = '',
  peerUserId = '',
  parseLedgerEditHistory = () => [],
}) => {
  const resolvedRecordId = String(recordId || '').trim();
  if (!resolvedRecordId) {
    throw new Error('missing_record_id');
  }

  const trimmedParchiiData = String(parchiiData || '').trim();
  const createdTxn = createLedgerTransaction(
    resolvedRecordId,
    amountValue,
    entryType,
    noteValue,
    {
      sourceUserId: sourceUserId || '',
      transactionDate,
      imageUri: String(imageUri || '').trim(),
      parchiiData: trimmedParchiiData,
    },
  );
  const localTxnId = createdTxn?.insertId;
  if (localTxnId && sourceUserId) {
    setLedgerTransactionOriginKey(localTxnId, `${sourceUserId}:${localTxnId}`);
  }
  if (localTxnId && trimmedParchiiData) {
    const parsedSlip = parseParchiiPayload(trimmedParchiiData);
    if (parsedSlip) {
      const finalizedSlipJson = serializeParchiiPayload({
        ...parsedSlip,
        ledgerTxnId: localTxnId,
      });
      updateLedgerTransactionParchiiData(localTxnId, finalizedSlipJson);
    }
  }
  const localTxn = localTxnId ? getLedgerTransactionById(localTxnId) : null;

  if (syncEnabled && localTxnId && sourceUserId && peerUserId) {
    const eventPayload = buildLedgerCreateEvent({
      originTxnId: localTxnId,
      sourceUserId,
      peerUserId,
      contactRecordId: resolvedRecordId,
      type: entryType,
      amount: amountValue,
      note: noteValue,
      imageUri: localTxn?.image_uri || imageUri || '',
      parchiiData: localTxn?.parchii_data || parchiiData || '',
      editHistory: parseLedgerEditHistory(localTxn),
      timestamp: localTxn?.transaction_date || Date.now(),
      createdAt: localTxn?.created_at || Date.now(),
    });
    // Keep UI commit path fast: sync is best-effort and does not block local consistency.
    sendLedgerEvent(eventPayload).catch(error => {
      console.error('[LEDGER_COMMAND] sendLedgerEvent failed:', error);
    });
  }

  return {
    committed: true,
    createdTxn,
    localTxn,
  };
};

export default {
  buildBalanceSnapshot,
  commitLedgerEntryCommand,
  computeContactBalanceSnapshot,
  hydrateLedgerContactBaseFromDb,
};
