const { readiness } = require('../../discovery/readiness');
const savedEnv = { ...process.env };
beforeEach(() => {
  process.env = { ...savedEnv, DISCOVERY_ENABLED: '0', DISCOVERY_TOKEN_SECRET: '', DISCOVERY_MAIL_MODE: 'off', DISCOVERY_PLACES_API_KEY: '', DISCOVERY_EXTERNAL_ENABLED: '0' };
});
afterAll(() => { process.env = savedEnv; });
test('reports disabled configuration instead of claiming production readiness', () => {
  const status = readiness();
  expect(status.enabled).toBe(false); expect(status.mailEnabled).toBe(false); expect(status.liveMailAvailable).toBe(false);
});
test('a configured host alone is not a ready transport for the requested sender', () => {
  Object.assign(process.env, { RESEND_API_KEY: '', DISCOVERY_MAIL_FROM: 'sender@outlook.com', SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'other@gmail.com' });
  expect(readiness().checks.find(c => c.id === 'transport').ok).toBe(false);
});
test('never returns secrets or recipient addresses, even to administrators', () => {
  Object.assign(process.env, { DISCOVERY_TOKEN_SECRET: 'private-token-secret'.repeat(4), DISCOVERY_PLACES_API_KEY: 'private-places-key', DISCOVERY_RESEND_WEBHOOK_SECRET: 'whsec_private', RESEND_API_KEY: 're_private', DISCOVERY_MAIL_ALLOWLIST: 'private@example.test' });
  const json = JSON.stringify(readiness());
  for (const value of ['private-token-secret', 'private-places-key', 'whsec_private', 're_private', 'private@example.test']) expect(json).not.toContain(value);
  expect(readiness().checks.find(c => c.id === 'webhook').ok).toBe(true);
});
