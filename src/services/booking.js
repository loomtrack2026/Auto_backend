import { settings } from '../config.js';
import {
  BadRequestError,
  ConflictError,
  DriverNotEligibleError,
  InvalidStateTransitionError,
  NotFoundError,
} from '../core/errors.js';
import { dumps } from '../core/jsonutil.js';
import { logger } from '../core/logger.js';
import { D, fmt, round2, toD128 } from '../core/money.js';
import { addSeconds, sleep } from '../core/time.js';
import {
  ACTIVE_RIDE_STATUSES,
  ALLOWED_RIDE_TRANSITIONS,
  CommissionEntry,
  Customer,
  Driver,
  Earning,
  Payment,
  Ride,
  RideEvent,
  RideRequest,
  RideStatus,
  Role,
  ServiceArea,
  TERMINAL_RIDE_STATUSES,
} from '../models/index.js';
import { manager } from '../ws/manager.js';
import { recordAudit } from './audit.js';
import * as fareService from './fare.js';
import * as locationService from './location.js';
import { estimateRoute } from './maps.js';
import * as notificationService from './notification.js';

const MATCHING = new Set(); // ride ids currently being matched by this process

export async function pointInServiceArea(point) {
  const areas = await ServiceArea.find({ is_active: true }).lean();
  if (!areas.length) throw new BadRequestError('No active service area has been configured');
  return areas.some(
    (area) =>
      locationService.haversineKm(point.lat, point.lng, area.center_latitude, area.center_longitude) <=
      area.radius_km,
  );
}

function driverPublicFrom(driver, include_phone) {
  if (!driver) return null;
  return {
    id: driver._id,
    full_name: driver.full_name,
    profile_photo_url: driver.profile_photo_url ?? null,
    phone: include_phone ? driver.phone : null,
    rating: driver.rating,
    auto_number: driver.vehicle ? driver.vehicle.registration_number : null,
    auto_photo_url: null,
  };
}

export async function driverPublic(driver_id, { include_phone }) {
  if (!driver_id) return null;
  return driverPublicFrom(await Driver.findById(driver_id).lean(), include_phone);
}

/** Build the RideOut payload. Pass `drivers` (Map id -> driver) to avoid one lookup per ride in lists. */
export async function rideToDict(ride, { include_events = false, include_phone = false, drivers = null } = {}) {
  const driver = ride.driver_id
    ? drivers
      ? drivers.get(ride.driver_id)
      : await Driver.findById(ride.driver_id).lean()
    : null;
  const result = {
    id: ride._id,
    status: ride.status,
    pickup_latitude: ride.pickup_latitude,
    pickup_longitude: ride.pickup_longitude,
    pickup_address: ride.pickup_address,
    drop_latitude: ride.drop_latitude,
    drop_longitude: ride.drop_longitude,
    drop_address: ride.drop_address,
    distance_m: ride.distance_m,
    duration_s: ride.duration_s,
    quoted_total: fmt(ride.quoted_total),
    final_total: ride.final_total !== null && ride.final_total !== undefined && !D(ride.final_total).isZero()
      ? fmt(ride.final_total)
      : null,
    currency: ride.currency,
    payment_method: ride.payment_method,
    payment_status: ride.payment_status,
    customer_id: ride.customer_id,
    driver_id: ride.driver_id ?? null,
    requested_at: ride.requested_at,
    accepted_at: ride.accepted_at ?? null,
    started_at: ride.started_at ?? null,
    completed_at: ride.completed_at ?? null,
    cancelled_at: ride.cancelled_at ?? null,
    cancellation_reason: ride.cancellation_reason ?? null,
    driver: driverPublicFrom(driver, include_phone),
    events: null,
  };
  if (include_events) {
    const events = await RideEvent.find({ ride_id: ride._id }).sort({ created_at: 1 }).lean();
    result.events = events.map((event) => ({
      id: event._id,
      status: event.status,
      actor_role: event.actor_role,
      note: event.note ?? null,
      created_at: event.created_at,
    }));
  }
  return result;
}

