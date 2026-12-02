// Explicit opt-in integration suite: actual, ephemeral MongoDB; fake transport.
// NEVER load .env or accept an externally supplied database connection string.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server-core');
const Subscription = require('../../models/DiscoverySubscription');
const Job = require('../../models/DiscoveryMailJob');
const Quota = require('../../models/DiscoveryQuota');
const Suppression = require('../../models/DiscoveryEmailSuppression');
const MailEvent = require('../../models/DiscoveryMailEvent');
const User = require('../../models/User');
const Service = require('../../models/Service');
const Rating = require('../../models/Rating');
const Company = require('../../models/Company');
const ProviderProfile = require('../../models/ProviderProfile');
const Verification = require('../../models/Verification');
const UserSubscription = require('../../models/UserSubscription');
const SponsorCampaign = require('../../models/SponsorCampaign');
const ApiRequestLog = require('../../models/ApiRequestLog');
const { subscribe, confirm, unsubscribe, signedToken, processNext, canSend, mailConfig, CONSENT_VERSION } = require('../../discovery/subscriptions');
const { applyDeliveryEvent } = require('../../discovery/delivery');
const { reservePeriod, reserveExternalRequest } = require('../../discovery/quota');
const { searchInternal } = require('../../discovery/internalSource');
const { parseSearch } = require('../../discovery/config');
const { findAreaProfiles, attachProfilePoints, profilesForUsers } = require('../../utils/providerSearchGeo');

const originalEnv = { ...process.env };
const dbName = `helpfli_discovery_test_${crypto.randomBytes(8).toString('hex')}`;
const models = [Subscription, Job, Quota, Suppression, MailEvent, User, Service, Rating, Company, ProviderProfile, Verification, UserSubscription, SponsorCampaign, ApiRequestLog];
const address = 'local-only@example.test';
let server;
let captures;
const input = (extra = {}) => ({ email: address, audience: 'client', category: 'hydraulika', city: 'warszawa', marketingConsent: false, consentVersion: CONSENT_VERSION, ...extra });
async function subscriber(audience = 'client') { return Subscription.findOne({ audience }).select('+email'); }
async function requestAndConfirm(extra = {}) {
  await subscribe(input(extra));
  const pending = await subscriber(extra.audience || 'client');
  assert.ok(pending?.pending?.tokenNonce);
  assert.equal(await confirm(signedToken(pending, 'verify')), true);
  return subscriber(extra.audience || 'client');
}
async function allowAnotherRequest(sub) {
  await Subscription.updateOne({ _id: sub._id }, { $set: { nextRequestAt: new Date(0) } });
}
async function transport(message) {
  captures.push(message);
  return { ok: true, id: `test-message-${captures.length}` };
}
function delivery(job, type = 'email.delivered', id = job.providerMessageId) {
  return { type, created_at: new Date().toISOString(), data: {
    email_id: id, to: [address], tags: { discovery_job: job.correlationId },
  } };
}

before(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test', DISCOVERY_ENABLED: '1', DISCOVERY_EXTERNAL_ENABLED: '0',
    DISCOVERY_TOKEN_SECRET: crypto.randomBytes(32).toString('hex'), DISCOVERY_MAIL_MODE: 'test',
    DISCOVERY_MAIL_ALLOWLIST: address, RESEND_API_KEY: '', SMTP_HOST: '',
    MONGOMS_DOWNLOAD_MIRROR: 'https://fastdl.mongodb.org',
  });
  delete process.env.MONGOMS_DOWNLOAD_URL;
  delete process.env.MONGOMS_SYSTEM_BINARY;
  server = await MongoMemoryServer.create({
    binary: { version: '8.2.6', downloadDir: path.resolve(__dirname, '../../.test-tools/mongodb') },
    instance: { ip: '127.0.0.1', dbName },
  });
  const uri = server.getUri(dbName);
  const parsed = new URL(uri);
  assert.equal(parsed.hostname, '127.0.0.1'); assert.equal(parsed.pathname, `/${dbName}`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  assert.equal(mongoose.connection.db.databaseName, dbName);
  await Promise.all(models.map(model => model.init()));
}, { timeout: 240000 });

