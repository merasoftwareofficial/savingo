import {open} from 'react-native-quick-sqlite';
import {deleteLocalMedia} from './mediaStorageService';

const DB_NAME = 'chatDB.db';

let db = null;
let isChatDbInitialized = false;

const configureChatDatabasePragmas = database => {
  try {
    database.execute('PRAGMA journal_mode = WAL');
    database.execute('PRAGMA synchronous = NORMAL');
  } catch {
    // Ignore PRAGMA failures on restricted or in-memory SQLite builds.
  }
};

const openChatDatabase = () => {
  const database = open({name: DB_NAME});
  configureChatDatabasePragmas(database);
  return database;
};

const resetClosedChatHandle = () => {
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

// Get or create database connection
const getDB = () => {
  if (db) {
    return db;
  }
  db = openChatDatabase();
  return db;
};

export const resetChatDatabaseConnection = () => {
  try {
    isChatDbInitialized = false;
    resetClosedChatHandle();
  } catch (error) {
    console.warn('Failed to close chat database handle:', error);
  }
};

/**
 * Initialize chat database with required tables
 */
export const initChatDatabase = () => {
  if (isChatDbInitialized && db) {
    return;
  }
  const database = getDB();

  // Create conversations table
  database.execute(`
    CREATE TABLE IF NOT EXISTS conversations (
      conversation_id TEXT PRIMARY KEY,
      other_user_id TEXT NOT NULL,
      other_user_username TEXT,
      other_user_name TEXT,
      other_user_phone TEXT,
      other_user_photo TEXT,
      last_message_text TEXT,
      last_message_timestamp INTEGER,
      unread_count INTEGER DEFAULT 0,
      is_pinned INTEGER DEFAULT 0,
      is_muted INTEGER DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);

  // Create messages table
  database.execute(`
    CREATE TABLE IF NOT EXISTS messages (
      message_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      message_text TEXT,
      message_type TEXT DEFAULT 'text',
      image_uri TEXT,
      media_duration_ms INTEGER DEFAULT 0,
      media_size_bytes INTEGER DEFAULT 0,
      transaction_request_data TEXT,
      reply_to_message_id TEXT,
      reply_to_text TEXT,
      reply_to_sender_id TEXT,
      reply_to_message_type TEXT,
      delivery_status TEXT DEFAULT 'pending',
      is_read INTEGER DEFAULT 0,
      is_played INTEGER DEFAULT 0,
      play_started_at INTEGER DEFAULT 0,
      play_completed_at INTEGER DEFAULT 0,
      is_deleted INTEGER DEFAULT 0,
      deleted_at INTEGER,
      edit_history TEXT,
      timestamp INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations (conversation_id)
    )
  `);

  // Create user cache table
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN media_duration_ms INTEGER DEFAULT 0`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN media_size_bytes INTEGER DEFAULT 0`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN is_played INTEGER DEFAULT 0`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN play_started_at INTEGER DEFAULT 0`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN play_completed_at INTEGER DEFAULT 0`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN reply_to_message_id TEXT`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN reply_to_text TEXT`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN reply_to_sender_id TEXT`);
  } catch {
    // Column already exists
  }
  try {
    database.execute(`ALTER TABLE messages ADD COLUMN reply_to_message_type TEXT`);
  } catch {
    // Column already exists
  }

  database.execute(`
    CREATE TABLE IF NOT EXISTS user_cache (
      user_id TEXT PRIMARY KEY,
      username TEXT,
      display_name TEXT,
      phone_number TEXT,
      photo_url TEXT,
      is_online INTEGER DEFAULT 0,
      last_seen INTEGER,
      cached_at INTEGER
    )
  `);

  // Create message queue table for offline support
  database.execute(`
    CREATE TABLE IF NOT EXISTS message_queue (
      queue_id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      message_data TEXT NOT NULL,
      retry_count INTEGER DEFAULT 0,
      last_retry_at INTEGER,
      next_retry_at INTEGER,
      created_at INTEGER NOT NULL
    )
  `);

  database.execute(`
    CREATE TABLE IF NOT EXISTS receipt_queue (
      owner_uid TEXT NOT NULL,
      message_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('delivered', 'read', 'play_started', 'play_completed')),
      retry_count INTEGER NOT NULL DEFAULT 0,
      next_retry_at INTEGER NOT NULL DEFAULT 0,
      event_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (owner_uid, message_id, status)
    )
  `);

  try {
    const schemaRow = database.execute(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'receipt_queue'`,
    ).rows?._array?.[0];
    const createSql = String(schemaRow?.sql || '');
    if (createSql && !createSql.includes('play_started')) {
      database.execute('BEGIN IMMEDIATE TRANSACTION');
      try {
        database.execute(`
          CREATE TABLE IF NOT EXISTS receipt_queue_v2 (
            owner_uid TEXT NOT NULL,
            message_id TEXT NOT NULL,
            sender_id TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('delivered', 'read', 'play_started', 'play_completed')),
            retry_count INTEGER NOT NULL DEFAULT 0,
            next_retry_at INTEGER NOT NULL DEFAULT 0,
            event_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (owner_uid, message_id, status)
          )
        `);
        database.execute(`
          INSERT OR IGNORE INTO receipt_queue_v2
            (owner_uid, message_id, sender_id, status, retry_count, next_retry_at, event_at)
          SELECT owner_uid, message_id, sender_id, status, retry_count, next_retry_at, 0
          FROM receipt_queue
        `);
        database.execute('DROP TABLE receipt_queue');
        database.execute('ALTER TABLE receipt_queue_v2 RENAME TO receipt_queue');
        database.execute('COMMIT');
      } catch (migrationErr) {
        database.execute('ROLLBACK');
        console.warn('receipt_queue migration failed:', migrationErr);
      }
    }
  } catch (checkErr) {
    console.warn('receipt_queue schema check skipped:', checkErr);
  }

  // Legacy DB migration: add next_retry_at if table already exists without it.
  try {
    database.execute('ALTER TABLE message_queue ADD COLUMN next_retry_at INTEGER');
  } catch (error) {
    // Ignore duplicate-column errors to keep init idempotent.
  }

  // Performance indexes for fast timeline fetch, status recovery, queues, and cleanup.
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_messages_conversation_time
    ON messages(conversation_id, timestamp DESC)
  `);
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_messages_sender_status
    ON messages(sender_id, delivery_status)
  `);
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_messages_conv_read_recv
    ON messages(conversation_id, is_read, receiver_id)
  `);
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_conversations_other_user
    ON conversations(other_user_id)
  `);
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_message_queue_message_id
    ON message_queue(message_id)
  `);
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_message_queue_next_retry
    ON message_queue(next_retry_at)
  `);
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_message_queue_conversation
    ON message_queue(conversation_id)
  `);
  database.execute(`
    CREATE INDEX IF NOT EXISTS idx_receipt_queue_owner_retry
    ON receipt_queue(owner_uid, next_retry_at)
  `);

  isChatDbInitialized = true;
  console.log('Chat database initialized successfully');
};

/**
 * Create or get existing conversation
 */
export const createConversation = (otherUserId, userData, currentUserId) => {
  const database = getDB();
  const resolvedUserId = currentUserId || global.currentUserId;
  if (!resolvedUserId) {
    throw new Error('Current user ID not available');
  }

  // Create conversation ID (sorted to ensure consistency)
  const conversationId = [resolvedUserId, otherUserId].sort().join('_');

  const now = Date.now();

  database.execute(
    `INSERT INTO conversations
     (conversation_id, other_user_id, other_user_username, other_user_name,
      other_user_phone, other_user_photo, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET
       other_user_username = CASE
         WHEN excluded.other_user_username <> '' THEN excluded.other_user_username
         ELSE conversations.other_user_username
       END,
       other_user_name = CASE
         WHEN excluded.other_user_name <> '' THEN excluded.other_user_name
         ELSE conversations.other_user_name
       END,
       other_user_phone = CASE
         WHEN excluded.other_user_phone <> '' THEN excluded.other_user_phone
         ELSE conversations.other_user_phone
       END,
       other_user_photo = CASE
         WHEN excluded.other_user_photo <> '' THEN excluded.other_user_photo
         ELSE conversations.other_user_photo
       END,
       updated_at = excluded.updated_at`,
    [
      conversationId,
      otherUserId,
      userData.username || '',
      userData.displayName || '',
      userData.phoneNumber || '',
      userData.photoURL || '',
      now,
      now,
    ]
  );

  return conversationId;
};

/**
 * Get all conversations, sorted by last message timestamp
 */
export const getConversations = () => {
  const database = getDB();

  const result = database.execute(`
    SELECT * FROM conversations
    ORDER BY is_pinned DESC, last_message_timestamp DESC
  `);

  return result.rows?._array || [];
};

/**
 * Get conversation by ID
 */
export const getConversation = (conversationId) => {
  const database = getDB();

  const result = database.execute(
    'SELECT * FROM conversations WHERE conversation_id = ?',
    [conversationId]
  );

  return result.rows?._array?.[0] || null;
};

/**
 * Update conversation metadata
 */
export const updateConversation = (conversationId, updates) => {
  const database = getDB();
  const now = Date.now();

  const fields = [];
  const values = [];

  const guardNewerTimestamp =
    updates.onlyIfNewerTimestamp === true && updates.lastMessageTimestamp !== undefined;

  if (updates.lastMessageText !== undefined) {
    if (guardNewerTimestamp) {
      fields.push(
        'last_message_text = CASE WHEN ? >= COALESCE(last_message_timestamp, 0) THEN ? ELSE last_message_text END',
      );
      values.push(updates.lastMessageTimestamp, updates.lastMessageText);
    } else {
      fields.push('last_message_text = ?');
      values.push(updates.lastMessageText);
    }
  }

  if (updates.lastMessageTimestamp !== undefined) {
    if (guardNewerTimestamp) {
      fields.push(
        'last_message_timestamp = CASE WHEN ? >= COALESCE(last_message_timestamp, 0) THEN ? ELSE last_message_timestamp END',
      );
      values.push(updates.lastMessageTimestamp, updates.lastMessageTimestamp);
    } else {
      fields.push('last_message_timestamp = ?');
      values.push(updates.lastMessageTimestamp);
    }
  }

  if (updates.unreadCount === 'INCREMENT') {
    fields.push('unread_count = unread_count + 1');
  } else if (updates.unreadCount !== undefined) {
    fields.push('unread_count = ?');
    values.push(updates.unreadCount);
  }

  if (updates.isPinned !== undefined) {
    fields.push('is_pinned = ?');
    values.push(updates.isPinned ? 1 : 0);
  }

  if (updates.isMuted !== undefined) {
    fields.push('is_muted = ?');
    values.push(updates.isMuted ? 1 : 0);
  }

  fields.push('updated_at = ?');
  values.push(now);

  values.push(conversationId);

  database.execute(
    `UPDATE conversations SET ${fields.join(', ')} WHERE conversation_id = ?`,
    values
  );
};

/**
 * Insert a new message
 */
export const insertMessage = (messageData) => {
  const database = getDB();
  const now = Date.now();

  const messageId = messageData.messageId || `msg_${now}_${Math.random().toString(36).substr(2, 9)}`;

  database.execute(
    `INSERT INTO messages
     (message_id, conversation_id, sender_id, receiver_id, message_text,
      message_type, image_uri, media_duration_ms, media_size_bytes,
      transaction_request_data, reply_to_message_id, reply_to_text,
      reply_to_sender_id, reply_to_message_type,
      delivery_status, is_read, timestamp, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      messageId,
      messageData.conversationId,
      messageData.senderId,
      messageData.receiverId,
      messageData.messageText || '',
      messageData.messageType || 'text',
      messageData.imageUri || null,
      Number(messageData.mediaDurationMs) || 0,
      Number(messageData.mediaSizeBytes) || 0,
      messageData.transactionRequestData || null,
      messageData.replyToMessageId || null,
      messageData.replyToText || null,
      messageData.replyToSenderId || null,
      messageData.replyToMessageType || null,
      messageData.deliveryStatus || 'pending',
      messageData.isRead ? 1 : 0,
      messageData.timestamp || now,
      now,
    ]
  );

  return messageId;
};


