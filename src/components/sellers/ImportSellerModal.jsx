import React, { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Modal, Pagination, Table, Tag } from 'antd';
import { DownloadOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import { sellerImportApi, SELLER_IMPORT_MAX_BYTES, SELLER_IMPORT_MAX_ROWS } from '../../services/sellerImportApi';
import styles from './ImportSellerModal.module.css';

const STATUS = {
  READY: { label: 'Ready to create', color: 'blue' }, INVALID: { label: 'Needs correction', color: 'red' },
  COMPLETED: { label: 'Completed', color: 'green' }, CANCELLED: { label: 'Cancelled', color: 'default' },
  EXPIRED: { label: 'Expired', color: 'default' },
};
const EMPTY_HISTORY = { items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 0 } };
const count = value => Number.isFinite(Number(value ?? NaN)) ? Number(value).toLocaleString('en-IN') : 'Unavailable';
const dateTime = value => {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'Not recorded';
};
function saveDownload({ blob, fileName }) {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = fileName;
  document.body.appendChild(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ImportSellerModal({ onClose, onComplete }) {
  const [tab, setTab] = useState('upload');
  const [file, setFile] = useState(null);
  const [batch, setBatch] = useState(null);
  const [history, setHistory] = useState(EMPTY_HISTORY);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [closing, setClosing] = useState(false);
  const action = useRef(''), requestController = useRef(null), mounted = useRef(true), closingRef = useRef(false);
  const completed = useRef(new Set()), completeRef = useRef(onComplete);
  const fileInput = useRef(null), scroll = useRef(null), tabList = useRef(null);
  const tabsId = useId();

  useEffect(() => { completeRef.current = onComplete; }, [onComplete]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; requestController.current?.abort(); };
  }, []);
  useEffect(() => { scroll.current?.scrollTo({ top: 0, left: 0 }); }, [tab, batch?.id, error]);

  function storeBatch(next) {
    if (!mounted.current) return;
    setBatch(next);
    if (next?.status === 'COMPLETED' && !completed.current.has(next.id)) {
      completed.current.add(next.id);
      Promise.resolve(completeRef.current?.(next)).catch(() => {});
    }
  }
  function clearForbidden(failure) {
    if (![401, 403, 404].includes(failure?.status)) return;
    setBatch(null); setFile(null); setHistory(EMPTY_HISTORY); setUncertain(false);
  }
  async function run(name, work) {
    if (action.current || closingRef.current) return;
    action.current = name; setBusy(name); setError('');
    const controller = new AbortController();
    requestController.current = controller;
    try { await work(controller.signal); }
    catch (failure) {
      if (mounted.current && !controller.signal.aborted) {
        if (failure?.data?.id) { storeBatch(failure.data); setUncertain(false); }
        clearForbidden(failure);
        setError(failure?.message || 'The request could not be completed. Please retry.');
      }
    } finally {
      if (requestController.current === controller) requestController.current = null;
      action.current = '';
      if (mounted.current) setBusy('');
    }
  }
  function requestClose() {
    if (['validate', 'confirm', 'cancel'].includes(action.current)) return;
    closingRef.current = true; requestController.current?.abort(); setClosing(true);
  }
  function chooseFile(next) {
    if (action.current || closingRef.current) return;
    setError(''); setFile(null);
    if (!next) return;
    if (!/\.csv$/i.test(next.name) || !next.size || next.size > SELLER_IMPORT_MAX_BYTES) {
      setError('Choose a non-empty CSV file up to 2 MiB.'); return;
    }
    setFile(next);
  }
  function validate() {
    if (!file) return;
    return run('validate', async signal => {
      const bytes = await file.arrayBuffer();
      if (signal.aborted) return;
      let csv;
      try { csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
      catch { throw new Error('Save the file as CSV UTF-8, then choose it again.'); }
      const next = await sellerImportApi.preview(file.name, csv, { signal });
      if (signal.aborted) return;
      storeBatch(next); setFile(null); setUncertain(false);
    });
  }
  function loadBatch(id, page = 1) {
    return run('detail', async signal => {
      const next = await sellerImportApi.get(id, { page, limit: 50, signal });
      if (signal.aborted) return;
      storeBatch(next); setFile(null); setTab('upload'); setUncertain(false);
    });
  }
  function loadHistory(page = 1) {
    return run('history', async signal => {
      const next = await sellerImportApi.list({ page, limit: 10, signal });
      if (!signal.aborted) setHistory(next);
    });
  }
  function confirm() {
    if (batch?.status !== 'READY' || !batch.canConfirm || uncertain) return;
    const id = batch.id;
    return run('confirm', async signal => {
      try {
        const next = await sellerImportApi.confirm(id, { signal });
        if (!signal.aborted) { storeBatch(next); setUncertain(false); }
      } catch (failure) {
        if (signal.aborted) return;
        if (failure.data?.id || (failure.status >= 400 && failure.status < 500 && failure.status !== 408)) throw failure;
        setUncertain(true);
        try {
          const next = await sellerImportApi.get(id, { signal });
          if (signal.aborted) return;
          storeBatch(next); setUncertain(false);
          if (next.status === 'COMPLETED') return;
        } catch (refreshFailure) {
          if (signal.aborted) return;
          if ([401, 403, 404].includes(refreshFailure.status)) throw refreshFailure;
        }
        throw new Error('The confirmation response was interrupted. Refresh this batch or reopen it from history before retrying. An identical confirmation uses the same batch.', { cause: failure });
      }
    });
  }
  function cancel() {
    if (!batch || !['READY', 'INVALID'].includes(batch.status) || uncertain) return;
    return run('cancel', async signal => {
      const next = await sellerImportApi.cancel(batch.id, { signal });
      if (!signal.aborted) { storeBatch(next); setUncertain(false); }
    });
  }
  function changeTab(next) {
    if (action.current || closingRef.current) return;
    setError(''); setTab(next);
    if (next === 'history') loadHistory(1);
  }
  function tabKeys(event) {
    if (busy || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 'upload' : event.key === 'End' ? 'history' : tab === 'upload' ? 'history' : 'upload';
    changeTab(next);
    tabList.current?.querySelector(`[data-tab="${next}"]`)?.focus();
  }
  function newFile() {
    if (action.current || uncertain) return;
    setBatch(null); setFile(null); setError(''); setTab('upload');
    if (fileInput.current) fileInput.current.value = '';
  }
  function download(kind) {
    return run(kind, async signal => {
      const result = kind === 'template' ? await sellerImportApi.template({ signal }) : await sellerImportApi.errors(batch.id, { signal });
      if (!signal.aborted) saveDownload(result);
    });
  }

  const summary = batch?.summary;
  const status = STATUS[batch?.status] || { label: batch?.status, color: 'default' };
  const pendingWrite = ['validate', 'confirm', 'cancel'].includes(busy);
  const disabled = Boolean(busy) || closing;
  const step = batch?.status === 'COMPLETED' ? 2 : batch ? 1 : 0;
  const pagination = batch?.pagination || { page: 1, limit: 50, total: 0 };
  const previewRemoved = ['CANCELLED', 'EXPIRED'].includes(batch?.status);
  const rowColumns = [
    { title: 'Row', dataIndex: 'row', width: 65, fixed: 'left' },
    { title: 'Seller details', key: 'seller', width: 290, render: (_, row) => <div className={styles.sellerCell}>
      <strong>{row.name || 'Name missing'}</strong><code>{row.sellerId || 'Seller ID missing'}</code>
      <span>{row.marketplace || 'Marketplace missing'}</span>{row.email && <span>{row.email}</span>}
      {(row.poCode || row.dfCode || row.warehouseCode) && <span>{[row.poCode && `PO ${row.poCode}`, row.dfCode && `DF ${row.dfCode}`, row.warehouseCode && `WH ${row.warehouseCode}`].filter(Boolean).join(' · ')}</span>}
    </div> },
    { title: 'Account managers', key: 'managers', width: 220, render: (_, row) => row.managers?.length
      ? <ul className={styles.managerList}>{row.managers.map(manager => <li key={manager.id}><strong>{manager.name}</strong>{manager.email && <span>{manager.email}</span>}</li>)}</ul>
      : <span className={styles.muted}>No managers assigned</span> },
    { title: 'Validation', key: 'validation', width: 310, render: (_, row) => row.errors?.length
      ? <ul className={styles.issueList}>{row.errors.map((issue, index) => <li key={`${issue.code}-${index}`}><strong>{issue.column || 'Row'}:</strong> {issue.message}</li>)}</ul>
      : <Tag color={batch?.status === 'COMPLETED' ? 'green' : 'blue'}>{batch?.status === 'COMPLETED' ? 'Created' : 'Valid row'}</Tag> },
  ];
  const tabs = [{ key: 'upload', label: 'Import sellers' }, { key: 'history', label: 'My import history' }];
  const footer = <div className={styles.footerBar} data-testid="seller-import-footer">
    <span className={styles.footerNote}>{busy === 'confirm' ? 'Creating the validated sellers...' : batch ? status.label : 'Validate your file before creating sellers.'}</span>
    <div className={styles.footerActions}>
      <Button aria-label="Close seller import" onClick={requestClose} disabled={pendingWrite}>Close</Button>
      {tab === 'upload' && <>
        {!batch && <Button type="primary" aria-label="Validate file" onClick={validate} disabled={!file || disabled} loading={busy === 'validate'}>Validate file</Button>}
        {batch && <Button onClick={newFile} disabled={disabled || uncertain}>New file</Button>}
        {batch && ['READY', 'INVALID'].includes(batch.status) && <Button aria-label="Cancel batch" onClick={cancel} disabled={disabled || uncertain} loading={busy === 'cancel'}>Cancel batch</Button>}
        {batch?.status === 'READY' && <Button type="primary" aria-label="Confirm import" onClick={confirm} disabled={disabled || uncertain || !batch.canConfirm} loading={busy === 'confirm'}>Confirm import</Button>}
      </>}
    </div>
  </div>;

  return <Modal open={!closing} centered width={980} destroyOnHidden className={styles.modal} rootClassName={styles.root}
    title="Import sellers" footer={footer} onCancel={requestClose} afterClose={onClose}
    keyboard={!pendingWrite} mask={{ closable: false }} closable={{ disabled: pendingWrite }}>
    <div className={styles.workspace} data-testid="seller-import-workspace" aria-busy={Boolean(busy)}>
      <div className={styles.tabs} role="tablist" aria-label="Seller import sections" ref={tabList} onKeyDown={tabKeys}>
        {tabs.map(item => <button type="button" key={item.key} id={`${tabsId}-${item.key}-tab`} data-tab={item.key}
          role="tab" aria-selected={tab === item.key} aria-controls={`${tabsId}-${item.key}-panel`}
          tabIndex={tab === item.key ? 0 : -1} disabled={disabled} onClick={() => changeTab(item.key)}>{item.label}</button>)}
      </div>
      <section className={styles.scroll} ref={scroll} data-testid="seller-import-scroll" role="tabpanel" tabIndex={0}
        id={`${tabsId}-${tab}-panel`} aria-labelledby={`${tabsId}-${tab}-tab`}>
        {error && <Alert role="alert" type="error" showIcon title="Request could not be completed" description={error} />}
        {tab === 'upload' ? <>
          <ol className={styles.steps} aria-label="Seller import workflow">{['Choose file', 'Review validation', 'Create sellers'].map((label, index) => <li key={label} aria-current={index === step ? 'step' : undefined} data-complete={index < step}><span>{index + 1}</span><strong>{label}</strong></li>)}</ol>
          {!batch ? <>
            <div className={styles.introduction}><h3>Create seller profiles from a CSV</h3><p>Up to {SELLER_IMPORT_MAX_ROWS.toLocaleString('en-IN')} non-empty rows and 2 MiB. Existing sellers are kept as they are. Every row must pass validation before you can confirm the batch.</p></div>
            <div className={styles.uploadCard} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); chooseFile(event.dataTransfer.files?.[0]); }}>
              <UploadOutlined className={styles.uploadIcon} aria-hidden="true" />
              <strong>{file ? file.name : 'Choose or drop a seller CSV file'}</strong>
              <span className={styles.muted}>{file ? `${(file.size / 1024).toFixed(1)} KiB selected` : 'Save your spreadsheet as CSV UTF-8.'}</span>
              <input ref={fileInput} type="file" accept=".csv,text/csv" aria-label="Seller CSV file" disabled={disabled}
                onChange={event => { chooseFile(event.target.files?.[0]); event.target.value = ''; }} className={styles.fileInput} />
              <div className={styles.uploadActions}><Button icon={<UploadOutlined aria-hidden="true" />} aria-label={file ? 'Choose another file' : 'Choose CSV file'} disabled={disabled} onClick={() => fileInput.current?.click()}>{file ? 'Choose another file' : 'Choose CSV file'}</Button>
                <Button icon={<DownloadOutlined aria-hidden="true" />} aria-label="Download CSV template" disabled={disabled} loading={busy === 'template'} onClick={() => download('template')}>Download CSV template</Button></div>
            </div>
            <div className={styles.requirements}><h3>File requirements</h3><dl>
              <div><dt>Required columns</dt><dd><code>Store Name</code>, <code>Seller ID</code>, <code>Marketplace</code></dd></div>
              <div><dt>Optional columns</dt><dd><code>Email</code>, <code>Manager IDs</code>, <code>Manager Emails</code>, <code>PO Code</code>, <code>DF Code</code>, <code>Warehouse Code</code></dd></div>
              <div><dt>Marketplaces</dt><dd>amazon.in, ajio or myntra, within your marketplace access.</dd></div>
              <div><dt>Manager assignments</dt><dd>Use exact eligible manager IDs or emails. Separate multiple values with a semicolon. Leave both fields blank for no assignment.</dd></div>
            </dl><p>New sellers are active. Catalog uploads and synchronization are separate actions after onboarding.</p></div>
          </> : <>
            <div className={styles.batchHeading}><div><h3>{batch.fileName}</h3><p>Created {dateTime(batch.createdAt)}</p></div><Tag color={status.color}>{status.label}</Tag>
              <Button icon={<ReloadOutlined aria-hidden="true" />} aria-label="Refresh status" disabled={disabled} loading={busy === 'detail'} onClick={() => loadBatch(batch.id, pagination.page)}>Refresh status</Button></div>
            <div className={styles.summary}>{[['Source rows', summary?.totalRows], ['Valid rows', summary?.validRows], ['Rows to correct', summary?.invalidRows], ['Sellers created', summary?.createdCount]].map(([label, value]) => <div key={label}><span>{label}</span><strong>{count(value)}</strong></div>)}</div>
            {batch.status === 'READY' && <Alert type="info" showIcon title="Ready for your confirmation" description={`${count(summary?.validRows)} seller${Number(summary?.validRows) === 1 ? '' : 's'} will be created together. Review the rows and account managers below. This preview expires ${dateTime(batch.expiresAt)}.`} />}
            {batch.status === 'INVALID' && <Alert type="error" showIcon title="Correct the file before importing" description={`${count(summary?.invalidRows)} ${Number(summary?.invalidRows) === 1 ? 'row needs' : 'rows need'} correction. Download the error CSV, update the source file and validate it again. No sellers were created by this batch.`} />}
            {batch.status === 'COMPLETED' && <Alert type="success" showIcon title="Seller import completed" description={`${count(batch.result?.createdCount ?? summary?.createdCount)} ${Number(batch.result?.createdCount ?? summary?.createdCount) === 1 ? 'seller was' : 'sellers were'} created with the reviewed manager assignments. They are now available in your seller directory.`} />}
            {previewRemoved && <Alert type="warning" showIcon title={`Batch ${status.label.toLowerCase()}`} description="This batch cannot create sellers. Only the file name, summary and timestamps are retained. Preview rows and error downloads are no longer available. Choose a new file and validate it again." />}
            {uncertain && <Alert type="warning" showIcon title="Confirmation status needs checking" description="Keep this batch and refresh its status before retrying. You can also reopen it from My import history." />}
            {!previewRemoved && <><div className={styles.rowsHeading}><div><h3>Seller rows</h3><p>{count(summary?.errorCount)} validation issue{Number(summary?.errorCount) === 1 ? '' : 's'}. Scroll the table sideways for all details.</p></div>
              {Number(summary?.errorCount) > 0 && <Button icon={<DownloadOutlined aria-hidden="true" />} aria-label="Download error CSV" disabled={disabled} loading={busy === 'errors'} onClick={() => download('errors')}>Download error CSV</Button>}</div>
            <div data-testid="seller-import-rows"><Table size="small" rowKey="row" columns={rowColumns} dataSource={batch.rows || []} loading={busy === 'detail'} pagination={false} scroll={{ x: 885 }} tableLayout="fixed" />
              <Pagination className={styles.pagination} size="small" current={pagination.page} pageSize={pagination.limit} total={pagination.total} showSizeChanger={false} disabled={disabled}
                showTotal={(total, range) => `${range[0]} to ${range[1]} of ${count(total)} rows`} onChange={page => loadBatch(batch.id, page)} /></div></>}
            <div className={styles.batchReference}><span>Batch reference</span><code>{batch.id}</code></div>
          </>}
        </> : <>
          <div className={styles.historyHeading}><div><h3>My import history</h3><p>Review your saved validation batches, results and error reports. Ready previews are available for 24 hours.</p></div>
            <Button icon={<ReloadOutlined aria-hidden="true" />} aria-label="Refresh history" disabled={disabled} loading={busy === 'history'} onClick={() => loadHistory(history.pagination.page)}>Refresh history</Button></div>
          <div data-testid="seller-import-history"><Table size="small" rowKey="id" dataSource={history.items || []} loading={busy === 'history'} pagination={false} scroll={{ x: 800 }} tableLayout="fixed"
            locale={{ emptyText: 'No seller imports yet' }} columns={[
              { title: 'File', dataIndex: 'fileName', width: 235, ellipsis: true },
              { title: 'Status', dataIndex: 'status', width: 150, render: value => <Tag color={STATUS[value]?.color}>{STATUS[value]?.label || value}</Tag> },
              { title: 'Created', dataIndex: 'createdAt', width: 185, render: dateTime },
              { title: 'Rows', width: 90, render: (_, item) => count(item.summary?.totalRows) },
              { title: 'Action', width: 140, render: (_, item) => <Button type="link" size="small" disabled={disabled} aria-label={`View import ${item.fileName}`} onClick={() => loadBatch(item.id)}>View batch</Button> },
            ]} />
            <Pagination className={styles.pagination} size="small" current={history.pagination.page} pageSize={history.pagination.limit} total={history.pagination.total} showSizeChanger={false} disabled={disabled}
              showTotal={(total, range) => `${range[0]} to ${range[1]} of ${count(total)} batches`} onChange={loadHistory} /></div>
        </>}
      </section>
    </div>
  </Modal>;
}
