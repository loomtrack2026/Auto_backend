import { Router } from 'express';
import { settings } from '../config.js';
import { pingDb } from '../db/connection.js';

export const router = Router();

router.get('/healthz', (_req, res) => res.json({ status: 'ok', service: settings.app_name }));

router.get('/readyz', async (_req, res) => {
  try {
    await pingDb();
    res.json({ status: 'ready', database: 'ok' });
  } catch (error) {
    res.json({ status: 'unavailable', database: String(error.message).slice(0, 200) });
  }
});
