import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { resetRateLimits } from '../../src/core/rateLimit.js';
import { connectDb, disconnectDb, initDb } from '../../src/db/connection.js';
import { seedReferenceData } from '../../src/db/seed.js';
import * as authService from '../../src/services/auth.js';

export const API = '/api/v1';
export const ADMIN_EMAIL = 'admin@example.com';
export const ADMIN_PASSWORD = 'TestAdmin@123';

let memory = null;
export let app = null;
let counter = 0;

/** Use DAK_TEST_MONGODB_URI if given, else an in-memory mongod. Returns false when neither is available. */
export async function startTestDb() {
  try {
    let uri = process.env.DAK_TEST_MONGODB_URI;
    if (!uri) {
      const { MongoMemoryServer } = await import('mongodb-memory-server');
      memory = await MongoMemoryServer.create();
      uri = memory.getUri('dak_test');
    }
    await connectDb(uri);
    await initDb();
    app = createApp();
    return true;
  } catch (error) {
    console.warn(`[integration] MongoDB unavailable, skipping: ${error.message}`);
    return false;
  }
}

export async function stopTestDb() {
  await disconnectDb();
  if (memory) await memory.stop();
}

export async function resetState() {
  resetRateLimits();
  await mongoose.connection.db.dropDatabase();
  await initDb();
  await seedReferenceData();
  await authService.seedAdmin();
}

export const api = () => {
  counter += 1;
  const ip = `198.51.100.${(counter % 250) + 1}`;
  const wrap = (method) => (url) => request(app)[method](url).set('X-Forwarded-For', ip);
  return { get: wrap('get'), post: wrap('post'), patch: wrap('patch'), put: wrap('put'), delete: wrap('delete') };
};

export const bearer = (token) => ({ Authorization: `Bearer ${token}` });

export async function adminLogin(client, password = ADMIN_PASSWORD) {
  const res = await client.post(`${API}/admin/auth/login`).send({ email: ADMIN_EMAIL, password });
  if (res.status !== 200) throw new Error(`admin login failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

export async function otpLogin(client, phone, role, { name, email } = {}) {
  const req = await client.post(`${API}/auth/otp/request`).send({ phone, role });
  if (req.status !== 200) throw new Error(`otp request failed: ${JSON.stringify(req.body)}`);
  const body = { phone, role, code: req.body.dev_code };
  if (name) body.name = name;
  if (email) body.email = email;
  const verify = await client.post(`${API}/auth/otp/verify`).send(body);
  if (verify.status !== 200) throw new Error(`otp verify failed: ${JSON.stringify(verify.body)}`);
  return verify.body;
}
