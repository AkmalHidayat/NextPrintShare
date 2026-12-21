import os from 'node:os';
import { TunnelConfig } from '@nextprintshare/common';
import { resolveServerVersion } from '../db/index.js';

export interface BridgeReporterStatus {
  bridgeSynced: boolean;
  bridgeLastSyncAt?: string;
  bridgeLastError?: string;
  bridgePermanentUrl?: string;
}

const HEARTBEAT_INTERVAL_MS = 60_000;

let state: BridgeReporterStatus = {
  bridgeSynced: false
};
let activeBridgeUrl: string | undefined;
let activeBridgeSecret: string | undefined;
let activeHostId = 'default';
let heartbeatTimer: NodeJS.Timeout | null = null;
let retryTimer: NodeJS.Timeout | null = null;
let reportingGeneration = 0;

function clearTimers() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

export class BridgeReporter {
  static normalizeBridgeUrl(rawUrl?: string): string | null {
    const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      const host = parsed.hostname.toLowerCase();
      // Block cloud metadata / link-local / unspecified addresses
      if (
        host.startsWith('169.254.') ||
        host === '0.0.0.0' ||
        host === '[::]' ||
        host.startsWith('[fe80:')
      ) {
        return null;
      }
      const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
      if (parsed.protocol === 'https:') {
        return parsed.origin;
      }
      if (parsed.protocol === 'http:' && isLocal) {
        return parsed.origin;
      }
      return null;
    } catch {
      return null;
    }
  }

  static getStatus(): BridgeReporterStatus {
    return { ...state };
  }

  static async syncOnce(
    config: Partial<TunnelConfig>,
    tunnelUrl: string,
    onStatusChange?: () => void
  ): Promise<boolean> {
    const bridgeUrl = this.normalizeBridgeUrl(config.bridgeUrl);
    if (!bridgeUrl || !tunnelUrl) {
      return false;
    }

    const hostId = (config.bridgeHostId || 'default').trim() || 'default';
    const hostName = (config.bridgeHostName || os.hostname() || 'NextPrintShare Host').trim();
    const secret = (config.bridgeSecret || '').trim();

    activeBridgeUrl = bridgeUrl;
    activeBridgeSecret = secret;
    activeHostId = hostId;

    try {
      const response = await fetch(`${bridgeUrl}/api/bridge/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Secret': secret
        },
        body: JSON.stringify({
          hostId,
          hostName,
          tunnelUrl: tunnelUrl.trim(),
          version: resolveServerVersion()
        }),
        signal: AbortSignal.timeout(10_000)
      });

      const bodyText = await response.text();
      let parsed: any = null;
      try {
        parsed = JSON.parse(bodyText);
      } catch {}

      if (!response.ok || (parsed && parsed.success === false)) {
        const msg = parsed?.message || `HTTP ${response.status}`;
        state = {
          bridgeSynced: false,
          bridgeLastSyncAt: state.bridgeLastSyncAt,
          bridgeLastError: `Sinkronisasi Wasmer Bridge gagal: ${msg}`,
          bridgePermanentUrl: bridgeUrl
        };
        onStatusChange?.();
        return false;
      }

      const permanentUrl =
        hostId === 'default' ? bridgeUrl : `${bridgeUrl}/?host=${encodeURIComponent(hostId)}`;

      state = {
        bridgeSynced: true,
        bridgeLastSyncAt: new Date().toISOString(),
        bridgeLastError: undefined,
        bridgePermanentUrl: permanentUrl
      };
      onStatusChange?.();
      return true;
    } catch (err: any) {
      state = {
        bridgeSynced: false,
        bridgeLastSyncAt: state.bridgeLastSyncAt,
        bridgeLastError: `Tidak dapat menjangkau Wasmer Bridge: ${err?.message || String(err)}`,
        bridgePermanentUrl: bridgeUrl
      };
      onStatusChange?.();
      return false;
    }
  }

  static startReporting(config: Partial<TunnelConfig>, tunnelUrl: string, onStatusChange?: () => void): void {
    clearTimers();
    const gen = ++reportingGeneration;
    const bridgeUrl = this.normalizeBridgeUrl(config.bridgeUrl);
    if (!bridgeUrl || !tunnelUrl) {
      state = { bridgeSynced: false };
      return;
    }

    const attemptStartupSync = async (attempt: number) => {
      if (gen !== reportingGeneration) return;
      const ok = await this.syncOnce(config, tunnelUrl, onStatusChange);
      if (!ok && attempt < 2 && gen === reportingGeneration) {
        const delayMs = 2000 * Math.pow(2, attempt);
        retryTimer = setTimeout(() => {
          void attemptStartupSync(attempt + 1);
        }, delayMs);
        retryTimer.unref?.();
      }
    };

    void attemptStartupSync(0);

    heartbeatTimer = setInterval(() => {
      void this.syncOnce(config, tunnelUrl, onStatusChange);
    }, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();
  }

  static async stopReporting(notifyOffline: boolean = true, onStatusChange?: () => void): Promise<void> {
    reportingGeneration++;
    clearTimers();
    const prevBridgeUrl = activeBridgeUrl;
    const prevSecret = activeBridgeSecret;
    const prevHostId = activeHostId;

    state = {
      bridgeSynced: false,
      bridgeLastSyncAt: state.bridgeLastSyncAt,
      bridgePermanentUrl: prevBridgeUrl
    };
    onStatusChange?.();

    if (notifyOffline && prevBridgeUrl) {
      try {
        await fetch(`${prevBridgeUrl}/api/bridge/offline`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Bridge-Secret': prevSecret || ''
          },
          body: JSON.stringify({ hostId: prevHostId }),
          signal: AbortSignal.timeout(3000)
        });
      } catch {
        // best-effort offline notice
      }
    }
  }
}