/**
 * Get message by ID
 */
export const getMessageById = (messageId) => {
  const database = getDB();
  const result = database.execute(
    'SELECT * FROM messages WHERE message_id = ? LIMIT 1',
    [messageId]
  );
  return result.rows?._array?.[0] || null;
};

/**
 * Get messages for a conversation with optional pagination.
 * Pass a finite positive limit to page; omit it to load full local history.
 */
export const getMessages = (conversationId, limit = null, offset = 0) => {
  const database = getDB();
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Number(limit);

  const result = Number.isFinite(safeLimit) && safeLimit > 0
    ? database.execute(
        `SELECT * FROM messages
         WHERE conversation_id = ? AND is_deleted = 0
         ORDER BY timestamp DESC
         LIMIT ? OFFSET ?`,
        [conversationId, Math.floor(safeLimit), safeOffset]
      )
    : database.execute(
        `SELECT * FROM messages
         WHERE conversation_id = ? AND is_deleted = 0
         ORDER BY timestamp DESC`,
        [conversationId]
      );

  return result.rows?._array || [];
};

export const getMessagesPage = (
  conversationId,
  limit = 50,
  before = null,
  {after = null, inclusive = false} = {},
) => {
  const database = getDB();
  const size = Math.max(1, Math.floor(Number(limit) || 50));
  if (after) {
    const parameters = [conversationId, after.timestamp, after.timestamp, after.id, size];
    const rows = database.execute(
      `SELECT * FROM messages WHERE conversation_id = ? AND is_deleted = 0
       AND (timestamp > ? OR (timestamp = ? AND ('msg-' || message_id) > ?))
       ORDER BY timestamp ASC, message_id ASC LIMIT ?`,
      parameters,
    ).rows?._array || [];
    return rows.reverse();
  }
  const op = inclusive ? '<=' : '<';
  const cursorSql = before
    ? ` AND (timestamp < ? OR (timestamp = ? AND ('msg-' || message_id) ${op} ?))`
    : '';
  const parameters = [conversationId];
  if (before) parameters.push(before.timestamp, before.timestamp, before.id);
  parameters.push(size);
  return database.execute(`SELECT * FROM messages WHERE conversation_id = ? AND is_deleted = 0
    ${cursorSql} ORDER BY timestamp DESC, message_id DESC LIMIT ?`, parameters).rows?._array || [];
};

