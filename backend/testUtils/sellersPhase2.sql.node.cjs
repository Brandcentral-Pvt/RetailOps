'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

// Expected values are calculated from this independent fixture, never from the
// query text or its recordsets. There are more sellers than either old read cap.
const MARKETPLACES = ['Amazon', 'amazon india', 'AMAZON_IN', 'amazon-in', 'amazon.in', 'Ajio', 'Myntra'];
const SYNC_DATES = [
  '2026-11-30T10:00:00.000', '2026-11-29T10:00:00.000',
  '2026-11-29T09:59:59.999', '2026-11-23T10:00:00.000',
  '2026-11-23T09:59:59.999', null, '2026-11-30T10:00:00.001',
];
const BUCKETS = ['within24Hours', 'within24Hours', 'oneToSevenDays', 'oneToSevenDays', 'olderThanSevenDays', 'neverSynced', 'futureDated'];
const ASIN_STATUSES = ['Active', 'Scraping', 'Inactive', 'Archived', null, 'Error'];
const canonical = marketplace => {
  const value = String(marketplace || '').trim().toLowerCase();
  return value.startsWith('amazon') ? 'amazon.in' : value || 'unknown';
};

function makeFixture() {
  const sellers = [], asins = [], mappings = [];
  for (let i = 1; i <= 1207; i++) {
    const id = 'seller-' + String(i).padStart(4, '0');
    const sellerAsins = Array.from({ length: i % 4 }, (_, index) => ({
      Id: id + '-asin-' + index, SellerId: id, Status: ASIN_STATUSES[(i + index) % ASIN_STATUSES.length],
    }));
    const managers = [i % 2 === 0 && 'manager-a', i % 5 === 0 && 'manager-b', i % 10 === 0 && 'manager-inactive', i % 3 === 0 && 'client-a'].filter(Boolean);
    sellers.push({
      Id: id, Name: i === 1207 ? 'Literal %_[x] Store' : 'Store ' + String(i % 13).padStart(2, '0'),
      Marketplace: MARKETPLACES[(i - 1) % MARKETPLACES.length], SellerId: 'merchant-' + String(i).padStart(4, '0'),
      IsActive: i % 3 !== 0, LastScrapedAt: SYNC_DATES[i % SYNC_DATES.length],
      LastSyncAt: i % 3 === 0 ? SYNC_DATES[(i+1) % SYNC_DATES.length] : null,
      CreatedAt: i % 19 === 0 ? null : '2026-10-' + String(i % 27 + 1).padStart(2, '0') + 'T10:00:00.000',
      totalAsins: sellerAsins.length, activeAsins: sellerAsins.filter(asin => ['Active', 'Scraping'].includes(asin.Status)).length,
      freshness: BUCKETS[i % BUCKETS.length], managers,
    });
    asins.push(...sellerAsins);
    mappings.push(...managers.map(UserId => ({ UserId, SellerId: id })));
  }
  return { sellers, asins, mappings };
}

function expectedStats(sellers) {
  const counts = {
    totalStores: sellers.length, activeStores: 0, pausedStores: 0, totalAsins: 0, activeAsins: 0,
    freshness: { within24Hours: 0, oneToSevenDays: 0, olderThanSevenDays: 0, neverSynced: 0, futureDated: 0 },
  };
  const markets = new Map();
  for (const seller of sellers) {
    counts[seller.IsActive ? 'activeStores' : 'pausedStores']++;
    counts.totalAsins += seller.totalAsins;
    counts.activeAsins += seller.activeAsins;
    counts.freshness[seller.freshness]++;
    const marketplace = canonical(seller.Marketplace);
    if (!markets.has(marketplace)) markets.set(marketplace, { marketplace, stores: 0, activeStores: 0, pausedStores: 0, totalAsins: 0, activeAsins: 0 });
    const group = markets.get(marketplace);
    group.stores++;
    group[seller.IsActive ? 'activeStores' : 'pausedStores']++;
    group.totalAsins += seller.totalAsins;
    group.activeAsins += seller.activeAsins;
  }
  counts.marketplaces = [...markets.keys()].filter(marketplace => marketplace !== 'unknown').length;
  counts.activeToday = counts.freshness.within24Hours;
  counts.marketplaceBreakdown = [...markets.values()].sort((a, b) => a.marketplace.localeCompare(b.marketplace));
  return counts;
}

