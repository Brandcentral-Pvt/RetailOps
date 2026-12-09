'use strict';

const catalogFields = {
  asin: { type: 'text', label: 'ASIN' },
  brand: { type: 'text', label: 'Brand' },
  category: { type: 'text', label: 'Category' },
  title: { type: 'text', label: 'Product title' },
  sellerName: { type: 'text', label: 'Seller' },
  currentPrice: { type: 'number', label: 'Current price' },
  channelPrice: { type: 'number', label: 'Channel price' },
  stock: { type: 'number', label: 'Recorded stock' },
  rating: { type: 'number', label: 'Rating' },
  reviews: { type: 'number', label: 'Review count' },
  lqs: { type: 'number', label: 'Listing quality score' },
  bsr: { type: 'number', label: 'Best seller rank' },
  buyBox: { type: 'enum', label: 'Buy Box ownership', values: ['WON', 'LOST', 'UNKNOWN'] },
  availability: { type: 'text', label: 'Availability' },
  status: { type: 'text', label: 'Catalog status' },
};

const catalog = {
  key: 'AMAZON_CATALOG',
  label: 'Amazon catalog',
  temporal: 'current',
  capabilities: ['asinmanager_view'],
  description: 'Current stored Amazon.in catalog and featured offer classification. Observation age is unverified.',
  fields: catalogFields,
};

const inventory = require('./inventory');
const gms = require('./gms');
const ads = require('./ads');

// A combined source is a server-owned allowlisted contract, not a user
// supplied join. Every component grant is required for discovery and reads.
// Combined task rules use the existing management workflow. Specialized recovery
// templates require separate source-specific admission acceptance.
function catalogWith(key, label, secondary) {
  if (Object.keys(secondary.fields).some(field => Object.hasOwn(catalog.fields, field))) {
    throw Error('Combined rule source field collision: ' + key);
  }
  const fields = Object.fromEntries([
    ...Object.entries(catalog.fields).map(([field, def]) => [field, {...def, label: 'Catalog: ' + def.label}]),
    ...Object.entries(secondary.fields).map(([field, def]) => [field, {...def, label: secondary.label + ': ' + def.label}]),
  ]);
  return {
    key, label, temporal: secondary.temporal, fields,
    catalogAnd: secondary.key, actions: ['REPORT','CREATE_TASK'], taskProfiles: ['MANAGEMENT_REQUEST'],
    capabilities: [...new Set([...catalog.capabilities, ...secondary.capabilities])],
    description: 'Combine current stored catalog observations with ' + secondary.label +
      ' on the same eligible catalog rows. Catalog observations are current, not historical or live-certified. ' +
      'Supports reports and approved seller-scoped management tasks. ' + secondary.description,
  };
}

const sources = [catalog, inventory, gms, require('./pricing'), ads, require('./listingQuality'),
  catalogWith('CATALOG_INVENTORY', 'Catalog + published inventory', inventory),
  catalogWith('CATALOG_GMS', 'Catalog + GMS sales', gms),
  catalogWith('CATALOG_ADS', 'Catalog + Amazon Ads', ads)];
const byKey = new Map(sources.map(source => [source.key, source]));
function publicSource({ key, label, fields, temporal, description, catalogAnd, actions, taskProfiles }) {
  const schema = { key, label, fields, temporal, description, marketplace: 'amazon.in' };
  if (catalogAnd) { schema.componentSources = ['AMAZON_CATALOG', catalogAnd]; schema.actions = [...actions]; schema.taskProfiles = [...taskProfiles]; }
  if (temporal === 'window') schema.window = { days: [1, 90], endDate: 'optional inclusive completed India business date', comparison: 'previous equal period' };
  if (temporal === 'snapshot') schema.snapshot = { maxAgeDays: [0, 365], asOfDate: 'optional inclusive India business date' };
  if (key === 'ACCOUNTING_PRICING') schema.baselineVersionId = 'required R7 template version ID';
  return schema;
}
module.exports = { byKey, sources, catalog, publicSource };
