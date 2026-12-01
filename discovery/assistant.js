const { catalog, config, normalize } = require('./config');
const { classifyIntent } = require('./intentModel');
const { detectCategories, inferService } = require('./catalog');
const { readLocation } = require('./locations');
function mentions(text, value) {
  return ` ${normalize(text).replace(/[^a-z0-9]/g, ' ')} `.includes(` ${normalize(value).replace(/[^a-z0-9]/g, ' ')} `);
}
function corrected(text) {
  return /\b(nie|zamiast)\b/i.test(text) && /\btylko\b/i.test(text) ? text.split(/\btylko\b/i).at(-1).trim() : text;
}
async function assist(input, dependencies = {}) {
  if (!config().enabled) return { httpStatus: 503, message: 'Asystent wyszukiwania jest wyłączony.' };
  if (!input || !Array.isArray(input.messages) || !input.messages.length || input.messages.length > 10
    || input.messages.some(m => !m || !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || !m.content.trim() || m.content.length > 1500)
    || input.messages.at(-1).role !== 'user' || input.messages.reduce((n, m) => n + m.content.length, 0) > 5000) {
    return { httpStatus: 422, message: 'Rozmowa musi zawierać do 10 krótkich wiadomości i kończyć się wiadomością użytkownika.' };
  }
  const available = catalog();
  const users = input.messages.filter(m => m.role === 'user');
  const canonicalId = id => id === 'agd' && available.categories.some(c => c.id === 'agd-rtv') ? 'agd-rtv' : id;
  let category = null, city = null, ambiguous = false, ambiguousCity = false;
  for (const message of [...users].reverse()) {
    let text = normalize(message.content);
    if (/\b(nie|zamiast)\b/.test(text) && /\btylko\b/.test(text)) text = text.split(/\btylko\b/).at(-1);
    const hits = detectCategories(text, available.categories);
    if (hits.length) { category = hits.length === 1 ? hits[0] : null; ambiguous = hits.length > 1; break; }
  }
  for (const message of [...users].reverse()) {
    const hits = available.cities.filter(c => [c.id, c.label, ...(c.aliases || [])].some(v => mentions(corrected(message.content), v)));
    if (hits.length) { city = hits.length === 1 ? hits[0] : null; ambiguousCity = hits.length > 1; break; }
  }
  if (!category && !ambiguous) category = available.categories.find(c => c.id === canonicalId(input.category)) || null;
  if (!city && !ambiguousCity) city = available.cities.find(c => c.id === input.city) || null;
  let mode = 'rules';
  let predictedService = null;
  const confirmedLocation = input.location && readLocation(input.location.token);
  if ((!category && !ambiguous) || (!city && !confirmedLocation)) {
    const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 5500);
    try {
      const prediction = await (dependencies.classify || classifyIntent)(input.messages, available, abort.signal);
      if (prediction) {
        mode = 'model';
        if (!category && !ambiguous) category = available.categories.find(c => c.id === canonicalId(prediction.category)) || null;
        predictedService = category?.services?.find(s => s.id === prediction.service) || null;
        if (!city && !ambiguousCity) city = available.cities.find(c => c.id === prediction.city) || null;
      }
    } catch { mode = 'rules_fallback'; }
    finally { clearTimeout(timer); }
  }
  let service = predictedService || category?.services?.find(s => s.id === input.service) || null;
  if (category) for (const message of service || input.service === '*' ? [users.at(-1)] : [...users].reverse()) {
    let text = normalize(message.content);
    if (/\b(nie|zamiast)\b/.test(text) && /\btylko\b/.test(text)) text = text.split(/\btylko\b/).at(-1);
    const detected = inferService(text, category);
    if (detected) { service = detected; break; }
    if (detectCategories(text, available.categories).some(c => c.id === category.id)) { service = null; break; }
  }
  let location = confirmedLocation;
  const latest = corrected(users.at(-1).content.trim());
  const locationMatch = latest.match(/(?:^|\s)(?:w|we)\s+([\p{Lu}][\p{L}’'()-]+(?:\s+[\p{Lu}][\p{L}’'()-]+){0,3})[.!?]?$/u)
    || latest.match(/^(?:w|we)\s+([\p{L}][\p{L} .’'()-]{1,70})[.!?]?$/iu);
  const correctionIsLocality = latest !== users.at(-1).content.trim() && !detectCategories(latest, available.categories).length
    && /^[\p{L} .’'()-]{2,70}$/u.test(latest);
  const locationQuery = locationMatch?.[1]?.trim() || (correctionIsLocality ? latest : null);
  const knownLatest = available.cities.some(c => [c.id, c.label, ...(c.aliases || [])].some(v => mentions(latest, v)));
  if (location && (ambiguousCity || city && normalize(city.label) !== normalize(location.label)
    || locationQuery && !mentions(locationQuery, location.label) && !knownLatest)) location = null;
  if (location) city = { id: location.label, label: location.label };
  else if (locationQuery && !knownLatest) city = null;
  const description = users.map(m => m.content.trim()).join('\n').slice(0, 2000);
  const urgent = /piln|dzis|awari|natychmiast/.test(normalize(description));
  const safety = /zapach gazu|wyciek gazu|pozar|porazeni|dym z gniazd|pali sie/.test(normalize(description));
  const needs = [...(!category ? ['category'] : []), ...(!city ? ['city'] : [])];
  const reply = needs.includes('category') ? ambiguous
    ? 'W opisie jest kilka usług. Wybierz jedną do tego wyszukiwania; pozostałe możemy wyszukać osobno.'
    : 'Jakiego rodzaju pomocy potrzebujesz? Opisz problem dokładniej albo wybierz usługę poniżej.'
    : needs.includes('city') ? `Szukamy: ${category.label}. W jakim mieście ma być wykonana usługa?`
    : `Mogę wyszukać: ${service?.label || category.label}, ${city.label}.${!service && category.services?.length ? ' Możesz doprecyzować podkategorię poniżej lub przeszukać całą kategorię.' : ''} Chcesz zobaczyć wykonawców i kontakty czy przygotować zlecenie do zatwierdzenia?`;
  return {
    mode, ready: needs.length === 0, needs, reply,
    safety: safety ? 'Opis może wskazywać zagrożenie. Nie polegaj wyłącznie na wyszukiwarce — skontaktuj się ze służbami ratunkowymi, jeśli istnieje bezpośrednie niebezpieczeństwo.' : null,
    criteria: { category: category?.id || '', service: service?.id || (input.service === '*' ? '*' : ''), city: city?.id || '',
      ...(location ? { location: { ...location, token: input.location.token } } : {}), description, urgency: urgent ? 'urgent' : 'standard' },
    ...(locationQuery && !knownLatest && !location ? { locationQuery } : {}),
    // Classification never creates orders, sends offers or contacts a provider.
    actions: needs.length ? [] : ['search', 'prepare_order'],
  };
}
module.exports = { assist, mentions };
