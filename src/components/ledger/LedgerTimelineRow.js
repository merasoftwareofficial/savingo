import React, {useCallback} from 'react';
import {View} from 'react-native';
import LedgerMessageBubble from './LedgerMessageBubble';
import LedgerTransactionBubble from './LedgerTransactionBubble';
import {
  formatIndianNumber,
  getMessageRenderMeta,
  getTransactionRenderMeta,
} from '../../utils/ledgerTimelineFormatters';

const formatSignedCurrency = (amount, currencySymbol) => {
  const num = Number(amount) || 0;
  const formatted = `${currencySymbol} ${formatIndianNumber(num)}`;
  return num < 0 ? `- ${formatted}` : formatted;
};

const LedgerTimelineRow = ({
  item,
  itemId,
  rowRefs,
  rowBoundsRef,
  selectionType,
  isSelected,
  isHighlighted,
  isSwiping = false,
  activeSwipeX = null,
  onRegisterSwipeTouch,
  balanceAfterValue,
  isImageMissing,
  currentUserId,
  conversationId,
  contactFirstName,
  isAppUser,
  isContactBlocked,
  currencySymbol,
  colors,
  styles,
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
}) => {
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

  if (!item || !item.data) {
    return null;
  }

  let content = null;
  if (item.type === 'message') {
    const message = item.data;
    const meta = getMessageRenderMeta(message);
    const replySenderLabel = meta.replyToId
      ? meta.replySenderId && meta.replySenderId === String(currentUserId || '')
        ? 'You'
        : contactFirstName
      : '';

    content = (
      <LedgerMessageBubble
        messageId={meta.messageId}
        timestamp={message.timestamp}
        text={message.message_text}
        messageType={meta.messageType}
        imageUri={message.image_uri || ''}
        mediaDurationMs={Number(message.media_duration_ms) || 0}
        isPlayed={Boolean(message.is_played)}
        isEdited={meta.isEdited}
        transactionRequestData={message.transaction_request_data || ''}
        preParsedParchii={meta.parsedParchii}
        preFormattedTimeLabel={meta.timeLabel}
        preFormattedDateLabel={meta.dateLabel}
        replyToMessageId={meta.replyToId}
        replyToText={message.reply_to_text || ''}
        replyToSenderLabel={replySenderLabel}
        replyToMessageType={message.reply_to_message_type || ''}
        isHighlighted={isHighlighted}
        isSwiping={isSwiping}
        activeSwipeX={activeSwipeX}
        onRegisterSwipeTouch={onRegisterSwipeTouch}
        currencySymbol={currencySymbol}
        deliveryStatusValue={message.delivery_status}
        onRetry={onRetryMessage}
        onImagePress={onPreviewImage}
        onVoicePlayed={onVoicePlayed}
        onSlipPress={onChatSlipPress}
        onSwipeReply={isContactBlocked ? undefined : onSwipeReplyMessage}
        onReplyQuotePress={onReplyQuotePress}
        onSingleTapMessage={onSingleTapMessage}
        ownerId={message.sender_id}
        receiverId={message.receiver_id}
        conversationId={message.conversation_id || conversationId}
        isSent={message.sender_id === currentUserId}
        isSelected={isSelected}
        isSelectionMode={selectionType !== null}
        showDate={item.showDate}
        timelineSpacing={item.timelineSpacing}
        styles={styles}
        colors={colors}
        enterSelectionMode={onEnterMessageSelection}
        toggleMessageSelection={onToggleMessageSelection}
      />
    );
  } else {
    const transaction = item.data;
    const meta = getTransactionRenderMeta(transaction);
    const isOwnTransaction = Boolean(isOwnLedgerTransaction?.(transaction));

    content = (
      <LedgerTransactionBubble
        transaction={transaction}
        showDate={item.showDate}
        timelineSpacing={item.timelineSpacing}
        isAppUser={isAppUser}
        selectionType={selectionType}
        isSelected={isSelected}
        isHighlighted={isHighlighted}
        isSwiping={isSwiping}
        activeSwipeX={activeSwipeX}
        onRegisterSwipeTouch={onRegisterSwipeTouch}
        isOwnTransaction={isOwnTransaction}
        ownerBadgeLabel={isOwnTransaction ? 'You' : contactFirstName}
        hasBackdatedTag={meta.hasBackdatedTag}
        createdOnLabel={meta.createdOnLabel}
        dateLabel={meta.dateLabel}
        timeLabel={meta.timeLabel}
        formattedAmount={`${currencySymbol} ${meta.amountAbsFormatted}`}
        formattedBalanceAfter={formatSignedCurrency(balanceAfterValue, currencySymbol)}
        editHistory={meta.editHistory}
        linkedSlipPayload={meta.linkedSlipPayload}
        isImageMissing={isImageMissing}
        currencySymbol={currencySymbol}
        colors={colors}
        styles={styles}
        deletedUiStyles={deletedUiStyles}
        renderDeletedBadge={renderDeletedBadge}
        renderDeletedNote={renderDeletedNote}
        onPressSlip={onOpenTxnSlip}
        onOpenOptions={onOpenTxnOptions}
        onToggleSelection={onToggleTxnSelection}
        onStartDragSelection={onStartTxnDragSelection}
        onSwipeReply={isContactBlocked ? undefined : onSwipeReplyTransaction}
        onPreviewImage={onPreviewImage}
        onImageError={onTxnImageError}
      />
    );
  }

  return <View ref={selectionType && itemId ? handleRef : undefined}>{content}</View>;
};

export default React.memo(LedgerTimelineRow);
