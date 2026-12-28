import React, {useContext} from 'react';
import {View, StyleSheet} from 'react-native';
import Toast from './Toast';
import {ToastContext} from '../context/ToastContext';

const ToastContainer = ({inModal = false, modalId = ''}) => {
  const toastContext = useContext(ToastContext);
  if (!toastContext) {
    return null;
  }
  const {toasts, dismissToast, topModalId, hasOpenModal, isKeyboardVisible} = toastContext;
  const shouldRenderHere = inModal
    ? Boolean(modalId && topModalId === modalId)
    : !hasOpenModal;

  if (!shouldRenderHere || toasts.length === 0) {
    return null;
  }

  return (
    <View style={styles.container} pointerEvents="box-none">
      {toasts.map(toast => (
        <Toast
          key={toast.id}
          message={toast.message}
          type={toast.type}
          duration={toast.duration}
          inTopSlot={Boolean(inModal || isKeyboardVisible)}
          onDismiss={() => dismissToast(toast.id)}
        />
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 9999,
    elevation: 24,
  },
});

export default ToastContainer;
