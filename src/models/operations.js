import mongoose from 'mongoose';
import {
  date,
  idRef,
  makeSchema,
  model,
  money,
  reqStr,
  str,
  unique,
  uniqueWhenSet,
} from './_base.js';

const zero = () => mongoose.Types.Decimal128.fromString('0.00');
const num = (extra = {}) => ({ type: Number, ...extra });
const bool = (def, extra = {}) => ({ type: Boolean, default: def, ...extra });

export const ServiceArea = model(
  'ServiceArea',
  'service_areas',
  makeSchema(
    {
      name: reqStr({ maxlength: 120 }),
      city: reqStr({ maxlength: 120 }),
      center_latitude: num({ required: true }),
      center_longitude: num({ required: true }),
      radius_km: num({ required: true }),
      boundary_geojson: str({ default: null }),
      is_active: bool(true, { required: true }),
    },
    { indexes: [unique({ name: 1, city: 1 }, 'uq_service_area_name_city')] },
  ),
);

export const FareSetting = model(
  'FareSetting',
  'fare_settings',
  makeSchema(
    {
      config_key: str({ default: 'default', maxlength: 32, required: true }),
      base_fare: money({ required: true }),
      minimum_fare: money({ required: true }),
      per_km_rate: money({ required: true }),
      waiting_charge_per_min: money({ default: zero, required: true }),
      cancellation_fee: money({ default: zero, required: true }),
      night_charge: money({ default: zero, required: true }),
      night_start_hour: num({ default: 22, required: true }),
      night_end_hour: num({ default: 6, required: true }),
      convenience_fee: money({ default: zero, required: true }),
      platform_commission_pct: money({
        default: () => mongoose.Types.Decimal128.fromString('10.000'),
        required: true,
      }),
      gst_pct: money({ default: () => mongoose.Types.Decimal128.fromString('0.000'), required: true }),
      currency: str({ default: 'INR', maxlength: 8, required: true }),
      updated_by_admin_id: idRef({ default: null }),
    },
    { indexes: [unique({ config_key: 1 }, 'uq_fare_setting_key')] },
  ),
);

/** `value_json` is kept as a JSON string (as in the SQL schema) so arbitrary admin-supplied keys are safe to store. */
export const AdminSetting = model(
  'AdminSetting',
  'admin_settings',
  makeSchema(
    {
      key: reqStr({ maxlength: 120 }),
      category: reqStr({ maxlength: 64 }),
      value_json: reqStr(),
      description: str({ maxlength: 500, default: null }),
      updated_by_admin_id: idRef({ default: null }),
    },
    { indexes: [unique({ key: 1 }, 'uq_admin_setting_key')] },
  ),
);

export const PromoCode = model(
  'PromoCode',
  'promo_codes',
  makeSchema(
    {
      code: reqStr({ maxlength: 40 }),
      discount_type: reqStr({ maxlength: 16 }),
      discount_value: money({ required: true }),
      max_discount: money({ default: null }),
      min_ride_amount: money({ default: zero, required: true }),
      usage_limit: num({ default: null }),
      used_count: num({ default: 0, required: true }),
      expires_at: date({ default: null }),
      is_active: bool(true, { required: true }),
    },
    { indexes: [unique({ code: 1 }, 'uq_promo_code')] },
  ),
);

export const Ride = model(
  'Ride',
  'rides',
  makeSchema(
    {
      customer_id: reqStr(),
      driver_id: idRef({ default: null }),
      status: str({ default: 'requested', required: true, maxlength: 32 }),
      idempotency_key: reqStr({ maxlength: 64 }),

      pickup_latitude: num({ required: true }),
      pickup_longitude: num({ required: true }),
      pickup_address: reqStr({ maxlength: 500 }),
      pickup_place_id: str({ maxlength: 255, default: null }),

      drop_latitude: num({ required: true }),
      drop_longitude: num({ required: true }),
      drop_address: reqStr({ maxlength: 500 }),
      drop_place_id: str({ maxlength: 255, default: null }),

      distance_m: num({ default: 0, required: true }),
      duration_s: num({ default: 0, required: true }),
      route_polyline: str({ default: null }),
      fare_breakdown_json: reqStr(),
      quoted_total: money({ required: true }),
      final_total: money({ default: null }),
      currency: str({ default: 'INR', maxlength: 8, required: true }),
      promo_code: str({ maxlength: 40, default: null }),

      payment_method: str({ default: 'cash', maxlength: 16, required: true }),
      payment_status: str({ default: 'pending', maxlength: 16, required: true }),

      requested_at: date({ required: true }),
      searching_started_at: date({ default: null }),
      accepted_at: date({ default: null }),
      arrived_at: date({ default: null }),
      started_at: date({ default: null }),
      completed_at: date({ default: null }),
      cancelled_at: date({ default: null }),
      cancellation_reason: str({ maxlength: 500, default: null }),
      cancelled_by_role: str({ maxlength: 32, default: null }),
    },
    {
      indexes: [
        unique({ idempotency_key: 1 }, 'uq_ride_idempotency'),
        [{ customer_id: 1, created_at: -1 }, { name: 'ix_rides_customer_created' }],
        [{ driver_id: 1, created_at: -1 }, { name: 'ix_rides_driver_created' }],
        [{ status: 1, created_at: -1 }, { name: 'ix_rides_status_created' }],
        [{ created_at: -1 }, { name: 'ix_rides_created' }],
      ],
    },
  ),
);

