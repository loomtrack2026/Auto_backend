import { logger } from './logger.js';

/** Run work after the current tick, outside the request lifecycle (FastAPI BackgroundTasks equivalent). */
export function runInBackground(fn) {
  setImmediate(() => {
    Promise.resolve()
      .then(fn)
      .catch((error) => logger.error('Background task failed', { error: error.message }));
  });
}
