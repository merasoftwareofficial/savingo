import {useCallback, useEffect, useRef, useState} from 'react';
import {InteractionManager, Keyboard, Platform} from 'react-native';
import {
  useAnimatedStyle,
  useEvent,
  useSharedValue,
} from 'react-native-reanimated';

const useChatComposerLayout = ({
  isAppUser,
  insetsBottom,
  screenHeight,
  chatInputRef,
  inputTapAtRef,
  actionButtonsChangedAtRef,
  perfLog,
}) => {
  const [shouldHideActionButtons, setShouldHideActionButtons] = useState(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);
  const [softInputHeight, setSoftInputHeight] = useState(0);

  const maxSpacerDip = Math.round(screenHeight * 0.55);
  const insetsBottomSv = useSharedValue(insetsBottom);
  const maxSpacerSv = useSharedValue(maxSpacerDip);
  const imeOverlapSv = useSharedValue(0);
  const imeBottomSv = useSharedValue(0);
  const imeVisibleSv = useSharedValue(false);
  const willOverlapSv = useSharedValue(false);

  useEffect(() => {
    insetsBottomSv.value = insetsBottom;
    maxSpacerSv.value = maxSpacerDip;
  }, [insetsBottom, insetsBottomSv, maxSpacerDip, maxSpacerSv]);

  const softInputHeightRef = useRef(softInputHeight);
  softInputHeightRef.current = softInputHeight;
  const shouldHideActionButtonsRef = useRef(shouldHideActionButtons);
  shouldHideActionButtonsRef.current = shouldHideActionButtons;
  const pendingFocusAfterWindowGainRef = useRef(false);

  // iOS only: Android drives bottom layout directly via ImeComposerContainer WindowInsetsAnimationCompat.
  useEffect(() => {
    if (Platform.OS === 'android') {
      return undefined;
    }
    const showSub = Keyboard.addListener('keyboardWillShow', event => {
      const keyboardHeight = Math.max(0, Math.round(event?.endCoordinates?.height || 0));
      setSoftInputHeight(keyboardHeight);
      imeOverlapSv.value = keyboardHeight;
      imeBottomSv.value = keyboardHeight;
      imeVisibleSv.value = true;
      setIsKeyboardOpen(true);
      setShouldHideActionButtons(true);
    });
    const hideSub = Keyboard.addListener('keyboardWillHide', () => {
      setSoftInputHeight(0);
      imeOverlapSv.value = 0;
      imeBottomSv.value = 0;
      imeVisibleSv.value = false;
      setIsKeyboardOpen(false);
      setShouldHideActionButtons(false);
      chatInputRef.current?.blur?.();
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [chatInputRef, imeBottomSv, imeOverlapSv, imeVisibleSv]);

  useEffect(() => {
    actionButtonsChangedAtRef.current = Date.now();
    perfLog('ui:action-buttons-state', {
      shouldHideActionButtons,
      sinceInputTapMs: inputTapAtRef.current
        ? actionButtonsChangedAtRef.current - inputTapAtRef.current
        : null,
    });
  }, [
    actionButtonsChangedAtRef,
    inputTapAtRef,
    perfLog,
    shouldHideActionButtons,
  ]);

  const handleSoftInputProgress = useEvent(
    event => {
      'worklet';
      const overlap = Math.min(
        maxSpacerSv.value,
        Math.max(0, Number(event?.softInputHeight || 0)),
      );
      const bottom = Math.min(
        maxSpacerSv.value,
        Math.max(0, Number(event?.imeBottomDip || 0)),
      );
      const visible = Boolean(event?.imeVisible);
      imeOverlapSv.value = overlap;
      imeBottomSv.value = bottom;
      imeVisibleSv.value = visible;
    },
    ['onSoftInputProgress'],
  );

  const handleSoftInputHeightChange = useCallback(
    event => {
      const nextHeight = Math.min(
        maxSpacerDip,
        Math.max(0, Math.round(Number(event?.nativeEvent?.softInputHeight || 0))),
      );
      const visible = Boolean(event?.nativeEvent?.imeVisible);
      imeOverlapSv.value = nextHeight;
      imeBottomSv.value = Math.min(
        maxSpacerDip,
        Math.max(0, Number(event?.nativeEvent?.imeBottomDip || 0)),
      );
      imeVisibleSv.value = visible;
      setSoftInputHeight(prev => (prev === nextHeight ? prev : nextHeight));
      perfLog('avoidsoftinput:height-change', {
        previousHeight: softInputHeightRef.current,
        nextHeight,
        visible,
      });
    },
    [imeBottomSv, imeOverlapSv, imeVisibleSv, maxSpacerDip, perfLog],
  );

  const handleSoftInputShown = useCallback(
    event => {
      const visible = event?.nativeEvent?.imeVisible !== false;
      if (!visible) {
        return;
      }
      willOverlapSv.value = Number(event?.nativeEvent?.softInputHeight || 0) > 0;
      imeVisibleSv.value = true;
      setIsKeyboardOpen(true);
      setShouldHideActionButtons(true);
      perfLog('avoidsoftinput:shown', {
        softInputHeight: softInputHeightRef.current,
      });
    },
    [imeVisibleSv, perfLog, willOverlapSv],
  );

  const handleSoftInputHidden = useCallback(() => {
    imeOverlapSv.value = 0;
    imeBottomSv.value = 0;
    imeVisibleSv.value = false;
    willOverlapSv.value = false;
    setSoftInputHeight(0);
    setIsKeyboardOpen(false);
    setShouldHideActionButtons(false);
    // Guarantee Android TextInput never stays in phantom focus after Back/swipe IME dismissal,
    // so subsequent Reply/tap focus() always reopens the keyboard cleanly.
    chatInputRef.current?.blur?.();
    perfLog('avoidsoftinput:hidden', {
      softInputHeight: softInputHeightRef.current,
    });
  }, [chatInputRef, imeBottomSv, imeOverlapSv, imeVisibleSv, perfLog, willOverlapSv]);

  const resetKeyboardLayout = useCallback(() => {
    pendingFocusAfterWindowGainRef.current = false;
    imeOverlapSv.value = 0;
    imeBottomSv.value = 0;
    imeVisibleSv.value = false;
    willOverlapSv.value = false;
    setSoftInputHeight(0);
    setIsKeyboardOpen(false);
    setShouldHideActionButtons(false);
    chatInputRef.current?.blur?.();
    Keyboard.dismiss();
  }, [chatInputRef, imeBottomSv, imeOverlapSv, imeVisibleSv, willOverlapSv]);

  const triggerCleanComposerFocus = useCallback(() => {
    if (chatInputRef.current?.isFocused?.()) {
      chatInputRef.current?.blur?.();
    }
    requestAnimationFrame(() => {
      chatInputRef.current?.focus?.();
    });
  }, [chatInputRef]);

  const focusComposer = useCallback(
    ({afterModalClose = false} = {}) => {
      if (afterModalClose) {
        if (Platform.OS === 'android') {
          pendingFocusAfterWindowGainRef.current = true;
          return;
        }
        InteractionManager.runAfterInteractions(() => {
          triggerCleanComposerFocus();
        });
        return;
      }
      pendingFocusAfterWindowGainRef.current = false;
      triggerCleanComposerFocus();
    },
    [triggerCleanComposerFocus],
  );

  const handleWindowFocusGain = useCallback(() => {
    if (!pendingFocusAfterWindowGainRef.current) {
      return;
    }
    pendingFocusAfterWindowGainRef.current = false;
    triggerCleanComposerFocus();
  }, [triggerCleanComposerFocus]);

  const handleInputTouchStart = useCallback(() => {
    inputTapAtRef.current = Date.now();
  }, [inputTapAtRef]);

  const handleInputFocus = useCallback(() => {
    // On Android, ImeComposerContainerView's WindowInsets callbacks are the SSOT for IME visibility.
    // Setting hidden/open flags solely from View focus hides Paid/Get if a Dialog blocks showSoftInput.
    if (Platform.OS === 'ios') {
      setIsKeyboardOpen(true);
      setShouldHideActionButtons(true);
    }
  }, []);

  const handleInputBlur = useCallback(() => {
    perfLog('chat-input:blur', {
      inputFocused: Boolean(chatInputRef.current?.isFocused?.()),
    });
  }, [chatInputRef, perfLog]);

  // Drives real flex layout space BELOW ChatComposer (OUTSIDE FlatList):
  // - Closed: insetsBottom so composer clears Android navigation bar.
  // - Android 16 edge-to-edge open: imeBottomSv (from screen bottom to keyboard top).
  // - Android <=12 adjustResize open (imeOverlapSv === 0 while imeVisibleSv === true): 0.
  const animatedKeyboardSpacerStyle = useAnimatedStyle(() => {
    if (imeOverlapSv.value > 0) {
      return {height: Math.max(insetsBottomSv.value, imeBottomSv.value)};
    }
    if (imeVisibleSv.value && !willOverlapSv.value) {
      return {height: 0};
    }
    return {height: insetsBottomSv.value};
  });

  return {
    chatInputAvoidOffset: Platform.OS === 'android' ? 0 : 0,
    isKeyboardOpen,
    shouldHideActionButtons,
    softInputHeight,
    animatedKeyboardSpacerStyle,
    setShouldHideActionButtons,
    setSoftInputHeight,
    handleInputBlur,
    handleInputFocus,
    handleInputTouchStart,
    handleSoftInputProgress,
    handleSoftInputHeightChange,
    handleSoftInputHidden,
    handleSoftInputShown,
    handleWindowFocusGain,
    focusComposer,
    resetKeyboardLayout,
    isAppUser,
  };
};

export default useChatComposerLayout;
