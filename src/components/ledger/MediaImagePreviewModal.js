import React, {useMemo} from 'react';
import {Modal, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import ImageViewer from 'react-native-image-zoom-viewer';
import Icon from 'react-native-vector-icons/Ionicons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {fontSize, fontWeight, spacing} from '../../utils/theme';

const renderNoIndicator = () => null;

const MediaImagePreviewModal = ({visible, imageUri, title = 'Bill Photo', onClose}) => {
  const insets = useSafeAreaInsets();
  const resolvedUri = String(imageUri || '').trim();
  const imageUrls = useMemo(
    () => (resolvedUri ? [{url: resolvedUri}] : []),
    [resolvedUri],
  );

  if (!visible || !resolvedUri) {
    return null;
  }

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent
      animationType="fade"
      onRequestClose={onClose}>
      <View style={styles.container}>
        <ImageViewer
          imageUrls={imageUrls}
          enableSwipeDown
          onSwipeDown={onClose}
          saveToLocalByLongPress={false}
          renderIndicator={renderNoIndicator}
          backgroundColor="rgba(0, 0, 0, 0.96)"
        />
        <View style={[styles.header, {paddingTop: insets.top + spacing.sm}]}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          <TouchableOpacity
            style={styles.closeButton}
            onPress={onClose}
            hitSlop={{top: 10, bottom: 10, left: 10, right: 10}}>
            <Icon name="close" size={24} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#000000',
  },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  title: {
    color: '#FFFFFF',
    fontSize: fontSize.md,
    fontWeight: fontWeight.semibold,
    flex: 1,
    marginRight: spacing.md,
  },
  closeButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default React.memo(MediaImagePreviewModal);
