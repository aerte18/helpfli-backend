const express = require('express');
const PortfolioItem = require('../models/Portfolio');
const cache = require('../utils/cache');
const router = express.Router();
const publicFields = 'provider title description category service photos beforeAfter location.city completedAt tags featured views likes createdAt updatedAt';

// Register only published, read-only portfolio data; do not activate the legacy
// social router's uploads, referrals, reviews or other write endpoints.
router.get('/:providerId', async (req, res) => {
  const { providerId } = req.params;
  const { category, service, featured } = req.query;
  const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!/^[a-f0-9]{24}$/i.test(providerId)
    || Object.keys(req.query).some(key => !['category', 'service', 'featured', 'limit', 'offset'].includes(key))
    || !Number.isInteger(limit) || limit < 1 || limit > 100
    || !Number.isInteger(offset) || offset < 0 || offset > 10000
    || [category, service].some(value => value !== undefined && (typeof value !== 'string' || value.length > 120))
    || featured !== undefined && !['true', 'false'].includes(featured)) {
    return res.status(422).json({ message: 'Nieprawidłowe parametry portfolio.' });
  }
  try {
    const cacheKey = `portfolio:${providerId}:${JSON.stringify({ category, service, featured, limit, offset })}`;
    const result = await cache.remember(cacheKey, 300, async () => {
      const query = { provider: providerId, status: 'published' };
      if (category) query.category = category;
      if (service) query.service = service;
      if (featured === 'true') query.featured = true;
      const items = await PortfolioItem.find(query).select(publicFields)
        .sort({ featured: -1, createdAt: -1 }).limit(limit).skip(offset).lean();
      const total = await PortfolioItem.countDocuments(query);
      return { items, total, pagination: { limit, offset, hasMore: total > offset + limit } };
    });
    return res.json(result);
  } catch {
    return res.status(503).json({ message: 'Nie udało się teraz pobrać portfolio.' });
  }
});

module.exports = router;
