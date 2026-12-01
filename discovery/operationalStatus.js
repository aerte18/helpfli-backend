const { readiness } = require('./readiness');
const Job = require('../models/DiscoveryMailJob');
const Subscription = require('../models/DiscoverySubscription');
const Suppression = require('../models/DiscoveryEmailSuppression');
const Quota = require('../models/DiscoveryQuota');
const Event = require('../models/Event');

async function operationalStatus(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const since = new Date(now.getTime() - 24 * 3600000);
  const sourceNames = ['places', 'brave', 'partner', 'web_fetch', 'discovery_ai'];
  const [jobs, subscriptions, blocked, staleSending, usage, funnel] = await Promise.all([
    Job.aggregate([{ $group: { _id: '$state', count: { $sum: 1 } } }]).option({ maxTimeMS: 2000 }),
    Subscription.aggregate([{ $group: { _id: '$state', count: { $sum: 1 } } }]).option({ maxTimeMS: 2000 }),
    Suppression.countDocuments({}).maxTimeMS(2000),
    Job.countDocuments({ state: 'sending', startedAt: { $lt: new Date(now.getTime() - 15 * 60000) } }).maxTimeMS(2000),
    Quota.find({ _id: { $in: sourceNames.flatMap(name => [`${name}:day:${day}`, `${name}:month:${day.slice(0, 7)}`]) } }).select('_id used').maxTimeMS(2000).lean(),
    Event.aggregate([
      { $match: { createdAt: { $gte: since }, type: { $in: ['discovery_search_submitted', 'discovery_results_shown', 'discovery_result_clicked', 'discovery_contact_intent'] } } },
      { $group: { _id: '$type', count: { $sum: 1 } } },
    ]).option({ maxTimeMS: 2000 }),
  ]);
  return {
    configuration: readiness(), at: now.toISOString(),
    jobs, subscriptions, blockedRecipients: blocked, staleSending,
    quotaUsage: {
      dailyRequests: usage.find(r => r._id === `places:day:${day}`)?.used || 0,
      monthlyRequests: usage.find(r => r._id === `places:month:${day.slice(0, 7)}`)?.used || 0,
      periodTimezone: 'UTC',
      bySource: sourceNames.map(source => ({ source, daily: usage.find(r => r._id === `${source}:day:${day}`)?.used || 0, monthly: usage.find(r => r._id === `${source}:month:${day.slice(0, 7)}`)?.used || 0 })),
    },
    funnel: { since: since.toISOString(), until: now.toISOString(), events: funnel },
  };
}
module.exports = { operationalStatus };
