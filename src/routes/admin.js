import { Router } from 'express';
import { runInBackground } from '../core/background.js';
import { BadRequestError, NotFoundError } from '../core/errors.js';
import { loads } from '../core/jsonutil.js';
import { D, fmt } from '../core/money.js';
import { containsRegex, paginate } from '../core/util.js';
import {
  AuditLog,
  Complaint,
  Customer,
  Driver,
  DriverDocument,
  Notification,
  Payment,
  Ride,
  Role,
} from '../models/index.js';
import { requireSuperAdmin } from '../middleware/auth.js';
import { clientIp } from '../middleware/context.js';
import { validate } from '../middleware/validate.js';
import * as adminService from '../services/admin.js';
import * as auditService from '../services/audit.js';
import * as bookingService from '../services/booking.js';
import * as driverService from '../services/driver.js';
import { toCsv, toXlsx } from '../services/export.js';
import * as notificationService from '../services/notification.js';
import * as storage from '../services/storage.js';
import * as S from '../schemas/index.js';
import { message, paged } from './helpers.js';

export const router = Router();
const admin = [requireSuperAdmin];

const fareOut = (row) => ({
  id: row._id,
  config_key: row.config_key,
  base_fare: fmt(row.base_fare),
  minimum_fare: fmt(row.minimum_fare),
  per_km_rate: fmt(row.per_km_rate),
  waiting_charge_per_min: fmt(row.waiting_charge_per_min),
  cancellation_fee: fmt(row.cancellation_fee),
  night_charge: fmt(row.night_charge),
  night_start_hour: row.night_start_hour,
  night_end_hour: row.night_end_hour,
  convenience_fee: fmt(row.convenience_fee),
  platform_commission_pct: D(row.platform_commission_pct).toFixed(3),
  gst_pct: D(row.gst_pct).toFixed(3),
  currency: row.currency,
  updated_at: row.updated_at,
});

const settingOut = (row) => ({
  key: row.key,
  category: row.category,
  value: loads(row.value_json),
  description: row.description ?? null,
  updated_at: row.updated_at,
});

router.get('/admin/dashboard', ...admin, async (_req, res) => {
  res.json(await adminService.dashboard());
});

router.get('/admin/drivers', ...admin, validate({ query: S.adminDriversQuery }), async (req, res) => {
  const q = req.valid.query;
  const filter = { deleted_at: null };
  if (q.status) filter.account_status = q.status;
  if (q.verification) filter.verification_status = q.verification;
  if (q.search && q.search.trim()) {
    const rx = containsRegex(q.search);
    filter.$or = [{ full_name: rx }, { phone: rx }, { email: rx }, { license_number: rx }];
  }
  const { rows, total } = await paginate(Driver, filter, { created_at: -1 }, q);
  res.json(paged(rows.map(driverService.driverOut), total, q));
});

router.post('/admin/drivers', ...admin, validate({ body: S.adminDriverCreateIn }), async (req, res) => {
  const driver = await adminService.createDriverRecord({
    admin_id: req.actor.id,
    data: req.valid.body,
    ip: clientIp(req),
  });
  res.json(await driverService.getDriverOut(driver._id));
});

router.get('/admin/drivers/:driver_id', ...admin, validate({ params: S.idParams('driver_id') }), async (req, res) => {
  const id = req.valid.params.driver_id;
  const detail = await driverService.getDriverOut(id);
  detail.documents = await driverService.documents(id);
  res.json(detail);
});

const ADMIN_EDITABLE = [
  'full_name',
  'email',
  'address',
  'emergency_contact_name',
  'emergency_contact_phone',
  'upi_id',
  'language',
];

router.patch(
  '/admin/drivers/:driver_id',
  ...admin,
  validate({ params: S.idParams('driver_id'), body: S.looseObject }),
  async (req, res) => {
    const id = req.valid.params.driver_id;
    const payload = req.valid.body;
    const driver = await Driver.findById(id);
    if (!driver) throw new NotFoundError('Driver not found');
    for (const key of ADMIN_EDITABLE) {
      if (payload[key] !== undefined && payload[key] !== null) driver[key] = payload[key];
    }
    await driver.save();
    await auditService.recordAudit({
      actor_id: req.actor.id,
      actor_role: Role.SUPER_ADMIN,
      action: 'driver.updated_by_admin',
      target_type: 'driver',
      target_id: id,
      changes: payload,
      ip_address: clientIp(req),
    });
    res.json(await driverService.getDriverOut(id));
  },
);

router.patch(
  '/admin/drivers/:driver_id/verification',
  ...admin,
  validate({ params: S.idParams('driver_id'), body: S.verificationUpdateIn }),
  async (req, res) => {
    const driver = await adminService.verifyDriver({
      driver_id: req.valid.params.driver_id,
      admin_id: req.actor.id,
      status: req.valid.body.status,
      reason: req.valid.body.reason ?? null,
      ip: clientIp(req),
    });
    res.json(await driverService.getDriverOut(driver._id));
  },
);