/** RideOut for many rides with a single driver query. */
export async function ridesToDicts(rides, options = {}) {
  const ids = [...new Set(rides.map((ride) => ride.driver_id).filter(Boolean))];
  const found = ids.length ? await Driver.find({ _id: { $in: ids } }).lean() : [];
  const drivers = new Map(found.map((driver) => [driver._id, driver]));
  return Promise.all(rides.map((ride) => rideToDict(ride, { ...options, drivers })));
}

export function addEvent(ride_id, status, actor_role, actor_id = null, note = null, lat = null, lng = null) {
  return RideEvent.create({
    ride_id,
    status,
    actor_role,
    actor_id,
    note,
    latitude: lat,
    longitude: lng,
  });
}

export function publishRideEvent(ride_id, status, extra = {}) {
  const payload = {
    type: 'ride.status.changed',
    data: { ride_id: String(ride_id), status, ...extra },
    at: new Date().toISOString(),
  };
  manager.publish(`ride:${ride_id}`, payload);
  manager.publish('admin:global', payload);
}

export async function estimateRide(payload) {
  if (!(await pointInServiceArea(payload.pickup))) {
    throw new BadRequestError('Pickup is outside the Dindigul service area');
  }
  if (!(await pointInServiceArea(payload.drop))) {
    throw new BadRequestError('Destination is outside the Dindigul service area');
  }
  const route = estimateRoute(payload.pickup, payload.drop);
  const { breakdown, total, promo } = await fareService.calculateFare(
    route.distance_m,
    route.duration_s,
    payload.promo_code,
  );
  return {
    distance_m: route.distance_m,
    duration_s: route.duration_s,
    base_fare: fmt(breakdown.base_fare),
    distance_fare: fmt(breakdown.distance_fare),
    night_charge: fmt(breakdown.night_charge),
    waiting_charge: fmt(breakdown.waiting_charge),
    convenience_fee: fmt(breakdown.convenience_fee),
    discount: fmt(breakdown.discount),
    total: fmt(total),
    currency: breakdown.currency,
    expires_at: new Date(Date.now() + 10 * 60 * 1000),
    route_polyline: route.polyline,
    _breakdown: breakdown,
    _promo: promo,
  };
}

/** String-serialise a fare breakdown the way the SQL service stored it (money 2dp, rate 3dp). */
function breakdownJson(breakdown) {
  return dumps({
    distance_km: breakdown.distance_km.toFixed(1),
    duration_s: breakdown.duration_s.toFixed(0),
    base_fare: fmt(breakdown.base_fare),
    distance_fare: fmt(breakdown.distance_fare),
    night_charge: fmt(breakdown.night_charge),
    waiting_charge: fmt(breakdown.waiting_charge),
    convenience_fee: fmt(breakdown.convenience_fee),
    discount: fmt(breakdown.discount),
    subtotal: fmt(breakdown.subtotal),
    total: fmt(breakdown.total),
    currency: breakdown.currency,
    commission_rate_pct: breakdown.commission_rate_pct.toFixed(3),
    gst_pct: breakdown.gst_pct.toFixed(3),
  });
}

