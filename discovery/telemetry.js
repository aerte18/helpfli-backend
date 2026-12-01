const { catalog } = require('./config');
function sanitizeDiscoveryProperties(p = {}) {
  if (!p || typeof p !== 'object') p = {};
  return {
    category: ['auto', ...catalog().categories.map(c => c.id)].includes(p.category) ? p.category : undefined,
    source: ['helpfli', 'google_places', 'web', 'brave', 'partner', 'website'].includes(p.source) ? p.source : undefined,
    status: ['ready', 'partial', 'no_results', 'failed'].includes(p.status) ? p.status : undefined,
    resultCount: typeof p.resultCount === 'number' && Number.isFinite(p.resultCount) ? Math.min(20, Math.max(0, Math.round(p.resultCount))) : undefined,
  };
}
module.exports = { sanitizeDiscoveryProperties };
