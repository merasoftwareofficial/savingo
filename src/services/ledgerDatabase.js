import {open} from 'react-native-quick-sqlite';
import {deleteLocalMedia} from './mediaStorageService';
import {
  normalizeParchiiItemKey,
  normalizeParchiiItemName,
  parseParchiiPrice,
} from '../utils/parchiiPayload';

export const getLedgerTransactionsPage = (
  recordId,
  limit = 50,
  before = null,
  {after = null, inclusive = false} = {},
) => {
  const database = getDB();
  const size = Math.max(1, Math.floor(Number(limit) || 50));
  if (after) {
    const parameters = [String(recordId), after.timestamp, after.timestamp, after.id, size];
    const rows = database.execute(
      `SELECT * FROM ledger_transactions WHERE contact_record_id = ?
       AND (transaction_date > ? OR (transaction_date = ? AND ('txn-' || id) > ?))
       ORDER BY transaction_date ASC, CAST(id AS TEXT) ASC LIMIT ?`,
      parameters,
    ).rows?._array || [];
    return rows.reverse();
  }
  const op = inclusive ? '<=' : '<';
  const cursorSql = before
    ? ` AND (transaction_date < ? OR (transaction_date = ? AND ('txn-' || id) ${op} ?))`
    : '';
  const parameters = [String(recordId)];
  if (before) parameters.push(before.timestamp, before.timestamp, before.id);
  parameters.push(size);
  return database.execute(`SELECT * FROM ledger_transactions WHERE contact_record_id = ?
    ${cursorSql} ORDER BY transaction_date DESC, CAST(id AS TEXT) DESC LIMIT ?`, parameters).rows?._array || [];
};

const DB_NAME = 'ledgerDB.db';
let db = null;
let isLedgerDbInitialized = false;

const configureLedgerDatabasePragmas = database => {
  try {
    database.execute('PRAGMA journal_mode = WAL');
    database.execute('PRAGMA synchronous = NORMAL');
  } catch {
    // Ignore PRAGMA failures on restricted or in-memory SQLite builds.
  }
};

const openLedgerDatabase = () => {
  const database = open({name: DB_NAME});
  configureLedgerDatabasePragmas(database);
  return database;
};

const resetClosedLedgerHandle = () => {
  if (!db) {
    return;
  }
  try {
    db.close?.();
  } catch {
    // Ignore close errors while recovering a stale handle.
  } finally {
    db = null;
  }
};

// Get database instance
const getDB = () => {
  if (db) {
    return db;
  }
  try {
    db = openLedgerDatabase();
    return db;
  } catch (error) {
    console.error('Failed to open ledger database:', error);
    throw error;
  }
};

const ledgerResetListeners = new Set();

const notifyLedgerResetListeners = () => {
  ledgerResetListeners.forEach(listener => {
    try {
      listener();
    } catch {
      // Ignore reset listener errors.
    }
  });
};

export const registerLedgerResetListener = listener => {
  if (typeof listener !== 'function') {
    return () => {};
  }
  ledgerResetListeners.add(listener);
  return () => {
    ledgerResetListeners.delete(listener);
  };
};

export const resetLedgerDatabaseConnection = () => {
  try {
    isLedgerDbInitialized = false;
    resetClosedLedgerHandle();
  } catch (error) {
    console.warn('Failed to close ledger database handle:', error);
  } finally {
    notifyLedgerResetListeners();
  }
};

