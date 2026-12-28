import {useCallback, useEffect, useRef} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {getAuth, onAuthStateChanged} from '@react-native-firebase/auth';
import {batchSearchUsers, getUserById} from '../services/userProfileService';
import {
  createConversation,
  getCachedUser,
  cacheUserData,
  getMessageById,
} from '../services/chatDatabase';
import {guessMimeTypeFromPath} from '../services/mediaStorageService';
import {sendMessageToUser} from '../services/messagingService';
import {updateLedgerContact} from '../services/ledgerContactStore';
import {getPendingComposerSends, acknowledgeComposerSend, isComposerSendPending} from '../services/chatComposerHandoff';
import {upsertChatTimelineMessage} from '../services/chatTimelineUpdates';
import {
  derivePeerUserId,
  deriveIsAppUser,
  isInstalledAppUser,
  mergeInstallState,
  normalizeInstallState,
  INSTALL_STATE_INSTALLED,
  INSTALL_STATE_UNINSTALLED,
  INSTALL_STATE_UNKNOWN,
} from '../services/ledgerChatIdentityService';
import {
  normalizePhoneForLookup as normalizePhoneForRecognition,
  buildUsersByPhoneMap,
  pickMatchedUserForPhones,
} from '../services/appUserRecognition';

const isUserInstalled = isInstalledAppUser;

const resolveInstallPresence = installState => {
  const normalized = normalizeInstallState(installState);
  if (normalized === INSTALL_STATE_INSTALLED) {
    return true;
  }
  if (normalized === INSTALL_STATE_UNINSTALLED) {
    return false;
  }
  return null;
};
const isExplicitlyUninstalled = value =>
  normalizeInstallState(value?.appInstallState || value) ===
  INSTALL_STATE_UNINSTALLED;
const logLedgerIdentityDiag = (stage, payload = {}) => {
  if (!__DEV__) {
    return;
  }
  console.log(`[LEDGER_IDENTITY_DIAG][${stage}]`, payload);
};

const INSTALLED_IDENTITY_TTL_MS = 6 * 60 * 60 * 1000;
const UNINSTALLED_IDENTITY_TTL_MS = 30 * 60 * 1000;

