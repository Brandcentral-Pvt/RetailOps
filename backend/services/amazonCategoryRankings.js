'use strict';

// Creators SearchItems has no best-seller sort. Use the ordered Keepa list for
// the exact Amazon browse node, never search relevance or a parent-node rank.
const { domainFor, CatalogError, remember } = require('./amazonCategoryCommon');
const PAGE_SIZE = 50;

function nodeId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new CatalogError(400, 'Select a numeric Amazon browse node (nodeId).');
  }
  return value;
}

function integer(value, min, max, label) {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || +value < min || +value > max) {
    throw new CatalogError(400, `Invalid ${label} (expected ${min}–${max}).`);
  }
  return +value;
}

async function keepa(operation, domain, category) {
  const key = process.env.KEEPA_API_KEY;
  if (!key) throw new CatalogError(503, 'Category rankings require a configured Keepa API key.');
  const params = new URLSearchParams({ key, domain, category });
  let res;
  try {
    res = await fetch(`https://api.keepa.com/${operation}?${params}`, { signal: AbortSignal.timeout(15000), redirect: 'error' });
  } catch { throw new CatalogError(502, 'Keepa could not be reached. Please retry.'); }
  if (res.status === 429) throw new CatalogError(429, 'Keepa token budget exhausted. Retry after the tokens refill.');
  if ([401, 402, 403].includes(res.status)) throw new CatalogError(503, 'Keepa denied this request. Check the API key and subscription.');
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.error) throw new CatalogError(502, `Keepa could not supply this ${operation === 'category' ? 'category' : 'ranking'} (HTTP ${res.status}).`);
  return data;
}

async function categories(domain, ids) {
  const { categories: rows } = await keepa('category', domain, ids);
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new CatalogError(502, 'Keepa returned invalid category data.');
  return Object.values(rows).filter(c => c && c.domainId === domain && c.catId > 0 && c.name);
}

function option(c) {
  return { id: String(c.catId), name: c.name, hasChildren: !!c.children?.length };
}

function browse(query) {
  const domain = domainFor(query.marketplace);
  const parent = query.parentId === undefined ? null : nodeId(query.parentId);
  const offset = integer(query.offset ?? '0', 0, 100000, 'offset');
  return remember(['nodes', domain, parent || 'root', offset], 21600, async () => {
    let nodes, total;
    if (!parent) {
      const roots = (await categories(domain, '0')).map(option).sort((a,b) => a.name.localeCompare(b.name));
      nodes = roots.slice(offset, offset + PAGE_SIZE);
      total = roots.length;
    } else if (process.env.LIVE_SYNC_PARTNER_TAG && query.marketplace === (process.env.LIVE_SYNC_MARKETPLACE || 'www.amazon.in')) {
      // A single GetBrowseNodes call returns named children, without spending
      // the much smaller Keepa rankings budget on every step down the tree.
      const { children } = require('./amazonCategoryOffers');
      const all = await children(query.marketplace, parent);
      nodes = all.slice(offset, offset + PAGE_SIZE);
      total = all.length;
    } else {
      const category = (await categories(domain, parent)).find(c => String(c.catId) === parent);
      if (!category) throw new CatalogError(404, 'Browse node not found in this marketplace.');
      const ids = [...new Set(category.children || [])];
      total = ids.length;
      nodes = [];
      // Keepa accepts at most ten category IDs per lookup.
      for (let i = offset; i < Math.min(offset + PAGE_SIZE, total); i += 10) {
        const batch = ids.slice(i, i + 10);
        const matches = await categories(domain, batch.join(','));
        nodes.push(...matches.filter(c => batch.includes(c.catId)).map(option));
      }
      nodes.sort((a,b) => a.name.localeCompare(b.name));
    }
    return { nodes, nextOffset: offset + PAGE_SIZE < total ? offset + PAGE_SIZE : null };
  });
}

async function topSellers(query) {
  const domain = domainFor(query.marketplace), id = nodeId(query.nodeId);
  const count = integer(query.count ?? '100', 1, 100, 'count');
  const result = await remember(['ranks', domain, id], 3600, async () => {
    const { bestSellersList: list } = await keepa('bestsellers', domain, id);
    if (!list || list.domainId !== domain || String(list.categoryId) !== id || !Array.isArray(list.asinList)) {
      throw new CatalogError(502, 'Keepa did not return a best-seller list for this browse node.');
    }
    const rows = list.asinList.slice(0, 100).map((asin, i) => {
      if (typeof asin !== 'string' || !/^[A-Z0-9]{10}$/.test(asin)) throw new CatalogError(502, 'Invalid ASIN in the Keepa ranking.');
      return { asin, rank: i + 1 };
    });
    return { rows, rankedAt: list.lastUpdate > 0 ? new Date(Date.UTC(2011, 0, 1) + list.lastUpdate * 60000).toISOString() : null,
      fetchedAt: new Date().toISOString() };
  });
  return { ...result, rows: result.rows.slice(0, count), nodeId: id, marketplace: query.marketplace };
}

module.exports = { browse, topSellers };
