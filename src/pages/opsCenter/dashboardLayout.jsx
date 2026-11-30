import React from 'react';
import { Button, Select, Popconfirm } from 'antd';
import { CalendarOutlined, ReloadOutlined, SyncOutlined, FilterOutlined, BarChartOutlined, AppstoreOutlined, TeamOutlined, DatabaseOutlined, ArrowRightOutlined } from '@ant-design/icons';
import { fmtNum, timeAgo, MiniState, Panel } from './primitives';

export const SECTIONS=[
    {id:'ops-overview',label:'Overview',Icon:BarChartOutlined},
    {id:'ops-sales',label:'Sales & advertising',Icon:BarChartOutlined},
    {id:'ops-products',label:'Product intelligence',Icon:AppstoreOutlined},
    {id:'ops-operations',label:'Operations',Icon:TeamOutlined},
];
const CONNECTION={connected:'Connected',reconnecting:'Reconnecting',offline:'Disconnected'};
const dayLabel=value=>{
    if(!value)return 'Not selected';
    const d=typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?new Date(value+'T12:00:00'):new Date(value);
    return Number.isFinite(d.getTime())?d.toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}):'Invalid date';
};
const rangeLabel=(from,to)=>from&&to?dayLabel(from)+(dayLabel(from)===dayLabel(to)?'':' to '+dayLabel(to)):'Not selected';

export function DashboardHeader({startDate,endDate,period,scope,stats,syncTimestamp,connectionStatus,filters,setFilters,sellers,managers,optionsError,optionsLoading,refreshing,onRefresh,canSync,syncing,onSync,onJump}){
    const active=filters.sellerId!=='all'||filters.managerId!=='all';
    const connection=CONNECTION[connectionStatus]||CONNECTION.offline;
    return <header className="ops-command-header">
        <div className="ops-command-heading">
            <div className="ops-heading-copy">
                <div className="ops-eyebrow">RETAILOPS / BUSINESS INTELLIGENCE</div>
                <h1>Operations Command Center</h1>
                <p>Monitor revenue, advertising efficiency, product performance and live operations in one place.</p>
            </div>
            <div className="ops-command-actions">
                <Button icon={<ReloadOutlined/>} loading={refreshing} onClick={onRefresh}>Refresh data</Button>
                {canSync&&<Popconfirm title="Start marketplace data sync?" description="Starts ingestion for all authorized sellers. This is not a page refresh." onConfirm={onSync} okText="Start sync" cancelText="Cancel">
                    <Button icon={<SyncOutlined/>} loading={syncing} disabled={syncing}>Sync sources</Button>
                </Popconfirm>}
            </div>
        </div>
        <div className="ops-context-strip">
            <div className="ops-context-item"><CalendarOutlined/><div><span>Reporting period</span><strong>{rangeLabel(startDate,endDate)}</strong>{period?.prevStartDate&&period?.prevEndDate&&<small>Compare: {rangeLabel(period.prevStartDate,period.prevEndDate)}</small>}</div></div>
            <div className="ops-context-item"><TeamOutlined/><div><span>Authorized portfolio</span><strong>{scope?.empty?'No matching sellers':stats?fmtNum(stats.totalSellers)+' sellers · '+fmtNum(stats.totalAsins)+' catalog rows':'Resolving scope'}</strong><small>Catalog counts are current snapshots</small></div></div>
            <div className="ops-context-item"><DatabaseOutlined/><div><span>Report freshness</span><strong>{syncTimestamp?'Financial read '+timeAgo(syncTimestamp):'Not loaded yet'}</strong><small><i className={'ops-connection-dot ops-connection-dot--'+connectionStatus}/>{connection} · realtime channel</small></div></div>
        </div>
        <div className="ops-filterbar" aria-label="Dashboard filters">
            <div className="ops-filterbar-title"><FilterOutlined/> <strong>Scope filters</strong></div>
            <div className="ops-filter-fields">
                <label className="ops-filter-field"><span>Brand / seller</span><Select aria-label="Filter by seller" value={filters.sellerId} showSearch optionFilterProp="label" loading={optionsLoading} onChange={v=>setFilters(f=>({...f,sellerId:v}))} options={[{value:'all',label:'All sellers'},...sellers.map(s=>({value:s.id,label:s.name}))]}/></label>
                <label className="ops-filter-field"><span>Manager</span><Select aria-label="Filter by manager" value={filters.managerId} showSearch optionFilterProp="label" loading={optionsLoading} onChange={v=>setFilters(f=>({...f,managerId:v}))} options={[{value:'all',label:'All managers'},...managers.map(m=>({value:m.id,label:m.name}))]}/></label>
                <Button type="text" disabled={!active} onClick={()=>setFilters(f=>({...f,sellerId:'all',managerId:'all'}))}>Reset scope</Button>
            </div>
            {optionsError&&<div className="ops-filter-message" role="alert">Seller and manager options unavailable. <button className="ops-retry" onClick={onRefresh}>Retry</button></div>}
        </div>
        <nav className="ops-section-nav" aria-label="Dashboard sections">
            {SECTIONS.map(({id,label,Icon})=><button key={id} type="button" onClick={()=>onJump(id)}><Icon/><span>{label}</span><ArrowRightOutlined className="ops-nav-arrow"/></button>)}
        </nav>
    </header>;
}

