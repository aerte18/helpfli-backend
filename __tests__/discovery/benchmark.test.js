const cases = require('../../discovery/benchmarkCases');
const { parseSearch } = require('../../discovery/config');
test.each(cases)('intent benchmark: %#', (input, expected) => {
  const parsed = parseSearch(typeof input === 'string' ? { description: input, city: 'Warszawa' } : input);
  expect(parsed.error ? parsed.code || 'invalid_search' : parsed.category.id).toBe(expected);
});