/** Returns { ride, notification_ids, created }. */
export async function createRide({ customer_id, payload, ip, user_agent }) {
  const customer = await Customer.findById(customer_id).lean();
  if (!customer || !customer.registration_completed) {
    throw new BadRequestError('Complete your profile before booking a ride');
  }
  const findExisting = () =>
    Ride.findOne({ customer_id, idempotency_key: payload.idempotency_key });
  const existing = await findExisting();
  if (existing) return { ride: existing, notification_ids: [], created: false };

  const quote = await estimateRide(payload);
  await fareService.consumePromo(quote._promo);

  const now = new Date();
  let ride;
  try {
    ride = await Ride.create({
      customer_id,
      status: RideStatus.SEARCHING,
      idempotency_key: payload.idempotency_key,
      pickup_latitude: payload.pickup.lat,
      pickup_longitude: payload.pickup.lng,
      pickup_address: payload.pickup.address,
      pickup_place_id: payload.pickup.place_id ?? null,
      drop_latitude: payload.drop.lat,
      drop_longitude: payload.drop.lng,
      drop_address: payload.drop.address,
      drop_place_id: payload.drop.place_id ?? null,
      distance_m: quote.distance_m,
      duration_s: quote.duration_s,
      route_polyline: quote.route_polyline,
      fare_breakdown_json: breakdownJson(quote._breakdown),
      quoted_total: quote.total,
      currency: quote.currency,
      promo_code: payload.promo_code ?? null,
      payment_method: payload.payment_method,
      payment_status: 'pending',
      requested_at: now,
      searching_started_at: now,
    });
  } catch (error) {
    await fareService.releasePromo(quote._promo);
    if (error?.code === 11000) {
      // Same key arrived twice at once (double tap / retry): return the winner's ride.
      const winner = await findExisting();
      if (winner) return { ride: winner, notification_ids: [], created: false };
      throw new ConflictError('This idempotency key is already in use');
    }
    throw error;
  }

  try {
    await Payment.create({
      ride_id: ride._id,
      customer_id,
      method: payload.payment_method,
      status: 'pending',
      amount: quote.total,
      currency: quote.currency,
      idempotency_key: `pay-${payload.idempotency_key}`,
      initiated_at: now,
    });
  } catch (error) {
    // No multi-document transaction here, so undo the ride rather than leave it payment-less.
    await Ride.deleteOne({ _id: ride._id });
    await fareService.releasePromo(quote._promo);
    if (error?.code === 11000) throw new ConflictError('This idempotency key is already in use');
    throw error;
  }

  await addEvent(ride._id, RideStatus.REQUESTED, Role.CUSTOMER, customer_id, 'Ride requested');
  await addEvent(ride._id, RideStatus.SEARCHING, 'system', null, 'Searching for nearby drivers');
  const notifications = await notificationService.notifyAdmins({
    title: 'New ride requested',
    body: `${payload.pickup.address} -> ${payload.drop.address}`,
    category: 'ride_status',
    data: { ride_id: String(ride._id), status: 'searching' },
  });
  publishRideEvent(ride._id, RideStatus.SEARCHING);
  logger.info('Ride created', { ride_id: String(ride._id), customer_id: String(customer_id), ip, user_agent });
  return { ride, notification_ids: notifications.map((item) => item._id), created: true };
}

async function notifyDriver(ride, driver_id, distance_m, customerName) {
  const record = await notificationService.createNotification({
    actor_id: driver_id,
    actor_role: Role.DRIVER,
    category: 'new_ride',
    title: 'New ride request',
    body: `Pickup: ${ride.pickup_address}`,
    data: {
      ride_id: String(ride._id),
      pickup: ride.pickup_address,
      drop: ride.drop_address,
      fare: fmt(ride.quoted_total),
    },
    dedupe_key: `ride-request:${ride._id}:${driver_id}`,
    channels: [`ride:driver:${driver_id}`, `ride:${ride._id}`],
  });
  manager.publish(`ride:driver:${driver_id}`, {
    type: 'ride.request.created',
    data: {
      ride_id: String(ride._id),
      pickup_distance_m: Math.trunc(distance_m),
      estimated_fare: fmt(ride.quoted_total),
      customer_name: customerName ?? null,
    },
    at: new Date().toISOString(),
  });
  return record ? record._id : null;
}

const rideStatusOf = async (ride_id) => (await Ride.findById(ride_id).select('status').lean())?.status;

