jest.mock('../../discovery/quota', () => ({ reserveExternalRequest: jest.fn() }));
const { reserveExternalRequest } = require('../../discovery/quota');
const { prepareUiKitSearch } = require('../../discovery/uiKitSource');
const { parseSearch, config } = require('../../discovery/config');
const criteria = parseSearch({ category: 'hydraulika', city: 'Warszawa', description: 'Private phone 123456789 address' });
const savedEnv = { ...process.env };
beforeEach(() => { jest.resetAllMocks(); reserveExternalRequest.mockResolvedValue(true); });
afterEach(() => { process.env = { ...savedEnv }; });
test('prepares only canonical intent, boundary and maximum 5 results, never names or free text', async () => {
  const result = await prepareUiKitSearch(criteria, { externalEnabled: true });
  expect(result).toMatchObject({ status: 'client_required', renderer: 'places_ui_kit', results: [], request: { textQuery: 'hydraulik Warszawa', maxResultCount: 5 } });
  expect(JSON.stringify(result)).not.toContain('123456789');
  expect(result.request.locationRestriction).toEqual({ south: 52.09, north: 52.37, west: 20.85, east: 21.28 });
});
test('disabled and capped mode cannot start a client search', async () => {
  expect((await prepareUiKitSearch(criteria, { externalEnabled: false })).status).toBe('disabled');
  expect(reserveExternalRequest).not.toHaveBeenCalled();
  reserveExternalRequest.mockResolvedValue(false);
  expect(await prepareUiKitSearch(criteria, { externalEnabled: true })).toEqual({ status: 'budget_exhausted', results: [] });
});
test('UI Kit does not require or publish a REST server key, but still requires flags, terms and caps', () => {
  Object.assign(process.env, { DISCOVERY_ENABLED: '1', DISCOVERY_EXTERNAL_ENABLED: '1', DISCOVERY_EXTERNAL_MODE: 'ui_kit', DISCOVERY_PLACES_TERMS_REVIEWED: '1', DISCOVERY_EXTERNAL_DAILY_LIMIT: '5', DISCOVERY_EXTERNAL_MONTHLY_LIMIT: '20', DISCOVERY_PLACES_API_KEY: '' });
  expect(config().externalEnabled).toBe(true);
  delete process.env.DISCOVERY_PLACES_TERMS_REVIEWED;
  expect(config().externalEnabled).toBe(false);
});
