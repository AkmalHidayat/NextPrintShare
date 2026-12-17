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
}

let apiBaseUrl = '';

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
  try {
    const res = await fetch(`/api/bridge/resolve?host=${encodeURIComponent(targetHost)}`, {
      cache: 'no-store'
    });
    const data = (await res.json()) as BridgeResolveResult;
    if (res.ok && data.online && data.tunnelUrl) {
      setApiBaseUrl(data.tunnelUrl);
    } else {
      setApiBaseUrl('');
    }
    return data;
  } catch (err: any) {
    setApiBaseUrl('');
    return {
      online: false,
      hostId: targetHost,
      error: err?.message || 'Gagal menghubungi Wasmer Bridge.'
    };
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

export async function apiFetch<T = any>(
  url: string,
  options: RequestInit = {},
  onUnauthorized?: () => void
): Promise<T> {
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

  if (res.status === 401 && onUnauthorized && !url.includes('/auth/login') && !url.includes('/pairing/verify')) {
    onUnauthorized();
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export interface RawFetchResult {
  ok: boolean;
  status: number;
  contentType: string;
  headers: Headers;
  blob?: Blob;
  json?: any;
}

export async function apiFetchRaw(url: string, options: RequestInit = {}): Promise<RawFetchResult> {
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

  const connect = () => {
    if (closed) return;
    const current = new EventSource(resolveApiUrl(`/api/v1/events?token=${encodeURIComponent(token)}`));
    es = current;

    current.onopen = () => {
      onStatusChange?.(true);
    };

    current.onerror = () => {
      onStatusChange?.(false);
      if (closed || !isBridgeMode()) return;
      if (retryTimer) return;
      current.close();
      retryTimer = setTimeout(async () => {
        retryTimer = null;
        if (closed) return;
        const resolved = await resolveBridgeHost();
        if (!closed && resolved.online && resolved.tunnelUrl) {
          connect();
        }
      }, 5000);
    };

    for (const type of eventTypes) {
      current.addEventListener(type, (ev: MessageEvent) => {
        if (type === 'connected') {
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
