# backup.md — Data safety, backup and restore (hand-over)

Written 15 Oct 2026. Read this before touching login tokens, backup, restore, or the Ledger contact list.
Status: code done and unit-tested (fix36–fix41). **Not yet tested end-to-end on a phone, not committed, not released.**

---

## 0. How the owner works (follow this)

- Understand → write a short review → get approval → code. Never code on assumptions.
- **Prove a problem first** (runnable test or real device data), then fix. Label everything as *proven by test*, *seen on device*, or *code reading only*.
- Before any file change: copy originals to `E:/savingo/backup/fixNN-<name>/` (last used: **fix41**, next: **fix42**).
- After each change: run all `__tests__/*.node.cjs`, compare eslint counts with the backup copy, then device check.
- **Device log recording (adb logcat) only after the owner approves AND says "ready"; max 1 minute.** Reading phone DB files with `run-as` (debug build) is fine when testing.
- Owner's rule for this area: *if the user made a backup and restored it, no data may be lost or hidden.* If the user never backed up, that is the user's responsibility. Logout clearing data is by design.
- Docs (QUICK_INDEX) are updated only after the owner says "perfect".
- Android only. Reply to the owner in Hinglish.

---

## 1. The incidents the owner reported

1. **Ledger contacts gone after restore, but data was there.** After reinstall + restore, the Ledger screen showed 2 contacts. Opening "Mamu" through Add Contact showed his chat. One contact's amount entries were missing, only chat remained.
2. **March 2026 (older Play Store version):** backup made on the 12th, app updated on the 13th, data added 13–16 with a manual backup after each entry ("success" every time, also right before uninstall on the 16th). After reinstall only the 12th backup was found. At the same time the logged-in user showed as "uninstalled" to other users and the app "behaved as not logged in".

---

## 2. Root causes found

### 2.1 Biggest: token refresh failure wiped all local storage (proven by test)
- Old `src/services/api.js` response interceptor: on 401, `refreshToken()`; if it returned null → `AsyncStorage.clear()` (later `clearStorageKeepingOnboarding()`).
- The API token was saved once at login (`firebaseToken` key) and never renewed; Firebase ID tokens expire after 1 hour, so every cold start (e.g. after an update) got a 401.
- `refreshToken()` returned null when `auth().currentUser` was not ready or `getIdToken(true)` failed (network blip) → **whole AsyncStorage wiped**.
- Firebase keeps its session natively, so the app still looked logged in, but `user`, `firebaseUid`, `backup.accountEmail`, `backup.enabled`, FCM keys and the Ledger list (`ledgerContacts`) were gone → "logged in but behaving as logged out".
- Old auto-backup returned silently when `backup.accountEmail` was missing → backups stopped without any message.
- Present since the first git commit (525a73c, 9 Oct); the owner says the bug is older.
- Proof: jest repro on the real `api.js` (one 401 + failed refresh left only the swipe-hint key). Now a permanent test: `__tests__/auth-no-wipe.node.cjs`.

