import { Spinner } from "@/components/Spinner";
import React, { useState, useEffect, useRef } from 'react';
import KPICard from '../components/KPICard';
import ProgressBar from '../components/common/ProgressBar';
import { useAuth } from '../contexts/AuthContext';
import { isDashboardGlobal } from '../utils/dashboardScope.mjs';
import { describeGlobalScrape, describeScrapeReceipt } from '../components/asins/asinSyncAdmission.mjs';
import { marketSyncApi, scraperApi } from '../services/api';
import { PageLoader } from '@/components/application/loading-indicator/PageLoader';
import { LoadingIndicator } from '@/components/application/loading-indicator/loading-indicator';
import { 
  RefreshCcw, 
  Play, 
  CloudDownload, 
  Clock, 
  CheckCircle, 
  PauseCircle, 
  AlertTriangle, 
  Info,
  Rocket
} from 'lucide-react';

const ScrapeTasksPage = () => {
  const { user, hasPermission } = useAuth();
  const canManage = hasPermission('scraping_manage');
  const grants = user?.permissions || [];
  const canScrapeAll = canManage && isDashboardGlobal(user) && (grants.includes('*') || !grants.some(p => p.startsWith('marketplace_')));
  const [tasks, setTasks] = useState([]);
  const [readError, setReadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState({}); // sellerId -> boolean
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const pollingInterval = useRef(null);

  const loadSyncTasks = async (showLoader = true) => {
    if (showLoader) setLoading(true);
    else setRefreshing(true);
    
    try {
      const response = await marketSyncApi.getSyncTasks();
      if (response?.success !== true || !Array.isArray(response.tasks)) throw new Error();
      setTasks(response.tasks);
      setReadError(false);
    } catch {
      setTasks([]);
      setReadError(true);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadSyncTasks();
    pollingInterval.current = setInterval(() => {
      if (!document.hidden) loadSyncTasks(false);
    }, 30000);
    const onVisibility = () => { if (!document.hidden) loadSyncTasks(false); };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      if (pollingInterval.current) clearInterval(pollingInterval.current);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const handleScrapeAll = async () => {
    if (!canScrapeAll || bulkSyncing) return;
    if (!window.confirm('Request catalog scrapes for all eligible active sellers?')) {
      return;
    }

    setBulkSyncing(true);
    try {
      const result = describeGlobalScrape(await marketSyncApi.syncAll());
      alert(result.message);
      loadSyncTasks(false);
    } catch (err) {
      console.error('Bulk scrape failed:', err);
      alert('Failed: ' + err.message);
    } finally {
      setBulkSyncing(false);
    }
  };

  const handleStartSync = async (sellerId) => {
    setSyncing(prev => ({ ...prev, [sellerId]: true }));
    try {
      const response = await scraperApi.syncSeller(sellerId);
      void loadSyncTasks(false);
      alert(describeScrapeReceipt(response).message);
    } catch (error) {
      console.error('Failed to start extraction:', error);
      alert('Failed: ' + error.message);
    } finally {
      setSyncing(prev => ({ ...prev, [sellerId]: false }));
    }
  };

  const handleFetchResults = async (sellerId) => {
    setSyncing(prev => ({ ...prev, [sellerId]: true }));
    try {
      const response = await scraperApi.getSyncStatus(sellerId);
      loadSyncTasks(false);
      const summary = response.summary || {};
      alert(summary.totalAsins
        ? `Scraper data: ${summary.scrapedOk} scraped, ${summary.scrapedFailed} failed of ${summary.totalAsins} ASINs (last ${summary.lastScrapedAt || 'never'})`
        : 'No scraper data yet for this seller.');
    } catch (error) {
      console.error('Failed to sync results:', error);
      alert('Failed: ' + error.message);
    } finally {
      setSyncing(prev => ({ ...prev, [sellerId]: false }));
    }
  };

  const getStatusBadge = (status) => {
    const map = {
      'UNKNOWN': { className: 'badge-idle', icon: Clock, label: 'No recorded job' },
      'QUEUED': { className: 'badge-idle', icon: Clock, label: 'Queued' },
      'RUNNING': { className: 'badge-running', icon: RefreshCcw, label: 'Running', spin: true },
      'COMPLETED': { className: 'badge-success', icon: CheckCircle, label: 'Completed' },
      'PARTIAL': { className: 'badge-warning', icon: AlertTriangle, label: 'Partial' },
      'SKIPPED': { className: 'badge-idle', icon: Clock, label: 'Skipped' },
      'INTERRUPTED': { className: 'badge-warning', icon: AlertTriangle, label: 'Interrupted' },
      'CANCELLING': { className: 'badge-warning', icon: RefreshCcw, label: 'Cancelling', spin: true },
      'STOPPED': { className: 'badge-warning', icon: PauseCircle, label: 'Stopped' },
      'PAUSED': { className: 'badge-warning', icon: PauseCircle, label: 'Paused' },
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
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const kpis = [
    { title: 'Amazon sellers', value: tasks.length.toString(), icon: 'Store', trend: 0, trendType: 'neutral' },
    { title: 'Active Syncs', value: tasks.filter(t => t.status === 'RUNNING').length.toString(), icon: 'RefreshCcw', trend: 0, trendType: 'neutral' },
    { title: 'ASINs in latest jobs', value: tasks.reduce((acc, t) => acc + (t.asinCount || 0), 0).toLocaleString(), icon: 'Package', trend: 0, trendType: 'neutral' },
    { title: 'Sellers with a job', value: tasks.filter(t => t.jobId).length.toString(), icon: 'Store', trend: 0, trendType: 'neutral' },
  ];

  if (loading) return <Spinner />;

  return (
    <div className="scrape-tasks-container container-fluid p-4">
      <style>{`
        .scrape-tasks-container {
          background: #f9fafb;
          min-height: 100vh;
        }
        .page-header-v2 {
          margin-bottom: 2rem;
        }
        .page-title {
          font-weight: 700;
          letter-spacing: -0.02em;
          color: #111827;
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
        .badge-running { 
          background: rgba(59, 130, 246, 0.1); 
          color: #0288D1;
          box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.1);
        }
        .badge-success { background: rgba(16, 185, 129, 0.1); color: #2E7D32; }
        .badge-warning { background: rgba(245, 158, 11, 0.1); color: #E65100; }
        .badge-danger { background: rgba(239, 68, 68, 0.1); color: #C62828; }
        
        .spin {
          animation: bi-spin 2s linear infinite;
        }
        @keyframes bi-spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }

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
        .data-table-v2 tbody tr:last-child td {
          border-bottom: none;
        }
        .data-table-v2 tbody tr:hover {
          background-color: #f9fafb;
        }
        
        .btn-action-group .btn {
          border-radius: 8px;
          font-weight: 500;
          padding: 0.5rem;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.2s cubic-bezier(0.4, 0, 0.2, 1);
        }
        
        .hint-card {
          background: #fff;
          border: 1px solid #e5e7eb;
          border-left: 4px solid #0288D1;
          border-radius: 12px;
          padding: 1.25rem;
          box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);
        }
        
        .avatar-glow {
          box-shadow: 0 0 0 4px rgba(59, 130, 246, 0.05);
        }

        .font-monospace {
          font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace !important;
        }
      `}</style>

      <div className="page-header-v2">
        <div className="d-flex justify-content-between align-items-center flex-wrap gap-4">
          <div>
            <p className="text-muted small mb-0">Latest recorded Playwright job for each Amazon seller in your scope.</p>
          </div>
          <div className="d-flex gap-2">
            <button className="btn btn-white shadow-sm border px-3 d-flex align-items-center gap-2" onClick={() => loadSyncTasks(true)} disabled={refreshing}>
              {refreshing ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true"></span> : <RefreshCcw size={16} />}
              Refresh Status
            </button>
            {canScrapeAll && <button 
                className="btn btn-outline-primary shadow-sm px-3 d-flex align-items-center gap-2" 
                onClick={handleScrapeAll} 
                disabled={bulkSyncing || loading}
            >
                {bulkSyncing ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true"></span> : <CloudDownload size={16} />}
                {bulkSyncing ? 'Scraping...' : 'Scrape All Sellers'}
            </button>}
            <button className="btn btn-primary shadow-sm px-4 d-flex align-items-center gap-2" onClick={async () => {
              try { const health = await scraperApi.getHealth(); alert(health.ready ? 'Scraper browser ready.' : 'Scraper browser unavailable.'); }
              catch { alert('Scraper health could not be verified.'); }
            }}>
              <Rocket size={16} />
              Check browser health
            </button>
          </div>
        </div>
      </div>

      {!readError && <div className="row g-4 mb-5">
        {kpis.map((kpi, idx) => (
          <div key={idx} className="col-md-3">
            <KPICard 
              title={kpi.title} 
              value={kpi.value} 
              icon={kpi.icon} 
              trend={kpi.trend} 
              trendType={kpi.trendType} 
            />
          </div>
        ))}
      </div>}

      <div className="data-table-v2 mb-5">
        <div className="px-4 py-3 border-bottom d-flex align-items-center justify-content-between bg-white sticky-top shadow-sm-bottom">
          <h6 className="mb-0 text-dark fw-bold">Seller scraper jobs</h6>
          <div className="small text-muted">{tasks.length} sellers</div>
        </div>
        <div className="table-responsive">
          <table className="table data-table mb-0">
            <thead>
              <tr>
                <th style={{ width: '25%' }}>Seller Details</th>
                <th style={{ width: '20%' }}>Latest job ID</th>
                <th style={{ width: '15%' }}>Latest job</th>
                <th style={{ width: '15%' }}>Current Status</th>
                <th style={{ width: '15%' }}>Progress</th>
                <th className="text-end" style={{ width: '10%' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {tasks.length === 0 ? (
                <tr>
                  <td colSpan="6" className="text-center py-5">
                    <div className="text-muted opacity-50">
                      <div className="mb-3"><RefreshCcw size={48} /></div>
                      {readError ? 'Seller jobs could not be loaded. Refresh to retry.' : 'No Amazon sellers in this scope.'}
                    </div>
                  </td>
                </tr>
              ) : (
                tasks.map(task => (
                  <tr key={task.sellerId}>
                    <td>
                      <div className="d-flex align-items-center">
                        <div className="avatar-sm bg-primary text-white rounded-3 d-flex align-items-center justify-content-center me-3 avatar-glow" style={{ width: '38px', height: '38px', fontSize: '1rem', fontWeight: '700' }}>
                          {(task.sellerName || task.sellerId || '?').substring(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <div className="fw-bold text-dark" style={{ fontSize: '0.9rem' }}>{task.sellerName}</div>
                          <div className="text-muted small" style={{ fontSize: '0.75rem' }}>{task.marketplace}</div>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div className="d-flex flex-column">
                        <div className="font-monospace text-primary fw-medium" style={{ fontSize: '0.75rem', letterSpacing: '-0.01em' }}>{task.jobId || 'No recorded job'}</div>
                      </div>
                    </td>
                    <td>
                      <div className="d-flex flex-column">
                        <span className="fw-bold text-dark" style={{ fontSize: '0.85rem' }}>{task.jobId ? `${task.asinCount} ASINs` : 'No job data'}</span>
                        <span className="text-muted x-small" style={{ fontSize: '0.7rem' }}>Last completed: {task.lastSync ? formatDate(task.lastSync) : 'Unknown'}</span>
                      </div>
                    </td>
                    <td>{getStatusBadge(task.status)}</td>
                    <td>
                      {task.progress != null ? <div style={{ width: '120px' }}>
                        <ProgressBar 
                          value={task.progress} 
                          color={task.status === 'RUNNING' ? 'primary' : 'success'} 
                          size="sm" 
                        />
                        <div className="progress-hint x-small text-muted mt-1 fw-medium">{task.progress}% processed</div>
                      </div> : <span className="text-muted">Unavailable</span>}
                    </td>
                    <td className="text-end">
                      <div className="btn-action-group d-flex gap-2 justify-content-end">
                        <button 
                          className="btn btn-outline-primary" 
                          onClick={() => handleStartSync(task.sellerId)}
                          disabled={!canManage || !task.isActive || ['RUNNING', 'QUEUED', 'CANCELLING'].includes(task.status) || syncing[task.sellerId]}
                          title="Trigger extraction"
                        >
                          {syncing[task.sellerId] ? <span className="icon-[svg-spinners--eclipse]" aria-hidden="true"></span> : <Play size={18} />}
                        </button>
                        <button 
                          className="btn btn-outline-success" 
                          onClick={() => handleFetchResults(task.sellerId)}
                          disabled={syncing[task.sellerId]}
                          title="View recorded results"
                        >
                          <CloudDownload size={18} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      
      <div className="hint-card d-flex align-items-start gap-3">
        <div className="icon-box bg-primary-subtle p-2 rounded-3 text-primary">
          <Info size={20} />
        </div>
        <div>
          <h6 className="fw-bold text-dark mb-1">Seller scrape jobs</h6>
          <p className="text-muted small mb-0">
            Start a seller scrape or inspect its latest recorded results.
          </p>
        </div>
      </div>
    </div>
  );
};

export default ScrapeTasksPage;
