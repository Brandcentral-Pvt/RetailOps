import React from 'react';

export default function RuleTaskProducts({items}) {
  const grouped = items.some(item => item.sellerId);
  const groups = new Map();
  for (const item of items) {
    const key = grouped ? JSON.stringify([item.sellerId, item.brand]) : 'single';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return (
    <details className="td-completion td-rule-products" open={items.length <= 5}>
      <summary>Products matched by the rule ({items.length})</summary>
      <div className="td-rule-products-table" tabIndex={0} role="region" aria-label="Matched products">
        <table aria-label="ASINs and SKUs assigned to this task">
          <thead><tr><th scope="col">ASIN</th><th scope="col">SKU</th></tr></thead>
          {[...groups].map(([key, products]) => <tbody key={key}>
            {grouped && <tr><th scope="rowgroup" colSpan={2}>
              {products[0].sellerName || products[0].sellerId} · {products[0].brand || 'Brand unavailable'} ({products.length})
            </th></tr>}
            {products.map(item => <tr key={item.catalogId}>
              <td>{item.asin}</td>
              <td>{item.sku || 'Unavailable'}</td>
            </tr>)}
          </tbody>)}
        </table>
      </div>
    </details>
  );
}
