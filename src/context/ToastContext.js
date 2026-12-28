import React, {createContext, useState, useCallback, useEffect} from 'react';
import {Keyboard, Platform} from 'react-native';

export const ToastContext = createContext();

export const ToastProvider = ({children}) => {
  const [toasts, setToasts] = useState([]);
  const [activeModalStack, setActiveModalStack] = useState([]);
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(() =>
    Boolean(typeof Keyboard?.isVisible === 'function' ? Keyboard.isVisible() : false),
  );

  useEffect(() => {
    if (typeof Keyboard?.addListener !== 'function') {
      return undefined;
    }
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setIsKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setIsKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const registerOpenModal = useCallback(modalId => {
    const cleanId = String(modalId || '').trim();
    if (!cleanId) {
      return () => {};
    }
    setActiveModalStack(prev =>
      prev.includes(cleanId) ? prev : [...prev, cleanId],
    );
    return () => {
      setActiveModalStack(prev => prev.filter(id => id !== cleanId));
    };
  }, []);

  const dismissToast = useCallback(id => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const showToast = useCallback((message, type = 'success', duration = 2000) => {
    const text = String(message || '').trim();
    if (!text) {
      return null;
    }
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    const toast = {
      id,
      message: text,
      type,
      duration: Math.max(1000, Number(duration) || 2000),
    };
    setToasts([toast]);
    return id;
  }, []);

  const topModalId =
    activeModalStack.length > 0
      ? activeModalStack[activeModalStack.length - 1]
      : null;

  const value = {
    showToast,
    showUniversalToast: showToast,
    dismissToast,
    toasts,
    registerOpenModal,
    topModalId,
    hasOpenModal: activeModalStack.length > 0,
    isKeyboardVisible,
  };

  return (
    <ToastContext.Provider value={value}>
      {children}
    </ToastContext.Provider>
  );
};
