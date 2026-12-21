import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { Copy, Check, Download } from 'lucide-react';

interface QrCodeBoxProps {
  value: string;
  label?: string;
  size?: number;
}

function fallbackCopyText(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function QrCodeBox({ value, label, size = 168 }: QrCodeBoxProps) {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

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

  const handleCopy = async () => {
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(value);
        ok = true;
      } else {
        ok = fallbackCopyText(value);
      }
    } catch {
      ok = fallbackCopyText(value);
    }

    if (ok) {
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2000);
    }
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
      {label && (
        <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', wordBreak: 'break-all', textAlign: 'center' }}>
          {label}
        </div>
      )}
      {dataUrl && (
        <img
          src={dataUrl}
          alt={label || 'QR Code'}
          style={{ width: size, height: size, borderRadius: 6, display: 'block' }}
        />
      )}
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button type="button" onClick={() => void handleCopy()} className="btn btn-outline btn-sm">
          {copied ? <Check size={14} color="#15803d" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? 'Tersalin' : 'Salin'}
        </button>
        {dataUrl && (
          <a href={dataUrl} download="nextprintshare-qr.png" className="btn btn-outline btn-sm">
            <Download size={14} aria-hidden="true" /> PNG
          </a>
        )}
      </div>
    </div>
  );
}
