import React, { useEffect, useRef, useState } from 'react';
import { Alert, Button, Dropdown, Empty, Input, Image, Modal, Pagination, Select, Space, Table, Tag } from 'antd';
import { MoreHorizontal, Package, Plus, RefreshCw, Search, Upload } from 'lucide-react';
import { asinApi } from '../../services/api';
import { useToast } from '../../contexts/ToastContext';
import styles from './SellerWorkspaceModals.module.css';
import { formatRecordedSellerTimestamp as dateLabel } from './sellerPresentation.mjs';

const rowId = row => row._id || row.Id;
const codeFor = row => row.asinCode || row.AsinCode || 'Unknown identifier';
const money = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? 'Not recorded' : Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const STATUS_OPTIONS = [
  { value: 'all', label: 'Current catalog' }, { value: 'Active', label: 'Active' },
  { value: 'Paused', label: 'Paused' }, { value: 'Scraping', label: 'Scraping' },
  { value: 'Archived', label: 'Archived' },
];

function CatalogRecord({ record, onClose }) {
  const numeric = (value, decimals = 0) => value == null || value === '' || !Number.isFinite(Number(value)) ? 'Not recorded' : Number(value).toLocaleString('en-IN', { maximumFractionDigits: decimals });
  const images = [...new Set([record.mainImageUrl, record.imageUrl, ...(Array.isArray(record.images) ? record.images : [])].filter(value => typeof value === 'string' && value))];
  const bullets = (Array.isArray(record.bulletPointsText) ? record.bulletPointsText : Array.isArray(record.bulletPointsList) ? record.bulletPointsList : []).filter(point => typeof point === 'string');
  const marketplace = String(record.marketplace || '').toLowerCase();
  let marketplaceUrl;
  if (record.pageUrl) {
    try {
      const candidate = new URL(record.pageUrl);
      if (['http:', 'https:'].includes(candidate.protocol) && /(^|\.)(amazon\.in|ajio\.com|myntra\.com)$/.test(candidate.hostname)) marketplaceUrl = candidate.href;
    } catch { /* A malformed saved URL is not exposed as a navigation action. */ }
  }
  if (!marketplaceUrl && /^amazon/.test(marketplace)) marketplaceUrl = `https://www.amazon.in/dp/${encodeURIComponent(codeFor(record))}`;
  if (!marketplaceUrl && marketplace === 'ajio') marketplaceUrl = `https://www.ajio.com/p/${encodeURIComponent(codeFor(record))}`;
  return <Modal open centered zIndex={1080} rootClassName={styles.catalogSubdialog} title={`Product details: ${codeFor(record)}`} width={600} className={styles.formModal} onCancel={onClose} footer={<Button onClick={onClose}>Close product details</Button>}>
    <div className={styles.subDialogBody}>
      {images.length > 0 && <Image.PreviewGroup preview={{ zIndex: 1100 }}><div className={styles.productGallery}>{images.slice(0, 7).map((src, index) => <Image key={src} src={src} alt={`${codeFor(record)} product image ${index + 1}`} width={index ? 64 : 150} height={index ? 80 : 160} styles={{ image: { objectFit: 'contain' } }} />)}</div></Image.PreviewGroup>}
      <p>{record.title || 'Product title has not been recorded.'}</p>
      <dl className={styles.detailsGrid}>
        {[
          ['Identifier', codeFor(record)], ['SKU', record.sku || 'Not recorded'],
          ['Status', record.status || 'Not recorded'], ['Recorded price', money(record.currentPrice)],
          ['Availability', record.availabilityStatus || 'Not recorded'], ['Last recorded sync', dateLabel(record.lastScraped)],
          ['Brand', record.brand || 'Not recorded'], ['Category', record.category || 'Not recorded'],
          ['MRP', money(record.mrp)], ['Uploaded price', money(record.uploadedPrice)],
          ['Best seller rank', numeric(record.bsr)], ['Customer rating', numeric(record.rating, 1)],
          ['Reviews', numeric(record.reviewCount)], ['Sold by', record.soldBy || 'Not recorded'],
        ].map(([label, value]) => <div className={styles.detailItem} key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {Array.isArray(record.subBSRs) && record.subBSRs.some(rank => typeof rank === 'string' || typeof rank === 'number') && <section><h3 className={styles.productSectionTitle}>Subcategory ranks</h3><Space wrap>{record.subBSRs.filter(rank => typeof rank === 'string' || typeof rank === 'number').map((rank, index) => <Tag key={index}>{rank}</Tag>)}</Space></section>}
      <section><h3 className={styles.productSectionTitle}>Product bullet points</h3>{bullets.length ? <ul className={styles.productBullets}>{bullets.map((point, index) => <li key={index}>{point}</li>)}</ul> : <p>No structured bullet points recorded.</p>}</section>
      {marketplaceUrl && <Button href={marketplaceUrl} target="_blank" rel="noopener noreferrer">Open marketplace listing</Button>}
      <p className={styles.fieldHint}>Values reflect the latest stored record. They are not a live marketplace check.</p>
    </div>
  </Modal>;
}

function CatalogEdit({ record, onClose, onSave, busy, error }) {
  const [sku, setSku] = useState(record.sku || '');
  const [status, setStatus] = useState(record.status || 'Active');
  return <Modal open centered zIndex={1080} rootClassName={styles.catalogSubdialog} title={`Edit product: ${codeFor(record)}`} width={500} className={styles.formModal} onCancel={() => !busy && onClose()} keyboard={!busy} mask={{ closable: !busy }} closable={{ disabled: busy }}
    footer={<Space><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="primary" loading={busy} onClick={() => onSave({ sku: sku.trim(), status })}>Save product changes</Button></Space>}>
    <div className={styles.subDialogBody}>
      {error && <Alert role="alert" type="error" showIcon title="Product could not be saved" description={error} />}
      <div><label htmlFor="catalog-edit-code">Identifier</label><Input id="catalog-edit-code" value={codeFor(record)} disabled /></div>
      <div><label htmlFor="catalog-edit-sku">SKU</label><Input id="catalog-edit-sku" value={sku} onChange={event => setSku(event.target.value)} disabled={busy} /></div>
      <div><label htmlFor="catalog-edit-status">Product status</label><Select id="catalog-edit-status" aria-label="Product status" value={status} onChange={setStatus} disabled={busy} options={STATUS_OPTIONS.filter(option => ['Active', 'Paused', 'Archived'].includes(option.value))} /></div>
    </div>
  </Modal>;
}

function CatalogAdd({ seller, onClose, onAdd, busy, error }) {
  const [text, setText] = useState('');
  const codes = [...new Set(text.split(/[\s,;]+/).map(value => value.trim().toUpperCase()).filter(Boolean))];
  const amazon = /^amazon/i.test(seller.marketplace || '');
  const invalid = codes.filter(code => amazon ? !/^[A-Z0-9]{10}$/.test(code) : code.length > 100);
  return <Modal open centered zIndex={1080} rootClassName={styles.catalogSubdialog} title={`Add ASINs: ${seller.name}`} width={580} className={styles.formModal} onCancel={() => !busy && onClose()} keyboard={!busy} mask={{ closable: !busy }} closable={{ disabled: busy }}
    footer={<Space><Button disabled={busy} onClick={onClose}>Cancel</Button><Button type="primary" loading={busy} disabled={!codes.length || invalid.length > 0 || codes.length > 500} onClick={() => onAdd(codes)}>Add {codes.length || ''} ASINs</Button></Space>}>
    <div className={styles.subDialogBody}>
      <p>{amazon ? 'Enter Amazon ASINs with 10 letters or numbers.' : 'Enter the marketplace identifiers for this seller.'} Use one per line or separate them with commas. A single submission supports up to 500 identifiers.</p>
      {error && <Alert role="alert" type="error" showIcon title="Products could not be added" description={error} />}
      <div><label htmlFor="catalog-new-codes">Catalog identifiers</label><Input.TextArea id="catalog-new-codes" autoFocus rows={8} value={text} onChange={event => setText(event.target.value)} disabled={busy} placeholder="Enter identifiers" /></div>
      {invalid.length > 0 && <Alert type="error" showIcon title={`${invalid.length} invalid identifier${invalid.length === 1 ? '' : 's'}`} description={invalid.slice(0, 5).join(', ')} />}
      {codes.length > 500 && <Alert type="error" title="Reduce this batch to 500 identifiers." />}
      <p>{codes.length} unique identifier{codes.length === 1 ? '' : 's'} entered.</p>
    </div>
  </Modal>;
}

export default function SellerAsinsModal({
  seller, asins = [], onClose, onDeleteAsin, onToggleStatus, onUpdateAsin, onSyncAsin,
  onRefresh, pagination = { page: 1, limit: 50, total: 0, totalPages: 0 },
  onPageChange, loading = false, error = null, searchQuery = '', onSearchChange,
  statusFilter = 'all', onStatusChange, canView = false, canManage = false,
  canImport = false, canSync = false, canDelete = false,
}) {
  const { addToast } = useToast();
  const [confirm, contextHolder] = Modal.useModal();
  const [selection, setSelection] = useState({ key: '', ids: [] });
  const [busyLabel, setBusyLabel] = useState('');
  const [actionError, setActionError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [inspecting, setInspecting] = useState(null);
  const [adding, setAdding] = useState(false);
  const fileInput = useRef(null);
  const writing = useRef(false);
  const mounted = useRef(true);
  const active = seller?.status === 'Active';
  const editable = canView && canManage && active;
  const busy = Boolean(busyLabel);
  const key = JSON.stringify([seller?._id, pagination.page, pagination.limit, searchQuery, statusFilter]);
  const rows = canView && !error ? asins : [];
  const selected = selection.key === key ? selection.ids.filter(id => rows.some(row => rowId(row) === id)) : [];
  const hasFilters = Boolean(searchQuery) || statusFilter !== 'all';

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function write(label, operation) {
    if (writing.current || !active) return false;
    writing.current = true;
    setBusyLabel(label);
    setActionError(null);
    try {
      await operation();
      return true;
    } catch (error) {
      if (mounted.current) setActionError(error?.message || 'This catalog change could not be completed.');
      return false;
    } finally {
      writing.current = false;
      if (mounted.current) setBusyLabel('');
    }
  }

  function confirmDelete(record) {
    if (!editable || !canDelete) return;
    confirm.confirm({
      zIndex: 1080, rootClassName: styles.catalogSubdialog,
      title: `Delete ${codeFor(record)}?`,
      content: 'This permanently removes the catalog record. Archive it instead if its history needs to be retained.',
      okText: 'Delete product', cancelText: 'Cancel', okButtonProps: { danger: true },
      onOk: async () => {
        const saved = await write('Deleting product...', () => onDeleteAsin?.(rowId(record)));
        if (!saved) throw new Error('Delete failed.');
      },
    });
  }

  async function bulkStatus(status) {
    if (!editable || !selected.length) return;
    await write('Updating selected products...', async () => {
      const failedIds = [];
      let next = 0;
      let completed = 0;
      // Keep the existing per-record API while limiting request pressure. Stop
      // scheduling additional writes if access revocation closes this view.
      const worker = async () => {
        while (mounted.current && next < selected.length) {
          const id = selected[next++];
          try { await asinApi.update(id, { status }); completed++; }
          catch { failedIds.push(id); }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, selected.length) }, worker));
      if (!mounted.current) return;
      await onRefresh?.();
      if (!mounted.current) return;
      setSelection({ key, ids: failedIds });
      if (failedIds.length) throw new Error(`${completed} products updated; ${failedIds.length} failed. Refresh and retry the remaining records.`);
      addToast(`${completed} products updated to ${status}.`, 'success');
    });
  }

  function confirmBulkDelete() {
    if (!editable || !canDelete || !selected.length) return;
    confirm.confirm({
      zIndex: 1080, rootClassName: styles.catalogSubdialog,
      title: `Delete ${selected.length} selected products?`,
      content: 'This permanently removes the selected catalog records. Selection contains only records on the current page.',
      okText: 'Delete selected', cancelText: 'Cancel', okButtonProps: { danger: true },
      onOk: async () => {
        const saved = await write('Deleting selected products...', async () => {
          await asinApi.bulkDelete(selected);
          await onRefresh?.();
          if (mounted.current) setSelection({ key, ids: [] });
        });
        if (!saved) throw new Error('Delete failed.');
      },
    });
  }

  async function upload(event) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file || !canImport || !canView || !active) return;
    if (!/\.(csv|xlsx|xls)$/i.test(file.name)) {
      setActionError('Choose a CSV or Excel catalog file.');
      input.value = '';
      return;
    }
    await write('Importing catalog...', async () => {
      const response = await asinApi.importCsv(file, seller._id);
      await onRefresh?.();
      if (mounted.current) addToast(response?.message || 'Catalog import completed.', 'success');
    });
    input.value = '';
  }

  const columns = [
    { title: 'PRODUCT', key: 'product', width: 220, fixed: 'left', render: (_, record) => <div className={styles.catalogProduct}>
      {record.imageUrl ? <img src={record.imageUrl} alt="" loading="lazy" /> : <span className={styles.catalogPlaceholder}><Package size={17} /></span>}
      <div><button className={styles.catalogCode} aria-label={`View product ${codeFor(record)}`} onClick={() => setInspecting(record)}>{codeFor(record)}</button><small>{record.sku || 'No SKU recorded'}</small></div>
    </div> },
    { title: 'TITLE', key: 'title', width: 260, render: (_, record) => <div className={styles.productTitle} title={record.title}>{record.title || 'Title not recorded'}</div> },
    { title: 'RECORDED PRICE', key: 'price', width: 145, align: 'right', render: (_, record) => money(record.currentPrice) },
    { title: 'STATUS', key: 'status', width: 120, render: (_, record) => <Tag color={record.status === 'Active' ? 'success' : record.status === 'Archived' ? 'default' : 'warning'}>{record.status || 'Unknown'}</Tag> },
    { title: 'LAST SYNC', key: 'sync', width: 180, render: (_, record) => <span className={styles.muted}>{dateLabel(record.lastScraped)}</span> },
    { title: 'ACTIONS', key: 'actions', width: 82, align: 'center', render: (_, record) => {
      const items = [{ key: 'details', label: 'View product details', onClick: () => setInspecting(record) }];
      if (editable) {
        items.push({ key: 'edit', label: 'Edit product', disabled: busy, onClick: () => { setActionError(null); setEditing(record); } });
        if (['Active', 'Paused'].includes(record.status)) items.push({ key: 'status', label: record.status === 'Active' ? 'Pause product' : 'Resume product', disabled: busy, onClick: () => write('Updating product...', () => onToggleStatus?.(rowId(record), record.status)) });
        if (record.status !== 'Archived') items.push({ key: 'archive', label: 'Archive product', disabled: busy, onClick: () => confirm.confirm({ zIndex: 1080, rootClassName: styles.catalogSubdialog, title: `Archive ${codeFor(record)}?`, content: 'The record is retained and removed from the current catalog view.', okText: 'Archive product', onOk: async () => { if (!await write('Archiving product...', () => onUpdateAsin?.(rowId(record), { status: 'Archived' }))) throw new Error('Archive failed.'); } }) });
      }
      if (canSync && active && record.status !== 'Archived') items.push({ key: 'sync', label: 'Sync product', disabled: busy, onClick: () => write('Starting product sync...', () => onSyncAsin?.(rowId(record))) });
      if (editable && canDelete) items.push({ type: 'divider' }, { key: 'delete', label: 'Delete product', danger: true, disabled: busy, onClick: () => confirmDelete(record) });
      return <Dropdown trigger={['click']} menu={{ items }}><Button type="text" aria-label={`Actions for product ${codeFor(record)}`} icon={<MoreHorizontal size={17} />} /></Dropdown>;
    } },
  ];
  const rowSelection = editable ? {
    selectedRowKeys: selected,
    onChange: ids => setSelection({ key, ids }),
    columnWidth: 40,
    getCheckboxProps: record => ({ disabled: busy || loading, 'aria-label': `Select product ${codeFor(record)}` }),
  } : undefined;

  return <>
    {contextHolder}
    <Modal open centered width={1220} destroyOnHidden className={styles.catalogModal}
      title={<div className={styles.dialogTitle}><Package size={19} /><span>Catalog: {seller?.name || 'Storefront'}</span></div>}
      onCancel={() => !writing.current && onClose()} keyboard={!busy} mask={{ closable: !busy }} closable={{ disabled: busy }}
      footer={<div className={styles.catalogFooter}>
        <span className={styles.muted}>{busyLabel || (loading ? 'Loading catalog...' : error ? 'Catalog unavailable' : `${pagination.total.toLocaleString('en-IN')} matching records`)}</span>
        {canView && <Pagination size="small" current={pagination.page} pageSize={pagination.limit} total={pagination.total} showSizeChanger pageSizeOptions={[25, 50, 100, 200]} showQuickJumper={false} disabled={loading || busy || Boolean(error)} onChange={(page, limit) => onPageChange?.(page, limit)} />}
        <Button disabled={busy} onClick={onClose}>Close catalog</Button>
      </div>}
    >
      <div data-testid="seller-catalog" className={styles.catalogWorkspace}>
        <div className={styles.catalogSummary}><span><strong>{seller?.marketplace || 'Marketplace not recorded'}</strong> · {seller?.sellerId || 'Seller ID not recorded'}</span><span>{canManage ? 'Selection applies to the current page only.' : 'Catalog records within your seller access.'}</span></div>
        {!active && <Alert className={styles.catalogNotice} type="info" showIcon title="Seller paused" description="Catalog changes and synchronization are unavailable until this seller is resumed." />}
        {!canView ? <div className={styles.catalogBody}><Alert type="warning" showIcon title="Catalog access is unavailable" description="Your current permissions do not allow viewing this catalog." /></div> : <>
          <div className={styles.catalogToolbar}>
            <Input className={styles.catalogSearch} aria-label="Search seller catalog" prefix={<Search size={15} />} placeholder="Search identifier, title or SKU" allowClear value={searchQuery} onChange={event => onSearchChange?.(event.target.value)} disabled={busy} />
            <Select className={styles.catalogStatus} aria-label="Catalog status" options={STATUS_OPTIONS} value={statusFilter} onChange={onStatusChange} disabled={busy} />
            <div className={styles.catalogTools}>
              <Button aria-label="Refresh catalog" icon={<RefreshCw size={15} />} onClick={onRefresh} loading={loading} disabled={busy} />
              {canImport && <><input ref={fileInput} type="file" accept=".csv,.xlsx,.xls" hidden onChange={upload} /><Button icon={<Upload size={15} />} disabled={!active || busy} onClick={() => fileInput.current?.click()}>Import catalog</Button></>}
              {canManage && <Button type="primary" icon={<Plus size={15} />} disabled={!active || busy} onClick={() => { setActionError(null); setAdding(true); }}>Add ASINs</Button>}
            </div>
          </div>
          {editable && selected.length > 0 && <div className={styles.catalogSelection}><span>{selected.length} selected on this page</span><Space wrap size={6}>
            <Button size="small" disabled={busy} onClick={() => bulkStatus('Active')}>Mark active</Button><Button size="small" disabled={busy} onClick={() => bulkStatus('Paused')}>Mark paused</Button>
            {canDelete && <Button size="small" danger disabled={busy} onClick={confirmBulkDelete}>Delete selected</Button>}
            <Button size="small" type="text" disabled={busy} onClick={() => setSelection({ key, ids: [] })}>Clear selection</Button>
          </Space></div>}
          <div className={styles.catalogBody} aria-busy={loading || busy}>
            {actionError && !editing && !adding && <Alert role="alert" type="error" showIcon title="Catalog action failed" description={actionError} closable onClose={() => setActionError(null)} />}
            {error ? <Alert role="alert" type="error" showIcon title="Catalog could not be loaded" description={error} action={<Button onClick={onRefresh}>Retry catalog</Button>} /> : <div data-testid="seller-catalog-table"><Table columns={columns} dataSource={rows} rowKey={rowId} rowSelection={rowSelection} loading={loading} pagination={false} size="small" scroll={{ x: 1010 }} locale={{ emptyText: loading ? 'Loading catalog...' : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={hasFilters ? 'No products match these catalog filters.' : 'No current catalog records for this seller.'} /> }} /></div>}
          </div>
        </>}
      </div>
    </Modal>
    {canView && inspecting && <CatalogRecord record={inspecting} onClose={() => setInspecting(null)} />}
    {editable && editing && <CatalogEdit key={rowId(editing)} record={editing} error={actionError} busy={busy} onClose={() => { if (!writing.current) { setEditing(null); setActionError(null); } }} onSave={async values => { if (await write('Saving product changes...', () => onUpdateAsin?.(rowId(editing), values))) { if (mounted.current) setEditing(null); } }} />}
    {editable && adding && <CatalogAdd seller={seller} error={actionError} busy={busy} onClose={() => { if (!writing.current) { setAdding(false); setActionError(null); } }} onAdd={async codes => {
      if (await write('Adding products...', async () => {
        const response = await asinApi.createBulk(codes.map(asinCode => ({ asinCode, seller: seller._id, status: 'Active' })));
        await onRefresh?.();
        if (mounted.current) {
          const created = response.createdCount ?? response.insertedCount;
          addToast(Number.isSafeInteger(created) ? `${created} products added.${response.skipped ? ` ${response.skipped} skipped.` : ''}` : response.message || 'Catalog update completed.', 'success');
        }
      })) { if (mounted.current) setAdding(false); }
    }} />}
  </>;
}
