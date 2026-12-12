import { BadRequestError, ConflictError, NotFoundError, ValidationAppError } from '../core/errors.js';
import { dumps } from '../core/jsonutil.js';
import { D, fmt } from '../core/money.js';
import { addDays, dateOnly, istStartOfDay, istToday, parseDateOnly } from '../core/time.js';
import {
  ACTIVE_RIDE_STATUSES,
  Customer,
  Driver,
  DriverDocument,
  Earning,
  Payment,
  Ride,
  Role,
  SosAlert,
} from '../models/index.js';
import { manager } from '../ws/manager.js';
import * as audit from './audit.js';
import { sendSms } from './auth.js';
import * as notificationService from './notification.js';
import * as storage from './storage.js';

export const DOCUMENT_FIELDS = {
  profile_photo: 'profile_photo',
  auto_photo: 'auto_photo',
  license_photo: 'license_photo',
  vehicle_rc_photo: 'vehicle_rc',
};

export function vehicleOut(vehicle) {
  if (!vehicle) return null;
  return {
    id: vehicle._id,
    registration_number: vehicle.registration_number,
    make: vehicle.make ?? null,
    model: vehicle.model ?? null,
    color: vehicle.color ?? null,
    vehicle_type: vehicle.vehicle_type,
    is_active: vehicle.is_active,
  };
}

export function availabilityOut(a) {
  if (!a) return null;
  return {
    is_online: Boolean(a.is_online),
    availability: a.availability,
    location_sharing_enabled: Boolean(a.location_sharing_enabled),
    last_heartbeat_at: a.last_heartbeat_at ?? null,
    went_online_at: a.went_online_at ?? null,
  };
}

/** DriverOut payload from a driver document (lean or hydrated). */
export function driverOut(driver) {
  return {
    id: driver._id,
    phone: driver.phone,
    full_name: driver.full_name,
    email: driver.email ?? null,
    profile_photo_url: driver.profile_photo_url ?? null,
    address: driver.address,
    emergency_contact_name: driver.emergency_contact_name,
    emergency_contact_phone: driver.emergency_contact_phone,
    license_number: driver.license_number,
    license_expiry: dateOnly(driver.license_expiry),
    verification_status: driver.verification_status,
    verification_note: driver.verification_note ?? null,
    account_status: driver.account_status,
    registration_completed: driver.registration_completed,
    language: driver.language,
    rating: driver.rating,
    total_trips: driver.total_trips,
    total_earnings: fmt(driver.total_earnings),
    created_at: driver.created_at,
    availability: availabilityOut(driver.availability),
    vehicle: vehicleOut(driver.vehicle),
  };
}

export async function getDriverOut(driver_id) {
  const driver = await Driver.findById(driver_id).lean();
  if (!driver) throw new NotFoundError('Driver not found');
  return driverOut(driver);
}

export async function setAvailability({ driver_id, is_online, availability, ip }) {
  const driver = await Driver.findById(driver_id).lean();
  if (!driver) throw new NotFoundError('Driver not found');
  if (is_online && (driver.verification_status !== 'approved' || driver.account_status !== 'active')) {
    throw new ConflictError('Your account must be approved and active to go online');
  }
  // Check before writing: nothing is changed when going offline is refused.
  if (!is_online && (await Ride.exists({ driver_id, status: { $in: ACTIVE_RIDE_STATUSES } }))) {
    throw new ConflictError('Complete or cancel your active ride before going offline');
  }
  const now = new Date();
  const current = driver.availability || {};
  const next = {
    is_online,
    location_sharing_enabled: is_online,
    last_heartbeat_at: is_online ? now : null,
    went_online_at: is_online && !current.went_online_at ? now : (current.went_online_at ?? null),
    went_offline_at: is_online ? null : now,
    availability: is_online ? availability : 'offline',
  };
  await Driver.updateOne({ _id: driver_id }, { $set: { availability: next } });
  await audit.recordAudit({
    actor_id: driver_id,
    actor_role: Role.DRIVER,
    action: 'driver.availability',
    target_type: 'driver',
    target_id: driver_id,
    changes: { is_online, availability: next.availability },
    ip_address: ip,
  });
  manager.publish('admin:global', {
    type: 'driver.availability.changed',
    data: { driver_id: String(driver_id), is_online, status: next.availability },
    at: now.toISOString(),
  });
  return availabilityOut(next);
}

