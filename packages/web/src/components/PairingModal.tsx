import React, { useEffect, useState } from 'react';
import { Smartphone, X, Clock } from 'lucide-react';
import { QrCodeBox } from './QrCodeBox';

interface PairingModalProps {
  pairingData: { pinCode: string; qrToken: string; expiresAt: string };
  onClose: () => void;
}

export function PairingModal({ pairingData, onClose }: PairingModalProps) {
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
  const qrPayload = `${window.location.origin}/?pairToken=${encodeURIComponent(pairingData.qrToken)}&pin=${pairingData.pinCode}`;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="card modal-card" onClick={e => e.stopPropagation()} style={{ textAlign: 'center' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <h3 style={{ fontSize: '1.15rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Smartphone size={20} color="var(--primary)" /> Hubungkan Perangkat Baru
          </h3>
          <button onClick={onClose} className="icon-btn" aria-label="Tutup">
            <X size={16} />
          </button>
        </div>

        <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
          Masukkan PIN 6-digit di Klien Desktop / Browser HP atau pindai QR Code di bawah ini:
        </p>

        <div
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
          <Clock size={14} />
          {secondsLeft > 0 ? `Berlaku selama ${mins}:${secs}` : 'Kode PIN sudah kadaluarsa'}
        </div>

        <button onClick={onClose} className="btn btn-primary" style={{ width: '100%', marginTop: '1rem' }}>
          Tutup
        </button>
      </div>
    </div>
  );
}
