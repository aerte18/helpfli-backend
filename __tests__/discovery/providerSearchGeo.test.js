jest.mock('../../models/ProviderProfile', () => ({ find: jest.fn() }));
jest.mock('../../models/User', () => ({ find: jest.fn() }));
const Model = require('../../models/ProviderProfile');
const { profilePoint, profileMatchesArea, attachProfilePoints, findAreaProfiles } = require('../../utils/providerSearchGeo');
const profile = (lat, lng, radius = 50) => ({ userId: 'provider', location: { type: 'Point', coordinates: [lng, lat] }, radius });
test('legacy/default user coordinates never become a fabricated provider pin', () => {
  expect(attachProfilePoints([{ _id: 'provider', locationCoords: { lat: 52.2297, lng: 21.0122 } }], [])[0]._searchPoint).toBeNull();
  expect(profilePoint({ location: { coordinates: [NaN, 52] } })).toBeNull();
});
test('real profile coordinates win over historical User defaults', () => {
  expect(attachProfilePoints([{ _id: 'provider', locationCoords: { lat: 52.23, lng: 21.01 } }], [profile(49.48,20.03)])[0]._searchPoint).toEqual({ lat: 49.48, lng: 20.03 });
});
test('real legacy User coordinates are preserved when no ProviderProfile exists', () => {
  expect(attachProfilePoints([{ _id: 'provider', locationCoords: { lat: 49.48, lng: 20.03 } }], [])[0]._searchPoint).toEqual({ lat: 49.48, lng: 20.03 });
});
test('customer radius remains strict even if provider offers a 500 km travel range', () => {
  expect(profileMatchesArea(profile(52.4,21,500),{ center: {lat:52.2,lng:21}, radiusKm:20 })).toBe(false);
  expect(profileMatchesArea(profile(52.3,21,500),{ center: {lat:52.2,lng:21}, radiusKm:20 })).toBe(true);
});
test('provider travel range is respected in radius mode', () => {
  expect(profileMatchesArea(profile(52.3,21,2),{ center: {lat:52.2,lng:21}, radiusKm:20 })).toBe(false);
});
test('bounds are independent of previous GPS point and reject profiles outside the map', () => {
  const bounds={swLat:49.4,swLng:19.9,neLat:49.6,neLng:20.2};
  expect(profileMatchesArea(profile(49.48,20.03),{bounds})).toBe(true);
  expect(profileMatchesArea(profile(52.23,21.01),{bounds})).toBe(false);
});
test('database errors never silently remove the geographic restriction', async () => {
  const chain={select:()=>chain,limit:()=>chain,maxTimeMS:()=>chain,lean:()=>Promise.reject(new Error('db unavailable'))}; Model.find.mockReturnValue(chain);
  await expect(findAreaProfiles({center:{lat:52.2,lng:21},radiusKm:20})).rejects.toThrow('db unavailable');
});
