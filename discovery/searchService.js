const { randomUUID } = require('crypto');
const { config, parseSearch } = require('./config');
const { searchInternal } = require('./internalSource');
const { searchPlaces } = require('./placesSource');
const { prepareUiKitSearch } = require('./uiKitSource');
const { searchBrave } = require('./braveSource');
const { searchPartner } = require('./partnerSource');
const { rankBusinesses, linkRegistered } = require('./ranking');

function bounded(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('source_timeout')), ms);
  })]).finally(() => clearTimeout(timer));
}
function completedSource(settled) {
  const value = settled.status === 'fulfilled' ? settled.value : null;
  if (!value || !Array.isArray(value.results) || !['ok', 'empty', 'disabled', 'unavailable', 'budget_exhausted', 'client_required'].includes(value.status)) return { status: 'unavailable', results: [] };
  if (value.status === 'client_required' && (!value.request || value.renderer !== 'places_ui_kit')) return { status: 'unavailable', results: [] };
  return value;
}
async function search(input, dependencies = {}) {
  const settings = config();
  if (!settings.enabled) return { httpStatus: 503, code: 'discovery_disabled', message: 'Nowe wyszukiwanie jest obecnie wyłączone.' };
  const parsed = (dependencies.parseSearch || parseSearch)(input);
  if (parsed.error) return { httpStatus: 422, code: parsed.code || 'invalid_search', message: parsed.error };
  const started = Date.now();
  const internal = dependencies.searchInternal || searchInternal;
  const external = dependencies.searchPlaces || (settings.externalMode === 'ui_kit' ? prepareUiKitSearch : searchPlaces);
  const externalController = new AbortController();
  const execute = fn => bounded(Promise.resolve().then(() => fn(parsed, { ...settings, signal: externalController.signal })), settings.timeoutMs);
  const [a, b, c, d] = await Promise.allSettled([
    bounded(Promise.resolve().then(() => internal(parsed)), settings.timeoutMs),
    bounded(Promise.resolve().then(() => external(parsed, { ...settings, signal: externalController.signal })), settings.timeoutMs),
    execute(dependencies.searchBrave || searchBrave), execute(dependencies.searchPartner || searchPartner),
  ]);
  externalController.abort();
  const sources = {
    helpfli: a.status === 'fulfilled' && Array.isArray(a.value) ? { status: a.value.length ? 'ok' : 'empty', results: a.value } : { status: 'unavailable', results: [] },
    external: completedSource(b), brave: completedSource(c), partner: completedSource(d),
  };
  const ranked = rankBusinesses([...sources.brave.results, ...sources.partner.results]);
  const linked = linkRegistered(ranked, sources.helpfli.results);
  const businesses = linked.businesses;
  sources.helpfli.results = linked.profiles;
  // Publish only canonical, ranked external records once, not duplicate raw copies.
  for (const key of ['brave', 'partner']) sources[key] = { status: sources[key].status, attribution: sources[key].attribution };
  const resultCount = sources.helpfli.results.length + sources.external.results.length + businesses.length;
  const incomplete = ['unavailable', 'budget_exhausted'].includes(sources.helpfli.status)
    || Object.values(sources).some(s => ['unavailable', 'budget_exhausted'].includes(s.status));
  const status = sources.external.status === 'client_required' ? 'partial'
    : incomplete ? (resultCount ? 'partial' : 'failed') : resultCount ? 'ready' : 'no_results';
  return {
    searchId: randomUUID(), status, sources, businesses, resultCount, durationMs: Date.now() - started,
    criteria: { category: parsed.category.id, categoryLabel: parsed.category.label, city: parsed.city.label,
      service: parsed.service?.id || '', serviceLabel: parsed.service?.label || '',
      ...(parsed.service ? { serviceMeta: { tier: parsed.service.tier, offerOnlySuggested: parsed.service.offerOnlySuggested, b2b: parsed.service.b2b } } : {}),
      ...(parsed.city.center ? { center: parsed.city.center, radiusKm: parsed.city.radiusKm, locationAdmin: parsed.city.admin, originMode: parsed.city.originMode || 'locality' } : {}) },
    // Description stays in the browser; it is not logged, persisted or returned.
  };
}
module.exports = { search, bounded };
