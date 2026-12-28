import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Image,
  ActivityIndicator,
} from 'react-native';
import auth from '@react-native-firebase/auth';
import {spacing, fontSize, fontWeight, radius} from '../utils/theme';
import {calculateContactBalance} from '../services/ledgerDatabase';
import {batchSearchUsers, getUserById} from '../services/userProfileService';
import {
  applyLocalBlockedState,
  blockContactUser,
  isUserBlocked,
  subscribeBlockChanges,
  unblockContactUser,
} from '../services/blockedUserService';
import {useTheme} from '../context/ThemeContext';
import {useAppAlert} from '../context/AppAlertContext';
import {useToast} from '../hooks/useToast';
import {useCurrencySymbol} from '../hooks/useCurrencySymbol';
import PageHeader from '../components/ui/PageHeader';
import Card from '../components/ui/Card';
import ListRow from '../components/ui/ListRow';
import SectionHeader from '../components/ui/SectionHeader';
import MediaImagePreviewModal from '../components/ledger/MediaImagePreviewModal';

const formatDob = value => {
  if (!value) {
    return '';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const formatGender = value => {
  const raw = String(value || '').trim();
  if (!raw) {
    return '';
  }
  return raw === 'Other' ? 'Prefer not to say' : raw;
};

const ContactProfileScreen = ({route, navigation}) => {
  const {colors} = useTheme();
  const {showAlert} = useAppAlert();
  const {showToast} = useToast();
  const currencySymbol = useCurrencySymbol();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const {
    contact = {},
    contactName = 'Contact',
    phone = '',
    bio: initialBio = '',
    userId = '',
    photoURL: initialPhotoURL = '',
    balance: initialBalance = null,
  } = route?.params || {};
  const initialPeerUid = String(userId || contact?.userId || '').trim();
  const [resolvedPeerUid, setResolvedPeerUid] = useState(initialPeerUid);
  const [isBlocked, setIsBlocked] = useState(() => isUserBlocked(initialPeerUid));
  const [blockLoading, setBlockLoading] = useState(false);

  const [profile, setProfile] = useState({
    displayName: String(contact?.displayName || contact?.savedName || contactName || '').trim(),
    username: String(contact?.username || '').trim(),
    phone: String(phone || contact?.phoneNumber || contact?.mobile || '').trim(),
    bio: String(initialBio || contact?.bio || '').trim(),
    occupation: String(contact?.occupation || '').trim(),
    gender: String(contact?.gender || '').trim(),
    dob: String(contact?.dob || '').trim(),
    photoURL: String(
      initialPhotoURL ||
        contact?.photoURL ||
        contact?.photo_url ||
        contact?.thumbnailPath ||
        '',
    ).trim(),
  });
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [photoPreviewVisible, setPhotoPreviewVisible] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [summary, setSummary] = useState(
    initialBalance || {
      netBalance: 0,
      totalPaid: 0,
      totalGet: 0,
      transactionCount: 0,
    },
  );

  useEffect(() => {
    const recordId = String(contact?.recordID || '').trim();
    if (!recordId) {
      return;
    }
    const latest = calculateContactBalance(recordId);
    setSummary(latest);
  }, [contact?.recordID]);

  useEffect(() => {
    let active = true;

    const resolveProfile = async () => {
      const normalizedUserId = String(userId || contact?.userId || '').trim();
      const rawPhone = String(phone || contact?.phoneNumber || contact?.mobile || '').trim();
      if (!normalizedUserId && !rawPhone) {
        return;
      }

      if (active) {
        setLoadingProfile(true);
      }
      try {
        let resolved = null;
        if (normalizedUserId) {
          resolved = await getUserById(normalizedUserId, {forceRefresh: true});
        }

        if (!resolved && rawPhone) {
          const usersMap = await batchSearchUsers([rawPhone]);
          const users = Object.values(usersMap || {});
          resolved = users && users.length > 0 ? users[0] : null;
        }

        if (active && resolved) {
          const nextUid = String(
            resolved.firebaseUid || resolved.userId || normalizedUserId || '',
          ).trim();
          if (nextUid) {
            setResolvedPeerUid(nextUid);
            if (typeof resolved.isBlockedByMe === 'boolean') {
              applyLocalBlockedState(nextUid, resolved.isBlockedByMe);
              setIsBlocked(resolved.isBlockedByMe);
            } else {
              setIsBlocked(isUserBlocked(nextUid));
            }
          }
          setProfile(prev => ({
            displayName: String(
              resolved.displayName || resolved.display_name || resolved.name || prev.displayName || '',
            ).trim(),
            username: String(resolved.username || prev.username || '').trim(),
            phone: String(
              resolved.phoneNumber || resolved.phone_number || resolved.mobile || prev.phone || '',
            ).trim(),
            bio: String(resolved.bio || prev.bio || '').trim(),
            occupation: String(resolved.occupation || prev.occupation || '').trim(),
            gender: String(resolved.gender || prev.gender || '').trim(),
            dob: String(resolved.dob || prev.dob || '').trim(),
            photoURL: String(resolved.photoURL || resolved.photo_url || prev.photoURL || '').trim(),
          }));
        }
      } catch (error) {
        console.error('Failed to resolve contact profile:', error);
      } finally {
        if (active) {
          setLoadingProfile(false);
        }
      }
    };

    resolveProfile();
    return () => {
      active = false;
    };
  }, [userId, phone, contact?.userId, contact?.phoneNumber, contact?.mobile]);

  const totalLenDen = useMemo(
    () => Number(summary?.totalPaid || 0) + Number(summary?.totalGet || 0),
    [summary?.totalPaid, summary?.totalGet],
  );

  const displayName = String(contactName || profile.displayName || 'Contact').trim();
  const displayPhone = profile.phone;
  const avatarUri = profile.photoURL;
  const initial = (displayName.charAt(0) || '?').toUpperCase();
  const formattedDob = formatDob(profile.dob);
  const formattedGender = formatGender(profile.gender);

  useEffect(() => {
    setAvatarFailed(false);
  }, [avatarUri]);

  useEffect(() => {
    if (!resolvedPeerUid) {
      return undefined;
    }
    setIsBlocked(isUserBlocked(resolvedPeerUid));
    return subscribeBlockChanges(() => {
      setIsBlocked(isUserBlocked(resolvedPeerUid));
    });
  }, [resolvedPeerUid]);

  const selfUid = String(auth().currentUser?.uid || '').trim();
  const canToggleBlock = Boolean(resolvedPeerUid && resolvedPeerUid !== selfUid);

  const handleToggleBlock = useCallback(() => {
    if (!canToggleBlock || blockLoading) {
      return;
    }
    const nextBlocked = !isBlocked;
    showAlert({
      title: nextBlocked ? `Block ${displayName}?` : `Unblock ${displayName}?`,
      message: nextBlocked
        ? 'Blocked contacts cannot send you chat messages or sync entries. Your local ledger records remain safe.'
        : 'You will be able to chat and sync ledger entries with this contact again.',
      actions: [
        {text: 'Cancel', style: 'cancel'},
        {
          text: nextBlocked ? 'Block' : 'Unblock',
          style: nextBlocked ? 'destructive' : 'default',
          onPress: async () => {
            setBlockLoading(true);
            try {
              if (nextBlocked) {
                await blockContactUser(resolvedPeerUid);
                showToast(`${displayName} blocked`, 'success');
              } else {
                await unblockContactUser(resolvedPeerUid);
                showToast(`${displayName} unblocked`, 'success');
              }
            } catch (error) {
              showToast(
                error?.message || `Failed to ${nextBlocked ? 'block' : 'unblock'} contact`,
                'error',
              );
            } finally {
              setBlockLoading(false);
            }
          },
        },
      ],
    });
  }, [blockLoading, canToggleBlock, displayName, isBlocked, resolvedPeerUid, showAlert, showToast]);

  const infoRows = useMemo(() => {
    const rows = [];
    if (profile.username) {
      rows.push({key: 'username', icon: 'at-outline', title: 'Username', value: `@${profile.username}`});
    }
    if (displayPhone) {
      rows.push({key: 'phone', icon: 'call-outline', title: 'Phone', value: displayPhone});
    }
    if (profile.occupation) {
      rows.push({key: 'occupation', icon: 'briefcase-outline', title: 'Occupation', value: profile.occupation});
    }
    if (formattedGender) {
      rows.push({key: 'gender', icon: 'male-female-outline', title: 'Gender', value: formattedGender});
    }
    if (formattedDob) {
      rows.push({key: 'dob', icon: 'calendar-outline', title: 'Date of birth', value: formattedDob});
    }
    return rows;
  }, [profile.username, displayPhone, profile.occupation, formattedGender, formattedDob]);

  return (
    <View style={styles.container}>
      <PageHeader
        title="Contact Profile"
        onBackPress={() => navigation.goBack()}
      />

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}>
        <Card style={styles.identityCard}>
          <TouchableOpacity
            style={styles.avatar}
            activeOpacity={avatarUri && !avatarFailed ? 0.8 : 1}
            disabled={!avatarUri || avatarFailed}
            onPress={() => setPhotoPreviewVisible(true)}>
            {avatarUri && !avatarFailed ? (
              <Image
                source={{uri: avatarUri}}
                style={styles.avatarImage}
                resizeMode="cover"
                onError={() => setAvatarFailed(true)}
              />
            ) : (
              <Text style={styles.avatarText}>{initial}</Text>
            )}
          </TouchableOpacity>
          <Text style={styles.nameText}>{displayName}</Text>
          {profile.username ? (
            <Text style={styles.usernameText}>@{profile.username}</Text>
          ) : null}
          {displayPhone ? <Text style={styles.phoneText}>{displayPhone}</Text> : null}
          {loadingProfile ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={styles.loadingText}>Refreshing profile...</Text>
            </View>
          ) : null}
        </Card>

        <SectionHeader title="About" />
        <Card style={styles.bioCard}>
          <Text style={profile.bio ? styles.bioText : styles.bioPlaceholder}>
            {profile.bio || 'No bio available'}
          </Text>
        </Card>

        {infoRows.length > 0 ? (
          <>
            <SectionHeader title="Contact Details" />
            <Card padded={false} style={styles.groupCard}>
              {infoRows.map((row, index) => (
                <ListRow
                  key={row.key}
                  icon={row.icon}
                  title={row.title}
                  value={row.value}
                  divider={index < infoRows.length - 1}
                />
              ))}
            </Card>
          </>
        ) : null}

        <SectionHeader title="Transaction Summary" />
        <Card padded={false} style={styles.groupCard}>
          <ListRow
            icon="swap-horizontal-outline"
            title="Total Transaction Value"
            value={`${currencySymbol} ${totalLenDen.toLocaleString('en-IN')}`}
            divider
          />
          <ListRow
            icon="arrow-up-circle-outline"
            iconColor={colors.error}
            title="Total Paid"
            value={`${currencySymbol} ${Number(summary?.totalPaid || 0).toLocaleString('en-IN')}`}
            divider
          />
          <ListRow
            icon="arrow-down-circle-outline"
            iconColor={colors.success}
            title="Total Received"
            value={`${currencySymbol} ${Number(summary?.totalGet || 0).toLocaleString('en-IN')}`}
            divider
          />
          <ListRow
            icon="receipt-outline"
            title="Transactions"
            value={String(Number(summary?.transactionCount || 0))}
          />
        </Card>

        {canToggleBlock ? (
          <>
            <SectionHeader title="Privacy & Safety" />
            <Card padded={false} style={styles.groupCard}>
              <ListRow
                icon={isBlocked ? 'checkmark-circle-outline' : 'ban-outline'}
                iconColor={isBlocked ? colors.primary : colors.error}
                title={
                  blockLoading
                    ? 'Updating...'
                    : isBlocked
                      ? `Unblock ${displayName}`
                      : `Block ${displayName}`
                }
                subtitle={
                  isBlocked
                    ? 'Blocked — chat & entry sync paused'
                    : 'Stop receiving messages and syncs'
                }
                titleStyle={{color: isBlocked ? colors.primary : colors.error}}
                onPress={handleToggleBlock}
                disabled={blockLoading}
              />
            </Card>
          </>
        ) : null}
      </ScrollView>

      <MediaImagePreviewModal
        visible={photoPreviewVisible}
        imageUri={avatarUri}
        title={displayName}
        onClose={() => setPhotoPreviewVisible(false)}
      />
    </View>
  );
};

