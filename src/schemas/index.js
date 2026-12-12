import { z } from 'zod';
import { parseDateOnly } from '../core/time.js';
import { UUID_RE } from '../core/util.js';

// ---- primitives -----------------------------------------------------------
export const PHONE_RE = /^(?:\+91)?[6-9]\d{9}$/;

export function normalizePhone(value) {
  let digits = String(value).replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  return digits;
}

export const phone = z
  .string()
  .regex(PHONE_RE, 'String should match pattern')
  .transform(normalizePhone);

export const uuidParam = z
  .string()
  .regex(UUID_RE, 'Input should be a valid UUID')
  .transform((v) => v.toLowerCase());

export const latitude = z.number().min(-90).max(90);
export const longitude = z.number().min(-180).max(180);
const str = (min = 0, max = undefined) => {
  let s = z.string();
  if (min) s = s.min(min);
  if (max) s = s.max(max);
  return s;
};
const optStr = (max) => z.string().max(max).nullish();
const isoDateTime = z
  .string()
  .refine((v) => !Number.isNaN(Date.parse(v)), 'Input should be a valid datetime')
  .transform((v) => new Date(v));
const dateOnly = z
  .string()
  .refine((v) => parseDateOnly(v) !== null, 'Input should be a valid date')
  .transform((v) => parseDateOnly(v));
// query-string numbers
const qNumber = (opts = {}) => {
  let n = z.coerce.number();
  if (opts.min !== undefined) n = n.min(opts.min);
  if (opts.max !== undefined) n = n.max(opts.max);
  return n;
};

export const idParams = (...names) => z.object(Object.fromEntries(names.map((n) => [n, uuidParam])));

export const pagination = {
  page: qNumber({ min: 1 }).int().default(1),
  page_size: qNumber({ min: 1, max: 100 }).int().default(20),
};
export const pageQuery = z.object(pagination);

export const pointIn = z.object({
  lat: latitude,
  lng: longitude,
  address: z.string().min(3).max(500).transform((v) => v.trim()),
  place_id: z.string().max(255).nullish(),
});

// ---- auth -----------------------------------------------------------------
const roleEnum = z.string().regex(/^(driver|customer)$/, 'String should match pattern');
export const adminLoginIn = z.object({
  email: str(5, 255).transform((v) => v.trim().toLowerCase()),
  password: str(8, 128),
});
export const refreshIn = z.object({ refresh_token: str(20) });
export const changePasswordIn = z.object({ current_password: str(8), new_password: str(8, 128) });
export const forgotPasswordIn = z.object({ email: z.string() });
export const resetPasswordIn = z.object({ token: z.string(), new_password: str(8, 128) });
export const otpRequestIn = z.object({ phone, role: roleEnum });
export const otpVerifyIn = z.object({
  phone,
  role: roleEnum,
  code: z.string().regex(/^\d{4,8}$/, 'String should match pattern'),
  name: optStr(120),
  email: optStr(255),
});
export const fcmTokenIn = z.object({
  token: str(10, 512),
  platform: z.string().regex(/^(android|ios|web)$/).default('android'),
});
export const languageIn = z.object({ language: z.string().regex(/^(en|ta)$/) });

// ---- driver ---------------------------------------------------------------
export const availabilityIn = z.object({
  is_online: z.boolean(),
  availability: z.string().regex(/^(available|temporarily_unavailable)$/).default('available'),
});
export const locationIn = z.object({
  lat: latitude,
  lng: longitude,
  accuracy_m: z.number().min(0).max(5000).nullish(),
  heading: z.number().min(0).max(360).nullish(),
  speed: z.number().min(0).max(300).nullish(),
  recorded_at: isoDateTime.nullish(),
  source: z.string().regex(/^(gps|network|manual)$/).default('gps'),
});
export const locationBatchIn = z.object({ points: z.array(locationIn).min(1).max(200) });
export const sosIn = z.object({ ride_id: uuidParam.nullish(), lat: latitude, lng: longitude });
export const looseObject = z.record(z.string(), z.any());
export const driverRegisterForm = z.object({
  full_name: str(2, 120),
  address: str(5, 500),
  emergency_contact_name: str(2, 120),
  emergency_contact_phone: str(10, 20),
  license_number: str(5, 64),
  license_expiry: z.string(),
  auto_registration_number: str(5, 32),
  email: optStr(255),
  upi_id: optStr(120),
  bank_account_holder: optStr(120),
  bank_account_number_masked: optStr(32),
  bank_ifsc: optStr(16),
  vehicle_make: optStr(64),
  vehicle_model: optStr(64),
  vehicle_color: optStr(32),
  vehicle_type: z.string().default('auto'),
});
export const rangeQuery = (fallback) =>
  z.object({ range: z.string().regex(/^(today|week|month|all)$/).default(fallback) });
