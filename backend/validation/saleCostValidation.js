'use strict';

const Joi = require('joi');

/**
 * Request validation for the Sale Cost Margin & PO/DF Cost module.
 *
 * validate(schema, 'query') leaves the parsed values on req.validatedQuery
 * (Express 5 exposes req.query read-only); body validation replaces req.body.
 */

const optionalText = max => Joi.string().trim().max(max).allow('', null);
const id = Joi.string().trim().max(100);
const money = Joi.number().min(-1e14).max(1e14).allow(null);
const pct = Joi.number().min(-9999.9999).max(9999.9999).allow(null);
const codeType = Joi.string().trim().uppercase().valid('PO', 'DF');
const currency = Joi.string().trim().uppercase().length(3).pattern(/^[A-Z]{3}$/).allow(null);
const isoDate = Joi.date().iso();

const listBase = {
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(500),
  sortBy: Joi.string().trim().max(50),
  sortOrder: Joi.string().trim().lowercase().valid('asc', 'desc', 'ascend', 'descend'),
  search: Joi.string().trim().max(200).allow(''),
};

const saleCostFilters = {
  search: listBase.search,
  masterSku: Joi.string().trim().max(255).allow(''),
  masterSkuId: id.allow(''),
  asinCode: Joi.string().trim().max(50).allow(''),
  sellerName: Joi.string().trim().max(255).allow(''),
  brand: Joi.string().trim().max(255).allow(''),
  category: Joi.string().trim().max(255).allow(''),
  batchId: id.allow(''),
  dateFrom: isoDate.allow(''),
  dateTo: isoDate.allow(''),
  latestOnly: Joi.boolean(),
};

const poDfFilters = {
  search: listBase.search,
  asinCode: Joi.string().trim().max(50).allow(''),
  vendorCode: Joi.string().trim().max(50).allow(''),
  vendorCodeId: id.allow(''),
  codeType: codeType.allow(''),
  replenishmentStatus: Joi.string().trim().max(100).allow(''),
  batchId: id.allow(''),
  dateFrom: isoDate.allow(''),
  dateTo: isoDate.allow(''),
  latestOnly: Joi.boolean(),
};

const dimensions = Joi.object({
  length: Joi.number().min(0).allow(null), lengthUnit: optionalText(20),
  width: Joi.number().min(0).allow(null), widthUnit: optionalText(20),
  height: Joi.number().min(0).allow(null), heightUnit: optionalText(20),
}).allow(null);

const masterSkuAttributes = {
  productName: optionalText(4000),
  brand: optionalText(255),
  category: optionalText(255),
  type: optionalText(100),
  hsnCode: optionalText(50),
  color: optionalText(100),
  weight: Joi.number().min(0).max(99999999).allow(null),
  weightUnit: optionalText(20),
  dimensions,
};

const marginSlab = Joi.object({
  fromPrice: Joi.number().min(0).max(1e14).required(),
  toPrice: Joi.number().min(0).max(1e14).required(),
  metricType: Joi.string().trim().uppercase().valid('RUPEE', 'PERCENT').required(),
  marginValue: Joi.number().min(0).max(1e14).required(),
  rupeeValue: Joi.any(),
  percentValue: Joi.any(),
});

