import React from 'react';
import {Alert,Button,Card,Col,Row,Space,Tag,Typography} from 'antd';
import {useNavigate} from 'react-router-dom';
import {useAuth} from '../../../contexts/AuthContext';
import ReplacementEmployeeWorkspace from '../components/ReplacementEmployeeWorkspace';
import ReplacementStudioLauncher from '../components/ReplacementTemplateStudio';
import '../tasks.css';
const {Title,Text}=Typography;
export default function ReplacementTasksPage(){
  const navigate=useNavigate();
  const {hasPermission}=useAuth();
  const canExecute=hasPermission('tasks_execute'),canManage=hasPermission('tasks_manage');
  return <div className="tpl-page"><div className="tpl-page-inner">
    <div className="tpl-hero">
      <div className="tpl-hero__eyebrow">Task operating system</div>
      <h1 className="tpl-hero__title">Tasks Workspace</h1>
      <p className="tpl-hero__subtitle">Template-driven assignments, seller portfolio operations, and evidence-based review.</p>
      <Space wrap>
        {canManage&&<ReplacementStudioLauncher/>}
        <Button onClick={()=>navigate('/tasks/my-day')}>My Day</Button>
        <Button onClick={()=>navigate('/tasks/operations')}>Existing tasks</Button>
        {canManage&&<Button onClick={()=>navigate('/tasks/templates')}>Template library</Button>}
      </Space>
    </div>
    <Row gutter={[16,16]} style={{margin:'0 0 16px'}}>
      <Col xs={24} md={8}><Card size="small" title="Employee execution"><Tag>Assigned portfolio</Tag><p>Accept tasks, record typed activity outputs, attach evidence, and submit for review.</p></Card></Col>
      <Col xs={24} md={8}><Card size="small" title="Buy Box monitoring"><Tag>First specialized workflow</Tag><p>ASIN-level offer evidence and action records, without inferring ownership from seller names.</p></Card></Col>
      <Col xs={24} md={8}><Card size="small" title="Review and verification"><Tag>Not activated</Tag><p>Independent review, automated recovery checks and escalation are later rollout gates.</p></Card></Col>
    </Row>
    {canExecute?<ReplacementEmployeeWorkspace standalone/>:<Alert type="info" showIcon message="Employee task execution is not assigned to your role." description="Authorized managers can access the template library. Existing task views remain available under their current permissions."/>}
    <Card size="small" title="Compatibility and rollout" style={{marginTop:16}}><Text type="secondary">The dedicated route is integrated with the application shell. Live replacement tasks remain disabled until production readiness is approved. Historical tasks and OOS operations are not migrated by this page.</Text></Card>
  </div></div>;
}
