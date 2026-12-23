import {
  DeviceEventEmitter,
  NativeModules,
  PermissionsAndroid,
  Platform,
} from 'react-native';
import {
  CHAT_VOICE_DIR,
  ensureMediaDir,
  mediaFileExists,
  saveLocalVoice,
  toAbsoluteMediaPath,
} from './mediaStorageService';

const {VoiceNoteModule} = NativeModules;

let currentState = {
  path: '',
  positionMs: 0,
  durationMs: 0,
  isPlaying: false,
};

const listeners = new Set();
const completeListeners = new Set();

const notifyListeners = () => {
  listeners.forEach(listener => {
    try {
      listener({...currentState});
    } catch {
      // Ignore subscriber errors
    }
  });
};

const notifyCompleteListeners = completedPath => {
  if (!completedPath) {
    return;
  }
  completeListeners.forEach(listener => {
    try {
      listener(completedPath);
    } catch {
      // Ignore subscriber errors
    }
  });
};

DeviceEventEmitter.addListener('VoiceNotePlaybackProgress', event => {
  if (!event) {
    return;
  }
  const path = String(event.path || '');
  if (event.completed) {
    currentState = {
      path: '',
      positionMs: 0,
      durationMs: Number(event.durationMs) || 0,
      isPlaying: false,
    };
    notifyListeners();
    notifyCompleteListeners(path);
    return;
  }
  currentState = {
    path,
    positionMs: Number(event.positionMs) || 0,
    durationMs: Number(event.durationMs) || 0,
    isPlaying: Boolean(event.isPlaying),
  };
  notifyListeners();
});

export const subscribeVoicePlayback = listener => {
  listeners.add(listener);
  listener({...currentState});
  return () => {
    listeners.delete(listener);
  };
};

export const subscribeVoicePlaybackComplete = listener => {
  completeListeners.add(listener);
  return () => {
    completeListeners.delete(listener);
  };
};

export const ensureRecordAudioPermission = async () => {
  if (Platform.OS !== 'android') {
    return true;
  }
  const granted = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    {
      title: 'Microphone Permission',
      message: 'Savingo needs microphone access to record voice notes.',
      buttonPositive: 'Allow',
      buttonNegative: 'Cancel',
    },
  );
  return granted === PermissionsAndroid.RESULTS.GRANTED;
};

export const startVoiceRecording = async () => {
  if (!VoiceNoteModule?.startRecording) {
    throw new Error('VoiceNoteModule unavailable — rebuild native APK');
  }
  const hasPermission = await ensureRecordAudioPermission();
  if (!hasPermission) {
    throw new Error('Microphone permission denied');
  }
  const voiceDir = await ensureMediaDir(CHAT_VOICE_DIR);
  const tempPath = `${voiceDir}/rec_${Date.now()}.ogg`;
  return VoiceNoteModule.startRecording(tempPath);
};

export const stopVoiceRecording = async (discard = false) => {
  if (!VoiceNoteModule?.stopRecording) {
    return null;
  }
  const res = await VoiceNoteModule.stopRecording(Boolean(discard));
  if (!res || discard || !res.path) {
    return null;
  }
  const relativePath = await saveLocalVoice(res.path, `${Date.now()}`);
  return {
    mediaPath: relativePath,
    durationMs: Number(res.durationMs) || 0,
    sizeBytes: Number(res.sizeBytes) || 0,
    mimeType: String(res.mimeType || 'audio/ogg'),
  };
};

export const toggleVoicePlayback = async storedPath => {
  if (!VoiceNoteModule?.startPlayback) {
    return {ok: false, reason: 'native_unavailable'};
  }
  const absPath = toAbsoluteMediaPath(storedPath);
  if (!absPath || !(await mediaFileExists(storedPath))) {
    return {ok: false, reason: 'missing_file'};
  }
  if (currentState.path === absPath) {
    if (currentState.isPlaying) {
      await VoiceNoteModule.pausePlayback();
    } else {
      await VoiceNoteModule.resumePlayback();
    }
    return {ok: true};
  }
  await VoiceNoteModule.startPlayback(absPath);
  return {ok: true};
};

export const stopVoicePlayback = async () => {
  if (!VoiceNoteModule?.stopPlayback) {
    return;
  }
  try {
    await VoiceNoteModule.stopPlayback();
  } catch {
    // Ignore stop errors
  }
  currentState = {path: '', positionMs: 0, durationMs: 0, isPlaying: false};
  notifyListeners();
};

export const formatVoiceDuration = durationMs => {
  const totalSec = Math.max(0, Math.round((Number(durationMs) || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};
