import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Image, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import Reanimated, {
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/Ionicons';
import TapEffect from '../ui/TapEffect';
import {getChatStatusIndicator} from '../../services/chatMessageStatus';
import {
  getCachedMediaAvailability,
  markMediaAvailability,
  mediaFileExists,
  toAbsoluteMediaPath,
  toMediaFileUri,
} from '../../services/mediaStorageService';
import {
  formatVoiceDuration,
  subscribeVoicePlayback,
  toggleVoicePlayback,
} from '../../services/voicePlayerManager';
import {fontSize, spacing} from '../../utils/theme';

// A just-sent optimistic bubble mounts within this window; older rows mount without the entry animation.
const FRESH_SEND_WINDOW_MS = 1500;

// Primitive message props let unchanged rows skip rendering after a timeline reload.
const LedgerMessageBubble = ({messageId, timestamp, text, messageType = 'text',
  imageUri = '', mediaDurationMs = 0, isPlayed = false, deliveryStatusValue,
  isSent, isSelected, isSelectionMode, showDate, timelineSpacing,
  styles, colors, enterSelectionMode, toggleMessageSelection, onRetry,
  onImagePress, onVoicePlayed, ownerId, receiverId, conversationId}) => {
  const [imageMissing, setImageMissing] = useState(
    () => messageType === 'image' && getCachedMediaAvailability(imageUri) === false,
  );
  const [voiceMissing, setVoiceMissing] = useState(
    () => messageType === 'voice' && getCachedMediaAvailability(imageUri) === false,
  );
  const [playbackState, setPlaybackState] = useState({
    path: '',
    positionMs: 0,
    durationMs: 0,
    isPlaying: false,
  });
  const resolvedImageUri = messageType === 'image' ? toMediaFileUri(imageUri) : null;
  const resolvedVoiceAbsPath = messageType === 'voice' ? toAbsoluteMediaPath(imageUri) : '';
  const showCaption =
    messageType === 'text' ||
    (messageType === 'image' && Boolean(String(text || '').trim()) && String(text || '').trim() !== 'Photo');

  useEffect(() => {
    if (messageType !== 'image' && messageType !== 'voice') {
      setImageMissing(false);
      setVoiceMissing(false);
      return undefined;
    }
    const cached = getCachedMediaAvailability(imageUri);
    const isMissing = cached === false;
    if (messageType === 'image') {
      setImageMissing(isMissing);
    } else {
      setVoiceMissing(isMissing);
    }
    if (cached !== null || !imageUri) {
      return undefined;
    }
    let cancelled = false;
    mediaFileExists(imageUri).then(exists => {
      if (cancelled) {
        return;
      }
      if (messageType === 'image') {
        setImageMissing(!exists);
      } else {
        setVoiceMissing(!exists);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [messageType, imageUri]);

  useEffect(() => {
    if (messageType !== 'voice' || !resolvedVoiceAbsPath) {
      setPlaybackState(prev =>
        prev.path || prev.isPlaying || prev.positionMs > 0
          ? {path: '', positionMs: 0, durationMs: 0, isPlaying: false}
          : prev,
      );
      return undefined;
    }
    return subscribeVoicePlayback(next => {
      if (next.path === resolvedVoiceAbsPath) {
        setPlaybackState(next);
      } else {
        setPlaybackState(prev =>
          prev.isPlaying || prev.positionMs > 0 || prev.path
            ? {path: '', positionMs: 0, durationMs: prev.durationMs, isPlaying: false}
            : prev,
        );
      }
    });
  }, [messageType, resolvedVoiceAbsPath]);
  const timeLabel = useMemo(() => new Date(timestamp).toLocaleTimeString('en-IN', {
    hour: '2-digit', minute: '2-digit',
  }), [timestamp]);
  const dateLabel = useMemo(() => showDate ? new Date(timestamp).toLocaleDateString('en-IN', {
    day: '2-digit', month: 'short', year: 'numeric',
  }) : '', [timestamp, showDate]);
    // Sent-bubble tone: 0 = sending/sent (gray), 1 = delivered (dark blue), 2 = read (dark green).
    const {status, tone: sentTone, icon: tickIconName, bubbleColor: tickBubbleColor} =
      getChatStatusIndicator(deliveryStatusValue, colors.text.light);

    const toneBackgrounds = [
      styles.chatBubbleSentPending.backgroundColor,
      styles.chatBubbleSentDelivered.backgroundColor,
      styles.chatBubbleSentRead.backgroundColor,
    ];
    const toneBorders = [
      styles.chatBubbleSentPending.borderColor,
      styles.chatBubbleSentDelivered.borderColor,
      styles.chatBubbleSentRead.borderColor,
    ];

    const isFreshSend = useRef(
      isSent && !status.failed && Date.now() - Number(timestamp || 0) < FRESH_SEND_WINDOW_MS,
    ).current;
    const toneProgress = useSharedValue(sentTone);
    const entry = useSharedValue(isFreshSend ? 0 : 1);
    const tickScale = useSharedValue(1);
    const previousTone = useRef(sentTone);

    useEffect(() => {
      if (isFreshSend) {
        entry.value = withTiming(1, {duration: 110});
      }
      // Entry runs once per mount only.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
      if (previousTone.current === sentTone) return;
      previousTone.current = sentTone;
      toneProgress.value = withTiming(sentTone, {duration: 300});
      tickScale.value = withSequence(
        withTiming(1.3, {duration: 120}),
        withSpring(1, {damping: 10, stiffness: 220}),
      );
    }, [sentTone, toneProgress, tickScale]);

    const applyTone = isSent && !isSelected;
    const animatedBubbleStyle = useAnimatedStyle(() => {
      const style = {
        opacity: entry.value,
        transform: [
          {translateY: (1 - entry.value) * 10},
          {scale: 0.97 + entry.value * 0.03},
        ],
      };
      if (applyTone) {
        style.backgroundColor = interpolateColor(toneProgress.value, [0, 1, 2], toneBackgrounds);
        style.borderColor = interpolateColor(toneProgress.value, [0, 1, 2], toneBorders);
      }
      return style;
    }, [
      applyTone,
      toneBackgrounds[0],
      toneBackgrounds[1],
      toneBackgrounds[2],
      toneBorders[0],
      toneBorders[1],
      toneBorders[2],
    ]);

    const animatedTickStyle = useAnimatedStyle(() => ({
      transform: [{scale: tickScale.value}],
    }));

    const wrapperSpacingStyle =
      timelineSpacing === 'grouped'
        ? styles.timelineItemGrouped
        : timelineSpacing === 'spaced'
          ? styles.timelineItemSpaced
          : null;

    return (
      <View style={wrapperSpacingStyle}>
        {showDate && (
          <View style={styles.datePill}>
            <Text style={styles.datePillText}>
              {dateLabel}
            </Text>
          </View>
        )}
        <TapEffect
          style={styles.chatRow}
          accessibilityLabel={isSent ? `${text}. ${status.label}` : text}
          onLongPress={() => enterSelectionMode(messageId)}
          onPress={() => {
            if (!isSelectionMode) {
              if (isSent && status.failed && onRetry) {
                onRetry({
                  messageId,
                  text,
                  messageType,
                  imageUri,
                  mediaDurationMs,
                  pressedAt: timestamp,
                  ownerId,
                  receiverId,
                  conversationId,
                  consumed: true,
                });
              }
              return;
            }
            toggleMessageSelection(messageId);
          }}
          delayLongPress={250}>
          <View
            style={[
              styles.messageSelectableRow,
              isSent ? styles.messageSelectableRowSent : styles.messageSelectableRowReceived,
            ]}>
            {isSelectionMode ? (
              <View
                style={[
                  styles.messageSelectionDot,
                  isSelected && styles.messageSelectionDotSelected,
                ]}>
                {isSelected ? (
                  <Icon name="checkmark" size={12} color={colors.white} />
                ) : null}
              </View>
            ) : null}
            <Reanimated.View
              style={[
                styles.chatBubble,
                isSent ? styles.chatBubbleSent : styles.chatBubbleReceived,
                isSelected && styles.chatBubbleSelected,
                animatedBubbleStyle,
              ]}>
              {messageType === 'image' ? (
                resolvedImageUri && !imageMissing ? (
                  <TouchableOpacity
                    activeOpacity={0.9}
                    style={localBubbleStyles.imageWrap}
                    onLongPress={() => enterSelectionMode(messageId)}
                    onPress={() => {
                      if (isSelectionMode) {
                        toggleMessageSelection(messageId);
                        return;
                      }
                      onImagePress?.(resolvedImageUri);
                    }}>
                    <Image
                      source={{uri: resolvedImageUri}}
                      style={localBubbleStyles.image}
                      resizeMode="cover"
                      onError={() => {
                        markMediaAvailability(imageUri, false);
                        setImageMissing(true);
                      }}
                    />
                  </TouchableOpacity>
                ) : (
                  <View
                    style={[
                      localBubbleStyles.imageMissingWrap,
                      {
                        backgroundColor: isSent
                          ? 'rgba(255,255,255,0.12)'
                          : colors.surfaceMuted || 'rgba(0,0,0,0.05)',
                      },
                    ]}>
                    <Icon
                      name="image-outline"
                      size={22}
                      color={isSent ? 'rgba(255,255,255,0.85)' : colors.text.secondary}
                    />
                    <Text
                      style={[
                        localBubbleStyles.missingText,
                        isSent && {color: 'rgba(255,255,255,0.85)'},
                      ]}>
                      Photo unavailable
                    </Text>
                  </View>
                )
              ) : null}
              {messageType === 'voice' ? (
                voiceMissing || !resolvedVoiceAbsPath ? (
                  <View style={localBubbleStyles.missingWrap}>
                    <Icon
                      name="mic-off-outline"
                      size={16}
                      color={isSent ? 'rgba(255,255,255,0.85)' : colors.text.secondary}
                    />
                    <Text
                      style={[
                        localBubbleStyles.missingText,
                        isSent && {color: 'rgba(255,255,255,0.85)'},
                      ]}>
                      Audio unavailable
                    </Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    activeOpacity={0.85}
                    style={localBubbleStyles.voiceRow}
                    onLongPress={() => enterSelectionMode(messageId)}
                    onPress={async () => {
                      if (isSelectionMode) {
                        toggleMessageSelection(messageId);
                        return;
                      }
                      const res = await toggleVoicePlayback(imageUri);
                      if (res?.ok) {
                        if (!isSent && !isPlayed) {
                          onVoicePlayed?.(messageId);
                        }
                      } else if (res?.reason === 'missing_file') {
                        setVoiceMissing(true);
                      }
                    }}>
                    <View
                      style={[
                        localBubbleStyles.voicePlayBtn,
                        {backgroundColor: isSent ? 'rgba(255,255,255,0.2)' : colors.surfaceMuted},
                      ]}>
                      <Icon
                        name={playbackState.isPlaying ? 'pause' : 'play'}
                        size={16}
                        color={isSent ? '#FFFFFF' : (!isPlayed ? '#16A34A' : colors.primary)}
                      />
                    </View>
                    <View style={localBubbleStyles.voiceTrackWrap}>
                      <View
                        style={[
                          localBubbleStyles.voiceTrackBg,
                          {backgroundColor: isSent ? 'rgba(255,255,255,0.28)' : colors.border},
                        ]}>
                        <View
                          style={[
                            localBubbleStyles.voiceTrackFill,
                            {
                              backgroundColor: isSent ? '#FFFFFF' : (!isPlayed ? '#16A34A' : colors.primary),
                              width: `${Math.min(
                                100,
                                Math.round(
                                  ((playbackState.positionMs || 0) /
                                    Math.max(1, playbackState.durationMs || mediaDurationMs || 1)) *
                                    100,
                                ),
                              )}%`,
                            },
                          ]}
                        />
                      </View>
                      <View style={localBubbleStyles.voiceMetaRow}>
                        <Text
                          style={[
                            localBubbleStyles.voiceDuration,
                            {color: isSent ? 'rgba(255,255,255,0.88)' : colors.text.secondary},
                          ]}>
                          {formatVoiceDuration(
                            playbackState.isPlaying || playbackState.positionMs > 0
                              ? playbackState.positionMs
                              : playbackState.durationMs || mediaDurationMs,
                          )}
                        </Text>
                        {!isSent && !isPlayed ? (
                          <View style={localBubbleStyles.voiceUnplayedDot} />
                        ) : null}
                      </View>
                    </View>
                  </TouchableOpacity>
                )
              ) : null}
              {showCaption ? (
                <Text style={[styles.chatMessageText, isSent && styles.chatMessageTextSent]}>{text}</Text>
              ) : null}
              {isSent && status.failed ? (
                <Text style={[styles.chatTime, {color: '#FECACA'}]}>Failed · tap to retry</Text>
              ) : null}
              <View style={styles.chatMetaRow}>
                <Text style={[styles.chatTime, isSent && styles.chatTimeSent]}>
                  {timeLabel}
                </Text>
                {isSent && tickIconName ? (
                  <Reanimated.View style={animatedTickStyle}>
                    <Icon
                      name={tickIconName}
                      size={13}
                      color={tickBubbleColor || '#FFFFFF'}
                      style={styles.chatTickIcon}
                    />
                  </Reanimated.View>
                ) : null}
              </View>
            </Reanimated.View>
          </View>
        </TapEffect>
      </View>
    );

};

const localBubbleStyles = StyleSheet.create({
  imageWrap: {
    borderRadius: 10,
    overflow: 'hidden',
    marginBottom: 4,
  },
  image: {
    width: 210,
    height: 156,
    borderRadius: 10,
  },
  imageMissingWrap: {
    width: 210,
    height: 156,
    borderRadius: 10,
    marginBottom: 4,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  missingWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.xs,
  },
  missingText: {
    fontSize: fontSize.xs,
  },
  voiceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minWidth: 170,
    paddingVertical: 2,
  },
  voicePlayBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceTrackWrap: {
    flex: 1,
    gap: 4,
  },
  voiceTrackBg: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  voiceTrackFill: {
    height: '100%',
    borderRadius: 2,
  },
  voiceDuration: {
    fontSize: 11,
  },
  voiceMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  voiceUnplayedDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#22C55E',
  },
});

export default React.memo(LedgerMessageBubble);
