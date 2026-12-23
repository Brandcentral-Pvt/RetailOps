'use strict';
const cache = require('./cacheService');
const markets = new Map([['www.amazon.in', 10], ['www.amazon.com', 1], ['www.amazon.co.uk', 2]]);
const pending = new Map();

class CatalogError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function domainFor(marketplace) {
  const domain = markets.get(marketplace);
  if (!domain) throw new CatalogError(400, 'Unsupported Amazon marketplace.');
  return domain;
}
async function remember(parts, ttl, load) {
  const key = cache.key('amazon-category-v1', ...parts);
  if (pending.has(key)) return pending.get(key);
  const result = cache.remember(key, load, ttl).finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}
module.exports = { CatalogError, domainFor, remember };
