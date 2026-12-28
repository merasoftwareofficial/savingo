// Ledger list SSOT: the ledger_contacts table in ledgerDB.
// Every read and write of the Ledger contact list goes through this module.
//
// Rules:
// - Saving never removes other contacts; only deleteLedgerContact removes one.
// - A contact's id is canonical (app_<uid> once its user is known). When it
//   changes, its entries, saved name and pin move with it in one transaction.
// - The first use on a database without the list (app update, or a restored
//   pre-table backup) imports the old AsyncStorage list and recovers contacts
//   that still have data: entries, a saved name, or chat messages.
import AsyncStorage from '@react-native-async-storage/async-storage';
import auth from '@react-native-firebase/auth';
import {
  deleteLedgerContactRow,
  deletePlaceholderContactNames,
  getAllContactBalances,
  getLedgerStatistics,
  readLedgerContactRows,
  readLedgerMeta,
  readLedgerRecordIdsWithData,
  registerLedgerResetListener,
  remapLedgerContactRecordIds,
  writeLedgerContactPinOrder,
  writeLedgerContactRow,
  writeLedgerMeta,
} from './ledgerDatabase';
import {getConversations, getLatestMessagePerUser} from './chatDatabase';
import {ensureLedgerFeatureDatabasesReady} from './dbLifecycleManager';
import {deriveCanonicalRecordId as normalizeRecordId} from './ledgerChatIdentityService';

const normalizePhoneForLookup = value => {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits || digits.length < 8) {
    return '';
  }
  return digits.length > 10 ? digits.slice(-10) : digits;
};

const LEGACY_CONTACTS_KEY = 'ledgerContacts';
const LEGACY_PINNED_KEY = 'pinnedLedgerContactIds';
const MIGRATED_META_KEY = 'contacts.migrated.v1';
// Screen-only flags that must not be stored with the contact.
const TRANSIENT_FIELDS = ['savedName', 'silent', 'autoAdded', 'orderNeutralUpdate'];

const text = value => String(value || '').trim();
export const PLACEHOLDER_CONTACT_NAMES = new Set([
  'contact',
  'app user',
  'unknown contact',
  'unnamed contact',
  'user',
]);
const cleanValidName = value => {
  const raw = text(value);
  return raw && !PLACEHOLDER_CONTACT_NAMES.has(raw.toLowerCase()) ? raw : '';
};
const userIdOf = contact => text(contact?.userId || contact?.firebaseUid);

const cleanContact = contact => {
  const next = {...contact};
  TRANSIENT_FIELDS.forEach(field => delete next[field]);
  return next;
};

const contactPhoneSet = contact => {
  const phones = Array.isArray(contact?.phoneNumbers) ? contact.phoneNumbers : [];
  return new Set(
    phones
      .map(item => normalizePhoneForLookup(item?.number || item))
      .filter(Boolean),
  );
};

const sharesPhone = (setA, setB) => {
  if (!setA.size || !setB.size) {
    return false;
  }
  for (const phone of setA) {
    if (setB.has(phone)) {
      return true;
    }
  }
  return false;
};

const mergeContactObjects = (primary = {}, fallback = {}) => {
  const merged = {...fallback, ...primary};
  ['displayName', 'givenName', 'familyName'].forEach(field => {
    merged[field] = cleanValidName(primary?.[field]) || cleanValidName(fallback?.[field]);
  });
  merged.username = text(primary?.username) || text(fallback?.username);
  const primaryPhones = Array.isArray(primary?.phoneNumbers) ? primary.phoneNumbers : [];
  const fallbackPhones = Array.isArray(fallback?.phoneNumbers) ? fallback.phoneNumbers : [];
  merged.phoneNumbers = primaryPhones.length > 0 ? primaryPhones : fallbackPhones;
  const pAdded = Number(primary?.addedAt) || 0;
  const fAdded = Number(fallback?.addedAt) || 0;
  merged.addedAt = pAdded > 0 && fAdded > 0 ? Math.min(pAdded, fAdded) : Math.max(0, pAdded, fAdded);
  merged.lastChatActivityAt = Math.max(
    0,
    Number(primary?.lastChatActivityAt) || 0,
    Number(fallback?.lastChatActivityAt) || 0,
  );
  return merged;
};

