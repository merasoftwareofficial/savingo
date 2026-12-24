import {Linking, NativeModules, Platform} from 'react-native';
import Clipboard from '@react-native-clipboard/clipboard';

export const SUPPORT_EMAIL = 'savingo.official@gmail.com';

export const openSupportEmail = async ({
  subject = '',
  body = '',
  onFallback,
} = {}) => {
  const versionName = NativeModules?.VersionInfo?.versionName || '';
  const resolvedSubject =
    String(subject || '').trim() ||
    (versionName ? `Savingo Support (v${versionName})` : 'Savingo Support');
  const resolvedBody =
    String(body || '').trim() ||
    `\n\n---\nApp Version: ${versionName || 'unknown'}\nDevice: ${Platform.OS} ${Platform.Version}`;

  const mailtoUrl = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(
    resolvedSubject,
  )}&body=${encodeURIComponent(resolvedBody)}`;

  try {
    await Linking.openURL(mailtoUrl);
    return true;
  } catch {
    try {
      Clipboard.setString(SUPPORT_EMAIL);
    } catch {
      // Ignore clipboard failure; still surface email address in fallback.
    }
    onFallback?.(SUPPORT_EMAIL);
    return false;
  }
};
