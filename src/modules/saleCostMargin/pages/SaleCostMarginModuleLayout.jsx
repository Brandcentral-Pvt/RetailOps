import React, { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Tabs } from 'antd';
import {
  ProductOutlined,
  KeyOutlined,
  DollarCircleOutlined,
  TruckOutlined,
  BarChartOutlined,
} from '@ant-design/icons';
import { MasterSkuPage } from './MasterSkuPage';
import { VendorCodesPage } from './VendorCodesPage';
import { SaleCostPage } from './SaleCostPage';
import { PoDfCostPage } from './PoDfCostPage';
import { AnalyticsPage } from './AnalyticsPage';
import { TABS, TABS_CONFIG } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const iconMap = {
  Package2: ProductOutlined,
  Key: KeyOutlined,
  DollarSign: DollarCircleOutlined,
  Truck: TruckOutlined,
  BarChart3: BarChartOutlined,
};

const tabComponentMap = {
  [TABS.MASTER_SKU]: MasterSkuPage,
  [TABS.VENDOR_CODES]: VendorCodesPage,
  [TABS.SALE_COST]: SaleCostPage,
  [TABS.PO_DF_COST]: PoDfCostPage,
  [TABS.ANALYTICS]: AnalyticsPage,
};

const VALID_TAB_KEYS = new Set(Object.values(TABS));

export function SaleCostMarginModuleLayout() {
  const location = useLocation();
  const navigate = useNavigate();

  const activeTab = useMemo(() => {
    const segment = location.pathname.split('/').filter(Boolean)[1];
    return segment && VALID_TAB_KEYS.has(segment) ? segment : TABS.MASTER_SKU;
  }, [location.pathname]);

  const handleTabChange = useCallback(
    (key) => {
      navigate(`/sale-cost-margin/${key}`);
    },
    [navigate]
  );

  const items = useMemo(
    () =>
      TABS_CONFIG.map((tab) => {
        const IconComponent = iconMap[tab.icon];
        const TabComponent = tabComponentMap[tab.key];
        return {
          key: tab.key,
          label: (
            <span>
              {IconComponent ? <IconComponent style={{ marginRight: 8 }} /> : null}
              {tab.label}
            </span>
          ),
          children: (
            <div className={styles.tabPane}>
              <TabComponent />
            </div>
          ),
        };
      }),
    []
  );

  return (
    <div className={styles.moduleLayout}>
      <Tabs
        activeKey={activeTab}
        onChange={handleTabChange}
        type="card"
        items={items}
        destroyOnHidden
        className={styles.tabs}
      />
    </div>
  );
}

export default SaleCostMarginModuleLayout;
