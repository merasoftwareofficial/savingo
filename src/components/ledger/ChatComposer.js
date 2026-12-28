import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  findNodeHandle,
  Platform,
  requireNativeComponent,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {AvoidSoftInputView} from 'react-native-avoid-softinput';
import {TouchableOpacity as GHTouchableOpacity} from 'react-native-gesture-handler';
import {launchCamera, launchImageLibrary} from 'react-native-image-picker';
import Reanimated from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/Ionicons';
import ioniconsGlyphs from 'react-native-vector-icons/glyphmaps/Ionicons.json';
import {fontSize, fontWeight, spacing} from '../../utils/theme';
import {useTheme} from '../../context/ThemeContext';
import {CHAT_IMAGES_DIR, saveLocalImage} from '../../services/mediaStorageService';
import {
  formatVoiceDuration,
  startVoiceRecording,
  stopVoiceRecording,
} from '../../services/voicePlayerManager';

const NativeChatSendButton = requireNativeComponent('ChatSendButton');
const NativeImeComposerContainer =
  Platform.OS === 'android'
    ? Reanimated.createAnimatedComponent(requireNativeComponent('ImeComposerContainer'))
    : AvoidSoftInputView;
const sendGlyph = String.fromCodePoint(ioniconsGlyphs.send);
const MAX_VOICE_DURATION_MS = 90000;

