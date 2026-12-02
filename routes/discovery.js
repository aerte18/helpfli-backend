const express = require('express');
const rateLimit = require('express-rate-limit');
const { publicConfig, config } = require('../discovery/config');
const { search } = require('../discovery/searchService');
const { subscribe, confirm, unsubscribe } = require('../discovery/subscriptions');
const ApiRequestLog = require('../models/ApiRequestLog');
const { authMiddleware } = require('../middleware/authMiddleware');
const { operationalStatus } = require('../discovery/operationalStatus');
const { assist } = require('../discovery/assistant');
const router = express.Router();
const { lookupLocations } = require('../discovery/locations');

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});
router.get('/config', (_req, res) => res.json(publicConfig()));
router.post('/marketplace', rateLimit({ windowMs: 60000, limit: 6, standardHeaders: true, legacyHeaders: false,
  message: { message: 'Zbyt wiele zmian obszaru. Profile Helpfli nadal są dostępne; wyniki zewnętrzne odświeżysz za chwilę.' },
}), async (req, res) => {
  try {
    const { httpStatus = 200, ...body } = await require('../discovery/marketplaceSearch').marketplaceSearch(req.body);
    return res.status(httpStatus).json(body);
  } catch { return res.status(503).json({ message: 'Źródła zewnętrzne chwilowo nie odpowiadają. Możesz nadal przeglądać profile Helpfli.' }); }
});
router.post('/locations', rateLimit({ windowMs: 60000, limit: 20, standardHeaders: true, legacyHeaders: false,
  message: { message: 'Zbyt wiele zapytań o miejscowości. Spróbuj za minutę.' },
}), async (req, res) => {
  if (!config().enabled || process.env.DISCOVERY_EXPANDED_ENABLED !== '1') return res.status(503).json({ message: 'Wybór miejscowości jest wyłączony.' });
  try { const { httpStatus = 200, ...body } = await lookupLocations(req.body); return res.status(httpStatus).json(body); }
  catch { return res.status(503).json({ message: 'Nie udało się pobrać miejscowości. Spróbuj ponownie; nie użyjemy zastępczej, przypadkowej lokalizacji.' }); }
});
router.post('/intent', rateLimit({ windowMs: 60000, limit: 15, standardHeaders: true, legacyHeaders: false,
  message: { message: 'Zbyt wiele wiadomości. Spróbuj ponownie za minutę.' },
}), async (req, res) => {
  try { const { httpStatus = 200, ...body } = await assist(req.body); return res.status(httpStatus).json(body); }
  catch { return res.status(503).json({ message: 'Asystent jest chwilowo niedostępny. Możesz wybrać usługę i miasto ręcznie.' }); }
});
router.get('/admin/status', authMiddleware, async (req, res) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ message: 'Dostęp tylko dla administratora.' });
  try { return res.json(await operationalStatus()); }
  catch { return res.status(503).json({ message: 'Nie udało się odczytać statusu modułu.' }); }
});
const mailLimiter = rateLimit({ windowMs: 3600000, limit: 5, standardHeaders: true, legacyHeaders: false,
  message: { message: 'Zbyt wiele zgłoszeń. Spróbuj ponownie później.' } });
router.post('/subscriptions', mailLimiter, async (req, res) => {
  if (!config().enabled) return res.status(503).json({ message: 'Zapisy są obecnie wyłączone.' });
  try {
    const { httpStatus = 202, ...body } = await subscribe(req.body);
    return res.status(httpStatus).json(body);
  } catch { return res.status(503).json({ message: 'Nie udało się przyjąć zgłoszenia. Spróbuj ponownie później.' }); }
});
const tokenLimiter = rateLimit({ windowMs: 60000, limit: 20, standardHeaders: true, legacyHeaders: false });
for (const [action, handler] of [['confirm', confirm], ['unsubscribe', unsubscribe]]) {
  // POST only: mail scanners must not confirm or withdraw on GET/link preview.
  router.post(`/subscriptions/${action}`, tokenLimiter, async (req, res) => {
    try {
      const ok = await handler(req.body?.token);
      return res.status(ok ? 200 : 422).json({ ok, message: ok
        ? action === 'confirm' ? 'Adres został potwierdzony.' : 'Wiadomości zostały wyłączone.'
        : 'Link jest nieprawidłowy lub wygasł.' });
    } catch { return res.status(503).json({ message: 'Nie udało się obsłużyć zgłoszenia. Spróbuj ponownie.' }); }
  });
}
// Enforced even in development: this endpoint can incur provider charges.
router.post('/search', rateLimit({ windowMs: 60000, limit: 10, standardHeaders: true, legacyHeaders: false,
  message: { code: 'rate_limited', message: 'Zbyt wiele wyszukiwań. Spróbuj ponownie za minutę.' },
}), async (req, res) => {
  const started = Date.now();
  try {
    const result = await search(req.body);
    const statusCode = result.httpStatus || 200;
    // Operations metric contains no query, location, user, IP or external data.
    ApiRequestLog.create({ path: '/api/discovery/search', method: 'POST', statusCode, durationMs: Date.now() - started }).catch(() => {});
    const { httpStatus, ...body } = result;
    return res.status(statusCode).json(body);
  } catch {
    return res.status(503).json({ code: 'search_unavailable', message: 'Nie udało się wyszukać. Spróbuj ponownie lub dodaj zlecenie.' });
  }
});
module.exports = router;
