import {StyleSheet} from 'react-native';
import {LEDGER_CHAT_BUBBLE_COLORS} from '../../services/chatMessageStatus';
import {fontSize, fontWeight, spacing} from '../../utils/theme';

const hexToRgba = (hexColor, alpha = 1) => {
  const hex = String(hexColor || '').replace('#', '');
  if (hex.length !== 6) {
    return `rgba(79, 142, 247, ${alpha})`;
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

export const createLedgerContactDetailStyles = (colors, isDark) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    content: {
      flex: 1,
    },
    headerBlock: {
      backgroundColor: colors.headerBg,
      borderBottomWidth: 1,
      borderBottomColor: colors.headerBorder,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      elevation: 2,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 64,
      marginBottom: 0,
    },
    backButton: {
      padding: 6,
    },
    headerIdentity: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      minWidth: 0,
    },
    headerAvatar: {
      width: 56,
      height: 56,
      borderRadius: 28,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: 'rgba(240,253,244,0.38)',
      justifyContent: 'center',
      alignItems: 'center',
      marginLeft: spacing.xs,
      marginRight: spacing.sm,
      overflow: 'hidden',
    },
    headerAvatarImage: {
      width: '100%',
      height: '100%',
    },
    headerAvatarText: {
      fontSize: fontSize.regular,
      fontWeight: fontWeight.semibold,
      color: colors.text.primary,
    },
    headerTitle: {
      fontSize: fontSize.large,
      fontWeight: fontWeight.semibold,
      color: colors.headerText,
      textAlign: 'left',
    },
    headerSubtitle: {
      marginTop: 2,
      fontSize: fontSize.small,
      color: colors.headerSubtext,
      textAlign: 'left',
    },
    headerTitleBlock: {
      flex: 1,
      minHeight: 44,
      alignItems: 'flex-start',
      justifyContent: 'center',
      paddingHorizontal: spacing.xs,
    },
    backupButton: {
      width: 34,
      height: 34,
      borderRadius: 17,
      position: 'relative',
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: spacing.xs,
    },
    backupIconWrapper: {
      width: 34,
      height: 34,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backupSpinner: {
      position: 'absolute',
      width: 26,
      height: 26,
    },
    selectionHeaderTitle: {
      flex: 1,
      marginLeft: spacing.sm,
      fontSize: fontSize.large,
      fontWeight: fontWeight.semibold,
      color: colors.headerText,
    },
    selectionHeaderActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    selectionHeaderActionButton: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scrollView: {
      flex: 1,
    },
    scrollContent: {
      flexGrow: 1,
      padding: spacing.md,
      paddingBottom: spacing.md,
    },
    historySection: {
      marginTop: spacing.lg,
      marginBottom: 0,
    },
    chatList: {},
    timelineItemGrouped: {
      marginTop: 2,
    },
    timelineItemSpaced: {
      marginTop: 12,
    },
    datePill: {
      alignSelf: 'center',
      backgroundColor: colors.surfaceMuted,
      paddingVertical: 4,
      paddingHorizontal: 12,
      borderRadius: 999,
      marginBottom: spacing.sm,
    },
    datePillText: {
      fontSize: fontSize.small,
      color: colors.text.secondary,
      fontWeight: fontWeight.semibold,
    },
    chatRow: {
      width: '100%',
      alignItems: 'flex-end',
      marginBottom: 0,
    },
    chatRowDebit: {
      alignItems: 'flex-start',
    },
    chatBubble: {
      backgroundColor: colors.surface,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 10,
      width: '72%',
    },
    chatBubbleCredit: {
      alignSelf: 'flex-end',
      backgroundColor: isDark ? '#047857' : '#059669',
      borderColor: isDark ? '#065F46' : '#047857',
    },
    chatBubbleDebit: {
      alignSelf: 'flex-start',
      backgroundColor: colors.error,
      borderColor: colors.error,
    },
    chatHeader: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      flexWrap: 'wrap',
      gap: 8,
      marginBottom: 6,
    },
    chatHeaderRight: {
      marginLeft: 'auto',
      alignItems: 'flex-end',
      flexShrink: 1,
      minWidth: 0,
      gap: 4,
    },
    chatAmount: {
      fontSize: fontSize.large,
      fontWeight: fontWeight.bold,
      color: '#FFFFFF',
      flexShrink: 0,
    },
    chatAmountDebit: {
      color: '#FFFFFF',
    },
    chatTime: {
      fontSize: fontSize.small,
      color: colors.text.secondary,
    },
    chatTimeSent: {
      color: 'rgba(255, 255, 255, 0.82)',
    },
    backdatedMetaWrap: {
      alignSelf: 'flex-end',
      alignItems: 'flex-end',
      marginTop: 2,
      marginBottom: 4,
    },
    backdatedCreatedOnText: {
      fontSize: 10,
      fontWeight: fontWeight.medium,
      color: 'rgba(255, 255, 255, 0.85)',
      textTransform: 'lowercase',
      textAlign: 'right',
    },
    chatMetaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-end',
      gap: 4,
    },
    chatTickIcon: {
      marginTop: 1,
    },
    chatRemark: {
      fontSize: fontSize.medium,
      color: '#FFFFFF',
      width: '100%',
      flexShrink: 1,
    },
    editHistoryText: {
      marginTop: 4,
      fontSize: fontSize.small,
      color: 'rgba(255, 255, 255, 0.82)',
      lineHeight: 16,
    },
    chatMeta: {
      alignItems: 'flex-end',
      gap: 6,
    },
    chatMetaDebit: {
      alignItems: 'flex-start',
    },
    chatBalance: {
      marginTop: 6,
      fontSize: fontSize.small,
      color: colors.text.secondary,
    },
    chatMessageText: {
      fontSize: fontSize.medium,
      color: colors.text.primary,
      marginBottom: spacing.xs,
    },
    chatMessageTextSent: {
      color: '#FFFFFF',
    },
    chatBubbleSent: {
      backgroundColor: isDark
        ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.bg
        : LEDGER_CHAT_BUBBLE_COLORS.sent.light.bg,
      borderColor: isDark
        ? LEDGER_CHAT_BUBBLE_COLORS.sent.dark.border
        : LEDGER_CHAT_BUBBLE_COLORS.sent.light.border,
      alignSelf: 'flex-end',
      borderBottomRightRadius: 6,
    },
    chatBubbleReceived: {
      backgroundColor: isDark ? colors.surface : colors.card,
      alignSelf: 'flex-start',
      borderBottomLeftRadius: 6,
    },
    messageSelectableRow: {
      width: '100%',
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      borderRadius: 14,
      paddingVertical: 2,
    },
    messageSelectableRowSelected: {
      backgroundColor: isDark
        ? hexToRgba(colors.primary, 0.16)
        : hexToRgba(colors.primary, 0.08),
    },
    messageSelectableRowSent: {
      justifyContent: 'flex-end',
    },
    messageSelectableRowReceived: {
      justifyContent: 'flex-start',
    },
    messageSelectionDot: {
      width: 20,
      height: 20,
      borderRadius: 10,
      borderWidth: 2,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surface,
    },
    messageSelectionDotSelected: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    chatBubbleSelectedSent: {
      borderWidth: 2,
      borderColor: colors.primary,
      backgroundColor: isDark ? '#004B5C' : '#005A6E',
    },
    chatBubbleSelectedReceived: {
      borderWidth: 2,
      borderColor: colors.primary,
      backgroundColor: isDark ? hexToRgba(colors.primary, 0.34) : '#E6F0FF',
    },
    txnBubbleSelected: {
      borderWidth: 2.5,
      borderColor: colors.primary,
    },
    txnConfirmWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 6,
    },
    txnConfirmPill: {
      backgroundColor: '#FFFFFF',
      paddingHorizontal: 10,
      paddingVertical: 3,
      borderRadius: 999,
    },
    txnConfirmPillText: {
      fontSize: 12,
      fontWeight: fontWeight.bold,
      color: colors.primary,
    },
    txnReceiptWrap: {
      marginTop: spacing.xs,
      borderRadius: 10,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.border,
    },
    txnReceiptImage: {
      width: '100%',
      height: 132,
      backgroundColor: colors.surfaceMuted,
    },
    txnReceiptMissing: {
      marginTop: spacing.xs,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.sm,
      paddingVertical: 6,
      borderRadius: 8,
      backgroundColor: colors.surfaceMuted,
    },
    txnReceiptMissingText: {
      fontSize: fontSize.xs,
      color: colors.text.secondary,
    },
    txnParchiiBox: {
      marginTop: 4,
      paddingTop: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: 'rgba(255,255,255,0.22)',
      gap: 2,
    },
    txnParchiiTitle: {
      fontSize: fontSize.small + 1,
      fontWeight: fontWeight.semibold,
      color: '#FFFFFF',
      marginBottom: 2,
    },
    txnParchiiRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
    },
    txnParchiiItem: {
      flex: 1,
      fontSize: fontSize.medium,
      color: 'rgba(255,255,255,0.95)',
    },
    txnParchiiPrice: {
      fontSize: fontSize.medium,
      fontWeight: fontWeight.semibold,
      color: '#FFFFFF',
    },
    txnParchiiMore: {
      fontSize: 11,
      fontWeight: fontWeight.medium,
      color: 'rgba(255,255,255,0.85)',
      marginTop: 2,
    },
    txnSlipHintRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      marginTop: 4,
    },
    txnSlipHintText: {
      fontSize: 11,
      fontWeight: fontWeight.semibold,
      color: 'rgba(255,255,255,0.88)',
    },
    chatInputContainer: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      backgroundColor: colors.card,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      gap: spacing.sm,
    },
    chatInput: {
      flex: 1,
      backgroundColor: colors.input,
      borderRadius: 22,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
      fontSize: fontSize.medium,
      maxHeight: 100,
      color: colors.text.primary,
    },
    sendButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.panelMuted,
      alignItems: 'center',
      justifyContent: 'center',
    },
    inviteBanner: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      backgroundColor: isDark ? colors.surfaceMuted : '#FFF3CD',
      borderTopWidth: 1,
      borderTopColor: isDark ? colors.border : '#FFE69C',
    },
    inviteText: {
      fontSize: fontSize.small,
      color: isDark ? colors.warning : '#856404',
      flex: 1,
    },
    inviteButton: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.xs,
      backgroundColor: isDark ? colors.warning : '#FFC107',
      borderRadius: 8,
    },
    inviteButtonText: {
      fontSize: fontSize.small,
      fontWeight: fontWeight.semibold,
      color: isDark ? colors.black : '#856404',
    },
    emptyHistory: {
      backgroundColor: colors.card,
      borderRadius: 12,
      padding: 40,
      alignItems: 'center',
    },
    emptyText: {
      fontSize: fontSize.medium,
      color: colors.text.secondary,
      marginTop: 12,
    },
    bottomButtons: {
      flexDirection: 'row',
      paddingHorizontal: spacing.md,
      paddingTop: spacing.md,
      paddingBottom: spacing.md,
      gap: spacing.md,
      backgroundColor: colors.card,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    actionButton: {
      flex: 1,
      zIndex: 999,
    },
    optionsOverlay: {
      flex: 1,
      backgroundColor: colors.overlay,
      justifyContent: 'flex-end',
    },
    optionsOverlayTouchable: {
      flex: 1,
    },
    optionsContainer: {
      backgroundColor: colors.modal,
      borderTopLeftRadius: 20,
      borderTopRightRadius: 20,
      paddingBottom: spacing.lg,
      elevation: 10,
      shadowColor: colors.black,
      shadowOffset: {width: 0, height: -4},
      shadowOpacity: 0.3,
      shadowRadius: 8,
    },
    optionsHeader: {
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.lg,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    optionsTitle: {
      fontSize: fontSize.large,
      fontWeight: fontWeight.bold,
      color: colors.text.primary,
      textAlign: 'center',
    },
    optionButton: {
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.lg,
    },
    optionButtonTightRight: {
      paddingRight: spacing.sm,
    },
    optionRowWithWarning: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-start',
    },
    optionWarningButton: {
      width: 26,
      height: 26,
      marginLeft: 2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    optionItemRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    menuCard: {
      position: 'absolute',
      backgroundColor: colors.modal,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      shadowColor: colors.black,
      shadowOffset: {width: 0, height: 6},
      shadowOpacity: 0.2,
      shadowRadius: 10,
      elevation: 8,
    },
    menuRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 52,
    },
    menuItemLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      paddingRight: spacing.sm,
    },
    menuRowLabel: {
      fontSize: 15,
      color: colors.text.primary,
      fontWeight: fontWeight.medium,
      marginRight: spacing.sm,
      marginLeft: 10,
    },
    menuDivider: {
      height: 1,
      backgroundColor: colors.border,
      marginVertical: 8,
    },
    optionText: {
      fontSize: fontSize.regular,
      fontWeight: fontWeight.medium,
      color: colors.text.primary,
    },
    optionTextDisabled: {
      color: colors.text.light,
    },
    optionDelete: {
      backgroundColor: 'transparent',
    },
    optionDeleteText: {
      color: colors.error,
    },
    optionButtonDisabled: {
      opacity: 0.6,
    },
    optionButtonCancel: {
      borderTopWidth: 1,
      borderTopColor: colors.border,
      marginTop: spacing.sm,
    },
    optionTextCancel: {
      fontSize: fontSize.regular,
      fontWeight: fontWeight.medium,
      color: colors.text.secondary,
    },
  });

export default createLedgerContactDetailStyles;
