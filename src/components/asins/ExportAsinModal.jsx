import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { DatePicker } from 'antd';
import {
  Download, FileSpreadsheet, FileText, ListChecks,
  Database, Tag as TagIcon, FileDown, CheckCircle2,
  AlertCircle, Search, Trash2, CheckSquare,
  Package, ShoppingBag, BarChart2, Star, Shield,
  Image as ImageIcon, Layers, Clock, X, ChevronDown, Check,
} from 'lucide-react';
import { sellerApi, asinApi, exportApi } from '../../services/api';
import './ExportAsinModal.css';

const { RangePicker } = DatePicker;

const CATEGORY_META = {
  Basic:       { icon: <Package size={11} />,      color: '#6366f1', bg: '#ede9fe' },
  Pricing:     { icon: <ShoppingBag size={11} />,  color: '#d97706', bg: '#fef3c7' },
  Performance: { icon: <BarChart2 size={11} />,    color: '#059669', bg: '#d1fae5' },
  LQS:         { icon: <Star size={11} />,          color: '#7c3aed', bg: '#f5f3ff' },
  BuyBox:      { icon: <Shield size={11} />,        color: '#2563eb', bg: '#dbeafe' },
  Content:     { icon: <ImageIcon size={11} />,    color: '#db2777', bg: '#fce7f3' },
  Inventory:   { icon: <Layers size={11} />,        color: '#ea580c', bg: '#ffedd5' },
  Sync:        { icon: <Clock size={11} />,         color: '#475569', bg: '#f1f5f9' },
};

