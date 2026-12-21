import React, { useEffect, useState } from 'react';
import { Smartphone, X, Clock } from 'lucide-react';
import { QrCodeBox } from './QrCodeBox';
import { getBridgeDefaultHostId, isBridgeMode } from '../services/api';
import { useI18n } from '../context/I18nContext';

interface PairingModalProps {
  pairingData: { pinCode: string; qrToken: string; expiresAt: string };
  onClose: () => void;
}

export function PairingModal({ pairingData, onClose }: PairingModalProps) {
  const { t } = useI18n();
  const [secondsLeft, setSecondsLeft] = useState<number>(() =>
    Math.max(0, Math.floor((new Date(pairingData.expiresAt).getTime() - Date.now()) / 1000))
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const timer = setInterval(() => {
      const diff = Math.max(0, Math.floor((new Date(pairingData.expiresAt).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
    }, 1000);
    return () => clearInterval(timer);
  }, [pairingData.expiresAt]);

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const secs = String(secondsLeft % 60).padStart(2, '0');

  const qrParams = new URLSearchParams();
  if (isBridgeMode()) {
    const hostId = getBridgeDefaultHostId();
    if (hostId && hostId !== 'default') {
      qrParams.set('host', hostId);
    }
  }
  qrParams.set('pairToken', pairingData.qrToken);
  qrParams.set('pin', pairingData.pinCode);
  const qrPayload = `${window.location.origin}/?${qrParams.toString()}`;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="card modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pairingModalTitle"
        onClick={e => e.stopPropagation()}
        style={{ textAlign: 'center' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <h3 id="pairingModalTitle" style={{ fontSize: '1.15rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Smartphone size={20} color="var(--primary)" aria-hidden="true" /> Hubungkan Perangkat Baru
          </h3>
          <button type="button" onClick={onClose} className="icon-btn" aria-label={t('close')}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
          Masukkan PIN 6-digit di Klien Desktop / Browser HP atau pindai QR Code di bawah ini:
        </p>

        <div
          className="mono"
          style={{
            fontSize: '2.25rem',
            fontWeight: 800,
            letterSpacing: '0.4rem',
            color: 'var(--primary)',
            background: 'var(--primary-soft)',
            border: '2px dashed var(--primary)',
            borderRadius: 12,
            padding: '0.85rem',
            marginBottom: '1rem',
            userSelect: 'all'
          }}
        >
          {pairingData.pinCode}
        </div>

        <QrCodeBox value={qrPayload} label="Scan QR untuk Pairing Otomatis" size={164} />

        <div
          style={{
            marginTop: '1rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '0.4rem',
            fontSize: '0.82rem',
            color: secondsLeft === 0 ? 'var(--danger-text)' : 'var(--text-muted)',
            fontWeight: 600
          }}
        >
          <Clock size={14} aria-hidden="true" />
          {secondsLeft > 0 ? `Berlaku selama ${mins}:${secs}` : 'Kode PIN sudah kadaluarsa'}
        </div>

        <button type="button" onClick={onClose} className="btn btn-primary" style={{ width: '100%', marginTop: '1rem' }}>
          {t('close')}
        </button>
      </div>
    </div>
  );
}