export const RideRequest = model(
  'RideRequest',
  'ride_requests',
  makeSchema(
    {
      ride_id: reqStr(),
      driver_id: reqStr(),
      status: str({ default: 'pending', maxlength: 16, required: true }),
      distance_m: num({ default: null }),
      notified_at: date({ required: true }),
      expires_at: date({ required: true }),
      responded_at: date({ default: null }),
      reject_reason: str({ maxlength: 255, default: null }),
    },
    {
      indexes: [
        unique({ ride_id: 1, driver_id: 1 }, 'uq_ride_request_ride_driver'),
        [{ driver_id: 1, status: 1, expires_at: 1 }, { name: 'ix_ride_requests_driver_status' }],
      ],
    },
  ),
);

export const RideEvent = model(
  'RideEvent',
  'ride_events',
  makeSchema(
    {
      ride_id: reqStr(),
      status: reqStr({ maxlength: 32 }),
      actor_role: reqStr({ maxlength: 32 }),
      actor_id: idRef({ default: null }),
      note: str({ maxlength: 500, default: null }),
      latitude: num({ default: null }),
      longitude: num({ default: null }),
    },
    { indexes: [[{ ride_id: 1, created_at: 1 }, { name: 'ix_ride_events_ride_created' }]] },
  ),
);

export const Payment = model(
  'Payment',
  'payments',
  makeSchema(
    {
      ride_id: reqStr(),
      customer_id: reqStr(),
      driver_id: idRef({ default: null }),
      method: reqStr({ maxlength: 16 }),
      status: str({ default: 'pending', maxlength: 16, required: true }),
      amount: money({ required: true }),
      currency: str({ default: 'INR', maxlength: 8, required: true }),
      idempotency_key: reqStr({ maxlength: 80 }),
      gateway_order_id: str({ maxlength: 128, default: null }),
      gateway_payment_id: str({ maxlength: 128, default: null }),
      gateway_signature: str({ maxlength: 255, default: null }),
      initiated_at: date({ required: true }),
      verified_at: date({ default: null }),
      failure_reason: str({ maxlength: 500, default: null }),
      receipt_number: str({ maxlength: 64, default: null }),
      refunded_amount: money({ default: zero, required: true }),
    },
    {
      indexes: [
        unique({ ride_id: 1 }, 'uq_payment_ride'),
        unique({ idempotency_key: 1 }, 'uq_payment_idempotency'),
        uniqueWhenSet('gateway_payment_id', 'uq_payment_gateway_payment'),
        uniqueWhenSet('gateway_order_id', 'uq_payment_gateway_order'),
        [{ customer_id: 1 }, { name: 'ix_payments_customer' }],
        [{ status: 1, created_at: -1 }, { name: 'ix_payments_status_created' }],
        [{ status: 1, verified_at: 1 }, { name: 'ix_payments_status_verified' }],
      ],
    },
  ),
);

export const PaymentRefund = model(
  'PaymentRefund',
  'payment_refunds',
  makeSchema(
    {
      payment_id: reqStr(),
      amount: money({ required: true }),
      reason: reqStr({ maxlength: 500 }),
      gateway_refund_id: str({ maxlength: 128, default: null }),
      status: str({ default: 'pending', maxlength: 16, required: true }),
      processed_at: date({ default: null }),
    },
    { indexes: [[{ payment_id: 1 }, { name: 'ix_payment_refunds_payment' }]] },
  ),
);

export const Earning = model(
  'Earning',
  'earnings',
  makeSchema(
    {
      driver_id: reqStr(),
      ride_id: reqStr(),
      gross_amount: money({ required: true }),
      commission_amount: money({ default: zero, required: true }),
      net_amount: money({ required: true }),
      status: str({ default: 'pending', maxlength: 16, required: true }),
      settled_at: date({ default: null }),
    },
    {
      indexes: [
        unique({ ride_id: 1 }, 'uq_earning_ride'),
        [{ driver_id: 1, created_at: -1 }, { name: 'ix_earnings_driver_created' }],
      ],
    },
  ),
);

