import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Input, Pagination, Select, Space, Spin, Table, Tag } from 'antd';
import tasksApi from '../services/tasksApi';

const labels = {
  MATCHED: ['Agrees', 'green'],
  QUANTITY_DIFF: ['Quantities differ', 'orange'],
  BRAND_ONLY: ['Brand Central only', 'gold'],
  VC_ONLY: ['Vendor Central only', 'gold'],
  IDENTITY_CONFLICT: ['Identifiers conflict', 'red'],
};
const columns = [
  { title: 'ASIN', dataIndex: 'asin', render: value => value || 'Missing' },
  { title: 'SKU', dataIndex: 'sku', render: value => value || 'Missing' },
  { title: 'Brand Central units', dataIndex: 'brandQuantity', render: value => value ?? 'Not reported' },
  { title: 'Vendor Central units', dataIndex: 'vcQuantity', render: value => value ?? 'Not reported' },
  { title: 'Comparison', dataIndex: 'matchStatus', render: value => {
    const [label, color] = labels[value] || ['Unclassified', undefined];
    return <Tag color={color}>{label}</Tag>;
  } },
];

function InventoryRows({ taskId, mode, sellers, revision, onDenied }) {
  const [chosenSeller, setSeller] = useState(sellers[0].id);
  const [asOfDate, setDate] = useState('');
  const [searchText, setSearchText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState(null);
  const sellerId = sellers.some(s => s.id === chosenSeller) ? chosenSeller : sellers[0]?.id;
  const key = JSON.stringify([taskId, mode, sellerId, asOfDate, search, page, revision, refresh]);
  useEffect(() => {
    if (!sellerId) return undefined;
    const controller = new AbortController();
    tasksApi.taskInventory(taskId, { mode, sellerId, asOfDate, search, page }, { signal: controller.signal })
      .then(payload => {
        if (controller.signal.aborted) return;
        const data = payload?.data;
        if (!data || data.sellerId !== sellerId || data.page !== page || !Array.isArray(data.rows)) {
          throw Error('Invalid inventory response.');
        }
        setResult({ key, data });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        if ([401, 403].includes(error.status)) { onDenied(); return; }
        setResult({ key, error: error.message || 'Unable to load daily inventory.' });
      });
    return () => controller.abort();
  }, [key, taskId, mode, sellerId, asOfDate, search, page, onDenied]);

  function applySearch(value) { setSearch(value.trim()); setPage(1); }
  const { data, error } = result?.key === key ? result : {};
  return <>
    <Space wrap align="end" style={{ marginBlock: 12 }}>
      <label className="td-field">Seller
        <Select aria-label="Daily inventory seller" value={sellerId} style={{ minWidth: 180 }}
          options={sellers.map(s => ({ value: s.id, label: s.name || s.id }))}
          onChange={id => { setSeller(id); setPage(1); }} />
      </label>
      <label className="td-field">Latest report on or before
        <Input aria-label="Inventory as of date" type="date" value={asOfDate} onChange={e => { setDate(e.target.value); setPage(1); }} />
      </label>
      <label className="td-field">Find inventory
        <Input.Search aria-label="Find inventory by ASIN or SKU" placeholder="ASIN or SKU" allowClear maxLength={100}
          value={searchText} onChange={e => { setSearchText(e.target.value); if (!e.target.value) applySearch(''); }} onSearch={applySearch} />
      </label>
      <Button onClick={() => setRefresh(v => v + 1)}>Refresh inventory</Button>
    </Space>
    {error ? <Alert type="error" showIcon message={error} /> : !data ? <Spin aria-label="Loading daily inventory" /> :
      !data.snapshot ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`No published inventory report on or before ${data.asOfDate}.`} /> : <>
        <p><strong>Report dated {data.snapshot.reportDate}</strong> · Revision {data.snapshot.revision} · {data.summary.taskItemsOnly ? 'Task items' : 'Seller inventory'}</p>
        <p>{data.summary.totalRows} matching rows · {data.summary.quantityDifferences} quantity differences · {data.summary.oneSourceRows} single-source rows · {data.summary.identityConflicts} identifier conflicts</p>
        <Table size="small" pagination={false} scroll={{ x: 680 }} columns={columns} dataSource={data.rows}
          rowKey="rowNumber" locale={{ emptyText: data.summary.taskItemsOnly ? 'No published inventory rows match the items recorded on this task and these filters.' : 'No matching inventory rows.' }} />
        {data.summary.totalRows > data.pageSize && <Pagination size="small" current={page} total={data.summary.totalRows}
          pageSize={data.pageSize} showSizeChanger={false} onChange={setPage} />}
        <small>These quantities come from the two uploaded reports. Task recovery and fulfilment use their own verification steps.</small>
      </>}
  </>;
}

export default function TaskInventoryPanel({ model, onDenied }) {
  const [open, setOpen] = useState(false);
  const sellers = model.sellers.filter(s => s.marketplace === 'amazon.in');
  if (!model.dailyInventoryAvailable || !sellers.length) return null;
  return <Card size="small">
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Daily inventory</summary>
      {open && <InventoryRows taskId={model.task.id} mode={model.mode} sellers={sellers}
        revision={model.task.revision} onDenied={onDenied} />}
    </details>
  </Card>;
}
