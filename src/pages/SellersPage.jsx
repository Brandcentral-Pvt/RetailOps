import React, {
  useState, useEffect, useCallback,
  useRef, Suspense, lazy
} from 'react';
import { useDebounce } from '../hooks/useDebounce';
import { sellerApi, asinApi, marketSyncApi } from '../services/api';
import { Button, Space, Tag, Badge, Popconfirm, Modal } from 'antd';
import { RefreshCw, Square } from 'lucide-react';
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
import { dashboardPrincipal, isDashboardGlobal } from '../utils/dashboardScope.mjs';
import SellerTable from '../components/sellers/SellerTable';
import { sellerFilterParams, sellerListParams, sellerFilterKey, sellerListKey } from '../components/sellers/sellerReadState.mjs';

const AddSellerModal = lazy(() => import('../components/sellers/AddSellerModal'));
const SellerDetailsDrawer = lazy(() => import('../components/sellers/SellerDetailsDrawer'));
const SellerIntelligenceDrawer = lazy(() => import('../components/sellers/SellerIntelligenceDrawer'));
const SellerAsinsModal = lazy(() => import('../components/sellers/SellerAsinsModal'));
const PoolManagementModal = lazy(() => import('../components/sellers/PoolManagementModal'));
const BulkImportModal = lazy(() => import('../components/asins/BulkImportModal'));
const ImportSellerModal = lazy(() => import('../components/sellers/ImportSellerModal'));

const EMPTY_SELLERS = [];

const catalogReadKey = (id, query) => JSON.stringify([id, query.search.trim(), query.status, query.page, query.limit, query.revision]);

