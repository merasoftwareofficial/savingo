import auth from '@react-native-firebase/auth';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {writeCachedSessionUser} from '../services/sessionService';
import {clearStartupStateForLogout} from '../services/startupCoordinator';
import {clearAllContactDetailCaches} from '../services/ledgerDetailCache';
import {chatStore} from '../context/ChatStore';

const API_BASE_URL = 'https://account-android-app-backend.vercel.app/api';
const AUTH_TOKEN_CACHE_TTL_MS = 30000;
let cachedAuthToken = {uid: '', token: '', sub: '', fetchedAt: 0};
let authTokenInFlight = null;
let authTokenRefreshInFlight = null;

// Get current Firebase token
export const getFirebaseToken = async () => {
  try {
    const token = await AsyncStorage.getItem('firebaseToken');
    return token;
  } catch (error) {
    console.error('Error getting token:', error);
    return null;
  }
};

// Save Firebase token
export const saveFirebaseToken = async (token) => {
  try {
    await AsyncStorage.setItem('firebaseToken', token);
    return true;
  } catch (error) {
    console.error('Error saving token:', error);
    return false;
  }
};

// Token for API requests. The live Firebase session is the source of truth:
// getIdToken() returns a cached token and renews it before it expires. The
// stored copy is only a fallback while the session is not available.
export const getAuthToken = async ({forceRefresh = false} = {}) => {
  const currentUser = auth().currentUser;
  if (currentUser) {
    const uid = String(currentUser.uid || '').trim();
    if (
      !forceRefresh &&
      uid &&
      cachedAuthToken.token &&
      cachedAuthToken.uid === uid &&
      Date.now() - cachedAuthToken.fetchedAt < AUTH_TOKEN_CACHE_TTL_MS
    ) {
      return cachedAuthToken.token;
    }
    if (forceRefresh && uid && authTokenRefreshInFlight && authTokenRefreshInFlight.uid === uid) {
      return authTokenRefreshInFlight.promise;
    }
    if (!forceRefresh && uid && authTokenInFlight && authTokenInFlight.uid === uid) {
      return authTokenInFlight.promise;
    }
    const fetchPromise = (async () => {
      try {
        const token = await currentUser.getIdToken(forceRefresh);
        if (token) {
          cachedAuthToken = {uid, token, sub: uid, fetchedAt: Date.now()};
          if (token !== (await getFirebaseToken())) {
            await saveFirebaseToken(token);
          }
        }
        return token;
      } catch (error) {
        console.warn('Firebase token unavailable:', error?.message || error);
        return forceRefresh ? null : getFirebaseToken();
      }
    })().finally(() => {
      if (authTokenInFlight?.promise === fetchPromise) {
        authTokenInFlight = null;
      }
      if (authTokenRefreshInFlight?.promise === fetchPromise) {
        authTokenRefreshInFlight = null;
      }
    });
    if (forceRefresh && uid) {
      authTokenRefreshInFlight = {uid, promise: fetchPromise};
    } else if (!forceRefresh && uid) {
      authTokenInFlight = {uid, promise: fetchPromise};
    }
    return fetchPromise;
  }
  return forceRefresh ? null : getFirebaseToken();
};

// Force a new token after the backend rejected the current one.
// Returns null when no new token can be obtained; callers must not treat that
// as a logout, only the user's Logout or a signed-out Firebase session is one.
export const refreshToken = () => getAuthToken({forceRefresh: true});

/**
 * Return a 30s-cached Firebase token whose `claims.sub` matches `expectedOwner`.
 * Shares the same `cachedAuthToken` / `authTokenInFlight` SSOT as `getAuthToken`.
 */
export const getVerifiedAuthToken = async (expectedOwner = null) => {
  const currentUser = auth().currentUser;
  if (!currentUser) {
    throw new Error('User not authenticated');
  }
  const owner = String(expectedOwner || currentUser.uid || '').trim();
  if (!owner || currentUser.uid !== owner) {
    throw new Error('Session changed');
  }
  if (
    cachedAuthToken.token &&
    cachedAuthToken.uid === owner &&
    cachedAuthToken.sub === owner &&
    Date.now() - cachedAuthToken.fetchedAt < AUTH_TOKEN_CACHE_TTL_MS
  ) {
    return cachedAuthToken.token;
  }
  if (authTokenInFlight && authTokenInFlight.uid === owner) {
    const token = await authTokenInFlight.promise;
    if (cachedAuthToken.sub === owner && token) {
      return token;
    }
  }
  const promise = (async () => {
    const result = await currentUser.getIdTokenResult();
    if (result.claims?.sub !== owner) {
      throw new Error('Session changed');
    }
    cachedAuthToken = {
      uid: owner,
      token: result.token,
      sub: String(result.claims?.sub || ''),
      fetchedAt: Date.now(),
    };
    return result.token;
  })().finally(() => {
    if (authTokenInFlight?.promise === promise) {
      authTokenInFlight = null;
    }
  });
  authTokenInFlight = {uid: owner, promise};
  return promise;
};

// Check if user is authenticated
export const checkAuthStatus = async () => {
  try {
    const firebaseToken = await AsyncStorage.getItem('firebaseToken');
    const currentUser = auth().currentUser;

    if (firebaseToken && currentUser) {
      // Try to refresh token
      const newToken = await currentUser.getIdToken(true);
      await saveFirebaseToken(newToken);
      const response = await fetch(`${API_BASE_URL}/users/bootstrap`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${newToken}`,
        },
      });
      if (!response.ok) {
        throw new Error(`Bootstrap request failed with status ${response.status}`);
      }
      const payload = await response.json();
      if (!payload?.success || !payload?.user) {
        throw new Error('Bootstrap payload missing canonical user');
      }
      const normalizedUser = await writeCachedSessionUser(payload.user);

      return {
        isAuthenticated: true,
        user: normalizedUser,
        token: newToken,
      };
    }

    return {
      isAuthenticated: false,
      user: null,
      token: null,
    };
  } catch (error) {
    console.error('Auth check error:', error);
    return {
      isAuthenticated: false,
      user: null,
      token: null,
    };
  }
};

// Clear all auth data (logout)
export const clearAuthData = async () => {
  try {
    cachedAuthToken = {uid: '', token: '', sub: '', fetchedAt: 0};
    authTokenInFlight = null;
    authTokenRefreshInFlight = null;
    clearAllContactDetailCaches();
    chatStore.reset();
    const firebaseUid = await AsyncStorage.getItem('firebaseUid');
    await AsyncStorage.removeItem('user');
    await AsyncStorage.removeItem('firebaseToken');
    await AsyncStorage.removeItem('firebaseUid');
    await clearStartupStateForLogout({firebaseUid});
    console.log('Auth data cleared');
    return true;
  } catch (error) {
    console.error('Error clearing auth data:', error);
    return false;
  }
};

// Auto-refresh token every 50 minutes (before 1 hour expiry)
let refreshInterval = null;

export const startTokenRefresh = () => {
  // Clear any existing interval
  if (refreshInterval) {
    clearInterval(refreshInterval);
  }

  // Refresh every 50 minutes
  refreshInterval = setInterval(async () => {
    const currentUser = auth().currentUser;
    if (currentUser) {
      await refreshToken();
    }
  }, 50 * 60 * 1000); // 50 minutes

  console.log('Token auto-refresh started');
};

export const stopTokenRefresh = () => {
  if (refreshInterval) {
    clearInterval(refreshInterval);
    refreshInterval = null;
    console.log('Token auto-refresh stopped');
  }
};
