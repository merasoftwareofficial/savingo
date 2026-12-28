import auth from '@react-native-firebase/auth';
import {cacheUserData, getCachedUser} from './chatDatabase';
import {getAuthToken as getSharedAuthToken} from '../utils/tokenManager';

// Backend API base URL
const API_URL = 'https://account-android-app-backend.vercel.app/api';

const normalizeUserResult = user => {
  if (!user) {
    return null;
  }
  const userId = user.userId || user.firebaseUid || user.user_id || user.id || user._id || '';
  const displayName = user.displayName || user.display_name || user.name || '';
  const phoneNumber = user.phoneNumber || user.phone_number || user.mobile || '';
  const photoURL = user.photoURL || user.photo_url || '';
  const appInstallState =
    String(user.appInstallState || user.app_install_state || 'installed').trim().toLowerCase() ||
    'installed';
  return {
    ...user,
    userId,
    displayName,
    phoneNumber,
    photoURL,
    appInstallState,
    canReceiveChat: appInstallState !== 'uninstalled',
  };
};

/**
 * Get Firebase auth token
 */
const getAuthToken = async () => {
  const currentUser = auth().currentUser;
  if (!currentUser) {
    throw new Error('User not authenticated');
  }
  const token = await getSharedAuthToken();
  if (!token) {
    throw new Error('Auth token unavailable');
  }
  return token;
};

/**
 * Generate searchable terms from user data
 */
const generateSearchTerms = (userData) => {
  const terms = [];

  // Username
  if (userData.username) {
    terms.push(userData.username.toLowerCase());
  }

  // Display name words
  if (userData.displayName) {
    const words = userData.displayName.toLowerCase().split(' ');
    terms.push(...words);
  }

  // Phone number (if visible)
  if (userData.phoneNumber) {
    terms.push(userData.phoneNumber);
    // Also add without country code for easier search
    const cleanPhone = userData.phoneNumber.replace(/^\+\d{1,3}/, ''); // Remove country code
    if (cleanPhone !== userData.phoneNumber) {
      terms.push(cleanPhone);
    }
  }

  // Remove duplicates
  return [...new Set(terms)];
};

const parseJsonResponseSafely = async response => {
  const raw = await response.text();
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return {message: raw};
  }
};

/**
 * Sync user profile to MongoDB (via backend API)
 * This creates/updates the user's profile in the cloud for search purposes
 */
export const syncUserProfileToCloud = async (userData) => {
  try {
    const userId = auth().currentUser?.uid;
    if (!userId) {
      throw new Error('User not authenticated');
    }

    const searchableTerms = generateSearchTerms(userData);
    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/sync-profile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        userId,
        username: userData.username?.toLowerCase() || '',
        displayName: userData.displayName || '',
        mobile: userData.phoneNumber || userData.mobile || '',
        email: userData.email || '',
        photoURL: userData.photoURL || '',
        searchableTerms,
        fcmToken: userData.fcmToken || '',
        privacy: userData.privacy || {
          phoneNumberVisible: true,
          lastSeenVisible: true,
          profilePhotoVisible: true,
        },
      }),
    });

    const data = await parseJsonResponseSafely(response);
    if (!response.ok) {
      throw new Error(data?.message || 'Failed to sync profile');
    }

    return data;
  } catch (error) {
    console.error('Error syncing profile to cloud:', error);
    throw error;
  }
};

/**
 * Search users globally (via backend API)
 * Searches MongoDB for users matching the query
 */
export const searchUsers = async (query, limit = 20) => {
  try {
    if (!query || query.trim().length === 0) {
      return [];
    }

    const searchTerm = query.toLowerCase().trim();
    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({query: searchTerm, limit}),
    });

    const data = await parseJsonResponseSafely(response);
    if (!response.ok) {
      throw new Error(data?.message || 'Failed to search users');
    }

    const normalizedUsers = (data.users || []).map(normalizeUserResult).filter(Boolean);

    // Cache search results locally
    if (normalizedUsers.length > 0) {
      for (const user of normalizedUsers) {
        await cacheUserData(user);
      }
    }

    return normalizedUsers;
  } catch (error) {
    console.error('Error searching users:', error);
    return [];
  }
};

/**
 * Batch search users by phone numbers (WhatsApp-style)
 * Returns hash map: { "9876543210": userData, ... }
 */