/** Background matching across configurable radii. Never called from the client. */
export async function matchRide(ride_id) {
  if (MATCHING.has(ride_id)) return;
  MATCHING.add(ride_id);
  try {
    const ride = await Ride.findById(ride_id).lean();
    if (!ride || ride.status !== RideStatus.SEARCHING) return;
    const customer = await Customer.findById(ride.customer_id).select('name').lean();
    const pickup = { lat: ride.pickup_latitude, lng: ride.pickup_longitude };
    const existing = await RideRequest.find({ ride_id }).select('driver_id').lean();
    const excluded = new Set(existing.map((row) => row.driver_id));

    for (const radius of settings.radii) {
      if ((await rideStatusOf(ride_id)) !== RideStatus.SEARCHING) return;
      const candidates = await locationService.nearbyDrivers(pickup, radius, {
        exclude_driver_ids: excluded,
      });
      logger.info('Matching round', { ride_id: String(ride_id), radius_km: radius, candidates: candidates.length });

      for (let start = 0; start < candidates.length; start += settings.ride_request_batch_size) {
        const batch = candidates.slice(start, start + settings.ride_request_batch_size);
        const notificationIds = [];
        for (const { driver, distance_km } of batch) {
          if (excluded.has(driver._id)) continue;
          const now = new Date();
          try {
            await RideRequest.create({
              ride_id,
              driver_id: driver._id,
              status: 'pending',
              distance_m: Math.trunc(distance_km * 1000),
              notified_at: now,
              expires_at: addSeconds(now, settings.ride_request_timeout_seconds),
            });
          } catch (error) {
            if (error?.code === 11000) {
              excluded.add(driver._id);
              continue;
            }
            throw error;
          }
          excluded.add(driver._id);
          const id = await notifyDriver(ride, driver._id, distance_km * 1000, customer?.name);
          if (id) notificationIds.push(id);
        }
        await notificationService.dispatchPushBatch(notificationIds);
        await sleep(settings.ride_request_timeout_seconds * 1000);
        if ((await rideStatusOf(ride_id)) !== RideStatus.SEARCHING) return;
      }
      await RideRequest.updateMany({ ride_id, status: 'pending' }, { $set: { status: 'expired' } });
    }

    // Only fail the ride if it is still searching; accept/cancel racing us wins.
    const failed = await Ride.findOneAndUpdate(
      { _id: ride_id, status: RideStatus.SEARCHING },
      { $set: { status: RideStatus.FAILED } },
      { returnDocument: 'after' },
    );
    if (failed) {
      await addEvent(ride_id, RideStatus.FAILED, 'system', null, 'No nearby driver available');
      const record = await notificationService.createNotification({
        actor_id: failed.customer_id,
        actor_role: Role.CUSTOMER,
        category: 'ride_status',
        title: 'No driver found',
        body: 'We could not find an available auto nearby. Please try again.',
        data: { ride_id: String(ride_id) },
        dedupe_key: `ride-failed:${ride_id}`,
      });
      publishRideEvent(ride_id, RideStatus.FAILED);
      if (record) await notificationService.dispatchPush(record._id);
    }
  } catch (error) {
    logger.error('Matching task failed', { ride_id: String(ride_id), error: error.message });
  } finally {
    MATCHING.delete(ride_id);
  }
}

/** Put the driver back to available/offline depending on whether they are still online. */
export async function releaseDriver(driver_id) {
  await Driver.updateOne(
    { _id: driver_id, 'availability.is_online': true },
    { $set: { 'availability.availability': 'available' } },
  );
  await Driver.updateOne(
    { _id: driver_id, 'availability.is_online': { $ne: true } },
    { $set: { 'availability.availability': 'offline' } },
  );
}

/**
 * Accept a ride request.
 *
 * Replaces the SQL row lock with two atomic claims:
 *  1. the driver's availability flips available -> on_pickup (a driver can hold one ride), then
 *  2. the ride flips searching/unassigned -> accepted (only one driver can win it).
 * If step 2 loses, step 1 is undone.
 */
