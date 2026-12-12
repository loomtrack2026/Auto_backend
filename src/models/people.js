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
import { uuid } from '../core/util.js';

const { Schema } = mongoose;

/**
 * Drivers are one aggregate in MongoDB. What were three 1:1 SQL tables
 * (drivers, vehicles, driver_availability) plus a "latest row per driver"
 * join over driver_locations are embedded here, so matching and the live map
 * are single indexed queries instead of multi-table joins.
 */
const vehicleSchema = new Schema(
  {
    _id: { type: String, default: uuid },
    registration_number: { type: String, required: true, maxlength: 32 },
    make: { type: String, maxlength: 64, default: null },
    model: { type: String, maxlength: 64, default: null },
    color: { type: String, maxlength: 32, default: null },
    vehicle_type: { type: String, default: 'auto', maxlength: 32 },
    insurance_expiry: { type: Date, default: null },
    is_active: { type: Boolean, default: true },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' }, minimize: false },
);

/** Denormalised copy of the newest DriverLocation (by recorded_at). */
const lastLocationSchema = new Schema(
  {
    latitude: { type: Number, required: true },
    longitude: { type: Number, required: true },
    accuracy_m: { type: Number, default: null },
    heading: { type: Number, default: null },
    speed: { type: Number, default: null },
    source: { type: String, default: 'gps' },
    recorded_at: { type: Date, required: true },
    received_at: { type: Date, required: true },
  },
  { _id: false },
);

export const Driver = model(
  'Driver',
  'drivers',
  makeSchema(
    {
      phone: reqStr({ maxlength: 20 }),
      full_name: reqStr({ maxlength: 120 }),
      email: str({ maxlength: 255, default: null }),
      profile_photo_url: str({ maxlength: 1024, default: null }),

      address: reqStr({ maxlength: 500 }),
      emergency_contact_name: reqStr({ maxlength: 120 }),
      emergency_contact_phone: reqStr({ maxlength: 20 }),

      license_number: reqStr({ maxlength: 64 }),
      license_expiry: date({ required: true }),
      bank_account_holder: str({ maxlength: 120, default: null }),
      bank_account_number_masked: str({ maxlength: 32, default: null }),
      bank_ifsc: str({ maxlength: 16, default: null }),
      upi_id: str({ maxlength: 120, default: null }),

      verification_status: str({ default: 'pending', required: true, maxlength: 32 }),
      verification_note: str({ maxlength: 500, default: null }),
      verified_by_admin_id: idRef({ default: null }),
      verified_at: date({ default: null }),
      account_status: str({ default: 'active', required: true, maxlength: 32 }),
      suspension_reason: str({ maxlength: 500, default: null }),

      language: str({ default: 'en', maxlength: 8, required: true }),
      registration_completed: { type: Boolean, default: false, required: true },
      rating: { type: Number, default: 0, required: true },
      total_trips: { type: Number, default: 0, required: true },
      total_earnings: money({ default: () => mongoose.Types.Decimal128.fromString('0.00'), required: true }),
      deleted_at: date({ default: null }),

      vehicle: { type: vehicleSchema, default: undefined },
      availability: {
        is_online: { type: Boolean, default: false },
        availability: { type: String, default: 'offline', maxlength: 40 },
        location_sharing_enabled: { type: Boolean, default: false },
        last_heartbeat_at: { type: Date, default: null },
        went_online_at: { type: Date, default: null },
        went_offline_at: { type: Date, default: null },
      },
      last_location: { type: lastLocationSchema, default: undefined },
    },
    {
      indexes: [
        unique({ phone: 1 }, 'uq_driver_phone'),
        uniqueWhenSet('vehicle.registration_number', 'uq_vehicle_registration'),
        [{ created_at: -1 }, { name: 'ix_drivers_created' }],
        [{ verification_status: 1, account_status: 1 }, { name: 'ix_drivers_status' }],
        // Matching: online + available drivers with a fresh position inside a bounding box.
        [
          {
            'availability.is_online': 1,
            'availability.availability': 1,
            'last_location.latitude': 1,
            'last_location.longitude': 1,
          },
          { name: 'ix_drivers_matching' },
        ],
        [{ 'availability.last_heartbeat_at': 1 }, { name: 'ix_drivers_heartbeat' }],
      ],
    },
  ),
);

export const DriverDocument = model(
  'DriverDocument',
  'driver_documents',
  makeSchema(
    {
      driver_id: reqStr(),
      document_type: reqStr({ maxlength: 32 }),
      storage_key: reqStr({ maxlength: 1024 }),
      file_name: reqStr({ maxlength: 255 }),
      mime_type: reqStr({ maxlength: 128 }),
      size_bytes: { type: Number, required: true },
      verified_at: date({ default: null }),
      rejected_reason: str({ maxlength: 255, default: null }),
    },
    { indexes: [unique({ driver_id: 1, document_type: 1 }, 'uq_driver_document_type')] },
  ),
);

/** Append-only GPS history. The newest point per driver is mirrored onto Driver.last_location. */
export const DriverLocation = model(
  'DriverLocation',
  'driver_locations',
  makeSchema(
    {
      driver_id: reqStr(),
      ride_id: idRef({ default: null }),
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
      accuracy_m: { type: Number, default: null },
      heading: { type: Number, default: null },
      speed: { type: Number, default: null },
      source: str({ default: 'gps', maxlength: 16, required: true }),
      recorded_at: date({ required: true }),
      received_at: date({ required: true }),
    },
    {
      indexes: [
        [{ driver_id: 1, recorded_at: -1 }, { name: 'ix_driver_locations_driver_recorded' }],
        [{ ride_id: 1, recorded_at: -1 }, { name: 'ix_driver_locations_ride_recorded' }],
      ],
    },
  ),
);

export const Customer = model(
  'Customer',
  'customers',
  makeSchema(
    {
      phone: reqStr({ maxlength: 20 }),
      name: reqStr({ maxlength: 120 }),
      email: str({ maxlength: 255, default: null }),
      profile_photo_url: str({ maxlength: 1024, default: null }),
      language: str({ default: 'en', maxlength: 8, required: true }),
      registration_completed: { type: Boolean, default: false, required: true },
      rating: { type: Number, default: 0, required: true },
      total_trips: { type: Number, default: 0, required: true },
      deleted_at: date({ default: null }),
    },
    {
      indexes: [
        unique({ phone: 1 }, 'uq_customer_phone'),
        [{ created_at: -1 }, { name: 'ix_customers_created' }],
      ],
    },
  ),
);

export const SavedLocation = model(
  'SavedLocation',
  'saved_locations',
  makeSchema(
    {
      customer_id: reqStr(),
      label: reqStr({ maxlength: 32 }),
      address: reqStr({ maxlength: 500 }),
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
      place_id: str({ maxlength: 255, default: null }),
      deleted_at: date({ default: null }),
    },
    { indexes: [[{ customer_id: 1, created_at: -1 }, { name: 'ix_saved_locations_customer' }]] },
  ),
);
