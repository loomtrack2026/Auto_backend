import { randomUUID } from 'node:crypto';
import { enforceRateLimit } from '../core/rateLimit.js';
import { requestContext } from '../core/logger.js';
import { settings } from '../config.js';

export function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

/** Request id + global per-IP rate limit (300/min, /healthz exempt). */
export function requestContextMiddleware(req, res, next) {
  const request_id = randomUUID();
  req.request_id = request_id;
  res.setHeader('X-Request-ID', request_id);
  requestContext.run({ request_id }, () => {
    try {
      if (!req.path.startsWith('/healthz')) enforceRateLimit(`global:${clientIp(req)}`, 300, 60);
    } catch (error) {
      return next(error);
    }
    return next();
  });
}

function hostAllowed(host, patterns) {
  const name = String(host || '').split(':')[0].toLowerCase();
  return patterns.some((raw) => {
    const pattern = raw.toLowerCase();
    if (pattern === '*') return true;
    if (pattern.startsWith('*.')) return name.endsWith(pattern.slice(1)) && name.length > pattern.length - 1;
    return name === pattern;
  });
}

export function trustedHosts(patterns) {
  return (req, res, next) => {
    if (hostAllowed(req.headers.host, patterns)) return next();
    return res.status(400).type('text/plain').send('Invalid host header');
  };
}

export { settings };
