import React, {
  useState, useEffect, useMemo, useCallback,
  useRef, Suspense, lazy
} from 'react';
import { useDebounce } from '../hooks/useDebounce';
import { sellerApi, asinApi, marketSyncApi } from '../services/api';
import {
  Table, Button, Space,
  Tag, Typography, Tooltip, Avatar, Empty,
  Badge, Card, Popconfirm, Modal
} from 'antd';
import {
  Package, FileUp,
  Clock, Play, Pause,
  RefreshCw, Edit3, Star, Zap, Square
} from 'lucide-react';
import { LoadingIndicator } from '@/components/application/loading-indicator/loading-indicator';
import { LoadError } from '@/components/LoadError';
import { useToast } from '../contexts/ToastContext';
import { useAuth } from '../contexts/AuthContext';
import { useHeader } from '../contexts/HeaderContext';
import { useSocket } from '../contexts/SocketContext';
import SellerPageHeader from '../components/sellers/SellerPageHeader';
import SellerStatsStrip from '../components/sellers/SellerStatsStrip';
import SellerToolbar from '../components/sellers/SellerToolbar';
import SellerLandscape from '../components/sellers/SellerLandscape';
import styles from './Sellers.module.css';
import { PERMISSIONS } from '../constants/permissions';
import {dashboardPrincipal} from '../utils/dashboardScope.mjs';
import { sellerFilterParams, sellerListParams, sellerFilterKey, sellerListKey } from '../components/sellers/sellerReadState.mjs';

const AddSellerModal = lazy(() => import('../components/sellers/AddSellerModal'));
const ImportSellerModal = lazy(() => import('../components/sellers/ImportSellerModal'));
const SellerAsinsModal = lazy(() => import('../components/sellers/SellerAsinsModal'));
const PoolManagementModal = lazy(() => import('../components/sellers/PoolManagementModal'));
const BulkImportModal = lazy(() => import('../components/asins/BulkImportModal'));

const { Text } = Typography;
const EMPTY_SELLERS = [];

// ─── Pure helpers ─────────────────────────────────────────────────────────────

// Marketplace-based avatar colors — all sellers of same marketplace get same color
const MARKETPLACE_COLORS = {
  'amazon.in': { solid: '#1976D2', color: 'var(--text-brand, #1976D2)', bg: '#E3F2FD' },
  'ajio': { solid: '#9C27B0', color: '#9C27B0', bg: '#F3E5F5' },
  'myntra': { solid: '#E65100', color: '#E65100', bg: '#FBE9E7' },
};
const DEFAULT_MARKETPLACE = { solid: '#607D8B', color: '#607D8B', bg: '#ECEFF1' };

function getMarketplaceColor(marketplace) {
  const m = (marketplace || '').toLowerCase();
  return MARKETPLACE_COLORS[m] || DEFAULT_MARKETPLACE;
}

function formatTimeAgo(dateString) {
  if (!dateString) return 'Never';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return 'Unknown';
  const diff = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
}

// ─── Component ────────────────────────────────────────────────────────────────

