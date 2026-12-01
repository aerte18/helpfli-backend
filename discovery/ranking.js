const { normalize } = require('./config');
const { publicUrl } = require('./safeHttp');
function identityKeys(result) {
  const website = publicUrl(result.website || result.sourceUrl);
  const city = normalize(result.city), address = normalize(result.address), name = normalize(result.name);
  const keys = [`${result.source}:${result.sourceId}`];
  if (result.listingType === 'web_result' && website) keys.push(`page:${website.href}`);
  if (result.listingType === 'business' && website && address && name) keys.push(`branch:${website.hostname.replace(/^www\./, '')}:${city}:${address}:${name}`);
  if (result.listingType === 'business' && result.phone && city && name) keys.push(`phone:${result.phone}:${city}:${name}:${address}`);
  return keys;
}
function rankBusinesses(results) {
  const merged = [], byKey = new Map();
  for (const result of results) {
    if (!result || !['brave', 'website', 'partner'].includes(result.source) || typeof result.sourceId !== 'string' || typeof result.name !== 'string') continue;
    const keys = identityKeys(result);
    const index = keys.map(k => byKey.get(k)).find(v => v !== undefined);
    if (index === undefined) {
      const i = merged.push({ ...result, provenance: [...(result.provenance || [])] }) - 1;
      for (const key of keys) byKey.set(key, i);
    } else {
      const old = merged[index];
      const richer = result.listingType === 'business' && old.listingType !== 'business' ? result : old;
      merged[index] = { ...richer, phone: richer.phone || result.phone || old.phone || null,
        position: richer.position || result.position || old.position || null,
        provenance: [...new Map([...(old.provenance || []), ...(result.provenance || [])].map(p => [`${p.source}:${p.url}`, p])).values()],
      };
      for (const key of keys) byKey.set(key, index);
    }
  }
  return merged.map(result => {
    const reasons = [], missing = [];
    let score = 0;
    if (result.evidence?.category) { score += 40; reasons.push('Źródło wskazuje zgodność z usługą'); }
    else missing.push('Zakres usługi do potwierdzenia');
    if (result.evidence?.city) { score += 30; reasons.push('Źródło wskazuje wybrane miasto'); }
    else missing.push('Dokładny obszar obsługi do potwierdzenia');
    if (result.phone) { score += 15; reasons.push('Udostępniony numer kontaktowy'); }
    else missing.push('Brak potwierdzonego telefonu');
    if (result.listingType === 'business') score += 10;
    if (result.position) score += 5;
    // This measures evidence of query fit, NOT quality, verification or availability.
    return { ...result, matching: { score, reasons, missing }, verified: false, registrationStatus: 'not_linked' };
  }).sort((a, b) => b.matching.score - a.matching.score || a.sourceId.localeCompare(b.sourceId)).slice(0, 10);
}
module.exports = { rankBusinesses, identityKeys };
function linkRegistered(businesses, profiles) {
  const linked = profiles.map(p => ({ ...p, relatedSources: [] }));
  const remaining = businesses.filter(b => {
    if (b.listingType !== 'business') return true;
    const host = publicUrl(b.website)?.hostname.replace(/^www\./, '');
    if (!host) return true;
    const matches = linked.filter(p => normalize(p.name) === normalize(b.name) && normalize(p.city) === normalize(b.city)
      && publicUrl(p.website)?.hostname.replace(/^www\./, '') === host);
    // Never infer registration from a similar name alone or pick between accounts.
    if (matches.length !== 1) return true;
    matches[0].relatedSources.push(...(b.provenance || []));
    return false;
  });
  return { businesses: remaining, profiles: linked };
}
module.exports.linkRegistered = linkRegistered;
