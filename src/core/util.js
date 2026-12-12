import crypto from 'node:crypto';

export const uuid = () => crypto.randomUUID();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value) => typeof value === 'string' && UUID_RE.test(value);
export { UUID_RE };

/** Escape user input for safe use inside a RegExp (prevents ReDoS / operator injection). */
export const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Case-insensitive "contains" matcher — replacement for SQL ILIKE '%term%'. */
export const containsRegex = (term) => new RegExp(escapeRegex(String(term).trim()), 'i');

export const isoOrNull = (value) => (value ? new Date(value).toISOString() : null);

export function pageMeta(total, page, page_size) {
  return { total, page, page_size, pages: Math.ceil(total / page_size) };
}

/** Run a paginated query (lean documents); returns { rows, total }. */
export async function paginate(Model, filter, sort, { page, page_size }) {
  const [total, rows] = await Promise.all([
    Model.countDocuments(filter),
    Model.find(filter)
      .sort(sort)
      .skip((page - 1) * page_size)
      .limit(page_size)
      .lean(),
  ]);
  return { rows, total };
}

export const pick = (obj, keys) =>
  Object.fromEntries(keys.filter((key) => key in obj).map((key) => [key, obj[key]]));
