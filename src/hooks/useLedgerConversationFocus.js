import {useCallback, useEffect, useRef} from 'react';
import {AppState, InteractionManager} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {
  clearCurrentOpenConversation,
  setConversationScreenFocused,
  setCurrentOpenConversation,
} from '../utils/conversationState';
import {clearActiveConversation, setActiveConversation} from '../services/chatSystem';

const useLedgerConversationFocus = ({
  navigation,
  conversationId,
  contactRecordId,
  restoredTabBarStyle,
  isScreenFocusedRef,
  onScreenFocusSync,
}) => {
  const onScreenFocusSyncRef = useRef(onScreenFocusSync);
  const conversationIdRef = useRef(conversationId);
  const contactRecordIdRef = useRef(contactRecordId);

  useEffect(() => {
    onScreenFocusSyncRef.current = onScreenFocusSync;
  }, [onScreenFocusSync]);

  useEffect(() => {
    conversationIdRef.current = conversationId;
    contactRecordIdRef.current = contactRecordId;
  }, [conversationId, contactRecordId]);

  useFocusEffect(
    useCallback(() => {
      const parent = navigation.getParent();
      let deferredSyncTimer = null;

      if (isScreenFocusedRef) isScreenFocusedRef.current = true;
      const appStateSubscription = AppState.addEventListener('change', state => {
        setActiveConversation({
          conversationId: conversationIdRef.current,
          contactRecordId: contactRecordIdRef.current,
          focused: true,
          visible: state === 'active',
        });
        if (state === 'active') onScreenFocusSyncRef.current?.();
      });

      setConversationScreenFocused(true);
      setActiveConversation({
        conversationId: conversationIdRef.current,
        contactRecordId: contactRecordIdRef.current,
        focused: true,
        visible: AppState.currentState === 'active',
      });
      if (conversationIdRef.current) {
        setCurrentOpenConversation(conversationIdRef.current);
      }

      const applyHide = () => {
        parent?.setOptions({
          tabBarStyle: {display: 'none'},
        });
      };

      const hideTask = InteractionManager.runAfterInteractions(applyHide);
      const syncTask = InteractionManager.runAfterInteractions(() => {
        deferredSyncTimer = setTimeout(() => {
          onScreenFocusSyncRef.current?.();
        }, 180);
      });

      return () => {
        if (isScreenFocusedRef) isScreenFocusedRef.current = false;
        appStateSubscription.remove();
        hideTask.cancel();
        syncTask.cancel();
        if (deferredSyncTimer) {
          clearTimeout(deferredSyncTimer);
        }
        setConversationScreenFocused(false);
        clearCurrentOpenConversation();
        clearActiveConversation();
        parent?.setOptions({
          tabBarStyle: restoredTabBarStyle,
        });
      };
    }, [navigation, restoredTabBarStyle, isScreenFocusedRef]),
  );

  useEffect(() => {
    if (isScreenFocusedRef?.current) {
      setActiveConversation({
        conversationId,
        contactRecordId,
        focused: true,
        visible: AppState.currentState === 'active',
      });
      if (conversationId) {
        setCurrentOpenConversation(conversationId);
      }
      setConversationScreenFocused(true);
    }
  }, [conversationId, contactRecordId, isScreenFocusedRef]);
};

export default useLedgerConversationFocus;
