import React, {useContext, useEffect, useId} from 'react';
import {Modal} from 'react-native';
import {ToastContext} from '../../context/ToastContext';
import ToastContainer from '../ToastContainer';

/**
 * App-wide Modal SSOT wrapper.
 * Enforces edge-to-edge translucent status & navigation bars so backdrop
 * overlays dim the entire screen consistently across all Android versions,
 * and hosts ToastContainer on the topmost open modal so validation toasts stay visible.
 */
const AppModal = ({
  visible,
  transparent = true,
  statusBarTranslucent = true,
  navigationBarTranslucent = true,
  animationType = 'none',
  children,
  ...rest
}) => {
  const modalId = useId();
  const toastContext = useContext(ToastContext);
  const registerOpenModal = toastContext?.registerOpenModal;
  const isVisible = Boolean(visible);

  useEffect(() => {
    if (!isVisible || !registerOpenModal) {
      return undefined;
    }
    return registerOpenModal(modalId);
  }, [isVisible, modalId, registerOpenModal]);

  return (
    <Modal
      visible={visible}
      transparent={transparent}
      statusBarTranslucent={statusBarTranslucent}
      navigationBarTranslucent={navigationBarTranslucent}
      animationType={animationType}
      {...rest}>
      {children}
      {isVisible && toastContext?.topModalId === modalId ? (
        <ToastContainer inModal modalId={modalId} />
      ) : null}
    </Modal>
  );
};

export default AppModal;
