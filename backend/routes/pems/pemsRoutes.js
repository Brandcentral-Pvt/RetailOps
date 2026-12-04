const express = require('express');
const router = express.Router();
const { auth, requirePermission, requireAnyPermission } = require('../../middleware/auth');
const { requireTaskAccess, requireTaskView, requireTaskExecutor, requireTaskReviewer, requireTaskTransition, requireGlobalPemsRole } = require('../../middleware/pemsAccess');
const ctrl = require('../../controllers/pems/pemsController');
const { invalidateCache } = require('../../middleware/cache');
const privateRead = (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); };

// R2 contracts are additive and explicitly disabled in production.
router.use('/core', require('./coreRoutes'));
router.use('/r4', require('./r4ManagementRoutes'));
router.use('/r5/buy-box', require('./r5BuyBoxRoutes'));
// R6 continuity is a read-only compatibility view, not a second OOS writer.
router.use('/r6/oos', require('./r6OosBridgeRoutes'));
// R6.2 canonical OOS execution remains independent of read-only legacy audit.
router.use('/r6/oos-work', require('./r6OosRoutes'));
// R6.4 audit and reconciliation of canonical evidence with legacy incidents.
// Neither preview nor review endpoints may close a legacy OOS incident.
router.use('/r6/reconciliation', require('./r6ReconciliationRoutes'));
// R7 canonical ASP price reconciliation remains gated and does not change marketplace prices.
router.use('/r7/asp', require('./r7AspRoutes'));
// R8 shared support and seller coordination, independent of marketplace messaging.
router.use('/r8/coordination', require('./r8CasesCommunicationsRoutes'));
// R9: manual, source-receipted DF orders and shipping stages. No external writes.
router.use('/r9/df', require('./r9DfRoutes'));
router.use('/r10/po', require('./r10PoRoutes'));
router.use('/r11/listing', require('./r11ListingRoutes'));
router.use('/r12/performance', require('./r12PerformanceRoutes'));
router.use('/r13/reports', require('./r13ReportRoutes'));
router.use('/r14/operations', require('./r14OperationsRoutes'));
router.use('/r15/cutover', require('./r15CutoverRoutes'));
// Canonical routers above retain their independent runtime. Only retained paths are fenced here.
const {legacyMutation}=require('../../middleware/legacyTaskCutover');

// ── Replacement Template Studio (non-production foundation gate) ──
router.use('/replacement/studio', require('./replacementStudioRoutes'));
router.use('/replacement/employee', require('./replacementEmployeeRoutes'));
router.use('/replacement/oversight', require('./replacementOversightRoutes'));

// ── Templates ──
router.get('/templates', auth, requireAnyPermission(['tasks_view', 'tasks_manage']), privateRead, ctrl.getTemplates);
router.get('/templates/filters', auth, requireAnyPermission(['tasks_view', 'tasks_manage']), privateRead, ctrl.getFilterOptions);
// Static template routes must be declared before `/templates/:id`, otherwise
// Express treats 'validate'/'config' as a template id.
router.get('/templates/summary', auth, requirePermission('tasks_manage'), privateRead, ctrl.getTemplateSummary);
router.post('/templates/validate', auth, requirePermission('tasks_manage'), ctrl.validateTemplate);
router.post('/templates/workflow/validate', auth, requirePermission('tasks_manage'), ctrl.validateWorkflowV2);
router.post('/templates/config', auth, requirePermission('tasks_manage'), invalidateCache('pems:templates'), legacyMutation, ctrl.saveTemplateConfiguration);
router.put('/templates/config/:id', auth, requirePermission('tasks_manage'), invalidateCache('pems:templates'), legacyMutation, ctrl.saveTemplateConfiguration);
router.get('/templates/:id', auth, requirePermission('tasks_manage'), privateRead, ctrl.getTemplateById);
router.post('/templates', auth, requirePermission('tasks_manage'), invalidateCache('pems:templates'), legacyMutation, ctrl.createTemplate);
router.put('/templates/:id', auth, requirePermission('tasks_manage'), invalidateCache('pems:templates'), legacyMutation, ctrl.updateTemplate);
router.delete('/templates/:id', auth, requirePermission('tasks_manage'), invalidateCache('pems:templates'), legacyMutation, ctrl.deleteTemplate);

// ── Brand checklist on multi-brand routines (brandId omitted = all brands) ──
router.put('/instances/:id/brands', auth, requireTaskExecutor, legacyMutation, ctrl.setBrandCheck);
router.put('/instances/:id/brands/:brandId', auth, requireTaskExecutor, legacyMutation, ctrl.setBrandCheck);

// ── Daily routine ──
router.post('/routine/import', auth, requirePermission('tasks_manage'), invalidateCache('pems:templates'), legacyMutation, ctrl.importDailyOps);
router.post('/routine/generate', auth, requirePermission('tasks_manage'), legacyMutation, ctrl.generateRoutineToday);

// ── Task Instances ──
// getInstanceById uses the *view* level check: you may read a task in your
// sellers even if it is assigned to someone else. Every write below uses the
// stricter 'act' check (seller scope AND assigned to / reviewing you).
router.get('/instances', auth, privateRead, ctrl.getInstances);
router.get('/instances/:id', auth, requireTaskView, privateRead, ctrl.getInstanceById);
router.post('/instances', auth, requirePermission('tasks_manage'), invalidateCache('pems:instances'), legacyMutation, ctrl.createInstance);
router.post('/instances/bulk/transition', auth, invalidateCache('pems:instances'), legacyMutation, ctrl.bulkTransition);
router.post('/instances/:id/transition', auth, requireTaskTransition, invalidateCache('pems:instances'), legacyMutation, ctrl.transitionStatus);
router.get('/instances/:id/workflow', auth, requireTaskView, ctrl.getWorkflowExecution);
router.put('/instances/:id/activities/:activityId/output', auth, requireTaskExecutor, invalidateCache('pems:instances'), legacyMutation, ctrl.saveWorkflowActivityOutput);
router.post('/instances/:id/comments', auth, requireTaskAccess, invalidateCache('pems:instances'), legacyMutation, ctrl.addComment);
router.post('/instances/:id/verify-fix', auth, requireTaskExecutor, legacyMutation, ctrl.verifyFix);
router.put('/instances/:id/achievement', auth, requireTaskExecutor, invalidateCache('pems:instances'), legacyMutation, ctrl.updateAchievement);

