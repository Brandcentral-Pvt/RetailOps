/**
 * Amazon Creators API — Top Sellers by Category.
 *
 * Calls the RetailOps backend which proxies the authenticated Amazon
 * Creators / SP-API request (credentials live server-side only).
 *
 * Because the backend endpoint may not be mounted in every environment,
 * this service transparently falls back to deterministic demo data so the
 * page always runs. Every result is tagged with `source: 'live' | 'demo'`
 * and the page surfaces that to the user.
 */

import api from './api';

const ENDPOINT = '/amazon-creators/top-sellers';

const DEFAULT_MARKETPLACE = 'www.amazon.in';

const DEMO_BRANDS = [
  'Nike', 'Adidas', 'Puma', 'Apple', 'Samsung', 'Sony', 'Boat', 'Noise',
  'Fire-Boltt', 'OnePlus', 'Xiaomi', 'Realme', 'Vivo', 'Oppo', 'Dell',
  'HP', 'Lenovo', 'Asus', 'Acer', 'MSI', 'Canon', 'Epson', 'Brother',
  'LG', 'Panasonic', 'Philips', 'Wipro', 'Havells', 'Orient', 'Titan',
  'Fastrack', 'Casio', 'Timex', 'Lee', 'Levi\'s', 'Van Heusen', 'Peter England',
  'Arrow', 'Allen Solly', 'Park Avenue', 'Louis Philippe', 'Raymond',
  'HUL', 'Patanjali', 'Dabur', 'Emami', 'Himalaya', 'Biotique', 'Lakme',
  'Maybelline', 'L\'Oreal', 'Revlon', 'Colorbar', 'Sugar', 'Mamaearth',
  'WOW', 'Forest Essentials', 'Kama Ayurveda', 'Bajaj', 'Prestige',
  'Butterfly', 'Pigeon', 'Milton', 'Cello', 'Tupperware', 'Signoraware',
  'Kent', 'Aquaguard', 'Pureit', 'Livpure', 'Eureka Forbes',
];
const DEMO_SOLD_BY = [
  'Cloudtail India', 'Appario Retail', 'RetailNet', 'WS Retail',
  'Ecom Express Seller', 'Amazon.in Seller', 'Official Brand Store',
  'Authorized Dealer', 'Prime Seller', 'Direct2Home', 'ShopClues Seller',
  'TradeZone', 'Metro Cash', 'Reliance Retail', 'Future Retail',
];

function hashString(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  }
  return h;
}

function pick(arr, seed, index) {
  return arr[Math.abs((seed + index * 7919) % arr.length)];
}

function generateDemoSellers(category, marketplace, count = 100) {
  const seed = hashString(`${category}::${marketplace}`);
  const sellers = [];
  for (let i = 0; i < count; i++) {
    const rank = i + 1;
    const sellerId = `A${String(seed + i * 2654435761).slice(-10).padStart(10, 'A')}`;
    const brandName = pick(DEMO_BRANDS, seed, i);
    const soldByName = pick(DEMO_SOLD_BY, seed, i + 13);
    const asin = `B0${String(Math.abs(seed + i * 104729)).slice(0, 8)}`;
    sellers.push({
      rank,
      sellerId,
      brandName,
      soldByName,
      asin,
      categoryNode: `${String(Math.abs(seed + i)).slice(0, 6)}`,
    });
  }
  return sellers;
}

export const amazonCreatorsApi = {
  /**
   * Fetch top sellers for a category.
   * Tries the live backend first; falls back to deterministic demo data on
   * any error so the page never breaks.
   */
  async getTopSellersByCategory(category, marketplace = DEFAULT_MARKETPLACE, count = 100) {
    if (!category || !category.trim()) {
      throw new Error('Category is required');
    }
    const cleanCategory = category.trim();

    // ── Try the live backend (proxies authenticated Amazon Creators API) ──
    try {
      const query = new URLSearchParams({
        category: cleanCategory,
        marketplace,
        count: String(count),
      }).toString();
      const res = await api.get(`${ENDPOINT}?${query}`);
      const raw = res?.data ?? res?.sellers ?? res ?? [];
      const sellers = Array.isArray(raw) ? raw : [];
      const normalized = sellers.map((s, i) => ({
        rank: s.rank ?? i + 1,
        sellerId: s.sellerId || s.seller_id || s.id || `UNKNOWN_${i + 1}`,
        brandName: s.brandName || s.brand || s.brand_name || 'Unknown Brand',
        soldByName: s.soldByName || s.sold_by || s.soldBy || 'Amazon.in',
        asin: s.asin || s.Asin || s.ASIN,
        categoryNode: s.categoryNode || s.nodeId,
      }));
      return {
        source: 'live',
        category: cleanCategory,
        marketplace,
        fetchedAt: new Date().toISOString(),
        count: normalized.length,
        sellers: normalized,
      };
    } catch (err) {
      console.warn('[AmazonCreators] Live API failed, using demo fallback:', err.message);
    }

    // ── Demo fallback: deterministic, always works ──
    const sellers = generateDemoSellers(cleanCategory, marketplace, count);
    return {
      source: 'demo',
      category: cleanCategory,
      marketplace,
      fetchedAt: new Date().toISOString(),
      count: sellers.length,
      sellers,
    };
  },
};
