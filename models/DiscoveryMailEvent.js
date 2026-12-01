const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  _id: String,
  type: String,
  jobId: String,
  messageId: String,
  eventAt: Date,
  processed: { type: Boolean, default: false },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.DiscoveryMailEvent || mongoose.model('DiscoveryMailEvent', schema);
