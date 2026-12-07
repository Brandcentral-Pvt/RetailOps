import React from 'react';
import { Button, Dropdown } from 'antd';
import {
  PlusOutlined, DownOutlined, ThunderboltOutlined, HistoryOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import styles from './SellerWorkspaceChrome.module.css';

export default function SellerPageHeader({
  totalItems, loading, error, scopeLabel = 'Your authorized sellers',
  onOpenAddStore, globalSyncing, handleGlobalLiveSync,
  onScrapeAll, scrapingAll, canManage, canGlobalSync, canViewJobs, onOpenImportSellers,
}) {
  const operations = [
    {
      key: 'sync', label: globalSyncing ? 'Live sync in progress' : 'Live sync all sellers',
      icon: <ThunderboltOutlined aria-hidden="true" />, disabled: globalSyncing,
      onClick: handleGlobalLiveSync,
    },
    {
      key: 'scrape', label: 'Scrape all sellers', icon: <ThunderboltOutlined aria-hidden="true" />,
      disabled: scrapingAll, onClick: onScrapeAll,
    },
  ];

  return (
    <header className={styles.header}>
      <div className={styles.headingBlock}>
        <div className={styles.eyebrow}>Seller workspace</div>
        <h1 className={styles.title}>Seller Management</h1>
        <p className={styles.subtitle}>Manage storefronts, ownership and catalog activity in one place.</p>
        <div className={styles.scopeLine}>
          <span className={styles.scopeDot} aria-hidden="true" />
          <span>{scopeLabel}</span>
          <span className={styles.scopeDivider} aria-hidden="true">·</span>
          <span>{error ? 'Seller count unavailable' : loading ? 'Loading storefronts' : `${Number(totalItems || 0).toLocaleString('en-IN')} matching storefront${totalItems === 1 ? '' : 's'}`}</span>
        </div>
      </div>
      {(canManage || canGlobalSync || canViewJobs) && (
        <div className={styles.headerActions}>
          {canViewJobs && <Button href="/scraper" icon={<HistoryOutlined />} className={styles.headerButton}>Scraper jobs</Button>}
          {canGlobalSync && (
            <Dropdown menu={{ items: operations }} trigger={['click']} placement="bottomRight">
              <Button icon={<ThunderboltOutlined />} aria-label="Seller operations" className={styles.headerButton}>
                Operations <DownOutlined />
              </Button>
            </Dropdown>
          )}
          {canManage && onOpenImportSellers && (
            <Button icon={<UploadOutlined aria-hidden="true" />} aria-label="Import sellers" onClick={onOpenImportSellers} className={styles.headerButton}>
              Import sellers
            </Button>
          )}
          {canManage && (
            <Button type="primary" icon={<PlusOutlined />} onClick={onOpenAddStore} className={styles.headerButton}>
              Add seller
            </Button>
          )}
        </div>
      )}
    </header>
  );
}
