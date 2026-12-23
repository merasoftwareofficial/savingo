import React, {createContext, useContext, useEffect, useState} from 'react';
import {invalidateContactTimelineByConversationId} from '../services/ledgerDetailCache';

const initialState = {
  version: 0,
  conversationVersion: {},
};

const listeners = new Set();
let state = initialState;

const emit = (nextState) => {
  state = nextState;
  listeners.forEach(listener => listener(state));
};

export const chatStore = {
  getState: () => state,
  subscribe: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  reset: () => {
    emit(initialState);
  },
  emitIncomingMessage: (data) => {
    const conversationId = data?.conversationId || '';
    invalidateContactTimelineByConversationId(conversationId);
    const next = {
      version: state.version + 1,
      conversationVersion: {
        ...state.conversationVersion,
        [conversationId]: (state.conversationVersion[conversationId] || 0) + 1,
      },
    };
    emit(next);
  },
};

const ChatStoreContext = createContext(state);

export const ChatStoreProvider = ({children}) => {
  const [storeState, setStoreState] = useState(chatStore.getState());

  useEffect(() => chatStore.subscribe(setStoreState), []);

  return (
    <ChatStoreContext.Provider value={storeState}>
      {children}
    </ChatStoreContext.Provider>
  );
};

export const useChatStore = () => useContext(ChatStoreContext);

export const useConversationVersion = (conversationId) => {
  const [version, setVersion] = useState(
    () => (conversationId ? chatStore.getState().conversationVersion?.[conversationId] || 0 : 0),
  );

  useEffect(() => {
    const sync = () => {
      const next = conversationId ? chatStore.getState().conversationVersion?.[conversationId] || 0 : 0;
      setVersion(prev => (prev === next ? prev : next));
    };
    sync();
    return chatStore.subscribe(sync);
  }, [conversationId]);

  return version;
};
