const express = require('express');
const router = express.Router();
const userController = require('../controllers/userController');
const { authenticate, requirePermission, requireAnyPermission } = require('../middleware/auth');
const validate = require('../middleware/validate');

const selfOrUsersView = (req, res, next) => {
  const actorId = req.user?.Id || req.user?._id || req.userId;
  if (actorId && req.params.id === String(actorId)) return next();
  return requirePermission('users_view')(req, res, next);
};

// Role & Seller endpoints (must be BEFORE /:id routes)
const IAM_LOOKUP = requireAnyPermission(['users_view', 'users_manage', 'roles_view']);
router.get('/roles', authenticate, IAM_LOOKUP, userController.getAvailableRoles);
router.get('/sellers', authenticate, IAM_LOOKUP, userController.getSellersForAssignment);
router.get('/managers', authenticate, IAM_LOOKUP, userController.getManagers);
router.get('/permissions', authenticate, IAM_LOOKUP, userController.getGroupedPermissions);

// User CRUD
router.get('/', authenticate, requirePermission('users_view'), userController.getUsers);
router.post('/', authenticate, requirePermission('users_manage'), validate('createUser'), userController.createUser);
router.get('/:id', authenticate, selfOrUsersView, userController.getUser);
router.put('/:id', authenticate, requirePermission('users_manage'), validate('updateUser'), userController.updateUser);
router.delete('/:id', authenticate, requirePermission('users_manage'), userController.deleteUser);

// User status and security
router.put('/:id/toggle-status', authenticate, requirePermission('users_manage'), userController.toggleUserStatus);
router.put('/:id/reset-password', authenticate, requirePermission('users_manage'), validate('adminResetPassword'), userController.resetUserPassword);
router.post('/:id/force-password-reset', authenticate, requirePermission('users_manage'), userController.forcePasswordReset);

// Admin send email
router.post('/send-email', authenticate, requirePermission('users_manage'), userController.sendEmailToUser);

// Send credentials to user
router.post('/:id/send-credentials', authenticate, requirePermission('users_manage'), userController.sendCredentials);

module.exports = router;
