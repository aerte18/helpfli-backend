const mongoose = require('mongoose');
const schema = new mongoose.Schema({
  _id: String,
  tokenNonce: { type: String, required: true },
  email: { type: String, required: true, select: false },
  emailKey: { type: String, index: true },
  audience: { type: String, enum: ['client', 'provider'], required: true },
  category: { type: String, enum: ['hydraulika', 'elektryka', 'agd'], required: true },
  city: { type: String, enum: ['warszawa'], required: true },
  state: { type: String, enum: ['pending', 'confirmed', 'withdrawn'], default: 'pending' },
  verifyExpiresAt: { type: Date, required: true },
  confirmedAt: Date,
  activeExpiresAt: Date,
  withdrawnAt: Date,
  withdrawnNonce: String,
  nextRequestAt: Date,
  pending: {
    tokenNonce: String,
    category: { type: String, enum: ['hydraulika', 'elektryka', 'agd'] },
    city: { type: String, enum: ['warszawa'] },
    verifyExpiresAt: Date,
    consent: {
      marketingEmail: Boolean, version: String, text: String,
      source: String, requestedAt: Date,
    },
  },
  history: [{
    action: { type: String, enum: ['confirmed', 'withdrawn', 'delivery_blocked'] },
    at: Date, tokenNonce: String, category: String, city: String,
    consent: { marketingEmail: Boolean, version: String, text: String, source: String, requestedAt: Date },
  }],
  consent: {
    marketingEmail: { type: Boolean, default: false },
    version: String,
    text: String,
    source: { type: String, default: 'discovery_form' },
    requestedAt: Date,
    confirmedAt: Date,
    withdrawnAt: Date,
  },
  expiresAt: { type: Date, required: true },
}, { timestamps: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
module.exports = mongoose.models.DiscoverySubscription || mongoose.model('DiscoverySubscription', schema);
