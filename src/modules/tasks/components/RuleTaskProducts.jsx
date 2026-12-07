import React from 'react';

export default function RuleTaskProducts({items}) {
  return (
    <details className="td-completion td-rule-products" open={items.length <= 5}>
      <summary>Products matched by the rule ({items.length})</summary>
      <div className="td-rule-products-table" tabIndex={0} role="region" aria-label="Matched products">
        <table aria-label="ASINs and SKUs assigned to this task">
          <thead><tr><th scope="col">ASIN</th><th scope="col">SKU</th></tr></thead>
          <tbody>
            {items.map(item => (
              <tr key={item.catalogId}>
                <td>{item.asin}</td>
                <td>{item.sku || 'Unavailable'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
