import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  FlatList,
  PanResponder,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import Reanimated from 'react-native-reanimated';
import {useTheme} from '../../context/ThemeContext';
import {hapticTap} from '../../utils/haptics';
import {fontSize, fontWeight, radius, spacing} from '../../utils/theme';
import ChatWallpaper from './ChatWallpaper';

const AnimatedFlatList = Reanimated.createAnimatedComponent(FlatList);
const EDGE_ZONE_PX = 72;
const MAX_AUTO_SCROLL_PX_PER_FRAME = 14;
const DRAG_THRESHOLD_PX = 14;
const MEASURE_THROTTLE_MS = 48;
const MAX_ANCHOR_RETRIES = 3;
const MAINTAIN_VISIBLE_LATEST = {
  minIndexForVisible: 0,
  autoscrollToTopThreshold: 120,
};
const MAINTAIN_VISIBLE_MID_HISTORY = {minIndexForVisible: 0};

const keyExtractor = item => item.id;

const getItemId = item => {
  if (!item) return '';
  if (item.type === 'message') {
    return String(item.data?.message_id || item.data?.id || '').trim();
  }
  if (item.type === 'transaction') {
    return String(item.data?.id || '').trim();
  }
  return '';
};

const TimelineRowWrapper = React.memo(function TimelineRowWrapper({
  item,
  itemId,
  rowRefs,
  rowBoundsRef,
  renderTimelineItem,
}) {
  const handleRef = useCallback(
    node => {
      if (!itemId) {
        return;
      }
      if (node) {
        rowRefs.current[itemId] = node;
      } else {
        delete rowRefs.current[itemId];
        delete rowBoundsRef.current[itemId];
      }
    },
    [itemId, rowBoundsRef, rowRefs],
  );

  return (
    <View ref={itemId ? handleRef : undefined}>
      {renderTimelineItem(item)}
    </View>
  );
});

