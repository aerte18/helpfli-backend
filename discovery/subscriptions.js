const crypto = require('crypto');
const Subscription = require('../models/DiscoverySubscription');
const Job = require('../models/DiscoveryMailJob');
const User = require('../models/User');
const { parseSearch } = require('./config');
const { getFrontendUrl } = require('../utils/publicUrl');
const { sendMail } = require('../utils/email');
const { sender } = require('../utils/mailTransportConfig');
const Suppression = require('../models/DiscoveryEmailSuppression');
const { reservePeriod } = require('./quota');
const { emailKey, normalizeEmail } = require('./emailIdentity');

const CONSENT_VERSION = 'discovery-email-v1';
const CONSENT_TEXT = 'Chcę otrzymywać od Helpfli e-maile zachęcające do założenia konta i informacje o możliwościach platformy. Zgodę mogę wycofać w każdej chwili.';
const genericResponse = { message: 'Jeśli zgłoszenie może zostać przyjęte, otrzymasz e-mail z potwierdzeniem. Sprawdź również spam.' };
function mailConfig() {
  const mode = process.env.DISCOVERY_MAIL_MODE || 'off';
  const allowlist = (process.env.DISCOVERY_MAIL_ALLOWLIST || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const secret = process.env.DISCOVERY_TOKEN_SECRET || '';
  // Live campaigns stay unavailable until delivery webhooks, global suppression
  // and production consent/deliverability checks have been implemented.
  const enabled = process.env.DISCOVERY_ENABLED === '1' && secret.length >= 32 && mode === 'test' && allowlist.length > 0;
  return { enabled, mode, allowlist, secret };
}
function signedToken(subscription, purpose) {
  const { secret } = mailConfig();
  if (secret.length < 32) throw new Error('mail_not_configured');
  const nonce = purpose === 'verify' ? subscription.pending?.tokenNonce || subscription.tokenNonce : subscription.tokenNonce;
  const payload = `${subscription._id}.${nonce}`;
  return `${payload}.${crypto.createHmac('sha256', secret).update(`discovery:${purpose}:${payload}`).digest('hex')}`;
}
function tokenId(token, purpose) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(token)) return null;
  const [id, nonce] = token.split('.');
  const expected = signedToken({ _id: id, tokenNonce: nonce }, purpose);
  return crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected)) ? { _id: id, tokenNonce: nonce } : null;
}
async function enqueue(subscription, kind, dueAt = new Date()) {
  const nonce = kind === 'verify' ? subscription.pending?.tokenNonce : subscription.tokenNonce;
  if (!nonce) return;
  const jobId = `${subscription._id}:${nonce}:${kind}`;
  try {
    await Job.updateOne({ _id: jobId }, { $setOnInsert: {
      subscriptionId: subscription._id, tokenNonce: nonce,
      correlationId: crypto.createHash('sha256').update(jobId).digest('hex'), kind, state: 'queued', dueAt,
      expiresAt: subscription.expiresAt,
    } }, { upsert: true });
  } catch (e) { if (e.code !== 11000) throw e; }
}
async function subscribe(input) {
  const settings = mailConfig();
  if (!settings.enabled) return { httpStatus: 503, message: 'Zapisy e-mail są obecnie wyłączone.' };
  const email = normalizeEmail(input?.email);
  if (email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || !['client', 'provider'].includes(input.audience)) {
    return { httpStatus: 422, message: 'Podaj poprawny adres e-mail i rodzaj zgłoszenia.' };
  }
  const parsed = parseSearch({ category: input.category, city: input.city });
  if (parsed.error) return { httpStatus: 422, message: parsed.error };
  if (typeof input.marketingConsent !== 'boolean' || (input.audience === 'provider' && !input.marketingConsent)
    || (input.marketingConsent && input.consentVersion !== CONSENT_VERSION)) {
    return { httpStatus: 422, message: 'Sprawdź zakres i aktualną treść zgody e-mail.' };
  }
  if (settings.mode === 'test' && !settings.allowlist.includes(email)) return genericResponse;
  const recipientKey = emailKey(email);
  if (await Suppression.exists({ _id: recipientKey })) return genericResponse;
  // The stable subscription retains its active consent while a separate,
  // unconfirmed proposal can be replaced. Merely knowing an email cannot change
  // someone else's active criteria/consent or restart a withdrawn campaign.
  const id = crypto.createHmac('sha256', settings.secret).update(`${input.audience}:${email}`).digest('hex');
  const now = new Date();
  const existing = await Subscription.findById(id);
  if (existing?.nextRequestAt > now) {
    if (existing.pending?.verifyExpiresAt > now) await enqueue(existing, 'verify');
    return genericResponse;
  }
  // Shared recipient/day cap across both audiences, in addition to the IP cap.
  if (!await reservePeriod(`discovery:verify:${recipientKey}:${now.toISOString().slice(0, 10)}`, 3, now)) return genericResponse;
  const pending = {
    tokenNonce: crypto.randomBytes(16).toString('hex'), category: parsed.category.id, city: parsed.city.id,
    verifyExpiresAt: new Date(now.getTime() + 24 * 3600000),
    consent: { marketingEmail: input.marketingConsent, version: CONSENT_VERSION,
      text: input.marketingConsent ? CONSENT_TEXT : '', source: 'discovery_form', requestedAt: now },
  };
  let subscription;
  try {
    subscription = await Subscription.findOneAndUpdate({ _id: id,
      $or: [{ nextRequestAt: { $lte: now } }, { nextRequestAt: { $exists: false } }],
    }, {
      $set: { pending, emailKey: recipientKey, nextRequestAt: new Date(now.getTime() + 10 * 60000) },
      $max: { expiresAt: new Date(now.getTime() + 7 * 86400000) },
      $setOnInsert: {
        email, audience: input.audience, tokenNonce: pending.tokenNonce,
        category: pending.category, city: pending.city, state: 'pending',
        verifyExpiresAt: pending.verifyExpiresAt, consent: { marketingEmail: false },
      },
    }, { upsert: true, new: true });
  } catch (e) {
    if (e.code === 11000) return genericResponse;
    throw e;
  }
  await enqueue(subscription, 'verify');
  return genericResponse;
}
async function confirm(token) {
  const id = tokenId(token, 'verify');
  if (!id) return false;
  const now = new Date();
  const proposal = await Subscription.findOne({ _id: id._id,
    'pending.tokenNonce': id.tokenNonce, 'pending.verifyExpiresAt': { $gt: now }, expiresAt: { $gt: now },
  }).select('+email');
  if (proposal && await Suppression.exists({ _id: emailKey(proposal.email) })) return false;
  const pending = proposal?.pending;
  const pendingConsent = pending?.consent?.toObject ? pending.consent.toObject() : pending?.consent || { marketingEmail: false };
  // Compare-and-swap on proposal nonce: an older token cannot confirm a newer
  // request, including after unsubscribe/re-subscribe or concurrent changes.
  const changes = pending ? {
    $set: { category: pending.category, city: pending.city, tokenNonce: pending.tokenNonce,
      state: 'confirmed', confirmedAt: now, expiresAt: new Date(now.getTime() + 30 * 86400000),
      activeExpiresAt: new Date(now.getTime() + 30 * 86400000),
      consent: { ...pendingConsent, confirmedAt: now },
    },
    $unset: { pending: '', withdrawnAt: '', withdrawnNonce: '' },
    $push: { history: { action: 'confirmed', at: now, tokenNonce: pending.tokenNonce,
      category: pending.category, city: pending.city, consent: pending.consent } },
  } : null;
  const subscription = pending ? await Subscription.findOneAndUpdate({ _id: id._id,
    'pending.tokenNonce': id.tokenNonce, 'pending.verifyExpiresAt': { $gt: now }, expiresAt: { $gt: now },
  }, changes, { new: true }) : null;
  // An intentional replay can repair a crash between confirmation and queueing.
  const active = subscription || await Subscription.findOne({ ...id, state: 'confirmed', activeExpiresAt: { $gt: now }, expiresAt: { $gt: now } });
  if (!active) return false;
  if (active.audience === 'client') await enqueue(active, 'results');
  if (active.consent.marketingEmail) await enqueue(active, 'invite', new Date(now.getTime() + 60000));
  return true;
}
async function unsubscribe(token) {
  const id = tokenId(token, 'unsubscribe');
  if (!id) return false;
  const now = new Date();
  const identity = { _id: id._id,
    $or: [{ tokenNonce: id.tokenNonce }, { 'pending.tokenNonce': id.tokenNonce }, { withdrawnNonce: id.tokenNonce }],
  };
  const result = await Subscription.updateOne({ ...identity,
    $and: [{ $or: [{ state: { $ne: 'withdrawn' } }, { 'pending.tokenNonce': { $exists: true } }] }],
  }, { $set: {
    state: 'withdrawn', withdrawnAt: now, withdrawnNonce: id.tokenNonce, 'consent.withdrawnAt': now,
  }, $unset: { pending: '' }, $addToSet: { history: {
    action: 'withdrawn', at: now, tokenNonce: id.tokenNonce,
  } } });
  if (result.matchedCount) await Job.updateMany({ subscriptionId: id._id, state: 'queued' }, { $set: { state: 'suppressed', outcome: 'withdrawn' } });
  return result.matchedCount > 0 || Boolean(await Subscription.findOne({ ...identity, state: 'withdrawn' }));
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function messageFor(subscription, kind) {
  const base = getFrontendUrl();
  const unsubscribeUrl = `${base}/find/unsubscribe#token=${signedToken(subscription, 'unsubscribe')}`;
  const footer = `<p><a href="${escapeHtml(unsubscribeUrl)}">Wyłącz te wiadomości</a></p>`;
  if (kind === 'verify') return {
    subject: 'Helpfli — potwierdź zamówione wiadomości',
    html: `<p>Otrzymaliśmy prośbę o wiadomości Helpfli dla kategorii ${escapeHtml(subscription.pending?.category || subscription.category)}, Warszawa. Potwierdź adres tylko, jeśli to Twoje zgłoszenie.</p><p>Zakres: ${subscription.pending?.consent?.marketingEmail ? 'link do wyszukiwania lub zaproszenie oraz e-maile o możliwościach Helpfli' : 'wyłącznie zamówiony link do aktualnego wyszukiwania'}.</p><p><a href="${escapeHtml(`${base}/find/confirm#token=${signedToken(subscription, 'verify')}`)}">Potwierdź adres e-mail</a></p><p>Link jest ważny 24 godziny. Nowy wniosek zastępuje wcześniejszy link potwierdzenia. Jeśli nie wysłano zgłoszenia, zignoruj wiadomość.</p>${footer}`,
  };
  if (kind === 'results') return {
    subject: 'Helpfli — wróć do wyszukiwania wykonawców',
    html: `<p>Twoje kryteria: ${escapeHtml(subscription.category)}, Warszawa.</p><p><a href="${escapeHtml(`${base}/find?category=${subscription.category}&city=warszawa`)}">Sprawdź aktualne wyniki</a></p><p>Wyniki są pobierane ponownie po kliknięciu „Znajdź wykonawców”. Dostępność i ceny potwierdzisz z firmą.</p>${footer}`,
  };
  const provider = subscription.audience === 'provider';
  return {
    subject: kind === 'reminder' ? 'Helpfli — przypomnienie o możliwości utworzenia profilu' : 'Helpfli — dołącz do platformy usług lokalnych',
    html: `<p>${provider ? 'Dodaj profil, określ usługi i obszar działania, aby klienci mogli Cię znaleźć w Helpfli.' : 'Możesz utworzyć konto, aby dodawać zlecenia i porównywać otrzymane oferty.'}</p><p><a href="${escapeHtml(`${base}/register?role=${provider ? 'provider' : 'client'}`)}">${provider ? 'Dodaj profil wykonawcy' : 'Załóż konto klienta'}</a></p><p>Ta wiadomość nie oznacza otrzymania konkretnego zlecenia ani gwarancji klientów.</p>${footer}`,
  };
}
function canSend(subscription, job, settings, now = new Date()) {
  if (!subscription || subscription.expiresAt <= now) return false;
  if (settings.mode === 'test' && !settings.allowlist.includes(subscription.email)) return false;
  if (job.kind === 'verify') return Boolean(subscription.pending
    && job.tokenNonce === subscription.pending.tokenNonce && subscription.pending.verifyExpiresAt > now);
  if (subscription.state !== 'confirmed' || !subscription.activeExpiresAt || subscription.activeExpiresAt <= now
    || subscription.tokenNonce !== job.tokenNonce) return false;
  return job.kind === 'results' || Boolean(subscription.consent?.marketingEmail && subscription.consent.confirmedAt && !subscription.consent.withdrawnAt);
}
async function processNext({ dryRun = true, send = sendMail } = {}) {
  const settings = mailConfig();
  if (!settings.enabled) return { state: 'disabled' };
  const now = new Date();
  if (dryRun) {
    const job = await Job.findOne({ state: 'queued', dueAt: { $lte: now } }).sort({ dueAt: 1 }).lean();
    return { state: job ? 'dry_run' : 'idle', ...(job ? { jobId: job._id, kind: job.kind } : {}) };
  }
  // Atomic claim. A crashed/ambiguous attempt is NEVER retried automatically:
  // without provider idempotency that could send a duplicate email.
  const job = await Job.findOneAndUpdate({ state: 'queued', dueAt: { $lte: now } },
    { $set: { state: 'sending', startedAt: now } }, { new: true, sort: { dueAt: 1 } });
  if (!job) return { state: 'idle' };
  let transportStarted = false;
  try {
    let subscription = await Subscription.findById(job.subscriptionId).select('+email');
    const marketing = ['invite', 'reminder'].includes(job.kind);
    if (!canSend(subscription, job, settings, now)) subscription = null;
    if (subscription && marketing) {
      const escapedEmail = subscription.email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (await User.exists({ email: { $regex: `^${escapedEmail}$`, $options: 'i' } })) subscription = null;
    }
    // Re-read consent immediately before sending, not just at enqueue time.
    if (subscription) subscription = await Subscription.findById(subscription._id).select('+email');
    if (!mailConfig().enabled || !canSend(subscription, job, mailConfig(), new Date())
      || await Suppression.exists({ _id: emailKey(subscription.email) })) {
      await Job.updateOne({ _id: job._id }, { $set: { state: 'suppressed', outcome: 'recipient_not_eligible' } });
      return { state: 'suppressed' };
    }
    transportStarted = true;
    const result = await send({ to: subscription.email, ...messageFor(subscription, job.kind),
      from: sender(), requireSenderIdentity: true,
      idempotencyKey: job.correlationId, tags: [{ name: 'discovery_job', value: job.correlationId }],
    });
    // A transport failure may be ambiguous (e.g. accepted then timeout).
    const state = result?.ok ? 'sent' : 'unknown';
    // Delivery webhooks may arrive before the send promise resolves. Never
    // overwrite delivered/bounced/complained with a later transport response.
    await Job.updateOne({ _id: job._id, state: 'sending' }, { $set: { state, outcome: result?.ok ? 'accepted_by_transport' : 'transport_unconfirmed', ...(result?.ok ? { sentAt: new Date(), providerMessageId: result.id || result.messageId || '' } : {}) } });
    if (result?.ok && job.kind === 'invite') {
      try { await enqueue(subscription, 'reminder', new Date(Date.now() + 72 * 3600000)); } catch { return { state, followupPending: true }; }
    }
    return { state };
  } catch {
    await Job.updateOne({ _id: job._id, state: 'sending' }, { $set: { state: transportStarted ? 'unknown' : 'failed', outcome: transportStarted ? 'transport_unconfirmed' : 'worker_failed' } });
    return { state: transportStarted ? 'unknown' : 'failed' };
  }
}
module.exports = { CONSENT_TEXT, CONSENT_VERSION, mailConfig, signedToken, tokenId, subscribe, confirm, unsubscribe, messageFor, canSend, processNext };
