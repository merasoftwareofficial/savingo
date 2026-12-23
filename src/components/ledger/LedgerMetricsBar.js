import React from 'react';
import LedgerSummaryHeader from '../../ui/LedgerSummaryHeader';
import {getLedgerNetOutstandingLabel} from '../../utils/ledgerBalanceLabel';

const LedgerMetricsBar = ({balance, formatCurrency, formatSignedBalance}) => (
  <LedgerSummaryHeader
    overallBalance={balance}
    formatCurrency={formatCurrency}
    formatSignedBalance={formatSignedBalance}
    netOutstandingLabel={getLedgerNetOutstandingLabel(balance?.netBalance)}
  />
);

export default React.memo(LedgerMetricsBar);
