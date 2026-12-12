import { logger } from '../core/logger.js';

const OPEN = 1; // WebSocket.OPEN

/**
 * In-process WebSocket fan-out. Replace with Redis pub/sub (or Mongo change
 * streams) before running more than one replica.
 */
class ConnectionManager {
  constructor() {
    this.channels = new Map(); // channel -> Set<WebSocket>
  }

  connect(channel, socket) {
    if (!this.channels.has(channel)) this.channels.set(channel, new Set());
    this.channels.get(channel).add(socket);
  }

  disconnect(channel, socket) {
    const sockets = this.channels.get(channel);
    if (!sockets) return;
    sockets.delete(socket);
    if (!sockets.size) this.channels.delete(channel);
  }

  /** Fire-and-forget publish; safe to call from any service. */
  publish(channel, event) {
    const sockets = this.channels.get(channel);
    if (!sockets?.size) return;
    const message = JSON.stringify(event);
    for (const socket of [...sockets]) {
      if (socket.readyState !== OPEN) {
        this.disconnect(channel, socket);
        continue;
      }
      socket.send(message, (error) => {
        if (error) {
          logger.warn('WebSocket publish failed', { channel, error: error.message });
          this.disconnect(channel, socket);
        }
      });
    }
  }

  closeAll() {
    for (const sockets of this.channels.values()) {
      for (const socket of sockets) socket.close(1001, 'Server shutting down');
    }
    this.channels.clear();
  }
}

export const manager = new ConnectionManager();
