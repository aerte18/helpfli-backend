'use strict';

// Keep the anonymous, cookie-aware discovery flow compatible with browser
// preflight checks without widening trusted origins or disabling CSRF checks.
const API_CORS_ALLOWED_HEADERS = Object.freeze([
  'Content-Type',
  'Authorization',
  'X-CSRF-Token',
  'X-Guest-Id',
  'x-guest-id',
  'X-Requested-With',
  'Accept',
  'Origin',
  'Cache-Control',
  'Pragma',
  'Expires',
]);

module.exports = { API_CORS_ALLOWED_HEADERS };
