import { BadRequestError, NotFoundError } from '../core/errors.js';
import { runInBackground } from '../core/background.js';
import { dumps } from '../core/jsonutil.js';
import { fmt, toD128 } from '../core/money.js';
import { addDays, istDateString, istStartOfDay, istStartOfMonth } from '../core/time.js';
import { containsRegex, uuid } from '../core/util.js';
import {
  ACTIVE_RIDE_STATUSES,
  AdminSetting,
  Complaint,
  Customer,
  Driver,
  FareSetting,
  Payment,
  Ride,
  Role,
} from '../models/index.js';
import * as audit from './audit.js';
import { isFresh } from './location.js';
import * as notificationService from './notification.js';

const MONEY_FIELDS = new Set([
  'base_fare',
  'minimum_fare',
  'per_km_rate',
  'waiting_charge_per_min',
  'cancellation_fee',
  'night_charge',
  'convenience_fee',
  'platform_commission_pct',
  'gst_pct',
]);

async function revenueBetween(start, end = null) {
  const verified = { $gte: start };
  if (end) verified.$lt = end;
  const [row] = await Payment.aggregate([
    { $match: { status: 'paid', verified_at: verified } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]);
  return fmt(row?.total ?? 0);
}

export async function dashboard() {
  const startToday = istStartOfDay();
  const endToday = addDays(startToday, 1);
  const monthStart = istStartOfMonth();
  const notDeleted = { deleted_at: null };

  const [
    totalDrivers,
    approvedDrivers,
    pendingDrivers,
    suspendedDrivers,
    totalCustomers,
    activeRides,
    completedRides,
    cancelledRides,
    todayBookings,
    todayRevenue,
    monthRevenue,
    distance,
    availabilities,
  ] = await Promise.all([
    Driver.countDocuments(notDeleted),
    Driver.countDocuments({ ...notDeleted, verification_status: 'approved' }),
    Driver.countDocuments({ ...notDeleted, verification_status: 'pending' }),
    Driver.countDocuments({ account_status: 'suspended' }),
    Customer.countDocuments(notDeleted),
    Ride.countDocuments({ status: { $in: ACTIVE_RIDE_STATUSES } }),
    Ride.countDocuments({ status: 'completed' }),
    Ride.countDocuments({ status: 'cancelled' }),
    Ride.countDocuments({ created_at: { $gte: startToday, $lt: endToday } }),
    revenueBetween(startToday, endToday),
    revenueBetween(monthStart),
    Ride.aggregate([
      { $match: { status: 'completed' } },
      { $group: { _id: null, total: { $sum: '$distance_m' } } },
    ]),
    // Same population as the SQL version: every driver that has an availability row.
    Driver.find({ 'availability.is_online': { $exists: true } }, { availability: 1 }).lean(),
  ]);

  const rows = availabilities.map((d) => d.availability);
  const countWhere = (fn) => rows.filter(fn).length;
  const available = countWhere((r) => r.is_online && r.availability === 'available');
  const offline = countWhere((r) => !r.is_online);
  const driver_stats = [
    { status: 'available', count: available },
    { status: 'on_pickup', count: countWhere((r) => r.availability === 'on_pickup') },
    { status: 'on_ride', count: countWhere((r) => r.availability === 'on_ride') },
    {
      status: 'temporarily_unavailable',
      count: countWhere((r) => r.availability === 'temporarily_unavailable'),
    },
    { status: 'offline', count: offline },
  ];

  const trendStarts = [];
  for (let offset = 6; offset >= 0; offset -= 1) trendStarts.push(addDays(startToday, -offset));
  const revenue_trend = await Promise.all(
    trendStarts.map(async (start) => ({
      date: istDateString(start),
      revenue: await revenueBetween(start, addDays(start, 1)),
    })),
  );

  return {
    total_drivers: totalDrivers,
    approved_drivers: approvedDrivers,
    pending_drivers: pendingDrivers,
    available_drivers: available,
    busy_drivers: countWhere((r) => ['on_pickup', 'on_ride', 'busy'].includes(r.availability)),
    offline_drivers: offline,
    suspended_drivers: suspendedDrivers,
    total_customers: totalCustomers,
    active_rides: activeRides,
    completed_rides: completedRides,
    cancelled_rides: cancelledRides,
    today_bookings: todayBookings,
    today_revenue: todayRevenue,
    monthly_revenue: monthRevenue,
    total_distance_km: Math.round(((distance[0]?.total ?? 0) / 1000) * 100) / 100,
    driver_stats,
    revenue_trend,
  };
}

export async function createDriverRecord({ admin_id, data, ip }) {
  let driver;
  try {
    driver = await Driver.create({
      phone: data.phone,
      full_name: data.full_name,
      email: data.email ?? null,
      address: data.address,
      emergency_contact_name: data.emergency_contact_name,
      emergency_contact_phone: data.emergency_contact_phone,
      license_number: data.license_number,
      license_expiry: data.license_expiry,
      verification_status: 'pending',
      account_status: 'active',
      registration_completed: true,
      vehicle: { registration_number: data.auto_registration_number, vehicle_type: 'auto' },
      availability: { is_online: false, availability: 'offline' },
    });
  } catch (error) {
    if (error?.code === 11000) {
      const duplicateVehicle = JSON.stringify(error.keyPattern || {}).includes('vehicle');
      throw new BadRequestError(
        duplicateVehicle
          ? 'A driver with this vehicle registration number already exists'
          : 'A driver with this phone already exists',
      );
    }
    throw error;
  }
  await audit.recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: 'driver.created_by_admin',
    target_type: 'driver',
    target_id: driver._id,
    changes: { phone: data.phone, full_name: data.full_name },
    ip_address: ip,
  });
  return driver;
}