export async function completeRegistration({ driver_id, fields, documents }) {
  const driver = await Driver.findById(driver_id);
  if (!driver) throw new NotFoundError('Driver not found');
  if (driver.registration_completed) throw new ConflictError('Registration has already been submitted');
  const required = [
    'full_name',
    'address',
    'emergency_contact_name',
    'emergency_contact_phone',
    'license_number',
    'license_expiry',
    'auto_registration_number',
  ];
  const missing = required.filter((key) => !fields[key]);
  if (missing.length) throw new BadRequestError(`Missing required fields: ${missing.join(', ')}`);

  const license_expiry = parseDateOnly(fields.license_expiry);
  if (!license_expiry) {
    throw new ValidationAppError('license_expiry must be an ISO date (YYYY-MM-DD)', {
      details: { license_expiry: 'Invalid date' },
    });
  }
  if (license_expiry < istToday()) throw new BadRequestError('Driving licence expiry must be in the future');

  // Validate and re-encode every image before anything is stored or changed.
  const prepared = [];
  for (const [fieldName, documentType] of Object.entries(DOCUMENT_FIELDS)) {
    const upload = documents[fieldName];
    if (!upload) continue;
    prepared.push({
      documentType,
      filename: String(upload.filename || 'upload').slice(0, 255),
      image: await storage.compressImage(upload.data, upload.mime),
    });
  }

  let profilePhotoKey = null;
  for (const item of prepared) {
    const document = await storage.saveDriverDocument(driver_id, item.documentType, item.image, item.filename);
    if (item.documentType === 'profile_photo') profilePhotoKey = document.storage_key;
  }

  const vehicle = {
    ...(driver.vehicle ? { _id: driver.vehicle._id } : {}),
    registration_number: fields.auto_registration_number,
    make: fields.vehicle_make ?? null,
    model: fields.vehicle_model ?? null,
    color: fields.vehicle_color ?? null,
    vehicle_type: fields.vehicle_type || 'auto',
  };
  const set = {
    full_name: fields.full_name.trim(),
    email: fields.email || null,
    address: fields.address.trim(),
    emergency_contact_name: fields.emergency_contact_name.trim(),
    emergency_contact_phone: fields.emergency_contact_phone,
    license_number: fields.license_number.trim().toUpperCase(),
    license_expiry,
    upi_id: fields.upi_id || null,
    bank_account_holder: fields.bank_account_holder || null,
    bank_ifsc: fields.bank_ifsc || null,
    bank_account_number_masked: fields.bank_account_number_masked || null,
    registration_completed: true,
    verification_status: 'pending',
    vehicle,
  };
  if (profilePhotoKey) set.profile_photo_url = profilePhotoKey;

  let updated;
  try {
    // Guarded so a double submit cannot complete registration twice.
    updated = await Driver.findOneAndUpdate(
      { _id: driver_id, registration_completed: false },
      { $set: set },
      { returnDocument: 'after' },
    );
  } catch (error) {
    if (error?.code === 11000) throw new ConflictError('This vehicle registration number is already registered');
    throw error;
  }
  if (!updated) throw new ConflictError('Registration has already been submitted');

  await notificationService.notifyAdmins({
    title: 'New driver registration',
    body: `${updated.full_name} submitted documents for verification`,
    category: 'approval',
    data: { driver_id: String(driver_id) },
  });
  await audit.recordAudit({
    actor_id: driver_id,
    actor_role: Role.DRIVER,
    action: 'driver.registration.submitted',
    target_type: 'driver',
    target_id: driver_id,
  });
  return driverOut(updated);
}

const EDITABLE_FIELDS = [
  'email',
  'address',
  'emergency_contact_name',
  'emergency_contact_phone',
  'bank_account_holder',
  'bank_account_number_masked',
  'bank_ifsc',
  'upi_id',
  'language',
  'profile_photo_url',
];

export async function updateProfile({ driver_id, fields }) {
  const driver = await Driver.findById(driver_id);
  if (!driver) throw new NotFoundError('Driver not found');
  const changes = {};
  for (const key of EDITABLE_FIELDS) {
    if (fields[key] !== undefined && fields[key] !== null) {
      driver[key] = fields[key];
      changes[key] = fields[key];
    }
  }
  await driver.save();
  await audit.recordAudit({
    actor_id: driver_id,
    actor_role: Role.DRIVER,
    action: 'driver.profile.updated',
    target_type: 'driver',
    target_id: driver_id,
    changes,
  });
  return driverOut(driver);
}

