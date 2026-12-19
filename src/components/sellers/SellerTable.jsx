import React, { useMemo, useRef } from 'react';
import { Button, Dropdown, Empty, Grid, Pagination, Select, Table, Tag, Tooltip } from 'antd';
import { ArrowUpRight, ChartNoAxesCombined, Ellipsis, FolderOpen, Pause, Pencil, Play, RefreshCw, Star, Upload, Zap } from 'lucide-react';
import styles from '../../pages/Sellers.module.css';
import { recordedSellerTimestampParts } from './sellerPresentation.mjs';
import { canRetrySellerSync, sellerSyncPresentation } from './sellerSyncPresentation.mjs';

const marketplaceLabel = value => {
  const market = String(value || '').trim().toLowerCase();
  if (['amazon', 'amazon.in', 'amazon india', 'amazon_in', 'amazon-in'].includes(market)) return 'Amazon.in';
  return ({ ajio: 'Ajio', myntra: 'Myntra' })[market] || value || 'Not recorded';
};

const recordedDate = value => recordedSellerTimestampParts(value) || { date: value ? 'Unknown timestamp' : 'Never synced', time: null };

function SellerLiveSyncResult({ seller, run, canSync, onLiveSync, onCheckLiveSync }) {
  const presentation = sellerSyncPresentation(run);
  if (!presentation) return null;
  return <div role="status" aria-label={`Live sync for ${seller.name}`} data-testid={`seller-live-sync-${seller._id}`} data-run-id={run.runId || ''} data-status={run.status} className={styles.liveSyncResult}>
    <Tooltip title={presentation.explanation}><Tag color={presentation.color}>{presentation.label}</Tag></Tooltip>
    {presentation.summary && <small>{presentation.summary}</small>}
    {presentation.explanation && <small>{presentation.explanation}</small>}
    {run.status === 'UNKNOWN' ? <Button type="link" size="small" style={{ padding: 0, height: 'auto' }} onClick={() => onCheckLiveSync(seller._id)}>Check status</Button>
      : canSync && seller.status === 'Active' && canRetrySellerSync(run) && <Button type="link" size="small" style={{ padding: 0, height: 'auto' }} onClick={() => onLiveSync(seller._id)}>Retry live sync</Button>}
  </div>;
}

function SellerActions({ seller, canEdit, canManage, canViewCatalog, canImport, canSync, canReadSync, syncingIds, liveSyncingIds, liveSyncStatus, onOpen, onIntelligence, onEdit, onCatalog, onImport, onSync, onLiveSync, onCheckLiveSync, onPriority, onToggleStatus }) {
  const trigger = useRef(null);
  const active = seller.status === 'Active';
  const busy = Boolean(seller._saving || syncingIds.has(seller._id) || liveSyncingIds.has(seller._id));
  const items = [
    { key: 'details', label: 'Seller details', icon: <ArrowUpRight size={15} />, onClick: () => onOpen(seller) },
    ...(onIntelligence ? [{ key: 'intelligence', label: 'Seller intelligence', icon: <ChartNoAxesCombined size={15} aria-hidden="true" />, onClick: () => onIntelligence(seller, trigger.current) }] : []),
    ...(canViewCatalog ? [{ key: 'catalog', label: 'Open catalog', icon: <FolderOpen size={15} />, onClick: () => onCatalog(seller) }] : []),
    ...(canEdit ? [{ key: 'edit', label: 'Edit seller', icon: <Pencil size={15} />, disabled: busy, onClick: () => onEdit(seller) }] : []),
    ...(canImport && ['Amazon.in', 'Ajio'].includes(marketplaceLabel(seller.marketplace)) ? [{ key: 'import', label: 'Import catalog', icon: <Upload size={15} />, disabled: !active || busy, onClick: () => onImport(seller) }] : []),
    ...(canSync && ['Amazon.in', 'Ajio'].includes(marketplaceLabel(seller.marketplace)) ? [
      { type: 'divider' },
      { key: 'sync', label: syncingIds.has(seller._id) ? 'Sync starting' : 'Sync catalog', icon: <RefreshCw size={15} />, disabled: !active || busy, onClick: () => onSync(seller._id) },
      ...(marketplaceLabel(seller.marketplace) === 'Amazon.in' ? [{ key: 'live', label: liveSyncingIds.has(seller._id) ? 'Live sync in progress' : canRetrySellerSync(liveSyncStatus) ? 'Retry live sync' : 'Live sync', icon: <Zap size={15} />, disabled: !active || busy, onClick: () => onLiveSync(seller._id) }] : []),
    ] : []),
    ...(canReadSync && marketplaceLabel(seller.marketplace) === 'Amazon.in' ? [{ key: 'check-live', label: 'Check live sync status', icon: <RefreshCw size={15} />, onClick: () => onCheckLiveSync(seller._id) }] : []),
    ...(canEdit ? [{ key: 'priority', label: seller.isPriority ? 'Remove priority' : 'Mark as priority', icon: <Star size={15} />, disabled: busy, onClick: () => onPriority(seller._id) }] : []),
    ...(canManage ? [
      { type: 'divider' },
      { key: 'status', label: active ? 'Pause seller' : 'Resume seller', icon: active ? <Pause size={15} /> : <Play size={15} />, disabled: busy, danger: active, onClick: () => onToggleStatus(seller._id) },
    ] : []),
  ];
  return <Dropdown menu={{ items }} trigger={['click']} placement="bottomRight">
    <Button ref={trigger} data-seller-actions={seller._id} type="text" aria-label={`Actions for ${seller.name}`} icon={<Ellipsis size={18} />} className={styles.actionButton} />
  </Dropdown>;
}

