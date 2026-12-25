const Joi = require('joi');

/**
 * Reusable auth field validators
 * Email: valid format, max 255, trimmed, lowercased
 * Password: 12-128 chars with upper/lower/number/symbol, no HTML injection
 * Name: 2-50 chars, letters/spaces/hyphens only, no HTML
 */

const emailField = Joi.string()
  .email({ tlds: { allow: true } })
  .lowercase()
  .trim()
  .max(255)
  .required();

const passwordField = Joi.string()
  .min(12)
  .max(128)
  .regex(/^(?!.*<)/, 'no HTML tags')
  .pattern(/[A-Z]/, 'uppercase letter')
  .pattern(/[a-z]/, 'lowercase letter')
  .pattern(/[0-9]/, 'number')
  .pattern(/[^A-Za-z0-9]/, 'symbol')
  .required()
  .messages({
    'string.min': 'Password must be at least 12 characters',
    'string.max': 'Password must be at most 128 characters',
    'string.pattern.name': 'Password must include a {#name}',
  });

const nameField = Joi.string()
  .min(2)
  .max(50)
  .regex(/^[a-zA-ZÀ-ÿ\s'\-\.]+$/, 'letters only')
  .required()
  .messages({
    'string.pattern.base': 'Name must contain only letters',
    'string.min': 'Name must be at least 2 characters',
    'string.max': 'Name must be at most 50 characters',
  });

const schemas = {
  login: Joi.object({
    email: emailField,
    password: Joi.string().max(128).required(),
  }),

  register: Joi.object({
    email: emailField,
    password: passwordField,
    firstName: nameField,
    lastName: nameField,
    phone: Joi.string().pattern(/^\+?[0-9\s\-]{7,15}$/).optional().allow('', null),
    role: Joi.string().max(50).required(),
  }),

  verifyOtp: Joi.object({
    tempToken: Joi.string().min(20).max(2000).required(),
    otp: Joi.string().pattern(/^\d{6}$/).required().messages({
      'string.pattern.base': 'OTP must be a 6-digit code',
    }),
    trustDevice: Joi.boolean().optional(),
  }),

  resendOtp: Joi.object({
    tempToken: Joi.string().min(20).max(2000).required(),
  }),

  changePassword: Joi.object({
    currentPassword: Joi.string().max(128).required(),
    newPassword: passwordField,
  }),

  adminResetPassword: Joi.object({
    newPassword: passwordField,
  }),

  requestPasswordChange: Joi.object({
    currentPassword: Joi.string().max(128).required(),
  }),

  changePasswordWithOtp: Joi.object({
    tempToken: Joi.string().min(20).max(2000).required(),
    otp: Joi.string().pattern(/^\d{6}$/).required().messages({
      'string.pattern.base': 'OTP must be a 6-digit code',
    }),
    newPassword: passwordField,
  }),

  createUser: Joi.object({
    email: emailField,
    password: passwordField.optional(),
    firstName: nameField,
    lastName: nameField,
    phone: Joi.string().pattern(/^\+?[0-9\s\-]{7,15}$/).optional().allow('', null),
    roleId: Joi.string().max(50).required(),
    assignedSellerIds: Joi.array().items(Joi.string()).optional().default([]),
    brandManagers: Joi.array().items(Joi.string()).optional().default([]),
    supervisors: Joi.array().items(Joi.string()).optional().default([]),
    extraPermissions: Joi.array().items(Joi.string()).optional().default([]),
    excludedPermissions: Joi.array().items(Joi.string()).optional().default([]),
    isActive: Joi.boolean().optional(),
  }),

  updateUser: Joi.object({
    email: emailField.optional(),
    firstName: nameField.optional(),
    lastName: nameField.optional(),
    phone: Joi.string().pattern(/^\+?[0-9\s\-]{7,15}$/).optional().allow('', null),
    roleId: Joi.string().max(50).optional(),
    assignedSellerIds: Joi.array().items(Joi.string()).optional(),
    brandManagers: Joi.array().items(Joi.string()).optional(),
    supervisors: Joi.array().items(Joi.string()).optional(),
    extraPermissions: Joi.array().items(Joi.string()).optional(),
    excludedPermissions: Joi.array().items(Joi.string()).optional(),
    isActive: Joi.boolean().optional(),
  }),

  createSeller: Joi.object({
    name: Joi.string().min(2).max(100).required(),
    marketplace: Joi.string().required(),
    sellerId: Joi.string().max(30).optional().allow('', null),
    email: Joi.string().email().optional().allow('', null),
    isActive: Joi.boolean().optional(),
    status: Joi.string().optional(),
    isPriority: Joi.boolean().optional(),
    assignedUserIds: Joi.array().items(Joi.string()).optional().default([]),
    plan: Joi.string().optional(),
    scrapeLimit: Joi.number().integer().optional(),
    liveSyncClientId: Joi.string().optional().allow('', null),
    liveSyncClientSecret: Joi.string().optional().allow('', null),
    partnerTag: Joi.string().optional().allow('', null),
    liveSyncEnabled: Joi.boolean().optional(),
  }),

  createObjective: Joi.object({
    title: Joi.string().min(3).max(200).required(),
    description: Joi.string().max(2000).optional().allow('', null),
    type: Joi.string().valid('DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY').required(),
  }),

  createAction: Joi.object({
    title: Joi.string().min(3).max(200).required(),
    description: Joi.string().max(2000).optional().allow('', null),
    priority: Joi.string().valid('URGENT', 'HIGH', 'MEDIUM', 'LOW').required(),
    type: Joi.string().required(),
    status: Joi.string().valid('PENDING', 'IN_PROGRESS', 'REVIEW', 'COMPLETED', 'CANCELLED').optional(),
  }),

  createRuleset: Joi.object({
    name: Joi.string().min(1).max(200).required(),
    description: Joi.string().max(2000).optional().allow('', null),
    type: Joi.string().valid('ASIN', 'Product', 'Inventory', 'Pricing').default('ASIN'),
    sellerId: Joi.string().max(50).optional().allow('', null),
    rules: Joi.alternatives().try(
      Joi.string().max(100000),
      Joi.array().items(Joi.any())
    ).default('[]'),
    conditions: Joi.alternatives().try(
      Joi.string().max(50000),
      Joi.object()
    ).optional().allow(null),
    actions: Joi.alternatives().try(
      Joi.string().max(50000),
      Joi.array().items(Joi.any())
    ).optional().allow(null),
    isActive: Joi.boolean().default(true),
    isAutomated: Joi.boolean().default(false),
    usingDataFrom: Joi.string().max(50).optional().allow('', null),
    excludeDays: Joi.string().max(50).optional().allow('', null),
    runFrequency: Joi.string().max(50).optional().allow('', null),
    runTime: Joi.string().max(50).optional().allow('', null),
    scope: Joi.alternatives().try(
      Joi.string().max(5000),
      Joi.object()
    ).optional().allow(null),
    conflictResolution: Joi.string().max(50).optional().allow('', null),
    emailOnRun: Joi.boolean().default(false),
    emailOnAction: Joi.boolean().default(false),
    emailAddress: Joi.string().max(255).optional().allow('', null),
  }),

  updateRuleset: Joi.object({
    name: Joi.string().min(1).max(200).optional(),
    description: Joi.string().max(2000).optional().allow('', null),
    type: Joi.string().valid('ASIN', 'Product', 'Inventory', 'Pricing').optional(),
    sellerId: Joi.string().max(50).optional().allow('', null),
    rules: Joi.alternatives().try(
      Joi.string().max(100000),
      Joi.array().items(Joi.any())
    ).optional(),
    conditions: Joi.alternatives().try(
      Joi.string().max(50000),
      Joi.object()
    ).optional().allow(null),
    actions: Joi.alternatives().try(
      Joi.string().max(50000),
      Joi.array().items(Joi.any())
    ).optional().allow(null),
    isActive: Joi.boolean().optional(),
    isAutomated: Joi.boolean().optional(),
    usingDataFrom: Joi.string().max(50).optional().allow('', null),
    excludeDays: Joi.string().max(50).optional().allow('', null),
    runFrequency: Joi.string().max(50).optional().allow('', null),
    runTime: Joi.string().max(50).optional().allow('', null),
    scope: Joi.alternatives().try(
      Joi.string().max(5000),
      Joi.object()
    ).optional().allow(null),
    conflictResolution: Joi.string().max(50).optional().allow('', null),
    emailOnRun: Joi.boolean().optional(),
    emailOnAction: Joi.boolean().optional(),
    emailAddress: Joi.string().max(255).optional().allow('', null),
  }).min(1),


  pagination: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
  }),
};

module.exports = schemas;
