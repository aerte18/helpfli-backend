jest.mock('../../discovery/delivery', () => ({ applyDeliveryEvent: jest.fn() }));
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const { applyDeliveryEvent } = require('../../discovery/delivery');
const router = require('../../routes/discovery_email_webhook');
const savedEnv = { ...process.env };
const secretBytes = Buffer.from('local-test-webhook-secret-only');
const secret = `whsec_${secretBytes.toString('base64')}`;
const app = express(); app.use('/hook', express.raw({ type: 'application/json', limit: '128kb' }), router);
const raw = JSON.stringify({ type: 'email.delivered', created_at: new Date().toISOString(), data: { email_id: 'id1', to: ['test@example.test'] } });
function headers(payload = raw, time = Math.floor(Date.now() / 1000)) {
  const id = 'msg_local_test';
  const signature = crypto.createHmac('sha256', secretBytes).update(`${id}.${time}.${payload}`).digest('base64');
  return { 'Content-Type': 'application/json', 'svix-id': id, 'svix-timestamp': String(time), 'svix-signature': `v1,${signature}` };
}
beforeEach(() => { jest.resetAllMocks(); process.env.DISCOVERY_RESEND_WEBHOOK_SECRET = secret; applyDeliveryEvent.mockResolvedValue({ processed: true }); });
afterAll(() => { process.env = savedEnv; });
test('verifies actual SDK signatures using original bytes', async () => {
  const result = await request(app).post('/hook').set(headers()).send(raw);
  expect(result.status).toBe(200); expect(applyDeliveryEvent).toHaveBeenCalledWith(JSON.parse(raw), 'msg_local_test');
});
test('tampering with any raw bytes is rejected before processing', async () => {
  expect((await request(app).post('/hook').set(headers()).send(`${raw} `)).status).toBe(400);
  expect(applyDeliveryEvent).not.toHaveBeenCalled();
});
test('stale but correctly signed request is rejected by SDK timestamp validation', async () => {
  expect((await request(app).post('/hook').set(headers(raw, Math.floor(Date.now() / 1000) - 600)).send(raw)).status).toBe(400);
  expect(applyDeliveryEvent).not.toHaveBeenCalled();
});
test('unsigned requests never change delivery or suppression state', async () => {
  expect((await request(app).post('/hook').set('Content-Type', 'application/json').send(raw)).status).toBe(400);
  expect(applyDeliveryEvent).not.toHaveBeenCalled();
});
test('database failure returns retryable 503 instead of falsely acknowledging delivery', async () => {
  applyDeliveryEvent.mockRejectedValue(new Error('DB failure'));
  expect((await request(app).post('/hook').set(headers()).send(raw)).status).toBe(503);
});
test('unconfigured secret fails closed', async () => {
  delete process.env.DISCOVERY_RESEND_WEBHOOK_SECRET;
  expect((await request(app).post('/hook').set(headers()).send(raw)).status).toBe(503);
  expect(applyDeliveryEvent).not.toHaveBeenCalled();
});
