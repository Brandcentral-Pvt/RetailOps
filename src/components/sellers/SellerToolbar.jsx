import React from 'react';
import { Input, Select, Button } from 'antd';
import { SearchOutlined, ReloadOutlined, UploadOutlined, CloseOutlined } from '@ant-design/icons';
import styles from './SellerWorkspaceChrome.module.css';

export default function SellerToolbar({
  searchQuery, onSearchChange, activeTab, onTabChange,
  marketplaceFilter, onMarketplaceChange, managerFilter, onManagerChange,
  canAccessAmazon, canAccessAjio, canAccessMyntra, managersList = [],
  onRefresh, loading, error, canCatalogImport, onOpenBulkImport,
  sellersLength, totalItems, onReset, hasActiveFilters,
}) {
  const marketplaceOptions = [
    { label: 'All marketplaces', value: 'all' },
    ...(canAccessAmazon ? [{ label: 'Amazon.in', value: 'amazon.in' }] : []),
    ...(canAccessAjio ? [{ label: 'Ajio', value: 'ajio' }] : []),
    ...(canAccessMyntra ? [{ label: 'Myntra', value: 'myntra' }] : []),
  ];
  // Options are already restricted to eligible managers by the scoped API.
  const managerOptions = [
    { label: 'All managers', value: 'all' },
    ...managersList.map(manager => ({
      label: [manager.firstName, manager.lastName].filter(Boolean).join(' ') || 'Unnamed manager',
      value: manager._id,
    })),
  ];
  const chips = [
    searchQuery ? { key: 'search', label: `Search: ${searchQuery}`, clear: () => onSearchChange('') } : null,
    activeTab !== 'all' ? { key: 'status', label: `Status: ${activeTab}`, clear: () => onTabChange('all') } : null,
    marketplaceFilter !== 'all' ? {
      key: 'marketplace',
      label: `Marketplace: ${marketplaceOptions.find(option => option.value === marketplaceFilter)?.label || marketplaceFilter}`,
      clear: () => onMarketplaceChange('all'),
    } : null,
    managerFilter !== 'all' ? {
      key: 'manager',
      label: `Manager: ${managerOptions.find(option => option.value === managerFilter)?.label || 'Selected manager'}`,
      clear: () => onManagerChange('all'),
    } : null,
  ].filter(Boolean);

  return (
    <section className={styles.toolbar} aria-label="Seller filters">
      <div className={styles.filterGrid}>
        <div className={`${styles.filterField} ${styles.searchField}`}>
          <label className={styles.fieldLabel} htmlFor="seller-workspace-search">Search sellers</label>
          <Input
            id="seller-workspace-search" aria-label="Search sellers"
            placeholder="Search storefronts..." value={searchQuery}
            onChange={event => onSearchChange(event.target.value)}
            prefix={<SearchOutlined aria-hidden="true" />} allowClear
          />
        </div>
        <div className={styles.filterField}>
          <label className={styles.fieldLabel} htmlFor="seller-workspace-status">Status</label>
          <Select
            id="seller-workspace-status" aria-label="Seller status"
            value={activeTab} onChange={onTabChange}
            options={[
              { label: 'All statuses', value: 'all' },
              { label: 'Active', value: 'Active' },
              { label: 'Paused', value: 'Paused' },
            ]}
          />
        </div>
        <div className={styles.filterField}>
          <label className={styles.fieldLabel} htmlFor="seller-workspace-marketplace">Marketplace</label>
          <Select
            id="seller-workspace-marketplace" aria-label="Seller marketplace"
            value={marketplaceFilter} onChange={onMarketplaceChange}
            showSearch optionFilterProp="label" options={marketplaceOptions}
          />
        </div>
        <div className={styles.filterField}>
          <label className={styles.fieldLabel} htmlFor="seller-workspace-manager">Account manager</label>
          <Select
            id="seller-workspace-manager" aria-label="Seller manager"
            value={managerFilter} onChange={onManagerChange}
            showSearch optionFilterProp="label" options={managerOptions}
            notFoundContent="No eligible managers"
          />
        </div>
        <div className={styles.filterActions}>
          {canCatalogImport && (
            <Button icon={<UploadOutlined />} onClick={onOpenBulkImport}>Import catalog</Button>
          )}
          <Button aria-label="Refresh sellers" icon={<ReloadOutlined spin={loading} />} onClick={onRefresh}>
            Refresh
          </Button>
        </div>
      </div>

      <div className={styles.filterSummary}>
        <div className={styles.filterChips} aria-label="Active seller filters">
          {chips.map(chip => (
            <button key={chip.key} type="button" className={styles.filterChip} onClick={chip.clear} aria-label={`Remove ${chip.key} filter`}>
              <span>{chip.label}</span><CloseOutlined aria-hidden="true" />
            </button>
          ))}
          {hasActiveFilters && <Button type="link" size="small" onClick={onReset} className={styles.clearButton}>Clear filters</Button>}
          {!chips.length && <span className={styles.filterHint}>Search by seller name or seller ID.</span>}
        </div>
        <span className={styles.resultCount} aria-live="polite">
          {error ? 'Results unavailable' : loading ? 'Updating results...' : `Showing ${Number(sellersLength || 0).toLocaleString('en-IN')} of ${Number(totalItems || 0).toLocaleString('en-IN')} storefronts`}
        </span>
      </div>
    </section>
  );
}
