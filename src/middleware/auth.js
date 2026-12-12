import { ForbiddenError, UnauthorizedError } from '../core/errors.js';
import { decodeToken } from '../core/security.js';
import { isUuid } from '../core/util.js';
import { Admin, Customer, Driver, Role, TokenFamily } from '../models/index.js';

async function sessionRevoked(session_id) {
  if (!session_id) return false;
  if (!isUuid(session_id)) return true;
  const family = await TokenFamily.findById(session_id).select('revoked_at').lean();
  return Boolean(family && family.revoked_at);
}

/** Resolve a bearer token into { id, role, token, session_id, admin|driver|customer, display_name }. */
export async function getActorFromToken(token) {
  const payload = decodeToken(token, 'access');
  const role = payload.role;
  if (![Role.SUPER_ADMIN, Role.DRIVER, Role.CUSTOMER].includes(role)) {
    throw new UnauthorizedError('Unknown actor role');
  }
  const id = String(payload.sub).toLowerCase();
  if (!isUuid(id)) throw new UnauthorizedError('Invalid subject');
  if (await sessionRevoked(payload.sid)) throw new UnauthorizedError('Session has been revoked');

  const actor = { id, role, token, session_id: payload.sid ?? null };
  if (role === Role.SUPER_ADMIN) {
    actor.admin = await Admin.findById(id);
    if (!actor.admin || actor.admin.status !== 'active') throw new UnauthorizedError('Admin account unavailable');
    actor.display_name = actor.admin.full_name;
  } else if (role === Role.DRIVER) {
    actor.driver = await Driver.findById(id);
    if (!actor.driver || actor.driver.deleted_at) throw new UnauthorizedError('Driver account unavailable');
    actor.display_name = actor.driver.full_name;
  } else {
    actor.customer = await Customer.findById(id);
    if (!actor.customer || actor.customer.deleted_at) throw new UnauthorizedError('Customer account unavailable');
    actor.display_name = actor.customer.name;
  }
  return actor;
}

export async function authenticate(req, _res, next) {
  try {
    const header = req.headers.authorization;
    if (!header || !header.toLowerCase().startsWith('bearer ')) {
      throw new UnauthorizedError('Authentication required');
    }
    req.actor = await getActorFromToken(header.split(' ').slice(1).join(' ').trim());
    next();
  } catch (error) {
    next(error);
  }
}

const requireRole = (role, message) => [
  authenticate,
  (req, _res, next) => (req.actor.role === role ? next() : next(new ForbiddenError(message))),
];

export const requireSuperAdmin = requireRole(Role.SUPER_ADMIN, 'Administrator access required');
export const requireDriver = requireRole(Role.DRIVER, 'Driver access required');
export const requireCustomer = requireRole(Role.CUSTOMER, 'Customer access required');
