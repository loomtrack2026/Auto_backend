// Build every declared index (the Mongo equivalent of `alembic upgrade head`).
import { disconnectDb, initDb } from '../src/db/connection.js';

await initDb();
await disconnectDb();
console.log('Indexes are in sync.');