export async function verifyDriver({ driver_id, admin_id, status, reason, ip }) {
  const existing = await Driver.findById(driver_id).select('registration_completed').lean();
  if (!existing) throw new NotFoundError('Driver not found');
  if (!existing.registration_completed) throw new BadRequestError('Driver has not completed registration');

  const set = {
    verification_status: status,
    verification_note: reason ?? null,
    verified_at: new Date(),
    verified_by_admin_id: admin_id,
  };
  if (status === 'approved') set.account_status = 'active';
  const driver = await Driver.findByIdAndUpdate(driver_id, { $set: set }, { returnDocument: 'after' });

  await audit.recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: `driver.verification.${status}`,
    target_type: 'driver',
    target_id: driver_id,
    changes: { status, reason },
    ip_address: ip,
  });
  const record = await notificationService.createNotification({
    actor_id: driver_id,
    actor_role: Role.DRIVER,
    category: 'approval',
    title: status === 'approved' ? 'Registration approved' : 'Registration rejected',
    body: reason || (status === 'approved' ? 'You can now go online and accept rides.' : 'Please contact support.'),
    publish_ws: false,
  });
  if (record) runInBackground(() => notificationService.dispatchPush(record._id));
  return driver;
}

export async function setDriverAccountStatus({ driver_id, admin_id, status, reason, ip }) {
  const set = {
    account_status: status,
    suspension_reason: status === 'suspended' ? (reason ?? null) : null,
  };
  if (status === 'suspended' || status === 'inactive') {
    set['availability.is_online'] = false;
    set['availability.location_sharing_enabled'] = false;
    set['availability.availability'] = 'offline';
    set['availability.went_offline_at'] = new Date();
  }
  const driver = await Driver.findByIdAndUpdate(driver_id, { $set: set }, { returnDocument: 'after' });
  if (!driver) throw new NotFoundError('Driver not found');
  await audit.recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: `driver.status.${status}`,
    target_type: 'driver',
    target_id: driver_id,
    changes: { status, reason },
    ip_address: ip,
  });
  return driver;
}

