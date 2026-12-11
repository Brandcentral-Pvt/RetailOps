import React, { useEffect, useState } from 'react';
import { Button, Card, Empty, Spin, Tag } from 'antd';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock3, FilePenLine, Plus, ShieldCheck } from 'lucide-react';
import { rulesApi } from '../../modules/rulesets/v2/rulesApi.mjs';

// Only the V2 rule directory is authoritative. It deliberately does not invent
// last-24-hour run totals from lifecycle metadata.
const AutomationRulesCard = () => {
  const navigate = useNavigate();
  const [data, setData] = useState({ loading: true, error: null, rules: [], total: 0 });
  useEffect(() => {
    const controller = new AbortController();
    rulesApi.list({page:1,limit:25}, {signal:controller.signal}).then(result => {
      if (!controller.signal.aborted) setData({loading:false,error:null,
        rules:result.rules||[],total:result.pagination?.total||0});
    }).catch(error => {
      if (!controller.signal.aborted) setData({loading:false,error:error.message,rules:[],total:0});
    });
    return () => controller.abort();
  },[]);
  const active = data.rules.filter(rule => rule.state === 'ACTIVE').length;
  const paused = data.rules.filter(rule => rule.state === 'PAUSED').length;
  const draft = data.rules.filter(rule => rule.state === 'DRAFT').length;
  return <Card className="dash-automation-card" styles={{body:{padding:16}}}
    title={<span style={{display:'inline-flex',gap:8,alignItems:'center'}}><ShieldCheck size={17}/> Rulesets</span>}
    extra={<Button size="small" onClick={() => navigate('/rule-sets')}>Open workspace</Button>}>
    {data.loading ? <div style={{padding:30,textAlign:'center'}}><Spin/></div> :
      data.error ? <div role="status" style={{fontSize:13}}>
        <p>Rules information is unavailable for this account.</p>
        <Button size="small" onClick={() => navigate('/rule-sets')}>Open Rulesets</Button>
      </div> : <>
        <div style={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:8,marginBottom:12}}>
          {[
            {label:'Active',value:active,icon:<CheckCircle2 size={14}/>},
            {label:'Paused',value:paused,icon:<Clock3 size={14}/>},
            {label:'Draft',value:draft,icon:<FilePenLine size={14}/>},
          ].map(item => <div key={item.label} style={{padding:'9px',background:'var(--bc-surface-muted)',borderRadius:8,minWidth:0}}>
            <span style={{display:'flex',gap:5,alignItems:'center',fontSize:11,color:'var(--bc-text-muted)'}}>{item.icon}{item.label}</span>
            <strong style={{display:'block',fontSize:19,marginTop:4}}>{item.value}</strong>
          </div>)}
        </div>
        <p style={{fontSize:12,color:'var(--bc-text-muted)',margin:'0 0 11px'}}>
          {data.total} total rules. Status counts above cover the latest {data.rules.length} shown here.
        </p>
        {data.rules.length ? <div style={{display:'grid',gap:6}}>
          {data.rules.slice(0,4).map(rule => <button key={rule.id} type="button"
            onClick={() => navigate('/rule-sets?rule=' + encodeURIComponent(rule.id))}
            style={{display:'flex',alignItems:'center',gap:9,background:'var(--bc-surface-card)',
              border:'1px solid var(--bc-border-default)',borderRadius:8,padding:'9px 10px',width:'100%',
              textAlign:'left',cursor:'pointer'}}>
            <span style={{flex:1,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',fontWeight:600,fontSize:12}}>
              {rule.name}
            </span>
            <Tag style={{margin:0}}>{rule.state}</Tag><ArrowRight size={14}/>
          </button>)}
        </div> : <Empty description="No rules have been created yet" image={Empty.PRESENTED_IMAGE_SIMPLE}/>}
        <Button type="primary" block icon={<Plus size={14}/>} style={{marginTop:14}}
          onClick={() => navigate('/rule-sets?mode=new')}>Create rule</Button>
      </>}
  </Card>;
};

export default AutomationRulesCard;
