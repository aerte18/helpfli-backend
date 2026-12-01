const express = require('express');
const rateLimit = require('express-rate-limit');
const { applyDeliveryEvent } = require('../discovery/delivery');
const router = express.Router();
router.post('/', rateLimit({ windowMs: 60000, limit: 120, standardHeaders: true, legacyHeaders: false }), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const secret = process.env.DISCOVERY_RESEND_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: 'webhook_not_configured' });
  if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'raw_body_required' });
  let event;
  try {
    const { Resend } = require('resend');
    // The local Resend SDK expects these header names and webhookSecret.
    // Constructor + verify are local operations; no API request is made.
    event = new Resend('webhook-verification-only').webhooks.verify({
      payload: req.body.toString('utf8'), webhookSecret: secret,
      headers: { id: req.get('svix-id'), timestamp: req.get('svix-timestamp'), signature: req.get('svix-signature') },
    });
  } catch { return res.status(400).json({ error: 'invalid_webhook_signature' }); }
  try {
    await applyDeliveryEvent(event, req.get('svix-id'));
    return res.status(200).json({ received: true });
  } catch {
    // 5xx asks Resend to retry; never acknowledge a partially persisted block.
    return res.status(503).json({ error: 'webhook_processing_failed' });
  }
});
module.exports = router;
