const mockSend = jest.fn();
jest.mock('resend', () => ({ Resend: jest.fn().mockImplementation(() => ({ emails: { send: mockSend } })) }));
jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
jest.mock('../../models/NotificationLog', () => ({ create: jest.fn().mockResolvedValue({}) }));
const { sendMail } = require('../../utils/email');
const savedEnv = { ...process.env };
beforeEach(() => {
  jest.clearAllMocks(); process.env = { ...savedEnv, RESEND_API_KEY: 'test-key' };
  mockSend.mockResolvedValue({ data: { id: 'mail1' } });
});
afterAll(() => { process.env = savedEnv; });
test('legacy transactional email keeps the original untagged transport call', async () => {
  expect(await sendMail({ to: 'test@example.test', subject: 'Reset', html: '<p>Reset</p>' })).toEqual({ ok: true, id: 'mail1' });
  expect(mockSend.mock.calls[0]).toHaveLength(1); expect(mockSend.mock.calls[0][0]).not.toHaveProperty('tags');
});
test('discovery may provide correlation tag and idempotency key without affecting legacy callers', async () => {
  await sendMail({ to: 'test@example.test', subject: 'Discovery', html: '<p>test</p>', idempotencyKey: 'key1', tags: [{ name: 'discovery_job', value: 'job1' }] });
  expect(mockSend.mock.calls[0][0].tags).toEqual([{ name: 'discovery_job', value: 'job1' }]);
  expect(mockSend.mock.calls[0][1]).toEqual({ idempotencyKey: 'key1' });
});
test('explicit sender is passed to Resend, not silently replaced by the global sender', async () => {
  await sendMail({ to: 'test@example.test', from: 'Helpfli <sender@owned.test>', subject: 'Test', html: 'Test', requireSenderIdentity: true });
  expect(mockSend.mock.calls[0][0].from).toBe('Helpfli <sender@owned.test>');
});
test('strict sender rejects consumer-domain Resend before contacting provider', async () => {
  expect(await sendMail({ to: 'test@example.test', from: 'sender@outlook.com', subject: 'Test', requireSenderIdentity: true })).toMatchObject({ ok: false, reason: 'resend_requires_owned_sender_domain' });
  expect(mockSend).not.toHaveBeenCalled();
});
test('strict SMTP OAuth2 uses requested account and can run without a database log', async () => {
  delete process.env.RESEND_API_KEY;
  Object.assign(process.env, { SMTP_HOST: 'smtp-mail.outlook.com', SMTP_PORT: '587', SMTP_SECURE: 'false', SMTP_AUTH_TYPE: 'oauth2', SMTP_USER: 'sender@outlook.com', SMTP_ACCESS_TOKEN: 'opaque-token' });
  const smtpSend = jest.fn().mockResolvedValue({ messageId: 'smtp1' });
  require('nodemailer').createTransport.mockReturnValue({ sendMail: smtpSend });
  const logDelivery = jest.fn();
  expect(await sendMail({ to: 'recipient@mail.test', from: 'sender@outlook.com', subject: 'Test', html: 'Test', requireSenderIdentity: true }, { logDelivery })).toEqual({ ok: true, messageId: 'smtp1' });
  expect(require('nodemailer').createTransport.mock.calls[0][0]).toMatchObject({ requireTLS: true, auth: { type: 'OAuth2', user: 'sender@outlook.com', accessToken: 'opaque-token' } });
  expect(smtpSend.mock.calls[0][0].from).toBe('sender@outlook.com');
  expect(logDelivery).toHaveBeenCalledTimes(1);
  expect(require('../../models/NotificationLog').create).not.toHaveBeenCalled();
});
test('wrong authenticated SMTP user is blocked even if a transport was previously cached', async () => {
  delete process.env.RESEND_API_KEY;
  Object.assign(process.env, { SMTP_HOST: 'smtp.mail.test', SMTP_USER: 'other@mail.test', SMTP_PASS: 'non-placeholder-secret' });
  expect(await sendMail({ to: 'recipient@mail.test', from: 'sender@mail.test', subject: 'Test', requireSenderIdentity: true })).toMatchObject({ ok: false, reason: 'smtp_sender_identity_mismatch' });
  expect(require('nodemailer').createTransport).not.toHaveBeenCalled();
});
test('isolated interactive test uses its own token without changing the application transport environment', async () => {
  const original = { ...process.env }; // Global Resend is set by beforeEach.
  const smtpSend = jest.fn().mockResolvedValue({ messageId: 'isolated1' });
  require('nodemailer').createTransport.mockReturnValue({ sendMail: smtpSend });
  const env = { SMTP_HOST: 'smtp-mail.outlook.com', SMTP_USER: 'sender@outlook.com', SMTP_AUTH_TYPE: 'oauth2', SMTP_ACCESS_TOKEN: 'isolated-token' };
  expect(await sendMail({ to: 'recipient@mail.test', from: 'sender@outlook.com', requireSenderIdentity: true }, { env, logDelivery: async () => {} })).toEqual({ ok: true, messageId: 'isolated1' });
  expect(mockSend).not.toHaveBeenCalled();
  expect(require('nodemailer').createTransport.mock.calls[0][0].auth.accessToken).toBe('isolated-token');
  expect(process.env).toEqual(original);
});
test('complete interactive probe reaches the correct SMTP account once without DB logging or environment writes', async () => {
  const { outlookProbe } = require('../../discovery/outlookProbe');
  const original = { ...process.env };
  const smtpSend = jest.fn().mockResolvedValue({ messageId: 'interactive1' });
  require('nodemailer').createTransport.mockReturnValue({ sendMail: smtpSend });
  let time = 0;
  const responses = [
    { device_code: 'device-secret', user_code: 'ABCD-EFGH', expires_in: 900, interval: 5 },
    { access_token: 'interactive-token', token_type: 'Bearer', expires_in: 3600, scope: 'https://outlook.office.com/SMTP.Send' },
  ];
  const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => responses.shift() }));
  const result = await outlookProbe({ send: true, env: {
    DISCOVERY_MAIL_MODE: 'test', DISCOVERY_MAIL_FROM: 'sender@outlook.com',
    DISCOVERY_MAIL_ALLOWLIST: 'recipient@mail.test', OUTLOOK_CLIENT_ID: '12345678-1234-1234-1234-123456789abc',
  }, fetchImpl, now: () => time, sleep: async ms => { time += ms; } });
  expect(result).toEqual({ state: 'accepted_by_transport', delivered: false });
  expect(smtpSend).toHaveBeenCalledTimes(1);
  expect(smtpSend.mock.calls[0][0]).toMatchObject({ to: 'recipient@mail.test', from: 'sender@outlook.com' });
  expect(require('nodemailer').createTransport.mock.calls[0][0]).toMatchObject({ host: 'smtp-mail.outlook.com', requireTLS: true, auth: { type: 'OAuth2', user: 'sender@outlook.com', accessToken: 'interactive-token' } });
  expect(require('../../models/NotificationLog').create).not.toHaveBeenCalled();
  expect(mockSend).not.toHaveBeenCalled();
  expect(process.env).toEqual(original);
});
