import { dumps } from '../core/jsonutil.js';
import { AdminSetting, FareSetting, ServiceArea } from '../models/index.js';

export const DEFAULT_SETTINGS = {
  booking: {
    search_radii_km: [2, 5, 8],
    request_timeout_seconds: 25,
    batch_size: 5,
    max_nearby_radius_km: 8,
  },
  driver_approval: {
    auto_approve: false,
    require_documents: ['profile_photo', 'auto_photo', 'license_photo', 'vehicle_rc'],
  },
  notifications: { push_enabled: true, sound_new_ride: true, quiet_hours: null },
  payment: { cash_enabled: true, upi_enabled: true, online_enabled: true, auto_capture: true },
  language: { default: 'en', supported: ['en', 'ta'] },
  service_area: { city: 'Dindigul', center: { lat: 10.3673, lng: 77.9803 }, radius_km: 15 },
  cancellation_policy: { free_before_driver_arrival_minutes: 3, fee_after_arrival: true },
  support: { phone: '+91451XXXXXXX', email: 'support@dindigulautokaran.in', hours: '08:00-22:00 IST' },
  branding: { app_name: 'Dindigul Auto Karan', primary_color: '#14532d', accent_color: '#facc15' },
};

/**
 * Insert a document unless one matching `filter` exists. Safe when several app
 * instances boot at once: the unique index turns the loser's insert into E11000,
 * which is ignored.
 */
export async function createIfMissing(Model, filter, doc) {
  if (await Model.exists(filter)) return false;
  try {
    await Model.create(doc);
    return true;
  } catch (error) {
    if (error?.code === 11000) return false;
    throw error;
  }
}

export async function seedReferenceData() {
  await createIfMissing(FareSetting, { config_key: 'default' }, {
    config_key: 'default',
    base_fare: '30.00',
    minimum_fare: '40.00',
    per_km_rate: '8.00',
    waiting_charge_per_min: '1.00',
    cancellation_fee: '20.00',
    night_charge: '15.00',
    night_start_hour: 22,
    night_end_hour: 6,
    convenience_fee: '5.00',
    platform_commission_pct: '10.000',
    gst_pct: '0.000',
    currency: 'INR',
  });

  await createIfMissing(ServiceArea, { name: 'Dindigul City' }, {
    name: 'Dindigul City',
    city: 'Dindigul',
    center_latitude: 10.3673,
    center_longitude: 77.9803,
    radius_km: 15.0,
    is_active: true,
  });

  for (const [category, value] of Object.entries(DEFAULT_SETTINGS)) {
    const key = `${category}.config`;
    await createIfMissing(AdminSetting, { key }, {
      key,
      category,
      value_json: dumps(value),
      description: `Default ${category} configuration`,
    });
  }
}
