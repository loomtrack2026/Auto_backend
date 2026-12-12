import { pageMeta } from '../core/util.js';

export const message = (text) => ({ message: text });

export const paged = (items, total, { page, page_size }) => ({ items, total, ...pageMeta(total, page, page_size) });

export const paymentOut = (payment) => ({
  id: payment._id,
  ride_id: payment.ride_id,
  method: payment.method,
  status: payment.status,
  amount: fmtMoney(payment.amount),
  gateway_order_id: payment.gateway_order_id ?? null,
  gateway_payment_id: payment.gateway_payment_id ?? null,
  receipt_number: payment.receipt_number ?? null,
  refunded_amount: fmtMoney(payment.refunded_amount),
  initiated_at: payment.initiated_at,
  verified_at: payment.verified_at ?? null,
});

import { fmt } from '../core/money.js';
function fmtMoney(value) {
  return fmt(value);
}
