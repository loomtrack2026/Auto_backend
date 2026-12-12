import { Role } from './enums.js';
import { date, idRef, makeSchema, model, reqStr, str, unique } from './_base.js';

const DAY = 86_400;

export const Admin = model(
  'Admin',
  'admins',
  makeSchema(
    {
      email: reqStr({ maxlength: 255 }),
      full_name: reqStr({ maxlength: 120 }),
      password_hash: reqStr({ maxlength: 255 }),
      role: str({ default: Role.SUPER_ADMIN, required: true }),
      status: str({ default: 'active', required: true }),
      failed_login_count: { type: Number, default: 0, required: true },
      locked_until: date({ default: null }),
      last_login_at: date({ default: null }),
      password_changed_at: date({ default: null }),
      must_change_password: { type: Boolean, default: false, required: true },
    },
    { indexes: [unique({ email: 1 }, 'uq_admin_email')] },
  ),
);

export const AdminSession = model(
  'AdminSession',
  'admin_sessions',
  makeSchema(
    {
      admin_id: reqStr(),
      family_id: reqStr(),
      refresh_token_hash: reqStr(),
      expires_at: date({ required: true }),
      revoked_at: date({ default: null }),
      user_agent: str({ maxlength: 512, default: null }),
      ip_address: str({ maxlength: 64, default: null }),
    },
    {
      indexes: [
        unique({ refresh_token_hash: 1 }, 'uq_admin_session_refresh_hash'),
        [{ admin_id: 1, revoked_at: 1 }, { name: 'ix_admin_sessions_admin_active' }],
        [{ family_id: 1 }, { name: 'ix_admin_sessions_family' }],
        // Housekeeping: drop sessions a week after they expire.
        [{ expires_at: 1 }, { expireAfterSeconds: 7 * DAY, name: 'ttl_admin_sessions' }],
      ],
    },
  ),
);

export const LoginActivity = model(
  'LoginActivity',
  'login_activities',
  makeSchema(
    {
      actor_id: idRef({ default: null }),
      actor_role: reqStr({ maxlength: 32 }),
      email: str({ maxlength: 255, default: null }),
      event: reqStr({ maxlength: 32 }),
      success: { type: Boolean, default: false, required: true },
      reason: str({ maxlength: 255, default: null }),
      ip_address: str({ maxlength: 64, default: null }),
      user_agent: str({ maxlength: 512, default: null }),
    },
    {
      indexes: [
        [{ actor_id: 1, created_at: -1 }, { name: 'ix_login_activity_actor_created' }],
        [{ actor_role: 1, created_at: -1 }, { name: 'ix_login_activity_role_created' }],
      ],
    },
  ),
);

export const PasswordResetToken = model(
  'PasswordResetToken',
  'password_reset_tokens',
  makeSchema(
    {
      admin_id: reqStr(),
      token_hash: reqStr(),
      expires_at: date({ required: true }),
      used_at: date({ default: null }),
      requested_ip: str({ maxlength: 64, default: null }),
    },
    {
      indexes: [
        unique({ token_hash: 1 }, 'uq_password_reset_token_hash'),
        [{ admin_id: 1 }, { name: 'ix_password_reset_admin' }],
        [{ expires_at: 1 }, { expireAfterSeconds: DAY, name: 'ttl_password_reset_tokens' }],
      ],
    },
  ),
);

export const TokenFamily = model(
  'TokenFamily',
  'token_families',
  makeSchema(
    {
      actor_id: reqStr(),
      actor_role: reqStr({ maxlength: 32 }),
      revoked_at: date({ default: null }),
    },
    { indexes: [[{ actor_id: 1, actor_role: 1 }, { name: 'ix_token_families_actor' }]] },
  ),
);

export const RefreshToken = model(
  'RefreshToken',
  'refresh_tokens',
  makeSchema(
    {
      actor_id: reqStr(),
      actor_role: reqStr({ maxlength: 32 }),
      family_id: reqStr(),
      token_hash: reqStr(),
      expires_at: date({ required: true }),
      revoked_at: date({ default: null }),
      user_agent: str({ maxlength: 512, default: null }),
      ip_address: str({ maxlength: 64, default: null }),
    },
    {
      indexes: [
        unique({ token_hash: 1 }, 'uq_refresh_token_hash'),
        [{ actor_id: 1, actor_role: 1, revoked_at: 1 }, { name: 'ix_refresh_tokens_actor_active' }],
        [{ family_id: 1 }, { name: 'ix_refresh_tokens_family' }],
        [{ expires_at: 1 }, { expireAfterSeconds: 7 * DAY, name: 'ttl_refresh_tokens' }],
      ],
    },
  ),
);

export const OtpSession = model(
  'OtpSession',
  'otp_sessions',
  makeSchema(
    {
      phone: reqStr({ maxlength: 20 }),
      role: reqStr({ maxlength: 16 }),
      code_hash: reqStr(),
      attempts: { type: Number, default: 0, required: true },
      expires_at: date({ required: true }),
      resend_available_at: date({ required: true }),
      consumed_at: date({ default: null }),
      request_ip: str({ maxlength: 64, default: null }),
    },
    {
      indexes: [
        [{ phone: 1, role: 1, created_at: -1 }, { name: 'ix_otp_sessions_phone_role' }],
        [{ expires_at: 1 }, { expireAfterSeconds: DAY, name: 'ttl_otp_sessions' }],
      ],
    },
  ),
);

export const FcmToken = model(
  'FcmToken',
  'fcm_tokens',
  makeSchema(
    {
      actor_id: reqStr(),
      actor_role: reqStr({ maxlength: 32 }),
      token: reqStr({ maxlength: 512 }),
      platform: str({ default: 'android', maxlength: 16, required: true }),
      active: { type: Boolean, default: true, required: true },
    },
    {
      indexes: [
        unique({ token: 1 }, 'uq_fcm_token'),
        [{ actor_id: 1, actor_role: 1 }, { name: 'ix_fcm_tokens_actor_role' }],
      ],
    },
  ),
);
