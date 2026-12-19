import React,{useState,useMemo} from 'react';
import {Alert,Button,Drawer,Flex,Form,Radio,Segmented,Select,Typography,Input} from 'antd';
import {DownloadOutlined} from '@ant-design/icons';
const {Text}=Typography;

/**
 * Shared export drawer component.
 *
 * Encapsulates the common export UI pattern used by ADS, GMS and ASIN exports:
 *   - Drawer shell with open/close/busy state
   - Format selection (CSV / Excel)
   - Date range selection (current / custom / all history)
   - Seller and filter scoping (current page / all authorized / custom)
   - Error alert display
   - Cancel + primary export button in footer
   - Delegated submission via onSubmit(filters, format) — the parent owns the API call
   - Optional children injected inside the form (e.g. field selection)
   - Optional footer override
 *
 * Pluggable variations via props: title, width, entity grouping, trend detail,
 * seller options, and custom filter fields.
 *
 * Controlled props (optional): format, dateMode, scope, sellerId. When provided,
 * the component is controlled; otherwise it manages its own internal state.
 */
export default function ExportDrawer({
  open,
  onClose,
  onSubmit,
  busy,
  error,
  title = 'Export',
  width = 'min(560px, 100vw)',
  initialFilters = {},
  sellerOptions = [],
  showEntityGrouping = false,
  showTrendDetail = false,
  infoMessage,
  infoDescription,
  submitLabel,
  children,
  footer,
  // Controlled props (optional)
  formatProp,
  dateModeProp,
  scopeProp,
  sellerIdProp,
  onFormatChange,
  onDateModeChange,
  onScopeChange,
  onSellerIdChange,
  // Visibility toggles
  hideFormat = false,
  hideDates = false,
  hideScope = false,
}) {
  // Internal state (fallback when controlled props are not provided)
  const [draft, setDraft] = useState(initialFilters || {});
  const [scopeState, setScopeState] = useState('current');
  const [dateModeState, setDateModeState] = useState('current');
  const [formatState, setFormatState] = useState('xlsx');

  const scope = scopeProp !== undefined ? scopeProp : scopeState;
  const dateMode = dateModeProp !== undefined ? dateModeProp : dateModeState;
  const format = formatProp !== undefined ? formatProp : formatState;

  const setDraftField = (key, value) => setDraft(old => ({ ...old, [key]: value }));

  const selectedSellers = Array.isArray(draft.sellerId)
    ? draft.sellerId
    : draft.sellerId ? [draft.sellerId] : [];
  const sellerId = sellerIdProp !== undefined ? sellerIdProp : (selectedSellers.join(',') || undefined);

  const days =
    dateMode === 'all'
      ? 366
      : draft.endDate && draft.startDate
        ? (Date.parse(draft.endDate) - Date.parse(draft.startDate)) / 86400000 + 1
        : 1;
  const validDates =
    dateMode === 'all' || (days >= 1 && days <= 366);

  const setScopeMode = value => {
    if (onScopeChange) onScopeChange(value);
    else setScopeState(value);
    setDraft(old => ({
      ...old,
      sellerId: value === 'current' ? (initialFilters.sellerId || undefined) : undefined,
      brand: value === 'current' ? (initialFilters.brand || undefined) : undefined,
      category: value === 'current' ? (initialFilters.category || undefined) : undefined,
      currency: value === 'current' ? (initialFilters.currency || undefined) : undefined,
      marketplace: value === 'current' ? (initialFilters.marketplace || undefined) : undefined,
      search: value === 'current' ? (initialFilters.search || undefined) : undefined,
    }));
  };

  const setSellerId = v => {
    if (onSellerIdChange) onSellerIdChange(v);
    setDraftField('sellerId', v);
  };

  const select = (label, key, values) => (
    <Form.Item label={label}>
      <Select
        aria-label={'Export ' + label}
        allowClear
        showSearch
        optionFilterProp="label"
        placeholder={'All ' + label.toLowerCase() + 's'}
        value={draft[key]}
        options={values}
        onChange={v => setDraftField(key, v)}
        disabled={busy}
      />
    </Form.Item>
  );

  const submit = () => {
    const filters = { ...draft, sellerId, search: draft.search?.trim() || undefined };
    if (dateMode === 'all') {
      delete filters.startDate;
      delete filters.endDate;
      filters.allHistory = true;
    }
    if (format === 'csv') {
      filters.groupBy = 'asin';
      filters.granularity = 'day';
    }
    onSubmit(filters, format);
  };

  const currentFiltersSummary = useMemo(() => {
    const pairs = [
      ['Seller', draft.sellerId],
      ['Brand', draft.brand],
      ['Category', draft.category],
      ['Marketplace', draft.marketplace],
      ['Currency', draft.currency],
      ['Search', draft.search],
    ].filter(([, v]) => v);
    return pairs.length ? pairs.map(([k, v]) => k + ': ' + v).join(' · ') : 'No additional filters; all authorized sellers.';
  }, [draft.sellerId, draft.brand, draft.category, draft.marketplace, draft.currency, draft.search]);

  return (
    <Drawer
      title={title}
      open={open}
      width={width}
      onClose={() => { if (!busy) onClose(); }}
      keyboard={!busy}
      mask={{ closable: !busy }}
      styles={{
        body: {
          padding: 0,
          background: 'var(--bg-secondary)',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
        },
      }}
      footer={
        footer || (
          <Flex justify="flex-end" gap={8}>
            <Button disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              loading={busy}
              disabled={busy || !validDates || (scope === 'custom' && !sellerId)}
              onClick={submit}
            >
              {submitLabel || (format === 'csv' ? 'Queue CSV export' : 'Queue Excel export')}
            </Button>
          </Flex>
        )
      }
    >
      <Form layout="vertical" requiredMark={false} disabled={busy} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}

        {!hideFormat && (
          <Form.Item label="Report format">
            <Radio.Group
              value={format}
              onChange={e => {
                const f = e.target.value;
                setFormatState(f);
                if (onFormatChange) onFormatChange(f);
              }}
            >
              <Flex vertical gap={8}>
                <Radio value="xlsx">
                  Excel: complete data and analytics
                </Radio>
                <Radio value="csv">
                  CSV: complete source records
                </Radio>
              </Flex>
            </Radio.Group>
          </Form.Item>
        )}

        {infoMessage && (
          <Alert type="info" showIcon message={infoMessage} description={infoDescription} style={{ marginBottom: 16 }} />
        )}

        {showEntityGrouping && (
          <>
            <Form.Item label="Entity grouping">
              <Segmented
                block
                value={draft.groupBy || 'asin'}
                onChange={v => setDraftField('groupBy', v)}
                options={[
                  { label: 'ASIN', value: 'asin' },
                  { label: 'Parent ASIN', value: 'parent' },
                  { label: 'Seller', value: 'seller' },
                ]}
              />
            </Form.Item>
            {showTrendDetail && (
              <Form.Item label="Trend detail">
                <Segmented
                  block
                  value={draft.granularity || 'day'}
                  onChange={v => setDraftField('granularity', v)}
                  options={[
                    { label: 'Daily', value: 'day' },
                    { label: 'Weekly', value: 'week' },
                    { label: 'Monthly', value: 'month' },
                  ]}
                />
              </Form.Item>
            )}
          </>
        )}

        {!hideDates && (
          <>
            <Form.Item label="Report dates">
              <Radio.Group
                value={dateMode}
                onChange={e => {
                  const m = e.target.value;
                  setDateModeState(m);
                  if (onDateModeChange) onDateModeChange(m);
                  if (m === 'current') {
                    setDraftField('startDate', initialFilters.startDate);
                    setDraftField('endDate', initialFilters.endDate);
                  }
                }}
              >
                <Flex vertical gap={8}>
                  <Radio value="current">
                    Current report range{' '}
                    <Text type="secondary">
                      ({initialFilters.startDate || 'Not selected'} to {initialFilters.endDate || 'Not selected'})
                    </Text>
                  </Radio>
                  <Radio value="custom">Custom dates</Radio>
                  <Radio value="all">All available history</Radio>
                </Flex>
              </Radio.Group>
            </Form.Item>

            {dateMode === 'custom' && (
              <Form.Item label="Custom reporting dates">
                <Input
                  aria-label="Export reporting dates"
                  placeholder="Select date range"
                  disabled
                  readOnly
                />
                <Text type="secondary">
                  Use the date picker on the parent page to set custom dates.
                </Text>
              </Form.Item>
            )}

            {!validDates && (
              <Alert type="warning" message="Select a valid range of up to 366 days." showIcon />
            )}

            {dateMode === 'all' && (
              <Alert type="warning" showIcon message="All available stored history" description="No preceding comparison period is defined." />
            )}
          </>
        )}

        {!hideScope && (
          <>
            <Form.Item label="Seller and filter scope">
              <Radio.Group value={scope} onChange={e => setScopeMode(e.target.value)}>
                <Flex vertical gap={8}>
                  <Radio value="current">Use current page filters</Radio>
                  <Radio value="all">All authorized sellers (no catalog filters)</Radio>
                  <Radio value="custom">Choose seller and filters</Radio>
                </Flex>
              </Radio.Group>
            </Form.Item>

            {scope === 'custom' && (
              <>
                <Form.Item label="Sellers" required>
                  <Select
                    aria-label="Export seller"
                    mode="multiple"
                    allowClear
                    maxTagCount="responsive"
                    showSearch
                    optionFilterProp="label"
                    value={selectedSellers}
                    onChange={setSellerId}
                    options={sellerOptions.map(s => ({ value: s.id, label: s.name || s.id }))}
                    placeholder="Select one or more sellers"
                  />
                </Form.Item>
                {select('Brand', 'brand', (initialFilters.brands || []).map(v => ({ value: v, label: v })))}
                {select('Category', 'category', (initialFilters.categories || []).map(v => ({ value: v, label: v })))}
                {select('Marketplace', 'marketplace', (initialFilters.marketplaces || []).map(v => ({ value: v, label: v })))}
                {select('Currency', 'currency', (initialFilters.currencies || []).map(v => ({ value: v, label: v })))}
                <Form.Item label="Product search">
                  <Input
                    aria-label="Export product search"
                    value={draft.search || ''}
                    maxLength={120}
                    allowClear
                    onChange={e => setDraftField('search', e.target.value)}
                    placeholder="ASIN, SKU or title"
                  />
                </Form.Item>
              </>
            )}

            {scope === 'current' && (
              <Typography.Paragraph type="secondary">
                {currentFiltersSummary}
              </Typography.Paragraph>
            )}
          </>
        )}
        {children}
      </Form>
    </Drawer>
  );
}
