const { marketplaceSearch, resolveScope, readArea } = require('../../discovery/marketplaceSearch');
const { signLocation } = require('../../discovery/locations');
const saved = { ...process.env };
beforeEach(() => { process.env = { ...saved, DISCOVERY_ENABLED: '1', DISCOVERY_EXPANDED_ENABLED: '1' }; });
afterAll(() => { process.env = saved; });
const location = { id: 'simc:0961538', label: 'Nowy Targ', admin: 'MAŁOPOLSKIE', center: { lat: 49.4775, lng: 20.032 }, source: 'gus' };
function dependencies() {
  return {
    lookupLocations: jest.fn().mockResolvedValue({ items: [{ ...location, token: signLocation(location) }] }),
    search: jest.fn().mockImplementation(async (_input, deps) => ({ searchId: 'test', sources: { external: { status: 'client_required' }, brave: { status: deps.searchBrave ? 'disabled' : 'ok' } }, businesses: [], criteria: deps.parseSearch({}) })),
    prepareUiKitNearby: jest.fn().mockResolvedValue({ status: 'client_required', renderer: 'places_ui_kit', results: [], request: { kind: 'nearby', maxResultCount: 20 } }),
  };
}
test('one canonical service, real locality and viewport share the existing source broker', async () => {
  const deps = dependencies();
  const result = await marketplaceSearch({ services: ['hydraulika-naprawa-wycieku'], center: { lat: 49.4775, lng: 20.032 }, radiusKm: 20 }, deps);
  expect(result.searchId).toBe('test'); expect(result.braveKey).toMatch(/^[a-f0-9]{64}$/);
  expect(deps.lookupLocations).toHaveBeenCalledWith({ point: { lat: 49.48, lng: 20.03 } });
  expect(deps.search.mock.calls[0][1].parseSearch({}).service.id).toBe('hydraulika-naprawa-wycieku');
  expect(await deps.search.mock.calls[0][1].searchInternal()).toEqual([]);
});
test('same service and locality never repeat Brave just because map bounds changed', async () => {
  const deps = dependencies();
  const first = await marketplaceSearch({ services: ['hydraulika'], center: location.center }, deps);
  const second = await marketplaceSearch({ services: ['hydraulika'], center: location.center, bbox: '49.4,19.9,49.6,20.2', braveKey: first.braveKey }, deps);
  expect(second.braveUnchanged).toBe(true);
  expect(deps.search.mock.calls[1][1].searchBrave).toEqual(expect.any(Function));
  expect(deps.search.mock.calls[1][1].parseSearch({}).city.low).toEqual({ latitude: 49.4, longitude: 19.9 });
});
test.each([[['hydraulika', 'elektryka']]])('multi-service filter does not fan out paid calls: %j', async services => {
  const deps = dependencies(); const result = await marketplaceSearch({ services, center: location.center }, deps);
  expect(result.status).toBe('needs_service'); expect(deps.search).not.toHaveBeenCalled(); expect(deps.lookupLocations).not.toHaveBeenCalled();
});

test.each([{ services: [] }, { query: '  ' }, {}])('browse without a category uses one bounded nearby request, never Brave or the category broker: %j', async input => {
  const deps = dependencies();
  const result = await marketplaceSearch({ ...input, center: location.center }, deps);
  expect(result.criteria).toMatchObject({ mode: 'nearby', category: '', radiusKm: 20, center: { lat: 49.48, lng: 20.03 } });
  expect(result.sources.brave.status).toBe('disabled'); expect(result.businesses).toEqual([]);
  expect(deps.prepareUiKitNearby).toHaveBeenCalledTimes(1); expect(deps.search).not.toHaveBeenCalled();
  expect(result).not.toHaveProperty('braveKey');
});

test('browse can use a signed locality without another lookup; category selection returns to precise search', async () => {
  const deps = dependencies(), input = { location: { token: signLocation(location) } };
  expect((await marketplaceSearch(input, deps)).criteria.mode).toBe('nearby');
  expect(deps.lookupLocations).not.toHaveBeenCalled();
  const precise = await marketplaceSearch({ ...input, services: ['hydraulika'] }, deps);
  expect(precise.searchId).toBe('test'); expect(deps.search).toHaveBeenCalledTimes(1);
  expect(deps.prepareUiKitNearby).toHaveBeenCalledTimes(1);
});

test('a viewport browse uses one enclosing circle and exact bounds, not a search per category', async () => {
  const deps = dependencies();
  await marketplaceSearch({ bbox: '49.4,19.9,49.6,20.2' }, deps);
  const city = deps.prepareUiKitNearby.mock.calls[0][0];
  expect(city.center).toEqual({ lat: 49.5, lng: 20.05 });
  expect(city.radiusKm).toBeGreaterThan(15); expect(city.radiusKm).toBeLessThan(20);
  expect(city.low).toEqual({ latitude: 49.4, longitude: 19.9 }); expect(deps.search).not.toHaveBeenCalled();
});

