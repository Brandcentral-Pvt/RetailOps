import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Space } from 'antd';
import { loadOfferPage, offerPageSize, offerPageUrl, type Offer, type RankedProduct, type Ranking } from '../services/amazonCreatorsApi';

type Props = { snapshot: Ranking; products: RankedProduct[]; categoryPath: string; pages: Map<string, Offer[]>; waiting: boolean };

export default function AmazonRankingExport({ snapshot, products, categoryPath, pages, waiting }: Props) {
  const active = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => () => active.current?.abort(), []);

  async function download() {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setProgress(0);
    setNotice('');
    try {
      const XLSX = await import('xlsx');
      const records = [];
      let detailsError = '';
      for (let i = 0; i < products.length; i += offerPageSize) {
        signal.throwIfAborted();
        const batch = products.slice(i, i + offerPageSize);
        const url = offerPageUrl(snapshot.marketplace, batch);
        let items = pages.get(url);
        // Stop new enrichment requests after a provider failure (e.g. quota),
        // but retain every known rank and any pages already loaded by the user.
        if (!items && !detailsError) {
          try { items = await loadOfferPage(url, pages, signal); }
          catch (err) {
            if (signal.aborted || (err as {status?: number}).status === 401 || (err as {status?: number}).status === 403) throw err;
            detailsError = err instanceof Error ? err.message : 'Listing lookup failed.';
          }
        }
        const offers = new Map(items?.map(item => [item.asin, item]));
        for (const product of batch) {
          const offer = offers.get(product.asin);
          records.push({
            'Final subcategory': product.finalSubcategory, 'Subcategory rank': product.rank, ASIN: product.asin,
            Product: offer?.title ?? '', Brand: offer?.brand ?? '', 'Sold by': offer?.soldBy ?? '', 'Seller ID': offer?.sellerId ?? '',
            'Browse node ID': snapshot.nodeId, 'Category path': categoryPath, Marketplace: snapshot.marketplace,
            'Ranked at (UTC)': snapshot.rankedAt ?? '', 'Fetched at (UTC)': snapshot.fetchedAt,
            'Listing lookup': items ? (offer ? 'Returned' : 'ASIN not returned') : 'Unavailable',
          });
        }
        setProgress(records.length);
      }
      signal.throwIfAborted();
      const sheet = XLSX.utils.json_to_sheet(records);
      sheet['!cols'] = [28, 18, 15, 58, 24, 26, 20, 18, 66, 23, 27, 27, 20].map(wch => ({ wch }));
      sheet['!autofilter'] = { ref: sheet['!ref']! };
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, 'Category ranking');
      XLSX.writeFile(workbook, `amazon-ranking_${snapshot.marketplace}_${snapshot.nodeId}_${snapshot.fetchedAt.slice(0, 10)}.xlsx`);
      if (detailsError) setNotice(`Exported all ${products.length} ranks. Some listing details were unavailable: ${detailsError}`);
    } catch (err) {
      if (!signal.aborted) setNotice(`Export failed: ${err instanceof Error ? err.message : 'Please retry.'}`);
    } finally {
      active.current = null;
      if (!signal.aborted) setProgress(null);
    }
  }

  return <Space orientation="vertical" style={{ marginBottom: 12 }}>
    <Button disabled={waiting} loading={progress !== null} onClick={download}>
      {progress === null ? `Export all ${products.length} to Excel` : `Preparing export (${progress}/${products.length})…`}
    </Button>
    {notice && <Alert type="warning" showIcon title={notice} />}
  </Space>;
}