### 2.2 Ledger list stored apart from its data, never rebuilt (seen on device)
- Chat, entries and saved names live in SQLite (`chatDB.db`, `ledgerDB.db`). The Ledger screen list lived only in AsyncStorage `ledgerContacts`.
- Any break of that key (2.1 wipe, `LedgerScreen` saving `[]` after a failed load, restore repair) hid contacts while their data stayed in SQLite. Backups copied the broken list; restore brought it back broken.
- Device evidence (14 Oct): after restore, `ledgerDB` had 6 names (Sunny 93, Jasmeet N, Jasmeet's Papa, Deeep, Ashok N, Mamu), chatDB 496 messages, but `ledgerContacts` had 2.
- Why it showed up only after 13 Oct: fix19 (Add Contact opens a draft; saved only on first message/entry) stopped re-adding contacts on open, which used to hide the bug.

### 2.3 Contact id change orphaned entries (code reading + test)
- Entries are read only by `contact_record_id = ?`. When a device contact got a `userId`, 4 places rewrote its id to `app_<uid>` without moving entries: `LedgerScreen.normalizeStoredContact`, `messagingService.resolveLedgerContactRecordId`, `upsertLedgerContactByUser`, `postRestoreRepairService.repairLedgerContacts`. Entries stayed under the old id and disappeared from the screen. `remapLedgerContactRecordIds` existed but was only used by the never-called `runLedgerContactCanonicalMigration`.
- On the owner's phone `ledgerDB` `sqlite_sequence` = 1 (only one entry ever created in that DB), so the lost entries of incident 1 were never in the backed-up DB: they were overwritten by restoring an older backup after several uninstall/reinstall cycles (13 Oct 23:05, 14 Oct 01:55).

### 2.4 Backup "success" that never reached Drive (code reading; matches March)
- `driveService.uploadToSession` returned `response.json()` without checking the HTTP status (RNBlobUtil resolves on 4xx/5xx). A Drive error (e.g. 403 storage full) counted as success; `lastSuccessAt` was set and no retry happened.
- Manual backup took the uid from AsyncStorage; after a wipe the archive was named `backup_unknown_<ts>.zip`, which restore never looks for.
- "Latest" was chosen by the phone-clock timestamp in the file name, not Drive's server time.
- Drive evidence (same Google account, 14 Oct listing): uid `5gzUY…` backups dated 21 Jan and 13 Feb 2026 **with the same file name**, and nothing after 13 Feb. So the March backups never reached Drive, and the legacy one-name scheme allowed restore to pick an older duplicate. March code is not available, so this is the best explanation, not proven.

### 2.5 "Uninstalled" status (backend)
- `backend/services/fcmTokenState.js` marks a user `uninstalled` when FCM push fails with an invalid/unregistered token. It is a notification-token state, independent of backup. In March it broke together with backup because of the 2.1 wipe (FCM keys gone). Current FCM sync (`messagingService.ensureValidFcmToken`) uses the live Firebase token, retries 3× + token rotation, and retries on every app start/resume.

### 2.6 Other confirmed problems (fixed)
- Prune kept only the newest N backups by count, so 2 small backups from a wiped/fresh phone deleted the last full backup.
- Restore was followed seconds later by an auto-backup of the same data (device log: restore 16:37:58, backup 16:38:13), pushing older backups out.
- Backup code opened and closed its own handle on the app's DB files; quick-sqlite keys connections by name, so this closed the app's handle ("Database … is not open" after every backup on device) and leaked a connection.
- `ledgerContactStore` ran the full ledger+chat DB setup (~25 SQL, 8 failing ALTERs) on every call (fixed in fix41).

---

## 3. What changed (before → now, by file)

Note: several files below also contain earlier, unrelated uncommitted work (fix21–35). Use the `backup/fixNN` copies to see exactly what each phase changed.

### fix36 — no storage wipe; backup uses live identity
- `src/utils/tokenManager.js`: new `getAuthToken({forceRefresh})` — token from `auth().currentUser.getIdToken()` (Firebase renews it), stored copy only as fallback. `refreshToken()` = forced refresh, returns null on failure. Before: stored token only, refresh via `getIdToken(true)`.
- `src/services/api.js`: request uses `getAuthToken()`; on 401 one retry with a fresh token; on failure only that request fails. **`clearStorageKeepingOnboarding` / AsyncStorage removed from api.js.** Before: wiped all storage.
- `src/services/backupService.js`: `getActiveFirebaseUid()` (session uid, stored key as fallback) used for manual backup, list, restore check; `performBackup` refuses an empty uid (`backup_uid_missing`). Before: AsyncStorage `firebaseUid`, archive could be `backup_unknown_*`.
- `src/services/driveService.js`: `hasDriveAccount()`, `getDriveAccountEmail()`.
- `src/utils/backupQueue.js`: auto-backup gate is `hasDriveAccount()` (was: stored `backup.accountEmail`); uid from session, email from Google account.
- Backup: `backup/fix36-auth-no-wipe`.

### fix37 — Drive upload verified; newest by server time
- `src/services/driveService.js` `uploadToSession`: success only on 2xx **and** a file `id`, else throws `Drive upload failed: <status> <reason>` (also protects settings sync).
- New `src/services/backupFiles.js` (pure, no imports): `getBackupCreatedAt` (Drive `modifiedTime` first, name timestamp only as fallback), `sortBackupFilesNewestFirst`, `selectBackupFilesForUser`.
- `backupService.js` uses them; `backup.fileId` = verified id.
- Backup: `backup/fix37-drive-verify-order`.

### fix38 — backup history safety
- Each upload stores `appProperties.dataScore` (accounts + transactions + recurring + ledger entries + list contacts + chat messages); `listAppDataFiles` requests `appProperties`.
- `backupFiles.selectBackupsToPrune`: keeps newest `versionCount`, the new upload, **and the backup with the most data** (newer smaller backups can never prune it). Legacy files without score follow `versionCount`.
- `getRecentBackupsForCurrentUser` returns exactly what prune keeps (so the "most data" backup is selectable in Backup screen); `BackupScreen.formatBackupLabel` handles a 4th item.
- `restoreFromBackup` wraps `runRestore`; `performBackup` throws `backup_blocked_restore_in_progress` while a restore runs. After a restore: `backup.lastSnapshotAt = now`, `backup.dirtyAt` removed (restored data is already on Drive).
- Backup: `backup/fix38-backup-history-safety`.

### fix39 — Ledger list SSOT in ledgerDB
- `src/services/ledgerDatabase.js`: tables `ledger_contacts (record_id PK, user_id, data JSON, pin_order, created_at, updated_at)` and `ledger_meta (key, value)`; row helpers (`readLedgerContactRows`, `writeLedgerContactRow`, `deleteLedgerContactRow`, `writeLedgerContactPinOrder`, `readLedgerMeta`, `writeLedgerMeta`, `readLedgerRecordIdsWithData`); `remapLedgerContactRecordIds` now also moves the contact row (`moveLedgerContactRow`); `clearAllLedgerData` clears both new tables.
- New `src/services/ledgerContactStore.js` — the only reader/writer of the list: `readLedgerContacts`, `saveLedgerContacts(contacts, {keepExisting})` (merge-save; never removes others), `updateLedgerContact` (existing only), `deleteLedgerContact`, `readPinnedLedgerContactIds`, `writePinnedLedgerContactIds`.
  - Saving under the canonical id folds older rows of the same contact (raw id or same user) into it via `remapLedgerContactRecordIds`, so entries, saved name and pin move together.
  - One-time migration (flag `contacts.migrated.v1` in `ledger_meta`): imports AsyncStorage `ledgerContacts` + `pinnedLedgerContactIds`, then recovers contacts that still have entries, a saved name (`contact_names`), or chat messages with the signed-in user (conversation id contains own uid). Without a known uid and with chats present, the flag is not set and the import finishes on a later call. A restored pre-table ledgerDB has no flag → imported again.
  - Draft contacts (fix19) have no name/entries/messages, so they are not recovered. Delete removes name + entries + chat, so deleted contacts never come back.
- Switched to the store: `LedgerScreen` (load, diff-based save of changed contacts only, pins, add, delete; stays unhydrated and retries on focus if loading fails — before it saved `[]`), `LedgerContactStateContext`, `useLedgerChatController`, `messagingService` (`readLedgerContacts`/`writeLedgerContacts`), `notificationNavigationService`, `ledgerContactBootstrapService`, `UserSearchScreen`, `postRestoreRepairService.repairLedgerContacts`.
- `backupService` count `ledgerListContacts` = `ledger_contacts` rows (old list as fallback).
- The old AsyncStorage `ledgerContacts` key is left untouched (migration source / rollback). `postRestoreRepairService.runLedgerContactCanonicalMigration` is dead code that still writes it.
- `__tests__/delivery-foundation.node.cjs`: registers the new import as a stub.
- Backup: `backup/fix39-ledger-contact-store`.

### fix40 — restore warning; backup never closes app DB handles
- `backupService.executeOnAppDatabase`: counts, PRAGMA path, WAL checkpoint and chat stats run through `QuickSQLite.execute(dbName, …)` on the app's open connection (`initializeCoreDatabases()` only if "not open"). No `open()`/`close()` left in backupService.
- `getRestoreImpact(file)` (local data score vs stored score, local changes after the backup's Drive time) + `backupFiles.formatRestoreWarning`. `Header` "Restore latest" now looks up the backup first and shows the warning; `BackupScreen` restore shows it too. PreparingApp (fresh install) unchanged.
- Backup: `backup/fix40-restore-guard-db-handles`.

### fix41 — store does the DB setup only when needed
- `ledgerContactStore.isMigrated()` reads the flag; only if that throws (table/DB missing) does it run `ensureLedgerFeatureDatabasesReady()`. `migrate()` sets up both DBs itself.
- Measured with real modules on node:sqlite: read 29→4 SQL, save 33→8, update 35→10, failing statements 8→0.
- Backup: `backup/fix41-store-init-cost`.

---

## 4. Tests (all must pass)

Run each: `node --test __tests__/<file>` (from `Frontend/`). Last run 15 Oct: **10 suites, 128 tests, 0 fail**; eslint shows no new warnings in changed files.

| File | Covers |
|---|---|
| `auth-no-wipe.node.cjs` (8) | live token, one retry on 401, failed refresh leaves storage intact, api.js has no storage code |
| `auto-backup-schedule.node.cjs` (8) | schedule rules; Drive-account gate; backup still runs without email/uid keys |
| `backup-integrity.node.cjs` (17) | server-time ordering, upload verification (403/500/no id), prune keeps most-data backup, score upload, restore blocks backups, uid required, restore warning/impact, no own DB handles |
| `ledger-contact-store.node.cjs` (14) | real `ledgerDatabase.js` SQL on `node:sqlite`: migration, recovery, id change moves entries/name/pin, no lost updates, delete, previous-user chats ignored, setup only when needed, restored pre-table file |
| `delivery-foundation`, `default-tab`, `first-run`, `post-login-route`, `settings-sync`, `tab-swipe` | earlier features, unchanged behaviour |

Note: once, a full sequential run hung at `auth-no-wipe`; it passed alone and in a rerun. Cause not found.
Measurement script (not in repo): `measure.cjs` in the session scratchpad — rebuild if needed (loads real modules on node:sqlite and counts `execute` calls).

---

## 5. Device state and how to test

- Phone: Samsung SM-S711B (`adb devices`), package `com.merasoftware.savingo.app`, **debug build installed** (fresh install 14 Oct 15:23, restored 16:37 from Drive backup `1PLZnd…`). Debug build loads JS from Metro (`npm start`, `adb reverse tcp:8081`) — JS changes need only an app restart, no reinstall.
- Release APK is signed with `android/app/debug.keystore` (`build.gradle` release config) — **must be the Play Store key before publishing**. A local build cannot update the Play Store install (different signature); use Play Console internal testing for a real update test.
- Verified on device (14 Oct 20:08): after the fix39 code ran, `ledger_contacts` had all 6 contacts, Jasmeet N ₹20 entry attached, screen showed all 6, `backup.dirtyAt` not touched on app start.
- fix41 not yet seen on device (phone was locked during the check).
- Read app data (debug build): `adb exec-out run-as com.merasoftware.savingo.app cat files/ledgerDB.db > ledgerDB.db` (also `files/chatDB.db`, `databases/RKStorage` = AsyncStorage SQLite, table `catalystLocalStorage`).

**Pending device checklist** (owner taps, agent checks DB after each): send chat · add an entry then delete it · pin, restart, pin kept · rename, restart · manual backup → success + list · restore → warning text, Cancel · later: delete contact, logout/login + restore round-trip (entries/chat/list identical before and after).

---

## 6. Open items (not done — each needs proof before any fix)

| # | Item | Evidence | Note |
|---|---|---|---|
| 1 | Restore copies zip DB files over local ones without validating them; a missing file is skipped silently | code reading | corrupt/partial zip would replace good local data |
| 2 | Writes during restore (FCM handler `index.js`, notifee background event, schedule headless task, Ledger store) and app killed mid in-app restore | code reading | backend keeps no undelivered messages (`messagingService` ~591) — messages must be held, not dropped. PreparingApp restore already re-offers restore via protected `backup.restorePending`; in-app restore does not |
| 3 | Restore repair matches contacts by phone; if a number now belongs to another user, the store moves the old contact's entries to that user | code reading | before fix39 the same case hid the entries |
| 4 | Same person can appear as two contacts (device id with entries + `app_<uid>` with chat) | code reading | pre-existing; no data lost |
| 5 | Backups under an older Firebase uid are not listed (Drive has `5gzUY…` files) | Drive listing | unknown if same person; restore also blocks other-uid manifests |
| 6 | `listAppDataFiles` reads only the first page (Drive default 100), no `orderBy` | code reading | only matters if many unpruned legacy files pile up |
| 7 | Logout does not clear `chatDB` (privacy) | code reading | `clearChatData` exists, never called |
| 8 | Auto-backup failures are only logged; user sees only an old "Last backup" date | code reading | owner: manual backup shows result; not a priority |

Checked and **not** a problem: "user-set name lost when a device contact becomes an app user" — both real paths (incoming message via `upsertLedgerContactByUser`, Add Contact sending `app_<uid>`) do not reach that order. Also the `app_A`/userId-B mismatch merge: no code path creates such data (left as is by owner's decision).

---

## 7. First issue from the owner, still open: tab swipe lag

Analysis only, nothing changed:
- `InteractionManager.runAfterInteractions` in RN 0.83 is a stub = `setImmediate`, so "deferred" work runs during the tab animation (DashboardScreen focus, AllAccountsScreen, MainTabNavigator ledger prewarm).
- `DashboardScreen` focus → `loadData()` → `getAllTransactions()` (`SELECT *` all rows) + period math, every focus, no cooldown (AllAccountsScreen has 30 s).
- `LedgerScreen` focus → 3 aggregate queries + one `getContactName` query per contact, sync on the JS thread; then `setContacts` with a new array → full list re-render.
- Swipe detection is a JS `PanResponder` (`TabSwipeSurface`), so a busy JS thread delays it; `MainTabNavigator` focus listeners re-render the navigator and write AsyncStorage on every tab change.
- Next step agreed with owner: measure first (perf logs / timing on a slow phone), then fix.

---

## 8. Useful paths

- Frontend: `E:/savingo/Frontend` · Backend (read only here): `E:/savingo/backend` (`routes/users.js` bootstrap finds user by token uid; `services/fcmTokenState.js`).
- Backups of originals: `E:/savingo/backup/fix36…fix41`.
- Related docs: `src/docs/QUICK_INDEX.md`, `src/docs/chat.md`.
