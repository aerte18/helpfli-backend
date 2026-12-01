jest.mock('../../middleware/authMiddleware', () => ({ authMiddleware: (req, res, next) => {
  if (!req.get('Authorization')) return res.status(401).json({ message: 'Unauthorized' });
  req.user = { role: req.get('x-test-role') || 'client' }; next();
} }));
jest.mock('../../discovery/operationalStatus', () => ({ operationalStatus: jest.fn() }));
const express = require('express');
const request = require('supertest');
const { operationalStatus } = require('../../discovery/operationalStatus');
const router = require('../../routes/discovery');
const app = express(); app.use('/api/discovery', router);
beforeEach(() => jest.resetAllMocks());
test('anonymous caller cannot read diagnostic state', async () => {
  expect((await request(app).get('/api/discovery/admin/status')).status).toBe(401);
  expect(operationalStatus).not.toHaveBeenCalled();
});
test.each(['client', 'provider', 'company_owner', 'company_manager'])('%s cannot inspect administrative state', async role => {
  expect((await request(app).get('/api/discovery/admin/status').set('Authorization', 'test').set('x-test-role', role)).status).toBe(403);
  expect(operationalStatus).not.toHaveBeenCalled();
});
test('admin can read aggregate operational data', async () => {
  operationalStatus.mockResolvedValue({ jobs: [{ _id: 'queued', count: 2 }], blockedRecipients: 1 });
  const response = await request(app).get('/api/discovery/admin/status').set('Authorization', 'test').set('x-test-role', 'admin');
  expect(response.status).toBe(200); expect(response.body.jobs[0].count).toBe(2); expect(response.headers['cache-control']).toBe('no-store');
});
test('database error produces an explicit unavailable status', async () => {
  operationalStatus.mockRejectedValue(new Error('private database details'));
  const response = await request(app).get('/api/discovery/admin/status').set('Authorization', 'test').set('x-test-role', 'admin');
  expect(response.status).toBe(503); expect(JSON.stringify(response.body)).not.toContain('private database');
});
