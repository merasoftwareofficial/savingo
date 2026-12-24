import React from 'react';
import {Modal} from 'react-native';

/**
 * App-wide Modal SSOT wrapper.
 * Enforces edge-to-edge translucent status & navigation bars so backdrop
 * overlays dim the entire screen consistently across all Android versions.
 */
const AppModal = ({
  transparent = true,
  statusBarTranslucent = true,
  navigationBarTranslucent = true,
  animationType = 'none',
  children,
  ...rest
}) => (
  <Modal
    transparent={transparent}
    statusBarTranslucent={statusBarTranslucent}
    navigationBarTranslucent={navigationBarTranslucent}
    animationType={animationType}
    {...rest}>
    {children}
  </Modal>
);

export default AppModal;
