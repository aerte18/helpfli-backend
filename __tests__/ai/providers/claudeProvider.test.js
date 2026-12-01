const mockCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => jest.fn().mockImplementation(() => ({ messages: { create: mockCreate } })));
const Anthropic = require('@anthropic-ai/sdk');
const { callClaudeJSON, getSmartModel } = require('../../../ai/providers/claudeProvider');
const original = { ...process.env };
beforeEach(() => {
  process.env = { ...original, ANTHROPIC_API_KEY: 'synthetic-shared-chat-key', AI_SMART_MODEL: 'synthetic-chat-model' };
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({ content: [{ type: 'text', text: '{"category":"hydraulika"}' }] });
});
afterAll(() => { process.env = original; });

test('existing chat calls keep their model, JSON handling and default request budget', async () => {
  expect(await callClaudeJSON('JSON classification', [{ role: 'user', content: 'Test' }])).toEqual({ category: 'hydraulika' });
  expect(Anthropic).toHaveBeenCalledWith({ apiKey: 'synthetic-shared-chat-key' });
  expect(mockCreate.mock.calls[0][0]).toMatchObject({ model: getSmartModel(), max_tokens: 2000, temperature: 0.4 });
  expect(mockCreate.mock.calls[0][1]).toEqual({});
});
test('search shares the same key/model but has a small budget, no retries and a cancellable request', async () => {
  const controller = new AbortController();
  await callClaudeJSON('Classify only', [{ role: 'user', content: 'Test' }], undefined,
    { maxTokens: 250, timeoutMs: 5000, maxRetries: 0, temperature: 0, signal: controller.signal });
  expect(Anthropic).toHaveBeenCalledWith({ apiKey: 'synthetic-shared-chat-key', timeout: 5000, maxRetries: 0 });
  expect(mockCreate.mock.calls[0][0]).toMatchObject({ model: 'synthetic-chat-model', max_tokens: 250, temperature: 0 });
  expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('tools');
  expect(mockCreate.mock.calls[0][1]).toEqual({ signal: controller.signal });
});
test('aborted requests never start a provider call', async () => {
  const controller = new AbortController(); controller.abort();
  await expect(callClaudeJSON('Classify', [], undefined, { signal: controller.signal })).rejects.toThrow('aborted');
  expect(Anthropic).not.toHaveBeenCalled(); expect(mockCreate).not.toHaveBeenCalled();
});
test.each([{ maxTokens: 0 }, { maxTokens: 2001 }, { timeoutMs: Infinity }, { timeoutMs: 61000 }, { maxRetries: 3 }, { temperature: -1 }])('invalid request limits never reach provider: %#', async options => {
  await expect(callClaudeJSON('Classify', [], undefined, options)).rejects.toThrow('Invalid Claude request limits');
  expect(Anthropic).not.toHaveBeenCalled(); expect(mockCreate).not.toHaveBeenCalled();
});
