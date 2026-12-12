import { BadRequestError } from '../core/errors.js';
import { D, Decimal, round2, ROUND_HALF_UP } from '../core/money.js';
import { istHour } from '../core/time.js';
import { FareSetting, PromoCode } from '../models/index.js';

export async function getFareSetting() {
  const setting = await FareSetting.findOne({ config_key: 'default' });
  if (!setting) throw new BadRequestError('Fare configuration has not been initialised');
  return setting;
}

/** True when `now` (IST wall-clock) falls inside the configured night window; the window may wrap midnight. */
export function isNight(setting, now = new Date()) {
  const hour = istHour(now);
  const start = setting?.night_start_hour ?? 22;
  const end = setting?.night_end_hour ?? 6;
  if (start === end) return false;
  return start < end ? hour >= start && hour < end : hour >= start || hour < end;
}

export function commissionFor(total, ratePct) {
  return round2(D(total).mul(D(ratePct)).div(100));
}

/**
 * Compute every fare component on the backend.
 * Returns { breakdown, total, promo } — `promo` is the PromoCode document that
 * was validated (or null). Validation does NOT consume the promo; call
 * consumePromo() once the ride is actually created.
 */
export async function calculateFare(distance_m, duration_s, promo_code = null) {
  if (distance_m < 0 || duration_s < 0) {
    throw new BadRequestError('Distance and duration must be non-negative');
  }
  const setting = await getFareSetting();
  const distanceKm = new Decimal(distance_m).div(1000).toDecimalPlaces(1, ROUND_HALF_UP);

  const base = round2(setting.base_fare);
  const distanceFare = round2(D(setting.per_km_rate).mul(distanceKm));
  const night = isNight(setting) ? round2(setting.night_charge) : new Decimal(0);
  const waiting = round2(D(setting.waiting_charge_per_min).mul(Math.floor(duration_s / 60)));
  const convenience = round2(setting.convenience_fee);

  const subtotal = base.plus(distanceFare).plus(night).plus(waiting).plus(convenience);
  const { discount, promo } = await applyPromo(promo_code, subtotal);
  const minimum = round2(setting.minimum_fare);
  const total = Decimal.max(subtotal.minus(discount), minimum);

  const breakdown = {
    distance_km: distanceKm,
    duration_s: new Decimal(duration_s),
    base_fare: base,
    distance_fare: distanceFare,
    night_charge: night,
    waiting_charge: waiting,
    convenience_fee: convenience,
    discount,
    subtotal,
    total: round2(total),
    currency: setting.currency,
    commission_rate_pct: D(setting.platform_commission_pct),
    gst_pct: D(setting.gst_pct),
  };
  return { breakdown, total: round2(total), promo };
}

async function applyPromo(code, subtotal) {
  if (!code) return { discount: new Decimal(0), promo: null };
  const promo = await PromoCode.findOne({ code: code.toUpperCase(), is_active: true });
  if (!promo) throw new BadRequestError('Invalid or inactive promo code');
  if (promo.expires_at && promo.expires_at < new Date()) {
    throw new BadRequestError('Promo code has expired');
  }
  if (promo.usage_limit !== null && promo.usage_limit !== undefined && promo.used_count >= promo.usage_limit) {
    throw new BadRequestError('Promo code usage limit reached');
  }
  if (subtotal.lessThan(D(promo.min_ride_amount))) {
    throw new BadRequestError('Minimum ride amount not met for this promo');
  }
  let value = D(promo.discount_value);
  if (promo.discount_type === 'percent') value = subtotal.mul(value).div(100);
  value = round2(value);
  if (promo.max_discount && !D(promo.max_discount).isZero()) {
    value = Decimal.min(value, round2(promo.max_discount));
  }
  return { discount: value, promo };
}

/**
 * Atomically count one use of a promo. The limit check and the increment are a
 * single update, so concurrent bookings cannot overshoot `usage_limit`.
 */
export async function consumePromo(promo) {
  if (!promo) return;
  const updated = await PromoCode.findOneAndUpdate(
    {
      _id: promo._id,
      is_active: true,
      $or: [{ usage_limit: null }, { $expr: { $lt: ['$used_count', '$usage_limit'] } }],
    },
    { $inc: { used_count: 1 } },
    { returnDocument: 'after' },
  );
  if (!updated) throw new BadRequestError('Promo code usage limit reached');
}

export async function releasePromo(promo) {
  if (!promo) return;
  await PromoCode.updateOne({ _id: promo._id, used_count: { $gt: 0 } }, { $inc: { used_count: -1 } });
}
