const mongoose = require('mongoose');

// This collection applies across both Discovery audiences. Intentionally no TTL:
// a complaint/hard bounce must not silently become permission to send again.
const schema = new mongoose.Schema({
  _id: String,
  reason: { type: String, enum: ['bounced', 'complained'], required: true },
  reasons: [{ type: String, enum: ['bounced', 'complained'] }],
  eventId: String,
  blockedAt: { type: Date, required: true },
}, { timestamps: true });
module.exports = mongoose.models.DiscoveryEmailSuppression || mongoose.model('DiscoveryEmailSuppression', schema);
