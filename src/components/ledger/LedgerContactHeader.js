import React, {useEffect, useState} from 'react';
import {Image, Text, TouchableOpacity, View} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {useTheme} from '../../context/ThemeContext';
import ManualBackupButton from '../ManualBackupButton';

const LedgerContactHeader = ({
  styles,
  onBackPress,
  onProfilePress,
  headerAvatarUri,
  headerInitial,
  contactName,
  headerPhone,
}) => {
  const {colors} = useTheme();
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    setAvatarFailed(false);
  }, [headerAvatarUri]);

  return (
  <>
    <TouchableOpacity style={styles.backButton} onPress={onBackPress}>
      <Icon name="chevron-back" size={22} color={colors.headerIcon} />
    </TouchableOpacity>
    <TouchableOpacity
      style={styles.headerIdentity}
      activeOpacity={0.8}
      onPress={onProfilePress}>
      <View style={styles.headerAvatar}>
        {headerAvatarUri && !avatarFailed ? (
          <Image
            source={{uri: headerAvatarUri}}
            style={styles.headerAvatarImage}
            resizeMode="cover"
            onError={() => setAvatarFailed(true)}
          />
        ) : (
          <Text style={styles.headerAvatarText}>{headerInitial}</Text>
        )}
      </View>
      <View style={styles.headerTitleBlock}>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {contactName}
        </Text>
        {headerPhone ? (
          <Text style={styles.headerSubtitle} numberOfLines={1}>
            {headerPhone}
          </Text>
        ) : null}
      </View>
    </TouchableOpacity>
    <ManualBackupButton
      iconColor={colors.headerIcon}
      iconSize={21}
      style={styles.backupButton}
      iconWrapperStyle={styles.backupIconWrapper}
      spinnerStyle={styles.backupSpinner}
    />
  </>
  );
};

export default React.memo(LedgerContactHeader);
