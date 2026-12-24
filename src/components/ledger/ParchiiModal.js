import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Icon from 'react-native-vector-icons/Ionicons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {useTheme} from '../../context/ThemeContext';
import {useCurrencySymbol} from '../../hooks/useCurrencySymbol';
import {fontSize, fontWeight, radius, spacing} from '../../utils/theme';
import {hapticTap} from '../../utils/haptics';
import {withAlpha} from '../../utils/color';
import CTAButton from '../ui/ctabuttons';
import AppModal from '../ui/AppModal';
import {searchParchiiCatalogItems} from '../../services/ledgerDatabase';
import {
  calculateParchiiTotal,
  formatParchiiAmount,
  normalizeParchiiItemName,
  normalizeParchiiTitle,
  parseParchiiPrice,
  sanitizeParchiiItems,
} from '../../utils/parchiiPayload';

const createEmptyRow = (name = '', price = '') => ({
  id: `row_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  name: String(name || ''),
  price: price !== '' && price !== null && price !== undefined ? String(price) : '',
});

const sanitizePriceInput = value => {
  const cleaned = String(value || '').replace(/[^0-9.]/g, '');
  const parts = cleaned.split('.');
  if (parts.length <= 1) {
    return cleaned;
  }
  return `${parts[0]}.${parts.slice(1).join('').slice(0, 2)}`;
};

const formatSlipDateTime = timestamp => {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) {
    return '';
  }
  try {
    return new Date(ts).toLocaleString('en-IN', {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
};

const ParchiiModal = ({
  visible,
  contactName = 'Contact',
  initialMode = 'create', // 'create' | 'view'
  initialSlip = null, // { messageId, ledgerTxnId, isSender, payload, timestamp }
  canSyncSlip = false,
  syncingEntry = false,
  onClose,
  onConfirmParchii,
  onUpdateSlip,
  onReceiverConfirmSlip,
  onSyncSlip,
}) => {
  const insets = useSafeAreaInsets();
  const {colors} = useTheme();
  const currencySymbol = useCurrencySymbol();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [step, setStep] = useState('edit'); // 'view' | 'edit' | 'confirm'
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [title, setTitle] = useState('');
  const [rows, setRows] = useState(() => [createEmptyRow()]);
  const [activeRowId, setActiveRowId] = useState(null);
  const [activeField, setActiveField] = useState('name'); // 'name' | 'price'
  const [suggestions, setSuggestions] = useState([]);
  const [errorText, setErrorText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [modalRendered, setModalRendered] = useState(Boolean(visible));

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  const sheetTranslateY = useRef(new Animated.Value(320)).current;
  const titleInputRef = useRef(null);
  const nameInputRefs = useRef({});
  const priceInputRefs = useRef({});
  const scrollViewRef = useRef(null);

  useEffect(() => {
    if (visible && !modalRendered) {
      setModalRendered(true);
      return undefined;
    }
    let cancelled = false;
    if (visible && modalRendered) {
      overlayOpacity.setValue(0);
      sheetTranslateY.setValue(320);
      Animated.parallel([
        Animated.timing(overlayOpacity, {
          toValue: 1,
          duration: 220,
          useNativeDriver: true,
        }),
        Animated.spring(sheetTranslateY, {
          toValue: 0,
          tension: 70,
          friction: 12,
          useNativeDriver: true,
        }),
      ]).start();
    } else if (!visible && modalRendered) {
      Animated.parallel([
        Animated.timing(overlayOpacity, {
          toValue: 0,
          duration: 180,
          useNativeDriver: true,
        }),
        Animated.timing(sheetTranslateY, {
          toValue: 320,
          duration: 200,
          useNativeDriver: true,
        }),
      ]).start(({finished}) => {
        if (finished && !cancelled) {
          setModalRendered(false);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [visible, modalRendered, overlayOpacity, sheetTranslateY]);

  const viewedPayload = initialSlip?.payload || null;
  const isSender = initialSlip ? initialSlip.isSender !== false : true;

  const populateEditorFromSlip = useCallback(payload => {
    const cleanItems = Array.isArray(payload?.items) ? payload.items : [];
    const nextRows =
      cleanItems.length > 0
        ? cleanItems.map(item =>
            createEmptyRow(
              item.name,
              Number(item.price) > 0
                ? String(Math.round(Number(item.price) * 100) / 100)
                : '',
            ),
          )
        : [createEmptyRow()];
    setTitle(String(payload?.title || ''));
    setRows(nextRows);
    setActiveRowId(nextRows[0]?.id || null);
    setActiveField('name');
    setErrorText('');
    setSuggestions(searchParchiiCatalogItems('', 10));
    return nextRows[0]?.id || null;
  }, []);

  useEffect(() => {
    if (!visible) {
      return undefined;
    }
    setIsSubmitting(false);
    setErrorText('');
    if (initialMode === 'view' && initialSlip?.payload) {
      setIsEditingExisting(false);
      setStep('view');
      return undefined;
    }
    setIsEditingExisting(false);
    setStep('edit');
    const firstRowId = populateEditorFromSlip(null);
    const timer = setTimeout(() => {
      if (firstRowId) {
        nameInputRefs.current[firstRowId]?.focus?.();
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [initialMode, initialSlip, populateEditorFromSlip, visible]);

  const activeRow = useMemo(
    () => rows.find(row => row.id === activeRowId) || null,
    [activeRowId, rows],
  );

  useEffect(() => {
    if (!visible || step !== 'edit') {
      return;
    }
    const query = activeField === 'name' ? activeRow?.name || '' : '';
    setSuggestions(searchParchiiCatalogItems(query, 10));
  }, [activeField, activeRow?.name, step, visible]);

  const validItems = useMemo(() => sanitizeParchiiItems(rows), [rows]);
  const totalAmount = useMemo(() => calculateParchiiTotal(rows), [rows]);

  const focusRowField = useCallback((rowId, field = 'name') => {
    if (!rowId) {
      return;
    }
    setActiveRowId(rowId);
    setActiveField(field);
    setTimeout(() => {
      const targetRef =
        field === 'price'
          ? priceInputRefs.current[rowId]
          : nameInputRefs.current[rowId];
      targetRef?.focus?.();
      scrollViewRef.current?.scrollToEnd?.({animated: true});
    }, 40);
  }, []);

  const handleEnterEditFromView = useCallback(() => {
    if (!viewedPayload || !isSender) {
      return;
    }
    hapticTap();
    setIsEditingExisting(true);
    setStep('edit');
    const firstRowId = populateEditorFromSlip(viewedPayload);
    setTimeout(() => {
      if (firstRowId) {
        nameInputRefs.current[firstRowId]?.focus?.();
      }
    }, 100);
  }, [isSender, populateEditorFromSlip, viewedPayload]);

  const handleRowChange = useCallback((rowId, field, value) => {
    setErrorText('');
    setRows(prev =>
      prev.map(row => {
        if (row.id !== rowId) {
          return row;
        }
        return {
          ...row,
          [field]: field === 'price' ? sanitizePriceInput(value) : value,
        };
      }),
    );
  }, []);

  const handleAddRowAndFocus = useCallback(() => {
    const newRow = createEmptyRow();
    setRows(prev => [...prev, newRow]);
    focusRowField(newRow.id, 'name');
  }, [focusRowField]);

  const handlePriceSubmit = useCallback(
    rowIndex => {
      const currentRow = rows[rowIndex];
      const nextRow = rows[rowIndex + 1];
      if (nextRow) {
        focusRowField(nextRow.id, 'name');
        return;
      }
      const hasCurrentData =
        Boolean(normalizeParchiiItemName(currentRow?.name)) ||
        Boolean(String(currentRow?.price || '').trim());
      if (!hasCurrentData) {
        return;
      }
      handleAddRowAndFocus();
    },
    [focusRowField, handleAddRowAndFocus, rows],
  );

  const handleFooterNext = useCallback(() => {
    hapticTap();
    if (activeField === 'title') {
      const firstId = rows[0]?.id;
      if (firstId) {
        focusRowField(firstId, 'name');
      }
      return;
    }
    const targetRowId = activeRowId || rows[0]?.id;
    if (!targetRowId) {
      return;
    }
    const targetIndex = rows.findIndex(row => row.id === targetRowId);
    if (activeField === 'name') {
      focusRowField(targetRowId, 'price');
      return;
    }
    if (targetIndex >= 0) {
      handlePriceSubmit(targetIndex);
    }
  }, [activeField, activeRowId, focusRowField, handlePriceSubmit, rows]);

  const handleDeleteRow = useCallback(
    rowId => {
      hapticTap();
      setErrorText('');
      setRows(prev => {
        if (prev.length <= 1) {
          const fresh = createEmptyRow();
          focusRowField(fresh.id, 'name');
          return [fresh];
        }
        const index = prev.findIndex(r => r.id === rowId);
        const next = prev.filter(r => r.id !== rowId);
        if (activeRowId === rowId) {
          const fallback = next[Math.max(0, index - 1)] || next[0];
          if (fallback) {
            focusRowField(fallback.id, 'name');
          }
        }
        return next;
      });
    },
    [activeRowId, focusRowField],
  );

  const handleSelectSuggestion = useCallback(
    suggestion => {
      if (!suggestion) {
        return;
      }
      hapticTap();
      setErrorText('');
      const targetRowId = activeRowId || rows[rows.length - 1]?.id;
      const priceString =
        Number(suggestion.last_price) > 0
          ? String(Math.round(Number(suggestion.last_price) * 100) / 100)
          : '';
      setRows(prev =>
        prev.map(row =>
          row.id === targetRowId
            ? {
                ...row,
                name: String(suggestion.display_name || ''),
                price: priceString,
              }
            : row,
        ),
      );
      if (targetRowId) {
        focusRowField(targetRowId, 'price');
      }
    },
    [activeRowId, focusRowField, rows],
  );

  const handleProceedToConfirm = useCallback(() => {
    hapticTap();
    setErrorText('');
    const nonEmptyRows = rows.filter(
      row =>
        Boolean(normalizeParchiiItemName(row.name)) ||
        Boolean(String(row.price || '').trim()),
    );
    if (nonEmptyRows.length === 0) {
      setErrorText('Add at least one item and its price.');
      const firstId = rows[0]?.id;
      if (firstId) {
        focusRowField(firstId, 'name');
      }
      return;
    }
    for (let i = 0; i < nonEmptyRows.length; i += 1) {
      const row = nonEmptyRows[i];
      const itemName = normalizeParchiiItemName(row.name);
      const itemPrice = parseParchiiPrice(row.price);
      if (!itemName) {
        setErrorText(`Enter item name in row ${i + 1}.`);
        focusRowField(row.id, 'name');
        return;
      }
      if (itemPrice <= 0) {
        setErrorText(`Enter valid price for "${itemName}".`);
        focusRowField(row.id, 'price');
        return;
      }
    }
    Keyboard.dismiss();
    setStep('confirm');
  }, [focusRowField, rows]);

  const handleConfirmEntryType = useCallback(
    async entryType => {
      if (isSubmitting) {
        return;
      }
      setIsSubmitting(true);
      try {
        const cleanTitle = normalizeParchiiTitle(title);
        if (isEditingExisting && onUpdateSlip && initialSlip) {
          await onUpdateSlip({
            initialSlip,
            entryType,
            title: cleanTitle,
            items: validItems,
            totalAmount,
          });
        } else {
          await onConfirmParchii?.({
            entryType,
            title: cleanTitle,
            items: validItems,
            totalAmount,
          });
        }
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      initialSlip,
      isEditingExisting,
      isSubmitting,
      onConfirmParchii,
      onUpdateSlip,
      title,
      totalAmount,
      validItems,
    ],
  );

  const handleReceiverConfirmPress = useCallback(async () => {
    if (isSubmitting || !initialSlip || !onReceiverConfirmSlip) {
      return;
    }
    hapticTap();
    setIsSubmitting(true);
    try {
      await onReceiverConfirmSlip(initialSlip);
    } finally {
      setIsSubmitting(false);
    }
  }, [initialSlip, isSubmitting, onReceiverConfirmSlip]);

  const handleRequestClose = useCallback(() => {
    if (isSubmitting) {
      return;
    }
    Keyboard.dismiss();
    onClose?.();
  }, [isSubmitting, onClose]);

  const handleModalShow = useCallback(() => {
    if (step !== 'edit') {
      return;
    }
    const targetId = activeRowId || rows[0]?.id;
    if (!targetId) {
      return;
    }
    setTimeout(() => {
      nameInputRefs.current[targetId]?.focus?.();
    }, 60);
  }, [activeRowId, rows, step]);

  const headerTitle =
    step === 'view'
      ? viewedPayload?.title || 'Parchii Details'
      : step === 'confirm'
        ? isEditingExisting
          ? 'Update Parchii'
          : 'Confirm Parchii'
        : isEditingExisting
          ? 'Edit Parchii'
          : 'New Parchii';

  if (!modalRendered) {
    return null;
  }

  return (
    <AppModal
      visible={modalRendered}
      onShow={handleModalShow}
      onRequestClose={handleRequestClose}>
      <Animated.View style={[styles.overlay, {opacity: overlayOpacity}]}>
        <KeyboardAvoidingView
          style={styles.kavContainer}
          behavior="padding"
          enabled={step === 'edit'}>
          <TouchableOpacity
            style={styles.backdrop}
            activeOpacity={1}
            onPress={handleRequestClose}
          />
          <Animated.View
            style={[
              styles.sheet,
              {
                paddingBottom: Math.max(spacing.md, insets.bottom + spacing.xs),
                transform: [{translateY: sheetTranslateY}],
              },
            ]}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <View style={styles.headerTitleWrap}>
              <Icon name="receipt-outline" size={20} color={colors.primary} />
              <View style={styles.headerTextWrap}>
                <Text style={styles.headerTitle} numberOfLines={1}>
                  {headerTitle}
                </Text>
                <Text style={styles.headerSubtitle} numberOfLines={1}>
                  {contactName}
                </Text>
              </View>
            </View>
            {step === 'edit' ? (
              <View style={styles.headerActionsRow}>
                <TouchableOpacity
                  style={styles.headerCancelBtn}
                  activeOpacity={0.8}
                  disabled={isSubmitting}
                  onPress={handleRequestClose}>
                  <Text style={styles.headerCancelText}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.headerSaveBtn,
                    validItems.length === 0 && styles.saveBtnMuted,
                  ]}
                  activeOpacity={0.85}
                  disabled={isSubmitting}
                  onPress={handleProceedToConfirm}>
                  <Text style={styles.headerSaveText}>
                    {isEditingExisting ? 'Update' : 'Save Parchii'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                style={styles.closeBtn}
                onPress={handleRequestClose}
                disabled={isSubmitting}
                hitSlop={{top: 8, bottom: 8, left: 8, right: 8}}>
                <Icon name="close" size={22} color={colors.text.secondary} />
              </TouchableOpacity>
            )}
          </View>

          {step === 'view' && viewedPayload ? (
            <View style={styles.viewContainer}>
              <View style={styles.viewMetaBar}>
                <View
                  style={[
                    styles.typePill,
                    {
                      backgroundColor:
                        viewedPayload.entryType === 'paid'
                          ? withAlpha(colors.error, 0.12)
                          : withAlpha(colors.success, 0.12),
                    },
                  ]}>
                  <Text
                    style={[
                      styles.typePillText,
                      {
                        color:
                          viewedPayload.entryType === 'paid'
                            ? colors.error
                            : colors.success,
                      },
                    ]}>
                    {viewedPayload.entryType === 'paid' ? 'PAID' : 'GET'}
                  </Text>
                </View>
                {viewedPayload.confirmedByReceiver ? (
                  <View
                    style={[
                      styles.confirmedPill,
                      {backgroundColor: withAlpha(colors.success, 0.12)},
                    ]}>
                    <Icon name="checkmark-circle" size={14} color={colors.success} />
                    <Text style={[styles.confirmedPillText, {color: colors.success}]}>
                      Confirmed
                    </Text>
                  </View>
                ) : (
                  <View
                    style={[
                      styles.confirmedPill,
                      {backgroundColor: colors.surfaceMuted || colors.surface},
                    ]}>
                    <Icon
                      name="time-outline"
                      size={14}
                      color={colors.text.secondary}
                    />
                    <Text
                      style={[
                        styles.confirmedPillText,
                        {color: colors.text.secondary},
                      ]}>
                      Pending confirmation
                    </Text>
                  </View>
                )}
                {viewedPayload.editedAt > 0 ? (
                  <Text style={styles.editedMetaText}>Edited</Text>
                ) : null}
                {canSyncSlip && onSyncSlip ? (
                  <TouchableOpacity
                    style={[
                      styles.syncPillBtn,
                      {
                        borderColor: colors.primary,
                        backgroundColor: withAlpha(colors.primary, 0.08),
                      },
                    ]}
                    activeOpacity={0.8}
                    disabled={syncingEntry || isSubmitting}
                    onPress={() => {
                      hapticTap();
                      onSyncSlip(initialSlip);
                    }}>
                    <Icon name="sync-outline" size={13} color={colors.primary} />
                    <Text style={[styles.syncPillText, {color: colors.primary}]}>
                      {syncingEntry ? 'Syncing...' : 'Sync entry'}
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>

              {initialSlip?.timestamp || viewedPayload.createdAt ? (
                <Text style={styles.viewTimestamp}>
                  {formatSlipDateTime(
                    initialSlip?.timestamp || viewedPayload.createdAt,
                  )}
                </Text>
              ) : null}

              <View style={styles.summaryCard}>
                <View style={styles.viewTableHeader}>
                  <Text style={[styles.colHeaderText, styles.colNum]}>#</Text>
                  <Text style={[styles.colHeaderText, styles.colItem]}>Item</Text>
                  <Text style={[styles.colHeaderText, styles.viewColPrice]}>
                    Amount
                  </Text>
                </View>
                <ScrollView
                  style={styles.viewItemsScroll}
                  nestedScrollEnabled
                  showsVerticalScrollIndicator={false}>
                  {viewedPayload.items.map((item, idx) => (
                    <View key={`${item.name}_${idx}`} style={styles.viewItemRow}>
                      <Text style={styles.viewItemNum}>{idx + 1}</Text>
                      <Text style={styles.summaryItemName}>{item.name}</Text>
                      <Text style={styles.summaryItemPrice}>
                        {`${currencySymbol}${formatParchiiAmount(item.price)}`}
                      </Text>
                    </View>
                  ))}
                </ScrollView>
                <View style={styles.viewTotalDivider} />
                <View style={styles.viewTotalRow}>
                  <Text style={styles.viewTotalLabel}>
                    {`Total (${viewedPayload.items.length} ${viewedPayload.items.length === 1 ? 'item' : 'items'})`}
                  </Text>
                  <Text style={styles.viewTotalAmount}>
                    {`${currencySymbol}${formatParchiiAmount(viewedPayload.totalAmount)}`}
                  </Text>
                </View>
              </View>

              {isSubmitting ? (
                <View style={styles.submittingWrap}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={styles.submittingText}>Updating parchii...</Text>
                </View>
              ) : isSender ? (
                <View style={styles.viewActionsRow}>
                  <TouchableOpacity
                    style={styles.secondaryActionBtn}
                    activeOpacity={0.85}
                    onPress={handleRequestClose}>
                    <Text style={styles.secondaryActionText}>Close</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.primaryActionBtn}
                    activeOpacity={0.85}
                    onPress={handleEnterEditFromView}>
                    <Icon name="create-outline" size={18} color={colors.onPrimary} />
                    <Text style={styles.primaryActionText}>Edit Parchii</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.viewActionsRow}>
                  <TouchableOpacity
                    style={styles.secondaryActionBtn}
                    activeOpacity={0.85}
                    onPress={handleRequestClose}>
                    <Text style={styles.secondaryActionText}>Close</Text>
                  </TouchableOpacity>
                  {!viewedPayload.confirmedByReceiver ? (
                    <TouchableOpacity
                      style={[
                        styles.primaryActionBtn,
                        {backgroundColor: colors.success},
                      ]}
                      activeOpacity={0.85}
                      onPress={handleReceiverConfirmPress}>
                      <Icon
                        name="checkmark-circle-outline"
                        size={18}
                        color={colors.white}
                      />
                      <Text style={[styles.primaryActionText, {color: colors.white}]}>
                        Confirm Parchii
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              )}
            </View>
          ) : step === 'edit' ? (
            <>
              <View style={styles.titleInputWrap}>
                <TextInput
                  ref={titleInputRef}
                  style={styles.titleInput}
                  value={title}
                  onChangeText={setTitle}
                  placeholder="Bill / Note (optional, e.g. Grocery)"
                  placeholderTextColor={colors.text.secondary}
                  returnKeyType="next"
                  blurOnSubmit={false}
                  maxLength={80}
                  onFocus={() => setActiveField('title')}
                  onSubmitEditing={() => {
                    const firstId = rows[0]?.id;
                    if (firstId) {
                      focusRowField(firstId, 'name');
                    }
                  }}
                />
              </View>

              <View style={styles.tableHeader}>
                <Text style={[styles.colHeaderText, styles.colNum]}>#</Text>
                <Text style={[styles.colHeaderText, styles.colItem]}>Item Name</Text>
                <Text style={[styles.colHeaderText, styles.colPrice]}>
                  {`Price (${currencySymbol})`}
                </Text>
                <View style={styles.colActionSpacer} />
              </View>

              <ScrollView
                ref={scrollViewRef}
                style={styles.rowsScroll}
                contentContainerStyle={styles.rowsContent}
                keyboardShouldPersistTaps="always"
                showsVerticalScrollIndicator={false}>
                {rows.map((row, index) => {
                  const isActive = row.id === activeRowId;
                  return (
                    <View
                      key={row.id}
                      style={[styles.rowCard, isActive && styles.rowCardActive]}>
                      <Text style={styles.rowNum}>{index + 1}</Text>
                      <TextInput
                        ref={el => {
                          if (el) {
                            nameInputRefs.current[row.id] = el;
                          } else {
                            delete nameInputRefs.current[row.id];
                          }
                        }}
                        style={styles.nameInput}
                        value={row.name}
                        onChangeText={val => handleRowChange(row.id, 'name', val)}
                        placeholder="Item name"
                        placeholderTextColor={colors.text.light}
                        returnKeyType="next"
                        blurOnSubmit={false}
                        maxLength={80}
                        onFocus={() => {
                          setActiveRowId(row.id);
                          setActiveField('name');
                        }}
                        onSubmitEditing={() => focusRowField(row.id, 'price')}
                      />
                      <View style={styles.priceInputWrap}>
                        <Text style={styles.currencyPrefix}>{currencySymbol}</Text>
                        <TextInput
                          ref={el => {
                            if (el) {
                              priceInputRefs.current[row.id] = el;
                            } else {
                              delete priceInputRefs.current[row.id];
                            }
                          }}
                          style={styles.priceInput}
                          value={row.price}
                          onChangeText={val => handleRowChange(row.id, 'price', val)}
                          placeholder="0"
                          placeholderTextColor={colors.text.light}
                          keyboardType="decimal-pad"
                          returnKeyType="next"
                          blurOnSubmit={false}
                          maxLength={12}
                          onFocus={() => {
                            setActiveRowId(row.id);
                            setActiveField('price');
                          }}
                          onSubmitEditing={() => handlePriceSubmit(index)}
                        />
                      </View>
                      <TouchableOpacity
                        style={styles.deleteRowBtn}
                        onPress={() => handleDeleteRow(row.id)}
                        hitSlop={{top: 6, bottom: 6, left: 6, right: 6}}>
                        <Icon
                          name="close-circle-outline"
                          size={18}
                          color={colors.text.secondary}
                        />
                      </TouchableOpacity>
                    </View>
                  );
                })}
                <TouchableOpacity
                  style={styles.addRowBtn}
                  activeOpacity={0.8}
                  onPress={handleAddRowAndFocus}>
                  <Icon name="add-circle-outline" size={18} color={colors.primary} />
                  <Text style={styles.addRowText}>Add Row</Text>
                </TouchableOpacity>
              </ScrollView>

              {suggestions.length > 0 ? (
                <View style={styles.suggestionsWrap}>
                  <Text style={styles.suggestionsLabel}>Quick items</Text>
                  <ScrollView
                    horizontal
                    keyboardShouldPersistTaps="always"
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.suggestionsScroll}>
                    {suggestions.map(item => (
                      <TouchableOpacity
                        key={item.item_key}
                        style={styles.suggestionChip}
                        activeOpacity={0.8}
                        onPress={() => handleSelectSuggestion(item)}>
                        <Text style={styles.suggestionName} numberOfLines={1}>
                          {item.display_name}
                        </Text>
                        <Text style={styles.suggestionPrice}>
                          {`${currencySymbol}${formatParchiiAmount(item.last_price)}`}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>
                </View>
              ) : null}

              {errorText ? (
                <Text style={styles.errorText}>{errorText}</Text>
              ) : null}

              <View style={styles.footer}>
                <View style={styles.totalBlock}>
                  <Text style={styles.itemCountText}>
                    {`${validItems.length} ${validItems.length === 1 ? 'item' : 'items'}`}
                  </Text>
                  <Text style={styles.totalText}>
                    {`Total: ${currencySymbol}${formatParchiiAmount(totalAmount)}`}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.saveBtn}
                  activeOpacity={0.85}
                  onPress={handleFooterNext}>
                  <Text style={styles.saveBtnText}>Next</Text>
                  <Icon name="arrow-forward" size={16} color={colors.onPrimary} />
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <View style={styles.confirmContainer}>
              <View style={styles.summaryCard}>
                {title ? (
                  <Text style={styles.summaryTitle} numberOfLines={1}>
                    {normalizeParchiiTitle(title)}
                  </Text>
                ) : null}
                <Text style={styles.summaryAmount}>
                  {`${currencySymbol}${formatParchiiAmount(totalAmount)}`}
                </Text>
                <Text style={styles.summaryMeta}>
                  {`${validItems.length} ${validItems.length === 1 ? 'item' : 'items'} • ${isEditingExisting ? 'Ready to update' : 'Ready to record & send'}`}
                </Text>
                <ScrollView
                  style={styles.summaryItemsScroll}
                  nestedScrollEnabled
                  showsVerticalScrollIndicator={false}>
                  {validItems.map((item, idx) => (
                    <View key={`${item.name}_${idx}`} style={styles.summaryItemRow}>
                      <Text style={styles.summaryItemName} numberOfLines={1}>
                        {`${idx + 1}. ${item.name}`}
                      </Text>
                      <Text style={styles.summaryItemPrice}>
                        {`${currencySymbol}${formatParchiiAmount(item.price)}`}
                      </Text>
                    </View>
                  ))}
                </ScrollView>
              </View>

              <Text style={styles.confirmPrompt}>
                {isEditingExisting
                  ? 'Save updated Parchii as Paid or Get?'
                  : 'Use this Parchii as Paid or Get?'}
              </Text>

              {isSubmitting ? (
                <View style={styles.submittingWrap}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={styles.submittingText}>
                    {isEditingExisting ? 'Updating Parchii...' : 'Recording Parchii...'}
                  </Text>
                </View>
              ) : (
                <View style={styles.confirmActions}>
                  <CTAButton
                    kind="paid"
                    label="Paid"
                    style={styles.confirmCtaBtn}
                    onPress={() => handleConfirmEntryType('paid')}
                  />
                  <CTAButton
                    kind="get"
                    label="Get"
                    style={styles.confirmCtaBtn}
                    onPress={() => handleConfirmEntryType('get')}
                  />
                </View>
              )}

              <TouchableOpacity
                style={styles.backEditBtn}
                disabled={isSubmitting}
                onPress={() => setStep('edit')}>
                <Icon name="create-outline" size={16} color={colors.primary} />
                <Text style={styles.backEditText}>Back to edit items</Text>
              </TouchableOpacity>
            </View>
          )}
          </Animated.View>
        </KeyboardAvoidingView>
      </Animated.View>
    </AppModal>
  );
};

const createStyles = colors =>
  StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: colors.overlay,
    },
    kavContainer: {
      flex: 1,
      justifyContent: 'flex-end',
    },
    backdrop: {
      flex: 1,
    },
    sheet: {
      backgroundColor: colors.modal || colors.card,
      borderTopLeftRadius: radius.xl || 24,
      borderTopRightRadius: radius.xl || 24,
      maxHeight: '88%',
      paddingHorizontal: spacing.md,
      paddingTop: spacing.xs,
      elevation: 12,
      shadowColor: colors.shadow,
      shadowOffset: {width: 0, height: -4},
      shadowOpacity: 0.12,
      shadowRadius: 16,
    },
    handle: {
      width: 40,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.border,
      alignSelf: 'center',
      marginTop: spacing.xs,
      marginBottom: spacing.sm,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: spacing.sm,
    },
    headerTitleWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      flex: 1,
      marginRight: spacing.sm,
    },
    headerTextWrap: {
      flex: 1,
    },
    headerTitle: {
      fontSize: fontSize.large,
      fontWeight: fontWeight.bold,
      color: colors.text.primary,
    },
    headerSubtitle: {
      fontSize: fontSize.small,
      color: colors.text.secondary,
    },
    closeBtn: {
      padding: 4,
    },
    headerActionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    headerCancelBtn: {
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    headerCancelText: {
      fontSize: fontSize.small + 1,
      fontWeight: fontWeight.semibold,
      color: colors.text.primary,
    },
    headerSaveBtn: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: radius.pill,
      backgroundColor: colors.primary,
    },
    headerSaveText: {
      fontSize: fontSize.small + 1,
      fontWeight: fontWeight.bold,
      color: colors.onPrimary,
    },
    viewContainer: {
      paddingBottom: spacing.xs,
    },
    viewMetaBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs + 2,
      marginBottom: 4,
      flexWrap: 'wrap',
    },
    typePill: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radius.pill,
    },
    typePillText: {
      fontSize: 11,
      fontWeight: fontWeight.bold,
      letterSpacing: 0.5,
    },
    confirmedPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radius.pill,
    },
    confirmedPillText: {
      fontSize: 11,
      fontWeight: fontWeight.semibold,
    },
    editedMetaText: {
      fontSize: 11,
      color: colors.text.secondary,
      fontStyle: 'italic',
    },
    syncPillBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      marginLeft: 'auto',
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: radius.pill,
      borderWidth: 1,
    },
    syncPillText: {
      fontSize: 11,
      fontWeight: fontWeight.bold,
    },
    viewTimestamp: {
      fontSize: fontSize.small,
      color: colors.text.secondary,
      marginBottom: spacing.sm,
    },
    viewTableHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingBottom: 6,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      marginBottom: 4,
    },
    viewColPrice: {
      width: 90,
      textAlign: 'right',
    },
    viewItemsScroll: {
      maxHeight: 230,
    },
    viewItemRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 6,
      gap: spacing.xs,
    },
    viewItemNum: {
      width: 24,
      textAlign: 'center',
      fontSize: fontSize.xs,
      color: colors.text.secondary,
    },
    viewTotalDivider: {
      height: 1,
      backgroundColor: colors.border,
      marginVertical: spacing.xs + 2,
    },
    viewTotalRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    viewTotalLabel: {
      fontSize: fontSize.medium,
      fontWeight: fontWeight.semibold,
      color: colors.text.secondary,
    },
    viewTotalAmount: {
      fontSize: fontSize.large,
      fontWeight: fontWeight.bold,
      color: colors.text.primary,
    },
    viewActionsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
    },
    secondaryActionBtn: {
      flex: 1,
      minHeight: 46,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryActionText: {
      fontSize: fontSize.medium + 1,
      fontWeight: fontWeight.semibold,
      color: colors.text.primary,
    },
    primaryActionBtn: {
      flex: 1.4,
      minHeight: 46,
      borderRadius: radius.pill,
      backgroundColor: colors.primary,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
    },
    primaryActionText: {
      fontSize: fontSize.medium + 1,
      fontWeight: fontWeight.bold,
      color: colors.onPrimary,
    },
    titleInputWrap: {
      marginBottom: spacing.sm,
    },
    titleInput: {
      height: 44,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      paddingHorizontal: spacing.sm + 4,
      color: colors.text.primary,
      fontSize: fontSize.medium + 1,
    },
    tableHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: spacing.xs,
      paddingBottom: 6,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
    },
    colHeaderText: {
      fontSize: fontSize.small,
      fontWeight: fontWeight.semibold,
      color: colors.text.secondary,
      textTransform: 'uppercase',
      letterSpacing: 0.4,
    },
    colNum: {
      width: 24,
      textAlign: 'center',
    },
    colItem: {
      flex: 1,
      marginLeft: spacing.xs,
    },
    colPrice: {
      width: 102,
      textAlign: 'right',
      marginRight: spacing.xs,
    },
    colActionSpacer: {
      width: 28,
    },
    rowsScroll: {
      maxHeight: 260,
      marginTop: spacing.xs,
    },
    rowsContent: {
      paddingBottom: spacing.xs,
      gap: 6,
    },
    rowCard: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      paddingHorizontal: spacing.xs,
      paddingVertical: 4,
    },
    rowCardActive: {
      borderColor: colors.primary,
      backgroundColor: withAlpha(colors.primary, 0.04),
    },
    rowNum: {
      width: 24,
      textAlign: 'center',
      fontSize: fontSize.small,
      fontWeight: fontWeight.semibold,
      color: colors.text.secondary,
    },
    nameInput: {
      flex: 1,
      minHeight: 40,
      paddingHorizontal: spacing.xs + 2,
      paddingVertical: 6,
      fontSize: fontSize.medium + 1,
      color: colors.text.primary,
    },
    priceInputWrap: {
      width: 108,
      flexDirection: 'row',
      alignItems: 'center',
      borderLeftWidth: 1,
      borderLeftColor: colors.border,
      paddingLeft: spacing.xs + 2,
      marginLeft: spacing.xs,
    },
    currencyPrefix: {
      fontSize: fontSize.medium + 1,
      fontWeight: fontWeight.semibold,
      color: colors.text.secondary,
      marginRight: 2,
    },
    priceInput: {
      flex: 1,
      minHeight: 40,
      paddingVertical: 6,
      paddingHorizontal: 2,
      fontSize: fontSize.medium + 1,
      fontWeight: fontWeight.semibold,
      color: colors.text.primary,
      textAlign: 'right',
    },
    deleteRowBtn: {
      width: 28,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addRowBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'flex-start',
      gap: 6,
      paddingVertical: 6,
      paddingHorizontal: spacing.xs,
      marginTop: 2,
    },
    addRowText: {
      fontSize: fontSize.medium,
      fontWeight: fontWeight.semibold,
      color: colors.primary,
    },
    suggestionsWrap: {
      marginTop: spacing.xs,
      paddingTop: spacing.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
    },
    suggestionsLabel: {
      fontSize: fontSize.small,
      fontWeight: fontWeight.semibold,
      color: colors.text.secondary,
      marginBottom: 4,
    },
    suggestionsScroll: {
      gap: spacing.xs,
      paddingRight: spacing.sm,
    },
    suggestionChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.surfaceMuted || colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.sm + 2,
      paddingVertical: 6,
      maxWidth: 190,
    },
    suggestionName: {
      fontSize: fontSize.small + 1,
      fontWeight: fontWeight.medium,
      color: colors.text.primary,
      flexShrink: 1,
    },
    suggestionPrice: {
      fontSize: fontSize.small + 1,
      fontWeight: fontWeight.bold,
      color: colors.primary,
    },
    errorText: {
      marginTop: spacing.xs,
      fontSize: fontSize.small,
      color: colors.error,
      fontWeight: fontWeight.medium,
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: spacing.sm,
      paddingTop: spacing.sm,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      gap: spacing.sm,
    },
    totalBlock: {
      flex: 1,
    },
    itemCountText: {
      fontSize: fontSize.small,
      color: colors.text.secondary,
    },
    totalText: {
      fontSize: fontSize.regular,
      fontWeight: fontWeight.bold,
      color: colors.text.primary,
    },
    saveBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: colors.primary,
      paddingHorizontal: spacing.md + 2,
      paddingVertical: 12,
      borderRadius: radius.pill,
    },
    saveBtnMuted: {
      opacity: 0.7,
    },
    saveBtnText: {
      color: colors.onPrimary,
      fontSize: fontSize.medium + 1,
      fontWeight: fontWeight.bold,
    },
    confirmContainer: {
      paddingTop: spacing.xs,
      paddingBottom: spacing.xs,
    },
    summaryCard: {
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.md,
      marginBottom: spacing.md,
    },
    summaryTitle: {
      fontSize: fontSize.medium,
      fontWeight: fontWeight.semibold,
      color: colors.primary,
      marginBottom: 4,
    },
    summaryAmount: {
      fontSize: 26,
      fontWeight: fontWeight.bold,
      color: colors.text.primary,
    },
    summaryMeta: {
      fontSize: fontSize.small + 1,
      color: colors.text.secondary,
      marginTop: 2,
      marginBottom: spacing.sm,
    },
    summaryItemsScroll: {
      maxHeight: 170,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      paddingTop: spacing.xs,
    },
    summaryItemRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: 4,
      gap: spacing.sm,
    },
    summaryItemName: {
      flex: 1,
      fontSize: fontSize.medium,
      color: colors.text.primary,
    },
    summaryItemPrice: {
      fontSize: fontSize.medium,
      fontWeight: fontWeight.semibold,
      color: colors.text.primary,
    },
    confirmPrompt: {
      fontSize: fontSize.medium + 1,
      fontWeight: fontWeight.semibold,
      color: colors.text.primary,
      textAlign: 'center',
      marginBottom: spacing.sm + 4,
    },
    submittingWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      minHeight: 48,
    },
    submittingText: {
      fontSize: fontSize.medium,
      color: colors.text.secondary,
    },
    confirmActions: {
      flexDirection: 'row',
      gap: spacing.md,
    },
    confirmCtaBtn: {
      flex: 1,
    },
    backEditBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      marginTop: spacing.md,
      paddingVertical: spacing.xs,
    },
    backEditText: {
      fontSize: fontSize.medium,
      fontWeight: fontWeight.semibold,
      color: colors.primary,
    },
  });

export default React.memo(ParchiiModal);
