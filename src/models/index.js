export * from './enums.js';
export * from './identity.js';
export * from './operations.js';
export * from './people.js';

import mongoose from 'mongoose';

/** Build every declared index (idempotent). The replacement for `alembic upgrade head`. */
export async function ensureIndexes() {
  await Promise.all(Object.values(mongoose.models).map((m) => m.createIndexes()));
}
