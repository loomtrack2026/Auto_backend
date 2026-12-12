import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { settings } from './config.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { requestContextMiddleware, trustedHosts } from './middleware/context.js';
import { router as adminRoutes } from './routes/admin.js';
import { adminAuth, userAuth } from './routes/auth.js';
import { router as customerRoutes } from './routes/customer.js';
import { router as driverRoutes } from './routes/driver.js';
import { router as systemRoutes } from './routes/system.js';
import { router as webhookRoutes } from './routes/webhooks.js';

/** Build the Express application (no listening, no DB connection — see server.js). */
export function createApp() {
  const app = express();
  app.disable('x-powered-by');

  app.use(cors({ origin: settings.cors_origin_list.includes('*') ? true : settings.cors_origin_list, credentials: true }));
  if (settings.app_env === 'production') app.use(trustedHosts(settings.trusted_host_list));
  app.use(requestContextMiddleware);

  // Decimal128 values must never leak into JSON as {$numberDecimal}.
  app.use((_req, res, next) => {
    const json = res.json.bind(res);
    res.json = (body) =>
      json(JSON.parse(JSON.stringify(body ?? null, (_k, v) => (v && v._bsontype === 'Decimal128' ? v.toString() : v))));
    next();
  });

  app.use(systemRoutes);

  const prefix = settings.api_v1_prefix;
  // The webhook needs the raw bytes, so it is mounted before the JSON parser.
  app.use(prefix, webhookRoutes);
  app.use(express.json({ limit: '1mb' }));
  app.use(prefix, adminAuth);
  app.use(prefix, userAuth);
  app.use(prefix, driverRoutes);
  app.use(prefix, customerRoutes);
  app.use(prefix, adminRoutes);

  if (settings.app_env !== 'production' && process.env.VERCEL !== '1') {
    const root = path.resolve(settings.upload_dir);
    fs.mkdirSync(root, { recursive: true });
    app.use('/uploads', express.static(root));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
