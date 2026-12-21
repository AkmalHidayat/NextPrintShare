import { spawn, execFile, ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { TunnelConfig, TunnelStatus } from '@nextprintshare/common';
import path from 'node:path';
import fs from 'node:fs';
import { eventBus } from '../services/events.js';
import { getHostSettings } from '../db/index.js';
import { BridgeReporter } from './bridge-reporter.js';

const execFileAsync = promisify(execFile);

let tunnelProcess: ChildProcess | null = null;
let activeTunnelStatus: TunnelStatus = {
  enabled: false,
  provider: 'none'
};
let startTime: number | null = null;
let intentionalStop = false;
let reconnectTimer: NodeJS.Timeout | null = null;
let reconnectAttempt = 0;
let lastActiveConfig: TunnelConfig | null = null;
let lastActivePort = 54321;

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  if (intentionalStop || !lastActiveConfig || lastActiveConfig.provider === 'none') {
    return;
  }
  if (lastActiveConfig.provider === 'tailscale') {
    return;
  }
  clearReconnectTimer();
  const delayMs = Math.min(30000, 2000 * Math.pow(2, reconnectAttempt));
  reconnectAttempt++;
  const cfg = lastActiveConfig;
  const port = lastActivePort;

  reconnectTimer = setTimeout(() => {
    if (!intentionalStop) {
      void TunnelManager.startFromConfig(cfg, port);
    }
  }, delayMs);
  reconnectTimer.unref();
}

export class TunnelManager {
  static getBinaryPath(): string {
    const isWin = process.platform === 'win32';
    const binName = isWin ? 'cloudflared.exe' : 'cloudflared';

    const resourcesPath = (process as any).resourcesPath as string | undefined;
    const candidates = [
      process.env.CLOUDFLARED_PATH || '',
      resourcesPath ? path.join(resourcesPath, 'server', 'bin', binName) : '',
      path.resolve(process.cwd(), 'packages/server/bin', binName),
      path.resolve(process.cwd(), 'bin', binName),
      path.resolve(__dirname, '../../bin', binName),
      path.resolve(__dirname, '../bin', binName),
      binName
    ].filter(Boolean);

    for (const cand of candidates) {
      if (cand !== binName && fs.existsSync(cand)) {
        return cand;
      }
    }

    return binName;
  }

  static getStatus(): TunnelStatus {
    return {
      ...activeTunnelStatus,
      ...BridgeReporter.getStatus(),
      uptimeSeconds: startTime ? Math.floor((Date.now() - startTime) / 1000) : 0
    };
  }

  private static notifyBridgeIfConfigured(publicUrl?: string, configOverride?: Partial<TunnelConfig>) {
    if (!publicUrl) return;
    let saved: Partial<TunnelConfig> = {};
    try {
      saved = getHostSettings().tunnel;
    } catch {}
    const effective = { ...saved, ...(lastActiveConfig || {}), ...(configOverride || {}) };
    if (effective.bridgeUrl && effective.bridgeUrl.trim()) {
      BridgeReporter.startReporting(effective, publicUrl, () => {
        eventBus.emitEvent('tunnel:updated', this.getStatus());
      });
    }
  }

