import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { settings } from '../config.js';
import { UnauthorizedError } from './errors.js';

const ISSUER = 'dindigul-auto-karan';
const BCRYPT_ROUNDS = 12;

export const utcnow = () => new Date();

const sha256Hex = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

// bcrypt only consumes the first 72 bytes of the password. bcryptjs applies the
// same truncation to the UTF-8 bytes, matching Python's bcrypt (existing hashes stay valid).
export async function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password, passwordHash) {
  try {
    return await bcrypt.compare(password, passwordHash);
  } catch {
    return false;
  }
}

export function tokenHash(token) {
  return sha256Hex(`${settings.secret_key}:${token}`);
}

export function generateOtp(length) {
  const size = length || settings.otp_length;
  let code = '';
  for (let i = 0; i < size; i += 1) code += crypto.randomInt(0, 10).toString();
  return code;
}

export function hashOtp(code, phone) {
  return sha256Hex(`${settings.secret_key}|${phone}|${code}`);
}

export function verifyOtpHash(code, phone, encoded) {
  const a = Buffer.from(hashOtp(code, phone));
  const b = Buffer.from(String(encoded));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function secureRandomString(length = 32) {
  return crypto.randomBytes(length).toString('base64url');
}

export const newIdempotencyKey = () => secureRandomString(24);

const nowSeconds = () => Math.floor(Date.now() / 1000);

export function createAccessToken(subject, role, { session_id } = {}) {
  const iat = nowSeconds();
  const payload = {
    sub: subject,
    role,
    iat,
    exp: iat + settings.access_token_ttl_seconds,
    typ: 'access',
    iss: ISSUER,
    // Distinguish tokens issued within the same second (e.g. rotation).
    jti: secureRandomString(12),
  };
  if (session_id) payload.sid = session_id;
  return jwt.sign(payload, settings.secret_key, { algorithm: 'HS256' });
}

/** Returns [encodedJwt, rawSecret, expiresAt]. */
export function createRefreshToken(subject, role, familyId) {
  const raw = secureRandomString(48);
  const iat = nowSeconds();
  const exp = iat + settings.refresh_token_ttl_seconds;
  const payload = {
    sub: subject,
    role,
    sid: familyId,
    jti: sha256Hex(raw).slice(0, 24),
    iat,
    exp,
    typ: 'refresh',
    iss: ISSUER,
  };
  const encoded = jwt.sign(payload, settings.secret_key, { algorithm: 'HS256' });
  return [encoded, raw, new Date(exp * 1000)];
}

export function decodeToken(token, expectedType = 'access') {
  let payload;
  try {
    payload = jwt.verify(token, settings.secret_key, { algorithms: ['HS256'], issuer: ISSUER });
  } catch {
    throw new UnauthorizedError('Invalid or expired token');
  }
  for (const claim of ['exp', 'iat', 'sub', 'role', 'typ']) {
    if (payload[claim] === undefined || payload[claim] === null) {
      throw new UnauthorizedError('Invalid or expired token');
    }
  }
  if (payload.typ !== expectedType) throw new UnauthorizedError('Wrong token type');
  return payload;
}
