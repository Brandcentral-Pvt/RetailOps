'use strict';

const path = require('node:path');
const net = require('node:net');
const sql = require('mssql');
const { checkReadiness } = require('../services/rulesV2/readiness');

async function main(args) {
  if (args.length) throw Object.assign(new Error('Usage'), { code: 'READINESS_USAGE' });
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  const env = process.env;
  const port = Number(env.DB_PORT || 1433);
  if (!env.DB_SERVER || !env.DB_NAME || !env.DB_USER || !env.DB_PASSWORD ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    throw Object.assign(new Error('Configuration'), { code: 'READINESS_CONFIG' });
  }
  // The application's getPool() initializes dbo.GetEnvDate. This CLI only reads the primary.
  const pool = new sql.ConnectionPool({ server: env.DB_SERVER, database: env.DB_NAME, port,
    user: env.DB_USER, password: env.DB_PASSWORD,
    options: { encrypt: env.DB_ENCRYPT === undefined ? !net.isIP(env.DB_SERVER) : env.DB_ENCRYPT === 'true',
      trustServerCertificate: env.DB_TRUST_SERVER_CERT === 'true', appName: 'RetailOps Rulesets readiness' },
    connectionTimeout: 10000, requestTimeout: 15000, cancelTimeout: 5000, pool: { min: 0, max: 1 } });
  try {
    await pool.connect();
    const report = await checkReadiness(pool, sql);
    console.log(JSON.stringify(report, null, 2));
    return report.ready ? 0 : 2;
  } finally {
    await pool.close();
  }
}

function inspectionError(err) {
  if (err.code === 'READINESS_USAGE') return 'Run node scripts/checkRulesetsReadiness.js without arguments.';
  if (err.code === 'READINESS_CONFIG') return 'Check the backend DB_SERVER, DB_NAME, DB_USER, DB_PASSWORD and DB_PORT settings.';
  if (err.code === 'READINESS_METADATA_PERMISSION') return 'Run with VIEW DEFINITION on the database or dbo schema to inspect optional and required objects.';
  if ([err.number, err.originalError?.info?.number].includes(229)) return 'Check SELECT access to the Rulesets tables and migration receipts.';
  if (err.code === 'ETIMEOUT' || [1205,1222].includes(err.number)) return 'The read timed out or conflicted with database work. Retry when load subsides.';
  return 'Verify the primary database connection, credentials, schema and read permissions.';
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(err => {
    console.error(JSON.stringify({ ready: null, error: inspectionError(err) }));
    process.exitCode = 1;
  });
}