/**
 * Update message status (pending → sending → sent → delivered → read)
 */
export const updateMessageStatus = (messageId, status) => {
  const database = getDB();
  const ranks = {pending: 0, sending: 0, queued: 0, failed: 0, accepted: 1, pushed: 1, sent: 1, delivered: 2, read: 3};
  if (!Object.prototype.hasOwnProperty.call(ranks, status)) {
    return;
  }
  database.execute(
    `UPDATE messages SET delivery_status = ? WHERE message_id = ?
     AND CASE delivery_status
       WHEN 'read' THEN 3 WHEN 'delivered' THEN 2
       WHEN 'sent' THEN 1 WHEN 'accepted' THEN 1 WHEN 'pushed' THEN 1
       ELSE 0 END <= ?`,
    [status, messageId, ranks[status]]
  );
};

export const markMessagePlayed = (messageId, playedAt = Date.now()) => {
  const id = String(messageId || '').trim();
  if (!id) {
    return false;
  }
  const ts = Math.max(0, Number(playedAt) || Date.now());
  const res = getDB().execute(
    `UPDATE messages
     SET is_played = 1,
         play_started_at = CASE WHEN COALESCE(play_started_at, 0) = 0 THEN ? ELSE play_started_at END
     WHERE message_id = ? AND (COALESCE(is_played, 0) = 0 OR COALESCE(play_started_at, 0) = 0)`,
    [ts, id],
  );
  return Number(res?.rowsAffected || 0) > 0;
};

