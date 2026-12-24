import React from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {spacing} from '../utils/theme';
import AppModal from './ui/AppModal';

const RenameAccountModal = ({
  visible,
  value,
  onChange,
  onSave,
  onClose,
  loading,
  inputRef,
  styles,
}) => {
  const insets = useSafeAreaInsets();
  return (
    <AppModal
      visible={visible}
      onRequestClose={onClose}>
      <View style={styles.modalOverlay}>
        <TouchableOpacity
          style={styles.modalBackdrop}
          activeOpacity={1}
          onPress={onClose}
        />
        <View style={[styles.modalSheet, {paddingBottom: Math.max(spacing.lg, insets.bottom + spacing.sm)}]}>
          <View style={styles.modalHandle} />
          <Text style={styles.modalTitle}>Rename Account</Text>
          <TextInput
            style={styles.modalTextInput}
            placeholder="Account name"
            value={value}
            onChangeText={onChange}
            editable={!loading}
            showSoftInputOnFocus
            ref={inputRef}
          />
          <TouchableOpacity
            style={[styles.modalAddButton, loading && styles.buttonDisabled]}
            onPress={onSave}
            disabled={loading}>
            {loading ? (
              <ActivityIndicator color={styles.modalAddButtonText.color} />
            ) : (
              <Text style={styles.modalAddButtonText}>Save</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </AppModal>
  );
};

export default RenameAccountModal;
