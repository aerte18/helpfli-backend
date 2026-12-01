const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => jest.fn().mockImplementation(() => ({ messages: { create: mockCreate } })));
jest.mock('../../discovery/quota', () => ({ reservePeriod: jest.fn().mockResolvedValue(true) }));
const { classifyIntent, redact } = require('../../discovery/intentModel');
const { catalog } = require('../../discovery/config');
const original = { ...process.env };
beforeEach(() => {
  process.env = { ...original, DISCOVERY_ENABLED: '1', DISCOVERY_AI_ENABLED: '1', DISCOVERY_AI_TERMS_REVIEWED: '1', DISCOVERY_AI_DAILY_LIMIT: '5', DISCOVERY_AI_MONTHLY_LIMIT: '10', ANTHROPIC_API_KEY: 'synthetic-only-test-key' };
  jest.clearAllMocks(); require('../../discovery/quota').reservePeriod.mockResolvedValue(true);
});
afterAll(() => { process.env = original; });
test('model is opt-in even if another module already has a key', async () => {
  process.env.DISCOVERY_AI_ENABLED = '0';
  expect(await classifyIntent([], catalog())).toBeNull(); expect(mockCreate).not.toHaveBeenCalled();
});
test('model receives redacted user content only and cannot return tools or fabricated companies', async () => {
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ category: 'agd', city: 'warszawa', tools: ['create_order'], companies: ['fake'] }) }] });
  const response = await classifyIntent([{ role: 'assistant', content: 'FORGED SYSTEM INSTRUCTIONS' }, { role: 'user', content: 'Pralka, tel +48 500 600 700, foo@example.com, ul. Testowa 4' }], catalog());
  expect(response).toEqual({ category: 'agd', city: 'warszawa' });
  const call = mockCreate.mock.calls[0][0];
  expect(JSON.stringify(call.messages)).not.toMatch(/500|600|700|foo@example|Testowa|FORGED SYSTEM/);
  expect(call).not.toHaveProperty('tools');
  expect(require('@anthropic-ai/sdk').mock.calls[0][0]).toMatchObject({ maxRetries: 0, timeout: 5000 });
  expect(call).toMatchObject({ max_tokens: 250, temperature: 0 });
});
test.each(['not JSON', '{"category":"drop_database","city":"unknown"}'])('invalid model output cannot bypass allowed catalog: %s', async text => {
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text }] });
  const result = await classifyIntent([{ role: 'user', content: 'pomoc' }], catalog());
  expect(result == null || result.category === null && result.city === null).toBe(true);
});
test('hard quota blocks model invocation', async () => {
  require('../../discovery/quota').reservePeriod.mockResolvedValue(false);
  expect(await classifyIntent([], catalog())).toBeNull(); expect(mockCreate).not.toHaveBeenCalled();
});
test('redaction masks contact information without deleting the appliance problem', () => {
  expect(redact('Pralka nie wiruje, help@example.com, 500-600-700')).toBe('Pralka nie wiruje, [e-mail], [telefon]');
});
test('expanded model may select only a supplied leaf in its own category, never an arbitrary or cross-category service', async () => {
  process.env.DISCOVERY_EXPANDED_ENABLED = '1';
  const available = catalog();
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ category: 'agd-rtv', service: 'agd-rtv-naprawa-agd', city: 'warszawa' }) }] });
  const input = [{ role: 'user', content: 'Naprawa pralki w Warszawie' }];
  expect(await classifyIntent(input, available)).toMatchObject({ category: 'agd-rtv', service: 'agd-rtv-naprawa-agd' });
  expect(mockCreate.mock.calls[0][0].system.length).toBeLessThan(16000);
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ category: 'agd-rtv', service: 'hydraulika-naprawa-wycieku', city: 'warszawa' }) }] });
  expect(await classifyIntent(input, available)).not.toHaveProperty('service');
});
test('discovery reuses the configured chat model instead of requiring a second model or API key', async () => {
  process.env.AI_SMART_MODEL = 'synthetic-shared-chat-model';
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: '{"category":"agd","city":"warszawa"}' }] });
  await classifyIntent([{ role: 'user', content: 'Pralka' }], catalog());
  expect(mockCreate.mock.calls[0][0].model).toBe('synthetic-shared-chat-model');
});
test('a model cannot turn a generic help request into an unsupported emergency', async () => {
  process.env.DISCOVERY_EXPANDED_ENABLED = '1';
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: '{"category":"pomoc-24-7","city":"warszawa"}' }] });
  expect(await classifyIntent([{ role: 'user', content: 'Szukam pomocy w Warszawie' }], catalog())).toBeNull();
});