// Initialize database and create tables
export const initLedgerDatabase = () => {
  if (isLedgerDbInitialized && db) {
    return;
  }
  try {
    const db = getDB();

    db.execute(`
            CREATE TABLE IF NOT EXISTS ledger_transactions (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              contact_record_id TEXT NOT NULL,
              amount REAL NOT NULL,
              type TEXT NOT NULL CHECK(type IN ('paid', 'get')),
              note TEXT,
              source_user_id TEXT,
              source_origin_key TEXT,
              sync_tag TEXT,
              is_deleted INTEGER NOT NULL DEFAULT 0,
              is_approved INTEGER NOT NULL DEFAULT 1,
              image_uri TEXT,
              parchii_data TEXT,
              transaction_date INTEGER NOT NULL,
              created_at INTEGER NOT NULL,
              edit_count INTEGER NOT NULL DEFAULT 0,
              edit_history TEXT
            );
          `);
      
          
          db.execute(`
            CREATE TABLE IF NOT EXISTS contact_names (
              contact_record_id TEXT PRIMARY KEY,
              display_name TEXT NOT NULL,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );
          `);
          // Migrate legacy nicknames into contact_names
          try {
            db.execute(`
              INSERT OR IGNORE INTO contact_names (contact_record_id, display_name, created_at, updated_at)
              SELECT contact_record_id, nickname, created_at, updated_at
              FROM contact_nicknames
            `);
          } catch (e) {
            // Legacy table missing or migration already handled
          }

          // Add edit_count column if missing
          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN edit_count INTEGER NOT NULL DEFAULT 0`);
          } catch (e) {
            // Column already exists, ignore
          }

          // Add edit history column if missing
          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN edit_history TEXT`);
          } catch (e) {
            // Column already exists, ignore
          }

          // Track transaction creator (current user or peer user)
          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN source_user_id TEXT`);
          } catch (e) {
            // Column already exists, ignore
          }

          // Stable origin key for incoming sync upsert safety.
          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN source_origin_key TEXT`);
          } catch (e) {
            // Column already exists, ignore
          }

          // Optional tag for synced entries (UI badge support).
          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN sync_tag TEXT`);
          } catch (e) {
            // Column already exists, ignore
          }

          // Soft delete flag for ledger timeline retention.
          try {
            db.execute(
              `ALTER TABLE ledger_transactions ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0`
            );
          } catch (e) {
            // Column already exists, ignore
          }

          // Optional receipt/bill image relative path.
          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN image_uri TEXT`);
          } catch (e) {
            // Column already exists, ignore
          }

          // Optional serialized Parchii itemized slip JSON.
          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN parchii_data TEXT`);
          } catch (e) {
            // Column already exists, ignore
          }

          try {
            db.execute(`ALTER TABLE ledger_transactions ADD COLUMN is_approved INTEGER NOT NULL DEFAULT 1`);
          } catch (e) {
            // Column already exists, ignore
          }

          // Remove legacy nickname table
          try {
            db.execute('DROP TABLE IF EXISTS contact_nicknames');
          } catch (e) {
            // Ignore drop failures
          }
      
          // Create index for faster lookups
          try {
            db.execute(`
              CREATE INDEX IF NOT EXISTS idx_contact_record_id
              ON ledger_transactions(contact_record_id);
            `);
          } catch (e) {
            // Index already exists, ignore
          }

          try {
            db.execute(`
              CREATE INDEX IF NOT EXISTS idx_ledger_source_origin_key
              ON ledger_transactions(source_origin_key);
            `);
          } catch (e) {
            // Index already exists, ignore
          }

          try {
            db.execute(`
              CREATE INDEX IF NOT EXISTS idx_ledger_contact_deleted_date
              ON ledger_transactions(contact_record_id, is_deleted, transaction_date DESC);
            `);
          } catch (e) {
            // Index already exists, ignore
          }
      
          // Ledger list (SSOT). It lives next to the entries so backup,
          // restore and logout always keep the list and its data together.
          db.execute(`
            CREATE TABLE IF NOT EXISTS ledger_contacts (
              record_id TEXT PRIMARY KEY,
              user_id TEXT,
              data TEXT NOT NULL,
              pin_order INTEGER,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );
          `);

          // Migrate legacy column-based ledger_contacts tables (pre-data JSON schema)
          // so old app updates and restored backups preserve all names, phones, and user IDs.
          try {
            const tableInfo = db.execute('PRAGMA table_info(ledger_contacts)').rows?._array || [];
            const cols = new Set(tableInfo.map(col => String(col?.name || '').trim()));
            const hadDataCol = cols.has('data');
            if (!cols.has('user_id')) {
              db.execute('ALTER TABLE ledger_contacts ADD COLUMN user_id TEXT');
            }
            if (!hadDataCol) {
              db.execute("ALTER TABLE ledger_contacts ADD COLUMN data TEXT NOT NULL DEFAULT '{}'");
            }
            if (!cols.has('pin_order')) {
              db.execute('ALTER TABLE ledger_contacts ADD COLUMN pin_order INTEGER');
            }
            const hasLegacyCols =
              cols.has('display_name') || cols.has('phone') || cols.has('given_name');
            if (!hadDataCol || hasLegacyCols) {
              const legacyRows =
                db.execute(
                  "SELECT * FROM ledger_contacts WHERE data IS NULL OR TRIM(data) = '' OR TRIM(data) = '{}'",
                ).rows?._array || [];
              if (legacyRows.length > 0) {
                const now = Date.now();
                db.execute('BEGIN TRANSACTION');
                try {
                  legacyRows.forEach(row => {
                    const recordId = String(row.record_id || '').trim();
                    if (!recordId) {
                      return;
                    }
                    const uid = String(row.user_id || '').trim();
                    const phone = String(row.phone || '').trim();
                    const payload = {
                      recordID: recordId,
                      displayName: String(row.display_name || '').trim(),
                      givenName: String(row.given_name || '').trim(),
                      familyName: String(row.family_name || '').trim(),
                      phoneNumbers: phone ? [{number: phone}] : [],
                      isAppUser: Number(row.is_app_user) === 1 || Boolean(uid) ? 1 : 0,
                      userId: uid,
                      username: String(row.username || '').trim(),
                    };
                    db.execute(
                      'UPDATE ledger_contacts SET data = ?, user_id = COALESCE(NULLIF(TRIM(user_id), \'\'), ?), updated_at = ? WHERE record_id = ?',
                      [JSON.stringify(payload), uid || null, now, recordId],
                    );
                  });
                  db.execute('COMMIT');
                } catch (migrationError) {
                  db.execute('ROLLBACK');
                  throw migrationError;
                }
              }
            }
          } catch (e) {
            console.warn('Legacy ledger_contacts migration failed:', e);
          }

          db.execute(
            'CREATE INDEX IF NOT EXISTS idx_ledger_contacts_user ON ledger_contacts(user_id)',
          );
          db.execute(
            'CREATE TABLE IF NOT EXISTS ledger_meta (key TEXT PRIMARY KEY, value TEXT)',
          );

          // Personal permanent item catalog for Parchii fast autocomplete.
          db.execute(`
            CREATE TABLE IF NOT EXISTS parchii_item_catalog (
              item_key TEXT PRIMARY KEY,
              display_name TEXT NOT NULL,
              last_price REAL NOT NULL DEFAULT 0,
              use_count INTEGER NOT NULL DEFAULT 1,
              updated_at INTEGER NOT NULL
            )
          `);
          try {
            db.execute(
              'CREATE INDEX IF NOT EXISTS idx_parchii_catalog_rank ON parchii_item_catalog(use_count DESC, updated_at DESC)',
            );
          } catch (e) {
            // Index already exists, ignore
          }

          db.execute(`
            CREATE TABLE IF NOT EXISTS blocked_users (
              user_id TEXT PRIMARY KEY,
              blocked_at INTEGER NOT NULL
            )
          `);

          // Normalize legacy NULL soft-delete flags so indexed `is_deleted = 0`
          // per-contact queries match `COALESCE(is_deleted, 0) = 0` summary totals.
          try {
            db.execute('UPDATE ledger_transactions SET is_deleted = 0 WHERE is_deleted IS NULL');
          } catch (e) {
            // Ignore if table not yet populated
          }

          isLedgerDbInitialized = true;
          console.log('Ledger database initialized successfully');
        } catch (error) {
          console.error('Failed to initialize ledger database:', error);
          throw error;
        }
      };
      
      // Create new transaction
      export const createTransaction = (contactRecordId, amount, type, note = '', metadata = {}) => {
        try {
          const db = getDB();
          const timestamp = Date.now();
          const requestedCreatedAt = Number(metadata?.createdAt);
          const createdAtTimestamp =
            Number.isFinite(requestedCreatedAt) && requestedCreatedAt > 0
              ? Math.floor(requestedCreatedAt)
              : timestamp;
          const requestedTimestamp = Number(metadata?.transactionDate);
          const transactionTimestamp =
            Number.isFinite(requestedTimestamp) && requestedTimestamp > 0
              ? Math.floor(requestedTimestamp)
              : timestamp;
          const sourceUserId = String(metadata?.sourceUserId || '').trim();
          const sourceOriginKey = String(metadata?.sourceOriginKey || '').trim();
          const syncTag = String(metadata?.syncTag || '').trim();
          const imageUri = String(metadata?.imageUri || '').trim();
          const parchiiData = String(metadata?.parchiiData || '').trim();
          const hasExplicitApproval = metadata?.isApproved !== undefined && metadata?.isApproved !== null;
          const isApproved = hasExplicitApproval ? (Number(metadata.isApproved) === 0 ? 0 : 1) : 1;
          const allowUpsertByOrigin = metadata?.allowUpsertByOrigin !== false;
          const normalizedEditHistoryJson = (() => {
            const incoming = metadata?.editHistory;
            const rawList = Array.isArray(incoming)
              ? incoming
              : typeof incoming === 'string'
              ? (() => {
                  try {
                    const parsed = JSON.parse(incoming);
                    return Array.isArray(parsed) ? parsed : [];
                  } catch (e) {
                    return [];
                  }
                })()
              : [];
            const sanitized = rawList
              .map(value => Number(value))
              .filter(value => Number.isFinite(value) && value >= 0);
            return sanitized.length > 0 ? JSON.stringify(sanitized) : null;
          })();
      
          // Validate amount
          const numAmount = Number(amount);
          if (!numAmount || numAmount <= 0) {
            throw new Error('Amount must be greater than 0');
          }
      
          // Validate type
          if (type !== 'paid' && type !== 'get') {
            throw new Error('Type must be either "paid" or "get"');
          }

          if (sourceOriginKey && allowUpsertByOrigin) {
            const existing = db.execute(
              `SELECT id FROM ledger_transactions
               WHERE source_origin_key = ? AND COALESCE(is_deleted, 0) = 0
               LIMIT 1`,
              [sourceOriginKey]
            );
            const existingRows = existing.rows?._array || [];
            if (existingRows.length > 0) {
              const existingId = Number(existingRows[0]?.id);
               db.execute(
                 `UPDATE ledger_transactions
                 SET contact_record_id = ?, amount = ?, type = ?, note = ?, source_user_id = ?, transaction_date = ?, sync_tag = COALESCE(?, sync_tag), edit_history = COALESCE(?, edit_history), image_uri = COALESCE(?, image_uri), parchii_data = COALESCE(?, parchii_data)
                 WHERE id = ?`,
                 [
                   String(contactRecordId),
                   numAmount,
                   type,
                   note || '',
                   sourceUserId || null,
                   transactionTimestamp,
                   syncTag || null,
                   normalizedEditHistoryJson,
                   imageUri || null,
                   parchiiData || null,
                   existingId,
                 ]
               );
              return {success: true, insertId: existingId, updated: true};
            }
          }

          const result = db.execute(
            `INSERT INTO ledger_transactions (contact_record_id, amount, type, note, source_user_id, source_origin_key, sync_tag, is_approved, image_uri, parchii_data, transaction_date, created_at, edit_history)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              String(contactRecordId),
              numAmount,
              type,
              note || '',
              sourceUserId || null,
              sourceOriginKey || null,
              syncTag || null,
              isApproved,
              imageUri || null,
              parchiiData || null,
              transactionTimestamp,
              createdAtTimestamp,
              normalizedEditHistoryJson,
            ]
          );
      
          console.log('Transaction created successfully for contact:', contactRecordId);
          return {success: true, insertId: result.insertId};
        } catch (error) {
          console.error('Failed to create transaction:', error);
          throw error;
        }
      };

      // Backfill or assign canonical source_origin_key on an existing local row (only when empty)
      export const setLedgerTransactionOriginKey = (transactionId, sourceOriginKey) => {
        const numericId = Number(transactionId);
        const key = String(sourceOriginKey || '').trim();
        if (!Number.isFinite(numericId) || numericId <= 0 || !key) {
          return false;
        }
        try {
          const db = getDB();
          db.execute(
            `UPDATE ledger_transactions
             SET source_origin_key = ?
             WHERE id = ? AND (source_origin_key IS NULL OR source_origin_key = '')`,
            [key, numericId]
          );
          return true;
        } catch (error) {
          console.error('Failed to set ledger transaction origin key:', error);
          return false;
        }
      };

      // Check if an active ledger transaction already exists for a canonical source_origin_key
      export const hasLedgerTransactionByOriginKey = sourceOriginKey => {
        const key = String(sourceOriginKey || '').trim();
        if (!key) {
          return false;
        }
        try {
          const db = getDB();
          const result = db.execute(
            `SELECT 1 FROM ledger_transactions
             WHERE source_origin_key = ? AND COALESCE(is_deleted, 0) = 0
             LIMIT 1`,
            [key],
          );
          return (result.rows?._array || []).length > 0;
        } catch (error) {
          console.error('Failed to check ledger transaction origin key:', error);
          return false;
        }
      };
      
      // Get all transactions for a specific contact
      export const getTransactionsByContact = contactRecordId => {
        try {
          const db = getDB();
          const result = db.execute(
            `SELECT * FROM ledger_transactions
             WHERE contact_record_id = ?
             ORDER BY transaction_date ASC`,
            [String(contactRecordId)]
          );
      
          return result.rows?._array || [];
        } catch (error) {
          console.error('Failed to get transactions:', error);
          return [];
        }
      };

      export const getContactBalanceRows = contactRecordId => {
        try {
          const database = getDB();
          const result = database.execute(
            `SELECT id, amount, type, is_deleted, is_approved
             FROM ledger_transactions
             WHERE contact_record_id = ?
             ORDER BY transaction_date ASC, id ASC`,
            [String(contactRecordId)],
          );
          return result.rows?._array || [];
        } catch (error) {
          console.error('Failed to get contact balance rows:', error);
          return [];
        }
      };
      
      // Calculate net balance for a contact
      // Positive balance = Contact owes you (you paid more than received)
      // Negative balance = You owe contact (you received more than paid)
      export const calculateContactBalance = contactRecordId => {
        try {
          const db = getDB();
          const result = db.execute(
            `SELECT
              SUM(CASE WHEN type = 'paid' THEN amount ELSE 0 END) AS total_paid,
              SUM(CASE WHEN type = 'get' THEN amount ELSE 0 END) AS total_get,
              COUNT(*) AS transaction_count
            FROM ledger_transactions
            WHERE contact_record_id = ? AND is_deleted = 0 AND COALESCE(is_approved, 1) = 1`,
            [String(contactRecordId)],
          );
          const row = result.rows?._array?.[0] || {};
          const totalPaid = Number(row.total_paid) || 0;
          const totalGet = Number(row.total_get) || 0;
          const netBalance = totalPaid - totalGet;

          return {
            netBalance,
            totalPaid,
            totalGet,
            transactionCount: Number(row.transaction_count) || 0,
          };
        } catch (error) {
          console.error('Failed to calculate balance:', error);
          return {
            netBalance: 0,
            totalPaid: 0,
            totalGet: 0,
            transactionCount: 0,
          };
        }
      };
      
      // Get balances for all contacts (for displaying in list)
      export const getAllContactBalances = () => {
        try {
          const db = getDB();
          const result = db.execute(`
            SELECT
              contact_record_id,
              SUM(CASE WHEN type = 'paid' THEN amount ELSE 0 END) as total_paid,
              SUM(CASE WHEN type = 'get' THEN amount ELSE 0 END) as total_get,
              COUNT(*) as transaction_count
            FROM ledger_transactions
            WHERE is_deleted = 0 AND COALESCE(is_approved, 1) = 1
            GROUP BY contact_record_id
          `);
      
          const balances = {};
          const rows = result.rows?._array || [];
      
          rows.forEach(row => {
            const totalPaid = Number(row.total_paid) || 0;
            const totalGet = Number(row.total_get) || 0;
            const netBalance = totalPaid - totalGet;
      
            balances[row.contact_record_id] = {
              netBalance,
              totalPaid,
              totalGet,
              transactionCount: row.transaction_count,
            };
          });
      
          return balances;
        } catch (error) {
          console.error('Failed to get all contact balances:', error);
          return {};
        }
      };
      
      
      // Update transaction amount (for ledger entry edits)
      export const updateLedgerTransactionAmount = (transactionId, nextAmount, nextEditCount) => {
        try {
          const db = getDB();
          const currentTxnResult = db.execute(
            'SELECT amount, edit_history FROM ledger_transactions WHERE id = ? AND COALESCE(is_deleted, 0) = 0 LIMIT 1',
            [Number(transactionId)]
          );
          const currentTxn = currentTxnResult.rows?._array?.[0] || null;
          if (!currentTxn) {
            return {success: false};
          }

          const previousHistory = (() => {
            try {
              const parsed = JSON.parse(String(currentTxn.edit_history || '[]'));
              return Array.isArray(parsed) ? parsed : [];
            } catch (e) {
              return [];
            }
          })();

          const oldAbs = Math.abs(Number(currentTxn.amount) || 0);
          const newAbs = Math.abs(Number(nextAmount) || 0);
          const nextHistory =
            previousHistory.length > 0
              ? [...previousHistory, newAbs]
              : [oldAbs, newAbs];

          db.execute(
            'UPDATE ledger_transactions SET amount = ?, edit_count = ?, edit_history = ? WHERE id = ? AND COALESCE(is_deleted, 0) = 0',
            [
              Number(nextAmount),
              Number(nextEditCount || 0),
              JSON.stringify(nextHistory),
              Number(transactionId),
            ]
          );
          return {success: true};
        } catch (error) {
          console.error('Failed to update ledger transaction amount:', error);
          throw error;
        }
      };

      // Update transaction note (for ledger entry edits)
      export const updateLedgerTransactionNote = (transactionId, nextNote) => {
        try {
          const db = getDB();
          db.execute(
            'UPDATE ledger_transactions SET note = ? WHERE id = ? AND COALESCE(is_deleted, 0) = 0',
            [String(nextNote || ''), Number(transactionId)]
          );
          return {success: true};
        } catch (error) {
          console.error('Failed to update ledger transaction note:', error);
          throw error;
        }
      };

      export const updateLedgerTransactionParchiiData = (transactionId, parchiiData) => {
        const numericId = Number(transactionId);
        if (!Number.isFinite(numericId) || numericId <= 0) {
          return {success: false};
        }
        try {
          const db = getDB();
          db.execute(
            'UPDATE ledger_transactions SET parchii_data = ? WHERE id = ? AND COALESCE(is_deleted, 0) = 0',
            [String(parchiiData || ''), numericId],
          );
          return {success: true};
        } catch (error) {
          console.warn('Failed to update ledger transaction parchii_data:', error);
          return {success: false};
        }
      };

      export const approveLedgerTransaction = (transactionId, parchiiData = null) => {
        const numericId = Number(transactionId);
        if (!Number.isFinite(numericId) || numericId <= 0) {
          return {success: false};
        }
        try {
          const db = getDB();
          const hasData = parchiiData !== null && parchiiData !== undefined;
          db.execute(
            `UPDATE ledger_transactions
             SET is_approved = 1, parchii_data = COALESCE(?, parchii_data)
             WHERE id = ? AND COALESCE(is_deleted, 0) = 0`,
            [hasData ? String(parchiiData) : null, numericId],
          );
          return {success: true};
        } catch (error) {
          console.warn('Failed to approve ledger transaction:', error);
          return {success: false};
        }
      };

      export const findLedgerTransactionIdBySlip = ({
        contactRecordId = '',
        sourceUserId = '',
        remoteTxnId = null,
        messageId = '',
      } = {}) => {
        try {
          const db = getDB();
          const cleanSource = String(sourceUserId || '').trim();
          const cleanRemoteId =
            remoteTxnId !== null && remoteTxnId !== undefined
              ? String(remoteTxnId).trim()
              : '';
          if (cleanSource && cleanRemoteId) {
            const originKey = `${cleanSource}:${cleanRemoteId}`;
            const byOrigin =
              db.execute(
                `SELECT id FROM ledger_transactions
                 WHERE source_origin_key = ? AND COALESCE(is_deleted, 0) = 0
                 LIMIT 1`,
                [originKey],
              ).rows?._array || [];
            if (byOrigin.length > 0 && byOrigin[0]?.id) {
              return Number(byOrigin[0].id);
            }
          }
          const cleanMsgId = String(messageId || '').trim();
          if (cleanMsgId) {
            const cleanContactId = String(contactRecordId || '').trim();
            const pattern = `%"messageId":"${escapeLikeQuery(cleanMsgId)}"%`;
            const rows = cleanContactId
              ? db.execute(
                  `SELECT id FROM ledger_transactions
                   WHERE contact_record_id = ? AND parchii_data LIKE ? ESCAPE '\\' AND COALESCE(is_deleted, 0) = 0
                   LIMIT 1`,
                  [cleanContactId, pattern],
                ).rows?._array || []
              : db.execute(
                  `SELECT id FROM ledger_transactions
                   WHERE parchii_data LIKE ? ESCAPE '\\' AND COALESCE(is_deleted, 0) = 0
                   LIMIT 1`,
                  [pattern],
                ).rows?._array || [];
            if (rows.length > 0 && rows[0]?.id) {
              return Number(rows[0].id);
            }
          }
          return null;
        } catch (error) {
          console.warn('Failed to find ledger transaction by slip:', error);
          return null;
        }
      };

      export const updateLedgerTransactionFromSlip = (
        transactionId,
        {amount, type, note = '', parchiiData = ''},
      ) => {
        const numericId = Number(transactionId);
        const numAmount = Number(amount);
        if (!Number.isFinite(numericId) || numericId <= 0 || !Number.isFinite(numAmount) || numAmount <= 0) {
          return {success: false};
        }
        const resolvedType = type === 'get' ? 'get' : 'paid';
        const db = getDB();
        const currentTxn = db.execute(
          'SELECT amount, edit_count, edit_history FROM ledger_transactions WHERE id = ? AND COALESCE(is_deleted, 0) = 0 LIMIT 1',
          [numericId],
        ).rows?._array?.[0] || null;
        if (!currentTxn) {
          return {success: false};
        }
        const previousHistory = (() => {
          try {
            const parsed = JSON.parse(String(currentTxn.edit_history || '[]'));
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })();
        const oldAbs = Math.abs(Number(currentTxn.amount) || 0);
        const newAbs = Math.abs(numAmount);
        const nextHistory =
          oldAbs === newAbs
            ? previousHistory
            : previousHistory.length > 0
              ? [...previousHistory, newAbs]
              : [oldAbs, newAbs];
        const nextEditCount = Number(currentTxn.edit_count || 0) + 1;
        db.execute(
          `UPDATE ledger_transactions
           SET amount = ?, type = ?, note = ?, parchii_data = ?, edit_count = ?, edit_history = ?
           WHERE id = ? AND COALESCE(is_deleted, 0) = 0`,
          [
            numAmount,
            resolvedType,
            String(note || ''),
            String(parchiiData || ''),
            nextEditCount,
            nextHistory.length > 0 ? JSON.stringify(nextHistory) : null,
            numericId,
          ],
        );
        return {success: true};
      };

      // Update transaction note by source_origin_key (for incoming sync updates)
      export const updateLedgerTransactionNoteByOriginKey = (sourceOriginKey, nextNote) => {
        const key = String(sourceOriginKey || '').trim();
        if (!key) {
          return {success: false};
        }
        try {
          const db = getDB();
          const result = db.execute(
            'UPDATE ledger_transactions SET note = ? WHERE source_origin_key = ? AND COALESCE(is_deleted, 0) = 0',
            [String(nextNote || ''), key]
          );
          return {success: true, rowsAffected: Number(result?.rowsAffected || 0)};
        } catch (error) {
          console.error('Failed to update ledger transaction note by origin key:', error);
          throw error;
        }
      };

// Delete a transaction
      export const deleteTransaction = transactionId => {
        try {
          const db = getDB();
          db.execute('UPDATE ledger_transactions SET is_deleted = 1 WHERE id = ?', [
            Number(transactionId),
          ]);
          console.log('Transaction soft-deleted successfully:', transactionId);
          return {success: true};
        } catch (error) {
          console.error('Failed to delete transaction:', error);
          throw error;
        }
      };

      // Permanently remove an already-deleted entry from the local device only
      export const hardDeleteTransaction = transactionId => {
        const numericId = Number(transactionId);
        if (!Number.isFinite(numericId) || numericId <= 0) {
          return {success: false};
        }
        try {
          const db = getDB();
          db.execute('DELETE FROM ledger_transactions WHERE id = ?', [numericId]);
          return {success: true};
        } catch (error) {
          console.error('Failed to hard-delete transaction:', error);
          throw error;
        }
      };

      // Soft-delete a transaction by source_origin_key (for incoming sync deletes)
      export const deleteTransactionByOriginKey = sourceOriginKey => {
        const key = String(sourceOriginKey || '').trim();
        if (!key) {
          return {success: false};
        }
        try {
          const db = getDB();
          const result = db.execute(
            'UPDATE ledger_transactions SET is_deleted = 1 WHERE source_origin_key = ? AND COALESCE(is_deleted, 0) = 0',
            [key]
          );
          return {success: true, rowsAffected: Number(result?.rowsAffected || 0)};
        } catch (error) {
          console.error('Failed to delete transaction by origin key:', error);
          throw error;
        }
      };
      
      // Delete all transactions for a specific contact
      
      export const deleteContactAndTransactions = contactRecordId => {
      
        try {
      
          const db = getDB();

          const mediaRows =
            db.execute(
              `SELECT image_uri FROM ledger_transactions WHERE contact_record_id = ? AND image_uri IS NOT NULL AND image_uri != ''`,
              [String(contactRecordId)],
            ).rows?._array || [];

          db.execute('DELETE FROM ledger_transactions WHERE contact_record_id = ?', [
            String(contactRecordId),
          ]);

          mediaRows.forEach(row => {
            if (row?.image_uri) {
              void deleteLocalMedia(row.image_uri);
            }
          });
      
          console.log(
      
            `All transactions for contact ${contactRecordId} deleted successfully.`
      
          );
      
          // Also delete any stored name for this contact
      
          deleteContactName(contactRecordId);
      
          return {success: true};
      
        } catch (error) {
      
          console.error(`Failed to delete transactions for contact ${contactRecordId}:`, error);
      
          throw error;
      
        }
      
      };
      
      
      
      // Clear all ledger data
      
      export const clearAllLedgerData = async () => {
      
        try {
      
          const db = getDB();
      
          db.execute('DELETE FROM ledger_transactions');
      
          db.execute('DELETE FROM contact_names');

          db.execute('DELETE FROM ledger_contacts');

          db.execute('DELETE FROM ledger_meta');

          db.execute('DELETE FROM parchii_item_catalog');

          db.execute('DELETE FROM blocked_users');

          notifyLedgerResetListeners();

          console.log('All ledger data cleared successfully.');
      
          return {success: true};
      
        } catch (error) {
      
          console.error('Failed to clear all ledger data:', error);
      
          throw error;
      
        }
      
      };
      
      
      
      
      
      // Get transaction by ID
      export const getTransactionById = transactionId => {
        try {
          const db = getDB();
          const result = db.execute(
            'SELECT * FROM ledger_transactions WHERE id = ?',
            [transactionId]
          );
      
          const rows = result.rows?._array || [];
          return rows.length > 0 ? rows[0] : null;
        } catch (error) {
          console.error('Failed to get transaction:', error);
          return null;
        }
      };

      export const getTransactionByOriginKey = (contactRecordId, originKey) => {
        const cleanContactId = String(contactRecordId || '').trim();
        const cleanOriginKey = String(originKey || '').trim();
        if (!cleanContactId || !cleanOriginKey) {
          return null;
        }
        try {
          const db = getDB();
          const result = db.execute(
            `SELECT * FROM ledger_transactions
             WHERE contact_record_id = ?
               AND (source_origin_key = ? OR source_origin_key = ?)
             ORDER BY id DESC
             LIMIT 1`,
            [cleanContactId, cleanOriginKey, `mirror:${cleanOriginKey}`],
          );
          const rows = result.rows?._array || [];
          return rows.length > 0 ? rows[0] : null;
        } catch (error) {
          console.error('Failed to get transaction by origin key:', error);
          return null;
        }
      };

      // Set (insert or update) a display name for a contact
      export const setContactName = (contactRecordId, displayName) => {
        try {
          const db = getDB();
          const timestamp = Date.now();
          db.execute(
            `INSERT OR REPLACE INTO contact_names (contact_record_id, display_name, created_at, updated_at)
             VALUES (?, ?, COALESCE((SELECT created_at FROM contact_names WHERE contact_record_id = ?), ?), ?)`,
            [String(contactRecordId), displayName, String(contactRecordId), timestamp, timestamp]
          );
          console.log(`Contact name set for contact ${contactRecordId}: ${displayName}`);
          return {success: true};
        } catch (error) {
          console.error(`Failed to set contact name for contact ${contactRecordId}:`, error);
          throw error;
        }
      };

      // Get a display name for a contact
      export const getContactName = contactRecordId => {
        try {
          const db = getDB();
          const result = db.execute(
            'SELECT display_name FROM contact_names WHERE contact_record_id = ?',
            [String(contactRecordId)]
          );
          const rows = result.rows?._array || [];
          return rows.length > 0 ? rows[0].display_name : null;
        } catch (error) {
          console.error(`Failed to get contact name for contact ${contactRecordId}:`, error);
          return null;
        }
      };

      // Delete a contact name
      export const deleteContactName = contactRecordId => {
        try {
          const db = getDB();
          db.execute('DELETE FROM contact_names WHERE contact_record_id = ?', [
            String(contactRecordId),
          ]);
          console.log(`Contact name deleted for contact ${contactRecordId}.`);
          return {success: true};
        } catch (error) {
          console.error(`Failed to delete contact name for contact ${contactRecordId}:`, error);
          throw error;
        }
      };

      // Remove placeholder-only contact_names rows (e.g., "Unnamed Contact").
      export const deletePlaceholderContactNames = placeholderNames => {
        try {
          const normalized = Array.from(placeholderNames || [])
            .map(name => String(name || '').trim().toLowerCase())
            .filter(Boolean);
          if (!normalized.length) {
            return 0;
          }
          const db = getDB();
          const placeholders = normalized.map(() => '?').join(', ');
          const result = db.execute(
            `DELETE FROM contact_names WHERE LOWER(TRIM(display_name)) IN (${placeholders})`,
            normalized,
          );
          return Number(result?.rowsAffected || 0);
        } catch (error) {
          console.warn('Failed to delete placeholder contact names:', error);
          return 0;
        }
      };

      // Get total statistics (optional - for dashboard/reports)
      export const getLedgerStatistics = () => {
        try {
          const db = getDB();
          const result = db.execute(`
            SELECT
              COUNT(DISTINCT contact_record_id) as total_contacts,
              COUNT(*) as total_transactions,
              SUM(CASE WHEN type = 'paid' THEN amount ELSE 0 END) as total_paid,
              SUM(CASE WHEN type = 'get' THEN amount ELSE 0 END) as total_get
            FROM ledger_transactions
            WHERE COALESCE(is_deleted, 0) = 0 AND COALESCE(is_approved, 1) = 1
          `);
      
          const rows = result.rows?._array || [];
          if (rows.length > 0) {
            const row = rows[0];
            const totalPaid = Number(row.total_paid) || 0;
            const totalGet = Number(row.total_get) || 0;
      
            return {
              totalContacts: row.total_contacts || 0,
              totalTransactions: row.total_transactions || 0,
              totalPaid,
              totalGet,
              netBalance: totalPaid - totalGet,
            };
          }
      
          return {
            totalContacts: 0,
            totalTransactions: 0,
            totalPaid: 0,
            totalGet: 0,
            netBalance: 0,
          };
        } catch (error) {
          console.error('Failed to get statistics:', error);
          return {
            totalContacts: 0,
            totalTransactions: 0,
            totalPaid: 0,
            totalGet: 0,
            netBalance: 0,
          };
        }
      };

      // Get latest transaction date for each contact (for sorting)
      export const getLatestTransactionDateByContact = () => {
        try {
          const db = getDB();
          const result = db.execute(`
            SELECT
              contact_record_id,
              MAX(transaction_date) as latest_date
            FROM ledger_transactions
            WHERE COALESCE(is_deleted, 0) = 0
            GROUP BY contact_record_id
          `);

          const latestDates = {};
          const rows = result.rows?._array || [];

          rows.forEach(row => {
            latestDates[row.contact_record_id] = row.latest_date || 0;
          });

          return latestDates;
        } catch (error) {
          console.error('Failed to get latest transaction dates:', error);
          return {};
        }
      };

      /**
       * Get latest transaction per contact (batch)
       * Returns: { recordId: { amount, type, note, timestamp } }
       */
      export const getLatestTransactionByContact = () => {
        try {
          const db = getDB();
          const result = db.execute(`
            SELECT lt.contact_record_id, lt.amount, lt.type, lt.note, lt.transaction_date
            FROM ledger_transactions lt
            INNER JOIN (
              SELECT contact_record_id, MAX(transaction_date) as max_date
              FROM ledger_transactions
              WHERE COALESCE(is_deleted, 0) = 0
              GROUP BY contact_record_id
            ) latest
            ON lt.contact_record_id = latest.contact_record_id
            AND lt.transaction_date = latest.max_date
            WHERE COALESCE(lt.is_deleted, 0) = 0
          `);
          const map = {};
          (result.rows?._array || []).forEach(row => {
            if (row.contact_record_id) {
              map[row.contact_record_id] = {
                amount: row.amount || 0,
                type: row.type || '',
                note: String(row.note || '').trim(),
                timestamp: row.transaction_date || 0,
              };
            }
          });
          return map;
        } catch (_) {
          return {};
        }
      };

      // Get distinct contact IDs that have ledger transactions
export const getDistinctContactRecordIds = () => {
        try {
          const db = getDB();
          const result = db.execute(`
            SELECT DISTINCT contact_record_id
            FROM ledger_transactions
          `);
          const rows = result.rows?._array || [];
          return rows
            .map(row => String(row.contact_record_id || '').trim())
            .filter(Boolean);
        } catch (error) {
          console.error('Failed to get distinct contact IDs:', error);
          return [];
        }
      };

      // Remap old contact_record_id values to canonical IDs across ledger tables.
      export const remapLedgerContactRecordIds = (remapPairs = []) => {
        try {
          const pairs = Array.isArray(remapPairs)
            ? remapPairs
                .map(item => [String(item?.[0] || '').trim(), String(item?.[1] || '').trim()])
                .filter(([fromId, toId]) => fromId && toId && fromId !== toId)
            : [];
          if (!pairs.length) {
            return {
              success: true,
              updatedTransactions: 0,
              updatedContactNames: 0,
              mergedContactNames: 0,
            };
          }

          const db = getDB();
          let updatedTransactions = 0;
          let updatedContactNames = 0;
          let mergedContactNames = 0;
          const now = Date.now();

          db.execute('BEGIN TRANSACTION');
          try {
            pairs.forEach(([fromId, toId]) => {
              const txResult = db.execute(
                'UPDATE ledger_transactions SET contact_record_id = ? WHERE contact_record_id = ?',
                [toId, fromId],
              );
              updatedTransactions += Number(txResult?.rowsAffected || 0);

              const existingToName = db.execute(
                'SELECT contact_record_id FROM contact_names WHERE contact_record_id = ? LIMIT 1',
                [toId],
              );
              const hasTargetName = (existingToName?.rows?._array || []).length > 0;
              if (hasTargetName) {
                const deleteResult = db.execute(
                  'DELETE FROM contact_names WHERE contact_record_id = ?',
                  [fromId],
                );
                mergedContactNames += Number(deleteResult?.rowsAffected || 0);
              } else {
                const nameResult = db.execute(
                  'UPDATE contact_names SET contact_record_id = ?, updated_at = ? WHERE contact_record_id = ?',
                  [toId, now, fromId],
                );
                updatedContactNames += Number(nameResult?.rowsAffected || 0);
              }

              moveLedgerContactRow(db, fromId, toId, now);
            });
            db.execute('COMMIT');
          } catch (error) {
            db.execute('ROLLBACK');
            throw error;
          }

          return {
            success: true,
            updatedTransactions,
            updatedContactNames,
            mergedContactNames,
          };
        } catch (error) {
          console.error('Failed to remap ledger contact record IDs:', error);
          throw error;
        }
      };

// ---- Ledger list rows (ledger_contacts). Business rules: ledgerContactStore.js ----

const parseContactRow = row => {
  let data = {};
  try {
    data = JSON.parse(row.data || '{}') || {};
  } catch {
    data = {};
  }
  const legacyPhone = String(row.phone || '').trim();
  const legacyUid = String(row.user_id || '').trim();
  if (!data.displayName && row.display_name) {
    data.displayName = String(row.display_name).trim();
  }
  if (!data.givenName && row.given_name) {
    data.givenName = String(row.given_name).trim();
  }
  if (!data.familyName && row.family_name) {
    data.familyName = String(row.family_name).trim();
  }
  if ((!Array.isArray(data.phoneNumbers) || !data.phoneNumbers.length) && legacyPhone) {
    data.phoneNumbers = [{number: legacyPhone}];
  }
  if (!data.userId && legacyUid) {
    data.userId = legacyUid;
  }
  if (!data.username && row.username) {
    data.username = String(row.username).trim();
  }
  if (data.isAppUser === undefined && (row.is_app_user !== undefined || legacyUid)) {
    data.isAppUser = Number(row.is_app_user) === 1 || Boolean(legacyUid) ? 1 : 0;
  }
  return {
    recordId: row.record_id,
    userId: legacyUid,
    pinOrder: row.pin_order === null || row.pin_order === undefined ? null : Number(row.pin_order),
    data: {...data, recordID: row.record_id},
  };
};

// Keeps one row per contact when its id changes: the target row wins, the
// source row's missing fields and pin are carried over, the source is removed.
const moveLedgerContactRow = (database, fromId, toId, now) => {
  const rows = database.execute(
    'SELECT * FROM ledger_contacts WHERE record_id IN (?, ?)',
    [fromId, toId],
  ).rows?._array || [];
  const from = rows.find(row => row.record_id === fromId);
  if (!from) {
    return;
  }
  const to = rows.find(row => row.record_id === toId);
  const fromParsed = parseContactRow(from);
  if (to) {
    const toParsed = parseContactRow(to);
    database.execute(
      'UPDATE ledger_contacts SET data = ?, user_id = COALESCE(user_id, ?), pin_order = COALESCE(pin_order, ?), updated_at = ? WHERE record_id = ?',
      [
        JSON.stringify({...fromParsed.data, ...toParsed.data, recordID: toId}),
        from.user_id,
        from.pin_order,
        now,
        toId,
      ],
    );
    database.execute('DELETE FROM ledger_contacts WHERE record_id = ?', [fromId]);
    return;
  }
  database.execute(
    'UPDATE ledger_contacts SET record_id = ?, data = ?, updated_at = ? WHERE record_id = ?',
    [toId, JSON.stringify({...fromParsed.data, recordID: toId}), now, fromId],
  );
};

export const readLedgerContactRows = () =>
  (getDB().execute('SELECT * FROM ledger_contacts ORDER BY rowid ASC').rows?._array || [])
    .map(parseContactRow);

export const writeLedgerContactRow = ({recordId, userId, data}) => {
  const now = Date.now();
  getDB().execute(
    `INSERT INTO ledger_contacts (record_id, user_id, data, pin_order, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?)
     ON CONFLICT(record_id) DO UPDATE SET user_id = excluded.user_id, data = excluded.data, updated_at = excluded.updated_at`,
    [recordId, userId || null, JSON.stringify({...data, recordID: recordId}), now, now],
  );
};

export const deleteLedgerContactRow = recordId => {
  getDB().execute('DELETE FROM ledger_contacts WHERE record_id = ?', [String(recordId)]);
};

export const writeLedgerContactPinOrder = recordIds => {
  const database = getDB();
  database.execute('BEGIN TRANSACTION');
  try {
    database.execute('UPDATE ledger_contacts SET pin_order = NULL WHERE pin_order IS NOT NULL');
    recordIds.forEach((recordId, index) => {
      database.execute('UPDATE ledger_contacts SET pin_order = ? WHERE record_id = ?', [index, String(recordId)]);
    });
    database.execute('COMMIT');
  } catch (error) {
    database.execute('ROLLBACK');
    throw error;
  }
};

export const readLedgerMeta = key => {
  try {
    return getDB().execute('SELECT value FROM ledger_meta WHERE key = ?', [key]).rows?._array?.[0]?.value ?? null;
  } catch (error) {
    if (/no such table/i.test(String(error?.message || error))) {
      isLedgerDbInitialized = false;
    }
    throw error;
  }
};

export const writeLedgerMeta = (key, value) => {
  getDB().execute(
    'INSERT INTO ledger_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, String(value)],
  );
};

// Contacts that have ledger entries or a saved name (a name is only saved
// for contacts that were in the list; Delete removes both).
export const readLedgerRecordIdsWithData = () => {
  const database = getDB();
  const fromEntries = database.execute(
    'SELECT DISTINCT contact_record_id AS id FROM ledger_transactions WHERE COALESCE(is_deleted, 0) = 0',
  ).rows?._array || [];
  const fromNames = database.execute(
    'SELECT contact_record_id AS id, display_name AS name FROM contact_names',
  ).rows?._array || [];
  const names = new Map(fromNames.map(row => [String(row.id), String(row.name || '')]));
  const ids = new Set([...fromEntries, ...fromNames].map(row => String(row.id || '')).filter(Boolean));
  return Array.from(ids).map(id => ({recordId: id, name: names.get(id) || ''}));
};

const escapeLikeQuery = value =>
  String(value || '').replace(/[\\%_]/g, ch => `\\${ch}`);

// Save confirmed Parchii items into personal permanent catalog for fast autocomplete.
export const upsertParchiiCatalogItems = (items = []) => {
  if (!Array.isArray(items) || items.length === 0) {
    return 0;
  }
  const database = getDB();
  const now = Date.now();
  let savedCount = 0;
  database.execute('BEGIN IMMEDIATE TRANSACTION');
  try {
    for (const item of items) {
      const displayName = normalizeParchiiItemName(item?.name);
      const itemKey = normalizeParchiiItemKey(displayName);
      const price = parseParchiiPrice(item?.price);
      if (!itemKey || !displayName || price <= 0) {
        continue;
      }
      database.execute(
        `INSERT INTO parchii_item_catalog (item_key, display_name, last_price, use_count, updated_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(item_key) DO UPDATE SET
           display_name = excluded.display_name,
           last_price = excluded.last_price,
           use_count = parchii_item_catalog.use_count + 1,
           updated_at = excluded.updated_at`,
        [itemKey, displayName, price, now],
      );
      savedCount += 1;
    }
    database.execute('COMMIT');
    return savedCount;
  } catch (error) {
    database.execute('ROLLBACK');
    console.warn('Failed to upsert Parchii catalog items:', error);
    return 0;
  }
};

export const searchParchiiCatalogItems = (query = '', limit = 8) => {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(Number(limit) || 8)));
  try {
    const database = getDB();
    const keyQuery = normalizeParchiiItemKey(query);
    if (!keyQuery) {
      return (
        database.execute(
          `SELECT item_key, display_name, last_price, use_count, updated_at
           FROM parchii_item_catalog
           ORDER BY use_count DESC, updated_at DESC
           LIMIT ?`,
          [safeLimit],
        ).rows?._array || []
      );
    }
    const escaped = escapeLikeQuery(keyQuery);
    const prefixPattern = `${escaped}%`;
    const containsPattern = `%${escaped}%`;
    return (
      database.execute(
        `SELECT item_key, display_name, last_price, use_count, updated_at
         FROM parchii_item_catalog
         WHERE item_key LIKE ? ESCAPE '\\'
         ORDER BY
           CASE WHEN item_key LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
           use_count DESC,
           updated_at DESC
         LIMIT ?`,
        [containsPattern, prefixPattern, safeLimit],
      ).rows?._array || []
    );
  } catch (error) {
    console.warn('Failed to search Parchii catalog items:', error);
    return [];
  }
};

