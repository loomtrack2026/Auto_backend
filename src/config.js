import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// Load backend/.env for standalone use, with the repository root as a fallback.
// Real process environment variables win over both files (dotenv never overrides).
const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(BACKEND_DIR, '..');
dotenv.config({ path: [path.join(BACKEND_DIR, '.env'), path.join(REPO_ROOT, '.env')], quiet: true });

const PREFIX = 'DAK_';

function raw(name) {
  const value = process.env[PREFIX + name.toUpperCase()];
  return value === undefined ? undefined : value;
}

function str(name, fallback = '') {
  const value = raw(name);
  return value === undefined ? fallback : value;
}

function int(name, fallback) {
  const value = raw(name);
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) throw new Error(`${PREFIX}${name.toUpperCase()} must be an integer`);
  return parsed;
}

function float(name, fallback) {
  const value = raw(name);
  if (value === undefined || value === '') return fallback;
  const parsed = Number.parseFloat(value);
  if (Number.isNaN(parsed)) throw new Error(`${PREFIX}${name.toUpperCase()} must be a number`);
  return parsed;
}

function bool(name, fallback) {
  const value = raw(name);
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function oneOf(name, allowed, fallback) {
  const value = str(name, fallback);
  if (!allowed.includes(value)) {
    throw new Error(`${PREFIX}${name.toUpperCase()} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

function list(value) {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseRadii(value) {
  const parsed = list(value).map((item) => {
    const radius = Number(item);
    if (Number.isNaN(radius)) throw new Error(`Invalid radius in DAK_SEARCH_RADII_KM: ${item}`);
    if (radius <= 0) throw new Error('Search radii must be positive');
    return radius;
  });
  return [...new Set(parsed)].sort((a, b) => a - b);
}

export function loadSettings() {
  const app_env = oneOf('app_env', ['development', 'testing', 'production'], 'development');
  const secret_key = str('secret_key', 'dev-only-change-this-secret-before-production');
  if (app_env === 'production' && (!secret_key || secret_key.startsWith('dev-only'))) {
    throw new Error('DAK_SECRET_KEY must be a strong secret in production');
  }

  const settings = {
    app_name: str('app_name', 'Dindigul Auto Karan'),
    app_env,
    debug: bool('debug', false),
    port: int('port', 8000),
    host: str('host', '0.0.0.0'),
    api_v1_prefix: str('api_v1_prefix', '/api/v1'),
    secret_key,

    // MongoDB (replaces DAK_DATABASE_URL / DAK_REDIS_URL of the Python service)
    mongodb_uri: str('mongodb_uri', 'mongodb://127.0.0.1:27017/dak'),
    db_pool_size: int('db_pool_size', 10),

    access_token_ttl_seconds: int('access_token_ttl_seconds', 900),
    refresh_token_ttl_seconds: int('refresh_token_ttl_seconds', 2_592_000),
    otp_ttl_seconds: int('otp_ttl_seconds', 300),
    otp_length: int('otp_length', 6),
    otp_max_attempts: int('otp_max_attempts', 5),
    otp_resend_cooldown_seconds: int('otp_resend_cooldown_seconds', 60),
    dev_otp_preview: bool('dev_otp_preview', false),

    otp_provider_url: str('otp_provider_url'),
    otp_provider_token: str('otp_provider_token'),
    otp_sender_id: str('otp_sender_id', 'DAKARA'),

    fcm_service_account_json: str('fcm_service_account_json'),
    fcm_service_account_path: str('fcm_service_account_path'),

    razorpay_key_id: str('razorpay_key_id'),
    razorpay_key_secret: str('razorpay_key_secret'),
    razorpay_webhook_secret: str('razorpay_webhook_secret'),

    storage_backend: oneOf('storage_backend', ['local', 'cloudinary'], 'local'),
    upload_dir: str('upload_dir', 'uploads'),
    cloudinary_cloud_name: str('cloudinary_cloud_name'),
    cloudinary_api_key: str('cloudinary_api_key'),
    cloudinary_api_secret: str('cloudinary_api_secret'),

    cors_origins: str('cors_origins', 'http://localhost:5173,http://localhost:3000'),
    trusted_hosts: str('trusted_hosts', '*'),

    search_radii_km: str('search_radii_km', '2,5,8'),
    search_area_radius_km: float('search_area_radius_km', 8.0),
    ride_request_timeout_seconds: int('ride_request_timeout_seconds', 25),
    ride_request_batch_size: int('ride_request_batch_size', 5),
    location_fresh_seconds: int('location_fresh_seconds', 120),
    online_location_interval_seconds: int('online_location_interval_seconds', 15),
    active_ride_location_interval_seconds: int('active_ride_location_interval_seconds', 5),

    admin_failed_login_limit: int('admin_failed_login_limit', 5),
    admin_lockout_seconds: int('admin_lockout_seconds', 900),
    password_reset_ttl_seconds: int('password_reset_ttl_seconds', 3600),
    smtp_host: str('smtp_host'),
    smtp_port: int('smtp_port', 587),
    smtp_user: str('smtp_user'),
    smtp_password: str('smtp_password'),
    smtp_from: str('smtp_from', 'no-reply@dindigulautokaran.in'),

    support_phone: str('support_phone', '+91451XXXXXXX'),
    support_email: str('support_email', 'support@dindigulautokaran.in'),
    default_language: oneOf('default_language', ['en', 'ta'], 'en'),

    seed_admin_email: str('seed_admin_email', 'admin@dindigulautokaran.in'),
    seed_admin_password: str('seed_admin_password'),
  };

  settings.cors_origin_list = list(settings.cors_origins);
  settings.trusted_host_list = list(settings.trusted_hosts);
  settings.radii = parseRadii(settings.search_radii_km);
  settings.fcm_credentials_available = Boolean(
    settings.fcm_service_account_json || settings.fcm_service_account_path,
  );
  settings.razorpay_available = Boolean(settings.razorpay_key_id && settings.razorpay_key_secret);
  return settings;
}

export const settings = loadSettings();
