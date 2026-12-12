import { AsyncLocalStorage } from 'node:async_hooks';
import pino from 'pino';
import { settings } from '../config.js';

/** Per-request context (request_id), the Node equivalent of structlog contextvars. */
export const requestContext = new AsyncLocalStorage();

const base = pino({
  level: settings.app_env === 'testing' ? 'silent' : settings.debug ? 'debug' : 'info',
  base: null,
  timestamp: pino.stdTimeFunctions.isoTime,
  messageKey: 'event',
  formatters: { level: (label) => ({ level: label }) },
  mixin() {
    const store = requestContext.getStore();
    return store?.request_id ? { request_id: store.request_id } : {};
  },
});

/** logger.info('Message', { key: value }) — mirrors structlog's call style. */
export const logger = {
  debug: (event, fields = {}) => base.debug(fields, event),
  info: (event, fields = {}) => base.info(fields, event),
  warn: (event, fields = {}) => base.warn(fields, event),
  error: (event, fields = {}) => base.error(fields, event),
};
