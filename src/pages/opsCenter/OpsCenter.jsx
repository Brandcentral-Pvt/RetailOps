import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { App } from 'antd';
import {DashboardHeader,DashboardSection,KpiSkeleton,CoveragePanel,DashboardPanelBoundary} from './dashboardLayout';
import {dashboardDateKey} from '../../utils/dashboardRange.mjs';
import { usePageTitle } from '../../contexts/PageTitleContext';
import { useDateRange } from '../../contexts/DateRangeContext';
import { useAuth } from '../../contexts/AuthContext';
import { dashboardPrincipal,canDashboardPermission } from '../../utils/dashboardScope.mjs';
import { useDashboardData } from '../../hooks/useDashboardData';
import { marketSyncApi } from '../../services/api';
import { Panel, MiniState, useNow } from './primitives';
import {
    KpiRow, TrendPanel, MixPanel, AchievementPanel, AsinHealthPanel,
    TasksPanel, AlertsPanel, PipelinePanel, ActivityPanel,
    BrandLeaderboardPanel, InsightsPanel, PortfolioPanel, FOCUS_MAP,
} from './panels';
import { TopProductsPanel } from './topProducts';
import {OperationalRiskPanel,SellerHealthPanel,SourceFreshnessPanel,TaskPerformancePanel,SyncHistoryPanel} from './operationalPanels';
import { buildInsights } from './insights';
import './ops.css';

/**
 * OpsCenter — the Operations Command Center.
 *
 * Corporate, data-driven layout: flat panels on a 12-column grid, uppercase
 * micro-labels, tabular numerals, dependency-free SVG charts. Built on the
 * hardened data layer (useDashboardData): one task source (task workspace),
 * goal-type-separated achievement math, filter-consistent targets, explicit
 * per-section error/empty states — no misleading zeros.
 *
 * GMS-first: the revenue KPIs, the trend and the top-products table are
 * defined by the ASIN's ordered revenue (GMS feed). Advertising figures are
 * context (ad share, TACoS, ACoS), never the ranking basis.
 *
 * Interactions: KPI tiles focus the trend chart; the chart has hover
 * tooltips and legend toggles; brands filter the whole page; product rows
 * drill down; status legends filter their lists; insights jump to panels.
 */

const sellerMatches = (t, sellerId) => {
    if (!sellerId || sellerId === 'all') return true;
    const ids = String(sellerId).split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return true;
    return ids.includes(String(t?.SellerId ?? ''));
};

