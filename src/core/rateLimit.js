import { RateLimitError } from './errors.js';

const HITS = new Map(); // key -> array of timestamps (ms)

/**
 * Fixed-window limiter, in-process. Swap for a shared store (e.g. Redis or a
 * Mongo TTL collection) when running more than one replica.
 */
export function enforceRateLimit(key, limit, windowSeconds) {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  let bucket = HITS.get(key);
  if (!bucket) {
    bucket = [];
    HITS.set(key, bucket);
  }
  while (bucket.length && now - bucket[0] > windowMs) bucket.shift();
  if (bucket.length >= limit) {
    throw new RateLimitError('Too many requests. Please try again shortly.');
  }
  bucket.push(now);
}

export function resetRateLimits() {
  HITS.clear();
}

// Keep memory bounded: drop buckets that have gone quiet.
const sweeper = setInterval(() => {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [key, bucket] of HITS) {
    if (!bucket.length || bucket[bucket.length - 1] < cutoff) HITS.delete(key);
  }
}, 5 * 60 * 1000);
sweeper.unref();