beforeEach(async () => {
  // All deletes are limited to records created in this uniquely named local DB.
  assert.equal(mongoose.connection.db.databaseName, dbName);
  await Promise.all(models.map(model => model.deleteMany({})));
  captures = [];
});

after(async () => {
  await mongoose.disconnect();
  if (server) await server.stop();
  process.env = originalEnv;
});

test('real Mongo: request → verification → confirmation → results, without granting marketing consent', async () => {
  await subscribe(input());
  let sub = await subscriber();
  assert.equal(sub.state, 'pending'); assert.equal(sub.consent.marketingEmail, false);
  assert.equal(await Job.countDocuments({ kind: 'verify' }), 1);
  assert.equal((await processNext()).state, 'dry_run'); assert.equal(captures.length, 0);
  assert.equal((await processNext({ dryRun: false, send: transport })).state, 'sent');
  assert.equal(captures.length, 1);
  assert.equal(await confirm(signedToken(sub, 'verify')), true);
  sub = await subscriber();
  assert.equal(sub.state, 'confirmed'); assert.equal(sub.consent.marketingEmail, false);
  assert.equal(sub.pending?.tokenNonce, undefined); assert.equal(sub.history.length, 1);
  assert.equal(await Job.countDocuments({ kind: 'invite' }), 0);
  assert.equal((await processNext({ dryRun: false, send: transport })).state, 'sent');
  assert.match(captures[1].html, /category=hydraulika/);
});

test('real Mongo: concurrent signup creates one record and one verification task', async () => {
  await Promise.all(Array.from({ length: 12 }, () => subscribe(input())));
  assert.equal(await Subscription.countDocuments({}), 1);
  assert.equal(await Job.countDocuments({ kind: 'verify' }), 1);
  const counters = await Quota.find({});
  assert.equal(counters.length, 1); assert.ok(counters[0].used <= 3);
});

test('real Mongo: concurrent workers claim a task only once', async () => {
  await subscribe(input());
  const results = await Promise.all(Array.from({ length: 16 }, () => processNext({ dryRun: false, send: transport })));
  assert.equal(captures.length, 1); assert.equal(results.filter(r => r.state === 'sent').length, 1);
  assert.equal(await Job.countDocuments({ state: 'sent' }), 1);
});

test('real Mongo: new criteria apply only after confirmation and supersede the old token/jobs', async () => {
  const old = await requestAndConfirm();
  const oldToken = signedToken(old, 'verify');
  const oldJob = await Job.findOne({ kind: 'results' });
  await allowAnotherRequest(old);
  await subscribe(input({ category: 'agd' }));
  const proposed = await subscriber();
  assert.equal(proposed.category, 'hydraulika'); assert.equal(proposed.pending.category, 'agd');
  assert.notEqual(proposed.pending.tokenNonce, old.tokenNonce);
  assert.equal(await confirm(signedToken(proposed, 'verify')), true);
  const current = await subscriber();
  assert.equal(current.category, 'agd'); assert.equal(current.history.length, 2);
  assert.equal(canSend(current, oldJob, mailConfig()), false);
  assert.equal(await confirm(oldToken), false);
});

test('real Mongo: unsubscribe replay is idempotent and re-subscribe requires a fresh proof', async () => {
  const old = await requestAndConfirm({ audience: 'provider', marketingConsent: true });
  const oldConfirm = signedToken(old, 'verify');
  const stop = signedToken(old, 'unsubscribe');
  assert.equal(await unsubscribe(stop), true); assert.equal(await unsubscribe(stop), true);
  let current = await subscriber('provider');
  assert.equal(current.history.length, 2); assert.equal(current.state, 'withdrawn');
  await allowAnotherRequest(current);
  await subscribe(input({ audience: 'provider', category: 'agd', marketingConsent: true }));
  current = await subscriber('provider');
  assert.equal(current.state, 'withdrawn'); assert.ok(current.pending.tokenNonce);
  assert.equal(await confirm(oldConfirm), false);
  assert.equal(await confirm(signedToken(current, 'verify')), true);
  current = await subscriber('provider');
  assert.equal(current.state, 'confirmed'); assert.equal(current.category, 'agd'); assert.equal(current.history.length, 3);
});