const ScopedSellersPage = () => {
  const { user: currentUser, isAdmin, isGlobalUser, refreshUser } = useAuth();
  const { addToast } = useToast();
  const { setPageMeta } = useHeader();
  const socket = useSocket();

  const grants=currentUser?.permissions||[];
  const permitted=p=>grants.includes('*')||grants.includes(p);
  const canManage=permitted(PERMISSIONS.SELLER_MANAGE);
  const canSync=permitted(PERMISSIONS.SCRAPING_MANAGE);
  const hasMarketGrant=['marketplace_amazon','marketplace_ajio','marketplace_myntra'].some(p=>grants.includes(p));
  const canGlobalSync=isGlobalUser&&canSync&&(!hasMarketGrant||grants.includes('*'));
  const isBrandManager = useMemo(() => {
    const role = (currentUser?.role?.name || currentUser?.role?.displayName || '').toString().toLowerCase();
    return role.replace(/[\s-]+/g,'_') === 'brand_manager';
  }, [currentUser?.role]);

  const canViewEmail = useMemo(() => {
    const role = (currentUser?.role?.name || '').toString().toLowerCase();
    return role === 'super_admin' || role === 'admin' || role === 'operation manager' || role === 'operation_manager' || role === 'operational_manager';
  }, [currentUser?.role]);

  // ── Data state ─────────────────────────────────────────────────────────
  const [sellerRows, setSellers] = useState([]);
  const [listDataKey, setListDataKey] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [storedTotalItems, setTotalItems] = useState(0);

  // ── Filter state ───────────────────────────────────────────────────────
  const [activeTab, setActiveTab] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [marketplaceFilter, setMarketplaceFilter] = useState('all');
  const [managerFilter, setManagerFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [paginationState, setPaginationState] = useState({ key: '', page: 1 });
  const [{ sortBy, sortOrder }, setSort] = useState({ sortBy: 'name', sortOrder: 'asc' });
  const [limit, setLimit] = useState(50);
  const [managersList, setManagersList] = useState([]);
  const [statsData, setStatsData] = useState(null);
  const [statsDataKey, setStatsDataKey] = useState(null);
  const [statsError, setStatsError] = useState(null);
  const [optionsError, setOptionsError] = useState(null);
  const [accessBlocked, setAccessBlocked] = useState(false);
  const [statsLoading, setStatsLoading] = useState(false);

  // ── Modal / UI state ───────────────────────────────────────────────────
  const [showAddModal, setShowAddModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showBulkImportModal, setShowBulkImportModal] = useState(false);
  const [showAsinModal, setShowAsinModal] = useState(false);
  const [showPoolModal, setShowPoolModal] = useState(false);
  const [selectedSeller, setSelectedSeller] = useState(null);
  const [editingSeller, setEditingSeller] = useState(null);
  const [sellerAsins, setSellerAsins] = useState([]);
  const [asinPagination, setAsinPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 0 });
  const [loadingAsins, setLoadingAsins] = useState(false);
  const [selectedSellerIds, setSelectedSellerIds] = useState([]);
  const [bulkImportConfig, setBulkImportConfig] = useState({ sellerId: '', tab: 'catalog' });
  const [poolStats, setPoolStats] = useState({ total: 0, assigned: 0, available: 0 });
  const [syncingIds, setSyncingIds] = useState(new Set());
  const [liveSyncingIds, setLiveSyncingIds] = useState(new Set());
  const [liveSyncStatuses, setLiveSyncStatuses] = useState({});

  // Stable toast ref
  const toastRef = useRef(addToast);
  useEffect(() => { toastRef.current = addToast; }, [addToast]);

  // True while a GLOBAL live sync is in flight — suppresses the per-seller
  // completion toast so a 200-seller run doesn't raise 200 toasts.
  const globalSyncActiveRef = useRef(false);

  const debouncedSearch = useDebounce(searchQuery, 500);
  const filterState = { activeTab, marketplaceFilter, managerFilter, statusFilter, search: debouncedSearch };
  const filterKey = sellerFilterKey(filterState);
  const listContextKey = JSON.stringify([filterKey, limit, sortBy, sortOrder]);
  // A new filter, page size or sort has page 1 immediately. There is no second
  // effect issuing a request for the old page before the reset is committed.
  const page = paginationState.key === listContextKey ? paginationState.page : 1;
  const setPage = useCallback(nextPage => setPaginationState({ key: listContextKey, page: nextPage }), [listContextKey]);
  const currentRead = { ...filterState, page, limit, sortBy, sortOrder, listContextKey };
  const queryKey = sellerListKey(currentRead);
  const filterStateRef = useRef(currentRead);
  filterStateRef.current = currentRead;
  const sellers = !accessBlocked && listDataKey === queryKey ? sellerRows : EMPTY_SELLERS;
  const totalItems = !accessBlocked && listDataKey === queryKey ? storedTotalItems : 0;
  const dbStats = !accessBlocked && statsDataKey === filterKey ? statsData : null;
  const listLoading = loading || (!error && listDataKey !== queryKey);

  useEffect(() => {
    setPageMeta({
      title: 'Seller Management',
      subtitle: listLoading ? 'Loading storefronts' : `Manage ${totalItems} storefronts`,
      breadcrumbs: [{ label: 'Global' }, { label: 'Sellers' }],
    });
  }, [setPageMeta, totalItems, listLoading]);

  const canAccessAmazon = !hasMarketGrant || permitted(PERMISSIONS.MARKETPLACE_AMAZON);
  const canAccessAjio = !hasMarketGrant || permitted(PERMISSIONS.MARKETPLACE_AJIO);
  const canAccessMyntra = !hasMarketGrant || permitted(PERMISSIONS.MARKETPLACE_MYNTRA);
  const mounted = useRef(true);
  const accessPending = useRef(false);
  const accessRetry = useRef(null);
  const listRequest = useRef(null);
  const statsRequest = useRef(null);
  const optionsRequest = useRef(null);
  const asinRequest = useRef(null);
  const selectedSellerRef = useRef(null);
  const lastLoadedListKey = useRef(null);

  const loadSellers = useCallback(async (overrides = {}) => {
    if (accessPending.current || !mounted.current) return;
    const state = { ...filterStateRef.current, ...overrides };
    const key = sellerListKey(state);
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    if (!overrides.silent) setLoading(true);
    setError(null);
    try {
      const response = await sellerApi.getAll(sellerListParams(state), { signal: controller.signal });
      if (controller.signal.aborted || listRequest.current !== controller || key !== sellerListKey(filterStateRef.current)) return;
      const data = response?.data;
      if (!response?.success || !Array.isArray(data?.sellers) || !data.pagination) throw new Error('Invalid seller response.');
      const effectivePage = data.pagination.page;
      const effectiveLimit = data.pagination.limit;
      if (!Number.isSafeInteger(effectivePage) || effectivePage < 1 || !Number.isSafeInteger(effectiveLimit) || effectiveLimit < 1) throw new Error('Invalid seller pagination.');
      const acceptedState = { ...state, page: effectivePage, limit: effectiveLimit };
      const acceptedKey = sellerListKey(acceptedState);
      lastLoadedListKey.current = acceptedKey;
      setSellers(data.sellers);
      setTotalItems(data.pagination.total);
      setListDataKey(acceptedKey);
      if (effectiveLimit !== state.limit) setLimit(effectiveLimit);
      if (effectivePage !== state.page || effectiveLimit !== state.limit) {
        setPaginationState({ key: JSON.stringify([sellerFilterKey(state), effectiveLimit, state.sortBy, state.sortOrder]), page: effectivePage });
      }
    } catch (err) {
      if (controller.signal.aborted || listRequest.current !== controller || key !== sellerListKey(filterStateRef.current)) return;
      setError(err.message || 'Failed to load sellers.');
      setSellers([]);
      setTotalItems(0);
      setListDataKey(null);
      lastLoadedListKey.current = null;
    } finally {
      if (listRequest.current === controller && !controller.signal.aborted) setLoading(false);
    }
  }, []);

  const refreshStats = useCallback(async () => {
    if (accessPending.current || !mounted.current) return;
    statsRequest.current?.abort();
    const controller = new AbortController();
    statsRequest.current = controller;
    const state = filterStateRef.current;
    const key = sellerFilterKey(state);
    setStatsLoading(true);
    setStatsError(null);
    try {
      const response = await sellerApi.getStats(sellerFilterParams(state), { signal: controller.signal });
      if (controller.signal.aborted || statsRequest.current !== controller || key !== sellerFilterKey(filterStateRef.current)) return;
      if (!response?.success || !response.data || !Array.isArray(response.data.marketplaceBreakdown) || !response.data.freshness) throw new Error('Invalid seller statistics response.');
      setStatsData(response.data);
      setStatsDataKey(key);
    } catch (err) {
      if (controller.signal.aborted || statsRequest.current !== controller || key !== sellerFilterKey(filterStateRef.current)) return;
      setStatsData(null);
      setStatsDataKey(null);
      setStatsError(err.message || 'Seller statistics could not be loaded.');
    } finally {
      if (statsRequest.current === controller && !controller.signal.aborted) setStatsLoading(false);
    }
  }, []);

  const refreshOptions = useCallback(async () => {
    if (accessPending.current || !mounted.current) return;
    optionsRequest.current?.abort();
    const controller = new AbortController();
    optionsRequest.current = controller;
    setOptionsError(null);
    try {
      const response = await sellerApi.getOptions({ signal: controller.signal });
      if (controller.signal.aborted || optionsRequest.current !== controller) return;
      if (!response?.success || !Array.isArray(response.data)) throw new Error('Invalid manager options response.');
      setManagersList(response.data);
    } catch (err) {
      if (controller.signal.aborted || optionsRequest.current !== controller) return;
      setManagersList([]);
      setOptionsError(err.message || 'Manager filters could not be loaded.');
    }
  }, []);

  const refreshWorkspace = useCallback(({ silent = false, options = false } = {}) => Promise.all([
    loadSellers({ silent }), refreshStats(), ...(options ? [refreshOptions()] : []),
  ]), [loadSellers, refreshStats, refreshOptions]);

  // Keep at most one event-driven refresh running. Events arriving during that
  // request schedule one further refresh, rather than repeatedly aborting it.
  const eventRefresh = useRef({ timer: null, running: false, again: false, options: false });
  const scheduleWorkspaceRefresh = useCallback(({ options = false } = {}) => {
    if (accessPending.current || !mounted.current) return;
    const pending = eventRefresh.current;
    pending.options ||= options;
    if (pending.running) { pending.again = true; return; }
    if (pending.timer) return;
    pending.timer = setTimeout(async () => {
      pending.timer = null;
      pending.running = true;
      const refreshOptionsToo = pending.options;
      pending.options = false;
      try { await refreshWorkspace({ silent: true, options: refreshOptionsToo }); }
      finally {
        pending.running = false;
        if (pending.again) { pending.again = false; scheduleWorkspaceRefresh({ options: pending.options }); }
      }
    }, 400);
  }, [refreshWorkspace]);

  useEffect(() => {
    mounted.current = true;
    const pending = eventRefresh.current;
    return () => {
      mounted.current = false;
      listRequest.current?.abort();
      statsRequest.current?.abort();
      optionsRequest.current?.abort();
      asinRequest.current?.abort();
      clearTimeout(pending.timer);
      pending.timer = null;
    };
  }, []);

  useEffect(() => {
    setPaginationState(previous => previous.key === listContextKey ? previous : { key: listContextKey, page: 1 });
  }, [listContextKey]);
  useEffect(() => { void refreshOptions(); }, [refreshOptions]);
  useEffect(() => {
    if (lastLoadedListKey.current !== queryKey) void loadSellers();
    return () => listRequest.current?.abort();
  }, [queryKey, loadSellers]);
  useEffect(() => {
    void refreshStats();
    return () => statsRequest.current?.abort();
  }, [filterKey, refreshStats]);

  useEffect(() => {
    if (!socket) return;
    const handleSellersUpdated = () => scheduleWorkspaceRefresh({ options: true });
    const handleAsinsUpdated = () => scheduleWorkspaceRefresh();
    const handleLiveSyncCompleted = data => {
      scheduleWorkspaceRefresh();
      if (globalSyncActiveRef.current) return;
      toastRef.current(`Live sync complete: ${data.updatedAsins} ASINs updated in ${(data.duration / 1000).toFixed(1)}s`, 'success');
    };
    const handleLiveSyncAllCompleted = data => {
      globalSyncActiveRef.current = false;
      if (globalSyncPollRef.current) { clearInterval(globalSyncPollRef.current); globalSyncPollRef.current = null; }
      setGlobalSyncing(false);
      if (data?.aborted) toastRef.current(`Global sync stopped after ${data.sellersProcessed ?? 0} of ${data.totalSellers} sellers.`, 'warning');
      else toastRef.current(`Global sync complete: ${data.success} sellers, ${data.totalAsinsUpdated} ASINs in ${(data.duration / 1000).toFixed(1)}s`, 'success');
      scheduleWorkspaceRefresh();
    };
    socket.on('SELLERS_UPDATED', handleSellersUpdated);
    socket.on('ASINS_UPDATED', handleAsinsUpdated);
    socket.on('liveSync:completed', handleLiveSyncCompleted);
    socket.on('liveSyncAll:completed', handleLiveSyncAllCompleted);
    return () => {
      socket.off('SELLERS_UPDATED', handleSellersUpdated);
      socket.off('ASINS_UPDATED', handleAsinsUpdated);
      socket.off('liveSync:completed', handleLiveSyncCompleted);
      socket.off('liveSyncAll:completed', handleLiveSyncAllCompleted);
    };
  }, [socket, scheduleWorkspaceRefresh]);

  const profileRefresh = useRef(refreshUser);
  profileRefresh.current = refreshUser;
  const principal = dashboardPrincipal(currentUser);
  useEffect(() => {
    if (!socket) return;
    let active = true;
    let controller;
    const handler = async () => {
      controller?.abort();
      controller = new AbortController();
      const signal = controller.signal;
      accessPending.current = true;
      setAccessBlocked(true);
      listRequest.current?.abort(); statsRequest.current?.abort(); optionsRequest.current?.abort(); asinRequest.current?.abort();
      clearTimeout(eventRefresh.current.timer);
      eventRefresh.current.timer = null;
      eventRefresh.current.again = false;
      lastLoadedListKey.current = null;
      setSellers([]); setTotalItems(0); setListDataKey(null); setStatsData(null); setStatsDataKey(null); setManagersList([]);
      setError(null); setStatsError(null); setOptionsError(null); setLoading(true); setStatsLoading(true);
      setShowAsinModal(false); setSelectedSeller(null); selectedSellerRef.current = null; setSellerAsins([]);
      setShowAddModal(false); setEditingSeller(null); setShowBulkImportModal(false); setShowPoolModal(false); setSelectedSellerIds([]);
      try {
        const response = await fetch(`${import.meta.env.VITE_API_URL || '/api'}/auth/me`, { credentials: 'include', cache: 'no-store', signal });
        if (!response.ok) throw new Error('Authorization refresh failed.');
        const next = (await response.json())?.data;
        if (!active || signal.aborted) return;
        if (!next || String(next.Id ?? next._id ?? next.id) !== String(currentUser?.Id ?? currentUser?._id ?? currentUser?.id)) throw new Error('Authorization refresh failed.');
        const scopeChanged = dashboardPrincipal(next) !== principal;
        profileRefresh.current(next);
        if (!scopeChanged) {
          accessPending.current = false;
          setAccessBlocked(false);
          await refreshWorkspace({ options: true });
        }
        // A changed principal remounts this page with no retained rows or counts.
      } catch {
        if (active && !signal.aborted) {
          setError('Access profile changed. Retry to revalidate seller access.');
          setStatsError('Access must be revalidated before loading statistics.');
          setLoading(false); setStatsLoading(false);
        }
      }
    };
    accessRetry.current = handler;
    socket.on('access_profile_changed', handler);
    return () => { active = false; controller?.abort(); socket.off('access_profile_changed', handler); };
  }, [socket, principal, refreshWorkspace, currentUser?.Id, currentUser?._id, currentUser?.id]);

  // Pool stats
  const fetchPoolStats = useCallback(async () => {
    try {
      const res = await marketSyncApi.getPoolStatus();
      if (res.success) setPoolStats(res.stats);
    } catch (err) { console.error('Failed to fetch pool stats:', err); }
  }, []);

  useEffect(() => {
    if (canGlobalSync) fetchPoolStats();
  }, [canGlobalSync, fetchPoolStats]);

  useEffect(() => {
    setSelectedSellerIds([]);
  }, [queryKey]);

  // Mutation side effects must not execute inside React state updaters.
  const pendingWrites=useRef(new Set());
  const writeSeller=useCallback(async(sellerId,patch)=>{
    if(pendingWrites.current.has(sellerId))return;
    pendingWrites.current.add(sellerId);
    setSellers(prev=>prev.map(s=>s._id===sellerId?{...s,_saving:true,_savingPriority:true}:s));
    try{
      await sellerApi.update(sellerId,patch);
      toastRef.current('Seller updated.','success');
      await refreshWorkspace({ silent: true, options: true });
    }catch(e){toastRef.current(e.message||'Seller update failed','error');}
    finally{pendingWrites.current.delete(sellerId);setSellers(prev=>prev.map(s=>s._id===sellerId?{...s,_saving:false,_savingPriority:false}:s));}
  },[refreshWorkspace]);
  const handleToggleStatus=useCallback(sellerId=>{
    const seller=sellers.find(s=>s._id===sellerId);
    if(seller&&canManage)return writeSeller(sellerId,{status:seller.status==='Active'?'Paused':'Active'});
  },[sellers,canManage,writeSeller]);
  const handleTogglePriority=useCallback(sellerId=>{
    const seller=sellers.find(s=>s._id===sellerId);
    if(seller&&canManage&&isGlobalUser)return writeSeller(sellerId,{isPriority:!seller.isPriority});
  },[sellers,canManage,isGlobalUser,writeSeller]);

  // ── OPTIMISTIC: Add / Edit seller ─────────────────────────────────────
  const handleAddSeller=useCallback(async sellerData=>{
    if(!canManage||!isGlobalUser)throw Error('Seller management permission required.');
    if(editingSeller)await sellerApi.update(editingSeller._id,sellerData);
    else await sellerApi.create(sellerData);
    toastRef.current(editingSeller?'Seller updated.':'Seller added.','success');
    setShowAddModal(false);setEditingSeller(null);
    await refreshWorkspace({ silent: true, options: true });
  },[canManage,isGlobalUser,editingSeller,refreshWorkspace]);

  const handleEditSeller = useCallback((seller) => {
    setEditingSeller(seller);
    setShowAddModal(true);
  }, []);

  // ── Import sellers (batch add to local state) ─────────────────────────
  const handleImportSellers = useCallback(async (sellersData) => {
    try {
      const response = await sellerApi.import(sellersData);
      if (response.success) {
        toastRef.current(`${sellersData.length} storefronts onboarded.`, 'success');
        // Silent refresh to get server-assigned IDs
        void refreshWorkspace({ silent: true, options: true });
        setShowImportModal(false);
        return true;
      }
    } catch (error) {
      console.error('Failed to import sellers:', error);
      toastRef.current(error.message || 'Check CSV format and try again.', 'error');
    }
    return false;
  }, [refreshWorkspace]);

  // ── ASIN management ────────────────────────────────────────────────────
  const handleViewAsins = useCallback(async (seller, pageNum = 1) => {
    if (accessPending.current || !mounted.current) return;
    asinRequest.current?.abort();
    const controller = new AbortController();
    asinRequest.current = controller;
    const id = seller._id || seller.id;
    selectedSellerRef.current = seller;
    setSelectedSeller(seller);
    setShowAsinModal(true);
    setLoadingAsins(true);
    if (pageNum === 1) setSellerAsins([]);
    try {
      const result = await asinApi.getBySeller(id, { page: pageNum, limit: 50 }, { signal: controller.signal });
      if (controller.signal.aborted || asinRequest.current !== controller || (selectedSellerRef.current?._id || selectedSellerRef.current?.id) !== id) return;
      if (!Array.isArray(result.asins) || !result.pagination) throw new Error('Invalid seller catalog response.');
      if (pageNum === 1) setSellerAsins(result.asins);
      else setSellerAsins(prev => [...prev, ...result.asins]);
      setAsinPagination(result.pagination);
    } catch (err) {
      if (controller.signal.aborted || asinRequest.current !== controller) return;
      toastRef.current(err.message || 'Could not load this seller catalog. Use Refresh to retry.', 'error');
    } finally {
      if (asinRequest.current === controller && !controller.signal.aborted) setLoadingAsins(false);
    }
  }, []);

  const handleLoadMoreAsins = useCallback(() => {
    if (asinPagination.page < asinPagination.totalPages && !loadingAsins && selectedSeller) {
      void handleViewAsins(selectedSeller, asinPagination.page + 1);
    }
  }, [asinPagination, loadingAsins, selectedSeller, handleViewAsins]);

  // Requery the complete population after catalog changes so count-based
  // ordering, the table and aggregate panels all reflect the same filters.
  const refreshAsinList = useCallback(async sellerId => {
    const selected = selectedSellerRef.current;
    await Promise.all([
      selected && (selected._id || selected.id) === sellerId ? handleViewAsins(selected, 1) : Promise.resolve(),
      refreshWorkspace({ silent: true }),
    ]);
  }, [handleViewAsins, refreshWorkspace]);

  const handleAddAsin = useCallback(async (asinData) => {
    if (!selectedSeller) return;
    try {
      await asinApi.create({ ...asinData, seller: selectedSeller._id, status: 'Active' });
      toastRef.current(`Added ${asinData.asinCode}.`, 'success');
      await refreshAsinList(selectedSeller._id);
    } catch (error) {
      console.error('Failed to add ASIN:', error);
      toastRef.current(error.message || 'Failed to add ASIN', 'error');
    }
  }, [selectedSeller, refreshAsinList]);

  const handleDeleteAsin = useCallback(async (asinId) => {
    if (!selectedSeller) return;
    try {
      await asinApi.delete(asinId);
      await refreshAsinList(selectedSeller._id);
    } catch (error) {
      console.error('Failed to delete ASIN:', error);
      toastRef.current('Failed to delete ASIN: ' + error.message, 'error');
    }
  }, [selectedSeller, refreshAsinList]);

  const handleToggleAsinStatus = useCallback(async (asinId, currentStatus) => {
    if (!selectedSeller) return;
    try {
      await asinApi.update(asinId, { status: currentStatus === 'Active' ? 'Paused' : 'Active' });
      await refreshAsinList(selectedSeller._id);
    } catch (error) {
      console.error('Failed to toggle ASIN status:', error);
      toastRef.current('Failed to toggle ASIN status: ' + error.message, 'error');
    }
  }, [selectedSeller, refreshAsinList]);

  const handleUpdateAsin = useCallback(async (asinId, data) => {
    if (!selectedSeller) return;
    try {
      await asinApi.update(asinId, data);
      await refreshAsinList(selectedSeller._id);
    } catch (error) {
      console.error('Failed to update ASIN:', error);
      toastRef.current('Failed to update ASIN: ' + error.message, 'error');
    }
  }, [selectedSeller, refreshAsinList]);

  const handleSyncAsin = useCallback(async (asinId) => {
    try {
      await marketSyncApi.syncAsin(asinId);
      toastRef.current('ASIN sync triggered!', 'success');
    } catch (error) {
      console.error('Failed to sync ASIN:', error);
      if (error?.response?.status === 429) {
        console.error(`[429] Rate limit exceeded — retry after ${error.response.headers?.['retry-after'] || 60}s`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error — sync service may be down');
      }
      toastRef.current(error.message, 'error');
    }
  }, []);

  // ── Row-level sync (no global loading flash) ──────────────────────────
  const handleSyncSeller = useCallback(async (sellerId) => {
    setSyncingIds(prev => new Set(prev).add(sellerId));
    try {
      const res = await marketSyncApi.syncSellerAsins(sellerId, false);
      if (res.success) toastRef.current(res.message || 'Sync triggered!', 'success');
      else toastRef.current(res.error || res.hint || 'Sync failed', 'error');
    } catch (error) {
      console.error('Failed to sync seller:', error);
      if (error?.response?.status === 429) {
        console.error(`[429] Rate limit exceeded — retry after ${error.response.headers?.['retry-after'] || 60}s`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error — sync worker may be overloaded');
      }
      const msg = error.message || 'Sync failed';
      const hint = msg.includes('No sync method') ? 'Use Bulk Import for catalog data or configure Live Sync' : '';
      toastRef.current(hint ? `${msg}\n${hint}` : msg, 'error');
    } finally {
      setSyncingIds(prev => { const n = new Set(prev); n.delete(sellerId); return n; });
    }
  }, []);

  // ── Live Sync (PA-API) trigger ─────────────────────────────────────────
  const handleLiveSync = useCallback(async (sellerId) => {
    setLiveSyncingIds(prev => new Set(prev).add(sellerId));
    setLiveSyncStatuses(prev => ({ ...prev, [sellerId]: { status: 'STARTING' } }));
    try {
      const res = await marketSyncApi.triggerLiveSync(sellerId);
      if (res.success) {
        if (res.status === 'IN_PROGRESS') {
          toastRef.current('Live sync already running. Showing progress...', 'info');
        } else {
          toastRef.current('Live sync started. Updates will appear within minutes.', 'success');
        }
        setLiveSyncStatuses(prev => ({ ...prev, [sellerId]: { status: 'RUNNING', progress: res.progress || null } }));
      } else {
        toastRef.current(res.error || 'Failed to start live sync', 'error');
        setLiveSyncingIds(prev => { const n = new Set(prev); n.delete(sellerId); return n; });
        setLiveSyncStatuses(prev => ({ ...prev, [sellerId]: { status: 'ERROR', error: res.error } }));
      }
    } catch (error) {
      console.error('Failed to start live sync:', error);
      if (error?.response?.status === 429) {
        console.error(`[429] Rate limit exceeded — too many live sync requests`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error — PA-API service may be down');
      }
      toastRef.current(error.message, 'error');
      setLiveSyncingIds(prev => { const n = new Set(prev); n.delete(sellerId); return n; });
      setLiveSyncStatuses(prev => ({ ...prev, [sellerId]: { status: 'ERROR', error: error.message } }));
    }
  }, []);

  // ── Live Sync status polling (stable interval using refs) ──────────────
  const liveSyncingIdsRef = useRef(liveSyncingIds);
  liveSyncingIdsRef.current = liveSyncingIds;

  useEffect(() => {
    const interval = setInterval(async () => {
      const currentIds = liveSyncingIdsRef.current;
      if (currentIds.size === 0) return;

      for (const sellerId of currentIds) {
        try {
          const status = await marketSyncApi.getSellerSyncStatus(sellerId);
          const syncStatus = status.liveSync?.status;

          if (syncStatus === 'RUNNING') {
            setLiveSyncStatuses(prev => ({
              ...prev,
              [sellerId]: {
                status: 'RUNNING',
                progress: status.liveSync.progress
              }
            }));
          } else if (syncStatus === 'FAILED') {
            // Sync failed
            setLiveSyncingIds(prev => { const n = new Set(prev); n.delete(sellerId); return n; });
            setLiveSyncStatuses(prev => ({
              ...prev,
              [sellerId]: {
                status: 'ERROR',
                error: status.liveSync.error || 'Sync failed',
                lastRun: status.liveSync.lastRun
              }
            }));
            toastRef.current(`Live sync failed: ${status.liveSync.error || 'Unknown error'}`, 'error');
          } else {
            // Sync finished (IDLE or COMPLETED)
            setLiveSyncingIds(prev => { const n = new Set(prev); n.delete(sellerId); return n; });
            setLiveSyncStatuses(prev => ({
              ...prev,
              [sellerId]: {
                status: 'COMPLETE',
                lastResult: status.liveSync.lastResult,
                lastRun: status.liveSync.lastRun
              }
            }));
            if (status.liveSync.lastResult) {
              const r = status.liveSync.lastResult;
              toastRef.current(`Live sync complete: ${r.success}/${r.totalAsins} ASINs updated in ${(r.duration / 1000).toFixed(1)}s`, 'success');
            } else {
              toastRef.current('Live sync complete.', 'success');
            }
            // Refresh seller list to show updated metrics
            scheduleWorkspaceRefresh();
          }
        } catch (e) {
          console.error('Live sync poll error:', e);
        }
      }
    }, 8000); // Poll every 8 seconds
    return () => clearInterval(interval);
  }, [scheduleWorkspaceRefresh]); // Reads current seller IDs from the ref

  const handleCatalogSync = useCallback((seller) => {
    const isAjio = seller.marketplace?.toLowerCase() === 'ajio';
    setBulkImportConfig({ sellerId: seller._id, tab: isAjio ? 'ajio_catalog' : 'catalog' });
    setShowBulkImportModal(true);
  }, []);

  // ── Bulk sync ──────────────────────────────────────────────────────────
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const handleBulkSync = useCallback(async () => {
    if (!selectedSellerIds.length) return;
    setBulkSyncing(true);
    let ok = 0, fail = 0;
    try {
      await Promise.all(selectedSellerIds.map(async (id) => {
        try { await marketSyncApi.syncSellerAsins(id, false); ok++; }
        catch (e) { console.error(`Sync failed for seller ${id}:`, e); fail++; }
      }));
      toastRef.current(`Synced ${ok}${fail ? `, ${fail} failed` : ''}`, fail ? 'warning' : 'success');
      setSelectedSellerIds([]);
    } catch (err) {
      console.error('Bulk sync failed:', err);
      toastRef.current(err.message, 'error');
    } finally {
      setBulkSyncing(false);
    }
  }, [selectedSellerIds]);

  // ── Global Live Sync All ──────────────────────────────────────────────
  const [globalSyncing, setGlobalSyncing] = useState(false);
  const [globalAborting, setGlobalAborting] = useState(false);
  const [globalSyncProgress, setGlobalSyncProgress] = useState(null);
  const globalSyncPollRef = useRef(null);

  // ── Restart All Octoparse Tasks ─────────────────────────────────────────
  const handleRestartOctoparse = useCallback(async () => {
    if (!window.confirm('This will STOP all running Octoparse tasks, clear all locks, and restart fresh scraping for every active seller. Continue?')) return;
    try {
      setGlobalSyncing(true);
      toastRef.current('Restarting all Octoparse tasks...', 'info');
      const res = await marketSyncApi.restartAllOctoparse();
      if (res.success) {
        toastRef.current(res.message, 'success');
        void refreshWorkspace({ silent: true });
      } else {
        toastRef.current(res.error || 'Restart failed', 'error');
      }
    } catch (error) {
      console.error('Failed to restart Octoparse:', error);
      if (error?.response?.status === 429) {
        console.error(`[429] Rate limit exceeded — too many restart requests`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error — Octoparse service unreachable');
      }
      toastRef.current(error.message || 'Restart failed', 'error');
    } finally {
      setGlobalSyncing(false);
    }
  }, [refreshWorkspace]);

  // Poll the global-sync status every 10s until the run finishes. Extracted so
  // both "start" and "re-attach after reload" share one implementation.
  const attachGlobalSyncPoll = useCallback(() => {
    if (globalSyncPollRef.current) clearInterval(globalSyncPollRef.current);
    globalSyncActiveRef.current = true;
    setGlobalSyncing(true);
    globalSyncPollRef.current = setInterval(async () => {
      try {
        const status = await marketSyncApi.getLiveSyncAllStatus();
        const gp = status.globalProgress || {};
        setGlobalSyncProgress({
          status: status.isRunning ? 'RUNNING' : 'COMPLETE',
          activeSyncs: status.activeSyncs || 0,
          syncs: status.syncs || [],
          abortRequested: !!status.abortRequested,
          progressText: gp.totalSellers
            ? `${gp.processedSellers || 0}/${gp.totalSellers} sellers${gp.currentSeller?.name ? ` — ${gp.currentSeller.name}` : ''}`
            : null,
        });
        if (!status.isRunning && status.activeSyncs === 0) {
          clearInterval(globalSyncPollRef.current);
          globalSyncPollRef.current = null;
          globalSyncActiveRef.current = false;
          setGlobalSyncing(false);
          toastRef.current('Global live sync completed!', 'success');
          scheduleWorkspaceRefresh();
        }
      } catch (e) {
        console.error('Global sync poll error:', e);
      }
    }, 10000);
  }, [scheduleWorkspaceRefresh]);

  const handleGlobalLiveSync = useCallback(async () => {
    setGlobalSyncing(true);
    setGlobalSyncProgress({ status: 'STARTING', sellers: 0, asins: 0 });
    try {
      const res = await marketSyncApi.triggerLiveSyncAll();
      if (res.success) {
        toastRef.current('Global live sync started for all brands', 'success');
        attachGlobalSyncPoll();
      } else {
        toastRef.current(res.error || 'Failed to start global sync', 'error');
        setGlobalSyncing(false);
      }
    } catch (error) {
      console.error('Failed to start global live sync:', error);
      // 409 = another run (possibly another instance) owns the sync: not an
      // error the user can act on — tell them it is already running and attach
      // to the status poll instead of pretending the start failed.
      if (error?.status === 409 || /already in progress/i.test(error?.message || '')) {
        toastRef.current('A global live sync is already running. Showing progress...', 'info');
        attachGlobalSyncPoll();
      } else {
        toastRef.current(error.message, 'error');
        setGlobalSyncing(false);
      }
    }
  }, [attachGlobalSyncPoll]); // uses refs + setState only

  const handleAbortGlobalLiveSync = useCallback(async () => {
    const confirmed = await new Promise(resolve => {
      Modal.confirm({
        title: 'Stop global live sync?',
        content: 'The sync stops after the current seller finishes. Already-synced sellers keep their data.',
        okText: 'Stop sync',
        okButtonProps: { danger: true },
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!confirmed) return;

    try {
      setGlobalAborting(true);
      await marketSyncApi.abortLiveSyncAll('Cancelled by user');
      toastRef.current('Stop requested — finishing the current seller…', 'info');
    } catch (err) {
      console.error('Abort global live sync failed:', err);
      toastRef.current(err.message || 'Failed to stop the sync', 'error');
    } finally {
      setGlobalAborting(false);
    }
  }, []);

  // Cleanup poll on unmount
  useEffect(() => {
    return () => {
      if (globalSyncPollRef.current) clearInterval(globalSyncPollRef.current);
    };
  }, []);

  // Re-attach to an in-flight global sync after a page load/reload: the run
  // lives on the server for many minutes, and without this the UI would show
  // "idle" and the user could fire a second, conflicting start.
  useEffect(() => {
    if(!canGlobalSync)return;
    let cancelled = false;
    (async () => {
      try {
        const status = await marketSyncApi.getLiveSyncAllStatus();
        if (cancelled) return;
        if (status?.isRunning) {
          const gp = status.globalProgress || {};
          setGlobalSyncProgress({
            status: 'RUNNING',
            activeSyncs: status.activeSyncs || 0,
            syncs: status.syncs || [],
            abortRequested: !!status.abortRequested,
            progressText: gp.totalSellers
              ? `${gp.processedSellers || 0}/${gp.totalSellers} sellers${gp.currentSeller?.name ? ` — ${gp.currentSeller.name}` : ''}`
              : null,
          });
          attachGlobalSyncPoll();
        }
      } catch { /* Nothing running or no permission. */ }
    })();
    return () => { cancelled = true; };
  }, [attachGlobalSyncPoll,canGlobalSync]);

  const handleIngestAll = useCallback(async () => {
    setLoading(true);
    try {
      await marketSyncApi.ingestAllResults();
      toastRef.current('Global ingestion started.', 'info');
    } catch (error) {
      console.error('Failed to start ingestion:', error);
      toastRef.current(error.message, 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Badges ─────────────────────────────────────────────────────────────
  const getMarketplaceBadge = useCallback((marketplace) => {
    const m = marketplace?.toLowerCase();
    const configs = {
      'amazon.in': { label: 'AMZ', color: '#FF6200', bg: '#FFFFFF' },
      'ajio': { label: 'AJIO', color: '#2C2C2C', bg: '#FAF5E8' },
      'myntra': { label: 'MYNTRA', color: '#FF356E', bg: '#FFFFFF' },
    };
    const cfg = configs[m] || { label: (m || '??').toUpperCase().slice(0, 4), color: 'var(--text-secondary, #64748b)', bg: 'var(--bg-secondary, #f8fafc)' };
    return (
      <span style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        fontSize: 'var(--font-size-xs)', fontWeight: 700, letterSpacing: '0.05em',
        width: 'auto', height: 18, borderRadius: "var(--radius-sm)",
        background: cfg.bg, color: cfg.color,
        border: `1px solid ${cfg.color}30`,
        padding: '0 8px',
      }}>
        {cfg.label}
      </span>
    );
  }, []);

  const getStatusBadge = useCallback((status) => (
    <Tag color={status === 'Active' ? 'green' : 'default'} style={{
      fontWeight: 600, textTransform: 'uppercase', fontSize: 'var(--font-size-xs)', borderRadius: 'var(--radius-md, 8px)', padding: '0 8px', lineHeight: '18px'
    }}>
      {status === 'Inactive' ? 'PAUSED' : status?.toUpperCase() || 'UNKNOWN'}
    </Tag>
  ), []);

  // ── Row actions ────────────────────────────────────────────────────────
  const renderActions = useCallback((seller) => {
    const isActive = seller.status === 'Active';
    const isSyncing = syncingIds.has(seller._id);


    return (
      <Space size={4}>
        {isGlobalUser && canManage && (
          <Tooltip title="Edit Details">
            <Button type="text" size="small" icon={<Edit3 size={14} />}
              onClick={() => handleEditSeller(seller)} style={{ color: 'var(--text-muted, #94a3b8)' }} />
          </Tooltip>
        )}
        <Tooltip title="Manage Catalog">
          <Button type="text" size="small" icon={<Package size={14} />}
            onClick={() => handleViewAsins(seller)} style={{ color: 'var(--text-muted, #94a3b8)' }} />
        </Tooltip>
        {canSync&&isActive&&<><Tooltip title="Catalog Sync">
          <Button type="text" size="small" icon={<FileUp size={14} />}
            onClick={() => handleCatalogSync(seller)} style={{ color: 'var(--text-muted, #94a3b8)' }} />
        </Tooltip>
        <Tooltip title="Sync Store">
          <Button type="text" size="small"
            icon={isSyncing ? <span className="icon-[svg-spinners--eclipse]" style={{ fontSize: 14 }} aria-hidden="true" /> : <RefreshCw size={14} />}
            loading={isSyncing}
            onClick={() => handleSyncSeller(seller._id)}
            style={{ color: 'var(--text-muted, #94a3b8)' }} />
        </Tooltip>
        {seller.marketplace?.toLowerCase() === 'amazon.in' && (() => {
          const lsStatus = liveSyncStatuses[seller._id];
          const isLiveSyncing = liveSyncingIds.has(seller._id);
          const progressText = isLiveSyncing && lsStatus?.progress
            ? `${lsStatus.progress.processed}/${lsStatus.progress.total}`
            : null;
          return (
            <Tooltip title={isLiveSyncing ? `Live Sync Running${progressText ? ` (${progressText})` : '...'}` : 'Live Sync'}>
              <Button
                size="small"
                icon={<Zap size={13} />}
                loading={isLiveSyncing}
                onClick={() => handleLiveSync(seller._id)}
                disabled={isLiveSyncing}
                style={{
                  borderRadius: 'var(--radius-md, 8px)',
                  fontWeight: 600,
                  fontSize: 'var(--font-size-xs)',
                  background: isLiveSyncing ? '#90CAF9' : 'var(--text-brand, #1976D2)',
                  borderColor: isLiveSyncing ? '#90CAF9' : 'var(--text-brand, #1976D2)',
                  color: isLiveSyncing ? 'var(--text-brand-dark, #1565C0)' : '#fff',
                  height: 26,
                  padding: '0 8px',
                }}
              >
                {isLiveSyncing ? (progressText || 'Syncing') : 'Live'}
              </Button>
            </Tooltip>
          );
        })()}
        </>}
        {isGlobalUser && canManage && (
          <Tooltip title={seller.isPriority ? 'Remove High Priority' : 'Set as High Priority'}>
            <Button
              type="text" size="small"
              icon={<Star size={14} fill={seller.isPriority ? "var(--text-warning, #ED6C02)" : "none"} stroke={seller.isPriority ? "var(--text-warning, #ED6C02)" : "var(--text-secondary, #64748b)"} />}
              onClick={() => handleTogglePriority(seller._id)}
              loading={seller._savingPriority}
            />
          </Tooltip>
        )}
        {canManage&&<Tooltip title={isActive ? 'Pause Store' : 'Resume Store'}>
          <Button
            type={isActive ? 'text' : 'primary'} size="small"
            icon={isActive ? <Pause size={14} /> : <Play size={14} />}
            onClick={() => handleToggleStatus(seller._id)}
            loading={seller._saving}
            style={{
              borderRadius: 'var(--radius-md, 8px)',
              ...(isActive
                ? { color: 'var(--text-secondary, #64748b)' }
                : { background: 'var(--text-success, #2E7D32)', borderColor: 'var(--text-success, #2E7D32)', color: '#fff' })
            }}
          />
        </Tooltip>}

      </Space>
    );
  }, [
    isGlobalUser, syncingIds, liveSyncingIds, liveSyncStatuses,
    handleEditSeller, handleViewAsins, handleCatalogSync,
    handleSyncSeller, handleLiveSync, handleToggleStatus, handleTogglePriority, canManage,canSync
  ]);

  // ── Table columns ──────────────────────────────────────────────────────
  const staticColumns = useMemo(() => [
    {
      title: 'STORE DETAILS', dataIndex: 'name', key: 'name', width: 320,
      sorter: true,
      sortOrder: sortBy === 'name' ? (sortOrder === 'asc' ? 'ascend' : 'descend') : null,
      render: (_, seller) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <div style={{
            width: 32, height: 32, borderRadius: "var(--radius-md)", flexShrink: 0,
            background: getMarketplaceColor(seller.marketplace).solid,
            color: '#fff', display: 'flex', alignItems: 'center',
            justifyContent: 'center', fontWeight: 700, fontSize: 'var(--font-size-xs)'
          }}>
            {seller.name?.slice(0, 3).toUpperCase() || 'SEL'}
          </div>
          <div style={{ lineHeight: 1.2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <Text strong style={{ fontSize: 'var(--font-size-sm)', color: 'var(--text-primary, #0f172a)' }}>{seller.name}</Text>
              {seller.isPriority && <Star size={12} fill="var(--text-warning, #ED6C02)" stroke="var(--text-warning, #ED6C02)" style={{ marginTop: '-2px' }} />}
            </div>
            {seller.email && canViewEmail && (
              <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)', display: 'block', marginTop: 1, lineHeight: 1.3 }}>
                {seller.email}
              </Text>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
              {getMarketplaceBadge(seller.marketplace)}
              {seller.sellerId && (
                <Text style={{ fontSize: 'var(--font-size-xs)', fontFamily: 'monospace', background: 'var(--bg-secondary, #f8fafc)', padding: '1px 4px', borderRadius: "var(--radius-sm)", color: 'var(--text-muted, #94a3b8)' }}>
                  {seller.sellerId}
                </Text>
              )}
            </div>
          </div>
        </div>
      )
    },
    {
      title: 'ACCOUNT MANAGER', dataIndex: 'managers', key: 'managers', width: 220,
      render: (managers) => {
        if (!managers?.length) return <Text type="secondary" italic style={{ fontSize: 'var(--font-size-xs)' }}>Unassigned</Text>;
        return (
          <Space wrap size={2}>
            {managers.map((m) => (
              <span key={m._id} style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                background: 'var(--bg-secondary, #f8fafc)', padding: '2px 6px', borderRadius: "var(--radius-lg)", border: '1px solid var(--border-light, #d9e6e9)'
              }}>
                <Avatar size={18} style={{ backgroundColor: '#D1D5DB', color: 'var(--text-primary, #0f172a)', fontSize: 'var(--font-size-xs)', fontWeight: 600 }}>
                  {m.firstName?.charAt(0)}{m.lastName?.charAt(0)}
                </Avatar>
                <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-primary, #0f172a)' }}>{m.firstName} {m.lastName}</Text>
              </span>
            ))}
          </Space>
        );
      }
    },
    {
      title: 'INVENTORY', dataIndex: 'totalAsins', key: 'totalAsins', width: 140,
      sorter: true,
      sortOrder: sortBy === 'totalAsins' ? (sortOrder === 'asc' ? 'ascend' : 'descend') : null,
      render: (total, seller) => (
        <Button type="link" onClick={() => handleViewAsins(seller)}
          style={{ padding: 0, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-primary, #0f172a)', height: 'auto' }}>
          <div style={{ width: 28, height: 28, borderRadius: 'var(--radius-md, 8px)', backgroundColor: 'var(--bg-secondary, #f8fafc)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Package size={14} color="var(--text-muted, #94a3b8)" />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: 1.2 }}>
            <Text strong style={{ fontSize: 'var(--font-size-xs)' }}>{total || 0} ASINs</Text>
            <Text style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)' }}>
              Click to manage
            </Text>
          </div>
        </Button>
      )
    },
    {
      title: 'LAST ACTIVITY', dataIndex: 'lastScraped', key: 'lastScraped', width: 150,
      sorter: true,
      sortOrder: sortBy === 'lastScraped' ? (sortOrder === 'asc' ? 'ascend' : 'descend') : null,
      render: (lastScraped) => (
        <div style={{ lineHeight: 1.2 }}>
          <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 600, color: 'var(--text-primary, #0f172a)', display: 'flex', alignItems: 'center', gap: 4 }}>
            <Clock size={11} style={{ color: 'var(--text-muted, #94a3b8)' }} />
            {formatTimeAgo(lastScraped)}
          </div>
          {lastScraped && (
            <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--text-muted, #94a3b8)', paddingLeft: 15 }}>
              {new Date(lastScraped).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}
            </div>
          )}
        </div>
      )
    },
    {
      title: 'STATUS', dataIndex: 'status', key: 'status', align: 'center', width: 100,
      sorter: true,
      sortOrder: sortBy === 'status' ? (sortOrder === 'asc' ? 'ascend' : 'descend') : null,
      render: (status) => getStatusBadge(status)
    },
  ], [getMarketplaceBadge, getStatusBadge, handleViewAsins, canViewEmail, sortBy, sortOrder]);

  const actionColumn = useMemo(() => ({
    title: 'ACTIONS', key: 'actions', fixed: 'right', width: 180, align: 'right',
    render: (_, seller) => renderActions(seller)
  }), [renderActions]);

  const columns = useMemo(() => [...staticColumns, actionColumn], [staticColumns, actionColumn]);

  const rowSelection = useMemo(() => ({
    selectedRowKeys: selectedSellerIds,
    onChange: (keys) => setSelectedSellerIds(keys),
    getCheckboxProps: (record) => ({ name: record.name,disabled:record.status!=='Active' }),
  }), [selectedSellerIds]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: '100%' }}>
      {listLoading && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999 }}>
          <LoadingIndicator type="line-simple" size="md" />
        </div>
      )}

      {/* ── Row 1: Page Header ───────────────────────────────────── */}
      <SellerPageHeader
        totalItems={totalItems}
        onOpenAddStore={() => setShowAddModal(true)}
        onOpenCsvImport={() => setShowImportModal(true)}
        globalSyncing={globalSyncing}
        handleGlobalLiveSync={handleGlobalLiveSync}
        onRestartOctoparse={handleRestartOctoparse}
        isBrandManager={isBrandManager}
        canManage={canManage&&isGlobalUser} canGlobalSync={canGlobalSync}
      />

      {/* ── Row 2: Stats Strip ────────────────────────────────────── */}
      <SellerStatsStrip
        dbStats={dbStats}
        statsLoading={statsLoading || (!statsError && !dbStats)}
        onStatClick={(type, value) => {
          if (type === 'status') {
            setActiveTab(value);
            setStatusFilter('all');
          }
        }}
      />

      {/* ── Row 3: Toolbar ────────────────────────────────────────── */}
      <SellerToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        marketplaceFilter={marketplaceFilter}
        onMarketplaceChange={setMarketplaceFilter}
        managerFilter={managerFilter}
        onManagerChange={setManagerFilter}
        statusFilter={statusFilter}
        onStatusChange={setStatusFilter}
        canAccessAmazon={canAccessAmazon}
        canAccessAjio={canAccessAjio}
        canAccessMyntra={canAccessMyntra}
        managersList={managersList}
        onRefresh={() => accessBlocked ? accessRetry.current?.() : refreshWorkspace({ options: true })}
        loading={listLoading}
        isBrandManager={isBrandManager}
        canCatalogImport={permitted('asinmanager_import')}
        isGlobalUser={canGlobalSync}
        poolStats={poolStats}
        onOpenPool={() => setShowPoolModal(true)}
        onOpenBulkImport={() => { setBulkImportConfig({ sellerId: '', tab: 'catalog' }); setShowBulkImportModal(true); }}
        onIngestAll={handleIngestAll}
        sellersLength={sellers.length}
        totalItems={totalItems}
        onReset={() => { setActiveTab('all'); setMarketplaceFilter('all'); setManagerFilter('all'); setStatusFilter('all'); setSearchQuery(''); }}
        hasActiveFilters={activeTab !== 'all' || statusFilter !== 'all' || marketplaceFilter !== 'all' || managerFilter !== 'all' || searchQuery}
      />

      {optionsError && <div role="alert" style={{ padding: '8px 24px' }}>
        Manager filters could not be loaded.
        <Button type="link" onClick={() => accessBlocked ? accessRetry.current?.() : refreshOptions()}>Retry manager filters</Button>
      </div>}

      {/* ── Seller Landscape Analytics─────────────────────────────── */}
      <div style={{ padding: '12px 24px 16px', background: '#fff' }}>
        <SellerLandscape
          data={dbStats}
          loading={statsLoading || (!statsError && !dbStats)}
          error={statsError}
          onRetry={() => accessBlocked ? accessRetry.current?.() : refreshStats()}
        />
      </div>

      {/* ── Global Live Sync Progress ──────────────────────────────── */}
      {canGlobalSync&&globalSyncing && globalSyncProgress && (
        <div style={{
          padding: '10px 24px',
          background: '#FFEBEE',
          borderBottom: '1px solid #EF9A9A',
          display: 'flex', alignItems: 'center', gap: 12
        }}>
          <span className="icon-[svg-spinners--eclipse]" style={{ fontSize: 14, color: 'var(--text-danger, #D32F2F)' }} aria-hidden="true" />
          <Text style={{ color: 'var(--text-danger, #D32F2F)', fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
            Global Live Sync Running
          </Text>
          {globalSyncProgress.activeSyncs > 0 && (
            <Tag color="red">{globalSyncProgress.activeSyncs} sellers syncing</Tag>
          )}
          {globalSyncProgress.progressText && (
            <Text style={{ color: 'var(--text-secondary, #64748b)', fontSize: 'var(--font-size-xs)' }}>
              {globalSyncProgress.progressText}
            </Text>
          )}
          <div style={{ flex: 1 }} />
          <Text style={{ color: 'var(--text-muted, #94a3b8)', fontSize: 'var(--font-size-xs)' }}>
            Updates appear within minutes. You can continue using the app.
          </Text>
          <Button
            size="small"
            danger
            icon={<Square size={12} />}
            loading={globalAborting}
            disabled={globalAborting}
            onClick={handleAbortGlobalLiveSync}
            style={{ borderRadius: 'var(--radius-md, 8px)', fontWeight: 600 }}
          >
            Stop Sync
          </Button>
        </div>
      )}

      {/* ── Bulk action bar ───────────────────────────────────────── */}
      {canSync&&selectedSellerIds.length > 0 && (
        <div className={styles.slideDown} style={{
          padding: '8px 24px', background: 'var(--text-primary, #0f172a)', color: '#fff',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <Text strong style={{ color: '#fff', fontSize: 'var(--font-size-xs)' }}>
            <Badge count={selectedSellerIds.length} style={{ backgroundColor: 'var(--text-danger, #D32F2F)', border: 'none', fontWeight: 700 }} /> Storefronts Selected
          </Text>
          <Space size={8}>
            <Popconfirm
              title={`Sync ${selectedSellerIds.length} seller(s)?`}
              description="This triggers scraping for all ASINs under these sellers."
              onConfirm={handleBulkSync}
              okText="Sync" cancelText="Cancel"
            >
              <Button size="small" type="primary" icon={<RefreshCw size={12} />}
                loading={bulkSyncing}
                style={{ borderRadius: 'var(--radius-md, 8px)', fontWeight: 600, background: 'var(--text-danger, #D32F2F)', borderColor: 'var(--text-danger, #D32F2F)' }}>
                Sync Selected
              </Button>
            </Popconfirm>
            <Button size="small" type="text" onClick={() => setSelectedSellerIds([])}
              style={{ color: 'var(--text-muted, #94a3b8)', fontSize: 'var(--font-size-xs)' }}>
              Clear
            </Button>
          </Space>
        </div>
      )}

      {/* ── Table ─────────────────────────────────────────────────── */}
      <div style={{ padding: '20px 24px', flex: 1, background: 'var(--bg-secondary, #f8fafc)' }}>
        <Card styles={{ body: { padding: 0 } }}
          style={{ borderRadius: "var(--radius-lg)", border: '1px solid var(--border-light, #d9e6e9)', overflow: 'hidden', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
          {error && !loading && <LoadError message={error} onRetry={() => accessBlocked ? accessRetry.current?.() : refreshWorkspace()} />}
          <Table
            columns={columns}
            dataSource={sellers}
            rowKey="_id"
            loading={listLoading}
            onChange={(pagination, _filters, sorter, extra) => {
              if (extra.action === 'sort') {
                const selected = Array.isArray(sorter) ? sorter[0] : sorter;
                setSort({ sortBy: selected?.order ? selected.columnKey : 'name', sortOrder: selected?.order === 'descend' ? 'desc' : 'asc' });
              } else if (extra.action === 'paginate') {
                if (pagination.pageSize !== limit) setLimit(pagination.pageSize);
                else setPage(pagination.current);
              }
            }}
            rowSelection={canSync?rowSelection:undefined}
            size="middle"
            className={styles.premiumSellerTable}
            pagination={{
              current: page,
              pageSize: limit,
              total: totalItems,
              showSizeChanger: true,
              pageSizeOptions: ['25', '50', '100'],
              showTotal: (total, range) => (
                <Text type="secondary" style={{ fontSize: 'var(--font-size-xs)', paddingLeft: 16 }}>
                  Viewing {range[0]}-{range[1]} of {total} stores
                </Text>
              ),
            }}
            scroll={{ x: 1120 }}
            locale={{
              emptyText: error ? <Text type="secondary">Seller list is unavailable.</Text> : listLoading ? null : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={<span style={{ fontWeight: 600, color: 'var(--text-muted, #94a3b8)', fontSize: 'var(--font-size-sm)' }}>No storefront entries match your current query.</span>}
                />
              )
            }}
          />
        </Card>
      </div>

      <Suspense fallback={null}>
        {showAddModal && (
          <AddSellerModal
            onClose={() => { setShowAddModal(false); setEditingSeller(null); }}
            onSave={handleAddSeller}
            isAdmin={isAdmin}
            isGlobalUser={isGlobalUser}
            initialData={editingSeller}
          />
        )}
        {showImportModal && (
          <ImportSellerModal onClose={() => setShowImportModal(false)} onImport={handleImportSellers} />
        )}
        {showAsinModal && selectedSeller && (
          <SellerAsinsModal
            seller={selectedSeller}
            asins={sellerAsins}
            onClose={() => { asinRequest.current?.abort(); selectedSellerRef.current = null; setShowAsinModal(false); setSelectedSeller(null); setSellerAsins([]); }}
            onAddAsin={handleAddAsin}
            onDeleteAsin={handleDeleteAsin}
            onToggleStatus={handleToggleAsinStatus}
            onUpdateAsin={handleUpdateAsin}
            onSyncAsin={handleSyncAsin}
            isAdmin={isAdmin}
            isGlobalUser={isGlobalUser}
            onRefresh={() => handleViewAsins(selectedSeller, 1)}
            pagination={asinPagination}
            onLoadMore={handleLoadMoreAsins}
            loading={loadingAsins}
          />
        )}
        {showPoolModal && (
          <PoolManagementModal stats={poolStats} onClose={() => setShowPoolModal(false)} onRefresh={fetchPoolStats} />
        )}
        <BulkImportModal
          key={`${showBulkImportModal ? 'open' : 'closed'}-${bulkImportConfig.sellerId}-${bulkImportConfig.tab}`}
          isOpen={showBulkImportModal}
          onClose={() => setShowBulkImportModal(false)}
          onComplete={() => refreshWorkspace({ silent: true })}
          initialSellerId={bulkImportConfig.sellerId}
          initialTab={bulkImportConfig.tab}
        />
      </Suspense>
    </div>
  );
};

export default function SellersPage(){const {user}=useAuth();return <ScopedSellersPage key={dashboardPrincipal(user)}/>;}