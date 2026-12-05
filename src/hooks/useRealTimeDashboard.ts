/**
 * Real-Time Dashboard Hook
 *
 * Subscribes to WebSocket events for dashboard-sensitive payloads and
 * translates them into:
 *  1. React Query invalidation broadcasts
 *  2. EVENT_BUS pub-sub notifications for downstream subscribers
 *  3. Zustand store connection-state writes
 *
 * Also manages the SSE fallback stream when the socket goes silent.
 */

import { useEffect, useRef, useCallback } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { EVENT_BUS } from '../store/eventBus';
import { useDashboardStore } from '../store/dashboardStore';
import { subscribe } from '../services/realtimeService';

import {createDashboardInvalidator,FINANCIAL_KEYS,REALTIME_KEYS} from '../utils/dashboardInvalidation.mjs';

// ─── SSE helpers ───────────────────────────────────────────────────────────────

function hasNativeEventSource(): boolean {
    return typeof EventSource !== 'undefined';
}

const RECONNECT_DELAY_MS = 2_000;
const HEALTH_OK_THRESHOLD_SEC = 15;

interface RealTimeDashboardOptions {
    /** Custom SSE endpoint for fallback (omit to disable SSE fallback). */
    sseEndpoint?:             string;
    /**
     * Seconds without a socket heartbeat before SSE fallback is activated.
     * Default: 15 s.
     */
    unhealthyAfterSeconds?:   number;
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useRealTimeDashboard(options?: RealTimeDashboardOptions) {
    const { sseEndpoint, unhealthyAfterSeconds = HEALTH_OK_THRESHOLD_SEC } = options ?? {};

        const queryClient = useQueryClient();
    const setConnection = useDashboardStore((s) => s.setConnection);
    const connection    = useDashboardStore((s) => s.connection);
    const lastBeatRef = useRef<number>(Date.now());

    useEffect(()=>{
        const bus=EVENT_BUS;
        const invalidator=createDashboardInvalidator({
            invalidate:(key:QueryKey)=>{void queryClient.invalidateQueries({queryKey:key,refetchType:document.hidden?'none':'active'},{cancelRefetch:false});}
        });
        const onConnected=()=>setConnection({connected:true,reconnecting:false,failedSince:null});
        const onDisconnected=()=>setConnection({connected:false,reconnecting:true});
        const onError=()=>setConnection({connected:false,failedSince:Date.now()});
        const markData=()=>{lastBeatRef.current=Date.now();onConnected();};
        const scheduleFinancial=()=>FINANCIAL_KEYS.forEach(key=>invalidator.add(key));
        const handlers=[['realtime:connected',onConnected],['realtime:disconnected',onDisconnected],['realtime:error',onError],
            ['realtime:dataUpdated',scheduleFinancial],['realtime:invalidateAll',scheduleFinancial]] as const;
        for(const [name,handler] of handlers)bus.on(name,handler as EventListener);
        const onVisible=()=>{if(document.hidden)return;for(const key of [...FINANCIAL_KEYS,['alerts','dashboard'],['tasks','dashboard'],['dashboard','pipeline'],['dashboard','operations'],['dashboard','activity'],['dashboard','options']])void queryClient.refetchQueries({queryKey:key,type:'active',stale:true},{cancelRefetch:false});};
        document.addEventListener('visibilitychange',onVisible);
        const realtimeEntries=Object.entries(REALTIME_KEYS as Record<string,QueryKey[]>);
        const unsubs=realtimeEntries.map(([channel,keys])=>subscribe(channel,()=>{
            markData();keys.forEach(key=>invalidator.add(key));
        }));
        // Some local actions emit friendly aliases directly, without a socket.
        const local=realtimeEntries.filter(([channel])=>channel!=='dataUpdate').map(([channel,keys])=>{
            const handler=()=>keys.forEach(key=>invalidator.add(key));
            bus.on('socket:'+channel,handler as EventListener);
            return ()=>bus.off('socket:'+channel,handler as EventListener);
        });
        return ()=>{
            invalidator.dispose();document.removeEventListener('visibilitychange',onVisible);
            for(const [name,handler] of handlers)bus.off(name,handler as EventListener);
            unsubs.forEach(off=>off());local.forEach(off=>off());
        };
    },[queryClient,setConnection]);

    // ── SSE fallback ──────────────────────────────────────────────────────────
    useEffect(() => {
        if (!sseEndpoint) return;

        const checkHealth = () => {
            const elapsed = (Date.now() - lastBeatRef.current) / 1_000;
            if (elapsed > unhealthyAfterSeconds) openSse();
        };

        const id = window.setInterval(checkHealth, 10_000);
        return () => window.clearInterval(id);
    }, [sseEndpoint, unhealthyAfterSeconds]);

    const openSse = useCallback(async () => {
        if (!sseEndpoint) return;
        const token = localStorage.getItem('authToken') ?? '';
        const url   = `${sseEndpoint}?token=${encodeURIComponent(token)}`;

        let es: EventSource | null;
        if (hasNativeEventSource()) {
            es = new EventSource(url);
        } else {
            // Graceful degradation: skip SSE and let polling handle it.
            console.warn('[useRealTimeDashboard] EventSource not supported — SSE disabled.');
            return;
        }

        [
            ['dataUpdate',   () => queryClient.invalidateQueries({ queryKey: ['dashboard','scoped'] },{cancelRefetch:false})],
            ['asinUpdated',  () => queryClient.invalidateQueries({ queryKey: ['asins'] })],
            ['targetReached',() => queryClient.invalidateQueries({ queryKey: ['goals'] })],
            ['alertTriggered',()=> queryClient.invalidateQueries({ queryKey: ['alerts'] })],
        ].forEach(([evt, fn]) => es!.addEventListener(evt as string, fn as any));

        es.addEventListener('error', () => {
            es?.close();
            setTimeout(openSse, RECONNECT_DELAY_MS);
        });

        (window as any)._dashSse = es;
    }, [sseEndpoint, queryClient]);

    // ── Return connection status surface ───────────────────────────────────────
    return {
        connection: connection,
        refetch:    (key?: string) =>
            key ? queryClient.invalidateQueries({ queryKey: [key] }) : queryClient.invalidateQueries(),
    } as any;
}
