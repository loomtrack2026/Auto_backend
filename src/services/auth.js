import nodemailer from 'nodemailer';
import { settings } from '../config.js';
import {
  IntegrationNotConfiguredError,
  OtpError,
  OtpExpiredError,
  UnauthorizedError,
  ValidationAppError,
} from '../core/errors.js';
import { logger } from '../core/logger.js';
import { enforceRateLimit } from '../core/rateLimit.js';
import {
  createAccessToken,
  createRefreshToken,
  decodeToken,
  generateOtp,
  hashOtp,
  hashPassword,
  secureRandomString,
  tokenHash,
  verifyOtpHash,
  verifyPassword,
} from '../core/security.js';
import { addDays, addSeconds, dateOnly } from '../core/time.js';
import { isUuid, uuid } from '../core/util.js';
import {
  Admin,
  AdminSession,
  Customer,
  Driver,
  LoginActivity,
  OtpSession,
  PasswordResetToken,
  RefreshToken,
  Role,
  TokenFamily,
} from '../models/index.js';
import { createIfMissing } from '../db/seed.js';
import { recordAudit } from './audit.js';

// Compared against when the account does not exist, so response time does not reveal which emails are registered.
const DUMMY_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO5gI2f2.2D4Xnq1Zp9pQ3V3hQXq8yH2e';

export async function buildProfile(role, actor_id) {
  if (role === Role.SUPER_ADMIN) {
    const row = await Admin.findById(actor_id).lean();
    return {
      id: actor_id,
      role,
      name: row ? row.full_name : '',
      phone: null,
      email: row ? row.email : null,
      language: 'en',
      verification_status: null,
      account_status: null,
      registration_completed: false,
    };
  }
  if (role === Role.DRIVER) {
    const row = await Driver.findById(actor_id).lean();
    return {
      id: actor_id,
      role,
      name: row ? row.full_name : '',
      phone: row ? row.phone : null,
      email: row ? row.email : null,
      language: 'en',
      verification_status: row ? row.verification_status : null,
      account_status: row ? row.account_status : null,
      registration_completed: row ? row.registration_completed : false,
    };
  }
  const row = await Customer.findById(actor_id).lean();
  return {
    id: actor_id,
    role,
    name: row ? row.name : '',
    phone: row ? row.phone : null,
    email: row ? row.email : null,
    language: 'en',
    verification_status: null,
    account_status: null,
    registration_completed: row ? row.registration_completed : false,
  };
}

