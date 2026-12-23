import {hasEffectivePermission,hasAnyEffectivePermission} from './effectivePermissions.mjs';

// Shared policy keys use the actual React Router route patterns. Unknown keys fail closed.
const policies={
  "/dashboard": {
    "any": [
      "dashboard_view",
      "targets_view"
    ]
  },
  "/dashboard-v2": {
    "all": [
      "dashboard_view"
    ]
  },
  "/sku-report": {
    "all": [
      "skureport_view"
    ]
  },
  "/parent-asin-report": {
    "all": [
      "parentreport_view"
    ]
  },
  "/month-wise-report": {
    "all": [
      "monthlyreport_view"
    ]
  },
  "/asin-tracker": {
    "all": [
      "asinmanager_view"
    ]
  },
  "/keyword-research": {
    "all": [
      "keywords_view"
    ]
  },
  "/amazon-creators-top-sellers": {
    "all": [
      "asinmanager_view"
    ]
  },
  "/ads-manager": {
    "all": [
      "adsreport_view"
    ]
  },
  "/gms-tracker": {
    "all": [
      "gms_tracker_view"
    ]
  },
  "/profit-loss": {
    "all": [
      "pnlreport_view"
    ]
  },
  "/inventory": {
    "all": [
      "inventoryreport_view"
    ]
  },
  "/users": {
    "all": [
      "users_view"
    ]
  },
  "/roles": {
    "all": [
      "roles_view"
    ]
  },
  "/team-management": {
    "all": [
      "roles_view"
    ]
  },
  "/settings": {
    "all": [
      "settings_manage"
    ]
  },
  "/settings/backups": { "all": ["settings_manage"] },
  "/api-keys": {
    "all": [
      "apikeys_manage"
    ]
  },
  "/file-manager": {
    "all": [
      "files_manage"
    ]
  },
  "/upload-export": {
    "all": [
      "asinmanager_import"
    ]
  },
  "/alerts": {
    "all": [
      "activitylogs_view"
    ]
  },
  "/activity-log": {
    "all": [
      "activitylogs_view"
    ]
  },
  "/alert-rules": {
    "all": [
      "rules_view"
    ]
  },
  "/rule-sets": {
    "all": [
      "rules_view"
    ]
  },
  "/rule-sets/new": {
    "all": [
      "rules_manage"
    ]
  },
  "/rule-sets/:id": {
    "all": [
      "rules_manage"
    ]
  },
  "/scrape-tasks": {
    "all": [
      "scraping_view"
    ]
  },
  "/scraper": {
    "all": [
      "scraping_view"
    ]
  },
  "/live-sync-tracker": {
    "all": [
      "scraping_view"
    ]
  },
  "/live-data-inspector": {
    "all": [
      "scraping_view"
    ]
  },
  "/live-sync": {
    "all": [
      "scraping_view"
    ]
  },
  "/scheduled-runs": {
    "all": [
      "scraping_view"
    ]
  },
  "/sellers": {
    "all": [
      "seller_view"
    ]
  },
  "/seller-tracker": {
    "all": [
      "asintracker_view"
    ]
  },
  "/seller-tracker/:sellerId": {
    "all": [
      "asintracker_view"
    ]
  },
  "/target-achievement": {
    "all": [
      "targets_view"
    ]
  },
  "/target-achievement/dashboard": {
    "all": [
      "targets_view"
    ]
  },
  "/target-achievement/create": {
    "all": [
      "targets_view"
    ],
    "any": [
      "targets_create",
      "targets_edit"
    ]
  },
  "/revenue-calculator": {
    "all": [
      "calculator_view"
    ]
  },
  "/tasks": {
    "any": [
      "tasks_view",
      "tasks_manage"
    ]
  },
  "/tasks/my-day": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/management": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/buy-box": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/oos-replenishment": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/asp": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/support-cases": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/seller-communications": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/df-orders": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/purchase-orders": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/listing-optimization": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/performance-monitoring": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/daily-business-reports": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/templates": {
    "all": [
      "tasks_manage"
    ]
  },
  "/tasks/templates/:id": {
    "all": [
      "tasks_manage"
    ]
  },
  "/tasks/schedules": {
    "all": [
      "tasks_view",
      "tasks_manage"
    ]
  },
  "/tasks/operations": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/reviews": {
    "all": [
      "tasks_view",
      "tasks_approve"
    ]
  },
  "/tasks/archive": {
    "all": [
      "tasks_view"
    ]
  },
  "/tasks/reports": {
    "all": [
      "tasks_view"
    ]
  },
  "/webhooks": {
    "all": [
      "rules_manage"
    ]
  },
  "/sale-cost-margin": {
    "any": [
      "sale_cost_margin_view",
      "sale_cost_margin_import",
      "sale_cost_margin_export",
      "sale_cost_analytics_view",
      "po_df_cost_view",
      "po_df_cost_import",
      "po_df_cost_export"
    ]
  },
  "/sale-cost-margin/master-sku": {
    "any": [
      "sale_cost_margin_view",
      "sale_cost_margin_import",
      "sale_cost_margin_export",
      "sale_cost_margin_manage_master_sku"
    ]
  },
  "/sale-cost-margin/vendor-codes": {
    "any": [
      "po_df_cost_view",
      "po_df_cost_import",
      "po_df_cost_export",
      "po_df_cost_manage_vendor_codes"
    ]
  },
  "/sale-cost-margin/margins": {
    "any": [
      "sale_cost_margin_view",
      "sale_cost_margin_import",
      "sale_cost_margin_export"
    ]
  },
  "/sale-cost-margin/tax-config": {
    "any": [
      "sale_cost_margin_view",
      "sale_cost_margin_import",
      "sale_cost_margin_export"
    ]
  },
  "/sale-cost-margin/sale-cost": {
    "any": [
      "sale_cost_margin_view",
      "sale_cost_margin_import",
      "sale_cost_margin_export"
    ]
  },
  "/sale-cost-margin/po-df-cost": {
    "any": [
      "po_df_cost_view",
      "po_df_cost_import",
      "po_df_cost_export"
    ]
  },
  "/sale-cost-margin/analytics": {
    "any": [
      "sale_cost_analytics_view"
    ]
  }
};
for(const policy of Object.values(policies)){if(policy.all)Object.freeze(policy.all);if(policy.any)Object.freeze(policy.any);Object.freeze(policy);}
export const ROUTE_POLICIES=Object.freeze(policies);
export const NAVIGATION_SECTIONS=Object.freeze([
  {
    "id": "overview",
    "label": "Workspace"
  },
  {
    "id": "catalog",
    "label": "Catalog & Marketplace"
  },
  {
    "id": "automation",
    "label": "Automation & Operations"
  },
  {
    "id": "intelligence",
    "label": "Intelligence"
  },
  {
    "id": "system",
    "label": "System & Control"
  }
].map(Object.freeze));
export const NAVIGATION_ITEMS=Object.freeze([
  {
    "key": "dashboard",
    "label": "Dashboard",
    "path": "/dashboard",
    "icon": "LayoutDashboard",
    "section": "overview",
    "aliases": [
      "/",
      "/dashboard-v2"
    ]
  },
  {
    "key": "sellers",
    "label": "Sellers",
    "path": "/sellers",
    "icon": "Store",
    "section": "overview",
    "aliases": []
  },
  {
    "key": "tasks",
    "label": "Tasks",
    "path": "/tasks",
    "icon": "ListTodo",
    "section": "overview",
    "aliases": []
  },
  {
    "key": "asin-manager",
    "label": "ASIN Manager",
    "path": "/asin-tracker",
    "icon": "Package",
    "section": "catalog",
    "aliases": []
  },
  {
    "key": "ads-manager",
    "label": "Ads Intelligence",
    "path": "/ads-manager",
    "icon": "BarChart3",
    "section": "catalog",
    "aliases": [
      "/ads-report"
    ]
  },
  {
    "key": "keyword-research",
    "label": "Keyword Research",
    "path": "/keyword-research",
    "icon": "Search",
    "section": "catalog",
    "aliases": []
  },
  {
    "key": "amazon-creators-top-sellers",
    "label": "Amazon Creators Top Sellers",
    "path": "/amazon-creators-top-sellers",
    "icon": "Store",
    "section": "catalog",
    "aliases": []
  },
  {
    "key": "gms-tracker",
    "label": "GMS Tracker",
    "path": "/gms-tracker",
    "icon": "TrendingUp",
    "section": "catalog",
    "aliases": []
  },
  {
    "key": "seller-tracker",
    "label": "Seller Tracker",
    "path": "/seller-tracker",
    "icon": "Activity",
    "section": "catalog",
    "aliases": []
  },
  {
    "key": "parent-trends",
    "label": "Parent Trends",
    "path": "/parent-asin-report",
    "icon": "TrendingUp",
    "section": "catalog",
    "aliases": []
  },
  {
    "key": "sku-analysis",
    "label": "SKU Analysis",
    "path": "/sku-report",
    "icon": "ScanSearch",
    "section": "catalog",
    "aliases": []
  },
  {
    "key": "rule-sets",
    "label": "Rule Sets",
    "path": "/rule-sets",
    "icon": "Zap",
    "section": "automation",
    "aliases": []
  },
  {
    "key": "scheduled-runs",
    "label": "Scheduled Runs",
    "path": "/scheduled-runs",
    "icon": "Clock",
    "section": "automation",
    "aliases": []
  },
  {
    "key": "scraper",
    "label": "Scraper",
    "path": "/scraper",
    "icon": "ScanSearch",
    "section": "automation",
    "aliases": [
      "/scrape-tasks"
    ]
  },
  {
    "key": "live-sync-tracker",
    "label": "Live Sync Tracker",
    "path": "/live-sync-tracker",
    "icon": "RefreshCcw",
    "section": "automation",
    "aliases": [
      "/live-data-inspector",
      "/live-sync"
    ]
  },
  {
    "key": "profit-loss",
    "label": "Profit & Loss",
    "path": "/profit-loss",
    "icon": "PieChart",
    "section": "intelligence",
    "aliases": []
  },
  {
    "key": "inventory",
    "label": "Inventory",
    "path": "/inventory",
    "icon": "Warehouse",
    "section": "intelligence",
    "aliases": []
  },
  {
    "key": "target-achievement",
    "label": "Target vs Achievement",
    "path": "/target-achievement",
    "icon": "Target",
    "section": "intelligence",
    "aliases": []
  },
  {
    "key": "monthly-recap",
    "label": "Monthly Recap",
    "path": "/month-wise-report",
    "icon": "Calendar",
    "section": "intelligence",
    "aliases": []
  },
  {
    "key": "activity-log",
    "label": "Activity Log",
    "path": "/activity-log",
    "icon": "Activity",
    "section": "system",
    "aliases": [
      "/alerts"
    ]
  },
  {
    "key": "users",
    "label": "Users",
    "path": "/users",
    "icon": "Users",
    "section": "system",
    "aliases": []
  },
  {
    "key": "team-management",
    "label": "Team Map",
    "path": "/team-management",
    "icon": "Map",
    "section": "system",
    "aliases": []
  },
  {
    "key": "roles",
    "label": "Roles & Permissions",
    "path": "/roles",
    "icon": "KeyRound",
    "section": "system",
    "aliases": []
  },
  {
    "key": "upload-export",
    "label": "Data Migration",
    "path": "/upload-export",
    "icon": "Database",
    "section": "system",
    "aliases": []
  },
  {
    "key": "file-manager",
    "label": "File Manager",
    "path": "/file-manager",
    "icon": "FolderOpen",
    "section": "system",
    "aliases": []
  },
  {
    "key": "api-keys",
    "label": "API Keys",
    "path": "/api-keys",
    "icon": "KeyRound",
    "section": "system",
    "aliases": []
  },
  {
    "key": "settings",
    "label": "Settings",
    "path": "/settings",
    "icon": "Settings",
    "section": "system",
    "aliases": []
  },
  {
    "key": "webhooks",
    "label": "Webhooks",
    "path": "/webhooks",
    "icon": "Webhook",
    "section": "system",
    "aliases": []
  },
  {
    "key": "sale-cost-margin",
    "label": "Sale Cost Margin",
    "path": "/sale-cost-margin",
    "icon": "DollarSign",
    "section": "intelligence",
    "aliases": [
      "/sale-cost-margin/master-sku",
      "/sale-cost-margin/vendor-codes",
      "/sale-cost-margin/margins",
      "/sale-cost-margin/tax-config",
      "/sale-cost-margin/sale-cost",
      "/sale-cost-margin/po-df-cost",
      "/sale-cost-margin/analytics"
    ]
  }
].map(item=>Object.freeze({...item,aliases:Object.freeze(item.aliases)})));

