import { ValidationAppError } from '../core/errors.js';

/** Pydantic-style details: dotted path -> message; body paths are unprefixed. */
export function zodDetails(error, prefix = '') {
  const details = {};
  for (const issue of error.issues) {
    const path = issue.path.map(String).join('.');
    const key = `${prefix}${path}` || 'body';
    if (!(key in details)) details[key] = issue.message;
  }
  return details;
}

/**
 * validate({ body, query, params }) -> parsed values on req.valid.
 * (Express 5 makes req.query read-only, so results never overwrite the request.)
 */
export const validate = (schemas) => (req, _res, next) => {
  const valid = {};
  const details = {};
  const parts = [
    ['body', req.body, ''],
    ['query', req.query, 'query.'],
    ['params', req.params, 'path.'],
  ];
  for (const [name, input, prefix] of parts) {
    if (!schemas[name]) continue;
    const result = schemas[name].safeParse(input === undefined ? undefined : input);
    if (result.success) valid[name] = result.data;
    else Object.assign(details, zodDetails(result.error, prefix));
  }
  if (Object.keys(details).length) {
    return next(new ValidationAppError('Request validation failed', { details }));
  }
  req.valid = valid;
  return next();
};