export const batchSearchUsers = async (phoneNumbers, options = {}) => {
  const throwOnError = options?.throwOnError === true;
  try {
    if (!phoneNumbers || phoneNumbers.length === 0) {
      return {};
    }

    const token = await getAuthToken();

    const url = `${API_URL}/auth/users-by-phones`;

    const payload = { phones: phoneNumbers };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('Batch search users failed:', {
        status: response.status,
        error: errorText,
      });
      if (throwOnError) {
        const err = new Error(`Batch search users failed (${response.status})`);
        err.status = response.status;
        throw err;
      }
      return {};
    }

    const data = await parseJsonResponseSafely(response);

    if (data.users && Array.isArray(data.users) && data.users.length > 0) {
      const firstUser = data.users[0];
      // Cache each user in SQLite so photoURL is available for ledger display
      for (const u of data.users) {
        const uid = u.userId || u.firebaseUid || u.id || '';
        if (uid) {
          cacheUserData({
            userId: uid,
            username: u.username || '',
            displayName: u.displayName || '',
            phoneNumber: u.phoneNumber || u.mobile || '',
            photoURL: u.photoURL || '',
            isOnline: false,
            lastOnline: Date.now(),
          });
        }
      }
    } else if (data.users && typeof data.users === 'object' && !Array.isArray(data.users)) {
      // API returns object hash map: { phone: userData, ... }
      const usersArray = Object.values(data.users);
      // Cache each user in SQLite so photoURL is available for ledger display
      for (const u of usersArray) {
        const uid = u.userId || u.firebaseUid || u.id || '';
        if (uid) {
          cacheUserData({
            userId: uid,
            username: u.username || '',
            displayName: u.displayName || '',
            phoneNumber: u.phoneNumber || u.mobile || '',
            photoURL: u.photoURL || '',
            isOnline: false,
            lastOnline: Date.now(),
          });
        }
      }
    }

    return data.users || {};
  } catch (error) {
    console.error('Batch search users error:', error);
    if (throwOnError) {
      throw error;
    }
    return {};
  }
};

/**
 * Search users by phone number
 */
export const searchUsersByPhone = async (phoneNumber) => {
  try {
    if (!phoneNumber) {
      return [];
    }

    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        query: phoneNumber,
        searchType: 'phone',
        limit: 5,
      }),
    });

    if (!response.ok) {
      return [];
    }

    const data = await parseJsonResponseSafely(response);
    return (data.users || []).map(normalizeUserResult).filter(Boolean);
  } catch (error) {
    console.error('Error searching by phone:', error);
    return [];
  }
};

/**
 * Get user profile by username (via backend API)
 */
export const getUserByUsername = async (username) => {
  try {
    if (!username) {
      return null;
    }

    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ query: username.toLowerCase() }),
    });

    if (!response.ok) {
      return null;
    }

    const data = await parseJsonResponseSafely(response);
    const users = data.users || [];

    // Find exact username match (case-insensitive)
    const user = users.find(u => u.username && u.username.toLowerCase() === username.toLowerCase());

    if (user) {
      const normalizedUser = normalizeUserResult(user);

      // Cache user data locally
      if (normalizedUser) {
        await cacheUserData(normalizedUser);
      }

      return normalizedUser;
    }

    return null;
  } catch (error) {
    console.error('Error getting user by username:', error);
    return null;
  }
};

/**
 * Get user profile by userId (via backend API)
 */
export const getUserById = async (userId, options = {}) => {
  const forceRefresh = options?.forceRefresh === true;
  const throwOnError = options?.throwOnError === true;
  try {
    if (!userId) {
      return null;
    }

    // Check local cache first unless forceRefresh is requested
    const cachedUser = forceRefresh ? null : getCachedUser(userId);
    if (cachedUser) {
      // Return cached data (check if fresh - less than 1 hour old)
      const oneHourAgo = Date.now() - 60 * 60 * 1000;
      if (cachedUser.cached_at > oneHourAgo) {
        return normalizeUserResult(cachedUser);
      }
    }

    // Fetch from backend
    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/${userId}/profile`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!response.ok) {
      if (response.status === 404) {
        return null;
      }
      if (throwOnError) {
        const err = new Error(`Failed to fetch user by ID (${response.status})`);
        err.status = response.status;
        throw err;
      }
      return cachedUser || null; // Return stale cache if available
    }

    const data = await parseJsonResponseSafely(response);
    const user = normalizeUserResult(data.user);

    // Cache user data locally
    if (user) {
      await cacheUserData(user);
    }

    return user;
  } catch (error) {
    console.error('Error getting user by ID:', error);
    if (throwOnError) {
      throw error;
    }
    // Return cached data if available
    const cachedUser = forceRefresh ? null : getCachedUser(userId);
    return cachedUser || null;
  }
};

/**
 * Update FCM token for current user
 */
export const updateFCMToken = async (fcmToken) => {
  try {
    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/update-fcm-token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({fcmToken}),
    });

    if (!response.ok) {
      throw new Error('Failed to update FCM token');
    }

    return await parseJsonResponseSafely(response);
  } catch (error) {
    console.error('Error updating FCM token:', error);
    throw error;
  }
};

/**
 * Update user profile (bio, privacy settings, etc.)
 */
export const updateUserProfile = async (updates) => {
  try {
    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/update-profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(updates),
    });

    const data = await parseJsonResponseSafely(response);
    if (!response.ok) {
      throw new Error(data?.message || 'Failed to update profile');
    }

    return data;
  } catch (error) {
    console.error('Error updating profile:', error);
    throw error;
  }
};

/**
 * Check if username is available
 */
export const checkUsernameAvailability = async (username) => {
  try {
    const token = await getAuthToken();

    const response = await fetch(`${API_URL}/users/check-username`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({username: username.toLowerCase()}),
    });

    const data = await parseJsonResponseSafely(response);
    return data.available || false;
  } catch (error) {
    console.error('Error checking username:', error);
    return false;
  }
};

export default {
  syncUserProfileToCloud,
  searchUsers,
  searchUsersByPhone,
  batchSearchUsers,
  getUserByUsername,
  getUserById,
  updateFCMToken,
  updateUserProfile,
  checkUsernameAvailability,
  generateSearchTerms,
};
