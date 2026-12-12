import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OtpSession } from '../../src/models/index.js';
import { settings } from '../../src/config.js';
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  API,
  adminLogin,
  api,
  bearer,
  otpLogin,
  resetState,
  startTestDb,
  stopTestDb,
} from './helpers.js';

let available = false;
beforeAll(async () => {
  available = await startTestDb();
});
afterAll(stopTestDb);
beforeEach(async (ctx) => {
  if (!available) return ctx.skip();
  await resetState();
});

describe('system', () => {
  it('readyz reports the database', async () => {
    const res = await api().get('/readyz');
    expect(res.body).toEqual({ status: 'ready', database: 'ok' });
  });
  it('unknown admin driver id is a 404 envelope', async () => {
    const c = api();
    const { access_token } = await adminLogin(c);
    const res = await c.get(`${API}/admin/drivers/00000000-0000-0000-0000-000000000000`).set(bearer(access_token));
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});

describe('admin auth', () => {
  it('logs in and records activity', async () => {
    const c = api();
    const bundle = await adminLogin(c);
    expect(bundle.token_type).toBe('bearer');
    expect(bundle.expires_in).toBe(900);
    expect(bundle.profile.role).toBe('super_admin');
    const me = await c.get(`${API}/admin/auth/me`).set(bearer(bundle.access_token));
    expect(me.body.email).toBe(ADMIN_EMAIL);
    const act = await c.get(`${API}/admin/auth/activity`).set(bearer(bundle.access_token));
    expect(act.body.total).toBeGreaterThanOrEqual(1);
    expect(act.body.items[0]).toMatchObject({ event: 'login', success: true });
  });

  it('locks after the configured number of failures', async () => {
    const c = api();
    for (let i = 0; i < settings.admin_failed_login_limit; i += 1) {
      const r = await c.post(`${API}/admin/auth/login`).send({ email: ADMIN_EMAIL, password: 'Wrong@12345' });
      expect(r.status).toBe(401);
    }
    const locked = await c.post(`${API}/admin/auth/login`).send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    expect(locked.status).toBe(401);
    expect(locked.body.error.message.toLowerCase()).toContain('locked');
  });

  it('rotates refresh tokens and rejects reuse', async () => {
    const c = api();
    const bundle = await adminLogin(c);
    const rotated = await c.post(`${API}/admin/auth/refresh`).send({ refresh_token: bundle.refresh_token });
    expect(rotated.status).toBe(200);
    expect(rotated.body.refresh_token).not.toBe(bundle.refresh_token);
    const reuse = await c.post(`${API}/admin/auth/refresh`).send({ refresh_token: bundle.refresh_token });
    expect(reuse.status).toBe(401);
  });

  it('logout revokes the session', async () => {
    const c = api();
    const bundle = await adminLogin(c);
    expect((await c.post(`${API}/admin/auth/logout`).send({ refresh_token: bundle.refresh_token })).status).toBe(200);
    expect((await c.get(`${API}/admin/auth/me`).set(bearer(bundle.access_token))).status).toBe(401);
    expect((await c.post(`${API}/admin/auth/refresh`).send({ refresh_token: bundle.refresh_token })).status).toBe(401);
  });

  it('changes the password', async () => {
    const c = api();
    const { access_token } = await adminLogin(c);
    const h = bearer(access_token);
    const wrong = await c
      .patch(`${API}/admin/auth/change-password`)
      .set(h)
      .send({ current_password: 'Wrong@12345', new_password: 'NewAdmin@12345' });
    expect(wrong.status).toBe(422);
    const ok = await c
      .patch(`${API}/admin/auth/change-password`)
      .set(h)
      .send({ current_password: ADMIN_PASSWORD, new_password: 'NewAdmin@12345' });
    expect(ok.status).toBe(200);
    expect((await c.post(`${API}/admin/auth/login`).send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).status).toBe(401);
    expect((await adminLogin(c, 'NewAdmin@12345')).access_token).toBeTruthy();
  });

  it('password reset token is single use', async () => {
    const c = api();
    const requested = await c.post(`${API}/admin/auth/request-password-reset`).send({ email: ADMIN_EMAIL });
    expect(requested.status).toBe(202);
    const token = requested.body.dev_token;
    expect(token).toBeTruthy();
    const unknown = await c.post(`${API}/admin/auth/request-password-reset`).send({ email: 'nobody@example.com' });
    expect(unknown.body.dev_token).toBeUndefined();
    const reset = await c.post(`${API}/admin/auth/reset-password`).send({ token, new_password: 'ResetAdmin@123' });
    expect(reset.status).toBe(200);
    const replay = await c.post(`${API}/admin/auth/reset-password`).send({ token, new_password: 'Another@12345' });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe('OTP_INVALID');
  });

  it('blocks customers and drivers from admin endpoints', async () => {
    const c = api();
    const customer = await otpLogin(c, '9876500001', 'customer', { name: 'RBAC Customer' });
    const driver = await otpLogin(c, '9876500002', 'driver', { name: 'RBAC Driver' });
    for (const t of [customer.access_token, driver.access_token]) {
      const res = await c.get(`${API}/admin/dashboard`).set(bearer(t));
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });
});

describe('user auth', () => {
  it('customer OTP flow and profile completion', async () => {
    const c = api();
    const bundle = await otpLogin(c, '9876510001', 'customer');
    expect(bundle.is_new_user).toBe(true);
    expect(bundle.profile.registration_completed).toBe(false);
    const h = bearer(bundle.access_token);
    const done = await c.post(`${API}/customers/profile`).set(h).send({ name: 'Completed Customer', email: 'c@example.com' });
    expect(done.status).toBe(200);
    expect((await c.get(`${API}/customers/me`).set(h)).body.email).toBe('c@example.com');
  });

  it('driver OTP creates a placeholder driver', async () => {
    const c = api();
    const bundle = await otpLogin(c, '9876510003', 'driver', { name: 'Placeholder Driver' });
    expect(bundle.profile).toMatchObject({ role: 'driver', verification_status: 'pending', registration_completed: false });
    const me = await c.get(`${API}/drivers/me`).set(bearer(bundle.access_token));
    expect(me.status).toBe(200);
    expect(me.body.license_number).toBe('PENDING');
  });

  it('rejects wrong and expired codes', async () => {
    const c = api();
    const req = await c.post(`${API}/auth/otp/request`).send({ phone: '9876510004', role: 'customer' });
    const bad = await c.post(`${API}/auth/otp/verify`).send({ phone: '9876510004', role: 'customer', code: '000000' });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('OTP_INVALID');
    await OtpSession.updateMany({ phone: '9876510004' }, { $set: { expires_at: new Date(Date.now() - 1000) } });
    const expired = await c
      .post(`${API}/auth/otp/verify`)
      .send({ phone: '9876510004', role: 'customer', code: req.body.dev_code });
    expect(expired.body.error.code).toBe('OTP_EXPIRED');
  });

  it('resend cooldown does not leak the code', async () => {
    const c = api();
    const first = await c.post(`${API}/auth/otp/request`).send({ phone: '9876510005', role: 'customer' });
    const second = await c.post(`${API}/auth/otp/request`).send({ phone: '9876510005', role: 'customer' });
    expect(second.body.dev_code ?? null).toBeNull();
    expect(second.body.resend_available_in).toBeGreaterThan(0);
    const ok = await c
      .post(`${API}/auth/otp/verify`)
      .send({ phone: '9876510005', role: 'customer', code: first.body.dev_code, name: 'Cooldown Customer' });
    expect(ok.status).toBe(200);
  });

  it('language and FCM token registration', async () => {
    const c = api();
    const bundle = await otpLogin(c, '9876510006', 'customer', { name: 'Language Customer' });
    const h = bearer(bundle.access_token);
    expect((await c.patch(`${API}/auth/language`).set(h).send({ language: 'ta' })).status).toBe(200);
    expect((await c.get(`${API}/customers/me`).set(h)).body.language).toBe('ta');
    for (let i = 0; i < 2; i += 1) {
      const r = await c.post(`${API}/auth/fcm-token`).set(h).send({ token: 'fcm-token-customer-123', platform: 'android' });
      expect(r.status).toBe(200);
    }
  });

  it('refresh rotates and logout revokes', async () => {
    const c = api();
    const bundle = await otpLogin(c, '9876510008', 'customer', { name: 'Refresh Customer' });
    const rotated = await c.post(`${API}/auth/refresh`).send({ refresh_token: bundle.refresh_token });
    expect(rotated.status).toBe(200);
    expect((await c.post(`${API}/auth/refresh`).send({ refresh_token: bundle.refresh_token })).status).toBe(401);
    expect((await c.post(`${API}/auth/logout`).send({ refresh_token: rotated.body.refresh_token })).status).toBe(200);
    expect((await c.get(`${API}/auth/me`).set(bearer(rotated.body.access_token))).status).toBe(401);
  });
});
