import React, { useEffect, useState } from 'react';
import { Printer, KeyRound, Smartphone, Lock, User as UserIcon } from 'lucide-react';
import { apiFetch, setStoredToken } from '../services/api';
import { useI18n } from '../context/I18nContext';
import { useToast } from '../components/Toast';
import { UserProfile } from '../types';

interface LoginPageProps {
  onSuccess: (token: string, user: UserProfile) => void;
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [mode, setMode] = useState<'password' | 'pin'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pinCode, setPinCode] = useState('');
  const [deviceName, setDeviceName] = useState('Browser HP / Laptop');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  // Auto-handle QR URL pairing (?pairToken=...&pin=...), preserving ?host=...
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pairToken = params.get('pairToken');
    const pin = params.get('pin');
    if (pin) {
      setMode('pin');
      setPinCode(pin);
    }
    if (pairToken) {
      setMode('pin');
      setLoading(true);
      apiFetch('/api/v1/pairing/verify', {
        method: 'POST',
        body: JSON.stringify({ qrToken: pairToken, deviceName: 'Perangkat QR' })
      })
        .then(data => {
          if (data.success && data.token) {
            setStoredToken(data.token);
            const cleaned = new URLSearchParams(window.location.search);
            cleaned.delete('pairToken');
            cleaned.delete('pin');
            const nextQuery = cleaned.toString();
            const nextUrl = nextQuery ? `${window.location.pathname}?${nextQuery}` : window.location.pathname;
            window.history.replaceState({}, '', nextUrl);
            onSuccess(data.token, data.user);
            showToast('success', 'Perangkat berhasil dipasangkan via QR!');
          } else {
            setError(data.message || 'QR Pairing sudah kadaluarsa atau terpakai.');
          }
        })
        .catch(() => setError('Gagal memverifikasi QR Pairing.'))
        .finally(() => setLoading(false));
    }
  }, []);

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch('/api/v1/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password })
      });
      if (data.success && data.token) {
        setStoredToken(data.token);
        onSuccess(data.token, data.user);
        showToast('success', `Selamat datang, ${data.user.displayName}`);
      } else {
        setError(data.message || 'Username atau kata sandi salah.');
      }
    } catch {
      setError('Gagal terhubung ke server NextPrintShare.');
    } finally {
      setLoading(false);
    }
  };

  const handlePinPairing = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await apiFetch('/api/v1/pairing/verify', {
        method: 'POST',
        body: JSON.stringify({ pinCode: pinCode.trim(), deviceName: deviceName.trim() || 'Klien Web' })
      });
      if (data.success && data.token) {
        setStoredToken(data.token);
        onSuccess(data.token, data.user);
        showToast('success', 'Perangkat berhasil dihubungkan!');
      } else {
        setError(data.message || 'Kode PIN pairing tidak valid atau sudah kadaluarsa.');
      }
    } catch {
      setError('Gagal terhubung ke server NextPrintShare.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.25rem'
      }}
    >
      <div className="card" style={{ maxWidth: 420, width: '100%', padding: '2rem' }}>
        <div style={{ textAlign: 'center', marginBottom: '1.5rem' }}>
          <div className="brand-icon" style={{ margin: '0 auto 0.85rem', width: 54, height: 54 }} aria-hidden="true">
            <Printer size={28} />
          </div>
          <h1 style={{ fontSize: '1.35rem', fontWeight: 800 }}>{t('loginTitle')}</h1>
          <p style={{ fontSize: '0.84rem', color: 'var(--text-muted)', marginTop: 4 }}>{t('loginSubtitle')}</p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.4rem', marginBottom: '1.25rem', padding: 4, background: 'var(--bg-subtle)', borderRadius: 10 }}>
          <button
            type="button"
            onClick={() => { setMode('password'); setError(''); }}
            className={`tab-btn ${mode === 'password' ? 'active' : ''}`}
            style={{ justifyContent: 'center', fontSize: '0.82rem', padding: '0.5rem' }}
          >
            <Lock size={14} aria-hidden="true" /> {t('loginTabPass')}
          </button>
          <button
            type="button"
            onClick={() => { setMode('pin'); setError(''); }}
            className={`tab-btn ${mode === 'pin' ? 'active' : ''}`}
            style={{ justifyContent: 'center', fontSize: '0.82rem', padding: '0.5rem' }}
          >
            <Smartphone size={14} aria-hidden="true" /> {t('loginTabPin')}
          </button>
        </div>

        {error && (
          <div
            role="alert"
            style={{
              background: 'var(--danger-soft)',
              color: 'var(--danger-text)',
              padding: '0.65rem 0.85rem',
              borderRadius: 8,
              fontSize: '0.84rem',
              fontWeight: 600,
              marginBottom: '1rem'
            }}
          >
            {error}
          </div>
        )}

        {mode === 'password' ? (
          <form onSubmit={handlePasswordLogin}>
            <div className="form-group">
              <label htmlFor="loginUsername" className="form-label">{t('username')}</label>
              <input
                id="loginUsername"
                type="text"
                className="form-control"
                value={username}
                onChange={e => setUsername(e.target.value)}
                placeholder="Masukkan username"
                autoComplete="username"
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="loginPassword" className="form-label">{t('password')}</label>
              <input
                id="loginPassword"
                type="password"
                className="form-control"
                value={password}
                onChange={e => setPassword(e.target.value)}
                placeholder="Masukkan kata sandi"
                autoComplete="current-password"
                required
              />
            </div>

            <button type="submit" disabled={loading} className="btn btn-primary" style={{ width: '100%', minHeight: 44, marginTop: '0.5rem' }}>
              <UserIcon size={16} aria-hidden="true" /> {loading ? '...' : t('signIn')}
            </button>
          </form>
        ) : (
          <form onSubmit={handlePinPairing}>
            <div className="form-group">
              <label htmlFor="loginPinCode" className="form-label">{t('pairingPinLabel')}</label>
              <input
                id="loginPinCode"
                type="text"
                inputMode="numeric"
                maxLength={6}
                className="form-control mono"
                value={pinCode}
                onChange={e => setPinCode(e.target.value.replace(/\D/g, ''))}
                placeholder="123456"
                style={{ fontSize: '1.25rem', fontWeight: 700, letterSpacing: '0.25rem', textAlign: 'center' }}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="loginDeviceName" className="form-label">{t('deviceNameLabel')}</label>
              <input
                id="loginDeviceName"
                type="text"
                className="form-control"
                value={deviceName}
                onChange={e => setDeviceName(e.target.value)}
                required
              />
            </div>

            <button type="submit" disabled={loading || pinCode.length < 6} className="btn btn-primary" style={{ width: '100%', minHeight: 44, marginTop: '0.5rem' }}>
              <KeyRound size={16} aria-hidden="true" /> {loading ? '...' : t('connectDevice')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
