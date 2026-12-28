import React, {useEffect, useRef} from 'react';
import {Animated, Text, TouchableOpacity, View} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '../../context/ThemeContext';
import {spacing} from '../../utils/theme';
import AppModal from '../ui/AppModal';

const LedgerEntryOptionsModal = ({
  visible,
  transaction,
  formattedAmountLabel,
  canEditAmount,
  canEditRemark,
  canDelete,
  isCreatorRestricted,
  styles,
  onClose,
  onEditAmount,
  onEditRemark,
  onDelete,
  onShowAmountRestrictedWarning,
  onShowRemarkRestrictedWarning,
}) => {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const contentTranslateY = useRef(new Animated.Value(300)).current;

  useEffect(() => {
    if (!visible) {
      overlayOpacity.setValue(0);
      contentTranslateY.setValue(300);
      return;
    }
    overlayOpacity.setValue(0);
    contentTranslateY.setValue(300);
    Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.timing(contentTranslateY, {
        toValue: 0,
        duration: 220,
        useNativeDriver: true,
      }),
    ]).start();
  }, [contentTranslateY, overlayOpacity, visible]);

  if (!visible || !transaction) {
    return null;
  }

  return (
    <AppModal visible={visible} onRequestClose={onClose}>
      <Animated.View style={[styles.optionsOverlay, {opacity: overlayOpacity}]}>
        <TouchableOpacity
          style={styles.optionsOverlayTouchable}
          activeOpacity={1}
          onPress={onClose}
        />
        <Animated.View
          style={[
            styles.optionsContainer,
            {paddingBottom: Math.max(spacing.md, insets.bottom + spacing.xs)},
            {transform: [{translateY: contentTranslateY}]},
          ]}>
          <View style={styles.optionsHeader}>
            <Text style={styles.optionsTitle}>
              {formattedAmountLabel ? `Options for ${formattedAmountLabel}` : 'Options'}
            </Text>
          </View>

          <View style={styles.optionRowWithWarning}>
            <TouchableOpacity
              style={[
                styles.optionButton,
                styles.optionButtonTightRight,
                !canEditAmount && styles.optionButtonDisabled,
              ]}
              disabled={!canEditAmount}
              onPress={onEditAmount}>
              <View style={styles.optionItemRow}>
                <Icon
                  name="create-outline"
                  size={20}
                  color={canEditAmount ? colors.text.primary : colors.text.light}
                />
                <Text
                  style={[
                    styles.optionText,
                    !canEditAmount && styles.optionTextDisabled,
                  ]}>
                  Edit Amount
                </Text>
              </View>
            </TouchableOpacity>
            {!canEditAmount && isCreatorRestricted ? (
              <TouchableOpacity
                style={styles.optionWarningButton}
                onPress={onShowAmountRestrictedWarning}
                hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
                <Icon name="information-circle" size={18} color={colors.warning} />
              </TouchableOpacity>
            ) : null}
          </View>

          <View style={styles.optionRowWithWarning}>
            <TouchableOpacity
              style={[
                styles.optionButton,
                styles.optionButtonTightRight,
                !canEditRemark && styles.optionButtonDisabled,
              ]}
              disabled={!canEditRemark}
              onPress={onEditRemark}>
              <View style={styles.optionItemRow}>
                <Icon
                  name="chatbubble-ellipses-outline"
                  size={20}
                  color={canEditRemark ? colors.text.primary : colors.text.light}
                />
                <Text
                  style={[
                    styles.optionText,
                    !canEditRemark && styles.optionTextDisabled,
                  ]}>
                  Edit Remark
                </Text>
              </View>
            </TouchableOpacity>
            {!canEditRemark && isCreatorRestricted ? (
              <TouchableOpacity
                style={styles.optionWarningButton}
                onPress={onShowRemarkRestrictedWarning}
                hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
                <Icon name="information-circle" size={18} color={colors.warning} />
              </TouchableOpacity>
            ) : null}
          </View>

          <TouchableOpacity
            style={[
              styles.optionButton,
              styles.optionDelete,
              !canDelete && styles.optionButtonDisabled,
            ]}
            disabled={!canDelete}
            onPress={onDelete}>
            <View style={styles.optionItemRow}>
              <Icon
                name="trash-outline"
                size={20}
                color={canDelete ? colors.error : colors.text.light}
              />
              <Text
                style={[
                  styles.optionText,
                  styles.optionDeleteText,
                  !canDelete && styles.optionTextDisabled,
                ]}>
                Delete Entry
                {Number(transaction?.is_deleted) === 1 ? ' (Remove from my phone)' : ''}
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.optionButton, styles.optionButtonCancel]}
            onPress={onClose}>
            <View style={styles.optionItemRow}>
              <Icon name="close" size={20} color={colors.text.secondary} />
              <Text style={styles.optionTextCancel}>Cancel</Text>
            </View>
          </TouchableOpacity>
        </Animated.View>
      </Animated.View>
    </AppModal>
  );
};

export default React.memo(LedgerEntryOptionsModal);
