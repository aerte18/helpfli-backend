const { sanitizeDiscoveryProperties } = require('../../discovery/telemetry');
test('discovery analytics never includes free text, client contacts or provider identifiers', () => {
  const safe = sanitizeDiscoveryProperties({
    category: 'hydraulika', source: 'google_places', status: 'partial', resultCount: 2,
    description: 'Private problem and address', email: 'private@example.test', phone: '123456789', sourceId: 'external-id', token: 'secret',
  });
  expect(safe).toEqual({ category: 'hydraulika', source: 'google_places', status: 'partial', resultCount: 2 });
});
test('rejects disguised contacts in nominally safe dimensions', () => {
  const safe = sanitizeDiscoveryProperties({ category: 'person@example.test', source: '123456789', status: 'Address 23', resultCount: Infinity });
  expect(JSON.stringify(safe)).toBe('{}');
  expect(sanitizeDiscoveryProperties({ resultCount: 999 }).resultCount).toBe(20);
});