export async function documents(driver_id) {
  const rows = await DriverDocument.find({ driver_id }).sort({ created_at: -1 }).lean();
  return rows.map((row) => ({
    id: row._id,
    document_type: row.document_type,
    file_name: row.file_name,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    verified_at: row.verified_at ?? null,
    rejected_reason: row.rejected_reason ?? null,
    created_at: row.created_at,
  }));
}

export async function earnings(driver_id, range_key) {
  const now = new Date();
  let start = null;
  if (range_key === 'today') start = istStartOfDay(now); // the driver's "today" is an IST day
  else if (range_key === 'week') start = addDays(now, -7);
  else if (range_key === 'month') start = addDays(now, -30);

  const filter = { driver_id };
  if (start) filter.created_at = { $gte: start };
  const rows = await Earning.find(filter).sort({ created_at: -1 }).lean();

  const sum = (items, pick) => items.reduce((acc, row) => acc.plus(D(pick(row))), D(0));
  const gross = sum(rows, (r) => r.gross_amount);
  const commission = sum(rows, (r) => r.commission_amount);
  const net = sum(rows, (r) => r.net_amount);
  const pending = sum(
    rows.filter((r) => r.status === 'pending'),
    (r) => r.net_amount,
  );

  let cash = D(0);
  let online = D(0);
  if (rows.length) {
    const payments = await Payment.find({ ride_id: { $in: rows.map((r) => r.ride_id) } }).lean();
    for (const payment of payments) {
      if (payment.method === 'cash') cash = cash.plus(D(payment.amount));
      else online = online.plus(D(payment.amount));
    }
  }
  return {
    range: range_key,
    total_rides: rows.length,
    gross_amount: fmt(gross),
    commission_amount: fmt(commission),
    net_amount: fmt(net),
    cash_amount: fmt(cash),
    online_amount: fmt(online),
    pending_amount: fmt(pending),
    breakdown: rows.map((row) => ({
      earning_id: String(row._id),
      ride_id: String(row.ride_id),
      gross: fmt(row.gross_amount),
      commission: fmt(row.commission_amount),
      net: fmt(row.net_amount),
      status: row.status,
      created_at: new Date(row.created_at).toISOString(),
    })),
  };
}

export async function triggerSos({ role, actor_id, lat, lng, ride_id, ip }) {
  const alert = await SosAlert.create({
    triggered_by_role: role,
    driver_id: role === Role.DRIVER ? actor_id : null,
    customer_id: role === Role.CUSTOMER ? actor_id : null,
    ride_id: ride_id ?? null,
    latitude: lat,
    longitude: lng,
    status: 'active',
  });

  let contact = '108';
  if (role === Role.DRIVER) {
    const driver = await Driver.findById(actor_id).select('emergency_contact_phone').lean();
    if (driver) contact = driver.emergency_contact_phone;
  } else if (role === Role.CUSTOMER) {
    const customer = await Customer.findById(actor_id).select('phone').lean();
    contact = customer ? customer.phone : '108';
  }
  const contacts = [];
  try {
    await sendSms(
      contact,
      '',
      `Emergency alert from Dindigul Auto Karan. Location: https://maps.google.com/?q=${lat},${lng}`,
    );
    contacts.push(contact);
  } catch {
    // SMS is best effort; admins are still alerted below.
  }
  await notificationService.notifyAdmins({
    title: 'SOS alert',
    body: `Emergency triggered at ${lat.toFixed(5)}, ${lng.toFixed(5)}`,
    category: 'emergency',
    data: { sos_id: String(alert._id), lat, lng, ride_id: ride_id ? String(ride_id) : null },
  });
  alert.contacts_notified_json = dumps(contacts);
  alert.admin_notified = true;
  await alert.save();
  await audit.recordAudit({
    actor_id,
    actor_role: role,
    action: 'sos.triggered',
    target_type: 'sos_alert',
    target_id: alert._id,
    ip_address: ip,
  });
  manager.publish('admin:global', {
    type: 'sos.triggered',
    data: { sos_id: String(alert._id), lat, lng },
    at: new Date().toISOString(),
  });
  return alert;
}

export { addDays };
