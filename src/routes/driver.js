import { Router } from 'express';
import multer from 'multer';
import { NotFoundError } from '../core/errors.js';
import { paginate } from '../core/util.js';
import { Notification, Ride, Role } from '../models/index.js';
import { requireDriver } from '../middleware/auth.js';
import { clientIp } from '../middleware/context.js';
import { validate } from '../middleware/validate.js';
import * as bookingService from '../services/booking.js';
import * as driverService from '../services/driver.js';
import * as locationService from '../services/location.js';
import * as notificationService from '../services/notification.js';
import { recordAudit } from '../services/audit.js';
import { MAX_UPLOAD_BYTES } from '../services/storage.js';
import * as S from '../schemas/index.js';
import { message, paged } from './helpers.js';

export const router = Router();

const DOC_FIELDS = ['profile_photo', 'auto_photo', 'license_photo', 'vehicle_rc_photo'];
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: DOC_FIELDS.length },
}).fields(DOC_FIELDS.map((name) => ({ name, maxCount: 1 })));

router.post(
  '/drivers/register',
  requireDriver, // authenticate before touching the body
  upload,
  (req, _res, next) => {
    req.body = { ...req.body };
    next();
  },
  validate({ body: S.driverRegisterForm }),
  async (req, res) => {
    const documents = {};
    for (const name of DOC_FIELDS) {
      const file = req.files?.[name]?.[0];
      if (file && file.originalname) {
        documents[name] = { data: file.buffer, filename: file.originalname, mime: file.mimetype || 'image/jpeg' };
      }
    }
    res.json(
      await driverService.completeRegistration({
        driver_id: req.actor.id,
        fields: req.valid.body,
        documents,
      }),
    );
  },
);

router.get('/drivers/me', requireDriver, async (req, res) => {
  res.json(await driverService.getDriverOut(req.actor.id));
});

router.patch('/drivers/me', requireDriver, validate({ body: S.looseObject }), async (req, res) => {
  res.json(await driverService.updateProfile({ driver_id: req.actor.id, fields: req.valid.body }));
});

router.get('/drivers/documents', requireDriver, async (req, res) => {
  res.json(await driverService.documents(req.actor.id));
});

router.post('/drivers/availability', requireDriver, validate({ body: S.availabilityIn }), async (req, res) => {
  const { is_online, availability } = req.valid.body;
  res.json(
    await driverService.setAvailability({ driver_id: req.actor.id, is_online, availability, ip: clientIp(req) }),
  );
});

router.post('/drivers/location', requireDriver, validate({ body: S.locationIn }), async (req, res) => {
  await locationService.storeLocation(req.actor.id, req.valid.body);
  await recordAudit({
    actor_id: req.actor.id,
    actor_role: Role.DRIVER,
    action: 'driver.location.updated',
    target_type: 'driver',
    target_id: req.actor.id,
  });
  res.json(message('Location updated'));
});

router.post('/drivers/location/batch', requireDriver, validate({ body: S.locationBatchIn }), async (req, res) => {
  const { points } = req.valid.body;
  await locationService.storeLocations(req.actor.id, points);
  res.json(message(`Saved ${points.length} location updates`));
});

router.get('/drivers/requests', requireDriver, async (req, res) => {
  res.json(await bookingService.rideRequestsForDriver(req.actor.id));
});

router.post(
  '/ride-requests/:request_id/accept',
  requireDriver,
  validate({ params: S.idParams('request_id') }),
  async (req, res) => {
    const ride = await bookingService.acceptRequest({
      request_id: req.valid.params.request_id,
      driver_id: req.actor.id,
      ip: clientIp(req),
    });
    res.json(await bookingService.rideToDict(ride, { include_events: true }));
  },
);

router.post(
  '/ride-requests/:request_id/reject',
  requireDriver,
  validate({ params: S.idParams('request_id'), body: S.looseObject }),
  async (req, res) => {
    await bookingService.rejectRequest({
      request_id: req.valid.params.request_id,
      driver_id: req.actor.id,
      reason: req.valid.body.reason ?? null,
    });
    res.json(message('Request rejected'));
  },
);

router.patch(
  '/rides/:ride_id/status',
  requireDriver,
  validate({ params: S.idParams('ride_id'), body: S.statusUpdateIn }),
  async (req, res) => {
    const { status, lat, lng, reason } = req.valid.body;
    const ride = await bookingService.updateRideStatus({
      ride_id: req.valid.params.ride_id,
      driver_id: req.actor.id,
      new_status: status,
      lat: lat ?? null,
      lng: lng ?? null,
      reason: reason ?? null,
    });
    res.json(await bookingService.rideToDict(ride, { include_events: true }));
  },
);

router.get('/drivers/earnings', requireDriver, validate({ query: S.rangeQuery('today') }), async (req, res) => {
  res.json(await driverService.earnings(req.actor.id, req.valid.query.range));
});

router.get('/drivers/rides', requireDriver, validate({ query: S.driverRidesQuery }), async (req, res) => {
  const q = req.valid.query;
  const filter = { driver_id: req.actor.id };
  if (q.status) filter.status = q.status;
  const { rows, total } = await paginate(Ride, filter, { created_at: -1 }, q);
  res.json(paged(await bookingService.ridesToDicts(rows), total, q));
});

router.get('/drivers/notifications', requireDriver, async (req, res) => {
  const rows = await Notification.find({ actor_id: req.actor.id }).sort({ created_at: -1 }).limit(100).lean();
  res.json(rows.map(notificationService.notificationOut));
});

router.patch(
  '/drivers/notifications/:notification_id/read',
  requireDriver,
  validate({ params: S.idParams('notification_id') }),
  async (req, res) => {
    if (!(await notificationService.markRead(req.valid.params.notification_id, req.actor.id))) {
      throw new NotFoundError('Notification not found');
    }
    res.json(message('Marked as read'));
  },
);

router.post('/drivers/sos', requireDriver, validate({ body: S.sosIn }), async (req, res) => {
  const { lat, lng, ride_id } = req.valid.body;
  const alert = await driverService.triggerSos({
    role: Role.DRIVER,
    actor_id: req.actor.id,
    lat,
    lng,
    ride_id: ride_id ?? null,
    ip: clientIp(req),
  });
  res.json(message(`SOS alert ${alert._id} created`));
});

