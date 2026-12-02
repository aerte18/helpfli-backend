'use strict';

const CATEGORIES = Object.freeze([
  { id: 'hydraulika', label: 'Hydraulika', query: 'hydraulik', type: 'plumber', pattern: /hydraul|wyciek|ciekn|kran|zlew|kanaliz|odplyw/ },
  { id: 'elektryka', label: 'Elektryka', query: 'elektryk', type: 'electrician', pattern: /elektry|gniazdk|bezpiecznik|oswietleni|zwarci/ },
  { id: 'agd', label: 'Naprawa AGD', slug: 'agd-rtv-naprawa-agd', query: 'serwis naprawa AGD', pattern: /\bagd\b|pralk|zmywark|lodowk|piekarnik/ },
]);
const CITY = Object.freeze({ id: 'warszawa', label: 'Warszawa', aliases: ['warszawa', 'warszawie', 'warszawy', 'warsaw'], low: { latitude: 52.09, longitude: 20.85 }, high: { latitude: 52.37, longitude: 21.28 } });
function catalog() {
  if (process.env.DISCOVERY_EXPANDED_ENABLED !== '1') return { categories: CATEGORIES, cities: [CITY] };
  const { expandedCategories, expandedCities } = require('./catalog');
  return { categories: expandedCategories(CATEGORIES), cities: expandedCities(CITY) };
}
function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase().trim();
}
function positiveInt(value, fallback = 0, cap = 10000) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? Math.min(n, cap) : fallback;
}
function config() {
  const enabled = process.env.DISCOVERY_ENABLED === '1';
  const dailyLimit = positiveInt(process.env.DISCOVERY_EXTERNAL_DAILY_LIMIT);
  const monthlyLimit = positiveInt(process.env.DISCOVERY_EXTERNAL_MONTHLY_LIMIT);
  const externalMode = process.env.DISCOVERY_EXTERNAL_MODE === 'ui_kit' ? 'ui_kit' : 'places_api';
  return {
    enabled, dailyLimit, monthlyLimit, externalMode,
    externalEnabled: enabled && process.env.DISCOVERY_EXTERNAL_ENABLED === '1'
      && process.env.DISCOVERY_PLACES_TERMS_REVIEWED === '1'
      && (externalMode === 'ui_kit' || Boolean(process.env.DISCOVERY_PLACES_API_KEY)) && dailyLimit > 0 && monthlyLimit > 0,
    timeoutMs: positiveInt(process.env.DISCOVERY_SOURCE_TIMEOUT_MS, 6000, 8000),
  };
}
function publicConfig() {
  const c = config();
  const { mailConfig, CONSENT_TEXT, CONSENT_VERSION } = require('./subscriptions');
  return { enabled: c.enabled, externalEnabled: c.externalEnabled, externalMode: c.externalMode,
    expanded: process.env.DISCOVERY_EXPANDED_ENABLED === '1',
    mail: { enabled: c.enabled && mailConfig().enabled, consentText: CONSENT_TEXT, consentVersion: CONSENT_VERSION },
    locationsEnabled: process.env.DISCOVERY_EXPANDED_ENABLED === '1',
    radiusOptions: [5, 10, 20, 50, 100],
    cities: catalog().cities.map(({ id, label }) => ({ id, label })), categories: catalog().categories.map(({ id, label, services }) => ({ id, label,
      ...(services ? { services: services.map(({ id, label, tier, offerOnlySuggested, b2b }) => ({ id, label, tier, offerOnlySuggested, b2b })) } : {}) })) };
}
function parseSearch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Nieprawidłowe wyszukiwanie.' };
  const { description = '', category = '', city = '', service = '', location, radiusKm } = input;
  if (typeof description !== 'string' || description.length > 2000 || typeof category !== 'string' || typeof city !== 'string'
    || city.length > 120 || typeof service !== 'string' || service.length > 200) {
    return { error: 'Podaj opis do 2000 znaków, kategorię i miasto.' };
  }
  const available = catalog();
  let foundCity = available.cities.find(c => [c.id, c.label, ...(c.aliases || [])].some(v => normalize(v) === normalize(city)));
  if (location !== undefined) {
    const { readLocation, withRadius } = require('./locations');
    const selected = process.env.DISCOVERY_EXPANDED_ENABLED === '1' && readLocation(location?.token);
    if (!selected) return { error: 'Wybierz ponownie miejscowość z podpowiedzi — wybór wygasł lub jest nieprawidłowy.', code: 'location_required' };
    const radius = radiusKm === undefined ? 20 : radiusKm;
    if (!Number.isInteger(radius) || radius < 5 || radius > 100 || radius % 5) return { error: 'Wybierz promień od 5 do 100 km, co 5 km.', code: 'invalid_radius' };
    foundCity = withRadius(selected, radius);
  } else if (radiusKm !== undefined) return { error: 'Dla wyszukiwania w promieniu wybierz miejscowość z podpowiedzi.', code: 'location_required' };
  if (!foundCity) return { error: 'Wybierz miasto z listy obsługiwanych lokalizacji.', code: 'outside_pilot' };
  const canonicalCategory = category === 'agd' && process.env.DISCOVERY_EXPANDED_ENABLED === '1' ? 'agd-rtv' : category;
  const selectedService = service && service !== '*' ? available.categories.flatMap(c => (c.services || []).map(s => ({ service: s, category: c }))).find(s => s.service.id === service) : null;
  if (service && service !== '*' && (!selectedService || canonicalCategory && selectedService.category.id !== canonicalCategory)) return { error: 'Wybrana usługa nie należy do tej kategorii.', code: 'invalid_service' };
  const matches = selectedService ? [selectedService.category] : canonicalCategory ? available.categories.filter(c => c.id === canonicalCategory) : require('./catalog').detectCategories(description, available.categories);
  if (matches.length !== 1) return { error: process.env.DISCOVERY_EXPANDED_ENABLED === '1' ? 'Wybierz jedną kategorię usługi z listy. Złożone potrzeby możesz wyszukać osobno.' : 'Wybierz jedną kategorię usługi: hydraulika, elektryka lub naprawa AGD.', code: 'category_required' };
  const inferred = selectedService?.service || (!service ? require('./catalog').inferService(description, matches[0]) : null);
  return { category: { ...matches[0], ...(inferred ? { slug: inferred.id, query: inferred.query, pattern: inferred.pattern } : {}) },
    service: inferred || null, city: foundCity, description: description.trim() };
}
module.exports = { CATEGORIES, CITY, catalog, normalize, positiveInt, config, publicConfig, parseSearch };
