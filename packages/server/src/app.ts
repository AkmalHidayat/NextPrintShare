import fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import path from 'node:path';
import fs from 'node:fs';
import { IPrinterService, getPrinterService } from './hal/printers/index.js';
import { IScannerService, getScannerService } from './hal/scanners/index.js';
import { getDataDir } from './db/index.js';
import { resolveJwtSecret } from './middleware/security.js';
import { PrintQueueWorker } from './services/queue.js';
import { startCleanupScheduler } from './services/cleanup.js';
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
    origin: true,
    credentials: true,
    exposedHeaders: ['X-Preview-Pages', 'X-Preview-Engine']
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

  // Standard Bearer Auth Decorator
  app.decorate('authenticate', async (request: any, reply: any) => {
    try {
      await request.jwtVerify();
    } catch {
      reply.status(401).send({ success: false, message: 'Autentikasi diperlukan' });
    }
  });

  // Bearer Header or ?token= Query Auth Decorator (for SSE & Browser downloads)
  app.decorate('authenticateQueryOrHeader', async (request: any, reply: any) => {
    try {
      const authHeader = request.headers?.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        await request.jwtVerify();
        return;
      }
      const queryToken = (request.query as any)?.token;
      if (queryToken) {
        const decoded = await app.jwt.verify(String(queryToken));
        request.user = decoded;
        return;
      }
      reply.status(401).send({ success: false, message: 'Autentikasi diperlukan' });
    } catch {
      reply.status(401).send({ success: false, message: 'Sesi atau token tidak valid' });
    }
  });

  const queueWorker = new PrintQueueWorker(printerService);
  const cleanupTimer = startCleanupScheduler(uploadDir, scansDir);

  app.addHook('onClose', async () => {
    clearInterval(cleanupTimer);
  });

  // Modular API Routes
  registerAuthRoutes(app);
  registerPrinterRoutes(app, printerService, queueWorker, uploadDir);
  registerJobRoutes(app, queueWorker, uploadDir);
  registerScannerRoutes(app, scannerService, printerService, queueWorker, scansDir, uploadDir);
  registerUserRoutes(app);
  registerTunnelRoutes(app);
  registerSystemRoutes(app);

  // LAN-only Driverless Virtual IPP & eSCL / AirScan
  registerIppRoutes(app, printerService, uploadDir);
  registerEsclRoutes(app, scannerService, scansDir);

  return app;
}
