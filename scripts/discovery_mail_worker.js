// Explicit, bounded PoC runner. No cron and no real sending by default.
require('dotenv').config();
const mongoose = require('mongoose');
const { processNext } = require('../discovery/subscriptions');
async function main() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
  await mongoose.connect(process.env.MONGO_URI);
  const dryRun = !process.argv.includes('--send');
  const max = dryRun ? 1 : 10;
  for (let i = 0; i < max; i++) {
    const result = await processNext({ dryRun });
    console.log(JSON.stringify(result)); // No recipient, message body or token.
    if (['idle', 'disabled', 'dry_run'].includes(result.state)) break;
  }
}
main().catch(() => { console.error('Discovery worker failed; inspect configuration and job states.'); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
