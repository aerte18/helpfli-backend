jest.mock('../../discovery/quota', () => ({ reservePeriod: jest.fn().mockResolvedValue(true) }));
const { reservePeriod } = require('../../discovery/quota');
const { normalizeBrave, searchBrave } = require('../../discovery/braveSource');
const { searchPartner } = require('../../discovery/partnerSource');
const { businessFromSchema, schemasFromHtml } = require('../../discovery/businessData');
const { enrichWebsite } = require('../../discovery/websiteSource');
const { rankBusinesses, linkRegistered } = require('../../discovery/ranking');
const { parseSearch } = require('../../discovery/config');
const criteria = parseSearch({ category: 'hydraulika', city: 'Warszawa', description: 'Secret client 123456789' });
const schema = { '@type': 'Plumber', name: 'Test Hydraulik', url: 'https://company.example/', telephone: '22 123 45 67', address: { addressLocality: 'Warszawa', streetAddress: 'Testowa 1' }, geo: { latitude: 52.23, longitude: 21.01 } };
const originalEnv = { ...process.env };
beforeEach(() => { process.env = { ...originalEnv, DISCOVERY_ENABLED: '1' }; jest.clearAllMocks(); reservePeriod.mockResolvedValue(true); });
afterAll(() => { process.env = originalEnv; });
function enable(name) { Object.assign(process.env, { [`DISCOVERY_${name}_ENABLED`]: '1', [`DISCOVERY_${name}_TERMS_REVIEWED`]: '1', [`DISCOVERY_${name}_DAILY_LIMIT`]: '10', [`DISCOVERY_${name}_MONTHLY_LIMIT`]: '50' }); }
test('web results are candidates, not fake registered accounts or invented contact data', () => {
  const [result] = normalizeBrave({ web: { results: [{ title: 'Hydraulik Warszawa', description: 'Naprawa kranów', url: schema.url }] } }, criteria);
  expect(result).toMatchObject({ listingType: 'web_result', phone: null, position: null, registrationStatus: 'not_linked', verified: false });
  expect(result).not.toHaveProperty('providerId'); expect(result).not.toHaveProperty('rating');
});
test('accepts native structured business info only for a matching city and site domain', () => {
  expect(businessFromSchema(schema, { ...criteria, url: schema.url })).toMatchObject({ phone: '+48221234567', position: { lat: 52.23, lng: 21.01 } });
  expect(businessFromSchema({ ...schema, address: { addressLocality: 'Kraków' } }, { ...criteria, url: schema.url })).toBeNull();
  expect(businessFromSchema(schema, { ...criteria, url: 'https://other.example' })).toBeNull();
});
test('JSON-LD extractor reads bounded data, never executes scripts or accepts invalid JSON', () => {
  expect(schemasFromHtml(`<script type="application/ld+json">${JSON.stringify({ '@graph': [schema] })}</script>`)).toEqual([schema]);
  expect(schemasFromHtml('<script type="application/ld+json">process.exit()</script>')).toEqual([]);
});
test('Brave stays disabled without flags/key and never calls the network', async () => {
  const get = jest.fn(); expect((await searchBrave(criteria, {}, { get })).status).toBe('disabled');
  expect(get).not.toHaveBeenCalled();
});
test('Brave outbound query is canonical, not private client text; caps precede request', async () => {
  enable('BRAVE'); process.env.DISCOVERY_BRAVE_API_KEY = 'test-secret';
  const get = jest.fn().mockResolvedValue({ status: 200, contentType: 'application/json', body: JSON.stringify({ web: { results: [] } }) });
  expect((await searchBrave(criteria, { timeoutMs: 2000 }, { get })).status).toBe('empty');
  const [url, opts] = get.mock.calls[0];
  expect(new URL(url).searchParams.get('q')).toBe('hydraulik Warszawa usługi'); expect(url).not.toContain('123456789');
  expect(opts.headers['X-Subscription-Token']).toBe('test-secret'); expect(reservePeriod).toHaveBeenCalledTimes(2);
  reservePeriod.mockResolvedValue(false); get.mockClear();
  expect((await searchBrave(criteria, {}, { get })).status).toBe('budget_exhausted'); expect(get).not.toHaveBeenCalled();
});
test('partner feed requires licensed source configuration and ignores wrong category or city', async () => {
  enable('PARTNER'); process.env.DISCOVERY_PARTNER_URL = 'https://feed.example/businesses.json'; process.env.DISCOVERY_PARTNER_ATTRIBUTION = 'Approved test feed';
  const get = jest.fn().mockResolvedValue({ status: 200, contentType: 'application/json', body: JSON.stringify({ businesses: [{ ...schema, categories: ['hydraulika'], providerId: 'FORGED', verified: true }, { ...schema, categories: ['agd'] }] }) });
  const response = await searchPartner(criteria, {}, { get });
  expect(response.results).toHaveLength(1); expect(response.results[0].verified).toBe(false); expect(response.results[0]).not.toHaveProperty('providerId');
});
test('direct site fetching requires an explicit allowlist, robots approval and bounded HTML', async () => {
  enable('WEB_FETCH'); const result = { sourceUrl: schema.url, listingType: 'web_result', provenance: [] };
  const get = jest.fn().mockResolvedValueOnce({ status: 200, body: 'User-agent: *\nDisallow: /' });
  expect(await enrichWebsite(result, criteria, null, { get })).toBe(result); expect(get).not.toHaveBeenCalled();
  process.env.DISCOVERY_WEB_FETCH_ALLOWED_HOSTS = 'company.example';
  expect(await enrichWebsite(result, criteria, null, { get })).toBe(result); expect(get).toHaveBeenCalledTimes(1);
  get.mockReset().mockResolvedValueOnce({ status: 200, body: 'User-agent: *\nAllow: /' })
    .mockResolvedValueOnce({ status: 200, contentType: 'text/html', body: `<script type="application/ld+json">${JSON.stringify(schema)}</script>` });
  expect(await enrichWebsite(result, criteria, null, { get })).toMatchObject({ listingType: 'business', phone: '+48221234567', source: 'website' });
  expect(get).toHaveBeenCalledTimes(2);
});
test.each([503, 429, 301])('robots failure %s is fail-closed and does not fetch HTML', async status => {
  enable('WEB_FETCH'); process.env.DISCOVERY_WEB_FETCH_ALLOWED_HOSTS = 'company.example'; const get = jest.fn().mockResolvedValue({ status });
  const input = { sourceUrl: schema.url }; expect(await enrichWebsite(input, criteria, null, { get })).toBe(input); expect(get).toHaveBeenCalledTimes(1);
});
test('dedup merges exact branches with provenance but not separate branches sharing a phone', () => {
  const one = businessFromSchema(schema, { ...criteria, url: schema.url, source: 'brave' });
  const duplicate = { ...one, source: 'partner', sourceId: 'partner', provenance: [{ source: 'partner', url: schema.url }] };
  const branch = { ...duplicate, sourceId: 'branch', address: 'Inna 2' };
  const results = rankBusinesses([one, duplicate, branch]);
  expect(results).toHaveLength(2); expect(results.find(r => r.address === one.address).provenance).toHaveLength(2);
  expect(results[0].matching.score).toBeGreaterThan(0); expect(results[0].verified).toBe(false);
  expect(rankBusinesses([one, { ...duplicate, sourceId: 'co-located-other', name: 'Inna firma w tym samym budynku' }])).toHaveLength(2);
});
test('Google content is excluded from our own dedup/ranking pipeline', () => {
  expect(rankBusinesses([{ source: 'google_places', sourceId: 'x', name: 'Google content' }])).toEqual([]);
});
test('only exact name + city + company domain can link an external business to a single registered account', () => {
  const native = businessFromSchema(schema, { ...criteria, url: schema.url, source: 'brave' });
  const profile = { providerId: 'registered1', name: native.name, city: native.city, website: native.website };
  expect(linkRegistered([native], [profile]).businesses).toEqual([]);
  expect(linkRegistered([native], [profile]).profiles[0].relatedSources).toHaveLength(1);
  expect(linkRegistered([native], [{ ...profile, website: 'https://other.example' }]).businesses).toHaveLength(1);
  expect(linkRegistered([native], [profile, { ...profile, providerId: 'registered2' }]).businesses).toHaveLength(1);
});
