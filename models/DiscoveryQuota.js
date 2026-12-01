const mongoose = require('mongoose');

// Built-in _id index makes reservations safe across API instances/workers.
const schema = new mongoose.Schema({
  _id: String,
  used: { type: Number, default: 0 },
  expiresAt: { type: Date, required: true },
});
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.DiscoveryQuota || mongoose.model('DiscoveryQuota', schema);