export function DashboardSection({id,title,description,children,actions}){
    return <section id={id} className="ops-section" aria-labelledby={id+'-title'} tabIndex={-1}>
        <div className="ops-section-heading"><div><h2 id={id+'-title'}>{title}</h2><p>{description}</p></div>{actions}</div>
        <div className="ops-grid">{children}</div>
    </section>;
}

export function KpiSkeleton(){
    return <div className="ops-kpi-loading" role="status" aria-label="Loading key metrics">
        {Array.from({length:8},(_,i)=><div className="ops-panel ops-kpi-skeleton" key={i}><div className="ops-skel" style={{width:'48%',height:12}}/><div className="ops-skel" style={{width:'75%',height:24,marginTop:18}}/><div className="ops-skel" style={{width:'64%',height:10,marginTop:14}}/></div>)}
    </div>;
}

export function CoveragePanel({raw,status,onRetry}){
    const g=raw?.gms?.coverage;
    const a=raw?.ads?.comparison?.coverage;
    const adFields=raw?.ads?.coverage;
    const fieldStates=adFields?['AdSales','AdSpend','TotalSales','Orders','Conversions'].map(k=>({name:{AdSales:'Ad sales',AdSpend:'Ad spend',TotalSales:'Reported sales',Orders:'Orders',Conversions:'Conversions'}[k],status:adFields[k]?.status||'unknown'})):[];
    return <Panel id="ops-coverage" span={12} kicker="Reporting coverage" meta="Observed reporting dates, not proof of complete uploads">
        {status==='loading'?<MiniState tone="loading" title="Checking coverage"/>:status==='error'?<MiniState tone="error" title="Coverage unavailable" onRetry={onRetry}/>:!g&&!a?<MiniState title="No coverage information"/>:
        <div className="ops-coverage-grid">
            {[{label:'GMS reporting days',current:g?.observedDays,total:g?.expectedDays},{label:'Advertising reporting days',current:a?.currentDays,total:a?.expectedDays}].map(item=>{
                const observed=item.current!=null&&item.total>0;
                const percentage=observed?Math.max(0,Math.min(100,item.current/item.total*100)):0;
                return <div className="ops-coverage-item" key={item.label}><span>{item.label}</span><strong>{observed?item.current+' / '+item.total:'N/A'}</strong><div className="ops-coverage-track" aria-hidden="true"><i style={{width:percentage+'%'}}/></div><small>{!observed?'Unavailable':item.current===item.total?'All dates observed':'Some dates missing'}</small></div>;
            })}
            <div className="ops-coverage-fields"><span>Advertising field coverage</span><div>{fieldStates.length?fieldStates.map(f=><span className={'ops-data-state ops-data-state--'+f.status} key={f.name}>{f.name}: {f.status}</span>):<small>Unavailable</small>}</div></div>
        </div>}
    </Panel>;
}

export class DashboardPanelBoundary extends React.Component{
    state={failed:false};
    static getDerivedStateFromError(){return {failed:true};}
    componentDidUpdate(prev){if(prev.resetKey!==this.props.resetKey&&this.state.failed)this.setState({failed:false});}
    render(){return this.state.failed?<Panel span={this.props.span||12} kicker={this.props.label}><MiniState tone="error" title="This panel could not render" note="Other sections remain available." onRetry={()=>{this.setState({failed:false});this.props.onRetry?.();}}/></Panel>:this.props.children;}
}
