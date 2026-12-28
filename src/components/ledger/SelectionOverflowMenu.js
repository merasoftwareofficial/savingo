import React from 'react';
import {Text, TouchableOpacity, View} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '../../context/ThemeContext';
import {spacing} from '../../utils/theme';
import DropdownPopup from '../ui/popups/DropdownPopup';

const SelectionOverflowMenu = ({
  visible,
  selectedCount,
  canReply = true,
  canEditSingle = false,
  styles,
  onClose,
  onReply,
  onEdit,
  onDetails,
  onCopy,
  onDelete,
}) => {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <DropdownPopup
      visible={visible}
      onClose={onClose}
      cardStyle={[
        styles.menuCard,
        {
          width: 184,
          top: spacing.sm + insets.top + 48,
          right: spacing.md,
        },
      ]}>
      {selectedCount === 1 ? (
        <>
          {canReply && onReply ? (
            <>
              <TouchableOpacity style={styles.menuRow} onPress={onReply}>
                <View style={styles.menuItemLeft}>
                  <Icon name="arrow-undo-outline" size={20} color={colors.text.primary} />
                  <Text style={styles.menuRowLabel}>Reply</Text>
                </View>
              </TouchableOpacity>
              <View style={styles.menuDivider} />
            </>
          ) : null}
          {canEditSingle ? (
            <>
              <TouchableOpacity style={styles.menuRow} onPress={onEdit}>
                <View style={styles.menuItemLeft}>
                  <Icon name="create-outline" size={20} color={colors.text.primary} />
                  <Text style={styles.menuRowLabel}>Edit</Text>
                </View>
              </TouchableOpacity>
              <View style={styles.menuDivider} />
            </>
          ) : null}
          <TouchableOpacity style={styles.menuRow} onPress={onDetails}>
            <View style={styles.menuItemLeft}>
              <Icon name="information-circle-outline" size={20} color={colors.text.primary} />
              <Text style={styles.menuRowLabel}>Details / Info</Text>
            </View>
          </TouchableOpacity>
          <View style={styles.menuDivider} />
        </>
      ) : null}
      <TouchableOpacity style={styles.menuRow} onPress={onCopy}>
        <View style={styles.menuItemLeft}>
          <Icon name="copy-outline" size={20} color={colors.text.primary} />
          <Text style={styles.menuRowLabel}>Copy</Text>
        </View>
      </TouchableOpacity>
      <View style={styles.menuDivider} />
      <TouchableOpacity style={styles.menuRow} onPress={onDelete}>
        <View style={styles.menuItemLeft}>
          <Icon name="trash-outline" size={20} color={colors.error} />
          <Text style={[styles.menuRowLabel, {color: colors.error}]}>Delete</Text>
        </View>
      </TouchableOpacity>
    </DropdownPopup>
  );
};

export default React.memo(SelectionOverflowMenu);
