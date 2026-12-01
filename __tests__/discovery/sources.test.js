jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../../models/DiscoveryQuota', () => ({ findOneAndUpdate: jest.fn() }));
jest.mock('../../models/User', () => ({ find: jest.fn() }));
jest.mock('../../models/Rating', () => ({ aggregate: jest.fn() }));
jest.mock('../../models/ProviderProfile', () => ({ find: jest.fn() }));
jest.mock('../../utils/resolveServiceSearch', () => ({ resolveServicesForSearchFilter: jest.fn() }));
const axios = require('axios');
const Quota = require('../../models/DiscoveryQuota');
const User = require('../../models/User');
const Rating = require('../../models/Rating');
const { resolveServicesForSearchFilter } = require('../../utils/resolveServiceSearch');
const { reserveExternalRequest, reservePeriod } = require('../../discovery/quota');
const { safeWebUrl, normalizePlaces, searchPlaces } = require('../../discovery/placesSource');
const { searchInternal } = require('../../discovery/internalSource');
const { parseSearch } = require('../../discovery/config');
const criteria = parseSearch({ category: 'hydraulika', city: 'Warszawa', description: 'Private customer data' });
const settings = { externalEnabled: true, dailyLimit: 2, monthlyLimit: 10, timeoutMs: 100 };
beforeEach(() => {
  jest.clearAllMocks();
  require('../../models/ProviderProfile').find.mockReturnValue({ select: () => ({ maxTimeMS: () => ({ lean: async () => [] }) }) });
});

test('does not broaden an unresolved category to all providers', async () => {
  resolveServicesForSearchFilter.mockResolvedValue({ ids: [] });
  expect(await searchInternal(criteria)).toEqual([]); expect(User.find).not.toHaveBeenCalled();
});
test('internal cards use real public names and visible reviews only, without synthetic ratings', async () => {
  resolveServicesForSearchFilter.mockResolvedValue({ ids: ['service1'] });
  const chain = { select: jest.fn().mockReturnThis(), populate: jest.fn().mockReturnThis(), sort: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), maxTimeMS: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue([{ _id: 'p1', name: 'Private employee', company: { name: 'Firma ABC' } }]) };
  User.find.mockReturnValue(chain);
  Rating.aggregate.mockReturnValue({ option: jest.fn().mockResolvedValue([]) });
  const [result] = await searchInternal(criteria);
  expect(result.name).toBe('Firma ABC'); expect(result.rating).toBeNull(); expect(result.ratingCount).toBe(0);
  expect(result.position).toBeNull();
  expect(result).not.toHaveProperty('distanceKm'); expect(result).not.toHaveProperty('score');
  expect(User.find).toHaveBeenCalledWith(expect.objectContaining({ isActive: true, anonymized: { $ne: true }, services: { $in: ['service1'] } }));
  expect(Rating.aggregate.mock.calls[0][0][0].$match.status).toBe('active');
});
test('disabled external source makes no quota reservation and no network request', async () => {
  expect((await searchPlaces(criteria, { ...settings, externalEnabled: false })).status).toBe('disabled');
  expect(Quota.findOneAndUpdate).not.toHaveBeenCalled(); expect(axios.post).not.toHaveBeenCalled();
});
test('exhausted or unavailable budget blocks the paid request', async () => {
  Quota.findOneAndUpdate.mockRejectedValueOnce({ code: 11000 });
  expect((await searchPlaces(criteria, settings)).status).toBe('budget_exhausted'); expect(axios.post).not.toHaveBeenCalled();
  Quota.findOneAndUpdate.mockRejectedValueOnce(new Error('database offline'));
  await expect(searchPlaces(criteria, settings)).rejects.toThrow('database offline'); expect(axios.post).not.toHaveBeenCalled();
});
test('atomically reserves both period counters before contacting provider', async () => {
  Quota.findOneAndUpdate.mockResolvedValue({ used: 1 });
  expect(await reserveExternalRequest(settings, new Date('2026-12-01T10:00:00Z'))).toBe(true);
  expect(Quota.findOneAndUpdate.mock.calls.map(c => c[0])).toEqual([
    { _id: 'places:month:2026-12', used: { $lt: 10 } }, { _id: 'places:day:2026-12-01', used: { $lt: 2 } },
  ]);
  expect(await reservePeriod('x', 0, new Date())).toBe(false);
});
test('sends only canonical service and city, restricts result size, redirects and fields', async () => {
  Quota.findOneAndUpdate.mockResolvedValue({ used: 1 });
  axios.post.mockResolvedValue({ data: { places: [] } });
  await searchPlaces(criteria, settings);
  const [url, body, options] = axios.post.mock.calls[0];
  expect(url).toBe('https://places.googleapis.com/v1/places:searchText');
  expect(body.textQuery).toBe('hydraulik Warszawa'); expect(body.pageSize).toBe(5);
  expect(JSON.stringify(body)).not.toContain('Private customer data'); expect(options.maxRedirects).toBe(0);
  expect(options.headers['X-Goog-FieldMask']).not.toMatch(/rating|review|phone/);
});
test('does not start a paid request after cancellation during quota reservation', async () => {
  const abort = new AbortController(); abort.abort();
  Quota.findOneAndUpdate.mockResolvedValue({ used: 1 });
  await expect(searchPlaces(criteria, { ...settings, signal: abort.signal })).rejects.toThrow('source_timeout');
  expect(axios.post).not.toHaveBeenCalled();
});
test.each(['javascript:alert(1)', 'https://localhost/a', 'https://127.0.0.1/a', 'https://user:pass@example.com', 'https://10.1.1.1/a', 'https://[::1]/a', 'https://172.18.1.2/a', 'https://example.local/a'])('rejects unsafe outbound link %s', link => expect(safeWebUrl(link)).toBeNull());
test('keeps only real operational Google results, source attribution and source order', () => {
  const good = { id: 'real-id', displayName: { text: 'Firma' }, businessStatus: 'OPERATIONAL', googleMapsUri: 'https://www.google.com/maps/place/test', attributions: [{ provider: 'Google Maps', providerUri: 'https://www.google.com/maps' }] };
  const results = normalizePlaces({ places: [good, good, { ...good, id: 'closed', businessStatus: 'CLOSED_PERMANENTLY' }, { ...good, id: 'bad-link', googleMapsUri: 'https://evil.example' }] });
  expect(results).toHaveLength(1); expect(results[0].source).toBe('google_places');
  expect(results[0]).not.toHaveProperty('providerId'); expect(results[0]).not.toHaveProperty('rating');
});
test('a malformed source response is not reported as no results', () => expect(() => normalizePlaces({ error: 'failed' })).toThrow());