const ScopedSellersPage = () => {
  const { user: currentUser, refreshUser } = useAuth();
  const isGlobalUser = isDashboardGlobal(currentUser);
  const { addToast } = useToast();
  const { setPageMeta } = useHeader();
  const socket = useSocket();
  const [modalApi, modalHolder] = Modal.useModal();
  const confirmations = useRef(new Set());
  const openConfirmation = useCallback(options => {
    let instance;
    instance = modalApi.confirm({ ...options, afterClose: () => { confirmations.current.delete(instance); options.afterClose?.(); } });
    confirmations.current.add(instance);
    return instance;
  }, [modalApi]);

  const grants=currentUser?.permissions||[];
  const permitted=p=>grants.includes('*')||grants.includes(p);
  const canManage=permitted(PERMISSIONS.SELLER_MANAGE);
  const canSync=permitted(PERMISSIONS.SCRAPING_MANAGE);
  const canViewCatalog=permitted('asinmanager_view');
  const canManageCatalog=permitted('asinmanager_manage');
  const canImportCatalog=permitted('asinmanager_import');
  const hasMarketGrant=['marketplace_amazon','marketplace_ajio','marketplace_myntra'].some(p=>grants.includes(p));
  const canGlobalSync=isGlobalUser&&canSync&&(!hasMarketGrant||grants.includes('*'));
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
  const [detailSeller, setDetailSeller] = useState(null);
  const [intelligenceSeller, setIntelligenceSeller] = useState(null);
  const intelligenceOpener = useRef(null);
  const [detailRefreshKey, setDetailRefreshKey] = useState(0);
  const [showBulkImportModal, setShowBulkImportModal] = useState(false);
  const [showSellerImportModal, setShowSellerImportModal] = useState(false);
  const [showAsinModal, setShowAsinModal] = useState(false);
  const [showPoolModal, setShowPoolModal] = useState(false);
  const [selectedSeller, setSelectedSeller] = useState(null);
  const [editingSeller, setEditingSeller] = useState(null);
  const [sellerAsins, setSellerAsins] = useState([]);
  const [asinPagination, setAsinPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 0 });
  const [loadingAsins, setLoadingAsins] = useState(false);
  const [asinError, setAsinError] = useState(null);
  const [catalogQuery, setCatalogQuery] = useState({ page: 1, limit: 50, search: '', status: 'all' });
  const [catalogDataKey, setCatalogDataKey] = useState(null);
  const [selectedSellerIds, setSelectedSellerIds] = useState([]);
  const [bulkImportConfig, setBulkImportConfig] = useState({ sellerId: '', tab: 'catalog' });
  const [poolStats, setPoolStats] = useState({ total: 0, assigned: 0, available: 0 });
  const [syncingIds, setSyncingIds] = useState(new Set());
  const [liveSyncingIds, setLiveSyncingIds] = useState(new Set());
  const [liveSyncStatuses, setLiveSyncStatuses] = useState({});

  // Stable toast ref
  const toastRef = useRef(addToast);
  useEffect(() => { toastRef.current = addToast; }, [addToast]);

  // True while a GLOBAL live sync is in flight : suppresses the per-seller
  // completion toast so a 200-seller run doesn't raise 200 toasts.
  const globalSyncActiveRef = useRef(false);

  const debouncedSearch = useDebounce(searchQuery, 500);
  const filterState = { activeTab, marketplaceFilter, managerFilter, statusFilter: 'all', search: debouncedSearch };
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
      subtitle: error ? 'Seller list unavailable' : listLoading ? 'Loading storefronts' : `Manage ${totalItems} storefronts`,
      breadcrumbs: [{ label: 'Global' }, { label: 'Sellers' }],
    });
  }, [setPageMeta, totalItems, listLoading, error]);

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
  const openIntelligence = useCallback((seller, opener) => {
    if (accessPending.current) return;
    intelligenceOpener.current = opener || [...document.querySelectorAll('[data-seller-actions]')].find(node => node.dataset.sellerActions === (seller._id || seller.id)) || null;
    setDetailSeller(null);
    setIntelligenceSeller(seller);
  }, []);
  const closeIntelligence = useCallback(() => {
    setIntelligenceSeller(null);
    const opener = intelligenceOpener.current;
    intelligenceOpener.current = null;
    requestAnimationFrame(() => { if (mounted.current && !accessPending.current && opener?.isConnected) opener.focus({ preventScroll: true }); });
  }, []);
  const lastLoadedListKey = useRef(null);
  const lastLoadedCatalogKey = useRef(null);
  const debouncedCatalogSearch = useDebounce(catalogQuery.search, 350);
  const catalogRead = { ...catalogQuery, search: debouncedCatalogSearch, revision: detailRefreshKey };
  const catalogStateRef = useRef(catalogRead);
  catalogStateRef.current = catalogRead;
  const catalogKey = catalogReadKey(selectedSeller?._id, catalogRead);
  const catalogSearchPending = catalogQuery.search.trim() !== debouncedCatalogSearch.trim();
  const visibleAsins = !accessBlocked && !catalogSearchPending && catalogDataKey === catalogKey ? sellerAsins : [];
  const catalogLoading = loadingAsins || catalogSearchPending || (!asinError && catalogDataKey !== catalogKey);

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

  const refreshWorkspace = useCallback(async ({ silent = false, options = false } = {}) => {
    await Promise.all([loadSellers({ silent }), refreshStats(), ...(options ? [refreshOptions()] : [])]);
    if (mounted.current && !accessPending.current) setDetailRefreshKey(previous => previous + 1);
  }, [loadSellers, refreshStats, refreshOptions]);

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
    const dialogs = confirmations.current;
    return () => {
      mounted.current = false;
      dialogs.forEach(dialog => dialog.destroy()); dialogs.clear();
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
      confirmations.current.forEach(dialog => dialog.destroy()); confirmations.current.clear();
      setAccessBlocked(true);
      listRequest.current?.abort(); statsRequest.current?.abort(); optionsRequest.current?.abort(); asinRequest.current?.abort();
      clearTimeout(eventRefresh.current.timer);
      eventRefresh.current.timer = null;
      eventRefresh.current.again = false;
      lastLoadedListKey.current = null;
      setSellers([]); setTotalItems(0); setListDataKey(null); setStatsData(null); setStatsDataKey(null); setManagersList([]);
      setError(null); setStatsError(null); setOptionsError(null); setLoading(true); setStatsLoading(true);
      setShowAsinModal(false); setSelectedSeller(null); selectedSellerRef.current = null; setSellerAsins([]); setDetailSeller(null); setAsinError(null); setCatalogDataKey(null); lastLoadedCatalogKey.current = null;
      setShowAddModal(false); setEditingSeller(null); setShowBulkImportModal(false); setShowSellerImportModal(false); setShowPoolModal(false); setSelectedSellerIds([]);
      setIntelligenceSeller(null);
      intelligenceOpener.current = null;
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
    if (!seller || !canManage || accessPending.current) return;
    const active = seller.status === 'Active';
    openConfirmation({
      title: `${active ? 'Pause' : 'Resume'} ${seller.name}?`,
      content: active ? 'Pausing stops new synchronization and pauses eligible catalog records. Existing history is retained.' : 'Resuming restores only catalog records paused by this seller. Independently archived records stay archived.',
      okText: active ? 'Pause seller' : 'Resume seller', cancelText: 'Keep current status',
      okButtonProps: { danger: active },
      onOk: () => writeSeller(sellerId, { status: active ? 'Paused' : 'Active' }),
    });
  },[sellers,canManage,writeSeller,openConfirmation]);
  const handleTogglePriority=useCallback(sellerId=>{
    const seller=sellers.find(s=>s._id===sellerId);
    if(seller&&canManage&&isGlobalUser)return writeSeller(sellerId,{isPriority:!seller.isPriority});
  },[sellers,canManage,isGlobalUser,writeSeller]);

  // ── Add / Edit seller ─────────────────────────────────────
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

  // Keep catalog rows bounded to one server page. The query identity prevents
  // old seller/filter responses from appearing beneath a new selection.
  const loadCatalog = useCallback(async () => {
    const seller = selectedSellerRef.current;
    if (!seller || !canViewCatalog || accessPending.current || !mounted.current) return;
    const query = catalogStateRef.current;
    const id = seller._id;
    const key = catalogReadKey(id, query);
    asinRequest.current?.abort();
    const controller = new AbortController();
    asinRequest.current = controller;
    setLoadingAsins(true); setAsinError(null); setSellerAsins([]); setCatalogDataKey(null);
    try {
      const params = { page: query.page, limit: query.limit, ...(query.search.trim() ? { search: query.search.trim() } : {}), ...(query.status !== 'all' ? { status: query.status } : {}) };
      const result = await asinApi.getBySeller(id, params, { signal: controller.signal });
      if (controller.signal.aborted || asinRequest.current !== controller || selectedSellerRef.current?._id !== id || key !== catalogReadKey(id, catalogStateRef.current)) return;
      const pagination = result.pagination;
      if (!Array.isArray(result.asins) || !pagination || !Number.isSafeInteger(pagination.page) || pagination.page < 1 || !Number.isSafeInteger(pagination.limit) || pagination.limit < 1 || pagination.limit > 200 || !Number.isSafeInteger(pagination.total) || pagination.total < 0) throw new Error('Invalid seller catalog response.');
      const acceptedKey = catalogReadKey(id, { ...query, page: pagination.page, limit: pagination.limit });
      lastLoadedCatalogKey.current = acceptedKey;
      setCatalogDataKey(acceptedKey); setSellerAsins(result.asins); setAsinPagination(pagination);
      if (query.page !== pagination.page || query.limit !== pagination.limit) setCatalogQuery(previous => ({ ...previous, page: pagination.page, limit: pagination.limit }));
    } catch (err) {
      if (controller.signal.aborted || asinRequest.current !== controller || !mounted.current) return;
      setAsinError(err.message || 'This catalog could not be loaded.');
      setSellerAsins([]); setCatalogDataKey(null); lastLoadedCatalogKey.current = null;
    } finally {
      if (asinRequest.current === controller && !controller.signal.aborted && mounted.current) setLoadingAsins(false);
    }
  }, [canViewCatalog]);

  const handleViewAsins = useCallback(seller => {
    if (!canViewCatalog || accessPending.current) return;
    asinRequest.current?.abort(); lastLoadedCatalogKey.current = null;
    selectedSellerRef.current = seller; setSelectedSeller(seller); setDetailSeller(null); setIntelligenceSeller(null);
    setCatalogQuery({ page: 1, limit: 50, search: '', status: 'all' });
    setSellerAsins([]); setCatalogDataKey(null); setAsinError(null);
    setAsinPagination({ page: 1, limit: 50, total: 0, totalPages: 0 });
    setLoadingAsins(true); setShowAsinModal(true);
  }, [canViewCatalog]);

  useEffect(() => {
    if (showAsinModal && !catalogSearchPending && lastLoadedCatalogKey.current !== catalogKey) void loadCatalog();
    return () => asinRequest.current?.abort();
  }, [showAsinModal, catalogKey, catalogSearchPending, loadCatalog]);

  const refreshAsinList = useCallback(async () => {
    await refreshWorkspace({ silent: true });
  }, [refreshWorkspace]);

  const handleDeleteAsin = useCallback(async (asinId) => {
    if (!selectedSeller) return;
    try {
      await asinApi.delete(asinId);
      await refreshAsinList(selectedSeller._id);
    } catch (error) {
      console.error('Failed to delete ASIN:', error);
      throw error;
    }
  }, [selectedSeller, refreshAsinList]);

  const handleToggleAsinStatus = useCallback(async (asinId, currentStatus) => {
    if (!selectedSeller) return;
    try {
      await asinApi.update(asinId, { status: currentStatus === 'Active' ? 'Paused' : 'Active' });
      await refreshAsinList(selectedSeller._id);
    } catch (error) {
      console.error('Failed to toggle ASIN status:', error);
      throw error;
    }
  }, [selectedSeller, refreshAsinList]);

  const handleUpdateAsin = useCallback(async (asinId, data) => {
    if (!selectedSeller) return;
    try {
      await asinApi.update(asinId, data);
      await refreshAsinList(selectedSeller._id);
    } catch (error) {
      console.error('Failed to update ASIN:', error);
      throw error;
    }
  }, [selectedSeller, refreshAsinList]);

  const handleSyncAsin = useCallback(async (asinId) => {
    try {
      await marketSyncApi.syncAsin(asinId);
      toastRef.current('ASIN sync triggered!', 'success');
    } catch (error) {
      console.error('Failed to sync ASIN:', error);
      if (error?.response?.status === 429) {
        console.error(`[429] Rate limit exceeded : retry after ${error.response.headers?.['retry-after'] || 60}s`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error : sync service may be down');
      }
      throw error;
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
        console.error(`[429] Rate limit exceeded : retry after ${error.response.headers?.['retry-after'] || 60}s`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error : sync worker may be overloaded');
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
        console.error(`[429] Rate limit exceeded : too many live sync requests`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error : PA-API service may be down');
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
    if (!canImportCatalog || seller.status !== 'Active' || accessPending.current) return;
    if (!['amazon', 'amazon.in', 'amazon india', 'amazon_in', 'amazon-in', 'ajio'].includes(String(seller.marketplace || '').trim().toLowerCase())) return;
    const isAjio = seller.marketplace?.toLowerCase() === 'ajio';
    setBulkImportConfig({ sellerId: seller._id, tab: isAjio ? 'ajio_catalog' : 'catalog' });
    setShowBulkImportModal(true);
  }, [canImportCatalog]);

  // ── Bulk sync ──────────────────────────────────────────────────────────
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const handleBulkSync = useCallback(async () => {
    if (!selectedSellerIds.length || !canSync || accessPending.current) return;
    setBulkSyncing(true);
    const ids = [...selectedSellerIds];
    const failed = [];
    let next = 0, started = 0;
    try {
      await Promise.all(Array.from({ length: Math.min(4, ids.length) }, async () => {
        while (mounted.current && !accessPending.current && next < ids.length) {
          const id = ids[next++];
          try {
            const result = await marketSyncApi.syncSellerAsins(id, false);
            if (!result?.success) throw new Error(result?.error || 'Synchronization could not be started.');
            started++;
          } catch { failed.push(id); }
        }
      }));
      if (!mounted.current || accessPending.current) return;
      toastRef.current(`Sync started for ${started} sellers.${failed.length ? ` ${failed.length} could not be started.` : ''}`, failed.length ? 'warning' : 'success');
      setSelectedSellerIds(failed);
    } finally {
      if (mounted.current) setBulkSyncing(false);
    }
  }, [selectedSellerIds, canSync]);

  // ── Global Live Sync All ──────────────────────────────────────────────
  const [globalSyncing, setGlobalSyncing] = useState(false);
  const [globalAborting, setGlobalAborting] = useState(false);
  const [globalSyncProgress, setGlobalSyncProgress] = useState(null);
  const globalSyncPollRef = useRef(null);

  // ── Restart All Octoparse Tasks ─────────────────────────────────────────
  const handleRestartOctoparse = useCallback(async () => {
    if (accessPending.current) return;
    const confirmed = await new Promise(resolve => openConfirmation({
      title: 'Restart all provider tasks?',
      content: 'Running provider tasks will stop and restart for every active seller. This affects all permitted sellers.',
      okText: 'Restart tasks', cancelText: 'Cancel', okButtonProps: { danger: true },
      onOk: () => resolve(true), onCancel: () => resolve(false), afterClose: () => resolve(false),
    }));
    if (!confirmed || accessPending.current) return;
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
        console.error(`[429] Rate limit exceeded : too many restart requests`);
      } else if (error?.response?.status === 500) {
        console.error('[500] Internal server error : Octoparse service unreachable');
      }
      toastRef.current(error.message || 'Restart failed', 'error');
    } finally {
      setGlobalSyncing(false);
    }
  }, [refreshWorkspace, openConfirmation]);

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
            ? `${gp.processedSellers || 0}/${gp.totalSellers} sellers${gp.currentSeller?.name ? ` : ${gp.currentSeller.name}` : ''}`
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
      // error the user can act on : tell them it is already running and attach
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
      openConfirmation({
        title: 'Stop global live sync?',
        content: 'The sync stops after the current seller finishes. Already-synced sellers keep their data.',
        okText: 'Stop sync',
        okButtonProps: { danger: true },
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
        afterClose: () => resolve(false),
      });
    });
    if (!confirmed || accessPending.current) return;

    try {
      setGlobalAborting(true);
      await marketSyncApi.abortLiveSyncAll('Cancelled by user');
      toastRef.current('Stop requested : finishing the current seller…', 'info');
    } catch (err) {
      console.error('Abort global live sync failed:', err);
      toastRef.current(err.message || 'Failed to stop the sync', 'error');
    } finally {
      setGlobalAborting(false);
    }
  }, [openConfirmation]);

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
              ? `${gp.processedSellers || 0}/${gp.totalSellers} sellers${gp.currentSeller?.name ? ` : ${gp.currentSeller.name}` : ''}`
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

  const resetFilters = () => { setActiveTab('all'); setMarketplaceFilter('all'); setManagerFilter('all'); setSearchQuery(''); };
  const hasActiveFilters = activeTab !== 'all' || marketplaceFilter !== 'all' || managerFilter !== 'all' || Boolean(searchQuery);
  const catalogSeller = sellers.find(seller => seller._id === selectedSeller?._id) || selectedSeller;

  return (
    <div className={styles.workspace} data-testid="sellers-workspace">
      {modalHolder}
      {listLoading && <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999 }}><LoadingIndicator type="line-simple" size="md" /></div>}
      <section className={styles.overviewPanel} aria-label="Seller portfolio overview">
      <SellerPageHeader totalItems={totalItems} loading={listLoading} error={error}
        scopeLabel={isGlobalUser ? 'Your permitted seller portfolio' : 'Your assigned sellers'}
        onOpenAddStore={() => { setEditingSeller(null); setShowAddModal(true); }}
        onOpenImportSellers={() => { if (canManage && isGlobalUser && !accessPending.current) setShowSellerImportModal(true); }}
        globalSyncing={globalSyncing} handleGlobalLiveSync={handleGlobalLiveSync}
        onRestartOctoparse={handleRestartOctoparse} canManage={canManage && isGlobalUser && !accessBlocked}
        canGlobalSync={canGlobalSync && !accessBlocked} onOpenPool={() => setShowPoolModal(true)} onIngestAll={handleIngestAll} />
      <SellerStatsStrip dbStats={dbStats} statsLoading={statsLoading || (!statsError && !dbStats)} statsError={statsError} activeStatus={activeTab}
        onStatClick={(type, value) => { if (type === 'status') setActiveTab(value); }} />
      </section>
      <section className={styles.filterPanel} aria-label="Seller filters">
      <SellerToolbar searchQuery={searchQuery} onSearchChange={setSearchQuery} activeTab={activeTab} onTabChange={setActiveTab}
        marketplaceFilter={marketplaceFilter} onMarketplaceChange={setMarketplaceFilter} managerFilter={managerFilter} onManagerChange={setManagerFilter}
        canAccessAmazon={canAccessAmazon} canAccessAjio={canAccessAjio} canAccessMyntra={canAccessMyntra} managersList={managersList}
        onRefresh={() => accessBlocked ? accessRetry.current?.() : refreshWorkspace({ options: true })} loading={listLoading} error={error}
        canCatalogImport={canImportCatalog && (canAccessAmazon || canAccessAjio) && !accessBlocked}
        onOpenBulkImport={() => { setBulkImportConfig({ sellerId: '', tab: 'catalog' }); setShowBulkImportModal(true); }}
        sellersLength={sellers.length} totalItems={totalItems} onReset={resetFilters} hasActiveFilters={hasActiveFilters} />
      </section>
      {optionsError && <div role="alert" className={styles.notice}>Manager filters could not be loaded.<Button type="link" onClick={() => accessBlocked ? accessRetry.current?.() : refreshOptions()}>Retry manager filters</Button></div>}
      {canGlobalSync && !accessBlocked && globalSyncing && globalSyncProgress && <div className={styles.syncNotice} role="status">
        <span className="icon-[svg-spinners--eclipse]" style={{ fontSize: 15 }} aria-hidden="true" />
        <strong>Global live sync running</strong>
        {globalSyncProgress.activeSyncs > 0 && <Tag color="blue">{globalSyncProgress.activeSyncs} sellers syncing</Tag>}
        {globalSyncProgress.progressText && <span>{globalSyncProgress.progressText}</span>}
        <Button danger icon={<Square size={13} />} loading={globalAborting} disabled={globalAborting} onClick={handleAbortGlobalLiveSync}>Stop sync</Button>
      </div>}
      {canSync && selectedSellerIds.length > 0 && <div className={styles.selectionBar}>
        <div className={styles.selectionSummary}><Badge count={selectedSellerIds.length} color="#1976d2" /><span>Sellers selected</span><small>Current page only</small></div>
        <Space wrap size={8}><Popconfirm title={`Sync ${selectedSellerIds.length} sellers?`} description="This starts synchronization for the active sellers selected on this page." onConfirm={handleBulkSync} okText="Start sync" cancelText="Cancel">
          <Button type="primary" icon={<RefreshCw size={14} />} loading={bulkSyncing}>Sync selected</Button>
        </Popconfirm><Button type="text" disabled={bulkSyncing} onClick={() => setSelectedSellerIds([])}>Clear selection</Button></Space>
      </div>}
      {error && !loading && <LoadError message={error} onRetry={() => accessBlocked ? accessRetry.current?.() : refreshWorkspace()} />}
      <SellerTable sellers={sellers} loading={listLoading} error={error} total={totalItems} page={page} limit={limit} sortBy={sortBy} sortOrder={sortOrder}
        onSortChange={setSort} onPageChange={setPage} onPageSizeChange={setLimit} selectedIds={selectedSellerIds} onSelectionChange={setSelectedSellerIds}
        canEdit={canManage && isGlobalUser && !accessBlocked} canManage={canManage && !accessBlocked} canViewCatalog={canViewCatalog && !accessBlocked}
        canImport={canImportCatalog && !accessBlocked} canSync={canSync && !accessBlocked} syncingIds={syncingIds} liveSyncingIds={liveSyncingIds} liveSyncStatuses={liveSyncStatuses}
        onOpen={seller => setDetailSeller(seller)} onIntelligence={openIntelligence} onEdit={handleEditSeller} onCatalog={handleViewAsins} onImport={handleCatalogSync}
        onSync={handleSyncSeller} onLiveSync={handleLiveSync} onPriority={handleTogglePriority} onToggleStatus={handleToggleStatus}
        hasFilters={hasActiveFilters} onReset={resetFilters} onAdd={() => { setEditingSeller(null); setShowAddModal(true); }} />
      <div className={styles.section}><SellerLandscape data={dbStats} loading={statsLoading || (!statsError && !dbStats)} error={statsError} onRetry={() => accessBlocked ? accessRetry.current?.() : refreshStats()} /></div>
      <Suspense fallback={null}>
        {detailSeller && !accessBlocked && <SellerDetailsDrawer seller={detailSeller} onClose={() => setDetailSeller(null)} refreshKey={detailRefreshKey}
          canEdit={canManage && isGlobalUser} canViewCatalog={canViewCatalog} canSync={canSync}
          syncing={syncingIds.has(detailSeller._id) || liveSyncingIds.has(detailSeller._id)}
          onOpenIntelligence={openIntelligence}
          onEdit={seller => { setDetailSeller(null); handleEditSeller(seller); }} onOpenCatalog={handleViewAsins} onSync={handleSyncSeller} />}
        {intelligenceSeller && !accessBlocked && <SellerIntelligenceDrawer key={intelligenceSeller._id || intelligenceSeller.id} seller={intelligenceSeller}
          onClose={closeIntelligence} refreshKey={detailRefreshKey} canViewCatalog={canViewCatalog} onOpenCatalog={handleViewAsins} />}
        {showAddModal && !accessBlocked && <AddSellerModal onClose={() => { setShowAddModal(false); setEditingSeller(null); }} onSave={handleAddSeller} isGlobalUser={isGlobalUser} initialData={editingSeller} />}
        {showAsinModal && catalogSeller && !accessBlocked && <SellerAsinsModal seller={catalogSeller} asins={visibleAsins}
          onClose={() => { asinRequest.current?.abort(); selectedSellerRef.current = null; lastLoadedCatalogKey.current = null; setShowAsinModal(false); setSelectedSeller(null); setSellerAsins([]); setCatalogDataKey(null); }}
          onDeleteAsin={handleDeleteAsin} onToggleStatus={handleToggleAsinStatus} onUpdateAsin={handleUpdateAsin} onSyncAsin={handleSyncAsin}
          onRefresh={() => refreshWorkspace({ silent: true })} pagination={asinPagination} loading={catalogLoading} error={asinError}
          onPageChange={(page, limit) => setCatalogQuery(previous => ({ ...previous, page: previous.limit === limit ? page : 1, limit }))}
          searchQuery={catalogQuery.search} onSearchChange={search => setCatalogQuery(previous => ({ ...previous, search, page: 1 }))}
          statusFilter={catalogQuery.status} onStatusChange={status => setCatalogQuery(previous => ({ ...previous, status, page: 1 }))}
          canView={canViewCatalog} canManage={canManageCatalog} canImport={canImportCatalog} canSync={canSync}
          onImport={handleCatalogSync}
          canDelete={canManageCatalog && currentUser?.role?.name === 'admin'} />}
        {showPoolModal && !accessBlocked && <PoolManagementModal stats={poolStats} onClose={() => setShowPoolModal(false)} onRefresh={fetchPoolStats} />}
        {showBulkImportModal && !accessBlocked && <BulkImportModal key={`${bulkImportConfig.sellerId}-${bulkImportConfig.tab}`} isOpen onClose={() => setShowBulkImportModal(false)} onComplete={() => refreshWorkspace({ silent: true })} initialSellerId={bulkImportConfig.sellerId} initialTab={bulkImportConfig.tab} />}
        {showSellerImportModal && canManage && isGlobalUser && !accessBlocked && <ImportSellerModal onClose={() => setShowSellerImportModal(false)} onComplete={() => refreshWorkspace({ silent: true, options: true })} />}
      </Suspense>
    </div>
  );
};

export default function SellersPage() {
  const { user } = useAuth();
  return <ScopedSellersPage key={dashboardPrincipal(user)} />;
}
