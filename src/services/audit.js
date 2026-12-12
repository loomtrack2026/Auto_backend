import { dumps } from '../core/jsonutil.js';
import { AuditLog } from '../models/index.js';

export async function recordAudit({
  actor_id = null,
  actor_role,
  action,
  target_type = null,
  target_id = null,
  changes = null,
  ip_address = null,
  user_agent = null,
}) {
  return AuditLog.create({
    actor_id,
    actor_role,
    action,
    target_type,
    target_id,
    changes_json: changes !== null && changes !== undefined ? dumps(changes) : null,
    ip_address,
    user_agent,
  });
}
