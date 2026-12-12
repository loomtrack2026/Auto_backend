// Must run before any src module is imported: config is read once at import time.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

Object.assign(process.env, {
  DAK_APP_ENV: 'testing',
  DAK_SECRET_KEY: 'vitest-only-secret-key-not-for-production',
  DAK_DEV_OTP_PREVIEW: 'true',
  DAK_SEED_ADMIN_EMAIL: 'admin@example.com',
  DAK_SEED_ADMIN_PASSWORD: 'TestAdmin@123',
  DAK_UPLOAD_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'dak-vitest-')),
  DAK_STORAGE_BACKEND: 'local',
  DAK_OTP_PROVIDER_URL: '',
  DAK_OTP_PROVIDER_TOKEN: '',
  DAK_FCM_SERVICE_ACCOUNT_JSON: '',
  DAK_FCM_SERVICE_ACCOUNT_PATH: '',
  DAK_RAZORPAY_KEY_ID: '',
  DAK_RAZORPAY_KEY_SECRET: '',
  DAK_RAZORPAY_WEBHOOK_SECRET: '',
  DAK_SMTP_HOST: '',
  DAK_SMTP_USER: '',
  DAK_SMTP_PASSWORD: '',
});
