import { settings } from '../config.js';
import { BadRequestError, ConflictError } from '../core/errors.js';
import { ACTIVE_RIDE_STATUSES, Driver, DriverLocation, Ride } from '../models/index.js';

const toRad = (deg) => (deg * Math.PI) / 180;

export function haversineKm(lat1, lng1, lat2, lng2) {
  const radius = 6371.0;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dphi = toRad(lat2 - lat1);
  const dlambda = toRad(lng2 - lng1);
  const value = Math.sin(dphi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return 2 * radius * Math.asin(Math.sqrt(value));
}

export function activeRideForDriver(driver_id) {
  return Ride.findOne({ driver_id, status: { $in: ACTIVE_RIDE_STATUSES } })
    .sort({ created_at: -1 })
    .lean();
}

/**
 * Persist one or more GPS points for a driver.
 *
 * Every point is validated before anything is written, so a bad point rejects
 * the whole batch (the SQL service got this by rolling back its transaction).
 * History goes to `driver_locations`; the newest point (by recorded_at) is
 * mirrored onto the driver document so matching never has to aggregate history.
 */
export async function storeLocations(driver_id, points) {
  const driver = await Driver.findById(driver_id).select('availability').lean();
  const activeRide = await activeRideForDriver(driver_id);
  if (!driver || (!driver.availability?.is_online && !activeRide)) {
    throw new ConflictError('Driver is offline; location sharing is disabled');
  }
  const now = new Date();
  const limit = now.getTime() + 5 * 60 * 1000;
  const docs = points.map((point) => {
    const recorded_at = point.recorded_at ? new Date(point.recorded_at) : now;
    if (recorded_at.getTime() > limit) {
      throw new BadRequestError('Location timestamp cannot be in the future');
    }
    return {
      driver_id,
      ride_id: activeRide ? activeRide._id : null,
      latitude: point.lat,
      longitude: point.lng,
      accuracy_m: point.accuracy_m ?? null,
      heading: point.heading ?? null,
      speed: point.speed ?? null,
      source: point.source || 'gps',
      recorded_at,
      received_at: now,
    };
  });

  await DriverLocation.insertMany(docs, { ordered: true });

  const newest = docs.reduce((best, doc) => (doc.recorded_at >= best.recorded_at ? doc : best));
  await Driver.updateOne({ _id: driver_id }, { $set: { 'availability.last_heartbeat_at': now } });
  await Driver.updateOne(
    {
      _id: driver_id,
      $or: [
        { last_location: { $exists: false } },
        { last_location: null },
        { 'last_location.recorded_at': { $lte: newest.recorded_at } },
      ],
    },
    {
      $set: {
        last_location: {
          latitude: newest.latitude,
          longitude: newest.longitude,
          accuracy_m: newest.accuracy_m,
          heading: newest.heading,
          speed: newest.speed,
          source: newest.source,
          recorded_at: newest.recorded_at,
          received_at: newest.received_at,
        },
      },
    },
  );
  return docs.length;
}

export const storeLocation = (driver_id, point) => storeLocations(driver_id, [point]);

export async function latestLocation(driver_id) {
  const driver = await Driver.findById(driver_id).select('last_location').lean();
  return driver?.last_location ?? null;
}

export function isFresh(location, maxAgeSeconds) {
  if (!location) return false;
  const age = maxAgeSeconds || settings.location_fresh_seconds;
  return (Date.now() - new Date(location.recorded_at).getTime()) / 1000 <= age;
}

/** Returns [eligible, reason]. */
export async function driverIsEligible(driver_id) {
  const driver = await Driver.findById(driver_id).lean();
  if (!driver || driver.deleted_at) return [false, 'Driver not found'];
  if (driver.verification_status !== 'approved') return [false, 'Driver not approved'];
  if (driver.account_status !== 'active') return [false, 'Driver account is not active'];
  const availability = driver.availability || {};
  if (!availability.is_online) return [false, 'Driver is offline'];
  if (availability.availability !== 'available') return [false, 'Driver is not available'];
  if (await activeRideForDriver(driver_id)) return [false, 'Driver has an active ride'];
  if (!isFresh(driver.last_location)) return [false, 'Driver location is stale'];
  return [true, null];
}

/**
 * Online, approved, available drivers with a fresh position within `radius_km`
 * of `point`, nearest first. Returns [{ driver, location, distance_km }].
 */
export async function nearbyDrivers(point, radius_km, { exclude_driver_ids } = {}) {
  const cutoff = new Date(Date.now() - settings.location_fresh_seconds * 1000);
  const latDelta = radius_km / 111.32;
  const cosLat = Math.max(Math.abs(Math.cos(toRad(point.lat))), 0.01);
  const lngDelta = radius_km / (111.32 * cosLat);

  const filter = {
    verification_status: 'approved',
    account_status: 'active',
    deleted_at: null,
    'availability.is_online': true,
    'availability.availability': 'available',
    'availability.location_sharing_enabled': true,
    'last_location.recorded_at': { $gte: cutoff },
    'last_location.latitude': { $gte: point.lat - latDelta, $lte: point.lat + latDelta },
    'last_location.longitude': { $gte: point.lng - lngDelta, $lte: point.lng + lngDelta },
  };
  if (exclude_driver_ids?.size) filter._id = { $nin: [...exclude_driver_ids] };

  const drivers = await Driver.find(filter).lean();
  const results = [];
  for (const driver of drivers) {
    const location = driver.last_location;
    const distance_km = haversineKm(point.lat, point.lng, location.latitude, location.longitude);
    if (distance_km <= radius_km) results.push({ driver, location, distance_km });
  }
  results.sort((a, b) => a.distance_km - b.distance_km);
  return results;
}

/** Mark drivers whose heartbeat stopped (3x the freshness window) as offline. Returns how many. */
export async function expireStaleAvailability() {
  const cutoff = new Date(Date.now() - settings.location_fresh_seconds * 3 * 1000);
  const now = new Date();
  const result = await Driver.updateMany(
    {
      'availability.is_online': true,
      'availability.last_heartbeat_at': { $ne: null, $lt: cutoff },
    },
    {
      $set: {
        'availability.is_online': false,
        'availability.location_sharing_enabled': false,
        'availability.availability': 'offline',
        'availability.went_offline_at': now,
      },
    },
  );
  return result.modifiedCount;
}