export async function issueBundle({
  actor_id,
  role,
  family_id = null,
  is_new_user = false,
  ip = null,
  user_agent = null,
}) {
  const familyId = family_id || uuid();
  if (!(await TokenFamily.exists({ _id: familyId }))) {
    try {
      await TokenFamily.create({ _id: familyId, actor_id, actor_role: role });
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
  }
  const [encodedRefresh, , expiresAt] = createRefreshToken(String(actor_id), role, familyId);
  const hashed = tokenHash(encodedRefresh);
  await RefreshToken.create({
    actor_id,
    actor_role: role,
    family_id: familyId,
    token_hash: hashed,
    expires_at: expiresAt,
    ip_address: ip,
    user_agent,
  });
  if (role === Role.SUPER_ADMIN) {
    await AdminSession.create({
      admin_id: actor_id,
      family_id: familyId,
      refresh_token_hash: hashed,
      expires_at: expiresAt,
      ip_address: ip,
      user_agent,
    });
  }
  const access_token = createAccessToken(String(actor_id), role, { session_id: familyId });
  return {
    access_token,
    refresh_token: encodedRefresh,
    token_type: 'bearer',
    expires_in: settings.access_token_ttl_seconds,
    profile: await buildProfile(role, actor_id),
    is_new_user,
  };
}

/**
 * Exchange a refresh token for a new pair. The old token is revoked with a
 * single conditional update, so two concurrent refreshes with the same token
 * cannot both succeed.
 */
export async function rotateBundle(refresh_token, { ip = null, user_agent = null } = {}) {
  const payload = decodeToken(refresh_token, 'refresh');
  if (!isUuid(payload.sid)) throw new UnauthorizedError('Malformed refresh token');
  const family = await TokenFamily.findById(payload.sid).lean();
  if (!family || family.revoked_at) throw new UnauthorizedError('Session has been revoked');
  if (!Object.values(Role).includes(payload.role) || !isUuid(payload.sub)) {
    throw new UnauthorizedError('Malformed refresh token');
  }
  const now = new Date();
  const record = await RefreshToken.findOneAndUpdate(
    { token_hash: tokenHash(refresh_token), revoked_at: null, expires_at: { $gt: now } },
    { $set: { revoked_at: now } },
    { returnDocument: 'before' },
  );
  if (!record) throw new UnauthorizedError('Invalid or expired refresh token');
  return issueBundle({
    actor_id: payload.sub,
    role: payload.role,
    family_id: payload.sid,
    ip,
    user_agent,
  });
}

export async function revokeSession(refresh_token) {
  let family_id;
  try {
    const payload = decodeToken(refresh_token, 'refresh');
    if (!isUuid(payload.sid)) return;
    family_id = payload.sid;
  } catch {
    return;
  }
  const now = new Date();
  await TokenFamily.updateOne({ _id: family_id, revoked_at: null }, { $set: { revoked_at: now } });
  await RefreshToken.updateMany({ family_id }, { $set: { revoked_at: now } });
  await AdminSession.updateMany({ family_id }, { $set: { revoked_at: now } });
}

async function logLogin({ actor_id, role, event, success, reason, email, ip, user_agent }) {
  await LoginActivity.create({
    actor_id,
    actor_role: role,
    email,
    event,
    success,
    reason,
    ip_address: ip,
    user_agent,
  });
}

export async function adminLogin({ email, password, ip, user_agent }) {
  enforceRateLimit(`admin-login:${ip || 'unknown'}`, 10, 300);
  const normalized = email.trim().toLowerCase();
  const admin = await Admin.findOne({ email: normalized });
  const now = new Date();
  const base = { role: Role.SUPER_ADMIN, event: 'login', email: normalized, ip, user_agent };

  if (admin?.locked_until && admin.locked_until > now) {
    await logLogin({ ...base, actor_id: admin._id, success: false, reason: 'locked' });
    throw new UnauthorizedError('Account temporarily locked due to failed login attempts');
  }
  const valid = await verifyPassword(password, admin ? admin.password_hash : DUMMY_HASH);
  if (!admin || !valid) {
    if (admin) {
      // Atomic increment: parallel guesses cannot undercount attempts.
      const updated = await Admin.findOneAndUpdate(
        { _id: admin._id },
        { $inc: { failed_login_count: 1 } },
        { returnDocument: 'after' },
      );
      if (updated && updated.failed_login_count >= settings.admin_failed_login_limit) {
        await Admin.updateOne(
          { _id: admin._id },
          {
            $set: {
              locked_until: addSeconds(now, settings.admin_lockout_seconds),
              failed_login_count: 0,
            },
          },
        );
      }
    }
    await logLogin({
      ...base,
      actor_id: admin ? admin._id : null,
      success: false,
      reason: 'invalid_credentials',
    });
    throw new UnauthorizedError('Invalid email or password');
  }

  await Admin.updateOne(
    { _id: admin._id },
    { $set: { failed_login_count: 0, locked_until: null, last_login_at: now } },
  );
  const bundle = await issueBundle({ actor_id: admin._id, role: Role.SUPER_ADMIN, ip, user_agent });
  await logLogin({ ...base, actor_id: admin._id, success: true, reason: null });
  await recordAudit({
    actor_id: admin._id,
    actor_role: Role.SUPER_ADMIN,
    action: 'admin.login',
    target_type: 'admin',
    target_id: admin._id,
    ip_address: ip,
    user_agent,
  });
  return bundle;
}

export async function changeAdminPassword({ admin_id, current, next }) {
  const admin = await Admin.findById(admin_id);
  if (!admin || !(await verifyPassword(current, admin.password_hash))) {
    throw new ValidationAppError('Current password is incorrect');
  }
  if (next.length < 8) throw new ValidationAppError('New password must be at least 8 characters');
  admin.password_hash = await hashPassword(next);
  admin.password_changed_at = new Date();
  admin.must_change_password = false;
  await admin.save();
  await recordAudit({
    actor_id: admin_id,
    actor_role: Role.SUPER_ADMIN,
    action: 'admin.password_changed',
    target_type: 'admin',
    target_id: admin_id,
  });
}

let mailer = null;
async function sendResetEmail(to, link) {
  mailer ||= nodemailer.createTransport({
    host: settings.smtp_host,
    port: settings.smtp_port,
    secure: settings.smtp_port === 465,
    requireTLS: settings.smtp_port !== 465,
    auth: { user: settings.smtp_user, pass: settings.smtp_password },
    connectionTimeout: 10_000,
    socketTimeout: 10_000,
  });
  await mailer.sendMail({
    from: settings.smtp_from,
    to,
    subject: 'Dindigul Auto Karan — password reset',
    text: `Use this link to reset your password: ${link}\n\nExpires in 1 hour.`,
  });
}

export async function requestPasswordReset({ email, ip }) {
  enforceRateLimit(`admin-reset:${ip || 'unknown'}`, 5, 900);
  const admin = await Admin.findOne({ email: email.trim().toLowerCase() }).lean();
  const message = 'If the account exists, a reset link has been sent';
  if (!admin) return { message };

  const smtpConfigured = Boolean(settings.smtp_host && settings.smtp_user && settings.smtp_password);
  if (!smtpConfigured && settings.app_env === 'production') {
    throw new IntegrationNotConfiguredError('Email delivery is not configured');
  }

  const raw = secureRandomString(48);
  const record = await PasswordResetToken.create({
    admin_id: admin._id,
    token_hash: tokenHash(raw),
    expires_at: addSeconds(new Date(), settings.password_reset_ttl_seconds),
    requested_ip: ip,
  });
  const link = `https://admin.dindigulautokaran.in/reset-password?token=${raw}`;
  if (smtpConfigured) {
    try {
      await sendResetEmail(admin.email, link);
    } catch (error) {
      await PasswordResetToken.deleteOne({ _id: record._id });
      logger.error('Password reset email failed', { error: error.message });
      throw new IntegrationNotConfiguredError('Email delivery failed');
    }
    return { message };
  }
  logger.warn('Password reset link (development only)', { link });
  return { message, dev_token: raw };
}

export async function resetPassword({ token, new_password }) {
  const now = new Date();
  // Single-use: the token is consumed atomically before anything else happens.
  const record = await PasswordResetToken.findOneAndUpdate(
    { token_hash: tokenHash(token), used_at: null, expires_at: { $gt: now } },
    { $set: { used_at: now } },
    { returnDocument: 'after' },
  );
  if (!record) throw new OtpError('Reset token is invalid or expired');
  const admin = await Admin.findById(record.admin_id);
  if (!admin) throw new OtpError('Reset token is invalid');
  admin.password_hash = await hashPassword(new_password);
  admin.password_changed_at = now;
  admin.failed_login_count = 0;
  admin.locked_until = null;
  await admin.save();
  await AdminSession.updateMany({ admin_id: admin._id }, { $set: { revoked_at: now } });
  await TokenFamily.updateMany(
    { actor_id: admin._id, actor_role: Role.SUPER_ADMIN },
    { $set: { revoked_at: now } },
  );
}

export async function seedAdmin() {
  const email = settings.seed_admin_email.trim().toLowerCase();
  if (await Admin.exists({ email })) return;
  let password = settings.seed_admin_password;
  if (!password) {
    if (settings.app_env === 'production') {
      throw new IntegrationNotConfiguredError(
        'DAK_SEED_ADMIN_PASSWORD must be set to bootstrap the first admin',
      );
    }
    password = 'ChangeMe@12345';
    logger.warn('Using development bootstrap admin password');
  }
  const created = await createIfMissing(Admin, { email }, {
    email,
    full_name: 'Dindigul Auto Karan Administrator',
    password_hash: await hashPassword(password),
    role: Role.SUPER_ADMIN,
    status: 'active',
    must_change_password: true,
  });
  if (created) logger.info('Bootstrap admin created', { email });
}

export async function sendSms(phone, code, message = null) {
  if (settings.otp_provider_url) {
    try {
      const response = await fetch(settings.otp_provider_url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.otp_provider_token ? { Authorization: `Bearer ${settings.otp_provider_token}` } : {}),
        },
        body: JSON.stringify({
          phone,
          message: message ?? `Your Dindigul Auto Karan verification code is ${code}. Do not share it.`,
          sender_id: settings.otp_sender_id,
          ...(message ? {} : { code }),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error(`SMS provider responded ${response.status}`);
      return;
    } catch {
      throw new IntegrationNotConfiguredError('SMS provider rejected the OTP request');
    }
  }
  if (settings.dev_otp_preview && settings.app_env !== 'production') {
    logger.info('SMS preview (development only)', { phone, ...(message ? { message } : { code }) });
    return;
  }
  throw new IntegrationNotConfiguredError(
    'SMS delivery is not configured. Set DAK_OTP_PROVIDER_URL or enable DAK_DEV_OTP_PREVIEW in development.',
  );
}

export async function requestOtp({ phone, role, ip }) {
  enforceRateLimit(`otp-request:${phone}`, 5, 300);
  enforceRateLimit(`otp-ip:${ip || 'unknown'}`, 30, 300);
  const previous = await OtpSession.findOne({ phone, role }).sort({ created_at: -1 }).lean();
  const now = new Date();
  if (previous && previous.resend_available_at > now) {
    const remaining = Math.trunc((previous.resend_available_at - now) / 1000);
    return {
      request_id: previous._id,
      expires_in: settings.otp_ttl_seconds,
      dev_code: null,
      resend_available_in: Math.max(1, remaining),
    };
  }
  const code = generateOtp();
  await sendSms(phone, code);
  const session = await OtpSession.create({
    phone,
    role,
    code_hash: hashOtp(code, phone),
    expires_at: addSeconds(now, settings.otp_ttl_seconds),
    resend_available_at: addSeconds(now, settings.otp_resend_cooldown_seconds),
    request_ip: ip,
  });
  return {
    request_id: session._id,
    expires_in: settings.otp_ttl_seconds,
    dev_code: settings.dev_otp_preview && settings.app_env !== 'production' ? code : null,
    resend_available_in: settings.otp_resend_cooldown_seconds,
  };
}

async function findOrCreate(Model, phone, doc) {
  const existing = await Model.findOne({ phone });
  if (existing) return [existing, false];
  try {
    return [await Model.create(doc), true];
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return [await Model.findOne({ phone }), false]; // lost a race with a parallel sign-in
  }
}

export async function verifyOtp({ phone, role, code, name, email, ip, user_agent }) {
  enforceRateLimit(`otp-verify:${phone}`, 10, 300);
  const session = await OtpSession.findOne({ phone, role, consumed_at: null }).sort({ created_at: -1 });
  if (!session) throw new OtpError('Request a verification code first');
  if (session.expires_at < new Date()) throw new OtpExpiredError('Verification code has expired');

  // Count the attempt first, atomically and capped, so parallel guesses cannot exceed the limit.
  const counted = await OtpSession.findOneAndUpdate(
    { _id: session._id, consumed_at: null, attempts: { $lt: settings.otp_max_attempts } },
    { $inc: { attempts: 1 } },
    { returnDocument: 'after' },
  );
  if (!counted) throw new OtpError('Too many incorrect attempts. Request a new code.');
  if (!verifyOtpHash(code, phone, session.code_hash)) throw new OtpError('Incorrect verification code');

  const consumed = await OtpSession.findOneAndUpdate(
    { _id: session._id, consumed_at: null },
    { $set: { consumed_at: new Date() } },
  );
  if (!consumed) throw new OtpError('Request a verification code first');

  let actor;
  let is_new_user;
  if (role === Role.DRIVER) {
    [actor, is_new_user] = await findOrCreate(Driver, phone, {
      phone,
      full_name: (name || 'New Driver').trim(),
      email: email || null,
      address: 'Pending registration',
      emergency_contact_name: 'Pending',
      emergency_contact_phone: phone,
      license_number: 'PENDING',
      license_expiry: addDays(new Date(), 3650),
      verification_status: 'pending',
      account_status: 'active',
      registration_completed: false,
    });
  } else {
    [actor, is_new_user] = await findOrCreate(Customer, phone, {
      phone,
      name: (name || 'New Customer').trim(),
      email: email || null,
      registration_completed: Boolean(name),
    });
    if (!is_new_user && name && !actor.registration_completed) {
      actor.name = name.trim();
      actor.registration_completed = true;
      await actor.save();
    }
  }
  return issueBundle({ actor_id: actor._id, role, is_new_user, ip, user_agent });
}

export function loginActivityOut(record) {
  return {
    id: record._id,
    event: record.event,
    success: record.success,
    reason: record.reason ?? null,
    ip_address: record.ip_address ?? null,
    created_at: record.created_at,
  };
}

export { dateOnly };
