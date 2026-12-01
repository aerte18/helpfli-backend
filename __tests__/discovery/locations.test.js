const { lookupLocations, normalizeLocations, readLocation, withRadius } = require('../../discovery/locations');
function feature(id, name, lng = 20.032, lat = 49.478, region = 'MAŁOPOLSKIE') {
  return { geometry: { type: 'Point', coordinates: [lng, lat] }, properties: {
    miejsc_idTERYT: id, miejsc_nazwa: name, gm_nazwa: name, pow_nazwa: 'powiat testowy', woj_nazwa: region } };
}
const reply = features => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ features }) });
test('same-name localities remain distinct, repeated SIMC entries merge, coordinates must be real', () => {
  const data = normalizeLocations({ features: [feature('0961538', 'Nowy Targ'), feature('0961538', 'Nowy Targ'),
    feature('0157434', 'Nowy Targ', 19.185, 53.898, 'POMORSKIE'), feature('0000001', 'Błędny', null, null)] });
  expect(data).toHaveLength(2); expect(data[0].id).not.toBe(data[1].id); expect(data[0].admin).not.toBe(data[1].admin);
});
test('lookup is fixed-host, bounded, attributed, cached and issues tamper-evident selections', async () => {
  const get = jest.fn().mockResolvedValue(reply([feature('0961538', 'Nowy Targ')]));
  const first = await lookupLocations({ query: 'Nowy Targ' }, { get });
  const next = await lookupLocations({ query: 'Nowy Targ' }, { get });
  expect(get).toHaveBeenCalledTimes(1); expect(first.attribution).toContain('GUS');
  expect(readLocation(next.items[0].token)).toMatchObject({ label: 'Nowy Targ', source: 'gus' });
  const [url, options] = get.mock.calls[0];
  expect(new URL(url).hostname).toBe('geo.stat.gov.pl'); expect(new URL(url).searchParams.get('idx')).toBe('msc');
  expect(options).toMatchObject({ allowedHosts: ['geo.stat.gov.pl'], maxBytes: 524288, timeoutMs: 4500 });
});
test.each(['', 'x', '500600700', 'foo@example.com', 'ul. Testowa 4', 'https://localhost', { $ne: null }])('contact/address/operator input is not sent to location provider: %#', async query => {
  const get = jest.fn(); expect((await lookupLocations({ query }, { get })).httpStatus).toBe(422); expect(get).not.toHaveBeenCalled();
});
test('GPS is opt-in, rounded and used only to suggest towns, never to auto-confirm one', async () => {
  const get = jest.fn().mockResolvedValue(reply([feature('0000101', 'GPS test', 20.654, 50.123)]));
  const result = await lookupLocations({ point: { lat: 50.123456, lng: 20.654321 } }, { get });
  const url = get.mock.calls[0][0];
  expect(url).not.toContain('50.123456'); expect(url).not.toContain('20.654321');
  expect(new URL(url).pathname).toBe('/api/fts/ref/qn');
  expect(new URL(url).searchParams.get('bboxm')).toBe('soft');
  expect(result).not.toHaveProperty('selected'); expect(result.items).toHaveLength(1);
  const selection = readLocation(result.items[0].token);
  expect(selection.origin).toEqual({ lat: 50.12, lng: 20.65 });
  expect(selection.center).toEqual({ lat: 50.123, lng: 20.654 });
  expect(withRadius(selection, 20).center).toEqual(selection.origin);
});
test.each([{ lat: 0, lng: 0 }, { lat: '50', lng: 20 }, { lat: NaN, lng: 20 }])('invalid GPS never reaches upstream: %#', async point => {
  const get = jest.fn(); expect((await lookupLocations({ point }, { get })).httpStatus).toBe(422); expect(get).not.toHaveBeenCalled();
});
test('provider failures cannot become cached empty results or fake positions', async () => {
  const get = jest.fn().mockResolvedValueOnce({ status: 503 }).mockResolvedValueOnce(reply([feature('0000123', 'Wieliczka')]));
  await expect(lookupLocations({ query: 'Wieliczka' }, { get })).rejects.toThrow('locations_unavailable');
  expect((await lookupLocations({ query: 'Wieliczka' }, { get })).items).toHaveLength(1); expect(get).toHaveBeenCalledTimes(2);
});
