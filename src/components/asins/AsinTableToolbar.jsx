import React from 'react';
import { Button, Dropdown, Input, Segmented, Tooltip } from 'antd';
import {
  BarChart2,
  ChevronsUp,
  Download,
  FileUp,
  LayoutGrid,
  ListChecks,
  MoreVertical,
  PlayCircle,
  Plus,
  RefreshCw,
  Rows3,
  Sparkles,
  Zap
} from 'lucide-react';
import styles from '../../pages/AsinManager.module.css';
import ColumnVisibilityPanel from './ColumnVisibilityPanel';
import InfiniteScrollSelect from '../common/InfiniteScrollSelect';
import AsinOperationStatus from './AsinOperationStatus';

export default function AsinTableToolbar({
  viewMode,
  setViewMode,
  parentPagination,
  pagination,
  marketplaceOptions,
  activeMarketplace,
  setMarketplaceFilter,
  selectedSeller,
  loadData,
  searchQuery,
  setSearchQuery,
  handleApplySearch,
  fetchSellerDropdownData,
  setSelectedSeller,
  setShowAllBsrHistory,
  setShowAllRatingHistory,
  openRulesWorkspace,
  hasPermission,
  scrapeProgress,
  syncing,
  handleBulkScrape,
  canScrapeAll,
  asins,
  liveSyncing,
  handleLiveSyncAll,
  canManageGlobalCatalog,
  handleRunAutoTags,
  filterPanelOpen,
  setFilterPanelOpen,
  appliedFilterCount,
  showColumnPanel,
  setShowColumnPanel,
  visibleColumns,
  updateVisibleColumns,
  allColumns,
  columnCategories,
  activePreset,
  columnPresets,
  applyPreset,
  rowDensity,
  cycleRowDensity,
  DENSITY_LABELS,
  expandedCount,
  collapseAll,
  loading,
  handleRecalculateLQS,
  user,
  setShowExportModal,
  setShowBulkImportModal,
  setShowAddModal
}) {
  return (
          /* Table Toolbar */
          <div className={`${styles.toolbar} border-bottom bg-white`}>
            <div className={`${styles.toolbarLeft} d-flex align-items-center gap-2`}>
              <span className={`${styles.inventoryLabel} text-uppercase d-flex align-items-center gap-1`}>
                ASIN data table
                <span className="bg-light border text-secondary px-1.5 rounded-pill fw-semibold" style={{ fontSize: '10px', lineHeight: '18px' }}>
                  {(viewMode === "parent" ? parentPagination.total : pagination.total).toLocaleString()}
                </span>
              </span>

              {/* MARKETPLACE SWITCHER */}
              {marketplaceOptions.length > 0 && (
                <Segmented
                  className={styles.marketplaceSwitch}
                  aria-label="Marketplace"
                  value={activeMarketplace}
                  onChange={(val) => {
                    setMarketplaceFilter(val);
                    loadData(1, pagination.limit, selectedSeller, val);
                  }}
                  options={marketplaceOptions}
                />
              )}

              <Input.Search
                placeholder="Search ASIN, SKU, Title..."
                aria-label="Search ASINs"
                enterButton="Find"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onSearch={handleApplySearch}
                className={styles.searchInput}
              />
              <div className={styles.sellerSelectWrapper}>
                <InfiniteScrollSelect
                  fetchData={fetchSellerDropdownData}
                  value={selectedSeller}
                  onSelect={(val) => {
                    setSelectedSeller(val);
                    loadData(1, pagination.limit, val);
                  }}
                  placeholder="All Sellers"
                  ariaLabel="Seller scope"
                />
              </div>

              {/* MORE: secondary views and administrative links stay away from
                  scope controls and the page-local selection bar. */}
              <Dropdown
                menu={{
                  items: [
                    {
                      key: 'views-grp',
                      type: 'group',
                      label: 'ANALYSIS VIEWS',
                      children: [
                        {
                          key: 'bsr-matrix',
                          label: 'BSR Ranking Matrix',
                          icon: <BarChart2 size={14} />,
                          onClick: () => setShowAllBsrHistory(true)
                        },
                        {
                          key: 'rating-analytics',
                          label: 'Rating Analytics',
                          icon: <LayoutGrid size={14} />,
                          onClick: () => setShowAllRatingHistory(true)
                        }
                      ]
                    },
                    {
                      key: 'admin-grp',
                      type: 'group',
                      label: 'ADMINISTRATION',
                      children: [
                        {
                          key: 'open-rulesets',
                          label: 'Open Rulesets workspace',
                          icon: <PlayCircle size={14} />,
                          disabled: !hasPermission('rules_view'),
                          onClick: openRulesWorkspace
                        },
                      ]
                    }
                  ]
                }}
                trigger={['click']}
                placement="bottomRight"
              >
                <Button
                  icon={<MoreVertical size={14} />}
                  aria-label="More workspace options"
                  className={`${styles.toolbarButton} d-flex align-items-center gap-1 shadow-sm`}
                >
                  <span className={styles.btnLabel}>More</span>
                </Button>
              </Dropdown>

              {/* Catalog refresh progress */}
              {scrapeProgress && (
                <AsinOperationStatus
                  kind="scrape"
                  status={scrapeProgress.status === 'failed' ? 'failed' : 'running'}
                  processed={scrapeProgress.processed}
                  total={scrapeProgress.total}
                  percentage={scrapeProgress.percentage}
                  compact
                />
              )}

              <div className={styles.toolbarSpacer} />

              <div className={`${styles.toolbarActions} d-flex align-items-center gap-2`}>
                <Segmented
                  className={styles.viewModeSwitch}
                  aria-label="Rows shown"
                  value={viewMode}
                  onChange={(val) => setViewMode(val)}
                  options={[
                    { label: 'ASINs', value: 'asin' },
                    { label: 'Parents', value: 'parent' }
                  ]}
                />
                <Button
                  icon={syncing ? <span className="icon-[svg-spinners--eclipse]" style={{ fontSize: 14 }} aria-hidden="true" /> : <RefreshCw size={14} />}
                  onClick={handleBulkScrape}
                  disabled={syncing || !hasPermission('scraping_manage') || (!canScrapeAll && !asins.length)}
                  aria-label={canScrapeAll ? 'Scrape all eligible sellers' : 'Scrape catalog records on this page'}
                  className={`${styles.toolbarButton} d-flex align-items-center gap-2 shadow-sm`}
                >
                  <span className={styles.btnLabel}>{canScrapeAll ? 'Scrape all sellers' : 'Scrape this page'}</span>
                </Button>

                <Tooltip title="Live Sync (Amazon Creators API): refresh price, BSR, rating and stock for the ASINs shown">
                  <Button
                    icon={liveSyncing ? <span className="icon-[svg-spinners--eclipse]" style={{ fontSize: 14 }} aria-hidden="true" /> : <Zap size={14} />}
                    onClick={handleLiveSyncAll}
                    disabled={liveSyncing || syncing}
                    aria-label="Live sync ASINs via the Amazon Creators API"
                    className={`${styles.toolbarButton} d-flex align-items-center gap-2 shadow-sm`}
                  >
                    <span className={styles.btnLabel}>Live Sync</span>
                  </Button>
                </Tooltip>

                {canManageGlobalCatalog && (
                  <Tooltip title="Auto-tag: Pareto 80/20, Top 20 By GMS, Price Dispute, Age tags">
                    <Button
                      icon={<Sparkles size={14} />}
                      onClick={handleRunAutoTags}
                      aria-label="Run auto-tags"
                      className={`${styles.toolbarButton} d-flex align-items-center gap-2 shadow-sm`}
                    >
                      <span className={styles.btnLabel}>Auto Tags</span>
                    </Button>
                  </Tooltip>
                )}

                <Button
                  onClick={() => setFilterPanelOpen(!filterPanelOpen)}
                  type={filterPanelOpen ? 'primary' : 'default'}
                  icon={<ListChecks size={14} />}
                  aria-label={`Filters${appliedFilterCount > 0 ? ` (${appliedFilterCount})` : ''}`}
                  className={`${styles.toolbarButton} d-flex align-items-center gap-2 shadow-sm`}
                >
                  <span className={styles.btnLabel}>
                    Filters{appliedFilterCount > 0 ? ` (${appliedFilterCount})` : ''}
                  </span>
                  {appliedFilterCount > 0 && (
                    <span className={styles.btnBadge}>{appliedFilterCount}</span>
                  )}
                </Button>

                <div className="position-relative">
                  <Button
                    onClick={() => setShowColumnPanel(!showColumnPanel)}
                    type={showColumnPanel ? 'primary' : 'default'}
                    icon={<LayoutGrid size={14} />}
                    aria-label="Columns"
                    className={`${styles.toolbarButton} d-flex align-items-center gap-2 shadow-sm`}
                  >
                    <span className={styles.btnLabel}>Columns</span>
                  </Button>

                  <ColumnVisibilityPanel
                    isOpen={showColumnPanel}
                    onClose={() => setShowColumnPanel(false)}
                    visibleColumns={visibleColumns}
                    onApply={updateVisibleColumns}
                    allColumns={allColumns}
                    columnCategories={columnCategories}
                    activePreset={activePreset}
                    columnPresets={columnPresets}
                    onApplyPreset={applyPreset}
                  />
                </div>

                <Tooltip title={`Row density: ${rowDensity}`} placement="top">
                  <Button
                    onClick={cycleRowDensity}
                    type="default"
                    icon={<Rows3 size={14} />}
                    aria-label={`Row density: ${DENSITY_LABELS[rowDensity]}`}
                    className={`${styles.toolbarButton} d-flex align-items-center gap-2 shadow-sm`}
                  >
                    <span className={styles.btnLabel}>{DENSITY_LABELS[rowDensity]}</span>
                  </Button>
                </Tooltip>

                <div className={`${styles.toolbarDivider} vr mx-1 text-secondary opacity-25`} style={{ height: '20px' }} />

                {hasPermission('asinmanager_export') && (
                  <Tooltip title="Export">
                    <Button
                      onClick={() => setShowExportModal(true)}
                      aria-label="Export ASIN data"
                      icon={<Download size={14} style={{ color: 'var(--text-primary)' }} />}
                      className={`${styles.iconButton} d-flex align-items-center justify-content-center shadow-sm`}
                    />
                  </Tooltip>
                )}

                {viewMode === 'parent' && expandedCount > 0 && (
                  <Tooltip title="Collapse all parents">
                    <Button
                      onClick={collapseAll}
                      aria-label="Collapse all parent ASINs"
                      icon={<ChevronsUp size={14} className="text-zinc-500" />}
                      className={`${styles.iconButton} d-flex align-items-center justify-content-center shadow-sm`}
                    />
                  </Tooltip>
                )}

                {hasPermission('asinmanager_manage') && (
                  <Tooltip title="Recalculate LQS">
                    <Button
                      onClick={handleRecalculateLQS}
                      disabled={loading}
                      aria-label="Recalculate LQS"
                      icon={<RefreshCw size={14} className={loading ? 'text-zinc-400' : 'text-sky-600'} />}
                      className={`${styles.iconButton} d-flex align-items-center justify-content-center shadow-sm`}
                    />
                  </Tooltip>
                )}

                {(user?.permissions?.includes('*') || user?.permissions?.includes('asinmanager_import')) && (
                  <Tooltip title="Import">
                    <Button
                      onClick={() => setShowBulkImportModal(true)}
                      aria-label="Import ASIN data"
                      icon={<FileUp size={14} className="text-emerald-600" />}
                      className={`${styles.iconButton} d-flex align-items-center justify-content-center shadow-sm`}
                    />
                  </Tooltip>
                )}
                {hasPermission('asinmanager_manage') && (
                  <Tooltip title="Add ASIN">
                    <Button
                      onClick={() => setShowAddModal(true)}
                      aria-label="Add ASIN"
                      icon={<Plus size={14} className="text-indigo-600" />}
                      className={`${styles.iconButton} d-flex align-items-center justify-content-center shadow-sm`}
                    />
                  </Tooltip>
                )}
              </div>
            </div>
          </div>

  );
}
