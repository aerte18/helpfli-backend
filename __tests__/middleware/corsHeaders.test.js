const express = require('express');
const cors = require('cors');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const { API_CORS_ALLOWED_HEADERS } = require('../../config/corsHeaders');

test.each(['locations', 'search', 'intent'])('credentialed browser preflight supports discovery/%s', async endpoint => {
  const app = express();
  app.use(cors({ origin: 'https://helpfli.pl', credentials: true, methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: API_CORS_ALLOWED_HEADERS }));
  const response = await request(app).options(`/api/discovery/${endpoint}`)
    .set('Origin', 'https://helpfli.pl')
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'content-type,x-csrf-token');
  expect(response.status).toBe(204);
  expect(response.headers['access-control-allow-origin']).toBe('https://helpfli.pl');
  expect(response.headers['access-control-allow-credentials']).toBe('true');
  const headers = response.headers['access-control-allow-headers'].toLowerCase().split(',').map(s => s.trim());
  expect(headers).toEqual(expect.arrayContaining(['content-type', 'x-csrf-token']));
  expect(headers).not.toContain('*');
});

test('the production server uses the tested header policy', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
  expect(server).toMatch(/allowedHeaders:\s*API_CORS_ALLOWED_HEADERS/);
  expect(API_CORS_ALLOWED_HEADERS).toEqual(expect.arrayContaining(['Authorization', 'X-Guest-Id', 'X-CSRF-Token']));
});