const useLedgerChatController = ({
  contact,
  routeInitialConversationId,
  perfTraceId,
  conversationId: activeConversationId,
  contactRecordId,
  chatCachePrefix,
  readContactIdentityCache,
  currentUserId,
  setCurrentUserId,
  appUser,
  setAppUser,
  setIsAppUser,
  setConversationId,
  setLoadingChat,
  setUnifiedTimeline,
  showToast,
  writeContactIdentityCache,
  getContactPhone,
  normalizePhoneNumber,
  perfLog,
  emitContactUpdate,
  persistDraftContactOnce,
  onCanonicalContactUpgrade,
  replyTargetRef,
  onClearReplyTarget,
}) => {
  const peerUserIdRef = useRef(derivePeerUserId(contact));
  const mapContactPromiseRef = useRef(null);
  const mapRequestIdRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    peerUserIdRef.current = derivePeerUserId(contact);
  }, [contact]);
  const activeComposerSendsRef = useRef(new Set());
  const composerCallbacksRef = useRef(null);

  const getChatCacheKey = useCallback(() => {
    if (!contact?.recordID) {
      return null;
    }
    return `${chatCachePrefix}${contact.recordID}`;
  }, [chatCachePrefix, contact?.recordID]);

  const buildIdentityPayload = useCallback((payload = {}, options = {}) => {
    const previousIdentity =
      readContactIdentityCache && contactRecordId
        ? readContactIdentityCache(contactRecordId)
        : null;
    const nextUserId = String(
      payload?.userId || payload?.firebaseUid || derivePeerUserId(payload?.appUser) || '',
    ).trim();
    const mergedInstallState = mergeInstallState({
      previousState: previousIdentity?.appInstallState,
      nextState: payload?.appInstallState,
      allowInstalledRecovery: options.allowInstalledRecovery === true,
    });
    const nextIsInstalled = deriveIsAppUser({
      userId: nextUserId,
      firebaseUid: nextUserId,
      appInstallState: mergedInstallState,
    }) === 1;
    const installPresence = resolveInstallPresence(mergedInstallState);
    const nextIsAppUser =
      installPresence === true
        ? true
        : installPresence === false
        ? false
        : nextIsInstalled
        ? true
        : null;

    return {
      ...payload,
      appUser: nextIsAppUser ? payload?.appUser || null : null,
      isAppUser: nextIsAppUser,
      userId: nextUserId,
      firebaseUid: nextUserId,
      appInstallState: mergedInstallState,
      conversationId: String(payload?.conversationId || '').trim() || null,
    };
  }, [contactRecordId, readContactIdentityCache]);

  const applyIdentityPayload = useCallback(payload => {
    if (!contactRecordId) {
      return payload;
    }
    writeContactIdentityCache(contactRecordId, payload);
    setAppUser(payload?.appUser || null);
    const resolvedState =
      payload?.isAppUser === true
        ? true
        : payload?.isAppUser === false
        ? false
        : resolveInstallPresence(payload?.appInstallState);
    setIsAppUser(resolvedState);
    if (payload?.conversationId) {
      setConversationId(payload.conversationId);
    }
    return payload;
  }, [contactRecordId, setAppUser, setConversationId, setIsAppUser, writeContactIdentityCache]);

  const emitInstalledContactRecovery = useCallback(user => {
    if (!user || !isUserInstalled(user)) {
      return;
    }

    // Same state already DB mein hai toh emit skip karo
    const currentState = normalizeInstallState(contact?.appInstallState);
    if (currentState === INSTALL_STATE_INSTALLED) {
      return;
    }

    emitContactUpdate({
      ...contact,
      recordID: String(contact?.recordID || '').trim(),
      userId: derivePeerUserId(user || contact),
      username: String(user?.username || contact?.username || '').trim(),
      appUser: user,
      isAppUser: deriveIsAppUser({
        userId: derivePeerUserId(user || contact),
        appInstallState: normalizeInstallState(user?.appInstallState),
      }),
      appInstallState: normalizeInstallState(user?.appInstallState),
      silent: true,
    });
  }, [contact, emitContactUpdate]);

  const loadCachedChatIdentity = useCallback(async () => {
    const cacheKey = getChatCacheKey();
    if (!cacheKey) {
      return null;
    }
    try {
      const cached = await AsyncStorage.getItem(cacheKey);
      return cached ? JSON.parse(cached) : null;
    } catch (error) {
      console.error('Failed to load chat cache:', error);
      return null;
    }
  }, [getChatCacheKey]);

  const saveCachedChatIdentity = useCallback(async payload => {
    const cacheKey = getChatCacheKey();
    if (!cacheKey || !payload) {
      return;
    }
    try {
      await AsyncStorage.setItem(
        cacheKey,
        JSON.stringify({
          ...payload,
          verifiedAt: Number(payload?.verifiedAt) || Date.now(),
        }),
      );
    } catch (error) {
      console.error('Failed to save chat cache:', error);
    }
  }, [getChatCacheKey]);

  const resolveAppUserFromContact = useCallback(() => {
    const contactUser = contact?.appUser || null;
    const contactUserId = derivePeerUserId(contact);
    const contactIsAppUser =
      contact?.isAppUser === true || Number(contact?.isAppUser) === 1;

    if (contactUser && isUserInstalled(contactUser)) {
      const existingPhoto = contactUser.photoURL || contactUser.photo_url || '';
      if (!existingPhoto && contactUserId) {
        const sqlPhoto = getCachedUser(contactUserId)?.photo_url || '';
        return sqlPhoto ? {...contactUser, photoURL: sqlPhoto} : contactUser;
      }
      return contactUser;
    }
    if (contactIsAppUser || contactUserId) {
      if (!isUserInstalled(contact)) {
        return null;
      }
      const sqlPhoto = contactUserId
        ? (getCachedUser(contactUserId)?.photo_url || '')
        : '';
      return {
        userId: contactUserId,
        firebaseUid: contactUserId,
        displayName: contact?.displayName || contact?.savedName || 'Contact',
        appInstallState: normalizeInstallState(contact?.appInstallState),
        ...(sqlPhoto ? {photoURL: sqlPhoto} : {}),
      };
    }
    return null;
  }, [contact]);

  const getContactLookupPhones = useCallback(() => {
    const rawPhones = Array.isArray(contact?.phoneNumbers)
      ? contact.phoneNumbers.map(item => String(item?.number || item || '').trim()).filter(Boolean)
      : [];
    const fallbackPhone = getContactPhone();
    if (!rawPhones.length && fallbackPhone && fallbackPhone !== 'No phone number') {
      rawPhones.push(fallbackPhone);
    }
    const candidates = [];
    rawPhones.forEach(raw => {
      const normalizedPhone = normalizePhoneNumber(raw);
      const normalizedByRecognition = normalizePhoneForRecognition(raw);
      const hasForeignPrefix = raw.startsWith('+') && !raw.startsWith('+91');
      candidates.push(raw, normalizedPhone, normalizedByRecognition);
      if (!hasForeignPrefix) {
        if (normalizedPhone) candidates.push(`+91${normalizedPhone}`);
        if (normalizedByRecognition) candidates.push(`+91${normalizedByRecognition}`);
      }
    });
    return [...new Set(candidates.map(v => String(v || '').trim()).filter(Boolean))];
  }, [contact?.phoneNumbers, getContactPhone, normalizePhoneNumber]);

  const buildHydratedIdentityState = useCallback(() => {
    const cachedIdentity = readContactIdentityCache
      ? readContactIdentityCache(contactRecordId)
      : null;
    const cachedUserId = String(
      cachedIdentity?.firebaseUid || cachedIdentity?.userId || '',
    ).trim();
    const cachedInstallState = normalizeInstallState(
      cachedIdentity?.appInstallState,
    );
    const contactInstallState = normalizeInstallState(contact?.appInstallState);

    if (cachedInstallState === INSTALL_STATE_UNINSTALLED) {
      return {
        appUser: null,
        isAppUser: false,
      };
    }

    if (
      cachedIdentity &&
      isUserInstalled(cachedIdentity) &&
      (cachedIdentity?.appUser || cachedUserId)
    ) {
      const cachedSqlPhoto = cachedUserId
        ? (getCachedUser(cachedUserId)?.photo_url || '')
        : '';
      const cachedAppUser = cachedIdentity?.appUser
        ? {
            ...cachedIdentity.appUser,
            ...(cachedSqlPhoto &&
            !cachedIdentity.appUser?.photoURL &&
            !cachedIdentity.appUser?.photo_url
              ? {photoURL: cachedSqlPhoto}
              : {}),
          }
        : {
            userId: cachedUserId,
            firebaseUid: cachedUserId,
            displayName:
              cachedIdentity?.displayName ||
              contact?.displayName ||
              contact?.savedName ||
              'Contact',
            appInstallState: normalizeInstallState(cachedIdentity?.appInstallState),
            ...(cachedSqlPhoto ? {photoURL: cachedSqlPhoto} : {}),
          };

      return {
        appUser: cachedAppUser,
        isAppUser: resolveInstallPresence(cachedAppUser?.appInstallState),
      };
    }

    const resolvedAppUser = resolveAppUserFromContact();
    if (resolvedAppUser) {
      return {
        appUser: resolvedAppUser,
        isAppUser: resolveInstallPresence(resolvedAppUser?.appInstallState),
      };
    }

    if (contactInstallState === INSTALL_STATE_UNINSTALLED) {
      return {
        appUser: null,
        isAppUser: false,
      };
    }

    return {
      appUser: null,
      isAppUser: null,
    };
  }, [contact, contactRecordId, readContactIdentityCache, resolveAppUserFromContact]);

  useEffect(() => {
    if (!contactRecordId) {
      return;
    }

    const nextIdentityState = buildHydratedIdentityState();
    if (nextIdentityState.appUser) {
      setAppUser(nextIdentityState.appUser);
    } else if (nextIdentityState.isAppUser === false) {
      setAppUser(null);
    }
    if (nextIdentityState.isAppUser !== null) {
      setIsAppUser(nextIdentityState.isAppUser);
    }
  }, [
    buildHydratedIdentityState,
    contactRecordId,
    setAppUser,
    setIsAppUser,
  ]);

  useEffect(() => {
    if (!contactRecordId) {
      return;
    }

    const preferredConversationId = String(routeInitialConversationId || '').trim();
    const resolvedSelfUid = String(currentUserId || getAuth().currentUser?.uid || '').trim();
    const resolvedPeerUid = String(derivePeerUserId(contact) || '').trim();
    const deterministicConversationId =
      resolvedSelfUid && resolvedPeerUid && resolvedSelfUid !== resolvedPeerUid
        ? [resolvedSelfUid, resolvedPeerUid].sort().join('_')
        : '';
    const nextConversationId = preferredConversationId || deterministicConversationId || null;
    setConversationId(prev => {
      const previousConversationId = String(prev || '').trim();
      if (previousConversationId === String(nextConversationId || '').trim()) {
        return prev;
      }
      return nextConversationId;
    });
  }, [contact, contactRecordId, currentUserId, routeInitialConversationId, setConversationId]);

  const mapContactToAppUser = useCallback(async () => {
    const mapStartedAt = Date.now();
    const preferredConversationId = String(routeInitialConversationId || '').trim();
    perfLog('mapContact:start', {
      contactId: String(contact?.recordID || ''),
      perfTraceId: perfTraceId || null,
    });

    const cachedIdentity = await loadCachedChatIdentity();
    const cachedConversationId = String(
      cachedIdentity?.conversationId || preferredConversationId || '',
    ).trim();
    logLedgerIdentityDiag('MAP_START', {
      contactRecordId: String(contactRecordId || ''),
      contactUserId: String(contact?.userId || contact?.firebaseUid || '').trim(),
      contactInstallState: String(contact?.appInstallState || '').trim().toLowerCase(),
      cachedUserId: String(
        cachedIdentity?.firebaseUid || cachedIdentity?.userId || '',
      ).trim(),
      cachedInstallState: String(cachedIdentity?.appInstallState || '')
        .trim()
        .toLowerCase(),
      cachedConversationId,
    });

    if (cachedIdentity?.userId && isExplicitlyUninstalled(cachedIdentity)) {
      logLedgerIdentityDiag('UNINSTALLED_CACHED_STATE', {
        contactRecordId: String(contactRecordId || ''),
        userId: String(
          cachedIdentity.firebaseUid || cachedIdentity.userId || '',
        ).trim(),
        conversationId: cachedConversationId || null,
      });
      perfLog('mapContact:cache-hydrated', {
        source: cachedConversationId
          ? 'cache-unavailable-with-conversation'
          : 'cache-unavailable',
        conversationId: cachedConversationId || null,
      });
    }

    if (cachedIdentity?.userId && isUserInstalled(cachedIdentity)) {
      if (cachedConversationId) {
        setConversationId(prev => String(prev || '').trim() || cachedConversationId);
      }
      logLedgerIdentityDiag('CACHE_INSTALLED_STATE', {
        contactRecordId: String(contactRecordId || ''),
        cachedUid: String(cachedIdentity?.userId || '').trim(),
        cachedConversationId,
      });
    }

    const resolved = resolveAppUserFromContact();
    if (resolved) {
      logLedgerIdentityDiag('CONTACT_RESOLVED_STATE', {
        contactRecordId: String(contactRecordId || ''),
        resolvedUid: String(resolved?.firebaseUid || resolved?.userId || '').trim(),
        resolvedInstallState: String(
          resolved?.appInstallState || '',
        ).trim().toLowerCase(),
      });
    }

    // Freshness TTL short-circuit: skip redundant batchSearchUsers server lookup on repeated opens.
    const verifiedAt = Number(cachedIdentity?.verifiedAt || 0);
    const cacheAgeMs = verifiedAt > 0 ? Date.now() - verifiedAt : Number.POSITIVE_INFINITY;
    const isCanonicalContact = String(contactRecordId || '').startsWith('app_');
    const cachedUid = String(cachedIdentity?.firebaseUid || cachedIdentity?.userId || '').trim();
    const isFreshInstalledCache =
      Boolean(cachedUid) &&
      Boolean(cachedConversationId) &&
      isCanonicalContact &&
      isUserInstalled(cachedIdentity) &&
      cacheAgeMs < INSTALLED_IDENTITY_TTL_MS;
    const isFreshUninstalledCache =
      isExplicitlyUninstalled(cachedIdentity) && cacheAgeMs < UNINSTALLED_IDENTITY_TTL_MS;

    if (isFreshInstalledCache) {
      peerUserIdRef.current = cachedUid;
      const freshAppUser = resolved || {
        userId: cachedUid,
        firebaseUid: cachedUid,
        displayName:
          cachedIdentity?.displayName || contact?.displayName || contact?.savedName || 'Contact',
        appInstallState: INSTALL_STATE_INSTALLED,
      };
      applyIdentityPayload(
        buildIdentityPayload(
          {
            appUser: freshAppUser,
            userId: cachedUid,
            firebaseUid: cachedUid,
            appInstallState: INSTALL_STATE_INSTALLED,
            conversationId: cachedConversationId,
          },
          {allowInstalledRecovery: true},
        ),
      );
      setLoadingChat(false);
      perfLog('mapContact:end', {
        source: 'ttl-cache-installed',
        durationMs: Date.now() - mapStartedAt,
      });
      return;
    }

    const selfUid = String(getAuth()?.currentUser?.uid || '').trim();
    const contactPeerId = derivePeerUserId(contact);
    const isSelfContact = Boolean(selfUid && contactPeerId && contactPeerId === selfUid);

    if (isFreshUninstalledCache && !isSelfContact) {
      setAppUser(null);
      setIsAppUser(false);
      setLoadingChat(false);
      perfLog('mapContact:end', {
        source: 'ttl-cache-uninstalled',
        durationMs: Date.now() - mapStartedAt,
      });
      return;
    }

    const requestId = ++mapRequestIdRef.current;
    const isStaleRequest = () =>
      !isMountedRef.current || mapRequestIdRef.current !== requestId;

    const runMap = async () => {
    try {
      setLoadingChat(true);
      const lookupPhones = getContactLookupPhones();
      let user = null;
      let hasPhoneIdentity = false;

      let usedUidRecovery = false;

      // Self-contact acts as Saved Notes / self-chat (never stuck in uninstalled state).
      if (isSelfContact) {
        user = {
          userId: selfUid,
          firebaseUid: selfUid,
          displayName: contact?.displayName || contact?.savedName || 'You',
          appInstallState: INSTALL_STATE_INSTALLED,
          photoURL: contact?.photoURL || contact?.photo_url || '',
        };
      } else if (lookupPhones.length > 0) {
        hasPhoneIdentity = true;
        const usersMap = await batchSearchUsers(lookupPhones, {throwOnError: true});
        if (isStaleRequest()) {
          return;
        }
        const usersByPhone = buildUsersByPhoneMap(
          Array.isArray(usersMap) ? usersMap : Object.values(usersMap || {}),
        );
        const matched = pickMatchedUserForPhones(usersByPhone, lookupPhones);
        user = matched?.user || null;
        logLedgerIdentityDiag('PHONE_LOOKUP_RESULT', {
          contactRecordId: String(contactRecordId || ''),
          lookupPhones,
          matchedPhone: String(matched?.matchedPhone || '').trim(),
          matchedUid: String(user?.firebaseUid || user?.userId || '').trim(),
          matchedInstallState: String(user?.appInstallState || '').trim().toLowerCase(),
        });
      }

      // Authoritative UID recovery fallback for non-self contacts when phone lookup misses
      // (phone changed/unlinked/empty) so active app users are never locked into "Invite".
      if (!user && !isSelfContact && contactPeerId) {
        const uidUser = await getUserById(contactPeerId, {
          forceRefresh: true,
          throwOnError: true,
        });
        if (isStaleRequest()) {
          return;
        }
        if (uidUser) {
          usedUidRecovery = true;
          user = uidUser;
        }
        logLedgerIdentityDiag('UID_RECOVERY_RESULT', {
          contactRecordId: String(contactRecordId || ''),
          contactPeerId,
          recovered: Boolean(uidUser),
          installState: String(uidUser?.appInstallState || '').trim().toLowerCase(),
        });
      }

      // Process resolved user identity
      logLedgerIdentityDiag('USER_CHECK', {
        userExists: !!user,
        userInstallState: user?.appInstallState,
        isInstalledCheck: user ? isUserInstalled(user) : false,
      });

      if (user && isUserInstalled(user)) {
        // State comparison and Ledger list update
        const currentContactState = normalizeInstallState(contact?.appInstallState);
        const backendState = normalizeInstallState(user?.appInstallState);

        logLedgerIdentityDiag('STATE_COMPARISON', {
          contactRecordId: String(contact?.recordID || '').trim(),
          currentContactState,
          backendState,
          stateDifferent: currentContactState !== backendState,
        });

        if (currentContactState !== backendState) {
          try {
            const contactRecordId = String(contact?.recordID || '').trim();
            const updated = await updateLedgerContact(contactRecordId, {
              appInstallState: backendState,
            });

            if (updated) {
              logLedgerIdentityDiag('STATE_UPDATED', {
                contactRecordId,
                fromState: currentContactState,
                toState: backendState,
              });
            }
          } catch (error) {
            logLedgerIdentityDiag('STATE_UPDATE_ERROR', {
              contactRecordId: String(contact?.recordID || '').trim(),
              error: error.message,
            });
          }
        }

        cacheUserData(user);
        const resolvedUserId = String(
          user.userId || user.firebaseUid || '',
        ).trim();
        // Cache peer ID for transaction submissions
        peerUserIdRef.current = resolvedUserId;
        const loadedCurrentUserId = await AsyncStorage.getItem('firebaseUid');
        const convId =
          cachedConversationId ||
          preferredConversationId ||
          (loadedCurrentUserId
            ? await createConversation(
                user.firebaseUid || user.userId,
                user,
                loadedCurrentUserId,
              )
            : null);
        const fallbackIdentity = buildIdentityPayload({
          appUser: user,
          userId: resolvedUserId,
          firebaseUid: resolvedUserId,
          appInstallState: normalizeInstallState(user.appInstallState),
          conversationId: String(convId || '').trim() || null,
        }, {allowInstalledRecovery: true});
        applyIdentityPayload(fallbackIdentity);
        await saveCachedChatIdentity({
          userId: resolvedUserId,
          firebaseUid: resolvedUserId,
          displayName:
            user.displayName || contact?.displayName || contact?.savedName || 'Contact',
          appInstallState: normalizeInstallState(user.appInstallState),
          conversationId: String(convId || '').trim() || null,
        });
        emitInstalledContactRecovery(user);
        const canonicalId = resolvedUserId ? `app_${resolvedUserId}` : '';
        if (
          canonicalId &&
          String(contact?.recordID || '').trim() &&
          String(contact?.recordID || '').trim() !== canonicalId &&
          typeof onCanonicalContactUpgrade === 'function'
        ) {
          onCanonicalContactUpgrade({
            ...contact,
            recordID: canonicalId,
            userId: resolvedUserId,
            firebaseUid: resolvedUserId,
            username: String(user?.username || contact?.username || '').trim(),
            appUser: user,
            isAppUser: 1,
            appInstallState: normalizeInstallState(user?.appInstallState),
          });
        }
        perfLog('mapContact:end', {
          source: isSelfContact
            ? 'self-contact'
            : usedUidRecovery
              ? 'uid-recovery'
              : hasPhoneIdentity
                ? 'phone-lookup'
                : 'contact-fallback',
          durationMs: Date.now() - mapStartedAt,
        });
      } else {
        setAppUser(null);
        setIsAppUser(false);
        const unresolvedUserId = String(
          user?.firebaseUid || user?.userId || '',
        ).trim();
        // Cache peer ID for non-app users
        peerUserIdRef.current = unresolvedUserId;
        const unresolvedInstallState = String(
          user?.appInstallState || 'uninstalled',
        )
          .trim()
          .toLowerCase();
        // DB mein bhi uninstalled persist karo agar contact ka current state different hai
        const currentContactInstallState = normalizeInstallState(contact?.appInstallState);
        if (currentContactInstallState !== INSTALL_STATE_UNINSTALLED) {
          emitContactUpdate({
            ...contact,
            recordID: String(contact?.recordID || '').trim(),
            userId: unresolvedUserId || derivePeerUserId(contact),
            appInstallState: INSTALL_STATE_UNINSTALLED,
            isAppUser: 0,
            silent: true,
          });
        }
        if (unresolvedUserId) {
          const unresolvedIdentity = buildIdentityPayload({
            appUser: null,
            userId: unresolvedUserId,
            firebaseUid: unresolvedUserId,
            appInstallState: unresolvedInstallState,
            conversationId: cachedConversationId || null,
          });
          applyIdentityPayload(unresolvedIdentity);
          await saveCachedChatIdentity({
            userId: unresolvedUserId,
            firebaseUid: unresolvedUserId,
            displayName: contact?.displayName || contact?.savedName || 'Contact',
            appInstallState: normalizeInstallState(unresolvedInstallState),
            conversationId: cachedConversationId || null,
          });
        }
        perfLog('mapContact:end', {
          source: 'non-app-user',
          durationMs: Date.now() - mapStartedAt,
        });
      }
    } catch (error) {
      console.error('Failed to map contact to user:', error);
      // Preserve last confirmed hydrated identity when offline/network fails.
      const fallbackState = buildHydratedIdentityState();
      if (fallbackState?.appUser) {
        setAppUser(fallbackState.appUser);
        setIsAppUser(fallbackState.isAppUser);
        peerUserIdRef.current = derivePeerUserId(fallbackState.appUser) || peerUserIdRef.current;
      } else {
        setAppUser(null);
        setIsAppUser(fallbackState?.isAppUser ?? false);
      }
    } finally {
      setLoadingChat(false);
    }
    };
    const promise = runMap().finally(() => {
      if (mapContactPromiseRef.current === promise) {
        mapContactPromiseRef.current = null;
      }
    });
    mapContactPromiseRef.current = promise;
    return promise;
  }, [
    contact,
    contactRecordId,
    emitContactUpdate,
    loadCachedChatIdentity,
    perfLog,
    perfTraceId,
    resolveAppUserFromContact,
    routeInitialConversationId,
    saveCachedChatIdentity,
    setAppUser,
    setConversationId,
    setIsAppUser,
    setLoadingChat,
    emitInstalledContactRecovery,
    getContactLookupPhones,
    applyIdentityPayload,
    buildIdentityPayload,
    buildHydratedIdentityState,
    onCanonicalContactUpgrade,
  ]);

  // Returns peer ID, awaiting any in-flight contact mapping if not yet resolved.
  const resolvePeerUserIdForSync = useCallback(async () => {
    if (!peerUserIdRef.current && mapContactPromiseRef.current) {
      try {
        await mapContactPromiseRef.current;
      } catch {
        // Fallback below handles unresolved state safely.
      }
    }
    return peerUserIdRef.current || derivePeerUserId(appUser || contact);
  }, [appUser, contact]);

  const handleSendMessage = useCallback(async ({conversationId, text, consumed, pressedAt,
    messageId: capturedMessageId, ownerId, receiverId, failure}) => {
    if (failure) {
      showToast('Message could not be saved. Your text is still in the input.', 'error');
      return;
    }
    if (ownerId && ownerId !== currentUserId) return;
    if (!appUser) {
      if (consumed) showToast('Contact unavailable. Your message remains saved.', 'error');
      return;
    }
    if (receiverId && receiverId !== (appUser?.firebaseUid || appUser?.userId)) return;
    if (capturedMessageId && activeComposerSendsRef.current.has(capturedMessageId)) return;
    if (capturedMessageId && !isComposerSendPending(capturedMessageId, ownerId) &&
      !getMessageById(capturedMessageId)) return;
    perfLog('chat:send-press', {
      hasConversationId: Boolean(conversationId),
      hasAppUser: Boolean(appUser),
    });
    if (
      typeof text !== 'string' ||
      !conversationId ||
      !appUser
    ) {
      return;
    }

    if (!isUserInstalled(appUser)) {
      setAppUser(null);
      setIsAppUser(false);
      showToast('This user is no longer available on the app', 'error');
      return;
    }

    const messageValue = text.trim();
    if (!consumed || !messageValue) {
      return;
    }
    const now = Number(pressedAt) || Date.now();
    const messageId = capturedMessageId || `msg_${now}_${Math.random().toString(36).substr(2, 9)}`;
    activeComposerSendsRef.current.add(messageId);
    const activeReply = replyTargetRef?.current || null;
    const replyFields = activeReply?.messageId
      ? {
          replyToMessageId: String(activeReply.messageId),
          replyToText: String(activeReply.previewText || activeReply.text || '').slice(0, 500),
          replyToSenderId: String(activeReply.senderId || ''),
          replyToMessageType: String(activeReply.messageType || 'text'),
        }
      : {};
    if (activeReply?.messageId) {
      onClearReplyTarget?.();
    }

    const optimisticMessage = {
      id: `msg-${messageId}`,
      type: 'message',
      timestamp: now,
      data: {
        message_id: messageId,
        message_text: messageValue,
        sender_id: currentUserId || '',
        receiver_id: appUser.firebaseUid || appUser.userId,
        ...(replyFields.replyToMessageId
          ? {
              reply_to_message_id: replyFields.replyToMessageId,
              reply_to_text: replyFields.replyToText,
              reply_to_sender_id: replyFields.replyToSenderId,
              reply_to_message_type: replyFields.replyToMessageType,
            }
          : {}),
        delivery_status: 'sending',
        local_only: true,
        is_read: 0,
        timestamp: now,
      },
    };

    setUnifiedTimeline(prev => {
      return [optimisticMessage, ...(prev || []).filter(item => item.id !== optimisticMessage.id)];
    });

    try {
      await sendMessageToUser(appUser.firebaseUid || appUser.userId, {
        conversationId,
        messageId,
        contactRecordId: String(contact?.recordID || ''),
        messageText: messageValue,
        messageType: 'text',
        ...replyFields,
        expectedSenderId: ownerId || currentUserId,
        timestamp: now,
        onPersisted: async () => {
          const saved = getMessageById(messageId);
          if (saved) setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, saved));
          // First durable message: a draft contact now belongs in the Ledger list.
          persistDraftContactOnce();
          if (capturedMessageId) {
            try {
              await acknowledgeComposerSend(messageId, ownerId);
            } catch (error) {
              // The outbox is already durable; retain handoff for an idempotent replay.
              console.error('Composer acknowledgement failed:', error);
            }
          }
        },
        receiverPhoneCandidates: (() => {
          const phone = getContactPhone();
          const normalized = normalizePhoneNumber(phone);
          if (!normalized) {
            return [phone].filter(Boolean);
          }
          return [phone, normalized, `+91${normalized}`].filter(Boolean);
        })(),
      });
      const saved = getMessageById(messageId);
      if (saved) setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, saved));
    } catch (error) {
      console.error('Failed to send message:', error);
      setUnifiedTimeline(prev => (prev || []).map(item => item.id === optimisticMessage.id
        ? {...item, data: {...item.data, delivery_status: 'failed'}} : item));
      if (error?.code === 'RECEIVER_UNAVAILABLE') {
        const unavailableContact = {
          ...contact,
          recordID: String(contact?.recordID || '').trim(),
          userId: String(appUser?.firebaseUid || appUser?.userId || contact?.userId || '').trim(),
          isAppUser: 0,
          appInstallState: 'uninstalled',
          silent: true,
        };
        const unavailableIdentity = buildIdentityPayload({
          appUser: null,
          userId: unavailableContact.userId,
          firebaseUid: unavailableContact.userId,
          appInstallState: 'uninstalled',
          conversationId: String(conversationId || '').trim() || null,
        });
        applyIdentityPayload(unavailableIdentity);
        await saveCachedChatIdentity({
          userId: unavailableContact.userId,
          firebaseUid: unavailableContact.userId,
          displayName: contact?.displayName || contact?.savedName || 'Contact',
          appInstallState: 'uninstalled',
          conversationId: String(conversationId || '').trim() || null,
        });
        emitContactUpdate(unavailableContact);
        showToast('This user is no longer available on the app', 'error');
      } else if (error?.code === 'USER_BLOCKED') {
        showToast('Messaging is unavailable because this contact is blocked', 'error');
      } else {
        showToast('Failed to send message', 'error');
      }
      try {
        const saved = getMessageById(messageId);
        if (saved) setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, saved));
      } catch (readError) {
        console.error('Failed message remains recoverable in composer storage:', readError);
      }
    } finally {
      activeComposerSendsRef.current.delete(messageId);
    }
  }, [
    appUser,
    contact,
    currentUserId,
    emitContactUpdate,
    getContactPhone,
    normalizePhoneNumber,
    perfLog,
    persistDraftContactOnce,
    saveCachedChatIdentity,
    setAppUser,
    setIsAppUser,
    setUnifiedTimeline,
    showToast,
    applyIdentityPayload,
    buildIdentityPayload,
    replyTargetRef,
    onClearReplyTarget,
  ]);

  composerCallbacksRef.current = {handleSendMessage, showToast};
  const recoverablePeerId = appUser && isUserInstalled(appUser)
    ? appUser.firebaseUid || appUser.userId : '';
  useEffect(() => {
    if (!currentUserId || !activeConversationId || !recoverablePeerId) return;
    let cancelled = false;
    getPendingComposerSends(currentUserId, activeConversationId).then(async records => {
      for (const record of records) {
        if (cancelled) break;
        await composerCallbacksRef.current.handleSendMessage(record);
      }
    }).catch(error => {
      console.error('Composer recovery failed:', error);
      if (!cancelled) composerCallbacksRef.current.showToast('Saved messages could not be recovered yet. Reopen this chat to retry.', 'error');
    });
    return () => { cancelled = true; };
  }, [currentUserId, activeConversationId, recoverablePeerId]);

  useEffect(() => {
    const auth = getAuth();
    setCurrentUserId(auth.currentUser?.uid || null);
    return onAuthStateChanged(auth, user => setCurrentUserId(user?.uid || null));
  }, [setCurrentUserId]);

  const handleSendMediaMessage = useCallback(async ({
    conversationId: targetConversationId,
    messageId: retryMessageId = '',
    messageType,
    mediaPath,
    text = '',
    mediaDurationMs = 0,
    mediaSizeBytes = 0,
    pressedAt = 0,
  }) => {
    if (!targetConversationId || !appUser || !mediaPath) {
      return;
    }
    if (!isUserInstalled(appUser)) {
      setAppUser(null);
      setIsAppUser(false);
      showToast('This user is no longer available on the app', 'error');
      return;
    }
      const now = Number(pressedAt) || Date.now();
      const messageId =
        String(retryMessageId || '').trim() ||
        `msg_${now}_${Math.random().toString(36).substr(2, 9)}`;
    const receiverId = appUser.firebaseUid || appUser.userId;
    const fallbackLabel = messageType === 'voice' ? 'Voice message' : 'Photo';
    const messageText = String(text || '').trim() || fallbackLabel;
    const mediaMimeType = guessMimeTypeFromPath(
      mediaPath,
      messageType === 'voice' ? 'audio/ogg' : 'image/jpeg',
    );

    const activeReply = replyTargetRef?.current || null;
    const replyFields = activeReply?.messageId
      ? {
          replyToMessageId: String(activeReply.messageId),
          replyToText: String(activeReply.previewText || activeReply.text || '').slice(0, 500),
          replyToSenderId: String(activeReply.senderId || ''),
          replyToMessageType: String(activeReply.messageType || 'text'),
        }
      : {};
    if (activeReply?.messageId) {
      onClearReplyTarget?.();
    }

    const optimisticMessage = {
      id: `msg-${messageId}`,
      type: 'message',
      timestamp: now,
      data: {
        message_id: messageId,
        message_text: messageText,
        message_type: messageType,
        image_uri: mediaPath,
        media_duration_ms: Number(mediaDurationMs) || 0,
        media_size_bytes: Number(mediaSizeBytes) || 0,
        sender_id: currentUserId || '',
        receiver_id: receiverId,
        ...(replyFields.replyToMessageId
          ? {
              reply_to_message_id: replyFields.replyToMessageId,
              reply_to_text: replyFields.replyToText,
              reply_to_sender_id: replyFields.replyToSenderId,
              reply_to_message_type: replyFields.replyToMessageType,
            }
          : {}),
        delivery_status: 'sending',
        local_only: true,
        is_read: 0,
        timestamp: now,
      },
    };
    setUnifiedTimeline(prev => [
      optimisticMessage,
      ...(prev || []).filter(item => item.id !== optimisticMessage.id),
    ]);

    try {
      await sendMessageToUser(receiverId, {
        conversationId: targetConversationId,
        messageId,
        contactRecordId: String(contact?.recordID || ''),
        messageText,
        messageType,
        imageUri: mediaPath,
        mediaId: messageId,
        mediaMimeType,
        mediaDurationMs: Number(mediaDurationMs) || 0,
        mediaSizeBytes: Number(mediaSizeBytes) || 0,
        ...replyFields,
        expectedSenderId: currentUserId,
        timestamp: now,
        onPersisted: async () => {
          const saved = getMessageById(messageId);
          if (saved) setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, saved));
          persistDraftContactOnce();
        },
      });
      const saved = getMessageById(messageId);
      if (saved) setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, saved));
    } catch (error) {
      console.error('Failed to send media message:', error);
      setUnifiedTimeline(prev =>
        (prev || []).map(item =>
          item.id === optimisticMessage.id
            ? {...item, data: {...item.data, delivery_status: 'failed'}}
            : item,
        ),
      );
      if (error?.code === 'USER_BLOCKED') {
        showToast?.('Messaging is unavailable because this contact is blocked', 'error');
      } else if (error?.code === 'RECEIVER_UNAVAILABLE') {
        setIsAppUser(false);
        setAppUser(null);
        showToast?.('This user is no longer available on Savingo.', 'error');
      } else {
        showToast?.(error?.message || 'Failed to send media. Tap to retry.', 'error');
      }
    }
  }, [appUser, contact, currentUserId, onClearReplyTarget, persistDraftContactOnce, replyTargetRef, setAppUser, setIsAppUser, setUnifiedTimeline, showToast]);

  const handleSendParchiiMessage = useCallback(async ({
    conversationId: targetConversationId,
    messageId: retryMessageId = '',
    summaryText,
    parchiiJson,
    pressedAt = 0,
  }) => {
    if (!targetConversationId || !appUser || !parchiiJson) {
      return null;
    }
    if (!isUserInstalled(appUser)) {
      setAppUser(null);
      setIsAppUser(false);
      showToast('This user is no longer available on the app', 'error');
      return null;
    }
      const now = Number(pressedAt) || Date.now();
      const messageId =
        String(retryMessageId || '').trim() ||
        `msg_${now}_${Math.random().toString(36).substr(2, 9)}`;
    const receiverId = appUser.firebaseUid || appUser.userId;
    const messageText = String(summaryText || 'Slip').trim() || 'Slip';

    const optimisticMessage = {
      id: `msg-${messageId}`,
      type: 'message',
      timestamp: now,
      data: {
        message_id: messageId,
        message_text: messageText,
        message_type: 'parchii',
        transaction_request_data: parchiiJson,
        sender_id: currentUserId || '',
        receiver_id: receiverId,
        delivery_status: 'sending',
        local_only: true,
        is_read: 0,
        timestamp: now,
      },
    };
    setUnifiedTimeline(prev => [
      optimisticMessage,
      ...(prev || []).filter(item => item.id !== optimisticMessage.id),
    ]);

    try {
      await sendMessageToUser(receiverId, {
        conversationId: targetConversationId,
        messageId,
        contactRecordId: String(contact?.recordID || ''),
        messageText,
        messageType: 'parchii',
        transactionRequestData: parchiiJson,
        expectedSenderId: currentUserId,
        timestamp: now,
        onPersisted: async () => {
          const saved = getMessageById(messageId);
          if (saved) setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, saved));
          persistDraftContactOnce();
        },
      });
      const saved = getMessageById(messageId);
      if (saved) setUnifiedTimeline(prev => upsertChatTimelineMessage(prev, saved));
      return messageId;
    } catch (error) {
      console.error('Failed to send parchii message:', error);
      setUnifiedTimeline(prev =>
        (prev || []).map(item =>
          item.id === optimisticMessage.id
            ? {...item, data: {...item.data, delivery_status: 'failed'}}
            : item,
        ),
      );
      if (error?.code === 'USER_BLOCKED') {
        showToast?.('Sync and chat are unavailable because this contact is blocked', 'error');
      } else if (error?.code === 'RECEIVER_UNAVAILABLE') {
        setIsAppUser(false);
        setAppUser(null);
        showToast?.('This user is no longer available on Savingo.', 'error');
      } else {
        showToast?.(error?.message || 'Failed to send slip', 'error');
      }
      return null;
    }
  }, [appUser, contact, currentUserId, persistDraftContactOnce, setAppUser, setIsAppUser, setUnifiedTimeline, showToast]);

  return {
    handleSendMessage,
    handleSendMediaMessage,
    handleSendParchiiMessage,
    loadCachedChatIdentity,
    mapContactToAppUser,
    resolvePeerUserIdForSync,
    saveCachedChatIdentity,
  };
};

export default useLedgerChatController;