const ALL_ASIN_FIELDS = [
  // Basic
  { key: 'asinCode',           label: 'ASIN Code',            category: 'Basic' },
  { key: 'parentAsin',         label: 'Parent ASIN',          category: 'Basic' },
  { key: 'sku',                label: 'SKU',                  category: 'Basic' },
  { key: 'title',              label: 'Product Title',        category: 'Basic' },
  { key: 'brand',              label: 'Brand',                category: 'Basic' },
  { key: 'manufacturer',       label: 'Manufacturer',         category: 'Basic' },
  { key: 'category',           label: 'Category',             category: 'Basic' },
  { key: 'categoryPath',       label: 'Category Path',        category: 'Basic' },
  { key: 'subBsrCategories',   label: 'Sub BSR Categories',   category: 'Basic' },
  { key: 'status',             label: 'Status',               category: 'Basic' },
  { key: 'scrapeStatus',       label: 'Scrape Status',        category: 'Basic' },
  { key: 'marketplace',        label: 'Marketplace',          category: 'Basic' },
  { key: 'stapleLevel',        label: 'Staple Level',         category: 'Basic' },
  { key: 'weight',             label: 'Weight',               category: 'Basic' },
  { key: 'dimensions',         label: 'Dimensions',           category: 'Basic' },
  { key: 'scrapedAsin',        label: 'Scraped ASIN',         category: 'Basic' },
  { key: 'sellerId',           label: 'Seller ID',            category: 'Basic' },
  { key: 'sellerExternalId',   label: 'Seller External ID',   category: 'Basic' },
  { key: 'tags',               label: 'Tags',                 category: 'Basic' },
  { key: 'releaseDate',        label: 'Release Date',         category: 'Basic' },
  // Pricing
  { key: 'uploadedPrice',      label: 'Master Price (₹)',     category: 'Pricing' },
  { key: 'currentPrice',       label: 'Current Price (₹)',    category: 'Pricing' },
  { key: 'mrp',                label: 'MRP (₹)',              category: 'Pricing' },
  { key: 'dealBadge',          label: 'Deal Badge',           category: 'Pricing' },
  { key: 'dealStartTime',      label: 'Deal Start Date',      category: 'Pricing' },
  { key: 'dealEndTime',        label: 'Deal End Date',        category: 'Pricing' },
  { key: 'dealAccessType',     label: 'Deal Access Type',     category: 'Pricing' },
  { key: 'hasDeal',            label: 'Has Deal',             category: 'Pricing' },
  { key: 'dealType',           label: 'Deal Type',            category: 'Pricing' },
  { key: 'dealPercentClaimed', label: 'Deal % Claimed',       category: 'Pricing' },
  { key: 'dealPrice',          label: 'Deal Price (₹)',       category: 'Pricing' },
  { key: 'savingsAmount',      label: 'Savings Amount (₹)',   category: 'Pricing' },
  { key: 'priceType',          label: 'Price Type',           category: 'Pricing' },
  { key: 'discountPercentage', label: 'Discount %',           category: 'Pricing' },
  { key: 'secondAsp',          label: 'Second ASP (₹)',       category: 'Pricing' },
  { key: 'aspDifference',      label: 'ASP Difference (₹)',   category: 'Pricing' },
  { key: 'priceDispute',       label: 'Price Dispute',        category: 'Pricing' },
  // Performance
  { key: 'bsr',                label: 'Best Seller Rank',     category: 'Performance' },
  { key: 'subBsr',             label: 'Sub BSR',              category: 'Performance' },
  { key: 'subBSRs',            label: 'Sub BSRs (All)',       category: 'Performance' },
  { key: 'bsrTrend',           label: 'BSR Trend',            category: 'Performance' },
  { key: 'rating',             label: 'Rating',               category: 'Performance' },
  { key: 'ratingTrend',        label: 'Rating Trend',         category: 'Performance' },
  { key: 'reviewCount',        label: 'Review Count',         category: 'Performance' },
  { key: 'ratingBreakdown',    label: 'Rating Breakdown',     category: 'Performance' },
  { key: 'totalOrders',        label: 'Total Orders',         category: 'Performance' },
  { key: 'orderedRevenue',     label: 'Ordered Revenue (₹)',  category: 'Performance' },
  { key: 'orderedUnits',       label: 'Ordered Units',        category: 'Performance' },
  { key: 'shippedRevenue',     label: 'Shipped Revenue (₹)',  category: 'Performance' },
  { key: 'shippedCogs',        label: 'Shipped COGS (₹)',     category: 'Performance' },
  { key: 'shippedUnits',       label: 'Shipped Units',        category: 'Performance' },
  { key: 'customerReturns',    label: 'Customer Returns',     category: 'Performance' },
  { key: 'ads',                label: 'Has Ads',              category: 'Performance' },
  // LQS
  { key: 'lqs',                label: 'LQS Score',            category: 'LQS' },
  { key: 'lqsGrade',           label: 'LQS Grade',            category: 'LQS' },
  { key: 'lqsScore',           label: 'LQS Score (Raw)',      category: 'LQS' },
  { key: 'titleScore',         label: 'Title Score',          category: 'LQS' },
  { key: 'titleGrade',         label: 'Title Grade',          category: 'LQS' },
  { key: 'bulletScore',        label: 'Bullet Score',         category: 'LQS' },
  { key: 'bulletGrade',        label: 'Bullet Grade',         category: 'LQS' },
  { key: 'imageScore',         label: 'Image Score',          category: 'LQS' },
  { key: 'imageGrade',         label: 'Image Grade',          category: 'LQS' },
  { key: 'descriptionScore',   label: 'Description Score',    category: 'LQS' },
  { key: 'descriptionGrade',   label: 'Description Grade',    category: 'LQS' },
  { key: 'cdq',                label: 'CDQ Score',            category: 'LQS' },
  { key: 'cdqGrade',           label: 'CDQ Grade',            category: 'LQS' },
  { key: 'titleIssues',        label: 'Title Issues',         category: 'LQS' },
  { key: 'bulletIssues',       label: 'Bullet Issues',        category: 'LQS' },
  { key: 'imageIssues',        label: 'Image Issues',         category: 'LQS' },
  { key: 'descriptionIssues',  label: 'Description Issues',   category: 'LQS' },
  { key: 'titleRecommendations', label: 'Title Recommendations', category: 'LQS' },
  { key: 'bulletRecommendations', label: 'Bullet Recommendations', category: 'LQS' },
  { key: 'imageRecommendations', label: 'Image Recommendations', category: 'LQS' },
  { key: 'descriptionRecommendations', label: 'Description Recommendations', category: 'LQS' },
  { key: 'titleDetails',       label: 'Title Details',        category: 'LQS' },
  { key: 'bulletDetails',      label: 'Bullet Details',       category: 'LQS' },
  { key: 'imageDetails',       label: 'Image Details',        category: 'LQS' },
  { key: 'descriptionDetails', label: 'Description Details',  category: 'LQS' },
  // BuyBox
  { key: 'buyBoxWin',          label: 'BuyBox Winner',        category: 'BuyBox' },
  { key: 'buyBoxStatus',       label: 'BuyBox Status',        category: 'BuyBox' },
  { key: 'buyBoxSellerId',     label: 'BuyBox Seller ID',     category: 'BuyBox' },
  { key: 'soldBy',             label: 'Sold By (Current)',    category: 'BuyBox' },
  { key: 'soldBySec',          label: 'Sold By (Other)',      category: 'BuyBox' },
  { key: 'buyBoxes',           label: 'BuyBox Details',       category: 'BuyBox' },
  { key: 'allOffers',          label: 'All Offers',           category: 'BuyBox' },
  // Content
  { key: 'hasAplus',           label: 'Has A+ Content',       category: 'Content' },
  { key: 'aplusContent',       label: 'A+ Content Text',      category: 'Content' },
  { key: 'aplusModuleCount',   label: 'A+ Module Count',      category: 'Content' },
  { key: 'aplusAbsentSince',   label: 'A+ Days Absent',       category: 'Content' },
  { key: 'aplusPresentSince',  label: 'A+ Present Since',     category: 'Content' },
  { key: 'imagesCount',        label: 'Image Count',          category: 'Content' },
  { key: 'videoCount',         label: 'Video Count',          category: 'Content' },
  { key: 'bulletPoints',       label: 'Bullet Points Count',  category: 'Content' },
  { key: 'bulletPointsText',   label: 'Bullet Points Text',   category: 'Content' },
  { key: 'productDescription', label: 'Product Description',  category: 'Content' },
  { key: 'variantImages',      label: 'Variant Images',       category: 'Content' },
  { key: 'images',             label: 'Images (JSON)',        category: 'Content' },
  { key: 'descLength',         label: 'Description Length',   category: 'Content' },
  // Inventory
  { key: 'availabilityStatus', label: 'Availability Status',  category: 'Inventory' },
  { key: 'availability',       label: 'Availability',         category: 'Inventory' },
  { key: 'stockLevel',         label: 'Stock Level',          category: 'Inventory' },
  { key: 'lossPerReturn',      label: 'Loss Per Return (₹)',  category: 'Inventory' },
  // Sync
  { key: 'lastSyncSource',     label: 'Last Sync Source',     category: 'Sync' },
  { key: 'lastLiveSyncAt',     label: 'Last Live Sync',       category: 'Sync' },
  { key: 'lastScraperSyncAt',  label: 'Last Scraper Sync',  category: 'Sync' },
  { key: 'lastScrapeStatus',   label: 'Last Scrape Status',   category: 'Sync' },
  { key: 'lastScrapeError',    label: 'Last Scrape Error',    category: 'Sync' },
];

