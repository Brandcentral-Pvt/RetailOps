import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Skeleton } from 'antd';
import { useLocation, useNavigate } from 'react-router-dom';
import { useDateRange } from '../../contexts/DateRangeContext';
import { readSellerSourceLink, sourceCalendarDate } from '../../utils/sellerSourceLinks.mjs';

const localDay = value => {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return null;
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
};

function ApplySource({ scope, children, onClear }) {
  const { startDate, endDate, updateDateRange } = useDateRange();
  const matches = !scope.startDate || localDay(startDate) === scope.startDate && localDay(endDate) === scope.endDate;
  const [ready, setReady] = useState(matches);
  // Consume the link once the provider reflects its dates. Later date-picker
  // edits belong to the user and must not reapply the original URL period.
  if (!ready && matches) setReady(true);
  useEffect(() => {
    if (ready || matches || scope.error) return;
    updateDateRange({ startDate: sourceCalendarDate(scope.startDate), endDate: sourceCalendarDate(scope.endDate, true), rangeType: 'custom' });
  }, [ready, matches, scope, updateDateRange]);

  if (scope.error) return <Alert type="error" showIcon title="Cannot open seller report" description={scope.error}
    action={<Button onClick={onClear}>Clear report link</Button>} style={{ margin: 24 }} />;
  if (!ready) return <div role="status" aria-label="Applying seller report filters" style={{ padding: 24 }}><Skeleton active paragraph={{ rows: 3 }} /></div>;
  return children(scope);
}

// Apply dates before mounting the source page, so its first request already
// has the linked seller and reporting period. Reset only when these link
// filters change; task/template query parameters retain their own lifecycle.
export default function SellerSourceRoute({ financial = false, advertising = false, children }) {
  const location = useLocation(), navigate = useNavigate();
  const scope = useMemo(() => readSellerSourceLink(location.search, { financial, advertising }), [location.search, financial, advertising]);
  const clear = () => {
    const params = new URLSearchParams(location.search);
    for (const key of financial ? ['sellerId', 'startDate', 'endDate'] : ['sellerId']) params.delete(key);
    if (advertising) { params.delete('marketplace'); params.delete('currency'); }
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true });
  };
  return <ApplySource key={scope.key} scope={scope} onClear={clear}>{children}</ApplySource>;
}