export const driverRidesQuery = z.object({ ...pagination, status: z.string().optional() });

// ---- customer / rides -------------------------------------------------------
export const customerProfileIn = z.object({
  name: str(2, 120),
  email: optStr(255),
  profile_photo_url: optStr(1024),
});
export const customerUpdateIn = z.object({
  name: str(2, 120).nullish(),
  email: optStr(255),
  language: z.string().regex(/^(en|ta)$/).nullish(),
  profile_photo_url: optStr(1024),
});
export const savedPlaceIn = z.object({
  label: z.string().regex(/^(home|office|other)$/),
  address: str(3, 500),
  lat: latitude,
  lng: longitude,
  place_id: optStr(255),
});
export const nearbyQuery = z.object({
  lat: z.coerce.number(),
  lng: z.coerce.number(),
  radius_km: qNumber({ min: 0.5, max: 8 }).default(8),
});
export const estimateIn = z.object({
  pickup: pointIn,
  drop: pointIn,
  promo_code: optStr(40),
});
export const createRideIn = estimateIn.extend({
  payment_method: z.string().regex(/^(cash|upi|online)$/).default('cash'),
  idempotency_key: str(8, 64),
});
export const statusUpdateIn = z.object({
  status: z.string().regex(/^(driver_arriving|driver_arrived|started|completed|cancelled)$/),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  reason: optStr(500),
});
export const cancelRideIn = z.object({ reason: str(3, 500) });
export const paymentOrderIn = z.object({ method: z.string().regex(/^(upi|online)$/) });
export const paymentVerifyIn = z.object({
  razorpay_order_id: z.string(),
  razorpay_payment_id: z.string(),
  razorpay_signature: z.string(),
});
export const ratingIn = z.object({
  stars: z.number().int().min(1).max(5),
  comment: optStr(1000),
});
export const complaintIn = z.object({ category: str(3, 64), description: str(10, 5000) });
export const ridesQuery = z.object({ ...pagination, status: z.string().optional() });

// ---- admin ------------------------------------------------------------------
export const verificationUpdateIn = z.object({
  status: z.string().regex(/^(approved|rejected)$/),
  reason: optStr(500),
});
export const driverStatusUpdateIn = z.object({
  status: z.string().regex(/^(active|suspended|inactive)$/),
  reason: optStr(500),
});
export const adminDriverCreateIn = z.object({
  full_name: str(2, 120),
  phone,
  email: z.string().nullish(),
  address: str(5, 500),
  emergency_contact_name: str(2, 120),
  emergency_contact_phone: phone,
  license_number: str(5, 64),
  license_expiry: dateOnly,
  auto_registration_number: str(5, 32),
});
const nonNeg = z.coerce.number().min(0);
export const fareSettingIn = z.object({
  base_fare: nonNeg,
  minimum_fare: nonNeg,
  per_km_rate: nonNeg,
  waiting_charge_per_min: nonNeg,
  cancellation_fee: nonNeg,
  night_charge: nonNeg,
  night_start_hour: z.number().int().min(0).max(23),
  night_end_hour: z.number().int().min(0).max(23),
  convenience_fee: nonNeg,
  platform_commission_pct: z.coerce.number().min(0).max(100),
  gst_pct: z.coerce.number().min(0).max(100),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
});
export const complaintUpdateIn = z.object({
  status: z.string().regex(/^(open|in_progress|resolved|escalated|closed)$/),
  response: optStr(5000),
  escalated: z.boolean().default(false),
});
export const broadcastIn = z.object({
  audience: z.string().regex(/^(all_drivers|selected_drivers|customers|emergency)$/),
  driver_ids: z.array(uuidParam).nullish(),
  title: str(3, 255),
  body: str(3, 1000),
  locale: z.string().regex(/^(en|ta)$/).default('en'),
});
export const adminDriversQuery = z.object({
  ...pagination,
  status: z.string().optional(),
  verification: z.string().optional(),
  search: z.string().optional(),
});
export const adminRidesQuery = z.object({
  ...pagination,
  status: z.string().optional(),
  search: z.string().optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
});
export const searchQuery = z.object({ ...pagination, search: z.string().optional() });
export const liveDriversQuery = z.object({
  status: z.string().optional(),
  search: z.string().optional(),
});
export const adminComplaintsQuery = z.object({ ...pagination, status: z.string().optional() });
export const reportQuery = z.object({
  format: z.string().regex(/^(json|csv|xlsx)$/).default('json'),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
});
