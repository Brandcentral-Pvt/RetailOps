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

const sources = [catalog, require('./inventory'), require('./gms'), require('./pricing'),
  require('./ads'), require('./listingQuality')];
const byKey = new Map(sources.map(source => [source.key, source]));
function publicSource({ key, label, fields, temporal, description }) {
  const schema = { key, label, fields, temporal, description, marketplace: 'amazon.in' };
  if (temporal === 'window') schema.window = { days: [1, 90], endDate: 'optional inclusive completed India business date', comparison: 'previous equal period' };
  if (temporal === 'snapshot') schema.snapshot = { maxAgeDays: [0, 365], asOfDate: 'optional inclusive India business date' };
  if (key === 'ACCOUNTING_PRICING') schema.baselineVersionId = 'required R7 template version ID';
  return schema;
}
module.exports = { byKey, sources, catalog, publicSource };