test('real Mongo: duplicate confirmation cannot enqueue duplicate results/invitations', async () => {
  await subscribe(input({ marketingConsent: true }));
  const token = signedToken(await subscriber(), 'verify');
  const confirmations = await Promise.all(Array.from({ length: 8 }, () => confirm(token)));
  assert.ok(confirmations.every(Boolean));
  assert.equal(await Job.countDocuments({ kind: 'results' }), 1);
  assert.equal(await Job.countDocuments({ kind: 'invite' }), 1);
  assert.equal((await subscriber()).history.length, 1);
});

test('real Mongo: hard recipient limit cannot be bypassed by switching audience', async () => {
  await subscribe(input()); const first = await subscriber(); await allowAnotherRequest(first);
  await subscribe(input({ audience: 'provider', marketingConsent: true }));
  await subscribe(input({ category: 'agd' }));
  const current = await subscriber(); await allowAnotherRequest(current);
  const nonce = current.pending.tokenNonce;
  await subscribe(input({ category: 'elektryka' }));
  assert.equal((await subscriber()).pending.tokenNonce, nonce);
  assert.equal((await Quota.findOne({})).used, 3);
});

test('real Mongo: atomic request quota never exceeds its hard cap under contention', async () => {
  const results = await Promise.all(Array.from({ length: 30 }, () => reservePeriod('isolated-counter', 5, new Date())));
  assert.equal(results.filter(Boolean).length, 5);
  assert.equal((await Quota.findById('isolated-counter')).used, 5);
});

test('real Mongo: monthly and daily external caps remain conservative under concurrent requests', async () => {
  const now = new Date();
  const results = await Promise.all(Array.from({ length: 15 }, () => reserveExternalRequest({ monthlyLimit: 7, dailyLimit: 2 }, now)));
  assert.equal(results.filter(Boolean).length, 2);
  const month = now.toISOString().slice(0, 7); const day = now.toISOString().slice(0, 10);
  assert.equal((await Quota.findById(`places:month:${month}`)).used, 7);
  assert.equal((await Quota.findById(`places:day:${day}`)).used, 2);
});

test('real Mongo: complaint blocks both audiences and is not cleared by late delivery/re-signup', async () => {
  await requestAndConfirm(); await requestAndConfirm({ audience: 'provider', marketingConsent: true });
  const job = await Job.findOne({ kind: 'results' });
  await Job.updateOne({ _id: job._id }, { $set: { providerMessageId: 'message1', state: 'sent' } });
  job.providerMessageId = 'message1';
  await Promise.all([applyDeliveryEvent(delivery(job, 'email.complained'), 'complaint1'), applyDeliveryEvent(delivery(job, 'email.complained'), 'complaint1')]);
  assert.equal(await Suppression.countDocuments({}), 1);
  assert.equal(await Subscription.countDocuments({ state: 'withdrawn' }), 2);
  assert.equal(await Job.countDocuments({ state: 'queued' }), 0);
  for (const sub of await Subscription.find({})) assert.equal(sub.history.filter(h => h.action === 'delivery_blocked').length, 1);
  await applyDeliveryEvent(delivery(job), 'late-delivered');
  assert.equal((await Job.findById(job._id)).state, 'complained');
  const count = await Job.countDocuments({}); await subscribe(input());
  assert.equal(await Job.countDocuments({}), count);
});

test('real Mongo: delivery before send response is preserved', async () => {
  await subscribe(input());
  const result = await processNext({ dryRun: false, send: async message => {
    const job = await Job.findOne({ correlationId: message.tags[0].value });
    await applyDeliveryEvent(delivery(job, 'email.delivered', 'early1'), 'early-event');
    return { ok: true, id: 'early1' };
  } });
  assert.equal(result.state, 'sent');
  const job = await Job.findOne({ kind: 'verify' });
  assert.equal(job.state, 'delivered'); assert.equal(job.providerMessageId, 'early1');
});

