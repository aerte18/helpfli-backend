const { createHash } = require('node:crypto');
const { publicUrl } = require('./safeHttp');
const { normalize } = require('./config');
const { distanceKm } = require('./locations');
const clean = (value, max = 200) => typeof value === 'string' ? value.replace(/<[^>]*>/g, '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, max) : '';
function phone(value) {
  const raw = clean(value, 40).replace(/[\s().-]/g, '');
  if (/^[1-9]\d{8}$/.test(raw)) return `+48${raw}`;
  return /^\+[1-9]\d{7,14}$/.test(raw) ? raw : null;
}
function position(value, city) {
  const lat = Number(value?.latitude ?? value?.lat), lng = Number(value?.longitude ?? value?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 49 || lat > 55 || lng < 14 || lng > 24.5) return null;
  if (city.low && (lat < city.low.latitude || lat > city.high.latitude || lng < city.low.longitude || lng > city.high.longitude)) return null;
  if (city.center && distanceKm(city.center, { lat, lng }) > city.radiusKm) return null;
  return { lat, lng };
}
function inCity(value, city) {
  const text = ` ${normalize(value).replace(/[^a-z0-9]/g, ' ')} `;
  return [city.label, city.id, ...(city.aliases || [])].some(v => text.includes(` ${normalize(v).replace(/[^a-z0-9]/g, ' ')} `));
}
function businessFromSchema(schema, { url, city, category, source = 'website' }) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return null;
  const types = Array.isArray(schema['@type']) ? schema['@type'] : [schema['@type']];
  if (!types.some(t => /^(LocalBusiness|HomeAndConstructionBusiness|Plumber|Electrician|ProfessionalService|HousePainter|Locksmith|HVACBusiness|ComputerStore|CleaningService|MovingCompany|GeneralContractor)$/.test(t || ''))) return null;
  const address = schema.address;
  const cityText = typeof address === 'object' ? address?.addressLocality : address;
  if (!inCity(cityText, city) || !clean(schema.name)) return null;
  const point = position(schema.geo, city);
  if (city.center && schema.geo && !point) return null;
  const addressRegion = typeof address === 'object' ? clean(address?.addressRegion) : '';
  if (city.region && addressRegion && normalize(city.region) !== normalize(addressRegion)) return null;
  const website = publicUrl(schema.url || url);
  const origin = publicUrl(url);
  if (!website || !origin || website.hostname.replace(/^www\./, '') !== origin.hostname.replace(/^www\./, '')) return null;
  const addressText = typeof address === 'object' ? [address.streetAddress, address.postalCode, address.addressLocality].map(v => clean(v, 120)).filter(Boolean).join(', ') : clean(address, 300);
  return {
    source, sourceId: createHash('sha256').update(`${source}:${website.href}:${addressText}:${clean(schema.name)}`).digest('hex').slice(0, 24),
    name: clean(schema.name), website: website.href, sourceUrl: origin.href, address: addressText,
    ...(clean(schema.description, 800) ? { description: clean(schema.description, 800), descriptionKind: 'source' } : {}),
    city: city.label, category: category.label, phone: phone(schema.telephone), position: point,
    listingType: 'business', registrationStatus: 'not_linked', verified: false,
    availabilityConfirmed: false, priceConfirmed: false, sponsored: false,
    evidence: { city: !city.center || Boolean(point) || Boolean(city.region && normalize(addressRegion) === normalize(city.region)), category: category.pattern.test(normalize(`${schema.name} ${schema.description || ''} ${types.join(' ')}`))
      || Boolean(category.type && types.some(t => normalize(t) === category.type)) },
    provenance: [{ source, url: origin.href, checkedAt: new Date().toISOString() }],
  };
}
function schemasFromHtml(html) {
  const found = [];
  const input = String(html).slice(0, 262144), lower = input.toLowerCase();
  let cursor = 0;
  while (found.length < 30) {
    const start = lower.indexOf('<script', cursor); if (start < 0) break;
    const open = lower.indexOf('>', start), close = lower.indexOf('</script', open + 1);
    if (open < 0 || close < 0) break;
    cursor = close + 8;
    if (open - start > 1024 || close - open > 65536
      || !/\btype\s*=\s*["']application\/ld\+json["']/i.test(input.slice(start, open))) continue;
    try {
      const parsed = JSON.parse(input.slice(open + 1, close));
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && typeof item === 'object') found.push(...(Array.isArray(item['@graph']) ? item['@graph'] : [item]).slice(0, 30 - found.length));
      }
    } catch (_) {} // Never execute scripts or let markup become model instructions.
  }
  return found;
}
module.exports = { clean, phone, position, inCity, businessFromSchema, schemasFromHtml };
