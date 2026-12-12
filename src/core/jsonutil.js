/** JSON helpers for the `*_json` text columns (kept as strings, like the SQL schema). */

function replacer(_key, value) {
  // Dates arrive here already stringified by JSON.stringify's toJSON; Decimal128/Decimal have toString.
  if (value && typeof value === 'object' && value._bsontype === 'Decimal128') return value.toString();
  return value;
}

export function dumps(value) {
  return JSON.stringify(value, replacer);
}

export function loads(value, fallback = null) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}
