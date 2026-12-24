import React, {useState, useEffect, useMemo, useCallback, useRef} from 'react';
import {
  StyleSheet,
  TouchableOpacity,
  Text,
  View,
  InteractionManager,
  Platform,
  Vibration,
  useWindowDimensions,
} from 'react-native';
import {
  createNavigatorFactory,
  TabActions,
  TabRouter,
  useIsFocused,
  useNavigationBuilder,
} from '@react-navigation/native';
import {BottomTabBar} from '@react-navigation/bottom-tabs';
import Icon from 'react-native-vector-icons/Ionicons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

import DashboardStackNavigator from './DashboardStackNavigator';
import LedgerStackNavigator from './LedgerStackNavigator';
import DashboardScreen from '../screens/DashboardScreen';
import Header from '../components/Header';
import {spacing, fontSize, radius, typography} from '../utils/theme';
import {useTheme} from '../context/ThemeContext';
import {TabBarIcon, TabBarLabel} from '../components/ui/TabBarItem';
import {useSessionUser} from '../context/SessionUserContext';
import {
  DEFAULT_TAB_FALLBACK,
  DEFAULT_TAB_LEDGER,
  NEW_USER_TAB,
  getDefaultTabBadge,
  markDefaultTabHintSeen,
  normalizeStartupTabName,
  readDefaultTabPreference,
  recordLastUsedTab,
  registerOpenDayAndCheckHint,
  resolveTabForPreference,
  readLastUsedTab,
} from '../utils/defaultTabPreference';
import DefaultTabSheet from '../components/DefaultTabSheet';
import {getNotificationPermissionSnapshot} from '../services/chatNotificationV2Service';
import notifee from '@notifee/react-native';
import WelcomePopup from '../components/WelcomePopup';
import IntroSlides from '../components/IntroSlides';
import SupportNotePopup from '../components/SupportNotePopup';
import {TabPager} from '../components/TabSwipeSurface';
import TabSwipeHint from '../components/TabSwipeHint';
import {getTabSwipeHintKey} from '../utils/tabSwipe';
import {
  WELCOME_KIND_DEV_NOTE,
  WELCOME_KIND_INTRO,
  initWelcomePopup,
  markDevNoteShown,
  markIntroSeen,
  markSupportNoteSeen,
} from '../utils/welcomePopupManager';
import {perfLog, perfNow} from '../utils/perfLogger';
import {
  getAllContactBalances,
  getDistinctContactRecordIds,
} from '../services/ledgerDatabase';
import {ensureLedgerFeatureDatabasesReady} from '../services/dbLifecycleManager';
import {requiresProfileSetup} from '../utils/profileReadiness';

const InteractiveTabNavigator = ({
  initialRouteName,
  backBehavior,
  screenOptions,
  insets,
  pagerEnabled,
  onSwipeIndex,
  onSwipeBeyondEnd,
  children,
}) => {
  const {state, descriptors, navigation, NavigationContent} =
    useNavigationBuilder(TabRouter, {
      children,
      initialRouteName,
      backBehavior,
      screenOptions,
    });

  const pagerRoutes = useMemo(
    () => state.routes.filter(r => r.name !== 'More'),
    [state.routes],
  );
  const activeRouteName = state.routes[state.index]?.name;
  const pagerIndex = Math.max(
    0,
    pagerRoutes.findIndex(r => r.name === activeRouteName),
  );

  const handleSelectIndex = useCallback(
    idx => {
      const target = pagerRoutes[idx];
      if (!target) return;
      onSwipeIndex?.(target.name);
      navigation.dispatch(TabActions.jumpTo(target.name));
    },
    [pagerRoutes, onSwipeIndex, navigation],
  );

  return (
    <NavigationContent>
      <View style={{flex: 1}}>
        <TabPager
          pageCount={pagerRoutes.length}
          activeIndex={pagerIndex}
          enabled={pagerEnabled}
          onSelectIndex={handleSelectIndex}
          onSwipeBeyondEnd={onSwipeBeyondEnd}>
          {pagerRoutes.map(r => (
            <React.Fragment key={r.key}>
              {descriptors[r.key].render()}
            </React.Fragment>
          ))}
        </TabPager>
        <BottomTabBar
          state={state}
          descriptors={descriptors}
          navigation={navigation}
          insets={insets}
        />
      </View>
    </NavigationContent>
  );
};

const Tab = createNavigatorFactory(InteractiveTabNavigator)();

