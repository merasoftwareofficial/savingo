import React, {useCallback, useEffect, useMemo, useRef} from 'react';
import {View, Text, TouchableOpacity, StyleSheet} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {spacing, fontSize, fontWeight} from '../utils/theme';
import {useTheme} from '../context/ThemeContext';
import AppModal from './ui/AppModal';

const AUTO_DISMISS_MS = 5000;

const SupportNotePopup = ({visible, onDone}) => {
  const {colors} = useTheme();
  const handledRef = useRef(false);

  const finish = useCallback(() => {
    if (handledRef.current) {
      return;
    }
    handledRef.current = true;
    onDone?.();
  }, [onDone]);

  useEffect(() => {
    if (!visible) {
      handledRef.current = false;
      return undefined;
    }
    handledRef.current = false;
    const timer = setTimeout(finish, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [visible, finish]);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        overlay: {
          flex: 1,
          backgroundColor: colors.overlay,
          justifyContent: 'center',
          alignItems: 'center',
          paddingHorizontal: spacing.lg,
        },
        card: {
          width: '100%',
          backgroundColor: colors.card,
          borderRadius: 20,
          paddingHorizontal: spacing.lg,
          paddingTop: spacing.lg,
          paddingBottom: spacing.md,
          alignItems: 'center',
          elevation: 8,
          shadowColor: colors.shadow,
          shadowOffset: {width: 0, height: 4},
          shadowOpacity: 0.18,
          shadowRadius: 10,
        },
        iconWrap: {
          width: 48,
          height: 48,
          borderRadius: 24,
          backgroundColor: colors.primarySoft,
          alignItems: 'center',
          justifyContent: 'center',
          marginBottom: spacing.sm,
        },
        title: {
          fontSize: fontSize.regular,
          fontWeight: fontWeight.semibold,
          color: colors.text.primary,
          marginBottom: spacing.xs,
          textAlign: 'center',
        },
        message: {
          fontSize: fontSize.medium,
          color: colors.text.secondary,
          textAlign: 'center',
          lineHeight: 21,
          marginBottom: spacing.md,
        },
        boldPath: {
          color: colors.text.primary,
          fontWeight: fontWeight.semibold,
        },
        gotItBtn: {
          minWidth: 120,
          paddingVertical: 10,
          paddingHorizontal: spacing.lg,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: 'center',
        },
        gotItText: {
          fontSize: fontSize.medium,
          fontWeight: fontWeight.semibold,
          color: colors.onPrimary,
        },
      }),
    [colors],
  );

  return (
    <AppModal
      visible={Boolean(visible)}
      animationType="fade"
      onRequestClose={finish}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.iconWrap}>
            <Icon name="mail-outline" size={24} color={colors.primary} />
          </View>
          <Text style={styles.title}>Always Happy to Help</Text>
          <Text style={styles.message}>
            If you ever face any issue, feel free to contact us at{' '}
            <Text style={styles.boldPath}>More → Email Support</Text>.
          </Text>
          <TouchableOpacity
            style={styles.gotItBtn}
            onPress={finish}
            activeOpacity={0.85}>
            <Text style={styles.gotItText}>Got it</Text>
          </TouchableOpacity>
        </View>
      </View>
    </AppModal>
  );
};

export default SupportNotePopup;
