'use strict';

const saleCostMarginService = require('../../services/saleCostMarginService');
const vendorCodeService = require('../../services/vendorCodeService');
const poDfCostService = require('../../services/poDfCostService');

function makePool(handler) {
  const queries = [];
  return {
    queries,
    request() {
      const inputs = {};
      const req = {
        input(name, _type, value) {
          inputs[name] = value;
          return req;
        },
        async query(sqlText) {
          queries.push({ sqlText, inputs: { ...inputs } });
          return handler(sqlText, inputs);
        },
      };
      return req;
    },
  };
}

describe('saleCostMargin regression fixes', () => {
  test('getCompleteMappedView executes valid SQL without undefined ctes or comma-space fan-out', async () => {
    const pool = makePool(async sqlText => {
      if (sqlText.includes('COUNT(*) AS total')) return { recordset: [{ total: 0 }] };
      return { recordset: [] };
    });

    const result = await saleCostMarginService.getCompleteMappedView({ vendorCode: 'kr8ev', page: 1, limit: 25 }, pool);
    expect(result.pagination.total).toBe(0);
    expect(pool.queries[0].sqlText).not.toMatch(/undefined|allAsins|LIKE '%,'/);
    expect(pool.queries[1].sqlText).not.toMatch(/undefined|allAsins|LIKE '%,'/);
    expect(pool.queries[1].sqlText).toMatch(/po\.VendorCode = @vendorCode OR df\.VendorCode = @vendorCode/);
    expect(pool.queries[1].sqlText).toMatch(/OUTER APPLY/);
    expect(pool.queries[1].sqlText).toMatch(/mappedSeller\.sellerName AS mappedSellerName/);
    expect(pool.queries[1].sqlText).toMatch(/saleCostMinusPo/);
    expect(pool.queries[1].sqlText).toMatch(/saleCostMinusDf/);
    expect(pool.queries[1].sqlText).toMatch(/sc\.PurchaseCost AS purchaseCost/);
    expect(pool.queries[1].sqlText).toMatch(/sc\.PurchaseTaxPct AS purchaseTaxPct/);
    expect(pool.queries[1].sqlText).toMatch(/sc\.PurchaseTaxAmt AS purchaseTaxAmt/);
  });

  test('validateVendorCode rejects inactive vendor codes', async () => {
    const pool = makePool(async () => ({
      recordset: [{ id: 'vc1', vendorCode: 'V1', codeType: 'PO', isActive: false }],
    }));
    const res = await vendorCodeService.validateVendorCode('v1', 'po', pool);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/inactive/i);
  });

  test('getPoDfCostById queries by primary key without full-table ROW_NUMBER scan', async () => {
    const pool = makePool(async () => ({
      recordset: [{ id: 'p1', asinCode: 'B001', codeType: 'PO' }],
    }));
    const row = await poDfCostService.getPoDfCostById('p1', pool);
    expect(row.id).toBe('p1');
    expect(pool.queries[0].sqlText).not.toMatch(/ROW_NUMBER\(\)/i);
    expect(pool.queries[0].sqlText).toMatch(/WHERE p\.Id = @id/);
  });

  test('getCompleteMappedView enriches rows with live margin rules and active GST slabs', async () => {
    const pool = makePool(async sqlText => {
      if (sqlText.includes('COUNT(*) AS total')) return { recordset: [{ total: 1 }] };
      if (sqlText.includes('mappedSeller.sellerName AS mappedSellerName')) {
        return {
          recordset: [{
            masterSkuId: 'm1', masterSku: 'SKU-1', asinCode: 'B0H2FBBBJV',
            mappedSellerId: 's1', mappedSellerName: '101-BHARVITA', mappedMarketplace: 'amazon.in',
            channelPrice: 1109, purchaseCost: 660, saleCost: 771.02,
            finalPurchaseCost: 700, finalSaleCost: 809.57,
            poCostPrice: 700, dfCostPrice: 680,
          }],
        };
      }
      if (sqlText.includes('FROM dbo.SaleCostMarginRules')) {
        return {
          recordset: [{
            id: 'r1', sellerId: 's1', status: 'SUBMITTED',
          }],
        };
      }
      if (sqlText.includes('FROM dbo.SaleCostMarginSlabs')) {
        return {
          recordset: [
            { id: 'ps1', marginRuleId: 'r1', marginStage: 'PURCHASE', sortOrder: 0, fromPrice: 0, toPrice: 2000, metricType: 'RUPEE', marginValue: 409 },
            { id: 'ss1', marginRuleId: 'r1', marginStage: 'SALE', sortOrder: 0, fromPrice: 0, toPrice: 2000, metricType: 'PERCENT', marginValue: 27 },
          ],
        };
      }
      if (sqlText.includes('FROM dbo.SaleCostTaxSlabs')) {
        return {
          recordset: [{ id: 't1', name: 'GST 5%', fromPrice: 0, toPrice: 1000, taxPct: 5, isActive: true }],
        };
      }
      return { recordset: [] };
    });

    const result = await saleCostMarginService.getCompleteMappedView({ page: 1, limit: 25 }, pool);
    expect(result.data).toHaveLength(1);
    expect(result.data[0]).toMatchObject({
      mappedSellerName: '101-BHARVITA',
      calcMarginRuleType: 'MANUAL',
      calcPurchaseWithTax: 700,
      calcPurchaseTaxPct: 5,
      calcPurchaseTaxAmt: 33.33,
      calcPurchaseBase: 666.67,
      calcSaleWithTax: 809.57,
      calcSaleTaxPct: 5,
      calcSaleTaxAmt: 38.55,
      calcSaleBase: 771.02,
      calcMarginDiff: 104.35,
      calcPurchaseVsFinalDiff: 6.67,
      calcSaleVsFinalDiff: 0,
      calcSaleBaseMinusPo: 71.02,
      calcSaleBaseMinusDf: 91.02,
    });
    expect(result.data[0]).not.toHaveProperty('calcPurchaseBaseMinusPo');
    expect(result.data[0]).not.toHaveProperty('calcPurchaseBaseMinusDf');
  });
});
