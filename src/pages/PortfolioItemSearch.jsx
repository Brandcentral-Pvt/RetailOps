import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Empty, Input, Pagination, Table, Tag } from 'antd';
import { Search } from 'lucide-react';
import { dailyInventoryApi } from '../services/dailyInventoryApi';

const number = new Intl.NumberFormat('en-IN');
const units = value => value == null ? 'Not reported' : number.format(value);
const comparison = {
  MATCHED: ['Quantities match', 'green'],
  QUANTITY_DIFF: ['Quantities differ', 'orange'],
  BRAND_ONLY: ['Brand Central only', 'blue'],
  VC_ONLY: ['VC only', 'purple'],
  IDENTITY_CONFLICT: ['SKU / ASIN conflict', 'red'],
};

export default function PortfolioItemSearch({ asOfDate, onOpen, onDenied }) {
  const [term, setTerm] = useState('');
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), [asOfDate]);

  function changeTerm(value) {
    active.current?.abort();
    setTerm(value);
    setResult(null);
    setMessage('');
    setPending(false);
  }

  async function search(page = 1) {
    const query = term.trim();
    if (query.length < 2) {
      setMessage('Enter at least two characters of an ASIN or SKU.');
      return;
    }
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setMessage('');
    setResult(null);
    try {
      const data = await dailyInventoryApi.items(query, asOfDate, page, controller.signal);
      if (controller.signal.aborted) return;
      if (!Array.isArray(data.items) || data.asOfDate !== asOfDate || data.page !== page) {
        throw new Error('The inventory search returned an incomplete result. Try again.');
      }
      setResult(data);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err.status === 401 || err.status === 403) onDenied(err);
      else setMessage(err.message || 'Inventory search is unavailable.');
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const columns = [
    { title: 'Seller', dataIndex: 'sellerName' },
    { title: 'ASIN', dataIndex: 'asin' },
    { title: 'Seller SKU', dataIndex: 'sku' },
    { title: 'Brand Central units', dataIndex: 'brandQuantity', align: 'right', render: units },
    { title: 'VC available units', dataIndex: 'vcQuantity', align: 'right', render: units },
    { title: 'Comparison', dataIndex: 'matchStatus', render: value => {
      const [label, color] = comparison[value] || ['Unavailable', 'default'];
      return <Tag color={color}>{label}</Tag>;
    } },
    { title: 'Report', render: (_, row) => <Button type="link"
      aria-label={'Open inventory for ' + row.sellerName + ' · ' + row.sku}
      onClick={() => onOpen(row.sellerId, row.reportDate, row.revision, row.sku)}>
      {row.reportDate} · Rev {row.revision}
    </Button> },
  ];

  return <section className="di-panel" aria-label="Find an ASIN or SKU">
    <h2>Find an ASIN or SKU</h2>
    <form className="di-toolbar" onSubmit={event => { event.preventDefault(); search(); }}>
      <Input type="search" aria-label="Search ASIN or SKU across sellers" allowClear maxLength={255}
        placeholder="Enter an ASIN or seller SKU" value={term} onChange={event => changeTerm(event.target.value)}
        style={{ maxWidth: 360 }}/>
      <Button htmlType="submit" icon={<Search size={16}/>} loading={pending}>Search items</Button>
    </form>
    {message && <Alert type="warning" showIcon message={message}/>}
    {result?.asOfDate === asOfDate && (result.total === 0
      ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No matching items in the reports for this date."/>
      : <>
        <p className="di-muted" role="status">{number.format(result.total)} matching {result.total === 1 ? 'item' : 'items'}</p>
        <Table size="small" scroll={{ x: 900 }} dataSource={result.items} columns={columns}
          pagination={false} rowKey={row => JSON.stringify([row.sellerId,row.sku,row.asin])}/>
        {result.total > result.pageSize && <Pagination current={result.page} total={result.total}
          pageSize={result.pageSize} showSizeChanger={false} onChange={page => search(page)}/>}
      </>)}
  </section>;
}
