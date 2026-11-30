import React from 'react';
import { Skeleton } from 'antd';
import {
  ShopOutlined, CheckCircleOutlined, PauseCircleOutlined,
  DatabaseOutlined, GlobalOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import styles from './SellerWorkspaceChrome.module.css';

const formatCount = value => value == null ? 'N/A' : Number(value).toLocaleString('en-IN');

export default function SellerStatsStrip({ dbStats, statsLoading, onStatClick, activeStatus = 'all', statsError }) {
  const stats = [
    { label: 'Total Stores', key: 'totalStores', icon: <ShopOutlined />, hint: 'Matching your filters' },
    { label: 'Active', key: 'activeStores', icon: <CheckCircleOutlined />, status: 'Active', hint: 'View active sellers', tone: 'success' },
    { label: 'Paused', key: 'pausedStores', icon: <PauseCircleOutlined />, status: 'Paused', hint: 'View paused sellers', tone: 'muted' },
    { label: 'Total ASINs', key: 'totalAsins', icon: <DatabaseOutlined />, hint: 'Across these sellers' },
    { label: 'Marketplaces', key: 'marketplaces', icon: <GlobalOutlined />, hint: 'Known marketplaces' },
    { label: 'Refreshed in 24h', key: 'activeToday', icon: <ThunderboltOutlined />, hint: 'Recorded seller syncs' },
  ];

  return (
    <section className={styles.statsSection} data-testid="seller-stats" aria-label="Seller statistics" aria-busy={statsLoading}>
      <div className={styles.statsGrid}>
        {stats.map(stat => {
          const interactive = Boolean(stat.status && onStatClick);
          const Element = interactive ? 'button' : 'div';
          return (
            <Element
              key={stat.key}
              className={`${styles.statCard} ${interactive ? styles.statButton : ''}`}
              {...(interactive ? {
                type: 'button',
                onClick: () => onStatClick('status', activeStatus === stat.status ? 'all' : stat.status),
                'aria-pressed': activeStatus === stat.status,
                'aria-label': `${stat.label} sellers: ${formatCount(dbStats?.[stat.key])}`,
                disabled: !dbStats,
              } : {})}
            >
              <span className={styles.statLabel}>{stat.label}</span>
              <span className={styles.statMain}>
                {statsLoading && !dbStats
                  ? <Skeleton.Input active size="small" className={styles.statSkeleton} />
                  : <strong className={styles.statValue}>{formatCount(dbStats?.[stat.key])}</strong>}
                <span className={`${styles.statIcon} ${stat.tone === 'success' ? styles.successIcon : ''}`} aria-hidden="true">{stat.icon}</span>
              </span>
              <span className={styles.statHint}>{!dbStats && !statsLoading ? (statsError ? 'Statistics unavailable' : 'No statistics available') : stat.hint}</span>
            </Element>
          );
        })}
      </div>
    </section>
  );
}