const schemas = {
  idParam: Joi.object({ id: id.required() }),
  asinParam: Joi.object({ asinCode: Joi.string().trim().uppercase().max(50).required() }),

  masterSkuList: Joi.object({ ...listBase, brand: saleCostFilters.brand, category: saleCostFilters.category }),
  masterSkuExport: Joi.object({ search: listBase.search, brand: saleCostFilters.brand, category: saleCostFilters.category }),
  masterSkuCreate: Joi.object({ masterSku: Joi.string().trim().min(1).max(255).required(), ...masterSkuAttributes }),
  masterSkuUpdate: Joi.object(masterSkuAttributes).min(1),

  vendorCodeList: Joi.object({ ...listBase, codeType: codeType.allow(''), isActive: Joi.boolean() }),
  vendorCodeExport: Joi.object({ search: listBase.search, codeType: codeType.allow(''), isActive: Joi.boolean() }),
  vendorCodeCreate: Joi.object({
    vendorCode: Joi.string().trim().min(1).max(50).required(),
    vendorName: optionalText(255),
    description: optionalText(4000),
    codeType: codeType.required(),
    sellerId: optionalText(100),
    warehouseCode: optionalText(255),
  }),
  vendorCodeUpdate: Joi.object({
    vendorName: optionalText(255),
    description: optionalText(4000),
    isActive: Joi.boolean(),
  }).min(1),

  saleCostList: Joi.object({ ...listBase, ...saleCostFilters }),
  saleCostExport: Joi.object(saleCostFilters),
  saleCostUpdate: Joi.object({
    sellerName: optionalText(255), sellerSku: optionalText(100),
    mrpPrice: money, channelPrice: money,
    purchaseMarginPct: pct, purchaseCost: money, purchaseTaxPct: pct, purchaseTaxAmt: money, finalPurchaseCost: money,
    saleMarginPct: pct, saleCost: money, saleTaxPct: pct, saleTaxAmt: money, finalSaleCost: money,
  }).min(1),
  saleCostAnalytics: Joi.object({ ...saleCostFilters, limit: Joi.number().integer().min(1).max(5000) }),

  poDfList: Joi.object({ ...listBase, ...poDfFilters }),
  poDfExport: Joi.object(poDfFilters),
  poDfUpdate: Joi.object({
    externalId: optionalText(100), modelNumber: optionalText(100), productDescription: optionalText(4000),
    replenishmentStatus: optionalText(100), proposedEffectiveDate: isoDate.allow(null),
    currentCost: money, costPrice: Joi.number().min(0).max(1e14),
    currentCostCurrency: currency, costCurrency: currency,
  }).min(1),
  poDfAnalytics: Joi.object({
    ...poDfFilters,
    asinCodes: Joi.string().trim().max(20000).allow(''),
    onlyBoth: Joi.boolean(),
    limit: Joi.number().integer().min(1).max(5000),
  }),

  poDfUpload: Joi.object({ codeType: Joi.string().trim().uppercase().valid('PO', 'DF', 'AUTO').default('AUTO') }),
  confirmImport: Joi.object({ batchId: id.required(), confirm: Joi.boolean().valid(true).required() }),
  batchList: Joi.object({
    page: listBase.page, limit: listBase.limit,
    batchType: Joi.string().trim().uppercase().valid('SALE_COST', 'PO_DF_COST').allow(''),
    status: Joi.string().trim().uppercase().valid('PREVIEW', 'PROCESSING', 'COMPLETED', 'FAILED', 'PARTIAL').allow(''),
  }),

  mappedView: Joi.object({
    ...listBase,
    masterSku: saleCostFilters.masterSku, asinCode: saleCostFilters.asinCode,
    brand: saleCostFilters.brand, category: saleCostFilters.category,
    vendorCode: poDfFilters.vendorCode,
  }),
  mappedViewExport: Joi.object({
    search: listBase.search,
    sortBy: listBase.sortBy,
    sortOrder: listBase.sortOrder,
    masterSku: saleCostFilters.masterSku, asinCode: saleCostFilters.asinCode,
    brand: saleCostFilters.brand, category: saleCostFilters.category,
    vendorCode: poDfFilters.vendorCode,
    columns: Joi.array().items(Joi.string().trim().max(60)).max(60),
  }),

  marginList: Joi.object({
    ...listBase,
    sellerId: id.allow(''),
    ruleType: Joi.string().trim().uppercase().valid('MANUAL', 'TP').allow(''),
    status: Joi.string().trim().uppercase().valid('DRAFT', 'SUBMITTED').allow(''),
  }),
  marginStageSave: Joi.object({
    id: id.allow('', null),
    sellerId: id.allow('', null),
    stage: Joi.string().trim().uppercase().valid('PURCHASE', 'SALE').required(),
    slabs: Joi.array().items(marginSlab).min(1).max(200).required(),
  }).or('id', 'sellerId'),
  marginTpSave: Joi.object({
    id: id.allow('', null),
    sellerId: id.allow('', null),
  }).or('id', 'sellerId'),
  marginSubmit: Joi.object({
    purchaseSlabs: Joi.array().items(marginSlab).min(1).max(200),
    saleSlabs: Joi.array().items(marginSlab).min(1).max(200),
  }),

  taxSlabList: Joi.object({
    ...listBase,
    isActive: Joi.boolean(),
  }),
  taxSlabCreate: Joi.object({
    name: optionalText(120),
    fromPrice: Joi.number().min(0).max(1e14).required(),
    toPrice: Joi.number().min(0).max(1e14).required(),
    taxPct: Joi.number().min(0).max(100).required(),
    isActive: Joi.boolean().default(true),
    notes: optionalText(4000),
  }),
  taxSlabUpdate: Joi.object({
    name: optionalText(120),
    fromPrice: Joi.number().min(0).max(1e14),
    toPrice: Joi.number().min(0).max(1e14),
    taxPct: Joi.number().min(0).max(100),
    isActive: Joi.boolean(),
    notes: optionalText(4000),
  }).min(1),
};

/** Drop empty-string filters so "no filter" and "" mean the same thing downstream. */
const withoutBlanks = value => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== '' && v !== undefined));

function validate(schemaName, source = 'body') {
  const schema = schemas[schemaName];
  if (!schema) throw new Error(`Unknown sale cost validation schema: ${schemaName}`);
  return (req, res, next) => {
    const input = source === 'query' ? req.query : source === 'params' ? req.params : req.body;
    const { error, value } = schema.validate(input || {}, { abortEarly: false, stripUnknown: true, convert: true });
    if (error) {
      return res.status(400).json({
        success: false,
        code: 'validation_failed',
        message: error.details.map(detail => detail.message).join('; '),
        details: error.details.map(detail => ({ field: detail.path.join('.'), message: detail.message })),
      });
    }
    if (source === 'query') req.validatedQuery = withoutBlanks(value);
    else if (source === 'params') Object.assign(req.params, value);
    else req.body = value;
    next();
  };
}

module.exports = { schemas, validate };