function assertStats(actual, sellers) {
  const expected = expectedStats(sellers);
  for (const key of ['totalStores', 'activeStores', 'pausedStores', 'totalAsins', 'activeAsins', 'marketplaces', 'activeToday']) {
    assert.equal(actual[key], expected[key], key);
    assert.ok(Number.isSafeInteger(actual[key]), key + ' must be an integer');
  }
  assert.deepEqual(actual.freshness, expected.freshness);
  assert.equal(Object.values(actual.freshness).reduce((sum, value) => sum + value, 0), sellers.length);
  assert.deepEqual(actual.marketplaceBreakdown.map(({ marketplace, stores, activeStores, pausedStores, totalAsins, activeAsins }) => ({ marketplace, stores, activeStores, pausedStores, totalAsins, activeAsins })).sort((a, b) => a.marketplace.localeCompare(b.marketplace)), expected.marketplaceBreakdown);
  assert.match(actual.asOf, /^2026-11-30T10:00:00/);
}

function compare(key, direction = 'asc') {
  const value = seller => ({
    name: seller.Name, marketplace: canonical(seller.Marketplace), status: seller.IsActive ? 'Active' : 'Paused',
    totalAsins: seller.totalAsins, activeAsins: seller.activeAsins, lastScraped: seller.LastScrapedAt, lastSyncAt: seller.LastSyncAt ?? seller.LastScrapedAt, createdAt: seller.CreatedAt,
  })[key];
  return (a, b) => {
    const av = value(a), bv = value(b);
    // Unknown dates stay last in both directions; the immutable ID resolves ties.
    if (av == null && bv != null) return 1;
    if (bv == null && av != null) return -1;
    const result = av === bv ? 0 : av < bv ? -1 : 1;
    return result * (direction === 'asc' ? 1 : -1) || a.Id.localeCompare(b.Id);
  };
}

