const { reserveExternalRequest } = require('./quota');

// Only supported Nearby Search types (Table A), not all establishments or shops.
// Services without a Google type remain available through category text search.
const NEARBY_TYPES = Object.freeze([
  'plumber', 'electrician', 'locksmith', 'painter', 'roofing_contractor',
  'moving_company', 'car_repair', 'pet_care', 'veterinary_care',
  'lawyer', 'real_estate_agency', 'courier_service',
]);

async function prepareUiKitNearby(city, settings) {
  if (!settings.externalEnabled || settings.externalMode !== 'ui_kit') return { status: 'disabled', results: [] };
  if (!await reserveExternalRequest(settings)) return { status: 'budget_exhausted', results: [] };
  if (settings.signal?.aborted) throw new Error('source_timeout');
  return {
    status: 'client_required', results: [], renderer: 'places_ui_kit',
    request: {
      kind: 'nearby', includedTypes: [...NEARBY_TYPES], maxResultCount: 20,
      center: city.center, radiusKm: city.radiusKm,
      locationRestriction: { south: city.low.latitude, west: city.low.longitude, north: city.high.latitude, east: city.high.longitude },
    },
  };
}

// EEA map integration: Google content is rendered by Places UI Kit in-browser,
// never copied from REST Places cards onto Leaflet. No free text or PII leaves us.
async function prepareUiKitSearch({ category, city }, settings) {
  if (!settings.externalEnabled) return { status: 'disabled', results: [] };
  if (!await reserveExternalRequest(settings)) return { status: 'budget_exhausted', results: [] };
  if (settings.signal?.aborted) throw new Error('source_timeout');
  return {
    status: 'client_required', results: [], renderer: 'places_ui_kit',
    request: {
      textQuery: `${category.query} ${city.searchLabel || city.label}`, maxResultCount: 5,
      ...(city.center ? { center: city.center, radiusKm: city.radiusKm } : {}),
      ...(city.low ? { locationRestriction: { south: city.low.latitude, west: city.low.longitude, north: city.high.latitude, east: city.high.longitude } } : {}),
    },
  };
}
module.exports = { prepareUiKitSearch, prepareUiKitNearby, NEARBY_TYPES };
