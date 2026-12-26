import { Spinner } from "@/components/Spinner";
import React, { useState, useEffect, useRef, useCallback } from 'react';
import KPICard from '../components/KPICard';
import ProgressBar from '../components/common/ProgressBar';
import { useAuth } from '../contexts/AuthContext';
import { describeScrapeReceipt } from '../components/asins/asinSyncAdmission.mjs';
import { scraperApi } from '../services/api';
import { 
  Store, 
  RefreshCcw, 
  Package, 
  Percent, 
  Play, 
  XCircle, 
  RotateCcw, 
  Clock, 
  CheckCircle, 
  AlertTriangle, 
  Info,
  Activity,
  Server,
  Zap
} from 'lucide-react';

const ScraperDashboardPage = () => {
  const { hasPermission } = useAuth();
  const canManage = hasPermission('scraping_manage');
  const [health, setHealth] = useState(null);
  const [stats, setStats] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [sellers, setSellers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState([]);
  const readVersion = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [actingOn, setActingOn] = useState({}); // jobId -> action
  const [polling, setPolling] = useState(false);
  const pollingInterval = useRef(null);

  const loadAll = useCallback(async (showLoader = true) => {
    const version = ++readVersion.current;
    if (showLoader) setLoading(true);
    else setRefreshing(true);
    try {
      const [healthRes, statsRes, jobsRes, sellersRes] = await Promise.allSettled([
        scraperApi.getHealth(),
        scraperApi.getStats(),
        scraperApi.getJobs({ limit: 20 }),
        scraperApi.getSellersSummary(),
      ]);
      if (version !== readVersion.current) return;
      const healthData = healthRes.status === 'fulfilled' && healthRes.value?.success === true ? healthRes.value : null;
      const jobStats = statsRes.status === 'fulfilled' && statsRes.value?.success === true ? statsRes.value.stats : null;
      const jobRows = jobsRes.status === 'fulfilled' && Array.isArray(jobsRes.value?.jobs) ? jobsRes.value.jobs : null;
      const sellerRows = sellersRes.status === 'fulfilled' && Array.isArray(sellersRes.value?.sellers) ? sellersRes.value.sellers : null;
      setHealth(healthData);
      setStats(jobStats);
      setJobs(jobRows || []);
      setSellers(sellerRows || []);
      setUnavailable([!healthData && 'Browser health', !jobStats && 'Job totals', !jobRows && 'Job history', !sellerRows && 'Seller summaries'].filter(Boolean));
    } finally {
      if (version === readVersion.current) { setLoading(false); setRefreshing(false); }
    }
  }, []);

  useEffect(() => {
    loadAll();
    pollingInterval.current = setInterval(() => {
      if (!document.hidden) loadAll(false);
    }, 15000);
    const onVisibility = () => { if (!document.hidden) loadAll(false); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      readVersion.current++;
      if (pollingInterval.current) clearInterval(pollingInterval.current);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadAll]);

  const handleStartScrape = async (seller) => {
    setActingOn(prev => ({ ...prev, [seller.sellerId]: 'start' }));
    try {
      const res = await scraperApi.startScrape({ sellerId: seller.sellerId });
      alert(describeScrapeReceipt(res).message);
      loadAll(false);
    } catch (error) {
      alert('Failed: ' + error.message);
    } finally {
      setActingOn(prev => ({ ...prev, [seller.sellerId]: null }));
    }
  };

  const handleCancelJob = async (jobId) => {
    setActingOn(prev => ({ ...prev, [jobId]: 'cancel' }));
    try {
      const res = await scraperApi.cancelJob(jobId);
      alert(res.status === 'CANCELLING'
        ? 'Cancellation requested. The job is stopping; check its recorded status below.'
        : res.status === 'CANCELLED' ? 'Job cancelled.' : 'Cancellation did not stop an active job. Check its recorded status below.');
      loadAll(false);
    } catch (error) {
      alert('Failed: ' + error.message);
    } finally {
      setActingOn(prev => ({ ...prev, [jobId]: null }));
    }
  };

  const handleRetryJob = async (jobId) => {
    setActingOn(prev => ({ ...prev, [jobId]: 'retry' }));
    try {
      const res = await scraperApi.retryJob(jobId);
      alert(res.accepted === false && res.count === 0 ? 'There are no eligible records to retry.' : describeScrapeReceipt(res).message);
      loadAll(false);
    } catch (error) {
      alert('Failed: ' + error.message);
    } finally {
      setActingOn(prev => ({ ...prev, [jobId]: null }));
    }
  };

  const getStatusBadge = (status) => {
    const map = {
      'QUEUED': { className: 'badge-idle', icon: Clock, label: 'Queued' },
      'RUNNING': { className: 'badge-running', icon: RefreshCcw, label: 'Running', spin: true },
      'CANCELLING': { className: 'badge-warning', icon: Clock, label: 'Stopping' },
      'COMPLETED': { className: 'badge-success', icon: CheckCircle, label: 'Completed' },
      'PARTIAL': { className: 'badge-warning', icon: AlertTriangle, label: 'Partially completed' },
      'SKIPPED': { className: 'badge-warning', icon: Info, label: 'Skipped' },
      'CANCELLED': { className: 'badge-warning', icon: XCircle, label: 'Cancelled' },
      'FAILED': { className: 'badge-danger', icon: AlertTriangle, label: 'Failed' },
    };
    const { className, icon: Icon, label, spin } = map[status] || { className: 'badge-idle', icon: Clock, label: status };
    return (
      <span className={`sync-status-badge ${className}`}>
        {spin ? <span className="icon-[svg-spinners--eclipse] me-1" style={{ fontSize: 14 }} aria-hidden="true" /> : <Icon size={14} className="me-1" />}
        {label}
      </span>
    );
  };

  const formatDate = (dateStr) => {
    if (!dateStr) return 'Never';
    const date = new Date(dateStr);
    if (isNaN(date)) return 'Never';
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const calcProgress = (job) => {
    if (!job || !job.TotalAsins) return 0;
    const done = (job.CompletedAsins || 0) + (job.FailedAsins || 0) + (job.SkippedAsins || 0) + (job.CancelledAsins || 0);
    return Math.min(100, Math.round((done / job.TotalAsins) * 100));
  };


  const kpis = [
    { title: 'Scraper Ready', value: health?.ready ? (health.headless ? 'Headless' : 'Visible') : 'Unknown', icon: 'Server', trend: 0, trendType: health?.ready ? 'up' : 'neutral' },
    { title: 'Total Jobs', value: stats?.totalJobs?.toString() ?? 'Unknown', icon: 'Activity', trend: 0, trendType: 'neutral' },
    { title: 'ASINs Scraped', value: stats?.asinsScraped?.toLocaleString() ?? 'Unknown', icon: 'Package', trend: 0, trendType: 'neutral' },
    { title: 'Active Jobs', value: stats?.activeJobs?.toString() ?? 'Unknown', icon: 'Zap', trend: 0, trendType: 'neutral' },
  ];

  if (loading) return <Spinner />;

  return (
    <div className="scraper-dashboard-container container-fluid p-4">
      <style>{`
        .scraper-dashboard-container {
          background: #f9fafb;
          min-height: 100vh;
        }
        .sync-status-badge {
          padding: 0.35rem 0.75rem;
          border-radius: 9999px;
          font-size: 0.75rem;
          font-weight: 600;
          display: inline-flex;
          align-items: center;
          letter-spacing: 0.01em;
          text-transform: uppercase;
        }
        .badge-idle { background: #f3f4f6; color: #4b5563; }
        .badge-running { background: rgba(59, 130, 246, 0.1); color: #0288D1; }
        .badge-success { background: rgba(16, 185, 129, 0.1); color: #2E7D32; }
        .badge-warning { background: rgba(245, 158, 11, 0.1); color: #E65100; }
        .badge-danger { background: rgba(239, 68, 68, 0.1); color: #C62828; }

        .data-table-v2 {
          background: #fff;
          border-radius: 12px;
          border: 1px solid #e5e7eb;
          overflow: hidden;
          box-shadow: 0 1px 3px rgba(0,0,0,0.05);
        }
        .data-table-v2 thead th {
          background: #fafafa;
          padding: 0.875rem 1.25rem;
          font-size: 0.65rem;
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.05em;
          color: #6b7280;
          border-bottom: 1px solid #e5e7eb;
        }
        .data-table-v2 tbody td {
          padding: 1rem 1.25rem;
          border-bottom: 1px solid #f3f4f6;
          vertical-align: middle;
        }
        .data-table-v2 tbody tr:last-child td { border-bottom: none; }
        .data-table-v2 tbody tr:hover { background-color: #f9fafb; }
        .font-monospace {
          font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace !important;
        }
      `}</style>

      <div className="d-flex justify-content-between align-items-center flex-wrap gap-3 mb-4">
        <div>
          <h4 className="fw-bold mb-1">Playwright Scraper</h4>
          <p className="text-muted small mb-0">Review Playwright jobs, inspect results and start a seller scrape.</p>
        </div>
        <div className="d-flex gap-2">
          <button className="btn btn-white shadow-sm border px-3 d-flex align-items-center gap-2" onClick={() => loadAll(true)} disabled={refreshing}>
            {refreshing ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true"></span> : <RefreshCcw size={16} />}
            Refresh
          </button>
          <span className={`align-self-center small fw-semibold ${health?.ready ? 'text-success' : 'text-danger'}`}>
            {health?.ready ? `Playwright ${health.browserVersion}` : 'Browser readiness unknown'}
          </span>
        </div>
      </div>

      {unavailable.length > 0 && <p role="alert" className="alert alert-warning">Could not load {unavailable.join(', ')}. Refresh to retry.</p>}
      <div className="row g-4 mb-4">
        {kpis.map((kpi, idx) => (
          <div key={idx} className="col-md-3">
            <KPICard title={kpi.title} value={kpi.value} icon={kpi.icon} trend={kpi.trend} trendType={kpi.trendType} />
          </div>
        ))}
      </div>

      <div className="data-table-v2 mb-5">
        <div className="px-4 py-3 border-bottom d-flex align-items-center justify-content-between bg-white">
          <h6 className="mb-0 text-dark fw-bold">Recent Scrape Jobs</h6>
          <div className="small text-muted">{jobs.length} Jobs</div>
        </div>
        <div className="table-responsive">
          <table className="table data-table mb-0">
            <thead>
              <tr>
                <th>Job ID</th>
                <th>Type / Target</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Completed</th>
                <th>Failed</th>
                <th>Started</th>
                <th className="text-end">Actions</th>
              </tr>
            </thead>
            <tbody>
              {jobs.length === 0 ? (
                <tr>
                  <td colSpan="8" className="text-center py-5">
                    <div className="text-muted opacity-50">
                      <div className="mb-3"><Activity size={48} /></div>
                      {unavailable.includes('Job history') ? 'Job history could not be loaded.' : 'No recorded jobs.'}
                    </div>
                  </td>
                </tr>
              ) : (
                jobs.map(job => (
                  <tr key={job.Id} data-job-id={job.Id}>
                    <td>
                      <div className="font-monospace text-primary fw-medium" style={{ fontSize: '0.75rem' }}>{job.Id?.slice(0, 13)}</div>
                      <div className="text-muted x-small" style={{ fontSize: '0.7rem' }}>{job.JobType || 'SCRAPE'}</div>
                    </td>
                    <td>
                      <div>
                        <div className="fw-bold text-dark" style={{ fontSize: '0.85rem' }}>{job.TargetId?.slice(0, 16) || 'Bulk'}</div>
                        <div className="text-muted x-small" style={{ fontSize: '0.7rem' }}>{job.TargetType}</div>
                      </div>
                    </td>
                    <td>{getStatusBadge(job.Status)}{job.RecoveryPending && <div className="small text-muted mt-1">Waiting for recovery</div>}</td>
                    <td>
                      <div style={{ width: '120px' }}>
                        <ProgressBar value={calcProgress(job)} color={job.Status === 'COMPLETED' ? 'success' : ['QUEUED', 'RUNNING'].includes(job.Status) ? 'primary' : job.Status === 'FAILED' ? 'danger' : 'warning'} size="sm" />
                        <div className="x-small text-muted mt-1 fw-medium">{calcProgress(job)}% processed</div>
                        {(job.SkippedAsins > 0 || job.CancelledAsins > 0) && <div className="x-small text-muted">{job.SkippedAsins || 0} skipped · {job.CancelledAsins || 0} cancelled</div>}
                      </div>
                    </td>
                    <td>{job.CompletedAsins ?? 0}<span className="text-muted x-small"> / {job.TotalAsins ?? 0}</span></td>
                    <td className={job.FailedAsins ? 'text-danger fw-semibold' : ''}>{job.FailedAsins ?? 0}</td>
                    <td className="small text-muted">{formatDate(job.StartedAt || job.CreatedAt)}</td>
                    <td className="text-end">
                      <div className="d-flex gap-2 justify-content-end">
                        {canManage && (job.Status === 'RUNNING' || job.Status === 'QUEUED') && (
                          <button className="btn btn-outline-danger" title="Cancel job" disabled={!!actingOn[job.Id]}
                            onClick={() => handleCancelJob(job.Id)}>
                            {actingOn[job.Id] === 'cancel' ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true"></span> : <XCircle size={16} />}
                          </button>
                        )}
                        {canManage && (['FAILED', 'CANCELLED', 'PARTIAL', 'INTERRUPTED'].includes(job.Status) && (job.TotalAsins || 0) > (job.CompletedAsins || 0) + (job.SkippedAsins || 0)) && (
                          <button className="btn btn-outline-primary" title="Retry failed ASINs" disabled={!!actingOn[job.Id]}
                            onClick={() => handleRetryJob(job.Id)}>
                            {actingOn[job.Id] === 'retry' ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true"></span> : <RotateCcw size={16} />}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="data-table-v2 mb-5">
        <div className="px-4 py-3 border-bottom d-flex align-items-center justify-content-between bg-white">
          <h6 className="mb-0 text-dark fw-bold">Sellers</h6>
          <div className="small text-muted">{sellers.length} Sellers</div>
        </div>
        <div className="table-responsive">
          <table className="table data-table mb-0">
            <thead>
              <tr>
                <th>Seller</th>
                <th>Total ASINs</th>
                <th>Scraped</th>
                <th>Last Scraped</th>
                <th className="text-end">Actions</th>
              </tr>
            </thead>
            <tbody>
              {sellers.length === 0 ? (
                <tr>
                  <td colSpan="5" className="text-center py-5 text-muted">
                    <div className="mb-3"><Store size={48} className="opacity-50" /></div>
                    {unavailable.includes('Seller summaries') ? 'Seller summaries could not be loaded.' : 'No sellers found.'}
                  </td>
                </tr>
              ) : (
                sellers.map(seller => (
                  <tr key={seller.sellerId}>
                    <td>
                      <div className="d-flex align-items-center">
                        <div className="bg-primary text-white rounded-3 d-flex align-items-center justify-content-center me-3" style={{ width: '38px', height: '38px', fontSize: '1rem', fontWeight: '700' }}>
                          {(seller.sellerName || seller.sellerId || '?').substring(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div className="fw-bold text-dark" style={{ fontSize: '0.9rem' }}>{seller.sellerName}</div>
                          <div className="font-monospace text-muted x-small" style={{ fontSize: '0.7rem' }}>{seller.sellerId.slice(0, 13)}</div>
                        </div>
                      </div>
                    </td>
                    <td className="fw-bold text-dark">{seller.totalAsins?.toLocaleString()}</td>
                    <td className="text-success fw-semibold">{seller.scrapedCount?.toLocaleString()}</td>
                    <td className="small text-muted">{formatDate(seller.lastScrapedAt)}</td>
                    <td className="text-end">
                      <button className="btn btn-outline-primary btn-sm d-inline-flex align-items-center gap-2" 
                        onClick={() => handleStartScrape(seller)}
                        disabled={!canManage || !!actingOn[seller.sellerId]}>
                        {actingOn[seller.sellerId] === 'start' ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true"></span> : <Play size={14} />}
                        Scrape
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

    </div>
  );
};

export default ScraperDashboardPage;
