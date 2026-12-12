import { AppError, HTTP_CODES } from '../core/errors.js';
import { logger } from '../core/logger.js';

const envelope = (req, code, message, details = {}) => ({
  error: { code, message, details, request_id: req.request_id ?? null },
});

export function notFoundHandler(req, res) {
  res.status(404).json(envelope(req, 'NOT_FOUND', 'Not Found'));
}

export function errorHandler(err, req, res, _next) {
  if (res.headersSent) return undefined;
  if (err instanceof AppError) {
    return res.status(err.status_code).json(envelope(req, err.code, err.message, err.details));
  }
  // body-parser / multer / http-errors
  if (err?.type === 'entity.too.large' || err?.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json(envelope(req, HTTP_CODES[413], 'Request body too large'));
  }
  if (err?.type === 'entity.parse.failed') {
    return res
      .status(422)
      .json(envelope(req, 'VALIDATION_ERROR', 'Request validation failed', { body: 'Invalid JSON' }));
  }
  if (err?.name === 'MulterError') {
    return res
      .status(422)
      .json(envelope(req, 'VALIDATION_ERROR', 'Request validation failed', { [err.field || 'body']: err.message }));
  }
  if (err?.name === 'ValidationError' && err.errors) {
    const details = Object.fromEntries(Object.entries(err.errors).map(([k, v]) => [k, v.message]));
    return res.status(422).json(envelope(req, 'VALIDATION_ERROR', 'Request validation failed', details));
  }
  if (err?.name === 'CastError') {
    return res
      .status(422)
      .json(envelope(req, 'VALIDATION_ERROR', 'Request validation failed', { [err.path || 'body']: 'Invalid value' }));
  }
  if (err?.code === 11000) {
    return res.status(409).json(envelope(req, 'CONFLICT', 'A record with these details already exists'));
  }
  const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : null;
  if (status) {
    return res.status(status).json(envelope(req, HTTP_CODES[status] || 'HTTP_ERROR', err.message || 'Request failed'));
  }
  logger.error('Unhandled API error', { error: err?.message, stack: err?.stack, path: req.path });
  return res.status(500).json(envelope(req, 'INTERNAL_ERROR', 'An unexpected error occurred'));
}
