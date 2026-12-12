import { BadRequestError, ConflictError, NotFoundError } from '../core/errors.js';
import { Complaint, Customer, Driver, Rating, Ride, Role, SavedLocation } from '../models/index.js';
import * as audit from './audit.js';
import { ridesToDicts } from './booking.js';
import * as locationService from './location.js';
import * as notificationService from './notification.js';

export const EXPOSED_RADIUS_KM = 8.0;

const customerOut = (customer) => ({
  id: customer._id,
  phone: customer.phone,
  name: customer.name,
  email: customer.email ?? null,
  profile_photo_url: customer.profile_photo_url ?? null,
  language: customer.language,
  registration_completed: customer.registration_completed,
  rating: customer.rating,
  total_trips: customer.total_trips,
  created_at: customer.created_at,
});

export async function getCustomerOut(customer_id) {
  const customer = await Customer.findById(customer_id).lean();
  if (!customer) throw new NotFoundError('Customer not found');
  return customerOut(customer);
}

export async function completeProfile({ customer_id, name, email, profile_photo_url }) {
  const customer = await Customer.findById(customer_id);
  if (!customer) throw new NotFoundError('Customer not found');
  customer.name = name.trim();
  customer.email = email ?? null;
  customer.profile_photo_url = profile_photo_url ?? null;
  customer.registration_completed = true;
  await customer.save();
  return customerOut(customer);
}

export async function updateProfile({ customer_id, fields }) {
  const customer = await Customer.findById(customer_id);
  if (!customer) throw new NotFoundError('Customer not found');
  for (const key of ['name', 'email', 'language', 'profile_photo_url']) {
    if (fields[key] !== undefined && fields[key] !== null) customer[key] = fields[key];
  }
  await customer.save();
  return customerOut(customer);
}

const placeOut = (row) => ({
  id: row._id,
  label: row.label,
  address: row.address,
  lat: row.latitude,
  lng: row.longitude,
  place_id: row.place_id ?? null,
  created_at: row.created_at,
});

export async function savedPlaces(customer_id) {
  const rows = await SavedLocation.find({ customer_id, deleted_at: null }).sort({ created_at: -1 }).lean();
  return rows.map(placeOut);
}

export async function createSavedPlace({ customer_id, data }) {
  const row = await SavedLocation.create({
    customer_id,
    label: data.label,
    address: data.address,
    latitude: data.lat,
    longitude: data.lng,
    place_id: data.place_id ?? null,
  });
  return placeOut(row);
}

export async function updateSavedPlace({ customer_id, place_id, data }) {
  const row = await SavedLocation.findOne({ _id: place_id, customer_id, deleted_at: null });
  if (!row) throw new NotFoundError('Saved place not found');
  const mapping = { label: 'label', address: 'address', lat: 'latitude', lng: 'longitude', place_id: 'place_id' };
  for (const [key, column] of Object.entries(mapping)) {
    if (data[key] !== undefined && data[key] !== null) row[column] = data[key];
  }
  await row.save();
  return placeOut(row);
}

export async function deleteSavedPlace({ customer_id, place_id }) {
  const row = await SavedLocation.findOne({ _id: place_id, customer_id });
  if (!row) throw new NotFoundError('Saved place not found');
  row.deleted_at = new Date();
  await row.save();
}

export async function nearby(point, radius_km = EXPOSED_RADIUS_KM) {
  const radius = Math.min(Math.max(radius_km, 0.5), EXPOSED_RADIUS_KM);
  const found = await locationService.nearbyDrivers(point, radius);
  return found.map(({ driver, location, distance_km }) => {
    const vehicle = driver.vehicle;
    return {
      id: driver._id,
      lat: location.latitude,
      lng: location.longitude,
      accuracy_m: location.accuracy_m ?? null,
      vehicle_type: vehicle ? vehicle.vehicle_type : 'auto',
      vehicle_color: vehicle ? (vehicle.color ?? null) : null,
      registration_hint: vehicle?.registration_number ? vehicle.registration_number.slice(-3) : null,
      eta_s: Math.max(60, Math.trunc(distance_km * 240)),
      recorded_at: location.recorded_at,
    };
  });
}

export async function rateDriver({ customer_id, ride_id, stars, comment }) {
  const ride = await Ride.findById(ride_id).lean();
  if (!ride || ride.customer_id !== customer_id) throw new NotFoundError('Ride not found');
  if (ride.status !== 'completed') throw new BadRequestError('You can only rate a completed ride');
  if (await Rating.exists({ ride_id, target_role: Role.DRIVER })) {
    throw new ConflictError('You have already rated this ride');
  }
  if (!ride.driver_id) throw new BadRequestError('This ride has no assigned driver');
  let rating;
  try {
    rating = await Rating.create({
      ride_id,
      customer_id,
      driver_id: ride.driver_id,
      target_role: Role.DRIVER,
      stars,
      comment: comment ?? null,
    });
  } catch (error) {
    if (error?.code === 11000) throw new ConflictError('You have already rated this ride');
    throw error;
  }
  const [{ average } = {}] = await Rating.aggregate([
    { $match: { driver_id: ride.driver_id } },
    { $group: { _id: null, average: { $avg: '$stars' } } },
  ]);
  if (average !== undefined && average !== null) {
    await Driver.updateOne({ _id: ride.driver_id }, { $set: { rating: Math.round(average * 100) / 100 } });
  }
  return rating;
}

export async function createComplaint({ ride_id, customer_id, category, description }) {
  let driver_id = null;
  if (ride_id) {
    const ride = await Ride.findById(ride_id).lean();
    if (!ride || ride.customer_id !== customer_id) throw new NotFoundError('Ride not found');
    driver_id = ride.driver_id ?? null;
  }
  const complaint = await Complaint.create({
    ride_id: ride_id ?? null,
    customer_id,
    driver_id,
    created_by_role: Role.CUSTOMER,
    category,
    description,
    status: 'open',
  });
  await notificationService.notifyAdmins({
    title: 'New complaint',
    body: `${category}: ${description.slice(0, 160)}`,
    category: 'complaint',
    data: { complaint_id: String(complaint._id), ride_id: ride_id ? String(ride_id) : null },
  });
  await audit.recordAudit({
    actor_id: customer_id,
    actor_role: Role.CUSTOMER,
    action: 'complaint.created',
    target_type: 'complaint',
    target_id: complaint._id,
  });
  return complaint;
}

export async function rideHistory(customer_id) {
  const rows = await Ride.find({ customer_id }).sort({ created_at: -1 }).limit(200).lean();
  return ridesToDicts(rows);
}
