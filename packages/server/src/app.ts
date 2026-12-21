import fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import { IPrinterService, getPrinterService } from './hal/printers/index.js';
import { IScannerService, getScannerService } from './hal/scanners/index.js';
import { getDataDir, getDatabase } from './db/index.js';
import { isAllowedCorsOrigin, isPublicTunnelRequest, resolveJwtSecret } from './middleware/security.js';
import { PrintQueueWorker } from './services/queue.js';
import { startCleanupScheduler } from './services/cleanup.js';
import { eventBus } from './services/events.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerPrinterRoutes } from './routes/printers.js';
import { registerJobRoutes } from './routes/jobs.js';
import { registerScannerRoutes } from './routes/scanners.js';
import { registerUserRoutes } from './routes/users.js';
import { registerTunnelRoutes } from './routes/tunnel.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerEsclRoutes } from './escl/index.js';
import { registerIppRoutes } from './ipp/index.js';

export interface AppOptions {
  printerService?: IPrinterService;
  scannerService?: IScannerService;
  jwtSecret?: string;
  uploadDir?: string;
  disableRateLimit?: boolean;
}

export async function buildApp(opts: AppOptions = {}): Promise<FastifyInstance> {
  const app = fastify({
    logger: false
  });

  const printerService = opts.printerService || getPrinterService();
  const scannerService = opts.scannerService || getScannerService();
  const dataDir = getDataDir();
  const jwtSecret = resolveJwtSecret(opts.jwtSecret, dataDir);
  const uploadDir = opts.uploadDir || path.join(dataDir, 'uploads');
  const scansDir = path.join(uploadDir, 'scans');

  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
  if (!fs.existsSync(scansDir)) {
    fs.mkdirSync(scansDir, { recursive: true });
  }

  await app.register(cors, {
    origin: (origin, cb) => {
      cb(null, isAllowedCorsOrigin(origin));
    },
    credentials: true,
    exposedHeaders: ['X-Preview-Pages', 'X-Preview-Engine']
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');

    const url = request.url || '';
    if (url.startsWith('/ipp') || url.startsWith('/eSCL') || url.startsWith('/printers/')) {
      reply.removeHeader('access-control-allow-origin');
      reply.removeHeader('access-control-allow-credentials');
    }
    return payload;
  });

  if (!opts.disableRateLimit) {
    await app.register(rateLimit, {
      global: true,
      max: 300,
      timeWindow: '1 minute'
    });
  }

  await app.register(jwt, {
    secret: jwtSecret
  });

  await app.register(multipart, {
    limits: {
      fileSize: 50 * 1024 * 1024 // 50MB
    }
  });

  const verifySessionUser = async (request: any, reply: any): Promise<boolean> => {
    const decoded = request.user as { id?: string; tv?: number } | undefined;
    if (!decoded?.id) {
      reply.status(401).send({ success: false, message: 'Sesi atau token tidak valid' });
      return false;
    }

    const db = getDatabase();
    const dbUser = db
      .prepare('SELECT id, username, display_name, role, is_active, can_scan, must_change_password, token_version FROM users WHERE id = ?')
      .get(decoded.id) as any;

    if (!dbUser || dbUser.is_active === 0) {
      reply.status(401).send({ success: false, message: 'Akun tidak aktif atau tidak ditemukan.' });
      return false;
    }

    const tokenVersion = typeof decoded.tv === 'number' ? decoded.tv : 0;
    if ((dbUser.token_version || 0) !== tokenVersion) {
      reply.status(401).send({ success: false, message: 'Sesi telah berakhir. Silakan login kembali.' });
      return false;
    }

    request.user = {
      id: dbUser.id,
      username: dbUser.username,
      displayName: dbUser.display_name,
      role: dbUser.role,
      canScan: dbUser.can_scan !== 0,
      mustChangePassword: dbUser.must_change_password === 1
    };

    if (dbUser.must_change_password === 1 && isPublicTunnelRequest(request)) {
      const urlPath = String(request.url || '').split('?')[0];
      const allowedPaths = ['/api/v1/auth/me', '/api/v1/auth/change-password', '/api/v1/auth/logout'];
      if (!allowedPaths.includes(urlPath)) {
        reply.status(403).send({
          success: false,
          code: 'MUST_CHANGE_PASSWORD',
          message: 'Kata sandi default wajib diganti sebelum mengakses layanan melalui jaringan publik.'
        });
        return false;
      }
    }

    return true;
  };

  // Standard Bearer Auth Decorator
  app.decorate('authenticate', async (request: any, reply: any) => {
    try {
      await request.jwtVerify();
    } catch {
      return reply.status(401).send({ success: false, message: 'Autentikasi diperlukan' });
    }
    const ok = await verifySessionUser(request, reply);
    if (!ok) return reply;
  });

  // Bearer Header or ?token= Query Auth Decorator (for SSE & Browser downloads)
  app.decorate('authenticateQueryOrHeader', async (request: any, reply: any) => {
    try {
      const authHeader = request.headers?.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        await request.jwtVerify();
      } else {
        const queryToken = (request.query as any)?.token;
        if (!queryToken) {
          return reply.status(401).send({ success: false, message: 'Autentikasi diperlukan' });
        }
        const decoded = await app.jwt.verify(String(queryToken));
        request.user = decoded;
      }
    } catch {
      return reply.status(401).send({ success: false, message: 'Sesi atau token tidak valid' });
    }
    const ok = await verifySessionUser(request, reply);
    if (!ok) return reply;
  });

  const queueWorker = new PrintQueueWorker(printerService);
  const cleanupTimer = startCleanupScheduler(uploadDir, scansDir);

  app.addHook('onClose', async () => {
    clearInterval(cleanupTimer);
    eventBus.closeAll();
  });

  // Modular API Routes
  registerAuthRoutes(app);
  registerPrinterRoutes(app, printerService, queueWorker, uploadDir);
  registerJobRoutes(app, queueWorker, uploadDir);
  registerScannerRoutes(app, scannerService, printerService, queueWorker, scansDir, uploadDir);
  registerUserRoutes(app, uploadDir, scansDir);
  registerTunnelRoutes(app);
  registerSystemRoutes(app);

  // LAN-only Driverless Virtual IPP & eSCL / AirScan
  registerIppRoutes(app, printerService, queueWorker, uploadDir);
  registerEsclRoutes(app, scannerService, scansDir);

  return app;
}