export async function acceptRequest({ request_id, driver_id, ip }) {
  const request = await RideRequest.findById(request_id);
  if (!request) throw new NotFoundError('Ride request not found');
  if (request.driver_id !== driver_id) throw new ConflictError('This request belongs to another driver');
  const ride = await Ride.findById(request.ride_id);
  if (!ride) throw new NotFoundError('Ride not found');
  if (request.status !== 'pending') throw new ConflictError('This request is no longer available');
  if (request.expires_at < new Date()) {
    await RideRequest.updateOne({ _id: request._id, status: 'pending' }, { $set: { status: 'expired' } });
    throw new ConflictError('This request has expired');
  }
  const [eligible, reason] = await locationService.driverIsEligible(driver_id);
  if (!eligible) throw new DriverNotEligibleError(reason || 'Driver is not eligible');

  const claimedDriver = await Driver.findOneAndUpdate(
    { _id: driver_id, 'availability.is_online': true, 'availability.availability': 'available' },
    { $set: { 'availability.availability': 'on_pickup' } },
    { returnDocument: 'after' },
  );
  if (!claimedDriver) throw new DriverNotEligibleError('Driver is not available');

  const now = new Date();
  const claimedRide = await Ride.findOneAndUpdate(
    { _id: ride._id, status: RideStatus.SEARCHING, driver_id: null },
    { $set: { driver_id, status: RideStatus.ACCEPTED, accepted_at: now } },
    { returnDocument: 'after' },
  );
  if (!claimedRide) {
    await Driver.updateOne(
      { _id: driver_id, 'availability.availability': 'on_pickup' },
      { $set: { 'availability.availability': 'available' } },
    );
    throw new ConflictError('Another driver has already accepted this ride');
  }

  await RideRequest.updateOne(
    { _id: request._id },
    { $set: { status: 'accepted', responded_at: now } },
  );
  await RideRequest.updateMany(
    { ride_id: ride._id, _id: { $ne: request._id }, status: 'pending' },
    { $set: { status: 'expired', responded_at: now } },
  );
  await addEvent(ride._id, RideStatus.ACCEPTED, Role.DRIVER, driver_id);

  const record = await notificationService.createNotification({
    actor_id: claimedRide.customer_id,
    actor_role: Role.CUSTOMER,
    category: 'ride_status',
    title: 'Driver assigned',
    body: `${claimedDriver.full_name || 'Your driver'} is on the way to pickup.`,
    data: { ride_id: String(ride._id), status: 'accepted' },
    dedupe_key: `ride-accepted:${ride._id}`,
    channels: [`ride:${ride._id}`],
  });
  await recordAudit({
    actor_id: driver_id,
    actor_role: Role.DRIVER,
    action: 'ride.accepted',
    target_type: 'ride',
    target_id: ride._id,
    ip_address: ip,
  });
  publishRideEvent(ride._id, RideStatus.ACCEPTED, { driver_id: String(driver_id) });
  if (record) notificationService.dispatchPush(record._id);
  return claimedRide;
}

export async function rejectRequest({ request_id, driver_id, reason }) {
  const request = await RideRequest.findById(request_id);
  if (!request || request.driver_id !== driver_id) throw new NotFoundError('Ride request not found');
  const updated = await RideRequest.findOneAndUpdate(
    { _id: request_id, status: 'pending' },
    { $set: { status: 'rejected', responded_at: new Date(), reject_reason: reason ?? null } },
  );
  if (!updated) throw new ConflictError('Request already answered');
}

const STATUS_TITLES = {
  [RideStatus.DRIVER_ARRIVING]: 'Driver is arriving',
  [RideStatus.DRIVER_ARRIVED]: 'Driver has arrived',
  [RideStatus.STARTED]: 'Ride started',
  [RideStatus.COMPLETED]: 'Ride completed',
  [RideStatus.CANCELLED]: 'Ride cancelled',
};

async function createEarnings(ride) {
  const setting = await fareService.getFareSetting();
  const gross = D(ride.final_total ?? ride.quoted_total);
  const rate = D(setting.platform_commission_pct);
  const commission = fareService.commissionFor(gross, rate);
  const net = gross.minus(commission);
  try {
    const earning = await Earning.create({
      driver_id: ride.driver_id,
      ride_id: ride._id,
      gross_amount: toD128(gross),
      commission_amount: toD128(commission),
      net_amount: toD128(net),
      status: 'pending',
    });
    await CommissionEntry.create({
      driver_id: ride.driver_id,
      ride_id: ride._id,
      earning_id: earning._id,
      rate_pct: toD128(rate, 3),
      amount: toD128(commission),
    });
  } catch (error) {
    if (error?.code === 11000) return; // already recorded for this ride
    throw error;
  }
  await Driver.updateOne(
    { _id: ride.driver_id },
    { $inc: { total_trips: 1, total_earnings: toD128(net) } },
  );
}

