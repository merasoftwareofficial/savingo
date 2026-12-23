# app.md — User identity, phone numbers, contacts and server data (plan + hand-over)

Written 16 Oct 2026, last updated 16 Oct 2026 (end of session). **Status: plan + Phase 0 + fix43 done locally; nothing deployed or committed.**
Read this before touching login/profile, phone ownership, Ledger contacts, Add Contact, restore repair,
user search, or message/ledger delivery on the server.
Related docs: `backup.md` (backup/restore safety, separate track), `appuser.md` (phone release root cause, Sep 2026),
`CODE_AUDIT.md` ("Identity & uninstall" section), `chat.md`, `QUICK_INDEX.md`.
(QUICK_INDEX points here since 16 Oct, owner asked for the hand-over update.)

**Words used here:** *khata* = one Ledger contact with its entries (paid/get) on the user's phone. *Linked* = the khata
belongs to an app account (`recordID app_<firebaseUid>`, `userId` set). *Phone-book khata* = khata on a device
contact/number with no account. *Release* = the server removes a number from an account (see §2.2 P8).

**Still not proven (code reading only, prove before fixing):** P5 (re-adding an old number creates another khata; the logic
is inside the `LedgerScreen` component, needs a device check). Everything else in §2 is proven by test, device, production data, or verified code path.

**Start here (next agent):**
1. Read §0–§1 (rules), §4 (target behaviour), §5–§6 (work + order), §11 (last report + questions waiting for the owner).
2. Run the proofs (§3.2) and `backend/tests/identity-security.node.cjs` once to see the current state yourself.
3. Do not start Phase 1 (items 22, 8, 9) or deploy anything until the owner answers §11 questions 1–4.
   Work the owner allows without asking (16 Oct): proofs, tests, read-only checks, doc fixes, small non-behavioural or
   security fixes that keep both app versions working. Ask before anything that changes identity/phone/delivery/contact/
   restore behaviour, deletes data, writes to production, deploys, or commits.

---

## 0. How the owner works (follow this)

- Understand → short review → owner approval → code. Never code on assumptions.
- **Prove a problem first** (runnable test, device data, or read-only production query), then fix. Label every claim:
  *proven by test*, *seen on device*, *production data*, or *code reading only*.
- Before any file change: copy originals to `E:/savingo/backup/fixNN-<name>/` (fix42 = this doc + Phase 0, 16 Oct; next free: **fix43**).
- After each change: run all `__tests__/*.node.cjs`, compare eslint with the backup copy, then device check.
- Production database: **read-only queries only**, counts only, never print names/phones/emails/uids. No writes without explicit approval.
- Device log recording (adb logcat) only after the owner approves AND says "ready"; max 1 minute.
- Backend is pushed only from `E:/savingo/backend`. Android only. Reply to the owner in Hinglish.
- Docs are updated only after the owner says "perfect".

---

## 1. The owner's rules (decided 15–16 Oct 2026)

### 1.1 Identity
- **A user is their account**: Google email sign-in → `firebaseUid`, plus the unique, unchangeable `username`.
- **A phone number is only a way to find someone** (phone-book discovery). It never decides "who this is".
- **Like Instagram:** a Ledger khata is linked to an account the first time; after that the account is the identity.
  - The person changes number → the khata stays with the same account; only the shown number updates.
  - The person uninstalls → the khata stays; they are shown "not active on app".
  - Their old number goes to a new person → that is a new, separate person; never merged, never named after the old contact.
- **First link needs the user's confirmation** (money is involved): "987 is now **sunny123** on the app. Is this your Sunny?"
  Until confirmed (or while the person is not on the app) the khata stays on the phone number, local only.
- Entries never move to another account automatically.

### 1.2 Server data
- The server keeps only what the app needs (account, username, phone ownership, delivery state).
- **Chat messages and Ledger entries stay on the server only until delivered, then are removed.**
  Undelivered items must be held (not dropped) until delivered.

### 1.3 Search (owner agreed with these suggestions; confirm before building)
- Add Contact can also find people by **full username** (exact, case-insensitive, optional `@`) and by **full email** (exact).
- No partial/browse search. Result shows photo, name, username, profession. **Email hidden** (default off, user may enable).
  Phone not shown in username/email results.

---

