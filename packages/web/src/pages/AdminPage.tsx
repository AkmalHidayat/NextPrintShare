import React, { useEffect, useState } from 'react';
import {
  Globe,
  Wifi,
  Printer as PrinterIcon,
  Users,
  BarChart3,
  ShieldCheck,
  Loader2,
  ExternalLink,
  Plus,
  RotateCcw,
  Trash2,
  Download,
  FileCheck,
  Save,
  Edit3,
  RefreshCw
} from 'lucide-react';
import {
  AdminUserRow,
  AuditLogEntry,
  HostSettingsPublic,
  HostUpdateState,
  Printer,
  Scanner,
  SystemInfo,
  TunnelProvider,
  TunnelStatus,
  UsageStats,
  UserRole
} from '../types';
import { apiFetch, withTokenQuery } from '../services/api';
import { useToast } from '../components/Toast';
import { QrCodeBox } from '../components/QrCodeBox';
import { parseSqliteUtc } from '../utils/date';

interface AdminPageProps {
  printers: Printer[];
  onRefreshPrinters: () => void;
  tunnel: TunnelStatus;
  onTunnelChanged: (next: TunnelStatus) => void;
}

type AdminSubTab = 'network' | 'devices' | 'users' | 'stats';

export function AdminPage({ printers, onRefreshPrinters, tunnel, onTunnelChanged }: AdminPageProps) {
  const { showToast } = useToast();
  const [subTab, setSubTab] = useState<AdminSubTab>('network');

  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [hostUpdate, setHostUpdate] = useState<HostUpdateState | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [settings, setSettings] = useState<HostSettingsPublic | null>(null);
  const [scanners, setScanners] = useState<Scanner[]>([]);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditSearch, setAuditSearch] = useState('');

  // Tunnel config form states (ready-to-use, never pre-filled with real tokens)
  const [provider, setProvider] = useState<TunnelProvider>('cloudflare_quick');
  const [namedTokenInput, setNamedTokenInput] = useState('');
  const [customUrlInput, setCustomUrlInput] = useState('');
  const [autoStartTunnel, setAutoStartTunnel] = useState(false);
  const [allowGuestOnline, setAllowGuestOnline] = useState(false);
  const [bridgeUrlInput, setBridgeUrlInput] = useState('');
  const [bridgeSecretInput, setBridgeSecretInput] = useState('');
  const [bridgeHostIdInput, setBridgeHostIdInput] = useState('default');
  const [bridgeHostNameInput, setBridgeHostNameInput] = useState('');
  const [syncingBridge, setSyncingBridge] = useState(false);
  const [loadingTunnel, setLoadingTunnel] = useState(false);

  // User modal state
  const [userModalOpen, setUserModalOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<AdminUserRow | null>(null);
  const [uUsername, setUUsername] = useState('');
  const [uDisplayName, setUDisplayName] = useState('');
  const [uPassword, setUPassword] = useState('');
  const [uRole, setURole] = useState<UserRole>('user');
  const [uPeriodType, setUPeriodType] = useState<'daily' | 'monthly' | 'unlimited'>('monthly');
  const [uMaxPages, setUMaxPages] = useState(100);
  const [uCanScan, setUCanScan] = useState(true);
  const [uPrinterPerms, setUPrinterPerms] = useState<Record<string, boolean>>({});

  const loadNetworkAndSystem = async () => {
    try {
      const [sysRes, setRes, tunRes, updRes] = await Promise.all([
        apiFetch('/api/v1/system/status'),
        apiFetch('/api/v1/system/settings'),
        apiFetch('/api/v1/tunnel/status'),
        apiFetch('/api/v1/system/update')
      ]);
      if (sysRes.success) setSystemInfo(sysRes.system);
      if (setRes.success) setSettings(setRes.settings);
      if (updRes.success && updRes.update) setHostUpdate(updRes.update);
      if (tunRes.success) {
        onTunnelChanged(tunRes.tunnel);
        if (tunRes.config) {
          setProvider(tunRes.config.provider || 'cloudflare_quick');
          setCustomUrlInput(tunRes.config.customPublicUrl || '');
          setAutoStartTunnel(Boolean(tunRes.config.autoStart));
          setAllowGuestOnline(Boolean(tunRes.config.allowGuestOnline));
          setBridgeUrlInput(tunRes.config.bridgeUrl || '');
          setBridgeHostIdInput(tunRes.config.bridgeHostId || 'default');
          setBridgeHostNameInput(tunRes.config.bridgeHostName || '');
        }
      }
    } catch {
      showToast('error', 'Gagal memuat status sistem host.');
    }
  };

  const loadDevices = async () => {
    try {
      const data = await apiFetch('/api/v1/scanners');
      if (data.success) setScanners(data.scanners || []);
    } catch {
      showToast('error', 'Gagal memuat daftar scanner.');
    }
  };

  const loadUsers = async () => {
    try {
      const data = await apiFetch('/api/v1/users');
      if (data.success) setUsers(data.users || []);
    } catch {
      showToast('error', 'Gagal memuat daftar pengguna.');
    }
  };

  const loadStatsAndAudit = async () => {
    try {
      const [stRes, auRes, setRes] = await Promise.all([
        apiFetch('/api/v1/stats'),
        apiFetch(`/api/v1/audit-logs?search=${encodeURIComponent(auditSearch)}`),
        apiFetch('/api/v1/system/settings')
      ]);
      if (stRes.success) setStats(stRes.stats);
      if (auRes.success) setAuditLogs(auRes.logs || []);
      if (setRes.success) setSettings(setRes.settings);
    } catch {
      showToast('error', 'Gagal memuat statistik dan audit log.');
    }
  };

  useEffect(() => {
    if (!userModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setUserModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [userModalOpen]);

  useEffect(() => {
    if (subTab === 'network') loadNetworkAndSystem();
    if (subTab === 'devices') {
      loadNetworkAndSystem();
      loadDevices();
    }
    if (subTab === 'users') loadUsers();
    if (subTab === 'stats') loadStatsAndAudit();
  }, [subTab]);

  const handleSaveTunnelConfig = async () => {
    const payload: Record<string, any> = {
      provider,
      autoStart: autoStartTunnel,
      customPublicUrl: customUrlInput.trim(),
      allowGuestOnline,
      bridgeUrl: bridgeUrlInput.trim(),
      bridgeHostId: bridgeHostIdInput.trim() || 'default',
      bridgeHostName: bridgeHostNameInput.trim()
    };
    if (namedTokenInput.trim()) {
      payload.namedToken = namedTokenInput.trim();
    }
    if (bridgeSecretInput.trim()) {
      payload.bridgeSecret = bridgeSecretInput.trim();
    }
    try {
      const data = await apiFetch('/api/v1/tunnel/config', {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      if (data.success) {
        showToast('success', data.message);
        setNamedTokenInput('');
        setBridgeSecretInput('');
        void loadNetworkAndSystem();
      } else {
        showToast('error', data.message || 'Gagal menyimpan konfigurasi tunnel.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const handleManualBridgeSync = async () => {
    setSyncingBridge(true);
    try {
      const data = await apiFetch('/api/v1/tunnel/bridge-sync', { method: 'POST' });
      if (data.tunnel) {
        onTunnelChanged(data.tunnel);
      }
      if (data.success) {
        showToast('success', data.message);
      } else {
        showToast('error', data.message || 'Gagal menyinkronkan ke Wasmer Bridge.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi endpoint sinkronisasi.');
    } finally {
      setSyncingBridge(false);
    }
  };

  const handleToggleTunnel = async (enable: boolean) => {
    setLoadingTunnel(true);
    try {
      const data = await apiFetch('/api/v1/tunnel/toggle', {
        method: 'POST',
        body: JSON.stringify({
          enabled: enable,
          port: systemInfo?.port || 54321,
          provider,
          namedToken: namedTokenInput.trim() || undefined,
          customPublicUrl: customUrlInput.trim() || undefined
        })
      });
      if (data.success && data.tunnel) {
        onTunnelChanged(data.tunnel);
        if (data.tunnel.enabled) {
          showToast('success', data.tunnel.publicUrl ? `Tunnel aktif: ${data.tunnel.publicUrl}` : 'Tunnel sedang menghubungkan.');
        } else if (data.tunnel.lastError) {
          showToast('error', data.tunnel.lastError);
        } else {
          showToast('info', 'Akses online dimatikan.');
        }
      }
    } catch {
      showToast('error', 'Gagal mengontrol tunnel.');
    } finally {
      setLoadingTunnel(false);
    }
  };

  const handleTogglePrinter = async (id: string, current: boolean) => {
    try {
      const data = await apiFetch(`/api/v1/printers/${id}/toggle`, {
        method: 'PUT',
        body: JSON.stringify({ isEnabled: !current })
      });
      if (data.success) {
        showToast('success', data.message);
        onRefreshPrinters();
      } else {
        showToast('error', data.message || 'Gagal mengubah status printer.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const handleTestPage = async (id: string) => {
    try {
      const data = await apiFetch(`/api/v1/printers/${id}/test-page`, { method: 'POST' });
      if (data.success) showToast('success', data.message);
      else showToast('error', data.message || 'Gagal mencetak halaman uji.');
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const handleToggleScanner = async (id: string, current: boolean) => {
    try {
      const data = await apiFetch(`/api/v1/scanners/${id}/toggle`, {
        method: 'PUT',
        body: JSON.stringify({ isEnabled: !current })
      });
      if (data.success) {
        showToast('success', data.message);
        void loadDevices();
      } else {
        showToast('error', data.message || 'Gagal mengubah status scanner.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const openUserModal = (existing?: AdminUserRow) => {
    if (existing) {
      setEditingUser(existing);
      setUUsername(existing.username);
      setUDisplayName(existing.display_name);
      setUPassword('');
      setURole(existing.role);
      setUPeriodType(existing.period_type || 'monthly');
      setUMaxPages(existing.max_pages ?? 100);
      setUCanScan(existing.canScan);
      const perms: Record<string, boolean> = {};
      for (const p of printers) {
        perms[p.id] = existing.printerPermissions?.[p.id] !== false;
      }
      setUPrinterPerms(perms);
    } else {
      setEditingUser(null);
      setUUsername('');
      setUDisplayName('');
      setUPassword('');
      setURole('user');
      setUPeriodType('monthly');
      setUMaxPages(100);
      setUCanScan(true);
      const perms: Record<string, boolean> = {};
      for (const p of printers) perms[p.id] = true;
      setUPrinterPerms(perms);
    }
    setUserModalOpen(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingUser) {
        const upd = await apiFetch(`/api/v1/users/${editingUser.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            displayName: uDisplayName,
            role: uRole,
            canScan: uCanScan,
            periodType: uPeriodType,
            maxPages: Number(uMaxPages),
            password: uPassword || undefined
          })
        });
        if (!upd.success) {
          showToast('error', upd.message || 'Gagal memperbarui pengguna.');
          return;
        }
        const permissionsArr = Object.entries(uPrinterPerms).map(([printerId, canPrint]) => ({ printerId, canPrint }));
        const permRes = await apiFetch(`/api/v1/users/${editingUser.id}/permissions`, {
          method: 'PUT',
          body: JSON.stringify({ permissions: permissionsArr, canScan: uCanScan })
        });
        if (permRes && permRes.success === false) {
          showToast('error', permRes.message || 'Data tersimpan, tetapi gagal memperbarui hak akses printer.');
          return;
        }
        showToast('success', 'Data & hak akses pengguna diperbarui.');
      } else {
        const cr = await apiFetch('/api/v1/users', {
          method: 'POST',
          body: JSON.stringify({
            username: uUsername,
            displayName: uDisplayName,
            password: uPassword,
            role: uRole,
            periodType: uPeriodType,
            maxPages: Number(uMaxPages),
            canScan: uCanScan,
            printerPermissions: uPrinterPerms
          })
        });
        if (!cr.success) {
          showToast('error', cr.message || 'Gagal membuat pengguna.');
          return;
        }
        showToast('success', cr.message);
      }
      setUserModalOpen(false);
      void loadUsers();
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const handleResetQuota = async (id: string) => {
    try {
      const data = await apiFetch(`/api/v1/users/${id}/reset-quota`, { method: 'POST' });
      if (data.success) {
        showToast('success', data.message);
        void loadUsers();
      } else {
        showToast('error', data.message || 'Gagal mereset kuota.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const handleDeleteUser = async (id: string, username: string) => {
    if (!window.confirm(`Hapus pengguna "@${username}" secara permanen?`)) return;
    try {
      const data = await apiFetch(`/api/v1/users/${id}`, { method: 'DELETE' });
      if (data.success) {
        showToast('success', data.message);
        void loadUsers();
      } else {
        showToast('error', data.message || 'Gagal menghapus pengguna.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const handleSaveHostSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    try {
      const data = await apiFetch('/api/v1/system/settings', {
        method: 'PUT',
        body: JSON.stringify(settings)
      });
      if (data.success) {
        showToast('success', data.message);
      } else {
        showToast('error', data.message || 'Gagal menyimpan pengaturan.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const localUrl = systemInfo?.localIps?.[0]
    ? `http://${systemInfo.localIps[0]}:${systemInfo.port}`
    : window.location.origin;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      {/* Sub-Tabs */}
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => setSubTab('network')} className={`btn btn-sm ${subTab === 'network' ? 'btn-primary' : 'btn-outline'}`}>
          <Globe size={14} aria-hidden="true" /> Jaringan &amp; Akses Online
        </button>
        <button type="button" onClick={() => setSubTab('devices')} className={`btn btn-sm ${subTab === 'devices' ? 'btn-primary' : 'btn-outline'}`}>
          <PrinterIcon size={14} aria-hidden="true" /> Printer &amp; Scanner
        </button>
        <button type="button" onClick={() => setSubTab('users')} className={`btn btn-sm ${subTab === 'users' ? 'btn-primary' : 'btn-outline'}`}>
          <Users size={14} aria-hidden="true" /> Pengguna &amp; Kuota
        </button>
        <button type="button" onClick={() => setSubTab('stats')} className={`btn btn-sm ${subTab === 'stats' ? 'btn-primary' : 'btn-outline'}`}>
          <BarChart3 size={14} aria-hidden="true" /> Statistik, Jadwal &amp; Audit
        </button>
      </div>

      {/* SUB-TAB 1: NETWORK & TUNNEL */}
      {subTab === 'network' && (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          {/* Local WiFi & QR */}
          <div className="card">
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <Wifi size={18} color="var(--primary)" /> Akses Jaringan Lokal (WiFi / LAN)
            </h3>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
              Perangkat di WiFi yang sama dapat langsung membuka alamat di bawah ini atau memindai QR Code dengan kamera HP.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem' }}>
              {(systemInfo?.localIps || []).map(ip => (
                <div key={ip} className="card-subtle" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <code>http://{ip}:{systemInfo?.port || 54321}</code>
                  <span className="badge badge-success">LAN Aktif</span>
                </div>
              ))}
            </div>
            <QrCodeBox value={localUrl} label={`QR Portal Lokal (${localUrl})`} />
          </div>

          {/* Online Tunnel (3 modes ready-to-use) */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <h3 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <Globe size={18} color="var(--primary)" /> Akses Online &amp; Link Permanen
              </h3>
              <button
                type="button"
                disabled={loadingTunnel}
                onClick={() => handleToggleTunnel(!tunnel.enabled)}
                className={`btn btn-sm ${tunnel.enabled ? 'btn-danger' : 'btn-primary'}`}
              >
                {loadingTunnel ? <Loader2 size={14} className="animate-spin" /> : null}
                {tunnel.enabled ? 'Matikan Tunnel' : 'Nyalakan Sekarang'}
              </button>
            </div>

            <div className="form-group">
              <label htmlFor="tunnelProviderSelect" className="form-label">Pilih Penyedia Tunnel Gratis</label>
              <select id="tunnelProviderSelect" className="form-control" value={provider} onChange={e => setProvider(e.target.value as TunnelProvider)}>
                <option value="cloudflare_quick">Cloudflare Quick Tunnel (Instan, Link Acak Gratis)</option>
                <option value="cloudflare_named">Cloudflare Named Tunnel (Link Domain Permanen via Token)</option>
                <option value="tailscale">Tailscale Funnel (Link Permanen .ts.net Tanpa Domain)</option>
              </select>
            </div>

            {provider === 'cloudflare_named' && (
              <div className="card-subtle" style={{ marginBottom: '0.85rem' }}>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '0.6rem' }}>
                  1. Buat tunnel di dashboard Cloudflare Zero Trust (gratis) dan arahkan Public Hostname ke <code>http://localhost:54321</code>.<br />
                  2. Tempel Tunnel Token dan alamat domain permanen Anda di bawah ini.
                </div>
                <div className="form-group">
                  <label htmlFor="cfNamedTokenInput" className="form-label">
                    Cloudflare Tunnel Token {settings?.tunnel.hasNamedToken ? '(Token tersimpan)' : ''}
                  </label>
                  <input
                    id="cfNamedTokenInput"
                    type="password"
                    className="form-control"
                    placeholder={settings?.tunnel.hasNamedToken ? 'Kosongkan jika tidak ingin mengubah token' : 'Tempel token Cloudflare di sini...'}
                    value={namedTokenInput}
                    onChange={e => setNamedTokenInput(e.target.value)}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="cfCustomUrlInput" className="form-label">URL Domain Permanen</label>
                  <input
                    id="cfCustomUrlInput"
                    type="url"
                    className="form-control"
                    placeholder="https://print.domain-anda.com"
                    value={customUrlInput}
                    onChange={e => setCustomUrlInput(e.target.value)}
                  />
                </div>
              </div>
            )}

            {provider === 'tailscale' && (
              <div className="card-subtle" style={{ marginBottom: '0.85rem', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                1. Pasang aplikasi Tailscale di PC Host dan login dengan akun gratis Tailscale.<br />
                2. Aktifkan fitur Funnel di pengaturan DNS Tailscale Admin Console.<br />
                3. Klik Simpan lalu Nyalakan, sistem akan menerbitkan link permanen <code>https://nama-pc.tailnet.ts.net</code>.
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem', fontSize: '0.85rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoStartTunnel}
                  onChange={e => setAutoStartTunnel(e.target.checked)}
                  style={{ accentColor: 'var(--primary)' }}
                />
                Nyalakan tunnel otomatis saat server host berjalan
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={allowGuestOnline}
                  onChange={e => setAllowGuestOnline(e.target.checked)}
                  style={{ accentColor: 'var(--primary)' }}
                />
                Izinkan akun Tamu (Guest) mengakses lewat link internet
              </label>
            </div>

            <div className="card-subtle" style={{ marginBottom: '0.95rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', marginBottom: '0.45rem', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.88rem' }}>Jembatan Link Permanen (Wasmer Bridge - Opsional)</strong>
                {tunnel.bridgeSynced && <span className="badge badge-success">Bridge Tersinkron</span>}
              </div>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: '0.65rem' }}>
                Otomatis mengirimkan link Cloudflare acak terbaru ke website Wasmer Anda agar pengguna cukup membuka 1 URL tetap.
              </p>
              <div className="form-group">
                <label htmlFor="bridgeUrlInput" className="form-label">URL Wasmer Bridge</label>
                <input
                  id="bridgeUrlInput"
                  type="url"
                  className="form-control"
                  placeholder="https://nextprintshare-anda.wasmer.app"
                  value={bridgeUrlInput}
                  onChange={e => setBridgeUrlInput(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label htmlFor="bridgeSecretInput" className="form-label">
                  Bridge Secret {settings?.tunnel.hasBridgeSecret ? '(Secret tersimpan)' : ''}
                </label>
                <input
                  id="bridgeSecretInput"
                  type="password"
                  className="form-control"
                  placeholder={settings?.tunnel.hasBridgeSecret ? 'Kosongkan jika tidak ingin mengubah secret' : 'Samakan dengan BRIDGE_SECRET di Wasmer'}
                  value={bridgeSecretInput}
                  onChange={e => setBridgeSecretInput(e.target.value)}
                />
              </div>
              <div className="grid-2" style={{ gap: '0.6rem' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="bridgeHostIdInput" className="form-label">Host ID</label>
                  <input
                    id="bridgeHostIdInput"
                    type="text"
                    className="form-control"
                    placeholder="default"
                    value={bridgeHostIdInput}
                    onChange={e => setBridgeHostIdInput(e.target.value)}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label htmlFor="bridgeHostNameInput" className="form-label">Nama Tampilan Host</label>
                  <input
                    id="bridgeHostNameInput"
                    type="text"
                    className="form-control"
                    placeholder="PC Kasir / Rumah"
                    value={bridgeHostNameInput}
                    onChange={e => setBridgeHostNameInput(e.target.value)}
                  />
                </div>
              </div>
              {tunnel.bridgeLastError && (
                <div style={{ marginTop: '0.55rem', fontSize: '0.76rem', color: 'var(--danger-text)' }}>
                  {tunnel.bridgeLastError}
                </div>
              )}
            </div>

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
              <button type="button" onClick={handleSaveTunnelConfig} className="btn btn-outline" style={{ flex: 1 }}>
                <Save size={15} /> Simpan Konfigurasi Tunnel
              </button>
              {tunnel.enabled && tunnel.publicUrl && bridgeUrlInput.trim() && (
                <button
                  type="button"
                  onClick={handleManualBridgeSync}
                  disabled={syncingBridge}
                  className="btn btn-outline"
                >
                  {syncingBridge ? <Loader2 size={14} className="animate-spin" /> : null}
                  Sinkronkan Sekarang
                </button>
              )}
            </div>

            {tunnel.bridgePermanentUrl && (
              <div style={{ marginTop: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                  <span className="badge badge-success">URL Permanen Wasmer Bridge</span>
                  <a href={tunnel.bridgePermanentUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
                    <ExternalLink size={13} /> Buka Link Tetap
                  </a>
                </div>
                <QrCodeBox value={tunnel.bridgePermanentUrl} label={tunnel.bridgePermanentUrl} size={156} />
              </div>
            )}

            {tunnel.enabled && tunnel.publicUrl && (
              <div style={{ marginTop: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
                  <span className="badge badge-success">Link Publik Aktif</span>
                  <a href={tunnel.publicUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
                    <ExternalLink size={13} /> Buka Web
                  </a>
                </div>
                <QrCodeBox value={tunnel.publicUrl} label={tunnel.publicUrl} size={156} />
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 2: DEVICES */}
      {subTab === 'devices' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <div className="card">
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.9rem' }}>Daftar Printer Fisik Host</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              {printers.map(p => (
                <div key={p.id} className="card-subtle" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
                  <div>
                    <div style={{ fontWeight: 700 }}>{p.displayName}</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{p.systemName}</div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button type="button" onClick={() => void handleTestPage(p.id)} className="btn btn-outline btn-sm" disabled={!p.isEnabled}>
                      <FileCheck size={14} aria-hidden="true" /> Halaman Uji
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleTogglePrinter(p.id, p.isEnabled)}
                      className={`btn btn-sm ${p.isEnabled ? 'btn-danger' : 'btn-primary'}`}
                    >
                      {p.isEnabled ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="card">
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.9rem' }}>Daftar Scanner Host</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
              {scanners.map(s => (
                <div key={s.id} className="card-subtle" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem' }}>
                  <div>
                    <div style={{ fontWeight: 700 }}>{s.displayName}</div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{s.systemName}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleScanner(s.id, s.isEnabled)}
                    className={`btn btn-sm ${s.isEnabled ? 'btn-danger' : 'btn-primary'}`}
                  >
                    {s.isEnabled ? 'Nonaktifkan' : 'Aktifkan'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {systemInfo?.converters && (
            <div className="card">
              <h3 style={{ fontSize: '1rem', fontWeight: 700, marginBottom: '0.75rem' }}>Kapabilitas Konverter Dokumen Host</h3>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <span className="badge badge-success">PDF Native</span>
                <span className="badge badge-success">Gambar ({systemInfo.converters.images.join(', ')})</span>
                <span className="badge badge-success">Teks / Markdown</span>
                <span className={`badge ${systemInfo.converters.office ? 'badge-success' : 'badge-warning'}`}>
                  Office DOCX/XLSX: {systemInfo.converters.office ? systemInfo.converters.officeEngine : 'Tidak tersedia (Ekspor ke PDF)'}
                </span>
              </div>
            </div>
          )}

          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.6rem', marginBottom: '0.75rem' }}>
              <div>
                <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Pembaruan Otomatis Host</h3>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)', margin: '0.2rem 0 0' }}>
                  Versi terpasang: <strong>v{hostUpdate?.currentVersion || systemInfo?.version || '2.1.0'}</strong>
                  {hostUpdate?.latestVersion && hostUpdate.latestVersion !== hostUpdate.currentVersion
                    ? ` (Terbaru: v${hostUpdate.latestVersion})`
                    : ''}
                </p>
              </div>
              <span
                className={`badge ${
                  hostUpdate?.status === 'downloaded'
                    ? 'badge-success'
                    : hostUpdate?.status === 'downloading' || hostUpdate?.status === 'checking'
                    ? 'badge-warning'
                    : hostUpdate?.status === 'error'
                    ? 'badge-danger'
                    : 'badge-success'
                }`}
              >
                {hostUpdate?.status === 'downloaded'
                  ? 'Siap dipasang'
                  : hostUpdate?.status === 'downloading'
                  ? `Mengunduh ${hostUpdate.progress}%`
                  : hostUpdate?.status === 'checking'
                  ? 'Memeriksa...'
                  : hostUpdate?.status === 'error'
                  ? 'Gagal periksa'
                  : hostUpdate?.status === 'up-to-date'
                  ? 'Sudah terbaru'
                  : hostUpdate?.supported
                  ? 'Aktif'
                  : 'Mode Dev/CLI'}
              </span>
            </div>

            {hostUpdate?.status === 'downloading' && (
              <div style={{ height: '6px', background: 'var(--bg-subtle)', borderRadius: '999px', overflow: 'hidden', marginBottom: '0.75rem' }}>
                <div style={{ width: `${hostUpdate.progress || 0}%`, height: '100%', background: 'var(--primary)', transition: 'width 0.2s ease' }} />
              </div>
            )}

            {hostUpdate?.error && (
              <div style={{ fontSize: '0.8rem', color: 'var(--danger-text)', marginBottom: '0.75rem' }}>
                {hostUpdate.error}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <label htmlFor="hostAutoUpdateToggle" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.85rem', cursor: 'pointer' }}>
                <input
                  id="hostAutoUpdateToggle"
                  type="checkbox"
                  checked={Boolean(hostUpdate?.autoUpdate)}
                  disabled={!hostUpdate?.supported}
                  onChange={async (e) => {
                    try {
                      const data = await apiFetch('/api/v1/system/update/settings', {
                        method: 'PUT',
                        body: JSON.stringify({ autoUpdate: e.target.checked })
                      });
                      if (data.success && data.update) {
                        setHostUpdate(data.update);
                        showToast('success', data.update.autoUpdate ? 'Auto-update Host diaktifkan.' : 'Auto-update Host dinonaktifkan.');
                      } else {
                        showToast('error', data.message || 'Gagal mengubah pengaturan auto-update.');
                      }
                    } catch {
                      showToast('error', 'Gagal menghubungi server.');
                    }
                  }}
                />
                Pasang pembaruan otomatis saat antrean cetak kosong
              </label>

              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={checkingUpdate}
                  onClick={async () => {
                    setCheckingUpdate(true);
                    try {
                      const data = await apiFetch('/api/v1/system/update/check', { method: 'POST', body: JSON.stringify({}) });
                      if (data.success && data.update) {
                        setHostUpdate(data.update);
                        showToast('info', data.message || 'Pemeriksaan pembaruan selesai.');
                      } else {
                        showToast('error', data.message || 'Gagal memeriksa pembaruan.');
                      }
                    } catch {
                      showToast('error', 'Gagal menghubungi server pembaruan.');
                    } finally {
                      setCheckingUpdate(false);
                    }
                  }}
                >
                  {checkingUpdate ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}
                  Cek Pembaruan
                </button>

                {hostUpdate?.status === 'downloaded' && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={async () => {
                      try {
                        const data = await apiFetch('/api/v1/system/update/install', { method: 'POST', body: JSON.stringify({}) });
                        if (data.success) {
                          showToast('success', data.message || 'Memasang pembaruan Host...');
                        } else {
                          showToast('error', data.message || 'Gagal memasang pembaruan.');
                        }
                      } catch {
                        showToast('error', 'Gagal memasang pembaruan.');
                      }
                    }}
                  >
                    Pasang &amp; Restart Host
                  </button>
                )}

                <a
                  href={hostUpdate?.releaseUrl || 'https://github.com/AkmalHidayat/NextPrintShare/releases'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-outline btn-sm"
                >
                  <ExternalLink size={14} aria-hidden="true" /> Rilis GitHub
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 3: USERS & QUOTAS */}
      {subTab === 'users' && (
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Manajemen Akun, Hak Akses &amp; Kuota</h3>
            <button type="button" onClick={() => openUserModal()} className="btn btn-primary btn-sm">
              <Plus size={14} aria-hidden="true" /> Tambah Pengguna
            </button>
          </div>

          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Pengguna</th>
                  <th>Role</th>
                  <th>Kuota Halaman</th>
                  <th>Izin Scan</th>
                  <th>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {users.map(u => (
                  <tr key={u.id}>
                    <td>
                      <div style={{ fontWeight: 700 }}>{u.display_name}</div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>@{u.username}</div>
                    </td>
                    <td>
                      <span className={`badge ${u.role === 'admin' ? 'badge-warning' : u.role === 'guest' ? 'badge-neutral' : 'badge-primary'}`}>
                        {u.role}
                      </span>
                    </td>
                    <td>
                      {u.period_type === 'unlimited' ? (
                        <span className="badge badge-success">Unlimited</span>
                      ) : (
                        <span>
                          <strong>{u.used_pages}</strong> / {u.max_pages} ({u.period_type})
                        </span>
                      )}
                    </td>
                    <td>
                      <span className={`badge ${u.canScan ? 'badge-success' : 'badge-danger'}`}>
                        {u.canScan ? 'Boleh' : 'Dilarang'}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <button type="button" onClick={() => openUserModal(u)} className="btn btn-outline btn-sm">
                          <Edit3 size={13} aria-hidden="true" /> Edit
                        </button>
                        <button type="button" onClick={() => void handleResetQuota(u.id)} className="btn btn-outline btn-sm">
                          <RotateCcw size={13} aria-hidden="true" /> Reset Kuota
                        </button>
                        {u.role !== 'admin' && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteUser(u.id, u.username)}
                            className="btn btn-danger btn-sm"
                            aria-label={`Hapus pengguna ${u.username}`}
                            title={`Hapus pengguna ${u.username}`}
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUB-TAB 4: STATS, SCHEDULE & AUDIT */}
      {subTab === 'stats' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          {stats && (
            <div className="card">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Statistik Penggunaan</h3>
                <a href={withTokenQuery('/api/v1/stats/export.csv')} className="btn btn-outline btn-sm">
                  <Download size={14} /> Ekspor CSV
                </a>
              </div>

              <div className="grid-kpi" style={{ marginBottom: '1.25rem' }}>
                <div className="card-subtle">
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Total Job Cetak</div>
                  <div style={{ fontSize: '1.45rem', fontWeight: 800 }}>{stats.totalPrintJobs}</div>
                </div>
                <div className="card-subtle">
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Total Lembar Tercetak</div>
                  <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--primary)' }}>{stats.totalPagesPrinted}</div>
                </div>
                <div className="card-subtle">
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Total Dokumen Scan</div>
                  <div style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--primary)' }}>{stats.totalScanJobs}</div>
                </div>
                <div className="card-subtle">
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>Lembar Hari Ini</div>
                  <div style={{ fontSize: '1.45rem', fontWeight: 800 }}>{stats.pagesToday}</div>
                </div>
              </div>

              {/* Pure SVG 7-Day Activity Bar Chart */}
              <div className="card-subtle">
                <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: '0.6rem' }}>Aktivitas 7 Hari Terakhir (Lembar Cetak)</div>
                <svg viewBox="0 0 560 120" style={{ width: '100%', height: 120 }}>
                  {(() => {
                    const maxVal = Math.max(1, ...stats.dailyLast7Days.map(d => d.pages));
                    return stats.dailyLast7Days.map((d, i) => {
                      const barH = Math.max(4, Math.round((d.pages / maxVal) * 76));
                      const x = 18 + i * 76;
                      const y = 92 - barH;
                      return (
                        <g key={d.date}>
                          <rect x={x} y={y} width={44} height={barH} rx={5} fill="var(--primary)" opacity={0.88} />
                          <text x={x + 22} y={y - 5} textAnchor="middle" fontSize="10" fill="var(--text-secondary)">
                            {d.pages}
                          </text>
                          <text x={x + 22} y={110} textAnchor="middle" fontSize="9.5" fill="var(--text-muted)">
                            {d.date.slice(5)}
                          </text>
                        </g>
                      );
                    });
                  })()}
                </svg>
              </div>
            </div>
          )}

          {/* Retention, Guest Approval & Access Schedule */}
          {settings && (
            <form onSubmit={handleSaveHostSettings} className="card">
              <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <ShieldCheck size={18} color="var(--primary)" /> Kebijakan Keamanan, Retensi &amp; Jadwal Akses
              </h3>

              <div className="grid-form-2">
                <div className="form-group">
                  <label htmlFor="printRetentionInput" className="form-label">Hapus File Cetak Setelah (Menit)</label>
                  <input
                    id="printRetentionInput"
                    type="number"
                    min={1}
                    max={10080}
                    className="form-control"
                    value={settings.printRetentionMinutes}
                    onChange={e => setSettings({ ...settings, printRetentionMinutes: Number(e.target.value) || 15 })}
                  />
                </div>
                <div className="form-group">
                  <label htmlFor="scanRetentionInput" className="form-label">Hapus File Scan Setelah (Menit)</label>
                  <input
                    id="scanRetentionInput"
                    type="number"
                    min={1}
                    max={10080}
                    className="form-control"
                    value={settings.scanRetentionMinutes}
                    onChange={e => setSettings({ ...settings, scanRetentionMinutes: Number(e.target.value) || 60 })}
                  />
                </div>
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', fontSize: '0.86rem', fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={settings.requireGuestApproval}
                  onChange={e => setSettings({ ...settings, requireGuestApproval: e.target.checked })}
                  style={{ accentColor: 'var(--primary)' }}
                />
                Wajib persetujuan Admin sebelum mencetak dokumen dari akun Tamu (Guest)
              </label>

              <div className="card-subtle" style={{ marginBottom: '1rem' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.86rem', fontWeight: 700, marginBottom: '0.6rem' }}>
                  <input
                    type="checkbox"
                    checked={settings.schedule.enabled}
                    onChange={e => setSettings({ ...settings, schedule: { ...settings.schedule, enabled: e.target.checked } })}
                    style={{ accentColor: 'var(--primary)' }}
                  />
                  Batasi Jam Operasional Cetak (untuk non-Admin)
                </label>

                {settings.schedule.enabled && (
                  <div className="grid-form-2">
                    <div className="form-group">
                      <label htmlFor="scheduleStartInput" className="form-label">Jam Mulai</label>
                      <input
                        id="scheduleStartInput"
                        type="time"
                        className="form-control"
                        value={settings.schedule.startTime}
                        onChange={e => setSettings({ ...settings, schedule: { ...settings.schedule, startTime: e.target.value } })}
                      />
                    </div>
                    <div className="form-group">
                      <label htmlFor="scheduleEndInput" className="form-label">Jam Selesai</label>
                      <input
                        id="scheduleEndInput"
                        type="time"
                        className="form-control"
                        value={settings.schedule.endTime}
                        onChange={e => setSettings({ ...settings, schedule: { ...settings.schedule, endTime: e.target.value } })}
                      />
                    </div>
                  </div>
                )}
              </div>

              <button type="submit" className="btn btn-primary">
                <Save size={15} /> Simpan Kebijakan Host
              </button>
            </form>
          )}

          {/* Audit Logs */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.9rem' }}>
              <h3 style={{ fontSize: '1.05rem', fontWeight: 700 }}>Audit Log Keamanan</h3>
              <div style={{ display: 'flex', gap: '0.4rem' }}>
                <input
                  type="text"
                  aria-label="Filter audit log"
                  className="form-control"
                  style={{ width: 200 }}
                  placeholder="Filter aksi/user..."
                  value={auditSearch}
                  onChange={e => setAuditSearch(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') void loadStatsAndAudit();
                  }}
                />
                <button type="button" onClick={() => void loadStatsAndAudit()} className="btn btn-outline btn-sm">
                  Cari
                </button>
              </div>
            </div>
            <div className="table-responsive">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Waktu</th>
                    <th>Aktor</th>
                    <th>Aksi</th>
                    <th>IP</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map(log => (
                    <tr key={log.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{parseSqliteUtc(log.createdAt).toLocaleString('id-ID')}</td>
                      <td>{log.username || 'system'}</td>
                      <td>
                        <span className="badge badge-neutral">{log.action}</span>
                      </td>
                      <td>{log.ipAddress || '-'}</td>
                      <td style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        {log.details ? JSON.stringify(log.details) : '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* User Add / Edit Modal */}
      {userModalOpen && (
        <div className="modal-overlay" onClick={() => setUserModalOpen(false)}>
          <div
            className="card modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="userModalTitle"
            onClick={e => e.stopPropagation()}
          >
            <h3 id="userModalTitle" style={{ fontSize: '1.08rem', fontWeight: 700, marginBottom: '1rem' }}>
              {editingUser ? `Edit Pengguna: ${editingUser.username}` : 'Tambah Pengguna Baru'}
            </h3>

            <form onSubmit={handleSaveUser}>
              {!editingUser && (
                <div className="form-group">
                  <label htmlFor="adminUserUsername" className="form-label">Username</label>
                  <input id="adminUserUsername" className="form-control" value={uUsername} onChange={e => setUUsername(e.target.value)} required />
                </div>
              )}

              <div className="form-group">
                <label htmlFor="adminUserDisplayName" className="form-label">Nama Tampilan</label>
                <input id="adminUserDisplayName" className="form-control" value={uDisplayName} onChange={e => setUDisplayName(e.target.value)} required />
              </div>

              <div className="form-group">
                <label htmlFor="adminUserPassword" className="form-label">
                  Kata Sandi {editingUser ? '(Kosongkan jika tidak ingin mengubah)' : ''}
                </label>
                <input
                  id="adminUserPassword"
                  type="password"
                  className="form-control"
                  value={uPassword}
                  onChange={e => setUPassword(e.target.value)}
                  required={!editingUser}
                />
              </div>

              <div className="grid-form-2">
                <div className="form-group">
                  <label htmlFor="adminUserRole" className="form-label">Role</label>
                  <select id="adminUserRole" className="form-control" value={uRole} onChange={e => setURole(e.target.value as UserRole)}>
                    <option value="user">User</option>
                    <option value="guest">Guest (Tamu)</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="form-group">
                  <label htmlFor="adminUserPeriod" className="form-label">Periode Kuota</label>
                  <select id="adminUserPeriod" className="form-control" value={uPeriodType} onChange={e => setUPeriodType(e.target.value as 'daily' | 'monthly' | 'unlimited')}>
                    <option value="daily">Harian</option>
                    <option value="monthly">Bulanan</option>
                    <option value="unlimited">Tak Terbatas</option>
                  </select>
                </div>
              </div>

              {uPeriodType !== 'unlimited' && (
                <div className="form-group">
                  <label htmlFor="adminUserMaxPages" className="form-label">Maksimal Halaman</label>
                  <input id="adminUserMaxPages" type="number" min={1} className="form-control" value={uMaxPages} onChange={e => setUMaxPages(Number(e.target.value) || 50)} />
                </div>
              )}

              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', fontSize: '0.86rem', fontWeight: 600 }}>
                <input type="checkbox" checked={uCanScan} onChange={e => setUCanScan(e.target.checked)} style={{ accentColor: 'var(--primary)' }} />
                Izinkan memindai dokumen (Scan)
              </label>

              {printers.length > 0 && (
                <div className="card-subtle" style={{ marginBottom: '1rem' }}>
                  <div style={{ fontSize: '0.8rem', fontWeight: 700, marginBottom: '0.45rem' }}>Hak Akses Printer</div>
                  {printers.map(p => (
                    <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.83rem', marginBottom: 4 }}>
                      <input
                        type="checkbox"
                        checked={uPrinterPerms[p.id] !== false}
                        onChange={e => setUPrinterPerms({ ...uPrinterPerms, [p.id]: e.target.checked })}
                        style={{ accentColor: 'var(--primary)' }}
                      />
                      {p.displayName}
                    </label>
                  ))}
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setUserModalOpen(false)} className="btn btn-outline">
                  Batal
                </button>
                <button type="submit" className="btn btn-primary">
                  Simpan
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
