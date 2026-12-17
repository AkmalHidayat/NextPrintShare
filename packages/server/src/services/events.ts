import { FastifyReply } from 'fastify';
import { EventEmitter } from 'node:events';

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
}

class EventBus extends EventEmitter {
  private clients = new Map<number, ClientConnection>();
  private nextClientId = 1;

  subscribe(reply: FastifyReply, user: { id: string; role: string }): void {
    const id = this.nextClientId++;

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });

    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ ok: true, time: new Date().toISOString() })}\n\n`);

    const conn: ClientConnection = { id, reply, userId: user.id, role: user.role };
    this.clients.set(id, conn);

    const heartbeat = setInterval(() => {
      try {
        reply.raw.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 25000);
    heartbeat.unref();

    const cleanup = () => {
      clearInterval(heartbeat);
      this.clients.delete(id);
    };

    reply.raw.on('close', cleanup);
    reply.raw.on('error', cleanup);
  }

  emitEvent(type: ServerEventType, data: unknown, targetUserId?: string): void {
    const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const [id, client] of this.clients.entries()) {
      if (targetUserId && client.role !== 'admin' && client.userId !== targetUserId) {
        continue;
      }
      try {
        client.reply.raw.write(payload);
      } catch {
        this.clients.delete(id);
      }
    }
    this.emit(type, data);
  }

  getClientCount(): number {
    return this.clients.size;
  }
}

export const eventBus = new EventBus();
