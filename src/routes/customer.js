import { Router } from 'express';
import { runInBackground } from '../core/background.js';
import { fmt } from '../core/money.js';
import { ForbiddenError, NotFoundError } from '../core/errors.js';
import { paginate } from '../core/util.js';
import { Notification, Payment, Ride, Role } from '../models/index.js';
import { requireCustomer } from '../middleware/auth.js';
import { clientIp } from '../middleware/context.js';
import { validate } from '../middleware/validate.js';
import * as bookingService from '../services/booking.js';
import * as customerService from '../services/customer.js';
import * as driverService from '../services/driver.js';
import * as notificationService from '../services/notification.js';
import * as paymentService from '../services/payment.js';
import * as S from '../schemas/index.js';
import { message, paged, paymentOut } from './helpers.js';

export const router = Router();

const quoteOut = (q) => ({
  distance_m: q.distance_m,
  duration_s: q.duration_s,
  base_fare: q.base_fare,
  distance_fare: q.distance_fare,
  night_charge: q.night_charge,
  waiting_charge: q.waiting_charge,
  convenience_fee: q.convenience_fee,
  discount: q.discount,
  total: q.total,
  currency: q.currency,
  expires_at: q.expires_at,
  route_polyline: q.route_polyline ?? null,
});

const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));

router.post('/customers/profile', requireCustomer, validate({ body: S.customerProfileIn }), async (req, res) => {
  const { name, email, profile_photo_url } = req.valid.body;
  res.json(
    await customerService.completeProfile({
      customer_id: req.actor.id,
      name,
      email: email ?? null,
      profile_photo_url: profile_photo_url ?? null,
    }),
  );
});

router.get('/customers/me', requireCustomer, async (req, res) => {
  res.json(await customerService.getCustomerOut(req.actor.id));
});

router.patch('/customers/me', requireCustomer, validate({ body: S.customerUpdateIn }), async (req, res) => {
  res.json(await customerService.updateProfile({ customer_id: req.actor.id, fields: compact(req.valid.body) }));
});

router.get('/customers/saved-places', requireCustomer, async (req, res) => {
  res.json(await customerService.savedPlaces(req.actor.id));
});

router.post('/customers/saved-places', requireCustomer, validate({ body: S.savedPlaceIn }), async (req, res) => {
  res.json(await customerService.createSavedPlace({ customer_id: req.actor.id, data: req.valid.body }));
});

router.patch(
  '/customers/saved-places/:place_id',
  requireCustomer,
  validate({ params: S.idParams('place_id'), body: S.savedPlaceIn }),
  async (req, res) => {
    res.json(
      await customerService.updateSavedPlace({
        customer_id: req.actor.id,
        place_id: req.valid.params.place_id,
        data: req.valid.body,
      }),
    );
  },
);

router.delete(
  '/customers/saved-places/:place_id',
  requireCustomer,
  validate({ params: S.idParams('place_id') }),
  async (req, res) => {
    await customerService.deleteSavedPlace({ customer_id: req.actor.id, place_id: req.valid.params.place_id });
    res.json(message('Saved place removed'));
  },
);

router.get('/customers/nearby-drivers', requireCustomer, validate({ query: S.nearbyQuery }), async (req, res) => {
  const { lat, lng, radius_km } = req.valid.query;
  res.json(await customerService.nearby({ lat, lng, address: 'Current location' }, radius_km));
});

router.post('/rides/estimate', requireCustomer, validate({ body: S.estimateIn }), async (req, res) => {
  res.json(quoteOut(await bookingService.estimateRide(req.valid.body)));
});

router.post('/rides', requireCustomer, validate({ body: S.createRideIn }), async (req, res) => {
  const { ride, notification_ids, created } = await bookingService.createRide({
    customer_id: req.actor.id,
    payload: req.valid.body,
    ip: clientIp(req),
    user_agent: req.headers['user-agent'] ?? null,
  });
  if (created) {
    runInBackground(() => bookingService.matchRide(ride._id));
    for (const id of notification_ids) runInBackground(() => notificationService.dispatchPush(id));
  }
  res.status(201).json(await bookingService.rideToDict(ride, { include_events: true }));
});

router.get('/customers/rides', requireCustomer, validate({ query: S.ridesQuery }), async (req, res) => {
  const q = req.valid.query;
  const filter = { customer_id: req.actor.id };
  if (q.status) filter.status = q.status;
  const { rows, total } = await paginate(Ride, filter, { created_at: -1 }, q);
  res.json(paged(await bookingService.ridesToDicts(rows), total, q));
});

