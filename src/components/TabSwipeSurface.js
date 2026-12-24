import React, {createContext, useCallback, useContext, useEffect, useMemo, useRef} from 'react';
import {PanResponder, StyleSheet, View, useWindowDimensions} from 'react-native';
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import {isTabSwipe, resolveTabSwipeAxis} from '../utils/tabSwipe';

const SwipeBlockedContext = createContext(null);

const SNAP_SPRING = {
  damping: 26,
  stiffness: 280,
  mass: 0.85,
  overshootClamping: true,
};

// Horizontal controls keep their own gesture instead of changing the tab.
export const TabSwipeExclusion = ({children}) => {
  const blocked = useContext(SwipeBlockedContext);
  const setBlocked = value => {
    if (!blocked) return;
    if ('value' in blocked) {
      blocked.value = value;
    } else if ('current' in blocked) {
      blocked.current = value;
    }
  };
  return (
    <View
      onTouchStart={() => setBlocked(true)}
      onTouchEnd={() => setBlocked(false)}
      onTouchCancel={() => setBlocked(false)}>
      {children}
    </View>
  );
};

// 1:1 finger-tracked UI-thread horizontal pager for main bottom tabs.
export const TabPager = ({
  pageCount,
  activeIndex,
  enabled = true,
  onSelectIndex,
  onSwipeBeyondEnd,
  children,
}) => {
  const {width: windowWidth} = useWindowDimensions();
  const pageWidth = windowWidth > 0 ? windowWidth : 1;
  const translateX = useSharedValue(-activeIndex * pageWidth);
  const activeIndexSV = useSharedValue(activeIndex);
  const reactActiveIndexSV = useSharedValue(activeIndex);
  const startX = useSharedValue(0);
  const isDragging = useSharedValue(false);
  const isExcluded = useSharedValue(false);
  const hasMountedRef = useRef(false);
  const onSelectIndexRef = useRef(onSelectIndex);
  const onSwipeBeyondEndRef = useRef(onSwipeBeyondEnd);
  onSelectIndexRef.current = onSelectIndex;
  onSwipeBeyondEndRef.current = onSwipeBeyondEnd;

  const notifySelectIndex = useCallback(idx => {
    onSelectIndexRef.current?.(idx);
  }, []);

  const notifySwipeBeyondEnd = useCallback(() => {
    onSwipeBeyondEndRef.current?.();
  }, []);

  useEffect(() => {
    activeIndexSV.value = activeIndex;
    reactActiveIndexSV.value = activeIndex;
    const targetX = -activeIndex * pageWidth;
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      translateX.value = targetX;
      return;
    }
    if (!isDragging.value) {
      translateX.value = withSpring(targetX, SNAP_SPRING);
    }
  }, [activeIndex, activeIndexSV, reactActiveIndexSV, pageWidth, translateX, isDragging]);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .activeOffsetX([-14, 14])
        .failOffsetY([-10, 10])
        .onStart(() => {
          'worklet';
          if (isExcluded.value) {
            return;
          }
          isDragging.value = true;
          cancelAnimation(translateX);
          startX.value = translateX.value;
        })
        .onUpdate(event => {
          'worklet';
          if (!isDragging.value || isExcluded.value) {
            return;
          }
          const raw = startX.value + event.translationX;
          const minX = -(pageCount - 1) * pageWidth;
          if (raw > 0) {
            translateX.value = raw * 0.22;
          } else if (raw < minX) {
            translateX.value = minX + (raw - minX) * 0.22;
          } else {
            translateX.value = raw;
          }
        })
        .onEnd(event => {
          'worklet';
          if (!isDragging.value) {
            return;
          }
          isDragging.value = false;
          const currentIdx = activeIndexSV.value;
          const minX = -(pageCount - 1) * pageWidth;
          const moved = event.translationX;
          const vel = event.velocityX;

          if (
            currentIdx === pageCount - 1 &&
            (moved < -pageWidth * 0.22 || vel < -550)
          ) {
            translateX.value = withSpring(minX, SNAP_SPRING);
            runOnJS(notifySwipeBeyondEnd)();
            return;
          }

          const raw = startX.value + moved;
          const clampedOffset = Math.max(minX, Math.min(0, raw));
          const currentPos = -clampedOffset / pageWidth;
          let target = currentIdx;

          if (moved < -pageWidth * 0.22 || (moved < -20 && vel < -420)) {
            target = Math.min(pageCount - 1, currentIdx + 1);
          } else if (moved > pageWidth * 0.22 || (moved > 20 && vel > 420)) {
            target = Math.max(0, currentIdx - 1);
          } else {
            target = Math.round(currentPos);
          }

          activeIndexSV.value = target;
          translateX.value = withSpring(-target * pageWidth, SNAP_SPRING, finished => {
            'worklet';
            if (finished && target !== reactActiveIndexSV.value) {
              runOnJS(notifySelectIndex)(target);
            }
          });
        })
        .onFinalize(() => {
          'worklet';
          isDragging.value = false;
          isExcluded.value = false;
        }),
    [
      enabled,
      pageCount,
      pageWidth,
      activeIndexSV,
      reactActiveIndexSV,
      notifySelectIndex,
      notifySwipeBeyondEnd,
      translateX,
      startX,
      isDragging,
      isExcluded,
    ],
  );

  const trackStyle = useAnimatedStyle(() => ({
    transform: [{translateX: translateX.value}],
  }));

  return (
    <SwipeBlockedContext.Provider value={isExcluded}>
      <GestureDetector gesture={panGesture}>
        <View style={styles.pagerViewport}>
          <Animated.View
            style={[
              styles.pagerTrack,
              {width: pageCount * pageWidth},
              trackStyle,
            ]}>
            {React.Children.map(children, child => (
              <View style={{width: pageWidth, flex: 1}}>{child}</View>
            ))}
          </Animated.View>
        </View>
      </GestureDetector>
    </SwipeBlockedContext.Provider>
  );
};

// Lightweight swipe surface kept for standalone screens like MoreScreen.
const TabSwipeSurface = ({children, onSwipe, enabled = true}) => {
  const current = useRef({onSwipe, enabled});
  const blocked = useRef(false);
  const axis = useRef(null);
  current.current = {onSwipe, enabled};
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: (_event, gesture) => {
      if (gesture.numberActiveTouches === 1) axis.current = null;
      return false;
    },
    onMoveShouldSetPanResponderCapture: (_event, gesture) => {
      if (!current.current.enabled || blocked.current) return false;
      axis.current = resolveTabSwipeAxis(axis.current, gesture);
      return axis.current === 'horizontal';
    },
    onPanResponderRelease: (_event, gesture) => {
      if (current.current.enabled && axis.current === 'horizontal' &&
          isTabSwipe({...gesture, dy: 0})) {
        current.current.onSwipe(gesture.dx);
      }
      axis.current = null;
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderTerminate: () => {axis.current = null;},
  }), []);

  return (
    <SwipeBlockedContext.Provider value={blocked}>
      <View style={styles.surface} {...responder.panHandlers}>{children}</View>
    </SwipeBlockedContext.Provider>
  );
};

const styles = StyleSheet.create({
  surface: {flex: 1},
  pagerViewport: {flex: 1, overflow: 'hidden'},
  pagerTrack: {flex: 1, flexDirection: 'row'},
});

export default TabSwipeSurface;