// Synchronous on purpose: no other write can run between read and write.
const saveOne = (contact, {keepExisting = false} = {}) => {
  const rawRecordId = text(contact?.recordID);
  const recordId = normalizeRecordId(contact);
  if (!recordId) {
    return false;
  }
  const userId = userIdOf(contact);
  const incomingPhones = contactPhoneSet(contact);
  const isCanonicalApp = recordId.startsWith('app_') && Boolean(userId);
  // Older rows of the same contact (its pre-canonical id, the same user
  // under another id, or a non-app phonebook card sharing the same phone)
  // are folded into the canonical row with their entries.
  const initialRows = readLedgerContactRows();
  const rowsToRemap = initialRows.filter(row => {
    if (row.recordId === recordId) {
      return false;
    }
    if (row.recordId === rawRecordId || (userId && row.userId === userId)) {
      return true;
    }
    if (isCanonicalApp && !row.userId && !String(row.recordId).startsWith('app_')) {
      return sharesPhone(incomingPhones, contactPhoneSet(row.data));
    }
    return false;
  });
  rowsToRemap.forEach(row => remapLedgerContactRecordIds([[row.recordId, recordId]]));
  const currentRows = rowsToRemap.length ? readLedgerContactRows() : initialRows;
  const existing = currentRows.find(row => row.recordId === recordId) || null;
  const base = existing ? existing.data : {};
  const incoming = cleanContact(contact);
  const merged = keepExisting
    ? mergeContactObjects(base, incoming)
    : mergeContactObjects(incoming, base);
  const next = {...merged, recordID: recordId};
  if (existing && existing.recordId === recordId &&
      JSON.stringify(existing.data) === JSON.stringify(next)) {
    return false;
  }
  writeLedgerContactRow({recordId, userId: userId || existing?.userId || '', data: next});
  return true;
};

const reconcilePhoneDuplicates = initialRows => {
  const rows = Array.isArray(initialRows) ? initialRows : readLedgerContactRows();
  const appRows = [];
  const legacyRows = [];
  rows.forEach(row => {
    if (String(row.recordId).startsWith('app_') && Boolean(row.userId)) {
      appRows.push(row);
    } else if (!row.userId && !String(row.recordId).startsWith('app_')) {
      legacyRows.push(row);
    }
  });
  if (!appRows.length || !legacyRows.length) {
    return {rows, changed: false};
  }
  const legacyEntries = legacyRows
    .map(row => ({row, phones: contactPhoneSet(row.data)}))
    .filter(entry => entry.phones.size > 0);
  if (!legacyEntries.length) {
    return {rows, changed: false};
  }
  const mergedLegacyIds = new Set();
  let changed = false;
  appRows.forEach(appRow => {
    const appPhones = contactPhoneSet(appRow.data);
    if (!appPhones.size) {
      return;
    }
    let currentAppData = appRow.data;
    legacyEntries.forEach(({row: legacyRow, phones: legacyPhones}) => {
      if (mergedLegacyIds.has(legacyRow.recordId)) {
        return;
      }
      if (!sharesPhone(appPhones, legacyPhones)) {
        return;
      }
      mergedLegacyIds.add(legacyRow.recordId);
      changed = true;
      remapLedgerContactRecordIds([[legacyRow.recordId, appRow.recordId]]);
      currentAppData = {
        ...mergeContactObjects(currentAppData, legacyRow.data),
        recordID: appRow.recordId,
        userId: appRow.userId,
      };
      writeLedgerContactRow({
        recordId: appRow.recordId,
        userId: appRow.userId,
        data: currentAppData,
      });
    });
  });
  return {
    rows: changed ? readLedgerContactRows() : rows,
    changed,
  };
};

