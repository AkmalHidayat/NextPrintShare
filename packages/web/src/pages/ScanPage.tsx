import React, { useEffect, useState } from 'react';
import {
  Scan as ScanIcon,
  Download,
  RefreshCw,
  Loader2,
  Printer as PrinterIcon,
  Plus,
  CopyCheck,
  FileText
} from 'lucide-react';
import { Printer, ScanJob, Scanner } from '../types';
import { apiFetch, withTokenQuery } from '../services/api';
import { useToast } from '../components/Toast';

interface ScanPageProps {
  printers: Printer[];
  onRefreshQueue?: () => void;
}

export function ScanPage({ printers, onRefreshQueue }: ScanPageProps) {
  const { showToast } = useToast();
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
  const [copyingJobId, setCopyingJobId] = useState<string | null>(null);

  const fetchScanners = async () => {
    setLoadingScanners(true);
    try {
      const data = await apiFetch('/api/v1/scanners');
      if (data.success && Array.isArray(data.scanners)) {
        const enabledOnly = data.scanners.filter((s: Scanner) => s.isEnabled);
        setScanners(enabledOnly);
        if (!selectedScannerId && enabledOnly.length > 0) {
          setSelectedScannerId(enabledOnly[0].id);
        }
      }
    } catch {
      showToast('error', 'Gagal memuat daftar scanner.');
    } finally {
      setLoadingScanners(false);
    }
  };

  const fetchHistory = async () => {
    try {
      const data = await apiFetch('/api/v1/jobs/scan');
      if (data.success && Array.isArray(data.jobs)) {
        setHistory(data.jobs);
      }
    } catch {}
  };

  useEffect(() => {
    fetchScanners();
    fetchHistory();
  }, []);

  useEffect(() => {
    if (!copyTargetPrinterId && printers.length > 0) {
      const enabled = printers.find(p => p.isEnabled && p.canPrint !== false) || printers[0];
      if (enabled) setCopyTargetPrinterId(enabled.id);
    }
  }, [printers]);

  const executeScan = async (appendToJobId?: string) => {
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
        fetchHistory();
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
          options: { copies: 1, paperSize: 'A4', colorMode: colorMode === 'color' ? 'color' : 'monochrome' }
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div className="grid-2" style={{ alignItems: 'start' }}>
        {/* Left: Scanner Selection & Settings */}
        <div className="card">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <ScanIcon size={18} color="var(--primary)" /> Pemindai Dokumen (Scan)
            </h3>
            <button type="button" onClick={fetchScanners} className="btn btn-outline btn-sm">
              <RefreshCw size={13} className={loadingScanners ? 'animate-spin' : ''} /> Segarkan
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
              <label className="form-label">Resolusi (DPI)</label>
              <select className="form-control" value={resolutionDpi} onChange={e => setResolutionDpi(Number(e.target.value))}>
                <option value={150}>150 DPI (Cepat)</option>
                <option value={300}>300 DPI (Standar)</option>
                <option value={600}>600 DPI (Tinggi)</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Mode Warna</label>
              <select className="form-control" value={colorMode} onChange={e => setColorMode(e.target.value as any)}>
                <option value="color">Berwarna (Color)</option>
                <option value="grayscale">Abu-abu (Grayscale)</option>
                <option value="monochrome">Hitam Putih (B&W)</option>
              </select>
            </div>
          </div>

          <div className="grid-form-2">
            <div className="form-group">
              <label className="form-label">Format Berkas</label>
              <select
                className="form-control"
                value={multiPageMode ? 'pdf' : outputFormat}
                disabled={multiPageMode}
                onChange={e => setOutputFormat(e.target.value as any)}
              >
                <option value="pdf">Dokumen PDF</option>
                <option value="png">Gambar PNG</option>
                <option value="jpg">Gambar JPG</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Sumber Kertas</label>
              <select className="form-control" value={source} onChange={e => setSource(e.target.value as any)}>
                <option value="flatbed">Kaca Scanner (Flatbed)</option>
                <option value="adf">Pengumpan Otomatis (ADF)</option>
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
              onClick={() => executeScan()}
              className="btn btn-primary"
              style={{ flex: 1 }}
            >
              {isScanning ? <Loader2 size={18} className="animate-spin" /> : <ScanIcon size={18} />}
              {isScanning ? 'Memindai...' : multiPageMode && activeScanResult ? 'Mulai Dokumen Baru' : 'Pindai Sekarang'}
            </button>

            {multiPageMode && activeScanResult && activeScanResult.format === 'pdf' && (
              <button
                type="button"
                disabled={isScanning}
                onClick={() => executeScan(activeScanResult.jobId)}
                className="btn btn-outline"
              >
                <Plus size={16} /> Tambah Halaman ({activeScanResult.pageCount + 1})
              </button>
            )}
          </div>
        </div>

        {/* Right: Active Scan Result & Digital Photocopy */}
        <div className="card">
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <FileText size={18} color="var(--primary)" /> Hasil Pemindaian &amp; Fotokopi Digital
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
                  <Download size={14} /> Unduh Berkas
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
              <div className="card-subtle" style={{ marginTop: '0.9rem' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: '0.45rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <CopyCheck size={15} color="var(--primary)" /> Fotokopi Digital (Langsung Cetak ke Printer)
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <select
                    className="form-control"
                    style={{ flex: 1, minWidth: 170 }}
                    value={copyTargetPrinterId}
                    onChange={e => setCopyTargetPrinterId(e.target.value)}
                  >
                    {printers.map(p => (
                      <option key={p.id} value={p.id} disabled={!p.isEnabled}>
                        {p.displayName}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={copyingJobId === activeScanResult.jobId}
                    onClick={() => handleDigitalPhotocopy(activeScanResult.jobId)}
                    className="btn btn-primary btn-sm"
                  >
                    <PrinterIcon size={14} /> {copyingJobId === activeScanResult.jobId ? 'Mencetak...' : 'Cetak Hasil Scan'}
                  </button>
                </div>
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
          <button type="button" onClick={fetchHistory} className="btn btn-outline btn-sm">
            <RefreshCw size={13} /> Segarkan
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
                    <td>{new Date(item.created_at).toLocaleString('id-ID')}</td>
                    <td>{item.scanner_display_name || item.scanner_id}</td>
                    <td>
                      {item.resolution_dpi} DPI • {item.output_format.toUpperCase()}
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
                            <Download size={13} /> Unduh
                          </a>
                          <button
                            type="button"
                            onClick={() => handleDigitalPhotocopy(item.id)}
                            disabled={copyingJobId === item.id}
                            className="btn btn-primary btn-sm"
                          >
                            <PrinterIcon size={13} /> Fotokopi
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
