const { catalog, publicConfig, parseSearch } = require('../../discovery/config');
const canonical = require('../../data/services_catalog.json');
const categories = require('../../data/categories_pl.json');
const { signLocation, readLocation, withRadius, distanceKm } = require('../../discovery/locations');
const { assist } = require('../../discovery/assistant');
const saved = { ...process.env };
beforeEach(() => { process.env = { ...saved, DISCOVERY_ENABLED: '1', DISCOVERY_EXPANDED_ENABLED: '1', DISCOVERY_AI_ENABLED: '0' }; });
afterAll(() => { process.env = saved; });
const town = { id: 'simc:0961538', label: 'Nowy Targ', admin: 'Nowy Targ, nowotarski, MAŁOPOLSKIE',
  searchLabel: 'Nowy Targ, MAŁOPOLSKIE', aliases: ['Nowy Targ'], source: 'gus', center: { lat: 49.477516538, lng: 20.032081027 } };
test('one complete canonical taxonomy: 33 categories, 228 unique leaf slugs, no divergent AGD alias', () => {
  const config = publicConfig();
  expect(config.categories.map(c => c.id)).toEqual(categories.map(c => c.id));
  expect(config.categories.flatMap(c => c.services.map(s => s.id)).sort()).toEqual(canonical.map(s => s.slug).sort());
  expect(new Set(config.categories.flatMap(c => c.services.map(s => s.id))).size).toBe(228);
  expect(config.locationsEnabled).toBe(true);
  expect(JSON.stringify(config)).not.toContain('pattern');
});
test.each(canonical)('every leaf is selectable and becomes the exact internal and external service: $slug', service => {
  const parsed = parseSearch({ category: service.parent_slug, service: service.slug, location: { token: signLocation(town) }, radiusKm: 20 });
  expect(parsed.error).toBeUndefined();
  expect(parsed.category.slug).toBe(service.slug);
  expect(parsed.category.query).toContain(service.name_pl);
  expect(parsed.service.id).toBe(service.slug);
  expect(parsed.city.label).toBe('Nowy Targ');
  expect(parsed.city.center).toEqual(town.center);
});
test('legacy AGD input maps to the canonical AGD/RTV category without losing TV services', () => {
  expect(parseSearch({ category: 'agd', city: 'Warszawa' }).category.id).toBe('agd-rtv');
  expect(catalog().categories.find(c => c.id === 'agd-rtv').services.some(s => /rtv/i.test(s.label))).toBe(true);
});
test.each([{}, [], { $ne: null }, 'forged', `${signLocation(town)}x`])('untrusted location selection cannot become coordinates: %#', token => {
  expect(parseSearch({ category: 'hydraulika', location: { token } }).code).toBe('location_required');
});
test('tokens expire and cannot be changed or confused with other signed application data', () => {
  expect(readLocation(signLocation(town))).toMatchObject(town);
  expect(readLocation(signLocation(town, Date.now() - 4000000))).toBeNull();
  const [body, mac] = signLocation(town).split('.');
  const data = JSON.parse(Buffer.from(body, 'base64url').toString()); data.center.lat = 54;
  expect(readLocation(`${Buffer.from(JSON.stringify(data)).toString('base64url')}.${mac}`)).toBeNull();
});
test.each([0, -1, 200, '20', null, { $gt: 1 }])('invalid radius is not silently replaced or expanded: %#', radiusKm => {
  expect(parseSearch({ category: 'hydraulika', location: { token: signLocation(town) }, radiusKm }).code).toBe('invalid_radius');
});
test('cross-category service, arbitrary service and free typed unknown locality are rejected', () => {
  expect(parseSearch({ category: 'elektryka', service: 'hydraulika-naprawa-wycieku', city: 'Warszawa' }).code).toBe('invalid_service');
  expect(parseSearch({ service: 'invented-service', city: 'Warszawa' }).code).toBe('invalid_service');
  expect(parseSearch({ category: 'hydraulika', city: 'Nowy Targ' }).error).toBeTruthy();
});
test('bounding rectangle encloses a real radius, without inventing city coordinates', () => {
  const area = withRadius(town, 20);
  expect(area.low.latitude).toBeLessThan(town.center.lat); expect(area.high.longitude).toBeGreaterThan(town.center.lng);
  expect(distanceKm(town.center, town.center)).toBe(0);
  expect(distanceKm(town.center, { lat: 50, lng: 20 })).toBeGreaterThan(50);
});
test('assistant recognizes exact uncommon services from the shared catalog and keeps a chosen small town', async () => {
  const sample = canonical.find(s => s.slug.startsWith('prawo-biznes-') && /Notariusz/.test(s.name_pl));
  const response = await assist({ messages: [{ role: 'user', content: sample.name_pl }], location: { token: signLocation(town) } });
  expect(response).toMatchObject({ ready: true, criteria: { category: sample.parent_slug, service: sample.slug, city: 'Nowy Targ' } });
});
test('assistant asks for a real choice on an unknown/changed locality instead of reusing Warsaw or old coordinates', async () => {
  const response = await assist({ messages: [{ role: 'user', content: 'Hydraulik w Warszawie' }, { role: 'user', content: 'w Wieliczce' }], location: { token: signLocation(town) } });
  expect(response.ready).toBe(false); expect(response.needs).toContain('city'); expect(response.locationQuery).toBe('Wieliczce');
  expect(response.criteria).not.toHaveProperty('location');
});
test('repair is never silently selected for appliance installation or air-conditioning service', () => {
  const connection = parseSearch({ description: 'Podłączenie pralki', city: 'Warszawa' });
  expect(connection.category.id).toBe('hydraulika');
  expect(connection.service.id).toMatch(/podlaczenie/);
  const climate = parseSearch({ category: 'klimatyzacja-ogrzewanie', description: 'Serwis klimatyzacji', city: 'Warszawa' });
  expect(climate.service?.id || '').not.toMatch(/montaz/);
});
test('negative city correction does not keep the negated known city', async () => {
  const response = await assist({ messages: [{ role: 'user', content: 'Hydraulik w Warszawie' }, { role: 'user', content: 'Nie Warszawa, tylko Wieliczka' }] });
  expect(response.ready).toBe(false); expect(response.criteria.city).toBe(''); expect(response.locationQuery).toBe('Wieliczka');
});
test('a manually selected service survives a city-only reply but incompatible later service intent clears it', async () => {
  const kept = await assist({ messages: [{ role: 'user', content: 'Naprawa pralki' }, { role: 'user', content: 'w Krakowie' }],
    category: 'agd-rtv', service: 'agd-rtv-naprawa-rtv' });
  expect(kept.criteria.service).toBe('agd-rtv-naprawa-rtv');
  const changed = await assist({ messages: [{ role: 'user', content: 'Montaż klimatyzacji' }, { role: 'user', content: 'Serwis klimatyzacji' }],
    category: 'klimatyzacja-ogrzewanie', service: 'klimatyzacja-ogrzewanie-montaz-klimatyzacji', city: 'warszawa' });
  expect(changed.criteria.service).not.toBe('klimatyzacja-ogrzewanie-montaz-klimatyzacji');
});
test('explicit whole-category search is not silently narrowed by the description', () => {
  const parsed = parseSearch({ category: 'agd-rtv', service: '*', description: 'Pralka nie działa', city: 'Warszawa' });
  expect(parsed.service).toBeNull(); expect(parsed.category.slug).toBeUndefined();
});