test('real Mongo: internal search excludes wrong city/service, closed accounts and hidden reviews', async () => {
  const leaf = await Service.create({ parent_slug: 'hydraulika', slug: 'hydraulika-naprawa-wycieku', name_pl: 'Naprawa wycieku', name_en: 'Leak repair', description: 'Test fixture' });
  const companyId = new mongoose.Types.ObjectId();
  await Company.collection.insertOne({ _id: companyId, name: 'Firma testowa', nip: 'test-only', email: 'company@example.test' });
  const fixture = (email, extra = {}) => ({ name: 'Osoba testowa', email, password: 'not-a-real-password', role: 'provider', isActive: true, services: [leaf._id], location: 'Warszawa', ...extra });
  const provider = await User.create(fixture('provider@example.test', { company: companyId }));
  await ProviderProfile.create({ userId: provider._id, location: { type: 'Point', coordinates: [21.012, 52.231] } });
  await User.create([
    fixture('other-city@example.test', { location: 'Kraków' }), fixture('inactive@example.test', { isActive: false }),
    fixture('wrong-service@example.test', { services: [] }), fixture('client@example.test', { role: 'client' }),
    fixture('anonymized@example.test', { anonymized: true }),
  ]);
  await Rating.create([
    { from: new mongoose.Types.ObjectId(), to: provider._id, rating: 5, status: 'active' },
    { from: new mongoose.Types.ObjectId(), to: provider._id, rating: 1, status: 'hidden' },
  ]);
  const found = await searchInternal(parseSearch({ category: 'hydraulika', city: 'warszawa' }));
  assert.equal(found.length, 1); assert.equal(found[0].name, 'Firma testowa');
  assert.equal(found[0].rating, 5); assert.equal(found[0].ratingCount, 1);
  assert.deepEqual(found[0].position, { lat: 52.231, lng: 21.012 });
  await ProviderProfile.deleteOne({ userId: provider._id });
  const withoutCoordinates = await searchInternal(parseSearch({ category: 'hydraulika', city: 'warszawa' }));
  assert.equal(withoutCoordinates[0].position, null); // User's old default is not a real map pin.
});

