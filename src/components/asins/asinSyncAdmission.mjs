import { readSellerSyncAcceptance } from '../sellers/sellerSyncPresentation.mjs';

const active = new Set(['QUEUED', 'RUNNING']);
const excluded = new Set(['archived', 'inactive', 'paused']);
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,50}$/.test(value);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const unknownReceipt = 'The sync request could not be confirmed. Check recorded status before retrying.';
const unique = values => [...new Set(values)];

// Route only records whose current catalog identity and provider are known.
// A retained selection from another page or a parent aggregate is not a row.
export function planAsinSync(ids, rows) {
  const requestedIds = unique(ids);
  const byId = new Map(rows.map(row => [row._id || row.Id || row.id, row]));
  const amazon = [], legacy = [], unconfirmed = [];
  for (const id of requestedIds) {
    const row = byId.get(id);
    const seller = row?.seller || row?.sellerId;
    const sellerId = typeof seller === 'object' && seller !== null ? seller._id || seller.Id || seller.id : seller;
    const marketplace = String(row?.marketplace || (typeof seller === 'object' && seller?.marketplace) || '').trim().toLowerCase();
    if (!identifier(id) || !row || row._isParent || row._isChildLoading || !identifier(sellerId) || !marketplace
      || excluded.has(String(row.status || '').toLowerCase()) || row.SellerPauseOwned === true || row.SellerPauseOwned === 1
      || row.sellerPauseOwned === true || row.sellerPauseOwned === 1 || seller?.isActive === false) {
      unconfirmed.push(id);
      continue;
    }
    const item = { id, sellerId };
    if (/^amazon(?:[._ -]|$)/i.test(marketplace)) amazon.push(item);
    else legacy.push(item);
  }
  return { requestedIds, amazon, legacy, unconfirmed };
}

function scraperReceipt(response, expectedCount) {
  return response?.success === true && response.accepted === true && identifier(response.jobId)
    && active.has(response.status) && integer(response.total) && response.total >= expectedCount;
}

function legacyReceipt(response) {
  if (scraperReceipt(response, 1)) return true;
  return response?.success === true && response.accepted === true && response.durable === false
    && ['ajio', 'octoparse'].includes(response.provider) && ['REQUESTED', 'FINISHED', 'IN_PROGRESS'].includes(response.status);
}

function outcome(plan, acceptedIds, receipts, errors) {
  const accepted = new Set(acceptedIds);
  return {
    acceptedIds: plan.requestedIds.filter(id => accepted.has(id)),
    unconfirmedIds: plan.requestedIds.filter(id => !accepted.has(id)),
    receipts,
    errors: unique(errors.filter(Boolean)),
  };
}

export async function admitAsinScrape({ ids, rows, startBulkScrape, syncAsin }) {
  const plan = planAsinSync(ids, rows), accepted = [], receipts = [], errors = [];
  if (plan.unconfirmed.length) errors.push('Some selected records are unavailable or ineligible in the current view.');
  if (plan.amazon.length) {
    const amazonIds = plan.amazon.map(item => item.id);
    try {
      const receipt = await startBulkScrape(amazonIds);
      if (!scraperReceipt(receipt, amazonIds.length)) throw new Error(unknownReceipt);
      accepted.push(...amazonIds);
      receipts.push(receipt);
    } catch (error) { errors.push(error.message || unknownReceipt); }
  }
  // Legacy providers keep their existing endpoint and monitoring. A fulfilled
  // HTTP request alone does not establish either admission or completion.
  for (const item of plan.legacy) {
    try {
      const receipt = await syncAsin(item.id);
      if (!legacyReceipt(receipt)) throw new Error(unknownReceipt);
      accepted.push(item.id);
      receipts.push(receipt);
    } catch (error) { errors.push(error.message || unknownReceipt); }
  }
  return outcome(plan, accepted, receipts, errors);
}

export async function admitAsinLiveSync({ ids, rows, syncAsinsLive }) {
  const plan = planAsinSync(ids, rows), accepted = [], receipts = [], errors = [];
  if (plan.unconfirmed.length || plan.legacy.length) errors.push('Live sync requires eligible Amazon records available in the current view.');
  if (plan.amazon.length) {
    try {
      const response = await syncAsinsLive(plan.amazon.map(item => item.id));
      const runs = response?.runs;
      const admitted = Array.isArray(runs) ? runs.filter(run => run?.accepted === true) : [];
      if (response?.success !== true || !Array.isArray(runs) || !integer(response.syncing)
        || !integer(response.sellers) || response.sellers !== admitted.length
        || admitted.some(run => !integer(run.requestedAsins))
        || response.syncing !== admitted.reduce((sum, run) => sum + run.requestedAsins, 0)) throw new Error(unknownReceipt);
      const groups = new Map();
      for (const item of plan.amazon) {
        if (!groups.has(item.sellerId)) groups.set(item.sellerId, []);
        groups.get(item.sellerId).push(item.id);
      }
      for (const [sellerId, sellerIds] of groups) {
        const matching = runs.filter(run => run?.sellerId === sellerId);
        try {
          if (matching.length !== 1 || matching[0].requestedAsins !== sellerIds.length) throw new Error(unknownReceipt);
          const receipt = matching[0];
          readSellerSyncAcceptance({ ...receipt, success: response.success }, sellerId);
          accepted.push(...sellerIds);
          receipts.push(receipt);
        } catch { errors.push(matching[0]?.accepted === false ? 'Synchronization was not accepted for one or more sellers.' : unknownReceipt); }
      }
    } catch (error) { errors.push(error.message || unknownReceipt); }
  }
  return outcome(plan, accepted, receipts, errors);
}

export function retainUnconfirmedSelection(selected, acceptedIds) {
  const accepted = new Set(acceptedIds);
  return new Set([...selected].filter(id => !accepted.has(id)));
}
