import React, {useEffect, useMemo, useRef} from 'react';
import {Animated, StyleSheet, Text, View} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import {useTheme} from '../context/ThemeContext';
import {spacing, typography} from '../utils/theme';

const TabSwipeHint = ({bottom}) => {
  const {colors} = useTheme();
  const appear = useRef(new Animated.Value(0)).current;
  const finger = useRef(new Animated.Value(0)).current;
  const styles = useMemo(() => StyleSheet.create({
    position: {position: 'absolute', left: spacing.md, right: spacing.md, alignItems: 'center'},
    bubble: {flexDirection: 'row', alignItems: 'center', padding: spacing.md, borderRadius: 18,
      backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, elevation: 6},
    icon: {width: 64, alignItems: 'center'},
    text: {...typography.body, color: colors.text.primary, flexShrink: 1},
  }), [colors]);

  useEffect(() => {
    const entrance = Animated.timing(appear, {toValue: 1, duration: 250, useNativeDriver: true});
    const movement = Animated.loop(Animated.sequence([
      Animated.timing(finger, {toValue: -14, duration: 350, useNativeDriver: true, isInteraction: false}),
      Animated.timing(finger, {toValue: 14, duration: 700, useNativeDriver: true, isInteraction: false}),
      Animated.timing(finger, {toValue: 0, duration: 350, useNativeDriver: true, isInteraction: false}),
      Animated.delay(250),
    ]));
    entrance.start(({finished}) => {
      if (finished) {
        movement.start();
      }
    });
    return () => {entrance.stop(); movement.stop(); appear.stopAnimation();};
  }, [appear, finger]);

  return (
    <Animated.View pointerEvents="none" accessibilityLiveRegion="polite"
      style={[styles.position, {bottom, opacity: appear,
        transform: [{translateY: appear.interpolate({inputRange: [0, 1], outputRange: [16, 0]})}]}]}>
      <View style={styles.bubble}>
        <Animated.View style={[styles.icon, {transform: [{translateX: finger}]}]}>
          <Icon name="hand-pointing-up" size={30} color={colors.primary} />
        </Animated.View>
        <Text style={styles.text}>Swipe left or right to switch tabs</Text>
      </View>
    </Animated.View>
  );
};

export default TabSwipeHint;
