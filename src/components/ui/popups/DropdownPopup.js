import React from 'react';
import {Animated, StyleSheet, TouchableOpacity, View} from 'react-native';
import {useTheme} from '../../../context/ThemeContext';
import AppModal from '../AppModal';

const DropdownPopup = ({
  visible,
  onClose,
  cardStyle,
  children,
  statusBarTranslucent = true,
  navigationBarTranslucent = true,
  animationType = 'none',
}) => {
  const {colors} = useTheme();
  const styles = React.useMemo(() => createStyles(colors), [colors]);
  return (
    <AppModal
      visible={visible}
      animationType={animationType}
      statusBarTranslucent={statusBarTranslucent}
      navigationBarTranslucent={navigationBarTranslucent}
      onRequestClose={onClose}>
      <View style={styles.root}>
        <TouchableOpacity
          activeOpacity={1}
          style={styles.backdrop}
          onPress={onClose}
        />
        <Animated.View style={cardStyle}>{children}</Animated.View>
      </View>
    </AppModal>
  );
};

const createStyles = colors => StyleSheet.create({
  root: {
    flex: 1,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: colors.overlay,
  },
});

export default DropdownPopup;