export function canAccessRoute(user,path){
 if(!user||!Object.hasOwn(ROUTE_POLICIES,path))return false;
 const policy=ROUTE_POLICIES[path];
 return (!policy.all||policy.all.every(permission=>hasEffectivePermission(user,permission)))&&(!policy.any||hasAnyEffectivePermission(user,policy.any));
}

export function visibleNavigation(user){
 const all=NAVIGATION_ITEMS.filter(item=>canAccessRoute(user,item.path));
 return Object.fromEntries([...NAVIGATION_SECTIONS.map(section=>[section.id,all.filter(item=>item.section===section.id)]),['all',all]]);
}

function pathMatches(path,base){
 return path===base||(base!=='/'&&path.startsWith(base+'/'));
}

export function activeNavigationItem(items,pathname){
 const path=String(pathname||'/').replace(/\/+$/,'')||'/';
 let selected=null,best=-1;
 for(const item of items||[]){
  for(const base of [item.path,...(item.aliases||[])]){
   if(pathMatches(path,base)&&base.length>best){selected=item;best=base.length;}
  }
 }
 return selected;
}

function taskLanding(user){
 if(hasEffectivePermission(user,'tasks_manage'))return hasEffectivePermission(user,'tasks_view')?'/tasks/operations':'/tasks/templates';
 if(hasEffectivePermission(user,'tasks_view'))return hasEffectivePermission(user,'tasks_approve')&&!hasEffectivePermission(user,'tasks_execute')?'/tasks/reviews':'/tasks/my-day';
 return null;
}

export function selectLanding(user,{greeted=false}={}){
 if(!user)return '/login';
 const tasks=taskLanding(user);
 if(!greeted&&['assigned','self'].includes(user.scope)&&tasks)return tasks;
 if(canAccessRoute(user,'/dashboard'))return '/dashboard';
 if(tasks)return tasks;
 return visibleNavigation(user).all[0]?.path||'/profile';
}
