import { GoogleAuth } from 'google-auth-library';
import { settings } from '../config.js';
import { IntegrationNotConfiguredError } from '../core/errors.js';
import { dumps, loads } from '../core/jsonutil.js';
import { logger } from '../core/logger.js';
import { Admin, FcmToken, Notification } from '../models/index.js';
import { manager } from '../ws/manager.js';

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

/**
 * Persist a notification (and optionally fan it out over WebSocket channels).
 * Returns null when `dedupe_key` already exists — the unique index makes that
 * race-free even across several app instances.
 */
export async function createNotification({
  actor_id = null,
  actor_role = null,
  category,
  title,
  body,
  data = null,
  locale = 'en',
  dedupe_key = null,
  channels = [],
  publish_ws = true,
}) {
  let record;
  try {
    record = await Notification.create({
      actor_id,
      actor_role,
      category,
      title,
      body,
      data_json: data !== null && data !== undefined ? dumps(data) : null,
      locale,
      dedupe_key,
    });
  } catch (error) {
    if (error?.code === 11000 && dedupe_key) {
      logger.info('Notification deduplicated', { dedupe_key });
      return null;
    }
    throw error;
  }
  if (publish_ws) {
    const payload = {
      type: 'notification.created',
      data: { id: record._id, category, title, body, data: data || {} },
      at: new Date().toISOString(),
    };
    for (const channel of channels) manager.publish(channel, payload);
  }
  return record;
}

export async function notifyAdmins({ title, body, category, data = null }) {
  const admins = await Admin.find({ status: 'active' }).select('_id').lean();
  const created = [];
  for (const admin of admins) {
    const record = await createNotification({
      actor_id: admin._id,
      actor_role: 'super_admin',
      category,
      title,
      body,
      data,
      channels: ['admin:global'],
    });
    if (record) created.push(record);
  }
  return created;
}

export async function markRead(notification_id, actor_id) {
  const record = await Notification.findOne({ _id: notification_id, actor_id });
  if (!record) return null;
  if (!record.read_at) {
    record.read_at = new Date();
    await record.save();
  }
  return record;
}

let googleAuth = null;
async function fcmAccessToken() {
  if (!googleAuth) {
    if (settings.fcm_service_account_json) {
      const info = loads(settings.fcm_service_account_json);
      if (!info || typeof info !== 'object') {
        throw new IntegrationNotConfiguredError('FCM service account JSON is invalid');
      }
      googleAuth = new GoogleAuth({ credentials: info, scopes: [FCM_SCOPE] });
    } else if (settings.fcm_service_account_path) {
      googleAuth = new GoogleAuth({ keyFilename: settings.fcm_service_account_path, scopes: [FCM_SCOPE] });
    } else {
      throw new IntegrationNotConfiguredError('FCM is not configured');
    }
  }
  const client = await googleAuth.getClient();
  const { token } = await client.getAccessToken();
  const projectId = await googleAuth.getProjectId();
  if (!token || !projectId) throw new IntegrationNotConfiguredError('FCM credentials are incomplete');
  return [token, projectId];
}

/** Send one persisted notification through FCM. Never throws; safe to fire and forget. */
export async function dispatchPush(notification_id) {
  if (!settings.fcm_credentials_available) {
    logger.warn('FCM push skipped: credentials not configured', { notification_id });
    return;
  }
  try {
    const record = await Notification.findById(notification_id);
    if (!record || !record.actor_id) return;
    const tokens = await FcmToken.find({
      actor_id: record.actor_id,
      actor_role: record.actor_role,
      active: true,
    }).lean();
    if (!tokens.length) return;

    const [accessToken, projectId] = await fcmAccessToken();
    const url = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
    const data = loads(record.data_json, {}) || {};
    const stringData = Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, String(value)]),
    );
    Object.assign(stringData, {
      notification_id: String(record._id),
      category: record.category,
      title: record.title,
    });
    const highPriority = ['new_ride', 'emergency'].includes(record.category);

    for (const tokenRow of tokens) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: {
            token: tokenRow.token,
            notification: { title: record.title, body: record.body },
            data: stringData,
            android: { priority: highPriority ? 'HIGH' : 'NORMAL' },
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status >= 400) {
        logger.warn('FCM send failed', {
          status: response.status,
          body: (await response.text()).slice(0, 300),
          notification_id: String(record._id),
        });
        if (response.status === 401 || response.status === 403) break;
      } else {
        const json = await response.json().catch(() => ({}));
        record.fcm_message_id = json.name ?? record.fcm_message_id;
      }
    }
    await record.save();
  } catch (error) {
    logger.error('FCM dispatch error', { error: error.message, notification_id: String(notification_id) });
  }
}

/** Push many notifications with bounded concurrency (used by broadcasts). */
export async function dispatchPushBatch(ids, concurrency = 10) {
  const queue = [...ids];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) await dispatchPush(queue.shift());
  });
  await Promise.all(workers);
}

export function notificationOut(record) {
  return {
    id: record._id,
    category: record.category,
    title: record.title,
    body: record.body,
    data: loads(record.data_json, {}),
    is_read: record.read_at !== null && record.read_at !== undefined,
    created_at: record.created_at,
  };
}
