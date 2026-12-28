import React, {useCallback, useEffect} from 'react';
import {StyleSheet, View} from 'react-native';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/Ionicons';

const HighlightPulseOverlay = () => {
  const highlightProgress = useSharedValue(0);

  useEffect(() => {
    highlightProgress.value = withSequence(
      withTiming(1, {duration: 180}),
      withTiming(0, {duration: 950}),
    );
  }, [highlightProgress]);

  const animatedHighlightStyle = useAnimatedStyle(() => ({
    opacity: highlightProgress.value * 0.22,
  }));

  return (
    <Reanimated.View
      pointerEvents="none"
      style={[localStyles.highlightBackdrop, animatedHighlightStyle]}
    />
  );
};

// Mounted ONLY on the single row currently being swiped horizontally (0 idle rows).
const ActiveSwipeContainer = ({swipeX, primaryColor, children}) => {
  const animatedSwipeRowStyle = useAnimatedStyle(() => ({
    transform: [{translateX: swipeX.value}],
  }));

  const animatedSwipeIconStyle = useAnimatedStyle(() => {
    const progress = Math.min(1, Math.max(0, -swipeX.value / 48));
    return {
      opacity: progress,
      transform: [{scale: 0.65 + progress * 0.35}],
    };
  });

  return (
    <View style={localStyles.container}>
      <Reanimated.View
        pointerEvents="none"
        style={[localStyles.replyBadge, animatedSwipeIconStyle]}>
        <Icon name="arrow-undo-outline" size={16} color={primaryColor} />
      </Reanimated.View>
      <Reanimated.View style={animatedSwipeRowStyle}>{children}</Reanimated.View>
    </View>
  );
};

const SwipeReplyRow = ({
  enabled = true,
  isHighlighted = false,
  isSwiping = false,
  activeSwipeX = null,
  resetKey = '',
  primaryColor = '#2563EB',
  containerStyle = null,
  swipePayload,
  onSwipeReply,
  onRegisterSwipeTouch,
  children,
}) => {
  const isSwipeActive = Boolean(enabled && onSwipeReply && resetKey);

  const handleTouchStart = useCallback(() => {
    if (isSwipeActive) {
      onRegisterSwipeTouch?.(resetKey, swipePayload, onSwipeReply);
    }
  }, [isSwipeActive, onRegisterSwipeTouch, onSwipeReply, resetKey, swipePayload]);

  return (
    <View
      style={[localStyles.outer, containerStyle]}
      onTouchStart={isSwipeActive ? handleTouchStart : undefined}>
      {isHighlighted ? <HighlightPulseOverlay /> : null}
      {isSwiping && activeSwipeX ? (
        <ActiveSwipeContainer swipeX={activeSwipeX} primaryColor={primaryColor}>
          {children}
        </ActiveSwipeContainer>
      ) : (
        children
      )}
    </View>
  );
};

const localStyles = StyleSheet.create({
  outer: {
    position: 'relative',
  },
  highlightBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#3B82F6',
  },
  container: {
    position: 'relative',
    justifyContent: 'center',
  },
  replyBadge: {
    position: 'absolute',
    right: 12,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: 'rgba(255,255,255,0.92)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default React.memo(SwipeReplyRow);
