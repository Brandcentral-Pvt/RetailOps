const path = require('path');
const sql = require('mssql');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const BATCH_SIZE = 10000;
const MAX_BATCHES = 200;

const TARGETS = [
  { table: 'dbo.ScrapeJobDetails', column: 'CreatedAt', type: 'datetime2', days: 30 },
  { table: 'dbo.ScrapeJobHistory', column: 'StartedAt', type: 'datetime2', days: 30 },
  { table: 'dbo.ScraperJobs', column: 'StartTime', type: 'datetime2', days: 30 },
  { table: 'dbo.ScraperSellerDetails', column: 'StartTime', type: 'datetime2', days: 30 },
  { table: 'dbo.ScraperRuns', column: 'StartTime', type: 'datetime2', days: 30 },
  { table: 'dbo.LiveSyncSellerDetails', column: 'StartTime', type: 'datetime2', days: 30 },
  { table: 'dbo.LiveSyncRuns', column: 'StartTime', type: 'datetime2', days: 30 },
  { table: 'dbo.SellerLiveSyncItems', column: 'UpdatedAt', type: 'datetime2', days: 30 },
  { table: 'dbo.SystemLogs', column: 'CreatedAt', type: 'datetime2', days: 30 },
  { table: 'dbo.Notifications', column: 'CreatedAt', type: 'datetime2', days: 30, extra: 'AND IsRead = 1' },
  { table: 'dbo.OosDecisions', column: 'CreatedAt', type: 'datetime2', days: 30 },
  { table: 'dbo.OosRuns', column: 'CreatedAt', type: 'datetime2', days: 30 },
  { table: 'dbo.AsinHistory', column: 'Date', type: 'date', days: 90 },
  { table: 'dbo.GmsDailyPerformance', column: 'Date', type: 'date', days: 90 },
  { table: 'dbo.AdsProductDailyFacts', column: 'Date', type: 'date', days: 90 },
  { table: 'dbo.GmsImportJobs', column: 'CreatedAt', type: 'datetime2', days: 90 }
];

const config = {
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  server: process.env.DB_SERVER,
  database: process.env.DB_NAME,
  port: parseInt(process.env.DB_PORT, 10),
  options: {
    encrypt: process.env.DB_ENCRYPT === 'true',
    trustServerCertificate: process.env.DB_TRUST_SERVER_CERT === 'true',
    enableArithAbort: true
  },
  connectionTimeout: 15000,
  requestTimeout: 0
};

async function main() {
  const pool = await sql.connect(config);
  try {
    const now = Date.now();
    for (const target of TARGETS) {
      const cutoff = new Date(now - target.days * 24 * 60 * 60 * 1000);
      let total = 0;
      let batches = 0;
      const deleteSql = `DELETE TOP (${BATCH_SIZE}) FROM ${target.table} WHERE ${target.column} < @cutoff ${target.extra || ''}`;
      const sqlType = target.type === 'date' ? sql.Date : sql.DateTime2;
      while (batches < MAX_BATCHES) {
        const req = pool.request();
        req.input('cutoff', sqlType, cutoff);
        const result = await req.query(deleteSql);
        const removed = result.rowsAffected[0];
        if (!removed) break;
        total += removed;
        batches += 1;
        await pool.request().query('CHECKPOINT');
      }
      if (total || batches >= MAX_BATCHES) {
        console.log(new Date().toISOString(), `DONE ${target.table}: ${total} rows in ${batches} batches`);
      }
    }
  } finally {
    await pool.close();
  }
}

main().catch((err) => {
  console.error(new Date().toISOString(), 'retention FAILED:', err.message);
  process.exit(1);
});
