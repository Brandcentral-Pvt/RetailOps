import React, { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Empty, Progress, Row, Space, Spin, Statistic, Table, Tag, Typography } from 'antd';
import { settingsApi } from '../services/api';

const stamp = t => t ? new Intl.DateTimeFormat('en-IN', {dateStyle:'medium', timeStyle:'medium', timeZone:'Asia/Kolkata'}).format(new Date(t))+' IST' : '—';
const size = n => n == null ? '—' : `${(n/1024**3).toFixed(2)} GiB`;
const stage = {lock:'Acquire backup lock', preflight:'Check database, disk and Drive', backup:'Create full SQL backup',
  sql_verify:'Verify SQL backup', hash:'Compute SHA-256', upload:'Upload to Drive', drive_verify:'Verify Drive size and checksum',
  cleanup:'Remove verified local copy', done:'Complete'};
const reasons = {already_running:'Another backup holds the lock.', timeout:'The operation timed out.', drive_mismatch:'Remote file missing, duplicated, or checksum/size mismatch.',
  drive_folder_changed:'The configured Drive folder is missing or changed.', disk_space:'Insufficient local free space.', drive_space:'Insufficient space on Drive.',
  transfer_failed:'Drive upload failed.', sql_header:'Unexpected SQL backup header.', file_changed:'Local file changed; deletion refused.', stage_failed:'Stage failed; see the host backup log.'};
const colors = {running:'blue', succeeded:'green', failed:'red', stalled:'orange'};

export default function BackupMonitorPage() {
  const [data,setData] = useState(null), [error,setError] = useState(''), [attempt,setAttempt] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    let timer;
    let stopPolling = false;
    async function poll() {
      if (document.hidden) return;
      try {
        const response = await settingsApi.getBackupMonitor(controller.signal);
        if (!controller.signal.aborted) { setData(response.data); setError(''); }
      } catch (e) {
        if (!controller.signal.aborted) {
          setData(null);
          setError(e.message || 'Backup status unavailable');
          if (e?.status === 401 || e?.status === 403) {
            stopPolling = true;
            return;
          }
        }
      } finally {
        if (!controller.signal.aborted && !stopPolling && !document.hidden) timer=setTimeout(poll,10000);
      }
    }
    const onVisibility = () => {
      clearTimeout(timer);
      if (!document.hidden && !stopPolling) poll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    poll();
    return ()=>{controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', onVisibility);};
  },[attempt]);

  const runColumns = [
    {title:'Started (IST)',dataIndex:'startedAt',render:stamp}, {title:'Trigger',dataIndex:'trigger'},
    {title:'Status',dataIndex:'status',render:v=><Tag color={colors[v]}>{v}</Tag>},
    {title:'Stage / issue',render:(_,r)=><>{stage[r.stage]}{r.failure&&<div>{reasons[r.failure]}</div>}</>},
    {title:'File',dataIndex:'file'}, {title:'Size',dataIndex:'bytes',render:size},
    {title:'Drive verified',dataIndex:'driveVerifiedAt',render:stamp}, {title:'Finished',dataIndex:'endedAt',render:stamp},
  ];
  const {counts,drive,schedule,active,lastFailure} = data || {};
  return <main style={{padding:24}}><Space orientation="vertical" size="middle" style={{width:'100%'}}>
    <div><Typography.Title level={2}>Database backups</Typography.Title>
      <p>Full RetailOps SQL Server backups · Google Drive · Refreshes every 10 seconds</p>
      <Button onClick={()=>setAttempt(a=>a+1)}>Refresh now</Button></div>
    {error&&<Alert type="error" showIcon title="Monitoring unavailable" description={error}/>}
    {!data&&!error&&<Spin tip="Loading backup status"><div style={{height:80}}/></Spin>}
    {data&&<>
      <Card title="Weekly schedule" extra={<Tag color={schedule.probeStale?'orange':schedule.cronActive&&schedule.installed?'green':'red'}>
        {schedule.probeStale?'Status stale':schedule.cronActive&&schedule.installed?'Enabled':'Not confirmed'}</Tag>}>
        Sundays at 07:30 IST (02:00 UTC) · Next scheduled: {stamp(schedule.nextAt)}<br/>
        <Typography.Text type="secondary">Host schedule last checked: {stamp(schedule.checkedAt)}</Typography.Text>
      </Card>
      {schedule.missed&&<Alert type="error" showIcon title="Missed Sunday backup" description="No scheduled run was recorded for the most recent due time."/>}
      {counts.stalled>0&&<Alert type="warning" showIcon title={`${counts.stalled} run(s) stopped reporting progress`} description="No heartbeat for more than two minutes. Check the host backup log before retrying."/>}
      {counts.corrupt>0&&<Alert type="warning" showIcon title={`${counts.corrupt} unreadable run record(s) skipped`} description="Check the host backup monitor directory for malformed JSON files."/>}
      <Row gutter={[12,12]}>{[['Backup files on Drive',drive.count],['Successful runs',counts.succeeded],['Failed runs',counts.failed],['In progress',counts.running]].map(([label,n])=><Col xs={12} md={6} key={label}><Card><Statistic title={label} value={n??'Unknown'}/></Card></Col>)}</Row>
      <Card title="Current run">{active?<div role="status"><b>{stage[active.stage]}</b> · {active.file}<br/>
        Started {stamp(active.startedAt)} · Last heartbeat {stamp(active.updatedAt)}
        {active.stage==='upload'&&active.bytes>0&&<><Progress percent={Math.floor((active.uploadedBytes||0)*100/active.bytes)} status="active"/>{size(active.uploadedBytes)} of {size(active.bytes)} sent</>}
      </div>:<span>No backup is currently reporting as running.</span>}</Card>
      {lastFailure&&<Alert type="warning" showIcon title={`Last failure: ${stamp(lastFailure.endedAt)}`} description={`${stage[lastFailure.stage]} · ${reasons[lastFailure.failure]||'Check the host backup log.'} File: ${lastFailure.file}`}/>}
      <Card title="Run history"><p>{counts.attempts} monitored attempts since {stamp(data.trackingSince)}. Showing up to the latest 50. A resume is a separate attempt.</p>
        <Table size="small" scroll={{x:1050}} rowKey="id" columns={runColumns} dataSource={data.history} pagination={{pageSize:10,hideOnSinglePage:true}}
          locale={{emptyText:<Empty description="No runs recorded since monitoring began"/>}}/>
      </Card>
      <Card title="Drive inventory"><p>Last successful listing: {stamp(drive.checkedAt)} · Checked hourly · Up to 20 most recent files</p>
        {(!drive.available||schedule.probeStale)&&<Alert type="warning" showIcon title="Drive inventory is stale or unavailable"/>}
        <Table size="small" rowKey="key" scroll={{x:540}} columns={[{title:'Backup file',dataIndex:'name'},{title:'Size',dataIndex:'bytes',render:size},{title:'File timestamp',dataIndex:'modifiedAt',render:stamp}]}
          dataSource={drive.files} pagination={{pageSize:5,hideOnSinglePage:true}}/>
      </Card>
    </>}
  </Space></main>;
}
