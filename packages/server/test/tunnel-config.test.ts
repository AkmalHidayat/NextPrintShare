import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { FastifyInstance } from 'fastify';
import { closeDatabase, initDatabase, resolveServerVersion } from '../src/db/index.js';
import { MockPrinterService } from '../src/hal/printers/mock.js';
import { MockScannerService } from '../src/hal/scanners/mock.js';
import { BridgeReporter } from '../src/tunnel/bridge-reporter.js';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';

describe('Wave 1 & 2: Tunnel Config Persistence & Online Guest Policy', () => {
  let app: FastifyInstance;
  const testDbPath = path.resolve(process.cwd(), 'test-tunnel-cfg.db');

  beforeEach(async () => {
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
    initDatabase(testDbPath);
    app = await buildApp({
      printerService: new MockPrinterService(),
      scannerService: new MockScannerService(),
      jwtSecret: 'test-secret-tunnel-cfg'
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    closeDatabase();
    if (fs.existsSync(testDbPath)) {
      try { fs.unlinkSync(testDbPath); } catch {}
    }
  });

  it('should persist tunnel configuration safely and mask namedToken in status response', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const saveRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/tunnel/config',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        provider: 'cloudflare_named',
        autoStart: false,
        namedToken: 'secret-cf-token-value',
        customPublicUrl: 'https://print.contoh.id',
        allowGuestOnline: false
      }
    });
    expect(saveRes.statusCode).toBe(200);

    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/v1/tunnel/status',
      headers: { authorization: `Bearer ${token}` }
    });
    expect(statusRes.statusCode).toBe(200);
    const body = JSON.parse(statusRes.body);
    expect(body.config.provider).toBe('cloudflare_named');
    expect(body.config.customPublicUrl).toBe('https://print.contoh.id');
    expect(body.config.hasNamedToken).toBe(true);
    expect(body.config.namedToken).toBeUndefined();
  });

  it('should block guest user accessing print/scan via public tunnel headers when allowGuestOnline is false', async () => {
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const adminToken = JSON.parse(adminLogin.body).token;

    await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { username: 'tamu_online', password: 'password123', displayName: 'Tamu Online', role: 'guest' }
    });

    const guestLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'tamu_online', password: 'password123' }
    });
    const guestToken = JSON.parse(guestLogin.body).token;

    const scanOnline = await app.inject({
      method: 'POST',
      url: '/api/v1/scanners/mock-scanner-1/scan',
      headers: {
        authorization: `Bearer ${guestToken}`,
        'cf-connecting-ip': '198.51.100.10'
      },
      payload: { resolutionDpi: 150, colorMode: 'color', outputFormat: 'pdf' }
    });
    expect(scanOnline.statusCode).toBe(403);
    expect(JSON.parse(scanOnline.body).message).toContain('jaringan lokal');
  });

  it('should persist and mask bridgeSecret while syncing Host URL to mock Wasmer Bridge', async () => {
    const loginRes = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    const { token } = JSON.parse(loginRes.body);

    const received: Array<{ url: string; secret?: string; body: any }> = [];
    const mockBridge = http.createServer((req, res) => {
      let raw = '';
      req.on('data', chunk => {
        raw += chunk;
      });
      req.on('end', () => {
        received.push({
          url: req.url || '',
          secret: req.headers['x-bridge-secret'] as string | undefined,
          body: raw ? JSON.parse(raw) : {}
        });
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ success: true }));
      });
    });

    await new Promise<void>(resolve => mockBridge.listen(0, '127.0.0.1', resolve));
    const port = (mockBridge.address() as any).port;
    const bridgeUrl = `http://127.0.0.1:${port}`;

    try {
      const saveRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/tunnel/config',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          provider: 'cloudflare_quick',
          bridgeUrl,
          bridgeSecret: 'my-secret-bridge-key',
          bridgeHostId: 'toko-1',
          bridgeHostName: 'PC Kasir'
        }
      });
      expect(saveRes.statusCode).toBe(200);
      const savedJson = JSON.parse(saveRes.body);
      expect(savedJson.config.hasBridgeSecret).toBe(true);
      expect(savedJson.config.bridgeSecret).toBeUndefined();

      const sysRes = await app.inject({
        method: 'GET',
        url: '/api/v1/system/settings',
        headers: { authorization: `Bearer ${token}` }
      });
      expect(sysRes.statusCode).toBe(200);
      const sysJson = JSON.parse(sysRes.body);
      expect(sysJson.settings.tunnel.hasBridgeSecret).toBe(true);
      expect(sysJson.settings.tunnel.bridgeSecret).toBeUndefined();

      const ok = await BridgeReporter.syncOnce(
        {
          provider: 'cloudflare_quick',
          autoStart: false,
          allowGuestOnline: false,
          bridgeUrl,
          bridgeSecret: 'my-secret-bridge-key',
          bridgeHostId: 'toko-1',
          bridgeHostName: 'PC Kasir'
        },
        'https://demo-unit.trycloudflare.com'
      );
      expect(ok).toBe(true);
      expect(BridgeReporter.getStatus().bridgeSynced).toBe(true);
      expect(BridgeReporter.getStatus().bridgePermanentUrl).toBe(`${bridgeUrl}/?host=toko-1`);
      expect(received[0]).toEqual({
        url: '/api/bridge/register',
        secret: 'my-secret-bridge-key',
        body: {
          hostId: 'toko-1',
          hostName: 'PC Kasir',
          tunnelUrl: 'https://demo-unit.trycloudflare.com',
          version: resolveServerVersion()
        }
      });

      await BridgeReporter.stopReporting(true);
      expect(received[1].url).toBe('/api/bridge/offline');
      expect(received[1].body).toEqual({ hostId: 'toko-1' });
    } finally {
      mockBridge.close();
    }
  });
});
