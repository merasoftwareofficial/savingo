export const SWIPE_TAB_ORDER = ['Dashboard', 'Accounts', 'Ledger', 'More'];

const isHorizontalSwipe = ({dx, dy, numberActiveTouches = 1}) =>
  numberActiveTouches <= 1 && Math.abs(dx) > Math.abs(dy) * 1.6;

// Once chosen, keep the same axis until the finger lifts, even if it drifts.
export const resolveTabSwipeAxis = (lockedAxis, gesture) => {
  if (lockedAxis) return lockedAxis;
  if (gesture.numberActiveTouches > 1) return 'vertical';
  const x = Math.abs(gesture.dx);
  const y = Math.abs(gesture.dy);
  if (x >= 8 && x > y * 1.6) return 'horizontal';
  if ((y >= 8 && y >= x) || Math.max(x, y) >= 12) return 'vertical';
  return null;
};

// Claim horizontal intent early, before a child scroll view takes the gesture.
export const shouldCaptureTabSwipe = gesture =>
  isHorizontalSwipe(gesture) && Math.abs(gesture.dx) >= 12;

// A short deliberate drag or quick flick switches tabs; taps/vertical scrolls don't.
export const isTabSwipe = gesture => {
  const {dx, vx = 0} = gesture;
  return isHorizontalSwipe(gesture) && (
    Math.abs(dx) >= 28 ||
    (Math.abs(dx) >= 18 && Math.abs(vx) >= 0.35 && dx * vx > 0)
  );
};

export const getSwipeDestination = (tab, dx) => {
  const index = SWIPE_TAB_ORDER.indexOf(tab);
  if (index < 0 || !dx) {
    return null;
  }
  return SWIPE_TAB_ORDER[index + (dx < 0 ? 1 : -1)] || null;
};

// v2 records a completed swipe, rather than merely having displayed the hint.
export const getTabSwipeHintKey = uid =>
  `home.tabSwipeHint.v2:${encodeURIComponent(String(uid || 'local'))}`;

export const isTabSwipeHintKey = key => key.startsWith('home.tabSwipeHint.');
