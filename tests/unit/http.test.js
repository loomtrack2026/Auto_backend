import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { resetRateLimits } from '../../src/core/rateLimit.js';

// These need no database: they exercise routing, auth gating, validation and the error envelope.
const app = createApp();
beforeEach(() => resetRateLimits());

describe('HTTP shell (no database)', () => {
  it('serves /healthz with a request id', async () => {
    const res = await request(app).get('/healthz');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('returns the 404 envelope', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('rejects unauthenticated and malformed tokens with 401', async () => {
    const a = await request(app).get('/api/v1/admin/dashboard');
    expect(a.status).toBe(401);
    const b = await request(app).get('/api/v1/admin/dashboard').set('Authorization', 'Bearer nope');
    expect(b.status).toBe(401);
    expect(b.body.error.code).toBe('UNAUTHORIZED');
  });

  it('uses the stable validation envelope', async () => {
    const res = await request(app).post('/api/v1/auth/otp/request').send({ phone: '12345', role: 'customer' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toBe('Request validation failed');
    expect(Object.keys(res.body.error.details)).toContain('phone');
    expect(res.body.error.request_id).toBe(res.headers['x-request-id']);
  });

  it('maps malformed JSON to 422', async () => {
    const res = await request(app)
      .post('/api/v1/auth/otp/request')
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(422);
  });

  it('rate limits globally with a proper 429 envelope', async () => {
    let last;
    for (let i = 0; i < 301; i += 1) last = await request(app).get('/api/v1/nothing').set('X-Forwarded-For', '203.0.113.9');
    expect(last.status).toBe(429);
    expect(last.body.error.code).toBe('RATE_LIMITED');
  });

  it('rejects a bad webhook signature', async () => {
    const res = await request(app).post('/api/v1/webhooks/razorpay').set('Content-Type', 'application/json').send('{}');
    expect(res.status).toBe(400);
  });
});