// Icon + label renderers shared by every tab (pill behind the active icon).
const tabVisuals = (icon, activeIcon, label) => ({
  tabBarIcon: ({color, focused}) => (
    <TabBarIcon focused={focused} name={icon} activeName={activeIcon} color={color} />
  ),
  tabBarLabel: ({color, focused}) => (
    <TabBarLabel focused={focused} label={label} color={color} />
  ),
});
const MoreTabPlaceholder = () => null;
const HOME_NOTIFICATION_PERMISSION_PROMPT_KEY = 'home.notificationPermissionPrompt.v1';

// Tab order in the bar (More is last) for pointing the shortcut hint arrow.
const HINT_TAB_ORDER = ['Dashboard', 'Accounts', DEFAULT_TAB_LEDGER];
const HINT_TAB_COUNT = 4;
const HINT_ARROW_SIZE = 14;

const MainTabNavigator = ({route, navigation}) => {
  const insets = useSafeAreaInsets();
  const {
    user: initialUser,
    showTutorial,
    initialTabOverride = '',
  } = route.params || {};
  const {colors} = useTheme();
  const {sessionUser, updateSessionUser} = useSessionUser();
  const user = sessionUser || initialUser || null;
  const [showHeader, setShowHeader] = useState(true);
  const [initialTab, setInitialTab] = useState(NEW_USER_TAB);
  const [defaultTabPreference, setDefaultTabPreference] = useState(DEFAULT_TAB_FALLBACK);
  const [activeTab, setActiveTab] = useState('');
  const [defaultTabSheetVisible, setDefaultTabSheetVisible] = useState(false);
  const [defaultTabHintVisible, setDefaultTabHintVisible] = useState(false);
  const {width: windowWidth} = useWindowDimensions();
  const [isInitialTabReady, setIsInitialTabReady] = useState(false);
  const [welcomePopupVisible, setWelcomePopupVisible] = useState(false);
  // undefined = not decided yet, null = nothing to show this session.
  const [welcomeKind, setWelcomeKind] = useState(undefined);
  const [supportNotePending, setSupportNotePending] = useState(false);
  const [supportNoteVisible, setSupportNoteVisible] = useState(false);
  const [introVisible, setIntroVisible] = useState(false);
  const isFocused = useIsFocused();
  const [swipeHintPending, setSwipeHintPending] = useState(false);
  const [swipeHintVisible, setSwipeHintVisible] = useState(false);
  const [notificationBootstrapDone, setNotificationBootstrapDone] = useState(false);
  const swipeHintKey = getTabSwipeHintKey(user?.firebaseUid || user?.id);
  const tabPressAtRef = useRef({});
  const ledgerPrewarmScheduledRef = useRef(false);
  const baseTabBarStyle = {
    backgroundColor: 'transparent',
    borderTopWidth: 0,
    elevation: 0,
    height: 72 + insets.bottom,
    paddingBottom: Math.max(10, insets.bottom),
    paddingTop: 10,
    paddingHorizontal: 14,
  };
  const styles = useMemo(() => createStyles(colors), [colors]);
  const tabBarActiveTintColor = colors.tabBarActive;
  const tabBarInactiveTintColor = colors.tabBarInactive;

  useEffect(() => {
    const initialFirebaseUid = String(initialUser?.firebaseUid || '').trim();
    const sessionFirebaseUid = String(sessionUser?.firebaseUid || '').trim();
    if (!initialFirebaseUid || sessionFirebaseUid) {
      return;
    }
    void updateSessionUser(initialUser);
  }, [initialUser, sessionUser?.firebaseUid, updateSessionUser]);

  useEffect(() => {
    // Ask for notifications only after the first-start intro is closed.
    if (!isInitialTabReady || welcomeKind !== null) {
      return;
    }

    let isMounted = true;
    const promptTimer = setTimeout(() => {
      void (async () => {
        try {
          const alreadyPrompted = await AsyncStorage.getItem(
            HOME_NOTIFICATION_PERMISSION_PROMPT_KEY,
          );
          const snapshot = await getNotificationPermissionSnapshot();
          if (snapshot?.granted) {
            await AsyncStorage.setItem(
              HOME_NOTIFICATION_PERMISSION_PROMPT_KEY,
              'true',
            );
            return;
          }

          if (alreadyPrompted === 'true') {
            return;
          }

          if (!isMounted) {
            return;
          }

          const requested = await notifee.requestPermission();
          const requestedStatus = requested?.authorizationStatus;
          const grantedAfterRequest =
            requestedStatus === 1 || requestedStatus === 2;

          if (grantedAfterRequest) {
            await AsyncStorage.setItem(
              HOME_NOTIFICATION_PERMISSION_PROMPT_KEY,
              'true',
            );
          }
        } catch (error) {
          console.error('Notification permission bootstrap failed:', error);
        } finally {
          if (isMounted) setNotificationBootstrapDone(true);
        }
      })();
    }, 700);

    return () => {
      isMounted = false;
      clearTimeout(promptTimer);
    };
  }, [isInitialTabReady, welcomeKind]);

  useEffect(() => {
    const startAt = perfNow();
    let isMounted = true;

    const loadInitialTab = async () => {
      const preference = await readDefaultTabPreference();
      if (isMounted) {
        setDefaultTabPreference(preference);
      }
      const normalizedOverride = normalizeStartupTabName(initialTabOverride);
      if (normalizedOverride) {
        perfLog('main-tabs', 'initial-tab:override', {
          tab: normalizedOverride,
          durationMs: Math.max(0, perfNow() - startAt),
        });
        if (!isMounted) {
          return;
        }
        setInitialTab(normalizedOverride);
        // The opening tab's own focus event is not received here; seed it.
        setActiveTab(normalizedOverride);
        setIsInitialTabReady(true);
        return;
      }
      const lastUsedTab = await readLastUsedTab();
      if (!isMounted) {
        return;
      }
      const resolvedTab = resolveTabForPreference(preference, lastUsedTab);
      setInitialTab(resolvedTab);
      setActiveTab(resolvedTab);
      perfLog('main-tabs', 'initial-tab:resolved', {
        tab: resolvedTab,
        durationMs: Math.max(0, perfNow() - startAt),
      });
      setIsInitialTabReady(true);
    };

    loadInitialTab();

    return () => {
      isMounted = false;
    };
  }, [initialTabOverride]);

  useEffect(() => {
    if (
      !isInitialTabReady ||
      Platform.OS !== 'android' ||
      ledgerPrewarmScheduledRef.current
    ) {
      return () => {};
    }
    if (initialTab === DEFAULT_TAB_LEDGER) {
      perfLog('main-tabs', 'ledger-prewarm-skipped', {
        reason: 'ledger-initial-tab',
      });
      return () => {};
    }

    ledgerPrewarmScheduledRef.current = true;
    const scheduledAt = perfNow();
    let interactionTask = null;
    const warmupTimer = setTimeout(() => {
      interactionTask = InteractionManager.runAfterInteractions(() => {
        const prewarmStartedAt = perfNow();
        perfLog('main-tabs', 'ledger-prewarm-start', {
          delayMs: Math.max(0, prewarmStartedAt - scheduledAt),
        });
        try {
          ensureLedgerFeatureDatabasesReady();
          const contactIds = getDistinctContactRecordIds();
          const balances = getAllContactBalances();
          perfLog('main-tabs', 'ledger-prewarm-end', {
            contactIdsCount: Array.isArray(contactIds) ? contactIds.length : 0,
            balancesCount: Object.keys(balances || {}).length,
            balanceEntriesCount: Array.isArray(Object.entries(balances || {}))
              ? Object.entries(balances || {}).length
              : 0,
            durationMs: Math.max(0, perfNow() - prewarmStartedAt),
          });
        } catch (error) {
          perfLog('main-tabs', 'ledger-prewarm-error', {
            durationMs: Math.max(0, perfNow() - prewarmStartedAt),
            error: String(error?.message || error || 'unknown'),
          });
        }
      });
    }, 900);

    return () => {
      clearTimeout(warmupTimer);
      interactionTask?.cancel?.();
    };
  }, [initialTab, isInitialTabReady]);

  const markTabPress = useCallback((tabName) => {
    tabPressAtRef.current[tabName] = perfNow();
    perfLog('main-tabs', 'tab-press', {tab: tabName});
  }, []);

  const markTabFocus = useCallback((tabName) => {
    const focusedAt = perfNow();
    const pressedAt = Number(tabPressAtRef.current[tabName]) || 0;
    perfLog('main-tabs', 'tab-focus', {
      tab: tabName,
      pressToFocusMs: pressedAt > 0 ? Math.max(0, focusedAt - pressedAt) : null,
    });
  }, []);

  // First-start intro / developer note — decided once on mount
  useEffect(() => {
    let isMounted = true;
    initWelcomePopup().then(result => {
      if (isMounted) {
        setSupportNotePending(Boolean(result.showSupportNote));
        setWelcomeKind(result.kind);
      }
    });
    return () => {
      isMounted = false;
    };
  }, []);

  // Show it on whichever tab opened, once the tabs are ready.
  useEffect(() => {
    if (!isInitialTabReady || !welcomeKind) {
      return () => {};
    }
    const showTimer = setTimeout(() => {
      if (welcomeKind === WELCOME_KIND_INTRO) {
        if (supportNotePending) {
          setSupportNoteVisible(true);
        } else {
          setIntroVisible(true);
        }
      } else if (welcomeKind === WELCOME_KIND_DEV_NOTE) {
        markDevNoteShown();
        setWelcomePopupVisible(true);
      }
    }, 400);
    return () => clearTimeout(showTimer);
  }, [isInitialTabReady, welcomeKind, supportNotePending]);

  const handleSupportNoteDone = useCallback(() => {
    setSupportNoteVisible(false);
    setSupportNotePending(false);
    markSupportNoteSeen();
    setIntroVisible(true);
  }, []);

  const handleIntroDone = useCallback(() => {
    setIntroVisible(false);
    markIntroSeen();
    setWelcomeKind(null);
  }, []);

  const handleTabFocus = useCallback((tabName) => {
    setActiveTab(tabName);
    recordLastUsedTab(tabName);
  }, []);

  useEffect(() => {
    if (!isInitialTabReady) {
      return () => {};
    }
    let isMounted = true;
    registerOpenDayAndCheckHint().then(shouldShow => {
      if (isMounted && shouldShow) {
        setDefaultTabHintVisible(true);
      }
    });
    return () => {
      isMounted = false;
    };
  }, [isInitialTabReady]);

  // Settings > Default Tab can change the preference; refresh the badge on return.
  useEffect(() => {
    const unsubscribe = navigation.addListener('focus', () => {
      readDefaultTabPreference().then(setDefaultTabPreference);
    });
    return unsubscribe;
  }, [navigation]);

  const dismissDefaultTabHint = useCallback(() => {
    setDefaultTabHintVisible(false);
    markDefaultTabHintSeen();
  }, []);

  // Long-press or re-tap shortcut on a selected tab: same picker as Settings > Default Tab.
  const openDefaultTabShortcut = useCallback(() => {
    Vibration.vibrate(15);
    dismissDefaultTabHint();
    setDefaultTabSheetVisible(true);
  }, [dismissDefaultTabHint]);

  const createTabListeners = useCallback(
    tabName => ({navigation: tabNav}) => ({
      tabPress: () => {
        if (tabNav.isFocused()) {
          openDefaultTabShortcut();
        }
        markTabPress(tabName);
        setShowHeader(true);
      },
      tabLongPress: openDefaultTabShortcut,
      focus: () => {
        markTabFocus(tabName);
        setShowHeader(true);
        handleTabFocus(tabName);
      },
    }),
    [handleTabFocus, markTabFocus, markTabPress, openDefaultTabShortcut],
  );

  const getTabBadgeOptions = tabName => {
    const badge = getDefaultTabBadge(tabName, defaultTabPreference, activeTab);
    return {tabBarBadge: badge, tabBarBadgeStyle: styles.defaultTabBadge};
  };

  // Point the shortcut hint at the fixed default or current Automatic tab.
  const getHintArrowLeft = () => {
    const badgedTab = resolveTabForPreference(defaultTabPreference, activeTab);
    const tabIndex = Math.max(0, HINT_TAB_ORDER.indexOf(badgedTab));
    const barInset = baseTabBarStyle.paddingHorizontal;
    const tabWidth = (windowWidth - barInset * 2) / HINT_TAB_COUNT;
    const tabCenter = barInset + tabWidth * (tabIndex + 0.5);
    return tabCenter - spacing.md - HINT_ARROW_SIZE / 2;
  };

  const handleWelcomeDismiss = useCallback(() => {
    setWelcomePopupVisible(false);
    setWelcomeKind(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setSwipeHintPending(false);
    setSwipeHintVisible(false);
    AsyncStorage.getItem(swipeHintKey).then(seen => {
      if (!cancelled) setSwipeHintPending(seen !== 'true');
    }).catch(error => console.error('Failed to read tab swipe hint:', error));
    return () => {cancelled = true;};
  }, [swipeHintKey]);

  useEffect(() => {
    if (!isInitialTabReady || !isFocused || !notificationBootstrapDone || welcomeKind !== null ||
        supportNoteVisible || introVisible || welcomePopupVisible || defaultTabSheetVisible || !swipeHintPending) {
      return undefined;
    }
    const timer = setTimeout(() => setSwipeHintVisible(true), 1200);
    return () => clearTimeout(timer);
  }, [isInitialTabReady, isFocused, notificationBootstrapDone, welcomeKind, supportNoteVisible, introVisible,
    welcomePopupVisible, defaultTabSheetVisible, swipeHintPending]);

  const markSwipeTutorialCompleted = useCallback(() => {
    setSwipeHintPending(false);
    void AsyncStorage.setItem(swipeHintKey, 'true')
      .catch(error => console.error('Failed to save tab swipe hint:', error));
  }, [swipeHintKey]);

  useEffect(() => {
    if (!isFocused && swipeHintVisible) {
      setSwipeHintVisible(false);
      markSwipeTutorialCompleted();
    }
  }, [isFocused, swipeHintVisible, markSwipeTutorialCompleted]);

  useEffect(() => {
    if (!swipeHintVisible) {
      return undefined;
    }
    const dismissTimer = setTimeout(() => {
      setSwipeHintVisible(false);
      markSwipeTutorialCompleted();
    }, 10000);
    return () => clearTimeout(dismissTimer);
  }, [swipeHintVisible, markSwipeTutorialCompleted]);

  const handleSwipeSelectTab = useCallback(
    tabName => {
      markTabPress(tabName);
      if (swipeHintPending) markSwipeTutorialCompleted();
      setSwipeHintVisible(false);
    },
    [markTabPress, swipeHintPending, markSwipeTutorialCompleted],
  );

  const handleSwipeBeyondEnd = useCallback(() => {
    markTabPress('More');
    if (swipeHintPending) markSwipeTutorialCompleted();
    setSwipeHintVisible(false);
    navigation.navigate('MoreNative', {user});
  }, [markTabPress, swipeHintPending, markSwipeTutorialCompleted, navigation, user]);

  const tabBarBackground = useMemo(
    () => () => <View style={styles.tabBarSurface} />,
    [styles.tabBarSurface]
  );

  const showSetupRibbon = showHeader && requiresProfileSetup(user);

  const handleSetupNowPress = () => {
    navigation.navigate('ProfileSetup', {user: user || {}});
  };

  if (!isInitialTabReady) {
    return null;
  }

  return (
    <>
      {showHeader && (
        <Header
          user={user}
          activeTab={activeTab}
        />
      )}
      {showSetupRibbon ? (
        <TouchableOpacity
          style={styles.setupRibbon}
          activeOpacity={0.85}
          onPress={handleSetupNowPress}>
          <View style={styles.setupRibbonIconWrap}>
            <Icon name="sparkles-outline" size={16} color={colors.onPrimary} />
          </View>
          <View style={styles.setupRibbonContent}>
            <Text style={styles.setupRibbonTitle}>Complete your profile</Text>
            <Text style={styles.setupRibbonText} numberOfLines={1}>
              Unlock all features in a minute
            </Text>
          </View>
          <Icon name="chevron-forward" size={18} color={colors.text.secondary} />
        </TouchableOpacity>
      ) : null}
      <Tab.Navigator
        initialRouteName={initialTab}
        backBehavior="history"
        insets={insets}
        pagerEnabled={isFocused && !supportNoteVisible && !introVisible && !welcomePopupVisible && !defaultTabSheetVisible}
        onSwipeIndex={handleSwipeSelectTab}
        onSwipeBeyondEnd={handleSwipeBeyondEnd}
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor,
          tabBarInactiveTintColor,
          tabBarBackground,
          tabBarStyle: baseTabBarStyle,
        }}>
        <Tab.Screen
          name="Dashboard"
          component={DashboardScreen}
          options={{
            ...tabVisuals('bar-chart-outline', 'bar-chart', 'Dashboard'),
            ...getTabBadgeOptions('Dashboard'),
          }}
          listeners={createTabListeners('Dashboard')}
        />
        <Tab.Screen
          name="Accounts"
          component={DashboardStackNavigator}
          initialParams={{user, showTutorial}}
          options={{
            ...tabVisuals('wallet-outline', 'wallet', 'Accounts'),
            ...getTabBadgeOptions('Accounts'),
          }}
          listeners={createTabListeners('Accounts')}
        />
        <Tab.Screen
          name="Ledger"
          component={LedgerStackNavigator}
          options={{
            ...tabVisuals('chatbox-ellipses-outline', 'chatbox-ellipses', 'Ledger Talk'),
            ...getTabBadgeOptions('Ledger'),
          }}
          listeners={createTabListeners('Ledger')}
        />
        <Tab.Screen
          name="More"
          component={MoreTabPlaceholder}
          options={{
            ...tabVisuals('grid-outline', 'grid', 'More'),
          }}
          listeners={({navigation: moreTabNav}) => ({
            tabPress: e => {
              e.preventDefault();
              markTabPress('More');
              markTabFocus('More');
              setShowHeader(true);
              moreTabNav.getParent()?.navigate('MoreNative', {user});
            },
          })}
        />
      </Tab.Navigator>
      {defaultTabHintVisible && isFocused && welcomeKind === null && !swipeHintPending && !swipeHintVisible ? (
        <View
          style={[styles.defaultTabHint, {bottom: baseTabBarStyle.height + spacing.xs}]}
          pointerEvents="box-none">
          <View style={styles.defaultTabHintBubble}>
            <Icon name="hand-left-outline" size={18} color={colors.primary} />
            <Text style={styles.defaultTabHintText}>
              Hold a tab to choose where the app opens
            </Text>
            <TouchableOpacity onPress={dismissDefaultTabHint} hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
              <Text style={styles.defaultTabHintCta}>Got it</Text>
            </TouchableOpacity>
          </View>
          <View
            style={[
              styles.defaultTabHintArrow,
              {left: getHintArrowLeft()},
            ]}
          />
        </View>
      ) : null}
      {swipeHintVisible && isFocused && welcomeKind === null && !defaultTabSheetVisible ? (
        <TabSwipeHint
          bottom={baseTabBarStyle.height + spacing.xs}
        />
      ) : null}
      <DefaultTabSheet
        visible={defaultTabSheetVisible}
        value={defaultTabPreference}
        onClose={() => setDefaultTabSheetVisible(false)}
        onChanged={setDefaultTabPreference}
      />
      <SupportNotePopup
        visible={supportNoteVisible}
        onDone={handleSupportNoteDone}
      />
      <IntroSlides visible={introVisible} onDone={handleIntroDone} />
      <WelcomePopup
        visible={welcomePopupVisible}
        onDismiss={handleWelcomeDismiss}
      />
    </>
  );
};