export const markMessagePlayCompleted = (messageId, completedAt = Date.now()) => {
  const id = String(messageId || '').trim();
  if (!id) {
    return false;
  }
  const ts = Math.max(0, Number(completedAt) || Date.now());
  const res = getDB().execute(
    `UPDATE messages
     SET is_played = 1,
         play_started_at = CASE WHEN COALESCE(play_started_at, 0) = 0 THEN ? ELSE play_started_at END,
         play_completed_at = CASE WHEN COALESCE(play_completed_at, 0) = 0 THEN ? ELSE play_completed_at END
     WHERE message_id = ? AND (COALESCE(play_completed_at, 0) = 0 OR COALESCE(is_played, 0) = 0)`,
    [ts, ts, id],
  );
  return Number(res?.rowsAffected || 0) > 0;
};

export const updateMessageVoiceReceipt = (
  messageId,
  {playStartedAt = 0, playCompletedAt = 0} = {},
) => {
  const id = String(messageId || '').trim();
  const started = Math.max(0, Number(playStartedAt) || 0);
  const completed = Math.max(0, Number(playCompletedAt) || 0);
  if (!id || (!started && !completed)) {
    return false;
  }
  const res = getDB().execute(
    `UPDATE messages
     SET is_played = 1,
         play_started_at = CASE
           WHEN ? > 0 AND COALESCE(play_started_at, 0) = 0 THEN ?
           ELSE COALESCE(play_started_at, 0)
         END,
         play_completed_at = CASE
           WHEN ? > 0 AND COALESCE(play_completed_at, 0) = 0 THEN ?
           ELSE COALESCE(play_completed_at, 0)
         END
     WHERE message_id = ?`,
    [started, started, completed, completed, id],
  );
  return Number(res?.rowsAffected || 0) > 0;
};

// Persist the message and its retry obligation together, before network I/O.
export const saveOutgoingMessage = (message, payload) => {
  const database = getDB();
  database.execute('BEGIN IMMEDIATE TRANSACTION');
  try {
    insertMessage(message);
    queueMessage(message.messageId, message.receiverId, {
      ...payload,
      messageId: message.messageId,
      senderId: message.senderId,
      timestamp: message.timestamp,
    });
    updateConversation(message.conversationId, {
      lastMessageText: message.messageText,
      lastMessageTimestamp: message.timestamp,
    });
    database.execute('COMMIT');
  } catch (error) {
    database.execute('ROLLBACK');
    throw error;
  }
};

export const requeueOutgoingMessage = (messageId, receiverId, payload) => {
  const database = getDB();
  database.execute('BEGIN IMMEDIATE TRANSACTION');
  try {
    queueMessage(messageId, receiverId, payload);
    updateMessageStatus(messageId, 'sending');
    database.execute('COMMIT');
  } catch (error) {
    database.execute('ROLLBACK');
    throw error;
  }
};

