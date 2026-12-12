import { WebSocketServer } from 'ws';
import { AppError, UnauthorizedError } from '../core/errors.js';
import { isUuid } from '../core/util.js';
import { logger } from '../core/logger.js';
import { Ride, Role } from '../models/index.js';
import { getActorFromToken } from '../middleware/auth.js';
import { tracking } from '../services/booking.js';
import { manager } from './manager.js';

const RIDE_PATH = /^\/ws\/v1\/ride\/([^/]+)$/;
const ADMIN_PATH = '/ws/v1/admin';
const send = (socket, payload) => socket.readyState === 1 && socket.send(JSON.stringify(payload));

async function authorise(token, rideId) {
  const actor = await getActorFromToken(token);
  if (rideId) {
    const ride = await Ride.findById(rideId).select('customer_id driver_id').lean();
    if (!ride) throw new AppError('Ride not found', { status_code: 404, code: 'NOT_FOUND' });
    const allowed =
      actor.role === Role.SUPER_ADMIN ||
      (actor.role === Role.CUSTOMER && ride.customer_id === actor.id) ||
      (actor.role === Role.DRIVER && ride.driver_id === actor.id);
    if (!allowed) throw new AppError('Not a ride participant', { status_code: 403, code: 'FORBIDDEN' });
  } else if (actor.role !== Role.SUPER_ADMIN) {
    throw new AppError('Admin access required', { status_code: 403, code: 'FORBIDDEN' });
  }
  return actor;
}

function handleSocket(socket, { token, rideId }) {
  let channel = null;
  let ready = false;
  socket.isAlive = true;
  socket.on('pong', () => {
    socket.isAlive = true;
  });
  socket.on('message', (data) => {
    if (ready && data.toString() === 'ping') send(socket, { type: 'pong' });
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    if (channel) manager.disconnect(channel, socket);
  });

  (async () => {
    try {
      const actor = await authorise(token, rideId);
      channel = rideId ? `ride:${rideId}` : 'admin:global';
      if (socket.readyState !== 1) return;
      manager.connect(channel, socket);
      if (rideId) {
        const snapshot = await tracking(rideId, { include_phone: actor.role !== Role.SUPER_ADMIN });
        send(socket, {
          type: 'ride.snapshot',
          data: {
            ride_id: String(snapshot.ride_id),
            status: snapshot.status,
            driver_location: snapshot.driver_location,
            eta_s: snapshot.eta_s,
            is_stale: snapshot.is_stale,
          },
          at: new Date().toISOString(),
        });
      } else {
        send(socket, { type: 'admin.snapshot', data: { connected: true }, at: new Date().toISOString() });
      }
      ready = true;
    } catch (error) {
      if (error instanceof AppError) {
        const unauthorized = error instanceof UnauthorizedError || error.status_code === 401;
        socket.close(rideId && unauthorized ? 4401 : 4403);
      } else {
        logger.error('WebSocket setup failed', { error: error?.message });
        socket.close(1011);
      }
    }
  })();
}

/** Attach /ws/v1/ride/:id?token= and /ws/v1/admin?token= to an http.Server. */
export function attachWebSocket(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }
    const rideMatch = RIDE_PATH.exec(url.pathname);
    if (!rideMatch && url.pathname !== ADMIN_PATH) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const token = url.searchParams.get('token');
    const rideId = rideMatch ? rideMatch[1].toLowerCase() : null;
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!token || (rideMatch && !isUuid(rideId))) {
        ws.close(1008, 'Invalid request');
        return;
      }
      handleSocket(ws, { token, rideId });
    });
  });

  // Drop half-open connections.
  const interval = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, 30_000);
  interval.unref();
  wss.on('close', () => clearInterval(interval));
  return wss;
}