  static async startCloudflareTunnel(localPort: number, configOverride?: Partial<TunnelConfig>): Promise<TunnelStatus> {
    if (tunnelProcess) {
      return this.getStatus();
    }

    intentionalStop = false;
    lastActiveConfig = {
      ...(configOverride || {}),
      provider: 'cloudflare_quick',
      autoStart: configOverride?.autoStart ?? false,
      allowGuestOnline: configOverride?.allowGuestOnline ?? false
    };
    lastActivePort = localPort;
    clearReconnectTimer();

    const binary = this.getBinaryPath();

    return new Promise((resolve) => {
      try {
        console.log(`[Tunnel] Menjalankan Cloudflare Quick Tunnel menggunakan binary: ${binary}`);
        const proc = spawn(binary, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${localPort}`], {
          windowsHide: true
        });

        tunnelProcess = proc;
        activeTunnelStatus = {
          enabled: true,
          provider: 'cloudflare_quick',
          publicUrl: undefined
        };

        let resolved = false;
        let startTimeout: NodeJS.Timeout | null = null;
        const finish = () => {
          if (startTimeout) {
            clearTimeout(startTimeout);
            startTimeout = null;
          }
          if (!resolved) {
            resolved = true;
            resolve(this.getStatus());
          }
        };

        const onData = (data: Buffer) => {
          if (tunnelProcess !== proc) return;
          const text = data.toString();
          const match = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
          if (match && match[0]) {
            activeTunnelStatus.publicUrl = match[0];
            startTime = Date.now();
            reconnectAttempt = 0;
            console.log(`[Tunnel] Cloudflare Quick Tunnel aktif di: ${activeTunnelStatus.publicUrl}`);
            this.notifyBridgeIfConfigured(activeTunnelStatus.publicUrl, configOverride);
            eventBus.emitEvent('tunnel:updated', this.getStatus());
            finish();
          }
        };

        proc.stdout?.on('data', onData);
        proc.stderr?.on('data', onData);

        proc.on('error', (err) => {
          if (tunnelProcess !== proc) {
            finish();
            return;
          }
          console.warn('[Tunnel] cloudflared binary gagal dijalankan:', err.message);
          activeTunnelStatus = {
            enabled: false,
            provider: 'none',
            lastError: `Gagal menjalankan cloudflared: ${err.message}`
          };
          tunnelProcess = null;
          eventBus.emitEvent('tunnel:updated', this.getStatus());
          finish();
        });

        proc.on('close', () => {
          if (tunnelProcess !== proc) {
            finish();
            return;
          }
          tunnelProcess = null;
          startTime = null;
          activeTunnelStatus = {
            enabled: false,
            provider: 'none'
          };
          void BridgeReporter.stopReporting(false);
          eventBus.emitEvent('tunnel:updated', this.getStatus());
          scheduleReconnect();
          finish();
        });

        startTimeout = setTimeout(finish, 12000);
        startTimeout.unref?.();
      } catch (err: any) {
        activeTunnelStatus = {
          enabled: false,
          provider: 'none',
          lastError: err.message
        };
        resolve(this.getStatus());
      }
    });
  }

  static async startCloudflareNamed(token: string, customPublicUrl?: string): Promise<TunnelStatus> {
    if (!token || !token.trim()) {
      return {
        enabled: false,
        provider: 'none',
        lastError: 'Token Cloudflare Named Tunnel wajib diisi terlebih dahulu.'
      };
    }

    if (tunnelProcess) {
      this.stopTunnel();
    }

    intentionalStop = false;
    lastActiveConfig = {
      provider: 'cloudflare_named',
      autoStart: false,
      namedToken: token.trim(),
      customPublicUrl: customPublicUrl?.trim(),
      allowGuestOnline: false
    };
    clearReconnectTimer();

    const binary = this.getBinaryPath();

    return new Promise((resolve) => {
      try {
        const proc = spawn(binary, ['tunnel', '--no-autoupdate', 'run', '--token', token.trim()], {
          windowsHide: true
        });

        tunnelProcess = proc;
        startTime = Date.now();
        activeTunnelStatus = {
          enabled: true,
          provider: 'cloudflare_named',
          publicUrl: customPublicUrl?.trim() || undefined,
          configuredUrl: customPublicUrl?.trim() || undefined
        };

        let resolved = false;
        let hasConnected = false;
        let startTimeout: NodeJS.Timeout | null = null;
        const finish = () => {
          if (startTimeout) {
            clearTimeout(startTimeout);
            startTimeout = null;
          }
          if (!resolved) {
            resolved = true;
            resolve(this.getStatus());
          }
        };

        const onData = (data: Buffer) => {
          if (tunnelProcess !== proc) return;
          const text = data.toString();
          if (text.includes('Registered tunnel connection') || text.includes('Connection')) {
            hasConnected = true;
            reconnectAttempt = 0;
            eventBus.emitEvent('tunnel:updated', this.getStatus());
            finish();
          }
        };

        proc.stdout?.on('data', onData);
        proc.stderr?.on('data', onData);

        proc.on('error', (err) => {
          if (tunnelProcess !== proc) {
            finish();
            return;
          }
          tunnelProcess = null;
          startTime = null;
          activeTunnelStatus = {
            enabled: false,
            provider: 'none',
            lastError: `Gagal menjalankan Cloudflare Named Tunnel: ${err.message}`
          };
          eventBus.emitEvent('tunnel:updated', this.getStatus());
          finish();
        });

        proc.on('close', (code) => {
          if (tunnelProcess !== proc) {
            finish();
            return;
          }
          tunnelProcess = null;
          startTime = null;
          if (code && code !== 0 && !hasConnected) {
            activeTunnelStatus = {
              enabled: false,
              provider: 'none',
              lastError: `Cloudflare Named Tunnel berhenti dengan kode ${code}. Periksa token Anda.`
            };
          } else {
            activeTunnelStatus = { enabled: false, provider: 'none' };
          }
          void BridgeReporter.stopReporting(false);
          eventBus.emitEvent('tunnel:updated', this.getStatus());
          if (!intentionalStop && (hasConnected || code === 0)) {
            scheduleReconnect();
          }
          finish();
        });

        startTimeout = setTimeout(finish, 4000);
        startTimeout.unref?.();
      } catch (err: any) {
        activeTunnelStatus = {
          enabled: false,
          provider: 'none',
          lastError: err.message
        };
        resolve(this.getStatus());
      }
    });
  }

  static async startTailscaleFunnel(localPort: number): Promise<TunnelStatus> {
    intentionalStop = false;
    lastActiveConfig = { provider: 'tailscale', autoStart: false, allowGuestOnline: false };
    lastActivePort = localPort;
    clearReconnectTimer();

    try {
      await execFileAsync('tailscale', ['funnel', '--bg', String(localPort)], {
        timeout: 15000,
        windowsHide: true
      });

      const { stdout } = await execFileAsync('tailscale', ['status', '--json'], {
        timeout: 10000,
        windowsHide: true
      });
      const parsed = JSON.parse(stdout);
      const dnsName = String(parsed?.Self?.DNSName || '').replace(/\.$/, '');

      startTime = Date.now();
      activeTunnelStatus = {
        enabled: true,
        provider: 'tailscale',
        publicUrl: dnsName ? `https://${dnsName}` : undefined
      };
      eventBus.emitEvent('tunnel:updated', this.getStatus());
      return this.getStatus();
    } catch (err: any) {
      activeTunnelStatus = {
        enabled: false,
        provider: 'none',
        lastError: `Tailscale Funnel belum siap atau CLI tailscale belum terpasang (${err.message}).`
      };
      eventBus.emitEvent('tunnel:updated', this.getStatus());
      return this.getStatus();
    }
  }

  static async startFromConfig(config: TunnelConfig, localPort: number): Promise<TunnelStatus> {
    lastActiveConfig = config;
    lastActivePort = localPort;
    if (config.provider === 'cloudflare_named') {
      const st = await this.startCloudflareNamed(config.namedToken || '', config.customPublicUrl);
      if (st.publicUrl) this.notifyBridgeIfConfigured(st.publicUrl, config);
      return st;
    }
    if (config.provider === 'tailscale') {
      const st = await this.startTailscaleFunnel(localPort);
      if (st.publicUrl) this.notifyBridgeIfConfigured(st.publicUrl, config);
      return st;
    }
    return this.startCloudflareTunnel(localPort, config);
  }

  static async stopTunnelAsync(): Promise<TunnelStatus> {
    const bridgeStop = BridgeReporter.stopReporting(true);
    const status = this.stopTunnel(false);
    await bridgeStop;
    return status;
  }

  static stopTunnel(notifyBridge = true): TunnelStatus {
    intentionalStop = true;
    clearReconnectTimer();
    reconnectAttempt = 0;

    if (notifyBridge) {
      void BridgeReporter.stopReporting(true);
    }

    const previousProvider = activeTunnelStatus.provider;
    if (tunnelProcess) {
      try {
        tunnelProcess.kill();
      } catch {}
      tunnelProcess = null;
      startTime = null;
    }

    if (previousProvider === 'tailscale') {
      execFile('tailscale', ['funnel', 'reset'], { windowsHide: true }, () => {});
    }

    activeTunnelStatus = {
      enabled: false,
      provider: 'none'
    };
    eventBus.emitEvent('tunnel:updated', this.getStatus());
    return this.getStatus();
  }
}
