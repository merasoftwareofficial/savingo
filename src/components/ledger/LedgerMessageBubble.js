import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Image, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/Ionicons';
import TapEffect from '../ui/TapEffect';
import SwipeReplyRow from './SwipeReplyRow';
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
import {
  formatParchiiAmount,
  getSlipStatusMeta,
  parseParchiiPayload,
} from '../../utils/parchiiPayload';
import {formatTimelineDate, formatTimelineTime} from '../../utils/ledgerTimelineFormatters';
import {fontSize, spacing} from '../../utils/theme';

// A just-sent optimistic bubble mounts within this window; older rows mount as plain Views with zero entry worklet.
const FRESH_SEND_WINDOW_MS = 1500;
const VOICE_HIT_SLOP = {top: 8, bottom: 8, left: 8, right: 8};
const IDLE_PLAYBACK = {path: '', positionMs: 0, durationMs: 0, isPlaying: false};

const FreshSentBubbleContainer = ({style, children}) => {
  const entry = useSharedValue(0);

  useEffect(() => {
    entry.value = withTiming(1, {duration: 110});
  }, [entry]);

  const animatedEntryStyle = useAnimatedStyle(() => ({
    opacity: entry.value,
    transform: [
      {translateY: (1 - entry.value) * 10},
      {scale: 0.97 + entry.value * 0.03},
    ],
  }));

  return <Reanimated.View style={[style, animatedEntryStyle]}>{children}</Reanimated.View>;
};

