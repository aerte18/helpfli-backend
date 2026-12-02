const { normalizeBrave } = require('../../discovery/braveSource');
const { businessFromSchema } = require('../../discovery/businessData');
const criteria = { city: { id: 'warszawa', label: 'Warszawa' }, category: { label: 'Hydraulika', pattern: /hydraulik/ } };
test('Brave profile description is a bounded plain-text search excerpt, not an invented company bio', () => {
  const results = normalizeBrave({ web: { results: [{ url: 'https://firma.pl/', title: 'Hydraulik Warszawa', description: '<b>Hydraulik Warszawa</b> ' + 'tekst '.repeat(200) }] } }, criteria);
  expect(results).toHaveLength(1); expect(results[0].description).not.toContain('<b>'); expect(results[0].description.length).toBeLessThanOrEqual(400);
  expect(results[0].descriptionKind).toBe('search_excerpt'); expect(results[0].verified).toBe(false); expect(results[0].phone).toBeNull();
});
test('source description is cleaned, and missing descriptions remain missing', () => {
  const schema = { '@type': 'Plumber', name: 'Hydraulik', url: 'https://firma.pl/', address: { addressLocality: 'Warszawa' }, description: '<p>Naprawy instalacji</p>' };
  const result = businessFromSchema(schema, { ...criteria, url: 'https://firma.pl/' });
  expect(result.description).toBe('Naprawy instalacji'); expect(result.descriptionKind).toBe('source');
  delete schema.description; expect(businessFromSchema(schema, { ...criteria, url: 'https://firma.pl/' }).description).toBeUndefined();
});