test.each([{ radiusKm: 55, center: location.center }, { bbox: '49,19,50,21' }])('browse outside the supported circle fails before any paid request: %j', async input => {
  const deps = dependencies(); const result = await marketplaceSearch(input, deps);
  expect(result.status).toBe('zoom_in'); expect(deps.prepareUiKitNearby).not.toHaveBeenCalled(); expect(deps.search).not.toHaveBeenCalled();
});

test.each([{}, { center: { lat: 0, lng: 0 } }, { location: { token: 'forged' } }])('browse never searches without a valid local area: %j', async input => {
  const deps = dependencies(); const result = await marketplaceSearch(input, deps);
  expect(['invalid_area', 'needs_location']).toContain(result.status);
  expect(deps.prepareUiKitNearby).not.toHaveBeenCalled(); expect(deps.search).not.toHaveBeenCalled();
});

test('browse reports quota exhaustion and source failure without leaking errors or using another paid source', async () => {
  const deps = dependencies(); deps.prepareUiKitNearby.mockResolvedValue({ status: 'budget_exhausted', results: [] });
  expect((await marketplaceSearch({ center: location.center }, deps)).sources.external.status).toBe('budget_exhausted');
  deps.prepareUiKitNearby.mockRejectedValue(new Error('private upstream details'));
  const result = await marketplaceSearch({ center: location.center }, deps);
  expect(result.sources.external.status).toBe('unavailable'); expect(JSON.stringify(result)).not.toContain('private');
  expect(deps.search).not.toHaveBeenCalled();
});

test('turning off expanded locations also disables category-free browsing before any lookup or quota reservation', async () => {
  process.env.DISCOVERY_EXPANDED_ENABLED = '0';
  const deps = dependencies();
  expect((await marketplaceSearch({ center: location.center }, deps)).status).toBe('needs_service');
  expect(deps.prepareUiKitNearby).not.toHaveBeenCalled(); expect(deps.lookupLocations).not.toHaveBeenCalled();
});
test.each([{ query: { $ne: null } }, { services: [42] }, { services: 'hydraulika' }, { city: [] }, { braveKey: 'forged' }])('invalid request never reaches a source: %j', async input => {
  const deps = dependencies(); expect((await marketplaceSearch(input, deps)).httpStatus).toBe(422); expect(deps.search).not.toHaveBeenCalled();
});
test.each([{ lat: 0, lng: 0 }, { lat: 49, lng: '20' }, { lat: 500, lng: 20 }])('invalid map/GPS point fails closed: %j', async center => {
  const deps = dependencies(); expect((await marketplaceSearch({ services: ['hydraulika'], center }, deps)).httpStatus).toBe(422); expect(deps.search).not.toHaveBeenCalled();
});
test('wide map never creates a paid national search; border viewport is clipped to Poland', async () => {
  const deps = dependencies(); expect((await marketplaceSearch({ services: ['hydraulika'], bbox: '48,12,56,26' }, deps)).status).toBe('zoom_in');
  expect(deps.search).not.toHaveBeenCalled(); expect(readArea({ bbox: '48.95,19.9,49.2,20.2' }).bounds.south).toBe(49);
});
test('ambiguous free-typed town never silently selects the first result', async () => {
  const deps = dependencies(); deps.lookupLocations.mockResolvedValue({ items: [location, location].map((x,i) => ({ ...x, id: `simc:000000${i}`, token: signLocation(x) })) });
  expect((await marketplaceSearch({ services: ['hydraulika'], city: 'Nowy Targ' }, deps)).status).toBe('needs_location'); expect(deps.search).not.toHaveBeenCalled();
});
test('location provider outage cannot fall back to Warsaw', async () => {
  const deps = dependencies(); deps.lookupLocations.mockResolvedValue({ httpStatus: 503, items: [] });
  expect((await marketplaceSearch({ services: ['hydraulika'], center: location.center }, deps)).status).toBe('needs_location'); expect(deps.search).not.toHaveBeenCalled();
});
test('legacy service alias resolves without sending free text to the source query', () => {
  expect(resolveScope(['hydraulik'], '')).toEqual({ category: 'hydraulika', service: '' });
  expect(resolveScope([], 'Jan Kowalski, 123456789')).toBeNull();
});
test('all supported slider steps work, and strings do not become radii', async () => {
  const deps = dependencies();
  expect((await marketplaceSearch({ services: ['hydraulika'], location: { token: signLocation(location) }, radiusKm: 15 }, deps)).searchId).toBe('test');
  expect((await marketplaceSearch({ services: ['hydraulika'], center: location.center, radiusKm: '20' }, deps)).httpStatus).toBe(422);
});
