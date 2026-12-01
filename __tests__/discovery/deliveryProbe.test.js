jest.mock('../../utils/email', () => ({ sendMail: jest.fn() }));
const { deliveryProbe } = require('../../discovery/deliveryProbe');
const env = { DISCOVERY_MAIL_MODE: 'test', DISCOVERY_MAIL_ALLOWLIST: 'recipient@mail.test', DISCOVERY_MAIL_FROM: 'sender@outlook.com', SMTP_USER: 'sender@outlook.com', SMTP_HOST: 'smtp-mail.outlook.com', SMTP_AUTH_TYPE: 'oauth2', SMTP_ACCESS_TOKEN: 'opaque-access-token' };
test('dry-run never sends or logs to a database', async () => {
  const deliver = jest.fn();
  expect(await deliveryProbe({ env, deliver })).toEqual({ state: 'dry_run', provider: 'smtp', sent: false });
  expect(deliver).not.toHaveBeenCalled();
});
test.each([
  { DISCOVERY_MAIL_MODE: 'off' }, { DISCOVERY_MAIL_MODE: 'live' },
  { DISCOVERY_MAIL_ALLOWLIST: '' }, { DISCOVERY_MAIL_ALLOWLIST: 'a@mail.test,b@mail.test' },
  { DISCOVERY_MAIL_ALLOWLIST: 'Name <recipient@mail.test>' }, { SMTP_USER: 'wrong@mail.test' },
])('refuses unsafe configuration without sending: %j', async override => {
  const deliver = jest.fn();
  expect((await deliveryProbe({ env: { ...env, ...override }, send: true, deliver })).state).toBe('blocked');
  expect(deliver).not.toHaveBeenCalled();
});
test('explicit test sends once to exact inbox, with no tracking, signup or database log', async () => {
  const deliver = jest.fn().mockResolvedValue({ ok: true });
  expect(await deliveryProbe({ env, send: true, deliver })).toEqual({ state: 'accepted_by_transport', delivered: false });
  expect(deliver).toHaveBeenCalledTimes(1);
  const [message, dependencies] = deliver.mock.calls[0];
  expect(message).toMatchObject({ from: env.DISCOVERY_MAIL_FROM, to: env.DISCOVERY_MAIL_ALLOWLIST, requireSenderIdentity: true });
  expect(message.html).not.toMatch(/<img|https?:/);
  await expect(dependencies.logDelivery()).resolves.toBeUndefined();
});
test('provider rejection does not leak raw response or claim delivery', async () => {
  const result = await deliveryProbe({ env, send: true, deliver: async () => ({ ok: false, reason: 'sensitive_provider_response' }) });
  expect(result).toEqual({ state: 'unconfirmed', delivered: false });
  expect(JSON.stringify(result)).not.toContain('sensitive');
});
