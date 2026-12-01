jest.mock('../../models/DiscoveryMailJob', () => ({ findOne: jest.fn(), updateOne: jest.fn(), updateMany: jest.fn() }));
jest.mock('../../models/DiscoverySubscription', () => ({ findById: jest.fn(), find: jest.fn(), updateMany: jest.fn() }));
jest.mock('../../models/DiscoveryEmailSuppression', () => ({ updateOne: jest.fn() }));
jest.mock('../../models/DiscoveryMailEvent', () => ({ findOneAndUpdate: jest.fn(), findById: jest.fn(), updateOne: jest.fn() }));
const Job = require('../../models/DiscoveryMailJob');
const Subscription = require('../../models/DiscoverySubscription');
const Suppression = require('../../models/DiscoveryEmailSuppression');
const Event = require('../../models/DiscoveryMailEvent');
const { applyDeliveryEvent } = require('../../discovery/delivery');
const { emailKey } = require('../../discovery/emailIdentity');
const savedEnv = { ...process.env };
const job = { _id: 'job1', subscriptionId: 'sub1', correlationId: 'c'.repeat(64), providerMessageId: 'email1', state: 'sending' };
const subscriber = { _id: 'sub1', email: 'test@example.test' };
function payload(type = 'email.delivered') { return { type, created_at: '2026-12-01T10:00:00Z', data: { email_id: 'email1', to: [subscriber.email], tags: { discovery_job: job.correlationId } } }; }
beforeEach(() => {
  jest.resetAllMocks(); process.env.DISCOVERY_TOKEN_SECRET = 'x'.repeat(64);
  Job.findOne.mockResolvedValue(job); Job.updateOne.mockResolvedValue({}); Job.updateMany.mockResolvedValue({});
  Subscription.findById.mockReturnValue({ select: async () => subscriber });
  Subscription.find.mockReturnValue({ select: () => ({ lean: async () => [{ _id: 'sub1' }, { _id: 'sub2' }] }) });
  Subscription.updateMany.mockResolvedValue({}); Suppression.updateOne.mockResolvedValue({});
  Event.findOneAndUpdate.mockImplementation(async (_filter, update) => ({ ...update.$setOnInsert })); Event.updateOne.mockResolvedValue({});
});
afterAll(() => { process.env = savedEnv; });
test('updates actual delivery, not merely transport acceptance', async () => {
  expect(await applyDeliveryEvent(payload(), 'event1')).toEqual({ processed: true });
  expect(Job.updateOne.mock.calls[0][1].$set).toMatchObject({ state: 'delivered', providerMessageId: 'email1' });
  expect(Suppression.updateOne).not.toHaveBeenCalled();
});
test.each(['email.bounced', 'email.complained'])('%s blocks both audiences and queued messages for the recipient', async type => {
  await applyDeliveryEvent(payload(type), 'event1');
  expect(Suppression.updateOne.mock.calls[0][0]._id).toBe(emailKey(subscriber.email));
  expect(Subscription.updateMany.mock.calls[0][0].emailKey).toBe(emailKey(subscriber.email));
  expect(Job.updateMany.mock.calls[0][0].subscriptionId.$in).toEqual(['sub1', 'sub2']);
  expect(Event.updateOne.mock.calls[0][1].$set.processed).toBe(true);
});
test('late delivered cannot overwrite a bounce, complaint or failure', async () => {
  await applyDeliveryEvent(payload(), 'late');
  expect(Job.updateOne.mock.calls[0][0].deliveryStatus.$nin).toEqual(['complained', 'bounced', 'failed']);
});
test('a bounce cannot downgrade an already registered complaint', async () => {
  await applyDeliveryEvent(payload('email.bounced'), 'late');
  expect(Job.updateOne.mock.calls[0][0].deliveryStatus.$nin).toEqual(['complained']);
});
test('duplicate completed webhook does no additional work', async () => {
  Event.findOneAndUpdate.mockResolvedValue({ processed: true });
  expect(await applyDeliveryEvent(payload('email.complained'), 'duplicate')).toEqual({ duplicate: true });
  expect(Suppression.updateOne).not.toHaveBeenCalled(); expect(Job.updateOne).not.toHaveBeenCalled();
});
test('failure during suppression is not acknowledged as completed, so provider may retry', async () => {
  Suppression.updateOne.mockRejectedValue(new Error('DB offline'));
  await expect(applyDeliveryEvent(payload('email.bounced'), 'event1')).rejects.toThrow('DB offline');
  expect(Event.updateOne).not.toHaveBeenCalled();
});
test('early webhook is correlated using the outgoing job tag before send response persists its id', async () => {
  Job.findOne.mockResolvedValue({ ...job, providerMessageId: undefined });
  await applyDeliveryEvent(payload(), 'early');
  expect(Job.findOne.mock.calls[0][0].$or).toContainEqual({ correlationId: job.correlationId });
  expect(Job.updateOne.mock.calls[0][1].$set.providerMessageId).toBe('email1');
});
test('unrelated emails and mismatched recipients cannot block users', async () => {
  Job.findOne.mockResolvedValueOnce(null);
  expect(await applyDeliveryEvent(payload('email.complained'), 'unrelated')).toEqual({ ignored: true });
  const wrong = payload('email.bounced'); wrong.data.to = ['other@example.test'];
  expect(await applyDeliveryEvent(wrong, 'mismatch')).toEqual({ ignored: true });
  expect(Event.findOneAndUpdate).not.toHaveBeenCalled(); expect(Suppression.updateOne).not.toHaveBeenCalled();
});
test('a conflicting provider id does not match via tag', async () => {
  Job.findOne.mockResolvedValue({ ...job, providerMessageId: 'another-id' });
  expect(await applyDeliveryEvent(payload(), 'mismatch')).toEqual({ ignored: true });
});
test('transient delay notifications do not permanently suppress recipients', async () => {
  expect(await applyDeliveryEvent(payload('email.delivery_delayed'), 'delay')).toEqual({ ignored: true });
  expect(Job.findOne).not.toHaveBeenCalled();
});
