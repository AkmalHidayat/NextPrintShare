import { FastifyReply, FastifyRequest } from 'fastify';
import { EventEmitter } from 'node:events';
import { isAllowedCorsOrigin } from '../middleware/security.js';

export type ServerEventType =
  | 'job:created'
  | 'job:updated'
  | 'scan:created'
  | 'printer:updated'
  | 'scanner:updated'
  | 'tunnel:updated'
  | 'approval:needed'
  | 'settings:updated';

interface ClientConnection {
  id: number;
  reply: FastifyReply;
  userId: string;
  role: string;
  cleanup: () => void;
}

class EventBus extends EventEmitter {
  private clients = new Map<number, ClientConnection>();
  private nextClientId = 1;

  subscribe(reply: FastifyReply, user: { id: string; role: string }, req?: FastifyRequest): void {
    const id = this.nextClientId++;

    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff'
    };

    const origin = req?.headers?.origin;
    if (origin && isAllowedCorsOrigin(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers['Vary'] = 'Origin';
    }

    reply.raw.writeHead(200, headers);
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ok: true, time: new Date().toISOString() })}\n\n`);

    let cleaned = false;
    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 25000);
    heartbeat.unref();

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      clearInterval(heartbeat);
      this.clients.delete(id);
    };

    const conn: ClientConnection = { id, reply, userId: user.id, role: user.role, cleanup };
    this.clients.set(id, conn);

    reply.raw.on('close', cleanup);
    reply.raw.on('error', cleanup);
  }

  emitEvent(type: ServerEventType, data: unknown, targetUserId?: string): void {
    const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [, client] of this.clients.entries()) {
      if (targetUserId && client.role !== 'admin' && client.userId !== targetUserId) {
        continue;
      }
      try {
        client.reply.raw.write(payload);
      } catch {
        client.cleanup();
      }
    }
    this.emit(type, data);
  }

  closeAll(): void {
    for (const [, client] of this.clients.entries()) {
      client.cleanup();
      try {
        client.reply.raw.end();
      } catch {}
    }
    this.clients.clear();
  }

  getClientCount(): number {
    return this.clients.size;
  }
}

export const eventBus = new EventBus();