router.patch(
  '/admin/drivers/:driver_id/status',
  ...admin,
  validate({ params: S.idParams('driver_id'), body: S.driverStatusUpdateIn }),
  async (req, res) => {
    const driver = await adminService.setDriverAccountStatus({
      driver_id: req.valid.params.driver_id,
      admin_id: req.actor.id,
      status: req.valid.body.status,
      reason: req.valid.body.reason ?? null,
      ip: clientIp(req),
    });
    res.json(await driverService.getDriverOut(driver._id));
  },
);

router.get(
  '/admin/drivers/:driver_id/rides',
  ...admin,
  validate({ params: S.idParams('driver_id'), query: S.pageQuery }),
  async (req, res) => {
    const q = req.valid.query;
    const { rows, total } = await paginate(Ride, { driver_id: req.valid.params.driver_id }, { created_at: -1 }, q);
    res.json(paged(await bookingService.ridesToDicts(rows), total, q));
  },
);

router.get(
  '/admin/drivers/:driver_id/earnings',
  ...admin,
  validate({ params: S.idParams('driver_id'), query: S.rangeQuery('all') }),
  async (req, res) => {
    res.json(await driverService.earnings(req.valid.params.driver_id, req.valid.query.range));
  },
);

router.get(
  '/admin/drivers/:driver_id/complaints',
  ...admin,
  validate({ params: S.idParams('driver_id') }),
  async (req, res) => {
    const rows = await Complaint.find({ driver_id: req.valid.params.driver_id }).sort({ created_at: -1 }).lean();
    res.json(
      rows.map((row) => ({
        id: row._id,
        ride_id: row.ride_id ?? null,
        category: row.category,
        description: row.description,
        status: row.status,
        response: row.response ?? null,
        created_at: row.created_at,
      })),
    );
  },
);

router.get(
  '/admin/drivers/:driver_id/documents/:document_id/url',
  ...admin,
  validate({ params: S.idParams('driver_id', 'document_id') }),
  async (req, res) => {
    const { driver_id, document_id } = req.valid.params;
    const document = await DriverDocument.findOne({ _id: document_id, driver_id }).lean();
    if (!document) throw new NotFoundError('Document not found');
    const url = await storage.signedUrl(document.storage_key);
    await auditService.recordAudit({
      actor_id: req.actor.id,
      actor_role: Role.SUPER_ADMIN,
      action: 'driver.document.viewed',
      target_type: 'driver_document',
      target_id: document_id,
      ip_address: clientIp(req),
    });
    res.json({ url, expires_in: 300 });
  },
);

router.get('/admin/live-drivers', ...admin, validate({ query: S.liveDriversQuery }), async (req, res) => {
  res.json(await adminService.liveDrivers(req.valid.query.status, req.valid.query.search));
});

router.get('/admin/rides', ...admin, validate({ query: S.adminRidesQuery }), async (req, res) => {
  const q = req.valid.query;
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.search && q.search.trim()) {
    const rx = containsRegex(q.search);
    filter.$or = [{ pickup_address: rx }, { drop_address: rx }];
  }
  if (q.from || q.to) {
    filter.created_at = {};
    if (q.from) filter.created_at.$gte = q.from;
    if (q.to) filter.created_at.$lte = q.to;
  }
  const { rows, total } = await paginate(Ride, filter, { created_at: -1 }, q);
  res.json(paged(await bookingService.ridesToDicts(rows), total, q));
});

router.get('/admin/rides/:ride_id', ...admin, validate({ params: S.idParams('ride_id') }), async (req, res) => {
  const id = req.valid.params.ride_id;
  const ride = await Ride.findById(id).lean();
  if (!ride) throw new NotFoundError('Ride not found');
  const detail = await bookingService.rideToDict(ride, { include_events: true });
  const payment = await Payment.findOne({ ride_id: id }).lean();
  detail.payment = payment
    ? {
        id: String(payment._id),
        method: payment.method,
        status: payment.status,
        amount: fmt(payment.amount),
        gateway_payment_id: payment.gateway_payment_id ?? null,
      }
    : null;
  const customer = await Customer.findById(ride.customer_id).lean();
  detail.customer = customer ? { id: String(customer._id), name: customer.name, phone: customer.phone } : null;
  res.json(detail);
});

router.get('/admin/fare-settings', ...admin, async (_req, res) => {
  res.json(fareOut(await adminService.fareSettings()));
});

router.patch('/admin/fare-settings', ...admin, validate({ body: S.fareSettingIn }), async (req, res) => {
  const setting = await adminService.updateFareSettings({
    admin_id: req.actor.id,
    values: req.valid.body,
    ip: clientIp(req),
  });
  res.json(fareOut(setting));
});

router.get('/admin/settings', ...admin, async (_req, res) => {
  res.json((await adminService.getSettings()).map(settingOut));
});

