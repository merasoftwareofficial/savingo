import React, {useMemo} from 'react';
import {Dimensions, StyleSheet, View, useWindowDimensions} from 'react-native';
import Svg, {Circle, Defs, Path, Pattern, Rect} from 'react-native-svg';
import {useTheme} from '../../context/ThemeContext';

const TILE_SIZE = 80;

// Subtle Telegram/WhatsApp-style repeating chat wallpaper rendered synchronously with zero asset I/O.
const ChatWallpaper = () => {
  const {isDark} = useTheme();
  const {width: windowWidth} = useWindowDimensions();
  const fixedHeight = useMemo(() => Math.ceil(Dimensions.get('screen').height), []);
  const svgWidth = Math.ceil(windowWidth);
  const bgColor = isDark ? '#0A0E14' : '#E4E8EE';
  const strokeColor = isDark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(17, 24, 39, 0.06)';
  const fillColor = isDark ? 'rgba(255, 255, 255, 0.035)' : 'rgba(17, 24, 39, 0.045)';

  return (
    <View
      pointerEvents="none"
      renderToHardwareTextureAndroid
      style={[styles.container, {backgroundColor: bgColor}]}>
      <Svg width={svgWidth} height={fixedHeight}>
        <Defs>
          <Pattern
            id="ledgerChatPattern"
            width={TILE_SIZE}
            height={TILE_SIZE}
            patternUnits="userSpaceOnUse">
            {/* Minimal speech bubble */}
            <Path
              d="M12 14h16a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H19l-5 4v-4h-2a4 4 0 0 1-4-4v-8a4 4 0 0 1 4-4z"
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.3}
              strokeLinejoin="round"
            />
            {/* Small diamond / ledger mark */}
            <Path
              d="M58 14l5 5-5 5-5-5z"
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.2}
              strokeLinejoin="round"
            />
            {/* Subtle coin ring */}
            <Circle
              cx={22}
              cy={58}
              r={6.5}
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.3}
            />
            <Circle cx={22} cy={58} r={1.8} fill={fillColor} />
            {/* Small chat pill */}
            <Path
              d="M48 52h14a3.5 3.5 0 0 1 3.5 3.5v4a3.5 3.5 0 0 1-3.5 3.5h-6l-4 3.5V63h-4a3.5 3.5 0 0 1-3.5-3.5v-4A3.5 3.5 0 0 1 48 52z"
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.2}
              strokeLinejoin="round"
            />
            {/* Accent dots */}
            <Circle cx={42} cy={38} r={1.6} fill={fillColor} />
            <Circle cx={72} cy={38} r={1.2} fill={fillColor} />
            <Circle cx={8} cy={40} r={1.2} fill={fillColor} />
          </Pattern>
        </Defs>
        <Rect width={svgWidth} height={fixedHeight} fill="url(#ledgerChatPattern)" />
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    overflow: 'hidden',
  },
});

export default React.memo(ChatWallpaper);
