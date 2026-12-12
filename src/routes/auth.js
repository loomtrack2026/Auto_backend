import { Router } from 'express';

import { paginate } from '../core/util.js';
import { FcmToken, LoginActivity, Role } from '../models/index.js';
import { uuid } from '../core/util.js';
import { authenticate, requireSuperAdmin } from '../middleware/auth.js';
import { clientIp } from '../middleware/context.js';
import { validate } from '../middleware/validate.js';
import * as authService from '../services/auth.js';
import * as customerService from '../services/customer.js';
import * as driverService from '../services/driver.js';
import * as S from '../schemas/index.js';
import { message, paged } from './helpers.js';

const ua = (req) => req.headers['user-agent'] ?? null;

// ---- /admin/auth ------------------------------------------------------------
export const adminAuth = Router();

adminAuth.post('/admin/auth/login', validate({ body: S.adminLoginIn }), async (req, res) => {
  const { email, password } = req.valid.body;
  res.json(await authService.adminLogin({ email, password, ip: clientIp(req), user_agent: ua(req) }));
});

adminAuth.post('/admin/auth/refresh', validate({ body: S.refreshIn }), async (req, res) => {
  res.json(await authService.rotateBundle(req.valid.body.refresh_token, { ip: clientIp(req), user_agent: ua(req) }));
});

adminAuth.post('/admin/auth/logout', validate({ body: S.refreshIn }), async (req, res) => {
  await authService.revokeSession(req.valid.body.refresh_token);
  res.json(message('Logged out'));
});

adminAuth.get('/admin/auth/me', requireSuperAdmin, (req, res) => {
  const admin = req.actor.admin;
  res.json({
    id: admin._id,
    email: admin.email,
    full_name: admin.full_name,
    role: admin.role,
    last_login_at: admin.last_login_at ?? null,
    must_change_password: admin.must_change_password,
  });
});

adminAuth.patch(
  '/admin/auth/change-password',
  requireSuperAdmin,
  validate({ body: S.changePasswordIn }),
  async (req, res) => {
    await authService.changeAdminPassword({
      admin_id: req.actor.id,
      current: req.valid.body.current_password,
      next: req.valid.body.new_password,
    });
    res.json(message('Password changed'));
  },
);

adminAuth.post('/admin/auth/request-password-reset', validate({ body: S.forgotPasswordIn }), async (req, res) => {
  res.status(202).json(await authService.requestPasswordReset({ email: req.valid.body.email, ip: clientIp(req) }));
});

adminAuth.post('/admin/auth/reset-password', validate({ body: S.resetPasswordIn }), async (req, res) => {
  await authService.resetPassword({ token: req.valid.body.token, new_password: req.valid.body.new_password });
  res.json(message('Password reset successfully'));
});

adminAuth.get('/admin/auth/activity', requireSuperAdmin, validate({ query: S.pageQuery }), async (req, res) => {
  const q = req.valid.query;
  const { rows, total } = await paginate(LoginActivity, { actor_role: Role.SUPER_ADMIN }, { created_at: -1 }, q);
  res.json(paged(rows.map(authService.loginActivityOut), total, q));
});

// ---- /auth (drivers and customers) --------------------------------------------
export const userAuth = Router();

userAuth.post('/auth/otp/request', validate({ body: S.otpRequestIn }), async (req, res) => {
  const { phone, role } = req.valid.body;
  res.json(await authService.requestOtp({ phone, role, ip: clientIp(req) }));
});

userAuth.post('/auth/otp/verify', validate({ body: S.otpVerifyIn }), async (req, res) => {
  const { phone, role, code, name, email } = req.valid.body;
  res.json(
    await authService.verifyOtp({
      phone,
      role,
      code,
      name: name ?? null,
      email: email ?? null,
      ip: clientIp(req),
      user_agent: ua(req),
    }),
  );
});

userAuth.post('/auth/refresh', validate({ body: S.refreshIn }), async (req, res) => {
  res.json(await authService.rotateBundle(req.valid.body.refresh_token, { ip: clientIp(req), user_agent: ua(req) }));
});

userAuth.post('/auth/logout', validate({ body: S.refreshIn }), async (req, res) => {
  await authService.revokeSession(req.valid.body.refresh_token);
  res.json(message('Logged out'));
});

userAuth.get('/auth/me', authenticate, async (req, res) => {
  const { actor } = req;
  if (actor.role === Role.DRIVER) return res.json(await driverService.getDriverOut(actor.id));
  if (actor.role === Role.CUSTOMER) return res.json(await customerService.getCustomerOut(actor.id));
  return res.json({ id: actor.id, role: actor.role, name: actor.display_name });
});

userAuth.post('/auth/fcm-token', authenticate, validate({ body: S.fcmTokenIn }), async (req, res) => {
  const { token, platform } = req.valid.body;
  const update = {
    $set: { actor_id: req.actor.id, actor_role: req.actor.role, platform, active: true },
    $setOnInsert: { _id: uuid() },
  };
  try {
    await FcmToken.updateOne({ token }, update, { upsert: true });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    await FcmToken.updateOne({ token }, update, { upsert: true }); // lost an upsert race; the row exists now
  }
  res.json(message('Notification token registered'));
});

userAuth.patch('/auth/language', authenticate, validate({ body: S.languageIn }), async (req, res) => {
  const row = req.actor.role === Role.DRIVER ? req.actor.driver : req.actor.role === Role.CUSTOMER ? req.actor.customer : null;
  if (row) {
    row.language = req.valid.body.language;
    await row.save();
  }
  res.json(message('Language updated'));
});

