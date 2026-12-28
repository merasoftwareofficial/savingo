import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {fontSize, fontWeight, spacing} from '../utils/theme';
import {useTheme} from '../context/ThemeContext';
import AppModal from './ui/AppModal';

const EditRemarkModalSheet = ({
  visible,
  onClose,
  value,
  onChangeText,
  onSave,
  loading = false,
  multiline = true,
  title = 'Edit Remark',
  placeholder = 'Remark',
  saveLabel = 'Save',
  autoFocus = true,
}) => {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  const slideAnim = useRef(new Animated.Value(0)).current;
  const inputRef = useRef(null);
  const wasVisibleRef = useRef(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const styles = React.useMemo(() => createStyles(colors), [colors]);

  useEffect(() => {
    if (!visible) {
      return undefined;
    }
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, event => {
      const nextHeight = Math.max(0, Math.round(event?.endCoordinates?.height || 0));
      setKeyboardHeight(nextHeight);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  useEffect(() => {
    if (!visible) {
      if (wasVisibleRef.current) {
        wasVisibleRef.current = false;
        inputRef.current?.blur?.();
        Keyboard.dismiss();
      }
      slideAnim.setValue(0);
      setKeyboardHeight(0);
      return;
    }

    wasVisibleRef.current = true;
    Animated.timing(slideAnim, {
      toValue: 1,
      duration: 200,
      useNativeDriver: true,
    }).start();
  }, [visible, slideAnim]);

  useEffect(
    () => () => {
      if (wasVisibleRef.current) {
        wasVisibleRef.current = false;
        Keyboard.dismiss();
      }
    },
    [],
  );

  const handleModalShow = useCallback(() => {
    if (!autoFocus) {
      return;
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        inputRef.current?.focus?.();
      });
    });
  }, [autoFocus]);

  const handleClose = useCallback(() => {
    inputRef.current?.blur?.();
    Keyboard.dismiss();
    onClose?.();
  }, [onClose]);

  const sheetAnimatedStyle = {
    transform: [
      {
        translateY: slideAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [260, 0],
        }),
      },
    ],
  };

  if (!visible) {
    return null;
  }

  return (
    <AppModal
      visible={visible}
      onShow={handleModalShow}
      onRequestClose={handleClose}>
      <View
        style={[
          styles.modalOverlay,
          keyboardHeight > 0 && {paddingBottom: keyboardHeight},
        ]}>
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={handleClose}
        />
        <Animated.View
          style={[
            styles.modalSheet,
            {paddingBottom: Math.max(spacing.xl, insets.bottom + spacing.md)},
            sheetAnimatedStyle,
          ]}>
          <View style={styles.modalHandle} />
          <Text style={styles.modalTitle}>{title}</Text>
          <TextInput
            ref={inputRef}
            style={styles.modalTextInput}
            placeholder={placeholder}
            placeholderTextColor={colors.text.light}
            value={value}
            onChangeText={onChangeText}
            editable={!loading}
            multiline={multiline}
          />
          <TouchableOpacity
            style={[styles.modalAddButton, loading && styles.buttonDisabled]}
            onPress={onSave}
            disabled={loading}>
            {loading ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <Text style={styles.modalAddButtonText}>{saveLabel}</Text>
            )}
          </TouchableOpacity>
        </Animated.View>
      </View>
    </AppModal>
  );
};

const createStyles = colors => StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: colors.overlay,
  },
  modalBackdrop: {
    flex: 1,
  },
  modalSheet: {
    backgroundColor: colors.modal,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    padding: spacing.md,
    paddingBottom: spacing.lg,
  },
  modalHandle: {
    alignSelf: 'center',
    width: 44,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    marginBottom: spacing.sm,
  },
  modalTitle: {
    fontSize: fontSize.large,
    fontWeight: fontWeight.semibold,
    color: colors.text.primary,
    marginBottom: spacing.sm,
  },
  modalTextInput: {
    backgroundColor: colors.input,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: 12,
    fontSize: fontSize.medium,
    color: colors.text.primary,
    marginBottom: spacing.md,
    minHeight: 72,
    maxHeight: 160,
    textAlignVertical: 'top',
  },
  modalAddButton: {
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 12,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  modalAddButtonText: {
    fontSize: fontSize.regular,
    fontWeight: fontWeight.bold,
    color: colors.onPrimary,
  },
});

export default EditRemarkModalSheet;
