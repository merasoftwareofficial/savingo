export const PARCHII_PAYLOAD_VERSION = 1;

const MAX_ITEM_NAME_LENGTH = 80;
const MAX_TITLE_LENGTH = 80;

export const normalizeParchiiItemName = value =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ITEM_NAME_LENGTH);

export const normalizeParchiiItemKey = value =>
  normalizeParchiiItemName(value).toLowerCase();

export const normalizeParchiiTitle = value =>
  String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_LENGTH);

export const parseParchiiPrice = value => {
  const cleaned = String(value ?? '').replace(/,/g, '').trim();
  if (!cleaned) {
    return 0;
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.round(num * 100) / 100;
};

export const formatParchiiAmount = value => {
  const num = Math.round((Number(value) || 0) * 100) / 100;
  if (!Number.isFinite(num)) {
    return '0';
  }
  return Number.isInteger(num)
    ? num.toLocaleString('en-IN')
    : num.toLocaleString('en-IN', {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      });
};

export const sanitizeParchiiItems = (items = []) => {
  if (!Array.isArray(items)) {
    return [];
  }
  const sanitized = [];
  for (const item of items) {
    const name = normalizeParchiiItemName(item?.name);
    const price = parseParchiiPrice(item?.price);
    if (name && price > 0) {
      sanitized.push({name, price});
    }
  }
  return sanitized;
};

export const calculateParchiiTotal = (items = []) => {
  const total = sanitizeParchiiItems(items).reduce(
    (sum, item) => sum + item.price,
    0,
  );
  return Math.round(total * 100) / 100;
};

export const buildParchiiPayload = ({
  entryType = 'get',
  title = '',
  items = [],
  ledgerTxnId = null,
  messageId = '',
  confirmedByReceiver = false,
  confirmedAt = 0,
  editedAt = 0,
  createdAt = Date.now(),
} = {}) => {
  const cleanItems = sanitizeParchiiItems(items);
  const totalAmount = calculateParchiiTotal(cleanItems);
  const normalizedType = entryType === 'paid' ? 'paid' : 'get';
  const normalizedTitle = normalizeParchiiTitle(title);
  const timestamp = Number(createdAt) || Date.now();
  const cleanMessageId = String(messageId || '').trim();
  const cleanConfirmedAt = Number(confirmedAt) || 0;
  const cleanEditedAt = Number(editedAt) || 0;
  return {
    version: PARCHII_PAYLOAD_VERSION,
    kind: 'parchii',
    entryType: normalizedType,
    ...(normalizedTitle ? {title: normalizedTitle} : {}),
    totalAmount,
    items: cleanItems,
    ...(ledgerTxnId ? {ledgerTxnId: Number(ledgerTxnId) || String(ledgerTxnId)} : {}),
    ...(cleanMessageId ? {messageId: cleanMessageId} : {}),
    ...(confirmedByReceiver ? {confirmedByReceiver: true} : {}),
    ...(cleanConfirmedAt > 0 ? {confirmedAt: cleanConfirmedAt} : {}),
    ...(cleanEditedAt > 0 ? {editedAt: cleanEditedAt} : {}),
    createdAt: timestamp,
  };
};

export const serializeParchiiPayload = input =>
  JSON.stringify(buildParchiiPayload(input));

export const parseParchiiPayload = raw => {
  if (!raw) {
    return null;
  }
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object' || parsed.kind !== 'parchii') {
      return null;
    }
    const items = sanitizeParchiiItems(parsed.items);
    if (items.length === 0) {
      return null;
    }
    const totalAmount = calculateParchiiTotal(items);
    return {
      version: Number(parsed.version) || PARCHII_PAYLOAD_VERSION,
      kind: 'parchii',
      entryType: parsed.entryType === 'paid' ? 'paid' : 'get',
      title: normalizeParchiiTitle(parsed.title || ''),
      totalAmount,
      items,
      ledgerTxnId: parsed.ledgerTxnId ?? null,
      messageId: String(parsed.messageId || '').trim(),
      confirmedByReceiver: parsed.confirmedByReceiver === true,
      confirmedAt: Number(parsed.confirmedAt) || 0,
      editedAt: Number(parsed.editedAt) || 0,
      createdAt: Number(parsed.createdAt) || 0,
    };
  } catch {
    return null;
  }
};

export const buildParchiiSummaryText = (input, currencySymbol = '₹') => {
  const payload = input?.kind === 'parchii' ? input : parseParchiiPayload(input);
  if (!payload) {
    return 'Slip';
  }
  const typeLabel = payload.entryType === 'paid' ? 'Paid' : 'Get';
  const itemCount = payload.items.length;
  const itemLabel = `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
  const titlePart = payload.title ? ` • ${payload.title}` : '';
  return `Slip (${typeLabel})${titlePart} • ${itemLabel} • ${currencySymbol}${formatParchiiAmount(payload.totalAmount)}`;
};

export const formatParchiiForClipboard = (raw, formatCurrencyFn = null) => {
  const payload = parseParchiiPayload(raw);
  if (!payload) {
    return '';
  }
  const fmt = amount =>
    typeof formatCurrencyFn === 'function'
      ? formatCurrencyFn(amount)
      : `₹${formatParchiiAmount(amount)}`;
  const typeLabel = payload.entryType === 'paid' ? 'PAID' : 'GET';
  const header = payload.title
    ? `Slip (${typeLabel}) - ${payload.title}`
    : `Slip (${typeLabel})`;
  const lines = payload.items.map(
    (item, idx) => `${idx + 1}. ${item.name} - ${fmt(item.price)}`,
  );
  lines.push(`Total: ${fmt(payload.totalAmount)}`);
  return `${header}\n${lines.join('\n')}`;
};

export const getSlipStatusMeta = ({
  payload = null,
  isSender = false,
  hasSourceUser = true,
} = {}) => {
  if (payload?.confirmedByReceiver) {
    return {
      kind: 'confirmed',
      label: 'Confirmed',
      subLabel: '',
    };
  }
  if (!isSender && hasSourceUser) {
    return {
      kind: 'confirm_required',
      label: 'Confirm',
      subLabel: 'to update your metrics',
    };
  }
  return {
    kind: 'sender_editable',
    label: 'Tap to view / edit',
    subLabel: '',
  };
};
