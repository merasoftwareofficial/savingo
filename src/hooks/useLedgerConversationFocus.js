import {useCallback, useEffect, useRef} from 'react';
import {AppState, InteractionManager} from 'react-native';
import {useFocusEffect} from '@react-navigation/native';
import {clearActiveConversation, setActiveConversation} from '../services/chatSystem';

/**
 * Single source of truth for tracking whether this conversation screen is actively
 * visible/focused (used by incoming push/notification & read-receipt routing) and
 * triggering deferred post-transition sync when the screen gains focus or resumes.
 */
const useLedgerConversationFocus = ({
  conversationId,
  contactRecordId,
  isScreenFocusedRef,
  onScreenFocusSync,
}) => {
  const onScreenFocusSyncRef = useRef(onScreenFocusSync);
  const conversationIdRef = useRef(conversationId);
  const contactRecordIdRef = useRef(contactRecordId);

  onScreenFocusSyncRef.current = onScreenFocusSync;
  conversationIdRef.current = conversationId;
  contactRecordIdRef.current = contactRecordId;

  useFocusEffect(
    useCallback(() => {
      if (isScreenFocusedRef) {
        isScreenFocusedRef.current = true;
      }

      const publishActiveState = visible => {
        setActiveConversation({
          conversationId: conversationIdRef.current,
          contactRecordId: contactRecordIdRef.current,
          focused: true,
          visible,
        });
      };

      publishActiveState(AppState.currentState === 'active');

      const appStateSubscription = AppState.addEventListener('change', state => {
        const isActive = state === 'active';
        publishActiveState(isActive);
        if (isActive) {
          onScreenFocusSyncRef.current?.('app-active');
        }
      });

      const syncTask = InteractionManager.runAfterInteractions(() => {
        onScreenFocusSyncRef.current?.('screen-focus');
      });

      return () => {
        if (isScreenFocusedRef) {
          isScreenFocusedRef.current = false;
        }
        appStateSubscription.remove();
        syncTask.cancel();
        clearActiveConversation();
      };
    }, [isScreenFocusedRef]),
  );

  useEffect(() => {
    if (isScreenFocusedRef?.current) {
      setActiveConversation({
        conversationId,
        contactRecordId,
        focused: true,
        visible: AppState.currentState === 'active',
      });
    }
  }, [conversationId, contactRecordId, isScreenFocusedRef]);
};

export default useLedgerConversationFocus;
