// Default: configuration-only dry-run. --send permits precisely one message.
require('dotenv').config({ quiet: true });
const { deliveryProbe } = require('../discovery/deliveryProbe');
async function main() {
  if (process.argv.slice(2).some(arg => arg !== '--send')) throw new Error('invalid_arguments');
  const result = await deliveryProbe({ send: process.argv.includes('--send') });
  console.log(JSON.stringify(result));
  if (['blocked', 'unconfirmed'].includes(result.state)) process.exitCode = 1;
}
main().catch(() => { console.error('Mail probe failed; check backend configuration without sharing credentials.'); process.exitCode = 1; });