const LedgerConversationTimeline = ({
  listRef,
  timelineForList,
  styles,
  listKeyboardSpacerHeight,
  footerSpacing,
  shouldShowEmptyHistory,
  renderTimelineItem,
  hasMoreHistory,
  loadingOlderHistory,
  onLoadOlder,
  hasNewerHistory = false,
  onLoadNewer,
  initialScrollAnchorIndex = 0,
  scrollStateRef,
  onJumpToLatest,
  showFloatingSlip = false,
  onFloatingSlipPress,
  selectionType,
  dragSelectControllerRef,
  onDragSelectRange,
}) => {
  const {colors} = useTheme();
  const containerRef = useRef(null);
  const viewportRef = useRef({top: 0, height: 0});
  const scrollOffsetRef = useRef(0);
  const contentHeightRef = useRef(0);
  const [showJumpToLatest, setShowJumpToLatest] = useState(Boolean(hasNewerHistory));
  const hasNewerRef = useRef(Boolean(hasNewerHistory));
  hasNewerRef.current = Boolean(hasNewerHistory);
  const onLoadNewerRef = useRef(onLoadNewer);
  onLoadNewerRef.current = onLoadNewer;
  const selectionTypeRef = useRef(selectionType);
  selectionTypeRef.current = selectionType;
  const didInitialAnchorScrollRef = useRef(false);
  const anchorRetryTimerRef = useRef(null);
  const anchorRetryCountRef = useRef(0);
  const viewableItemIdsRef = useRef(new Set());
  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 30,
    minimumViewTime: 40,
  }).current;
  const onViewableItemsChanged = useRef(({viewableItems}) => {
    const nextViewable = new Set();
    if (Array.isArray(viewableItems)) {
      for (let i = 0; i < viewableItems.length; i++) {
        const id = getItemId(viewableItems[i]?.item);
        if (id) {
          nextViewable.add(id);
        }
      }
    }
    viewableItemIdsRef.current = nextViewable;

    if (!scrollStateRef?.current || !Array.isArray(viewableItems) || !viewableItems.length) {
      return;
    }
    const midToken = viewableItems[Math.floor(viewableItems.length / 2)] || viewableItems[0];
    const item = midToken?.item;
    if (item?.id && item?.timestamp != null) {
      scrollStateRef.current.anchor = {
        anchorId: String(item.id),
        anchorTimestamp: Number(item.timestamp) || 0,
      };
    }
  }).current;

  useEffect(() => {
    setShowJumpToLatest(Boolean(hasNewerHistory) || scrollOffsetRef.current >= 240);
  }, [hasNewerHistory]);

  useEffect(() => {
    if (didInitialAnchorScrollRef.current || !initialScrollAnchorIndex || initialScrollAnchorIndex <= 0) {
      return undefined;
    }
    didInitialAnchorScrollRef.current = true;
    anchorRetryCountRef.current = 0;
    const rafId = requestAnimationFrame(() => {
      listRef?.current?.scrollToIndex?.({
        index: initialScrollAnchorIndex,
        animated: false,
        viewPosition: 0.5,
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [initialScrollAnchorIndex, listRef]);

  useEffect(() => () => {
    if (anchorRetryTimerRef.current) {
      clearTimeout(anchorRetryTimerRef.current);
      anchorRetryTimerRef.current = null;
    }
  }, []);
  const rowRefs = useRef({});
  const rowBoundsRef = useRef({});
  const isDraggingRef = useRef(false);
  const dragTypeRef = useRef(null);
  const anchorIdRef = useRef('');
  const baseSelectedIdsRef = useRef({});
  const dragStartMoveYRef = useRef(null);
  const hasPassedThresholdRef = useRef(false);
  const lastMoveYRef = useRef(0);
  const lastMeasureAtRef = useRef(0);
  const rafIdRef = useRef(null);
  const timelineRef = useRef(timelineForList);
  timelineRef.current = timelineForList;
  const onDragSelectRangeRef = useRef(onDragSelectRange);
  onDragSelectRangeRef.current = onDragSelectRange;

  const stopAutoScroll = useCallback(() => {
    if (rafIdRef.current != null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
  }, []);

  const setListScrollEnabled = useCallback(
    enabled => {
      listRef?.current?.setNativeProps?.({scrollEnabled: enabled});
    },
    [listRef],
  );

  const measureVisibleRows = useCallback(onDone => {
    const items = timelineRef.current || [];
    const viewableSet = viewableItemIdsRef.current;
    const hasViewableSet = viewableSet && viewableSet.size > 0;
    const candidates = [];
    for (let i = 0; i < items.length; i++) {
      const id = getItemId(items[i]);
      if (!id) continue;
      if (hasViewableSet && !viewableSet.has(id)) continue;
      const node = rowRefs.current[id];
      if (node && typeof node.measureInWindow === 'function') {
        candidates.push({id, node});
      }
    }
    if (candidates.length === 0 && hasViewableSet) {
      for (let i = 0; i < items.length; i++) {
        const id = getItemId(items[i]);
        const node = id ? rowRefs.current[id] : null;
        if (node && typeof node.measureInWindow === 'function') {
          candidates.push({id, node});
        }
      }
    }
    if (candidates.length === 0) {
      onDone?.();
      return;
    }
    let remaining = candidates.length;
    candidates.forEach(({id, node}) => {
      node.measureInWindow((_x, y, _w, h) => {
        if (typeof y === 'number' && typeof h === 'number' && h > 0) {
          rowBoundsRef.current[id] = {top: y, bottom: y + h};
        }
        remaining -= 1;
        if (remaining === 0) {
          onDone?.();
        }
      });
    });
  }, []);

  const endDragSelection = useCallback(() => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    dragTypeRef.current = null;
    anchorIdRef.current = '';
    baseSelectedIdsRef.current = {};
    dragStartMoveYRef.current = null;
    hasPassedThresholdRef.current = false;
    stopAutoScroll();
    setListScrollEnabled(true);
  }, [setListScrollEnabled, stopAutoScroll]);

  const selectAtScreenY = useCallback(moveY => {
    if (
      !isDraggingRef.current ||
      !hasPassedThresholdRef.current ||
      !dragTypeRef.current ||
      !anchorIdRef.current
    ) {
      return;
    }
    const items = timelineRef.current || [];
    if (items.length === 0) return;

    let closestIdx = -1;
    let closestDist = Infinity;
    for (let i = 0; i < items.length; i++) {
      const id = getItemId(items[i]);
      const bounds = id ? rowBoundsRef.current[id] : null;
      if (!bounds) continue;
      if (moveY >= bounds.top && moveY <= bounds.bottom) {
        closestIdx = i;
        break;
      }
      const center = (bounds.top + bounds.bottom) / 2;
      const dist = Math.abs(moveY - center);
      if (dist < closestDist) {
        closestDist = dist;
        closestIdx = i;
      }
    }
    if (closestIdx < 0) return;

    const anchorIdx = items.findIndex(item => getItemId(item) === anchorIdRef.current);
    if (anchorIdx < 0) return;

    const start = Math.min(anchorIdx, closestIdx);
    const end = Math.max(anchorIdx, closestIdx);
    const rangeIds = [];
    for (let i = start; i <= end; i++) {
      const item = items[i];
      if (item?.type !== dragTypeRef.current) continue;
      if (item.type === 'transaction' && Number(item.data?.is_deleted) === 1) continue;
      const id = getItemId(item);
      if (id) rangeIds.push(id);
    }
    if (rangeIds.length > 0) {
      onDragSelectRangeRef.current?.(
        dragTypeRef.current,
        rangeIds,
        baseSelectedIdsRef.current,
      );
    }
  }, []);

  const stepAutoScroll = useCallback(() => {
    if (!isDraggingRef.current || !hasPassedThresholdRef.current) {
      rafIdRef.current = null;
      return;
    }
    const {top, height} = viewportRef.current;
    const moveY = lastMoveYRef.current;
    const maxOffset = Math.max(0, contentHeightRef.current - height);
    let delta = 0;

    if (height > 0 && moveY > 0) {
      if (moveY < top + EDGE_ZONE_PX) {
        const ratio = Math.min(1, Math.max(0, (top + EDGE_ZONE_PX - moveY) / EDGE_ZONE_PX));
        delta = Math.max(2, ratio * MAX_AUTO_SCROLL_PX_PER_FRAME);
      } else if (moveY > top + height - EDGE_ZONE_PX) {
        const ratio = Math.min(
          1,
          Math.max(0, (moveY - (top + height - EDGE_ZONE_PX)) / EDGE_ZONE_PX),
        );
        delta = -Math.max(2, ratio * MAX_AUTO_SCROLL_PX_PER_FRAME);
      }
    }

    if (delta !== 0) {
      const nextOffset = Math.min(maxOffset, Math.max(0, scrollOffsetRef.current + delta));
      if (nextOffset !== scrollOffsetRef.current) {
        scrollOffsetRef.current = nextOffset;
        listRef?.current?.scrollToOffset?.({offset: nextOffset, animated: false});
        const now = Date.now();
        if (now - lastMeasureAtRef.current >= MEASURE_THROTTLE_MS) {
          lastMeasureAtRef.current = now;
          measureVisibleRows(() => selectAtScreenY(moveY));
        }
      }
    }
    rafIdRef.current = requestAnimationFrame(stepAutoScroll);
  }, [listRef, measureVisibleRows, selectAtScreenY]);

  useEffect(() => {
    if (dragSelectControllerRef) {
      dragSelectControllerRef.current = {
        beginDrag: (type, itemId, baseSelectedIds = {}) => {
          const id = String(itemId || '').trim();
          if (!id) return;
          isDraggingRef.current = true;
          dragTypeRef.current = type;
          anchorIdRef.current = id;
          baseSelectedIdsRef.current = {...baseSelectedIds, [id]: true};
          dragStartMoveYRef.current = null;
          hasPassedThresholdRef.current = false;
          setListScrollEnabled(false);
          requestAnimationFrame(() => {
            containerRef.current?.measureInWindow?.((_x, y, _w, h) => {
              if (typeof y === 'number' && typeof h === 'number' && h > 0) {
                viewportRef.current = {top: y, height: h};
              }
            });
            measureVisibleRows();
          });
        },
        endDrag: endDragSelection,
      };
    }
    return () => {
      endDragSelection();
      if (dragSelectControllerRef) {
        dragSelectControllerRef.current = null;
      }
    };
  }, [
    dragSelectControllerRef,
    endDragSelection,
    measureVisibleRows,
    setListScrollEnabled,
    stopAutoScroll,
  ]);

  useEffect(() => {
    if (!selectionType) {
      endDragSelection();
    }
  }, [endDragSelection, selectionType]);

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: () => isDraggingRef.current,
      onMoveShouldSetPanResponderCapture: () => isDraggingRef.current,
      onPanResponderMove: (_evt, gestureState) => {
        if (!isDraggingRef.current) return;
        const moveY = gestureState.moveY;
        lastMoveYRef.current = moveY;
        if (dragStartMoveYRef.current === null) {
          dragStartMoveYRef.current = moveY;
          return;
        }
        if (!hasPassedThresholdRef.current) {
          if (Math.abs(moveY - dragStartMoveYRef.current) < DRAG_THRESHOLD_PX) {
            return;
          }
          hasPassedThresholdRef.current = true;
          measureVisibleRows(() => selectAtScreenY(moveY));
          if (rafIdRef.current == null) {
            rafIdRef.current = requestAnimationFrame(stepAutoScroll);
          }
          return;
        }
        selectAtScreenY(moveY);
        if (rafIdRef.current == null) {
          rafIdRef.current = requestAnimationFrame(stepAutoScroll);
        }
      },
      onPanResponderRelease: endDragSelection,
      onPanResponderTerminate: endDragSelection,
      onPanResponderTerminationRequest: () => false,
    }),
  ).current;

  const contentContainerStyle = useMemo(
    () => [styles.scrollContent, styles.historySection, styles.chatList],
    [styles.chatList, styles.historySection, styles.scrollContent],
  );

  const handleScroll = useCallback(
    e => {
      const offset = e.nativeEvent?.contentOffset?.y || 0;
      scrollOffsetRef.current = offset;
      if (scrollStateRef?.current) {
        scrollStateRef.current.offset = offset;
      }
      const shouldShow = hasNewerRef.current || offset >= 240;
      setShowJumpToLatest(prev => (prev === shouldShow ? prev : shouldShow));
      if (hasNewerRef.current && offset <= 120 && !selectionTypeRef.current) {
        onLoadNewerRef.current?.();
      }
    },
    [scrollStateRef],
  );

  const handleContentSizeChange = useCallback((_w, h) => {
    contentHeightRef.current = h || 0;
  }, []);

  const handleScrollToIndexFailed = useCallback(
    info => {
      const offset = (info?.averageItemLength || 80) * (info?.index || 0);
      listRef?.current?.scrollToOffset?.({offset, animated: false});
      if (
        info?.index > 0 &&
        !anchorRetryTimerRef.current &&
        anchorRetryCountRef.current < MAX_ANCHOR_RETRIES
      ) {
        anchorRetryCountRef.current += 1;
        anchorRetryTimerRef.current = setTimeout(() => {
          anchorRetryTimerRef.current = null;
          listRef?.current?.scrollToIndex?.({
            index: info.index,
            animated: false,
            viewPosition: 0.5,
          });
        }, 60);
      }
    },
    [listRef],
  );

  const renderItem = useCallback(
    ({item}) => (
      <TimelineRowWrapper
        item={item}
        itemId={getItemId(item)}
        rowRefs={rowRefs}
        rowBoundsRef={rowBoundsRef}
        renderTimelineItem={renderTimelineItem}
      />
    ),
    [renderTimelineItem],
  );

  const effectiveBottomSpacer =
    showFloatingSlip && !selectionType
      ? Math.max(listKeyboardSpacerHeight, 68)
      : listKeyboardSpacerHeight;

  const listHeaderComponent = useMemo(
    () => <View style={{height: effectiveBottomSpacer}} />,
    [effectiveBottomSpacer],
  );

  const listFooterComponent = useMemo(
    () => (
      <View style={{minHeight: footerSpacing}}>
        {loadingOlderHistory ? (
          <ActivityIndicator color={colors.primary} />
        ) : hasMoreHistory ? (
          <TouchableOpacity onPress={onLoadOlder}>
            <Text style={styles.emptyText}>Load older history</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    ),
    [colors.primary, footerSpacing, hasMoreHistory, loadingOlderHistory, onLoadOlder, styles.emptyText],
  );

  const listEmptyComponent = useMemo(
    () =>
      shouldShowEmptyHistory ? (
        <View style={styles.emptyHistory}>
          <Icon name="receipt-outline" size={48} color={colors.text.light} />
          <Text style={styles.emptyText}>No transactions or messages yet</Text>
        </View>
      ) : null,
    [colors.text.light, shouldShowEmptyHistory, styles.emptyHistory, styles.emptyText],
  );

  const handleContainerTouchEnd = useCallback(() => {
    if (isDraggingRef.current && !hasPassedThresholdRef.current) {
      endDragSelection();
    }
  }, [endDragSelection]);

  const handleContainerTouchCancel = useCallback(() => {
    if (isDraggingRef.current) {
      endDragSelection();
    }
  }, [endDragSelection]);

  const handleContainerLayout = useCallback(() => {
    containerRef.current?.measureInWindow?.((_x, y, _w, h) => {
      if (typeof y === 'number' && typeof h === 'number' && h > 0) {
        viewportRef.current = {top: y, height: h};
      }
    });
  }, []);

  const handleJumpButtonPress = useCallback(() => {
    onJumpToLatest?.('jump-button');
  }, [onJumpToLatest]);

  return (
    <View
      ref={containerRef}
      style={styles.scrollView}
      onTouchEnd={handleContainerTouchEnd}
      onTouchCancel={handleContainerTouchCancel}
      onLayout={handleContainerLayout}
      {...panResponder.panHandlers}>
      <ChatWallpaper />
      <AnimatedFlatList
        ref={listRef}
        data={timelineForList}
        keyExtractor={keyExtractor}
        style={styles.scrollView}
        contentContainerStyle={contentContainerStyle}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        inverted
        initialNumToRender={initialScrollAnchorIndex > 0 ? 25 : 16}
        maxToRenderPerBatch={12}
        updateCellsBatchingPeriod={16}
        windowSize={9}
        removeClippedSubviews={false}
        maintainVisibleContentPosition={
          hasNewerHistory ? MAINTAIN_VISIBLE_MID_HISTORY : MAINTAIN_VISIBLE_LATEST
        }
        viewabilityConfig={viewabilityConfig}
        onViewableItemsChanged={onViewableItemsChanged}
        scrollEventThrottle={16}
        onScroll={handleScroll}
        onContentSizeChange={handleContentSizeChange}
        onScrollToIndexFailed={handleScrollToIndexFailed}
        onEndReached={onLoadOlder}
        onEndReachedThreshold={0.4}
        renderItem={renderItem}
        ListHeaderComponent={listHeaderComponent}
        ListFooterComponent={listFooterComponent}
        ListEmptyComponent={listEmptyComponent}
      />
      {showJumpToLatest && !selectionType && (
        <TouchableOpacity
          activeOpacity={0.85}
          style={[
            localStyles.jumpToLatestBtn,
            showFloatingSlip && localStyles.jumpToLatestWithSlip,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
            },
          ]}
          onPress={handleJumpButtonPress}>
          <Icon name="chevron-down" size={20} color={colors.primary} />
        </TouchableOpacity>
      )}
      {showFloatingSlip && !selectionType && onFloatingSlipPress ? (
        <TouchableOpacity
          activeOpacity={0.88}
          style={[
            localStyles.floatingSlipBtn,
            {
              backgroundColor: colors.primary,
              shadowColor: colors.shadow || '#000',
            },
          ]}
          onPress={() => {
            hapticTap();
            onFloatingSlipPress();
          }}>
          <Icon name="receipt-outline" size={18} color={colors.onPrimary} />
          <Text style={[localStyles.floatingSlipText, {color: colors.onPrimary}]}>
            Parchii
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
};

const localStyles = StyleSheet.create({
  jumpToLatestBtn: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 2},
  },
  jumpToLatestWithSlip: {
    bottom: 68,
  },
  floatingSlipBtn: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 44,
    paddingHorizontal: spacing.md + 2,
    borderRadius: radius.pill,
    elevation: 6,
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: {width: 0, height: 3},
  },
  floatingSlipText: {
    fontSize: fontSize.medium,
    fontWeight: fontWeight.bold,
  },
});

export default React.memo(LedgerConversationTimeline);
