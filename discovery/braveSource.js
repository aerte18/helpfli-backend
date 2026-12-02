const { createHash } = require('node:crypto');
const { safeGet, publicUrl } = require('./safeHttp');
const { clean, inCity, businessFromSchema } = require('./businessData');
const { normalize } = require('./config');
const { sourceSettings, reserveSource } = require('./sourceSettings');
const { enrichWebsite } = require('./websiteSource');
const { classifyWebResult } = require('./webResultType');
function normalizeBrave(data, criteria) {
  if (!data || !Array.isArray(data.web?.results)) throw new Error('invalid_web_search_response');
  return data.web.results.slice(0, 10).flatMap(item => {
    const url = publicUrl(item.url);
    if (!url || !clean(item.title) || /(^|\.)(google|facebook|instagram|youtube|tiktok|bing)\./i.test(url.hostname)) return [];
    const listingType = classifyWebResult(url, clean(item.title));
    const schemas = listingType === 'web_result' ? (Array.isArray(item.schemas) ? item.schemas : []).slice(0, 20) : [];
    const businesses = schemas.map(s => businessFromSchema(s, { ...criteria, url: url.href, source: 'brave' })).filter(Boolean);
    if (businesses.length === 1) return [businesses[0]];
    const title = clean(item.title), snippet = clean(item.description, 400);
    // A search hit is not yet a verified business. Do not invent phone/address/geo.
    if (!inCity(`${title} ${snippet}`, criteria.city)) return [];
    return [{
      source: 'brave', sourceId: createHash('sha256').update(url.href).digest('hex').slice(0, 24),
      name: title, sourceUrl: url.href, website: url.href, city: criteria.city.label, category: criteria.category.label,
      ...(snippet ? { description: snippet, descriptionKind: 'search_excerpt' } : {}),
      listingType, registrationStatus: 'not_linked', verified: false,
      position: null, phone: null, address: null, availabilityConfirmed: false, priceConfirmed: false, sponsored: false,
      evidence: { city: !criteria.city.center || Boolean(criteria.city.region && normalize(`${title} ${snippet}`).includes(normalize(criteria.city.region))), category: criteria.category.pattern.test(normalize(`${title} ${snippet}`)) },
      provenance: [{ source: 'brave', url: url.href, checkedAt: new Date().toISOString() }],
    }];
  });
}
async function searchBrave(criteria, settings, dependencies = {}) {
  const config = sourceSettings('brave');
  if (!config.enabled || !process.env.DISCOVERY_BRAVE_API_KEY) return { status: 'disabled', results: [] };
  if (!await reserveSource('brave', config)) return { status: 'budget_exhausted', results: [] };
  const query = new URLSearchParams({ q: `${criteria.category.query} ${criteria.city.searchLabel || criteria.city.label} usługi`, country: 'PL', search_lang: 'pl', count: '10', safesearch: 'strict', text_decorations: 'false' });
  const response = await (dependencies.get || safeGet)(`https://api.search.brave.com/res/v1/web/search?${query}`, {
    allowedHosts: ['api.search.brave.com'], signal: settings.signal, timeoutMs: settings.timeoutMs,
    headers: { 'X-Subscription-Token': process.env.DISCOVERY_BRAVE_API_KEY, Accept: 'application/json' },
  });
  if (response.status !== 200 || !response.contentType.includes('application/json')) throw new Error('web_search_unavailable');
  const results = normalizeBrave(JSON.parse(response.body), criteria);
  // At most two explicitly approved domains per search; no recursive crawling.
  const enriched = await Promise.all(results.slice(0, 2).map(r => ['directory', 'article', 'job_listing'].includes(r.listingType) ? r : enrichWebsite(r, criteria, settings.signal, dependencies)));
  return { status: results.length ? 'ok' : 'empty', results: [...enriched, ...results.slice(2)], attribution: 'Wyszukiwanie sieciowe: Brave Search' };
}
module.exports = { searchBrave, normalizeBrave };
