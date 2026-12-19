import React, { useState, useCallback } from 'react';
import { Tabs, Spin } from 'antd';
import {
  PackageOutlined, KeyOutlined, DollarCircleOutlined, TruckOutlined, BarChartOutlined,
} from '@ant-design/icons';
import { MasterSkuPage } from './MasterSkuPage';
import { VendorCodesPage } from './VendorCodesPage';
import { SaleCostPage } from './SaleCostPage';
import { PoDfCostPage } from './PoDfCostPage';
import { AnalyticsPage } from './AnalyticsPage';
import { TABS, TABS_CONFIG } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const { TabPane } = Tabs;

// Icon components mapping
const iconMap = {
  Package2: PackageOutlined,
  Key: KeyOutlined,
  DollarSign: DollarCircleOutlined,
  Truck: TruckOutlined,
  BarChart3: BarChartOutlined,
};

export function SaleCostMarginModuleLayout() {
  const [activeTab, setActiveTab] = useState(TABS.MASTER_SKU);

  const handleTabChange = useCallback((key) => {
    setActiveTab(key);
  }, []);

  return (
    <div className={styles.moduleLayout}>
      <Tabs
        activeKey={activeTab}
        onChange={handleTabChange}
        type="card"
        items={TABS_CONFIG.map(tab => {
          const IconComponent = iconMap[tab.icon];
          return {
            key: tab.key,
            label: (
              <span>
                {IconComponent ? <IconComponent style={{ marginRight: 8 }} /> : null}
                {tab.label}
              </span>
            ),
            children: null, // Content rendered below based on activeTab
          };
        })}
        className={styles.tabs}
      >
        <TabPane tab="" key={TABS.MASTER_SKU} className={styles.tabPane}>
          <MasterSkuPage />
        </TabPane>
        <TabPane tab="" key={TABS.VENDOR_CODES} className={styles.tabPane}>
          <VendorCodesPage />
        </TabPane>
        <TabPane tab="" key={TABS.SALE_COST} className={styles.tabPane}>
          <SaleCostPage />
        </TabPane>
        <TabPane tab="" key={TABS.PO_DF_COST} className={styles.tabPane}>
          <PoDfCostPage />
        </TabPane>
        <TabPane tab="" key={TABS.ANALYTICS} className={styles.tabPane}>
          <AnalyticsPage />
        </TabPane>
      </Tabs>
    </div>
  );
}

export default SaleCostMarginModuleLayout;