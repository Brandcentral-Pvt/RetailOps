import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Popconfirm, Space, Spin, Tag, Typography, App } from 'antd';
import { ArrowLeftOutlined, CopyOutlined, DeleteOutlined } from '@ant-design/icons';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../contexts/AuthContext';
import tasksApi from '../services/retainedTasksApi';
import { TemplateStudio } from './ReplacementTemplateStudio';
import useTemplateStudioStatus from '../hooks/useTemplateStudioStatus';
import { templateDetailLocation } from '../utils/templateNavigation';

const { Text, Title } = Typography;

export default function VersionedTemplateDetail({ template }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { message } = App.useApp();
  const { hasPermission, isAdmin, isGlobalUser } = useAuth();
  const authorized = Boolean(isAdmin || isGlobalUser) && hasPermission('tasks_manage');
  const availability = useTemplateStudioStatus(authorized);
  const [retiring, setRetiring] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [accessDenied, setAccessDenied] = useState(false);
  const denyAccess = useCallback(() => setAccessDenied(true), []);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const versionId = params.get('version') || template.latestVersionId;
  const action = ['edit', 'clone', 'new-version'].includes(params.get('action')) ? params.get('action') : 'view';
  const selectVersion = version => navigate(templateDetailLocation({ Id: version.templateId, isReplacement: true }, { versionId: version.id }), { replace: true });
  async function retire() {
    setRetiring(true);
    try {
      await tasksApi.deleteTemplate(template.Id);
      if (!mounted.current) return;
      message.success('Template retired. Existing tasks and published definitions are preserved.');
      navigate('/tasks/templates?taskSystem=versioned');
    } catch (error) {
      if (!mounted.current) return;
      if (error.status === 401 || error.status === 403) setAccessDenied(true);
      message.error(error.message || 'Template retirement failed.');
    } finally {
      if (mounted.current) setRetiring(false);
    }
  }
  if (accessDenied) return <Alert showIcon type="warning" message="Your access to this template is no longer available." action={<Button onClick={() => navigate('/tasks/templates')}>Return to templates</Button>} />;
  return <div className="tpl-page"><div className="tpl-page-inner">
    <Space wrap style={{ marginBottom: 16 }}><Button icon={<ArrowLeftOutlined />} onClick={() => navigate('/tasks/templates?taskSystem=versioned')}>Task Templates</Button><Text code>{template.TaskCode}</Text><Tag>{template.RetiredAt ? 'Retired template' : 'Versioned template'}</Tag></Space>
    <Card style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 16 }}>
        <div><Title level={3} style={{ marginTop: 0 }}>{action === 'clone' ? 'Clone template' : template.Name}</Title><Text type="secondary">View the saved definition, manage versions, and release eligible assignments from the selected published version.</Text></div>
        {availability.enabled && action !== 'clone' && <Space wrap>
          <Button icon={<CopyOutlined />} onClick={() => navigate(templateDetailLocation(template, { versionId, action: 'clone' }))}>Clone template</Button>
          {authorized && !template.RetiredAt && <Popconfirm title="Retire this template?" description="Future assignments stop. Existing tasks, versions, and evidence remain available." onConfirm={retire} okText="Retire" okButtonProps={{ danger: true }}><Button danger icon={<DeleteOutlined />} loading={retiring}>Retire</Button></Popconfirm>}
        </Space>}
      </div>
    </Card>
    {availability.loading ? <Card><Spin /> <Text>Checking template availability...</Text></Card> : availability.error ? <Alert showIcon type="error" message="Template Studio could not be loaded" description={availability.error} action={<Button onClick={availability.retry}>Retry</Button>} /> : !authorized ? <Alert showIcon type="warning" message="Template Studio access is not assigned to your role." /> : !availability.enabled ? <Alert showIcon type="info" message="Versioned template editing is unavailable in this environment." description="This template uses published versions and cannot be edited or run through the existing template builder." /> : <TemplateStudio
      key={`${template.Id}:${versionId}:${action}:${refresh}`} embedded open initialTemplateId={template.Id} initialVersionId={versionId} initialMode={action}
      hideLibrary={action === 'clone'} executionEnabled={availability.executionEnabled} onSelected={selectVersion} onSaved={version => { setRefresh(value => value + 1); selectVersion(version); }} onPermissionDenied={denyAccess}
    />}
  </div></div>;
}
