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
import {Gesture, GestureDetector} from 'react-native-gesture-handler';
import {runOnJS, useSharedValue, withSpring} from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/Ionicons';
import {useTheme} from '../../context/ThemeContext';
import {hapticTap} from '../../utils/haptics';
import {fontSize, fontWeight, radius, spacing} from '../../utils/theme';
import ChatWallpaper from './ChatWallpaper';
import LedgerTimelineRow from './LedgerTimelineRow';

const EDGE_ZONE_PX = 72;
const MAX_AUTO_SCROLL_PX_PER_FRAME = 14;
const DRAG_THRESHOLD_PX = 14;
const MEASURE_THROTTLE_MS = 48;
const MAINTAIN_VISIBLE_LATEST = {
  minIndexForVisible: 0,
  autoscrollToTopThreshold: 10,
};
const MAINTAIN_VISIBLE_MID_HISTORY = {
  minIndexForVisible: 0,
};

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

const getSwipeKey = item => {
  const id = getItemId(item);
  if (!id) return '';
  return item?.type === 'transaction' ? `txn:${id}` : id;
};

const LedgerConversationTimeline = ({
  listRef,
  timelineForList,
  styles,
  footerSpacing,
  shouldShowEmptyHistory,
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
  selectedIds,
  highlightedMessageId,
  balanceAfterById,
  failedTxnImageIds,
  currentUserId,
  conversationId,
  contactFirstName,
  isAppUser,
  isContactBlocked,
  currencySymbol,
  deletedUiStyles,
  renderDeletedBadge,
  renderDeletedNote,
  isOwnLedgerTransaction,
  onRetryMessage,
  onPreviewImage,
  onVoicePlayed,
  onChatSlipPress,
  onOpenTxnSlip,
  onOpenTxnOptions,
  onSwipeReplyMessage,
  onSwipeReplyTransaction,
  onReplyQuotePress,
  onSingleTapMessage,
  onEnterMessageSelection,
  onToggleMessageSelection,
  onStartTxnDragSelection,
  onToggleTxnSelection,
  onTxnImageError,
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

  // Single list-level Swipe-to-Reply state: 0 idle Reanimated/GestureDetector nodes on scrolling rows.
  const [activeSwipeKey, setActiveSwipeKey] = useState('');
  const activeSwipeX = useSharedValue(0);
  const didTriggerSwipeHaptic = useSharedValue(false);
  const pendingSwipeTargetRef = useRef(null);
  const activeSwipeTargetRef = useRef(null);

  const registerSwipeTouch = useCallback((swipeKey, payload, handler) => {
    if (!swipeKey || !handler || selectionTypeRef.current) {
      pendingSwipeTargetRef.current = null;
      return;
    }
    pendingSwipeTargetRef.current = {swipeKey, payload, handler};
  }, []);

  const activatePendingSwipe = useCallback(() => {
    const target = pendingSwipeTargetRef.current;
    if (!target || selectionTypeRef.current) {
      activeSwipeTargetRef.current = null;
      return;
    }
    activeSwipeTargetRef.current = target;
    setActiveSwipeKey(target.swipeKey);
  }, []);

  const finishActiveSwipe = useCallback(shouldReply => {
    const target = activeSwipeTargetRef.current;
    activeSwipeTargetRef.current = null;
    pendingSwipeTargetRef.current = null;
    setActiveSwipeKey('');
    if (shouldReply && target?.handler) {
      target.handler(target.payload);
    }
  }, []);

  const triggerSwipeHaptic = useCallback(() => {
    hapticTap();
  }, []);

  const listSwipeGesture = useMemo(() => {
    const pan = Gesture.Pan()
      .enabled(!selectionType)
      .activeOffsetX([-14, 14])
      .failOffsetY([-10, 10])
      .onStart(() => {
        'worklet';
        runOnJS(activatePendingSwipe)();
      })
      .onUpdate(e => {
        'worklet';
        const nextX = Math.max(-72, Math.min(0, e.translationX));
        activeSwipeX.value = nextX;
        if (nextX <= -48 && !didTriggerSwipeHaptic.value) {
          didTriggerSwipeHaptic.value = true;
          runOnJS(triggerSwipeHaptic)();
        } else if (nextX > -42 && didTriggerSwipeHaptic.value) {
          didTriggerSwipeHaptic.value = false;
        }
      })
      .onEnd(e => {
        'worklet';
        const shouldReply = e.translationX <= -48;
        didTriggerSwipeHaptic.value = false;
        activeSwipeX.value = withSpring(0, {damping: 18, stiffness: 240});
        runOnJS(finishActiveSwipe)(shouldReply);
      })
      .onFinalize(() => {
        'worklet';
        didTriggerSwipeHaptic.value = false;
        activeSwipeX.value = withSpring(0, {damping: 18, stiffness: 240});
        runOnJS(finishActiveSwipe)(false);
      });
    const nativeScroll = Gesture.Native().shouldCancelWhenOutside(false);
    return Gesture.Simultaneous(pan, nativeScroll);
  }, [
    activatePendingSwipe,
    activeSwipeX,
    didTriggerSwipeHaptic,
    finishActiveSwipe,
    selectionType,
    triggerSwipeHaptic,
  ]);

  const viewabilityConfig = useRef({
    itemVisiblePercentThreshold: 30,
    minimumViewTime: 60,
  }).current;

  const onViewableItemsChanged = useRef(({viewableItems}) => {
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

  const didApplyInitialAnchorRef = useRef(false);
  useEffect(() => {
    if (
      didApplyInitialAnchorRef.current ||
      !initialScrollAnchorIndex ||
      initialScrollAnchorIndex <= 0 ||
      !Array.isArray(timelineForList) ||
      timelineForList.length <= initialScrollAnchorIndex
    ) {
      return;
    }
    didApplyInitialAnchorRef.current = true;
    requestAnimationFrame(() => {
      try {
        listRef?.current?.scrollToIndex?.({
          index: initialScrollAnchorIndex,
          viewPosition: 0.5,
          animated: false,
        });
      } catch (_) {
        // Ignore initial anchor scroll failures when list is measuring.
      }
    });
  }, [initialScrollAnchorIndex, listRef, timelineForList]);

  useEffect(() => {
    setShowJumpToLatest(Boolean(hasNewerHistory) || scrollOffsetRef.current >= 240);
  }, [hasNewerHistory]);

  const rowRefs = useRef({});
  const rowBoundsRef = useRef({});
  const isDraggingRef = useRef(false);
  const dragTypeRef = useRef(null);
  const anchorIdRef = useRef('');
  const baseSelectedIdsRef = useRef({});
  const lastEmittedDragRangeKeyRef = useRef('');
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
    const candidates = [];
    for (let i = 0; i < items.length; i += 1) {
      const id = getItemId(items[i]);
      const node = id ? rowRefs.current[id] : null;
      if (node && typeof node.measureInWindow === 'function') {
        candidates.push({id, node});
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
    lastEmittedDragRangeKeyRef.current = '';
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
    for (let i = 0; i < items.length; i += 1) {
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
    const rangeKey = `${dragTypeRef.current}:${start}:${end}`;
    if (lastEmittedDragRangeKeyRef.current === rangeKey) {
      return;
    }
    const rangeIds = [];
    for (let i = start; i <= end; i += 1) {
      const item = items[i];
      if (item?.type !== dragTypeRef.current) continue;
      if (item.type === 'transaction' && Number(item.data?.is_deleted) === 1) continue;
      const id = getItemId(item);
      if (id) rangeIds.push(id);
    }
    if (rangeIds.length > 0) {
      lastEmittedDragRangeKeyRef.current = rangeKey;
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
      // Inverted list: higher offset = visually older (up), lower offset = visually newer (down).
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
          lastEmittedDragRangeKeyRef.current = '';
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
    () => [
      styles.scrollContent,
      styles.chatList,
      showFloatingSlip && !selectionType ? localStyles.floatingSlipListSpacer : null,
    ],
    [selectionType, showFloatingSlip, styles.chatList, styles.scrollContent],
  );

  const handleScroll = useCallback(
    e => {
      const offset = Math.max(0, Number(e.nativeEvent?.contentOffset?.y || 0));
      scrollOffsetRef.current = offset;
      if (scrollStateRef?.current) {
        scrollStateRef.current.offset = offset;
        scrollStateRef.current.distanceFromBottom = hasNewerRef.current
          ? Math.max(240, offset)
          : offset;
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
      const fallbackOffset = Math.max(0, Number(info?.averageItemLength || 72) * Number(info?.index || 0));
      listRef?.current?.scrollToOffset?.({offset: fallbackOffset, animated: false});
    },
    [listRef],
  );

  const renderItem = useCallback(
    ({item}) => {
      const itemId = getItemId(item);
      const isTxn = item?.type === 'transaction';
      const swipeKey = getSwipeKey(item);
      const isSelected = Boolean(
        itemId && selectionType === item?.type && selectedIds?.[itemId],
      );
      const isHighlighted = Boolean(
        itemId &&
          highlightedMessageId &&
          highlightedMessageId === (isTxn ? `txn_row:${itemId}` : itemId),
      );
      const isSwiping = Boolean(swipeKey && activeSwipeKey === swipeKey);
      const balanceAfterValue = isTxn ? Number(balanceAfterById?.[itemId] || 0) : 0;
      const isImageMissing = Boolean(isTxn && itemId && failedTxnImageIds?.[itemId]);

      return (
        <LedgerTimelineRow
          item={item}
          itemId={itemId}
          rowRefs={rowRefs}
          rowBoundsRef={rowBoundsRef}
          selectionType={selectionType}
          isSelected={isSelected}
          isHighlighted={isHighlighted}
          isSwiping={isSwiping}
          activeSwipeX={isSwiping ? activeSwipeX : null}
          onRegisterSwipeTouch={registerSwipeTouch}
          balanceAfterValue={balanceAfterValue}
          isImageMissing={isImageMissing}
          currentUserId={currentUserId}
          conversationId={conversationId}
          contactFirstName={contactFirstName}
          isAppUser={isAppUser}
          isContactBlocked={isContactBlocked}
          currencySymbol={currencySymbol}
          colors={colors}
          styles={styles}
          deletedUiStyles={deletedUiStyles}
          renderDeletedBadge={renderDeletedBadge}
          renderDeletedNote={renderDeletedNote}
          isOwnLedgerTransaction={isOwnLedgerTransaction}
          onRetryMessage={onRetryMessage}
          onPreviewImage={onPreviewImage}
          onVoicePlayed={onVoicePlayed}
          onChatSlipPress={onChatSlipPress}
          onOpenTxnSlip={onOpenTxnSlip}
          onOpenTxnOptions={onOpenTxnOptions}
          onSwipeReplyMessage={onSwipeReplyMessage}
          onSwipeReplyTransaction={onSwipeReplyTransaction}
          onReplyQuotePress={onReplyQuotePress}
          onSingleTapMessage={onSingleTapMessage}
          onEnterMessageSelection={onEnterMessageSelection}
          onToggleMessageSelection={onToggleMessageSelection}
          onStartTxnDragSelection={onStartTxnDragSelection}
          onToggleTxnSelection={onToggleTxnSelection}
          onTxnImageError={onTxnImageError}
        />
      );
    },
    [
      activeSwipeKey,
      activeSwipeX,
      balanceAfterById,
      colors,
      contactFirstName,
      conversationId,
      currencySymbol,
      currentUserId,
      deletedUiStyles,
      failedTxnImageIds,
      highlightedMessageId,
      isAppUser,
      isContactBlocked,
      isOwnLedgerTransaction,
      onChatSlipPress,
      onEnterMessageSelection,
      onOpenTxnOptions,
      onOpenTxnSlip,
      onPreviewImage,
      onReplyQuotePress,
      onRetryMessage,
      onSingleTapMessage,
      onStartTxnDragSelection,
      onSwipeReplyMessage,
      onSwipeReplyTransaction,
      onToggleMessageSelection,
      onToggleTxnSelection,
      onTxnImageError,
      onVoicePlayed,
      registerSwipeTouch,
      renderDeletedBadge,
      renderDeletedNote,
      selectedIds,
      selectionType,
      styles,
    ],
  );

  // Fixed-height footer avoids layout jumps when toggling between button & spinner.
  const listFooterComponent = useMemo(
    () => (
      <View
        style={[
          {minHeight: footerSpacing},
          (hasMoreHistory || loadingOlderHistory) && localStyles.loadOlderFooterFixed,
        ]}>
        {loadingOlderHistory ? (
          <ActivityIndicator color={colors.primary} />
        ) : hasMoreHistory ? (
          <TouchableOpacity onPress={onLoadOlder} style={localStyles.loadOlderBtn}>
            <Text style={styles.emptyText}>Load older history</Text>
          </TouchableOpacity>
        ) : null}
      </View>
    ),
    [colors.primary, footerSpacing, hasMoreHistory, loadingOlderHistory, onLoadOlder, styles.emptyText],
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

  const handleFloatingSlipTap = useCallback(() => {
    hapticTap();
    onFloatingSlipPress?.();
  }, [onFloatingSlipPress]);

  const initialNumToRender =
    initialScrollAnchorIndex > 0
      ? Math.min(24, Math.max(12, initialScrollAnchorIndex + 6))
      : 12;

  const listNode = (
    <FlatList
      ref={listRef}
      data={timelineForList}
      inverted
      keyExtractor={keyExtractor}
      style={styles.scrollView}
      contentContainerStyle={contentContainerStyle}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      initialNumToRender={initialNumToRender}
      maxToRenderPerBatch={12}
      updateCellsBatchingPeriod={16}
      windowSize={11}
      removeClippedSubviews={false}
      maintainVisibleContentPosition={
        hasNewerHistory ? MAINTAIN_VISIBLE_MID_HISTORY : MAINTAIN_VISIBLE_LATEST
      }
      viewabilityConfig={viewabilityConfig}
      onViewableItemsChanged={onViewableItemsChanged}
      scrollEventThrottle={64}
      onScroll={handleScroll}
      onContentSizeChange={handleContentSizeChange}
      onScrollToIndexFailed={handleScrollToIndexFailed}
      onEndReached={onLoadOlder}
      onEndReachedThreshold={0.8}
      renderItem={renderItem}
      ListFooterComponent={listFooterComponent}
    />
  );

  return (
    <View
      ref={containerRef}
      style={styles.scrollView}
      onTouchEnd={selectionType ? handleContainerTouchEnd : undefined}
      onTouchCancel={selectionType ? handleContainerTouchCancel : undefined}
      onLayout={handleContainerLayout}
      {...(selectionType ? panResponder.panHandlers : null)}>
      <ChatWallpaper />
      {timelineForList.length === 0 ? (
        shouldShowEmptyHistory ? (
          <View style={[styles.scrollView, localStyles.emptyCenteredWrap]}>
            <View style={styles.emptyHistory}>
              <Icon name="receipt-outline" size={48} color={colors.text.light} />
              <Text style={styles.emptyText}>No transactions or messages yet</Text>
            </View>
          </View>
        ) : (
          <View style={styles.scrollView} />
        )
      ) : (
        <GestureDetector gesture={listSwipeGesture}>{listNode}</GestureDetector>
      )}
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
          onPress={handleFloatingSlipTap}>
          <Text style={[localStyles.floatingSlipText, {color: colors.onPrimary}]}>
            Create Slip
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
  floatingSlipListSpacer: {
    paddingTop: 68,
  },
  loadOlderFooterFixed: {
    height: 44,
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadOlderBtn: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCenteredWrap: {
    justifyContent: 'center',
    padding: spacing.md,
  },
});

export default React.memo(LedgerConversationTimeline);
