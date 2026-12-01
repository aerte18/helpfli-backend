const Quota = require('../models/DiscoveryQuota');

async function reservePeriod(id, limit, now) {
  if (!Number.isInteger(limit) || limit < 1) return false;
  try {
    return Boolean(await Quota.findOneAndUpdate(
      { _id: id, used: { $lt: limit } },
      { $inc: { used: 1 }, $setOnInsert: { expiresAt: new Date(now.getTime() + 70 * 86400000) } },
      { upsert: true, new: true, maxTimeMS: 1500 },
    ));
  } catch (error) {
    if (error.code === 11000) return false;
    throw error; // No paid request when the budget store is unavailable.
  }
}
async function reserveExternalRequest({ dailyLimit, monthlyLimit }, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (!await reservePeriod(`places:month:${day.slice(0, 7)}`, monthlyLimit, now)) return false;
  // Count reservations conservatively, including failed attempts. Never refund a
  // timed-out request: the provider may already have billed it.
  return reservePeriod(`places:day:${day}`, dailyLimit, now);
}
module.exports = { reservePeriod, reserveExternalRequest };
