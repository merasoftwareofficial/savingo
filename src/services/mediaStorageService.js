import RNFS from 'react-native-fs';
import {getAuthToken} from '../utils/tokenManager';
import {subscribeToBackupRestored} from './backupRestoreEvents';

const API_URL = 'https://account-android-app-backend.vercel.app/api';

export const CHAT_IMAGES_DIR = 'chat_media/images';
export const CHAT_VOICE_DIR = 'chat_media/voice';
export const RECEIPTS_DIR = 'receipts';

const FILE_SCHEME = 'file://';
const MEDIA_AVAILABILITY_CACHE_MAX_ENTRIES = 500;
const MEDIA_AVAILABILITY_CACHE = new Map();

export const stripFileScheme = uri => {
  const raw = String(uri || '').trim();
  if (!raw) {
    return '';
  }
  return raw.startsWith(FILE_SCHEME) ? raw.slice(FILE_SCHEME.length) : raw;
};

const getFileExtension = (pathOrUri, fallback = 'jpg') => {
  const clean = stripFileScheme(pathOrUri).split('?')[0];
  const lastDot = clean.lastIndexOf('.');
  if (lastDot === -1 || lastDot === clean.length - 1) {
    return fallback;
  }
  const ext = clean.slice(lastDot + 1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : fallback;
};

const normalizeRelativePath = value =>
  String(value || '')
    .trim()
    .replace(/^\/+/, '');

export const ensureMediaDir = async (relativeDir = CHAT_IMAGES_DIR) => {
  const cleanDir = normalizeRelativePath(relativeDir);
  const fullDir = cleanDir
    ? `${RNFS.DocumentDirectoryPath}/${cleanDir}`
    : RNFS.DocumentDirectoryPath;
  const exists = await RNFS.exists(fullDir);
  if (!exists) {
    await RNFS.mkdir(fullDir);
  }
  return fullDir;
};

export const toAbsoluteMediaPath = storedPath => {
  const raw = String(storedPath || '').trim();
  if (!raw) {
    return '';
  }
  const clean = stripFileScheme(raw);
  if (clean.startsWith('/')) {
    return clean;
  }
  return `${RNFS.DocumentDirectoryPath}/${normalizeRelativePath(clean)}`;
};

export const toMediaFileUri = storedPath => {
  const absPath = toAbsoluteMediaPath(storedPath);
  if (!absPath) {
    return null;
  }
  return `${FILE_SCHEME}${absPath}`;
};

export const getCachedMediaAvailability = storedPath => {
  const absPath = toAbsoluteMediaPath(storedPath);
  if (!absPath) {
    return false;
  }
  if (!MEDIA_AVAILABILITY_CACHE.has(absPath)) {
    return null;
  }
  const value = Boolean(MEDIA_AVAILABILITY_CACHE.get(absPath));
  MEDIA_AVAILABILITY_CACHE.delete(absPath);
  MEDIA_AVAILABILITY_CACHE.set(absPath, value);
  return value;
};

export const markMediaAvailability = (storedPath, exists) => {
  const absPath = toAbsoluteMediaPath(storedPath);
  if (!absPath) {
    return;
  }
  if (MEDIA_AVAILABILITY_CACHE.has(absPath)) {
    MEDIA_AVAILABILITY_CACHE.delete(absPath);
  }
  MEDIA_AVAILABILITY_CACHE.set(absPath, Boolean(exists));
  while (MEDIA_AVAILABILITY_CACHE.size > MEDIA_AVAILABILITY_CACHE_MAX_ENTRIES) {
    const oldestKey = MEDIA_AVAILABILITY_CACHE.keys().next().value;
    if (!oldestKey) {
      break;
    }
    MEDIA_AVAILABILITY_CACHE.delete(oldestKey);
  }
};

export const clearMediaAvailabilityCache = () => {
  MEDIA_AVAILABILITY_CACHE.clear();
};

subscribeToBackupRestored(() => {
  clearMediaAvailabilityCache();
});

export const mediaFileExists = async storedPath => {
  const absPath = toAbsoluteMediaPath(storedPath);
  if (!absPath) {
    return false;
  }
  try {
    const exists = await RNFS.exists(absPath);
    markMediaAvailability(absPath, exists);
    return exists;
  } catch {
    markMediaAvailability(absPath, false);
    return false;
  }
};

export const saveLocalImage = async (
  sourceUri,
  {folder = CHAT_IMAGES_DIR, prefix = 'img'} = {},
) => {
  const sourcePath = stripFileScheme(sourceUri);
  if (!sourcePath) {
    return '';
  }
  const extension = getFileExtension(sourcePath, 'jpg');
  const cleanFolder = normalizeRelativePath(folder) || CHAT_IMAGES_DIR;
  const targetDir = await ensureMediaDir(cleanFolder);
  const uniqueSuffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const fileName = `${prefix}_${uniqueSuffix}.${extension}`;
  const destination = `${targetDir}/${fileName}`;
  await RNFS.copyFile(sourcePath, destination);
  const copiedStat = await RNFS.stat(destination).catch(() => null);
  if (!Number(copiedStat?.size)) {
    await RNFS.unlink(destination).catch(() => {});
    throw new Error('Selected photo could not be read');
  }
  markMediaAvailability(destination, true);
  return `${cleanFolder}/${fileName}`;
};

export const saveLocalVoice = async (sourceUri, messageId = '') => {
  const sourcePath = stripFileScheme(sourceUri);
  if (!sourcePath) {
    return '';
  }
  const extension = getFileExtension(sourcePath, 'ogg');
  const targetDir = await ensureMediaDir(CHAT_VOICE_DIR);
  const safeId =
    String(messageId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '_') || `${Date.now()}`;
  const fileName = `voice_${safeId}.${extension}`;
  const destination = `${targetDir}/${fileName}`;
  if (sourcePath !== destination) {
    await RNFS.copyFile(sourcePath, destination);
    if (/(?:^|\/)rec_[^/]+\.(?:ogg|m4a)$/i.test(sourcePath)) {
      RNFS.unlink(sourcePath).catch(() => {});
    }
  }
  markMediaAvailability(destination, true);
  return `${CHAT_VOICE_DIR}/${fileName}`;
};

export const deleteLocalMedia = async storedPath => {
  const absPath = toAbsoluteMediaPath(storedPath);
  if (!absPath) {
    return false;
  }
  try {
    const exists = await RNFS.exists(absPath);
    if (exists) {
      await RNFS.unlink(absPath);
    }
    markMediaAvailability(absPath, false);
    return true;
  } catch {
    return false;
  }
};

export const guessMimeTypeFromPath = (storedPath, fallback = 'image/jpeg') => {
  const ext = getFileExtension(storedPath, '');
  if (ext === 'ogg') return 'audio/ogg';
  if (ext === 'm4a' || ext === 'mp4') return 'audio/mp4';
  if (ext === 'aac') return 'audio/aac';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  return fallback;
};

const mimeToExtension = (mimeType, fallback = 'jpg') => {
  const normalized = String(mimeType || '').toLowerCase();
  if (normalized.includes('ogg')) return 'ogg';
  if (normalized.includes('mp4') || normalized.includes('m4a')) return 'm4a';
  if (normalized.includes('aac')) return 'aac';
  if (normalized.includes('png')) return 'png';
  if (normalized.includes('webp')) return 'webp';
  return fallback;
};

const MAX_UPLOAD_MEDIA_BYTES = 1200 * 1024;

export const uploadMediaBlob = async ({
  mediaId,
  storedPath,
  receiverId,
  conversationId = '',
  mimeType = '',
}) => {
  const cleanMediaId = String(mediaId || '').trim();
  const absPath = toAbsoluteMediaPath(storedPath);
  if (!cleanMediaId || !absPath || !receiverId) {
    throw new Error('Missing media upload arguments');
  }
  const exists = await RNFS.exists(absPath);
  if (!exists) {
    throw new Error('Local media file missing');
  }
  const fileStat = await RNFS.stat(absPath).catch(() => null);
  const fileSize = Number(fileStat?.size) || 0;
  if (fileSize <= 0) {
    throw new Error('Local media file is empty');
  }
  if (fileSize > MAX_UPLOAD_MEDIA_BYTES) {
    const err = new Error('Photo size exceeds upload limit');
    err.status = 413;
    throw err;
  }
  const token = await getAuthToken();
  if (!token) {
    throw new Error('Auth token unavailable for media upload');
  }
  const base64Data = await RNFS.readFile(absPath, 'base64');
  const resolvedMime = mimeType || guessMimeTypeFromPath(storedPath);
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 30000) : null;
  let response;
  try {
    response = await fetch(`${API_URL}/media/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        mediaId: cleanMediaId,
        receiverId,
        conversationId,
        mimeType: resolvedMime,
        base64Data,
      }),
      ...(controller ? {signal: controller.signal} : {}),
    });
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.success !== true) {
    const err = new Error(body?.message || `Media upload failed (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return body;
};

const inFlightMediaDownloads = new Map();

export const ackMediaBlob = async mediaId => {
  const cleanMediaId = String(mediaId || '').trim();
  if (!cleanMediaId) {
    return false;
  }
  try {
    const token = await getAuthToken();
    if (!token) {
      return false;
    }
    const response = await fetch(
      `${API_URL}/media/${encodeURIComponent(cleanMediaId)}/ack`,
      {
        method: 'POST',
        headers: {Authorization: `Bearer ${token}`},
      },
    );
    return response.ok;
  } catch {
    return false;
  }
};

export const downloadAndSaveMediaBlob = async ({
  mediaId,
  mimeType = 'image/jpeg',
  folder = CHAT_IMAGES_DIR,
  prefix = 'media',
}) => {
  const cleanMediaId = String(mediaId || '').trim();
  if (!cleanMediaId) {
    return '';
  }
  if (inFlightMediaDownloads.has(cleanMediaId)) {
    return inFlightMediaDownloads.get(cleanMediaId);
  }
  const downloadPromise = (async () => {
    const token = await getAuthToken();
    if (!token) {
      throw new Error('Auth token unavailable for media download');
    }
    const cleanFolder = normalizeRelativePath(folder) || CHAT_IMAGES_DIR;
    const targetDir = await ensureMediaDir(cleanFolder);
    const ext = mimeToExtension(mimeType, cleanFolder.includes('voice') ? 'ogg' : 'jpg');
    const safeId = cleanMediaId.replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `${prefix}_${safeId}.${ext}`;
    const destination = `${targetDir}/${fileName}`;
    const tempDestination = `${destination}.tmp`;
    const relativePath = `${cleanFolder}/${fileName}`;

    let hasValidExisting = false;
    if (await RNFS.exists(destination)) {
      const existingStat = await RNFS.stat(destination).catch(() => null);
      if (Number(existingStat?.size) > 0) {
        hasValidExisting = true;
      } else {
        await RNFS.unlink(destination).catch(() => {});
      }
    }

    if (!hasValidExisting) {
      await RNFS.unlink(tempDestination).catch(() => {});
      const download = RNFS.downloadFile({
        fromUrl: `${API_URL}/media/${encodeURIComponent(cleanMediaId)}`,
        toFile: tempDestination,
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const res = await download.promise;
      const tempStat = await RNFS.stat(tempDestination).catch(() => null);
      if (res.statusCode !== 200 || !res.bytesWritten || Number(tempStat?.size) <= 0) {
        await RNFS.unlink(tempDestination).catch(() => {});
        throw new Error(`Media download failed (${res.statusCode})`);
      }
      await RNFS.unlink(destination).catch(() => {});
      await RNFS.moveFile(tempDestination, destination);
    }

    markMediaAvailability(destination, true);
    return relativePath;
  })().finally(() => {
    inFlightMediaDownloads.delete(cleanMediaId);
  });

  inFlightMediaDownloads.set(cleanMediaId, downloadPromise);
  return downloadPromise;
};