export const saveIncomingMessage = (message, policy) => {
  const database = getDB();
  const now = Date.now();
  database.execute('BEGIN IMMEDIATE TRANSACTION');
  try {
    database.execute(
      `INSERT OR IGNORE INTO conversations
       (conversation_id, other_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
      [message.conversationId, message.senderId, now, now],
    );
    insertMessage(message);
    queueDeliveryReceipt(message.receiverId, message.senderId, message.messageId, policy.receiptStatus);
    updateConversation(message.conversationId, {
      lastMessageText: message.messageText,
      lastMessageTimestamp: message.timestamp,
      onlyIfNewerTimestamp: true,
      unreadCount: policy.incrementUnread ? 'INCREMENT' : 0,
    });
    database.execute('COMMIT');
  } catch (error) {
    database.execute('ROLLBACK');
    throw error;
  }
};

export const hasQueuedDeliveryWork = ownerUid => Boolean(
  getDB().execute(
    `SELECT 1 FROM message_queue q JOIN messages m ON m.message_id = q.message_id
     WHERE m.sender_id = ?
     UNION ALL SELECT 1 FROM receipt_queue WHERE owner_uid = ? LIMIT 1`,
    [ownerUid, ownerUid],
  ).rows?._array?.length,
);

export const getNextDeliveryRetryAt = ownerUid => {
  const row = getDB().execute(
    `SELECT MIN(next_at) AS next_retry_at FROM (
       SELECT COALESCE(q.next_retry_at, 0) AS next_at
       FROM message_queue q JOIN messages m ON m.message_id = q.message_id
       WHERE m.sender_id = ?
       UNION ALL
       SELECT COALESCE(next_retry_at, 0) AS next_at
       FROM receipt_queue WHERE owner_uid = ?
     )`,
    [ownerUid, ownerUid],
  ).rows?._array?.[0];
  if (!row || row.next_retry_at === null || row.next_retry_at === undefined) {
    return null;
  }
  return Number(row.next_retry_at) || 0;
};

export const queueDeliveryReceipt = (
  ownerUid,
  senderId,
  messageId,
  status,
  eventAt = Date.now(),
) => {
  if (
    !ownerUid ||
    !senderId ||
    !messageId ||
    !['delivered', 'read', 'play_started', 'play_completed'].includes(status)
  ) {
    throw new Error('Invalid delivery receipt');
  }
  const database = getDB();
  const resolvedEventAt = Math.max(0, Number(eventAt) || Date.now());
  if (status === 'delivered') {
    const hasRead = database.execute(
      `SELECT 1 FROM receipt_queue WHERE owner_uid = ? AND message_id = ? AND status = 'read' LIMIT 1`,
      [ownerUid, messageId],
    ).rows?._array?.length;
    if (hasRead) {
      return;
    }
  } else if (status === 'read') {
    database.execute(
      `DELETE FROM receipt_queue WHERE owner_uid = ? AND message_id = ? AND status = 'delivered'`,
      [ownerUid, messageId],
    );
  }
  database.execute(
    `INSERT OR IGNORE INTO receipt_queue
      (owner_uid, message_id, sender_id, status, event_at)
     VALUES (?, ?, ?, ?, ?)`,
    [ownerUid, messageId, senderId, status, resolvedEventAt],
  );
};

export const getPendingReceipts = ownerUid =>
  getDB().execute(
    'SELECT * FROM receipt_queue WHERE owner_uid = ? AND next_retry_at <= ? LIMIT 100',
    [ownerUid, Date.now()],
  ).rows?._array || [];

// messages is keyed by message_id; its implicit rowid is the stable page cursor.
export const getMessagesAwaitingRead = (ownerUid, afterId = 0, options = {}) => {
  const minTimestamp = Math.max(0, Number(options?.minTimestamp) || 0);
  return (
    getDB().execute(
      `SELECT rowid AS id, message_id, conversation_id FROM messages
       WHERE sender_id = ?
         AND (
           delivery_status IN ('sent', 'delivered')
           OR (message_type = 'voice' AND COALESCE(play_completed_at, 0) = 0)
         )
         AND COALESCE(is_deleted, 0) = 0
         AND rowid > ?
         AND timestamp >= ?
       ORDER BY rowid LIMIT 100`,
      [ownerUid, afterId, minTimestamp],
    ).rows?._array || []
  );
};

export const completeDeliveryReceipt = receipt => {
  // A delivered response must not delete a read receipt queued during the request.
  getDB().execute(
    'DELETE FROM receipt_queue WHERE owner_uid = ? AND message_id = ? AND status = ?',
    [receipt.owner_uid, receipt.message_id, receipt.status],
  );
};

export const deferDeliveryReceipt = (receipt, delayMs) => {
  getDB().execute(
    `UPDATE receipt_queue SET retry_count = retry_count + 1, next_retry_at = ?
     WHERE owner_uid = ? AND message_id = ? AND status = ?`,
    [Date.now() + delayMs, receipt.owner_uid, receipt.message_id, receipt.status],
  );
};

export const markConversationReadWithReceipts = (conversationId, ownerUid) => {
  const database = getDB();
  database.execute('BEGIN IMMEDIATE TRANSACTION');
  try {
    // No receipt-limit: every unread incoming row creates a durable obligation.
    const rows = database.execute(
      `SELECT message_id, sender_id FROM messages
       WHERE conversation_id = ? AND receiver_id = ? AND is_read = 0`,
      [conversationId, ownerUid],
    ).rows?._array || [];
    rows.forEach(row => queueDeliveryReceipt(ownerUid, row.sender_id, row.message_id, 'read'));
    markConversationAsRead(conversationId);
    database.execute('COMMIT');
    return rows;
  } catch (error) {
    database.execute('ROLLBACK');
    throw error;
  }
};

/**
 * Update message (for editing)
 */
export const updateMessage = (messageId, updates) => {
  const database = getDB();

  const fields = [];
  const values = [];

  if (updates.messageText !== undefined) {
    // Save edit history only when text actually changes.
    const result = database.execute(
      'SELECT message_text, edit_history FROM messages WHERE message_id = ?',
      [messageId]
    );

    if (result.rows?._array?.length > 0) {
      const oldMessage = result.rows._array[0];
      if (String(oldMessage.message_text || '') !== String(updates.messageText || '')) {
        let editHistory = [];
        try {
          editHistory = oldMessage.edit_history
            ? JSON.parse(oldMessage.edit_history)
            : [];
          if (!Array.isArray(editHistory)) {
            editHistory = [];
          }
        } catch {
          editHistory = [];
        }

        editHistory.push({
          text: oldMessage.message_text,
          editedAt: Date.now(),
        });

        fields.push('edit_history = ?');
        values.push(JSON.stringify(editHistory));
      }
    }

    fields.push('message_text = ?');
    values.push(updates.messageText);
  }

  if (updates.transactionRequestData !== undefined) {
    fields.push('transaction_request_data = ?');
    values.push(updates.transactionRequestData);
  }

  if (updates.imageUri !== undefined) {
    fields.push('image_uri = ?');
    values.push(updates.imageUri || null);
  }

  if (updates.isRead !== undefined) {
    fields.push('is_read = ?');
    values.push(updates.isRead ? 1 : 0);
  }

  values.push(messageId);

  if (fields.length > 0) {
    database.execute(
      `UPDATE messages SET ${fields.join(', ')} WHERE message_id = ?`,
      values
    );
  }
};

/**
 * Soft delete a message
 */
export const deleteMessage = (messageId) => {
  const database = getDB();
  const now = Date.now();

  database.execute(
    'UPDATE messages SET is_deleted = 1, deleted_at = ? WHERE message_id = ?',
    [now, messageId]
  );
};

/**
 * Hard delete multiple messages by ids.
 */
export const deleteMessagesHard = (messageIds = []) => {
  const ids = Array.from(
    new Set(
      (Array.isArray(messageIds) ? messageIds : [])
        .map(item => String(item || '').trim())
        .filter(Boolean)
    )
  );
  if (!ids.length) {
    return {deletedCount: 0};
  }

  const database = getDB();
  const CHUNK_SIZE = 500;
  const mediaUris = [];

  database.execute('BEGIN IMMEDIATE TRANSACTION');
  try {
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const mediaRows =
        database.execute(
          `SELECT image_uri FROM messages WHERE message_id IN (${placeholders}) AND image_uri IS NOT NULL AND image_uri != ''`,
          chunk
        ).rows?._array || [];
      mediaRows.forEach(row => {
        if (row?.image_uri) {
          mediaUris.push(row.image_uri);
        }
      });

      database.execute(
        `DELETE FROM messages WHERE message_id IN (${placeholders})`,
        chunk
      );
      database.execute(
        `DELETE FROM message_queue WHERE message_id IN (${placeholders})`,
        chunk
      );
      database.execute(
        `DELETE FROM receipt_queue WHERE message_id IN (${placeholders})`,
        chunk
      );
    }
    database.execute('COMMIT');
  } catch (error) {
    database.execute('ROLLBACK');
    throw error;
  }

  mediaUris.forEach(uri => {
    void deleteLocalMedia(uri);
  });

  return {deletedCount: ids.length};
};

/**
 * Hard delete only messages owned by `senderId` within `conversationId` (used by chat_delete).
 */
export const deleteMessagesHardForSender = (conversationId, senderId, messageIds = []) => {
  const cleanConvId = String(conversationId || '').trim();
  const cleanSenderId = String(senderId || '').trim();
  const ids = Array.from(
    new Set(
      (Array.isArray(messageIds) ? messageIds : [])
        .map(item => String(item || '').trim())
        .filter(Boolean),
    ),
  );
  if (!cleanConvId || !cleanSenderId || !ids.length) {
    return {deletedCount: 0, deletedIds: []};
  }
  const database = getDB();
  const ownedIds = [];
  const CHUNK_SIZE = 500;
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows =
      database.execute(
        `SELECT message_id FROM messages
         WHERE conversation_id = ? AND sender_id = ? AND message_id IN (${placeholders})`,
        [cleanConvId, cleanSenderId, ...chunk],
      ).rows?._array || [];
    rows.forEach(row => {
      if (row?.message_id) {
        ownedIds.push(row.message_id);
      }
    });
  }
  if (!ownedIds.length) {
    return {deletedCount: 0, deletedIds: []};
  }
  const result = deleteMessagesHard(ownedIds);
  return {deletedCount: result.deletedCount, deletedIds: ownedIds};
};

/**
 * Recalculate conversations.unread_count from actual unread non-deleted messages.
 */
export const recalculateConversationUnreadCount = (conversationId, receiverId) => {
  const cleanConvId = String(conversationId || '').trim();
  const cleanReceiverId = String(receiverId || '').trim();
  if (!cleanConvId || !cleanReceiverId) {
    return 0;
  }
  const database = getDB();
  const row =
    database.execute(
      `SELECT COUNT(*) AS count FROM messages
       WHERE conversation_id = ? AND receiver_id = ? AND is_read = 0 AND COALESCE(is_deleted, 0) = 0`,
      [cleanConvId, cleanReceiverId],
    ).rows?._array?.[0] || {};
  const unreadCount = Number(row.count) || 0;
  updateConversation(cleanConvId, {unreadCount});
  return unreadCount;
};

/**
 * Get latest non-deleted message for a conversation.
 */
export const getLatestConversationMessage = (conversationId) => {
  const convId = String(conversationId || '').trim();
  if (!convId) {
    return null;
  }
  const database = getDB();
  const result = database.execute(
    `SELECT message_id, message_text, timestamp
     FROM messages
     WHERE conversation_id = ? AND is_deleted = 0
     ORDER BY timestamp DESC
     LIMIT 1`,
    [convId]
  );
  return result.rows?._array?.[0] || null;
};

/**
 * Get latest message per user (batch) — keyed by other_user_id
 * Returns: { userId: { text, timestamp } }
 */
export const getLatestMessagePerUser = () => {
  try {
    const database = getDB();
    const result = database.execute(
      `SELECT c.other_user_id, m.message_text as text, m.timestamp, m.sender_id, m.delivery_status
       FROM conversations c
       INNER JOIN messages m ON c.conversation_id = m.conversation_id
       WHERE m.is_deleted = 0
       AND m.timestamp = (
         SELECT MAX(m2.timestamp) FROM messages m2
         WHERE m2.conversation_id = c.conversation_id AND m2.is_deleted = 0
       )`
    );
    const map = {};
    (result.rows?._array || []).forEach(row => {
      if (row.other_user_id && row.text) {
        const existing = map[row.other_user_id];
        if (!existing || row.timestamp > existing.timestamp) {
          map[row.other_user_id] = {
            text: row.text,
            timestamp: row.timestamp || 0,
            // Outgoing when the sender is not the peer; the list shows its status like the chat bubble.
            isOutgoing: Boolean(row.sender_id) && row.sender_id !== row.other_user_id,
            deliveryStatus: row.delivery_status || '',
          };
        }
      }
    });
    return map;
  } catch (_) {
    return {};
  }
};

/**
 * Cache user data locally
 */
export const cacheUserData = (userData) => {
  const database = getDB();
  const now = Date.now();

  database.execute(
    `INSERT OR REPLACE INTO user_cache
     (user_id, username, display_name, phone_number, photo_url,
      is_online, last_seen, cached_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userData.userId,
      userData.username || '',
      userData.displayName || '',
      userData.phoneNumber || '',
      userData.photoURL || '',
      userData.isOnline ? 1 : 0,
      userData.lastOnline || now,
      now,
    ]
  );
};

/**
 * Get cached user data
 */
export const getCachedUser = (userId) => {
  const database = getDB();

  const result = database.execute(
    'SELECT * FROM user_cache WHERE user_id = ?',
    [userId]
  );

  return result.rows?._array?.[0] || null;
};

/**
 * Queue message for retry when offline
 */
export const queueMessage = (messageId, receiverId, messageData) => {
  const database = getDB();
  const now = Date.now();

  database.execute(
    `INSERT INTO message_queue
     (message_id, conversation_id, receiver_id, message_data, retry_count, last_retry_at, next_retry_at, created_at)
     SELECT ?, ?, ?, ?, 0, ?, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM message_queue WHERE message_id = ?)`,
    [
      messageId,
      messageData.conversationId,
      receiverId,
      JSON.stringify(messageData),
      0,
      now,
      now,
      messageId,
    ]
  );
};

/**
 * Get pending messages for retry
 */
export const getPendingMessages = ownerUid => {
  const database = getDB();
  const now = Date.now();

  const result = database.execute(
    `SELECT *
     FROM message_queue
     WHERE message_id IN (SELECT message_id FROM messages WHERE sender_id = ?)
       AND queue_id IN (SELECT MIN(queue_id) FROM message_queue GROUP BY message_id)
       AND (next_retry_at IS NULL OR next_retry_at <= ?)
     ORDER BY created_at ASC LIMIT 100`,
    [ownerUid || '', now]
  );

  return result.rows?._array || [];
};

/**
 * Remove message from queue after successful send
 */
export const removeFromQueue = (queueId) => {
  const database = getDB();

  database.execute('DELETE FROM message_queue WHERE queue_id = ?', [queueId]);
};

export const removeMessageFromQueue = messageId => {
  getDB().execute('DELETE FROM message_queue WHERE message_id = ?', [messageId]);
};

export const recoverOutgoingQueue = ownerUid => {
  const rows = getDB().execute(
    `SELECT * FROM messages WHERE sender_id = ?
     AND delivery_status IN ('pending', 'sending', 'queued')
     AND message_id NOT IN (SELECT message_id FROM message_queue)`,
    [ownerUid],
  ).rows?._array || [];
  rows.forEach(row => queueMessage(row.message_id, row.receiver_id, {
    messageId: row.message_id, conversationId: row.conversation_id,
    senderId: row.sender_id, receiverId: row.receiver_id,
    messageText: row.message_text, messageType: row.message_type,
    imageUri: row.image_uri, transactionRequestData: row.transaction_request_data,
    replyToMessageId: row.reply_to_message_id || null,
    replyToText: row.reply_to_text || null,
    replyToSenderId: row.reply_to_sender_id || null,
    replyToMessageType: row.reply_to_message_type || null,
    mediaDurationMs: Number(row.media_duration_ms) || 0,
    mediaSizeBytes: Number(row.media_size_bytes) || 0,
    timestamp: row.timestamp,
  }));
};

/**
 * Increment retry count for a queued message
 */
export const incrementRetryCount = (queueId, options = {}) => {
  const database = getDB();
  const now = Date.now();
  const delayMs = Math.max(5_000, Number(options?.delayMs) || 30_000);
  const nextRetryAt = now + delayMs;

  database.execute(
    'UPDATE message_queue SET retry_count = retry_count + 1, last_retry_at = ?, next_retry_at = ? WHERE queue_id = ?',
    [now, nextRetryAt, queueId]
  );
};

export const postponeQueuedMessage = (queueId, delayMs = 120_000) => {
  const database = getDB();
  const now = Date.now();
  const nextRetryAt = now + Math.max(5_000, Number(delayMs) || 120_000);
  database.execute(
    'UPDATE message_queue SET last_retry_at = ?, next_retry_at = ? WHERE queue_id = ?',
    [now, nextRetryAt, queueId]
  );
};

export const updateQueuedMessageTarget = (queueId, receiverId, messageData) => {
  const database = getDB();
  const now = Date.now();
  database.execute(
    'UPDATE message_queue SET receiver_id = ?, message_data = ?, last_retry_at = ?, next_retry_at = ? WHERE queue_id = ?',
    [String(receiverId || ''), JSON.stringify(messageData || {}), now, now, queueId]
  );
};

/**
 * Mark all messages in a conversation as read
 */
export const markConversationAsRead = (conversationId) => {
  const database = getDB();

  database.execute(
    'UPDATE messages SET is_read = 1 WHERE conversation_id = ? AND is_read = 0',
    [conversationId]
  );

  database.execute(
    'UPDATE conversations SET unread_count = 0 WHERE conversation_id = ?',
    [conversationId]
  );
};

/**
 * Get unread count for a conversation
 */
export const getUnreadCount = (conversationId) => {
  const database = getDB();

  const result = database.execute(
    'SELECT unread_count FROM conversations WHERE conversation_id = ?',
    [conversationId]
  );

  return result.rows?._array?.[0]?.unread_count || 0;
};

export const getUnreadCountForOtherUserId = otherUserId => {
  const database = getDB();
  const peerId = String(otherUserId || '').trim();
  if (!peerId) {
    return 0;
  }

  const result = database.execute(
    `SELECT COALESCE(SUM(unread_count), 0) AS unread_total
     FROM conversations
     WHERE other_user_id = ?`,
    [peerId]
  );

  return result.rows?._array?.[0]?.unread_total || 0;
};

/**
 * Get unread incoming messages for read-receipt updates.
 */
export const getUnreadIncomingMessages = (conversationId, selfUserId, limit = 50) => {
  const database = getDB();
  const convId = String(conversationId || '').trim();
  const selfId = String(selfUserId || '').trim();
  if (!convId || !selfId) {
    return [];
  }

  const resolvedLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const result = database.execute(
    `SELECT message_id, sender_id, timestamp
     FROM messages
     WHERE conversation_id = ?
       AND is_read = 0
       AND sender_id != ?
     ORDER BY timestamp DESC
     LIMIT ?`,
    [convId, selfId, resolvedLimit]
  );

  return result.rows?._array || [];
};

/**
 * Search conversations locally
 */
export const searchConversations = (query) => {
  const database = getDB();

  const searchTerm = `%${query}%`;

  const result = database.execute(
    `SELECT * FROM conversations
     WHERE other_user_name LIKE ?
        OR other_user_username LIKE ?
        OR last_message_text LIKE ?
     ORDER BY last_message_timestamp DESC`,
    [searchTerm, searchTerm, searchTerm]
  );

  return result.rows?._array || [];
};

/**
 * Clear all chat data (for logout/reset)
 */
export const clearChatData = () => {
  const database = getDB();

  database.execute('DELETE FROM conversations');
  database.execute('DELETE FROM messages');
  database.execute('DELETE FROM user_cache');
  database.execute('DELETE FROM message_queue');
  database.execute('DELETE FROM receipt_queue');

  console.log('Chat data cleared');
};

/**
 * Delete all messages and conversation metadata for a single conversation.
 */
export const deleteConversationCascade = (conversationId) => {
  if (!conversationId) {
    return {success: false, deletedConversationId: null};
  }
  const database = getDB();
  const convId = String(conversationId);

  database.execute('DELETE FROM message_queue WHERE conversation_id = ?', [convId]);
  database.execute('DELETE FROM messages WHERE conversation_id = ?', [convId]);
  database.execute('DELETE FROM conversations WHERE conversation_id = ?', [convId]);

  return {success: true, deletedConversationId: convId};
};

/**
 * Delete all conversation threads for a specific peer user id.
 */
export const deleteConversationsByOtherUserId = (otherUserId) => {
  const peerId = String(otherUserId || '').trim();
  if (!peerId) {
    return {success: true, deletedConversations: []};
  }

  const database = getDB();
  const result = database.execute(
    'SELECT conversation_id FROM conversations WHERE other_user_id = ?',
    [peerId]
  );
  const rows = result.rows?._array || [];
  const conversationIds = rows.map(row => String(row.conversation_id || '')).filter(Boolean);

  conversationIds.forEach(conversationId => {
    deleteConversationCascade(conversationId);
  });

  return {success: true, deletedConversations: conversationIds};
};

export default {
  initChatDatabase,
  getDB,
  resetChatDatabaseConnection,
  createConversation,
  getConversations,
  getConversation,
  updateConversation,
  insertMessage,
  getMessages,
  getMessageById,
  updateMessageStatus,
  markMessagePlayed,
  markMessagePlayCompleted,
  updateMessageVoiceReceipt,
  updateMessage,
  deleteMessage,
  deleteMessagesHard,
  getLatestConversationMessage,
  cacheUserData,
  getCachedUser,
  queueMessage,
  getPendingMessages,
  removeFromQueue,
  incrementRetryCount,
  postponeQueuedMessage,
  updateQueuedMessageTarget,
  markConversationAsRead,
  getUnreadCount,
  getUnreadCountForOtherUserId,
  getUnreadIncomingMessages,
  searchConversations,
  clearChatData,
  deleteConversationCascade,
  deleteConversationsByOtherUserId,
};
