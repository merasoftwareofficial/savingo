import React, {createContext, useContext, useMemo, useRef} from 'react';
import {PanResponder, StyleSheet, View} from 'react-native';
import {isTabSwipe, resolveTabSwipeAxis} from '../utils/tabSwipe';

const SwipeBlockedContext = createContext(null);

// Horizontal controls keep their own gesture instead of changing the tab.
export const TabSwipeExclusion = ({children}) => {
  const blocked = useContext(SwipeBlockedContext);
  return <View onTouchStart={() => {if (blocked) blocked.current = true;}}
    onTouchEnd={() => {if (blocked) blocked.current = false;}}
    onTouchCancel={() => {if (blocked) blocked.current = false;}}>{children}</View>;
};

const TabSwipeSurface = ({children, onSwipe, enabled = true}) => {
  const current = useRef({onSwipe, enabled});
  const blocked = useRef(false);
  const axis = useRef(null);
  current.current = {onSwipe, enabled};
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: (_event, gesture) => {
      if (gesture.numberActiveTouches === 1) axis.current = null;
      return false;
    },
    onMoveShouldSetPanResponderCapture: (_event, gesture) => {
      if (!current.current.enabled || blocked.current) return false;
      axis.current = resolveTabSwipeAxis(axis.current, gesture);
      return axis.current === 'horizontal';
    },
    onPanResponderRelease: (_event, gesture) => {
      // The captured horizontal gesture owns this touch; vertical drift cannot
      // hand it back to a list or change the selected axis mid-gesture.
      if (current.current.enabled && axis.current === 'horizontal' &&
          isTabSwipe({...gesture, dy: 0})) {
        current.current.onSwipe(gesture.dx);
      }
      axis.current = null;
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderTerminate: () => {axis.current = null;},
  }), []);

  return <SwipeBlockedContext.Provider value={blocked}>
    <View style={styles.surface} {...responder.panHandlers}>{children}</View>
  </SwipeBlockedContext.Provider>;
};

const styles = StyleSheet.create({surface: {flex: 1}});
export default TabSwipeSurface;
