import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Empty, Space, Table, Tag, Typography } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import tasksApi from '../services/retainedTasksApi';
import { templateDetailLocation } from '../utils/templateNavigation';

const { Text } = Typography;
const VIEW_NAMES = { STANDARD_V1: 'Standard overview', GUIDED_V1: 'Guided activities', BUY_BOX_V1: 'Buy Box monitoring' };

export default function TemplateVersionLibrary({ onCreate, refreshKey = 0 }) {
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [result, setState] = useState({ requestKey: null, rows: [], total: 0, error: null });
  const requestKey = `${page}:${attempt}:${refreshKey}`;
  const state = result.requestKey === requestKey ? { ...result, loading: false } : { loading: true, rows: [], total: result.total, error: null };
  useEffect(() => {
    let active = true;
    tasksApi.studioVersions(page, 20).then(result => {
      if (active) setState({ requestKey, rows: result.data.versions, total: result.data.pagination.total, error: null });
    }).catch(error => {
      if (active) setState({ requestKey, rows: [], total: 0, error: error.message || 'Template versions could not be loaded.' });
    });
    return () => { active = false; };
  }, [page, requestKey]);
  const open = row => navigate(templateDetailLocation({ ...row, isReplacement: true }, { versionId: row.id }));
  const columns = [
    { title: 'Template', key: 'name', render: (_, row) => <Button type="link" style={{ padding: 0, height: 'auto', textAlign: 'left', whiteSpace: 'normal' }} onClick={() => open(row)}>{row.name || 'Untitled template'}</Button> },
    { title: 'Version', dataIndex: 'version', width: 90, render: value => `v${value}` },
    { title: 'Status', key: 'status', width: 130, render: (_, row) => <Tag color={row.retiredAt ? undefined : row.status === 'PUBLISHED' ? 'green' : 'blue'}>{row.retiredAt ? 'Retired' : row.status === 'PUBLISHED' ? 'Published' : 'Draft'}</Tag> },
    { title: 'Task view', dataIndex: 'viewKey', width: 180, render: value => VIEW_NAMES[value] || value },
    { title: 'Published', dataIndex: 'publishedAt', width: 180, render: value => value ? new Date(value).toLocaleString() : 'Not published' },
    { title: 'Actions', key: 'actions', width: 100, render: (_, row) => <Button onClick={() => open(row)}>{row.status === 'DRAFT' && !row.retiredAt ? 'Edit' : 'View'}</Button> },
  ];
  return <Card className="tasks-template-library" title="Versioned templates" extra={<Space wrap><Button icon={<ReloadOutlined />} onClick={() => setAttempt(value => value + 1)} loading={state.loading}>Refresh</Button><Button type="primary" icon={<PlusOutlined />} onClick={onCreate}>New template</Button></Space>}>
    <Text type="secondary">Manage drafts, published versions, assignments, and task-specific views. Published versions retain their original definition.</Text>
    {state.error ? <Alert type="error" showIcon message="Could not load template versions" description={state.error} style={{ marginTop: 16 }} action={<Button onClick={() => setAttempt(value => value + 1)}>Retry</Button>} /> : <Table
      style={{ marginTop: 16 }} rowKey="id" columns={columns} dataSource={state.rows} loading={state.loading} scroll={{ x: 820 }}
      locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No versioned templates yet"><Button type="primary" onClick={onCreate}>Create a template</Button></Empty> }}
      pagination={{ current: page, pageSize: 20, total: state.total, showSizeChanger: false, onChange: setPage, showTotal: total => `${total} versions` }}
    />}
  </Card>;
}