export const CommissionEntry = model(
  'CommissionEntry',
  'commission_entries',
  makeSchema(
    {
      driver_id: reqStr(),
      ride_id: reqStr(),
      earning_id: idRef({ default: null }),
      rate_pct: money({ required: true }),
      amount: money({ required: true }),
    },
    { indexes: [[{ driver_id: 1 }, { name: 'ix_commission_entries_driver' }]] },
  ),
);

export const Rating = model(
  'Rating',
  'ratings',
  makeSchema(
    {
      ride_id: reqStr(),
      customer_id: reqStr(),
      driver_id: reqStr(),
      target_role: str({ default: 'driver', maxlength: 16, required: true }),
      stars: num({ required: true, min: 1, max: 5 }),
      comment: str({ maxlength: 1000, default: null }),
    },
    {
      indexes: [
        unique({ ride_id: 1, target_role: 1 }, 'uq_rating_ride_target'),
        [{ driver_id: 1 }, { name: 'ix_ratings_driver' }],
      ],
    },
  ),
);

export const Complaint = model(
  'Complaint',
  'complaints',
  makeSchema(
    {
      ride_id: idRef({ default: null }),
      customer_id: idRef({ default: null }),
      driver_id: idRef({ default: null }),
      created_by_role: reqStr({ maxlength: 32 }),
      category: reqStr({ maxlength: 64 }),
      description: reqStr(),
      status: str({ default: 'open', maxlength: 32, required: true }),
      response: str({ default: null }),
      escalated: bool(false, { required: true }),
      resolved_at: date({ default: null }),
      assigned_admin_id: idRef({ default: null }),
    },
    {
      indexes: [
        [{ status: 1, created_at: -1 }, { name: 'ix_complaints_status_created' }],
        [{ driver_id: 1, created_at: -1 }, { name: 'ix_complaints_driver' }],
      ],
    },
  ),
);

export const Notification = model(
  'Notification',
  'notifications',
  makeSchema(
    {
      actor_id: idRef({ default: null }),
      actor_role: str({ maxlength: 32, default: null }),
      category: reqStr({ maxlength: 32 }),
      title: reqStr({ maxlength: 255 }),
      body: reqStr({ maxlength: 1000 }),
      data_json: str({ default: null }),
      locale: str({ default: 'en', maxlength: 8, required: true }),
      read_at: date({ default: null }),
      fcm_message_id: str({ maxlength: 255, default: null }),
      dedupe_key: str({ maxlength: 128, default: null }),
    },
    {
      indexes: [
        uniqueWhenSet('dedupe_key', 'uq_notification_dedupe'),
        [{ actor_id: 1, read_at: 1, created_at: -1 }, { name: 'ix_notifications_actor_read' }],
        [{ actor_role: 1, created_at: -1 }, { name: 'ix_notifications_role_created' }],
      ],
    },
  ),
);

export const AuditLog = model(
  'AuditLog',
  'audit_logs',
  makeSchema(
    {
      actor_id: idRef({ default: null }),
      actor_role: reqStr({ maxlength: 32 }),
      action: reqStr({ maxlength: 120 }),
      target_type: str({ maxlength: 64, default: null }),
      target_id: idRef({ default: null }),
      changes_json: str({ default: null }),
      ip_address: str({ maxlength: 64, default: null }),
      user_agent: str({ maxlength: 512, default: null }),
    },
    {
      indexes: [
        [{ actor_id: 1, created_at: -1 }, { name: 'ix_audit_logs_actor_created' }],
        [{ created_at: -1 }, { name: 'ix_audit_logs_created' }],
      ],
    },
  ),
);

export const SosAlert = model(
  'SosAlert',
  'sos_alerts',
  makeSchema(
    {
      triggered_by_role: reqStr({ maxlength: 32 }),
      driver_id: idRef({ default: null }),
      customer_id: idRef({ default: null }),
      ride_id: idRef({ default: null }),
      latitude: num({ required: true }),
      longitude: num({ required: true }),
      status: str({ default: 'active', maxlength: 16, required: true }),
      contacts_notified_json: str({ default: null }),
      admin_notified: bool(false, { required: true }),
      note: str({ maxlength: 1000, default: null }),
      resolved_at: date({ default: null }),
    },
    { indexes: [[{ status: 1, created_at: -1 }, { name: 'ix_sos_alerts_status_created' }]] },
  ),
);
