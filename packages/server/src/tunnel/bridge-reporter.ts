import os from 'node:os';
import { TunnelConfig } from '@nextprintshare/common';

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

function clearHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

export class BridgeReporter {
  static normalizeBridgeUrl(rawUrl?: string): string | null {
    const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed) return null;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return null;
      }
      return parsed.origin;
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
          version: '2.0.0'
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
    clearHeartbeat();
    const bridgeUrl = this.normalizeBridgeUrl(config.bridgeUrl);
    if (!bridgeUrl || !tunnelUrl) {
      state = { bridgeSynced: false };
      return;
    }

    void this.syncOnce(config, tunnelUrl, onStatusChange);

    heartbeatTimer = setInterval(() => {
      void this.syncOnce(config, tunnelUrl, onStatusChange);
    }, HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();
  }

  static async stopReporting(notifyOffline: boolean = true, onStatusChange?: () => void): Promise<void> {
    clearHeartbeat();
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