test('real Mongo: retention indexes exist, while recipient suppression has no expiry', async () => {
  for (const model of [Subscription, Job, Quota, MailEvent]) {
    const indexes = await model.collection.indexes();
    assert.ok(indexes.some(index => index.key.expiresAt === 1 && index.expireAfterSeconds === 0));
  }
  const indexes = await Suppression.collection.indexes();
  assert.equal(indexes.some(index => index.expireAfterSeconds !== undefined), false);
  const profileIndexes = await ProviderProfile.collection.indexes();
  assert.equal(profileIndexes.filter(index => index.key.userId === 1).length, 1);
  assert.equal(profileIndexes.find(index => index.key.userId === 1).unique, true);
});
test('real Mongo/API: original Home keeps service/area/verification filters and safe sponsored DTOs', async () => {
  const service = await Service.create({ parent_slug: 'hydraulika', slug: 'hydraulika-naprawa-wycieku', name_pl: 'Naprawa wycieku', name_en: 'Leak', description: 'Synthetic fixture' });
  async function provider(name, point, emailDomain = 'example.test') {
    return User.create({ name, email: `${name}@${emailDomain}`, password: 'synthetic-only', role: 'provider', isActive: true, locationCoords: point, services: [service._id], providerPaymentPreference: 'both' });
  }
  const point = { lat: 49.48, lng: 20.03 };
  const near = await provider('local-provider', point);
  const outside = await provider('far-provider', { lat: 52.3, lng: 21 });
  await provider('hidden-demo', point, 'helpfli.test');
  require('../../utils/demoAccounts').invalidateDemoUserIdCache();
  await Verification.create({ user: near._id, status: 'verified' });
  for (const [user, position] of [[near, 1], [outside, 2]]) await SponsorCampaign.create({ provider: user._id, service: '*', positions: [position], isActive: true, startAt: new Date(Date.now() - 60000), endAt: new Date(Date.now() + 60000) });
  const express = require('express'), request = require('supertest');
  const app = express(); app.use('/api/search', require('../../routes/search'));
  const response = await request(app).get('/api/search').query({ bbox: '49.4,19.9,49.6,20.2', service: service.slug, verifiedOnly: 'true' });
  assert.equal(response.status, 200); assert.equal(response.body.length, 1);
  assert.equal(response.body[0]._id, String(near._id)); assert.equal(response.body[0]._sponsored, true);
  assert.equal(response.body[0].verification.verified, true); assert.equal(response.body[0].lat, point.lat);
  for (const privateKey of ['email', 'password', 'resetPasswordToken']) assert.equal(Object.hasOwn(response.body[0], privateKey), false);
  const radius = await request(app).get('/api/search').query({ lat: point.lat, lng: point.lng, radius: 20, service: service.slug });
  assert.equal(radius.status, 200); assert.deepEqual(radius.body.map(p => p._id), [String(near._id)]);
  const composed = await request(app).get('/api/search').query({ q: 'nonexistent', paymentType: 'system' });
  assert.equal(composed.status, 200); assert.deepEqual(composed.body, []);
  for (const query of [{ bbox: 'invalid' }, { lat: 'oops', lng: '20' }, { lat: '49' }, { lat: '49', lng: '20', radius: '-1' }]) {
    assert.equal((await request(app).get('/api/search').query(query)).status, 422);
  }
});

test('real Mongo: integrated Home respects bounds, radius, legacy coordinates and authoritative profiles', async () => {
  async function provider(name, point, profilePoint, radius = 50) {
    const user = await User.create({ name, email: `${name}@example.test`, password: 'synthetic-only', role: 'provider', isActive: true,
      ...(point ? { locationCoords: point } : {}) });
    if (profilePoint) await ProviderProfile.create({ userId: user._id, location: { type: 'Point', coordinates: [profilePoint.lng, profilePoint.lat] }, radius });
    return user;
  }
  const center = { lat: 49.4775, lng: 20.032 };
  const legacy = await provider('legacy-real', center);
  const nearby = await provider('profile-real', null, { lat: 49.5, lng: 20.04 });
  await provider('schema-default', null);
  await provider('outside-radius', null, { lat: 49.8, lng: 20.03 }, 500);
  await provider('no-travel', null, { lat: 49.55, lng: 20.03 }, 1);
  await provider('profile-wins', center, { lat: 52.3, lng: 21 });
  const found = await findAreaProfiles({ center, radiusKm: 20 });
  assert.deepEqual(new Set(found.map(p => String(p.userId))), new Set([String(legacy._id), String(nearby._id)]));
  const users = await User.find({}).lean();
  const attached = attachProfilePoints(users, await profilesForUsers(users));
  assert.equal(attached.find(p => p.name === 'schema-default')._searchPoint, null);
  assert.deepEqual(attached.find(p => p.name === 'legacy-real')._searchPoint, center);
  const viewport = await findAreaProfiles({ bounds: { swLat: 49.7, swLng: 19.9, neLat: 49.9, neLng: 20.2 } });
  assert.deepEqual(viewport.map(p => String(p.userId)), [String(users.find(p => p.name === 'outside-radius')._id)]);
});

