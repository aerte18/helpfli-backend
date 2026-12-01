// Pure configuration checks: no credentials are returned by the readiness check.
function mailbox(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return null;
  const input = value.trim();
  const address = input.includes('<') ? /^[^<>]*<([^<>]+)>$/.exec(input)?.[1] : input;
  return address && /^[^\s<>@,;]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address)
    ? address.toLowerCase() : null;
}
function sender(env = process.env) {
  return env.DISCOVERY_MAIL_FROM || env.EMAIL_FROM || env.SMTP_FROM || 'Helpfli <helpfli@outlook.com>';
}
function placeholder(value) {
  return !value || /example|changeme|your[-_ ]|app_password|test@/i.test(value);
}
function smtpOptions(env = process.env, { requireTls = false } = {}) {
  const type = (env.SMTP_AUTH_TYPE || 'login').toLowerCase();
  if (!['login', 'oauth2'].includes(type)) throw new Error('smtp_auth_type_invalid');
  const port = Number(env.SMTP_PORT || 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('smtp_port_invalid');
  const secure = env.SMTP_SECURE === 'true';
  let auth;
  if (type === 'oauth2') {
    if (!env.SMTP_USER || !env.SMTP_ACCESS_TOKEN) throw new Error('smtp_oauth2_credentials_missing');
    // Provider-agnostic access token. No Google-specific refresh flow for Outlook.
    auth = { type: 'OAuth2', user: env.SMTP_USER, accessToken: env.SMTP_ACCESS_TOKEN };
  } else if (env.SMTP_USER && env.SMTP_PASS) {
    auth = { user: env.SMTP_USER, pass: env.SMTP_PASS };
  }
  return {
    host: env.SMTP_HOST, port, secure, auth,
    requireTLS: !secure && (requireTls || type === 'oauth2' || env.SMTP_REQUIRE_TLS === 'true'),
    ...(requireTls ? { connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 } : {}),
  };
}
function senderReadiness(env = process.env, from = sender(env)) {
  const address = mailbox(from);
  const provider = env.RESEND_API_KEY ? 'resend' : 'smtp';
  const fail = reason => ({ ok: false, provider, reason });
  if (!address) return fail('mail_sender_invalid');
  const consumer = /@(outlook|hotmail|live|msn|gmail|yahoo)\./i.test(address);
  if (provider === 'resend') {
    // Consumer domains cannot be verified as the sender's own Resend domain.
    return consumer ? fail('resend_requires_owned_sender_domain') : { ok: true, provider, reason: 'configured_not_verified' };
  }
  if (!env.SMTP_HOST) return fail('mail_provider_not_configured');
  if (mailbox(env.SMTP_USER) !== address) return fail('smtp_sender_identity_mismatch');
  const outlook = /@(outlook|hotmail|live|msn)\./i.test(address);
  if (outlook && ((env.SMTP_AUTH_TYPE || '').toLowerCase() !== 'oauth2'
    || env.SMTP_HOST.toLowerCase() !== 'smtp-mail.outlook.com'
    || Number(env.SMTP_PORT || 587) !== 587 || env.SMTP_SECURE === 'true')) {
    return fail('outlook_requires_oauth2_starttls');
  }
  try { smtpOptions(env, { requireTls: true }); } catch (error) { return fail(error.message); }
  const credential = (env.SMTP_AUTH_TYPE || '').toLowerCase() === 'oauth2' ? env.SMTP_ACCESS_TOKEN : env.SMTP_PASS;
  if (placeholder(env.SMTP_USER) || placeholder(credential)) return fail('smtp_credentials_missing_or_placeholder');
  return { ok: true, provider, reason: 'configured_not_verified' };
}
module.exports = { mailbox, sender, smtpOptions, senderReadiness };
