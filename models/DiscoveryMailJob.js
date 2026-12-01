const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  _id: String,
  subscriptionId: { type: String, required: true, index: true },
  tokenNonce: String,
  correlationId: { type: String, index: true },
  kind: { type: String, enum: ['verify', 'results', 'invite', 'reminder'], required: true },
  state: { type: String, enum: ['queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'suppressed', 'failed', 'unknown'], default: 'queued' },
  dueAt: { type: Date, required: true },
  startedAt: Date,
  sentAt: Date,
  providerMessageId: { type: String, index: true },
  deliveryStatus: { type: String, enum: ['delivered', 'bounced', 'complained', 'failed'] },
  deliveredAt: Date,
  deliveryEventAt: Date,
  // No raw transport error (it may contain recipient addresses or secrets).
  outcome: String,
  expiresAt: { type: Date, required: true },
}, { timestamps: true });
schema.index({ state: 1, dueAt: 1 });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.DiscoveryMailJob || mongoose.model('DiscoveryMailJob', schema);