const createStyles = colors =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    content: {
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
      paddingBottom: spacing.xxl,
    },
    identityCard: {
      alignItems: 'center',
      paddingVertical: spacing.lg,
      paddingHorizontal: spacing.md,
      borderRadius: radius.lg,
      marginBottom: spacing.sm,
    },
    avatar: {
      width: 76,
      height: 76,
      borderRadius: 38,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: spacing.sm,
      overflow: 'hidden',
    },
    avatarImage: {
      width: '100%',
      height: '100%',
    },
    avatarText: {
      color: colors.onPrimary,
      fontSize: fontSize.xlarge || 26,
      fontWeight: fontWeight.bold,
    },
    nameText: {
      fontSize: fontSize.large,
      color: colors.text.primary,
      fontWeight: fontWeight.semibold,
      textAlign: 'center',
    },
    usernameText: {
      marginTop: 2,
      fontSize: fontSize.small,
      color: colors.primary,
      fontWeight: fontWeight.medium,
    },
    phoneText: {
      marginTop: 4,
      fontSize: fontSize.medium,
      color: colors.text.secondary,
    },
    loadingRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      marginTop: spacing.sm,
    },
    loadingText: {
      fontSize: fontSize.small,
      color: colors.text.secondary,
    },
    bioCard: {
      marginBottom: spacing.sm,
    },
    bioText: {
      fontSize: fontSize.medium,
      color: colors.text.primary,
      lineHeight: 20,
    },
    bioPlaceholder: {
      fontSize: fontSize.medium,
      color: colors.text.light,
      lineHeight: 20,
    },
    groupCard: {
      marginBottom: spacing.sm,
    },
  });

export default ContactProfileScreen;
