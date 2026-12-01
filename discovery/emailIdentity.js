const crypto = require('crypto');

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
function emailKey(value) {
  const secret = process.env.DISCOVERY_TOKEN_SECRET || '';
  if (secret.length < 32) throw new Error('mail_not_configured');
  return crypto.createHmac('sha256', secret).update(`discovery:recipient:${normalizeEmail(value)}`).digest('hex');
}
module.exports = { emailKey, normalizeEmail };