test('real Mongo: expanded catalog searches another city and service without synthetic positions', async () => {
  const previous = process.env.DISCOVERY_EXPANDED_ENABLED;
  try {
    process.env.DISCOVERY_EXPANDED_ENABLED = '1';
    const service = await Service.create({ parent_slug: 'sprzatanie', slug: 'sprzatanie-mieszkania', name_pl: 'Sprzątanie mieszkania', name_en: 'Cleaning', description: 'Synthetic fixture' });
    const provider = await User.create({ name: 'Kraków — test', email: 'cleaning@example.test', password: 'synthetic-only', role: 'provider', isActive: true, services: [service._id], location: 'Kraków, Polska' });
    await ProviderProfile.create({ userId: provider._id, location: { type: 'Point', coordinates: [19.94, 50.06] } });
    const criteria = parseSearch({ category: 'sprzatanie', city: 'Kraków' });
    assert.equal(criteria.error, undefined);
    const found = await searchInternal(criteria);
    assert.equal(found.length, 1); assert.equal(found[0].city, 'Kraków');
    assert.deepEqual(found[0].position, { lat: 50.06, lng: 19.94 });
    assert.equal((await searchInternal(parseSearch({ category: 'sprzatanie', city: 'Warszawa' }))).length, 0);
  } finally { if (previous === undefined) delete process.env.DISCOVERY_EXPANDED_ENABLED; else process.env.DISCOVERY_EXPANDED_ENABLED = previous; }
});

test('real Mongo: exact leaf + small town radius + provider travel range exclude wrong and distant profiles', async () => {
  const previous = process.env.DISCOVERY_EXPANDED_ENABLED;
  try {
    process.env.DISCOVERY_EXPANDED_ENABLED = '1';
    const leaf = await Service.create({ parent_slug: 'hydraulika', slug: 'hydraulika-naprawa-wycieku', name_pl: 'Naprawa wycieku', name_en: 'Leak', description: 'Synthetic fixture' });
    const otherLeaf = await Service.create({ parent_slug: 'hydraulika', slug: 'hydraulika-udraznianie-odplywow-i-kanalizacji', name_pl: 'Udrażnianie', name_en: 'Drain', description: 'Synthetic fixture' });
    async function provider(name, coords, radius, service = leaf._id) {
      const p = await User.create({ name, email: `${name}@example.test`, password: 'synthetic-only', role: 'provider', isActive: true, services: [service], location: 'Inna miejscowość' });
      if (coords) await ProviderProfile.create({ userId: p._id, city: 'Miejscowość wykonawcy', location: { type: 'Point', coordinates: coords }, radius });
      return p;
    }
    await provider('near', [20.0321, 49.4776], 5);
    await provider('neighbor', [20.032, 49.55], 20);
    await provider('no-travel', [20.032, 49.55], 1);
    await provider('outside', [20.032, 50.1], 100);
    await provider('wrong-leaf', [20.0321, 49.4776], 20, otherLeaf._id);
    await provider('default-coordinates-only', null, 50);
    const { signLocation } = require('../../discovery/locations');
    const token = signLocation({ id: 'simc:0961538', label: 'Nowy Targ', admin: 'MAŁOPOLSKIE', center: { lat: 49.4775, lng: 20.032 } });
    const found = await searchInternal(parseSearch({ category: 'hydraulika', service: leaf.slug, location: { token }, radiusKm: 20 }));
    assert.deepEqual(found.map(p => p.name), ['near', 'neighbor']);
    assert.ok(found[0].distanceKm < found[1].distanceKm);
    assert.ok(found.every(p => p.position && p.distanceKm <= 20));
    const gpsToken = signLocation({ id: 'simc:0961538', label: 'Nowy Targ', admin: 'MAŁOPOLSKIE',
      center: { lat: 49.4775, lng: 20.032 }, origin: { lat: 49.55, lng: 20.032 }, originMode: 'gps' });
    const fromGps = await searchInternal(parseSearch({ category: 'hydraulika', service: leaf.slug, location: { token: gpsToken }, radiusKm: 5 }));
    assert.deepEqual(new Set(fromGps.map(p => p.name)), new Set(['neighbor', 'no-travel']));
    assert.ok(fromGps.every(p => p.distanceKm <= 5)); // Search origin is not replaced by the town center.
  } finally { if (previous === undefined) delete process.env.DISCOVERY_EXPANDED_ENABLED; else process.env.DISCOVERY_EXPANDED_ENABLED = previous; }
});
