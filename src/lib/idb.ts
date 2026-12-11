/**
 * Lightweight, dependency-free IndexedDB wrapper used by the
 * Amazon Creators "Top Sellers by Category" page.
 *
 * Database: RetailOpsAmazonCreators (v1)
 * Store: topSellers  (keyPath: id)
 *   Each document:
 *     {
 *       id:            string  // "${category}::${marketplace}"
 *       category:      string
 *       marketplace:   string
 *       fetchedAt:     string  // ISO timestamp
 *       source:        'live' | 'demo'
 *      sellers:        AmazonTopSeller[]
 *     }
 *
 * Indexes: category, sellerId, fetchedAt
 */

export type AmazonTopSeller = {
  rank: number;
  sellerId: string;
  brandName: string;
  soldByName: string;
  asin?: string;          // sample ASIN the seller is known for
  categoryNode?: string;  // Amazon category node id
};

export type CachedTopSellers = {
  id: string;
  category: string;
  marketplace: string;
  fetchedAt: string;
  source: 'live' | 'demo';
  sellers: AmazonTopSeller[];
};

const DB_NAME = 'RetailOpsAmazonCreators';
const DB_VERSION = 1;
const STORE_NAME = 'topSellers';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('category', 'category', { unique: false });
        store.createIndex('sellerId', 'sellerId', { unique: false });
        store.createIndex('fetchedAt', 'fetchedAt', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      // Non-fatal; another tab has the DB open. Still resolve so UI can proceed.
      resolve(request.result as unknown as IDBDatabase);
    };
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;
function getDb(): Promise<IDBDatabase> {
  if (!dbPromise) dbPromise = openDatabase();
  return dbPromise;
}

function callStore<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest
): Promise<T> {
  return new Promise((resolve, reject) => {
    getDb()
      .then((db) => {
        const tx = db.transaction(STORE_NAME, mode);
        const store = tx.objectStore(STORE_NAME);
        const req = fn(store);
        req.onsuccess = () => resolve(req.result as T);
        req.onerror = () => reject(req.error);
        tx.oncomplete = () => undefined;
        tx.onerror = () => reject(tx.error);
      })
      .catch(reject);
  });
}

/** Save (upsert) a fetched top-sellers result for a category/marketplace. */
export async function saveTopSellers(
  category: string,
  marketplace: string,
  sellers: AmazonTopSeller[],
  source: 'live' | 'demo' = 'demo'
): Promise<void> {
  const id = `${category}::${marketplace}`;
  const record: CachedTopSellers = {
    id,
    category,
    marketplace,
    fetchedAt: new Date().toISOString(),
    source,
    sellers,
  };
  await callStore('readwrite', (store) => store.put(record));
}

/** Get cached top-sellers for a category/marketplace, or null if none. */
export async function getTopSellers(
  category: string,
  marketplace: string
): Promise<CachedTopSellers | null> {
  const id = `${category}::${marketplace}`;
  return callStore<IDBValidKey | null>('readonly', (store) => store.get(id)).then(
    (res) => (res === undefined ? null : (res as unknown as CachedTopSellers))
  );
}

/** List every cached category/marketplace combination (for the "resume" chips). */
export async function listCached(): Promise<CachedTopSellers[]> {
  return callStore<IDBValidKey[]>('readonly', (store) => {
    const req = store.getAll();
    return req;
  }).then((rows) => rows as unknown as CachedTopSellers[]);
}

/** Remove a single cached result. */
export async function clearTopSellers(category: string, marketplace: string): Promise<void> {
  const id = `${category}::${marketplace}`;
  await callStore('readwrite', (store) => store.delete(id));
}

/** Wipe everything (use with care). */
export async function clearAllTopSellers(): Promise<void> {
  await callStore('readwrite', (store) => store.clear());
}

export { DB_NAME, STORE_NAME };
