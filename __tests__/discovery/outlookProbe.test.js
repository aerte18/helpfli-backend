jest.mock('../../utils/email', () => ({ sendMail: jest.fn() }));
const { outlookProbe } = require('../../discovery/outlookProbe');
const SCOPE = 'https://outlook.office.com/SMTP.Send';
const env = {
  DISCOVERY_MAIL_MODE: 'test', DISCOVERY_MAIL_FROM: 'Helpfli <sender@outlook.com>',
  DISCOVERY_MAIL_ALLOWLIST: 'recipient@mail.test', OUTLOOK_CLIENT_ID: '12345678-1234-1234-1234-123456789abc',
  SMTP_HOST: 'old.smtp.test', SMTP_USER: 'old@mail.test', RESEND_API_KEY: 'old-resend-key',
};
const device = { device_code: 'secret-device-code', user_code: 'ABCD-EFGH', expires_in: 900, interval: 5, verification_uri: 'https://microsoft.com/devicelogin' };
const token = { access_token: 'opaque-secret-token', token_type: 'Bearer', expires_in: 3600, scope: SCOPE };
function harness(responses = [{ ok: true, body: device }, { ok: true, body: token }]) {
  let time = 0;
  const fetchImpl = jest.fn(async () => {
    const response = responses.shift();
    if (!response) throw new Error('unexpected network request');
    return { ok: response.ok, json: async () => response.body };
  });
  return {
    send: true, env: { ...env }, fetchImpl, now: () => time,
    sleep: jest.fn(async ms => { time += ms; }), onCode: jest.fn(),
    probe: jest.fn().mockResolvedValue({ state: 'accepted_by_transport', delivered: false }),
  };
}
test('default dry-run does not contact Microsoft or send mail', async () => {
  const h = harness();
  expect(await outlookProbe({ ...h, send: false })).toEqual({ state: 'dry_run', sent: false, interactiveLoginRequired: true });
  expect(h.fetchImpl).not.toHaveBeenCalled(); expect(h.probe).not.toHaveBeenCalled(); expect(h.onCode).not.toHaveBeenCalled();
});
test.each([
  { DISCOVERY_MAIL_MODE: 'off' }, { DISCOVERY_MAIL_MODE: 'live' },
  { DISCOVERY_MAIL_ALLOWLIST: '' }, { DISCOVERY_MAIL_ALLOWLIST: 'a@mail.test,b@mail.test' },
  { DISCOVERY_MAIL_FROM: 'sender@gmail.com' }, { OUTLOOK_CLIENT_ID: '' },
  { OUTLOOK_CLIENT_ID: 'https://attacker.test' },
])('unsafe or incomplete setup blocks before authorization: %j', async override => {
  const h = harness();
  expect((await outlookProbe({ ...h, env: { ...env, ...override } })).state).toBe('blocked');
  expect(h.fetchImpl).not.toHaveBeenCalled(); expect(h.probe).not.toHaveBeenCalled();
});
test('uses fixed Microsoft consumer endpoints and only SMTP delegated scope; token never reaches output or process env', async () => {
  const originalEnv = { ...process.env };
  const h = harness();
  const result = await outlookProbe(h);
  expect(result).toEqual({ state: 'accepted_by_transport', delivered: false });
  const [url, options] = h.fetchImpl.mock.calls[0];
  expect(url).toBe('https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode');
  expect(Object.fromEntries(new URLSearchParams(options.body))).toEqual({ client_id: env.OUTLOOK_CLIENT_ID, scope: SCOPE });
  expect(options.redirect).toBe('error'); expect(options.signal).toBeDefined();
  const [tokenUrl, tokenOptions] = h.fetchImpl.mock.calls[1];
  expect(tokenUrl).toBe('https://login.microsoftonline.com/consumers/oauth2/v2.0/token');
  expect(Object.fromEntries(new URLSearchParams(tokenOptions.body))).toEqual({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: env.OUTLOOK_CLIENT_ID, device_code: device.device_code });
  expect(h.onCode).toHaveBeenCalledWith({ verificationUrl: 'https://microsoft.com/devicelogin', userCode: device.user_code, expiresIn: 900, sender: 'sender@outlook.com' });
  expect(h.probe).toHaveBeenCalledTimes(1);
  expect(h.probe.mock.calls[0][0]).toMatchObject({ send: true, env: { DISCOVERY_MAIL_FROM: env.DISCOVERY_MAIL_FROM, DISCOVERY_MAIL_ALLOWLIST: env.DISCOVERY_MAIL_ALLOWLIST, RESEND_API_KEY: '', SMTP_HOST: 'smtp-mail.outlook.com', SMTP_PORT: '587', SMTP_AUTH_TYPE: 'oauth2', SMTP_USER: 'sender@outlook.com', SMTP_ACCESS_TOKEN: token.access_token } });
  expect(process.env).toEqual(originalEnv);
  expect(h.env).toEqual(env);
  expect(JSON.stringify([result, h.onCode.mock.calls])).not.toMatch(/secret-device-code|opaque-secret-token|old-resend-key/);
});
test('pending authorization and slow_down respect polling intervals without duplicate sends', async () => {
  const h = harness([
    { ok: true, body: device }, { ok: false, body: { error: 'authorization_pending' } },
    { ok: false, body: { error: 'slow_down' } }, { ok: true, body: token },
  ]);
  await outlookProbe(h);
  expect(h.sleep.mock.calls).toEqual([[5000], [5000], [10000]]);
  expect(h.probe).toHaveBeenCalledTimes(1);
});
test.each(['authorization_declined', 'access_denied', 'expired_token', 'bad_verification_code', 'invalid_client'])('terminal authorization error stops without a send or raw provider response: %s', async error => {
  const h = harness([{ ok: true, body: device }, { ok: false, body: { error, error_description: 'sensitive-provider-diagnostic' } }]);
  const result = await outlookProbe(h);
  expect(result.state).toBe('blocked'); expect(h.probe).not.toHaveBeenCalled();
  expect(h.fetchImpl).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(result)).not.toContain('sensitive-provider-diagnostic');
});
test('expiration during wait stops polling and never sends', async () => {
  const h = harness([{ ok: true, body: { ...device, expires_in: 5 } }]);
  expect(await outlookProbe(h)).toEqual({ state: 'blocked', reason: 'outlook_authorization_expired' });
  expect(h.fetchImpl).toHaveBeenCalledTimes(1); expect(h.probe).not.toHaveBeenCalled();
});
test.each([
  { user_code: '\u001b[31mBAD' }, { device_code: '' }, { expires_in: NaN },
  { expires_in: 999999 }, { interval: 0 }, { interval: Infinity },
])('invalid device response does not print untrusted content: %j', async override => {
  const h = harness([{ ok: true, body: { ...device, ...override } }]);
  expect((await outlookProbe(h)).reason).toBe('outlook_device_response_invalid');
  expect(h.onCode).not.toHaveBeenCalled(); expect(h.probe).not.toHaveBeenCalled();
});
test('untrusted verification URI or server message is never printed as a login link', async () => {
  const h = harness([{ ok: true, body: { ...device, verification_uri: 'https://attacker.test', message: 'untrusted output' } }, { ok: true, body: token }]);
  await outlookProbe(h);
  expect(JSON.stringify(h.onCode.mock.calls)).not.toMatch(/attacker|untrusted/);
});
test.each([
  { token_type: 1 }, { access_token: '' }, { expires_in: 0 },
  { scope: 'https://graph.microsoft.com/Mail.Send' }, { scope: undefined },
])('invalid token or wrong service scope cannot trigger SMTP: %j', async override => {
  const h = harness([{ ok: true, body: device }, { ok: true, body: { ...token, ...override } }]);
  expect((await outlookProbe(h)).reason).toBe('outlook_token_response_invalid');
  expect(h.probe).not.toHaveBeenCalled();
});
test('network exception has sanitized output and no retry loop', async () => {
  const h = harness();
  h.fetchImpl.mockRejectedValue(new Error('secret network error'));
  expect(await outlookProbe(h)).toEqual({ state: 'blocked', reason: 'outlook_device_authorization_failed' });
  expect(h.probe).not.toHaveBeenCalled();
});
test('a recipient change during login cannot redirect the test email', async () => {
  const h = harness();
  h.onCode.mockImplementation(() => { h.env.DISCOVERY_MAIL_ALLOWLIST = 'other@mail.test'; });
  await outlookProbe(h);
  expect(h.probe.mock.calls[0][0].env.DISCOVERY_MAIL_ALLOWLIST).toBe(env.DISCOVERY_MAIL_ALLOWLIST);
});
