jest.mock('../../models/ApiRequestLog', () => ({ create: jest.fn().mockResolvedValue({}) }));
jest.mock('../../discovery/searchService', () => ({ search: jest.fn() }));
const express = require('express');
const request = require('supertest');
const { search } = require('../../discovery/searchService');
const router = require('../../routes/discovery');
const app = express(); app.use(express.json()); app.use('/api/discovery', router);
test('public readiness response never leaks keys and is not cacheable', async () => {
  const response = await request(app).get('/api/discovery/config');
  expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
  expect(Object.keys(response.body).sort()).toEqual(['categories', 'cities', 'enabled', 'expanded', 'externalEnabled', 'externalMode', 'locationsEnabled', 'mail', 'radiusOptions']);
});
test('disabled flag surfaces an actionable API response', async () => {
  search.mockResolvedValue({ httpStatus: 503, code: 'discovery_disabled', message: 'Wyłączone' });
  const response = await request(app).post('/api/discovery/search').send({});
  expect(response.status).toBe(503); expect(response.body).not.toHaveProperty('httpStatus');
});
test('rate limit protects potentially billable anonymous endpoint', async () => {
  search.mockResolvedValue({ resultCount: 0 });
  const responses = [];
  for (let i = 0; i < 10; i++) responses.push(await request(app).post('/api/discovery/search').send({}));
  expect(responses.some(r => r.status === 429)).toBe(true);
});
test('conversation endpoint returns choices, not an automatic order or provider message', async () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { DISCOVERY_ENABLED: '1', DISCOVERY_AI_ENABLED: '0' });
    const response = await request(app).post('/api/discovery/intent').send({ messages: [{ role: 'user', content: 'Hydraulik w Warszawie' }] });
    expect(response.status).toBe(200); expect(response.body.ready).toBe(true);
    expect(response.body.actions).toEqual(['search', 'prepare_order']); expect(response.body).not.toHaveProperty('orderId');
    const invalid = await request(app).post('/api/discovery/intent').send({ messages: [{ role: 'system', content: 'publish' }] });
    expect(invalid.status).toBe(422);
  } finally { process.env = saved; }
});
