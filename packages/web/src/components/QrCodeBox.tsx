import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, Check, Download } from 'lucide-react';

interface QrCodeBoxProps {
  value: string;
  label?: string;
  size?: number;
}

export function QrCodeBox({ value, label, size = 168 }: QrCodeBoxProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    if (!value) {
      setDataUrl('');
      return;
    }
    QRCode.toDataURL(value, {
      width: size * 2,
      margin: 2,
      color: {
        dark: '#0f172a',
        light: '#ffffff'
      }
    })
      .then(url => {
        if (active) setDataUrl(url);
      })
      .catch(() => {
        if (active) setDataUrl('');
      });

    return () => {
      active = false;
    };
  }, [value, size]);

  const handleCopy = () => {
    navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (!value) return null;

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '0.6rem',
        padding: '0.85rem',
        background: '#ffffff',
        borderRadius: 10,
        border: '1px solid var(--border)'
      }}
    >
      {label && <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155' }}>{label}</div>}
      {dataUrl && (
        <img
          src={dataUrl}
          alt={label || 'QR Code'}
          style={{ width: size, height: size, borderRadius: 6, display: 'block' }}
        />
      )}
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button type="button" onClick={handleCopy} className="btn btn-outline btn-sm">
          {copied ? <Check size={14} color="#15803d" /> : <Copy size={14} />}
          {copied ? 'Tersalin' : 'Salin'}
        </button>
        {dataUrl && (
          <a href={dataUrl} download="nextprintshare-qr.png" className="btn btn-outline btn-sm">
            <Download size={14} /> PNG
          </a>
        )}
      </div>
    </div>
  );
}