const ScopedOpsCenter = () => {
    const { setPageTitle } = usePageTitle();
    const {message}=App.useApp();
    const { startDate, endDate } = useDateRange();
    const {user}=useAuth();
    const hasPermission=useCallback(permission=>canDashboardPermission(user,permission),[user]);

    useEffect(() => {
        setPageTitle('Operations Command Center');
    }, [setPageTitle]);

    const [filters, setFilters] = useState({
        sellerId: 'all',
        managerId: 'all',
        goalType: 'all',
    });

    // ✅ The global date range lives in the app header (DateRangeContext) —
    // derived here instead of mirrored into state, so no sync effect needed.
    const dashboardFilters = useMemo(() => ({
        ...filters,
        dateRange: { start: startDate, end: endDate },
    }), [filters, startDate, endDate]);

    const {
        userSellers, managers, activityLogs, scrapeTasks,
        optimizationTasks, topProducts, orch,
        refresh, matchesManagerFilter,
        canTasks,canPipeline,canLogs,optionsError,optionsLoading,pipelineStatus,activityStatus,tasksLoading,taskSummary,
        tasksError, sectionStatus,operations,operationsStatus,refreshOperations,
    } = useDashboardData(dashboardFilters);

    // ── KPI tile ⇄ trend chart focus ────────────────────────────────────
    const [focus, setFocus] = useState('gms');
    const [chartMode, setChartMode] = useState('revenue');
    const handleFocus = useCallback((key) => {
        setFocus(key);
        const map = FOCUS_MAP[key];
        if (map) setChartMode(map.mode);
    }, []);
    const handleMode = useCallback((mode) => {
        setChartMode(mode);
        // Keep the focused tile consistent with the visible mode.
        setFocus((f) => (FOCUS_MAP[f]?.mode === mode ? f : null));
    }, []);
    const focusSeries = FOCUS_MAP[focus]?.mode === chartMode ? FOCUS_MAP[focus].series : null;
    const handleFocusSeries = useCallback((seriesKey) => {
        const entry = Object.entries(FOCUS_MAP).find(([, v]) => v.series === seriesKey && v.mode === chartMode);
        if (entry) setFocus(entry[0]);
    }, [chartMode]);

    // ── Sync (real ingestion, not just a reload) ────────────────────────
    const [syncing, setSyncing] = useState(false);
    const [refreshing,setRefreshing]=useState(false);
    const handleRefresh=useCallback(async()=>{
        if(refreshing)return;
        setRefreshing(true);
        try{await refresh();}catch{message.error('Refresh failed. Retry the affected section.');}finally{setRefreshing(false);}
    },[refresh,refreshing,message]);
    const handleSync = useCallback(async () => {
        if(!hasPermission('scraping_manage')||!orch.scope?.unrestricted)return;
        if (syncing) return;
        setSyncing(true);
        try {
            const response=await marketSyncApi.ingestAllResults();
            if(response?.success===false)throw Error(response.error||'Sync request failed');
            message.success('Sync requested. Check the live pipeline for progress.');
            await refresh();
        } catch(error) {
            message.error('Could not confirm the sync request. Check the pipeline before retrying.');
        } finally {
            setSyncing(false);
        }
    }, [syncing, refresh,hasPermission,orch.scope,message]);

    // ── "Updated X ago" ticker (also refreshes overdue/insight clocks) ──
    const now = useNow(30000);

    // ── Derived selections ──────────────────────────────────────────────
    const visibleTargets = useMemo(() => {
        const list = orch.targets || [];
        let filtered = list;
        if (filters.sellerId !== 'all') filtered = filtered.filter((t) => sellerMatches(t, filters.sellerId));
        if (filters.managerId !== 'all') filtered = filtered.filter((t) => matchesManagerFilter(t, filters.managerId));
        if (filters.goalType !== 'all') {
            filtered = filtered.filter((t) => (t.GoalType || 'GMS').toUpperCase() === filters.goalType);
        }
        return filtered;
    }, [orch.targets, filters.sellerId, filters.managerId, filters.goalType, matchesManagerFilter]);

    const orchErrors = useMemo(
        () => Object.entries(orch.errors || {}).filter(([, v]) => !!v),
        [orch.errors]
    );

    const selectableSellers = useMemo(() => new Set(userSellers.map((s) => String(s.id))), [userSellers]);

    const insights = useMemo(() => buildInsights({
        dashboardRaw: orch.dashboardRaw,
        products: topProducts || [],
        portfolio:orch.portfolio,taskSummary,operations,
        targets: visibleTargets,
        tasks: optimizationTasks || [],
        pipeline: scrapeTasks || [],
        now,
    }), [orch.dashboardRaw, orch.portfolio,taskSummary,operations, topProducts, visibleTargets, optimizationTasks, scrapeTasks, now]);

    const jumpTo = useCallback((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth', block: 'start' });
        if(!el.hasAttribute('tabindex'))el.tabIndex=-1;
        el.focus({preventScroll:true});
    }, []);

    const links = useMemo(() => ({
        gmsTracker: hasPermission('gms_tracker_view') ? '/gms-tracker' : null,
        skuReport: hasPermission('skureport_view') ? '/sku-report' : null,
    }), [hasPermission]);


    const raw=orch.dashboardRaw;
    const stats=raw?.stats;
    const period=raw?.period;
    const kpisErrored=sectionStatus?.kpis==='error';
    const kpisLoading=sectionStatus?.kpis==='loading';
    const filterKey=JSON.stringify([dashboardDateKey(startDate),dashboardDateKey(endDate),filters.sellerId,filters.managerId]);
    const operationalProps={data:operations,status:operationsStatus,onRetry:refreshOperations,onSeller:id=>{if(selectableSellers.has(String(id)))setFilters(f=>({...f,sellerId:String(id)}));else message.warning('Seller is not in the current authorized selection. Refresh the scope.');},onJump:jumpTo};
    const panel=(label,span,child)=><DashboardPanelBoundary key={label} label={label} span={span} resetKey={filterKey} onRetry={handleRefresh}>{child}</DashboardPanelBoundary>;

    return <div className="ops ops-executive" data-testid="dashboard-root">
        <DashboardHeader startDate={startDate} endDate={endDate} period={period} scope={orch.scope} stats={stats}
            syncTimestamp={orch.syncTimestamp} connectionStatus={orch.connectionStatus} filters={filters} setFilters={setFilters}
            sellers={userSellers} managers={managers} optionsError={optionsError} optionsLoading={optionsLoading}
            refreshing={refreshing} onRefresh={handleRefresh} canSync={hasPermission('scraping_manage')&&orch.scope?.unrestricted}
            syncing={syncing} onSync={handleSync} onJump={jumpTo}/>
        {orch.scope?.empty&&<div className="ops-banner" role="status">No authorized sellers match the selected filters.</div>}
        {kpisLoading&&<div className="ops-banner ops-banner--loading" role="status">Loading financial data for the selected date range...</div>}
        {orchErrors.length>0&&<div className="ops-banner" role="alert"><span className="ops-banner__text"><strong>{orchErrors.length} section{orchErrors.length===1?'':'s'} could not load.</strong> {orchErrors.map(([name,error])=>name+': '+error).join(' · ')}. Unavailable figures are not treated as zero.</span><button className="ops-retry" onClick={handleRefresh}>Retry all</button></div>}

        <DashboardSection id="ops-overview" title="Executive overview" description="Selected-period financial performance and decision-ready signals.">
            {kpisLoading?<KpiSkeleton/>:kpisErrored?<Panel span={12} kicker="Key metrics"><MiniState tone="error" title="KPI metrics unavailable" note={orch.errors.kpis||'Financial metrics could not be loaded.'} onRetry={handleRefresh}/></Panel>:
                panel('Key metrics',12,<div className="ops-kpi-grid"><KpiRow dashboardRaw={raw} focus={focus} onFocus={key=>{handleFocus(key);jumpTo('ops-trend');}} span={3}/></div>)}
            {!kpisErrored&&!kpisLoading&&insights.length>0&&panel('Performance signals',12,<InsightsPanel insights={insights} onJump={jumpTo}/>)}
            {panel('Reporting coverage',12,<CoveragePanel raw={raw} status={sectionStatus?.kpis} onRetry={handleRefresh}/>)}
        </DashboardSection>

        <DashboardSection id="ops-sales" title="Sales & advertising" description="Compare reporting periods, explore trends and filter by seller.">
            {panel('Performance trend',8,<TrendPanel dashboardRaw={raw} status={sectionStatus?.revenueSeries} onRetry={handleRefresh} mode={chartMode} onMode={handleMode} focusSeries={focusSeries} onFocusSeries={handleFocusSeries}/>)}
            {panel('Seller leaderboard',4,<BrandLeaderboardPanel rows={raw?.gmsBySeller||[]} status={sectionStatus?.kpis} onRetry={handleRefresh} activeSellerId={filters.sellerId!=='all'?filters.sellerId:null} onSelectSeller={id=>setFilters(f=>({...f,sellerId:id}))} selectable={selectableSellers} periodDays={period?.days}/>)}
            {panel('Marketplace mix',4,<MixPanel span={hasPermission('targets_view')?4:12} dashboardRaw={raw} status={sectionStatus?.categories} onRetry={handleRefresh}/>)}
            {hasPermission('targets_view')&&panel('Target performance',8,<AchievementPanel targets={visibleTargets} status={sectionStatus?.targets} onRetry={handleRefresh}/>)}
        </DashboardSection>

        <DashboardSection id="ops-products" title="Product intelligence" description="Understand revenue concentration and investigate individual products without leaving the report.">
            {panel('Portfolio concentration',12,<PortfolioPanel portfolio={orch.portfolio} status={sectionStatus?.topProducts} onRetry={handleRefresh}/>)}
            {panel('Top products',12,<TopProductsPanel key={filterKey} products={topProducts||[]} status={sectionStatus?.topProducts} onRetry={handleRefresh} labels={raw?.labels||[]} granularity={period?.granularity||'day'} periodDays={period?.days||0} periodTotal={orch.productsRevenue} startDate={period?.startDate} endDate={period?.endDate} links={links}/>)}
        </DashboardSection>

        <DashboardSection id="ops-operations" title="Operational intelligence" description="Current seller health, reporting freshness, tasks and recorded synchronization outcomes. The historical date filter does not change this live snapshot.">
            {panel('Operational risk queue',12,<OperationalRiskPanel {...operationalProps}/>)}
            {panel('Seller health',12,<SellerHealthPanel {...operationalProps}/>)}
            {panel('Source freshness',12,<SourceFreshnessPanel {...operationalProps}/>)}
            {canTasks&&panel('Task performance',12,<TaskPerformancePanel {...operationalProps}/>)}
            {canPipeline&&panel('Recorded synchronization',12,<SyncHistoryPanel {...operationalProps}/>)}
            {panel('Catalog health',4,raw?<AsinHealthPanel stats={stats} gms={raw.gms}/>:<Panel span={4} kicker="Catalog health"><MiniState tone={kpisErrored?'error':'loading'} title={kpisErrored?'Catalog unavailable':'Loading catalog'} onRetry={kpisErrored?handleRefresh:undefined}/></Panel>)}
            {canTasks&&panel('Task pipeline',4,<TasksPanel tasks={optimizationTasks} summary={taskSummary} error={tasksError} loading={tasksLoading} onRetry={handleRefresh}/>)}
            {panel('Alerts',4,<AlertsPanel alerts={orch.alerts||[]} status={sectionStatus?.alerts} onRetry={handleRefresh} canOpen={hasPermission('activitylogs_view')}/>)}
            {canPipeline&&panel('Sync pipeline',6,<PipelinePanel tasks={scrapeTasks} status={pipelineStatus} onRetry={handleRefresh}/>)}
            {canLogs&&panel('Activity log',6,activityStatus==='loading'?<Panel span={6} kicker="Recent activity"><MiniState tone="loading" title="Loading activity"/></Panel>:activityStatus==='error'?<Panel span={6} kicker="Activity unavailable"><MiniState tone="error" title="Activity unavailable" onRetry={handleRefresh}/></Panel>:<ActivityPanel logs={activityLogs}/>)}
        </DashboardSection>
        <footer className="ops-report-footer">GMS and advertising metrics use the selected reporting dates. Catalog, task and synchronization status reflect current operational data. N/A indicates unavailable or insufficient observations.</footer>
    </div>;

};

export default function OpsCenter(){
    const {user}=useAuth();
    return <ScopedOpsCenter key={dashboardPrincipal(user)}/>;
}