const ImageBubbleContent = React.memo(function ImageBubbleContent({
  imageUri,
  isSent,
  colors,
  onLongPress,
  onPress,
}) {
  const [imageMissing, setImageMissing] = useState(
    () => getCachedMediaAvailability(imageUri) === false,
  );
  const resolvedImageUri = toMediaFileUri(imageUri);

  useEffect(() => {
    const cached = getCachedMediaAvailability(imageUri);
    setImageMissing(cached === false);
    if (cached !== null || !imageUri) {
      return undefined;
    }
    let cancelled = false;
    mediaFileExists(imageUri).then(exists => {
      if (!cancelled) {
        setImageMissing(!exists);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imageUri]);

  const handleImageError = useCallback(() => {
    if (imageUri) {
      markMediaAvailability(imageUri, false);
    }
    setImageMissing(true);
  }, [imageUri]);

  if (resolvedImageUri && !imageMissing) {
    return (
      <TouchableOpacity
        activeOpacity={0.9}
        style={localBubbleStyles.imageWrap}
        onLongPress={onLongPress}
        onPress={onPress}>
        <Image
          source={{uri: resolvedImageUri}}
          style={localBubbleStyles.image}
          resizeMode="cover"
          onError={handleImageError}
        />
      </TouchableOpacity>
    );
  }
  return (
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
  );
});

const VoiceBubbleContent = React.memo(function VoiceBubbleContent({
  messageId,
  imageUri,
  mediaDurationMs,
  isSent,
  isPlayed,
  isSelectionMode,
  colors,
  onLongPress,
  onToggleSelection,
  onVoicePlayed,
}) {
  const [voiceMissing, setVoiceMissing] = useState(
    () => getCachedMediaAvailability(imageUri) === false,
  );
  const [playbackState, setPlaybackState] = useState(IDLE_PLAYBACK);
  const resolvedVoiceAbsPath = toAbsoluteMediaPath(imageUri);

  useEffect(() => {
    const cached = getCachedMediaAvailability(imageUri);
    setVoiceMissing(cached === false);
    if (cached !== null || !imageUri) {
      return undefined;
    }
    let cancelled = false;
    mediaFileExists(imageUri).then(exists => {
      if (!cancelled) {
        setVoiceMissing(!exists);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [imageUri]);

  useEffect(() => {
    if (!resolvedVoiceAbsPath) {
      setPlaybackState(IDLE_PLAYBACK);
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
  }, [resolvedVoiceAbsPath]);

  const handleVoiceTogglePress = useCallback(async () => {
    if (isSelectionMode) {
      onToggleSelection?.(messageId);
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
  }, [imageUri, isPlayed, isSelectionMode, isSent, messageId, onToggleSelection, onVoicePlayed]);

  if (voiceMissing || !resolvedVoiceAbsPath) {
    return (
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
    );
  }

  return (
    <View style={localBubbleStyles.voiceRow}>
      <TouchableOpacity
        activeOpacity={0.8}
        hitSlop={VOICE_HIT_SLOP}
        style={[
          localBubbleStyles.voicePlayBtn,
          {backgroundColor: isSent ? 'rgba(255,255,255,0.2)' : colors.surfaceMuted},
        ]}
        onLongPress={onLongPress}
        onPress={handleVoiceTogglePress}>
        <Icon
          name={playbackState.isPlaying ? 'pause' : 'play'}
          size={16}
          color={isSent ? '#FFFFFF' : !isPlayed ? '#16A34A' : colors.primary}
        />
      </TouchableOpacity>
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
                backgroundColor: isSent
                  ? '#FFFFFF'
                  : !isPlayed
                    ? '#16A34A'
                    : colors.primary,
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
    </View>
  );
});

const LedgerMessageBubble = ({
  messageId,
  timestamp,
  text,
  messageType = 'text',
  imageUri = '',
  mediaDurationMs = 0,
  isPlayed = false,
  isEdited = false,
  transactionRequestData = '',
  preParsedParchii,
  preFormattedTimeLabel,
  preFormattedDateLabel,
  replyToMessageId = '',
  replyToText = '',
  replyToSenderLabel = '',
  replyToMessageType = '',
  isHighlighted = false,
  isSwiping = false,
  activeSwipeX = null,
  onRegisterSwipeTouch,
  currencySymbol = '₹',
  deliveryStatusValue,
  isSent,
  isSelected,
  isSelectionMode,
  showDate,
  timelineSpacing,
  styles,
  colors,
  enterSelectionMode,
  toggleMessageSelection,
  onRetry,
  onImagePress,
  onVoicePlayed,
  onSlipPress,
  onSwipeReply,
  onReplyQuotePress,
  onSingleTapMessage,
  ownerId,
  receiverId,
  conversationId,
}) => {
  const parsedParchii = useMemo(() => {
    if (preParsedParchii !== undefined) {
      return preParsedParchii;
    }
    return messageType === 'parchii' ? parseParchiiPayload(transactionRequestData) : null;
  }, [messageType, preParsedParchii, transactionRequestData]);

  const slipStatusMeta = useMemo(
    () =>
      parsedParchii
        ? getSlipStatusMeta({
            payload: parsedParchii,
            isSender: isSent,
            hasSourceUser: true,
          })
        : null,
    [parsedParchii, isSent],
  );

  const resolvedImageUri = messageType === 'image' ? toMediaFileUri(imageUri) : null;
  const trimmedCaption = String(text || '').trim();
  const showCaption =
    messageType === 'text' ||
    (messageType === 'image' && Boolean(trimmedCaption) && trimmedCaption !== 'Photo') ||
    (messageType === 'parchii' && !parsedParchii);

  const timeLabel = useMemo(
    () =>
      preFormattedTimeLabel !== undefined
        ? preFormattedTimeLabel
        : formatTimelineTime(timestamp),
    [preFormattedTimeLabel, timestamp],
  );
  const dateLabel = useMemo(
    () =>
      showDate
        ? preFormattedDateLabel !== undefined
          ? preFormattedDateLabel
          : formatTimelineDate(timestamp)
        : '',
    [preFormattedDateLabel, showDate, timestamp],
  );

  const {
    status,
    icon: tickIconName,
    bubbleColor: tickBubbleColor,
  } = getChatStatusIndicator(deliveryStatusValue, colors.text.light);

  const prevFreshSendRef = useRef({id: '', value: false});
  if (prevFreshSendRef.current.id !== messageId) {
    prevFreshSendRef.current = {
      id: messageId,
      value: Boolean(
        isSent &&
          !status.failed &&
          Date.now() - Number(timestamp || 0) < FRESH_SEND_WINDOW_MS,
      ),
    };
  }
  const isFreshSend = prevFreshSendRef.current.value;

  const latestActionContextRef = useRef(null);
  latestActionContextRef.current = {
    messageId,
    text,
    messageType,
    imageUri,
    mediaDurationMs,
    transactionRequestData,
    timestamp,
    ownerId,
    receiverId,
    conversationId,
    isSent,
    isPlayed,
    isSelectionMode,
    statusFailed: status.failed,
    parsedParchii,
    resolvedImageUri,
    replyToMessageId,
    enterSelectionMode,
    toggleMessageSelection,
    onRetry,
    onSlipPress,
    onSingleTapMessage,
    onReplyQuotePress,
    onImagePress,
    onVoicePlayed,
  };

  const handleLongPressRow = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (ctx?.messageId) {
      ctx.enterSelectionMode?.(ctx.messageId);
    }
  }, []);

  const handlePressRow = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (!ctx) {
      return;
    }
    if (ctx.isSelectionMode) {
      ctx.toggleMessageSelection?.(ctx.messageId);
      return;
    }
    if (ctx.isSent && ctx.statusFailed && ctx.onRetry) {
      ctx.onRetry({
        messageId: ctx.messageId,
        text: ctx.text,
        messageType: ctx.messageType,
        imageUri: ctx.imageUri,
        mediaDurationMs: ctx.mediaDurationMs,
        transactionRequestData: ctx.transactionRequestData,
        pressedAt: ctx.timestamp,
        ownerId: ctx.ownerId,
        receiverId: ctx.receiverId,
        conversationId: ctx.conversationId,
        consumed: true,
      });
      return;
    }
    if (ctx.parsedParchii && ctx.onSlipPress) {
      ctx.onSlipPress({
        messageId: ctx.messageId,
        text: ctx.text,
        transactionRequestData: ctx.transactionRequestData,
        isSent: ctx.isSent,
        timestamp: ctx.timestamp,
      });
      return;
    }
    ctx.onSingleTapMessage?.(ctx.messageId);
  }, []);

  const handleQuotePress = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (!ctx) return;
    if (ctx.isSelectionMode) {
      ctx.toggleMessageSelection?.(ctx.messageId);
      return;
    }
    ctx.onReplyQuotePress?.(ctx.replyToMessageId);
  }, []);

  const handleImagePress = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (!ctx) return;
    if (ctx.isSelectionMode) {
      ctx.toggleMessageSelection?.(ctx.messageId);
      return;
    }
    if (ctx.resolvedImageUri) {
      ctx.onImagePress?.(ctx.resolvedImageUri);
    }
  }, []);

  const handleConfirmSlipPress = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (!ctx) return;
    if (ctx.isSelectionMode) {
      ctx.toggleMessageSelection?.(ctx.messageId);
      return;
    }
    ctx.onSlipPress?.({
      messageId: ctx.messageId,
      text: ctx.text,
      transactionRequestData: ctx.transactionRequestData,
      isSent: ctx.isSent,
      timestamp: ctx.timestamp,
    });
  }, []);

  const wrapperSpacingStyle =
    timelineSpacing === 'grouped'
      ? styles.timelineItemGrouped
      : timelineSpacing === 'spaced'
        ? styles.timelineItemSpaced
        : null;

  const bubbleContainerStyle = [
    styles.chatBubble,
    isSent ? styles.chatBubbleSent : styles.chatBubbleReceived,
    isSelected &&
      (isSent ? styles.chatBubbleSelectedSent : styles.chatBubbleSelectedReceived),
  ];

  const BubbleWrapper = isFreshSend ? FreshSentBubbleContainer : View;

  return (
    <View style={wrapperSpacingStyle}>
      {showDate ? (
        <View style={styles.datePill}>
          <Text style={styles.datePillText}>{dateLabel}</Text>
        </View>
      ) : null}
      <SwipeReplyRow
        enabled={!isSelectionMode && Boolean(onSwipeReply)}
        isHighlighted={isHighlighted}
        isSwiping={isSwiping}
        activeSwipeX={activeSwipeX}
        resetKey={messageId}
        primaryColor={colors.primary}
        swipePayload={messageId}
        onSwipeReply={onSwipeReply}
        onRegisterSwipeTouch={onRegisterSwipeTouch}>
        <TapEffect
          style={styles.chatRow}
          accessibilityLabel={isSent ? `${text}. ${status.label}` : text}
          onLongPress={handleLongPressRow}
          onPress={handlePressRow}
          delayLongPress={250}>
          <View
            style={[
              styles.messageSelectableRow,
              isSelected && styles.messageSelectableRowSelected,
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
            <BubbleWrapper style={bubbleContainerStyle}>
              {replyToMessageId ? (
                <TouchableOpacity
                  activeOpacity={0.8}
                  style={[
                    localBubbleStyles.quoteBox,
                    {
                      backgroundColor: isSent
                        ? 'rgba(0,0,0,0.16)'
                        : colors.surfaceMuted || 'rgba(0,0,0,0.06)',
                      borderLeftColor: isSent ? '#FFFFFF' : colors.primary,
                    },
                  ]}
                  onLongPress={handleLongPressRow}
                  onPress={handleQuotePress}>
                  <Text
                    style={[
                      localBubbleStyles.quoteSender,
                      {color: isSent ? '#FFFFFF' : colors.primary},
                    ]}
                    numberOfLines={1}>
                    {replyToSenderLabel || 'Message'}
                  </Text>
                  <Text
                    style={[
                      localBubbleStyles.quoteText,
                      {color: isSent ? 'rgba(255,255,255,0.88)' : colors.text.secondary},
                    ]}
                    numberOfLines={2}>
                    {replyToText ||
                      (replyToMessageType === 'voice'
                        ? 'Voice message'
                        : replyToMessageType === 'image'
                          ? 'Photo'
                          : replyToMessageType === 'parchii'
                            ? 'Slip'
                            : 'Message')}
                  </Text>
                </TouchableOpacity>
              ) : null}
              {messageType === 'image' ? (
                <ImageBubbleContent
                  imageUri={imageUri}
                  isSent={isSent}
                  colors={colors}
                  onLongPress={handleLongPressRow}
                  onPress={handleImagePress}
                />
              ) : null}
              {messageType === 'voice' ? (
                <VoiceBubbleContent
                  messageId={messageId}
                  imageUri={imageUri}
                  mediaDurationMs={mediaDurationMs}
                  isSent={isSent}
                  isPlayed={isPlayed}
                  isSelectionMode={isSelectionMode}
                  colors={colors}
                  onLongPress={handleLongPressRow}
                  onToggleSelection={toggleMessageSelection}
                  onVoicePlayed={onVoicePlayed}
                />
              ) : null}
              {parsedParchii ? (
                <View style={localBubbleStyles.parchiiWrap}>
                  <View style={localBubbleStyles.parchiiHeader}>
                    <View style={localBubbleStyles.parchiiTitleRow}>
                      <Icon
                        name="receipt-outline"
                        size={15}
                        color={isSent ? '#FFFFFF' : colors.primary}
                      />
                      <Text
                        style={[
                          localBubbleStyles.parchiiTitle,
                          {color: isSent ? '#FFFFFF' : colors.text.primary},
                        ]}
                        numberOfLines={1}>
                        {parsedParchii.title || 'Slip'}
                      </Text>
                    </View>
                    <View
                      style={[
                        localBubbleStyles.parchiiBadge,
                        {
                          backgroundColor: isSent
                            ? 'rgba(255,255,255,0.18)'
                            : parsedParchii.entryType === 'paid'
                              ? 'rgba(220,38,38,0.12)'
                              : 'rgba(22,163,74,0.12)',
                        },
                      ]}>
                      <Text
                        style={[
                          localBubbleStyles.parchiiBadgeText,
                          {
                            color: isSent
                              ? '#FFFFFF'
                              : parsedParchii.entryType === 'paid'
                                ? colors.error
                                : colors.success,
                          },
                        ]}>
                        {parsedParchii.entryType === 'paid' ? 'PAID' : 'GET'}
                      </Text>
                    </View>
                  </View>
                  <View
                    style={[
                      localBubbleStyles.parchiiDivider,
                      {
                        backgroundColor: isSent
                          ? 'rgba(255,255,255,0.22)'
                          : colors.border,
                      },
                    ]}
                  />
                  {parsedParchii.items.slice(0, 4).map((item, idx) => (
                    <View key={`${item.name}_${idx}`} style={localBubbleStyles.parchiiRow}>
                      <Text
                        style={[
                          localBubbleStyles.parchiiItemName,
                          {color: isSent ? 'rgba(255,255,255,0.95)' : colors.text.primary},
                        ]}
                        numberOfLines={1}>
                        {`${idx + 1}. ${item.name}`}
                      </Text>
                      <Text
                        style={[
                          localBubbleStyles.parchiiItemPrice,
                          {color: isSent ? '#FFFFFF' : colors.text.primary},
                        ]}>
                        {`${currencySymbol}${formatParchiiAmount(item.price)}`}
                      </Text>
                    </View>
                  ))}
                  {parsedParchii.items.length > 4 ? (
                    <Text
                      style={[
                        localBubbleStyles.parchiiMoreHint,
                        {color: isSent ? 'rgba(255,255,255,0.85)' : colors.primary},
                      ]}>
                      {`+${parsedParchii.items.length - 4} more items • Tap to view`}
                    </Text>
                  ) : null}
                  <View
                    style={[
                      localBubbleStyles.parchiiDivider,
                      {
                        backgroundColor: isSent
                          ? 'rgba(255,255,255,0.22)'
                          : colors.border,
                      },
                    ]}
                  />
                  <View style={localBubbleStyles.parchiiTotalRow}>
                    <Text
                      style={[
                        localBubbleStyles.parchiiTotalLabel,
                        {color: isSent ? 'rgba(255,255,255,0.9)' : colors.text.secondary},
                      ]}>
                      {`Total (${parsedParchii.items.length} ${parsedParchii.items.length === 1 ? 'item' : 'items'})`}
                    </Text>
                    <Text
                      style={[
                        localBubbleStyles.parchiiTotalAmount,
                        {color: isSent ? '#FFFFFF' : colors.text.primary},
                      ]}>
                      {`${currencySymbol}${formatParchiiAmount(parsedParchii.totalAmount)}`}
                    </Text>
                  </View>
                  <View style={localBubbleStyles.parchiiFooterRow}>
                    {slipStatusMeta?.kind === 'confirmed' ? (
                      <View style={localBubbleStyles.parchiiStatusRow}>
                        <Icon
                          name="checkmark-circle"
                          size={12}
                          color={isSent ? '#A7F3D0' : colors.success}
                        />
                        <Text
                          style={[
                            localBubbleStyles.parchiiStatusText,
                            {color: isSent ? '#A7F3D0' : colors.success},
                          ]}>
                          {slipStatusMeta.label}
                        </Text>
                      </View>
                    ) : slipStatusMeta?.kind === 'confirm_required' ? (
                      <View style={localBubbleStyles.parchiiConfirmBlock}>
                        <TouchableOpacity
                          activeOpacity={0.85}
                          style={[
                            localBubbleStyles.parchiiConfirmBtn,
                            {backgroundColor: colors.primary},
                          ]}
                          onPress={handleConfirmSlipPress}>
                          <Text
                            style={[
                              localBubbleStyles.parchiiConfirmBtnText,
                              {color: colors.onPrimary || colors.white},
                            ]}>
                            {slipStatusMeta.label}
                          </Text>
                        </TouchableOpacity>
                        <Text
                          style={[
                            localBubbleStyles.parchiiConfirmSubText,
                            {color: colors.text.secondary},
                          ]}>
                          {slipStatusMeta.subLabel}
                        </Text>
                      </View>
                    ) : (
                      <Text
                        style={[
                          localBubbleStyles.parchiiStatusText,
                          {color: 'rgba(255,255,255,0.78)'},
                        ]}>
                        {slipStatusMeta?.label || 'Tap to view / edit'}
                      </Text>
                    )}
                    {parsedParchii.editedAt > 0 ? (
                      <Text
                        style={[
                          localBubbleStyles.parchiiEditedTag,
                          {color: isSent ? 'rgba(255,255,255,0.78)' : colors.text.secondary},
                        ]}>
                        Edited
                      </Text>
                    ) : null}
                  </View>
                </View>
              ) : null}
              {showCaption ? (
                <Text style={[styles.chatMessageText, isSent && styles.chatMessageTextSent]}>
                  {text}
                </Text>
              ) : null}
              {isSent && status.failed ? (
                <Text style={[styles.chatTime, {color: '#FECACA'}]}>Failed · tap to retry</Text>
              ) : null}
              <View
                style={[
                  styles.chatMetaRow,
                  messageType === 'image' && localBubbleStyles.imageMetaSpacer,
                ]}>
                {isEdited ? (
                  <Text
                    style={[
                      styles.chatTime,
                      isSent && styles.chatTimeSent,
                      localBubbleStyles.editedMetaText,
                    ]}>
                    edited
                  </Text>
                ) : null}
                <Text style={[styles.chatTime, isSent && styles.chatTimeSent]}>{timeLabel}</Text>
                {isSent && tickIconName ? (
                  <Icon
                    name={tickIconName}
                    size={13}
                    color={tickBubbleColor || '#FFFFFF'}
                    style={styles.chatTickIcon}
                  />
                ) : null}
              </View>
            </BubbleWrapper>
          </View>
        </TapEffect>
      </SwipeReplyRow>
    </View>
  );
};

const localBubbleStyles = StyleSheet.create({
  imageMetaSpacer: {
    paddingTop: 4,
  },
  editedMetaText: {
    fontStyle: 'italic',
    marginRight: 2,
  },
  quoteBox: {
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    marginBottom: 6,
  },
  quoteSender: {
    fontSize: 11,
    fontWeight: '700',
  },
  quoteText: {
    fontSize: 12,
    marginTop: 1,
  },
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
  parchiiWrap: {
    minWidth: 220,
    marginBottom: 4,
  },
  parchiiHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  parchiiTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flex: 1,
  },
  parchiiTitle: {
    fontSize: fontSize.small,
    fontWeight: '700',
    flexShrink: 1,
  },
  parchiiBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  parchiiBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  parchiiDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
  parchiiRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: 2,
  },
  parchiiItemName: {
    flex: 1,
    fontSize: fontSize.small - 1,
  },
  parchiiItemPrice: {
    fontSize: fontSize.small - 1,
    fontWeight: '600',
  },
  parchiiMoreHint: {
    fontSize: 11,
    fontWeight: '600',
    paddingVertical: 2,
  },
  parchiiFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 5,
    gap: spacing.sm,
  },
  parchiiStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  parchiiStatusText: {
    fontSize: 10,
    fontWeight: '600',
  },
  parchiiConfirmBlock: {
    alignItems: 'flex-start',
    gap: 4,
    paddingTop: 2,
  },
  parchiiConfirmBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
  },
  parchiiConfirmBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  parchiiConfirmSubText: {
    fontSize: 12,
    fontWeight: '500',
  },
  parchiiEditedTag: {
    fontSize: 10,
    fontStyle: 'italic',
  },
  parchiiTotalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  parchiiTotalLabel: {
    fontSize: fontSize.xs,
    fontWeight: '600',
  },
  parchiiTotalAmount: {
    fontSize: fontSize.medium,
    fontWeight: '700',
  },
});

export default React.memo(LedgerMessageBubble);