const ChatComposer = ({
  styles,
  chatInputRef,
  draftRef,
  sendAllowed,
  ownerId,
  receiverId,
  conversationId,
  onSendPress,
  onSendMedia,
  showToast,
  avoidOffset,
  onComposerLayout,
  onSoftInputProgress,
  onSoftInputHeightChange,
  onSoftInputShown,
  onSoftInputHidden,
  onWindowFocusGain,
  onInputTouchStart,
  onInputFocus,
  onInputBlur,
  replyTarget,
  onCancelReply,
}) => {
  const {colors} = useTheme();
  const [inputTag, setInputTag] = useState(null);
  const [attachMenuVisible, setAttachMenuVisible] = useState(false);
  const [hasText, setHasText] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingMs, setRecordingMs] = useState(0);
  const recordTimerRef = useRef(null);
  const recordingActiveRef = useRef(false);
  const recordingStartingRef = useRef(false);
  const isMountedRef = useRef(true);

  const bindInputRef = useCallback(input => {
    chatInputRef.current = input;
    if (input) {
      setInputTag(findNodeHandle(input));
    }
  }, [chatInputRef]);

  const clearRecordTimer = useCallback(() => {
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
  }, []);

  const handleStopAndSendVoice = useCallback(async (discard = false) => {
    if (!recordingActiveRef.current) {
      return;
    }
    recordingActiveRef.current = false;
    clearRecordTimer();
    setIsRecording(false);
    setRecordingMs(0);
    try {
      const result = await stopVoiceRecording(discard);
      if (!discard && result?.mediaPath && onSendMedia && conversationId) {
        await onSendMedia({
          conversationId,
          messageType: 'voice',
          mediaPath: result.mediaPath,
          mediaDurationMs: result.durationMs,
          mediaSizeBytes: result.sizeBytes,
        });
      }
    } catch (error) {
      console.error('Stop voice recording failed:', error);
      if (!discard) {
        showToast?.(error?.message || 'Could not save voice note', 'error');
      }
    }
  }, [clearRecordTimer, conversationId, onSendMedia, showToast]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearRecordTimer();
      if (recordingActiveRef.current) {
        recordingActiveRef.current = false;
        stopVoiceRecording(true).catch(() => {});
      }
    };
  }, [clearRecordTimer]);

  const handleStartVoice = useCallback(async () => {
    if (!sendAllowed || recordingActiveRef.current || recordingStartingRef.current) {
      return;
    }
    recordingStartingRef.current = true;
    setAttachMenuVisible(false);
    try {
      await startVoiceRecording();
      if (!isMountedRef.current) {
        stopVoiceRecording(true).catch(() => {});
        return;
      }
      recordingActiveRef.current = true;
      setIsRecording(true);
      setRecordingMs(0);
      const startedAt = Date.now();
      clearRecordTimer();
      recordTimerRef.current = setInterval(() => {
        const elapsed = Date.now() - startedAt;
        setRecordingMs(elapsed);
        if (elapsed >= MAX_VOICE_DURATION_MS) {
          handleStopAndSendVoice(false).catch(() => {});
        }
      }, 250);
    } catch (error) {
      recordingActiveRef.current = false;
      if (isMountedRef.current) {
        setIsRecording(false);
        showToast?.(error?.message || 'Unable to start voice recording', 'error');
      }
      console.error('Start voice recording failed:', error);
    } finally {
      recordingStartingRef.current = false;
    }
  }, [clearRecordTimer, handleStopAndSendVoice, sendAllowed, showToast]);

  const handlePickImage = useCallback(async source => {
    setAttachMenuVisible(false);
    if (!sendAllowed || !onSendMedia || !conversationId) {
      return;
    }
    try {
      const pickerOptions = {
        mediaType: 'photo',
        selectionLimit: 1,
        quality: 0.7,
        maxWidth: 1280,
        maxHeight: 1280,
        saveToPhotos: false,
      };
      const result =
        source === 'camera'
          ? await launchCamera(pickerOptions)
          : await launchImageLibrary(pickerOptions);
      if (result?.didCancel) {
        return;
      }
      if (result?.errorCode) {
        showToast?.(result?.errorMessage || 'Unable to access camera or photos', 'error');
        return;
      }
      const asset = result?.assets?.[0];
      const selectedUri = asset?.uri || asset?.originalPath || '';
      if (!selectedUri) {
        showToast?.('No photo selected', 'error');
        return;
      }
      const mediaPath = await saveLocalImage(selectedUri, {
        folder: CHAT_IMAGES_DIR,
        prefix: 'chat_img',
      });
      if (!mediaPath) {
        showToast?.('Unable to save photo', 'error');
        return;
      }
      const caption = String(draftRef.current || '').trim();
      if (caption) {
        draftRef.current = '';
        chatInputRef.current?.clear?.();
        setHasText(false);
      }
      await onSendMedia({
        conversationId,
        messageType: 'image',
        mediaPath,
        text: caption,
        mediaSizeBytes: Number(asset?.fileSize) || 0,
      });
    } catch (error) {
      showToast?.(error?.message || 'Failed to send photo', 'error');
      console.error('Chat image pick failed:', error);
    }
  }, [chatInputRef, conversationId, draftRef, onSendMedia, sendAllowed, showToast]);

  const ComposerContainer =
    Platform.OS === 'android' ? NativeImeComposerContainer : AvoidSoftInputView;
  const iosAvoidProps =
    Platform.OS === 'ios'
      ? {
          avoidOffset,
          easing: 'linear',
          showAnimationDelay: 0,
          hideAnimationDelay: 0,
          showAnimationDuration: 30,
          hideAnimationDuration: 30,
        }
      : {};

  return (
    <ComposerContainer
      style={[
        localStyles.wrapper,
        {
          backgroundColor: styles.chatInputContainer?.backgroundColor || colors.card,
          borderTopColor: styles.chatInputContainer?.borderTopColor || colors.border,
          paddingBottom: spacing.sm,
        },
      ]}
      onLayout={onComposerLayout}
      onSoftInputProgress={Platform.OS === 'android' ? onSoftInputProgress : undefined}
      onSoftInputHeightChange={onSoftInputHeightChange}
      onSoftInputShown={onSoftInputShown}
      onSoftInputHidden={onSoftInputHidden}
      onWindowFocusGain={Platform.OS === 'android' ? onWindowFocusGain : undefined}
      enabled={Platform.OS === 'ios'}
      {...iosAvoidProps}>
      {replyTarget ? (
        <View
          style={[
            localStyles.replyBar,
            {
              backgroundColor: colors.surface,
              borderColor: colors.border,
            },
          ]}>
          <View style={[localStyles.replyAccent, {backgroundColor: colors.primary}]} />
          <View style={localStyles.replyBody}>
            <Text style={[localStyles.replySender, {color: colors.primary}]} numberOfLines={1}>
              {replyTarget.senderName || 'Reply'}
            </Text>
            <Text style={[localStyles.replyPreview, {color: colors.text.secondary}]} numberOfLines={1}>
              {replyTarget.previewText || ''}
            </Text>
          </View>
          <GHTouchableOpacity
            style={localStyles.replyCloseBtn}
            onPress={() => onCancelReply?.()}
            hitSlop={{top: 12, bottom: 12, left: 12, right: 12}}
            accessibilityRole="button"
            accessibilityLabel="Cancel reply">
            <Icon name="close" size={20} color={colors.text.secondary} />
          </GHTouchableOpacity>
        </View>
      ) : null}
      {attachMenuVisible && !isRecording && (
        <View style={[localStyles.attachMenu, {backgroundColor: colors.surface, borderColor: colors.border}]}>
          <TouchableOpacity
            style={localStyles.attachOption}
            activeOpacity={0.8}
            onPress={() => handlePickImage('camera')}>
            <View style={[localStyles.attachIconCircle, {backgroundColor: colors.surfaceMuted}]}>
              <Icon name="camera-outline" size={18} color={colors.text.primary} />
            </View>
            <Text style={[localStyles.attachLabel, {color: colors.text.primary}]}>Camera</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={localStyles.attachOption}
            activeOpacity={0.8}
            onPress={() => handlePickImage('gallery')}>
            <View style={[localStyles.attachIconCircle, {backgroundColor: colors.surfaceMuted}]}>
              <Icon name="images-outline" size={18} color={colors.success} />
            </View>
            <Text style={[localStyles.attachLabel, {color: colors.text.primary}]}>Gallery</Text>
          </TouchableOpacity>
        </View>
      )}
      {isRecording ? (
        <View style={localStyles.recordingRow}>
          <TouchableOpacity
            style={[localStyles.recordActionBtn, {backgroundColor: colors.surfaceMuted}]}
            onPress={() => handleStopAndSendVoice(true)}>
            <Icon name="trash-outline" size={20} color={colors.error} />
          </TouchableOpacity>
          <View style={localStyles.recordingStatus}>
            <View style={[localStyles.recordDot, {backgroundColor: colors.error}]} />
            <Text style={[localStyles.recordTimer, {color: colors.text.primary}]}>
              {formatVoiceDuration(recordingMs)}
            </Text>
            <Text style={[localStyles.recordHint, {color: colors.text.secondary}]}>
              Recording...
            </Text>
          </View>
          <TouchableOpacity
            style={[localStyles.recordSendBtn, {backgroundColor: colors.primary}]}
            onPress={() => handleStopAndSendVoice(false)}>
            <Icon name="send" size={18} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      ) : (
        <View style={localStyles.row}>
          <TouchableOpacity
            style={localStyles.attachButton}
            disabled={!sendAllowed}
            onPress={() => setAttachMenuVisible(prev => !prev)}
            hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
            <Icon
              name={attachMenuVisible ? 'close' : 'camera-outline'}
              size={22}
              color={sendAllowed ? colors.text.secondary : colors.text.light}
            />
          </TouchableOpacity>
          <TextInput
            ref={bindInputRef}
            style={styles.chatInput}
            placeholder="Type a message..."
            defaultValue=""
            onChangeText={text => {
              draftRef.current = text;
              const nextHasText = Boolean(String(text || '').trim());
              if (nextHasText !== hasText) {
                setHasText(nextHasText);
              }
            }}
            multiline
            blurOnSubmit={false}
            placeholderTextColor={colors.text.secondary}
            editable={true}
            onTouchStart={onInputTouchStart}
            onFocus={() => {
              if (attachMenuVisible) {
                setAttachMenuVisible(false);
              }
              onInputFocus?.();
            }}
            onBlur={onInputBlur}
          />
          <View style={localStyles.actionSlot}>
            <View
              pointerEvents={hasText ? 'auto' : 'none'}
              style={[localStyles.actionSlotLayer, !hasText && localStyles.actionSlotHidden]}>
              <NativeChatSendButton
                style={styles.sendButton}
                inputTag={inputTag || 0}
                sendAllowed={sendAllowed}
                ownerId={ownerId || ''}
                receiverId={receiverId || ''}
                conversationId={conversationId || ''}
                glyph={sendGlyph}
                activeColor={colors.primary}
                inactiveColor={colors.text.light}
                onDraftSend={event => {
                  setHasText(false);
                  onSendPress(event.nativeEvent);
                }}
              />
            </View>
            {!hasText ? (
              <TouchableOpacity
                style={[
                  localStyles.micButton,
                  {backgroundColor: sendAllowed ? colors.primary : colors.surfaceMuted},
                ]}
                disabled={!sendAllowed}
                onPress={handleStartVoice}>
                <Icon
                  name="mic"
                  size={20}
                  color={sendAllowed ? '#FFFFFF' : colors.text.light}
                />
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      )}
    </ComposerContainer>
  );
};

const localStyles = StyleSheet.create({
  wrapper: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
  },
  attachButton: {
    width: 36,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  micButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionSlot: {
    width: 40,
    height: 40,
    position: 'relative',
  },
  actionSlotLayer: {
    ...StyleSheet.absoluteFillObject,
  },
  actionSlotHidden: {
    opacity: 0,
  },
  recordingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 40,
    gap: spacing.sm,
  },
  recordActionBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recordingStatus: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.sm,
  },
  recordDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  recordTimer: {
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
  },
  recordHint: {
    fontSize: fontSize.xs,
  },
  recordSendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachMenu: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    marginBottom: spacing.xs,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  attachOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  attachIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachLabel: {
    fontSize: fontSize.sm,
    fontWeight: fontWeight.medium,
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 6,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.xs,
    gap: spacing.sm,
  },
  replyAccent: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: 2,
  },
  replyBody: {
    flex: 1,
    minWidth: 0,
  },
  replySender: {
    fontSize: fontSize.xs,
    fontWeight: fontWeight.semibold,
  },
  replyPreview: {
    fontSize: fontSize.xs,
    marginTop: 1,
  },
  replyCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default ChatComposer;
