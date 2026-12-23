import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';

test('drills into a leaf and exports the full ranking from page two, including rows without offers', async ({ page }) => {
  const user = { Id: 'catalog-reader', permissions: ['asinmanager_view', 'asinmanager_export'], role: { name: 'brand_manager' } };
  const ranked = Array.from({ length: 100 }, (_, i) => ({ asin: `B${String(i + 1).padStart(9, '0')}`, rank: i + 1 }));
  let first = true;
  await page.addInitScript(user => localStorage.setItem('user', JSON.stringify(user)), user);
  await page.route('**/api/**', async route => {
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith('/auth/me')) return route.fulfill({ json: { success: true, data: user } });
    if (pathname.endsWith('/browse-nodes')) {
      const child = searchParams.has('parentId');
      return route.fulfill({ json: { nodes: [{ id: child ? '20' : '10', name: child ? 'Kurtas & Kurtis' : 'Clothing', hasChildren: !child }], nextOffset: null } });
    }
    if (pathname.endsWith('/top-sellers')) {
      expect(searchParams.get('nodeId')).toBe('20');
      expect(searchParams.get('count')).toBe('100');
      if (first) { first = false; return route.fulfill({ status: 429, json: { message: 'Ranking quota exhausted.' } }); }
      return route.fulfill({ json: { marketplace: 'www.amazon.in', nodeId: '20', fetchedAt: '2026-12-11T00:00:00Z', rows: ranked } });
    }
    if (pathname.endsWith('/offer-details')) {
      const ids = searchParams.get('asins').split(',');
      return route.fulfill({ json: { items: ids.reverse().filter(asin => asin !== ranked[0].asin).map(asin => ({ asin, soldBy: `Seller of ${asin}` })) } });
    }
    return route.fulfill({ json: { success: true, data: [] } });
  });
  await page.goto('/amazon-creators-top-sellers');
  for (const [label, name] of [['Department', 'Clothing'], ['Subcategory', 'Kurtas & Kurtis']]) {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.locator('.ant-select-item-option-content').getByText(name, { exact: true }).or(page.locator('.ant-select-item-option-content').filter({ hasText: name })).first().click();
  }
  await page.getByRole('button', { name: 'Fetch top 100' }).click();
  await expect(page.getByText('Ranking quota exhausted.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: /100 ranked products/ })).toBeVisible();
  await expect(page.getByRole('link', { name: ranked[0].asin })).toBeVisible();
  await page.locator('.ant-pagination-item-2').click();
  await expect(page.getByRole('link', { name: ranked[10].asin })).toBeVisible();
  await expect(page.getByRole('link', { name: ranked[0].asin })).toHaveCount(0);
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: ranked[10].asin }) });
  await expect(row.getByRole('cell', { name: 'Kurtas & Kurtis', exact: true })).toBeVisible();
  await expect(row.getByRole('cell', { name: '11', exact: true })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export all 100 to Excel' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/_20_.*\.xlsx$/);
  const book = XLSX.read(await readFile(await download.path()));
  const rows = XLSX.utils.sheet_to_json(book.Sheets['Category ranking']);
  expect(rows.map(r => [r.ASIN, r['Subcategory rank']])).toEqual(ranked.map(r => [r.asin, r.rank]));
  expect(rows.every(r => r['Final subcategory'] === 'Kurtas & Kurtis' && r['Browse node ID'] === '20')).toBe(true);
  expect(rows[0]['Listing lookup']).toBe('ASIN not returned');
  expect(rows[99]['Sold by']).toBe(`Seller of ${ranked[99].asin}`);
});
