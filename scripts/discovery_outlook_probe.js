// Run manually in the owner's terminal. Nothing is written to disk.
require('dotenv').config({ quiet: true });
const { outlookProbe } = require('../discovery/outlookProbe');
async function main() {
  if (process.argv.slice(2).some(arg => arg !== '--send')) throw new Error('invalid_arguments');
  const result = await outlookProbe({
    send: process.argv.includes('--send'),
    onCode({ verificationUrl, userCode, sender }) {
      console.log(`Otwórz ${verificationUrl} i wpisz kod: ${userCode}`);
      console.log(`Zaloguj się jako ${sender}. Sprawdź nazwę własnej aplikacji i zgodę na wysyłanie poczty.`);
      console.log('Token pozostanie tylko w pamięci. To pojedynczy test, nie konfiguracja kampanii. Ctrl+C anuluje.');
    },
  });
  console.log(JSON.stringify(result));
  if (['blocked', 'unconfirmed'].includes(result.state)) process.exitCode = 1;
}
main().catch(() => { console.error('Test Outlook nie powiódł się. Sprawdź konfigurację aplikacji; nie udostępniaj tokenów ani haseł.'); process.exitCode = 1; });