router.put('/admin/settings/:key', ...admin, validate({ body: S.looseObject }), async (req, res) => {
  const payload = req.valid.body;
  const row = await adminService.updateSetting({
    admin_id: req.actor.id,
    key: req.params.key,
    category: payload.category ?? 'general',
    value: payload.value ?? null,
    description: payload.description ?? null,
    ip: clientIp(req),
  });
  res.json(settingOut(row));
});

router.get('/admin/complaints', ...admin, validate({ query: S.adminComplaintsQuery }), async (req, res) => {
  const q = req.valid.query;
  const filter = q.status ? { status: q.status } : {};
  const { rows, total } = await paginate(Complaint, filter, { created_at: -1 }, q);
  res.json(
    paged(
      rows.map((row) => ({
        id: row._id,
        ride_id: row.ride_id ?? null,
        customer_id: row.customer_id ?? null,
        driver_id: row.driver_id ?? null,
        category: row.category,
        description: row.description,
        status: row.status,
        response: row.response ?? null,
        escalated: row.escalated,
        created_at: row.created_at,
      })),
      total,
      q,
    ),
  );
});

router.patch(
  '/admin/complaints/:complaint_id',
  ...admin,
  validate({ params: S.idParams('complaint_id'), body: S.complaintUpdateIn }),
  async (req, res) => {
    const row = await adminService.updateComplaint({
      complaint_id: req.valid.params.complaint_id,
      admin_id: req.actor.id,
      status: req.valid.body.status,
      response: req.valid.body.response ?? null,
      escalated: req.valid.body.escalated,
    });
    res.json({
      id: row._id,
      status: row.status,
      response: row.response ?? null,
      escalated: row.escalated,
      resolved_at: row.resolved_at ?? null,
    });
  },
);

router.post('/admin/notifications', ...admin, validate({ body: S.broadcastIn }), async (req, res) => {
  const { audience, driver_ids, title, body, locale } = req.valid.body;
  const [count, ids] = await adminService.createBroadcast({
    admin_id: req.actor.id,
    audience,
    driver_ids,
    title,
    body,
    locale,
  });
  runInBackground(() => notificationService.dispatchPushBatch(ids));
  res.json(message(`Notification queued for ${count} recipients`));
});

router.get('/admin/notifications', ...admin, validate({ query: S.pageQuery }), async (req, res) => {
  const q = req.valid.query;
  const { rows, total } = await paginate(Notification, { actor_role: Role.SUPER_ADMIN }, { created_at: -1 }, q);
  res.json(paged(rows.map(notificationService.notificationOut), total, q));
});

const REPORT_TYPES = new Set([
  'daily',
  'weekly',
  'monthly',
  'driver',
  'customer',
  'ride',
  'revenue',
  'payment',
  'cancellation',
  'distance',
]);

router.get('/admin/reports/:report_type', ...admin, validate({ query: S.reportQuery }), async (req, res) => {
  const type = req.params.report_type;
  if (!REPORT_TYPES.has(type)) throw new BadRequestError('Unknown report type');
  const { format, from, to } = req.valid.query;
  const [columns, rows] = await adminService.reportRows(type, from ?? null, to ?? null);
  if (format === 'json') {
    return res.json({ type, columns, rows, generated_at: new Date() });
  }
  if (format === 'csv') {
    res.setHeader('Content-Disposition', `attachment; filename="${type}-report.csv"`);
    return res.type('text/csv').send(toCsv(columns, rows));
  }
  res.setHeader('Content-Disposition', `attachment; filename="${type}-report.xlsx"`);
  return res
    .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .send(toXlsx(columns, rows, type.slice(0, 31)));
});

router.get('/admin/audit-logs', ...admin, validate({ query: S.pageQuery }), async (req, res) => {
  const q = req.valid.query;
  const { rows, total } = await paginate(AuditLog, {}, { created_at: -1 }, q);
  res.json(
    paged(
      rows.map((row) => ({
        id: row._id,
        actor_id: row.actor_id ?? null,
        actor_role: row.actor_role,
        action: row.action,
        target_type: row.target_type ?? null,
        target_id: row.target_id ?? null,
        changes: loads(row.changes_json),
        created_at: row.created_at,
      })),
      total,
      q,
    ),
  );
});

router.get('/admin/customers', ...admin, validate({ query: S.searchQuery }), async (req, res) => {
  const q = req.valid.query;
  const filter = { deleted_at: null };
  if (q.search && q.search.trim()) {
    const rx = containsRegex(q.search);
    filter.$or = [{ name: rx }, { phone: rx }];
  }
  const { rows, total } = await paginate(Customer, filter, { created_at: -1 }, q);
  res.json(
    paged(
      rows.map((row) => ({
        id: row._id,
        name: row.name,
        phone: row.phone,
        email: row.email ?? null,
        total_trips: row.total_trips,
        rating: row.rating,
        created_at: row.created_at,
      })),
      total,
      q,
    ),
  );
});

