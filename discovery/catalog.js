const { TOP_PL_CITIES } = require('../utils/polishCities');
const patterns = {
  'remont-wykonczenia': /malow|remont|tynk|glazur|plytk|gips/, 'stolarstwo-montaz': /stolar|montaz mebl|skladani.{0,8}mebl/,
  'sprzatanie': /sprzatan|sprzatani|mycie okien/, 'dom-ogrod': /ogrod|koszeni|trawnik|przycinani/,
  'it': /informatyk|komputer|laptop|sieci wifi|naprawa drukark/, 'slusarz-zabezpieczenia': /slusarz|otwarci.{0,8}zamk|wymiana zamk/,
  'klimatyzacja-ogrzewanie': /klimatyzac|pompa ciepla|pompy ciepla/, 'przeprowadzki-transport': /przeprowadzk|transport mebl/,
  'zlota-raczka': /zlota raczka/, 'zwierzeta': /opieka nad psem|petsitter|groomer|wyprowadzani.{0,8}ps/,
  'edukacja-korepetycje': /korepetyc|nauczyciel|lekcje jezyka/, 'rower-hulajnoga': /naprawa rower|serwis rower|naprawa hulajnog/,
  'gaz': /gazownik|instalacj.{0,8}gazow|piec gazow/, 'dezynsekcja-szkodniki': /dezynsekc|deratyzac|pluskw|karaluch/,
  'pomoc-24-7': /24\s*\/?\s*7|calodob|pogotow|awari.{0,30}(?:w nocy|nocna|weekend)/,
  'wynajem': /\bwynaj|\bwypozycz|\bnaj(?:em|mu)\b/,
};
let fullCatalog;
function expandedCategories(base) {
  if (fullCatalog) return fullCatalog;
  const categories = require('../data/categories_pl.json');
  const services = require('../data/services_catalog.json');
  const { normalize } = require('./config');
  fullCatalog = categories.map(c => {
    const old = base.find(item => item.id === c.id);
    const children = services.filter(s => s.parent_slug === c.id).map(s => ({
      id: s.slug, label: s.name_pl, query: `${c.name} ${s.name_pl}`,
      tier: s.tier, offerOnlySuggested: s.offer_only_suggested === true, b2b: s.b2b === true,
      pattern: servicePattern(s.name_pl),
    }));
    const categoryPattern = old?.pattern || patterns[c.id] || keywordPattern(c.name);
    return { id: c.id, label: c.name, query: old?.query || c.name,
      type: old?.type, pattern: c.id === 'agd-rtv' ? /\bagd\b|\brtv\b|pralk|zmywark|lodowk|piekarnik|telewiz|smart tv|soundbar/ : categoryPattern,
      services: children, normalizedLabel: normalize(c.name) };
  });
  return fullCatalog;
}
function keywordPattern(label) {
  const { normalize } = require('./config');
  const words = normalize(label).split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !['inne', 'oraz', 'opisz', 'problem'].includes(w));
  return words.length ? new RegExp(`\\b(?:${words.map(w => w.slice(0, Math.max(4, w.length - 2))).join('|')})`) : /$a/;
}
function servicePattern(label) {
  const { normalize } = require('./config');
  const words = [...new Set(normalize(label).split(/[^a-z0-9]+/).filter(w => w.length >= 3).map(w => w.slice(0, 5)))];
  const actions = words.filter(w => /^(monta|napra|serwi|wymia|insta|konfi|podla)/.test(w));
  const generic = new Set(['inne', 'oraz', 'opisz', 'probl', 'miesz', 'lokal', 'domu']);
  const targets = words.filter(w => !actions.includes(w) && !generic.has(w));
  return targets.length ? new RegExp(`${actions.length ? `(?=.*(?:${actions.join('|')}))` : ''}(?=.*(?:${targets.join('|')})).*`) : /$a/;
}
function inferService(text, category) {
  const { normalize } = require('./config');
  const value = ` ${normalize(text).replace(/[^a-z0-9]+/g, ' ')} `;
  const services = category?.services || [];
  if (category?.id === 'agd-rtv' && /pralk|zmywark|lodowk|piekarnik/.test(value) && !/monta|podlac|instal|zabud/.test(value)) return services.find(s => s.id === 'agd-rtv-naprawa-agd') || null;
  const generic = new Set(['monta', 'napra', 'serwi', 'wymia', 'konfi', 'podla', 'insta', 'przeg', 'regul', 'pomoc', 'uslug', 'domu', 'miesz', 'inne', 'opisz', 'probl']);
  const words = value.trim().split(/\s+/).filter(w => w.length >= 4).map(w => w.slice(0, 5));
  const action = w => /^(monta|napra|serwi|wymia|konfi|podla|insta|nabi|odgrz)/.test(w);
  const requestedActions = words.filter(action);
  const scores = services.filter(s => !/^inne\b/i.test(s.label)).map(s => {
    const normalized = normalize(s.label).replace(/[^a-z0-9]+/g, ' ').trim();
    const candidateActions = normalized.split(' ').map(w => w.slice(0, 5)).filter(action);
    if (requestedActions.length && candidateActions.length && !candidateActions.some(w => requestedActions.includes(w))) return { service: s, score: 0 };
    const exact = normalized && value.includes(` ${normalized} `);
    const specific = [...new Set(normalized.split(' ').filter(w => w.length >= 4).map(w => w.slice(0, 5)).filter(w => !generic.has(w)))];
    return { service: s, score: exact ? 100 : specific.filter(w => words.includes(w)).length };
  }).filter(s => s.score > 0).sort((a, b) => b.score - a.score);
  return scores.length && (scores.length === 1 || scores[0].score > scores[1].score) ? scores[0].service : null;
}
function expandedCities(warsaw) {
  return TOP_PL_CITIES.map(c => c.slug === warsaw.id ? { ...warsaw, aliases: c.aliases }
    : { id: c.slug, label: c.name, aliases: c.aliases });
}
function detectCategories(text, categories) {
  const { normalize } = require('./config');
  const value = ` ${normalize(text).replace(/[^a-z0-9]+/g, ' ')} `;
  // A machine/car/tool is not evidence that the customer wants to rent it.
  // Apply this gate only to automatic category detection: a customer's explicit
  // manual choice of "Wynajem" can still infer its service from the item name.
  const eligible = categories.filter(c => c.id !== 'wynajem' || patterns.wynajem.test(value));
  const exact = eligible.filter(c => c.services?.some(s => !/^inne\b/i.test(s.label)
    && value.includes(` ${normalize(s.label).replace(/[^a-z0-9]+/g, ' ').trim()} `)));
  if (exact.length) return exact;
  if (/monta|podlac|instal|serwi|napraw|wymian/.test(value)) {
    const specific = eligible.filter(c => inferService(text, c));
    if (specific.length === 1) return specific;
  }
  const strong = eligible.filter(c => c.pattern.test(normalize(text)));
  if (strong.length) return strong;
  return eligible.filter(c => inferService(text, c));
}
module.exports = { expandedCategories, expandedCities, inferService, keywordPattern, detectCategories };
