import React from 'react';
import {StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '../../context/ThemeContext';
import {spacing} from '../../utils/theme';
import AppModal from '../ui/AppModal';

const parseEditHistoryList = raw => {
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const MessageDetailsModal = ({
  message,
  currentUserId,
  contactName,
  formatDateLabel,
  formatTimeLabel,
  styles,
  onClose,
}) => {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  if (!message) {
    return null;
  }

  const editHistory = parseEditHistoryList(message.edit_history);

  return (
    <AppModal visible={Boolean(message)} onRequestClose={onClose}>
      <View style={styles.optionsOverlay}>
        <TouchableOpacity
          style={styles.optionsOverlayTouchable}
          activeOpacity={1}
          onPress={onClose}
        />
        <View
          style={[
            styles.optionsContainer,
            {paddingBottom: Math.max(spacing.md, insets.bottom + spacing.xs)},
          ]}>
          <View style={styles.optionsHeader}>
            <Text style={styles.optionsTitle}>Message Details</Text>
          </View>
          <View style={localStyles.body}>
            <View style={localStyles.row}>
              <Text style={[localStyles.label, {color: colors.text.secondary}]}>From</Text>
              <Text style={[localStyles.value, {color: colors.text.primary}]}>
                {String(message.sender_id || '') === String(currentUserId || '')
                  ? 'You'
                  : contactName}
              </Text>
            </View>
            <View style={localStyles.row}>
              <Text style={[localStyles.label, {color: colors.text.secondary}]}>Type</Text>
              <Text style={[localStyles.value, {color: colors.text.primary}]}>
                {String(message.message_type || 'text').toUpperCase()}
              </Text>
            </View>
            <View style={localStyles.row}>
              <Text style={[localStyles.label, {color: colors.text.secondary}]}>Sent</Text>
              <Text style={[localStyles.value, {color: colors.text.primary}]}>
                {`${formatDateLabel(message.timestamp)} · ${formatTimeLabel(message.timestamp)}`}
              </Text>
            </View>
            <View style={localStyles.row}>
              <Text style={[localStyles.label, {color: colors.text.secondary}]}>Status</Text>
              <Text style={[localStyles.value, {color: colors.text.primary}]}>
                {String(message.delivery_status || 'sent').toUpperCase()}
              </Text>
            </View>
            {String(message.message_type || '').toLowerCase() === 'voice' ? (
              <>
                <View style={localStyles.row}>
                  <Text style={[localStyles.label, {color: colors.text.secondary}]}>
                    Play started
                  </Text>
                  <Text style={[localStyles.value, {color: colors.text.primary}]}>
                    {Number(message.play_started_at) > 0
                      ? `${formatDateLabel(message.play_started_at)} · ${formatTimeLabel(message.play_started_at)}`
                      : 'Not yet'}
                  </Text>
                </View>
                <View style={localStyles.row}>
                  <Text style={[localStyles.label, {color: colors.text.secondary}]}>
                    Played fully
                  </Text>
                  <Text style={[localStyles.value, {color: colors.text.primary}]}>
                    {Number(message.play_completed_at) > 0
                      ? `${formatDateLabel(message.play_completed_at)} · ${formatTimeLabel(message.play_completed_at)}`
                      : 'Not yet'}
                  </Text>
                </View>
              </>
            ) : null}
            {editHistory.length > 0 ? (
              <View style={localStyles.row}>
                <Text style={[localStyles.label, {color: colors.text.secondary}]}>Edited</Text>
                <Text style={[localStyles.value, {color: colors.text.primary}]}>
                  {`${editHistory.length} time${editHistory.length > 1 ? 's' : ''}`}
                </Text>
              </View>
            ) : null}
            {message.reply_to_message_id ? (
              <View style={[localStyles.row, localStyles.replyRow]}>
                <Text style={[localStyles.label, {color: colors.text.secondary}]}>Reply to</Text>
                <Text
                  style={[localStyles.replyValue, {color: colors.text.primary}]}
                  numberOfLines={2}>
                  {message.reply_to_text || message.reply_to_message_type || 'Message'}
                </Text>
              </View>
            ) : null}
          </View>
          <TouchableOpacity
            style={[styles.optionButton, styles.optionButtonCancel]}
            onPress={onClose}>
            <View style={styles.optionItemRow}>
              <Icon name="close" size={20} color={colors.text.secondary} />
              <Text style={styles.optionTextCancel}>Close</Text>
            </View>
          </TouchableOpacity>
        </View>
      </View>
    </AppModal>
  );
};

const localStyles = StyleSheet.create({
  body: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    gap: 10,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  replyRow: {
    gap: 12,
  },
  label: {
    fontSize: 13,
  },
  value: {
    fontSize: 13,
    fontWeight: '600',
  },
  replyValue: {
    fontSize: 13,
    flex: 1,
    textAlign: 'right',
  },
});

export default React.memo(MessageDetailsModal);
