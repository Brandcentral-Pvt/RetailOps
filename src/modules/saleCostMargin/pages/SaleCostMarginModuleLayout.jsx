import React from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Tabs } from 'antd';
import { AccountBookOutlined, BarChartOutlined, DollarCircleOutlined, KeyOutlined, PercentageOutlined, ProductOutlined, TruckOutlined } from '@ant-design/icons';
import { useAuth } from '../../../contexts/AuthContext';
import { canAccessRoute } from '../../../navigation/navigationRegistry.mjs';
import { MasterSkuPage } from './MasterSkuPage';
import { VendorCodesPage } from './VendorCodesPage';
import { MarginsPage } from './MarginsPage';
import { TaxConfigPage } from './TaxConfigPage';
import { SaleCostPage } from './SaleCostPage';
import { PoDfCostPage } from './PoDfCostPage';
import { AnalyticsPage } from './AnalyticsPage';
import { MODULE_PATH, TABS, TABS_CONFIG } from '../constants';
import styles from './SaleCostMarginPages.module.css';

const TAB_VIEW = {
  [TABS.MASTER_SKU]: { icon: <ProductOutlined />, page: <MasterSkuPage /> },
  [TABS.VENDOR_CODES]: { icon: <KeyOutlined />, page: <VendorCodesPage /> },
  [TABS.MARGINS]: { icon: <PercentageOutlined />, page: <MarginsPage /> },
  [TABS.TAX_CONFIG]: { icon: <AccountBookOutlined />, page: <TaxConfigPage /> },
  [TABS.SALE_COST]: { icon: <DollarCircleOutlined />, page: <SaleCostPage /> },
  [TABS.PO_DF_COST]: { icon: <TruckOutlined />, page: <PoDfCostPage /> },
  [TABS.ANALYTICS]: { icon: <BarChartOutlined />, page: <AnalyticsPage /> },
};

/**
 * Module shell. Each tab has its own route (/sale-cost-margin/<tab>), which
 * passes `tab`; only the tabs the user's permissions allow are offered.
 */
export function SaleCostMarginModuleLayout({ tab }) {
  const navigate = useNavigate();
  const { user } = useAuth();

  const allowedTabs = TABS_CONFIG.filter(item => canAccessRoute(user, `${MODULE_PATH}/${item.key}`));
  if (allowedTabs.length === 0) return <Navigate to="/unauthorized" replace />;
  if (!allowedTabs.some(item => item.key === tab)) return <Navigate to={`${MODULE_PATH}/${allowedTabs[0].key}`} replace />;

  return (
    <div className={styles.moduleLayout}>
      <Tabs
        activeKey={tab}
        onChange={key => navigate(`${MODULE_PATH}/${key}`)}
        destroyOnHidden
        items={allowedTabs.map(item => ({
          key: item.key,
          label: item.label,
          icon: TAB_VIEW[item.key].icon,
          children: TAB_VIEW[item.key].page,
        }))}
      />
    </div>
  );
}

export default SaleCostMarginModuleLayout;
