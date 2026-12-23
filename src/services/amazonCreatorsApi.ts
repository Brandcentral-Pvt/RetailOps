export type BrowseNode = { id: string; name: string; hasChildren: boolean | null };
export type NodePage = { nodes: BrowseNode[]; nextOffset: number | null };
export type Ranking = { marketplace: string; nodeId: string; rankedAt: string | null; fetchedAt: string; rows: { asin: string; rank: number }[] };
export type Offer = { asin: string; title: string | null; brand: string | null; soldBy: string | null; sellerId: string | null };
export type RankedProduct = Ranking['rows'][number] & { finalSubcategory: string };
export const offerPageSize = 10; // Amazon Creators GetItems batch limit

export function offerPageUrl(marketplace: string, rows: Ranking['rows']) {
  return catalogUrl('offer-details', { marketplace, asins: rows.map(r => r.asin).join(',') });
}

// The table and its export share successfully loaded pages for this snapshot.
export async function loadOfferPage(url: string, pages: Map<string, Offer[]>, signal: AbortSignal) {
  const cached = pages.get(url);
  if (cached) return cached;
  const { items } = await readCatalog<{ items: Offer[] }>(url, signal);
  signal.throwIfAborted();
  if (!Array.isArray(items)) throw new Error('Invalid listing details response.');
  pages.set(url, items);
  return items;
}

export function catalogUrl(route: string, params: Record<string,string>) {
  return `${import.meta.env.VITE_API_URL || '/api'}/amazon-creators/${route}?${new URLSearchParams(params)}`;
}

export async function readCatalog<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { credentials: 'include', signal });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Object.assign(new Error(body.message || body.error || `Catalog request failed (HTTP ${response.status}).`), { status: response.status });
  }
  return response.json();
}
