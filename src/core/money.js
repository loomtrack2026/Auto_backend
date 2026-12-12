import Decimal from 'decimal.js';
import mongoose from 'mongoose';

Decimal.set({ precision: 40 });

export { Decimal };
export const ROUND_HALF_UP = Decimal.ROUND_HALF_UP;

/** Convert Decimal128 | string | number | Decimal | null into a Decimal (null -> 0). */
export function D(value) {
  if (value === null || value === undefined) return new Decimal(0);
  if (value instanceof Decimal) return value;
  return new Decimal(value.toString());
}

/** Round to paise with banker-safe HALF_UP (matches Python Decimal.quantize(0.01, ROUND_HALF_UP)). */
export const round2 = (value) => D(value).toDecimalPlaces(2, ROUND_HALF_UP);

/** "100.00" style money string used throughout the API. */
export const fmt = (value) => D(value).toFixed(2);

/** Decimal value ready to store in a Decimal128 field. */
export const toD128 = (value, places = 2) =>
  mongoose.Types.Decimal128.fromString(D(value).toFixed(places));

/** Paise (integer minor units) for gateway calls. */
export const toPaise = (value) => D(value).mul(100).toDecimalPlaces(0, ROUND_HALF_UP).toNumber();
