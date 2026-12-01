const axios = require('axios');
const { reserveExternalRequest } = require('./quota');

function safeWebUrl(value, mapsOnly = false) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (mapsOnly && !(host === 'maps.google.com' || (host === 'www.google.com' && url.pathname.startsWith('/maps')))) return null;
    if (!host.includes('.') || /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || host.startsWith('[') || host.endsWith('.local')) return null;
    return url.href;
  } catch { return null; }
}
function normalizePlaces(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.error
    || (data.places !== undefined && !Array.isArray(data.places))) throw new Error('invalid_source_response');
  if (data.places === undefined) return []; // Empty repeated fields are omitted by the API.
  const seen = new Set();
  return data.places.filter(p => p && typeof p.id === 'string' && !seen.has(p.id)
    && seen.add(p.id) && p.businessStatus === 'OPERATIONAL'
    && typeof p.displayName?.text === 'string' && p.displayName.text.trim()
    && safeWebUrl(p.googleMapsUri, true))
    .slice(0, 5).map(p => ({
      source: 'google_places', sourceId: p.id, name: p.displayName.text.slice(0, 200),
      address: typeof p.formattedAddress === 'string' ? p.formattedAddress.slice(0, 400) : null,
      sourceUrl: safeWebUrl(p.googleMapsUri, true),
      attributions: (Array.isArray(p.attributions) ? p.attributions : []).map(a => ({
        name: typeof a.provider === 'string' ? a.provider.slice(0, 150) : 'Źródło danych',
        url: safeWebUrl(a.providerUri),
      })),
      // Do not turn external listings into registered providers or AI scores.
      sponsored: false, availabilityConfirmed: false, priceConfirmed: false,
    }));
}
async function searchPlaces({ category, city }, settings) {
  if (!settings.externalEnabled) return { status: 'disabled', results: [] };
  if (!await reserveExternalRequest(settings)) return { status: 'budget_exhausted', results: [] };
  if (settings.signal?.aborted) throw new Error('source_timeout');
  const response = await axios.post('https://places.googleapis.com/v1/places:searchText', {
    // Never send the client's free-text description or address to this API.
    textQuery: `${category.query} ${city.searchLabel || city.label}`, languageCode: 'pl', regionCode: 'PL', pageSize: 5,
    ...(city.low ? { locationRestriction: { rectangle: { low: city.low, high: city.high } } } : {}),
    ...(category.type ? { includedType: category.type, strictTypeFiltering: true } : {}),
  }, {
    headers: {
      'X-Goog-Api-Key': process.env.DISCOVERY_PLACES_API_KEY,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.googleMapsUri,places.businessStatus,places.attributions',
    },
    timeout: settings.timeoutMs, signal: settings.signal, maxRedirects: 0, maxContentLength: 128 * 1024,
  });
  const results = normalizePlaces(response.data);
  return { status: results.length ? 'ok' : 'empty', results };
}
module.exports = { safeWebUrl, normalizePlaces, searchPlaces };
