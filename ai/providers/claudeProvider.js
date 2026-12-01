/**
 * Anthropic Claude API (JSON) — smart tier
 */

const { safeParseJSON, toAnthropicMessages } = require('../utils/jsonParse');

const JSON_SUFFIX = `

KRYTYCZNE: Odpowiedz WYŁĄCZNIE w formacie JSON. Nie dodawaj żadnego tekstu przed ani po JSON.
JSON powinien być poprawny, parsowalny, bez dodatkowych znaków, bez markdown code blocks.
Zacznij odpowiedź bezpośrednio od { i zakończ na }.`;

function getSmartModel() {
  return process.env.AI_SMART_MODEL || process.env.CLAUDE_DEFAULT || 'claude-haiku-4-5-20251001';
}

function hasClaudeKey() {
  const key = process.env.ANTHROPIC_API_KEY || '';
  return key.trim().length > 20 && key.startsWith('sk-ant-');
}

/**
 * @param {string} systemPrompt
 * @param {Array} messages
 * @param {string} [model]
 * @param {{maxTokens?:number,timeoutMs?:number,maxRetries?:number,temperature?:number,signal?:AbortSignal}} [options]
 * @returns {Promise<Object>}
 */
async function callClaudeJSON(systemPrompt, messages, model, options = {}) {
  const Anthropic = require('@anthropic-ai/sdk');
  const apiKey = process.env.ANTHROPIC_API_KEY;

  if (!apiKey) {
    throw new Error('ANTHROPIC_API_KEY not found');
  }

  const maxTokens = options.maxTokens ?? 2000;
  if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 2000
    || options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 250 || options.timeoutMs > 60000)
    || options.maxRetries !== undefined && (!Number.isInteger(options.maxRetries) || options.maxRetries < 0 || options.maxRetries > 2)
    || options.temperature !== undefined && (!Number.isFinite(options.temperature) || options.temperature < 0 || options.temperature > 1)) {
    throw new Error('Invalid Claude request limits');
  }
  if (options.signal?.aborted) throw new Error('Claude request aborted');
  const client = new Anthropic({ apiKey,
    ...(options.timeoutMs !== undefined ? { timeout: options.timeoutMs } : {}),
    ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
  });
  const fullMessages = toAnthropicMessages(messages);
  const enhancedSystemPrompt = `${systemPrompt}${JSON_SUFFIX}`;

  const response = await client.messages.create({
    model: model || getSmartModel(),
    max_tokens: maxTokens,
    temperature: options.temperature ?? 0.4,
    system: enhancedSystemPrompt,
    messages: fullMessages
  }, options.signal ? { signal: options.signal } : {});

  const content = response.content[0];
  if (content.type !== 'text') {
    throw new Error('Unexpected response type from Claude');
  }

  const parsed = safeParseJSON(content.text.trim());
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Claude did not return valid JSON');
  }

  return parsed;
}

module.exports = {
  callClaudeJSON,
  getSmartModel,
  hasClaudeKey
};