router.get('/rides/:ride_id', requireCustomer, validate({ params: S.idParams('ride_id') }), async (req, res) => {
  const ride = await Ride.findById(req.valid.params.ride_id).lean();
  if (!ride || ride.customer_id !== req.actor.id) throw new NotFoundError('Ride not found');
  res.json(await bookingService.rideToDict(ride, { include_events: true, include_phone: true }));
});

router.get(
  '/rides/:ride_id/tracking',
  requireCustomer,
  validate({ params: S.idParams('ride_id') }),
  async (req, res) => {
    const ride = await Ride.findById(req.valid.params.ride_id).select('customer_id').lean();
    if (!ride || ride.customer_id !== req.actor.id) throw new ForbiddenError('You cannot track this ride');
    res.json(await bookingService.tracking(req.valid.params.ride_id, { include_phone: true }));
  },
);

router.post(
  '/rides/:ride_id/cancel',
  requireCustomer,
  validate({ params: S.idParams('ride_id'), body: S.cancelRideIn }),
  async (req, res) => {
    const ride = await bookingService.cancelRide({
      ride_id: req.valid.params.ride_id,
      actor_id: req.actor.id,
      actor_role: Role.CUSTOMER,
      reason: req.valid.body.reason,
    });
    res.json(await bookingService.rideToDict(ride, { include_events: true }));
  },
);

router.post(
  '/rides/:ride_id/payment/order',
  requireCustomer,
  validate({ params: S.idParams('ride_id'), body: S.paymentOrderIn }),
  async (req, res) => {
    const [payment, gateway] = await paymentService.createOrder({
      ride_id: req.valid.params.ride_id,
      customer_id: req.actor.id,
      method: req.valid.body.method,
    });
    res.json({
      payment_id: payment._id,
      order_id: gateway.order_id,
      amount: fmt(payment.amount),
      currency: payment.currency,
      key_id: gateway.key_id,
      razorpay_order: gateway,
    });
  },
);

router.post(
  '/rides/:ride_id/payment/verify',
  requireCustomer,
  validate({ params: S.idParams('ride_id'), body: S.paymentVerifyIn }),
  async (req, res) => {
    const payment = await paymentService.verifyPayment({
      ride_id: req.valid.params.ride_id,
      customer_id: req.actor.id,
      payload: req.valid.body,
    });
    res.json(paymentOut(payment));
  },
);

router.get('/rides/:ride_id/payment', requireCustomer, validate({ params: S.idParams('ride_id') }), async (req, res) => {
  const payment = await Payment.findOne({ ride_id: req.valid.params.ride_id, customer_id: req.actor.id }).lean();
  if (!payment) throw new NotFoundError('Payment record not found');
  res.json(paymentOut(payment));
});

router.post(
  '/rides/:ride_id/rating',
  requireCustomer,
  validate({ params: S.idParams('ride_id'), body: S.ratingIn }),
  async (req, res) => {
    await customerService.rateDriver({
      customer_id: req.actor.id,
      ride_id: req.valid.params.ride_id,
      stars: req.valid.body.stars,
      comment: req.valid.body.comment ?? null,
    });
    res.json(message('Thank you for your rating'));
  },
);

router.post(
  '/rides/:ride_id/complaint',
  requireCustomer,
  validate({ params: S.idParams('ride_id'), body: S.complaintIn }),
  async (req, res) => {
    await customerService.createComplaint({
      ride_id: req.valid.params.ride_id,
      customer_id: req.actor.id,
      category: req.valid.body.category,
      description: req.valid.body.description,
    });
    res.json(message('Complaint submitted'));
  },
);

router.get('/customers/notifications', requireCustomer, async (req, res) => {
  const rows = await Notification.find({ actor_id: req.actor.id }).sort({ created_at: -1 }).limit(100).lean();
  res.json(rows.map(notificationService.notificationOut));
});

router.patch(
  '/customers/notifications/:notification_id/read',
  requireCustomer,
  validate({ params: S.idParams('notification_id') }),
  async (req, res) => {
    if (!(await notificationService.markRead(req.valid.params.notification_id, req.actor.id))) {
      throw new NotFoundError('Notification not found');
    }
    res.json(message('Marked as read'));
  },
);

router.post('/customers/sos', requireCustomer, validate({ body: S.sosIn }), async (req, res) => {
  const { lat, lng, ride_id } = req.valid.body;
  const alert = await driverService.triggerSos({
    role: Role.CUSTOMER,
    actor_id: req.actor.id,
    lat,
    lng,
    ride_id: ride_id ?? null,
    ip: clientIp(req),
  });
  res.json(message(`SOS alert ${alert._id} created`));
});
