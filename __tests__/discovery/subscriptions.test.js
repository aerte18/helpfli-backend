jest.mock('../../models/DiscoverySubscription', () => ({ findOneAndUpdate: jest.fn(), findOne: jest.fn(), findById: jest.fn(), updateOne: jest.fn() }));
jest.mock('../../models/DiscoveryMailJob', () => ({ updateOne: jest.fn(), updateMany: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../../models/User', () => ({ exists: jest.fn() }));
jest.mock('../../utils/email', () => ({ sendMail: jest.fn() }));
jest.mock('../../models/DiscoveryEmailSuppression', () => ({ exists: jest.fn() }));
jest.mock('../../discovery/quota', () => ({ reservePeriod: jest.fn() }));
const Subscription = require('../../models/DiscoverySubscription');
const Job = require('../../models/DiscoveryMailJob');
const User = require('../../models/User');
const { sendMail } = require('../../utils/email');
const Suppression = require('../../models/DiscoveryEmailSuppression');
const { reservePeriod } = require('../../discovery/quota');
const { mailConfig, signedToken, tokenId, subscribe, confirm, unsubscribe, messageFor, canSend, processNext, CONSENT_VERSION } = require('../../discovery/subscriptions');
const originalEnv = { ...process.env };
const now = new Date();
const subscription = {
  _id: 'a'.repeat(64), tokenNonce: 'b'.repeat(32), email: 'test@example.test', audience: 'client',
  category: 'hydraulika', city: 'warszawa', state: 'confirmed',
  verifyExpiresAt: new Date(now.getTime() + 3600000), expiresAt: new Date(now.getTime() + 86400000),
  activeExpiresAt: new Date(now.getTime() + 86400000),
  consent: { marketingEmail: true, confirmedAt: now, version: CONSENT_VERSION },
};
const pending = { tokenNonce: subscription.tokenNonce, category: 'hydraulika', city: 'warszawa',
  verifyExpiresAt: subscription.verifyExpiresAt,
  consent: { marketingEmail: true, version: CONSENT_VERSION, requestedAt: now, text: 'Agreed', source: 'discovery_form' },
};
function query(value) {
  const q = { select: () => q, lean: async () => value, then: (resolve, reject) => Promise.resolve(value).then(resolve, reject) };
  return q;
}
function mailJob(kind) { return { _id: `job1-${kind}`, subscriptionId: subscription._id, tokenNonce: subscription.tokenNonce, correlationId: 'c'.repeat(64), kind }; }
beforeEach(() => {
  jest.resetAllMocks();
  process.env = { ...originalEnv, DISCOVERY_ENABLED: '1', DISCOVERY_TOKEN_SECRET: 's'.repeat(64), DISCOVERY_MAIL_MODE: 'test', DISCOVERY_MAIL_ALLOWLIST: 'test@example.test' };
  Job.updateOne.mockResolvedValue({}); Job.updateMany.mockResolvedValue({}); User.exists.mockResolvedValue(null);
  Suppression.exists.mockResolvedValue(null); reservePeriod.mockResolvedValue(true);
  Subscription.findById.mockReturnValue(query(null)); Subscription.findOne.mockReturnValue(query(null));
});
afterAll(() => { process.env = originalEnv; });
test('only allowlisted test mode is enabled, never live or underspecified configuration', () => {
  expect(mailConfig().enabled).toBe(true);
  process.env.DISCOVERY_MAIL_MODE = 'live'; expect(mailConfig().enabled).toBe(false);
  process.env.DISCOVERY_MAIL_MODE = 'test'; process.env.DISCOVERY_MAIL_ALLOWLIST = ''; expect(mailConfig().enabled).toBe(false);
});
test('purpose-bound tokens cannot confirm via unsubscribe or be forged', () => {
  const token = signedToken(subscription, 'verify');
  expect(tokenId(token, 'verify')).toEqual({ _id: subscription._id, tokenNonce: subscription.tokenNonce });
  expect(tokenId(token, 'unsubscribe')).toBeNull();
  expect(tokenId(`${token.slice(0, -1)}z`, 'verify')).toBeNull();
  expect(tokenId({}, 'verify')).toBeNull();
});
test('a replaced subscription nonce cannot use an old valid signed token', async () => {
  Subscription.findOneAndUpdate.mockResolvedValue(null);
  const token = signedToken(subscription, 'verify');
  expect(await confirm(token)).toBe(false);
  expect(Subscription.findOne.mock.calls[0][0]['pending.tokenNonce']).toBe(subscription.tokenNonce);
  expect(Subscription.findOneAndUpdate).not.toHaveBeenCalled();
});
test('non-allowlisted recipient receives generic response without a DB record or outgoing job', async () => {
  const result = await subscribe({ email: 'outside@example.test', audience: 'client', category: 'hydraulika', city: 'warszawa', marketingConsent: false });
  expect(result.message).toMatch(/potwierdzeniem/);
  expect(Subscription.findOneAndUpdate).not.toHaveBeenCalled(); expect(sendMail).not.toHaveBeenCalled();
});
test('does not equate requesting results with consent to marketing', async () => {
  Subscription.findOneAndUpdate.mockResolvedValue({ ...subscription, state: 'pending', pending, consent: { marketingEmail: false } });
  await subscribe({ email: 'test@example.test', audience: 'client', category: 'hydraulika', city: 'warszawa', marketingConsent: false });
  const record = Subscription.findOneAndUpdate.mock.calls[0][1].$setOnInsert;
  expect(record.consent.marketingEmail).toBe(false);
  expect(Subscription.findOneAndUpdate.mock.calls[0][1].$set.pending.consent.text).toBe('');
  expect(Job.updateOne.mock.calls[0][1].$setOnInsert.kind).toBe('verify'); expect(sendMail).not.toHaveBeenCalled();
});
test.each([
  { audience: 'provider', marketingConsent: false },
  { audience: 'provider', marketingConsent: true, consentVersion: 'old' },
  { audience: 'client', marketingConsent: 'true' },
])('rejects invalid marketing request %#', async extra => {
  expect((await subscribe({ email: 'test@example.test', category: 'hydraulika', city: 'warszawa', ...extra })).httpStatus).toBe(422);
});
test('confirmation of results-only subscriber queues no invitation', async () => {
  Subscription.findOne.mockReturnValueOnce(query({ ...subscription, pending: { ...pending, consent: { ...pending.consent, marketingEmail: false } } }));
  Subscription.findOneAndUpdate.mockResolvedValue({ ...subscription, consent: { marketingEmail: false } });
  expect(await confirm(signedToken(subscription, 'verify'))).toBe(true);
  expect(Job.updateOne).toHaveBeenCalledTimes(1); expect(Job.updateOne.mock.calls[0][1].$setOnInsert.kind).toBe('results');
});
test('unsubscribe withdraws permission and suppresses queued jobs without requiring login', async () => {
  Subscription.updateOne.mockResolvedValue({ matchedCount: 1 });
  expect(await unsubscribe(signedToken(subscription, 'unsubscribe'))).toBe(true);
  expect(Subscription.updateOne.mock.calls[0][1].$set.state).toBe('withdrawn');
  expect(Job.updateMany.mock.calls[0][0]).toEqual({ subscriptionId: subscription._id, state: 'queued' });
});
test('repeating unsubscribe is idempotent and does not append another history entry', async () => {
  Subscription.updateOne.mockResolvedValue({ matchedCount: 0 });
  Subscription.findOne.mockReturnValue(query({ ...subscription, state: 'withdrawn' }));
  expect(await unsubscribe(signedToken(subscription, 'unsubscribe'))).toBe(true);
  expect(Subscription.updateOne.mock.calls[0][0].$and).toEqual([{ $or: [{ state: { $ne: 'withdrawn' } }, { 'pending.tokenNonce': { $exists: true } }] }]);
  expect(Job.updateMany).not.toHaveBeenCalled();
});
test('preview never claims jobs or sends mail', async () => {
  Job.findOne.mockReturnValue({ sort: () => ({ lean: async () => ({ _id: 'job1', kind: 'verify' }) }) });
  expect((await processNext()).state).toBe('dry_run');
  expect(Job.findOneAndUpdate).not.toHaveBeenCalled(); expect(sendMail).not.toHaveBeenCalled();
});
test.each([
  ['withdrawn', 'confirmed', false], ['confirmed', 'withdrawn', false],
])('withdrawal checked at send time: %s then %s', async (first, second) => {
  Job.findOneAndUpdate.mockResolvedValue(mailJob('invite'));
  Subscription.findById.mockReturnValueOnce({ select: async () => ({ ...subscription, state: first }) }).mockReturnValueOnce({ select: async () => ({ ...subscription, state: second }) });
  expect((await processNext({ dryRun: false })).state).toBe('suppressed'); expect(sendMail).not.toHaveBeenCalled();
});
test('registration stops invitation before delivery', async () => {
  Job.findOneAndUpdate.mockResolvedValue(mailJob('invite'));
  Subscription.findById.mockReturnValue({ select: async () => subscription }); User.exists.mockResolvedValue({ _id: 'user1' });
  expect((await processNext({ dryRun: false })).state).toBe('suppressed'); expect(sendMail).not.toHaveBeenCalled();
});
test('ambiguous transport outcome is never automatically queued for resend', async () => {
  Job.findOneAndUpdate.mockResolvedValue(mailJob('results'));
  Subscription.findById.mockReturnValue({ select: async () => subscription }); sendMail.mockResolvedValue({ ok: false, reason: 'timeout after acceptance' });
  expect((await processNext({ dryRun: false })).state).toBe('unknown');
  expect(Job.updateOne.mock.calls.some(c => c[1].$set?.state === 'queued')).toBe(false);
});
test('successful invitation schedules at most one uniquely keyed reminder 72h later', async () => {
  Job.findOneAndUpdate.mockResolvedValue(mailJob('invite'));
  Subscription.findById.mockReturnValue({ select: async () => subscription }); sendMail.mockResolvedValue({ ok: true, id: 'transport1' });
  expect((await processNext({ dryRun: false })).state).toBe('sent');
  const reminder = Job.updateOne.mock.calls.find(c => c[0]._id === `${subscription._id}:${subscription.tokenNonce}:reminder`);
  expect(reminder[1].$setOnInsert.dueAt.getTime()).toBeGreaterThanOrEqual(now.getTime() + 72 * 3600000);
});
test('test worker excludes an address removed from allowlist after queueing', () => {
  expect(canSend({ ...subscription, email: 'outside@example.test' }, { kind: 'results' }, mailConfig())).toBe(false);
});
test('result emails contain a fresh search link and never Google listing contents', () => {
  const result = messageFor(subscription, 'results');
  expect(result.html).toContain('/find?category=hydraulika&amp;city=warszawa');
  expect(result.html).not.toMatch(/google|Firma ABC/i);
  expect(messageFor(subscription, 'verify').html).toContain('/find/confirm#token=');
});
test('a new request changes only a proposal until the mailbox owner confirms it', async () => {
  Subscription.findById.mockReturnValue(query(subscription));
  Subscription.findOneAndUpdate.mockImplementation(async (_filter, update) => ({ ...subscription, pending: update.$set.pending }));
  await subscribe({ email: subscription.email, audience: 'client', category: 'agd', city: 'warszawa', marketingConsent: false });
  const [filter, update] = Subscription.findOneAndUpdate.mock.calls[0];
  expect(filter.$or).toHaveLength(2);
  expect(update.$set).not.toHaveProperty('state'); expect(update.$set).not.toHaveProperty('category');
  expect(update.$set.pending.category).toBe('agd'); expect(update.$set.pending.consent.marketingEmail).toBe(false);
  const verify = Job.updateOne.mock.calls[0];
  expect(verify[1].$setOnInsert.tokenNonce).toBe(update.$set.pending.tokenNonce);
  expect(verify[0]._id).toContain(update.$set.pending.tokenNonce);
});
test('cooldown repairs an existing verification job without rotating its token or consuming another slot', async () => {
  Subscription.findById.mockReturnValue(query({ ...subscription, pending, nextRequestAt: new Date(Date.now() + 600000) }));
  await subscribe({ email: subscription.email, audience: 'client', category: 'hydraulika', city: 'warszawa', marketingConsent: false });
  expect(reservePeriod).not.toHaveBeenCalled(); expect(Subscription.findOneAndUpdate).not.toHaveBeenCalled();
  expect(Job.updateOne.mock.calls[0][1].$setOnInsert.tokenNonce).toBe(pending.tokenNonce);
});
test('expired verification may be replaced after cooldown, invalidating the old generation', async () => {
  const expired = { ...subscription, state: 'pending', pending: { ...pending, verifyExpiresAt: new Date(0) }, nextRequestAt: new Date(0) };
  Subscription.findById.mockReturnValue(query(expired));
  Subscription.findOneAndUpdate.mockImplementation(async (_filter, update) => ({ ...expired, pending: update.$set.pending }));
  await subscribe({ email: subscription.email, audience: 'client', category: 'agd', city: 'warszawa', marketingConsent: false });
  const fresh = Subscription.findOneAndUpdate.mock.calls[0][1].$set.pending;
  expect(fresh.tokenNonce).not.toBe(pending.tokenNonce); expect(fresh.verifyExpiresAt.getTime()).toBeGreaterThan(Date.now());
  expect(canSend({ ...expired, pending: fresh }, mailJob('verify'), mailConfig())).toBe(false);
});
test('an email address cannot bypass the shared daily verification limit by changing audience', async () => {
  reservePeriod.mockResolvedValue(false);
  await subscribe({ email: subscription.email, audience: 'provider', category: 'agd', city: 'warszawa', marketingConsent: true, consentVersion: CONSENT_VERSION });
  expect(reservePeriod.mock.calls[0][1]).toBe(3); expect(Subscription.findOneAndUpdate).not.toHaveBeenCalled();
});
test('a fresh request after unsubscribe does not re-enable campaigns without confirmation', async () => {
  const withdrawn = { ...subscription, state: 'withdrawn' };
  Subscription.findById.mockReturnValue(query(withdrawn));
  Subscription.findOneAndUpdate.mockImplementation(async (_filter, update) => ({ ...withdrawn, pending: update.$set.pending }));
  await subscribe({ email: subscription.email, audience: 'provider', category: 'agd', city: 'warszawa', marketingConsent: true, consentVersion: CONSENT_VERSION });
  const next = { ...withdrawn, pending: Subscription.findOneAndUpdate.mock.calls[0][1].$set.pending };
  expect(canSend(next, mailJob('invite'), mailConfig())).toBe(false);
  expect(canSend(next, { ...mailJob('verify'), tokenNonce: next.pending.tokenNonce }, mailConfig())).toBe(true);
});
test('confirmation applies exact pending criteria and records consent history atomically', async () => {
  const next = { ...pending, category: 'agd', tokenNonce: 'd'.repeat(32) };
  Subscription.findOne.mockReturnValueOnce(query({ ...subscription, state: 'withdrawn', pending: next }));
  Subscription.findOneAndUpdate.mockResolvedValue({ ...subscription, tokenNonce: next.tokenNonce, category: 'agd' });
  await confirm(signedToken({ ...subscription, pending: next }, 'verify'));
  const [filter, update] = Subscription.findOneAndUpdate.mock.calls[0];
  expect(filter['pending.tokenNonce']).toBe(next.tokenNonce); expect(update.$set.category).toBe('agd');
  expect(update.$set.tokenNonce).toBe(next.tokenNonce); expect(update.$unset.pending).toBe('');
  expect(update.$push.history).toMatchObject({ action: 'confirmed', tokenNonce: next.tokenNonce, category: 'agd' });
});
test('storage extension from a new unconfirmed proposal cannot prolong an expired active permission', () => {
  const expired = { ...subscription, activeExpiresAt: new Date(0), expiresAt: new Date(Date.now() + 86400000), pending };
  expect(canSend(expired, mailJob('invite'), mailConfig())).toBe(false);
});
test('superseded jobs cannot send even if current subscription is confirmed', () => {
  expect(canSend(subscription, { ...mailJob('invite'), tokenNonce: 'd'.repeat(32) }, mailConfig())).toBe(false);
});
test('a complaint/bounce cannot be cleared by a new signup or confirmation', async () => {
  Suppression.exists.mockResolvedValue({ _id: 'blocked' });
  await subscribe({ email: subscription.email, audience: 'client', category: 'agd', city: 'warszawa', marketingConsent: false });
  expect(Subscription.findOneAndUpdate).not.toHaveBeenCalled();
  Subscription.findOne.mockReturnValueOnce(query({ ...subscription, pending }));
  expect(await confirm(signedToken({ ...subscription, pending }, 'verify'))).toBe(false);
  expect(Subscription.findOneAndUpdate).not.toHaveBeenCalled();
});
test('worker checks the recipient-wide block again immediately before transport', async () => {
  Job.findOneAndUpdate.mockResolvedValue(mailJob('results'));
  Subscription.findById.mockReturnValue(query(subscription)); Suppression.exists.mockResolvedValue({ reason: 'bounced' });
  expect((await processNext({ dryRun: false })).state).toBe('suppressed'); expect(sendMail).not.toHaveBeenCalled();
});
test('outgoing send is tagged for early webhooks and transport updates cannot overwrite delivery', async () => {
  Job.findOneAndUpdate.mockResolvedValue(mailJob('results')); Subscription.findById.mockReturnValue(query(subscription));
  sendMail.mockResolvedValue({ ok: true, id: 'provider1' });
  await processNext({ dryRun: false });
  expect(sendMail.mock.calls[0][0]).toMatchObject({ idempotencyKey: 'c'.repeat(64), tags: [{ name: 'discovery_job', value: 'c'.repeat(64) }] });
  expect(Job.updateOne.mock.calls[0][0]).toMatchObject({ state: 'sending' });
});