export async function liveDrivers(status, search) {
  const filter = {
    'availability.location_sharing_enabled': true,
    'availability.is_online': true,
    last_location: { $exists: true },
    deleted_at: null,
  };
  if (status === 'available') filter['availability.availability'] = 'available';
  else if (status === 'busy' || status === 'on_ride') {
    filter['availability.availability'] = { $in: ['busy', 'on_pickup', 'on_ride'] };
  } else if (status === 'suspended') filter.account_status = 'suspended';
  else if (status === 'pending_approval') filter.verification_status = 'pending';
  else if (status === 'offline') filter['availability.is_online'] = false; // conflicts with is_online:true, as before

  if (status === 'offline') filter.$and = [{ 'availability.is_online': true }, { 'availability.is_online': false }];
  if (search && search.trim()) {
    const rx = containsRegex(search);
    filter.$or = [{ full_name: rx }, { phone: rx }, { email: rx }];
  }
  const drivers = await Driver.find(filter).lean();
  if (!drivers.length) return [];

  // One query for every active ride instead of one per driver.
  const rides = await Ride.find({
    driver_id: { $in: drivers.map((d) => d._id) },
    status: { $in: ACTIVE_RIDE_STATUSES },
  }).lean();
  const rideByDriver = new Map();
  for (const ride of rides) if (!rideByDriver.has(ride.driver_id)) rideByDriver.set(ride.driver_id, ride);

  return drivers.map((driver) => {
    const loc = driver.last_location;
    const ride = rideByDriver.get(driver._id);
    return {
      driver_id: driver._id,
      full_name: driver.full_name,
      phone: driver.phone,
      profile_photo_url: driver.profile_photo_url ?? null,
      auto_number: driver.vehicle ? driver.vehicle.registration_number : null,
      status: driver.availability.availability,
      is_online: driver.availability.is_online,
      latitude: loc.latitude,
      longitude: loc.longitude,
      accuracy_m: loc.accuracy_m ?? null,
      recorded_at: loc.recorded_at,
      is_stale: !isFresh(loc),
      active_ride: ride
        ? {
            id: String(ride._id),
            status: ride.status,
            pickup: ride.pickup_address,
            drop: ride.drop_address,
            distance_m: ride.distance_m,
          }
        : null,
    };
  });
}

export async function fareSettings() {
  const setting = await FareSetting.findOne({ config_key: 'default' });
  if (!setting) throw new BadRequestError('Fare settings are not initialised');
  return setting;
}

export async function updateFareSettings({ admin_id, values, ip }) {
  const setting = await fareSettings();
  const changes = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || !(key in FareSetting.schema.paths) || key === 'config_key') continue;
    setting[key] = MONEY_FIELDS.has(key) ? toD128(value, key.endsWith('_pct') ? 3 : 2) : value;
    changes[key] = String(value);
  }
  setting.updated_by_admin_id = admin_id;
  await setting.save();
  await audit.recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: 'fare_settings.updated',
    target_type: 'fare_setting',
    target_id: setting._id,
    changes,
    ip_address: ip,
  });
  return setting;
}

export async function getSettings() {
  return AdminSetting.find({}).sort({ category: 1, key: 1 }).lean();
}

export async function updateSetting({ admin_id, key, category, value, description, ip }) {
  const row = await AdminSetting.findOneAndUpdate(
    { key },
    {
      $set: {
        category,
        value_json: dumps(value),
        description: description ?? null,
        updated_by_admin_id: admin_id,
      },
      $setOnInsert: { _id: uuid() },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );
  await audit.recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: 'admin_setting.updated',
    target_type: 'admin_setting',
    target_id: row._id,
    changes: { key, value: dumps(value).slice(0, 500) },
    ip_address: ip,
  });
  return row;
}