test('Sellers Phase 2 SQL: complete filtered populations, stable server ordering, scope and redaction', {
  skip: process.env.ADS_SQL_SMOKE !== '1', timeout: 180000,
}, async t => {
  const sql = require(process.env.ADS_TEST_MSSQL_MODULE || 'mssql');
  const config = {
    server: '127.0.0.1', user: 'sa', password: process.env.ADS_TEST_SQL_PASSWORD,
    connectionTimeout: 2000, requestTimeout: 30000,
    options: { trustServerCertificate: true, encrypt: false, useUTC: false },
  };
  const database = 'SellerPhase2_' + process.pid + '_' + Date.now();
  let admin, pool, created = false, failPool = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = new sql.ConnectionPool(config);
    try { admin = await candidate.connect(); break; }
    catch { await candidate.close().catch(() => {}); await new Promise(resolve => setTimeout(resolve, 1000)); }
  }
  assert.ok(admin, 'Disposable localhost SQL Server did not become available');
  const dbPath = require.resolve('../database/db');
  const previousDb = require.cache[dbPath];
  const savedModules = [];
  try {
    await admin.request().query('CREATE DATABASE [' + database + ']');
    created = true;
    pool = await new sql.ConnectionPool({ ...config, database }).connect();
    await pool.request().query("CREATE FUNCTION dbo.GetEnvDate() RETURNS datetime2 AS BEGIN RETURN CONVERT(datetime2,'2026-11-30T10:00:00.000'); END;");
    await pool.request().query(`
      CREATE TABLE dbo.Sellers(
        Id varchar(50) PRIMARY KEY, Name nvarchar(255) NOT NULL, Email nvarchar(255), Marketplace nvarchar(50) NOT NULL,
        SellerId nvarchar(100) NOT NULL UNIQUE, OctoparseId nvarchar(100), IsActive bit, IsPriority bit, [Plan] nvarchar(500),
        ScrapeLimit int, CreatedAt datetime2(3), UpdatedAt datetime2(3), LastScrapedAt datetime2(3), LastSyncAt datetime2(3), LiveSyncEnabled bit,
        LiveSyncClientId nvarchar(500), LiveSyncClientSecret nvarchar(500), PartnerTag nvarchar(200), Credentials nvarchar(max), Settings nvarchar(max)
      );
      CREATE TABLE dbo.Roles(Id varchar(50) PRIMARY KEY, Name nvarchar(50));
      INSERT dbo.Roles VALUES('brand-manager', 'brand_manager'), ('client', 'seller_client');
      CREATE TABLE dbo.Users(Id varchar(50) PRIMARY KEY, FirstName nvarchar(100), LastName nvarchar(100), Email nvarchar(255), RoleId varchar(50), IsActive bit);
      INSERT dbo.Users VALUES
        ('manager-a','Alpha','Manager','manager-contact-a@example.invalid','brand-manager',1),
        ('manager-b','Beta','Manager','manager-contact-b@example.invalid','brand-manager',1),
        ('manager-inactive','Inactive','Manager',NULL,'brand-manager',0),
        ('client-a','Assigned','Client','client-contact@example.invalid','client',1);
      CREATE TABLE dbo.UserSellers(UserId varchar(50) NOT NULL REFERENCES dbo.Users(Id), SellerId varchar(50) NOT NULL REFERENCES dbo.Sellers(Id), PRIMARY KEY(UserId,SellerId));
      CREATE TABLE dbo.Asins(
        Id varchar(50) PRIMARY KEY, AsinCode nvarchar(30), Title nvarchar(255), Sku nvarchar(100), SellerId varchar(50) REFERENCES dbo.Sellers(Id),
        Status nvarchar(50), Marketplace nvarchar(50), AvailabilityStatus nvarchar(50), CurrentPrice decimal(18,2), LastScrapedAt datetime2(3), CreatedAt datetime2(3), UpdatedAt datetime2(3)
      );
    `);
    const fixture = makeFixture();
    await pool.request().input('rows', sql.NVarChar(sql.MAX), JSON.stringify(fixture.sellers)).query(`
      INSERT dbo.Sellers(Id,Name,Marketplace,SellerId,IsActive,LastScrapedAt,LastSyncAt,CreatedAt,Email,LiveSyncClientId,LiveSyncClientSecret,PartnerTag,Credentials,Settings,LiveSyncEnabled)
      SELECT Id,Name,Marketplace,SellerId,IsActive,LastScrapedAt,LastSyncAt,CreatedAt,'seller-contact@example.invalid','private-client-fixture','private-secret-fixture','private-partner-fixture','private-credentials-fixture','private-settings-fixture',1
      FROM OPENJSON(@rows) WITH (Id varchar(50),Name nvarchar(255),Marketplace nvarchar(50),SellerId nvarchar(100),IsActive bit,LastScrapedAt datetime2(3),LastSyncAt datetime2(3),CreatedAt datetime2(3));
    `);
    await pool.request().input('rows', sql.NVarChar(sql.MAX), JSON.stringify(fixture.asins)).query(`
      INSERT dbo.Asins(Id,SellerId,Status,AsinCode,CreatedAt)
      SELECT Id,SellerId,Status,'SHAREDASIN1','2026-11-01' FROM OPENJSON(@rows) WITH (Id varchar(50),SellerId varchar(50),Status nvarchar(50));
      INSERT dbo.Asins(Id,SellerId,Status,AsinCode,CreatedAt) VALUES('unassigned-asin',NULL,'Active','UNASSIGNED1','2026-11-01');
    `);
    await pool.request().input('rows', sql.NVarChar(sql.MAX), JSON.stringify(fixture.mappings)).query(`
      INSERT dbo.UserSellers(UserId,SellerId) SELECT UserId,SellerId FROM OPENJSON(@rows) WITH(UserId varchar(50),SellerId varchar(50));
    `);
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
      sql, getPool: async () => {
        if (failPool) throw Object.assign(new Error('Fixture database unavailable'), { code: 'ECONNREFUSED' });
        return pool;
      }, generateId: () => 'unused-read-test-id',
      withTransaction: async callback => {
        const transaction = new sql.Transaction(pool);
        await transaction.begin();
        try { const result = await callback(transaction); await transaction.commit(); return result; }
        catch (error) { await transaction.rollback().catch(() => {}); throw error; }
      },
    } };
    for (const module of ['../controllers/sellerController', '../services/sellerReadService']) {
      const id = require.resolve(module);
      savedModules.push([id, require.cache[id]]);
      delete require.cache[id];
    }
    const controller = require('../controllers/sellerController');
    const unrestricted = { Id: 'admin', role: { name: 'admin' }, permissions: ['*'] };
    const assignedIds = ['seller-0001', 'seller-0002', 'seller-0006', 'seller-0007', 'seller-0014', 'seller-0021', 'seller-0032'];
    const assigned = { Id: 'manager-a', role: { name: 'brand_manager' }, permissions: ['seller_view', 'marketplace_amazon'], assignedSellers: assignedIds };
    const invoke = async (method, user = unrestricted, query = {}) => {
      const req = Object.assign(new EventEmitter(), { user, query, params: {}, aborted: false });
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200, headers: {}, headersSent: false, writableEnded: false,
        set(key, value) { this.headers[key] = value; return this; },
        status(value) { this.statusCode = value; return this; },
        json(body) { this.body = body; this.headersSent = true; this.writableEnded = true; return this; },
      });
      await controller[method](req, res);
      return res;
    };
    const checked = response => {
      assert.equal(response.statusCode, 200, JSON.stringify(response.body));
      assert.equal(response.headers['Cache-Control'], 'private, no-store');
      assert.equal(response.body?.success, true);
      return response.body.data;
    };
    const assertSafe = (data, contactsAllowed = false) => {
      const serialized = JSON.stringify(data);
      for (const value of ['private-client-fixture', 'private-secret-fixture', 'private-partner-fixture', 'private-credentials-fixture', 'private-settings-fixture', 'LiveSyncClientSecret', 'Credentials', 'Settings']) assert.ok(!serialized.includes(value), value);
      if (!contactsAllowed) {
        assert.ok(!serialized.includes('seller-contact@'));
        assert.ok(!serialized.includes('manager-contact-'));
      }
    };
    const assertRows = (actual, expected) => {
      assert.deepEqual(actual.map(seller => seller._id), expected.map(seller => seller.Id));
      for (let index = 0; index < actual.length; index++) {
        assert.equal(actual[index].totalAsins, expected[index].totalAsins);
        assert.equal(actual[index].activeAsins, expected[index].activeAsins);
      }
    };

    await t.test('migration 111 is idempotent and reuses equivalent existing indexes without changing rows', async () => {
      const migration = require('../migrations/111_seller_read_indexes');
      const indexNames = async () => (await pool.request().query(`
        SELECT OBJECT_NAME(object_id) AS tableName,name FROM sys.indexes
        WHERE object_id IN (OBJECT_ID('dbo.Sellers'),OBJECT_ID('dbo.UserSellers'),OBJECT_ID('dbo.Asins'))
          AND name IS NOT NULL ORDER BY tableName,name;
      `)).recordset;
      await migration.up(pool);
      const afterFirst = await indexNames();
      await migration.up(pool);
      assert.deepEqual(await indexNames(), afterFirst);
      for (const name of ['IX_Sellers_Read_Name_Id', 'IX_UserSellers_Read_Seller_User', 'IX_Asins_Read_Seller_Status']) {
        assert.ok(afterFirst.some(index => index.name === name), name);
      }
      await pool.request().query(`
        DROP INDEX IX_Sellers_Read_Name_Id ON dbo.Sellers;
        DROP INDEX IX_UserSellers_Read_Seller_User ON dbo.UserSellers;
        DROP INDEX IX_Asins_Read_Seller_Status ON dbo.Asins;
        CREATE INDEX Fixture_Seller_Read ON dbo.Sellers(Name,Id,Marketplace) INCLUDE(IsActive,LastScrapedAt,CreatedAt,SellerId);
        CREATE INDEX Fixture_Seller_Assignments ON dbo.UserSellers(SellerId,UserId);
        CREATE INDEX Fixture_Asin_Covering ON dbo.Asins(SellerId,Status,LastScrapedAt) INCLUDE(AsinCode,Title);
      `);
      const equivalents = await indexNames();
      await migration.up(pool);
      await migration.up(pool);
      assert.deepEqual(await indexNames(), equivalents, 'equivalent indexes must be reused rather than duplicated');
      assertStats(checked(await invoke('getSellerStats')), fixture.sellers);
      assert.equal(Number((await pool.request().query('SELECT COUNT_BIG(*) AS total FROM dbo.UserSellers')).recordset[0].total), fixture.mappings.length);
    });

    await t.test('full-population aggregates reconcile past 500 and 1000 sellers with one canonical marketplace per group', async () => {
      const data = checked(await invoke('getSellerStats'));
      assertStats(data, fixture.sellers);
      assertSafe(data);
      assert.equal(data.totalStores, 1207);
      assert.equal(data.marketplaces, 3);
      const tinyPage = checked(await invoke('getSellerStats', unrestricted, { page: '10000', limit: '1', sortBy: 'totalAsins', sortOrder: 'desc' }));
      assert.deepEqual(tinyPage, data, 'aggregate response must not depend on list page or sort');
    });

    await t.test('database clock boundaries classify future and never-synced sellers separately', async () => {
      const data = checked(await invoke('getSellerStats'));
      assertStats(data, fixture.sellers);
      assert.ok(data.freshness.futureDated > 0);
      assert.ok(data.freshness.neverSynced > 0);
      assert.equal(data.activeToday, data.freshness.within24Hours);
    });

    await t.test('name sorting is stable over every server page, including duplicated names', async () => {
      const expected = [...fixture.sellers].sort(compare('name'));
      const combined = [];
      for (let page = 1; page <= 5; page++) {
        const data = checked(await invoke('getSellers', unrestricted, { limit: '250', page: String(page) }));
        assert.equal(data.pagination.total, fixture.sellers.length);
        assert.equal(data.pagination.page, page);
        assert.equal(data.pagination.totalPages, 5);
        assertRows(data.sellers, expected.slice((page - 1) * 250, page * 250));
        assertSafe(data, true);
        combined.push(...data.sellers.map(seller => seller._id));
      }
      assert.equal(new Set(combined).size, fixture.sellers.length);
      assert.deepEqual(combined, expected.map(seller => seller.Id));
    });

    await t.test('computed inventory and timestamp sorting occurs before paging, with stable ties and nulls last', async () => {
      for (const sortBy of ['name', 'marketplace', 'status', 'totalAsins', 'activeAsins', 'lastScraped', 'lastSyncAt', 'createdAt']) {
        for (const sortOrder of ['asc', 'desc']) {
          const expected = [...fixture.sellers].sort(compare(sortBy, sortOrder));
          const first = checked(await invoke('getSellers', unrestricted, { limit: '31', page: '1', sortBy, sortOrder }));
          const second = checked(await invoke('getSellers', unrestricted, { limit: '31', page: '2', sortBy, sortOrder }));
          assertRows(first.sellers, expected.slice(0, 31));
          assertRows(second.sellers, expected.slice(31, 62));
          assert.equal(first.pagination.total, expected.length);
        }
      }
      for (const sortBy of ['lastScraped', 'lastSyncAt', 'createdAt']) {
        for (const sortOrder of ['asc', 'desc']) {
          const expected = [...fixture.sellers].sort(compare(sortBy, sortOrder));
          const last = checked(await invoke('getSellers', unrestricted, { limit: '200', page: '7', sortBy, sortOrder }));
          assertRows(last.sellers, expected.slice(1200));
          assert.ok(last.sellers.every(seller => (sortBy === 'lastSyncAt' ? seller.lastSyncAt ?? seller.lastScraped : seller[sortBy]) === null));
        }
      }
    });

    await t.test('list and aggregate filters agree, manager joins cannot multiply counts, and search escapes SQL wildcard text', async () => {
      const scenarios = [
        [{ marketplace: 'Amazon' }, seller => canonical(seller.Marketplace) === 'amazon.in'],
        [{ status: 'Paused' }, seller => !seller.IsActive],
        [{ status: 'Inactive' }, seller => !seller.IsActive],
        [{ manager: 'manager-a' }, seller => seller.managers.includes('manager-a')],
        [{ manager: 'manager-b' }, seller => seller.managers.includes('manager-b')],
        [{ search: 'Store 03' }, seller => seller.Name.includes('Store 03')],
        [{ search: 'merchant-1207' }, seller => seller.SellerId === 'merchant-1207'],
        [{ search: '%_[x]' }, seller => seller.Name.includes('%_[x]')],
        [{ marketplace: 'amazon_in', manager: 'manager-a', status: 'Active', search: 'Store 03' }, seller => canonical(seller.Marketplace) === 'amazon.in' && seller.managers.includes('manager-a') && seller.IsActive && seller.Name.includes('Store 03')],
      ];
      for (const [query, matches] of scenarios) {
        const expected = fixture.sellers.filter(matches).sort(compare('name'));
        const list = checked(await invoke('getSellers', unrestricted, { ...query, limit: '1000' }));
        const stats = checked(await invoke('getSellerStats', unrestricted, query));
        assert.equal(list.pagination.total, expected.length, JSON.stringify(query));
        assertRows(list.sellers, expected);
        assertStats(stats, expected);
      }
    });

    await t.test('assigned, empty, legacy and marketplace-restricted scopes remain isolated and contact-safe', async () => {
      const scenarios = [
        [assigned, seller => assignedIds.includes(seller.Id) && canonical(seller.Marketplace) === 'amazon.in'],
        [{ ...assigned, assignedSellers: [] }, () => false],
        [{ ...assigned, permissions: ['seller_view'] }, seller => assignedIds.includes(seller.Id)],
        [{ Id: 'market-admin', role: { name: 'admin' }, permissions: ['seller_view', 'marketplace_amazon'] }, seller => canonical(seller.Marketplace) === 'amazon.in'],
      ];
      for (const [user, matches] of scenarios) {
        const expected = fixture.sellers.filter(matches).sort(compare('name'));
        const list = checked(await invoke('getSellers', user, { limit: '1000' }));
        const stats = checked(await invoke('getSellerStats', user));
        assertRows(list.sellers, expected);
        assert.equal(list.pagination.total, expected.length);
        assertStats(stats, expected);
        assertSafe(list); assertSafe(stats);
        assert.ok(list.sellers.every(seller => !Object.hasOwn(seller, 'email') && seller.managers.every(manager => !Object.hasOwn(manager, 'email'))));
      }
      for (const method of ['getSellers', 'getSellerStats']) {
        assert.equal((await invoke(method, assigned, { marketplace: 'ajio' })).statusCode, 403);
      }
    });

    await t.test('page limits are bounded, out-of-range pages are clamped, and no matches remain valid zeroes', async () => {
      const expected = [...fixture.sellers].sort(compare('name'));
      const capped = checked(await invoke('getSellers', unrestricted, { limit: '5000' }));
      assert.equal(capped.pagination.limit, 1000);
      assertRows(capped.sellers, expected.slice(0, 1000));
      const last = checked(await invoke('getSellers', unrestricted, { page: '1000000', limit: '200' }));
      assert.equal(last.pagination.page, 7);
      assert.equal(last.pagination.totalPages, 7);
      assertRows(last.sellers, expected.slice(1200));
      const empty = checked(await invoke('getSellers', unrestricted, { page: '1000000', search: 'not-a-seller' }));
      assert.equal(empty.pagination.page, 1);
      assert.equal(empty.pagination.total, 0);
      assert.equal(empty.pagination.totalPages, 0);
      assert.deepEqual(empty.sellers, []);
      assertStats(checked(await invoke('getSellerStats', unrestricted, { search: 'not-a-seller' })), []);
    });

    await t.test('malformed sorts are rejected and subsequent valid reads still work', async () => {
      for (const query of [{ sortBy: 'name; SELECT 1' }, { sortBy: 'constructor' }, { sortOrder: 'DESC; DROP TABLE dbo.Sellers' }, { sortBy: ['name'] }]) {
        const response = await invoke('getSellers', unrestricted, query);
        assert.equal(response.statusCode, 400, JSON.stringify(response.body));
        assert.equal(response.headers['Cache-Control'], 'private, no-store');
      }
      assertStats(checked(await invoke('getSellerStats')), fixture.sellers);
    });

    await t.test('blank legacy marketplaces remain visible in an unknown group without inflating known marketplace count', async () => {
      const original = fixture.sellers.at(-1);
      await pool.request().input('id', sql.VarChar, original.Id).query("UPDATE dbo.Sellers SET Marketplace='   ' WHERE Id=@id");
      try {
        const expected = fixture.sellers.map(seller => seller.Id === original.Id ? { ...seller, Marketplace: '   ' } : seller);
        const stats = checked(await invoke('getSellerStats'));
        assertStats(stats, expected);
        assert.equal(stats.marketplaceBreakdown.find(group => group.marketplace === 'unknown').stores, 1);
        const scoped = checked(await invoke('getSellerStats', { ...unrestricted, permissions: ['seller_view', 'marketplace_amazon'] }));
        assertStats(scoped, expected.filter(seller => canonical(seller.Marketplace) === 'amazon.in'));
      } finally {
        await pool.request().input('id', sql.VarChar, original.Id).input('marketplace', sql.NVarChar, original.Marketplace).query('UPDATE dbo.Sellers SET Marketplace=@marketplace WHERE Id=@id');
      }
    });

    await t.test('reads do not reuse counts or contacts after seller data and access scope change', async () => {
      const first = fixture.sellers[0];
      checked(await invoke('getSellers', unrestricted));
      assertStats(checked(await invoke('getSellerStats')), fixture.sellers);
      await pool.request().input('id', sql.VarChar, first.Id).query('UPDATE dbo.Sellers SET IsActive=NULL WHERE Id=@id');
      try {
        const expected = fixture.sellers.map(seller => seller.Id === first.Id ? { ...seller, IsActive: null } : seller);
        assertStats(checked(await invoke('getSellerStats')), expected);
        const paused = checked(await invoke('getSellers', unrestricted, { status: 'Paused', limit: '1000' }));
        assertRows(paused.sellers, expected.filter(seller => !seller.IsActive).sort(compare('name')));
        const revoked = { ...assigned, assignedSellers: [] };
        const empty = checked(await invoke('getSellers', revoked));
        assert.deepEqual(empty.sellers, []);
        assertStats(checked(await invoke('getSellerStats', revoked)), []);
      } finally {
        await pool.request().input('id', sql.VarChar, first.Id).input('active', sql.Bit, first.IsActive).query('UPDATE dbo.Sellers SET IsActive=@active WHERE Id=@id');
      }
    });

    await t.test('database failures are errors rather than successful zero populations', async () => {
      failPool = true;
      try {
        for (const method of ['getSellers', 'getSellerStats']) {
          const response = await invoke(method);
          assert.equal(response.statusCode, 500);
          assert.equal(response.body.success, false);
          assert.ok(!Object.hasOwn(response.body, 'data'));
          assert.equal(response.headers['Cache-Control'], 'private, no-store');
        }
      } finally { failPool = false; }
      assertStats(checked(await invoke('getSellerStats')), fixture.sellers);
    });

    await t.test('100000 additional ASINs reconcile across ordinary pages, inventory sorting and full aggregates', async () => {
      const rowsToAdd = 100000;
      const expected = fixture.sellers.map(seller => ({ ...seller }));
      for (let index = 1; index <= rowsToAdd; index++) {
        const seller = expected[(index - 1) % expected.length];
        seller.totalAsins++;
        if (index % 5 !== 0) seller.activeAsins++;
      }
      await pool.request().query(`
        WITH Numbers AS (
          SELECT TOP (100000) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n
          FROM sys.all_objects A CROSS JOIN sys.all_objects B
        )
        INSERT dbo.Asins(Id,SellerId,Status,AsinCode,CreatedAt)
        SELECT 'load-' + CONVERT(varchar(20),n),
          'seller-' + RIGHT('0000' + CONVERT(varchar(10),(n-1)%1207+1),4),
          CASE WHEN n%5=0 THEN 'Inactive' ELSE 'Active' END,
          'LOAD' + CONVERT(varchar(20),n),'2026-11-01'
        FROM Numbers;
      `);
      try {
        const readService = require('../services/sellerReadService');
        const observations = [];
        const measured = async (method, query) => {
          const messages = [];
          const start = performance.now();
          const data = await readService[method]({
            pool, sql, user: unrestricted, filters: readService.parseReadQuery(query),
            session: { query: async (request, text) => {
              request.on('info', event => messages.push(event.message));
              return request.query('SET STATISTICS IO ON;\n' + text + '\nSET STATISTICS IO OFF;');
            } },
          });
          const asinLogicalReads = messages.reduce((sum, message) => {
            const match = message.match(/Table 'Asins'[^\n]*?logical reads (\d+)/i);
            return sum + (match ? Number(match[1]) : 0);
          }, 0);
          assert.ok(messages.some(message => /Table 'Asins'/i.test(message)), 'collect actual SQL logical reads');
          observations.push({ operation: method, sortBy: query.sortBy || 'name', durationMs: Math.round(performance.now() - start), asinLogicalReads });
          return data;
        };
        const firstPage = await measured('getSellers', { limit: '25' });
        assertRows(firstPage.sellers, [...expected].sort(compare('name')).slice(0, 25));
        assert.equal(firstPage.pagination.total, expected.length);
        const stats = await measured('getStats', {});
        assertStats(stats, expected);
        const inventoryPage = await measured('getSellers', { limit: '25', sortBy: 'totalAsins', sortOrder: 'desc' });
        assertRows(inventoryPage.sellers, [...expected].sort(compare('totalAsins', 'desc')).slice(0, 25));
        t.diagnostic(JSON.stringify({ workload: 'disposable seller read smoke', sellers: expected.length, authorizedAsins: stats.totalAsins, observations }));
      } finally {
        await pool.request().query("DELETE FROM dbo.Asins WHERE Id LIKE 'load-%'");
      }
    });
  } finally {
    if (previousDb) require.cache[dbPath] = previousDb; else delete require.cache[dbPath];
    for (const [id, previous] of savedModules) { if (previous) require.cache[id] = previous; else delete require.cache[id]; }
    if (pool) await pool.close();
    if (created) await admin.request().query('ALTER DATABASE [' + database + '] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [' + database + ']');
    await admin.close();
  }
});