test('a broken machine is not silently interpreted as equipment rental', async () => {
  const description = 'Maszyna myjaca talerze zatrzymuje sie z woda w srodku. Potrzebuje naprawy w Warszawie.';
  const classify = jest.fn().mockResolvedValue({ category: 'agd-rtv', service: 'agd-rtv-naprawa-agd', city: 'warszawa' });
  const response = await assist({ messages: [{ role: 'user', content: description }] }, { classify });
  expect(classify).toHaveBeenCalledTimes(1);
  expect(response).toMatchObject({ mode: 'model', ready: true, criteria: { category: 'agd-rtv', service: 'agd-rtv-naprawa-agd' } });
});

test.each(['Naprawa maszyny', 'Serwis samochodu', 'Naprawa narzedzi ogrodowych'])(
  'equipment nouns alone do not imply rental: %s', description => {
    const { detectCategories } = require('../../discovery/catalog');
    expect(detectCategories(description, catalog().categories).map(c => c.id)).not.toContain('wynajem');
  },
);

test('actual rental requests and explicit manual rental choices remain supported', () => {
  expect(parseSearch({ description: 'Wynajem maszyn budowlanych', city: 'Warszawa' }).service?.id).toBe('wynajem-wynajem-maszyn-budowlanych');
  expect(parseSearch({ description: 'Chce wypozyczyc przyczepe', city: 'Warszawa' }).category.id).toBe('wynajem');
  expect(parseSearch({ category: 'wynajem', description: 'Maszyna budowlana', city: 'Warszawa' }).service?.id).toBe('wynajem-wynajem-maszyn-budowlanych');
});

test('category word stems do not match inside unrelated words', () => {
  const { detectCategories } = require('../../discovery/catalog');
  expect(detectCategories('Potrzebuje naprawy', catalog().categories).map(c => c.id)).not.toContain('prawo-biznes');
  expect(detectCategories('Transport mebli', catalog().categories).map(c => c.id)).not.toContain('sport-rekreacja');
  expect(detectCategories('Porada prawna', catalog().categories).map(c => c.id)).toContain('prawo-biznes');
});
test('a confirmed small locality does not cause a pointless paid model call for missing top-30 city ID', async () => {
  const classify = jest.fn();
  const response = await assist({ messages: [{ role: 'user', content: 'Hydraulik' }], location: { token: signLocation(town) } }, { classify });
  expect(response.ready).toBe(true); expect(classify).not.toHaveBeenCalled();
});
test('ordinary requests for help do not become 24/7 emergency service', async () => {
  const classify = jest.fn().mockResolvedValue(null);
  const response = await assist({ messages: [{ role: 'user', content: 'Szukam pomocy w Warszawie' }] }, { classify });
  expect(response.criteria.category).not.toBe('pomoc-24-7');
  expect(response.ready).toBe(false); expect(classify).toHaveBeenCalled();
});
