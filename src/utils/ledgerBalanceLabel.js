export const getLedgerNetOutstandingLabel = netBalance => {
  if (Number(netBalance) > 0) {
    return 'Collect';
  }
  if (Number(netBalance) < 0) {
    return 'You Pay';
  }
  return 'Settled';
};
