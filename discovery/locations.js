const crypto = require('node:crypto');
const { safeGet } = require('./safeHttp');
const fallbackSecret = crypto.randomBytes(32);
const cache = new Map(), pending = new Map();
let windowStart = 0, requests = 0;
const ATTRIBUTION = 'Źródło lokalizacji: GUS, Portal Geostatystyczny (dane referencyjne PRG/PRNG).';
const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l').toLowerCase().trim();
const validPoint = p => typeof p?.lat === 'number' && typeof p?.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= 49 && p.lat <= 55 && p.lng >= 14 && p.lng <= 24.5;
function secret() { return process.env.DISCOVERY_LOCATION_SECRET || process.env.JWT_SECRET || fallbackSecret; }
function signLocation(location, now = Date.now()) {
  const data = Buffer.from(JSON.stringify({ ...location, exp: now + 3600000 })).toString('base64url');
  const mac = crypto.createHmac('sha256', secret()).update(`discovery-location:${data}`).digest('base64url');
  return `${data}.${mac}`;
}
function readLocation(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 2400) return null;
  const [data, mac, extra] = token.split('.');
  if (!data || !mac || extra) return null;
  const expected = crypto.createHmac('sha256', secret()).update(`discovery-location:${data}`).digest();
  let actual, value;
  try { actual = Buffer.from(mac, 'base64url'); value = JSON.parse(Buffer.from(data, 'base64url').toString()); } catch { return null; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected) || !validPoint(value.center)
    || value.origin !== undefined && (!validPoint(value.origin) || distanceKm(value.origin, value.center) > 31)
    || !Number.isFinite(value.exp) || value.exp <= now || value.exp > now + 3900000
    || typeof value.label !== 'string' || !value.label || value.label.length > 120 || typeof value.id !== 'string') return null;
  const { exp, ...location } = value;
  return location;
}
function distanceKm(a, b) {
  const rad = n => n * Math.PI / 180;
  const x = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(Math.max(0, 1 - x)));
}
function withRadius(location, radiusKm = 20) {
  const center = location.origin || location.center;
  const latDelta = radiusKm / 111.2, lngDelta = radiusKm / (111.2 * Math.cos(center.lat * Math.PI / 180));
  return { ...location, center, ...(location.origin ? { localityCenter: location.center } : {}), radiusKm,
    low: { latitude: Math.max(49, center.lat - latDelta), longitude: Math.max(14, center.lng - lngDelta) },
    high: { latitude: Math.min(55, center.lat + latDelta), longitude: Math.min(24.5, center.lng + lngDelta) } };
}
function normalizeLocations(data) {
  if (!data || !Array.isArray(data.features)) throw new Error('invalid_locations');
  const seen = new Set();
  return data.features.slice(0, 50).flatMap(f => {
    const p = f?.properties || {}, coords = f?.geometry?.coordinates;
    const center = { lat: coords?.[1], lng: coords?.[0] };
    const label = p.miejsc_nazwa, simc = p.miejsc_idTERYT;
    if (f?.geometry?.type !== 'Point' || !validPoint(center) || typeof label !== 'string' || !/^[\p{L} .’'()-]{2,120}$/u.test(label)
      || !/^\d{7}$/.test(simc || '') || seen.has(simc)) return [];
    seen.add(simc);
    const admin = [p.gm_nazwa, p.pow_nazwa, p.woj_nazwa].filter(v => typeof v === 'string').map(v => v.slice(0, 100));
    return [{ id: `simc:${simc}`, label, aliases: [label], center,
      admin: admin.join(', '), region: typeof p.woj_nazwa === 'string' ? p.woj_nazwa.slice(0, 100) : '',
      searchLabel: [label, p.woj_nazwa].filter(Boolean).join(', '), source: 'gus' }];
  });
}
async function lookupLocations(input, dependencies = {}) {
  const q = typeof input?.query === 'string' ? input.query.trim() : '';
  const point = input?.point;
  if (point && !validPoint(point)) return { httpStatus: 422, message: 'Wybierz lokalizację w Polsce.' };
  if (!point && (!/^[\p{L} .’'()-]{2,100}$/u.test(q))) return { httpStatus: 422, message: 'Podaj nazwę miejscowości, bez ulicy, numeru i danych kontaktowych.' };
  // GPS is explicitly requested; only a coarse bounding box leaves Helpfli.
  const rounded = point ? { lat: Math.round(point.lat * 100) / 100, lng: Math.round(point.lng * 100) / 100 } : null;
  const params = new URLSearchParams({ q, idx: 'msc', cnt: '40', offs: '0', useExtSvc: 'false' });
  if (rounded) {
    const box = withRadius({ center: rounded }, 0.75);
    params.set('bbox', `${box.low.longitude},${box.low.latitude},${box.high.longitude},${box.high.latitude}`); params.set('bboxm', 'soft');
  }
  const endpoint = point ? 'qn' : 'qq';
  const key = `${endpoint}:${params}`;
  const now = dependencies.now?.() || Date.now();
  const cached = cache.get(key);
  const publish = items => ({ items: items.map(item => {
    // Keep the real registry center distinct from the coarse GPS search origin.
    // Only public locality records enter the cache, never this per-request origin.
    const selected = rounded ? { ...item, origin: rounded, originMode: 'gps' } : item;
    return { ...selected, token: signLocation(selected) };
  }), attribution: ATTRIBUTION });
  if (cached?.expires > now) return publish(cached.items);
  if (pending.has(key)) return publish(await pending.get(key));
  if (now - windowStart >= 60000) { windowStart = now; requests = 0; }
  if (requests >= 60 || pending.size >= 3) return { httpStatus: 429, message: 'Wyszukiwanie miejscowości jest zajęte. Spróbuj za chwilę.' };
  requests++;
  const operation = (async () => {
    const response = await (dependencies.get || safeGet)(`https://geo.stat.gov.pl/api/fts/ref/${endpoint}?${params}`, {
      allowedHosts: ['geo.stat.gov.pl'], timeoutMs: 4500, maxBytes: 524288,
    });
    if (response.status !== 200 || !response.contentType.includes('application/json')) throw new Error('locations_unavailable');
    let items = normalizeLocations(JSON.parse(response.body));
    if (point) { items = items.filter(item => distanceKm(point, item.center) <= 30); items.sort((a, b) => distanceKm(point, a.center) - distanceKm(point, b.center)); }
    else items.sort((a, b) => Number(normalize(b.label) === normalize(q)) - Number(normalize(a.label) === normalize(q)));
    items = items.slice(0, 10);
    if (cache.size >= 500) cache.delete(cache.keys().next().value);
    cache.set(key, { items, expires: now + 900000 });
    return items;
  })();
  pending.set(key, operation);
  try { return publish(await operation); } finally { pending.delete(key); }
}
module.exports = { lookupLocations, normalizeLocations, readLocation, signLocation, validPoint, withRadius, distanceKm, ATTRIBUTION };
