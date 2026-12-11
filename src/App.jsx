import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useParams, useLocation } from 'react-router-dom';
import { ConfigProvider, App as AntdApp } from 'antd';
import TooltipUniqueProvider from 'antd/es/tooltip/UniqueProvider';
import retailOpsTheme from './theme/antdTheme';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { SidebarProvider } from './contexts/SidebarContext';
import { PageTitleProvider } from './contexts/PageTitleContext';
import { DateRangeProvider } from './contexts/DateRangeContext';
import ProtectedRoute from './components/ProtectedRoute';
import {selectLanding} from './navigation/navigationRegistry.mjs';
import GlobalHeader from './components/header/GlobalHeader';
import { HeaderProvider } from './contexts/HeaderContext';
import RoutePageMeta from './components/layout/RoutePageMeta';
import RouteProgress from './components/ui/RouteProgress';
import ModuleFallback from './components/ui/ModuleFallback';
import Sidebar from './components/common/Sidebar';
import ErrorBoundary from './components/ErrorBoundary';
// import OpenAIShortcut from './components/ai/OpenAIShortcut'; // Disabled: RetailOps AI
const LoginPage = lazy(() => import('./pages/LoginPage'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage'));
import { SocketProvider } from './contexts/SocketContext';
import { ToastProvider } from './contexts/ToastContext';
import { OnboardingProvider, useOnboarding } from './contexts/OnboardingContext';
import { RefreshProvider } from './contexts/RefreshContext';
const OnboardingWizard = lazy(() => import('./components/onboarding/OnboardingWizard'));
const GlobalNotificationListener = lazy(() => import('./components/GlobalNotificationListener'));
import './App.css';

// Lazy load pages for better performance
const Dashboard = lazy(() => import('./pages/Dashboard'));
// ✅ Redesigned corporate dashboard (no legacy dashboard components) — serves / and /dashboard
const OpsCenter = lazy(() => import('./pages/opsCenter/OpsCenter'));
const DashboardV2 = lazy(() => import('./pages/DashboardV2'));
const SkuReport = lazy(() => import('./pages/SkuReport'));
const ParentAsinReport = lazy(() => import('./pages/ParentAsinReport'));
const MonthWiseReport = lazy(() => import('./pages/MonthWiseReport'));
const UploadExport = lazy(() => import('./pages/UploadExport'));
const AlertRulesPage = lazy(() => import('./pages/AlertRulesPage'));
const RuleSetsPage = lazy(() => import('./pages/RuleSetsPage'));
const RulesetBuilderPage = lazy(() => import('./pages/RulesetBuilderPage'));
const ProfitLossPage = lazy(() => import('./pages/ProfitLossPage'));
const InventoryPage = lazy(() => import('./pages/InventoryPage'));
const AsinManagerPage = lazy(() => import('./pages/AsinManagerPage'));
// Ads Intelligence = Ads Manager + Ads Report + AI Analyst in one rebuilt module
const AdsIntelligencePage = lazy(() => import('./pages/ads/AdsManagerPage'));
const GmsTrackerPage = lazy(() => import('./pages/GmsTrackerPage'));
const SellerAsinTrackerPage = lazy(() => import('./pages/SellerAsinTrackerPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const BackupMonitorPage = lazy(() => import('./pages/BackupMonitorPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const ScrapeTasksPage = lazy(() => import('./pages/ScrapeTasksPage'));
const ScraperDashboardPage = lazy(() => import('./pages/ScraperDashboardPage'));
const SellersPage = lazy(() => import('./pages/SellersPage'));
const ScheduledRunsPage = lazy(() => import('./pages/ScheduledRunsPage'));
const ActivityLog = lazy(() => import('./pages/ActivityLog'));
// DISABLED (2026-10-21): legacy Actions module removed — page kept for reference only.
// const GoalAchievementReport = lazy(() => import('./pages/GoalAchievementReport'));
const TargetVsAchievement = lazy(() => import('./pages/TargetVsAchievement'));
const TargetVsAchievementDashboard = lazy(() => import('./pages/TargetVsAchievementDashboard'));
const TargetCreationPage = lazy(() => import('./pages/TargetCreationPage'));
const RevenueCalculatorPage = lazy(() => import('./pages/RevenueCalculatorPage'));
// DISABLED (2026-10-21): legacy Actions module removed — page kept for reference only.
// const TemplateManagerPage = lazy(() => import('./pages/TemplateManagerPage'));

const TaskReportsPage = lazy(() => import('./modules/tasks/pages/CleanTasksWorkspace').then(module=>({default:module.CleanReports})));
const LegacyArchivePage = lazy(() => import('./modules/tasks/pages/LegacyArchivePage'));
const TasksModuleLayout = lazy(() => import('./modules/tasks/components/TasksModuleLayout'));
import { taskLanding, taskRedirect } from './modules/tasks/utils/taskNavigation';
const TaskTemplatesPage = lazy(() => import('./modules/tasks/pages/CleanTasksWorkspace').then(module=>({default:module.CleanTemplates})));
const RecurringTasksPage = lazy(() => import('./modules/tasks/pages/RecurringTasksPage'));
const MyDayPage = lazy(() => import('./modules/tasks/pages/CleanTasksWorkspace').then(module=>({default:module.CleanMyDay})));
const WorkflowWorkspacePreview = lazy(() => import('./modules/tasks/components/WorkflowWorkspacePreview'));
const ManagementR4Page = lazy(() => import('./modules/tasks/pages/ManagementR4Page'));
const BuyBoxR5Page = lazy(() => import('./modules/tasks/pages/BuyBoxR5Page'));
const OosR6Page = lazy(() => import('./modules/tasks/pages/OosR6Page'));
const AspR7Page = lazy(() => import('./modules/tasks/pages/AspR7Page'));
const CoordinationR8Page = lazy(() => import('./modules/tasks/pages/CoordinationR8Page'));
const DfR9Page = lazy(() => import('./modules/tasks/pages/DfR9Page'));
const PoR10Page = lazy(() => import('./modules/tasks/pages/PoR10Page'));
const ListingR11Page = lazy(() => import('./modules/tasks/pages/ListingR11Page'));
const PerformanceR12Page = lazy(() => import('./modules/tasks/pages/PerformanceR12Page'));
const ReportsR13Page = lazy(() => import('./modules/tasks/pages/ReportsR13Page'));

const ReviewQueuePage = lazy(() => import('./modules/tasks/pages/CleanTasksWorkspace').then(module=>({default:module.CleanReviews})));
const OperationsCenterPage = lazy(() => import('./modules/tasks/pages/CleanTasksWorkspace').then(module=>({default:module.CleanOperations})));
const TemplateDetailPage = lazy(() => import('./modules/tasks/pages/CanonicalTemplateIdentityPage'));
const LiveSyncTrackerPage = lazy(() => import('./pages/LiveSyncTrackerPage'));
const LiveDataInspectorPage = lazy(() => import('./pages/LiveDataInspectorPage'));
const LiveSyncPage = lazy(() => import('./pages/LiveSyncPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const Unauthorized = lazy(() => import('./pages/Unauthorized'));
const RolesPage = lazy(() => import('./pages/RolesPage'));
const ApiKeysPage = lazy(() => import('./pages/ApiKeysPage'));
const FileManagerPage = lazy(() => import('./pages/FileManagerPage'));
const TeamManagementPage = lazy(() => import('./pages/TeamManagementPage'));
const WebhookSettingsPage = lazy(() => import('./pages/WebhookSettingsPage'));
const SetupWizardPage = lazy(() => import('./pages/SetupWizardPage'));
const KeywordResearchPage = lazy(() => import('./pages/keywords/KeywordResearchPage'));
const AmazonCreatorsTopSellers = lazy(() => import('./pages/AmazonCreatorsTopSellers'));
// const AIChatPage = lazy(() => import('./pages/AIChatPage')); // Disabled: RetailOps AI

// Layout wrapper — flex row: Sidebar takes its own width, content fills the rest
function AppLayout({ children }) {
  return (
    <HeaderProvider>
      {/* <OpenAIShortcut /> */} {/* Disabled: RetailOps AI */}
      <div className="app-shell">
        <Sidebar />
        <div className="content-wrapper">
          <GlobalHeader />
          <main className="main-content">
            <div className="routes-container">
              {children}
            </div>
          </main>
        </div>
      </div>
    </HeaderProvider>
  );
}

import { PageLoading } from './components/Spinner';

// Legacy /pems/templates/:id bookmarks must keep the template id, so the
// target has to be interpolated rather than passed through as a literal path.
function LegacyTemplateRedirect() {
  const { id } = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={taskRedirect(`/tasks/templates/${encodeURIComponent(id)}`, search, hash)} replace />;
}

function TaskRedirect({ to, defaults }) {
  const { search, hash } = useLocation();
  const { hasPermission } = useAuth();
  return <Navigate to={taskRedirect(to || taskLanding(hasPermission), search, hash, defaults)} replace />;
}

// First landing of a session: employees (non-admin, non-global roles that can use
// Tasks) start on "My Day" — their plan for today. Admins and managers keep the
// Ops Center. MyDayPage marks the session as greeted, so a later visit to "/"
// (e.g. the Dashboard link) shows the dashboard instead of bouncing back.
function HomeRoute() {
  const { user } = useAuth();
  const greeted = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('landing.myday') === '1';
  const landing = selectLanding(user,{greeted});
  if (landing === '/dashboard') return <ProtectedRoute routePath="/dashboard"><OpsCenter /></ProtectedRoute>;
  return <Navigate to={landing} replace />;
}

function AppRoutes() {
  const { loading } = useAuth();
  const { showWizard, isLoading: onboardingLoading } = useOnboarding();

  if (loading || onboardingLoading) return <PageLoading message="Checking authentication..." />;

  return (
    <Suspense fallback={<PageLoading message="Loading..." />}>
      <RouteProgress />
      {showWizard && <OnboardingWizard />}
      <GlobalNotificationListener />
      <Routes>
        {/* Public routes */}
        <Route path="/login" element={<LoginPage />} />

        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/setup-wizard" element={<ProtectedRoute><SetupWizardPage /></ProtectedRoute>} />

        {/* Protected routes with sidebar + header layout */}
        <Route
          path="/*"
          element={
            <ProtectedRoute>
              <AppLayout>
                <ModuleFallback>
                <RoutePageMeta />
                <Routes>
                  <Route path="/" element={<HomeRoute />} />
                  <Route path="/dashboard" element={<ProtectedRoute routePath="/dashboard"><OpsCenter /></ProtectedRoute>} />
                  <Route path="/dashboard-v2" element={<ProtectedRoute routePath="/dashboard-v2"><DashboardV2 /></ProtectedRoute>} />
                  <Route path="/sku-report" element={<ProtectedRoute routePath="/sku-report"><SkuReport /></ProtectedRoute>} />
                  <Route path="/parent-asin-report" element={<ProtectedRoute routePath="/parent-asin-report"><ParentAsinReport /></ProtectedRoute>} />
                  <Route path="/month-wise-report" element={<ProtectedRoute routePath="/month-wise-report"><MonthWiseReport /></ProtectedRoute>} />
                  {/* Legacy route kept as a redirect: the Ads Report surface is now a view inside Ads Intelligence. */}
                  <Route path="/ads-report" element={<Navigate to="/ads-manager" replace />} />
<<<<<<< HEAD
                  <Route path="/asin-tracker" element={<ProtectedRoute permission="asinmanager_view"><AsinManagerPage /></ProtectedRoute>} />
                  <Route path="/keyword-research" element={<ProtectedRoute><KeywordResearchPage /></ProtectedRoute>} />
                  <Route path="/amazon-creators-top-sellers" element={<ProtectedRoute><AmazonCreatorsTopSellers /></ProtectedRoute>} />
                  <Route path="/ads-manager" element={<ProtectedRoute permission="adsreport_view"><AdsIntelligencePage /></ProtectedRoute>} />
                  <Route path="/gms-tracker" element={<ProtectedRoute permission="gms_tracker_view"><GmsTrackerPage /></ProtectedRoute>} />
                  <Route path="/profit-loss" element={<ProtectedRoute permission="pnlreport_view"><ProfitLossPage /></ProtectedRoute>} />
                  <Route path="/inventory" element={<ProtectedRoute permission="inventoryreport_view"><InventoryPage /></ProtectedRoute>} />
                  <Route path="/users" element={<ProtectedRoute permission="users_view"><UsersPage /></ProtectedRoute>} />
                  <Route path="/roles" element={<ProtectedRoute permission="roles_view"><RolesPage /></ProtectedRoute>} />
                  <Route path="/team-management" element={<ProtectedRoute permission="roles_view"><TeamManagementPage /></ProtectedRoute>} />
                  <Route path="/settings" element={<ProtectedRoute permission="settings_manage"><SettingsPage /></ProtectedRoute>} />
                  <Route path="/api-keys" element={<ProtectedRoute permission="apikeys_manage"><ApiKeysPage /></ProtectedRoute>} />
                  <Route path="/file-manager" element={<ProtectedRoute permission="files_manage"><FileManagerPage /></ProtectedRoute>} />
                  <Route path="/upload-export" element={<ProtectedRoute permission="asinmanager_import"><UploadExport /></ProtectedRoute>} />
                  <Route path="/alerts" element={<ProtectedRoute permission="activitylogs_view"><ActivityLog /></ProtectedRoute>} />
                  <Route path="/alert-rules" element={<ProtectedRoute permission="rules_view"><AlertRulesPage /></ProtectedRoute>} />
                  <Route path="/rule-sets" element={<ProtectedRoute permission="rules_view"><RuleSetsPage /></ProtectedRoute>} />
                  <Route path="/rule-sets/new" element={<ProtectedRoute permission="rules_manage"><RulesetBuilderPage /></ProtectedRoute>} />
                  <Route path="/rule-sets/:id" element={<ProtectedRoute permission="rules_manage"><RulesetBuilderPage /></ProtectedRoute>} />
                   <Route path="/scrape-tasks" element={<ProtectedRoute permission="scraping_view"><ScrapeTasksPage /></ProtectedRoute>} />
                   <Route path="/scraper" element={<ProtectedRoute permission="scraping_view"><ScraperDashboardPage /></ProtectedRoute>} />
                   <Route path="/live-sync-tracker" element={<ProtectedRoute permission="scraping_view"><LiveSyncPage /></ProtectedRoute>} />
                   <Route path="/live-data-inspector" element={<ProtectedRoute permission="scraping_view"><LiveSyncPage /></ProtectedRoute>} />
                   <Route path="/live-sync" element={<ProtectedRoute permission="scraping_view"><LiveSyncPage /></ProtectedRoute>} />
                  <Route path="/scheduled-runs" element={<ProtectedRoute permission="scraping_view"><ScheduledRunsPage /></ProtectedRoute>} />
                  <Route path="/sellers" element={<ProtectedRoute permission="seller_view"><ErrorBoundary><SellersPage /></ErrorBoundary></ProtectedRoute>} />
                  <Route path="/seller-tracker" element={<ProtectedRoute permission="asintracker_view"><ErrorBoundary><SellerAsinTrackerPage /></ErrorBoundary></ProtectedRoute>} />
                  <Route path="/seller-tracker/:sellerId" element={<ProtectedRoute permission="asintracker_view"><ErrorBoundary><SellerAsinTrackerPage /></ErrorBoundary></ProtectedRoute>} />
                  <Route path="/activity-log" element={<ProtectedRoute permission="activitylogs_view"><ActivityLog /></ProtectedRoute>} />
=======
                  <Route path="/asin-tracker" element={<ProtectedRoute routePath="/asin-tracker"><AsinManagerPage /></ProtectedRoute>} />
                  <Route path="/keyword-research" element={<ProtectedRoute routePath="/keyword-research"><KeywordResearchPage /></ProtectedRoute>} />
                  <Route path="/ads-manager" element={<ProtectedRoute routePath="/ads-manager"><AdsIntelligencePage /></ProtectedRoute>} />
                  <Route path="/gms-tracker" element={<ProtectedRoute routePath="/gms-tracker"><GmsTrackerPage /></ProtectedRoute>} />
                  <Route path="/profit-loss" element={<ProtectedRoute routePath="/profit-loss"><ProfitLossPage /></ProtectedRoute>} />
                  <Route path="/inventory" element={<ProtectedRoute routePath="/inventory"><InventoryPage /></ProtectedRoute>} />
                  <Route path="/users" element={<ProtectedRoute routePath="/users"><UsersPage /></ProtectedRoute>} />
                  <Route path="/roles" element={<ProtectedRoute routePath="/roles"><RolesPage /></ProtectedRoute>} />
                  <Route path="/team-management" element={<ProtectedRoute routePath="/team-management"><TeamManagementPage /></ProtectedRoute>} />
                  <Route path="/settings" element={<ProtectedRoute routePath="/settings"><SettingsPage /></ProtectedRoute>} />
                  <Route path="/settings/backups" element={<ProtectedRoute routePath="/settings/backups"><BackupMonitorPage /></ProtectedRoute>} />
                  <Route path="/api-keys" element={<ProtectedRoute routePath="/api-keys"><ApiKeysPage /></ProtectedRoute>} />
                  <Route path="/file-manager" element={<ProtectedRoute routePath="/file-manager"><FileManagerPage /></ProtectedRoute>} />
                  <Route path="/upload-export" element={<ProtectedRoute routePath="/upload-export"><UploadExport /></ProtectedRoute>} />
                  <Route path="/alerts" element={<ProtectedRoute routePath="/alerts"><ActivityLog /></ProtectedRoute>} />
                  <Route path="/alert-rules" element={<ProtectedRoute routePath="/alert-rules"><AlertRulesPage /></ProtectedRoute>} />
                  <Route path="/rule-sets" element={<ProtectedRoute routePath="/rule-sets"><RuleSetsPage /></ProtectedRoute>} />
                  <Route path="/rule-sets/new" element={<ProtectedRoute routePath="/rule-sets/new"><RulesetBuilderPage /></ProtectedRoute>} />
                  <Route path="/rule-sets/:id" element={<ProtectedRoute routePath="/rule-sets/:id"><RulesetBuilderPage /></ProtectedRoute>} />
                   <Route path="/scrape-tasks" element={<ProtectedRoute routePath="/scrape-tasks"><ScrapeTasksPage /></ProtectedRoute>} />
                   <Route path="/scraper" element={<ProtectedRoute routePath="/scraper"><ScraperDashboardPage /></ProtectedRoute>} />
                   <Route path="/live-sync-tracker" element={<ProtectedRoute routePath="/live-sync-tracker"><LiveSyncPage /></ProtectedRoute>} />
                   <Route path="/live-data-inspector" element={<ProtectedRoute routePath="/live-data-inspector"><LiveSyncPage /></ProtectedRoute>} />
                   <Route path="/live-sync" element={<ProtectedRoute routePath="/live-sync"><LiveSyncPage /></ProtectedRoute>} />
                  <Route path="/scheduled-runs" element={<ProtectedRoute routePath="/scheduled-runs"><ScheduledRunsPage /></ProtectedRoute>} />
                  <Route path="/sellers" element={<ProtectedRoute routePath="/sellers"><ErrorBoundary><SellersPage /></ErrorBoundary></ProtectedRoute>} />
                  <Route path="/seller-tracker" element={<ProtectedRoute routePath="/seller-tracker"><ErrorBoundary><SellerAsinTrackerPage /></ErrorBoundary></ProtectedRoute>} />
                  <Route path="/seller-tracker/:sellerId" element={<ProtectedRoute routePath="/seller-tracker/:sellerId"><ErrorBoundary><SellerAsinTrackerPage /></ErrorBoundary></ProtectedRoute>} />
                  <Route path="/activity-log" element={<ProtectedRoute routePath="/activity-log"><ActivityLog /></ProtectedRoute>} />
>>>>>>> refs/remotes/origin/main
                  {/* DISABLED (2026-10-21): legacy Actions module removed.
                      <Route path="/actions/templates" element={<ProtectedRoute permission="actions_manage"><TemplateManagerPage /></ProtectedRoute>} />
                      <Route path="/actions/achievement-report" element={<ProtectedRoute permission="monthlyreport_view"><GoalAchievementReport /></ProtectedRoute>} /> */}
                  <Route path="/target-achievement" element={<ProtectedRoute routePath="/target-achievement"><TargetVsAchievement /></ProtectedRoute>} />
                  <Route path="/target-achievement/dashboard" element={<ProtectedRoute routePath="/target-achievement/dashboard"><TargetVsAchievementDashboard /></ProtectedRoute>} />
                  <Route path="/target-achievement/create" element={<ProtectedRoute routePath="/target-achievement/create"><TargetCreationPage /></ProtectedRoute>} />
                  {/* Disabled: RetailOps AI */}
                  {/* <Route path="/ai-chat" element={<ProtectedRoute permission="dashboard_view"><AIChatPage /></ProtectedRoute>} /> */}
                  <Route path="/revenue-calculator" element={<ProtectedRoute routePath="/revenue-calculator"><RevenueCalculatorPage /></ProtectedRoute>} />
                  <Route element={<ProtectedRoute routePath="/tasks"><TasksModuleLayout /></ProtectedRoute>}>
                    <Route path="/tasks" element={<TaskRedirect />} />
                    <Route path="/tasks/my-day" element={<ProtectedRoute routePath="/tasks/my-day"><ErrorBoundary><MyDayPage /></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/management" element={<ProtectedRoute routePath="/tasks/management"><ErrorBoundary><WorkflowWorkspacePreview><ManagementR4Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/buy-box" element={<ProtectedRoute routePath="/tasks/buy-box"><ErrorBoundary><WorkflowWorkspacePreview><BuyBoxR5Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/oos-replenishment" element={<ProtectedRoute routePath="/tasks/oos-replenishment"><ErrorBoundary><WorkflowWorkspacePreview><OosR6Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/asp" element={<ProtectedRoute routePath="/tasks/asp"><ErrorBoundary><WorkflowWorkspacePreview><AspR7Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/support-cases" element={<ProtectedRoute routePath="/tasks/support-cases"><ErrorBoundary><WorkflowWorkspacePreview><CoordinationR8Page profileKey="SUPPORT_CASES" /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/seller-communications" element={<ProtectedRoute routePath="/tasks/seller-communications"><ErrorBoundary><WorkflowWorkspacePreview><CoordinationR8Page profileKey="SELLER_COMMUNICATION" /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/df-orders" element={<ProtectedRoute routePath="/tasks/df-orders"><ErrorBoundary><WorkflowWorkspacePreview><DfR9Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/purchase-orders" element={<ProtectedRoute routePath="/tasks/purchase-orders"><ErrorBoundary><WorkflowWorkspacePreview><PoR10Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/listing-optimization" element={<ProtectedRoute routePath="/tasks/listing-optimization"><ErrorBoundary><WorkflowWorkspacePreview><ListingR11Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/performance-monitoring" element={<ProtectedRoute routePath="/tasks/performance-monitoring"><ErrorBoundary><WorkflowWorkspacePreview><PerformanceR12Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/daily-business-reports" element={<ProtectedRoute routePath="/tasks/daily-business-reports"><ErrorBoundary><WorkflowWorkspacePreview><ReportsR13Page /></WorkflowWorkspacePreview></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/templates" element={<ProtectedRoute routePath="/tasks/templates"><TaskTemplatesPage /></ProtectedRoute>} />
                    <Route path="/tasks/schedules" element={<ProtectedRoute routePath="/tasks/schedules"><ErrorBoundary><RecurringTasksPage /></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/templates/:id" element={<ProtectedRoute routePath="/tasks/templates/:id"><TemplateDetailPage /></ProtectedRoute>} />
                    <Route path="/tasks/operations" element={<ProtectedRoute routePath="/tasks/operations"><ErrorBoundary><OperationsCenterPage /></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/reviews" element={<ProtectedRoute routePath="/tasks/reviews"><ReviewQueuePage /></ProtectedRoute>} />
                    <Route path="/tasks/archive" element={<ProtectedRoute routePath="/tasks/archive"><ErrorBoundary><LegacyArchivePage /></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/reports" element={<ProtectedRoute routePath="/tasks/reports"><ErrorBoundary><TaskReportsPage /></ErrorBoundary></ProtectedRoute>} />
                    <Route path="/tasks/workspace" element={<TaskRedirect to="/tasks/my-day" defaults={{ taskSystem: 'versioned' }} />} />
                    <Route path="/tasks/dashboard" element={<TaskRedirect to="/tasks/reports" defaults={{ report: 'overview', taskSystem: 'existing' }} />} />
                    <Route path="/tasks/analytics" element={<TaskRedirect to="/tasks/reports" defaults={{ report: 'analytics', taskSystem: 'existing' }} />} />
                  </Route>
                  {/* Preserve record identity, filters, and anchors in historical links. */}
                  <Route path="/pems/dashboard" element={<TaskRedirect to="/tasks/reports" defaults={{ report: 'overview', taskSystem: 'existing' }} />} />
                  <Route path="/pems/templates" element={<TaskRedirect to="/tasks/templates" />} />
                  <Route path="/pems/templates/:id" element={<LegacyTemplateRedirect />} />
                  <Route path="/pems/tasks" element={<TaskRedirect to="/tasks/operations" defaults={{ taskSystem: 'existing' }} />} />
                  <Route path="/pems/reviews" element={<TaskRedirect to="/tasks/reviews" defaults={{ taskSystem: 'existing' }} />} />
                  <Route path="/pems/analytics" element={<TaskRedirect to="/tasks/reports" defaults={{ report: 'analytics', taskSystem: 'existing' }} />} />
                  <Route path="/webhooks" element={<ProtectedRoute routePath="/webhooks"><WebhookSettingsPage /></ProtectedRoute>} />

                  <Route path="/profile" element={<ProfilePage />} />
                  <Route path="/profile/:id" element={<ProfilePage />} />
                  <Route path="/unauthorized" element={<Unauthorized />} />
                </Routes>
                </ModuleFallback>
              </AppLayout>
            </ProtectedRoute>
          }
        />
      </Routes>
    </Suspense>
  );
}



function App() {
  return (
    <ErrorBoundary>
      <RefreshProvider>
          <AuthProvider>
            <OnboardingProvider>
              <SocketProvider>
                <SidebarProvider>
                  <DateRangeProvider>
                    <PageTitleProvider>
                      <ToastProvider>
                        <ConfigProvider
                          theme={retailOpsTheme}
                          spin={{ indicator: <span className="icon-[svg-spinners--eclipse]" aria-hidden="true" /> }}
                        >
                          <TooltipUniqueProvider>
                            <AntdApp>
                              <AppRoutes />
                            </AntdApp>
                          </TooltipUniqueProvider>
                        </ConfigProvider>
                      </ToastProvider>
                    </PageTitleProvider>
                  </DateRangeProvider>
                </SidebarProvider>
              </SocketProvider>
            </OnboardingProvider>
          </AuthProvider>
        </RefreshProvider>
    </ErrorBoundary>
  );
}

export default App;
