import crypto from 'node:crypto';
import { settings } from '../config.js';
import {
  BadRequestError,
  ConflictError,
  IntegrationNotConfiguredError,
  NotFoundError,
  PaymentVerificationError,
} from '../core/errors.js';
import { D, Decimal, toD128, toPaise } from '../core/money.js';
import { Payment, PaymentRefund, Ride, Role } from '../models/index.js';
import { manager } from '../ws/manager.js';
import { recordAudit } from './audit.js';
import * as notificationService from './notification.js';

const RAZORPAY_BASE = 'https://api.razorpay.com/v1';
const PAYABLE_RIDE_STATUSES = ['accepted', 'driver_arriving', 'driver_arrived', 'started', 'completed'];

function credentials() {
  if (!settings.razorpay_available) {
    throw new IntegrationNotConfiguredError(
      'Razorpay is not configured. Set DAK_RAZORPAY_KEY_ID and DAK_RAZORPAY_KEY_SECRET.',
    );
  }
  return [settings.razorpay_key_id, settings.razorpay_key_secret];
}

async function razorpay(method, path, { body, headers = {} } = {}) {
  const [keyId, keySecret] = credentials();
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  return fetch(`${RAZORPAY_BASE}${path}`, {
    method,
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
}

const hmacHex = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('hex');

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Returns [payment, gatewayInfo]. */
export async function createOrder({ ride_id, customer_id, method }) {
  const [keyId] = credentials();
  const payment = await Payment.findOne({ ride_id });
  if (!payment) throw new NotFoundError('Payment record not found');
  if (payment.customer_id !== customer_id) throw new ConflictError('This payment belongs to another customer');
  if (['paid', 'refunded'].includes(payment.status)) throw new ConflictError('Ride is already paid');
  const ride = await Ride.findById(ride_id).lean();
  if (!ride || !PAYABLE_RIDE_STATUSES.includes(ride.status)) {
    throw new BadRequestError('Payment can only be initiated for an active or completed ride');
  }
  if (payment.gateway_order_id) return [payment, { key_id: keyId, order_id: payment.gateway_order_id }];

  const response = await razorpay('POST', '/orders', {
    body: {
      amount: toPaise(payment.amount),
      currency: payment.currency,
      receipt: `ride_${ride_id.replaceAll('-', '').slice(0, 16)}`,
      notes: { ride_id: String(ride_id), customer_id: String(customer_id), method },
    },
    headers: { 'Idempotency-Key': payment.idempotency_key },
  });
  if (response.status >= 400) throw new IntegrationNotConfiguredError('Razorpay rejected the order request');
  const order = await response.json();
  payment.gateway_order_id = order.id;
  payment.method = method;
  payment.initiated_at = new Date();
  await payment.save();
  return [payment, { key_id: keyId, order_id: order.id, amount: order.amount, currency: order.currency }];
}

/**
 * Checkout signature: HMAC-SHA256 of "order_id|payment_id" with the API **key secret**.
 * (The webhook secret signs webhook bodies only — see verifyWebhookSignature.)
 */
export function verifySignature(order_id, payment_id, signature) {
  const secret = settings.razorpay_key_secret;
  if (!secret) return false;
  return safeEqual(hmacHex(secret, `${order_id}|${payment_id}`), signature);
}

export async function verifyPayment({ ride_id, customer_id, payload }) {
  const payment = await Payment.findOne({ ride_id });
  if (!payment || payment.customer_id !== customer_id) throw new NotFoundError('Payment record not found');
  if (payment.status === 'paid') return payment;
  if (!payment.gateway_order_id || payment.gateway_order_id !== payload.razorpay_order_id) {
    throw new PaymentVerificationError('Order reference does not match');
  }
  if (!verifySignature(payload.razorpay_order_id, payload.razorpay_payment_id, payload.razorpay_signature)) {
    throw new PaymentVerificationError('Payment signature verification failed');
  }

  const response = await razorpay('GET', `/payments/${encodeURIComponent(payload.razorpay_payment_id)}`);
  if (response.status >= 400) throw new PaymentVerificationError('Could not confirm payment with the gateway');
  const gateway = await response.json();
  if (!['captured', 'authorized'].includes(gateway.status)) {
    throw new PaymentVerificationError(`Gateway payment status is ${gateway.status || 'unknown'}`);
  }
  if (new Decimal(gateway.amount ?? 0).div(100).lessThan(D(payment.amount).minus('0.01'))) {
    throw new PaymentVerificationError('Paid amount is lower than the ride fare');
  }

  const now = new Date();
  const receipt = `DAK-${now.toISOString().slice(0, 10).replaceAll('-', '')}-${payment._id.replaceAll('-', '').slice(0, 8).toUpperCase()}`;
  // Only one concurrent verification can flip pending -> paid.
  const updated = await Payment.findOneAndUpdate(
    { _id: payment._id, status: { $ne: 'paid' } },
    {
      $set: {
        status: 'paid',
        gateway_payment_id: payload.razorpay_payment_id,
        gateway_signature: payload.razorpay_signature,
        verified_at: now,
        receipt_number: receipt,
      },
    },
    { returnDocument: 'after' },
  );
  if (!updated) return Payment.findById(payment._id);

  const ride = await Ride.findOneAndUpdate(
    { _id: ride_id },
    { $set: { payment_status: 'paid', final_total: updated.amount } },
  );
  if (ride) {
    const record = await notificationService.createNotification({
      actor_id: customer_id,
      actor_role: Role.CUSTOMER,
      category: 'payment',
      title: 'Payment confirmed',
      body: `Receipt ${receipt}`,
      data: { ride_id: String(ride_id), payment_id: String(payment._id) },
      dedupe_key: `payment-confirmed:${payment._id}`,
      channels: [`ride:${ride_id}`],
    });
    manager.publish(`ride:${ride_id}`, {
      type: 'payment.updated',
      data: { ride_id: String(ride_id), status: 'paid' },
      at: now.toISOString(),
    });
    if (record) notificationService.dispatchPush(record._id);
  }
  await recordAudit({
    actor_id: customer_id,
    actor_role: Role.CUSTOMER,
    action: 'payment.verified',
    target_type: 'payment',
    target_id: payment._id,
  });
  return updated;
}

export function verifyWebhookSignature(rawBody, signature) {
  const secret = settings.razorpay_webhook_secret;
  if (!secret || !signature) return false;
  return safeEqual(hmacHex(secret, rawBody), signature);
}

export async function handleWebhook({ event, payload }) {
  const entity = payload?.payment?.entity || {};
  const gatewayPaymentId = entity.id;
  if (!gatewayPaymentId) return;
  const payment = await Payment.findOne({ gateway_payment_id: gatewayPaymentId });
  if (!payment) return;

  if (['payment.captured', 'payment.authorized'].includes(event) && payment.status !== 'paid') {
    await Payment.updateOne({ _id: payment._id }, { $set: { status: 'paid', verified_at: new Date() } });
    await Ride.updateOne({ _id: payment.ride_id }, { $set: { payment_status: 'paid' } });
  } else if (event === 'payment.failed' && payment.status === 'pending') {
    await Payment.updateOne(
      { _id: payment._id },
      { $set: { status: 'failed', failure_reason: String(entity.error_description ?? 'Payment failed') } },
    );
  } else if (event === 'refund.processed') {
    const amount = new Decimal(payload?.refund?.entity?.amount ?? 0).div(100);
    await Payment.updateOne(
      { _id: payment._id },
      { $set: { status: 'refunded', refunded_amount: toD128(D(payment.refunded_amount).plus(amount)) } },
    );
    await Ride.updateOne({ _id: payment.ride_id }, { $set: { payment_status: 'refunded' } });
  }
}

export async function refundPayment({ payment_id, amount, reason }) {
  credentials();
  const payment = await Payment.findById(payment_id);
  if (!payment || payment.status !== 'paid') throw new BadRequestError('Only paid payments can be refunded');
  const value = D(amount);
  const maxRefundable = D(payment.amount).minus(D(payment.refunded_amount));
  if (value.lte(0) || value.gt(maxRefundable)) throw new BadRequestError('Invalid refund amount');

  const response = await razorpay('POST', `/payments/${encodeURIComponent(payment.gateway_payment_id)}/refunds`, {
    body: { amount: toPaise(value), notes: { reason } },
  });
  if (response.status >= 400) throw new IntegrationNotConfiguredError('Razorpay rejected the refund request');
  const result = await response.json();
  const processed = result.status === 'processed';
  await PaymentRefund.create({
    payment_id: payment._id,
    amount: toD128(value),
    reason,
    gateway_refund_id: result.id ?? null,
    status: processed ? 'processed' : 'pending',
    processed_at: processed ? new Date() : null,
  });
  const refunded = D(payment.refunded_amount).plus(value);
  payment.refunded_amount = toD128(refunded);
  payment.status = refunded.gte(D(payment.amount)) ? 'refunded' : 'paid';
  await payment.save();
  return result;
}
