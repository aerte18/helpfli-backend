jest.mock('../../discovery/internalSource', () => ({ searchInternal: jest.fn() }));
jest.mock('../../discovery/placesSource', () => ({ searchPlaces: jest.fn() }));
jest.mock('../../discovery/quota', () => ({ reserveExternalRequest: jest.fn() }));
const { search } = require('../../discovery/searchService');
const { parseSearch, publicConfig, config } = require('../../discovery/config');
const originalEnv = { ...process.env };
beforeEach(() => { process.env = { ...originalEnv, DISCOVERY_ENABLED: '1', DISCOVERY_EXTERNAL_ENABLED: '0', DISCOVERY_EXTERNAL_MODE: 'places_api' }; });
afterAll(() => { process.env = originalEnv; });
const input = { description: 'Cieknie kran', city: 'Warszawa' };
const internal = jest.fn(async () => [{ providerId: '1', name: 'Firma' }]);
const external = jest.fn(async () => ({ status: 'disabled', results: [] }));
const deps = { searchInternal: internal, searchPlaces: external };
beforeEach(() => jest.clearAllMocks());

test.each([
  ['Cieknie kran', 'hydraulika'], ['Elektryk do gniazdka', 'elektryka'],
  ['Naprawa pralki', 'agd'], ['Naprawa lodówki', 'agd'],
])('recognizes pilot request %s', (description, category) => {
  expect(parseSearch({ description, city: 'Warszawa' }).category.id).toBe(category);
});
test.each(['Potrzebuję pomocy', 'Hydraulik i elektryk', 'Malowanie pokoju'])('asks for category instead of guessing: %s', description => {
  expect(parseSearch({ description, city: 'Warszawa' }).code).toBe('category_required');
});
test.each([null, [], { description: {} }, { description: 'x'.repeat(2001), city: 'Warszawa' }, { category: { $ne: null }, city: 'Warszawa' }])('rejects invalid input %#', data => {
  expect(parseSearch(data).error).toBeTruthy();
});
test('rejects a city outside the pilot before searching', async () => {
  expect((await search({ ...input, city: 'Kraków' }, deps)).code).toBe('outside_pilot');
  expect(internal).not.toHaveBeenCalled();
});
test('explicit category resolves a mixed description', () => {
  expect(parseSearch({ ...input, category: 'agd', description: 'pralka i kran' }).category.id).toBe('agd');
});
test('kill switch prevents all work', async () => {
  process.env.DISCOVERY_ENABLED = '0';
  expect((await search(input, deps)).httpStatus).toBe(503);
  expect(internal).not.toHaveBeenCalled(); expect(external).not.toHaveBeenCalled();
});
test('merges source statuses without persisting or returning client description', async () => {
  const response = await search({ ...input, description: 'Kran u Jana tel 123456789' }, deps);
  expect(response).toMatchObject({ status: 'ready', resultCount: 1, criteria: { category: 'hydraulika' } });
  expect(response.searchId).toMatch(/^[a-f0-9-]{36}$/);
  expect(JSON.stringify(response)).not.toContain('123456789');
});
test('source failure preserves usable internal results', async () => {
  const response = await search(input, { ...deps, searchPlaces: async () => { throw Error('private credential'); } });
  expect(response.status).toBe('partial'); expect(response.resultCount).toBe(1);
  expect(JSON.stringify(response)).not.toContain('private credential');
});
test('both failures are not mislabeled as zero providers', async () => {
  const fail = async () => { throw Error('offline'); };
  expect((await search(input, { searchInternal: fail, searchPlaces: fail })).status).toBe('failed');
});
test('empty completed searches are distinguishable from outages', async () => {
  expect((await search(input, { ...deps, searchInternal: async () => [] })).status).toBe('no_results');
});
test('hard source timeout returns and cancels outbound operation', async () => {
  process.env.DISCOVERY_SOURCE_TIMEOUT_MS = '10';
  let signal;
  const response = await search(input, { ...deps, searchPlaces: (_, options) => { signal = options.signal; return new Promise(() => {}); } });
  expect(response.status).toBe('partial'); expect(signal.aborted).toBe(true);
});
test('external integration fails closed without all flags and hard caps', () => {
  Object.assign(process.env, { DISCOVERY_EXTERNAL_ENABLED: '1', DISCOVERY_PLACES_API_KEY: 'secret', DISCOVERY_PLACES_TERMS_REVIEWED: '1', DISCOVERY_EXTERNAL_DAILY_LIMIT: '5', DISCOVERY_EXTERNAL_MONTHLY_LIMIT: '40' });
  expect(config().externalEnabled).toBe(true);
  expect(JSON.stringify(publicConfig())).not.toContain('secret');
  for (const key of ['DISCOVERY_PLACES_TERMS_REVIEWED', 'DISCOVERY_EXTERNAL_DAILY_LIMIT', 'DISCOVERY_EXTERNAL_MONTHLY_LIMIT', 'DISCOVERY_PLACES_API_KEY']) {
    const saved = process.env[key]; delete process.env[key];
    expect(config().externalEnabled).toBe(false); process.env[key] = saved;
  }
});
test('map mode prepares UI Kit without copying REST content or sending private input to Google', async () => {
  Object.assign(process.env, { DISCOVERY_EXTERNAL_ENABLED: '1', DISCOVERY_EXTERNAL_MODE: 'ui_kit', DISCOVERY_PLACES_TERMS_REVIEWED: '1', DISCOVERY_EXTERNAL_DAILY_LIMIT: '5', DISCOVERY_EXTERNAL_MONTHLY_LIMIT: '20' });
  require('../../discovery/quota').reserveExternalRequest.mockResolvedValue(true);
  const response = await search({ ...input, description: 'Cieknie kran, prywatny telefon 987654321' }, { searchInternal: internal });
  expect(response.status).toBe('partial');
  expect(response.sources.external).toMatchObject({ status: 'client_required', renderer: 'places_ui_kit', results: [] });
  expect(response.sources.external.request.textQuery).toBe('hydraulik Warszawa');
  expect(JSON.stringify(response)).not.toContain('987654321');
  expect(require('../../discovery/placesSource').searchPlaces).not.toHaveBeenCalled();
});
test('a capped widget authorization does not return a runnable external query', async () => {
  Object.assign(process.env, { DISCOVERY_EXTERNAL_ENABLED: '1', DISCOVERY_EXTERNAL_MODE: 'ui_kit', DISCOVERY_PLACES_TERMS_REVIEWED: '1', DISCOVERY_EXTERNAL_DAILY_LIMIT: '5', DISCOVERY_EXTERNAL_MONTHLY_LIMIT: '20' });
  require('../../discovery/quota').reserveExternalRequest.mockResolvedValue(false);
  const response = await search(input, { searchInternal: internal });
  expect(response.sources.external).toEqual({ status: 'budget_exhausted', results: [] });
});
test('one malformed additional source does not erase usable registered profiles', async () => {
  const response = await search(input, { ...deps, searchBrave: async () => ({ status: 'ok', results: null }) });
  expect(response.status).toBe('partial'); expect(response.resultCount).toBe(1);
  expect(response.sources.brave.status).toBe('unavailable');
  expect(response.sources.helpfli.results).toHaveLength(1);
});
