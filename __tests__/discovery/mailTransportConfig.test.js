const { mailbox, smtpOptions, senderReadiness } = require('../../utils/mailTransportConfig');
const smtp = { SMTP_HOST: 'smtp.mail.test', SMTP_USER: 'sender@mail.test', SMTP_PASS: 'non-placeholder-secret', DISCOVERY_MAIL_FROM: 'Helpfli <sender@mail.test>' };
const outlook = { SMTP_HOST: 'smtp-mail.outlook.com', SMTP_USER: 'sender@outlook.com', SMTP_AUTH_TYPE: 'oauth2', SMTP_ACCESS_TOKEN: 'opaque-access-token', DISCOVERY_MAIL_FROM: 'sender@outlook.com' };
test.each(['a@mail.test,b@mail.test', 'a@mail.test\r\nBcc: other@mail.test', 'Name <a@mail.test', 'bad', ''])('rejects invalid or multiple senders: %s', value => {
  expect(mailbox(value)).toBeNull();
});
test('accepts a single display-name mailbox', () => {
  expect(mailbox('Helpfli <Sender@mail.test>')).toBe('sender@mail.test');
});
test('legacy SMTP password configuration is preserved', () => {
  expect(smtpOptions(smtp)).toMatchObject({ port: 587, secure: false, auth: { user: smtp.SMTP_USER, pass: smtp.SMTP_PASS } });
});
test('OAuth2 uses provider-agnostic token with required TLS and no password or Google refresh settings', () => {
  const config = smtpOptions(outlook);
  expect(config.requireTLS).toBe(true);
  expect(config.auth).toEqual({ type: 'OAuth2', user: outlook.SMTP_USER, accessToken: outlook.SMTP_ACCESS_TOKEN });
  expect(config.auth).not.toHaveProperty('refreshToken');
  expect(senderReadiness(outlook).ok).toBe(true);
});
test('strict identity refuses different account or placeholder credentials before network access', () => {
  expect(senderReadiness({ ...smtp, SMTP_USER: 'other@mail.test' }).reason).toBe('smtp_sender_identity_mismatch');
  expect(senderReadiness({ ...smtp, SMTP_PASS: 'your_app_password' }).ok).toBe(false);
  expect(senderReadiness(smtp).ok).toBe(true);
});
test.each([
  { SMTP_AUTH_TYPE: 'login' }, { SMTP_HOST: 'smtp.gmail.com' },
  { SMTP_PORT: '465', SMTP_SECURE: 'true' }, { SMTP_ACCESS_TOKEN: '' },
])('Outlook fails closed with wrong auth, endpoint, port or missing token: %j', override => {
  expect(senderReadiness({ ...outlook, ...override }).ok).toBe(false);
});
test('consumer Outlook sender cannot be passed through an unrelated Resend domain', () => {
  expect(senderReadiness({ ...outlook, RESEND_API_KEY: 'key' }).reason).toBe('resend_requires_owned_sender_domain');
});
test('configuration check exposes no credentials or addresses', () => {
  expect(JSON.stringify(senderReadiness(outlook))).not.toMatch(/sender@|opaque-access-token/);
});
test.each([{ SMTP_AUTH_TYPE: 'unknown' }, { SMTP_PORT: 'NaN' }, { SMTP_PORT: '0' }])('invalid SMTP config is rejected: %j', override => {
  expect(() => smtpOptions({ ...smtp, ...override })).toThrow();
});
