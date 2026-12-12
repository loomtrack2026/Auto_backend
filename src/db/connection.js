import mongoose from 'mongoose';
import { settings } from '../config.js';
import { logger } from '../core/logger.js';
import { ensureIndexes } from '../models/index.js';

// Indexes are built explicitly at startup (see initDb) so a failure is surfaced
// instead of happening silently in the background.
mongoose.set('autoIndex', false);
mongoose.set('strictQuery', true);

export async function connectDb(uri = settings.mongodb_uri) {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  await mongoose.connect(uri, {
    maxPoolSize: settings.db_pool_size,
    serverSelectionTimeoutMS: 10_000,
  });
  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}

/** Connect and make sure collections/indexes exist. Replaces `alembic upgrade head`. */
export async function initDb() {
  await connectDb();
  await Promise.all(Object.values(mongoose.models).map((model) => model.createIndexes()));
  logger.info('Database ready', { env: settings.app_env });
}

/** Initialize shared database state once per serverless runtime instance. */
let initialization;
export function initServerlessDb() {
  if (!initialization) {
    initialization = (async () => {
      await initDb();
      const { seedReferenceData } = await import('./seed.js');
      const { seedAdmin } = await import('../services/auth.js');
      await seedReferenceData();
      await seedAdmin();
    })().catch((error) => {
      initialization = undefined;
      throw error;
    });
  }
  return initialization;
}

export async function pingDb() {
  await mongoose.connection.db.admin().ping();
}

export { ensureIndexes };
