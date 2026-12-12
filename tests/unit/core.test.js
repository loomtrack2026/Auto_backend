import { describe, expect, it } from 'vitest';
import { safeCell, toCsv, toXlsx } from '../../src/services/export.js';
import { D, fmt, round2, toPaise } from '../../src/core/money.js';
import {
  createAccessToken,
  decodeToken,
  generateOtp,
  hashOtp,
  hashPassword,
  verifyOtpHash,
  verifyPassword,
} from '../../src/core/security.js';
import { istStartOfDay, parseDateOnly } from '../../src/core/time.js';
import { normalizePhone, phone, createRideIn, uuidParam } from '../../src/schemas/index.js';
import { zodDetails } from '../../src/middleware/validate.js';
import { commissionFor } from '../../src/services/fare.js';
import { unzipSync } from 'fflate';

describe('money', () => {
  it('rounds half up to paise', () => {
    expect(fmt(round2('10.005'))).toBe('10.01');
    expect(fmt(null)).toBe('0.00');
    expect(toPaise('99.99')).toBe(9999);
    expect(D('0.1').plus('0.2').toString()).toBe('0.3');
  });
  it('computes commission', () => {
    expect(fmt(commissionFor(D('200.00'), D('10')))).toBe('20.00');
  });
});

describe('security', () => {
  it('hashes and verifies passwords, including unicode', async () => {
    const h = await hashPassword('பாஸ்வேர்டு@123');
    expect(await verifyPassword('பாஸ்வேர்டு@123', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });
  it('issues and decodes access tokens', () => {
    const t = createAccessToken('abc', 'driver', { session_id: 's1' });
    const p = decodeToken(t, 'access');
    expect(p.sub).toBe('abc');
    expect(p.sid).toBe('s1');
    expect(() => decodeToken(t, 'refresh')).toThrow();
  });
  it('verifies OTP hashes bound to the phone', () => {
    const code = generateOtp(6);
    expect(code).toMatch(/^\d{6}$/);
    const enc = hashOtp(code, '9876543210');
    expect(verifyOtpHash(code, '9876543210', enc)).toBe(true);
    expect(verifyOtpHash(code, '9876543211', enc)).toBe(false);
  });
});

describe('time', () => {
  it('parses date-only strictly', () => {
    expect(parseDateOnly('2030-02-30')).toBeNull();
    expect(parseDateOnly('2030-02-28').toISOString()).toBe('2030-02-28T00:00:00.000Z');
  });
  it('IST day start is 18:30Z of the previous day', () => {
    const s = istStartOfDay(new Date('2026-12-11T10:00:00Z'));
    expect(s.toISOString()).toBe('2026-12-10T18:30:00.000Z');
  });
});

describe('schemas', () => {
  it('normalises phones', () => {
    expect(phone.parse('+919876543210')).toBe('9876543210');
    expect(normalizePhone('919876543210')).toBe('9876543210');
    expect(phone.safeParse('5876543210').success).toBe(false);
  });
  it('validates uuids and ride input', () => {
    expect(uuidParam.safeParse('nope').success).toBe(false);
    const r = createRideIn.safeParse({
      pickup: { lat: 95, lng: 77, address: 'ab' },
      drop: { lat: 10, lng: 77, address: 'Station Road' },
      idempotency_key: 'short',
    });
    expect(r.success).toBe(false);
    const d = zodDetails(r.error);
    expect(Object.keys(d)).toEqual(expect.arrayContaining(['pickup.lat', 'pickup.address', 'idempotency_key']));
  });
  it('caps location batches at 200', async () => {
    const { locationBatchIn } = await import('../../src/schemas/index.js');
    const pt = { lat: 10, lng: 77 };
    expect(locationBatchIn.safeParse({ points: Array(200).fill(pt) }).success).toBe(true);
    expect(locationBatchIn.safeParse({ points: Array(201).fill(pt) }).success).toBe(false);
    expect(locationBatchIn.safeParse({ points: [] }).success).toBe(false);
  });
});

describe('export', () => {
  it('neutralises formulas and quotes CSV', () => {
    expect(safeCell('=1+1')).toBe("'=1+1");
    expect(safeCell('ok')).toBe('ok');
    const csv = toCsv(['a', 'b'], [['x,"y"', '@cmd']]);
    expect(csv).toContain('"x,""y"""');
    expect(csv).toContain("'@cmd");
  });
  it('produces a valid xlsx zip', () => {
    const files = Object.keys(unzipSync(new Uint8Array(toXlsx(['a'], [['v', 1]]))));
    expect(files).toContain('xl/worksheets/sheet1.xml');
  });
});
