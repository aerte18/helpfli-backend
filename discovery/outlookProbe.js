const { mailbox, sender } = require('../utils/mailTransportConfig');
const { deliveryProbe } = require('./deliveryProbe');

const AUTHORITY = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const SMTP_SCOPE = 'https://outlook.office.com/SMTP.Send';
const LOGIN_URL = 'https://microsoft.com/devicelogin';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Interactive local test only: no offline_access, refresh token, token file,
// database, production flag changes or additional mail. Ctrl+C cancels the CLI.
async function outlookProbe({
  send = false, env = process.env, fetchImpl = global.fetch,
  sleep = delay, now = Date.now, onCode = () => {}, probe = deliveryProbe,
} = {}) {
  // Capture before the owner logs in; changing the environment cannot swap recipient.
  env = { ...env };
  const from = mailbox(sender(env));
  const recipients = (env.DISCOVERY_MAIL_ALLOWLIST || '').split(',').map(s => s.trim()).filter(Boolean);
  const block = reason => ({ state: 'blocked', reason });
  if (env.DISCOVERY_MAIL_MODE !== 'test') return block('test_mode_required');
  if (!from || !/@(outlook|hotmail|live|msn)\./i.test(from)) return block('personal_outlook_sender_required');
  if (recipients.length !== 1 || mailbox(recipients[0]) !== recipients[0].toLowerCase()) return block('exactly_one_test_mailbox_required');
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(env.OUTLOOK_CLIENT_ID || '')) return block('outlook_client_id_required');
  if (!send) return { state: 'dry_run', sent: false, interactiveLoginRequired: true };

  async function post(endpoint, data) {
    try {
      const response = await fetchImpl(`${AUTHORITY}/${endpoint}`, {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(data).toString(), redirect: 'error', signal: AbortSignal.timeout(10000),
      });
      const body = await response.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
      return { ok: response.ok, body };
    } catch (_) { return null; } // Never log raw Microsoft responses or tokens.
  }
  const startedAt = now();
  const device = await post('devicecode', { client_id: env.OUTLOOK_CLIENT_ID, scope: SMTP_SCOPE });
  if (!device?.ok) return block('outlook_device_authorization_failed');
  const { device_code: deviceCode, user_code: userCode, expires_in: expiresIn } = device.body;
  let interval = device.body.interval === undefined ? 5 : Number(device.body.interval);
  if (typeof deviceCode !== 'string' || !deviceCode || deviceCode.length > 4096
    || typeof userCode !== 'string' || !/^[A-Z0-9-]{5,20}$/.test(userCode)
    || !Number.isFinite(expiresIn) || expiresIn < 1 || expiresIn > 1800
    || !Number.isFinite(interval) || interval < 1 || interval > 60) return block('outlook_device_response_invalid');
  const deadline = startedAt + expiresIn * 1000;
  onCode({ verificationUrl: LOGIN_URL, userCode, expiresIn, sender: from });
  while (now() < deadline) {
    await sleep(interval * 1000);
    if (now() >= deadline) break;
    const token = await post('token', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: env.OUTLOOK_CLIENT_ID, device_code: deviceCode,
    });
    if (!token) return block('outlook_token_request_failed');
    if (!token.ok) {
      if (token.body.error === 'authorization_pending') continue;
      if (token.body.error === 'slow_down') { interval += 5; continue; }
      const reasons = {
        authorization_declined: 'outlook_authorization_declined', access_denied: 'outlook_authorization_declined',
        expired_token: 'outlook_authorization_expired', bad_verification_code: 'outlook_device_code_rejected',
      };
      return block(reasons[token.body.error] || 'outlook_authorization_failed');
    }
    // Access tokens for Microsoft services are opaque; never decode them as JWT.
    if (typeof token.body.token_type !== 'string' || token.body.token_type.toLowerCase() !== 'bearer'
      || typeof token.body.access_token !== 'string' || !token.body.access_token
      || !Number.isFinite(token.body.expires_in) || token.body.expires_in < 60
      || typeof token.body.scope !== 'string' || !token.body.scope.split(/\s+/).includes(SMTP_SCOPE)) {
      return block('outlook_token_response_invalid');
    }
    return probe({ send: true, env: {
      ...env, RESEND_API_KEY: '', SMTP_HOST: 'smtp-mail.outlook.com', SMTP_PORT: '587',
      SMTP_SECURE: 'false', SMTP_AUTH_TYPE: 'oauth2', SMTP_USER: from,
      SMTP_ACCESS_TOKEN: token.body.access_token,
    } });
  }
  return block('outlook_authorization_expired');
}
module.exports = { outlookProbe };