const readLegacyJson = async (key, fallback) => {
  try {
    const parsed = JSON.parse((await AsyncStorage.getItem(key)) || 'null');
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
};

const readCurrentUid = async () =>
  text(auth().currentUser?.uid) || text(await AsyncStorage.getItem('firebaseUid'));

// Chat partners of the signed-in user with at least one message.
const readChatContacts = selfUid => {
  if (!selfUid) {
    return [];
  }
  const withMessages = getLatestMessagePerUser();
  return getConversations()
    .filter(row => String(row.conversation_id || '').split('_').includes(selfUid))
    .filter(row => withMessages[row.other_user_id])
    .map(row => ({
      recordID: `app_${row.other_user_id}`,
      userId: row.other_user_id,
      displayName: text(row.other_user_name),
      username: text(row.other_user_username),
      phoneNumbers: text(row.other_user_phone) ? [{number: text(row.other_user_phone)}] : [],
      isAppUser: 1,
      appInstallState: 'installed',
      addedAt: 0,
      lastChatActivityAt: Number(withMessages[row.other_user_id]?.timestamp) || 0,
    }));
};

const migrate = async () => {
  // The import also reads chats, so both databases must be set up here.
  ensureLedgerFeatureDatabasesReady();
  const legacyContacts = await readLegacyJson(LEGACY_CONTACTS_KEY, []);
  const legacyPinned = await readLegacyJson(LEGACY_PINNED_KEY, []);
  const selfUid = await readCurrentUid();
  // From here on everything is synchronous.
  if (readLedgerMeta(MIGRATED_META_KEY) === '1') {
    return;
  }
  // Without the signed-in uid the chat partners cannot be told apart from a
  // previous user's chats; import what is safe and finish on a later call.
  const canReadChats = Boolean(selfUid) || getConversations().length === 0;
  legacyContacts.forEach(contact => saveOne(contact, {keepExisting: true}));
  readLedgerRecordIdsWithData().forEach(({recordId, name}) => {
    const userId = recordId.startsWith('app_') ? recordId.slice(4) : '';
    saveOne({
      recordID: recordId,
      userId,
      displayName: name,
      isAppUser: userId ? 1 : 0,
      appInstallState: 'installed',
      addedAt: 0,
    }, {keepExisting: true});
  });
  readChatContacts(selfUid).forEach(contact => saveOne(contact, {keepExisting: true}));
  const rows = readLedgerContactRows();
  if (!rows.some(row => row.pinOrder !== null) && legacyPinned.length) {
    const known = new Set(rows.map(row => row.recordId));
    writeLedgerContactPinOrder(
      legacyPinned.map(id => normalizeRecordId({recordID: id})).filter(id => known.has(id)),
    );
  }
  if (canReadChats) {
    writeLedgerMeta(MIGRATED_META_KEY, '1');
  }
};

// The full database setup (~25 statements) runs only when the list tables are
// not there yet: first launch, or a database file just replaced by a restore.
const isMigrated = () => {
  try {
    return readLedgerMeta(MIGRATED_META_KEY) === '1';
  } catch {
    ensureLedgerFeatureDatabasesReady();
    return readLedgerMeta(MIGRATED_META_KEY) === '1';
  }
};

const hasNonEmptyContactName = data =>
  Boolean(
    cleanValidName(data?.displayName) ||
      cleanValidName(data?.givenName) ||
      cleanValidName(data?.familyName) ||
      text(data?.username),
  );

let sessionHealed = false;
export const resetLedgerContactStoreSession = () => {
  sessionHealed = false;
};
registerLedgerResetListener(resetLedgerContactStoreSession);

// Recovers orphaned ledger_transactions / contact_names rows into ledger_contacts,
// canonicalizes mismatched row.recordId -> app_<uid>, and removes pure-ghost rows.
export const selfHealLedgerContactsSync = ({force = false} = {}) => {
  if (sessionHealed && !force) {
    return {remapped: 0, healed: 0, merged: false, cleaned: 0};
  }
  sessionHealed = true;
  try {
    const initialRows = readLedgerContactRows();
    let remapped = 0;
    initialRows.forEach(row => {
      const uid = userIdOf(row.data) || text(row.userId);
      const canonicalId = normalizeRecordId({
        ...row.data,
        recordID: row.recordId,
        userId: uid,
      });
      if (canonicalId && canonicalId !== row.recordId) {
        const saved = saveOne(
          {
            ...row.data,
            recordID: row.recordId,
            userId: uid,
          },
          {keepExisting: true},
        );
        if (saved) {
          remapped += 1;
        }
      }
    });

    const rowsAfterRemap = remapped > 0 ? readLedgerContactRows() : initialRows;
    const existingIds = new Set(rowsAfterRemap.map(row => row.recordId));
    const dataEntries = readLedgerRecordIdsWithData();

    const conversationsByUserId = new Map();
    const chatUserIds = new Set();
    try {
      (getConversations() || []).forEach(conv => {
        const uid = text(conv?.other_user_id);
        if (uid) {
          chatUserIds.add(uid);
          if (!conversationsByUserId.has(uid)) {
            conversationsByUserId.set(uid, conv);
          }
        }
      });
    } catch {
      // chatDB may not have conversations yet; proceed with ledgerDB data alone.
    }

    let healed = 0;
    dataEntries.forEach(({recordId, name}) => {
      if (existingIds.has(recordId)) {
        return;
      }
      const userId = recordId.startsWith('app_') ? recordId.slice(4) : '';
      const conv = userId ? conversationsByUserId.get(userId) : null;
      const resolvedName =
        cleanValidName(name) ||
        cleanValidName(conv?.other_user_name) ||
        text(conv?.other_user_username);
      const convPhone = text(conv?.other_user_phone);
      const saved = saveOne(
        {
          recordID: recordId,
          userId,
          displayName: resolvedName,
          username: text(conv?.other_user_username),
          phoneNumbers: convPhone ? [{number: convPhone}] : [],
          isAppUser: userId ? 1 : 0,
          appInstallState: userId ? 'installed' : 'unknown',
          addedAt: 0,
        },
        {keepExisting: true},
      );
      if (saved) {
        healed += 1;
        existingIds.add(recordId);
      }
    });

    const {changed: merged} = reconcilePhoneDuplicates(readLedgerContactRows());

    // Recompute dataIds after remap/heal/merge so remapped rows are never treated as ghosts.
    const latestDataIds = new Set(readLedgerRecordIdsWithData().map(entry => entry.recordId));
    let cleaned = 0;
    const latestRows = readLedgerContactRows();
    latestRows.forEach(row => {
      if (row.pinOrder !== null) {
        return;
      }
      if (latestDataIds.has(row.recordId)) {
        return;
      }
      if (hasNonEmptyContactName(row.data)) {
        return;
      }
      if (contactPhoneSet(row.data).size > 0) {
        return;
      }
      const uid =
        userIdOf(row.data) ||
        text(row.userId) ||
        (String(row.recordId).startsWith('app_') ? String(row.recordId).slice(4) : '');
      if (uid || chatUserIds.has(uid)) {
        return;
      }
      deleteLedgerContactRow(row.recordId);
      cleaned += 1;
    });

    return {remapped, healed, merged, cleaned};
  } catch (error) {
    console.warn('[LEDGER_CONTACT_STORE] selfHeal failed:', error);
    return {remapped: 0, healed: 0, merged: false, cleaned: 0};
  }
};

// Manual repair & diagnostics triggered from Settings -> Repair LedgerTalk data.
export const repairAndDiagnoseLedgerContacts = async () => {
  ensureLedgerFeatureDatabasesReady();
  const removedPlaceholderNames = deletePlaceholderContactNames(PLACEHOLDER_CONTACT_NAMES);

  // Safely backfill missing names/phones from legacy AsyncStorage ONLY for contacts
  // that already exist in ledger_contacts or have ledger_transactions/contact_names data.
  let legacyMerged = 0;
  const legacyContacts = await readLegacyJson(LEGACY_CONTACTS_KEY, []);
  if (legacyContacts.length > 0) {
    const existingRows = readLedgerContactRows();
    const dataEntries = readLedgerRecordIdsWithData();
    const knownIds = new Set([
      ...existingRows.map(row => row.recordId),
      ...dataEntries.map(entry => entry.recordId),
    ]);
    const knownPhones = new Set();
    existingRows.forEach(row => {
      contactPhoneSet(row.data).forEach(phone => knownPhones.add(phone));
    });
    legacyContacts.forEach(contact => {
      const rawId = text(contact?.recordID);
      const canonicalId = normalizeRecordId(contact);
      const phones = contactPhoneSet(contact);
      const matchesKnown =
        (rawId && knownIds.has(rawId)) ||
        (canonicalId && knownIds.has(canonicalId)) ||
        sharesPhone(phones, knownPhones);
      if (!matchesKnown) {
        return;
      }
      const cleanedDisplayName = cleanValidName(contact?.displayName);
      const cleanedGiven = cleanValidName(contact?.givenName);
      const cleanedFamily = cleanValidName(contact?.familyName);
      const validPhones = Array.isArray(contact?.phoneNumbers)
        ? contact.phoneNumbers.filter(item => text(item?.number || item))
        : [];
      if (!cleanedDisplayName && !cleanedGiven && !cleanedFamily && !validPhones.length) {
        return;
      }
      const saved = saveOne(
        {
          ...contact,
          displayName: cleanedDisplayName,
          givenName: cleanedGiven,
          familyName: cleanedFamily,
          phoneNumbers: validPhones,
        },
        {keepExisting: true},
      );
      if (saved) {
        legacyMerged += 1;
      }
    });
  }

  const {remapped, healed, merged, cleaned} = selfHealLedgerContactsSync({force: true});
  const finalRows = readLedgerContactRows();
  const stats = getLedgerStatistics();
  const balances = getAllContactBalances();
  const summaryNetBalance = Number(stats?.netBalance) || 0;
  const listNetBalance = finalRows.reduce(
    (sum, row) => sum + (Number(balances?.[row.recordId]?.netBalance) || 0),
    0,
  );
  const isMatched = Math.abs(summaryNetBalance - listNetBalance) < 0.01;
  const changed =
    removedPlaceholderNames > 0 ||
    legacyMerged > 0 ||
    remapped > 0 ||
    healed > 0 ||
    merged ||
    cleaned > 0;

  return {
    totalContacts: finalRows.length,
    remapped,
    recovered: healed,
    cleaned,
    legacyMerged,
    removedPlaceholderNames,
    summaryNetBalance,
    listNetBalance,
    isMatched,
    changed,
  };
};

let migration = null;
const ensureReady = async () => {
  if (!isMigrated()) {
    if (!migration) {
      migration = migrate().finally(() => {
        migration = null;
      });
    }
    await migration;
  }
  selfHealLedgerContactsSync();
};

export const readLedgerContacts = async () => {
  await ensureReady();
  const {rows} = reconcilePhoneDuplicates(readLedgerContactRows());
  return rows.map(row => row.data);
};

// Merge-save: adds new contacts and updates given fields of existing ones.
// keepExisting: only fill fields the stored contact does not have yet.
// Returns true when anything was written.
export const saveLedgerContacts = async (contacts, options = {}) => {
  await ensureReady();
  let changed = false;
  (Array.isArray(contacts) ? contacts : []).forEach(contact => {
    changed = saveOne(contact, options) || changed;
  });
  return changed;
};

// Updates fields of a contact that is already in the list; never adds one.
export const updateLedgerContact = async (recordId, patch) => {
  await ensureReady();
  const id = text(recordId);
  const existing = readLedgerContactRows().find(row => row.recordId === id);
  if (!existing) {
    return false;
  }
  return saveOne({...existing.data, ...patch, recordID: id});
};

export const deleteLedgerContact = async recordId => {
  await ensureReady();
  deleteLedgerContactRow(text(recordId));
};

export const readPinnedLedgerContactIds = async () => {
  await ensureReady();
  return readLedgerContactRows()
    .filter(row => row.pinOrder !== null)
    .sort((a, b) => a.pinOrder - b.pinOrder)
    .map(row => row.recordId);
};

export const writePinnedLedgerContactIds = async recordIds => {
  await ensureReady();
  writeLedgerContactPinOrder((Array.isArray(recordIds) ? recordIds : []).map(text).filter(Boolean));
};
