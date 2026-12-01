const { sendMail } = require('../utils/email');
const { mailbox, sender, senderReadiness } = require('../utils/mailTransportConfig');

// One manually requested transport test, not a campaign or subscription worker.
// No database access, consent changes, account creation or tracking pixel.
async function deliveryProbe({ send = false, env = process.env, deliver = sendMail } = {}) {
  if (env.DISCOVERY_MAIL_MODE !== 'test') return { state: 'blocked', reason: 'test_mode_required' };
  const recipients = (env.DISCOVERY_MAIL_ALLOWLIST || '').split(',').map(s => s.trim()).filter(Boolean);
  if (recipients.length !== 1 || mailbox(recipients[0]) !== recipients[0].toLowerCase()) {
    return { state: 'blocked', reason: 'exactly_one_test_mailbox_required' };
  }
  const check = senderReadiness(env);
  if (!check.ok) return { state: 'blocked', reason: check.reason };
  if (!send) return { state: 'dry_run', provider: check.provider, sent: false };
  const result = await deliver({
    from: sender(env), to: recipients[0], requireSenderIdentity: true,
    subject: '[TEST Helpfli] Sprawdzenie doręczenia wiadomości',
    html: '<p>To jednorazowa wiadomość testowa Helpfli, wysłana na wskazaną skrzynkę kontrolną.</p><p>Nie zapisuje do newslettera ani nie zakłada konta. Sprawdź folder Odebrane oraz Spam i potwierdź wynik testu.</p>',
  }, { logDelivery: async () => {}, env }); // Standalone probe must never connect to the application DB.
  // Never print provider error text: it can contain addresses or credentials.
  return { state: result?.ok ? 'accepted_by_transport' : 'unconfirmed', delivered: false };
}
module.exports = { deliveryProbe };
