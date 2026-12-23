'use strict';

const { ApiClient, DefaultApi } = require('../lib/creatorsapi-sdk');
const credentials = require('./creatorsApiCredentials');
const gate = require('./creatorsApiRateGate');
const { CatalogError, domainFor, remember } = require('./amazonCategoryCommon');

const clients = new Map();

async function catalogRequest(marketplace, operation, body) {
    const cred = credentials.get();
    if (!cred?.partnerTag || marketplace !== cred.marketplace) {
      throw new CatalogError(503, 'Amazon Creators listing details are not configured for this marketplace.');
    }
    if (!clients.has(cred.id)) {
      const client = new ApiClient();
      Object.assign(client, { credentialId: cred.clientId, credentialSecret: cred.clientSecret, version: cred.version, timeout: 12000 });
      clients.set(cred.id, new DefaultApi(client));
    }
    const account = gate.accountKeyFor(cred.id);
    try {
      await gate.waitForTps(account);
      if (!await gate.recordRequest(account)) throw new CatalogError(429, 'Amazon Creators daily quota exhausted.');
      return await clients.get(cred.id)[operation](marketplace, { ...body, partnerTag: cred.partnerTag });
    } catch (err) {
      if (err instanceof CatalogError) throw err;
      if (err.status === 429) gate.cooldownAfter429(account, 1000 * Number(err.response?.headers?.['retry-after'] || 10));
      if (err.status === 429 || err.code === 'CREATORS_THROTTLED') throw new CatalogError(429, 'Amazon Creators is rate limited. Please retry shortly.');
      throw new CatalogError(502, `Amazon Creators could not supply ${operation === 'getItems' ? 'listing details' : 'browse nodes'}.`);
    }
}

async function children(marketplace, id) {
  const response = await catalogRequest(marketplace, 'getBrowseNodes', { browseNodeIds: [id], resources: ['browseNodes.children'] });
  const parent = response?.browseNodesResult?.browseNodes?.find(n => n.id === id);
  if (!parent) throw new CatalogError(502, 'Amazon Creators did not return the selected browse node.');
  // Child summaries do not tell us whether a child is itself a leaf. The
  // picker resolves that on expansion, rather than inventing descendants.
  return (parent.children || []).map(n => ({ id: n.id, name: n.displayName, hasChildren: null })).sort((a,b) => a.name.localeCompare(b.name));
}

async function offerDetails({ marketplace, asins }) {
  domainFor(marketplace);
  if (typeof asins !== 'string' || !/^[A-Z0-9]{10}(,[A-Z0-9]{10}){0,9}$/.test(asins)) {
    throw new CatalogError(400, 'Request one to ten valid ASINs.');
  }
  const ids = [...new Set(asins.split(','))].sort();
  return remember(['offers', marketplace, ids.join(',')], 900, async () => {
    const response = await catalogRequest(marketplace, 'getItems', { itemIds: ids, itemIdType: 'ASIN',
      resources: ['itemInfo.title', 'itemInfo.byLineInfo', 'offersV2.listings.merchantInfo', 'offersV2.listings.isBuyBoxWinner'] });
    if (!Array.isArray(response?.itemsResult?.items)) throw new CatalogError(502, 'Amazon Creators did not return listing details for these ASINs.');
    const items = response.itemsResult.items.filter(item => ids.includes(item.asin)).map(item => {
      const listings = item.offersV2?.listings || [];
      const merchant = (listings.find(l => l.isBuyBoxWinner) || listings[0])?.merchantInfo;
      return { asin: item.asin, title: item.itemInfo?.title?.displayValue ?? null, brand: item.itemInfo?.byLineInfo?.brand?.displayValue ?? null,
        soldBy: merchant?.name ?? null, sellerId: merchant?.id ?? null };
    });
    return { items };
  });
}

module.exports = { offerDetails, children };