export async function updateRideStatus({ ride_id, driver_id, new_status, lat, lng, reason }) {
  const ride = await Ride.findById(ride_id);
  if (!ride) throw new NotFoundError('Ride not found');
  if (ride.driver_id !== driver_id) throw new ConflictError('This ride is not assigned to you');
  const target = new_status;
  const current = ride.status;
  if (!ALLOWED_RIDE_TRANSITIONS[current]?.has(target)) {
    throw new InvalidStateTransitionError(`Cannot move ride from ${current} to ${target}`);
  }
  const now = new Date();
  const set = { status: target };
  let cashPayment = null;
  if (target === RideStatus.DRIVER_ARRIVING) {
    set.accepted_at = ride.accepted_at ?? now;
  } else if (target === RideStatus.DRIVER_ARRIVED) {
    set.arrived_at = now;
  } else if (target === RideStatus.STARTED) {
    set.started_at = now;
  } else if (target === RideStatus.COMPLETED) {
    set.completed_at = now;
    set.final_total = ride.quoted_total;
    const payment = await Payment.findOne({ ride_id: ride._id });
    if (payment && payment.method === 'cash') {
      cashPayment = payment;
      set.payment_status = 'paid';
    }
  } else if (target === RideStatus.CANCELLED) {
    set.cancelled_at = now;
    set.cancellation_reason = reason ?? null;
  }

  // Guarded by the status we validated against: a concurrent transition makes this a no-op.
  const updated = await Ride.findOneAndUpdate(
    { _id: ride._id, driver_id, status: current },
    { $set: set },
    { returnDocument: 'after' },
  );
  if (!updated) throw new ConflictError('Ride was updated by someone else. Refresh and try again.');

  if (target === RideStatus.COMPLETED) {
    if (cashPayment) {
      await Payment.updateOne(
        { _id: cashPayment._id, status: { $ne: 'paid' } },
        { $set: { status: 'paid', verified_at: now } },
      );
    }
    await createEarnings(updated);
  }
  if (target === RideStatus.STARTED) {
    await Driver.updateOne({ _id: driver_id }, { $set: { 'availability.availability': 'on_ride' } });
  } else if (target === RideStatus.COMPLETED || target === RideStatus.CANCELLED) {
    await releaseDriver(driver_id);
  }

  await addEvent(ride._id, target, Role.DRIVER, driver_id, reason ?? null, lat ?? null, lng ?? null);
  const record = await notificationService.createNotification({
    actor_id: updated.customer_id,
    actor_role: Role.CUSTOMER,
    category: 'ride_status',
    title: STATUS_TITLES[target] || 'Ride update',
    body: `Your ride status is now ${target.replaceAll('_', ' ')}.`,
    data: { ride_id: String(ride._id), status: target },
    dedupe_key: `ride-status:${ride._id}:${target}`,
    channels: [`ride:${ride._id}`],
  });
  publishRideEvent(ride._id, target);
  if (record) notificationService.dispatchPush(record._id);
  return updated;
}

export async function cancelRide({ ride_id, actor_id, actor_role, reason }) {
  const ride = await Ride.findById(ride_id);
  if (!ride) throw new NotFoundError('Ride not found');
  const isAdmin = actor_role === Role.SUPER_ADMIN;
  const isCustomer = actor_role === Role.CUSTOMER && ride.customer_id === actor_id;
  const isDriver = actor_role === Role.DRIVER && ride.driver_id === actor_id;
  if (!(isAdmin || isCustomer || isDriver)) throw new ConflictError('You cannot cancel this ride');
  if (TERMINAL_RIDE_STATUSES.has(ride.status)) {
    throw new InvalidStateTransitionError('Ride is already in a terminal state');
  }

  const now = new Date();
  const cancelled = await Ride.findOneAndUpdate(
    { _id: ride._id, status: { $nin: [...TERMINAL_RIDE_STATUSES] } },
    {
      $set: {
        status: RideStatus.CANCELLED,
        cancelled_at: now,
        cancellation_reason: reason,
        cancelled_by_role: actor_role,
      },
    },
    { returnDocument: 'after' },
  );
  if (!cancelled) throw new InvalidStateTransitionError('Ride is already in a terminal state');

  const payment = await Payment.findOneAndUpdate(
    { ride_id: ride._id, status: 'pending' },
    { $set: { status: 'cancelled' } },
  );
  if (payment) await Ride.updateOne({ _id: ride._id }, { $set: { payment_status: 'cancelled' } });
  if (cancelled.driver_id) await releaseDriver(cancelled.driver_id);

  await addEvent(ride._id, RideStatus.CANCELLED, actor_role, actor_id, reason);
  const otherId = isDriver ? cancelled.customer_id : cancelled.driver_id;
  const otherRole = isDriver ? Role.CUSTOMER : Role.DRIVER;
  let record = null;
  if (otherId) {
    record = await notificationService.createNotification({
      actor_id: otherId,
      actor_role: otherRole,
      category: 'ride_status',
      title: 'Ride cancelled',
      body: `Reason: ${reason}`,
      data: { ride_id: String(ride._id), status: 'cancelled' },
      dedupe_key: `ride-cancel:${ride._id}`,
      channels: [`ride:${ride._id}`],
    });
  }
  publishRideEvent(ride._id, RideStatus.CANCELLED);
  if (record) notificationService.dispatchPush(record._id);
  return cancelled;
}