const createStyles = colors =>
  StyleSheet.create({
  setupRibbon: {
    marginHorizontal: spacing.md,
    marginTop: spacing.sm + 2,
    marginBottom: spacing.xs,
    paddingHorizontal: spacing.sm + 4,
    paddingVertical: spacing.sm + 2,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.lg,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
  },
  setupRibbonIconWrap: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.sm + 4,
  },
  setupRibbonContent: {
    flex: 1,
    marginRight: spacing.sm,
  },
  setupRibbonTitle: {
    ...typography.label,
    fontWeight: '700',
    color: colors.text.primary,
  },
  setupRibbonText: {
    ...typography.caption,
    color: colors.text.secondary,
    marginTop: 1,
  },
  defaultTabBadge: {
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    fontSize: 10,
    lineHeight: 16,
    fontWeight: '700',
    backgroundColor: colors.primary,
    color: colors.onPrimary,
  },
  defaultTabHint: {
    position: 'absolute',
    left: spacing.md,
    right: spacing.md,
  },
  defaultTabHintBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    borderRadius: 16,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: colors.shadow,
    shadowOffset: {width: 0, height: 6},
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 6,
  },
  defaultTabHintText: {
    flex: 1,
    color: colors.text.primary,
    fontSize: fontSize.small,
    fontWeight: '500',
  },
  defaultTabHintCta: {
    color: colors.primary,
    fontSize: fontSize.small,
    fontWeight: '700',
  },
  defaultTabHintArrow: {
    position: 'absolute',
    bottom: -HINT_ARROW_SIZE / 2 + 1,
    width: HINT_ARROW_SIZE,
    height: HINT_ARROW_SIZE,
    backgroundColor: colors.panel,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.border,
    transform: [{rotate: '45deg'}],
  },
  tabBarSurface: {
    ...StyleSheet.absoluteFillObject,
    top: 6,
    left: 14,
    right: 14,
    bottom: 0,
    borderRadius: 24,
    backgroundColor: colors.tabBarBg,
    borderWidth: 1,
    borderColor: colors.border,
    shadowColor: colors.shadow,
    shadowOffset: {width: 0, height: 10},
    shadowOpacity: 0.08,
    shadowRadius: 18,
    elevation: 6,
  },
  });

export default MainTabNavigator;


