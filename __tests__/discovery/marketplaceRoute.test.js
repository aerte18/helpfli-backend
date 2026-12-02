jest.mock('../../discovery/marketplaceSearch', () => ({ marketplaceSearch: jest.fn() }));
const express = require('express'), request = require('supertest');
const { marketplaceSearch } = require('../../discovery/marketplaceSearch');
const app = express(); app.use(express.json()); app.use('/api/discovery', require('../../routes/discovery'));

test('integrated marketplace API is never cached and does not expose internal HTTP status', async () => {
  marketplaceSearch.mockResolvedValue({ httpStatus: 422, status: 'needs_location', message: 'Wybierz miejscowość.' });
  const result = await request(app).post('/api/discovery/marketplace').send({ services: ['hydraulika'] });
  expect(result.status).toBe(422); expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).not.toHaveProperty('httpStatus'); expect(result.body.message).toBe('Wybierz miejscowość.');
});
test('external failure is actionable without exposing diagnostics', async () => {
  marketplaceSearch.mockRejectedValue(new Error('private upstream diagnostics'));
  const result = await request(app).post('/api/discovery/marketplace').send({});
  expect(result.status).toBe(503); expect(result.text).not.toContain('private'); expect(result.body.message).toContain('profile Helpfli');
});
test('integrated external search is limited independently of the free native search', async () => {
  marketplaceSearch.mockResolvedValue({ status: 'ready' });
  const results = [];
  for (let i = 0; i < 6; i++) results.push(await request(app).post('/api/discovery/marketplace').send({}));
  expect(results.at(-1).status).toBe(429);
});
