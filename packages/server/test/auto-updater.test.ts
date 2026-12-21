import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.js';
import { closeDatabase, initDatabase } from '../src/db/index.js';
import { HostUpdaterController, HostUpdateState } from '../src/bootstrap.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf-8'));
const CURRENT_VERSION: string = serverPkg.version;

describe('System Auto-Update API & Version Sync', () => {
  let tmpDir: string;
  let app: any;
  let adminToken: string;
  let userToken: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nps-updater-test-'));
    initDatabase(path.join(tmpDir, 'test.db'));
    app = await buildApp({ uploadDir: path.join(tmpDir, 'uploads') });

    const adminLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'admin', password: 'admin' }
    });
    adminToken = adminLogin.json().token;

    const createUser = await app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: { username: 'staff', password: 'password123', displayName: 'Staff User', role: 'user' }
    });
    expect(createUser.statusCode).toBe(200);

    const userLogin = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'staff', password: 'password123' }
    });
    userToken = userLogin.json().token;
  });

  afterAll(async () => {
    await app.close();
    closeDatabase();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('melaporkan versi package.json saat ini dan fallback update state saat tanpa Host Desktop wrapper', async () => {
    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/v1/system/status',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().system.version).toBe(CURRENT_VERSION);

    const updRes = await app.inject({
      method: 'GET',
      url: '/api/v1/system/update',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(updRes.statusCode).toBe(200);
    expect(updRes.json().update.supported).toBe(false);
    expect(updRes.json().update.currentVersion).toBe(CURRENT_VERSION);
  });

  it('menolak akses non-admin ke endpoint pembaruan sistem', async () => {
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/v1/system/update',
      headers: { Authorization: `Bearer ${userToken}` }
    });
    expect(getRes.statusCode).toBe(403);

    const checkRes = await app.inject({
      method: 'POST',
      url: '/api/v1/system/update/check',
      headers: { Authorization: `Bearer ${userToken}` },
      payload: {}
    });
    expect(checkRes.statusCode).toBe(403);
  });

  it('mendukung cek pembaruan, toggle autoUpdate, dan install ketika updaterController terpasang', async () => {
    let installTriggered = false;
    const mockState: HostUpdateState = {
      supported: true,
      status: 'downloaded',
      currentVersion: '2.1.0',
      latestVersion: '2.2.0',
      progress: 100,
      autoUpdate: true,
      lastCheckedAt: '2026-12-17T03:00:00.000Z',
      error: null,
      releaseUrl: 'https://github.com/AkmalHidayat/NextPrintShare/releases'
    };

    const controller: HostUpdaterController = {
      getState: () => ({ ...mockState }),
      checkNow: async () => ({ ...mockState }),
      setAutoUpdate: (enabled: boolean) => {
        mockState.autoUpdate = enabled;
        return { ...mockState };
      },
      installNow: async () => {
        installTriggered = true;
        return true;
      }
    };

    app.updaterController = controller;

    const settingsRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/system/update/settings',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: { autoUpdate: false }
    });
    expect(settingsRes.statusCode).toBe(200);
    expect(settingsRes.json().update.autoUpdate).toBe(false);

    const checkRes = await app.inject({
      method: 'POST',
      url: '/api/v1/system/update/check',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: {}
    });
    expect(checkRes.statusCode).toBe(200);
    expect(checkRes.json().update.latestVersion).toBe('2.2.0');

    const installRes = await app.inject({
      method: 'POST',
      url: '/api/v1/system/update/install',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: {}
    });
    expect(installRes.statusCode).toBe(200);

    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(installTriggered).toBe(true);
  });
});
