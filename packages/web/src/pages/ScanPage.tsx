import React, { useCallback, useEffect, useState } from 'react';
import {
  Scan as ScanIcon,
  Download,
  RefreshCw,
  Loader2,
  Printer as PrinterIcon,
  Plus,
  CopyCheck,
  FileText,
  ShieldAlert
} from 'lucide-react';
import { Printer, ScanJob, Scanner, UserProfile } from '../types';
import { apiFetch, withTokenQuery } from '../services/api';
import { useToast } from '../components/Toast';
import { useI18n } from '../context/I18nContext';
import { parseSqliteUtc } from '../utils/date';

interface ScanPageProps {
  user: UserProfile;
  printers: Printer[];
  refreshTrigger?: number;
  onRefreshQueue?: () => void;
}

export function ScanPage({ user, printers, refreshTrigger = 0, onRefreshQueue }: ScanPageProps) {
  const { showToast } = useToast();
  const { t } = useI18n();
  const canScan = user.role === 'admin' || user.canScan !== false;

  const [scanners, setScanners] = useState<Scanner[]>([]);
  const [selectedScannerId, setSelectedScannerId] = useState('');
  const [loadingScanners, setLoadingScanners] = useState(false);

  const [resolutionDpi, setResolutionDpi] = useState(300);
  const [colorMode, setColorMode] = useState<'color' | 'grayscale' | 'monochrome'>('color');
  const [outputFormat, setOutputFormat] = useState<'pdf' | 'png' | 'jpg'>('pdf');
  const [source, setSource] = useState<'flatbed' | 'adf'>('flatbed');
  const [multiPageMode, setMultiPageMode] = useState(false);

  const [isScanning, setIsScanning] = useState(false);
  const [activeScanResult, setActiveScanResult] = useState<{
    jobId: string;
    downloadUrl: string;
    format: string;
    pageCount: number;
  } | null>(null);

  const [history, setHistory] = useState<ScanJob[]>([]);
  const [copyTargetPrinterId, setCopyTargetPrinterId] = useState('');
  const [copyCopies, setCopyCopies] = useState(1);
  const [copyPaperSize, setCopyPaperSize] = useState('A4');
  const [copyColorMode, setCopyColorMode] = useState<'color' | 'monochrome'>('color');
  const [copyingJobId, setCopyingJobId] = useState<string | null>(null);

  const usablePrinters = printers.filter(p => p.isEnabled && p.canPrint !== false);
  const selectedScanner = scanners.find(s => s.id === selectedScannerId) || null;

  const fetchScanners = useCallback(async (forceRefresh = false) => {
    setLoadingScanners(true);
    try {
      const data = await apiFetch(`/api/v1/scanners${forceRefresh ? '?refresh=1' : ''}`);
      if (data.success && Array.isArray(data.scanners)) {
        const enabledOnly = data.scanners.filter((s: Scanner) => s.isEnabled);
        setScanners(enabledOnly);
        setSelectedScannerId(prev => {
          if (prev && enabledOnly.some((s: Scanner) => s.id === prev)) return prev;
          return enabledOnly[0]?.id || '';
        });
      }
    } catch {
      showToast('error', 'Gagal memuat daftar scanner.');
    } finally {
      setLoadingScanners(false);
    }
  }, [showToast]);

  const fetchHistory = useCallback(async () => {
    try {
      const data = await apiFetch('/api/v1/jobs/scan');
      if (data.success && Array.isArray(data.jobs)) {
        setHistory(data.jobs);
      }
    } catch {}
  }, []);

  useEffect(() => {
    if (!canScan) return;
    void fetchScanners();
    void fetchHistory();
  }, [canScan, fetchScanners, fetchHistory]);

  useEffect(() => {
    if (!canScan || refreshTrigger === 0) return;
    void fetchScanners();
    void fetchHistory();
  }, [canScan, refreshTrigger, fetchScanners, fetchHistory]);

  useEffect(() => {
    if (usablePrinters.length === 0) {
      setCopyTargetPrinterId('');
      return;
    }
    if (!usablePrinters.some(p => p.id === copyTargetPrinterId)) {
      const fallback = usablePrinters.find(p => p.isDefault) || usablePrinters[0];
      if (fallback) setCopyTargetPrinterId(fallback.id);
    }
  }, [usablePrinters, copyTargetPrinterId]);

  // Enforce selected scanner capabilities
  useEffect(() => {
    if (!selectedScanner) return;
    const caps = selectedScanner.capabilities;
    if (caps.resolutionsDpi.length > 0 && !caps.resolutionsDpi.includes(resolutionDpi)) {
      setResolutionDpi(caps.resolutionsDpi[0]);
    }
    if (caps.colorModes.length > 0 && !caps.colorModes.includes(colorMode)) {
      setColorMode(caps.colorModes[0]);
    }
    if (caps.formats.length > 0 && !caps.formats.includes(outputFormat)) {
      setOutputFormat(caps.formats[0]);
    }
    if (caps.sources.length > 0 && !caps.sources.includes(source)) {
      setSource(caps.sources[0]);
    }
  }, [selectedScanner, resolutionDpi, colorMode, outputFormat, source]);

  const executeScan = async (appendToJobId?: string) => {
    if (!canScan) {
      showToast('error', t('scanNoPermission'));
      return;
    }
    if (!selectedScannerId) {
      showToast('error', 'Pilih scanner terlebih dahulu.');
      return;
    }

    setIsScanning(true);
    try {
      const data = await apiFetch(`/api/v1/scanners/${selectedScannerId}/scan`, {
        method: 'POST',
        body: JSON.stringify({
          resolutionDpi,
          colorMode,
          outputFormat: multiPageMode || appendToJobId ? 'pdf' : outputFormat,
          source,
          appendToJobId
        })
      });

      if (data.success) {
        setActiveScanResult(prev => ({
          jobId: data.jobId,
          downloadUrl: data.downloadUrl,
          format: data.format,
          pageCount: appendToJobId && prev ? prev.pageCount + 1 : 1
        }));
        showToast('success', data.message || 'Pemindaian selesai!');
        void fetchHistory();
      } else {
        showToast('error', data.message || 'Pemindaian gagal.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi layanan scanner.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleDigitalPhotocopy = async (scanJobId: string) => {
    if (!copyTargetPrinterId) {
      showToast('error', 'Pilih printer tujuan untuk fotokopi digital.');
      return;
    }
    setCopyingJobId(scanJobId);
    try {
      const data = await apiFetch(`/api/v1/scanners/jobs/${scanJobId}/print`, {
        method: 'POST',
        body: JSON.stringify({
          printerId: copyTargetPrinterId,
          options: {
            copies: Math.max(1, Math.min(99, copyCopies)),
            paperSize: copyPaperSize,
            colorMode: copyColorMode
          }
        })
      });
      if (data.success) {
        showToast('success', data.message || 'Fotokopi digital dikirim ke printer!');
        onRefreshQueue?.();
      } else {
        showToast('error', data.message || 'Gagal mencetak fotokopi.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    } finally {
      setCopyingJobId(null);
    }
  };

  if (!canScan) {
    return (
      <div className="card" style={{ maxWidth: 520, margin: '2rem auto', textAlign: 'center', padding: '2rem' }}>
        <ShieldAlert size={36} color="var(--warning-text)" style={{ margin: '0 auto 0.75rem' }} aria-hidden="true" />
        <h2 style={{ fontSize: '1.1rem', fontWeight: 700, marginBottom: '0.45rem' }}>{t('scanTitle')}</h2>
        <p style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>{t('scanNoPermission')}</p>
      </div>
    );
  }

  const availableDpi = selectedScanner?.capabilities.resolutionsDpi.length
    ? selectedScanner.capabilities.resolutionsDpi
    : [150, 300, 600];
  const availableColors = selectedScanner?.capabilities.colorModes.length
    ? selectedScanner.capabilities.colorModes
    : (['color', 'grayscale', 'monochrome'] as const);
  const availableFormats = selectedScanner?.capabilities.formats.length
    ? selectedScanner.capabilities.formats
    : (['pdf', 'png', 'jpg'] as const);
  const availableSources = selectedScanner?.capabilities.sources.length
    ? selectedScanner.capabilities.sources
    : (['flatbed', 'adf'] as const);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div className="grid-2" style={{ alignItems: 'start' }}>
        {/* Left: Scanner Selection & Settings */}
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <h2 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <ScanIcon size={18} color="var(--primary)" aria-hidden="true" /> {t('scanTitle')}
            </h2>
            <button type="button" onClick={() => void fetchScanners(true)} className="btn btn-outline btn-sm">
              <RefreshCw size={13} className={loadingScanners ? 'animate-spin' : ''} aria-hidden="true" /> {t('refresh')}
            </button>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '1rem' }}>
            {scanners.length === 0 ? (
              <div className="card-subtle" style={{ textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.84rem' }}>
                {loadingScanners ? 'Memindai daftar scanner...' : 'Belum ada scanner aktif yang diaktifkan oleh Admin.'}
              </div>
            ) : (
              scanners.map(s => (
                <label
                  key={s.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '0.75rem 0.9rem',
                    border: selectedScannerId === s.id ? '2px solid var(--primary)' : '1px solid var(--border)',
                    borderRadius: 8,
                    background: selectedScannerId === s.id ? 'var(--primary-soft)' : 'var(--bg-surface)',
                    cursor: 'pointer'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                    <input
                      type="radio"
                      name="scanner"
                      checked={selectedScannerId === s.id}
                      onChange={() => setSelectedScannerId(s.id)}
                      style={{ accentColor: 'var(--primary)' }}
                    />
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.9rem' }}>{s.displayName}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        {s.capabilities.resolutionsDpi.join(' / ')} DPI
                      </div>
                    </div>
                  </div>
                  <span className="badge badge-success">Siap</span>
                </label>
              ))
            )}
          </div>

          <div className="grid-form-2">
            <div className="form-group">
              <label htmlFor="scanDpiSelect" className="form-label">Resolusi (DPI)</label>
              <select id="scanDpiSelect" className="form-control" value={resolutionDpi} onChange={e => setResolutionDpi(Number(e.target.value))}>
                {availableDpi.map(dpi => (
                  <option key={dpi} value={dpi}>
                    {dpi} DPI {dpi <= 150 ? '(Cepat)' : dpi === 300 ? '(Standar)' : '(Tinggi)'}
                  </option>
                ))}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="scanColorSelect" className="form-label">Mode Warna</label>
              <select id="scanColorSelect" className="form-control" value={colorMode} onChange={e => setColorMode(e.target.value as 'color' | 'grayscale' | 'monochrome')}>
                {availableColors.includes('color') && <option value="color">Berwarna (Color)</option>}
                {availableColors.includes('grayscale') && <option value="grayscale">Abu-abu (Grayscale)</option>}
                {availableColors.includes('monochrome') && <option value="monochrome">Hitam Putih (B&W)</option>}
              </select>
            </div>
          </div>

          <div className="grid-form-2">
            <div className="form-group">
              <label htmlFor="scanFormatSelect" className="form-label">Format Berkas</label>
              <select
                id="scanFormatSelect"
                className="form-control"
                value={multiPageMode ? 'pdf' : outputFormat}
                disabled={multiPageMode}
                onChange={e => setOutputFormat(e.target.value as 'pdf' | 'png' | 'jpg')}
              >
                {availableFormats.includes('pdf') && <option value="pdf">Dokumen PDF</option>}
                {availableFormats.includes('png') && <option value="png">Gambar PNG</option>}
                {availableFormats.includes('jpg') && <option value="jpg">Gambar JPG</option>}
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="scanSourceSelect" className="form-label">Sumber Kertas</label>
              <select id="scanSourceSelect" className="form-control" value={source} onChange={e => setSource(e.target.value as 'flatbed' | 'adf')}>
                {availableSources.includes('flatbed') && <option value="flatbed">Kaca Scanner (Flatbed)</option>}
                {availableSources.includes('adf') && <option value="adf">Pengumpan Otomatis (ADF)</option>}
              </select>
            </div>
          </div>

          <label className="card-subtle" style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600, marginBottom: '1rem' }}>
            <input
              type="checkbox"
              checked={multiPageMode}
              onChange={e => {
                setMultiPageMode(e.target.checked);
                if (e.target.checked) setOutputFormat('pdf');
              }}
              style={{ accentColor: 'var(--primary)' }}
            />
            Mode Multi-Halaman (Gabungkan beberapa lembar menjadi 1 PDF)
          </label>

          <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              disabled={isScanning || !selectedScannerId}
              onClick={() => void executeScan()}
              className="btn btn-primary"
              style={{ flex: 1 }}
            >
              {isScanning ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <ScanIcon size={18} aria-hidden="true" />}
              {isScanning ? t('scanning') : multiPageMode && activeScanResult ? 'Mulai Dokumen Baru' : t('scanNow')}
            </button>

            {multiPageMode && activeScanResult && activeScanResult.format === 'pdf' && (
              <button
                type="button"
                disabled={isScanning}
                onClick={() => void executeScan(activeScanResult.jobId)}
                className="btn btn-outline"
              >
                <Plus size={16} aria-hidden="true" /> Tambah Halaman ({activeScanResult.pageCount + 1})
              </button>
            )}
          </div>
        </div>

        {/* Right: Active Scan Result & Digital Photocopy */}
        <div className="card">
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <FileText size={18} color="var(--primary)" aria-hidden="true" /> Hasil Pemindaian &amp; Fotokopi Digital
          </h3>

          {activeScanResult ? (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <span className="badge badge-success">
                  Siap ({activeScanResult.format.toUpperCase()}, {activeScanResult.pageCount} halaman)
                </span>
                <a
                  href={withTokenQuery(activeScanResult.downloadUrl)}
                  download={`scan_${activeScanResult.jobId}.${activeScanResult.format}`}
                  className="btn btn-primary btn-sm"
                >
                  <Download size={14} aria-hidden="true" /> Unduh Berkas
                </a>
              </div>

              {activeScanResult.format === 'pdf' ? (
                <iframe
                  title="Scan Preview"
                  src={withTokenQuery(activeScanResult.downloadUrl)}
                  style={{ width: '100%', height: 280, borderRadius: 8, border: '1px solid var(--border)' }}
                />
              ) : (
                <img
                  src={withTokenQuery(activeScanResult.downloadUrl)}
                  alt="Hasil Scan"
                  style={{ width: '100%', maxHeight: 280, objectFit: 'contain', borderRadius: 8, border: '1px solid var(--border)' }}
                />
              )}

              {/* Digital Photocopy */}
              <div className="card-subtle" style={{ marginTop: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <CopyCheck size={15} color="var(--primary)" aria-hidden="true" /> Fotokopi Digital (Langsung Cetak ke Printer)
                </div>
                <div className="grid-form-2" style={{ gap: '0.5rem' }}>
                  <div>
                    <label htmlFor="copyPrinterSelect" className="form-label">Printer Tujuan</label>
                    <select
                      id="copyPrinterSelect"
                      className="form-control"
                      value={copyTargetPrinterId}
                      onChange={e => setCopyTargetPrinterId(e.target.value)}
                    >
                      {usablePrinters.length === 0 ? (
                        <option value="">Tidak ada printer aktif</option>
                      ) : (
                        usablePrinters.map(p => (
                          <option key={p.id} value={p.id}>{p.displayName}</option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="copyPaperSelect" className="form-label">Kertas</label>
                    <select
                      id="copyPaperSelect"
                      className="form-control"
                      value={copyPaperSize}
                      onChange={e => setCopyPaperSize(e.target.value)}
                    >
                      <option value="A4">A4</option>
                      <option value="F4">F4 / Folio</option>
                      <option value="Letter">Letter</option>
                      <option value="Legal">Legal</option>
                    </select>
                  </div>
                </div>
                <div className="grid-form-2" style={{ gap: '0.5rem' }}>
                  <div>
                    <label htmlFor="copyCopiesInput" className="form-label">Salinan</label>
                    <input
                      id="copyCopiesInput"
                      type="number"
                      min={1}
                      max={99}
                      className="form-control"
                      value={copyCopies}
                      onChange={e => setCopyCopies(Math.max(1, Math.min(99, parseInt(e.target.value, 10) || 1)))}
                    />
                  </div>
                  <div>
                    <label htmlFor="copyColorSelect" className="form-label">Warna Cetak</label>
                    <select
                      id="copyColorSelect"
                      className="form-control"
                      value={copyColorMode}
                      onChange={e => setCopyColorMode(e.target.value as 'color' | 'monochrome')}
                    >
                      <option value="color">Berwarna</option>
                      <option value="monochrome">Hitam Putih</option>
                    </select>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={!copyTargetPrinterId || copyingJobId === activeScanResult.jobId}
                  onClick={() => void handleDigitalPhotocopy(activeScanResult.jobId)}
                  className="btn btn-primary btn-sm"
                  style={{ width: '100%' }}
                >
                  <PrinterIcon size={14} aria-hidden="true" />{' '}
                  {copyingJobId === activeScanResult.jobId ? 'Mencetak...' : `Cetak Hasil Scan (${copyCopies}x)`}
                </button>
              </div>
            </div>
          ) : (
            <div style={{ textAlign: 'center', padding: '3rem 1rem', color: 'var(--text-muted)', fontSize: '0.88rem' }}>
              Belum ada hasil pemindaian pada sesi ini. Letakkan dokumen di scanner lalu klik Pindai Sekarang.
            </div>
          )}
        </div>
      </div>

      {/* Scan History Table */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem' }}>
          <h3 style={{ fontSize: '1rem', fontWeight: 700 }}>Riwayat Pemindaian Terbaru</h3>
          <button type="button" onClick={() => void fetchHistory()} className="btn btn-outline btn-sm">
            <RefreshCw size={13} aria-hidden="true" /> {t('refresh')}
          </button>
        </div>

        {history.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--text-muted)', fontSize: '0.86rem' }}>
            Belum ada riwayat scan.
          </div>
        ) : (
          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Waktu</th>
                  <th>Scanner</th>
                  <th>Resolusi &amp; Format</th>
                  <th>Ukuran</th>
                  <th>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {history.map(item => (
                  <tr key={item.id}>
                    <td>{parseSqliteUtc(item.created_at).toLocaleString('id-ID')}</td>
                    <td>{item.scanner_display_name || item.scanner_id}</td>
                    <td>
                      {item.resolution_dpi} DPI · {item.output_format.toUpperCase()}
                    </td>
                    <td>{(item.file_size / 1024).toFixed(1)} KB</td>
                    <td>
                      {item.hasFile ? (
                        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <a
                            href={withTokenQuery(item.downloadUrl)}
                            download={`scan_${item.id}.${item.output_format}`}
                            className="btn btn-outline btn-sm"
                          >
                            <Download size={13} aria-hidden="true" /> Unduh
                          </a>
                          <button
                            type="button"
                            onClick={() => void handleDigitalPhotocopy(item.id)}
                            disabled={!copyTargetPrinterId || copyingJobId === item.id}
                            className="btn btn-primary btn-sm"
                          >
                            <PrinterIcon size={13} aria-hidden="true" /> Fotokopi
                          </button>
                        </div>
                      ) : (
                        <span className="badge badge-neutral">Kedaluwarsa</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
