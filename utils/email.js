const nodemailer = require('nodemailer');
const { smtpOptions, sender, senderReadiness } = require('./mailTransportConfig');
let Resend = null;
try {
  ({ Resend } = require('resend'));
} catch (_) {
  // Resend SDK is optional at runtime; SMTP fallback remains available.
}

let transporter = null;
function getTransporter(strict = false, env = process.env) {
  if (!strict && env === process.env && transporter) return transporter;
  if (!env.SMTP_HOST) return null;
  const created = nodemailer.createTransport(smtpOptions(env, { requireTls: strict }));
  // Strict sends use the credentials just checked, never a cached other account.
  if (!strict && env === process.env) transporter = created;
  return created;
}

async function recordDelivery({ to, subject, result, provider }) {
  try {
    const NotificationLog = require('../models/NotificationLog');
    const recipient = (Array.isArray(to) ? to.join(', ') : String(to || '')).slice(0, 500);
    await NotificationLog.create({
      type: 'other',
      channel: 'email',
      status: result?.ok ? 'sent' : 'failed',
      subject: String(subject || '').slice(0, 300),
      recipient,
      sentAt: result?.ok ? new Date() : undefined,
      error: result?.ok ? undefined : String(result?.reason || 'mail_send_failed').slice(0, 1000),
      metadata: {
        provider,
        providerMessageId: result?.id || result?.messageId || null
      }
    });
  } catch (logError) {
    // Brak logu nie może zablokować wiadomości transakcyjnej.
    console.error('[email] delivery log failed:', logError?.message || logError);
  }
}

async function sendMail({ to, subject, html, attachments = [], idempotencyKey, tags, from: requestedFrom, requireSenderIdentity = false }, { logDelivery = recordDelivery, env = process.env } = {}) {
  let result;
  let provider = 'none';
  if (requireSenderIdentity && !requestedFrom) requestedFrom = sender(env);
  if (requireSenderIdentity) {
    const check = senderReadiness(env, requestedFrom);
    if (!check.ok) {
      result = { ok: false, reason: check.reason };
      await logDelivery({ to, subject, result, provider: check.provider });
      return result;
    }
  }

  // Prefer Resend when RESEND_API_KEY is set (ignore SMTP_* for sending).
  if (env.RESEND_API_KEY) {
    provider = 'resend';
    if (!Resend) {
      result = { ok: false, reason: 'resend_sdk_missing' };
      await logDelivery({ to, subject, result, provider });
      return result;
    }
    try {
      const client = new Resend(env.RESEND_API_KEY);
      const from =
        requestedFrom || env.EMAIL_FROM || "Helpfli <helpfli@outlook.com>";
      const payload = {
        from,
        to: Array.isArray(to) ? to : [to],
        subject,
        html,
      };
      if (Array.isArray(tags) && tags.length) payload.tags = tags;
      if (attachments && attachments.length > 0) {
        payload.attachments = attachments.map((a) => ({
          filename: a.filename || "attachment",
          content: Buffer.isBuffer(a.content)
            ? a.content.toString("base64")
            : typeof a.content === "string"
              ? a.content
              : Buffer.from(a.content || "").toString("base64"),
        }));
      }
      const response = idempotencyKey
        ? await client.emails.send(payload, { idempotencyKey })
        : await client.emails.send(payload);
      result = response?.error
        ? { ok: false, reason: response.error.message || 'resend_send_failed' }
        : { ok: true, id: response?.data?.id || response?.id };
    } catch (e) {
      result = {
        ok: false,
        reason: e?.message || "resend_send_failed",
      };
    }
    await logDelivery({ to, subject, result, provider });
    return result;
  }

  provider = 'smtp';
  try {
    const t = getTransporter(requireSenderIdentity, env);
    if (!t) {
      result = { ok: false, reason: 'mail_provider_not_configured' };
      await logDelivery({ to, subject, result, provider: 'none' });
      return result;
    }
    const info = await t.sendMail({
      from: requestedFrom || env.EMAIL_FROM || env.SMTP_FROM || 'Helpfli <helpfli@outlook.com>',
      to, subject, html, attachments
    });
    result = { ok: true, messageId: info.messageId };
  } catch (error) {
    result = { ok: false, reason: error?.message || 'smtp_send_failed' };
  }
  await logDelivery({ to, subject, result, provider });
  return result;
}

module.exports = { sendMail };






















