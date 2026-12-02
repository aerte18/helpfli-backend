const { createHash, randomUUID } = require('node:crypto');
const { catalog, config, normalize, parseSearch } = require('./config');
const { detectCategories } = require('./catalog');
const { lookupLocations, readLocation, validPoint, withRadius, distanceKm } = require('./locations');
const { search, bounded } = require('./searchService');
const { prepareUiKitNearby } = require('./uiKitSource');

const notice = (status, message) => ({ status, message, businesses: [], sources: {}, resultCount: 0 });
function resolveScope(services, query) {
  const categories = catalog().categories;
  const selected = [...new Set(services)];
  if (selected.length > 1) return null; // No paid fan-out for broad/multi-service filters.
  const value = selected[0] || query;
  if (!value) return null;
  for (const category of categories) {
    const service = category.services?.find(s => s.id === value);
    if (service) return { category: category.id, service: service.id };
    if (category.id === value) return { category: category.id, service: '*' };
  }
  const hits = detectCategories(value, categories);
  return hits.length === 1 ? { category: hits[0].id, service: '' } : null;
}
function readArea(input) {
  const radiusKm = input.radiusKm === undefined ? 20 : input.radiusKm;
  if (!Number.isInteger(radiusKm) || radiusKm < 5 || radiusKm > 100 || radiusKm % 5) return null;
  if (input.bbox !== undefined && input.bbox !== null) {
    if (typeof input.bbox !== 'string' || input.bbox.length > 160) return null;
    let [south, west, north, east, extra] = input.bbox.split(',').map(Number);
    if (extra !== undefined || ![south, west, north, east].every(Number.isFinite)
      || south >= north || west >= east || south < -90 || north > 90 || west < -180 || east > 180) return null;
    south = Math.max(49, south); north = Math.min(55, north); west = Math.max(14, west); east = Math.min(24.5, east);
    if (south >= north || west >= east) return null;
    const center = { lat: Math.round((south + north) * 50) / 100, lng: Math.round((west + east) * 50) / 100 };
    if (distanceKm(center, { lat: north, lng: east }) > 100) return { tooWide: true };
    return { center, radiusKm, bounds: { south, west, north, east } };
  }
  if (input.center !== undefined && !validPoint(input.center)) return null;
  return { radiusKm, center: input.center ? { lat: Math.round(input.center.lat * 100) / 100, lng: Math.round(input.center.lng * 100) / 100 } : null };
}
async function marketplaceSearch(input, dependencies = {}) {
  if (!config().enabled) return { httpStatus: 503, ...notice('disabled', 'Wyszukiwanie zewnętrzne jest wyłączone. Profile Helpfli pozostają dostępne.') };
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || input.services !== undefined && (!Array.isArray(input.services) || input.services.length > 10 || input.services.some(s => typeof s !== 'string' || s.length > 200))
    || input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 2000)
    || input.city !== undefined && (typeof input.city !== 'string' || input.city.length > 100)
    || input.braveKey !== undefined && (typeof input.braveKey !== 'string' || !/^[a-f0-9]{64}$/.test(input.braveKey))) {
    return { httpStatus: 422, ...notice('invalid', 'Nieprawidłowe kryteria wyszukiwania.') };
  }
  const overview = !(input.services || []).length && !(input.query || '').trim();
  if (overview && process.env.DISCOVERY_EXPANDED_ENABLED !== '1') return notice('needs_service', 'Wybierz kategorię usługi. Przegląd okolicy jest obecnie wyłączony.');
  const scope = overview ? null : resolveScope(input.services || [], input.query || '');
  if (!overview && !scope) return notice('needs_service', 'Wybierz jedną usługę lub kategorię, aby uwzględnić wyniki zewnętrzne.');
  const area = readArea(input);
  if (!area) return { httpStatus: 422, ...notice('invalid_area', 'Wybierz poprawny obszar w Polsce i promień od 5 do 100 km.') };
  if (area.tooWide) return notice('zoom_in', 'Przybliż mapę, aby wyszukać firmy zewnętrzne w tym obszarze.');
  let location = input.location && readLocation(input.location.token);
  if (input.location && !location) return { httpStatus: 422, ...notice('needs_location', 'Wybierz ponownie miejscowość — poprzedni wybór wygasł.') };
  if (area.center || !location && input.city) {
    const result = await (dependencies.lookupLocations || lookupLocations)(area.center ? { point: area.center } : { query: input.city });
    if (result.httpStatus || !result.items?.length) return notice('needs_location', 'Wybierz miejscowość w filtrach lub przesuń mapę na obszar wyszukiwania.');
    const exact = area.center ? result.items : result.items.filter(x => normalize(x.label) === normalize(input.city));
    if (!area.center && exact.length !== 1) return notice('needs_location', 'Nazwa miejscowości jest niejednoznaczna. Wybierz ją w filtrach.');
    location = readLocation(exact[0]?.token);
  }
  if (!location) return notice('needs_location', 'Ustaw lokalizację w filtrach lub przybliż i przesuń mapę.');
  if (overview) {
    const settings = config();
    const city = withRadius(area.center ? { ...location, origin: area.center, originMode: area.bounds ? 'map' : 'gps' } : location, area.radiusKm);
    if (area.bounds) {
      // Nearby Search accepts a circle, not a rectangle. Cover the viewport,
      // then filter its pins against the exact applied viewport in the browser.
      city.radiusKm = Math.ceil(Math.max(...[
        [area.bounds.south, area.bounds.west], [area.bounds.south, area.bounds.east],
        [area.bounds.north, area.bounds.west], [area.bounds.north, area.bounds.east],
      ].map(([lat, lng]) => distanceKm(city.center, { lat, lng }))) * 1000) / 1000;
      city.low = { latitude: area.bounds.south, longitude: area.bounds.west };
      city.high = { latitude: area.bounds.north, longitude: area.bounds.east };
    }
    if (city.radiusKm > 50) return notice('zoom_in', 'Startowy przegląd firm obejmuje obszar do 50 km. Przybliż mapę, zmniejsz promień lub wybierz kategorię.');
    const controller = new AbortController();
    let external;
    try {
      external = await bounded(Promise.resolve().then(() => (dependencies.prepareUiKitNearby || prepareUiKitNearby)(city, { ...settings, signal: controller.signal })), settings.timeoutMs);
    } catch { external = { status: 'unavailable', results: [] }; }
    finally { controller.abort(); }
    return {
      searchId: randomUUID(), status: external.status === 'client_required' ? 'partial' : 'failed',
      sources: { helpfli: { status: 'disabled', results: [] }, external, brave: { status: 'disabled' }, partner: { status: 'disabled' } },
      businesses: [], resultCount: 0,
      criteria: { mode: 'nearby', category: '', service: '', city: city.label, center: city.center,
        radiusKm: area.radiusKm, locationAdmin: city.admin, originMode: city.originMode || 'locality' },
      locality: { label: location.label, admin: location.admin }, areaMode: area.bounds ? 'map' : 'radius',
    };
  }
  const payload = { ...scope, description: input.query || '', location: { token: require('./locations').signLocation(location) }, radiusKm: area.radiusKm };
  const parsed = parseSearch(payload);
  if (parsed.error) return { httpStatus: 422, ...notice('invalid', parsed.error) };
  if (area.center) parsed.city = withRadius({ ...location, origin: area.center, originMode: area.bounds ? 'map' : 'gps' }, area.radiusKm);
  if (area.bounds) {
    parsed.city.low = { latitude: area.bounds.south, longitude: area.bounds.west };
    parsed.city.high = { latitude: area.bounds.north, longitude: area.bounds.east };
  }
  // Only metadata is compared: no shared/persistent cache of third-party results.
  const braveKey = createHash('sha256').update(`${scope.category}:${parsed.service?.id || scope.service}:${location.id}`).digest('hex');
  const braveUnchanged = input.braveKey === braveKey;
  const result = await (dependencies.search || search)(payload, {
    parseSearch: () => parsed, searchInternal: async () => [],
    ...(braveUnchanged ? { searchBrave: async () => ({ status: 'disabled', results: [] }) } : {}),
  });
  return { ...result, braveKey, braveUnchanged, locality: { label: location.label, admin: location.admin }, areaMode: area.bounds ? 'map' : 'radius' };
}
module.exports = { marketplaceSearch, resolveScope, readArea };