export default function SellerTable({ sellers, loading, error, total, page, limit, sortBy, sortOrder, onSortChange, onPageChange, onPageSizeChange, selectedIds, onSelectionChange, canEdit, canManage, canViewCatalog, canImport, canSync, canReadSync, syncingIds, liveSyncingIds, liveSyncStatuses, onOpen, onIntelligence, onEdit, onCatalog, onImport, onSync, onLiveSync, onCheckLiveSync, onPriority, onToggleStatus, hasFilters, onReset, onAdd }) {
  const screens = Grid.useBreakpoint();
  const mobile = !screens.md;
  const sorted = key => ({ sorter: true, sortOrder: sortBy === key ? (sortOrder === 'asc' ? 'ascend' : 'descend') : null });
  const columns = [
    {
      title: 'STORE DETAILS', key: 'name', dataIndex: 'name', fixed: 'left', width: mobile ? 180 : 280, className: styles.pinnedCell, ...sorted('name'),
      onCell: () => ({ 'data-testid': 'seller-identity' }),
      render: (_, seller) => <div className={styles.identityCell}>
        <div className={styles.identity}>
          <span className={styles.sellerAvatar} aria-hidden="true">{seller.name?.slice(0, 2).toUpperCase() || 'SE'}</span>
          <div className={styles.identityText}>
            <div className={styles.nameLine}>
              {mobile ? <button type="button" title={seller.name} className={styles.sellerName} aria-label={`Open ${seller.name}`} onClick={() => onOpen(seller)}>{seller.name}</button> : <Tooltip title={seller.name}><button type="button" className={styles.sellerName} aria-label={`Open ${seller.name}`} onClick={() => onOpen(seller)}>{seller.name}</button></Tooltip>}
              {seller.isPriority && <Star size={13} className={styles.priorityIcon} aria-label="Priority seller" />}
            </div>
            <span className={styles.sellerId} title={seller.sellerId || undefined}>{seller.sellerId || 'No external ID recorded'}</span>
          </div>
        </div>
        {mobile && canReadSync && <SellerLiveSyncResult seller={seller} run={liveSyncStatuses[seller._id]} {...{ canSync, onLiveSync, onCheckLiveSync }} />}
      </div>,
    },
    { title: 'MARKETPLACE', key: 'marketplace', dataIndex: 'marketplace', width: 150, ...sorted('marketplace'), render: value => <Tag className={styles.marketTag}>{marketplaceLabel(value)}</Tag> },
    {
      title: 'ACCOUNT MANAGER', key: 'managers', dataIndex: 'managers', width: 205,
      render: managers => !managers?.length ? <span className={styles.muted}>Unassigned</span> : <div className={styles.managers}>
        <span className={styles.managerAvatar} aria-hidden="true">{managers[0].firstName?.charAt(0)}{managers[0].lastName?.charAt(0)}</span>
        <span className={styles.managerName} title={`${managers[0].firstName || ''} ${managers[0].lastName || ''}`.trim()}>{`${managers[0].firstName || ''} ${managers[0].lastName || ''}`.trim() || 'Assigned manager'}</span>
        {managers.length > 1 && <Tooltip title={managers.slice(1).map(manager => `${manager.firstName || ''} ${manager.lastName || ''}`.trim()).join(', ')}><span className={styles.moreManagers}>+{managers.length - 1}</span></Tooltip>}
      </div>,
    },
    {
      title: 'INVENTORY', key: 'totalAsins', dataIndex: 'totalAsins', width: 145, ...sorted('totalAsins'),
      render: (value, seller) => {
        const content = <><strong>{Number(value || 0).toLocaleString('en-IN')} ASINs</strong><span>{Number(seller.activeAsins || 0).toLocaleString('en-IN')} active</span></>;
        return canViewCatalog ? <button type="button" className={styles.inventoryButton} onClick={() => onCatalog(seller)} aria-label={`Open catalog for ${seller.name}`}>{content}</button> : <div className={styles.inventoryValue}>{content}</div>;
      },
    },
    {
      title: 'LAST SYNC', key: 'lastSyncAt', dataIndex: 'lastSyncAt', width: 200, ...sorted('lastSyncAt'),
      render: (value, seller) => {
        const syncValue = seller.lastSyncAt ?? seller.lastScraped;
        const record = recordedDate(syncValue);
        return <div className={styles.syncCell}>
          <span>{record.date}</span>
          <small>{syncingIds.has(seller._id) ? 'Requesting catalog sync' : record.time ? `${record.time} recorded` : 'No recorded sync'}</small>
          {!mobile && canReadSync && <SellerLiveSyncResult seller={seller} run={liveSyncStatuses[seller._id]} {...{ canSync, onLiveSync, onCheckLiveSync }} />}
        </div>;
      },
    },
    { title: 'PO CODE', key: 'poCode', dataIndex: 'poCode', width: 120, ...sorted('poCode'), render: value => value ? <Tag color="blue">{value}</Tag> : <span className={styles.muted}>—</span> },
    { title: 'DF CODE', key: 'dfCode', dataIndex: 'dfCode', width: 120, ...sorted('dfCode'), render: value => value ? <Tag color="purple">{value}</Tag> : <span className={styles.muted}>—</span> },
    { title: 'WAREHOUSE CODE', key: 'warehouseCode', dataIndex: 'warehouseCode', width: 150, ...sorted('warehouseCode'), render: value => value ? <Tag>{value}</Tag> : <span className={styles.muted}>—</span> },
    { title: 'STATUS', key: 'status', dataIndex: 'status', width: 105, ...sorted('status'), render: status => <span className={`${styles.status} ${status === 'Active' ? styles.statusActive : styles.statusPaused}`}><span aria-hidden="true" />{status === 'Active' ? 'Active' : 'Paused'}</span> },
    {
      title: <span className={styles.srOnly}>Actions</span>, key: 'actions', width: 62, fixed: mobile ? undefined : 'right', className: mobile ? undefined : styles.pinnedCell, align: 'center',
      render: (_, seller) => <SellerActions {...{ seller, canEdit, canManage, canViewCatalog, canImport, canSync, canReadSync, syncingIds, liveSyncingIds, liveSyncStatus: liveSyncStatuses[seller._id], onOpen, onIntelligence, onEdit, onCatalog, onImport, onSync, onLiveSync, onCheckLiveSync, onPriority, onToggleStatus }} />,
    },
  ];
  const rowSelection = useMemo(() => canSync ? {
    selectedRowKeys: selectedIds, onChange: onSelectionChange, fixed: true, columnWidth: 38,
    getCheckboxProps: seller => ({ name: seller.name, 'aria-label': `Select ${seller.name}`, disabled: !['Amazon.in', 'Ajio'].includes(marketplaceLabel(seller.marketplace)) || seller.status !== 'Active' || Boolean(seller._saving) }),
  } : undefined, [canSync, selectedIds, onSelectionChange]);
  const rangeStart = total ? (page - 1) * limit + 1 : 0;
  return <section className={styles.tablePanel} data-testid="seller-table" aria-labelledby="seller-directory-title">
    <div className={styles.tableHeading}>
      <div><h2 id="seller-directory-title">Seller directory</h2><p>{error ? 'Seller count unavailable' : loading ? 'Updating seller records' : `${total.toLocaleString('en-IN')} matching storefronts`}</p></div>
      <span className={styles.tableHint}>Scroll horizontally for more details</span>
    </div>
    <div className={styles.tableViewport}>
      <Table columns={columns} dataSource={sellers} rowKey="_id" rowSelection={rowSelection} loading={loading} size="middle" className={styles.sellerTable} pagination={false} scroll={{ x: (mobile ? 1047 : 1147) + (canSync ? 38 : 0), y: 'min(64vh, 680px)' }}
        onChange={(_pagination, _filters, sorter, extra) => {
          if (extra.action !== 'sort') return;
          const selected = Array.isArray(sorter) ? sorter[0] : sorter;
          onSortChange({ sortBy: selected?.order ? selected.columnKey : 'name', sortOrder: selected?.order === 'descend' ? 'desc' : 'asc' });
        }}
        locale={{ emptyText: error ? <div className={styles.emptyState}>Seller list is unavailable.</div> : loading ? null : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={hasFilters ? 'No sellers match these filters.' : 'No sellers in your current access scope.'}>
          {hasFilters ? <Button onClick={onReset}>Clear filters</Button> : canEdit && <Button type="primary" onClick={onAdd}>Add seller</Button>}
        </Empty> }} />
    </div>
    <div className={styles.tableFooter}>
      <span aria-live="polite">{error ? 'Seller count unavailable' : loading ? 'Loading sellers' : `Showing ${rangeStart.toLocaleString('en-IN')} to ${Math.min(page * limit, total).toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')}`}</span>
      <div className={styles.paginationControls}>
        <label className={styles.pageSize}>Rows <Select aria-label="Sellers per page" value={limit} onChange={onPageSizeChange} options={[25, 50, 100].map(value => ({ value, label: String(value) }))} popupMatchSelectWidth={false} /></label>
        <Pagination current={page} pageSize={limit} total={total} onChange={onPageChange} showSizeChanger={false} showLessItems responsive simple={!screens.sm} />
      </div>
    </div>
  </section>;
}
