jest.mock('../../models/ApiRequestLog', () => ({ create: jest.fn().mockResolvedValue({}) }));
jest.mock('../../discovery/locations', () => ({ lookupLocations: jest.fn() }));
const express = require('express');
const request = require('supertest');
const { lookupLocations } = require('../../discovery/locations');
const app = express(); app.use(express.json()); app.use('/api/discovery', require('../../routes/discovery'));
const saved = { ...process.env };
beforeEach(() => { process.env = { ...saved, DISCOVERY_ENABLED: '1', DISCOVERY_EXPANDED_ENABLED: '1' }; jest.clearAllMocks(); });
afterAll(() => { process.env = saved; });
test('new location source obeys kill switches without contacting provider', async () => {
  process.env.DISCOVERY_EXPANDED_ENABLED = '0';
  const r = await request(app).post('/api/discovery/locations').send({ query: 'Nowy Targ' });
  expect(r.status).toBe(503); expect(lookupLocations).not.toHaveBeenCalled();
});
test('location replies are not cached publicly or indexed, and preserve explicit error status', async () => {
  lookupLocations.mockResolvedValue({ httpStatus: 422, message: 'Podaj nazwę miejscowości.' });
  const r = await request(app).post('/api/discovery/locations').send({ query: 'invalid' });
  expect(r.status).toBe(422); expect(r.headers['cache-control']).toBe('no-store');
  expect(r.headers['x-robots-tag']).toBe('noindex, nofollow'); expect(r.body).not.toHaveProperty('httpStatus');
});
test('provider exceptions cannot expose credentials or look like an empty successful result', async () => {
  lookupLocations.mockRejectedValue(new Error('private-provider-data'));
  const r = await request(app).post('/api/discovery/locations').send({ query: 'Nowy Targ' });
  expect(r.status).toBe(503); expect(JSON.stringify(r.body)).not.toContain('private-provider-data');
});
test('location API is rate-limited independently of paid provider search', async () => {
  lookupLocations.mockResolvedValue({ items: [] });
  const replies = [];
  for (let i = 0; i < 22; i++) replies.push(await request(app).post('/api/discovery/locations').send({ query: 'Nowy Targ' }));
  expect(replies.some(r => r.status === 429)).toBe(true); expect(lookupLocations.mock.calls.length).toBeLessThanOrEqual(20);
});
