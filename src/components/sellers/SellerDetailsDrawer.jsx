import React, { useEffect, useState } from 'react';
import { Alert, Button, Drawer, Empty, Skeleton, Space, Tag } from 'antd';
import { ArrowUpRight, Building2, ChartNoAxesCombined, Package, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import { sellerApi } from '../../services/api';
import styles from './SellerWorkspaceModals.module.css';
import { formatRecordedSellerTimestamp as recordedDate } from './sellerPresentation.mjs';

const count = value => value == null || !Number.isFinite(Number(value)) ? 'Not recorded' : Number(value).toLocaleString('en-IN');
const marketLabel = value => {
  const normal = String(value || '').trim().toLowerCase();
  if (['amazon', 'amazon.in', 'amazon india', 'amazon_in', 'amazon-in'].includes(normal)) return 'Amazon.in';
  return ({ ajio: 'Ajio', myntra: 'Myntra' })[normal] || value || 'Not recorded';
};
function Detail({ label, children }) {
  return <div className={styles.detailItem}><dt>{label}</dt><dd>{children ?? 'Not recorded'}</dd></div>;
}

export default function SellerDetailsDrawer({
  seller, onClose, refreshKey = 0, canEdit = false, canViewCatalog = false,
  canSync = false, onEdit, onOpenCatalog, onOpenIntelligence, onSync, syncing = false,
}) {
  const id = seller?._id || seller?.id;
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([id, refreshKey, attempt]);
  const [result, setResult] = useState({ key: null, profile: null, error: null });
  const loading = result.key !== key;
  const profile = !loading && !result.error ? result.profile : null;
  const error = !loading ? result.error : null;

  useEffect(() => {
    const controller = new AbortController();
    sellerApi.getById(id, { limit: 1 }, { signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return;
      const profile = response?.seller || response?.data?.seller;
      if (!profile || (profile._id || profile.id) !== id) throw new Error('Seller details could not be read.');
      setResult({ key, profile, error: null });
    }).catch(error => {
      if (!controller.signal.aborted) setResult({ key, profile: null, error: error.message || 'Seller details could not be loaded.' });
    });
    return () => controller.abort();
  }, [id, key]);

  return (
    <Drawer open onClose={onClose} size="min(760px, 100vw)" destroyOnHidden rootClassName={styles.detailsDrawer}
      title={`Seller details: ${seller?.name || 'Storefront'}`}
      extra={<Button aria-label="Refresh seller details" icon={<RefreshCw size={15} />} loading={loading} onClick={() => setAttempt(value => value + 1)} />}
      footer={<div className={styles.drawerFooter}><span className={styles.muted}>Seller profile and recorded catalog information</span><Button onClick={onClose}>Close seller details</Button></div>}
    >
      <div data-testid="seller-details" className={styles.detailBody} aria-busy={loading}>
        {loading ? <Skeleton active paragraph={{ rows: 9 }} /> : error ? <Alert role="alert" type="error" showIcon title="Seller details are unavailable" description={error} action={<Button onClick={() => setAttempt(value => value + 1)}>Retry seller details</Button>} /> : !profile ? <Empty description="Seller details are unavailable." /> : <>
          <div className={styles.profileHero}>
            <span className={styles.profileIcon}><Building2 size={26} /></span>
            <div className={styles.profileHeading}><span className={styles.eyebrow}>{marketLabel(profile.marketplace)}</span><h2>{profile.name}</h2><code>{profile.sellerId || 'No external seller ID'}</code></div>
            <Tag color={profile.status === 'Active' ? 'success' : 'default'}>{profile.status === 'Active' ? 'Active' : 'Paused'}</Tag>
          </div>
          <div className={styles.detailActions}>
            {onOpenIntelligence && <Button aria-label="Seller intelligence" icon={<ChartNoAxesCombined size={15} aria-hidden="true" />} onClick={() => onOpenIntelligence(profile)}>Seller intelligence</Button>}
            {canViewCatalog && <Button type="primary" icon={<Package size={15} />} onClick={() => onOpenCatalog?.(profile)}>Open catalog</Button>}
            {canEdit && <Button onClick={() => onEdit?.(profile)}>Edit seller</Button>}
            {canSync && profile.status === 'Active' && <Button icon={<RefreshCw size={15} />} loading={syncing} onClick={() => onSync?.(profile._id || profile.id)}>Sync seller</Button>}
          </div>
          {profile.status !== 'Active' && <Alert type="info" showIcon title="This seller is paused" description="Its records are retained. Resume the seller before starting catalog changes or synchronization." />}
          <section className={styles.detailSection} aria-labelledby="seller-catalog-summary"><h3 id="seller-catalog-summary"><Package size={16} />Catalog summary</h3>
            <div className={styles.countGrid}><div><span>Total catalog records</span><strong>{count(profile.totalAsins)}</strong></div><div><span>Active catalog records</span><strong>{count(profile.activeAsins)}</strong></div></div>
            {canViewCatalog && <button className={styles.textAction} onClick={() => onOpenCatalog?.(profile)}>Inspect this seller's catalog <ArrowUpRight size={14} /></button>}
          </section>
          <section className={styles.detailSection} aria-labelledby="seller-profile-heading"><h3 id="seller-profile-heading"><Building2 size={16} />Storefront profile</h3><dl className={styles.detailsGrid}>
            <Detail label="Marketplace">{marketLabel(profile.marketplace)}</Detail><Detail label="Seller ID"><code>{profile.sellerId || 'Not recorded'}</code></Detail>
            {Object.hasOwn(profile, 'email') && <Detail label="Contact email">{profile.email || 'Not recorded'}</Detail>}
            <Detail label="Priority">{profile.isPriority ? 'High priority' : 'Standard'}</Detail>
            <Detail label="Created">{recordedDate(profile.createdAt)}</Detail><Detail label="Profile updated">{recordedDate(profile.updatedAt)}</Detail>
            <Detail label="Last recorded catalog sync">{recordedDate(profile.lastScraped)}</Detail>
          </dl></section>
          <section className={styles.detailSection} aria-labelledby="seller-managers-heading"><h3 id="seller-managers-heading"><Users size={16} />Account managers</h3>
            {profile.managers?.length ? <ul className={styles.managerList}>{profile.managers.map(manager => <li key={manager._id || manager.id}>
              <span className={styles.managerAvatar}>{manager.firstName?.[0] || 'M'}{manager.lastName?.[0] || ''}</span><div><strong>{[manager.firstName, manager.lastName].filter(Boolean).join(' ') || 'Assigned manager'}</strong>{manager.email && <span>{manager.email}</span>}</div>
            </li>)}</ul> : <p className={styles.muted}>No account managers assigned.</p>}
          </section>
          <section className={styles.detailSection} aria-labelledby="seller-integration-heading"><h3 id="seller-integration-heading"><ShieldCheck size={16} />Integration settings</h3><dl className={styles.detailsGrid}>
            <Detail label="Live sync configured">{typeof profile.liveSyncConfigured === 'boolean' ? (profile.liveSyncConfigured ? 'Configured' : 'Not configured') : 'Not recorded'}</Detail><Detail label="Live sync enabled">{typeof profile.liveSyncEnabled === 'boolean' ? (profile.liveSyncEnabled ? 'Enabled' : 'Disabled') : 'Not recorded'}</Detail>
            {Object.hasOwn(profile, 'octoparseId') && <Detail label="Provider task">{profile.octoparseId || 'Not assigned'}</Detail>}
            <Detail label="Plan">{profile.plan || profile.sellerPlan || 'Not recorded'}</Detail><Detail label="Scrape limit">{count(profile.scrapeLimit)}</Detail>
          </dl><p className={styles.fieldHint}>Configuration flags describe saved settings. They do not confirm a successful provider connection.</p></section>
        </>}
      </div>
    </Drawer>
  );
}
