import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, WifiOff } from 'lucide-react';
import { ThemeProvider } from './context/ThemeContext';
import { I18nProvider, useI18n } from './context/I18nContext';
import { ToastProvider, useToast } from './components/Toast';
import { Layout, NavTab } from './components/Layout';
import { PairingModal } from './components/PairingModal';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { LoginPage } from './pages/LoginPage';
import { PrintPage } from './pages/PrintPage';
import { ScanPage } from './pages/ScanPage';
import { QueuePage } from './pages/QueuePage';
import { AdminPage } from './pages/AdminPage';
import { Printer, Quota, TunnelStatus, UserProfile } from './types';
import {
  apiFetch,
  BridgeResolveResult,
  getToken,
  isBridgeMode,
  resolveBridgeHost,
  setStoredToken,
  setUnauthorizedHandler,
  subscribeEvents
} from './services/api';

function MainShell() {
  const { showToast } = useToast();
  const { t } = useI18n();
  const [bridgeActive] = useState<boolean>(() => isBridgeMode());
  const [bridgeChecking, setBridgeChecking] = useState<boolean>(() => isBridgeMode());
  const [bridgeStatus, setBridgeStatus] = useState<BridgeResolveResult | null>(null);
  const [token, setToken] = useState<string>(() => getToken());
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(() => Boolean(getToken()));
  const [quota, setQuota] = useState<Quota | null>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('print');

  const [printers, setPrinters] = useState<Printer[]>([]);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [tunnel, setTunnel] = useState<TunnelStatus>({ enabled: false, provider: 'none' });
  const [sseConnected, setSseConnected] = useState(false);
  const [queueRefreshTick, setQueueRefreshTick] = useState(0);
  const [scanRefreshTick, setScanRefreshTick] = useState(0);
  const [activeQueueCount, setActiveQueueCount] = useState(0);
  const [appVersion, setAppVersion] = useState('2.1.0');

  const [pairingData, setPairingData] = useState<{ pinCode: string; qrToken: string; expiresAt: string } | null>(null);
  const [showChangePassword, setShowChangePassword] = useState(false);

  const handleLogout = useCallback(() => {
    setStoredToken('');
    setToken('');
    setUser(null);
    setQuota(null);
    setPrinters([]);
    setSseConnected(false);
    setAuthLoading(false);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(handleLogout);
    return () => setUnauthorizedHandler(null);
  }, [handleLogout]);

  const fetchPrinters = useCallback(async (forceRefresh = false) => {
    setLoadingPrinters(true);
    try {
      const data = await apiFetch(`/api/v1/printers${forceRefresh ? '?refresh=1' : ''}`, {}, handleLogout);
      if (data.success && Array.isArray(data.printers)) {
        setPrinters(data.printers);
      }
    } catch {
      // handled cleanly
    } finally {
      setLoadingPrinters(false);
    }
  }, [handleLogout]);

  const fetchActiveQueueCount = useCallback(async () => {
    try {
      const data = await apiFetch('/api/v1/jobs/print?status=active&limit=50', {}, handleLogout);
      if (data.success && Array.isArray(data.jobs)) {
        setActiveQueueCount(data.jobs.length);
      }
    } catch {}
  }, [handleLogout]);

  const fetchMe = useCallback(async () => {
    try {
      const data = await apiFetch('/api/v1/auth/me', {}, handleLogout);
      if (data.success) {
        setUser(data.user);
        setQuota(data.quota);
      }
    } catch {
      // handled by 401 callback or offline state
    } finally {
      setAuthLoading(false);
    }
  }, [handleLogout]);

  const fetchTunnelStatus = useCallback(async () => {
    try {
      const data = await apiFetch('/api/v1/tunnel/status', {}, handleLogout);
      if (data.success && data.tunnel) {
        setTunnel(data.tunnel);
      }
    } catch {}
  }, [handleLogout]);

  const fetchSystemVersion = useCallback(async () => {
    try {
      const data = await apiFetch('/api/v1/system/status', {}, handleLogout);
      if (data.success && data.system?.version) {
        setAppVersion(String(data.system.version));
      }
    } catch {}
  }, [handleLogout]);

  const checkBridgeConnection = useCallback(async (silent = false) => {
    if (!bridgeActive) return;
    if (!silent) setBridgeChecking(true);
    const res = await resolveBridgeHost();
    setBridgeStatus(res);
    setBridgeChecking(false);
  }, [bridgeActive]);

  useEffect(() => {
    if (!bridgeActive) return;
    void checkBridgeConnection(false);
  }, [bridgeActive, checkBridgeConnection]);

  useEffect(() => {
    if (!bridgeActive || (bridgeStatus?.online && bridgeStatus?.tunnelUrl)) return;
    const timer = setInterval(() => {
      void checkBridgeConnection(true);
    }, 15000);
    return () => clearInterval(timer);
  }, [bridgeActive, bridgeStatus?.online, bridgeStatus?.tunnelUrl, checkBridgeConnection]);

  const bridgeReady = !bridgeActive || Boolean(bridgeStatus?.online && bridgeStatus?.tunnelUrl);

  useEffect(() => {
    if (!token || !bridgeReady) {
      if (!token) setAuthLoading(false);
      return;
    }
    if (!user) {
      setAuthLoading(true);
    }
    void fetchMe();
    void fetchPrinters();
    void fetchTunnelStatus();
    void fetchActiveQueueCount();
    void fetchSystemVersion();

    const unsub = subscribeEvents(
      token,
      (type, payload) => {
        if (type === 'job:created' || type === 'job:updated') {
          setQueueRefreshTick(tick => tick + 1);
          void fetchMe();
          void fetchActiveQueueCount();
        } else if (type === 'scan:created' || type === 'scanner:updated') {
          setScanRefreshTick(tick => tick + 1);
        } else if (type === 'printer:updated') {
          void fetchPrinters(true);
        } else if (type === 'tunnel:updated') {
          setTunnel(payload);
        } else if (type === 'approval:needed') {
          setQueueRefreshTick(tick => tick + 1);
          void fetchActiveQueueCount();
          showToast('info', `Permintaan cetak tamu menunggu persetujuan: ${payload?.file_name || ''}`);
        }
      },
      setSseConnected
    );

    return unsub;
  }, [token, bridgeReady, fetchMe, fetchPrinters, fetchTunnelStatus, fetchActiveQueueCount, fetchSystemVersion, showToast]);

  const handleGeneratePairing = async () => {
    try {
      const data = await apiFetch('/api/v1/pairing/create', { method: 'POST' }, handleLogout);
      if (data.success) {
        setPairingData({ pinCode: data.pinCode, qrToken: data.qrToken, expiresAt: data.expiresAt });
      } else {
        showToast('error', data.message || 'Gagal membuat kode pairing.');
      }
    } catch {
      showToast('error', 'Gagal membuat kode pairing.');
    }
  };

  if (bridgeActive && bridgeChecking && !bridgeStatus) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem' }}>
        <div className="card" style={{ maxWidth: 440, width: '100%', textAlign: 'center', padding: '2rem' }}>
          <Loader2 size={32} className="animate-spin" style={{ margin: '0 auto 1rem', color: 'var(--primary)' }} aria-hidden="true" />
          <h2 style={{ fontSize: '1.15rem', fontWeight: 700, marginBottom: '0.4rem' }}>{t('connectingHost')}</h2>
          <p style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
            Mengambil alamat Cloudflare aktif terbaru dari Wasmer Bridge...
          </p>
        </div>
      </div>
    );
  }

  if (bridgeActive && (!bridgeStatus?.online || !bridgeStatus?.tunnelUrl)) {
    const bridgeErrMsg = bridgeStatus?.error || bridgeStatus?.message;
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem' }}>
        <div className="card" style={{ maxWidth: 460, width: '100%', textAlign: 'center', padding: '2rem' }}>
          <WifiOff size={36} style={{ margin: '0 auto 1rem', color: 'var(--danger-text)' }} aria-hidden="true" />
          <h2 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '0.5rem' }}>{t('hostOffline')}</h2>
          <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
            {bridgeStatus?.hostName
              ? `Host "${bridgeStatus.hostName}" belum mengirimkan link tunnel aktif ke Wasmer Bridge.`
              : 'Belum ada PC Host aktif yang terdaftar di Wasmer Bridge.'}
          </p>
          {bridgeStatus?.lastSeenAt && (
            <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.75rem' }}>
              Terakhir aktif: {new Date(bridgeStatus.lastSeenAt).toLocaleString('id-ID')}
            </p>
          )}
          {bridgeErrMsg && (
            <p style={{ fontSize: '0.78rem', color: 'var(--danger-text)', marginBottom: '0.75rem' }}>
              {bridgeErrMsg}
            </p>
          )}
          <button
            type="button"
            onClick={() => void checkBridgeConnection(false)}
            className="btn btn-primary"
            disabled={bridgeChecking}
            style={{ width: '100%' }}
          >
            {bridgeChecking ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
            {t('retryConnect')}
          </button>
          <p style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: '0.75rem' }}>
            Halaman ini memeriksa ulang otomatis setiap 15 detik.
          </p>
        </div>
      </div>
    );
  }

  if (token && authLoading && !user) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem' }}>
        <div className="card" style={{ maxWidth: 380, width: '100%', textAlign: 'center', padding: '2rem' }}>
          <Loader2 size={28} className="animate-spin" style={{ margin: '0 auto 0.85rem', color: 'var(--primary)' }} aria-hidden="true" />
          <p style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-secondary)' }}>{t('verifyingSession')}</p>
        </div>
      </div>
    );
  }

  if (!token || !user) {
    return (
      <LoginPage
        onSuccess={(newToken, loggedUser) => {
          setToken(newToken);
          setUser(loggedUser);
          setAuthLoading(false);
        }}
      />
    );
  }

  return (
    <>
      <Layout
        activeTab={activeTab}
        onTabChange={setActiveTab}
        user={user}
        quota={quota}
        tunnel={tunnel}
        sseConnected={sseConnected}
        activeQueueCount={activeQueueCount}
        appVersion={appVersion}
        onGeneratePairing={handleGeneratePairing}
        onOpenChangePassword={() => setShowChangePassword(true)}
        onLogout={handleLogout}
      >
        {activeTab === 'print' && (
          <PrintPage
            printers={printers}
            loadingPrinters={loadingPrinters}
            onRefreshPrinters={() => void fetchPrinters(true)}
            user={user}
            quota={quota}
            onPrintCompleted={() => {
              void fetchMe();
              void fetchActiveQueueCount();
              setQueueRefreshTick(tick => tick + 1);
            }}
          />
        )}

        {activeTab === 'scan' && (
          <ScanPage
            user={user}
            printers={printers}
            refreshTrigger={scanRefreshTick}
            onRefreshQueue={() => {
              void fetchMe();
              void fetchActiveQueueCount();
              setQueueRefreshTick(tick => tick + 1);
            }}
          />
        )}

        {activeTab === 'queue' && (
          <QueuePage user={user} refreshTrigger={queueRefreshTick} onQuotaChanged={fetchMe} />
        )}

        {activeTab === 'admin' && user.role === 'admin' && (
          <AdminPage
            printers={printers}
            onRefreshPrinters={() => void fetchPrinters(true)}
            tunnel={tunnel}
            onTunnelChanged={setTunnel}
          />
        )}
      </Layout>

      {pairingData && <PairingModal pairingData={pairingData} onClose={() => setPairingData(null)} />}

      {showChangePassword && (
        <ChangePasswordModal
          onClose={() => setShowChangePassword(false)}
          onSuccess={() => void fetchMe()}
        />
      )}
    </>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <I18nProvider>
        <ToastProvider>
          <MainShell />
        </ToastProvider>
      </I18nProvider>
    </ThemeProvider>
  );
}
