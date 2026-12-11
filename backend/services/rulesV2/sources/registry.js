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
function catalogWith(key, label, ...secondary) {
  // Combined contracts share a single date policy. A current adapter needs no
  // dates; two different non-current policies would require independent pins.
  const periods = [...new Set(secondary.map(source => source.temporal).filter(period => period !== 'current'))];
  if (!secondary.length || periods.length > 1) throw Error('Incompatible combined rule source dates: ' + key);
  const fields = {};
  for (const component of [catalog, ...secondary]) {
    for (const [field, def] of Object.entries(component.fields)) {
      if (Object.hasOwn(fields, field)) throw Error('Combined rule source field collision: ' + key);
      fields[field] = {...def, label: (component === catalog ? 'Catalog' : component.label) + ': ' + def.label};
    }
  }
  return {
    key, label, temporal: periods[0] || 'current', fields,
    componentSources: [catalog.key, ...secondary.map(source => source.key)],
    actions: ['REPORT','CREATE_TASK','SEND_ALERT'], taskProfiles: require('../../tasks/ruleWorkflowPolicy').profilesForSource(key),
    capabilities: [...new Set([catalog, ...secondary].flatMap(source => source.capabilities))],
    description: 'Combine current stored catalog observations with ' + secondary.map(source => source.label).join(' and ') +
      ' on the same eligible catalog rows. Current observations are not historical or live-certified. ' +
      (periods[0] === 'window' && secondary.filter(source => source.temporal === 'window').length > 1
        ? 'All windowed reports use the same completed India reporting days and preceding equal period. ' : '') +
      'Supports reports, in-app alerts and compatible approved seller-scoped task workflows. ' + secondary.map(source => source.description).join(' '),
  };
}

const quality = require('./listingQuality');
const sources = [catalog, inventory, gms, require('./pricing'), ads, quality,
  catalogWith('CATALOG_INVENTORY', 'Catalog + published inventory', inventory),
  catalogWith('CATALOG_GMS', 'Catalog + GMS sales', gms),
  catalogWith('CATALOG_ADS', 'Catalog + Amazon Ads', ads),
  catalogWith('CATALOG_GMS_ADS', 'Catalog + GMS sales + Amazon Ads', gms, ads),
  catalogWith('CATALOG_QUALITY', 'Catalog + listing quality', quality),
  catalogWith('CATALOG_INVENTORY_QUALITY', 'Catalog + inventory + listing quality', inventory, quality)];
const byKey = new Map(sources.map(source => [source.key, source]));
const workflow=require('../../tasks/ruleWorkflowPolicy');
function publicSource({ key, label, fields, temporal, description, componentSources, actions }) {
  const schema = { key, label, fields, temporal, description, marketplace: 'amazon.in' };
  schema.taskProfiles=workflow.profilesForSource(key);
  if (componentSources) { schema.componentSources = [...componentSources]; schema.actions = [...actions]; }
  if (temporal === 'window') schema.window = { days: [1, 90], endDate: 'optional inclusive completed India business date', comparison: 'previous equal period' };
  if (temporal === 'snapshot') schema.snapshot = { maxAgeDays: [0, 365], asOfDate: 'optional inclusive India business date' };
  if (key === 'ACCOUNTING_PRICING') schema.baselineVersionId = 'required R7 template version ID';
  return schema;
}
module.exports = { byKey, sources, catalog, publicSource };
