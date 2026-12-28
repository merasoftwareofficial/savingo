import React, {useCallback, useRef} from 'react';
import {Image, StyleSheet, Text, TouchableOpacity, View} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import TapEffect from '../ui/TapEffect';
import SwipeReplyRow from './SwipeReplyRow';
import {getDeletedTapEffectProps, withDeletedStyle} from '../ui/deleteui';
import {toMediaFileUri} from '../../services/mediaStorageService';
import {
  formatParchiiAmount,
  getSlipStatusMeta,
  parseParchiiPayload,
} from '../../utils/parchiiPayload';

const CONFIRM_GREEN = '#A7F3D0';
const SLIP_DIVIDER_DELETED = 'rgba(15, 23, 42, 0.12)';
const SLIP_BORDER_UNAPPROVED = 'rgba(255,255,255,0.55)';
const SLIP_HINT_LIGHT = 'rgba(255,255,255,0.88)';

const LedgerTransactionBubble = ({
  transaction,
  showDate,
  timelineSpacing,
  isAppUser,
  selectionType,
  isSelected,
  isHighlighted,
  isSwiping = false,
  activeSwipeX = null,
  onRegisterSwipeTouch,
  isOwnTransaction,
  ownerBadgeLabel,
  hasBackdatedTag,
  createdOnLabel,
  dateLabel,
  timeLabel,
  formattedAmount,
  formattedBalanceAfter,
  editHistory,
  linkedSlipPayload: preParsedSlipPayload,
  isImageMissing,
  currencySymbol,
  colors,
  styles,
  deletedUiStyles,
  renderDeletedBadge,
  renderDeletedNote,
  onPressSlip,
  onOpenOptions,
  onToggleSelection,
  onStartDragSelection,
  onSwipeReply,
  onPreviewImage,
  onImageError,
}) => {
  const txnId = String(transaction?.id || '').trim();
  const isDeleted = Number(transaction?.is_deleted) === 1;
  const txnImageFileUri = transaction ? toMediaFileUri(transaction.image_uri) : '';
  const linkedSlipPayload =
    preParsedSlipPayload !== undefined
      ? preParsedSlipPayload
      : transaction?.parchii_data
        ? parseParchiiPayload(transaction.parchii_data)
        : null;

  const latestActionContextRef = useRef(null);
  latestActionContextRef.current = {
    transaction,
    txnId,
    isDeleted,
    selectionType,
    linkedSlipPayload,
    txnImageFileUri,
    onToggleSelection,
    onStartDragSelection,
    onPressSlip,
    onOpenOptions,
    onPreviewImage,
    onImageError,
  };

  const handleTxnSinglePress = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (!ctx?.transaction) return;
    if (ctx.selectionType === 'transaction') {
      if (ctx.txnId) ctx.onToggleSelection?.(ctx.txnId);
      return;
    }
    if (!ctx.isDeleted && ctx.linkedSlipPayload) {
      ctx.onPressSlip?.(ctx.transaction, ctx.linkedSlipPayload);
      return;
    }
    ctx.onOpenOptions?.(ctx.transaction);
  }, []);

  const handleTxnLongPress = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (ctx?.txnId) {
      ctx.onStartDragSelection?.(ctx.txnId);
    }
  }, []);

  const handleReceiptPress = useCallback(() => {
    const ctx = latestActionContextRef.current;
    if (!ctx) return;
    if (ctx.selectionType === 'transaction') {
      if (ctx.txnId) ctx.onToggleSelection?.(ctx.txnId);
      return;
    }
    if (ctx.txnImageFileUri) {
      ctx.onPreviewImage?.(ctx.txnImageFileUri);
    }
  }, []);

  const handleReceiptError = useCallback(() => {
    const id = latestActionContextRef.current?.txnId;
    if (id) {
      latestActionContextRef.current?.onImageError?.(id);
    }
  }, []);

  if (!transaction) {
    return null;
  }

  const isPaid = transaction.type === 'paid';
  const hasSyncedTag = String(transaction.sync_tag || '').toLowerCase() === 'synced';
  const isUnapprovedSlip = !isDeleted && Number(transaction.is_approved ?? 1) === 0;
  const slipMeta =
    !isDeleted && linkedSlipPayload
      ? getSlipStatusMeta({
          payload: linkedSlipPayload,
          isSender:
            isOwnTransaction || !String(transaction.source_user_id || '').trim(),
          hasSourceUser: Boolean(String(transaction.source_user_id || '').trim()),
        })
      : null;

  return (
    <View style={timelineSpacing === 'spaced' ? styles.timelineItemSpaced : null}>
      {showDate ? (
        <View style={styles.datePill}>
          <Text style={styles.datePillText}>{dateLabel}</Text>
        </View>
      ) : null}
      <SwipeReplyRow
        enabled={!selectionType && !isDeleted && isAppUser === true && Boolean(onSwipeReply)}
        isHighlighted={isHighlighted}
        isSwiping={isSwiping}
        activeSwipeX={activeSwipeX}
        resetKey={txnId ? `txn:${txnId}` : ''}
        primaryColor={colors.primary}
        swipePayload={transaction}
        onSwipeReply={onSwipeReply}
        onRegisterSwipeTouch={onRegisterSwipeTouch}>
        <TapEffect
          style={[styles.chatRow, isPaid && styles.chatRowDebit]}
          {...getDeletedTapEffectProps(false, handleTxnSinglePress)}
          onLongPress={txnId ? handleTxnLongPress : undefined}
          onPress={handleTxnSinglePress}
          delayLongPress={250}>
          <View
            style={[
              styles.messageSelectableRow,
              isPaid ? styles.messageSelectableRowReceived : styles.messageSelectableRowSent,
            ]}>
            {selectionType === 'transaction' ? (
              <View
                style={[
                  styles.messageSelectionDot,
                  isSelected && styles.messageSelectionDotSelected,
                ]}>
                {isSelected ? (
                  <Icon name="checkmark" size={12} color={colors.white} />
                ) : null}
              </View>
            ) : null}
            <View
              style={[
                styles.chatBubble,
                isPaid ? styles.chatBubbleDebit : styles.chatBubbleCredit,
                isDeleted && deletedUiStyles.bubble,
                isUnapprovedSlip && localStyles.unapprovedSlip,
                isSelected && styles.txnBubbleSelected,
              ]}>
              <View style={styles.chatHeader}>
                <Text
                  style={withDeletedStyle(
                    isDeleted,
                    [styles.chatAmount, isPaid && styles.chatAmountDebit],
                    deletedUiStyles.amount,
                  )}>
                  {`${isPaid ? '-' : '+'} ${formattedAmount}`}
                </Text>
                <View style={styles.chatHeaderRight}>
                  <Text
                    style={withDeletedStyle(
                      isDeleted,
                      [styles.chatTime, styles.chatTimeSent],
                      deletedUiStyles.mutedText,
                    )}>
                    {`${ownerBadgeLabel} • ${timeLabel}${
                      hasSyncedTag ? ' • synced' : ''
                    }${hasBackdatedTag ? ' • backdated' : ''}${
                      isUnapprovedSlip ? ' • Pending approval' : ''
                    }`}
                  </Text>
                  {renderDeletedBadge(isDeleted)}
                  {hasBackdatedTag ? (
                    <View style={styles.backdatedMetaWrap}>
                      <Text
                        style={withDeletedStyle(
                          isDeleted,
                          [styles.backdatedCreatedOnText],
                          deletedUiStyles.mutedMetaText,
                        )}>
                        {`created on ${createdOnLabel}`}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>
              {isDeleted ? renderDeletedNote(isDeleted) : null}
              {linkedSlipPayload ? (
                <View
                  style={[
                    styles.txnParchiiBox,
                    isDeleted && localStyles.parchiiDeletedDivider,
                  ]}>
                  {linkedSlipPayload.title ? (
                    <Text
                      style={withDeletedStyle(
                        isDeleted,
                        [styles.txnParchiiTitle],
                        deletedUiStyles.mutedText,
                      )}>
                      {linkedSlipPayload.title}
                    </Text>
                  ) : null}
                  {linkedSlipPayload.items.slice(0, 4).map((parchiiItem, idx) => (
                    <View key={`${parchiiItem.name}_${idx}`} style={styles.txnParchiiRow}>
                      <Text
                        style={withDeletedStyle(
                          isDeleted,
                          [styles.txnParchiiItem],
                          deletedUiStyles.mutedText,
                        )}
                        numberOfLines={1}>
                        {`${idx + 1}. ${parchiiItem.name}`}
                      </Text>
                      <Text
                        style={withDeletedStyle(
                          isDeleted,
                          [styles.txnParchiiPrice],
                          deletedUiStyles.mutedText,
                        )}>
                        {`${currencySymbol}${formatParchiiAmount(parchiiItem.price)}`}
                      </Text>
                    </View>
                  ))}
                  {linkedSlipPayload.items.length > 4 ? (
                    <Text
                      style={withDeletedStyle(
                        isDeleted,
                        [styles.txnParchiiMore],
                        deletedUiStyles.mutedMetaText,
                      )}>
                      {`+${linkedSlipPayload.items.length - 4} more items`}
                    </Text>
                  ) : null}
                </View>
              ) : transaction.note ? (
                <Text
                  style={withDeletedStyle(
                    isDeleted,
                    [styles.chatRemark],
                    deletedUiStyles.mutedText,
                  )}>
                  {transaction.note}
                </Text>
              ) : null}
              {!isDeleted && linkedSlipPayload && slipMeta ? (
                <View style={styles.txnSlipHintRow}>
                  <Icon
                    name={
                      linkedSlipPayload.confirmedByReceiver
                        ? 'checkmark-circle'
                        : 'receipt-outline'
                    }
                    size={12}
                    color={
                      linkedSlipPayload.confirmedByReceiver
                        ? CONFIRM_GREEN
                        : SLIP_HINT_LIGHT
                    }
                  />
                  {slipMeta.kind === 'confirm_required' ? (
                    <View style={styles.txnConfirmWrap}>
                      <View style={styles.txnConfirmPill}>
                        <Text style={styles.txnConfirmPillText}>{slipMeta.label}</Text>
                      </View>
                      <Text style={styles.txnSlipHintText}>{slipMeta.subLabel}</Text>
                    </View>
                  ) : (
                    <Text
                      style={[
                        styles.txnSlipHintText,
                        slipMeta.kind === 'confirmed' && localStyles.confirmedText,
                      ]}>
                      {slipMeta.kind === 'confirmed'
                        ? 'Confirmed • Tap to view'
                        : slipMeta.label}
                    </Text>
                  )}
                </View>
              ) : null}
              {txnImageFileUri ? (
                isImageMissing ? (
                  <View style={styles.txnReceiptMissing}>
                    <Icon name="image-outline" size={14} color={colors.text.secondary} />
                    <Text style={styles.txnReceiptMissingText}>Bill photo unavailable</Text>
                  </View>
                ) : (
                  <TouchableOpacity
                    activeOpacity={0.88}
                    style={styles.txnReceiptWrap}
                    onPress={handleReceiptPress}>
                    <Image
                      source={{uri: txnImageFileUri}}
                      style={styles.txnReceiptImage}
                      resizeMode="cover"
                      onError={handleReceiptError}
                    />
                  </TouchableOpacity>
                )
              ) : null}
              {editHistory.length > 1 ? (
                <Text
                  style={withDeletedStyle(
                    isDeleted,
                    [styles.editHistoryText],
                    deletedUiStyles.mutedMetaText,
                  )}>
                  {`edited amount: ${editHistory
                    .map(value => formatParchiiAmount(Math.abs(Number(value) || 0)))
                    .join(' -> ')}`}
                </Text>
              ) : null}
            </View>
          </View>
          <View style={[styles.chatMeta, isPaid && styles.chatMetaDebit]}>
            <Text style={styles.chatBalance}>{formattedBalanceAfter}</Text>
          </View>
        </TapEffect>
      </SwipeReplyRow>
    </View>
  );
};

const localStyles = StyleSheet.create({
  unapprovedSlip: {
    opacity: 0.85,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: SLIP_BORDER_UNAPPROVED,
  },
  parchiiDeletedDivider: {
    borderTopColor: SLIP_DIVIDER_DELETED,
  },
  confirmedText: {
    color: CONFIRM_GREEN,
  },
});

export default React.memo(LedgerTransactionBubble);