export const deleteParchiiCatalogItem = itemKey => {
  const normalized = normalizeParchiiItemKey(itemKey);
  if (!normalized) {
    return;
  }
  try {
    getDB().execute('DELETE FROM parchii_item_catalog WHERE item_key = ?', [normalized]);
  } catch (error) {
    console.warn('Failed to delete Parchii catalog item:', error);
  }
};

export const getBlockedUserIds = () => {
  try {
    const rows = getDB().execute('SELECT user_id FROM blocked_users').rows?._array || [];
    return rows.map(row => String(row.user_id || '').trim()).filter(Boolean);
  } catch (error) {
    console.warn('Failed to read blocked users:', error);
    return [];
  }
};

export const setUserBlockedLocal = (userId, blocked) => {
  const cleanId = String(userId || '').trim();
  if (!cleanId) {
    return false;
  }
  const database = getDB();
  if (blocked) {
    database.execute(
      `INSERT INTO blocked_users (user_id, blocked_at)
       VALUES (?, ?)
       ON CONFLICT(user_id) DO UPDATE SET blocked_at = excluded.blocked_at`,
      [cleanId, Date.now()],
    );
  } else {
    database.execute('DELETE FROM blocked_users WHERE user_id = ?', [cleanId]);
  }
  return true;
};

export const replaceBlockedUsersLocal = (userIds = []) => {
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(userIds) ? userIds : [])
        .map(id => String(id || '').trim())
        .filter(Boolean),
    ),
  );
  const database = getDB();
  const now = Date.now();
  database.execute('BEGIN IMMEDIATE TRANSACTION');
  try {
    database.execute('DELETE FROM blocked_users');
    cleanIds.forEach(id => {
      database.execute(
        'INSERT INTO blocked_users (user_id, blocked_at) VALUES (?, ?)',
        [id, now],
      );
    });
    database.execute('COMMIT');
    return true;
  } catch (error) {
    database.execute('ROLLBACK');
    console.warn('Failed to sync blocked users locally:', error);
    return false;
  }
};
