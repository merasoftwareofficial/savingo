export const getChatMessageStatus = value => {
  const status = String(value || 'pending').toLowerCase();
  if (status === 'failed') return {icon: 'alert-circle-outline', label: 'Failed. Tap to retry', failed: true};
  if (status === 'read') return {icon: 'checkmark-done', label: 'Read', read: true};
  if (status === 'delivered') return {icon: 'checkmark-done', label: 'Delivered'};
  if (['sent', 'accepted', 'pushed'].includes(status)) return {icon: 'checkmark', label: 'Sent'};
  return {icon: 'time-outline', label: status === 'queued' ? 'Waiting for connection' : 'Sending'};
};

const DELIVERY_LIST_COLOR = '#007F99';
const DELIVERY_BUBBLE_COLOR = '#66E4EE';

// SSOT palette for Ledger Talk outgoing chat bubbles.
export const LEDGER_CHAT_BUBBLE_COLORS = {
  sent: {
    light: {bg: '#007F99', border: '#006B80'},
    dark: {bg: '#00667A', border: '#005263'},
  },
};

// Outgoing-message indicator shared by the chat bubble and the contact list:
// sending/sent = no icon, delivered = paper plane, read = open eye (shared cyan-light on teal bubble).
export const getChatStatusIndicator = (value, mutedColor) => {
  const status = getChatMessageStatus(value);
  if (status.failed) return {status, tone: 0, icon: status.icon, color: '#EF4444', bubbleColor: '#FECACA'};
  if (status.read) return {status, tone: 2, icon: 'eye-outline', color: DELIVERY_LIST_COLOR, bubbleColor: DELIVERY_BUBBLE_COLOR};
  if (status.icon === 'checkmark-done') return {status, tone: 1, icon: 'paper-plane-outline', color: DELIVERY_LIST_COLOR, bubbleColor: DELIVERY_BUBBLE_COLOR};
  return {status, tone: 0, icon: null, color: mutedColor, bubbleColor: DELIVERY_BUBBLE_COLOR};
};