export async function tracking(ride_id, { include_phone }) {
  const ride = await Ride.findById(ride_id).lean();
  if (!ride) throw new NotFoundError('Ride not found');
  const active = ACTIVE_RIDE_STATUSES.includes(ride.status);
  const location = active && ride.driver_id ? await locationService.latestLocation(ride.driver_id) : null;
  let eta_s = null;
  if (active && ride.started_at) {
    const elapsed = (Date.now() - new Date(ride.started_at).getTime()) / 1000;
    eta_s = Math.max(0, Math.trunc(ride.duration_s - elapsed));
  } else if (active) {
    eta_s = ride.duration_s;
  }
  return {
    ride_id: ride._id,
    status: ride.status,
    driver: await driverPublic(ride.driver_id, { include_phone }),
    driver_location: location
      ? {
          lat: location.latitude,
          lng: location.longitude,
          accuracy_m: location.accuracy_m ?? null,
          heading: location.heading ?? null,
          recorded_at: location.recorded_at,
        }
      : null,
    pickup: { lat: ride.pickup_latitude, lng: ride.pickup_longitude, address: ride.pickup_address },
    drop: { lat: ride.drop_latitude, lng: ride.drop_longitude, address: ride.drop_address },
    route_polyline: ride.route_polyline ?? null,
    eta_s,
    is_stale: !active || !locationService.isFresh(location),
  };
}

export async function rideRequestsForDriver(driver_id) {
  const requests = await RideRequest.find({
    driver_id,
    status: 'pending',
    expires_at: { $gt: new Date() },
  })
    .sort({ expires_at: 1 })
    .lean();
  if (!requests.length) return [];
  const rides = await Ride.find({
    _id: { $in: requests.map((r) => r.ride_id) },
    status: RideStatus.SEARCHING,
  }).lean();
  const byId = new Map(rides.map((ride) => [ride._id, ride]));
  const latest = await locationService.latestLocation(driver_id);

  const result = [];
  for (const request of requests) {
    const ride = byId.get(request.ride_id);
    if (!ride) continue;
    const pickupDistance = latest
      ? locationService.haversineKm(latest.latitude, latest.longitude, ride.pickup_latitude, ride.pickup_longitude) * 1000
      : null;
    result.push({
      id: request._id,
      ride_id: ride._id,
      status: request.status,
      pickup_address: ride.pickup_address,
      drop_address: ride.drop_address,
      pickup_lat: ride.pickup_latitude,
      pickup_lng: ride.pickup_longitude,
      drop_lat: ride.drop_latitude,
      drop_lng: ride.drop_longitude,
      estimated_fare: fmt(ride.quoted_total),
      estimated_distance_m: ride.distance_m,
      pickup_distance_m: pickupDistance ? Math.trunc(pickupDistance) : null,
      expires_at: request.expires_at,
      customer_name: null,
      customer_rating: null,
      created_at: request.created_at,
    });
  }
  return result;
}

export { round2 };
