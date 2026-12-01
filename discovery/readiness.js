const { config } = require('./config');
const { mailConfig } = require('./subscriptions');
const { senderReadiness } = require('../utils/mailTransportConfig');
const { sourceSettings } = require('./sourceSettings');

function readiness() {
  const search = config();
  const mail = mailConfig();
  const checks = [
    { id: 'discovery', label: 'Wyszukiwarka włączona', ok: search.enabled, requiredFor: ['internal', 'external', 'mail', 'brave', 'partner', 'ai'], setting: 'DISCOVERY_ENABLED=1' },
    { id: 'external_flag', label: 'Źródło zewnętrzne włączone', ok: process.env.DISCOVERY_EXTERNAL_ENABLED === '1', requiredFor: ['external'], setting: 'DISCOVERY_EXTERNAL_ENABLED=1' },
    { id: 'places_key', label: 'Klucz serwerowy Places skonfigurowany (nie dotyczy UI Kit)', ok: search.externalMode === 'ui_kit' || Boolean(process.env.DISCOVERY_PLACES_API_KEY), requiredFor: ['external'], setting: 'DISCOVERY_PLACES_API_KEY; UI Kit: osobny klucz przeglądarkowy w frontendzie' },
    { id: 'places_terms', label: 'Przegląd warunków źródła odnotowany', ok: process.env.DISCOVERY_PLACES_TERMS_REVIEWED === '1', requiredFor: ['external'], setting: 'DISCOVERY_PLACES_TERMS_REVIEWED=1' },
    { id: 'quotas', label: 'Limity prób API skonfigurowane', ok: search.dailyLimit > 0 && search.monthlyLimit > 0, requiredFor: ['external'], setting: 'DISCOVERY_EXTERNAL_DAILY_LIMIT / DISCOVERY_EXTERNAL_MONTHLY_LIMIT' },
    { id: 'mail_secret', label: 'Sekret linków e-mail skonfigurowany', ok: mail.secret.length >= 32, requiredFor: ['mail'], setting: 'DISCOVERY_TOKEN_SECRET (min. 32 znaki)' },
    { id: 'mail_test', label: 'Poczta w trybie testowym z listą odbiorców', ok: mail.mode === 'test' && mail.allowlist.length > 0, requiredFor: ['mail'], setting: 'DISCOVERY_MAIL_MODE=test / DISCOVERY_MAIL_ALLOWLIST' },
    { id: 'transport', label: 'Transport i tożsamość nadawcy skonfigurowane', ok: senderReadiness().ok, requiredFor: ['mail'], setting: 'DISCOVERY_MAIL_FROM + zweryfikowany nadawca Resend lub zgodne konto SMTP/OAuth2' },
    { id: 'webhook', label: 'Sekret webhooka Resend skonfigurowany', ok: Boolean(process.env.DISCOVERY_RESEND_WEBHOOK_SECRET), requiredFor: [], setting: 'DISCOVERY_RESEND_WEBHOOK_SECRET' },
    { id: 'brave', label: 'Wyszukiwanie sieciowe przygotowane', ok: sourceSettings('brave').enabled && Boolean(process.env.DISCOVERY_BRAVE_API_KEY), requiredFor: ['brave'], setting: 'DISCOVERY_BRAVE_ENABLED / TERMS_REVIEWED / DAILY_LIMIT / MONTHLY_LIMIT / API_KEY' },
    { id: 'partner', label: 'Licencjonowane źródło partnerskie przygotowane', ok: sourceSettings('partner').enabled && Boolean(process.env.DISCOVERY_PARTNER_URL && process.env.DISCOVERY_PARTNER_ATTRIBUTION), requiredFor: ['partner'], setting: 'DISCOVERY_PARTNER_ENABLED / TERMS_REVIEWED / DAILY_LIMIT / MONTHLY_LIMIT / URL / ATTRIBUTION' },
    { id: 'intent_model', label: 'Model interpretacji przygotowany', ok: sourceSettings('ai').enabled && Boolean(process.env.ANTHROPIC_API_KEY), requiredFor: ['ai'], setting: 'DISCOVERY_AI_ENABLED / TERMS_REVIEWED / DAILY_LIMIT / MONTHLY_LIMIT + ANTHROPIC_API_KEY' },
  ];
  return {
    enabled: search.enabled, externalEnabled: search.externalEnabled, externalMode: search.externalMode, mailEnabled: mail.enabled,
    liveMailAvailable: false,
    additionalSources: {
      brave: sourceSettings('brave').enabled && Boolean(process.env.DISCOVERY_BRAVE_API_KEY),
      partner: sourceSettings('partner').enabled && Boolean(process.env.DISCOVERY_PARTNER_URL && process.env.DISCOVERY_PARTNER_ATTRIBUTION),
      websiteEnrichment: sourceSettings('web_fetch').enabled && Boolean(process.env.DISCOVERY_WEB_FETCH_ALLOWED_HOSTS),
      intentModel: sourceSettings('ai').enabled && Boolean(process.env.ANTHROPIC_API_KEY),
      expandedCatalog: process.env.DISCOVERY_EXPANDED_ENABLED === '1',
    },
    limits: { dailyRequests: search.dailyLimit, monthlyRequests: search.monthlyLimit },
    checks,
    // Configuration is not proof of working billing, data quality or delivery.
    note: 'To kontrola konfiguracji. Jakość wyników, warunki konta i doręczenie na prawdziwe skrzynki wymagają oddzielnych testów.',
  };
}
module.exports = { readiness };
