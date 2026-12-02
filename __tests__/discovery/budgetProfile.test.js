const profile = require('../../config/discovery-budget-20usd.json');
const { config } = require('../../discovery/config');
const { sourceSettings } = require('../../discovery/sourceSettings');
const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; });

test('approved search profile leaves margin within 20 USD without assuming credits', () => {
  const { limits, estimate } = profile;
  const google = limits.DISCOVERY_EXTERNAL_MONTHLY_LIMIT * (1 + estimate.googleDetailsPerSearchAssumption) * estimate.googleUiKitQueryUsdPer1000 / 1000;
  const brave = limits.DISCOVERY_BRAVE_MONTHLY_LIMIT * estimate.braveSearchUsdPer1000 / 1000;
  expect(google + brave).toBe(14);
  expect(google + brave).toBe(estimate.estimatedMonthlyUsageUsd);
  expect(google + brave + estimate.remainingMarginUsd).toBe(profile.monthlyTargetUsd);
  expect(estimate.freeCreditsAssumedUsd).toBe(0);
  expect(profile.invoiceCapGuaranteed).toBe(false);
  expect(profile.externalModeRequired).toBe('ui_kit');
});

test('limits are explicit overrides, never automatic enabling of paid sources', () => {
  process.env = Object.fromEntries(Object.entries({ DISCOVERY_ENABLED: '1', DISCOVERY_EXTERNAL_MODE: 'ui_kit', ...profile.limits }).map(([k, v]) => [k, String(v)]));
  expect(config()).toMatchObject({ externalEnabled: false, dailyLimit: 100, monthlyLimit: 1500 });
  expect(sourceSettings('brave')).toMatchObject({ enabled: false, dailyLimit: 100, monthlyLimit: 1000 });
  Object.assign(process.env, { DISCOVERY_EXTERNAL_ENABLED: '1', DISCOVERY_PLACES_TERMS_REVIEWED: '1', DISCOVERY_BRAVE_ENABLED: '1', DISCOVERY_BRAVE_TERMS_REVIEWED: '1' });
  expect(config()).toMatchObject({ externalEnabled: true, externalMode: 'ui_kit' });
  expect(sourceSettings('brave').enabled).toBe(true);
});

test('profile only changes the four quota limits, not credentials, AI, mail or jobs', () => {
  expect(Object.keys(profile.limits).sort()).toEqual(['DISCOVERY_BRAVE_DAILY_LIMIT', 'DISCOVERY_BRAVE_MONTHLY_LIMIT', 'DISCOVERY_EXTERNAL_DAILY_LIMIT', 'DISCOVERY_EXTERNAL_MONTHLY_LIMIT']);
  for (const n of Object.values(profile.limits)) expect(Number.isInteger(n) && n > 0).toBe(true);
});
