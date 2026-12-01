const { positiveInt } = require('./config');
const { reservePeriod } = require('./quota');
function sourceSettings(name, env = process.env) {
  const prefix = `DISCOVERY_${name.toUpperCase()}`;
  const dailyLimit = positiveInt(env[`${prefix}_DAILY_LIMIT`]);
  const monthlyLimit = positiveInt(env[`${prefix}_MONTHLY_LIMIT`]);
  const enabled = env.DISCOVERY_ENABLED === '1' && env[`${prefix}_ENABLED`] === '1'
    && env[`${prefix}_TERMS_REVIEWED`] === '1' && dailyLimit > 0 && monthlyLimit > 0;
  return { enabled, dailyLimit, monthlyLimit };
}
async function reserveSource(name, settings, now = new Date()) {
  if (!settings.enabled) return false;
  const day = now.toISOString().slice(0, 10);
  if (!await reservePeriod(`${name}:month:${day.slice(0, 7)}`, settings.monthlyLimit, now)) return false;
  return reservePeriod(`${name}:day:${day}`, settings.dailyLimit, now);
}
module.exports = { sourceSettings, reserveSource };
