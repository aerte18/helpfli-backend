const robotsParser = require('robots-parser');
const { safeGet, publicUrl } = require('./safeHttp');
const { schemasFromHtml, businessFromSchema } = require('./businessData');
const { sourceSettings, reserveSource } = require('./sourceSettings');
const UA = 'HelpfliDiscoveryBot';
async function enrichWebsite(result, criteria, signal, dependencies = {}) {
  const settings = sourceSettings('web_fetch');
  const url = publicUrl(result.sourceUrl);
  const allowedHosts = (process.env.DISCOVERY_WEB_FETCH_ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!settings.enabled || !url || !allowedHosts.includes(url.hostname)) return result;
  if (!await reserveSource('web_fetch', settings)) return result;
  const get = dependencies.get || safeGet;
  try {
    const robots = await get(`${url.origin}/robots.txt`, { allowedHosts, signal, maxBytes: 65536, timeoutMs: 2000 });
    // Conservative: unavailable/redirected robots, restrictions or crawl-delay => skip.
    if (robots.status !== 404 && (robots.status !== 200 || robotsParser(`${url.origin}/robots.txt`, robots.body).isAllowed(url.href, UA) !== true
      || Number(robotsParser(`${url.origin}/robots.txt`, robots.body).getCrawlDelay(UA) || 0) > 0)) return result;
    const response = await get(url.href, { allowedHosts, signal, maxBytes: 262144, timeoutMs: 2500 });
    if (response.status !== 200 || !response.contentType.includes('text/html')) return result;
    const matches = schemasFromHtml(response.body).map(s => businessFromSchema(s, { ...criteria, url: url.href })).filter(Boolean);
    // Multiple businesses on a directory page are not a single trustworthy contact.
    return matches.length === 1 ? { ...matches[0], provenance: [...(result.provenance || []), ...matches[0].provenance] } : result;
  } catch (_) { return result; }
}
module.exports = { enrichWebsite };
