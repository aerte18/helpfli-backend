const { safeGet, publicUrl } = require('./safeHttp');
const { sourceSettings, reserveSource } = require('./sourceSettings');
const { businessFromSchema, clean } = require('./businessData');
async function searchPartner(criteria, settings, dependencies = {}) {
  const config = sourceSettings('partner');
  const endpoint = publicUrl(process.env.DISCOVERY_PARTNER_URL);
  if (!config.enabled || !endpoint || !process.env.DISCOVERY_PARTNER_ATTRIBUTION) return { status: 'disabled', results: [] };
  if (!await reserveSource('partner', config)) return { status: 'budget_exhausted', results: [] };
  const response = await (dependencies.get || safeGet)(endpoint.href, {
    allowedHosts: [endpoint.hostname], signal: settings.signal, timeoutMs: settings.timeoutMs,
    headers: process.env.DISCOVERY_PARTNER_TOKEN ? { Authorization: `Bearer ${process.env.DISCOVERY_PARTNER_TOKEN}` } : {},
  });
  if (response.status !== 200 || !response.contentType.includes('application/json')) throw new Error('partner_unavailable');
  const data = JSON.parse(response.body);
  if (!Array.isArray(data.businesses) || data.businesses.length > 200) throw new Error('invalid_partner_feed');
  const attribution = clean(process.env.DISCOVERY_PARTNER_ATTRIBUTION);
  const results = data.businesses.filter(b => b && Array.isArray(b.categories) && b.categories.includes(criteria.category.id)
    && (!criteria.service || Array.isArray(b.services) && b.services.includes(criteria.service.id)))
    .map(b => businessFromSchema(b, { ...criteria, url: b.url, source: 'partner' })).filter(Boolean).slice(0, 10)
    .map(b => ({ ...b, evidence: { ...b.evidence, category: true }, attribution }));
  return { status: results.length ? 'ok' : 'empty', results, attribution };
}
module.exports = { searchPartner };
