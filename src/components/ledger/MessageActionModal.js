import React from 'react';
import {Text, TouchableOpacity, View} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '../../context/ThemeContext';
import {spacing} from '../../utils/theme';
import {toMediaFileUri} from '../../services/mediaStorageService';
import AppModal from '../ui/AppModal';

const MessageActionModal = ({
  message,
  currentUserId,
  previewText = '',
  canReply = true,
  canEditAllowed = true,
  styles,
  onClose,
  onReply,
  onViewPhoto,
  onToggleVoice,
  onCopy,
  onEdit,
  onDetails,
  onDelete,
}) => {
  const {colors} = useTheme();
  const insets = useSafeAreaInsets();
  if (!message) {
    return null;
  }

  const messageType = String(message.message_type || 'text').toLowerCase();
  const isOwnMessage = String(message.sender_id || '') === String(currentUserId || '');
  const trimmedText = String(message.message_text || '').trim();
  const canEdit =
    canEditAllowed && isOwnMessage && (messageType === 'text' || messageType === 'image');
  const canCopy =
    messageType === 'text' ||
    messageType === 'parchii' ||
    (messageType === 'image' && Boolean(trimmedText) && trimmedText !== 'Photo');
  const imageFileUri = messageType === 'image' ? toMediaFileUri(message.image_uri) : '';
  const hasVoiceAudio = messageType === 'voice' && Boolean(String(message.image_uri || '').trim());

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
            <Text style={styles.optionsTitle} numberOfLines={1}>
              {previewText || 'Message Options'}
            </Text>
          </View>

          {canReply && onReply ? (
            <TouchableOpacity style={styles.optionButton} onPress={onReply}>
              <View style={styles.optionItemRow}>
                <Icon name="arrow-undo-outline" size={20} color={colors.text.primary} />
                <Text style={styles.optionText}>Reply</Text>
              </View>
            </TouchableOpacity>
          ) : null}

          {imageFileUri && onViewPhoto ? (
            <TouchableOpacity
              style={styles.optionButton}
              onPress={() => onViewPhoto(imageFileUri)}>
              <View style={styles.optionItemRow}>
                <Icon name="image-outline" size={20} color={colors.text.primary} />
                <Text style={styles.optionText}>View Photo</Text>
              </View>
            </TouchableOpacity>
          ) : null}

          {hasVoiceAudio && onToggleVoice ? (
            <TouchableOpacity style={styles.optionButton} onPress={onToggleVoice}>
              <View style={styles.optionItemRow}>
                <Icon name="play-circle-outline" size={20} color={colors.text.primary} />
                <Text style={styles.optionText}>Play / Pause Voice</Text>
              </View>
            </TouchableOpacity>
          ) : null}

          {canCopy ? (
            <TouchableOpacity style={styles.optionButton} onPress={onCopy}>
              <View style={styles.optionItemRow}>
                <Icon name="copy-outline" size={20} color={colors.text.primary} />
                <Text style={styles.optionText}>Copy</Text>
              </View>
            </TouchableOpacity>
          ) : null}

          {canEdit ? (
            <TouchableOpacity style={styles.optionButton} onPress={onEdit}>
              <View style={styles.optionItemRow}>
                <Icon name="create-outline" size={20} color={colors.text.primary} />
                <Text style={styles.optionText}>
                  {messageType === 'image'
                    ? trimmedText && trimmedText !== 'Photo'
                      ? 'Edit Caption'
                      : 'Add Caption'
                    : 'Edit Message'}
                </Text>
              </View>
            </TouchableOpacity>
          ) : null}

          <TouchableOpacity style={styles.optionButton} onPress={onDetails}>
            <View style={styles.optionItemRow}>
              <Icon name="information-circle-outline" size={20} color={colors.text.primary} />
              <Text style={styles.optionText}>Details / Info</Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity style={[styles.optionButton, styles.optionDelete]} onPress={onDelete}>
            <View style={styles.optionItemRow}>
              <Icon name="trash-outline" size={20} color={colors.error} />
              <Text style={[styles.optionText, styles.optionDeleteText]}>Delete</Text>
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
        </View>
      </View>
    </AppModal>
  );
};

export default React.memo(MessageActionModal);
