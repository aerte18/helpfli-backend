require('dotenv').config({ quiet: true });
const { readiness } = require('../discovery/readiness');

const stage = process.argv.find(s => s.startsWith('--stage='))?.slice(8) || 'internal';
if (!['internal', 'external', 'mail', 'brave', 'partner', 'ai'].includes(stage)) {
  console.error('Use --stage=internal|external|mail|brave|partner|ai'); process.exitCode = 2;
} else {
  const result = readiness();
  const required = result.checks.filter(c => c.requiredFor.includes(stage));
  const missing = required.filter(c => !c.ok);
  // Configuration-only: no DB connection, paid search, secret output or emails.
  console.log(JSON.stringify({ stage, ready: missing.length === 0, checks: required, note: result.note }, null, 2));
  if (missing.length) process.exitCode = 1;
}
