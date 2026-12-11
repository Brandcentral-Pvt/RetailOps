import { useEffect, useMemo, useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../lib/api-client';
import { dashboardDateKey,sameDashboardScope } from '../utils/dashboardRange.mjs';
import { useAuth } from '../contexts/AuthContext';
import { useDashboardOrchestration } from './useDashboardOrchestration';
import { dashboardPrincipal,matchesDashboardScope,isDashboardGlobal,canDashboardPermission } from '../utils/dashboardScope.mjs';
import { useSocket } from '../contexts/SocketContext';

export interface DashboardFilters {
    sellerId: string;
    managerId: string;
    goalType: string;
    dateRange: { start: Date | null; end: Date | null };
}

export interface ModuleStats {
    targets: {
        total: number;
        onTrack: number;
        atRisk: number;
        completed: number;
        rate: number|null;
    };
    asins: {
        total: number;
        active: number;
        outOfStock: number;
        newThisMonth: number;
    };
    ads: {
        totalSpend: number|null;
        totalSales: number|null;
        acos: number|null;
        roas: number|null;
        campaigns: number;
    };
    tasks: {
        total: number;
        completed: number;
        pending: number;
        overdue: number;
        inProgress: number;
        todo: number;
    };
    alerts: {
        total: number;
        critical: number;
        warning: number;
        info: number;
        unread: number;
    };
    pipeline: {
        total: number;
        running: number;
        completed: number;
        failed: number;
        idle: number;
    };
}

export function useDashboardData(filters: DashboardFilters) {
    const {user,refreshUser}=useAuth();
    const principal=dashboardPrincipal(user);
    const socket=useSocket();
    const orch=useDashboardOrchestration({
        sellerId:filters.sellerId==='all'?undefined:filters.sellerId,
        managerId:filters.managerId==='all'?undefined:filters.managerId,
        startDate:dashboardDateKey(filters.dateRange.start),
        endDate:dashboardDateKey(filters.dateRange.end),
    });
    const scope=orch.scope;
    const operationsReady=orch.operationsReady;
    const overviewFailed=orch.sectionStatus.kpis==='error';
    // A role change invalidates authorization, not just a chart. Reload the
    // authenticated profile; the principal-keyed dashboard then remounts.
    useEffect(()=>{
        if(!socket||!principal)return;
        let active=true;let controller:AbortController|null=null;
        const revalidate=async()=>{
            controller?.abort();const request=new AbortController();controller=request;
            try{const r=await apiClient.get('/auth/me',{signal:request.signal});const next=r.data?.data;
                if(active&&!request.signal.aborted&&next&&String(next.Id??next.id??next._id)===String(user.Id??user.id??user._id))refreshUser(next);
            }catch{if(active&&!request.signal.aborted)void orch.forceRefresh();}
        };
        socket.on('access_profile_changed',revalidate);
        return ()=>{active=false;controller?.abort();socket.off('access_profile_changed',revalidate);};
    },[socket,principal,refreshUser,orch.forceRefresh]);
    const scopeKey=scope?JSON.stringify([scope.unrestricted,scope.empty,[...scope.sellerIds].sort(),scope.managerId]):'unresolved';
    const canTasks=canDashboardPermission(user,'tasks_view');
    const canPipeline=canDashboardPermission(user,'scraping_view');
    // Logs are system-wide, not seller/date filtered. Never request them for
    // a filtered or restricted dashboard even if the user has the permission.
    const canLogs=!!principal&&isDashboardGlobal(user)&&canDashboardPermission(user,'activitylogs_view')&&!!scope?.unrestricted;
    const optionsQuery=useQuery({
        queryKey:['dashboard','options',principal],
        enabled:!!principal,
        queryFn:async({signal})=>(await apiClient.get('/dashboard/options',{signal})).data.data,
        staleTime:60_000,gcTime:0,placeholderData:undefined,
        retry:false,
    });
    const sellers=optionsQuery.isError?[]:optionsQuery.data?.sellers??[];
    const userSellers=sellers;
    const managers=optionsQuery.isError?[]:optionsQuery.data?.managers??[];
    const matchesManagerFilter=useCallback((target:any,managerId:string)=>{
        if(!managerId||managerId==='all')return true;
        // Manager filter denotes current seller portfolio, not historic target creator.
        return scope?.managerId===managerId&&matchesDashboardScope(scope,target?.SellerId??target?.sellerId);
    },[scope]);
    const matchesSellerFilter=useCallback((target:any,sellerId:string)=>{
        if(!sellerId||sellerId==='all')return true;
        return String(sellerId).split(',').includes(String(target?.SellerId??target?.sellerId??''));
    },[]);
    // Load tasks from the task workspace (/tasks/tasks) — the single task
    // source the task workspace itself uses, so the dashboard's task counts
    // always match what users see when they click through.
    // ✅ Source-consistency fix: the dashboard previously read the `Tasks`
    // table while the workspace renders TaskInstances.
    const tasksQuery = useQuery({
        queryKey: ['tasks','dashboard',principal,scopeKey,filters.managerId,filters.sellerId],
        enabled:!!principal&&!!scope&&!scope.empty&&canTasks&&operationsReady,
        queryFn: async ({signal}) => {
            const params={sellerId:filters.sellerId==='all'?undefined:filters.sellerId,managerId:filters.managerId==='all'?undefined:filters.managerId};
            const r=await apiClient.get('/dashboard/tasks',{params,signal});
            const body: any = (r as any).data ?? r ?? {};
            const list = body?.data?.instances ?? body?.instances ?? body?.data ?? [];
            if(!Array.isArray(list)||!sameDashboardScope(body.scope,scope)||!body.summary)throw Error('Dashboard task scope or summary mismatch');

            // Normalize the task instance contract (PascalCase + workflow
            // statuses) to the dashboard's task shape. Status mapping keeps
            // the card labels truthful: ASSIGNED (not yet started) -> PENDING,
            // DRAFT -> TODO, REVIEW -> IN_REVIEW, APPROVED -> COMPLETED.
            const STATUS_MAP: Record<string, string> = {
                DRAFT: 'TODO',
                TODO: 'TODO',
                ASSIGNED: 'PENDING',
                ACCEPTED: 'IN_PROGRESS',
                IN_PROGRESS: 'IN_PROGRESS',
                REVIEW: 'IN_REVIEW',
                IN_REVIEW: 'IN_REVIEW',
                COMPLETED: 'COMPLETED',
                APPROVED: 'COMPLETED',
                CANCELLED: 'CANCELLED',
                REJECTED: 'CANCELLED',
            };
            const instances=list.map((inst: any) => {
                const rawStatus = String(inst.Status || inst.status || '').toUpperCase();
                return {
                    id: inst.Id || inst.id,
                    title: inst.Title || inst.title || 'Untitled task',
                    status: inst.DashboardStatus||STATUS_MAP[rawStatus] || rawStatus || 'OTHER',
                    rawStatus,
                    priority: inst.Priority || inst.priority || 'MEDIUM',
                    category: inst.TemplateCategory || inst.Category || inst.category || 'General',
                    sellerId: inst.SellerId || inst.sellerId,
                    sellerName: inst.SellerName || inst.sellerName,
                    assignedTo: inst.AssignedTo || inst.assignedTo,
                    assigneeName: inst.AssignedToName || inst.assigneeName || null,
                    dueDate: inst.DueDate || inst.dueDate || null,
                    createdAt: inst.CreatedAt || inst.createdAt,
                    slaStatus: inst.SLAStatus || null,
                    source: 'tasks',
                };
            });
            return {instances,summary:body.summary};
        },
        staleTime: 60_000,
        gcTime:0,placeholderData:undefined,
        refetchOnWindowFocus: false,
        refetchInterval:120000,refetchIntervalInBackground:false,retry:false,
    });

    const taskSummary=canTasks&&scope&&!scope.empty&&!tasksQuery.isError?tasksQuery.data?.summary??null:null;
    const optimizationTasks=canTasks&&scope&&!scope.empty&&!tasksQuery.isError?(tasksQuery.data?.instances??[]).filter(t=>matchesDashboardScope(scope,t.sellerId)):[];
    // ✅ Explicit task-section state so the dashboard can render an
    // unavailable state instead of a silent zero count.
    const tasksLoading=canTasks&&!overviewFailed&&(!scope||(!scope.empty&&tasksQuery.isPending));
    const tasksError=overviewFailed?'Dashboard scope unavailable':tasksQuery.isError?((tasksQuery.error as any)?.message??'Tasks failed to load'):null;

    const logsQuery=useQuery({
        queryKey:['dashboard','activity',principal],
        enabled:canLogs&&operationsReady,
        queryFn:async({signal})=>{
            const r=await apiClient.get('/logs',{params:{limit:10},signal});
            return r.data?.data??[];
        },
        staleTime:30_000,gcTime:0,placeholderData:undefined,retry:false,
    });
    const pipelineQuery=useQuery({
        queryKey:['dashboard','pipeline',principal,scopeKey,filters.sellerId,filters.managerId],
        enabled:!!principal&&!!scope&&!scope.empty&&canPipeline&&operationsReady,
        queryFn:async({signal})=>{
            const r=await apiClient.get('/market-sync/tasks',{params:{sellerId:filters.sellerId==='all'?undefined:filters.sellerId,managerId:filters.managerId==='all'?undefined:filters.managerId},signal});
            if (r.data?.success !== true || !Array.isArray(r.data.tasks)) throw Error('Seller scrape status unavailable');
            return r.data.tasks;
        },
        staleTime:30_000,gcTime:0,placeholderData:undefined,refetchInterval:60_000,refetchIntervalInBackground:false,retry:false,
    });
    // Independent live snapshot: historical date selections do not change
    // its reporting horizon. Principal and resolved scope remain in the key.
    const operationsQuery=useQuery({
        queryKey:['dashboard','operations',principal,scopeKey,filters.sellerId,filters.managerId],
        enabled:!!principal&&!!scope&&!scope.empty&&operationsReady,
        queryFn:async({signal})=>{
            const r=await apiClient.get('/dashboard/operations',{params:{sellerId:filters.sellerId==='all'?undefined:filters.sellerId,managerId:filters.managerId==='all'?undefined:filters.managerId},signal,timeout:45000});
            const body=r.data;
            if(!sameDashboardScope(body?.scope,scope)||!Array.isArray(body?.data?.sellers)||!Array.isArray(body?.data?.risks))throw Error('Operational intelligence scope mismatch');
            if(body.data.sellers.some(s=>!matchesDashboardScope(scope,s.sellerId))||body.data.risks.some(s=>!matchesDashboardScope(scope,s.sellerId)))throw Error('Operational intelligence seller mismatch');
            return body.data;
        },
        staleTime:60000,gcTime:0,placeholderData:undefined,retry:false,refetchInterval:120000,refetchIntervalInBackground:false,refetchOnWindowFocus:false,
    });
    const operations=scope&&!scope.empty&&!operationsQuery.isError?operationsQuery.data??null:null;
    const operationsStatus=overviewFailed?'error':scope?.empty?'ready':operationsQuery.isError?'error':operationsQuery.isPending?'loading':'ready';
    const refreshOperations=useCallback(()=>scope&&!scope.empty&&operationsReady?operationsQuery.refetch({cancelRefetch:false}):Promise.resolve(),[scope,operationsReady,operationsQuery.refetch]);
    const activityLogs=canLogs&&!logsQuery.isError?logsQuery.data??[]:[];
    const scrapeTasks=canPipeline&&scope&&!scope.empty&&!pipelineQuery.isError?(pipelineQuery.data??[]).filter(t=>matchesDashboardScope(scope,t.sellerId)):[];
    const loadLogs=useCallback(()=>canLogs&&operationsReady?logsQuery.refetch({cancelRefetch:false}):Promise.resolve(),[canLogs,operationsReady,logsQuery.refetch]);
    const loadPipeline=useCallback(()=>canPipeline&&operationsReady&&scope&&!scope.empty?pipelineQuery.refetch({cancelRefetch:false}):Promise.resolve(),[canPipeline,operationsReady,scope,pipelineQuery.refetch]);
    useEffect(()=>{
        if(!socket||!canLogs)return;
        let timer:ReturnType<typeof setTimeout>|undefined;
        const invalidate=()=>{if(timer!==undefined)return;timer=setTimeout(()=>{timer=undefined;if(!document.hidden)void loadLogs();},3000);};
        socket.on('system_log_changed',invalidate);
        return ()=>{clearTimeout(timer);socket.off('system_log_changed',invalidate);};
    },[socket,canLogs,loadLogs]);

    // Compute module stats
    const moduleStats: ModuleStats = useMemo(() => {
        const targetsList = orch.targets || [];

        // Filter by selected seller/manager
        let filteredTargets = targetsList;
        if (filters.sellerId && filters.sellerId !== 'all') {
            filteredTargets = filteredTargets.filter((t: any) => 
                t.SellerId === filters.sellerId
            );
        }
        if (filters.managerId && filters.managerId !== 'all') {
            filteredTargets = filteredTargets.filter((t: any) =>
                matchesManagerFilter(t, filters.managerId)
            );
        }
        if (filters.goalType && filters.goalType !== 'all') {
            filteredTargets = filteredTargets.filter((t: any) => 
                (t.GoalType || 'GMS').toUpperCase() === filters.goalType
            );
        }

        const completed=filteredTargets.filter(t=>t.status==='met'||(t.closed&&t.status==='within_limit')).length;
        const atRisk=filteredTargets.filter(t=>['below_target','over_limit'].includes(t.status)).length;
        const onTrack=filteredTargets.filter(t=>!t.closed&&t.status==='within_limit').length;
        const classified=filteredTargets.filter(t=>!['unknown','not_started','in_progress'].includes(t.status)).length;
        const rate=classified?completed/classified*100:null;
        const ad=orch.dashboardRaw?.ads;
        const totalAdSales=ad?.adSales??null,totalAdSpend=ad?.adSpend??null;
        const managerSellers=new Set(scope?.sellerIds??[]);

        // Pipeline stats
        let finalScrapeTasks = scrapeTasks;
        if (filters.sellerId && filters.sellerId !== 'all') {
            finalScrapeTasks = finalScrapeTasks.filter((t: any) => t.sellerId === filters.sellerId);
        }
        if (filters.managerId && filters.managerId !== 'all') {
            finalScrapeTasks = finalScrapeTasks.filter((t: any) => managerSellers.has(t.sellerId));
        }
        const running = finalScrapeTasks.filter((t: any) => t.status === 'RUNNING').length;
        const pipeCompleted = finalScrapeTasks.filter((t: any) => t.status === 'COMPLETED').length;
        const failed = finalScrapeTasks.filter((t: any) => t.status === 'FAILED').length;
        const idle = finalScrapeTasks.filter((t: any) => 
            !t.jobId && t.status === 'UNKNOWN'
        ).length;

        // Alerts stats (Filter by manager and seller if mapping exists)
        let finalLogs = activityLogs;
        // Search logs for matches
        if (filters.sellerId && filters.sellerId !== 'all') {
            finalLogs = finalLogs.filter((l: any) => {
                const sId = l.SellerId || l.sellerId;
                return !sId || sId === filters.sellerId;
            });
        }
        if (filters.managerId && filters.managerId !== 'all') {
            finalLogs = finalLogs.filter((l: any) => {
                const sId = l.SellerId || l.sellerId;
                return !sId || managerSellers.has(sId);
            });
        }
        const criticalLogs = finalLogs.filter((l: any) => {
            const t = (l.Type || l.type || '').toUpperCase();
            return t.includes('ERROR') || t.includes('FAILURE');
        }).length;
        const warningLogs = finalLogs.filter((l: any) => {
            const t = (l.Type || l.type || '').toUpperCase();
            return t.includes('DELETE') || t === 'UPDATE';
        }).length;

        return {
            targets: {
                total: filteredTargets.length,
                onTrack,
                atRisk,
                completed,
                rate,
            },
            asins: {
                total: orch.dashboardRaw?.stats?.totalAsins || 0,
                active: orch.dashboardRaw?.stats?.activeAsins || 0,
                outOfStock: orch.dashboardRaw?.stats?.outOfStockAsins || 0,
                newThisMonth: orch.dashboardRaw?.stats?.newThisMonthAsins || 0,
            },
            ads: {
                totalSpend: totalAdSpend,
                totalSales: totalAdSales,
                acos:ad?.acos??null,
                roas:ad?.roas??null,
                campaigns: 0,
            },
            tasks: {
                total: taskSummary?.total??0,
                completed: taskSummary?.counts?.COMPLETED??0,
                pending: taskSummary?.counts?.PENDING??0,
                overdue: taskSummary?.overdue??0,
                inProgress: taskSummary?.counts?.IN_PROGRESS??0,
                todo: taskSummary?.counts?.TODO??0,
            },
            alerts: {
                total: finalLogs.length,
                critical: criticalLogs,
                warning: warningLogs,
                info: finalLogs.length - criticalLogs - warningLogs,
                unread: 0,
            },
            pipeline: {
                total: finalScrapeTasks.length,
                running,
                completed: pipeCompleted,
                failed,
                idle,
            },
        };
    }, [orch.targets, orch.dashboardRaw, optimizationTasks,
        activityLogs, scrapeTasks, filters, matchesManagerFilter,scope,taskSummary]);

    const filteredTasks=optimizationTasks;
    const filteredScrapeTasks=scrapeTasks;
    const filteredActivityLogs=activityLogs;
    const filteredTopProducts=scope&&!scope.empty?(orch.topProducts??[]).filter(p=>matchesDashboardScope(scope,p.sellerId)):[];
    return {
        // Raw & Filtered data
        sellers,
        userSellers,
        managers,
        activityLogs: filteredActivityLogs,
        scrapeTasks: filteredScrapeTasks,
        optimizationTasks: filteredTasks,
        topProducts: filteredTopProducts,
        
        // Orchestration data
        orch,
        
        // Computed
        moduleStats,
        
        // Loading
        loading: orch.isLoadingKpis,
        isHydrated: orch.isHydrated,
        tasksLoading,
        tasksError,taskSummary,operations,operationsStatus,refreshOperations,
        canTasks,canPipeline,canLogs,
        optionsError:optionsQuery.isError,
        optionsLoading:optionsQuery.isPending,
        pipelineStatus:overviewFailed?'error':scope?.empty?'ready':pipelineQuery.isError?'error':pipelineQuery.isPending?'loading':'ready',
        activityStatus:logsQuery.isError?'error':logsQuery.isPending?'loading':'ready',
        sectionStatus: orch.sectionStatus,
        
        // Helpers
        matchesManagerFilter,
        matchesSellerFilter,
        
        // Actions
        refresh:async()=>{
            await Promise.all([orch.forceRefresh?.(),loadLogs(),loadPipeline(),refreshOperations(),optionsQuery.refetch({cancelRefetch:false}),...(canTasks&&operationsReady&&scope&&!scope.empty?[tasksQuery.refetch({cancelRefetch:false})]:[])]);
        },
        loadPipeline,
    };
}
