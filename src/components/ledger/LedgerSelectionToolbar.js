import React from 'react';
import {Text, TouchableOpacity, View} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {useTheme} from '../../context/ThemeContext';

const LedgerSelectionToolbar = ({
  styles,
  selectionType,
  selectedCount,
  allSelected = false,
  syncingSelectedEntry = false,
  onClearSelection,
  onToggleSelectAll,
  onSyncSelected,
  onCopySelected,
  onDeleteSelected,
  showMoreAction = false,
  onMorePress,
}) => {
  const {colors} = useTheme();
  const showSyncAction = selectionType === 'transaction';
  return (
    <>
    <TouchableOpacity
      style={styles.backButton}
      onPress={onClearSelection}
      accessibilityRole="button"
      accessibilityLabel="Cancel selection">
      <Icon name="close" size={24} color={colors.headerIcon} />
    </TouchableOpacity>
    <Text style={styles.selectionHeaderTitle} numberOfLines={1}>
      {`${selectedCount} selected`}
    </Text>
    <View style={styles.selectionHeaderActions}>
      <TouchableOpacity
        style={styles.selectionHeaderActionButton}
        onPress={onToggleSelectAll}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={allSelected ? 'Deselect all' : 'Select all'}>
        <Icon
          name="checkmark-done-outline"
          size={22}
          color={allSelected ? colors.primary : colors.headerIcon}
        />
      </TouchableOpacity>
      {showSyncAction ? (
        <TouchableOpacity
          style={styles.selectionHeaderActionButton}
          onPress={onSyncSelected}
          disabled={selectedCount === 0 || syncingSelectedEntry}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="Sync selected entries">
          <Icon
            name="sync-outline"
            size={21}
            color={
              selectedCount > 0 && !syncingSelectedEntry
                ? colors.headerIcon
                : colors.text.light
            }
          />
        </TouchableOpacity>
      ) : null}
      <TouchableOpacity
        style={styles.selectionHeaderActionButton}
        onPress={onCopySelected}
        disabled={selectedCount === 0}
        activeOpacity={0.8}>
        <Icon
          name="copy-outline"
          size={22}
          color={selectedCount > 0 ? colors.headerIcon : colors.text.light}
        />
      </TouchableOpacity>
      <TouchableOpacity
        style={styles.selectionHeaderActionButton}
        onPress={onDeleteSelected}
        disabled={selectedCount === 0}
        activeOpacity={0.8}>
        <Icon
          name="trash-outline"
          size={22}
          color={selectedCount > 0 ? colors.error : colors.text.light}
        />
      </TouchableOpacity>
      {showMoreAction && onMorePress ? (
        <TouchableOpacity
          style={styles.selectionHeaderActionButton}
          onPress={onMorePress}
          disabled={selectedCount === 0}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityLabel="More actions">
          <Icon
            name="ellipsis-vertical"
            size={20}
            color={selectedCount > 0 ? colors.headerIcon : colors.text.light}
          />
        </TouchableOpacity>
      ) : null}
    </View>
    </>
  );
};

export default LedgerSelectionToolbar;
