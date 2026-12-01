const Job = require('../models/DiscoveryMailJob');
const Subscription = require('../models/DiscoverySubscription');
const Suppression = require('../models/DiscoveryEmailSuppression');
const Event = require('../models/DiscoveryMailEvent');
const { emailKey, normalizeEmail } = require('./emailIdentity');

const TYPES = Object.freeze({
  'email.delivered': 'delivered', 'email.bounced': 'bounced',
  'email.complained': 'complained', 'email.failed': 'failed',
});

async function applyDeliveryEvent(event, eventId) {
  const status = TYPES[event?.type];
  if (!status || typeof eventId !== 'string' || !eventId || eventId.length > 200) return { ignored: true };
  const data = event.data;
  if (!data || typeof data.email_id !== 'string' || !data.email_id || data.email_id.length > 200) return { ignored: true };
  const eventAt = new Date(event.created_at);
  if (!Number.isFinite(eventAt.getTime())) return { ignored: true };
  const correlation = data.tags?.discovery_job;
  const by = [{ providerMessageId: data.email_id }];
  if (typeof correlation === 'string' && /^[a-f0-9]{64}$/.test(correlation)) by.push({ correlationId: correlation });
  const job = await Job.findOne({ $or: by });
  if (!job) return { ignored: true }; // Never change unrelated transactional mail.
  if (job.providerMessageId && job.providerMessageId !== data.email_id) return { ignored: true };
  const subscription = await Subscription.findById(job.subscriptionId).select('+email');
  // Discovery sends to one recipient only. A matching message ID/tag does not
  // authorize suppressing an arbitrary address from a provider payload.
  if (!subscription || !Array.isArray(data.to) || data.to.length !== 1
    || normalizeEmail(data.to[0]) !== normalizeEmail(subscription.email)) return { ignored: true };
  let receipt;
  try {
    receipt = await Event.findOneAndUpdate({ _id: eventId }, { $setOnInsert: {
      type: event.type, jobId: job._id, messageId: data.email_id, eventAt, processed: false,
      expiresAt: new Date(Date.now() + 90 * 86400000),
    } }, { upsert: true, new: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    receipt = await Event.findById(eventId);
  }
  if (receipt?.processed) return { duplicate: true };
  if (!receipt || receipt.messageId !== data.email_id || receipt.jobId !== job._id || receipt.type !== event.type) throw new Error('conflicting_delivery_event');

  if (status === 'bounced' || status === 'complained') {
    const key = emailKey(subscription.email);
    await Suppression.updateOne({ _id: key }, {
      $setOnInsert: { reason: status, eventId, blockedAt: eventAt },
      $addToSet: { reasons: status },
    }, { upsert: true });
    // Both audiences share emailKey. Keep the immutable proof/history; revoke
    // active sending and proposals. Re-subscribing cannot clear this block.
    await Subscription.updateMany({ emailKey: key, state: { $ne: 'withdrawn' } }, {
      $set: { state: 'withdrawn', withdrawnAt: eventAt, 'consent.withdrawnAt': eventAt },
      $unset: { pending: '' },
      $push: { history: { action: 'delivery_blocked', at: eventAt } },
    });
    const ids = await Subscription.find({ emailKey: key }).select('_id').lean();
    await Job.updateMany({ subscriptionId: { $in: ids.map(s => s._id) }, state: 'queued' },
      { $set: { state: 'suppressed', outcome: 'delivery_blocked' } });
  }
  // Complaint > bounce > failure > delivery. Late/duplicate delivered events
  // must never erase a complaint, bounce, or permanent failure.
  const higher = status === 'complained' ? [] : status === 'bounced' ? ['complained']
    : status === 'failed' ? ['complained', 'bounced'] : ['complained', 'bounced', 'failed'];
  await Job.updateOne({ _id: job._id, deliveryStatus: { $nin: higher } }, { $set: {
    providerMessageId: data.email_id, state: status, deliveryStatus: status, deliveryEventAt: eventAt,
    ...(status === 'delivered' ? { deliveredAt: eventAt } : {}),
  } });
  // Mark last. A retry after any partial DB failure safely repairs remaining work.
  await Event.updateOne({ _id: eventId }, { $set: { processed: true } });
  return { processed: true };
}
module.exports = { applyDeliveryEvent };
