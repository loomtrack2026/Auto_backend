import http from 'node:http';
import { createApp } from './app.js';
import { settings } from './config.js';
import { logger } from './core/logger.js';
import { disconnectDb, initDb } from './db/connection.js';
import { seedReferenceData } from './db/seed.js';
import * as authService from './services/auth.js';
import * as locationService from './services/location.js';
import { attachWebSocket } from './ws/routes.js';
import { manager } from './ws/manager.js';

async function main() {
  await initDb();
  await seedReferenceData();
  await authService.seedAdmin();

  const server = http.createServer(createApp());
  const wss = attachWebSocket(server);

  let running = false;
  const staleJob = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const count = await locationService.expireStaleAvailability();
      if (count) logger.info('Expired stale driver availability', { count });
    } catch (error) {
      logger.error('Stale availability job failed', { error: error.message });
    } finally {
      running = false;
    }
  }, 60_000);

  await new Promise((resolve) => server.listen(settings.port, settings.host, resolve));
  logger.info('Dindigul Auto Karan API started', { env: settings.app_env, port: settings.port });

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    logger.info('Shutting down', { signal });
    clearInterval(staleJob);
    manager.closeAll();
    wss.close();
    server.close();
    server.closeIdleConnections?.();
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await disconnectDb();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error) => {
  logger.error('Startup failed', { error: error.message, stack: error.stack });
  process.exit(1);
});