const FIELD_CATEGORIES = [...new Set(ALL_ASIN_FIELDS.map(f => f.category))];

const FILTER_LABEL_MAP = {
  sku: 'SKU', parentAsin: 'Parent ASIN', scrapeStatus: 'Scrape Status',
  brand: 'Brand', category: 'Category', subBsrCategory: 'Sub BSR',
  buyBoxWin: 'BuyBox', hasAplus: 'A+', hasVideo: 'Video',
  minPrice: 'Min ₹', maxPrice: 'Max ₹', minBSR: 'Min BSR', maxBSR: 'Max BSR',
  minRating: 'Min ⭐', maxRating: 'Max ⭐',
  bsrTrend: 'BSR Trend', status: 'Status',
  manufacturer: 'Manufacturer', stapleLevel: 'Staple Level', weight: 'Weight',
  hasDeal: 'Has Deal', dealType: 'Deal Type', dealPercentClaimed: 'Deal % Claimed',
  priceType: 'Price Type', priceDispute: 'Price Dispute', secondAsp: 'Second ASP',
  ratingBreakdown: 'Rating Breakdown', ratingTrend: 'Rating Trend',
  availabilityStatus: 'Availability', stockLevel: 'Stock Level',
  lossPerReturn: 'Loss Per Return', marketplace: 'Marketplace',
  subBsrCategories: 'Sub BSR Categories', lastSyncSource: 'Last Sync Source',
  lastScrapeStatus: 'Last Scrape Status', lastScrapeError: 'Last Scrape Error',
};

const getProgressLabel = (pct) => {
  if (pct >= 95) return 'Finalizing file…';
  if (pct >= 30) return 'Processing records…';
  if (pct >= 20) return 'Applying filters…';
  if (pct >= 5)  return 'Starting export…';
  return 'Initializing…';
};

const DEFAULT_FIELDS = [
  'asinCode', 'parentAsin', 'sku', 'title', 'brand', 'category',
  'currentPrice', 'mrp', 'bsr', 'rating', 'reviewCount', 'lqs', 'soldBy', 'tags',
];

const fieldsForFilters = (currentFilters = {}) => {
  const base = new Set(DEFAULT_FIELDS);
  if (currentFilters.priceDispute)
    ['uploadedPrice', 'dealBadge', 'priceDispute', 'discountPercentage', 'secondAsp', 'aspDifference', 'dealPrice', 'savingsAmount', 'priceType'].forEach(f => base.add(f));
  if (currentFilters.buyBoxWin)
    ['buyBoxWin', 'soldBy', 'soldBySec', 'buyBoxStatus', 'buyBoxSellerId', 'buyBoxes', 'allOffers'].forEach(f => base.add(f));
  if (currentFilters.hasAplus)
    ['hasAplus', 'aplusContent', 'aplusModuleCount', 'aplusAbsentSince', 'aplusPresentSince'].forEach(f => base.add(f));
  if (currentFilters.scrapeStatus)
    ['scrapeStatus', 'lastSyncSource', 'lastScrapeStatus', 'lastScrapeError'].forEach(f => base.add(f));
  if (currentFilters.bsrTrend)
    ['bsr', 'subBsr', 'subBSRs', 'bsrTrend'].forEach(f => base.add(f));
  if (currentFilters.ratingTrend)
    ['rating', 'reviewCount', 'ratingTrend', 'ratingBreakdown'].forEach(f => base.add(f));
  if (currentFilters.hasVideo)
    ['videoCount', 'imagesCount'].forEach(f => base.add(f));
  if (currentFilters.hasDeal)
    ['dealBadge', 'dealStartTime', 'dealEndTime', 'dealAccessType', 'dealPercentClaimed', 'dealType', 'hasDeal', 'dealPrice', 'savingsAmount', 'priceType'].forEach(f => base.add(f));
  if (currentFilters.minTitleScore || currentFilters.minBulletScore ||
      currentFilters.minImageScore || currentFilters.minDescriptionScore)
    ['titleScore', 'bulletScore', 'imageScore', 'descriptionScore'].forEach(f => base.add(f));
  if (currentFilters.manufacturer)
    base.add('manufacturer');
  if (currentFilters.stapleLevel)
    ['stapleLevel', 'weight', 'dimensions'].forEach(f => base.add(f));
  if (currentFilters.availabilityStatus)
    ['availabilityStatus', 'availability', 'stockLevel', 'lossPerReturn'].forEach(f => base.add(f));
  if (currentFilters.marketplace)
    ['marketplace', 'categoryPath', 'subBsrCategories'].forEach(f => base.add(f));
  if (currentFilters.lastSyncSource)
    ['lastSyncSource', 'lastScrapeStatus', 'lastScrapeError'].forEach(f => base.add(f));
  return Array.from(base);
};