// ── Sub Tasks & Activities ──
router.post('/subtasks/:subTaskId/complete', auth, requireTaskExecutor, invalidateCache('pems:instances'), legacyMutation, ctrl.completeSubTask);
router.post('/activities/:activityId/complete', auth, requireTaskExecutor, invalidateCache('pems:instances'), legacyMutation, ctrl.completeActivity);

// ── Evidence ──
router.post('/evidence', auth, requireTaskExecutor, legacyMutation, ctrl.uploadEvidence);

// ── Affected ASINs (per task instance) ──
router.get('/instances/:id/asins', auth, requireTaskView, ctrl.getInstanceAsins);
router.put('/instances/:id/asins/remarks', auth, requireTaskExecutor, invalidateCache('pems:instances'), legacyMutation, ctrl.updateAsinRemarks);
router.post('/instances/:id/asins/:asinId/resolve', auth, requireTaskExecutor, invalidateCache('pems:instances'), legacyMutation, ctrl.resolveAsin);

// ── Reviews ──
router.post('/reviews', auth, requireTaskReviewer, invalidateCache('pems:instances'), legacyMutation, ctrl.submitReview);
router.post('/reviews/bulk', auth, invalidateCache('pems:instances'), legacyMutation, ctrl.bulkReview);
router.get('/reviews/stats', auth, requirePermission('tasks_approve'), ctrl.getReviewStats);
router.get('/my-day', auth, ctrl.getMyDay);

// ── Dashboard ──
router.get('/dashboard/kpis', auth, privateRead, ctrl.getDashboardKPIs);
router.get('/dashboard/seller-performance', auth, privateRead, ctrl.getSellerPerformance);
router.get('/dashboard/department-performance', auth, privateRead, ctrl.getDepartmentPerformance);
router.get('/dashboard/brand-manager-performance', auth, privateRead, ctrl.getBrandManagerPerformance);
router.get('/dashboard/reviewer-performance', auth, privateRead, ctrl.getReviewerPerformance);
router.get('/dashboard/risk-panel', auth, privateRead, ctrl.getRiskPanel);
router.get('/dashboard/top-performers', auth, privateRead, ctrl.getTopPerformers);
router.post('/dashboard/refresh-sla', auth, requireGlobalPemsRole, legacyMutation, ctrl.refreshSLA);
router.post('/dashboard/check-escalations', auth, requireGlobalPemsRole, legacyMutation, ctrl.checkEscalations);

// ── Enterprise Dashboard (3 consolidated endpoints) ──
const dc = require('../../controllers/pems/dashboardController');
router.get('/dashboard/summary', auth, privateRead, dc.getSummary);
router.get('/dashboard/live-tasks', auth, privateRead, dc.getLiveTasks);
router.get('/dashboard/activity-feed', auth, privateRead, dc.getActivityFeed);

// ── V3: Template Detail + Assignment Rules ──
router.get('/templates/:id/detail', auth, requirePermission('tasks_manage'), privateRead, ctrl.getTemplateDetail);
router.put('/templates/:templateId/assignment-rules', auth, requirePermission('tasks_manage'), invalidateCache('pems:templates'), legacyMutation, ctrl.upsertAssignmentRules);
router.post('/recalculate-progress', auth, requireGlobalPemsRole, legacyMutation, ctrl.recalculateProgress);

// ── Notifications ──
router.get('/notifications', auth, privateRead, ctrl.getNotifications);
router.post('/notifications/:id/read', auth, ctrl.markNotificationRead);
router.post('/notifications/read-all', auth, ctrl.markAllNotificationsRead);

// ── Merged Notifications ──
const { getMergedNotifications } = require('../../services/pems/notificationMergeService');
router.get('/notifications/merged', auth, privateRead, async (req, res) => {
  try {
    const userId = req.user?.Id || req.user?.id;
    if (!userId) return res.json({ success: true, data: [], unreadCount: 0 });
    const pems = await getMergedNotifications(userId, 20);
    res.json({ success: true, data: pems, unreadCount: pems.filter(n => !n.IsRead).length });
  } catch (err) {
    res.json({ success: true, data: [], unreadCount: 0 });
  }
});

// ── Automation (ruleset) stats ──
router.get('/automation-stats', auth, privateRead, ctrl.getAutomationStats);

// ── Dynamic Data Sources ──
router.get('/sellers', auth, privateRead, ctrl.getSellers);
router.get('/brand-managers', auth, privateRead, ctrl.getBrandManagers);
router.get('/reviewers', auth, privateRead, ctrl.getReviewers);

// ── Demo Seed ──
router.post('/seed-demo', auth, requireGlobalPemsRole, legacyMutation, async (req, res) => {
  try {
    const { seedDemo } = require('../../services/pems/seedDemo');
    const result = await seedDemo();
    res.json({ success: true, data: result });
  } catch (err) {
    if (require('../../middleware/taskRuntimeControl').respondIfBlocked(res, err)) return;
    console.error('Seed error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
