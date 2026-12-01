const { reserveExternalRequest } = require('./quota');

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
module.exports = { prepareUiKitSearch };
