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
});
