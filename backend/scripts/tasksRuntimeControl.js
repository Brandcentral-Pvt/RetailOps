#!/usr/bin/env node
'use strict';

// Explicit deployment-operator tool. It is not mounted as an application API.
// Example: node scripts/tasksRuntimeControl.js set DRAINING --expected-epoch 0
//   --actor operator-id --reason 'Pause admissions for controlled cutover'
const controls = require('../services/taskRuntimeControl');

function parseArgs(args) {
  if (args.length === 1 && args[0] === 'status') return { command: 'status' };
  if (args[0] !== 'set' || !controls.MODES.includes(args[1])) throw new Error('Use status or set OPEN|DRAINING|RETIRED.');
  const options = {};
  for (let i = 2; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!['--expected-epoch', '--actor', '--reason'].includes(key) || value === undefined || options[key] !== undefined) {
      throw new Error('Specify each of --expected-epoch, --actor and --reason exactly once.');
    }
    options[key] = value;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(options['--expected-epoch'] || '') || !options['--actor'] || !options['--reason']) {
    throw new Error('Explicit --expected-epoch, --actor and --reason are required.');
  }
  return { command: 'set', mode: args[1], expectedEpoch: Number(options['--expected-epoch']),
    actor: options['--actor'], reason: options['--reason'] };
}

async function main(args) {
  const request = parseArgs(args);
  const database = require('../database/db');
  let pool;
  const operator = controls.makeControl({ sql: database.sql, getPool: async () => {
    pool = await database.getPool();
    return pool;
  } });
  try {
    const result = request.command === 'status'
      ? await operator.currentState({ force: true })
      : await operator.transition(request);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    if (pool) await pool.close();
  }
}

if (require.main === module) main(process.argv.slice(2))
  .catch(err => {
    const normalized = controls.normalizeError(err);
    process.stderr.write(`${normalized.code || 'TASKS_CONTROL_INPUT'}: ${normalized.message}\n`);
    process.exitCode = 1;
  });

module.exports = { parseArgs, main };
