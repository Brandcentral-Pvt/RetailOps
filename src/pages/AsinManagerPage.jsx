import { isDashboardGlobal } from '../utils/dashboardScope.mjs';
import { buyBoxOwnershipLabel, featuredOffer } from '../utils/buyBoxPresentation.mjs';
import { LoadingIndicator } from "@/components/Spinner";
import React, { useState, useEffect, useMemo, useCallback, Suspense, lazy, useRef } from 'react';
import { Button, Input, Select, Typography, Tooltip, Dropdown, Modal, Form, message } from 'antd';
const { Text, Title } = Typography;
const TablePagination = lazy(() => import('@mui/material/TablePagination'));
import styles from './AsinManager.module.css';
import KPICard from '../components/KPICard';
import ProgressBar from '../components/common/ProgressBar';
import AsinManagerSkeleton from '../components/asins/AsinManagerSkeleton';
import AsinErrorState from '../components/asins/AsinErrorState';
import AsinEmptyState from '../components/asins/AsinEmptyState';
import AsinOperationStatus from '../components/asins/AsinOperationStatus';
import AsinFilterDrawer from '../components/asins/AsinFilterDrawer';
import AsinSelectionBar from '../components/asins/AsinSelectionBar';
import AsinTableToolbar from '../components/asins/AsinTableToolbar';
import { asinApi, marketSyncApi, scraperApi, sellerApi } from '../services/api';
import { useNavigate } from 'react-router-dom';
import { admitAsinLiveSync, admitAsinScrape, describeGlobalScrape, describeScrapeReceipt, retainUnconfirmedSelection } from '../components/asins/asinSyncAdmission.mjs';
import InfiniteScrollSelect from '../components/common/InfiniteScrollSelect';
import { useSocket } from '../contexts/SocketContext';
import {
  Package,
  Activity,
  Trophy,
  TrendingUp,
  Star,
  PlusCircle,
  Table,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  IndianRupee,
  ChevronRight,
  ChevronLeft,
  Trash2,
  Sparkles,
  Image,
  Eye,
  ExternalLink,
  Video,
  PlayCircle,
  PauseCircle,
  Award,
  Filter,
  Megaphone,
  MoreHorizontal,
  Edit3,
  Upload
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useRefresh } from '../contexts/RefreshContext';
import { useHeader } from '../contexts/HeaderContext';

const AsinDetailModal = lazy(() => import('../components/AsinDetailModal'));
const AsinTrendsModal = lazy(() => import('../components/AsinTrendsModal'));
const PriceViewModal = lazy(() => import('../components/PriceViewModal'));
const BSRViewModal = lazy(() => import('../components/BSRViewModal'));
const RatingViewModal = lazy(() => import('../components/RatingViewModal'));
const ExportAsinModal = lazy(() => import('../components/asins/ExportAsinModal'));
const EditTagsModal = lazy(() => import('../components/asins/EditTagsModal'));
const BulkImportModal = lazy(() => import('../components/asins/BulkImportModal'));
import TagsCell from '../components/asins/TagsCell';
import BulkTagsModal from '../components/asins/BulkTagsModal';
import TrendBadge from '../components/asins/TrendBadge';
import { useColumnVisibility } from '../hooks/useColumnVisibility';
import AsinWorkspaceHeader from '../components/asins/AsinWorkspaceHeader';
import AsinSummary from '../components/asins/AsinSummary';
import AsinScopeSummary from '../components/asins/AsinScopeSummary';
import AsinTriageBar from '../components/asins/AsinTriageBar';
import { useAsinData } from '../hooks/useAsinData';
import { useParentChildren } from '../hooks/useParentChildren';
import {
  generateHistoryStructureFromDates,
  normalizeDateStr,
  getWeekHistoryBadge,
  getReviewTrendStatus
} from '../utils/asinHistory.jsx';

import Popover from '../components/common/Popover';

const UNAVAILABLE_MARKERS = [
  'unavailable',
  'out of stock',
  'out_of_stock',
  'currently unavailable'
];

const DENSITY_ORDER = ['compact', 'comfortable', 'roomy'];

const DENSITY_LABELS = {
  compact: 'Compact',
  comfortable: 'Comfortable',
  roomy: 'Roomy'
};

function isUnavailableStatus(asin) {
  const status = (asin?.availabilityStatus || '').toLowerCase();
  return UNAVAILABLE_MARKERS.some(marker => status.includes(marker));
}

const AsinManagerPage = () => {
  const navigate = useNavigate();
  const [renderTimestamp] = useState(() => Date.now());
  const { user, isAdmin, hasPermission } = useAuth();
  const grants = user?.permissions || [];
  const canScrapeAll = hasPermission('scraping_manage') && isDashboardGlobal(user) && (grants.includes('*') || !grants.some(p => p.startsWith('marketplace_')));
  const canManageGlobalCatalog = hasPermission('asinmanager_manage') && isDashboardGlobal(user) && (grants.includes('*') || !grants.some(p => p.startsWith('marketplace_')));
    // Keep the catalog table as the primary surface; summary signals remain one click away.
    const [showDashboard, setShowDashboard] = useState(false);
    const [newAsin, setNewAsin] = useState('');
    const [syncing, setSyncing] = useState(false);
    const [liveSyncing, setLiveSyncing] = useState(false);
    const [showAddModal, setShowAddModal] = useState(false);
const [sortBy, setSortBy] = useState('lastLiveSyncAt');
  const [sortOrder, setSortOrder] = useState('desc');
  const [_scrapingIds, setScrapingIds] = useState(new Set());
  const { setPageMeta } = useHeader();

  const [scrapeProgress, setScrapeProgress] = useState(null);
  const socket = useSocket();
  const [selectedAsin, setSelectedAsin] = useState(null);
  const [sellers, setSellers] = useState([]);
  const [, setFilterTrigger] = useState(0);
  const [, setShowActionsDropdown] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showTrendsModal, setShowTrendsModal] = useState(false);
  const [selectedSellerId, setSelectedSellerId] = useState('');
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedAsinForPrice, setSelectedAsinForPrice] = useState(null);
  const [rowDensity, setRowDensity] = useState(() => {
    try {
      const stored = localStorage.getItem('asin-table-density');
      return DENSITY_ORDER.includes(stored) ? stored : 'compact';
    } catch {
      return 'compact';
    }
  });
  const [selectedAsinForBsr, setSelectedAsinForBsr] = useState(null);
  const [selectedAsinForRating, setSelectedAsinForRating] = useState(null);
  const [showAllPriceHistory, setShowAllPriceHistory] = useState(false);
  const [showAllBsrHistory, setShowAllBsrHistory] = useState(false);
  const [showAllRatingHistory, setShowAllRatingHistory] = useState(false);
  const [selectedSeller, setSelectedSeller] = useState(() => localStorage.getItem('selectedSeller') || '');
  // Persist seller selection
  useEffect(() => {
    localStorage.setItem('selectedSeller', selectedSeller);
  }, [selectedSeller]);

  const [marketplaceFilter, setMarketplaceFilter] = useState(() => {
    const v = localStorage.getItem('selectedMarketplace');
    return v && v !== 'undefined' && v !== '' ? v : 'all';
  });
  // Persist marketplace selection
  useEffect(() => {
    localStorage.setItem('selectedMarketplace', marketplaceFilter);
  }, [marketplaceFilter]);

  const canAccessAmazon = isAdmin || hasPermission('marketplace_amazon');
  const canAccessAjio = isAdmin || hasPermission('marketplace_ajio');
  const canAccessMyntra = isAdmin || hasPermission('marketplace_myntra');

  // Only ever offer marketplaces this account can actually read. Rendering a
  // tab for a marketplace without access previously let the user select one
  // and receive an empty table.
  const accessibleMarketplaces = useMemo(() => {
    const options = [];
    if (canAccessAmazon) options.push({ value: 'amazon.in', label: 'Amazon' });
    if (canAccessAjio) options.push({ value: 'ajio', label: 'Ajio' });
    if (canAccessMyntra) options.push({ value: 'myntra', label: 'Myntra' });
    return options;
  }, [canAccessAmazon, canAccessAjio, canAccessMyntra]);

  // A single accessible marketplace leaves nothing to choose between, and an
  // "All" tab there would only be forced straight back by the effect below.
  const marketplaceOptions = useMemo(
    () => (accessibleMarketplaces.length > 1
      ? [{ value: 'all', label: 'All' }, ...accessibleMarketplaces]
      : accessibleMarketplaces),
    [accessibleMarketplaces]);

  const permittedMarketplace = !canAccessAmazon && !canAccessMyntra && canAccessAjio
    ? 'ajio'
    : !canAccessAmazon && !canAccessAjio && canAccessMyntra
      ? 'myntra'
      : canAccessAmazon && !canAccessAjio && !canAccessMyntra
        ? 'amazon.in'
        : null;
  const effectiveMarketplaceFilter = permittedMarketplace || marketplaceFilter;

  // The stored value can be stale (permissions changed, or a hand-edited
  // localStorage). Treat anything not offered here as unfiltered rather than
  // silently highlighting the wrong tab.
  const activeMarketplace = accessibleMarketplaces.some(o => o.value === effectiveMarketplaceFilter)
    ? effectiveMarketplaceFilter
    : 'all';

const [repairStatus, setRepairStatus] = useState(null);
    const [showExportModal, setShowExportModal] = useState(false);
    const [activeEditAsin, setActiveEditAsin] = useState(null);

    const [filterPanelOpen, setFilterPanelOpen] = useState(false);
  const {
    visibleColumns,
    isVisible: baseIsVisible,
    updateVisibleColumns,
    applyPreset,
    activePreset,
    columnPresets,
    allColumns,
    columnCategories
  } = useColumnVisibility();

  const isVisible = useCallback((key) => {
    // Removed restriction for effectiveMarketplaceFilter === 'ajio' to ensure parity with Amazon datatable.

    // For Amazon/General datatables: Show Deal Badge, but hide Discount Percentage as requested.
    // For Ajio: show the Discount % column since scraped discounts are core data there.
    if (key === 'discountPercentage') return effectiveMarketplaceFilter === 'ajio';
    if (key === 'dealBadge') return true;

    return baseIsVisible(key);
  }, [baseIsVisible, effectiveMarketplaceFilter]);

