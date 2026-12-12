import express, { Router } from 'express';
import { BadRequestError } from '../core/errors.js';
import * as paymentService from '../services/payment.js';

export const router = Router();

// Raw body: the signature is computed over the exact bytes Razorpay sent.
router.post('/webhooks/razorpay', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const signature = req.headers['x-razorpay-signature'] ?? '';
  if (!paymentService.verifyWebhookSignature(raw, String(signature))) {
    throw new BadRequestError('Invalid webhook signature');
  }
  let payload;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new BadRequestError('Invalid webhook payload');
  }
  await paymentService.handleWebhook({ event: payload?.event ?? '', payload });
  res.json({ status: 'ok' });
});
