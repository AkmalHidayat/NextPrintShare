const TOKEN_KEY = 'token';

export interface BridgeResolveResult {
  success?: boolean;
  bridge?: boolean;
  hostId?: string;
  hostName?: string;
  online: boolean;
  tunnelUrl?: string | null;
  lastSeenAt?: string | null;
  staleSeconds?: number;
  error?: string;
  message?: string;
}

let apiBaseUrl = '';
let globalUnauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  globalUnauthorizedHandler = handler;
}

export function isBridgeMode(): boolean {
  return Boolean((window as any).__NPS_BRIDGE__?.enabled);
}

export function getBridgeDefaultHostId(): string {
  const params = new URLSearchParams(window.location.search);
  return params.get('host') || (window as any).__NPS_BRIDGE__?.defaultHostId || 'default';
}

export function getApiBaseUrl(): string {
  return apiBaseUrl;
}

export function setApiBaseUrl(url: string): void {
  apiBaseUrl = String(url || '').trim().replace(/\/+$/, '');
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  if (!apiBaseUrl) {
    return path;
  }
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${apiBaseUrl}${normalizedPath}`;
}

export async function resolveBridgeHost(hostId?: string): Promise<BridgeResolveResult> {
  const targetHost = (hostId || getBridgeDefaultHostId()).trim() || 'default';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`/api/bridge/resolve?host=${encodeURIComponent(targetHost)}`, {
      cache: 'no-store',
      signal: controller.signal
    });
    const rawText = await res.text();
    let data: BridgeResolveResult | null = null;
    try {
      data = rawText ? (JSON.parse(rawText) as BridgeResolveResult) : null;
    } catch {
      data = null;
    }

    if (res.ok && data && data.online && data.tunnelUrl) {
      setApiBaseUrl(data.tunnelUrl);
      return data;
    }

    setApiBaseUrl('');
    return {
      ...(data || {}),
      online: false,
      hostId: data?.hostId || targetHost,
      error:
        data?.error ||
        data?.message ||
        (res.status === 503
          ? 'Layanan Wasmer Bridge sedang sibuk atau sementara tidak tersedia (503).'
          : !res.ok
            ? `Bridge merespons status HTTP ${res.status}.`
            : undefined)
    };
  } catch (err: any) {
    setApiBaseUrl('');
    const isTimeout = err?.name === 'AbortError';
    return {
      online: false,
      hostId: targetHost,
      error: isTimeout
        ? 'Waktu koneksi ke Wasmer Bridge habis (timeout).'
        : err?.message || 'Gagal menghubungi Wasmer Bridge.'
    };
  } finally {
    clearTimeout(timer);
  }
}

export function getTokenStorageKey(): string {
  if (isBridgeMode()) {
    const hostId = getBridgeDefaultHostId();
    if (hostId && hostId !== 'default') {
      return `token_${hostId}`;
    }
  }
  return TOKEN_KEY;
}

export function getToken(): string {
  return localStorage.getItem(getTokenStorageKey()) || '';
}

export function setStoredToken(token: string): void {
  const key = getTokenStorageKey();
  if (token) {
    localStorage.setItem(key, token);
  } else {
    localStorage.removeItem(key);
  }
}

async function ensureBridgeTarget(url: string): Promise<void> {
  if (!isBridgeMode()) return;
  if (/^https?:\/\//i.test(url)) return;
  if (!url.startsWith('/api/v1/')) return;
  if (apiBaseUrl) return;
  const resolved = await resolveBridgeHost();
  if (!resolved.online || !resolved.tunnelUrl) {
    throw new Error(resolved.error || 'PC Host sedang offline. Tidak dapat menghubungi server host.');
  }
}

function handlePossibleUnauthorized(status: number, url: string, onUnauthorized?: () => void): void {
  if (status === 401 && !url.includes('/auth/login') && !url.includes('/pairing/verify')) {
    const cb = onUnauthorized || globalUnauthorizedHandler;
    cb?.();
  }
}

export async function apiFetch<T = any>(
  url: string,
  options: RequestInit = {},
  onUnauthorized?: () => void
): Promise<T> {
  await ensureBridgeTarget(url);

  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>)
  };

  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  if (options.body && !(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(resolveApiUrl(url), { ...options, headers });
  } catch (networkErr) {
    if (isBridgeMode()) {
      const resolved = await resolveBridgeHost();
      if (resolved.online && resolved.tunnelUrl) {
        res = await fetch(resolveApiUrl(url), { ...options, headers });
      } else {
        throw networkErr;
      }
    } else {
      throw networkErr;
    }
  }

  if (isBridgeMode() && [502, 503, 521, 522, 524, 530].includes(res.status)) {
    const resolved = await resolveBridgeHost();
    if (resolved.online && resolved.tunnelUrl) {
      res = await fetch(resolveApiUrl(url), { ...options, headers });
    }
  }

  handlePossibleUnauthorized(res.status, url, onUnauthorized);

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  const text = await res.text();
  if (!res.ok) {
    return {
      success: false,
      message: `Server merespons HTTP ${res.status}.`
    } as unknown as T;
  }
  return text as unknown as T;
}

export interface RawFetchResult {
  ok: boolean;
  status: number;
  contentType: string;
  headers: Headers;
  blob?: Blob;
  json?: any;
}

export async function apiFetchRaw(
  url: string,
  options: RequestInit = {},
  onUnauthorized?: () => void
): Promise<RawFetchResult> {
  await ensureBridgeTarget(url);

  const token = getToken();
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>)
  };

  if (token && !headers.Authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(resolveApiUrl(url), { ...options, headers });
  } catch (networkErr) {
    if (isBridgeMode()) {
      const resolved = await resolveBridgeHost();
      if (resolved.online && resolved.tunnelUrl) {
        res = await fetch(resolveApiUrl(url), { ...options, headers });
      } else {
        throw networkErr;
      }
    } else {
      throw networkErr;
    }
  }

  if (isBridgeMode() && [502, 503, 521, 522, 524, 530].includes(res.status)) {
    const resolved = await resolveBridgeHost();
    if (resolved.online && resolved.tunnelUrl) {
      res = await fetch(resolveApiUrl(url), { ...options, headers });
    }
  }

  handlePossibleUnauthorized(res.status, url, onUnauthorized);

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const json = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, contentType, headers: res.headers, json };
  }

  const blob = await res.blob();
  return { ok: res.ok, status: res.status, contentType, headers: res.headers, blob };
}

export function withTokenQuery(url: string): string {
  const fullUrl = resolveApiUrl(url);
  const token = getToken();
  if (!token) return fullUrl;
  const sep = fullUrl.includes('?') ? '&' : '?';
  return `${fullUrl}${sep}token=${encodeURIComponent(token)}`;
}

export function subscribeEvents(
  token: string,
  onEvent: (type: string, data: any) => void,
  onStatusChange?: (connected: boolean) => void
): () => void {
  if (!token || typeof EventSource === 'undefined') {
    return () => {};
  }

  let closed = false;
  let es: EventSource | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDelayMs = 5000;
  let consecutiveErrors = 0;

  const eventTypes = [
    'connected',
    'job:created',
    'job:updated',
    'scan:created',
    'printer:updated',
    'scanner:updated',
    'tunnel:updated',
    'approval:needed',
    'settings:updated'
  ];

  const checkTokenStillValid = async (): Promise<boolean> => {
    try {
      const target = resolveApiUrl('/api/v1/auth/me');
      if (isBridgeMode() && !apiBaseUrl) return true;
      const res = await fetch(target, {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store'
      });
      if (res.status === 401) {
        closed = true;
        es?.close();
        globalUnauthorizedHandler?.();
        return false;
      }
    } catch {
      // Network error; let reconnect proceed
    }
    return true;
  };

  const scheduleBridgeReconnect = () => {
    if (closed || retryTimer) return;
    const delay = retryDelayMs;
    retryDelayMs = Math.min(30000, Math.round(retryDelayMs * 1.8));
    retryTimer = setTimeout(async () => {
      retryTimer = null;
      if (closed) return;
      const resolved = await resolveBridgeHost();
      if (closed) return;
      if (resolved.online && resolved.tunnelUrl) {
        const valid = await checkTokenStillValid();
        if (!closed && valid) {
          connect();
        }
      } else {
        scheduleBridgeReconnect();
      }
    }, delay);
  };

  const connect = () => {
    if (closed) return;
    if (isBridgeMode() && !apiBaseUrl) {
      scheduleBridgeReconnect();
      return;
    }

    const current = new EventSource(resolveApiUrl(`/api/v1/events?token=${encodeURIComponent(token)}`));
    es = current;

    current.onopen = () => {
      retryDelayMs = 5000;
      consecutiveErrors = 0;
      onStatusChange?.(true);
    };

    current.onerror = () => {
      onStatusChange?.(false);
      if (closed) return;
      consecutiveErrors++;

      if (isBridgeMode()) {
        current.close();
        scheduleBridgeReconnect();
        return;
      }

      if (consecutiveErrors >= 2) {
        void checkTokenStillValid();
      }
    };

    for (const type of eventTypes) {
      current.addEventListener(type, (ev: MessageEvent) => {
        if (type === 'connected') {
          retryDelayMs = 5000;
          consecutiveErrors = 0;
          onStatusChange?.(true);
          return;
        }
        try {
          onEvent(type, JSON.parse(ev.data));
        } catch {
          onEvent(type, ev.data);
        }
      });
    }
  };

  connect();

  return () => {
    closed = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    onStatusChange?.(false);
    es?.close();
  };
}