const [showColumnPanel, setShowColumnPanel] = useState(false);
    const [showBulkTagsModal, setShowBulkTagsModal] = useState(false);

    const [appliedSearchQuery, setAppliedSearchQuery] = useState('');
  const [appliedFilters, setAppliedFilters] = useState({
    status: '',
    category: '',
    brand: '',
    scrapeStatus: '',
    parentAsin: '',
    tag: '',
    sku: '',
    minPrice: '',
    maxPrice: '',
    minBSR: '',
    maxBSR: '',
    minRating: '',
    maxRating: '',
    minReviewCount: '',
    maxReviewCount: '',
    minImagesCount: '',
    maxImagesCount: '',
    minBulletPoints: '',
    maxBulletPoints: '',
    subBsrCategory: '',
    buyBoxWin: '',
    hasAplus: '',
    hasVideo: '',
    hasDeal: '',
    ageFilter: '',
    selectedTags: [],
    minReleaseDate: '',
    maxReleaseDate: '',
    priceDispute: '',
    bsrTrend: '',
    ratingTrend: '',
    historyDays: '',
    ads: '',
    availabilityStatus: '',
    manufacturer: '',
    dealAccessType: ''
  });
  const [viewMode, setViewMode] = useState('asin');
  const [parentMonths, setParentMonths] = useState([]);
  const {
    asins, setAsins,
    globalHistoryDates,
    availableMonths: listMonths,
    loading: listLoading, setLoading,
    error: listError,
    stats,
    pagination, setPagination,
    initialLoadComplete,
    loadData, retry
  } = useAsinData({
    selectedSeller,
    marketplaceFilter: effectiveMarketplaceFilter,
    appliedSearchQuery,
    appliedFilters,
    sortBy,
    sortOrder,
    limit: 25
  });

  const availableMonths = viewMode === "parent" ? parentMonths : listMonths;

  useEffect(() => {
    setPageMeta({
      title: 'ASIN Manager',
      subtitle: `Managing ${pagination.total} ASINs`,
      breadcrumbs: [{ label: 'Workspace' }, { label: 'ASIN Manager' }],
    });
  }, [setPageMeta, pagination.total]);

  const historyStructure = useMemo(() => {
    if (globalHistoryDates && globalHistoryDates.length > 0) {
      // Lexical sort on YYYY-MM-DD gives chronological order (Oldest -> Newest)
      // Reverse if needed, but generateHistoryStructureFromDates takes sorted Oldest -> Newest
      const sortedDates = [...globalHistoryDates].sort();
      return generateHistoryStructureFromDates(sortedDates);
    }
    return [{ label: 'W1', dates: [{ label: 'N/A' }] }];
  }, [globalHistoryDates]);

  const visibleHistoryCols = useMemo(() => {
    if (!historyStructure) return 0;
    // Since we now always show exactly the entries in historyStructure (7 days)
    return historyStructure.reduce((sum, w) => sum + w.dates.length, 0);
  }, [historyStructure]);

  const latestTrendDateLabel = useMemo(() => {
    const lastWeek = historyStructure?.[historyStructure.length - 1];
    const lastDate = lastWeek?.dates?.[lastWeek.dates.length - 1];
    return lastDate?.label || 'latest available';
  }, [historyStructure]);

  const [priceTrendExpanded, setPriceTrendExpanded] = useState(false);
  const [bsrTrendExpanded, setBsrTrendExpanded] = useState(false);
  const [ratingTrendExpanded, setRatingTrendExpanded] = useState(false);
  const [reviewTrendExpanded, setReviewTrendExpanded] = useState(false);
  const [imageTrendExpanded, setImageTrendExpanded] = useState(false);
  const [ordersExpanded, setOrdersExpanded] = useState(false);
  const [gmsRevenueExpanded, _setGmsRevenueExpanded] = useState(false);

  const formatMonthHeader = (dateStr) => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  };

  const visibleOrdersCount = useMemo(() => {
    if (!isVisible('totalOrders')) return 0;
    return ordersExpanded ? availableMonths.length + 1 : 1;
  }, [isVisible, ordersExpanded, availableMonths]);

  const visiblePriceTrendCount = useMemo(() => {
    if (!isVisible('priceTrend')) return 0;
    return visibleHistoryCols;
  }, [isVisible, visibleHistoryCols]);

  const visibleBsrTrendCount = useMemo(() => {
    if (!isVisible('bsrTrend')) return 0;
    return visibleHistoryCols;
  }, [isVisible, visibleHistoryCols]);

  const visibleRatingTrendCount = useMemo(() => {
    if (!isVisible('ratingTrend')) return 0;
    return visibleHistoryCols;
  }, [isVisible, visibleHistoryCols]);

  const visibleReviewTrendCount = useMemo(() => {
    if (!isVisible('reviewTrend')) return 0;
    return visibleHistoryCols;
  }, [isVisible, visibleHistoryCols]);

  const visibleImageTrendCount = useMemo(() => {
    if (!isVisible('imageTrend')) return 0;
    return visibleHistoryCols;
  }, [isVisible, visibleHistoryCols]);

  const visibleTableColumnCount = useMemo(() => {
    const rowSpanColumns = [
      'checkbox', 'asinCode', 'releaseDate', 'parentAsin', 'sellerBrand', 'sku', 'title',
      'category', 'tags', 'manufacturer', 'availabilityStatus', 'dealBadge', 'dealStartTime',
      'dealEndTime', 'dealAccessType', 'currentBuybox', 'mrp', 'price', 'discountPercentage',
      'priceDispute', 'mainBsr', 'subBsr', 'bsrTrendStatus', 'rating', 'reviewCount',
      'ratingBreakdown', 'ratingTrendStatus', 'video', 'imagesCount', 'bulletPoints', 'hasAplus',
      'aplusDays'
    ];
    const baseCount = rowSpanColumns.reduce((count, key) => count + (isVisible(key) ? 1 : 0), 0);
    const adsCount = isVisible('ads') ? 2 : 0; // Ads and GMS are separate columns.
    const reviewTrendStatusCount = isVisible('reviewCount') ? 1 : 0;
    const expandableCount = visibleOrdersCount + (gmsRevenueExpanded ? availableMonths.length + 1 : 0);
    const trendCount = visiblePriceTrendCount + visibleBsrTrendCount + visibleRatingTrendCount + visibleReviewTrendCount + visibleImageTrendCount;
    return Math.max(1, baseCount + adsCount + reviewTrendStatusCount + expandableCount + trendCount + 1); // + actions
  }, [
    availableMonths.length,
    gmsRevenueExpanded,
    isVisible,
    visibleBsrTrendCount,
    visibleImageTrendCount,
    visibleOrdersCount,
    visiblePriceTrendCount,
    visibleRatingTrendCount,
    visibleReviewTrendCount
  ]);

  const getTransitionStyle = (isExpanded, index, totalCount, baseWidth = '42px') => {
    const isLast = index === totalCount - 1;
    const isVisible = isExpanded || isLast;
    return {
      width: isVisible ? baseWidth : '0px',
      minWidth: isVisible ? baseWidth : '0px',
      maxWidth: isVisible ? baseWidth : '0px',
      opacity: isVisible ? 1 : 0,
      padding: isVisible ? '2px 4px' : '0px',
      borderLeftWidth: isVisible ? '1px' : '0px',
      borderRightWidth: isVisible ? '1px' : '0px',
      overflow: 'hidden',
      transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
      pointerEvents: isVisible ? 'auto' : 'none',
      whiteSpace: 'nowrap'
    };
  };

  const [tagSearch, setTagSearch] = useState('');
  const [showBulkImportModal, setShowBulkImportModal] = useState(false);
  // Parent view state
  const [parentData, setParentData] = useState([]);
  const [parentError, setParentError] = useState(null);
  const [parentLoading, setParentLoading] = useState(false);
  const loading = viewMode === "parent" ? parentLoading : listLoading;
  const error = viewMode === "parent" ? parentError : listError;
  const parentToken = useRef(0);
  const parentScopeKey = JSON.stringify([selectedSeller, effectiveMarketplaceFilter, user?.Id || user?._id, appliedSearchQuery, appliedFilters, sortBy, sortOrder, viewMode]);
  const parentScopeRef = useRef(parentScopeKey);
  useEffect(() => {
    parentScopeRef.current = parentScopeKey;
  }, [parentScopeKey]);
  const [parentPagination, setParentPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 0 });
  const {
    expandedParents,
    expandedCount,
    loadingParents,
    toggleParentExpand,
    collapseAll,
    invalidateChildren,
    withExpandedChildren
  } = useParentChildren(parentScopeKey, { ...appliedFilters, search: appliedSearchQuery, marketplace: effectiveMarketplaceFilter === "all" ? undefined : effectiveMarketplaceFilter });
  const [filters, setFilters] = useState({
    category: '',
    brand: '',
    scrapeStatus: '',
    parentAsin: '',
    tag: '',
    sku: '',
    minPrice: '',
    maxPrice: '',
    minBSR: '',
    maxBSR: '',
    minRating: '',
    maxRating: '',
    minReviewCount: '',
    maxReviewCount: '',
    minImagesCount: '',
    maxImagesCount: '',
    minBulletPoints: '',
    maxBulletPoints: '',
    subBsrCategory: '',
    buyBoxWin: '',
    hasAplus: '',
    hasVideo: '',
    hasDeal: '',
    ageFilter: '',
    selectedTags: [],
    minReleaseDate: '',
    maxReleaseDate: '',
    priceDispute: '',
    bsrTrend: '',
    ratingTrend: '',
    historyDays: '',
    ads: '',
    availabilityStatus: '',
    manufacturer: '',
    dealAccessType: ''
  });

  const [filterOptions, setFilterOptions] = useState({
    categories: [],
    brands: [],
    scrapeStatuses: [],
    statuses: [],
    tags: []
  });
  const [filterOptionsLoading, setFilterOptionsLoading] = useState(false);
  const [filterOptionsError, setFilterOptionsError] = useState(null);

  // Explicit Apply Handlers
  const handleApplySearch = () => {
    setSelectedIds(new Set()); // Reset selection on new search
    setAppliedSearchQuery(searchQuery);
  };

  // Dynamic dispute calculation — computed at render time
  const isDealActive = (asin) => {
    if (!asin.dealBadge || asin.dealBadge === 'No deal found' || asin.dealBadge === '') return false;
    if (asin.dealStartTime && asin.dealEndTime) {
      const now = new Date();
      return new Date(asin.dealStartTime) <= now && now <= new Date(asin.dealEndTime);
    }
    return false;
  };

  const computeDynamicDispute = (asin) => {
    // If there's an active deal, no dispute
    if (isDealActive(asin)) return false;
    // If uploaded price and current price exist and differ > ₹5, dispute
    const uploaded = asin.uploadedPrice || asin.UploadedPrice || 0;
    const current = asin.currentPrice || asin.CurrentPrice || 0;
    if (uploaded > 0 && current > 0 && Math.abs(uploaded - current) > 5) return true;
    return false;
  };

  const cycleRowDensity = useCallback(() => {
    setRowDensity((prev) => {
      const current = DENSITY_ORDER.indexOf(prev);
      const next = DENSITY_ORDER[(current + 1) % DENSITY_ORDER.length];
      try {
        localStorage.setItem('asin-table-density', next);
      } catch {
        // Persistence is best-effort; density still applies for this session.
      }
      return next;
    });
  }, []);

  const resetAllFilters = useCallback(() => {
    const resetState = {
      category: '', brand: '', scrapeStatus: '',
      parentAsin: '', sku: '', subBsrCategory: '',
      minPrice: '', maxPrice: '', minBSR: '', maxBSR: '',
      minRating: '', maxRating: '',
      selectedTags: [],
      buyBoxWin: '', hasAplus: '', hasVideo: '', hasDeal: '',
      ageFilter: '', minReleaseDate: '', maxReleaseDate: '',
      minReviewCount: '', maxReviewCount: '', minImagesCount: '', maxImagesCount: '',
      minBulletPoints: '', maxBulletPoints: '',
      bsrTrend: '', ratingTrend: '', historyDays: '', ads: '',
      availabilityStatus: '', manufacturer: '', dealAccessType: ''
    };
    setFilters(resetState);
    setAppliedFilters(resetState);
    setSearchQuery('');
    setAppliedSearchQuery('');
    setFilterPanelOpen(false);
    setFilterTrigger(t => t + 1);
  }, []);

  const removeAppliedFilter = useCallback((key, value = null) => {
    setAppliedFilters(prev => {
      const next = { ...prev };
      if (key === 'selectedTags') {
        next.selectedTags = (next.selectedTags || []).filter(t => t !== value);
      } else {
        next[key] = '';
      }
      return next;
    });
    // Also sync the drawer filters state
    setFilters(prev => {
      const next = { ...prev };
      if (key === 'selectedTags') {
        next.selectedTags = (next.selectedTags || []).filter(t => t !== value);
      } else {
        next[key] = '';
      }
      return next;
    });
    setFilterTrigger(t => t + 1);
  }, []);


  const handleResetStagedFilters = useCallback(() => {
    setFilters({
      category: '', brand: '', scrapeStatus: '',
      parentAsin: '', sku: '', subBsrCategory: '',
      minPrice: '', maxPrice: '', minBSR: '', maxBSR: '',
      minRating: '', maxRating: '',
      selectedTags: [],
      buyBoxWin: '', hasAplus: '', hasVideo: '', hasDeal: '',
      ageFilter: '', minReleaseDate: '', maxReleaseDate: '',
      minReviewCount: '', maxReviewCount: '', minImagesCount: '', maxImagesCount: '',
      minBulletPoints: '', maxBulletPoints: '',
      bsrTrend: '', ratingTrend: '', historyDays: '', ads: '',
      availabilityStatus: '', manufacturer: '', dealAccessType: '',
      priceDispute: '', tag: ''
    });
  }, []);

  const handleCancelFilters = useCallback(() => {
    setFilters(prev => ({
      ...prev,
      ...appliedFilters,
      selectedTags: [...(appliedFilters.selectedTags || [])]
    }));
    setFilterPanelOpen(false);
  }, [appliedFilters]);

  const handleApplyFilters = () => {
    setSelectedIds(new Set());
    setAppliedFilters(filters);
    setFilterPanelOpen(false);
  };

  const toggleTriageFilter = useCallback((key, value) => {
    setSelectedIds(new Set());
    setAppliedFilters(prev => ({ ...prev, [key]: prev[key] === value ? '' : value }));
    setFilters(prev => ({ ...prev, [key]: prev[key] === value ? '' : value }));
  }, []);

  // Fetch filter options when seller changes. Keep the last successful option
  // lists visible while a refresh runs, and expose a retry path in the drawer.
  const loadFilterOptions = useCallback(async () => {
    setFilterOptionsLoading(true);
    setFilterOptionsError(null);
    try {
      const res = await asinApi.getFilters(selectedSeller ? { seller: selectedSeller } : {});
      if (!res.success) throw new Error(res.message || 'Filter options could not be loaded.');
      setFilterOptions(prev => ({ ...prev, ...res.data }));
    } catch (err) {
      console.error('Error fetching filter options:', err);
      setFilterOptionsError(err.message || 'Filter options could not be loaded.');
    } finally {
      setFilterOptionsLoading(false);
    }
  }, [selectedSeller]);

  useEffect(() => {
    const refreshOptions = async () => {
      await loadFilterOptions();
    };
    refreshOptions();
  }, [loadFilterOptions]);

  // Fetch all sellers once for badge labels
  useEffect(() => {
    const fetchSellers = async () => {
      try {
        const res = await sellerApi.getAll({ page: 1, limit: 1000 });
        if (res.success) setSellers(res.data.sellers || []);
      } catch (err) {
        console.error('Error fetching sellers for labels:', err);
      }
    };
    fetchSellers();
  }, []);

  // CSV Upload handler
  const handleCsvUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !selectedSellerId) {
      message.warning('Please select a file and seller');
      return;
    }

    setUploading(true);
    try {
      const result = await asinApi.importCsv(file, selectedSellerId);
      message.success(`Imported ${result.inserted} ASINs. ${result.duplicates} duplicates skipped.`);
      setShowUploadModal(false);
      loadData();
    } catch (err) {
      message.error('Import failed: ' + err.message);
    } finally {
      setUploading(false);
    }
  };

  const handleViewAsin = (asin) => {
    if (asin._isParent || asin._isChildLoading) return;
    setSelectedAsin(asin);
    setShowDetailModal(true);
  };

  const handleToggleSelectRow = useCallback((id) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);


  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleViewTrends = (asin) => {
    if (asin._isParent || asin._isChildLoading) return;
    setSelectedAsin(asin);
    setShowTrendsModal(true);
  };

  const handleViewPrice = (asin, e) => {
    e.stopPropagation();
    setSelectedAsinForPrice(asin);
  };

  const handleViewBsr = (asin, e) => {
    e.stopPropagation();
    setSelectedAsinForBsr(asin);
  };

  const handleViewRating = (asin, e) => {
    e.stopPropagation();
    setSelectedAsinForRating(asin);
  };

  const handleBulkPriceDispute = async (isDispute) => {
    if (selectedIds.size === 0) {
      message.warning('Please select at least one ASIN');
      return;
    }

    const confirmed = await new Promise(resolve => {
      Modal.confirm({ title: 'Confirm', content: `Mark ${selectedIds.size} ASINs as ${isDispute ? 'Disputed' : 'Resolved'}?`, onOk: () => resolve(true), onCancel: () => resolve(false) });
    });
    if (!confirmed) return;

    setLoading(true);
    try {
      const res = await asinApi.bulkUpdate(Array.from(selectedIds), { priceDispute: isDispute });
      if (res.success) {
        // toast or notification here
        loadData(pagination.page);
        setSelectedIds(new Set());
      }
    } catch (err) {
      message.error('Bulk update failed: ' + err.message);
    } finally {
      setLoading(false);
      setShowActionsDropdown(false);
    }
  };

  const openRulesWorkspace = () => {
    setShowActionsDropdown(false);
    message.info('Rulesets use their saved seller scope. Preview matches before starting a rule.');
    navigate('/rule-sets');
  };

  // Removed client-side filteredAsins useMemo as we now use server-side search
  // Parent view interleaves lazily-loaded children beneath their parent row;
  // ASIN view has no parent markers so this is a pass-through.
  const filteredAsins = useMemo(
    () => withExpandedChildren(viewMode === 'parent' ? parentData : asins),
    [withExpandedChildren, viewMode, parentData, asins]
  );

  // Only real catalog records can enter a write selection.
  const selectableRows = useMemo(
    () => filteredAsins.filter(a => a._id && !a._isParent && !a._isChild && !a._isChildLoading),
    [filteredAsins]
  );

  // Selection is intentionally page-local and must be cleared when the result scope changes.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setSelectedIds(new Set()); }, [selectedSeller, effectiveMarketplaceFilter, viewMode, appliedFilters, appliedSearchQuery, sortBy, sortOrder, pagination.page]);

  const handleToggleSelectAll = useCallback(() => {
    setSelectedIds(prev => {
      if (prev.size === selectableRows.length && selectableRows.length > 0) {
        return new Set();
      }
      return new Set(selectableRows.map(a => a._id));
    });
  }, [selectableRows]);

  // Parent View data loading — transforms parent data into ASIN-shaped rows
  // so the SAME table rendering code works for both views
  const loadParentData = useCallback(async (page = 1, limit = 50) => {
    const token = ++parentToken.current;
    const requestedScope = parentScopeRef.current;
    setParentLoading(true);
    setParentError(null);
    try {
      const res = await asinApi.getParentView({
        ...appliedFilters,
        sellerId: selectedSeller,
        marketplace: effectiveMarketplaceFilter === "all" ? undefined : effectiveMarketplaceFilter,
        search: appliedSearchQuery,
        sortBy,
        sortOrder,
        page,
        limit,
      });
      if (token !== parentToken.current || requestedScope !== parentScopeRef.current) return;
      if (res.success) {
        // Transform parent data into ASIN-shaped rows so the same table works
        const asinShaped = (res.data || []).map(p => ({
          _id: JSON.stringify([p.sellerId, p.parentAsin]),
          sellerId: p.sellerId,
          _isParent: true,
          asinCode: p.parentAsin,
          parentAsin: p.parentAsin,
          title: p.title || '',
          brand: p.brand || '',
          sku: '',
          status: 'Active',
          sellerName: p.sellerName || '',
          marketplace: p.marketplace || '',
          lastLiveSyncAt: p.lastLiveSyncAt || null,
          lastScrapedAt: p.lastLiveSyncAt || null,
          childCount: p.childCount || 0,
          // Map GMS data to standard ASIN fields
          bsr: p.bestBsr || 0,
          rating: p.avgRating || 0,
          reviewCount: p.totalReviews || 0,
          lqs: p.avgLqs || 0,
          currentPrice: p.avgPrice || 0,
          mrp: 0,
          uploadedPrice: 0,
          totalOrders: Number(p.totalUnits) || 0,
          totalGmsRevenue: Number(p.totalRevenue) || 0,
          hasGms: p.hasGms || false,
          hasAds: p.hasAds || false,
          // Revenue and units are distinct GMS measures.
          monthlyGmsRevenue: Object.fromEntries(Object.entries(p.monthlyGms || {}).map(([k,v]) => [k, v.revenue || 0])),
          monthlyOrders: Object.fromEntries(Object.entries(p.monthlyGms || {}).map(([k,v]) => [k, v.units || 0])),
          monthlyGmsUnits: Object.fromEntries(
            Object.entries(p.monthlyGms || {}).map(([k, v]) => [k, v.units || 0])
          ),
          // Placeholder fields to prevent undefined errors in existing columns
          buyBoxWin: p.buyboxWins > 0 ? 1 : p.knownBuyboxCount > 0 ? 0 : null,
          hasAplus: p.withAplus > 0 ? 1 : 0,
          availabilityStatus: '',
          Tags: '[]',
          tags: '[]',
          imageUrl: '',
          priceDispute: false,
          dealBadge: '',
          dealStartTime: null,
          dealEndTime: null,
          dealAccessType: null,
          dealPercentClaimed: null,
          manufacturer: '',
          priceType: '',
          discountPercentage: 0,
          secondAsp: 0,
          aspDifference: 0,
          bsrTrend: '',
          ratingTrend: '',
          soldBy: '',
          soldBySec: '',
          buyBoxes: [],
          allOffers: [],
          history: [],
          weekHistory: [],
          subBsrHistory: [],
          priceTrend: [],
          bsrTrendHistory: [],
          ratingTrendHistory: [],
          reviewTrendHistory: [],
          imageTrendHistory: [],
          releaseDate: null,
          ImagesCount: 0,
          VideoCount: 0,
          BulletPoints: 0,
        }));
        setParentData(asinShaped);
        // Extract available months from the GMS monthly data
        const allMonths = new Set();
        asinShaped.forEach(a => {
          if (a.monthlyOrders && typeof a.monthlyOrders === 'object') {
            Object.keys(a.monthlyOrders).forEach(m => allMonths.add(m));
          }
        });
        setParentMonths([...allMonths].sort());
        setParentPagination(res.pagination || { page: 1, limit, total: 0, totalPages: 0 });
      }
    } catch (err) {
      console.error('Error fetching parent view:', err);
      if (token === parentToken.current && requestedScope === parentScopeRef.current) {
        setParentData([]); setParentMonths([]); setParentError(err.message);
        setParentPagination(p => ({...p,page:1,total:0,totalPages:0}));
      }
    } finally {
      if (token === parentToken.current && requestedScope === parentScopeRef.current) setParentLoading(false);
    }
  }, [selectedSeller, effectiveMarketplaceFilter, appliedSearchQuery, appliedFilters, sortBy, sortOrder]);

  const handleSort = (field) => {
    const nextOrder = sortBy === field && sortOrder === 'desc' ? 'asc' : 'desc';
    setSortBy(field);
    setSortOrder(nextOrder);
    setPagination(p => ({ ...p, page: 1 }));
  };

  const renderSortableHeader = (label, field, align = 'between') => {
    const active = sortBy === field;
    const justify = align === 'right' ? 'justify-content-end' : align === 'center' ? 'justify-content-center' : 'justify-content-between';
    return (
      <button
        type="button"
        className={`asin-grid__sort d-flex align-items-center ${justify}`}
        onClick={() => handleSort(field)}
        aria-label={`Sort by ${label}`}
        aria-sort={active ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        <span className={justify === 'justify-content-end' ? 'me-1' : ''}>{label}</span>
        <span className={`asin-grid__sort-icon${active ? ' asin-grid__sort-icon--active' : ''}`} style={{ fontSize: '7px', gap: '-3px', minWidth: '10px' }}>
          <ChevronUp size={8} strokeWidth={4} style={{ color: active && sortOrder === 'asc' ? 'var(--text-brand)' : 'var(--bc-text-muted)', marginBottom: '-2px' }} />
          <ChevronDown size={8} strokeWidth={4} style={{ color: active && sortOrder === 'desc' ? 'var(--text-brand)' : 'var(--bc-text-muted)' }} />
        </span>
      </button>
    );
  };

  const handleRunAutoTags = useCallback(async () => {
    try {
      message.loading({ content: 'Running auto-tags...', key: 'auto-tags' });
      const res = await asinApi.runAutoTags();
      if (res.success) {
        const d = res.data || {};
        const pareto = d.pareto || {};
        const top20 = d.top20ByGms || {};
        const pd = d.priceDispute || {};
        const age = d.ageTags || {};
        message.success({
          content: `Auto-tags done. Pareto: ${pareto.updated || 0} | Top20: ${top20.updated || 0} | PriceDispute: ${pd.updated || 0} | Age: ${age.updated || 0}`,
          key: 'auto-tags',
          duration: 5
        });
        loadData(pagination.page);
      }
    } catch (err) {
      message.error({ content: 'Auto-tags failed: ' + err.message, key: 'auto-tags', duration: 4 });
    }
  }, [loadData, pagination.page]);

  const handleRecalculateLQS = async () => {
    const selectedArray = Array.from(selectedIds);
    const msg = selectedArray.length > 0
      ? `Recalculate LQS for ${selectedArray.length} selected ASINs?`
      : 'Recalculate LQS for all ASINs in your current view/scope?';

    const confirmed = await new Promise(resolve => {
      Modal.confirm({ title: 'Confirm', content: msg, onOk: () => resolve(true), onCancel: () => resolve(false) });
    });
    if (!confirmed) return;

    setLoading(true);
    try {
      const response = await asinApi.recalculateLQS(selectedArray);
      if (response.success) {
        message.success(`Successfully recalculated LQS for ${response.processedCount} ASINs`);
        loadData(pagination.page, pagination.limit);
        setSelectedIds(new Set());
      }
    } catch (err) {
      console.error('Recalculate LQS error:', err);
      message.error('Error recalculating LQS: ' + err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleChangePage = (event, newPage) => {
    // MUI uses 0-indexed pages, API uses 1-indexed
    loadData(newPage + 1, pagination.limit);
  };

  const handleChangeRowsPerPage = (event) => {
    const newLimit = parseInt(event.target.value, 10);
    // Reset to first page when limit changes
    loadData(1, newLimit);
  };

  const { refreshCount } = useRefresh();

  // Data loading intentionally updates request state from this effect when the view scope changes.
  useEffect(() => {
    if (viewMode === "parent") {
      invalidateChildren();
      // The loader owns request/loading state for the selected parent scope.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      loadParentData(1, parentPagination.limit);
      loadData();
    } else loadData();
  }, [viewMode, loadData, loadParentData, refreshCount, invalidateChildren]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track pending updates for debouncing
  const pendingRefreshRef = useRef(null);
  const updatedAsinIdsRef = useRef(new Set());

  useEffect(() => {
    if (!socket) return;

    socket.on('scrape_progress', (data) => {
      setScrapeProgress(data);
      if (data.status === 'Complete') {
        setTimeout(() => {
          setScrapeProgress(null);
          loadData(pagination.page);
        }, 3000);
      }
    });

    // BATCH UPDATES: Collect all updated ASIN IDs and refresh once
    socket.on('scrape_data_ingested', (data) => {
      // If we're already handling a batch complete event, we might want to skip individual ones
      // But for real-time feel, we keep the debounce
      updatedAsinIdsRef.current.add(data.asinCode);

      // Clear existing timeout
      if (pendingRefreshRef.current) clearTimeout(pendingRefreshRef.current);

      // Wait 3 seconds for more updates, then refresh once
      pendingRefreshRef.current = setTimeout(() => {
        console.log(`📬 Batch refresh: Updating table after ${updatedAsinIdsRef.current.size} ASINs changed via socket`);
        updatedAsinIdsRef.current.clear();
        loadData(pagination.page);
        pendingRefreshRef.current = null;
      }, 3000); // Increased batch window to 3 seconds for stability
    });

    socket.on('scrape_batch_complete', (data) => {
      console.log(`📬 Batch update: ${data.count} ASINs processed for seller ${data.sellerId}`);
      // Refresh the table once for the entire batch
      loadData(pagination.page);
    });

    socket.on('repair_job_progress', (data) => {
      console.log('🛠️ Repair progress:', data);
      setRepairStatus({ running: true, ...data });
    });

    socket.on('repair_job_finished', (data) => {
      console.log('✅ Repair finished:', data);
      setRepairStatus(null);
      message.info(`Data repair completed! Processed: ${data.processed}, Failed: ${data.failed}`);
      loadData();
    });

    // Live Sync events - auto-refresh ASIN data with toast notifications
    socket.on('ASINS_UPDATED', (data) => {
      console.log('⚡ ASINS_UPDATED received:', data);
      loadData(pagination.page);
    });

    // These events carry invalidation hints, not authorized result counts or
    // proof that every item completed. Read the current scoped catalog again.
    const refreshLiveData = () => loadData(pagination.page, pagination.limit);
    socket.on('liveSync:completed', refreshLiveData);
    socket.on('liveSyncAll:completed', refreshLiveData);

    socket.on('SELLERS_UPDATED', (data) => {
      console.log('📡 Sellers updated:', data);
      loadData(pagination.page);
    });

    return () => {
      socket.off('scrape_progress');
      socket.off('scrape_data_ingested');
      socket.off('scrape_batch_complete');
      socket.off('repair_job_progress');
      socket.off('repair_job_finished');
      socket.off('ASINS_UPDATED');
      socket.off('liveSync:completed', refreshLiveData);
      socket.off('liveSyncAll:completed', refreshLiveData);
      socket.off('SELLERS_UPDATED');
      if (pendingRefreshRef.current) clearTimeout(pendingRefreshRef.current);
    };
  }, [socket, loadData, pagination.page, pagination.limit]);

  const fetchSellerDropdownData = useCallback(async (page = 1, search = '') => {
    try {
      const params = { page, limit: 1000, search };
      if (effectiveMarketplaceFilter && effectiveMarketplaceFilter !== 'all') {
        params.marketplace = effectiveMarketplaceFilter;
      }
      const response = await sellerApi.getAll(params);
      if (response.success) {
        return {
          data: response.data.sellers || [],
          hasMore: response.data.pagination.page < response.data.pagination.totalPages
        };
      }
      return { data: [], hasMore: false };
    } catch (err) {
      console.error('Error fetching sellers for dropdown:', err);
      return { data: [], hasMore: false };
    }
  }, [effectiveMarketplaceFilter]);

  const appliedFilterCount = Object.values(appliedFilters).filter(v =>
    v !== '' && (!Array.isArray(v) || v.length > 0)
  ).length;
  const stagedFilterCount = Object.keys(filters).filter(key => (
    JSON.stringify(filters[key]) !== JSON.stringify(appliedFilters[key])
  )).length;
  const kpis = useMemo(() => {
    if (stats) {
      const reviewChange = stats.reviewAnalysis?.currentVsPreviousChange || 0;
      const reviewTrend = reviewChange >= 0 ? '↑' : '↓';
      const reviewColor = reviewChange >= 0 ? 'var(--text-success)' : 'var(--text-danger)';
      const bestSeller = stats.bestSellingAsins?.[0];

      // Compute derived values not directly in API response
      const totalNum = Number(stats.total) || 0;
      const activeNum = Number(stats.active) || 0;
      const uniqueParents = Number(stats.uniqueParents) || 1;
      const totalReviews = Number(stats.totalReviews) || 0;
      const avgReviewsPerParent = uniqueParents > 0 ? Math.round(totalReviews / uniqueParents) : 0;
      const avgPriceNum = parseFloat(stats.avgPrice) || 0;
      const avgLqsNum = parseFloat(stats.avgLQS) || 0;

      return [
        {
          label: 'ALL ASINS', value: totalNum.toLocaleString(), color: 'var(--text-brand)', icon: <Package size={14} />,
          sub: `${uniqueParents} parent groups`
        },
        {
          label: 'ACTIVE ASINS', value: activeNum.toLocaleString(), color: 'var(--text-success)', icon: <Activity size={14} />,
          sub: `${totalNum - activeNum} inactive`
        },
        {
          label: 'TOTAL REVIEWS',
          value: totalReviews.toLocaleString(),
          color: 'var(--color-secondary)',
          icon: <Star size={14} />,
          sub: `Avg ${avgReviewsPerParent.toLocaleString()}/parent`,
          onClick: () => { setShowAllRatingHistory(true); }
        },
        {
          label: 'AVG RATING',
          value: `${stats.avgRating || '0.00'} ★`,
          color: 'var(--text-warning)',
          icon: <Trophy size={14} />,
          sub: `${stats.above4Star || 0} above 4★`,
          onClick: () => { setShowAllRatingHistory(true); }
        },
        {
          label: 'BEST SELLER',
          value: bestSeller ? `#${(bestSeller.BSR || bestSeller.bsr || 0).toLocaleString()}` : '-',
          sub: bestSeller?.AsinCode || bestSeller?.asinCode || '',
          color: 'var(--text-brand)',
          icon: <Award size={14} />,
          onClick: () => { setShowAllBsrHistory(true); }
        },
        {
          label: 'AVG PRICE',
          value: '₹' + avgPriceNum.toLocaleString(),
          color: 'var(--color-secondary)',
          icon: <IndianRupee size={14} />,
          onClick: () => { setShowAllPriceHistory(true); }
        },
        {
          label: 'AVG LQS',
          value: avgLqsNum.toFixed(1) + '%',
          color: 'var(--color-secondary)',
          icon: <Sparkles size={14} />
        },
        {
          label: 'REVIEWS (7D)',
          value: `${reviewTrend} ${Math.abs(reviewChange)}%`,
          color: reviewColor,
          icon: <TrendingUp size={14} />,
          sub: `${stats.reviewAnalysis?.currentWeek || 0} vs ${stats.reviewAnalysis?.previousWeek || 0}`
        },
      ];
    }

    // Fallback when stats not available
    const total = asins?.length || 0;
    return [
      { label: 'ALL ASINS', value: total.toLocaleString(), color: 'var(--text-brand)', icon: <Package size={14} /> },
      { label: 'ACTIVE', value: asins.filter(a => a.status === 'Active').length, color: 'var(--text-success)', icon: <Activity size={14} /> },
    ];
  }, [asins, stats]);


  const handleSync = useCallback(async () => {
    if (!newAsin.trim()) {
      message.warning('Please enter at least one ASIN');
      return;
    }

    if (!selectedSellerId) {
      message.warning('Please select a target seller association first.');
      return;
    }

    setSyncing(true);
    try {
      const asinList = newAsin.split(/[,\s]+/).map(a => a.trim().toUpperCase()).filter(a => a.length > 0);

      if (asinList.length === 0) {
        message.warning('No valid ASINs found.');
        setSyncing(false);
        return;
      }

      const asinsPayload = asinList.map(code => ({
        asinCode: code,
        status: 'Active',
        sellerId: selectedSellerId
      }));

      // Call the bulk API method
      const result = await asinApi.createBulk(asinsPayload);

      // Refresh list
      await loadData();

      const created = result.createdCount ?? 0;
      if (created) message.success(`Added ${created} ASIN(s) to the tracking pool.`);
      if (result.skipped) message.warning(`${result.skipped} skipped: ${result.errors?.slice(0,3).map(r=>r.asin + ": " + r.reason).join("; ") || "Review identifiers."}`);
      setNewAsin('');
      setSelectedSellerId('');
      setShowAddModal(false);

    } catch (error) {
      console.error('Failed to add ASINs:', error);
      message.error('Failed to add ASINs: ' + error.message);
    } finally {
      setSyncing(false);
    }
  }, [newAsin, loadData, selectedSellerId]);

  const handleIndividualScrape = async (asinId) => {
    if (!hasPermission('scraping_manage')) return;
    try {
      setScrapingIds(prev => new Set(prev).add(asinId));
      const result = await admitAsinScrape({
        ids: [asinId], rows: asins, startBulkScrape: scraperApi.startBulkScrape,
      });
      if (!result.receipts.length) throw new Error(result.errors[0] || 'Scrape request unavailable.');
      message.info(describeScrapeReceipt(result.receipts[0]).message);
      loadData();
    } catch (err) {
      console.error('Scrape failed:', err);
      message.error('Failed to start scraping: ' + err.message);
    } finally {
      setScrapingIds(prev => {
        const newSet = new Set(prev);
        newSet.delete(asinId);
        return newSet;
      });
    }
  };

  const handleDeleteAsin = async (asinId) => {
    const confirmed = await new Promise(resolve => {
      Modal.confirm({ title: 'Confirm', content: 'Are you sure you want to completely delete this ASIN from the database? This action cannot be undone.', onOk: () => resolve(true), onCancel: () => resolve(false) });
    });
    if (!confirmed) return;
    try {
      setSyncing(true);
      await asinApi.delete(asinId);
      message.success('✅ ASIN deleted successfully from the database.');
      loadData();
    } catch (err) {
      console.error('Delete failed:', err);
      message.error('Failed to delete ASIN: ' + err.message);
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleAsinStatus = async (asinId, currentStatus) => {
    try {
      const newStatus = currentStatus === 'Active' ? 'Paused' : 'Active';
      await asinApi.update(asinId, { status: newStatus });
      message.success(`ASIN ${newStatus === 'Active' ? 'activated' : 'deactivated'} successfully.`);
      loadData();
    } catch (error) {
      console.error('Failed to toggle ASIN status:', error);
      message.error('Failed to toggle status: ' + error.message);
    }
  };

  const handleBulkScrape = async () => {
    const ids = asins.filter(row => !row._isParent && !row._isChildLoading).map(row => row._id || row.Id || row.id).filter(Boolean);
    if (!hasPermission('scraping_manage') || (!canScrapeAll && !ids.length)) return;
    const confirmed = await new Promise(resolve => {
      Modal.confirm({
        title: canScrapeAll ? 'Scrape all eligible sellers?' : 'Scrape this page?',
        content: canScrapeAll ? 'This submits catalog scrapes for all eligible sellers, including records outside the current filters.' : `Request a catalog scrape for ${ids.length} records shown on this page?`,
        okText: canScrapeAll ? 'Scrape all sellers' : 'Scrape shown records', onOk: () => resolve(true), onCancel: () => resolve(false),
      });
    });
    if (!confirmed) return;
    try {
      setSyncing(true);
      if (canScrapeAll) {
        const result = describeGlobalScrape(await marketSyncApi.syncAll());
        message[result.warning ? 'warning' : 'info'](result.message);
      } else {
        const result = await admitAsinScrape({ ids, rows: asins, startBulkScrape: scraperApi.startBulkScrape });
        message[result.unconfirmedIds.length ? 'warning' : 'info'](`Scrape accepted for ${result.acceptedIds.length} of ${ids.length} records. ${result.errors[0] || ''}`.trim());
      }
      await loadData(pagination.page, pagination.limit);
    } catch (error) {
      message.error(error.message || 'The scrape request could not be verified.');
    } finally {
      setSyncing(false);
    }
  };

  const handleBulkSyncSelected = async () => {
    const selectedAsinIds = Array.from(selectedIds);
    if (selectedAsinIds.length === 0) return;

    const confirmed = await new Promise(resolve => {
      Modal.confirm({ title: 'Confirm', content: `Force-sync and refresh data for the ${selectedAsinIds.length} selected ASINs?`, onOk: () => resolve(true), onCancel: () => resolve(false) });
    });
    if (!confirmed) return;

    try {
      setSyncing(true);
      setScrapingIds(prev => new Set([...prev, ...selectedAsinIds]));
      const result = await admitAsinScrape({
        ids: selectedAsinIds, rows: asins,
        startBulkScrape: scraperApi.startBulkScrape,
      });
      setSelectedIds(previous => retainUnconfirmedSelection(previous, result.acceptedIds));
      const accepted = result.acceptedIds.length, unconfirmed = result.unconfirmedIds.length;
      const content = `Sync accepted for ${accepted} of ${selectedAsinIds.length} selected ASINs.`
        + (unconfirmed ? ` ${unconfirmed} remain selected because acceptance was not confirmed. ${result.errors[0] || ''}` : ' Check recorded progress in Scraper jobs.');
      message[unconfirmed ? 'warning' : 'info']({ content, duration: 6 });
      await loadData(pagination.page, pagination.limit);
    } catch (err) {
      console.error('Selected sync failed:', err);
      message.error('Sync acceptance could not be confirmed: ' + err.message);
    } finally {
      setSyncing(false);
      setScrapingIds(new Set());
    }
  };

  /**
   * Live Sync (Amazon Creators API) for an explicit set of ASINs.
   *
   * This is different from the scraper "Sync": it pulls structured catalog data
   * (price, BSR, rating, availability, ...) straight from the Amazon Creators
   * API, paced account-wide by the shared rate gate. Admission returns a
   * durable receipt per seller. Socket events only invalidate catalog reads.
   */
  const runLiveSync = async (asinIds, label) => {
    if (!asinIds.length) {
      message.warning('Please select at least one ASIN.');
      return;
    }

    const confirmed = await new Promise(resolve => {
      Modal.confirm({
        title: 'Live Sync',
        content: `Live-sync ${asinIds.length} ASIN(s) ${label} from the Amazon Creators API? This runs in the background and updates price, BSR, rating and stock.`,
        okText: 'Start Live Sync',
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!confirmed) return;

    try {
      setLiveSyncing(true);
      const result = await admitAsinLiveSync({ ids: asinIds, rows: asins, syncAsinsLive: marketSyncApi.syncAsinsLive });
      if (label === 'selected') setSelectedIds(previous => retainUnconfirmedSelection(previous, result.acceptedIds));
      const accepted = result.acceptedIds.length, unconfirmed = result.unconfirmedIds.length;
      const content = `Live sync accepted for ${accepted} of ${asinIds.length} ASINs across ${result.receipts.length} sellers.`
        + (unconfirmed ? ` ${unconfirmed} ${label === 'selected' ? 'remain selected' : 'were not confirmed'}. ${result.errors[0] || ''}` : ' Check recorded live sync status in Sellers.');
      message[unconfirmed ? 'warning' : 'info']({ content, duration: 6 });
    } catch (err) {
      console.error('Live sync failed:', err);
      message.error('Live sync acceptance could not be confirmed: ' + err.message);
    } finally {
      setLiveSyncing(false);
    }
  };

  const handleLiveSyncSelected = () => {
    runLiveSync(Array.from(selectedIds), 'selected');
  };

  const handleLiveSyncAll = () => {
    // Live sync operates on the ASIN ids currently rendered in the grid.
    const ids = asins.map(a => a._id || a.Id).filter(Boolean);
    runLiveSync(ids, 'shown in this view');
  };

  const renderRatingBreakdown = (breakdown) => {
    if (!breakdown || (!breakdown.fiveStar && !breakdown.fourStar && !breakdown.threeStar && !breakdown.twoStar && !breakdown.oneStar)) {
      return <span style={{ color: 'var(--text-muted)' }}>-</span>;
    }

    // Mini horizontal bar chart showing star distribution
    const stars = [
      { key: 'fiveStar', label: '5', color: 'var(--text-success)' },
      { key: 'fourStar', label: '4', color: '#84cc16' },
      { key: 'threeStar', label: '3', color: '#eab308' },
      { key: 'twoStar', label: '2', color: 'var(--text-warning)' },
      { key: 'oneStar', label: '1', color: 'var(--text-danger)' }
    ];

    return (
      <div className="d-flex flex-column gap-1" style={{ width: '100px' }}>
        {stars.map(star => {
          const pct = breakdown[star.key] || 0;
          return (
            <div key={star.key} className="d-flex align-items-center gap-1">
              <span className="text-muted" style={{ fontSize: '0.6rem', width: '12px', textAlign: 'right' }}>{star.label}</span>
              <svg width="8" height="8" viewBox="0 0 24 24" fill="#fbbf24" stroke="none"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
              <div style={{ flex: 1, height: '5px', backgroundColor: 'var(--bg-active)', borderRadius: '3px', overflow: 'hidden' }}>
                <div style={{ width: `${pct}%`, height: '100%', backgroundColor: star.color, borderRadius: '3px', transition: 'width 0.3s' }} />
              </div>
              <span style={{ fontSize: '9px', color: 'var(--text-secondary)', width: '22px', textAlign: 'right' }}>{pct}%</span>
            </div>
          );
        })}
      </div>
    );
  };

  // Collapsible Section Component - Zinc Redesign
  const CollapsibleSection = ({ title, icon: Icon, isOpen, onToggle, children, badge }) => (
    <div className="bg-white border border-zinc-200 rounded-4 shadow-sm mb-4 overflow-hidden">
      <div
        onClick={onToggle}
        className={`px-4 py-3 d-flex align-items-center justify-content-between cursor-pointer ${styles.transitionAll}`}
        style={{ background: isOpen ? '#fff' : '#fcfcfc', borderBottom: isOpen ? '1px solid var(--bg-secondary)' : 'none' }}
      >
        <div className="d-flex align-items-center gap-3">
          <div className="d-flex align-items-center justify-content-center rounded-2" style={{
            width: '28px', height: '28px',
            background: 'var(--bg-secondary)', color: 'var(--text-muted)'
          }}>
            <Icon size={14} />
          </div>
          <span className="smallest fw-bold text-zinc-900 text-uppercase tracking-wider">
            {title}
          </span>
          {badge && (
            <span className="badge rounded-pill bg-zinc-900 text-white smallest px-2">
              {badge}
            </span>
          )}
        </div>
        <div className="text-zinc-400">
          {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </div>
      </div>
      {isOpen && <div className="p-4" style={{ background: '#fff' }}>{children}</div>}
    </div>
  );

  if (!initialLoadComplete && loading && asins.length === 0 && parentData.length === 0) {
    return <AsinManagerSkeleton />;
  }

  if (error && !loading && (viewMode === "parent" ? parentData : asins).length === 0) {
    return (
      <AsinErrorState
        message={error}
        scopeLabel={viewMode === 'parent' ? 'parent groups in the current scope' : 'ASINs in the current scope'}
        onRetry={viewMode === "parent" ? () => loadParentData(parentPagination.page, parentPagination.limit) : retry}
      />
    );
  }

  const thStyle = {
    fontSize: 'var(--bc-text-2xs)',
    fontWeight: 700,
    textTransform: 'uppercase',
    letterSpacing: '0.04em',
    color: 'var(--bc-text-secondary)',
    padding: 'var(--asin-head-pad-y) var(--asin-head-pad-x)',
    background: 'var(--bc-surface-muted)',
    position: 'sticky',
    top: 0,
    borderBottom: '1px solid var(--bc-border-subtle)',
    whiteSpace: 'nowrap',
    borderRight: '1px solid var(--bc-border-subtle)',
    zIndex: 10
  };

  const tdStyle = {
    padding: 'var(--asin-row-pad-y) var(--asin-row-pad-x)',
    fontSize: 'var(--bc-text-sm)',
    borderBottom: '1px solid var(--bc-border-subtle)',
    verticalAlign: 'middle',
    color: 'var(--bc-text-body)',
    borderRight: '1px solid transparent',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums'
  };

  return (
    <div className={styles.pageContainer}>
      {loading && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999 }}>
          <LoadingIndicator type="line-simple" size="md" />
        </div>
      )}

      <AsinFilterDrawer
        isOpen={filterPanelOpen}
        onClose={handleCancelFilters}
        resetFilters={handleResetStagedFilters}
        appliedFilterCount={appliedFilterCount}
        filterOptionsLoading={filterOptionsLoading}
        filterOptionsError={filterOptionsError}
        loadFilterOptions={loadFilterOptions}
        filters={filters}
        setFilters={setFilters}
        filterOptions={filterOptions}
        tagSearch={tagSearch}
        setTagSearch={setTagSearch}
        handleApplyFilters={handleApplyFilters}
      />

      <div className="page-content asin-page-content asin-page-content--table-focus flex-grow-1 d-flex flex-column overflow-hidden px-3 pb-3" style={{ minHeight: 0 }}>
        <AsinWorkspaceHeader
          marketplaceLabel={marketplaceOptions.find(option => option.value === activeMarketplace)?.label || 'All marketplaces'}
          sellerLabel={selectedSeller ? (sellers.find(seller => seller._id === selectedSeller)?.name || 'Selected seller') : 'All sellers'}
          viewLabel={viewMode === 'parent' ? 'Parent groups' : 'ASIN records'}
          resultCount={viewMode === 'parent' ? parentPagination.total : pagination.total}
          appliedFilterCount={appliedFilterCount}
          appliedSearchQuery={appliedSearchQuery}
          loading={loading}
          operationLabel={repairStatus
            ? `Repairing data · ${repairStatus.processed || 0}/${repairStatus.total || 0}`
            : scrapeProgress
              ? `Refreshing data · ${scrapeProgress.processed || 0}/${scrapeProgress.total || 0}`
              : liveSyncing ? 'Live marketplace sync · running' : null}
        />

        <AsinSummary kpis={kpis} open={showDashboard} onToggle={() => setShowDashboard(value => !value)} />

        {repairStatus && (
          <AsinOperationStatus
            kind="repair"
            status={repairStatus.status === 'failed' ? 'failed' : 'running'}
            processed={repairStatus.processed}
            total={repairStatus.total}
            percentage={repairStatus.percentage}
          />
        )}

        {/* Alerts & Errors row */}
        {error && (
          <AsinErrorState
            compact
            message={error}
            hasStaleData={(viewMode === 'parent' ? parentData : asins).length > 0}
            scopeLabel={viewMode === 'parent' ? 'parent groups in the current scope' : 'ASINs in the current scope'}
            onRetry={viewMode === 'parent' ? () => loadParentData(parentPagination.page, parentPagination.limit) : retry}
          />
        )}

        {/* ELEVATED MODULE CONTAINER */}
        <div
          className="asin-results-panel bg-white shadow-sm rounded-4 overflow-hidden flex-grow-1 d-flex flex-column border border-light-subtle position-relative"
          aria-busy={loading}
          aria-label={viewMode === 'parent' ? 'Parent group data table' : 'ASIN data table'}
        >

          <AsinTableToolbar
            viewMode={viewMode}
            setViewMode={setViewMode}
            parentPagination={parentPagination}
            pagination={pagination}
            marketplaceOptions={marketplaceOptions}
            activeMarketplace={activeMarketplace}
            setMarketplaceFilter={setMarketplaceFilter}
            selectedSeller={selectedSeller}
            loadData={loadData}
            searchQuery={searchQuery}
            setSearchQuery={setSearchQuery}
            handleApplySearch={handleApplySearch}
            fetchSellerDropdownData={fetchSellerDropdownData}
            setSelectedSeller={setSelectedSeller}
            setShowAllBsrHistory={setShowAllBsrHistory}
            setShowAllRatingHistory={setShowAllRatingHistory}
            openRulesWorkspace={openRulesWorkspace}
            hasPermission={hasPermission}
            scrapeProgress={scrapeProgress}
            syncing={syncing}
            handleBulkScrape={handleBulkScrape}
            canScrapeAll={canScrapeAll}
            asins={asins}
            liveSyncing={liveSyncing}
            handleLiveSyncAll={handleLiveSyncAll}
            canManageGlobalCatalog={canManageGlobalCatalog}
            handleRunAutoTags={handleRunAutoTags}
            filterPanelOpen={filterPanelOpen}
            setFilterPanelOpen={setFilterPanelOpen}
            appliedFilterCount={appliedFilterCount}
            showColumnPanel={showColumnPanel}
            setShowColumnPanel={setShowColumnPanel}
            visibleColumns={visibleColumns}
            updateVisibleColumns={updateVisibleColumns}
            allColumns={allColumns}
            columnCategories={columnCategories}
            activePreset={activePreset}
            columnPresets={columnPresets}
            applyPreset={applyPreset}
            rowDensity={rowDensity}
            cycleRowDensity={cycleRowDensity}
            DENSITY_LABELS={DENSITY_LABELS}
            expandedCount={expandedCount}
            collapseAll={collapseAll}
            loading={loading}
            handleRecalculateLQS={handleRecalculateLQS}
            user={user}
            setShowExportModal={setShowExportModal}
            setShowBulkImportModal={setShowBulkImportModal}
            setShowAddModal={setShowAddModal}
          />

          <AsinTriageBar appliedFilters={appliedFilters} onToggle={toggleTriageFilter} />

          <AsinSelectionBar
            selectedCount={selectedIds.size}
            canManage={hasPermission('asinmanager_manage')}
            onOpenTags={() => setShowBulkTagsModal(true)}
            onMarkDispute={() => handleBulkPriceDispute(true)}
            onResolveDispute={() => handleBulkPriceDispute(false)}
            onRefreshCatalog={handleBulkSyncSelected}
            refreshing={syncing}
            onLiveSync={handleLiveSyncSelected}
            liveSyncing={liveSyncing}
            onClear={clearSelection}
          />

          <AsinScopeSummary
            marketplaceLabel={marketplaceOptions.find(option => option.value === activeMarketplace)?.label || 'All marketplaces'}
            sellerLabel={selectedSeller ? (sellers.find(s => s._id === selectedSeller)?.name || 'Selected seller') : 'All sellers'}
            viewLabel={viewMode === 'parent' ? 'Parent groups' : 'ASIN records'}
            resultCount={viewMode === 'parent' ? parentPagination.total : pagination.total}
            appliedFilters={appliedFilters}
            appliedSearchQuery={appliedSearchQuery}
            selectedSeller={selectedSeller}
            sellerName={sellers.find(s => s._id === selectedSeller)?.name}
            selectedCount={selectedIds.size}
            stagedFilterCount={stagedFilterCount}
            hasStagedSearch={searchQuery !== appliedSearchQuery}
            onClearFilter={key => removeAppliedFilter(key)}
            onClearTag={tag => removeAppliedFilter('selectedTags', tag)}
            onClearSearch={() => { setAppliedSearchQuery(''); setSearchQuery(''); }}
            onClearSeller={() => { setSelectedSeller(''); clearSelection(); }}
            onClearAll={resetAllFilters}
            onOpenFilters={() => setFilterPanelOpen(true)}
          />

          <div className="asin-table-guidance" role="note">
            <span className="asin-table-guidance__primary">
              <Table size={14} aria-hidden="true" />
              Identity and actions stay pinned while metrics scroll horizontally.
            </span>
            <span className="asin-table-guidance__meta">
              <Activity size={13} aria-hidden="true" />
              Collapsed trend groups show the latest available value ({latestTrendDateLabel}); expand them for history.
            </span>
          </div>

          {/* Scrollable Table Container */}
          <div className={`asin-grid-scroll asin-grid-scroll--${rowDensity}`}>
            <table
              className="asin-grid"
              aria-label={viewMode === 'parent' ? 'Parent group catalog table' : 'ASIN catalog table'}
              style={{ width: 'max-content', minWidth: '100%', tableLayout: 'fixed' }}
            >
              <thead style={{ position: 'sticky', top: 0, zIndex: 20 }}>
                <tr>
                  {isVisible('checkbox') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '40px', left: 0, zIndex: 22, background: 'var(--bg-secondary)', textAlign: 'center', borderBottom: '2px solid var(--border-light)' }}>
                      <input
                        type="checkbox"
                        checked={selectableRows.length > 0 && selectableRows.every(a => selectedIds.has(a._id))}
                        onChange={handleToggleSelectAll}
                        aria-label="Select all ASINs on this page"
                        style={{ cursor: 'pointer', width: '14px', height: '14px' }}
                      />
                    </th>
                  )}
                  {isVisible('asinCode') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '110px', left: isVisible('checkbox') ? '40px' : '0px', zIndex: 21, background: 'var(--bg-secondary)', borderRight: '1px solid var(--border-light)', borderBottom: '2px solid var(--border-light)' }}>
                      {renderSortableHeader(effectiveMarketplaceFilter === 'ajio' ? 'JIOCODE' : 'ASIN ID', 'asinCode')}
                    </th>
                  )}
                  {isVisible('releaseDate') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '85px', textAlign: 'center', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-light)' }}>
                      {renderSortableHeader('RELEASED', 'releaseDate', 'center')}
                    </th>
                  )}
                  {isVisible('parentAsin') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '110px', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-light)' }}>
                      {renderSortableHeader('PARENT ASIN', 'parentAsin')}
                    </th>
                  )}
                  {isVisible('sellerBrand') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '115px', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-light)' }}>
                      {renderSortableHeader('SELLER / BRAND', 'sellerBrand')}
                    </th>
                  )}
                  {isVisible('sku') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '95px', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-light)' }}>
                      {renderSortableHeader('SKU', 'sku')}
                    </th>
                  )}
                  {isVisible('title') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '220px', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-light)' }}>
                      {renderSortableHeader('PRODUCT TITLE', 'title')}
                    </th>
                  )}
                  {isVisible('category') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '135px', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-light)' }}>
                      {renderSortableHeader('CATEGORY', 'category')}
                    </th>
                  )}
                  {isVisible('tags') && <th rowSpan={2} style={{ ...thStyle, width: '100px', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-light)' }}>TAGS</th>}

                  {/* ===== DEAL & MANUFACTURER COLUMNS (Slate Palette) ===== */}
                  {isVisible('manufacturer') && <th rowSpan={2} style={{ ...thStyle, width: '120px', textAlign: 'left', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>MANUFACTURER</th>}
                  {isVisible('availabilityStatus') && <th rowSpan={2} style={{ ...thStyle, width: '100px', textAlign: 'center', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>AVAILABILITY</th>}

                  {isVisible('ads') && <th rowSpan={2} style={{ ...thStyle, width: '60px', textAlign: 'center', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>ADS</th>}
                  {isVisible('ads') && <th rowSpan={2} style={{ ...thStyle, width: '50px', textAlign: 'center' }}>GMS</th>}
                  {visibleOrdersCount > 0 && (
                    <th
                      rowSpan={ordersExpanded ? 1 : 2}
                      colSpan={ordersExpanded ? (availableMonths.length + 1) : 1}
                      style={{ ...thStyle, background: 'var(--bg-secondary)', textAlign: 'center', borderBottom: '2px solid var(--border-medium)', transition: 'all 0.3s ease' }}
                    >
                      <div className="d-flex align-items-center justify-content-center gap-1" style={{ fontSize: '10px', fontWeight: 600 }}>
                        {ordersExpanded ? (
                          <span>ORDERS</span>
                        ) : (
                          renderSortableHeader('ORDERS', 'totalOrders', 'center')
                        )}
                        <button
                          onClick={(e) => { e.stopPropagation(); setOrdersExpanded(!ordersExpanded); }}
                          className="asin-grid__group-toggle btn btn-sm p-0 d-inline-flex align-items-center justify-content-center ms-1"

                          aria-expanded={ordersExpanded}
                          aria-label={ordersExpanded ? "Collapse monthly orders" : "Expand monthly orders"}
                          title={ordersExpanded ? "Collapse to Total" : "Expand to Monthly Orders"}
                        >
                          {ordersExpanded ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                        </button>
                      </div>
                    </th>
                  )}
                  {isVisible('dealBadge') && <th rowSpan={2} style={{ ...thStyle, width: '80px', textAlign: 'center', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>DEAL</th>}
                  {isVisible('dealStartTime') && <th rowSpan={2} style={{ ...thStyle, width: '90px', textAlign: 'center', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>DEAL START</th>}
                  {isVisible('dealEndTime') && <th rowSpan={2} style={{ ...thStyle, width: '90px', textAlign: 'center', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>DEAL END</th>}
                  {isVisible('dealAccessType') && <th rowSpan={2} style={{ ...thStyle, width: '80px', textAlign: 'center', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>DEAL TYPE</th>}
                  {isVisible('currentBuybox') && <th rowSpan={2} style={{ ...thStyle, width: '140px', textAlign: 'left', background: 'var(--bg-secondary)', borderBottom: '2px solid var(--border-medium)' }}>BUYBOX</th>}

                  {/* ===== PRICE COLUMNS (MRP, Price, Dispute, Price Trend) (Indigo Palette) ===== */}
                  {isVisible('mrp') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '85px', textAlign: 'right' }}>
                      {renderSortableHeader('MRP', 'mrp', 'right')}
                    </th>
                  )}
                  {isVisible('price') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '85px', textAlign: 'right' }}>
                      {renderSortableHeader(effectiveMarketplaceFilter === 'ajio' ? 'PRICE' : 'CHANNEL PRICE', 'uploadedPrice', 'right')}
                    </th>
                  )}
                  {isVisible('discountPercentage') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '85px', textAlign: 'center' }}>
                      {renderSortableHeader('DISCOUNT %', 'discountPercentage', 'center')}
                    </th>
                  )}
                  {isVisible('priceDispute') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '85px', textAlign: 'center' }}>
                      {renderSortableHeader('DISPUTE', 'priceDispute', 'center')}
                    </th>
                  )}
                  {visiblePriceTrendCount > 0 && (
                    <th colSpan={visiblePriceTrendCount}
                      style={{ ...thStyle, textAlign: 'center', transition: 'all 0.3s ease' }}>
                      <div className="d-flex align-items-center justify-content-center gap-1" style={{ fontSize: '10px', fontWeight: 600 }}>
                        <span>{priceTrendExpanded ? 'Price Trend' : 'Price'}</span>
                        <button
                          onClick={(e) => { e.stopPropagation(); setPriceTrendExpanded(!priceTrendExpanded); }}
                          className="asin-grid__group-toggle btn btn-sm p-0 d-inline-flex align-items-center justify-content-center"

                          aria-expanded={priceTrendExpanded}
                          aria-label={priceTrendExpanded ? "Collapse price history" : "Expand price history"}
                          title={priceTrendExpanded ? "Collapse to Latest" : "Expand to 7 Days"}
                        >
                          {priceTrendExpanded ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                        </button>
                      </div>
                    </th>
                  )}

                  {isVisible('mainBsr') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '90px', textAlign: 'center', transition: 'all 0.3s ease' }}>
                      {renderSortableHeader('MAIN BSR', 'bsr', 'center')}
                    </th>
                  )}
                  {isVisible('subBsr') && <th rowSpan={2} style={{ ...thStyle, width: '110px', transition: 'all 0.3s ease' }}>SUB BSR</th>}
                  {isVisible('bsrTrendStatus') && <th rowSpan={2} style={{ ...thStyle, width: '75px', textAlign: 'center', transition: 'all 0.3s ease' }}>BSR TR</th>}
                  {visibleBsrTrendCount > 0 && (
                    <th colSpan={visibleBsrTrendCount}
                      style={{ ...thStyle, textAlign: 'center', transition: 'all 0.3s ease' }}>
                      <div className="d-flex align-items-center justify-content-center gap-1" style={{ fontSize: '10px', fontWeight: 600 }}>
                        <span>{bsrTrendExpanded ? 'SUB-BSR TREND' : 'Sub BSR'}</span>
                        <button
                          onClick={(e) => { e.stopPropagation(); setBsrTrendExpanded(!bsrTrendExpanded); }}
                          className="asin-grid__group-toggle btn btn-sm p-0 d-inline-flex align-items-center justify-content-center"

                          aria-expanded={bsrTrendExpanded}
                          aria-label={bsrTrendExpanded ? "Collapse BSR history" : "Expand BSR history"}
                          title={bsrTrendExpanded ? "Collapse to Latest" : "Expand to 7 Days"}
                        >
                          {bsrTrendExpanded ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                        </button>
                      </div>
                    </th>
                  )}

                  {/* ===== RATING COLUMNS (Amber Palette) ===== */}
                  {isVisible('rating') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '60px', textAlign: 'center', transition: 'all 0.3s ease' }}>
                      {renderSortableHeader('RT', 'rating', 'center')}
                    </th>
                  )}
                  {isVisible('reviewCount') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '65px', textAlign: 'center', transition: 'all 0.3s ease' }}>
                      {renderSortableHeader('CNT', 'reviewCount', 'center')}
                    </th>
                  )}
                  {isVisible('ratingBreakdown') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '120px', textAlign: 'center', transition: 'all 0.3s ease', fontSize: '10px', fontWeight: 600 }}>
                      DISTRIBUTION
                    </th>
                  )}
                  {isVisible('ratingTrendStatus') && <th rowSpan={2} style={{ ...thStyle, width: '75px', textAlign: 'center', transition: 'all 0.3s ease' }}>RATING TR</th>}
                  {visibleRatingTrendCount > 0 && (
                    <th colSpan={visibleRatingTrendCount}
                      style={{ ...thStyle, textAlign: 'center', transition: 'all 0.3s ease' }}>
                      <div className="d-flex align-items-center justify-content-center gap-1" style={{ fontSize: '10px', fontWeight: 600 }}>
                        <span>{ratingTrendExpanded ? 'RATING TREND' : 'RT'}</span>
                        <button
                          onClick={(e) => { e.stopPropagation(); setRatingTrendExpanded(!ratingTrendExpanded); }}
                          className="asin-grid__group-toggle btn btn-sm p-0 d-inline-flex align-items-center justify-content-center"

                          aria-expanded={ratingTrendExpanded}
                          aria-label={ratingTrendExpanded ? "Collapse rating history" : "Expand rating history"}
                          title={ratingTrendExpanded ? "Collapse to Latest" : "Expand to 7 Days"}
                        >
                          {ratingTrendExpanded ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                        </button>
                      </div>
                    </th>
                  )}
                  {isVisible('reviewCount') && <th rowSpan={2} style={{ ...thStyle, width: '75px', textAlign: 'center', transition: 'all 0.3s ease' }} title="Reviews Trend Status">REV TR</th>}
                  {visibleReviewTrendCount > 0 && (
                    <th colSpan={visibleReviewTrendCount}
                      style={{ ...thStyle, textAlign: 'center', transition: 'all 0.3s ease' }}>
                      <div className="d-flex align-items-center justify-content-center gap-1" style={{ fontSize: '10px', fontWeight: 600 }}>
                        <span>{reviewTrendExpanded ? 'REVIEWS TREND' : 'REV'}</span>
                        <button
                          onClick={(e) => { e.stopPropagation(); setReviewTrendExpanded(!reviewTrendExpanded); }}
                          className="asin-grid__group-toggle btn btn-sm p-0 d-inline-flex align-items-center justify-content-center"

                          aria-expanded={reviewTrendExpanded}
                          aria-label={reviewTrendExpanded ? "Collapse review history" : "Expand review history"}
                          title={reviewTrendExpanded ? "Collapse to Latest" : "Expand to 7 Days"}
                        >
                          {reviewTrendExpanded ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                        </button>
                      </div>
                    </th>
                  )}

                  {/* ===== VISUALS & CONTENT COLUMNS (Video, Images, Bullet Points, A+) (Pink Palette) ===== */}
                  {isVisible('video') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '65px', textAlign: 'center', transition: 'all 0.3s ease' }} title="Video Present">
                      {renderSortableHeader('Video', 'videoCount', 'center')}
                    </th>
                  )}
                  {isVisible('imagesCount') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '55px', textAlign: 'center', transition: 'all 0.3s ease' }}>
                      {renderSortableHeader('IMG', 'imagesCount', 'center')}
                    </th>
                  )}
                  {visibleImageTrendCount > 0 && (
                    <th colSpan={visibleImageTrendCount}
                      style={{ ...thStyle, textAlign: 'center', transition: 'all 0.3s ease' }}>
                      <div className="d-flex align-items-center justify-content-center gap-1" style={{ fontSize: '10px', fontWeight: 600 }}>
                        <span>{imageTrendExpanded ? 'IMG TREND' : 'IMG'}</span>
                        <button
                          onClick={(e) => { e.stopPropagation(); setImageTrendExpanded(!imageTrendExpanded); }}
                          className="asin-grid__group-toggle btn btn-sm p-0 d-inline-flex align-items-center justify-content-center"

                          aria-expanded={imageTrendExpanded}
                          aria-label={imageTrendExpanded ? "Collapse image history" : "Expand image history"}
                          title={imageTrendExpanded ? "Collapse to Latest" : "Expand to 7 Days"}
                        >
                          {imageTrendExpanded ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                        </button>
                      </div>
                    </th>
                  )}
                  {isVisible('bulletPoints') && <th rowSpan={2} style={{ ...thStyle, width: '35px', textAlign: 'center' }}>B</th>}
                  {isVisible('hasAplus') && (
                    <th rowSpan={2} style={{ ...thStyle, width: '55px', textAlign: 'center' }}>
                      {renderSortableHeader('A+', 'hasAplus', 'center')}
                    </th>
                  )}
                  {isVisible('aplusDays') && <th rowSpan={2} style={{ ...thStyle, width: '50px', textAlign: 'center' }}>A+ DAYS</th>}
                  <th rowSpan={2} style={{
                    ...thStyle,
                    width: '60px',
                    textAlign: 'center',
                    background: 'var(--bg-secondary)',
                    position: 'sticky',
                    right: 0,
                    zIndex: 25,
                    borderLeft: '1px solid var(--border-light)',
                    borderBottom: '2px solid var(--border-light)'
                  }}>
                    ACTIONS
                  </th>
                </tr>

                <tr>
                  {/* Orders Expanded Monthly Columns */}
                  {ordersExpanded && isVisible('totalOrders') && availableMonths.map((month, idx) => (
                    <th key={`ord-m-${idx}`} style={{
                      ...thStyle,
                      ...getTransitionStyle(ordersExpanded, idx, availableMonths.length + 1, '70px'),
                      fontSize: 9,
                      textAlign: 'center',
                      background: 'var(--bg-secondary)',
                      color: 'var(--text-secondary)'
                    }}>
                      <div style={{
                        width: ordersExpanded ? 'auto' : '0px',
                        overflow: 'hidden',
                        transition: 'all 0.3s ease'
                      }}>
                        {formatMonthHeader(month)}
                      </div>
                    </th>
                  ))}
                  {ordersExpanded && isVisible('totalOrders') && (
                    <th style={{
                      ...thStyle,
                      ...getTransitionStyle(ordersExpanded, availableMonths.length, availableMonths.length + 1, '70px'),
                      fontSize: 9,
                      textAlign: 'center',
                      background: 'var(--bg-secondary)',
                      fontWeight: 800,
                      color: 'var(--text-secondary)'
                    }}>
                      <div style={{
                        width: ordersExpanded ? 'auto' : '0px',
                        overflow: 'hidden',
                        transition: 'all 0.3s ease'
                      }}>
                        TOTAL
                      </div>
                    </th>
                  )}

                  {/* GMS Revenue Expandable Monthly Columns */}
                  {gmsRevenueExpanded && availableMonths.map((month, idx) => (
                    <th key={`gms-m-${idx}`} style={{
                      ...thStyle,
                      ...getTransitionStyle(gmsRevenueExpanded, idx, availableMonths.length + 1, '70px'),
                      fontSize: 9,
                      textAlign: 'center',
                      

                    }}>
                      <div style={{
                        width: gmsRevenueExpanded ? 'auto' : '0px',
                        overflow: 'hidden',
                        transition: 'all 0.3s ease'
                      }}>
                        ₹{month}
                      </div>
                    </th>
                  ))}
                  {gmsRevenueExpanded && (
                    <th style={{
                      ...thStyle,
                      ...getTransitionStyle(gmsRevenueExpanded, availableMonths.length, availableMonths.length + 1, '70px'),
                      fontSize: 9,
                      textAlign: 'center',
                      background: 'var(--bc-surface-card)',
                      fontWeight: 800,
                    }}>
                      <div style={{
                        width: gmsRevenueExpanded ? 'auto' : '0px',
                        overflow: 'hidden',
                        transition: 'all 0.3s ease'
                      }}>
                        GMS TOTAL
                      </div>
                    </th>
                  )}

                  {/* Price Trend Dates */}
                  {isVisible('priceTrend') && historyStructure.map(week => (
                    week.dates.map((date, idx) => (
                      <th key={`p-h-${idx}`} style={{
                        ...thStyle,
                        ...getTransitionStyle(priceTrendExpanded, idx, week.dates.length),
                        fontSize: 9,
                        textAlign: 'center',
                        

                      }}>
                        <div style={{
                          width: (priceTrendExpanded || idx === week.dates.length - 1) ? 'auto' : '0px',
                          overflow: 'hidden',
                          transition: 'all 0.3s ease'
                        }}>
                          {date.label}
                        </div>
                      </th>
                    ))
                  ))}

                  {/* BSR Trend Dates */}
                  {isVisible('bsrTrend') && historyStructure.map(week => (
                    week.dates.map((date, idx) => (
                      <th key={`b-h-${idx}`} style={{
                        ...thStyle,
                        ...getTransitionStyle(bsrTrendExpanded, idx, week.dates.length),
                        fontSize: 9,
                        textAlign: 'center',
                        

                      }}>
                        <div style={{
                          width: (bsrTrendExpanded || idx === week.dates.length - 1) ? 'auto' : '0px',
                          overflow: 'hidden',
                          transition: 'all 0.3s ease'
                        }}>
                          {date.label}
                        </div>
                      </th>
                    ))
                  ))}

                  {/* Rating Trend Dates */}
                  {isVisible('ratingTrend') && historyStructure.map(week => (
                    week.dates.map((date, idx) => (
                      <th key={`r-h-${idx}`} style={{
                        ...thStyle,
                        ...getTransitionStyle(ratingTrendExpanded, idx, week.dates.length),
                        fontSize: 9,
                        textAlign: 'center',
                        

                      }}>
                        <div style={{
                          width: (ratingTrendExpanded || idx === week.dates.length - 1) ? 'auto' : '0px',
                          overflow: 'hidden',
                          transition: 'all 0.3s ease'
                        }}>
                          {date.label}
                        </div>
                      </th>
                    ))
                  ))}

                  {/* Review Trend Dates */}
                  {isVisible('reviewTrend') && historyStructure.map(week => (
                    week.dates.map((date, idx) => (
                      <th key={`rev-h-${idx}`} style={{
                        ...thStyle,
                        ...getTransitionStyle(reviewTrendExpanded, idx, week.dates.length),
                        fontSize: 9,
                        textAlign: 'center',
                        

                      }}>
                        <div style={{
                          width: (reviewTrendExpanded || idx === week.dates.length - 1) ? 'auto' : '0px',
                          overflow: 'hidden',
                          transition: 'all 0.3s ease'
                        }}>
                          {date.label}
                        </div>
                      </th>
                    ))
                  ))}

                  {/* Image Trend Dates */}
                  {isVisible('imageTrend') && historyStructure.map(week => (
                    week.dates.map((date, idx) => (
                      <th key={`i-h-${idx}`} style={{
                        ...thStyle,
                        ...getTransitionStyle(imageTrendExpanded, idx, week.dates.length),
                        fontSize: 9,
                        textAlign: 'center',
                        

                      }}>
                        <div style={{
                          width: (imageTrendExpanded || idx === week.dates.length - 1) ? 'auto' : '0px',
                          overflow: 'hidden',
                          transition: 'all 0.3s ease'
                        }}>
                          {date.label}
                        </div>
                      </th>
                    ))
                  ))}
                </tr>

              </thead>
              <tbody>
                {filteredAsins.length === 0 ? (
                  <tr>
                      <td colSpan={visibleTableColumnCount} style={{ padding: '60px 0' }}>
                      <AsinEmptyState
                        variant={viewMode === 'parent'
                          ? 'parents'
                          : appliedFilterCount > 0 || appliedSearchQuery ? 'matches' : 'catalog'}
                        onAction={appliedFilterCount > 0 || appliedSearchQuery
                          ? resetAllFilters
                          : hasPermission('asinmanager_manage') ? () => setShowAddModal(true) : undefined}
                      />
                    </td>
                  </tr>
                ) : (
                  filteredAsins.map((asin, idx) => {
                    const historyMap = {};
                    asin.history?.forEach(h => historyMap[normalizeDateStr(h.date)] = h);

                    const weekHistoryMap = {};
                    asin.weekHistory?.forEach(w => weekHistoryMap[normalizeDateStr(w.date)] = w);

                    const subBsrHistoryMap = {};
                    asin.subBsrHistory?.forEach(h => subBsrHistoryMap[normalizeDateStr(h.date)] = h);

                    const rowClass = [
                      'asin-grid__row',
                      isUnavailableStatus(asin) ? 'asin-grid__row--unavailable' : '',
                      asin._isChild ? 'asin-row--child' : '',
                      selectedIds.has(asin._id) ? 'is-selected' : ''
                    ].filter(Boolean).join(' ');

                    return (
                      <tr
                        key={asin._id || idx}
                        className={rowClass}
                        data-row-kind={asin._isParent ? 'parent' : asin._isChild ? 'child' : 'asin'}
                        aria-label={asin._isParent
                          ? `Parent ASIN ${asin.asinCode}, ${asin.childCount || 0} child ASINs`
                          : asin._isChild ? `Child ASIN ${asin.asinCode}` : `ASIN ${asin.asinCode}`}
                        aria-busy={asin._isChildLoading || undefined}
                      >
                        {isVisible('checkbox') && (
                          <td className="asin-grid__sticky asin-grid__sticky--select" style={{
                            ...tdStyle,
                            width: '40px',
                            position: 'sticky',
                            left: 0,
                            zIndex: 6,
                            textAlign: 'center',
                            padding: 0
                          }}>
                            {asin._isChildLoading ? (
                              <span className="asin-inline-spinner" aria-hidden="true" />
                            ) : (asin._isChild || asin._isParent) ? null : (
                              <>
                                <input
                                  type="checkbox"
                                  checked={selectedIds.has(asin._id)}
                                  onChange={() => handleToggleSelectRow(asin._id)}
                                  aria-label={`Select ASIN ${asin.asinCode}`}
                                  style={{ cursor: 'pointer', verticalAlign: 'middle', width: '13px', height: '13px' }}
                                />
                              </>
                            )}
                          </td>
                        )}
                        {isVisible('asinCode') && (
                          <td
                            className={`asin-grid__sticky ${isVisible('checkbox') ? 'asin-grid__sticky--asin' : 'asin-grid__sticky--select-only'}`}
                            style={{
                              ...tdStyle,
                              fontWeight: 600,
                              color: 'var(--text-brand)',
                              position: 'sticky',
                              width: '110px',
                              left: isVisible('checkbox') ? '40px' : '0px',
                              zIndex: 5,
                              borderRight: '2px solid var(--border-light)',
                              paddingLeft: asin._isChild ? '18px' : undefined
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
                                {asin._isParent && (
                                  <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); toggleParentExpand(asin.asinCode, asin.sellerId, asin._id); }}
                                    aria-expanded={expandedParents.has(asin._id)}
                                    aria-label={`${expandedParents.has(asin._id) ? 'Collapse' : 'Expand'} children of ${asin.asinCode}`}
                                    title={`${asin.childCount || 0} child ASINs`}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      flex: 'none',
                                      width: 16,
                                      height: 16,
                                      padding: 0,
                                      border: '1px solid var(--border-light)',
                                      borderRadius: '3px',
                                      background: 'var(--bg-secondary)',
                                      color: 'var(--text-secondary)',
                                      cursor: 'pointer'
                                    }}
                                  >
                                    {loadingParents.has(asin._id)
                                      ? <span className="asin-inline-spinner" aria-hidden="true" />
                                      : expandedParents.has(asin._id)
                                        ? <ChevronDown size={11} strokeWidth={3} />
                                        : <ChevronRight size={11} strokeWidth={3} />}
                                  </button>
                                )}
                                {asin._isParent ? (
                                  <span className="asin-parent-identity" title={`${asin.asinCode} parent group`}>
                                    {asin.asinCode}
                                    <span className="asin-parent-identity__label">Parent · {asin.childCount || 0}</span>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleViewAsin(asin)}
                                    title="View ASIN detail"
                                    aria-label={`View details for ASIN ${asin.asinCode}`}
                                    style={{
                                      border: 0,
                                      background: 'transparent',
                                      padding: 0,
                                      font: 'inherit',
                                      fontWeight: 600,
                                      color: 'inherit',
                                      cursor: 'pointer',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap'
                                    }}
                                  >
                                    {asin.asinCode}
                                    {asin.catalogIdentityDuplicate && <span className="ms-1 badge bg-warning text-dark" title="Legacy duplicate catalog identifier">Duplicate</span>}
                                  </button>
                                )}
                              </span>
                              <a
                                href={(asin.marketplace === 'ajio' || effectiveMarketplaceFilter === 'ajio') ? (asin.pageUrl || `https://www.ajio.com/p/${asin.asinCode}`) : (asin.marketplace === 'myntra' || effectiveMarketplaceFilter === 'myntra') ? (asin.pageUrl || 'https://www.myntra.com') : `https://www.amazon.in/dp/${asin.asinCode}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={asin.marketplace === 'ajio' || effectiveMarketplaceFilter === 'ajio' ? "Open on Ajio" : "Open on Amazon"}
                                style={{
                                  color: 'var(--text-muted)',
                                  display: 'flex',
                                  alignItems: 'center',
                                  marginLeft: '4px',
                                  transition: 'color 0.2s'
                                }}
                                onClick={(e) => e.stopPropagation()}
                                onMouseOver={(e) => e.currentTarget.style.color = 'var(--text-brand)'}
                                onMouseOut={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
                              >
                                <ExternalLink size={13} />
                              </a>
                            </div>
                          </td>
                        )}
                        {/* ===== RELEASE DATE ===== */}
                        {isVisible('releaseDate') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.releaseDate ? (
                              <div className="d-flex align-items-center justify-content-center gap-2" style={{ whiteSpace: 'nowrap' }}>
                                <span style={{ fontSize: '10px', fontWeight: 600 }}>
                                  {new Date(asin.releaseDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}
                                </span>
                                <span className="badge bg-light text-zinc-500 border border-light" style={{ fontSize: '8px', padding: '2px 4px' }}>
                                  {(() => {
                                    const days = Math.floor((renderTimestamp - new Date(asin.releaseDate)) / (1000 * 60 * 60 * 24));
                                    if (days <= 30) return `${days}d`;
                                    if (days <= 60) return `${days}d⚡`;
                                    return `${Math.floor(days / 30)}m`;
                                  })()}
                                </span>
                              </div>
                            ) : (
                              <span style={{ color: 'var(--text-muted)', fontSize: '10px' }}>-</span>
                            )}
                          </td>
                        )}
                        {/* ===== PARENT ASIN ===== */}
                        {isVisible('parentAsin') && (
                          <td style={tdStyle}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                              {(() => {
                                const pAsin = asin.parentAsin || asin.ParentAsin;
                                if (!pAsin) return <span style={{ color: '#d1d5db' }}>-</span>;
                                return (
                                  <>
                                    <span style={{ fontWeight: 600, color: 'var(--text-brand)' }}>{pAsin}</span>
                                    <a
                                      href={(asin.marketplace === 'ajio' || effectiveMarketplaceFilter === 'ajio') ? `https://www.ajio.com/p/${pAsin}` : (asin.marketplace === 'myntra' || effectiveMarketplaceFilter === 'myntra') ? 'https://www.myntra.com' : `https://www.amazon.in/dp/${pAsin}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title={asin.marketplace === 'ajio' || effectiveMarketplaceFilter === 'ajio' ? "Open Parent on Ajio" : "Open Parent on Amazon"}
                                      style={{
                                        color: 'var(--text-muted)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        marginLeft: '4px',
                                        transition: 'color 0.2s'
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      onMouseOver={(e) => e.currentTarget.style.color = 'var(--text-brand)'}
                                      onMouseOut={(e) => e.currentTarget.style.color = 'var(--text-muted)'}
                                    >
                                      <ExternalLink size={13} />
                                    </a>
                                  </>
                                );
                              })()}
                            </div>
                          </td>
                        )}
                        {isVisible('sellerBrand') && (
                          <td style={tdStyle}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                              <span style={{ fontWeight: 600, textOverflow: 'ellipsis', overflow: 'hidden' }}>
                                {asin.seller?.name || asin.seller || 'Global'}
                              </span>
                              {asin.soldBy && <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>• {asin.soldBy}</span>}
                            </div>
                          </td>
                        )}
                        {isVisible('sku') && <td style={tdStyle}>{asin.sku || '-'}</td>}
                        {isVisible('title') && (
                          <td style={{ ...tdStyle, width: '220px', maxWidth: '220px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden' }}>
                              {asin.imageUrl && (
                                <img src={asin.imageUrl} alt="" style={{ width: 18, height: 18, borderRadius: 3, objectFit: 'cover', flexShrink: 0 }} />
                              )}
                              <span style={{
                                display: 'inline-block',
                                whiteSpace: 'nowrap',
                                textOverflow: 'ellipsis',
                                overflow: 'hidden',
                                fontSize: '10.5px',
                                cursor: 'pointer',
                                maxWidth: '180px',
                                fontWeight: 500
                              }} onClick={() => handleViewAsin(asin)} title={asin.title}>
                                {asin.title}
                              </span>
                            </div>
                          </td>
                        )}
                        {isVisible('category') && (
                          <td style={tdStyle}>
                            <div className="d-flex flex-column" style={{ overflow: 'hidden' }}>
                              <span style={{
                                fontWeight: 500,
                                color: 'var(--text-secondary)',
                                fontSize: '10.5px',
                                whiteSpace: 'nowrap',
                                textOverflow: 'ellipsis',
                                overflow: 'hidden'
                              }} title={asin.category?.replace(/&amp;/g, '&')}>
                                {(asin.category || '').replace(/&amp;/g, '&').split(/[›>]/).pop()?.trim() || '-'}
                              </span>
                            </div>
                          </td>
                        )}
                        {isVisible('tags') && (
                          <td style={tdStyle}>
                            <TagsCell asin={asin} onRefresh={loadData} />
                          </td>
                        )}
                        {isVisible('manufacturer') && (
                          <td style={{ ...tdStyle, textAlign: 'left' }}>
                            <span style={{ fontSize: '10px', color: 'var(--text-secondary)', maxWidth: '110px', display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={asin.manufacturer || ''}>
                              {asin.manufacturer || <span style={{ color: 'var(--text-muted)' }}>-</span>}
                            </span>
                          </td>
                        )}
                        {isVisible('availabilityStatus') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.availabilityStatus ? (
                              (() => {
                                const s = (asin.availabilityStatus || '').toLowerCase();
                                // The Ajio scraper writes the buy button text
                                // ("ADD TO BAG") while Amazon-style values are
                                // canonical tokens ("InStock"), so match both
                                // spellings — the no-space form matched neither
                                // branch before and rendered as a neutral chip.
                                const isUnavailable = s.includes('unavailable') || s.includes('out of stock') || s.includes('out_of_stock') || s.includes('outofstock') || s.includes('sold out') || s.includes('notify me');
                                const isInStock = s.includes('in stock') || s.includes('instock') || s.includes('add to bag') || s.includes('add to cart') || s === 'available';
                                const bgColor = isUnavailable ? 'var(--bg-danger-subtle)' : isInStock ? 'var(--bg-success-subtle)' : 'var(--bg-secondary)';
                                const textColor = isUnavailable ? 'var(--text-danger)' : isInStock ? 'var(--text-success)' : 'var(--text-secondary)';
                                const borderColor = isUnavailable ? 'var(--bg-danger-subtle)' : isInStock ? 'var(--bc-border-success)' : 'var(--border-light)';
                                return (
                                  <Tooltip title={asin.availabilityStatus} placement="top" styles={{ root: { fontSize: 'var(--font-size-xs)' } }}>
                                    <span className="badge" style={{
                                      backgroundColor: bgColor,
                                      color: textColor,
                                      border: `1px solid ${borderColor}`,
                                      fontWeight: 600, fontSize: '0.65rem', padding: '2px 6px', borderRadius: 'var(--radius-sm)', maxWidth: '90px', display: 'inline-block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'default'
                                    }}>
                                      {asin.availabilityStatus}
                                    </span>
                                  </Tooltip>
                                );
                              })()
                            ) : <span style={{ color: 'var(--text-muted)', fontSize: '9px' }}>-</span>}
                          </td>
                        )}

                        {isVisible('ads') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.Ads ? (
                              <div className="d-flex align-items-center justify-content-center gap-1" title="Advertising Active">
                                <span className="badge d-flex align-items-center gap-1 shadow-sm" style={{ backgroundColor: 'var(--bg-success-subtle)', color: '#065f46', border: '1px solid #a7f3d0', padding: '3px 6px', fontSize: '0.65rem', fontWeight: 800, borderRadius: 'var(--radius-sm)' }}>
                                  <Megaphone size={10} />
                                  YES
                                </span>
                              </div>
                            ) : (
                              <span className="text-zinc-300" style={{ fontSize: '10px' }}>—</span>
                            )}
                          </td>
                        )}
                        {isVisible('ads') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.hasGms ? (
                              <span className="badge d-flex align-items-center justify-content-center gap-1 shadow-sm" style={{ backgroundColor: 'var(--bg-success-subtle)', color: '#065f46', border: '1px solid #a7f3d0', padding: '3px 6px', fontSize: '0.65rem', fontWeight: 800, borderRadius: 'var(--radius-sm)' }}>
                                YES
                              </span>
                            ) : (
                              <span className="text-zinc-300" style={{ fontSize: '10px' }}>—</span>
                            )}
                          </td>
                        )}
                        {/* Orders Monthly Cells */}
                        {isVisible('totalOrders') && ordersExpanded && availableMonths.map((month, mIdx) => {
                          const monthOrders = asin.monthlyOrders ? asin.monthlyOrders[month] : 0;
                          return (
                            <td key={`ord-c-${mIdx}`} style={{
                              ...tdStyle,
                              ...getTransitionStyle(ordersExpanded, mIdx, availableMonths.length + 1, '70px'),
                              textAlign: 'center'
                            }}>
                              <div style={{
                                width: ordersExpanded ? 'auto' : '0px',
                                overflow: 'hidden',
                                transition: 'all 0.3s ease'
                              }}>
                                {monthOrders > 0 ? (
                                  <span className="text-zinc-600" style={{ fontSize: 'var(--font-size-xs)' }}>
                                    {monthOrders.toLocaleString()}
                                  </span>
                                ) : (
                                  <span className="text-zinc-300" style={{ fontSize: '10px' }}>—</span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                        {/* Orders Total Cell */}
                        {isVisible('totalOrders') && (
                          <td style={{
                            ...tdStyle,
                            ...getTransitionStyle(ordersExpanded, availableMonths.length, availableMonths.length + 1, '70px'),
                            textAlign: 'center',
                            background: ordersExpanded ? 'var(--bg-secondary)' : 'transparent'
                          }}>
                            <div style={{
                              width: 'auto',
                              overflow: 'hidden',
                              transition: 'all 0.3s ease'
                            }}>
                              {asin.totalOrders !== undefined && asin.totalOrders > 0 ? (
                                <span className="fw-bold text-zinc-700" style={{ fontSize: 'var(--font-size-xs)' }}>
                                  {asin.totalOrders.toLocaleString()}
                                </span>
                              ) : (
                                <span className="text-zinc-300" style={{ fontSize: '10px' }}>—</span>
                              )}
                            </div>
                          </td>
                        )}
                        {/* GMS Revenue Monthly Cells */}
                        {gmsRevenueExpanded && availableMonths.map((month, mIdx) => {
                          const gmsData = asin.monthlyGmsRevenue?.[month] || {};
                          const monthRevenue = gmsData.revenue || asin.monthlyGmsRevenue?.[month] || 0;
                          // Handle both flat numbers and objects with .revenue
                          const revenue = typeof monthRevenue === 'object' ? (monthRevenue.revenue || 0) : monthRevenue;
                          return (
                      <td className="asin-grid__cell--trend-revenue" key={`gms-c-${mIdx}`} style={{
                        ...tdStyle,
                        ...getTransitionStyle(gmsRevenueExpanded, mIdx, availableMonths.length + 1, '70px'),
                        textAlign: 'center'
                      }}>
                              <div style={{
                                width: gmsRevenueExpanded ? 'auto' : '0px',
                                overflow: 'hidden',
                                transition: 'all 0.3s ease'
                              }}>
                                {revenue > 0 ? (
                                  <span style={{ fontSize: '10px', fontWeight: 600, color: '#059669' }}>
                                    ₹{revenue.toLocaleString('en-IN')}
                                  </span>
                                ) : (
                                  <span className="text-zinc-300" style={{ fontSize: '10px' }}>—</span>
                                )}
                              </div>
                            </td>
                          );
                        })}
                        {/* GMS Revenue Total Cell */}
                        {gmsRevenueExpanded && (
                      <td className="asin-grid__cell--trend-revenue-total" style={{
                        ...tdStyle,
                        ...getTransitionStyle(gmsRevenueExpanded, availableMonths.length, availableMonths.length + 1, '70px'),
                        textAlign: 'center',
                        fontWeight: 600
                      }}>
                            <div style={{
                              width: 'auto',
                              overflow: 'hidden',
                              transition: 'all 0.3s ease'
                            }}>
                              {(asin.totalGmsRevenue ?? 0) > 0 ? (
                                <span className="fw-bold" style={{ fontSize: 'var(--font-size-xs)', color: '#065f46' }}>
                                  ₹{asin.totalGmsRevenue.toLocaleString('en-IN')}
                                </span>
                              ) : (
                                <span className="text-zinc-300" style={{ fontSize: '10px' }}>—</span>
                              )}
                            </div>
                          </td>
                        )}
                        {isVisible('dealBadge') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.dealBadge && asin.dealBadge !== 'No deal found' && asin.dealBadge !== '' && asin.dealStartTime && asin.dealEndTime && isDealActive(asin) ? (
                              <Tooltip title={`${asin.dealBadge} — ${new Date(asin.dealStartTime).toLocaleDateString('en-IN')} to ${new Date(asin.dealEndTime).toLocaleDateString('en-IN')}`} placement="top" styles={{ root: { fontSize: 'var(--font-size-xs)' } }}>
                                <span
                                  className="badge"
                                  style={{
                                    backgroundColor: 'var(--bg-danger-subtle)',
                                    color: 'var(--text-danger)',
                                    border: '1px solid var(--bg-danger-subtle)',
                                    fontWeight: 600,
                                    fontSize: '0.65rem',
                                    padding: '2px 6px',
                                    borderRadius: 'var(--radius-sm)',
                                    display: 'inline-block',
                                    maxWidth: '75px',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    cursor: 'default'
                                  }}
                                >
                                  {asin.dealBadge}
                                </span>
                              </Tooltip>
                            ) : (
                              <span style={{ color: 'var(--text-muted)', fontSize: '9px' }}>-</span>
                            )}
                          </td>
                        )}
                        {isVisible('dealStartTime') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.dealStartTime ? (
                              <span style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>
                                {new Date(asin.dealStartTime).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}
                              </span>
                            ) : <span style={{ color: 'var(--text-muted)', fontSize: '9px' }}>-</span>}
                          </td>
                        )}
                        {isVisible('dealEndTime') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.dealEndTime ? (
                              <span style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>
                                {new Date(asin.dealEndTime).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })}
                              </span>
                            ) : <span style={{ color: 'var(--text-muted)', fontSize: '9px' }}>-</span>}
                          </td>
                        )}
                        {isVisible('dealAccessType') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.dealAccessType ? (
                              <span className="badge" style={{
                                backgroundColor: asin.dealAccessType === 'ALL' ? 'var(--bg-success-subtle)' : '#eff6ff',
                                color: asin.dealAccessType === 'ALL' ? 'var(--text-success)' : 'var(--text-brand)',
                                border: `1px solid ${asin.dealAccessType === 'ALL' ? '#a7f3d0' : '#bfdbfe'}`,
                                fontWeight: 600, fontSize: '0.6rem', padding: '2px 5px', borderRadius: 'var(--radius-sm)'
                              }}>
                                {asin.dealAccessType}
                              </span>
                            ) : <span style={{ color: 'var(--text-muted)', fontSize: '9px' }}>-</span>}
                          </td>
                        )}
                        {/* ===== CURRENT BUYBOX ===== */}
                        {isVisible('currentBuybox') && (
                          <td style={{ ...tdStyle, width: '110px', padding: '4px 8px' }}>
                            {(() => {
                              const winner = featuredOffer(asin);
                              const ownership = buyBoxOwnershipLabel(asin.buyBoxWin);
                              const seller = winner?.seller || winner?.sellerId || winner?.merchantId;
                              const price = winner?.priceAmount ?? winner?.price;
                              const mrp = winner?.mrpAmount || 0;
                              const savings = winner?.savingsAmount || 0;
                              const savingsPct = winner?.savingsPercentage || 0;
                              const condition = winner?.condition?.value || '';
                              const availability = winner?.availability || '';

                              if (!winner) return <span style={{ color: 'var(--text-muted)', fontSize: '10px' }}>Featured seller unknown<br />Tracked seller: {ownership}</span>;

                              return (
                                <Tooltip title={
                                  <div style={{ fontSize: 'var(--font-size-xs)' }}>
                                    <div><b>Seller:</b> {seller || 'Unknown'}</div>
                                    <div><b>Tracked seller:</b> {ownership}</div>
                                    {price != null && <div><b>Price:</b> ₹{price.toLocaleString()}</div>}
                                    {mrp > 0 && <div><b>MRP:</b> ₹{mrp.toLocaleString()}</div>}
                                    {savings > 0 && <div><b>Savings:</b> ₹{savings.toLocaleString()} ({savingsPct}% OFF)</div>}
                                    {condition && <div><b>Condition:</b> {condition}</div>}
                                    {availability && <div><b>Avail:</b> {availability}</div>}
                                  </div>
                                } placement="left" styles={{ root: { fontSize: 'var(--font-size-xs)' } }}>
                                  <div className="d-flex flex-column gap-1">
                                    <span className="fw-bold text-zinc-800 text-truncate" style={{ fontSize: '10px' }} title={seller || 'Unknown'}>
                                      {seller || 'Unknown'}
                                    </span>
                                    <span className="fw-bold text-indigo-600" style={{ fontSize: 'var(--font-size-xs)' }}>
                                      {price != null ? `₹${price.toLocaleString()}` : 'Price unknown'}
                                    </span>
                                    {savings > 0 && (
                                      <span style={{ fontSize: '8px', color: 'var(--text-success)', fontWeight: 600 }}>
                                        {savingsPct}% OFF
                                      </span>
                                    )}
                                  </div>
                                </Tooltip>
                              );
                            })()}
                          </td>
                        )}

                        {isVisible('mrp') && (
                          <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '10.5px' }}>
                            ₹{(asin.mrp || 0).toLocaleString()}
                          </td>
                        )}
                        {isVisible('price') && (
                          <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 600, cursor: 'pointer' }}
                            onClick={(e) => handleViewPrice(asin, e)}
                            title="View Price Trend Matrix">
                            <div className="d-flex flex-column align-items-end">
                              {(() => {
                                const isDisputed = computeDynamicDispute(asin);
                                // Price column: uploaded channel price when present, else the
                                // scraped discounted price (Ajio), else MRP as a last resort.
                                const uploadedPrice = asin.uploadedPrice || 0;
                                const displayedPrice = uploadedPrice > 0
                                  ? uploadedPrice
                                  : (asin.currentPrice > 0 ? asin.currentPrice : (asin.mrp || 0));
                                return (
                                  <>
                                    <span style={{ color: isDisputed ? 'var(--text-danger)' : 'var(--text-success)' }}>
                                      ₹{displayedPrice.toLocaleString()}
                                    </span>
                                    {isDisputed && (
                                      <span className="badge mt-1 shadow-sm" style={{
                                        fontSize: '8px',
                                        padding: '2px 6px',
                                        fontWeight: 800,
                                        backgroundColor: 'var(--text-danger)',
                                        color: '#fff',
                                        borderRadius: 'var(--radius-sm)',
                                        textTransform: 'uppercase'
                                      }}>
                                        PRICE DISPUTE
                                      </span>
                                    )}
                                  </>
                                );
                              })()}
                            </div>
                          </td>
                        )}
                        {isVisible('discountPercentage') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            <span className="badge bg-danger bg-opacity-10 text-danger" style={{ fontWeight: 600, fontSize: 'var(--font-size-xs)' }}>
                              {asin.discountPercentage ? `${asin.discountPercentage}% OFF` : '-'}
                            </span>
                          </td>
                        )}
                        {isVisible('priceDispute') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {(() => {
                              const isDisputed = computeDynamicDispute(asin);
                              return (
                                <Tooltip title={isDisputed ? 'Channel price differs from current price by >₹5' : 'No price dispute'} placement="top" styles={{ root: { fontSize: 'var(--font-size-xs)' } }}>
                                  <span className="badge" style={{
                                    backgroundColor: isDisputed ? 'var(--bg-danger-subtle)' : 'var(--bg-success-subtle)',
                                    color: isDisputed ? 'var(--text-danger)' : 'var(--text-success)',
                                    border: `1px solid ${isDisputed ? 'var(--bg-danger-subtle)' : '#a7f3d0'}`,
                                    fontWeight: 600, fontSize: '0.65rem', padding: '2px 6px', borderRadius: 'var(--radius-sm)',
                                    cursor: 'default'
                                  }}>
                                    {isDisputed ? 'DISPUTED' : 'No Dispute'}
                                  </span>
                                </Tooltip>
                              );
                            })()}
                          </td>
                        )}
                        {isVisible('priceTrend') && historyStructure.map(week => (
                          week.dates.map((date, dIdx) => {
                            const wData = weekHistoryMap[date.raw] || historyMap[date.raw];
                            const currentOrUploadedPrice = asin.currentPrice;
                            let priceVal = (wData && wData.price !== undefined && wData.price !== null && wData.price !== 0)
                              ? wData.price
                              : null;

                            // Fallback removed to expose data integrity gaps

                            return (
                                <td className="asin-grid__cell--trend-bsr" key={`p-${week.label}-${dIdx}`}
                                onClick={(e) => handleViewPrice(asin, e)}
                                title="View Price Trend Matrix"
                                style={{
                                  ...tdStyle,
                                  ...getTransitionStyle(priceTrendExpanded, dIdx, week.dates.length),
                                  textAlign: 'center',
                                  cursor: 'pointer'
                                }}>
                                <div style={{
                                  width: (priceTrendExpanded || dIdx === week.dates.length - 1) ? 'auto' : '0px',
                                  overflow: 'hidden',
                                  transition: 'all 0.3s ease'
                                }}>
                                  {priceVal ? getWeekHistoryBadge(priceVal, 'price', currentOrUploadedPrice) : '-'}
                                </div>
                              </td>
                            );
                          })
                        ))}
                        {isVisible('mainBsr') && (
                          <td className="asin-grid__cell--trend-bsr" style={{ ...tdStyle, textAlign: 'center', cursor: 'pointer' }}
                            onClick={(e) => handleViewBsr(asin, e)}>
                            <div className="d-flex flex-column align-items-center">
                              <div style={{ fontWeight: 600, color: 'var(--color-secondary)', fontSize: 'var(--font-size-xs)' }}>
                                {asin.bsr ? `#${asin.bsr.toLocaleString()}` : '-'}
                              </div>
                              {asin.bsr && asin.category && (
                                <span className="text-zinc-400 text-truncate" style={{ fontSize: '8px', maxWidth: '75px' }} title={asin.category}>
                                  in {asin.category}
                                </span>
                              )}
                            </div>
                          </td>
                        )}

                        {isVisible('subBsr') && (
                          <td style={{ ...tdStyle, width: '120px' }}>
                            {(() => {
                              const subBsrValue = (asin.subBsr && asin.subBsr !== '0' && asin.subBsr !== 0) ? asin.subBsr : ((Array.isArray(asin.subBSRs) && asin.subBSRs[0]) || '');
                              const hasMultiple = Array.isArray(asin.subBSRs) && asin.subBSRs.length > 1;
                              let rank = subBsrValue;
                              let category = '';
                              if (typeof subBsrValue === 'string' && subBsrValue.includes(' in ')) {
                                const parts = subBsrValue.split(' in ');
                                rank = parts[0];
                                category = parts.slice(1).join(' in ');
                              }

                              return subBsrValue && subBsrValue !== '0' ? (
                                <div className="d-flex flex-column gap-1">
                                  <div className="d-flex align-items-center gap-1">
                                    <span style={{
                                      fontSize: '10px',
                                      color: 'var(--text-secondary)',
                                      fontWeight: 600,
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      maxWidth: hasMultiple ? '85px' : '110px'
                                    }} title={rank}>
                                      {rank}
                                    </span>
                                    {hasMultiple && (
                                      <span
                                        className="badge rounded-pill bg-zinc-100 text-zinc-500 border border-zinc-200"
                                        style={{ fontSize: '8px', padding: '1px 4px' }}
                                        title={asin.subBSRs.slice(1).join('\n')}
                                      >
                                        +{asin.subBSRs.length - 1}
                                      </span>
                                    )}
                                  </div>
                                  {category && (
                                    <span style={{
                                      fontSize: '9px',
                                      color: 'var(--text-secondary)',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      maxWidth: '110px'
                                    }} title={category}>
                                      {category}
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span style={{ color: 'var(--text-muted)' }}>-</span>
                              );
                            })()}
                          </td>
                        )}
                        {isVisible('bsrTrendStatus') && (
                          <td
                            style={{ ...tdStyle, textAlign: 'center', cursor: 'pointer' }}
                            onClick={() => handleViewTrends(asin, 'bsr')}
                          >
                            <TrendBadge status={asin.bsrTrend} />
                          </td>
                        )}
                        {isVisible('bsrTrend') && historyStructure.map(week => (
                          week.dates.map((date, dIdx) => {
                            const hDate = date.raw;
                            const subBsrPoint = subBsrHistoryMap[hDate];
                            const displayVal = subBsrPoint?.rank ?? asin.subBsr;
                            return (
                              <td className="asin-grid__cell--trend-bsr" key={`b-${week.label}-${dIdx}`}
                                onClick={(e) => handleViewBsr(asin, e)}
                                style={{
                                  ...tdStyle,
                                  ...getTransitionStyle(bsrTrendExpanded, dIdx, week.dates.length),
                                  textAlign: 'center',
                                  cursor: 'pointer'
                                }}>
                                <div style={{
                                  width: (bsrTrendExpanded || dIdx === week.dates.length - 1) ? 'auto' : '0px',
                                  overflow: 'hidden',
                                  transition: 'all 0.3s ease'
                                }}>
                                  {displayVal ? getWeekHistoryBadge(displayVal, 'subBsr') : '-'}
                                </div>
                              </td>
                            );
                          })
                        ))}
                        {isVisible('rating') && (
                          <td style={{ ...tdStyle, textAlign: 'center', cursor: 'pointer' }}
                            onClick={(e) => handleViewRating(asin, e)}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 2 }}>
                              <Star size={10} className="text-warning fill-warning" />
                              <span style={{ fontWeight: 600 }}>
                                {typeof asin.rating === 'number' ? asin.rating.toFixed(1) : (asin.rating || '-')}
                              </span>
                            </div>
                          </td>
                        )}
                        {isVisible('reviewCount') && (
                          <td style={{ ...tdStyle, textAlign: 'center', color: 'var(--text-secondary)', fontWeight: 500 }}>
                            {asin.reviewCount !== null && asin.reviewCount !== undefined ? asin.reviewCount.toLocaleString() : '-'}
                          </td>
                        )}
                        {isVisible('ratingBreakdown') && (
                          <td style={{ ...tdStyle, textAlign: 'center', padding: '4px 6px' }}>
                            {renderRatingBreakdown(asin.ratingBreakdown)}
                          </td>
                        )}
                        {isVisible('ratingTrendStatus') && (
                          <td
                            style={{ ...tdStyle, textAlign: 'center', cursor: 'pointer' }}
                            onClick={() => handleViewTrends(asin, 'rating')}
                          >
                            <TrendBadge status={asin.ratingTrend} />
                          </td>
                        )}
                        {isVisible('ratingTrend') && historyStructure.map(week => (
                          week.dates.map((date, dIdx) => {
                            const wData = weekHistoryMap[date.raw] || historyMap[date.raw];
                            const ratingVal = (wData && wData.rating !== undefined && wData.rating !== null) ? wData.rating : asin.rating;
                            return (
                              <td className="asin-grid__cell--trend-rating" key={`r-${week.label}-${dIdx}`}
                                onClick={(e) => handleViewRating(asin, e)}
                                style={{
                                  ...tdStyle,
                                  ...getTransitionStyle(ratingTrendExpanded, dIdx, week.dates.length),
                                  textAlign: 'center',
                                  cursor: 'pointer'
                                }}>
                                <div style={{
                                  width: (ratingTrendExpanded || dIdx === week.dates.length - 1) ? 'auto' : '0px',
                                  overflow: 'hidden',
                                  transition: 'all 0.3s ease'
                                }}>
                                  {(ratingVal !== undefined && ratingVal !== null && ratingVal !== '') ? getWeekHistoryBadge(ratingVal, 'rating') : '-'}
                                </div>
                              </td>
                            );
                          })
                        ))}
                        {isVisible('reviewCount') && (
                          <td
                            style={{ ...tdStyle, textAlign: 'center', cursor: 'pointer' }}
                            onClick={() => handleViewTrends(asin, 'reviews')}
                          >
                            <TrendBadge status={getReviewTrendStatus(asin)} />
                          </td>
                        )}
                        {isVisible('reviewTrend') && historyStructure.map(week => (
                          week.dates.map((date, dIdx) => {
                            const wData = weekHistoryMap[date.raw] || historyMap[date.raw];
                            const reviewsVal = (wData && wData.reviews !== undefined && wData.reviews !== null) ? wData.reviews : (wData?.reviewCount !== undefined && wData?.reviewCount !== null ? wData.reviewCount : asin.reviewCount);
                            return (
                              <td className="asin-grid__cell--trend-rating" key={`rev-${week.label}-${dIdx}`}
                                onClick={(e) => handleViewRating(asin, e)}
                                style={{
                                  ...tdStyle,
                                  ...getTransitionStyle(reviewTrendExpanded, dIdx, week.dates.length),
                                  textAlign: 'center',
                                  cursor: 'pointer'
                                }}>
                                <div style={{
                                  width: (reviewTrendExpanded || dIdx === week.dates.length - 1) ? 'auto' : '0px',
                                  overflow: 'hidden',
                                  transition: 'all 0.3s ease'
                                }}>
                                  {(reviewsVal !== undefined && reviewsVal !== null && reviewsVal !== '') ? <span style={{ fontSize: '10px', color: '#b45309', fontWeight: 600 }}>{reviewsVal.toLocaleString()}</span> : '-'}
                                </div>
                              </td>
                            );
                          })
                        ))}
                        {isVisible('video') && (
                          <td style={{ ...tdStyle, width: '50px', textAlign: 'center' }}>
                            <span
                              className="badge"
                              style={{
                                backgroundColor: asin.videoCount > 0 ? 'var(--text-success)' : '#6b7280',
                                color: '#fff',
                                fontWeight: 600,
                                fontSize: '0.75rem'
                              }}
                            >
                              {asin.videoCount > 0 ? 'Yes' : 'No'}
                            </span>
                          </td>
                        )}
                        {isVisible('imagesCount') && <td style={{ ...tdStyle, textAlign: 'center', fontWeight: 600 }}>{asin.imagesCount || 0}</td>}

                        {isVisible('imageTrend') && historyStructure.map(week => (
                          week.dates.map((date, dIdx) => {
                            const wData = weekHistoryMap[date.raw] || historyMap[date.raw];
                            return (
                                <td className="asin-grid__cell--trend-visual" key={`i-${week.label}-${dIdx}`}
                                  style={{
                                    ...tdStyle,
                                    ...getTransitionStyle(imageTrendExpanded, dIdx, week.dates.length),
                                    textAlign: 'center'
                                  }}>
                                <div style={{
                                  width: (imageTrendExpanded || dIdx === week.dates.length - 1) ? 'auto' : '0px',
                                  overflow: 'hidden',
                                  transition: 'all 0.3s ease'
                                }}>
                                  <span style={{ fontSize: '10px', color: '#db2777', fontWeight: 600 }}>
                                    {wData?.imageCount !== undefined ? wData.imageCount : (asin.imagesCount || '-')}
                                  </span>
                                </div>
                              </td>
                            );
                          })
                        ))}

                        {isVisible('bulletPoints') && (
                          <td style={{ ...tdStyle, textAlign: 'center', fontWeight: 600 }}>
                            {asin.bulletPoints || asin.bulletPointsText?.length || 0}
                          </td>
                        )}

                        {isVisible('hasAplus') && (
                          <td style={{ ...tdStyle, textAlign: 'center' }}>
                            {asin.status === 'Scraping' ? (
                              <span style={{ color: 'var(--text-muted)' }}>-</span>
                            ) : (
                              <span
                                className="badge"
                                style={{
                                  backgroundColor: asin.hasAplus ? 'var(--text-success)' : '#6b7280',
                                  color: '#fff',
                                  fontWeight: 600,
                                  fontSize: '0.75rem'
                                }}
                              >
                                {asin.hasAplus ? 'Yes' : 'No'}
                              </span>
                            )}
                          </td>
                        )}

                        {isVisible('aplusDays') && (
                          <td style={{ ...tdStyle, textAlign: 'center', fontWeight: 600, color: 'var(--text-danger)' }}>
                            {asin.aplusAbsentSince && !asin.hasAplus
                              ? Math.floor((renderTimestamp - new Date(asin.aplusAbsentSince)) / (1000 * 60 * 60 * 24))
                              : '-'}
                          </td>
                        )}
                        {/* ===== ROW ACTIONS ===== */}
                        <td className="asin-grid__sticky asin-grid__sticky--actions" style={{
                          ...tdStyle,
                          width: '60px',
                          textAlign: 'center',
                          position: 'sticky',
                          right: 0,
                          zIndex: 6,
                          borderLeft: '1px solid var(--border-light)',
                          padding: '4px'
                        }}>
                          <Dropdown
                            menu={{
                              items: [
                                {
                                  key: 'view',
                                  disabled: asin._isParent,
                                  label: 'View Details',
                                  icon: <Eye size={14} className="text-blue-500" />,
                                  onClick: () => handleViewAsin(asin)
                                },
                                {
                                  key: 'trends',
                                  disabled: asin._isParent,
                                  label: 'View Trends',
                                  icon: <TrendingUp size={14} className="text-indigo-500" />,
                                  onClick: () => handleViewTrends(asin)
                                },
                                {
                                  key: 'sync',
                                  label: 'Scrape catalog record',
                                  disabled: !hasPermission('scraping_manage') || !/^amazon(?:[._ -]|$)/i.test(asin.marketplace || asin.seller?.marketplace || '') || asin._isParent,
                                  icon: <RefreshCw size={14} className="text-emerald-500" />,
                                    onClick: () => handleIndividualScrape(asin._id)
                                },
                                {
                                    key: 'edit',
                                    disabled: !hasPermission('asinmanager_manage') || asin._isParent,
                                    label: 'Edit ASIN',
                                    icon: <Edit3 size={14} className="text-amber-500" />,
                                    onClick: () => {
                                        setActiveEditAsin(asin);
                                    }
                                },
                                {
                                  key: 'toggle',
                                  disabled: !hasPermission('asinmanager_manage') || asin._isParent,
                                  label: asin.status === 'Active' ? 'Deactivate' : 'Activate',
                                  icon: asin.status === 'Active' ? <PauseCircle size={14} className="text-zinc-500" /> : <PlayCircle size={14} className="text-emerald-500" />,
                                  onClick: () => handleToggleAsinStatus(asin._id, asin.status)
                                },
                                isAdmin ? { type: 'divider' } : null,
                                isAdmin ? {
                                  key: 'delete',
                                  disabled: !hasPermission('asinmanager_manage') || asin._isParent,
                                  label: 'Delete ASIN',
                                  icon: <Trash2 size={14} className="text-rose-500" />,
                                  danger: true,
                                  onClick: () => handleDeleteAsin(asin._id)
                                } : null
                              ].filter(Boolean)
                            }}
                            trigger={['click']}
                            placement="bottomRight"
                          >
                            <Button
                              type="text"
                              size="small"
                              aria-label={`Actions for ${asin.asinCode || 'this row'}`}
                              title={`Actions for ${asin.asinCode || 'this row'}`}
                              icon={<MoreHorizontal size={16} color="var(--text-muted)" />}
                              className="hover-bg-zinc-100 rounded-circle"
                              style={{ width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                            />
                          </Dropdown>
                        </td>
                      </tr>
                    );
                  }))}
              </tbody>
            </table>
          </div>

          {/* [F] Pagination Footer */}
          <div style={{
            background: 'var(--bg-secondary)', borderTop: '1px solid var(--border-light)',
            flexShrink: 0
          }}>
            <Suspense fallback={<div className="h-10 w-full animate-pulse bg-zinc-100" />}>
              <TablePagination
                component="div"
                count={viewMode === 'parent' ? (parentPagination.total || 0) : (pagination.total || 0)}
                page={(viewMode === 'parent' ? (parentPagination.page || 1) : (pagination.page || 1)) - 1}
                onPageChange={viewMode === 'parent' 
                  ? (_, newPage) => { const pg = newPage + 1; setParentPagination(p => ({ ...p, page: pg })); loadParentData(pg, parentPagination.limit); }
                  : handleChangePage
                }
                rowsPerPage={viewMode === 'parent' ? (parentPagination.limit || 50) : (pagination.limit || 25)}
                onRowsPerPageChange={viewMode === 'parent'
                  ? (e) => { const newLimit = parseInt(e.target.value); setParentPagination(p => ({ ...p, page: 1, limit: newLimit })); loadParentData(1, newLimit); }
                  : handleChangeRowsPerPage
                }
                rowsPerPageOptions={[25, 50, 100, 200]}
                sx={{
                  fontSize: 'var(--font-size-xs)',
                  minHeight: '36px',
                  '.MuiToolbar-root': {
                    minHeight: '36px',
                    height: '36px',
                    paddingLeft: '12px',
                    paddingRight: '12px'
                  },
                  '.MuiTablePagination-selectLabel, .MuiTablePagination-displayedRows': {
                    fontSize: 'var(--font-size-xs)',
                    fontWeight: 600,
                    color: 'var(--text-secondary)',
                    margin: 0
                  },
                  '.MuiTablePagination-select': {
                    fontSize: 'var(--font-size-xs)',
                    fontWeight: 600
                  },
                  '.MuiTablePagination-actions': {
                    marginLeft: '8px',
                    '& .MuiIconButton-root': {
                      padding: '4px'
                    }
                  }
                }}
              />
            </Suspense>
          </div>
        </div>

        {/* [M] Modals Consolidated */}
        <Suspense fallback={<div />}>

          {activeEditAsin && (
            <EditTagsModal
              isOpen={!!activeEditAsin}
              asin={activeEditAsin}
              onClose={() => setActiveEditAsin(null)}
              onUpdate={(asinId, newTags) => {
                setAsins(prev => prev.map(a =>
                  a._id === asinId ? { ...a, tags: newTags } : a
                ));
              }}
            />
          )}
        </Suspense>

        {/* MODERNIZED ADD ASIN MODAL */}
        <Modal
          title={
            <div className="d-flex align-items-center gap-2">
              <PlusCircle size={18} className="text-primary" />
              <span style={{ fontWeight: 600 }}>Add New ASINs</span>
            </div>
          }
          open={showAddModal}
          onCancel={() => setShowAddModal(false)}
          footer={[
            <Button key="cancel" onClick={() => setShowAddModal(false)}>
              Cancel
            </Button>,
            <Button
              key="submit"
              type="primary"
              loading={syncing}
              onClick={handleSync}
              style={{ fontWeight: 600 }}
            >
              {syncing ? 'Adding...' : 'Add ASINs'}
            </Button>
          ]}
          width={480}
          centered
          styles={{
            header: { borderBottom: '1px solid #f0f0f0', paddingBottom: 12 },
            footer: { borderTop: '1px solid #f0f0f0', paddingTop: 12 }
          }}
        >
          <div className="py-2">
            <Form layout="vertical">
              <Form.Item
                label={<span className="fw-bold text-zinc-600" style={{ fontSize: 'var(--font-size-xs)' }}>ASIN LIST (COMMA SEPARATED)</span>}
              >
                <Input.TextArea
                  value={newAsin}
                  onChange={(e) => setNewAsin(e.target.value)}
                  placeholder="B0XXXXXXX, B0YYYYYYY"
                  rows={4}
                  style={{ borderRadius: 'var(--radius-md)' }}
                />
              </Form.Item>
              <Form.Item
                label={<span className="fw-bold text-zinc-600" style={{ fontSize: 'var(--font-size-xs)' }}>SELECT SELLER</span>}
              >
                <InfiniteScrollSelect
                  fetchData={fetchSellerDropdownData}
                  value={selectedSellerId}
                  onSelect={setSelectedSellerId}
                  placeholder="Select Seller..."
                />
              </Form.Item>
            </Form>
          </div>
        </Modal>

        {/* MODERNIZED UPLOAD MODAL */}
        <Modal
          title={
            <div className="d-flex align-items-center gap-2">
              <Upload size={18} className="text-emerald-600" />
              <span style={{ fontWeight: 600 }}>Upload CSV</span>
            </div>
          }
          open={showUploadModal}
          onCancel={() => setShowUploadModal(false)}
          footer={[
            <Button key="cancel" onClick={() => setShowUploadModal(false)}>
              Cancel
            </Button>,
            <Button
              key="submit"
              type="primary"
              loading={uploading}
              disabled={!selectedSellerId}
              onClick={() => document.querySelector('input[type="file"]')?.click()}
              style={{ background: 'var(--text-success)', borderColor: 'var(--text-success)', fontWeight: 600 }}
            >
              {uploading ? 'Uploading...' : 'Import CSV'}
            </Button>
          ]}
          width={450}
          centered
        >
          <div className="py-3">
            <Form layout="vertical">
              <Form.Item label={<span className="fw-bold text-zinc-600" style={{ fontSize: 'var(--font-size-xs)' }}>SELECT SELLER</span>}>
                <InfiniteScrollSelect
                  fetchData={fetchSellerDropdownData}
                  value={selectedSellerId}
                  onSelect={setSelectedSellerId}
                  placeholder="Select Seller..."
                />
              </Form.Item>
              <Form.Item label={<span className="fw-bold text-zinc-600" style={{ fontSize: 'var(--font-size-xs)' }}>CSV FILE</span>}>
                <Input
                  type="file"
                  accept=".csv"
                  onChange={handleCsvUpload}
                  style={{ borderRadius: 'var(--radius-md)' }}
                />
              </Form.Item>
            </Form>
          </div>
        </Modal>
      </div>

      {/* [N] Secondary Modals - Lazy Loaded */}
      <Suspense fallback={null}>
        <AsinDetailModal
          asin={selectedAsin}
          isOpen={showDetailModal}
          onClose={() => setShowDetailModal(false)}
        />
        <AsinTrendsModal
          asin={selectedAsin}
          isOpen={showTrendsModal}
          onClose={() => setShowTrendsModal(false)}
        />
        <PriceViewModal
          isOpen={!!selectedAsinForPrice || showAllPriceHistory}
          onClose={() => { setSelectedAsinForPrice(null); setShowAllPriceHistory(false); }}
          filters={appliedFilters}
          searchQuery={appliedSearchQuery}
          sellerId={selectedSeller}
        />
        <BSRViewModal
          isOpen={!!selectedAsinForBsr || showAllBsrHistory}
          onClose={() => { setSelectedAsinForBsr(null); setShowAllBsrHistory(false); }}
          filters={appliedFilters}
          searchQuery={appliedSearchQuery}
          sellerId={selectedSeller}
        />
        <RatingViewModal
          isOpen={!!selectedAsinForRating || showAllRatingHistory}
          onClose={() => { setSelectedAsinForRating(null); setShowAllRatingHistory(false); }}
          filters={appliedFilters}
          searchQuery={appliedSearchQuery}
          sellerId={selectedSeller}
        />
        <ExportAsinModal
          isOpen={showExportModal}
          onClose={() => setShowExportModal(false)}
          currentFilters={appliedFilters}
          searchQuery={appliedSearchQuery}
          selectedSeller={selectedSeller}
          selectedIds={Array.from(selectedIds)}
        />
        <BulkImportModal
          isOpen={showBulkImportModal}
          onClose={() => setShowBulkImportModal(false)}
          onComplete={loadData}
        />
      </Suspense>
      {/* Bulk Tags Modal */}
      {showBulkTagsModal && (
        <BulkTagsModal
          isOpen={showBulkTagsModal}
          onClose={() => setShowBulkTagsModal(false)}
          selectedAsins={asins.filter(a => selectedIds.has(a._id || a.Id))}
          onComplete={() => {
            setShowBulkTagsModal(false);
            clearSelection();
            loadData(pagination.page, pagination.limit);
          }}
        />
      )}

    </div>
  );
};

export default AsinManagerPage;
