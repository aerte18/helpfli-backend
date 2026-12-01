const User = require('../models/User');
const Rating = require('../models/Rating');
const ProviderProfile = require('../models/ProviderProfile');
const { resolveServicesForSearchFilter } = require('../utils/resolveServiceSearch');
const { withListableProviders } = require('../utils/listableProviderQuery');
const { getPublicProviderName } = require('../utils/publicProviderName');
const { publicUrl } = require('./safeHttp');
const { distanceKm } = require('./locations');

async function searchInternal({ category, city }) {
  const { ids } = await resolveServicesForSearchFilter(category.slug || category.id);
  if (!ids.length) return [];
  // Pilot is city-based. User.locationCoords has historical defaults, so it
  // cannot establish a real distance or service radius. No fabricated km/ETA.
  let nearbyProfiles = null;
  if (city.center) {
    nearbyProfiles = await ProviderProfile.find({ location: { $geoWithin: { $centerSphere: [[city.center.lng, city.center.lat], city.radiusKm / 6371] } } })
      .select('userId location radius city').limit(1000).maxTimeMS(2500).lean();
    nearbyProfiles = nearbyProfiles.filter(p => {
      const [lng, lat] = p.location?.coordinates || [];
      const distance = distanceKm(city.center, { lat, lng });
      return Number.isFinite(distance) && distance <= city.radiusKm && (!Number.isFinite(p.radius) || distance <= p.radius);
    });
    if (!nearbyProfiles.length) return [];
  }
  const providers = await User.find(withListableProviders({
    role: 'provider', services: { $in: ids },
    ...(nearbyProfiles ? { _id: { $in: nearbyProfiles.map(p => p.userId) } }
      : { location: { $regex: `(?:^|[\\s,])${city.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[\\s,])`, $options: 'i' } }),
  })).select('_id name company location services')
    .populate('company', 'name website').sort({ _id: 1 }).limit(nearbyProfiles ? 1000 : 50).maxTimeMS(2500).lean();
  if (!providers.length) return [];
  // Only explicit profile coordinates; never historical default User coordinates.
  const profiles = nearbyProfiles || await ProviderProfile.find({ userId: { $in: providers.map(p => p._id) } })
    .select('userId location').maxTimeMS(1500).lean();
  const positions = new Map(profiles.map(p => {
    const [lng, lat] = p.location?.coordinates || [];
    const valid = Number.isFinite(lat) && Number.isFinite(lng) && lat >= 49 && lat <= 55 && lng >= 14 && lng <= 24.5
      && (!city.low || lat >= city.low.latitude && lat <= city.high.latitude && lng >= city.low.longitude && lng <= city.high.longitude);
    return [String(p.userId), valid ? { lat, lng } : null];
  }));
  const ratings = await Rating.aggregate([
    { $match: { to: { $in: providers.map(p => p._id) }, status: 'active', rating: { $gte: 1, $lte: 5 } } },
    { $group: { _id: '$to', rating: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]).option({ maxTimeMS: 1500 });
  const byId = new Map(ratings.map(r => [String(r._id), r]));
  return providers.map(p => {
    const r = byId.get(String(p._id));
    return {
      source: 'helpfli', sourceId: String(p._id), providerId: String(p._id),
      name: getPublicProviderName(p), profileUrl: `/provider/${p._id}`,
      website: publicUrl(p.company?.website)?.href || null,
      city: city.center ? profiles.find(profile => String(profile.userId) === String(p._id))?.city || '' : city.label, category: category.label,
      rating: r ? Math.round(r.rating * 10) / 10 : null, ratingCount: r?.count || 0,
      ratingSource: 'Helpfli', sponsored: false,
      position: positions.get(String(p._id)) || null,
      reasons: ['Usługa w profilu wykonawcy', city.center ? 'Lokalizacja profilu w wybranym promieniu; dojazd do potwierdzenia' : `${city.label} wskazane w profilu`],
      ...(city.center && positions.get(String(p._id)) ? { distanceKm: Math.round(distanceKm(city.center, positions.get(String(p._id))) * 10) / 10 } : {}),
      availabilityConfirmed: false, priceConfirmed: false,
    };
  }).sort((a, b) => (city.center ? a.distanceKm - b.distanceKm : 0) || b.ratingCount - a.ratingCount || (b.rating || 0) - (a.rating || 0)).slice(0, 5);
}
module.exports = { searchInternal };