## 2. Current system (as found, with evidence)

### 2.1 How identity works today
- Login: Google → Firebase → `POST /auth/google-signin` creates/loads `User {firebaseUid (unique), email (unique)}`.
- Setup: `POST /auth/complete-setup` sets `username` (unique, cannot change once set) + password, `setupComplete=true`.
  The app never uses username/password login (`/auth/login` has no caller in the app).
- Profile: phone number → `User.mobile/mobileNormalized` + `PhoneLink {userId, phoneNormalized, isCurrent, validFrom, validTo}`.
  One current owner per number (unique partial index); history is kept (`isCurrent=false`, `validTo`).
- **Base is already account-based** (code reading, verified):
  chat conversation id = sorted pair of `firebaseUid`s (`chatDatabase.js:164`); delivery by `firebaseUid`;
  Ledger sync events by sender `firebaseUid`; app-user Ledger contact id = `app_<firebaseUid>`;
  backups named by `firebaseUid` in the user's own Drive.
- Phone-book (non-app) Ledger contacts use the device contact id and are found by number — correct for discovery.

### 2.2 Where the phone number wrongly acts as identity
| # | Place | What happens | Evidence |
|---|---|---|---|
| P1 | `postRestoreRepairService.repairLedgerContacts` (~299–338) | After restore, re-links contacts by phone even when already linked to an account → creates a fake duplicate contact (the new owner of the number) with the old name | proven by test (#3) |
| P2 | `appUserRecognition.buildUsersByPhoneMap` (29–58) | Map keyed by the user's **current** mobile, ignores `queriedPhone` → server's `number_changed` answer is lost: old-number contact shows **Invite**; "Number changed: now on …" label practically never shows | proven by test (A, C) |
| P3 | same + `LedgerAddContactScreen.buildContactLists` | Phone-book "Raju 98111" shown as app user although 98111 now belongs to Vikas | proven by test (B) |
| P4 | `messagingService.upsertLedgerContactByUser` (1192–1303) | On every incoming message/ledger event the stored `displayName` is taken from the receiver's phone book by the sender's phone, and every number the sender used piles up in the khata → after a number swap the stored name is the other person's. The **visible** name does not change: list, chat header and notifications prefer the saved name from `contact_names` (written on first add, `LedgerScreen.js:459-466`; `LedgerContactDetailScreen.js:1493-1502`). Visible only for a khata without a saved name | proven by test (`name-swap.proof.cjs`) + display path verified |
| P5 | `LedgerScreen.handleAddContact` (478–490) | Existing khata matched only by record id / userId, not by phone → re-adding an old number creates a second, empty khata (hisaab split) | code reading only |
| P6 | `useLedgerChatController` (~500–537 `emitInstalledContactRecovery`) → `LedgerScreen.handleAddContact` (446–571) | When B **opens** a phone-book khata whose number is now an app user, it is linked silently (no question). The save uses `app_<uid>` without the old id, so the store cannot move the entries: **a second, empty linked khata appears and the hisaab stays on the phone-book khata**. Afterwards new entries and edits of old entries (`LedgerContactDetailScreen.js:2096`, "sync all" default ON at 329) go to whoever owns the number then. Old entries are not sent automatically (nothing sends `syncMode: old_entries`) | proven by test (`autolink.proof.cjs`, real store + SQL) + code path verified |
| P7 | `useLedgerChatController` (553–563; 252, 302) | Phone lookup miss saves the contact as `uninstalled` (number decides install state); cached-uid fallback forces `installed` | code verified 16 Oct |
| P8 | Backend `fcmTokenState.markUserAsUninstalled` + `releaseExpiredPhoneOwnerships` (daily cron 04:00 UTC, `vercel.json`; also run lazily by `users-by-phones`, `check-phone`, `isPhoneTaken`) | Invalid FCM token → user `uninstalled` + phone `reclaimable` → 5 min later phone **released**: `mobile=null`, `setupComplete=false` (backup stops), number free for anyone | appuser.md + production data |
| P8b | Backend `fcmTokenState.detachTokenForUser` (logout, ~260–285) | Logout sets `uninstalled` + clears token (others see Invite) but does **not** release the phone (audit skips `uninstalled`, `fcmTokenAuditService.js:74`) | code reading (verified 16 Oct) |
| P9 | `routes/auth.js` phone-claims/respond (861–912) | Approving a claim sets the old owner `setupComplete=false` (backup stops) | code reading |

"Number release" in plain words: the server removes the number from the user's account. The user disappears from
phone search (others see Invite), their setup becomes incomplete (backup stops), and anyone can take the number.

### 2.3 Server data today
- **Chat:** since the durable delivery system went live (9 Oct), delivered/read messages are **never removed**
  (`models/MessageDelivery.js:74-76`, "No automatic expiry"). Production 16 Oct: 258 read + 248 delivered stored with text,
  8 pending. The old backend (`E:/account-android-app/backend/routes/messages.js:20-43`) removed delivered rows after 2 min
  but also dropped undelivered rows after 24 h.
- **Ledger:** no server table. `routes/ledger.js:128-133` returns `{queued:true}` without saving when the receiver has no
  FCM token. **Live app 3.0.0.12 treats that as success and drops the event → entry lost**
  (`AccountApp/src/services/ledgerSyncService.js:206-227`, retry only on an exception). Working copy 3.0.0.15 keeps it in
  its local queue and retries (`ledgerSyncService.js:98-126`) until the receiver has a token again.

### 2.4 Other findings
- `POST /auth/complete-setup` has **no `verifyToken`**: anyone knowing a `firebaseUid` can set username/password on an
  account whose setup is incomplete. Security issue.
- `POST /users/search` (`routes/users.js:239-280`): partial regex on name/username/phone, returns **email always** and phone
  by default, 20 results → anyone logged in can enumerate users. Regex input is not escaped. The app screen
  (`UserSearchScreen`) is not registered in navigation in either the current or the live app → changing the endpoint does
  not break the app.
- The app does not send its version to the backend (it can read it: `NativeModules.VersionInfo`); production `fcmTokenAppVersion` is "unknown" for all 66 users.

### 2.5 Live versions and compatibility
- **Live on Play Store: 3.0.0.12 (code 112)** = `E:/account-android-app/AccountApp` (owner confirmed 16 Oct).
  Working copy: 3.0.0.15 (code 115) in `E:/savingo/Frontend`.
- Both backends come from the same GitHub repo. Live backend = `E:/savingo/backend` (newer, durable delivery). Verified:
  live `GET /api/messages/inbox` answers 401 (route exists; the old backend has no such route), and production keeps
  delivered rows without expiry (old backend expired them after 2 min).
  Identity/phone code (`auth.js`, `ledger.js`, `users.js`, `fcmTokenState.js`) is identical in both.
- Old app 3.0.0.12 on claim approval itself clears its local phone and sets `setupComplete=false` and prompts
  "Set New Number" (`AccountApp/App.tsx:333-360`) → backend change P9 does not break it.
- Every backend change must keep 3.0.0.12 working (the backend cannot tell versions apart).
- 3.0.0.12 has **no `/messages/inbox` recovery**; it recovers chat per conversation with `GET /messages/pending-sync`
  (`AccountApp/src/services/messagingService.js:802`). So for 3.0.0.12 receivers: item 21 (remove after delivered) is what
  the old backend already did (2 min); item 22 (hold ledger events) must re-push held events when the receiver registers
  a token again, because the old app has no pull path for ledger events.

---

## 3. Evidence collected (16 Oct 2026)

### 3.1 Production (read-only, counts only)
Users 66. Last login: <7d 7, 7–30d 1, 30–90d 3, 90–180d 27, >180d 28.

| Item | Count |
|---|---|
| Phone released, no phone | **27** (20 on 24 Sep) |
| … of those setup incomplete (backup blocked) | 25 |
| … last audit result: invalid_token / logout_token_detached / other | 20 / 4 / 3 (logout does not release; those 4 were most likely released earlier and their `lastAuditResult` was later overwritten by logout) |
| … released but installed again today | 1 |
| Users with backup blocked (setup incomplete or no username) | 38 |
| Users without FCM token (ledger events to them are lost when sent from live 3.0.0.12) | 43 |
| Released users whose last number is free now / free but still on their own stuck current link / owned by another account / no number history | 17 / 1 / 1 / 8 |
| Numbers used by more than one account / accounts that had more than one number | 7 / 9 |
| Phone claims rejected / approved / pending | 6 / 2 / 2 |
| Current PhoneLinks 36: correct / owner missing / owner released (no phone) / owner moved to another number | 26 / 5 / **3** / **2** |
| Users with a phone but no current PhoneLink | 3 (harmless for ownership: `isPhoneTaken` also checks `User.mobileNormalized`; lookups fall back to the profile) |
| Phones on two user profiles at once | 0 |

The 3 + 2 "stuck" links block the number for everyone else. Production indexes (read 16 Oct): `users.firebaseUid/email/username`
unique; `users.mobileNormalized` **not unique** (uniqueness only in code); `phonelinks {phoneNormalized, isCurrent}` unique for
current links. No partial `$ne` indexes exist in production.

### 3.2 Proofs and audit scripts (in repo since 16 Oct, Phase 0)
Proof files **pass while the problem exists**; when an item is fixed, turn its proof into a normal
`__tests__/*.node.cjs` test that asserts the fixed behaviour, and delete the proof.
- `Frontend/__tests__/proof/identity.proof.cjs` (3) — A: changed number → old-number contact finds nobody (Invite);
  B: old number now another user → matched to that user; C: number-changed label needs the new number in the phone book.
- `Frontend/__tests__/proof/name-swap.proof.cjs` (1) — P4: stored name follows the phone book; numbers pile up.
- `Frontend/__tests__/proof/autolink.proof.cjs` (1) — P6: silent link creates a second khata; entries stay on the old row.
- `Frontend/__tests__/proof/restore-and-contacts.proof.cjs` (12) — restore items #1a–1e, #2a–2c (backup.md track),
  #3 restore repair creates a second contact for the new owner of the number, #6 Drive first page only,
  #7 logout keeps chatDB, #8 silent auto-backup failure.
  Run: `node --test __tests__/proof/identity.proof.cjs __tests__/proof/name-swap.proof.cjs __tests__/proof/autolink.proof.cjs __tests__/proof/restore-and-contacts.proof.cjs` (from `Frontend/`; pass a file, not the folder).
- `backend/scripts/audit/identity-audit-readonly.cjs`, `phone-links-readonly.cjs`, `delivery-count-readonly.cjs` —
  **read-only** production counts (§3.1, §2.3). Run from `backend/` with its `.env`; they print counts only and load no
  models (mongoose models auto-create indexes). Re-run before/after each backend deploy.

---

## 4. Target behaviour (scenarios)

Example people: B (the app user keeping the khata), Sunny (`sunny123`, number 987), Rahul (`rahul456`).

| Scenario | Today | Target |
|---|---|---|
| B keeps a khata on phone-book "Sunny 987" (not on app) | Khata on number, local | Same |
| Sunny registers with 987 | When B opens the khata it is linked silently, as a **second empty khata**; the hisaab stays on the phone-book khata | B is asked "987 is now sunny123 — is this your Sunny?"; on yes the same khata (with its entries) is linked |
| B's list after linking | Name only | "Sunny · sunny123" |
| Sunny changes number to 977 | Data safe; visible name stays (stored name may change); old number shows Invite in Add Contact | Same khata; number updates; note "Sunny changed number"; name never changes by itself |
| Sunny uninstalls / updates / clears data | Next push or daily audit sees an invalid token → phone released 5 min later, setup incomplete, backup stops, number free | Nothing taken. After 7 days without opening the app, others see "not active on app" |
| Sunny logs out | Marked `uninstalled` (others see Invite); phone kept | Account stays available; only that device stops receiving pushes |
| Sunny comes back | Must re-enter number; may have lost it to someone else | Login → account, number, setup unchanged; restore brings data |
| 987 goes to Rahul (only possible after Sunny freed it) | Add Contact shows "Sunny" = Rahul; restore creates fake "Sunny"; Rahul's message creates contact named "Sunny" | Sunny's khata untouched. Rahul shown only as "rahul456" with note "this number was earlier sunny123's" (only to people who had Sunny) |
| B adds 987 again | New empty khata (split) | "987 was Sunny's — Sunny's khata is here →" |
| Someone wants a number still owned by an account | "Number taken" → claim; owner approves → old owner setup incomplete | Claim; on approve only the number moves; old owner keeps setup/backup/data and is asked for a new number |
| Restore on B's phone | Re-links by phone (fake duplicates) | Linked contacts never re-linked by phone |
| Chat/ledger item delivered | Chat kept forever on server; ledger lost if no token | Held until delivered, then removed |
| Add contact without a number | Not possible | Full username or full email search |

---

## 5. Work list (24 items)

**A. Backup / restore** (details in `backup.md` §6 + `__tests__/proof/restore-and-contacts.proof.cjs`; separate track)
1. Validate the restore zip (manifest files present, integrity check) before touching local data
2. Rollback to the previous local files if restore fails
3. Close **all** DB handles before copying (incl. `recurringDatabase`; not in `resetCoreDatabaseConnections`) and never reopen during copy (`locateRestoreTarget` PRAGMA) — seen on device 15 Oct
4. Hold incoming messages/ledger events during restore (persistent lock; do not ack; recover from server inbox after)
5. Drive listing: all pages + `orderBy`
6. Logout clears chat DB (`clearChatData` is never called)
7. Tell the user when auto-backup fails

**B. Identity and number (backend)**
8. Stop phone release on invalid token (P8); an invalid token disables only that device's delivery. Logout must not mark the account `uninstalled` (P8b)
9. Claim approval moves only the number; old owner keeps setup/backup (P9)
10. Fix phone history: 3 current links owned by released users, 2 current links of users who moved; add the 3 missing links; make uniqueness real (unique index or single SSOT)
11. Number change: keep history; send "number changed" only to people who had a chat/khata with that user (privacy)

**C. Contacts (app)**
12. Restore repair never re-links an already linked contact (P1)
13. Read the server answer by `queriedPhone` so `number_changed` works (P2)
14. Linked contact data never changes from the phone book: stop overwriting `displayName` and piling up numbers (P4; low visible impact)
15. Show username next to the name
16. Linking and Add Contact keep one khata per person: pass the old id when linking so entries move (P6), and recognise an existing khata by phone history (P5)
17. Ask before linking a phone-book khata to an account; no entry sync before confirmation (P6)
18. Detect existing duplicate khatas and offer to merge (user decides)

**D. Search**
19. Add contact by full username / full email
20. Secure `/users/search` (exact match, no email/phone leak, escape input)

**E. Server data (delivery)**
21. Chat: remove after delivered; clean the 506 stored messages (deletion needs separate approval)
22. Ledger: hold on the server until delivered, then remove (fixes lost entries)

**F. Repair and security**
23. Restore numbers of released users whose number is still free (17 + 1 on its own stuck link), report the rest (1 taken, 8 no history)
24. Add `verifyToken` to `/auth/complete-setup` (uid from token, not body)

**Supporting (not counted):** this doc; a separate test backend + test database; app sends its version in the FCM token sync; tests for every scenario in §4.

---

## 6. Order (proposed, owner approval per phase)

| Phase | Items | Why this order |
|---|---|---|
| 0. Preparation | test backend/DB ✅, proofs + audits in repo ✅ (fix42), send app version ✅ (fix43: `messagingService.js` FCM sync now sends `appVersion`; not released yet. Background: the app already reads its version via `NativeModules.VersionInfo` (`VersionInfoModule.kt`, also in 3.0.0.12) and the backend already stores `appVersion` from `POST /users/update-fcm-token` into `fcmTokenAppVersion`, but `messagingService.js` ~362-373 does not send it. No library, no native change. Old 3.0.0.12 sends nothing → "unknown" = old app) | Never test on production; backend should know client versions later |
| 1. Stop the damage (backend) | 22 → 8 → 9 → 24 (24 done locally in fix43, see below) | 22 first: once release stops, more users stay "installed" without a token and ledger events to them would be lost. Release runs daily and keeps hurting users. 24 is small and security |
| 2. Data repair | 10, 23 (read-only report first, then approved writes) | Needs phase 1 so repaired data is not broken again |
| 3. App identity | 12, 13, 14, 15, 16, 17, 18, 11 | Core logic; small steps, each with tests |
| 4. Search | 20 → 19 | 20 is a privacy fix on a live endpoint |
| 5. Server data cleanup | 21 | Needs a deletion approval |
| Backup track | 1–7 | Owner chose identity first; restore still has proven risks (see backup.md) — use restore carefully meanwhile |

Every phase: backup `fixNN`, failing test first, fix, all tests green, eslint unchanged, device check (two test accounts),
and backward check against 3.0.0.12 behaviour.

---

### Done in fix43 (16 Oct, local only — **not deployed / not committed**)
- Item 24: `POST /auth/complete-setup` now requires `verifyToken`; the account is taken from the token; a different
  `firebaseUid` in the body → 403. Both apps already send the Bearer token on every request (axios interceptor), and
  setup is called right after login, so live 3.0.0.12 keeps working.
- Item 20: `POST /users/search` finds one person by full username (optional `@`, any case) or full email (any case);
  no partial matches; input escaped; returns id, uid, username, name, photo (respects `profilePhotoVisible`),
  occupation, install state — never email or phone; own account excluded. No app version uses this endpoint.
- App sends `appVersion` in the FCM token sync (backend already stores it in `fcmTokenAppVersion`).
- Tests: `backend/tests/identity-security.node.cjs` (7 pass; stubs Firebase and bcrypt — bcrypt's native binding is not
  built on the dev PC). Backend delivery 8 pass, app suites 128 pass, proofs pass, eslint unchanged (13 → 13).
- Deploying these backend changes is an owner decision (live users).

## 7. Testing approach

- **Timers are settings, not constants** (pattern exists: `PHONE_RECLAIM_GRACE_MINUTES`). E.g. the "not active on app" label:
  production 7 days, test backend 2 minutes (and the number hand-over timer if §8 decision 1(b) is chosen).
- **Unit tests** with a fake clock and real `ledgerDatabase.js` SQL on `node:sqlite` (harness in `__tests__/ledger-contact-store.node.cjs`).
- **Test backend = throwaway in-memory MongoDB** (`mongodb-memory-server`, already a backend dependency; harness and
  Firebase stub in `backend/tests/delivery.node.cjs`, 8 pass on 16 Oct; local `mongod` 8.3 also installed).
  Never point tests or a local backend at the production `MONGODB_URI` in `backend/.env`.
  Note: mongod rejects `User`'s partial `$ne` index definitions in the model, so tests create the collection without them
  (see that test file); production has no such indexes either (§3.1).
- **Backend tests** for: no release on invalid token, logout keeps install state, claim keeps setup, ledger/chat held until
  delivered then removed, search exact-match/no leak, complete-setup requires token.
  Existing test "missing token retains message without expiry" asserts today's no-expiry rule and must change with item 21.
- **Device**: two (or three) test accounts on the test backend: register, number change, uninstall/reinstall, recycled number, restore, add by username.
- **Production**: read-only checks before and after each backend deploy (same counts as §3.1).

---

## 8. Open decisions (owner)

1. **When may a number be given to someone else?** (a) never automatically — only own change, claim approval, account deletion (recommended);
   (b) after a claim gets no answer for 7 days AND the owner is inactive 90+ days. No OTP for now (owner, 16 Oct).
   Production: 55/66 users have not logged in for 90+ days, and one user came back after 165 days.
2. "Not active on app" label after **7 days** without opening the app — confirm.
3. Delivered chat/ledger items: remove **immediately** (recommended, matches the owner's rule) or keep a few days for re-delivery.
4. Search: exact username + exact email, email hidden by default — built this way in fix43 (backend only, no app screen yet).
5. If B says "No" when asked to link: keep the khata on the number (recommended).
6. Deleting the 506 stored chat messages — separate approval when phase 5 starts.
7. Deploying the fix43 backend changes (items 20, 24) to the live server.
8. Item 9: on claim approval only the number moves; the old owner keeps setup/backup/data.

---

## 9. Risks

- Core logic (contacts, restore, sync): a mistake can hide or mix entries → small steps, tests first, device checks.
- Old app 3.0.0.12 cannot be changed; backend must stay compatible. It will keep its phone-based behaviour until users update.
- Already broken data (released users, duplicate or wrongly linked khatas, swapped names) is not fixed by the new rules;
  only §5 items 10, 18, 23 address it, and wrongly linked khatas can only be fixed by the user.
- A number whose owner truly left stays blocked under decision 1(a).
- Users may find it unusual that phone-book name edits no longer rename linked Ledger contacts.

---

## 10. Useful paths

- App (working): `E:/savingo/Frontend` · Backend (live): `E:/savingo/backend`
- Live app code (3.0.0.12) and old backend: `E:/account-android-app/AccountApp`, `E:/account-android-app/backend`
- Key files: `backend/routes/auth.js` (google-signin, complete-setup, users-by-phones, update-profile, phone-claims),
  `backend/services/fcmTokenState.js`, `backend/routes/ledger.js`, `backend/routes/messages.js`, `backend/services/deliveryService.js`,
  `backend/models/{User,PhoneLink,PhoneClaim,MessageDelivery}.js`, `backend/routes/users.js` (search),
  `src/services/appUserRecognition.js`, `src/services/postRestoreRepairService.js`, `src/services/messagingService.js`,
  `src/services/ledgerContactStore.js`, `src/screens/LedgerScreen.js`, `src/screens/LedgerAddContactScreen.js`,
  `src/hooks/useLedgerChatController.js`, `src/screens/LedgerContactDetailScreen.js`.
- Device snapshots (15 Oct): `E:/savingo/backup/device-snapshot-2026-10-15/`.

---

## 11. Last report (16 Oct 2026) and questions waiting for the owner

### What was done in this session
- Investigation: identity/phone/contacts/delivery traced in app (3.0.0.15 working copy), live app (3.0.0.12) and backend;
  production checked read-only (§3.1); device checked on 15 Oct (restore, open DB handles; `backup.md`).
- Verification passes (two, until nothing new): corrected — logout does not release a number (P8b); live 3.0.0.12 loses
  ledger events, 3.0.0.15 retries (§2.3); `isPhoneTaken` also checks the profile phone; silent link creates a second khata
  (P6, proven); old entries are never auto-sent; names do not visibly swap (P4, proven); live backend confirmed via
  `/api/messages/inbox` = 401; production has no unique index on `users.mobileNormalized`.
- fix42: this doc; proofs in `Frontend/__tests__/proof/`; read-only audits in `backend/scripts/audit/`.
- fix43 (local, not deployed/committed): app sends `appVersion` in FCM sync; `/auth/complete-setup` requires the
  caller's token (item 24); `/users/search` exact username/email without email/phone (item 20);
  `backend/tests/identity-security.node.cjs` 7/7. All other suites green, eslint unchanged.
- Not proven yet: P5 (needs a device check with a second test account whose number is in the test phone's contacts).

### Files touched (all have backups)
| Change | Backup |
|---|---|
| `Frontend/src/docs/app.md` (new), `QUICK_INDEX.md` pointer | `backup/fix42-identity-phase0`, `backup/fix43-version-setupauth-search` |
| `Frontend/__tests__/proof/*.proof.cjs` (new: identity, autolink, name-swap, restore-and-contacts) | new files |
| `backend/scripts/audit/*.cjs` (new, read-only) | new files |
| `Frontend/src/services/messagingService.js` (appVersion) | `backup/fix43-version-setupauth-search` |
| `backend/routes/auth.js` (complete-setup), `backend/routes/users.js` (search) | `backup/fix43-version-setupauth-search` |
| `backend/tests/identity-security.node.cjs` (new) | new file |

### Questions waiting for the owner (ask in Hinglish, simple words)
1. **Deploy** the fix43 backend changes (items 24, 20) to the live server? (Affects live users; tests pass locally.)
2. **When may a number go to someone else?** (a) never automatically — recommended; (b) claim unanswered 7 days AND
   owner inactive 90+ days. (Item 8; decides how release is stopped.)
3. **Delivery cleanup:** remove chat/ledger items from the server **immediately** after delivery (recommended, matches the
   owner's rule) or after a few days? (Items 21, 22; core delivery change.)
4. **Claim:** approval moves only the number; the old owner keeps setup/backup/data — OK? (Item 9.)
5. (When reached) delete the 506 stored delivered chat messages (item 21 cleanup); repair writes for released users
   (items 10, 23) after a read-only report.

### Next steps once answered
Phase 1 in this order: item 22 (hold ledger events until delivered, re-push for 3.0.0.12 on token registration) →
item 8 → item 9 → deploy with before/after read-only audits (`backend/scripts/audit/`). Then Phase 2 repair report.