export async function createBroadcast({ admin_id, audience, driver_ids, title, body, locale }) {
  let recipients;
  if (audience === 'all_drivers' || audience === 'emergency') {
    const rows = await Driver.find({ deleted_at: null, account_status: 'active' }).select('_id').lean();
    recipients = rows.map((r) => [r._id, Role.DRIVER]);
  } else if (audience === 'selected_drivers') {
    if (!driver_ids || !driver_ids.length) throw new BadRequestError('Select at least one driver');
    const rows = await Driver.find({ _id: { $in: driver_ids } }).select('_id').lean();
    recipients = rows.map((r) => [r._id, Role.DRIVER]);
  } else {
    const rows = await Customer.find({ deleted_at: null }).select('_id').lean();
    recipients = rows.map((r) => [r._id, Role.CUSTOMER]);
  }

  const suffix = uuid().replaceAll('-', '').slice(0, 10);
  const category = audience === 'emergency' ? 'emergency' : 'admin_announcement';
  const docs = recipients.map(([actor_id, role]) => ({
    _id: uuid(),
    actor_id,
    actor_role: role,
    category,
    title,
    body,
    locale,
    dedupe_key: `broadcast:${suffix}:${actor_id}`,
  }));
  const { Notification } = await import('../models/index.js');
  if (docs.length) await Notification.insertMany(docs, { ordered: false });
  await audit.recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: 'notification.broadcast',
    target_type: 'notification',
    changes: { audience, recipients: recipients.length, title },
  });
  return [recipients.length, docs.map((d) => d._id)];
}

export async function updateComplaint({ complaint_id, admin_id, status, response, escalated }) {
  const set = {
    status,
    response: response ?? null,
    escalated,
    assigned_admin_id: admin_id,
  };
  if (status === 'resolved') set.resolved_at = new Date();
  const complaint = await Complaint.findByIdAndUpdate(complaint_id, { $set: set }, { returnDocument: 'after' });
  if (!complaint) throw new NotFoundError('Complaint not found');
  await audit.recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: 'complaint.updated',
    target_type: 'complaint',
    target_id: complaint_id,
    changes: { status, escalated },
  });
  return complaint;
}

function range(field, start, end) {
  if (!start && !end) return {};
  const cond = {};
  if (start) cond.$gte = start;
  if (end) cond.$lte = end;
  return { [field]: cond };
}

const iso = (value) => (value ? new Date(value).toISOString() : '');

/** Returns [columns, rows] for a report; rows are arrays of plain values. */
export async function reportRows(reportType, start, end) {
  if (reportType === 'payment' || reportType === 'revenue') {
    const columns = [
      'payment_id',
      'ride_id',
      'method',
      'status',
      'amount',
      'gateway_payment_id',
      'verified_at',
    ];
    const payments = await Payment.find(range('created_at', start, end)).lean();
    return [
      columns,
      payments.map((p) => [
        String(p._id),
        String(p.ride_id),
        p.method,
        p.status,
        fmt(p.amount),
        p.gateway_payment_id ?? '',
        iso(p.verified_at),
      ]),
    ];
  }
  if (reportType === 'driver' || reportType === 'distance') {
    const columns = [
      'driver_id',
      'driver_name',
      'phone',
      'total_trips',
      'total_earnings',
      'rating',
      'verification',
    ];
    const drivers = await Driver.find({ deleted_at: null }).lean();
    return [
      columns,
      drivers.map((d) => [
        String(d._id),
        d.full_name,
        d.phone,
        d.total_trips,
        fmt(d.total_earnings),
        d.rating,
        d.verification_status,
      ]),
    ];
  }
  if (reportType === 'customer') {
    const columns = ['customer_id', 'name', 'phone', 'total_trips', 'rating', 'created_at'];
    const customers = await Customer.find({ deleted_at: null }).lean();
    return [
      columns,
      customers.map((c) => [String(c._id), c.name, c.phone, c.total_trips, c.rating, iso(c.created_at)]),
    ];
  }
  const columns = [
    'ride_id',
    'booked_at',
    'customer_id',
    'driver_id',
    'status',
    'pickup',
    'drop',
    'distance_m',
    'fare',
    'payment_status',
    'cancellation_reason',
  ];
  const filter = range('created_at', start, end);
  if (reportType === 'cancellation') filter.status = 'cancelled';
  const rides = await Ride.find(filter).sort({ created_at: -1 }).lean();
  return [
    columns,
    rides.map((r) => [
      String(r._id),
      iso(r.created_at),
      String(r.customer_id),
      String(r.driver_id ?? ''),
      r.status,
      r.pickup_address,
      r.drop_address,
      r.distance_m,
      fmt(r.quoted_total),
      r.payment_status,
      r.cancellation_reason ?? '',
    ]),
  ];
}

