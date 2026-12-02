const ProviderProfile = require('../models/ProviderProfile');
const User = require('../models/User');
const { withListableProviders } = require('./listableProviderQuery');
const { distanceKm } = require('../discovery/locations');

function profilePoint(profile) {
  const [lng, lat] = profile?.location?.coordinates || [];
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? { lat, lng } : null;
}
function userPoint(user) {
  const { lat, lng } = user?.locationCoords || {};
  // The old schema silently assigned this Warsaw point even to users elsewhere.
  if (lat === 52.2297 && lng === 21.0122 || lat === 0 && lng === 0) return null;
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? { lat, lng } : null;
}
function profileMatchesArea(profile, { bounds, center, radiusKm }) {
  const point = profilePoint(profile);
  if (!point) return false;
  if (bounds) return point.lat >= bounds.swLat && point.lat <= bounds.neLat && point.lng >= bounds.swLng && point.lng <= bounds.neLng;
  if (!center) return true;
  const distance = distanceKm(center, point);
  return distance <= radiusKm && (!Number.isFinite(profile.radius) || distance <= profile.radius);
}
async function findAreaProfiles({ bounds, center, radiusKm }) {
  const query = bounds ? { location: { $geoWithin: { $geometry: { type: 'Polygon', coordinates: [[
    [bounds.swLng, bounds.swLat], [bounds.neLng, bounds.swLat], [bounds.neLng, bounds.neLat], [bounds.swLng, bounds.neLat], [bounds.swLng, bounds.swLat],
  ]] } } } } : { location: { $geoWithin: { $centerSphere: [[center.lng, center.lat], radiusKm / 6371] } } };
  const profiles = await ProviderProfile.find(query).select('userId location radius').limit(5000).maxTimeMS(3000).lean();
  const latitudeSpan = radiusKm / 111;
  const longitudeSpan = center ? radiusKm / (111 * Math.max(0.01, Math.cos(center.lat * Math.PI / 180))) : 0;
  const box = bounds || { swLat: center.lat - latitudeSpan, neLat: center.lat + latitudeSpan, swLng: center.lng - longitudeSpan, neLng: center.lng + longitudeSpan };
  const legacy = await User.find(withListableProviders({ role: 'provider',
    'locationCoords.lat': { $gte: box.swLat, $lte: box.neLat }, 'locationCoords.lng': { $gte: box.swLng, $lte: box.neLng },
    $nor: [{ 'locationCoords.lat': 52.2297, 'locationCoords.lng': 21.0122 }, { 'locationCoords.lat': 0, 'locationCoords.lng': 0 }],
  })).select('_id locationCoords').limit(5000).maxTimeMS(3000).lean();
  const existing = new Set((await profilesForUsers(legacy)).filter(p => profilePoint(p)).map(p => String(p.userId)));
  const fallback = legacy.filter(p => !existing.has(String(p._id)) && userPoint(p)).map(p => ({ userId: p._id, location: { coordinates: [p.locationCoords.lng, p.locationCoords.lat] } }));
  return [...profiles, ...fallback].filter(profile => profileMatchesArea(profile, { bounds, center, radiusKm }));
}
async function profilesForUsers(users) {
  if (!users.length) return [];
  return ProviderProfile.find({ userId: { $in: users.map(p => p._id) } }).select('userId location radius').maxTimeMS(3000).lean();
}
function attachProfilePoints(users, profiles, center) {
  const byId = new Map(profiles.map(p => [String(p.userId), profilePoint(p)]));
  return users.map(p => {
    const point = byId.get(String(p._id)) || userPoint(p);
    return { ...p, _searchPoint: point, ...(point && center ? { _distance: distanceKm(center, point) } : {}) };
  });
}
module.exports = { profilePoint, profileMatchesArea, findAreaProfiles, profilesForUsers, attachProfilePoints, userPoint };