const ExportAsinModal = ({
  isOpen, onClose,
  currentFilters = {}, searchQuery = '',
  selectedSeller = null, selectedIds = [],
}) => {
  const selectedAsinIds = Array.isArray(selectedIds) ? selectedIds : [];
  const [activeTab, setActiveTab] = useState('export');
  const [step, setStep] = useState(1);
  const [sellers, setSellers] = useState([]);
  const [selectedSellerIds, setSelectedSellerIds] = useState(selectedSeller ? [selectedSeller] : []);
  const [sellerPickerOpen, setSellerPickerOpen] = useState(false);
  const [sellerSearch, setSellerSearch] = useState('');
  const [selectedFields, setSelectedFields] = useState(DEFAULT_FIELDS);
  const [fieldCatFilter, setFieldCatFilter] = useState('All');
  const [fieldSearch, setFieldSearch] = useState('');
  const [exportFormat, setExportFormat] = useState('csv');
  const [dateOption, setDateOption] = useState('all');
  const [customDateRange, setCustomDateRange] = useState(null);
  const [exportType, setExportType] = useState(selectedAsinIds.length > 0 ? 'selected' : 'filtered');
  const [marketplace, setMarketplace] = useState('amazon');
  const [exporting, setExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [error, setError] = useState(null);

  const pollCancelledRef = useRef(false);
  const pollTimerRef = useRef(null);
  const downloadTimerRef = useRef(null);
  const sellerPickerRef = useRef(null);

  const fetchSellers = useCallback(async () => {
    try {
      const res = await sellerApi.getAll({ limit: 500, page: 1 });
      if (res.success) setSellers(res.data?.sellers || []);
    } catch (fetchError) {
      console.error(fetchError);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;

    pollCancelledRef.current = false;
    // Reset the visual state only when a fresh open cycle begins.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchSellers();
    setActiveTab('export');
    setStep(1);
    setError(null);
    setExportProgress(0);
    setExporting(false);
    setFieldSearch('');
    setFieldCatFilter('All');
    setSellerSearch('');
    setSellerPickerOpen(false);
    setSelectedSellerIds(selectedSeller ? [selectedSeller] : []);
    setMarketplace('amazon');
    setExportType(selectedAsinIds.length > 0 ? 'selected' : 'filtered');
    setSelectedFields(fieldsForFilters(currentFilters));

    return () => {
      pollCancelledRef.current = true;
      window.clearTimeout(pollTimerRef.current);
      window.clearTimeout(downloadTimerRef.current);
    };
    // The panel is reset once for each open cycle. The page owns the values
    // passed into this component and may update them while the panel is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const closeOnEscape = event => {
      if (event.key === 'Escape' && !exporting) onClose();
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [isOpen, exporting, onClose]);

  useEffect(() => {
    if (!sellerPickerOpen) return undefined;
    const closeOnOutsideClick = event => {
      if (!sellerPickerRef.current?.contains(event.target)) setSellerPickerOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutsideClick);
    return () => document.removeEventListener('mousedown', closeOnOutsideClick);
  }, [sellerPickerOpen]);

  const sellerOptions = useMemo(() => sellers.filter(seller => {
    if (marketplace === 'all') return true;
    const sellerMarketplace = (seller.marketplace || '').toLowerCase();
    return marketplace === 'ajio' ? sellerMarketplace === 'ajio' : sellerMarketplace !== 'ajio';
  }).map(seller => ({
    id: seller._id || seller.Id,
    name: seller.name || seller.sellerId || seller.Id,
    sellerId: seller.sellerId || seller.sellerCode || seller.Id,
    marketplace: seller.marketplace || 'amazon.in',
  })), [sellers, marketplace]);

  const searchedSellerOptions = useMemo(() => {
    const query = sellerSearch.trim().toLowerCase();
    if (!query) return sellerOptions;
    return sellerOptions.filter(seller =>
      [seller.name, seller.sellerId, seller.marketplace].some(value => String(value || '').toLowerCase().includes(query))
    );
  }, [sellerOptions, sellerSearch]);

  const selectedSellerOptions = useMemo(() => selectedSellerIds.map(id =>
    sellerOptions.find(seller => seller.id === id) || { id, name: id, sellerId: id, marketplace: '' }
  ), [selectedSellerIds, sellerOptions]);

  const searchKeys = useMemo(() => {
    if (!fieldSearch.trim()) return null;
    const query = fieldSearch.toLowerCase();
    return new Set(ALL_ASIN_FIELDS.filter(field => field.label.toLowerCase().includes(query)).map(field => field.key));
  }, [fieldSearch]);

  const visibleFields = useMemo(() => {
    const categoryFields = fieldCatFilter === 'All'
      ? ALL_ASIN_FIELDS
      : ALL_ASIN_FIELDS.filter(field => field.category === fieldCatFilter);
    return searchKeys ? categoryFields.filter(field => searchKeys.has(field.key)) : categoryFields;
  }, [fieldCatFilter, searchKeys]);

  const fieldGroups = useMemo(() => {
    if (fieldCatFilter !== 'All') return null;
    const grouped = {};
    visibleFields.forEach(field => {
      (grouped[field.category] ||= []).push(field);
    });
    return FIELD_CATEGORIES
      .map(category => ({ category, fields: grouped[category] || [] }))
      .filter(group => group.fields.length > 0);
  }, [fieldCatFilter, visibleFields]);

  const isAllSelected = selectedFields.length === ALL_ASIN_FIELDS.length;

  const activeFilterTags = useMemo(() => {
    const tags = [];
    if (searchQuery) tags.push({ key: '_q', label: `"${searchQuery}"`, color: 'gold' });
    Object.entries(FILTER_LABEL_MAP).forEach(([key, label]) => {
      const value = currentFilters?.[key];
      if (value !== undefined && value !== null && value !== '' && value !== false) {
        const display = Array.isArray(value) ? value.join(', ') : value === true ? 'Yes' : value === false ? 'No' : value;
        tags.push({ key, label: `${label}: ${display}`, color: 'default' });
      }
    });
    (currentFilters?.selectedTags || []).forEach(tag => {
      tags.push({ key: `tag_${tag}`, label: tag, color: 'purple' });
    });
    return tags;
  }, [currentFilters, searchQuery]);

  const isHistoricalRange = dateOption === '7days' || dateOption === '30days' ||
    (dateOption === 'custom' && customDateRange &&
      customDateRange[0]?.toISOString().split('T')[0] !== customDateRange[1]?.toISOString().split('T')[0]);

  const toggleField = key => {
    setSelectedFields(previous => previous.includes(key)
      ? previous.filter(fieldKey => fieldKey !== key)
      : [...previous, key]);
  };

  const toggleCategory = category => {
    const categoryKeys = ALL_ASIN_FIELDS.filter(field => field.category === category).map(field => field.key);
    const categoryIsSelected = categoryKeys.every(key => selectedFields.includes(key));
    setSelectedFields(previous => categoryIsSelected
      ? previous.filter(key => !categoryKeys.includes(key))
      : [...new Set([...previous, ...categoryKeys])]);
  };

  const toggleAllFields = () => {
    setSelectedFields(isAllSelected ? DEFAULT_FIELDS : ALL_ASIN_FIELDS.map(field => field.key));
  };

  const handleMarketplaceChange = value => {
    setMarketplace(value);
    setSelectedSellerIds([]);
    setSellerSearch('');
    setSellerPickerOpen(false);
  };

  const toggleSeller = sellerId => {
    setSelectedSellerIds(previous => previous.includes(sellerId)
      ? previous.filter(id => id !== sellerId)
      : [...previous, sellerId]);
  };

  const toggleAllSellers = () => {
    const availableIds = sellerOptions.map(seller => seller.id);
    const allSelected = availableIds.length > 0 && availableIds.every(id => selectedSellerIds.includes(id));
    setSelectedSellerIds(allSelected ? [] : availableIds);
  };

  const handleExport = async () => {
    if (exportType === 'selected' && selectedAsinIds.length === 0) {
      setError('No items selected to export');
      return;
    }
    if (selectedFields.length === 0) {
      setError('Please select at least one field');
      return;
    }
    if (dateOption === 'custom' && !customDateRange) {
      setError('Choose a custom date range or select another timeframe');
      return;
    }

    setExporting(true);
    setStep(2);
    setError(null);
    setExportProgress(0);
    pollCancelledRef.current = false;

    try {
      const now = new Date();
      const toISODate = date => date.toISOString().split('T')[0];
      let exportDateRange = dateOption;
      let isHistorical = false;

      if (dateOption === '7days' || dateOption === '30days') {
        const start = new Date(now);
        start.setDate(start.getDate() - Number.parseInt(dateOption, 10));
        exportDateRange = { start: start.toISOString(), end: now.toISOString() };
        isHistorical = true;
      } else if (dateOption === 'custom') {
        exportDateRange = { start: customDateRange[0].toISOString(), end: customDateRange[1].toISOString() };
        isHistorical = toISODate(customDateRange[0]) !== toISODate(customDateRange[1]);
      }

      const exportParams = {
        fields: selectedFields,
        format: exportFormat,
        dateRange: exportDateRange,
        sellerIds: selectedSellerIds,
        marketplace: marketplace === 'all' ? undefined : marketplace === 'amazon' ? 'amazon.in' : marketplace,
        isHistorical,
      };

      if (exportType === 'selected') {
        exportParams.asinIds = selectedAsinIds;
      } else {
        exportParams.search = searchQuery;
        Object.keys(currentFilters || {}).forEach(key => {
          if (currentFilters[key] !== undefined && currentFilters[key] !== '') {
            if (key === 'selectedTags') exportParams.tags = currentFilters[key];
            else exportParams[key] = currentFilters[key];
          }
        });
        if (selectedSeller && selectedSellerIds.length === 0) exportParams.sellerIds = [selectedSeller];
      }

      const response = await exportApi.startExport(exportParams);
      if (!response.success) throw new Error(response.error || 'Failed to start export');

      const { downloadId } = response;
      let pollCount = 0;
      const maxPolls = 150;

      const poll = async () => {
        if (pollCancelledRef.current) return;
        if (pollCount >= maxPolls) {
          setError('Export timed out. Check Downloads for status.');
          setStep(1);
          setExporting(false);
          return;
        }
        pollCount += 1;

        try {
          const statusResponse = await exportApi.getExportStatus(downloadId);
          if (pollCancelledRef.current) return;
          if (!statusResponse.success) throw new Error(statusResponse.error || 'Could not read export status');

          const { Status, Progress, ErrorMessage, FileName } = statusResponse.data;
          setExportProgress(Progress || 0);

          if (Status === 'completed') {
            setExportProgress(100);
            downloadTimerRef.current = window.setTimeout(async () => {
              if (pollCancelledRef.current) return;
              try {
                const blob = await exportApi.downloadFile(downloadId, {
                  fileName: FileName || `asin_export.${exportFormat}`,
                });
                const url = window.URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = FileName || `asin_export_${new Date().toISOString().split('T')[0]}.${exportFormat}`;
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.setTimeout(() => window.URL.revokeObjectURL(url), 30_000);
                setExporting(false);
                downloadTimerRef.current = window.setTimeout(onClose, 800);
              } catch (downloadError) {
                setError(downloadError.message || 'File ready but download failed. Check Downloads drawer.');
                setStep(1);
                setExporting(false);
              }
            }, 500);
          } else if (Status === 'failed') {
            setError(ErrorMessage || 'Export generation failed');
            setStep(1);
            setExporting(false);
          } else {
            pollTimerRef.current = window.setTimeout(poll, 2_000);
          }
        } catch (statusError) {
          if (pollCancelledRef.current) return;
          setError(statusError.message || 'Lost connection. Check Downloads drawer for status.');
          setStep(1);
          setExporting(false);
        }
      };

      poll();
    } catch (exportError) {
      if (pollCancelledRef.current) return;
      setError(exportError.message || 'Failed to start export');
      setStep(1);
      setExporting(false);
    }
  };

  const handleDownloadTemplate = async () => {
    try {
      await asinApi.downloadTagsTemplate();
    } catch (templateError) {
      console.error(templateError);
      setError(templateError.message || 'Template download failed');
    }
  };

  const handleClose = () => {
    if (!exporting) onClose();
  };

  if (!isOpen) return null;

  const renderFieldChip = field => {
    const selected = selectedFields.includes(field.key);
    return (
      <button
        type="button"
        key={field.key}
        className={`asin-export-field-chip${selected ? ' is-selected' : ''}`}
        aria-pressed={selected}
        onClick={() => toggleField(field.key)}
      >
        <span className="asin-export-field-checkbox" aria-hidden="true">
          {selected && <Check size={12} strokeWidth={3} />}
        </span>
        <span className="asin-export-field-label">{field.label}</span>
      </button>
    );
  };

  const modal = (
    <div className="asin-export-overlay" onMouseDown={event => event.target === event.currentTarget && handleClose()}>
      <section
        className="asin-export-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="asin-export-title"
        onMouseDown={event => event.stopPropagation()}
      >
        <header className="asin-export-header">
          <div className="asin-export-header-main">
            <div className="asin-export-brand-icon" aria-hidden="true"><Download size={18} /></div>
            <div className="asin-export-title-copy">
              <h2 id="asin-export-title">Export Center</h2>
              <p>Configure and download your product data</p>
            </div>
          </div>
          <div className="asin-export-header-actions">
            {step === 1 && (
              <div className="asin-export-metrics" aria-label="Export selection summary">
                <div className="asin-export-metric"><strong>{selectedFields.length}</strong><span>fields</span></div>
                {exportType === 'selected' && <div className="asin-export-metric is-accent"><strong>{selectedAsinIds.length}</strong><span>selected</span></div>}
              </div>
            )}
            <button type="button" className="asin-export-close" aria-label="Close Export Center" onClick={handleClose} disabled={exporting}>
              <X size={18} />
            </button>
          </div>
        </header>

        <nav className="asin-export-tabs" role="tablist" aria-label="Export tools">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'export'}
            className={activeTab === 'export' ? 'is-active' : ''}
            onClick={() => !exporting && setActiveTab('export')}
          >
            <Database size={14} /> Data Export
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tags'}
            className={activeTab === 'tags' ? 'is-active' : ''}
            onClick={() => !exporting && setActiveTab('tags')}
          >
            <TagIcon size={14} /> Tags Template
          </button>
        </nav>

        <main className="asin-export-main">
          {activeTab === 'tags' ? (
            <div className="asin-export-template-view">
              <div className="asin-export-template-card">
                <div className="asin-export-template-icon"><FileDown size={34} /></div>
                <h3>Bulk Tags Template</h3>
                <p>Download a pre-filled Excel file with all your ASINs. Edit tags in bulk and re-upload to update inventory.</p>
                <button type="button" className="asin-export-primary-button asin-export-template-button" onClick={handleDownloadTemplate}>
                  <Download size={15} /> Download Template
                </button>
                {error && <div className="asin-export-inline-error" role="alert"><AlertCircle size={15} /> {error}</div>}
              </div>
            </div>
          ) : step === 2 ? (
            <div className="asin-export-progress-view">
              {error ? (
                <div className="asin-export-progress-error">
                  <AlertCircle size={46} />
                  <h3>Export Failed</h3>
                  <p>{error}</p>
                  <button type="button" className="asin-export-primary-button" onClick={() => { setStep(1); setError(null); }}>
                    Back to Configuration
                  </button>
                </div>
              ) : (
                <>
                  <div className="asin-export-progress-ring" style={{ '--progress': `${Math.round(exportProgress)}%` }}>
                    <span>{Math.round(exportProgress)}%</span>
                  </div>
                  <h3>{exportProgress >= 100 ? 'Download Starting…' : 'Generating Your Export'}</h3>
                  <p>{getProgressLabel(exportProgress)}</p>
                  <div className="asin-export-progress-summary">
                    <span>{selectedFields.length} fields</span><b>·</b>
                    <span>{exportType === 'selected' ? `${selectedAsinIds.length} items` : 'filtered view'}</span><b>·</b>
                    <span>{exportFormat.toUpperCase()}</span>
                  </div>
                  <small>Keep this window open while the file is being prepared</small>
                </>
              )}
            </div>
          ) : (
            <div className="asin-export-config">
              <section className="asin-export-card asin-export-scope-card" aria-labelledby="export-scope-heading">
                <div className="asin-export-section-heading">
                  <span className="asin-export-step">1</span>
                  <h3 id="export-scope-heading">Export Scope</h3>
                </div>
                <div className="asin-export-scope-choice-grid">
                  <button
                    type="button"
                    className={`asin-export-scope-choice${exportType === 'filtered' ? ' is-selected' : ''}`}
                    onClick={() => setExportType('filtered')}
                  >
                    <ListChecks size={17} />
                    <span><strong>Filtered View</strong><small>Current board state</small></span>
                  </button>
                  <button
                    type="button"
                    className={`asin-export-scope-choice${exportType === 'selected' ? ' is-selected is-green' : ''}`}
                    disabled={selectedAsinIds.length === 0}
                    onClick={() => setExportType('selected')}
                  >
                    <CheckCircle2 size={17} />
                    <span><strong>Selection {selectedAsinIds.length > 0 && <em>{selectedAsinIds.length}</em>}</strong><small>{selectedAsinIds.length > 0 ? 'Checked rows' : 'No rows checked'}</small></span>
                  </button>
                </div>

                {exportType === 'filtered' && (
                  <div className="asin-export-scope-details">
                    <div className="asin-export-control-group">
                      <label>Marketplace</label>
                      <div className="asin-export-marketplace-switch" role="radiogroup" aria-label="Marketplace">
                        {[
                          { value: 'all', label: 'ALL' },
                          { value: 'amazon', label: 'Amazon' },
                          { value: 'ajio', label: 'AJIO' },
                        ].map(option => (
                          <button
                            type="button"
                            role="radio"
                            aria-checked={marketplace === option.value}
                            aria-label={option.value === 'amazon' ? 'Amazon' : option.label}
                            key={option.value}
                            className={marketplace === option.value ? 'is-selected' : ''}
                            onClick={() => handleMarketplaceChange(option.value)}
                          >
                            {option.value === 'amazon' ? <span className="asin-export-amazon-wordmark">amazon</span> : option.label}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="asin-export-control-group" ref={sellerPickerRef}>
                      <label htmlFor="asin-export-seller-picker">Sellers {selectedSellerIds.length > 0 && <span className="asin-export-count-badge">{selectedSellerIds.length}</span>}</label>
                      <button
                        type="button"
                        id="asin-export-seller-picker"
                        role="combobox"
                        aria-label="Sellers"
                        className={`asin-export-seller-trigger${sellerPickerOpen ? ' is-open' : ''}`}
                        aria-haspopup="listbox"
                        aria-expanded={sellerPickerOpen}
                        onClick={() => setSellerPickerOpen(open => !open)}
                      >
                        <span className="asin-export-selected-sellers">
                          {selectedSellerOptions.length > 0
                            ? selectedSellerOptions.slice(0, 2).map(seller => <span key={seller.id} className="asin-export-seller-tag">{seller.name}</span>)
                            : <span className="asin-export-placeholder">All sellers included by default</span>}
                          {selectedSellerOptions.length > 2 && <span className="asin-export-seller-more">+{selectedSellerOptions.length - 2} more</span>}
                        </span>
                        <ChevronDown size={16} />
                      </button>
                      {sellerPickerOpen && (
                        <div className="asin-export-seller-menu">
                          <div className="asin-export-seller-search">
                            <Search size={14} />
                            <input
                              autoFocus
                              value={sellerSearch}
                              onChange={event => setSellerSearch(event.target.value)}
                              placeholder="Search sellers"
                              aria-label="Search sellers"
                            />
                            {sellerSearch && <button type="button" aria-label="Clear seller search" onClick={() => setSellerSearch('')}><X size={13} /></button>}
                          </div>
                          {sellerOptions.length > 0 && (
                            <button type="button" className="asin-export-select-all-sellers" onClick={toggleAllSellers}>
                              <span className="asin-export-menu-check">{sellerOptions.every(seller => selectedSellerIds.includes(seller.id)) && <Check size={12} />}</span>
                              {sellerOptions.every(seller => selectedSellerIds.includes(seller.id)) ? 'Clear all sellers' : `Select all ${sellerOptions.length} sellers`}
                            </button>
                          )}
                          <div className="asin-export-seller-options" role="listbox" aria-multiselectable="true">
                            {searchedSellerOptions.length > 0 ? searchedSellerOptions.map(seller => {
                              const selected = selectedSellerIds.includes(seller.id);
                              return (
                                <button type="button" role="option" aria-selected={selected} className={`asin-export-seller-option${selected ? ' is-selected' : ''}`} key={seller.id} onClick={() => toggleSeller(seller.id)}>
                                  <span className="asin-export-menu-check">{selected && <Check size={12} />}</span>
                                  <span><strong>{seller.name}</strong><small>{seller.sellerId} · {seller.marketplace}</small></span>
                                </button>
                              );
                            }) : <div className="asin-export-empty-option">No sellers found</div>}
                          </div>
                        </div>
                      )}
                    </div>
                    {activeFilterTags.length > 0 && (
                      <div className="asin-export-active-filters">
                        <label>Active filters on this export</label>
                        <div>{activeFilterTags.map(tag => <span className={`asin-export-filter-tag is-${tag.color}`} key={tag.key}>{tag.label}</span>)}</div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              <section className="asin-export-card asin-export-fields-card" aria-labelledby="export-fields-heading">
                <div className="asin-export-section-heading asin-export-fields-heading">
                  <span className="asin-export-step">2</span>
                  <h3 id="export-fields-heading">Data Fields</h3>
                  <span className="asin-export-field-count">{selectedFields.length} / {ALL_ASIN_FIELDS.length}</span>
                  <button type="button" className="asin-export-secondary-button" onClick={toggleAllFields}>
                    {isAllSelected ? <Trash2 size={13} /> : <CheckSquare size={13} />}
                    {isAllSelected ? 'Clear' : 'Select All'}
                  </button>
                </div>
                <div className="asin-export-field-tools">
                  <label className="asin-export-field-search">
                    <Search size={14} />
                    <input value={fieldSearch} onChange={event => setFieldSearch(event.target.value)} placeholder="Search fields…" aria-label="Search fields" />
                    {fieldSearch && <button type="button" aria-label="Clear field search" onClick={() => setFieldSearch('')}><X size={13} /></button>}
                  </label>
                  <div className="asin-export-category-pills" role="tablist" aria-label="Field categories">
                    <button type="button" role="tab" aria-selected={fieldCatFilter === 'All'} className={fieldCatFilter === 'All' ? 'is-active' : ''} onClick={() => setFieldCatFilter('All')}>All</button>
                    {FIELD_CATEGORIES.map(category => {
                      const meta = CATEGORY_META[category];
                      const selectedCount = ALL_ASIN_FIELDS.filter(field => field.category === category && selectedFields.includes(field.key)).length;
                      return <button type="button" role="tab" aria-selected={fieldCatFilter === category} className={fieldCatFilter === category ? 'is-active' : ''} key={category} onClick={() => setFieldCatFilter(category)}><span style={{ color: meta.color }}>{meta.icon}</span>{category}{selectedCount > 0 && <em style={{ background: meta.color }}>{selectedCount}</em>}</button>;
                    })}
                  </div>
                </div>
                <div className="asin-export-fields-scroll">
                  {fieldGroups ? fieldGroups.map(group => {
                    const allKeys = ALL_ASIN_FIELDS.filter(field => field.category === group.category).map(field => field.key);
                    const selectedCount = allKeys.filter(key => selectedFields.includes(key)).length;
                    const groupSelected = allKeys.length > 0 && selectedCount === allKeys.length;
                    return (
                      <div className="asin-export-field-group" key={group.category}>
                        <div className="asin-export-field-group-heading" style={{ borderLeftColor: CATEGORY_META[group.category]?.color }}>
                          <span className="asin-export-field-group-icon" style={{ color: CATEGORY_META[group.category]?.color, background: CATEGORY_META[group.category]?.bg }}>{CATEGORY_META[group.category]?.icon}</span>
                          <strong>{group.category}</strong><small>{selectedCount}/{allKeys.length}</small>
                          <button type="button" onClick={() => toggleCategory(group.category)}>{groupSelected ? 'Clear' : 'All'}</button>
                        </div>
                        <div className="asin-export-field-grid">{group.fields.map(renderFieldChip)}</div>
                      </div>
                    );
                  }) : <div className="asin-export-field-grid asin-export-flat-field-grid">{visibleFields.map(renderFieldChip)}</div>}
                  {visibleFields.length === 0 && <div className="asin-export-no-fields">No fields match “{fieldSearch}”</div>}
                </div>
              </section>

              <section className="asin-export-card asin-export-format-card" aria-labelledby="export-format-heading">
                <div className="asin-export-section-heading">
                  <span className="asin-export-step">3</span>
                  <h3 id="export-format-heading">Output Format</h3>
                </div>
                <div className="asin-export-format-grid">
                  <div className="asin-export-control-group">
                    <label>Timeframe</label>
                    <div className="asin-export-date-options" role="radiogroup" aria-label="Timeframe">
                      {[
                        ['all', 'All Time'], ['today', 'Today'], ['yesterday', 'Yesterday'],
                        ['7days', '7 Days'], ['30days', '30 Days'], ['custom', 'Custom'],
                      ].map(([value, label]) => <button type="button" role="radio" aria-checked={dateOption === value} className={dateOption === value ? 'is-selected' : ''} key={value} onClick={() => setDateOption(value)}>{label}</button>)}
                    </div>
                    {dateOption === 'custom' && <RangePicker className="asin-export-range-picker" value={customDateRange} onChange={setCustomDateRange} getPopupContainer={trigger => trigger.parentElement} />}
                    {isHistoricalRange && <span className="asin-export-history-note">Historical mode — exports day-by-day snapshot data</span>}
                  </div>
                  <div className="asin-export-control-group">
                    <label>File type</label>
                    <div className="asin-export-format-options">
                      {[
                        { value: 'csv', name: 'CSV', desc: 'Fast · Universal', icon: <FileText size={20} /> },
                        { value: 'xlsx', name: 'Excel', desc: 'Styled · Formatted', icon: <FileSpreadsheet size={20} /> },
                      ].map(format => <button type="button" key={format.value} className={`asin-export-format-option${exportFormat === format.value ? ' is-selected' : ''}`} onClick={() => setExportFormat(format.value)}><span>{format.icon}</span><strong>{format.name}</strong><small>{format.desc}</small></button>)}
                    </div>
                  </div>
                </div>
              </section>

              {error && <div className="asin-export-error" role="alert"><AlertCircle size={16} /><span>{error}</span><button type="button" aria-label="Dismiss error" onClick={() => setError(null)}><X size={14} /></button></div>}
            </div>
          )}
        </main>

        {step === 1 && activeTab === 'export' && (
          <footer className="asin-export-footer">
            <span>{selectedFields.length} fields · {exportType === 'selected' ? `${selectedAsinIds.length} items` : 'filtered view'} · {exportFormat.toUpperCase()}</span>
            <div>
              <button type="button" className="asin-export-cancel-button" onClick={handleClose} disabled={exporting}>Cancel</button>
              <button type="button" className="asin-export-primary-button" onClick={handleExport} disabled={selectedFields.length === 0 || exporting}>
                <Download size={14} /> {exporting ? 'Generating…' : `Export ${exportFormat.toUpperCase()}`}
              </button>
            </div>
          </footer>
        )}
      </section>
    </div>
  );

  return typeof document === 'undefined' ? modal : createPortal(modal, document.body);
};

export default ExportAsinModal;
