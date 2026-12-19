'use strict';

const { parseSellerCsv, templateCsv } = require('../../services/sellerImportCsv');

describe('seller import CSV', () => {
  test('includes optional seller codes in the template and parsed rows', () => {
    const template = templateCsv().replace(/^\uFEFF/, '').trim();
    expect(template.split('\r\n')[0]).toBe('Store Name,Seller ID,Marketplace,Email,Manager IDs,Manager Emails,PO Code,DF Code,Warehouse Code');

    const csv = `${template}\r\nAcme,SELLER-1,amazon.in,one@example.com,,,"SELPO, SELPO2",SELDF,WH1\r\n`;
    const { rows } = parseSellerCsv(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ poCode: 'SELPO, SELPO2', dfCode: 'SELDF', warehouseCode: 'WH1', errors: [] });
  });

  test('rejects seller codes that exceed their field limits', () => {
    const csv = [
      'Store Name,Seller ID,Marketplace,PO Code,DF Code,Warehouse Code',
      `Acme,SELLER-1,amazon.in,${'P'.repeat(101)},D1,W1`,
    ].join('\n');
    const { rows } = parseSellerCsv(csv);
    expect(rows[0].errors.map(issue => issue.code)).toContain('invalid_poCode');
  });
});
