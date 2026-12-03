/**
 * PEMS Email Notification Service
 * Sends emails on task events using unified design system
 */
const { sql, getPool } = require('../../database/db');
const emailService = require('../emailService');
const taskRuntimeControl = require('../taskRuntimeControl');
const {
  taskAssigned,
  taskSubmitted,
  taskApproved,
  taskRejected,
  slaBreach,
  taskEscalated,
} = require('../../emails');

const TEMPLATES = {
  TASK_ASSIGNED: (task, assignee) => ({
    subject: `[PEMS] Task Assigned: ${task.Title || task.InstanceCode}`,
    html: taskAssigned({
      assigneeName: assignee?.FirstName || 'Team',
      taskTitle: task.Title,
      taskInstanceCode: task.InstanceCode,
      assignedBy: task.AssigneeName || 'System',
      priority: task.Priority,
      dueDate: task.DueDate,
      slaHours: task.SLAHours,
      sellerName: task.SellerName,
      department: task.Department,
      taskId: task.Id,
    }),
  }),

  TASK_SUBMITTED: (task, reviewer) => ({
    subject: `[PEMS] Task Submitted for Review: ${task.Title || task.InstanceCode}`,
    html: taskSubmitted({
      reviewerName: reviewer?.FirstName || 'Reviewer',
      taskTitle: task.Title,
      taskInstanceCode: task.InstanceCode,
      submittedBy: task.AssigneeName || 'Unknown',
      submittedAt: task.CompletedAt || task.UpdatedAt,
      timeTaken: task.TimeTaken || '-',
      priority: task.Priority,
      sellerName: task.SellerName,
      taskId: task.Id,
    }),
  }),

  TASK_APPROVED: (task, assignee) => ({
    subject: `[PEMS] Task Approved: ${task.Title || task.InstanceCode}`,
    html: taskApproved({
      assigneeName: assignee?.FirstName || 'Team',
      taskTitle: task.Title,
      taskInstanceCode: task.InstanceCode,
      approvedBy: task.ReviewerName || 'Reviewer',
      approvedAt: task.ReviewedAt || task.UpdatedAt,
      feedback: task.Feedback,
      taskId: task.Id,
    }),
  }),

  TASK_REJECTED: (task, assignee) => ({
    subject: `[PEMS] Task Rejected: ${task.Title || task.InstanceCode}`,
    html: taskRejected({
      assigneeName: assignee?.FirstName || 'Team',
      taskTitle: task.Title,
      taskInstanceCode: task.InstanceCode,
      reviewedBy: task.ReviewerName || 'Reviewer',
      reviewedAt: task.ReviewedAt || task.UpdatedAt,
      feedback: task.Feedback,
      taskId: task.Id,
    }),
  }),

  SLA_BREACH: (task, assignee) => ({
    subject: `[PEMS] SLA Breached: ${task.Title || task.InstanceCode}`,
    html: slaBreach({
      recipientName: assignee?.FirstName || 'Team',
      taskTitle: task.Title,
      taskInstanceCode: task.InstanceCode,
      assigneeName: task.AssigneeName,
      slaHours: task.SLAHours,
      overdueBy: task.OverdueBy || '-',
      priority: task.Priority,
      taskId: task.Id,
    }),
  }),

  TASK_ESCALATED: (task, manager) => ({
    subject: `[PEMS] Task Escalated: ${task.Title || task.InstanceCode}`,
    html: taskEscalated({
      managerName: manager?.FirstName || 'Manager',
      taskTitle: task.Title,
      taskInstanceCode: task.InstanceCode,
      assigneeName: task.AssigneeName,
      reason: task.EscalationReason || task.Feedback || 'SLA breach',
      escalatedAt: task.EscalatedAt || task.UpdatedAt,
      priority: task.Priority,
      taskId: task.Id,
    }),
  }),
};

async function getUserEmail(userId) {
  const pool = await getPool();
  const result = await pool.request().input('userId', sql.VarChar, userId)
    .query('SELECT Email, FirstName, LastName FROM Users WHERE Id = @userId');
  return result.recordset[0] || null;
}

async function triggerNotification(eventType, task, recipientId, details = {}, options = {}) {
  try {
    const legacy=require('../legacyTaskAdmission');
    const legacyToken=await legacy.assertDelivery();
    const controlOptions = { force: true, expectedEpoch: options.taskControlEpoch, requireEpoch: true };
    // This function owns its short notification transaction. Callers must
    // commit their own work before invoking it; no provider call is allowed
    // inside an existing SQL transaction.
    if (options.transaction) throw new TypeError('Notification delivery must run after the caller transaction commits.');
    const token = options.skipInApp
      ? await taskRuntimeControl.assertAllowed('deliver', controlOptions)
      : await taskRuntimeControl.withControl('deliver', async (tx, admitted) => {
        await legacy.assertDelivery(tx,{expectedEpoch:legacyToken.epoch});
        await tx.request()
          .input('id', sql.VarChar, genId())
          .input('taskInstanceId', sql.VarChar, task.Id || task._id)
          .input('userId', sql.VarChar, recipientId)
          .input('type', sql.VarChar, eventType)
          .input('title', sql.NVarChar, `${eventType.replace(/_/g, ' ').toLowerCase()}: ${task.Title || task.InstanceCode}`)
          .input('message', sql.NVarChar, details.message || '')
          .input('actionUrl', sql.NVarChar, details.actionUrl || '/pems/tasks')
          .query(`INSERT INTO PemsNotifications (Id, TaskInstanceId, UserId, Type, Title, Message, ActionUrl)
                  VALUES (@id, @taskInstanceId, @userId, @type, @title, @message, @actionUrl)`);
        return admitted;
      }, controlOptions);

    // The notification is committed before either external side effect. Keep
    // the original epoch so a delayed delivery cannot acquire a newer one.
    const deliveryOptions = { force: true, expectedEpoch: token.epoch, requireEpoch: true };
    const user = await getUserEmail(recipientId);
    if (user?.Email) {
      const template = TEMPLATES[eventType]?.(task, user);
      if (template) {
        await legacy.assertDelivery(null,{expectedEpoch:legacyToken.epoch});
    await taskRuntimeControl.assertAllowed('deliver', deliveryOptions);
        // An attempt admitted immediately before retirement may finish after
        // it. No SQL lock spans this request, and an accepted send cannot be
        // recalled or treated as exactly once by this best-effort path.
        await emailService.send({ to: user.Email, subject: template.subject, html: template.html });
      }
    }

    await legacy.assertDelivery(null,{expectedEpoch:legacyToken.epoch});
    await taskRuntimeControl.assertAllowed('deliver', deliveryOptions);
    try {
      const socketService = require('../socketService');
      socketService.emitToUser(recipientId, 'pems-notification', { type: eventType, taskId: task.Id, recipientId });
    } catch {}

    return { success: true };
  } catch (err) {
    if (taskRuntimeControl.isControlError(err)) throw err;
    console.warn(`Notification trigger failed for ${eventType}:`, err.message);
    return { success: false, error: err.message };
  }
}

function genId() { return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; }

module.exports = { triggerNotification, TEMPLATES };
