import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { buildApp } from './app.js';
import {
  closeDatabase,
  getDataDir,
  getDatabase,
  getHostSettings,
  initDatabase,
  resetStaleProcessingJobs,
  saveHostSettings
} from './db/index.js';
import { startMdnsAnnouncer, stopMdnsAnnouncer } from './discovery/mdns.js';
import { TunnelManager } from './tunnel/index.js';
import { eventBus } from './services/events.js';

export { eventBus, TunnelManager, getHostSettings, saveHostSettings, getDataDir };

export interface HostUpdateState {
  supported: boolean;
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  progress: number;
  autoUpdate: boolean;
  lastCheckedAt: string | null;
  error: string | null;
  releaseUrl: string;
}

export interface HostUpdaterController {
  getState: () => HostUpdateState;
  checkNow: () => Promise<HostUpdateState>;
  setAutoUpdate: (enabled: boolean) => HostUpdateState;
  installNow: () => Promise<boolean>;
}

export function getActiveJobCount(): number {
  try {
    const db = getDatabase();
    const row = db
      .prepare("SELECT COUNT(*) as c FROM print_jobs WHERE status IN ('queued', 'processing')")
      .get() as { c: number } | undefined;
    return row?.c || 0;
  } catch {
    return 0;
  }
}

export interface ServerBootstrapOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  webDistDir?: string;
  cloudflaredPath?: string;
  enableMdns?: boolean;
  enableAutoTunnel?: boolean;
  updaterController?: HostUpdaterController;
}

export interface RunningServerHandle {
  app: FastifyInstance;
  port: number;
  host: string;
  dataDir: string;
  localIps: string[];
  stop: () => Promise<void>;
}

export function resolveWebDistPath(explicitDir?: string): string | null {
  const resourcesPath = (process as any).resourcesPath as string | undefined;
  const candidates = [
    explicitDir || '',
    process.env.WEB_DIST_DIR || '',
    resourcesPath ? path.join(resourcesPath, 'web', 'dist') : '',
    path.resolve(__dirname, '../../web/dist'),
    path.resolve(process.cwd(), '../web/dist'),
    path.resolve(process.cwd(), 'packages/web/dist')
  ].filter(Boolean);

  for (const cand of candidates) {
    if (fs.existsSync(path.join(cand, 'index.html'))) {
      return cand;
    }
  }
  return null;
}

export function getLocalIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const localIps: string[] = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        localIps.push(iface.address);
      }
    }
  }
  return localIps;
}

export async function startNextPrintShareServer(opts: ServerBootstrapOptions = {}): Promise<RunningServerHandle> {
  const requestedPort = opts.port ?? parseInt(process.env.PORT || '54321', 10);
  const host = opts.host || process.env.HOST || '0.0.0.0';

  if (opts.dataDir) {
    process.env.NEXTPRINTSHARE_DATA_DIR = opts.dataDir;
  }
  if (opts.cloudflaredPath) {
    process.env.CLOUDFLARED_PATH = opts.cloudflaredPath;
  }
  if (opts.webDistDir) {
    process.env.WEB_DIST_DIR = opts.webDistDir;
  }

  const resolvedDataDir = getDataDir();
  initDatabase(path.join(resolvedDataDir, 'nextprintshare.db'));
  resetStaleProcessingJobs();

  const app = await buildApp({
    uploadDir: path.join(resolvedDataDir, 'uploads')
  });
  if (opts.updaterController) {
    (app as any).updaterController = opts.updaterController;
  }

  const webDistPath = resolveWebDistPath(opts.webDistDir);
  if (webDistPath) {
    console.log(`Menyajikan Web App frontend dari: ${webDistPath}`);
    await app.register(fastifyStatic, {
      root: webDistPath,
      prefix: '/'
    });

    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ipp') || req.url.startsWith('/eSCL')) {
        reply.status(404).send({ success: false, message: 'Endpoint tidak ditemukan' });
      } else {
        reply.sendFile('index.html');
      }
    });
  }

  await app.listen({ port: requestedPort, host });
  const addr = app.server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;
  (app as any).actualPort = actualPort;

  if (opts.enableMdns !== false) {
    startMdnsAnnouncer({ httpPort: actualPort, ippPort: actualPort });
  }

  const settings = getHostSettings();
  if (opts.enableAutoTunnel !== false && settings.tunnel.autoStart && settings.tunnel.provider !== 'none') {
    void TunnelManager.startFromConfig(settings.tunnel, actualPort);
  }

  const stop = async () => {
    stopMdnsAnnouncer();
    await TunnelManager.stopTunnelAsync();
    await app.close();
    closeDatabase();
  };

  return {
    app,
    port: actualPort,
    host,
    dataDir: resolvedDataDir,
    localIps: getLocalIpv4Addresses(),
    stop
  };
}
