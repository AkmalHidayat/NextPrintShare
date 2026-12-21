import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Printer as PrinterIcon,
  UploadCloud,
  FileText,
  RefreshCw,
  Loader2,
  Bookmark,
  Plus,
  Trash2,
  Shield,
  X,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { Printer, PrintJobOptions, PrintPreset, Quota, UserProfile } from '../types';
import { apiFetch } from '../services/api';
import { useI18n } from '../context/I18nContext';
import { useToast } from '../components/Toast';
import { PrintPreview } from '../components/PrintPreview';

interface PrintPageProps {
  printers: Printer[];
  loadingPrinters: boolean;
  onRefreshPrinters: () => void;
  user: UserProfile;
  quota: Quota | null;
  onPrintCompleted: () => void;
}

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const PRINT_PREFS_KEY = 'nps_print_prefs';

const DEFAULT_PAPER_SIZES: Array<{ value: string; label: string }> = [
  { value: 'A4', label: 'A4 (210 x 297 mm)' },
  { value: 'F4', label: 'F4 / Folio (210 x 330 mm)' },
  { value: 'Letter', label: 'Letter (8.5 x 11 in)' },
  { value: 'Legal', label: 'Legal (8.5 x 14 in)' },
  { value: 'Statement', label: 'Statement' }
];

const BUILTIN_PRESETS: Array<{ name: string; options: Partial<PrintJobOptions> }> = [
  {
    name: 'Hemat Kertas (B&W + Duplex)',
    options: { colorMode: 'monochrome', duplex: 'duplex_long', paperSize: 'A4', scale: 100 }
  },
  {
    name: 'Dokumen Warna Standar',
    options: { colorMode: 'color', duplex: 'simplex', paperSize: 'A4', orientation: 'portrait', scale: 100 }
  }
];

function loadSavedPrefs(): Partial<PrintJobOptions> {
  try {
    const raw = localStorage.getItem(PRINT_PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<PrintJobOptions>;
  } catch {
    return {};
  }
}

export function PrintPage({
  printers,
  loadingPrinters,
  onRefreshPrinters,
  user,
  quota,
  onPrintCompleted
}: PrintPageProps) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const initialPrefs = useRef(loadSavedPrefs()).current;

  const [selectedPrinterId, setSelectedPrinterId] = useState<string>(() => localStorage.getItem('nps_last_printer') || '');
  const [files, setFiles] = useState<File[]>([]);
  const [previewIdx, setPreviewIdx] = useState<number>(0);
  const [dragActive, setDragActive] = useState(false);

  const [copies, setCopies] = useState(1);
  const [paperSize, setPaperSize] = useState(initialPrefs.paperSize || 'A4');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>(
    initialPrefs.orientation === 'landscape' ? 'landscape' : 'portrait'
  );
  const [colorMode, setColorMode] = useState<'color' | 'monochrome'>(
    initialPrefs.colorMode === 'monochrome' ? 'monochrome' : 'color'
  );
  const [duplex, setDuplex] = useState<'simplex' | 'duplex_long' | 'duplex_short'>(
    initialPrefs.duplex === 'duplex_long' || initialPrefs.duplex === 'duplex_short' ? initialPrefs.duplex : 'simplex'
  );
  const [scale, setScale] = useState(100);
  const [pageRange, setPageRange] = useState('');
  const [priority, setPriority] = useState<'low' | 'normal' | 'high' | 'urgent'>('normal');
  const [holdForPin, setHoldForPin] = useState(false);
  const [pinCode, setPinCode] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [presets, setPresets] = useState<PrintPreset[]>([]);
  const [newPresetName, setNewPresetName] = useState('');
  const [showSavePreset, setShowSavePreset] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [windowDragging, setWindowDragging] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const usablePrinters = printers.filter(p => p.isEnabled && p.canPrint !== false);
  const selectedPrinter = usablePrinters.find(p => p.id === selectedPrinterId);

  // Refs for mount-only window event listeners
  const filesCountRef = useRef(files.length);
  const selectedPrinterIdRef = useRef(selectedPrinterId);
  const isSubmittingRef = useRef(isSubmitting);
  filesCountRef.current = files.length;
  selectedPrinterIdRef.current = selectedPrinterId;
  isSubmittingRef.current = isSubmitting;

  const addFiles = useCallback(
    (incoming: FileList | File[]) => {
      const list = Array.from(incoming);
      if (list.length === 0) return;
      const accepted: File[] = [];
      const rejected: string[] = [];
      for (const f of list) {
        if (f.size > MAX_FILE_BYTES) {
          rejected.push(f.name);
        } else {
          accepted.push(f);
        }
      }
      if (rejected.length > 0) {
        showToast('error', `Berkas melebihi batas 50 MB: ${rejected.join(', ')}`);
      }
      if (accepted.length > 0) {
        setFiles(prev => [...prev, ...accepted]);
      }
    },
    [showToast]
  );

  const addFilesRef = useRef(addFiles);
  addFilesRef.current = addFiles;

  useEffect(() => {
    if (printers.length === 0) return;
    const savedOk = printers.find(p => p.id === selectedPrinterId && p.isEnabled && p.canPrint !== false);
    if (!savedOk) {
      const fallback =
        printers.find(p => p.isDefault && p.isEnabled && p.canPrint !== false) ||
        printers.find(p => p.isEnabled && p.canPrint !== false) ||
        printers[0];
      if (fallback) setSelectedPrinterId(fallback.id);
    }
  }, [printers, selectedPrinterId]);

  useEffect(() => {
    if (selectedPrinterId) {
      localStorage.setItem('nps_last_printer', selectedPrinterId);
    }
  }, [selectedPrinterId]);

  // Persist common print preferences
  useEffect(() => {
    try {
      localStorage.setItem(PRINT_PREFS_KEY, JSON.stringify({ paperSize, orientation, colorMode, duplex }));
    } catch {}
  }, [paperSize, orientation, colorMode, duplex]);

  // Enforce printer capabilities when selectedPrinter changes
  useEffect(() => {
    if (!selectedPrinter) return;
    const caps = selectedPrinter.capabilities;
    if (!caps.supportsColor && colorMode === 'color') {
      setColorMode('monochrome');
    }
    if (!caps.supportsDuplex && duplex !== 'simplex') {
      setDuplex('simplex');
    }
    if (caps.copiesMax && copies > caps.copiesMax) {
      setCopies(caps.copiesMax);
    }
  }, [selectedPrinter, colorMode, duplex, copies]);

  const loadPresets = useCallback(async () => {
    try {
      const data = await apiFetch('/api/v1/presets');
      if (data.success && Array.isArray(data.presets)) {
        setPresets(data.presets);
      }
    } catch {}
  }, []);

  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  // Mount-only window shortcuts & drag-and-drop listeners (prevents dragDepth reset)
  useEffect(() => {
    let dragDepth = 0;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        fileInputRef.current?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (filesCountRef.current > 0 && selectedPrinterIdRef.current && !isSubmittingRef.current) {
          e.preventDefault();
          formRef.current?.requestSubmit();
        }
      }
    };
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      const items = e.clipboardData?.files;
      if (items && items.length > 0) {
        e.preventDefault();
        addFilesRef.current(items);
        showToast('info', `${items.length} berkas dari clipboard ditambahkan ke daftar cetak.`);
      }
    };
    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
        dragDepth++;
        setWindowDragging(true);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) setWindowDragging(false);
      }
    };
    const onDrop = (e: DragEvent) => {
      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        dragDepth = 0;
        setWindowDragging(false);
        addFilesRef.current(e.dataTransfer.files);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [showToast]);

  const applyPreset = (opts: Partial<PrintJobOptions>) => {
    if (opts.copies) setCopies(opts.copies);
    if (opts.paperSize) setPaperSize(opts.paperSize);
    if (opts.orientation) setOrientation(opts.orientation);
    if (opts.colorMode) {
      if (opts.colorMode === 'color' && selectedPrinter && !selectedPrinter.capabilities.supportsColor) {
        setColorMode('monochrome');
      } else {
        setColorMode(opts.colorMode);
      }
    }
    if (opts.duplex) {
      if (opts.duplex !== 'simplex' && selectedPrinter && !selectedPrinter.capabilities.supportsDuplex) {
        setDuplex('simplex');
      } else {
        setDuplex(opts.duplex);
      }
    }
    if (opts.scale) setScale(opts.scale);
    showToast('info', 'Preset pengaturan cetak diterapkan.');
  };

  const handleSavePreset = async () => {
    if (!newPresetName.trim()) return;
    try {
      const data = await apiFetch('/api/v1/presets', {
        method: 'POST',
        body: JSON.stringify({
          name: newPresetName.trim(),
          options: { copies, paperSize, orientation, colorMode, duplex, scale }
        })
      });
      if (data.success) {
        setNewPresetName('');
        setShowSavePreset(false);
        void loadPresets();
        showToast('success', 'Preset pribadi tersimpan.');
      } else {
        showToast('error', data.message || 'Gagal menyimpan preset.');
      }
    } catch {
      showToast('error', 'Gagal menyimpan preset.');
    }
  };

  const handleDeletePreset = async (id: string, name: string) => {
    if (!window.confirm(`Hapus preset "${name}"?`)) return;
    try {
      const data = await apiFetch(`/api/v1/presets/${id}`, { method: 'DELETE' });
      if (data.success !== false) {
        showToast('info', 'Preset dihapus.');
        void loadPresets();
      } else {
        showToast('error', data.message || 'Gagal menghapus preset.');
      }
    } catch {
      showToast('error', 'Gagal menghubungi server.');
    }
  };

  const handlePrintSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (files.length === 0) {
      showToast('error', 'Pilih minimal 1 berkas dokumen terlebih dahulu.');
      return;
    }
    if (!selectedPrinterId) {
      showToast('error', 'Pilih printer tujuan terlebih dahulu.');
      return;
    }
    if (holdForPin && !/^\d{4,6}$/.test(pinCode.trim())) {
      showToast('error', 'Secure Print membutuhkan PIN 4 sampai 6 digit angka.');
      return;
    }

    setIsSubmitting(true);
    let successCount = 0;
    let queuedCount = 0;
    const failedFiles: File[] = [];

    try {
      for (const file of files) {
        const formData = new FormData();
        formData.append('file', file);
        formData.append(
          'options',
          JSON.stringify({
            copies,
            paperSize,
            orientation,
            colorMode,
            duplex,
            scale,
            pageRange: pageRange.trim() || undefined,
            priority: user.role === 'admin' ? priority : 'normal',
            holdForPin,
            pinCode: holdForPin ? pinCode.trim() : undefined
          })
        );

        try {
          const data = await apiFetch(`/api/v1/printers/${selectedPrinterId}/print`, {
            method: 'POST',
            body: formData
          });

          if (data.success) {
            successCount++;
            if (data.queued) queuedCount++;
          } else {
            failedFiles.push(file);
            showToast('error', `${file.name}: ${data.message || 'Gagal mencetak'}`);
          }
        } catch {
          failedFiles.push(file);
          showToast('error', `${file.name}: Gagal menghubungi server NextPrintShare.`);
        }
      }

      if (successCount > 0) {
        showToast(
          'success',
          holdForPin
            ? `${successCount} dokumen ditahan dengan Secure PIN.`
            : queuedCount > 0
              ? `${successCount} dokumen masuk antrean cetak PC Host.`
              : `${successCount} dokumen berhasil diproses ke printer.`
        );
        setFiles(failedFiles);
        setPreviewIdx(0);
        if (failedFiles.length === 0 && fileInputRef.current) {
          fileInputRef.current.value = '';
        }
        onPrintCompleted();
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const maxCopies = selectedPrinter?.capabilities.copiesMax || 99;
  const supportsColor = selectedPrinter ? selectedPrinter.capabilities.supportsColor : true;
  const supportsDuplex = selectedPrinter ? selectedPrinter.capabilities.supportsDuplex : true;
  const paperSizeOptions = (() => {
    const capsSizes = selectedPrinter?.capabilities.paperSizes;
    if (capsSizes && capsSizes.length > 0) {
      const knownMap = new Map(DEFAULT_PAPER_SIZES.map(s => [s.value.toLowerCase(), s]));
      const merged = capsSizes.map(size => knownMap.get(size.toLowerCase()) || { value: size, label: size });
      if (!merged.some(m => m.value === paperSize)) {
        merged.unshift({ value: paperSize, label: paperSize });
      }
      return merged;
    }
    return DEFAULT_PAPER_SIZES;
  })();

  const activePreviewFile = files[previewIdx] || files[0] || null;
  const advancedSummary = [
    duplex !== 'simplex' ? (duplex === 'duplex_long' ? 'Duplex Panjang' : 'Duplex Pendek') : null,
    scale !== 100 ? `Skala ${scale}%` : null,
    holdForPin ? 'Secure PIN' : null,
    user.role === 'admin' && priority !== 'normal' ? `Prioritas ${priority}` : null
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      {windowDragging && (
        <div className="window-drop-overlay" aria-live="polite">
          <div className="window-drop-box">
            <UploadCloud size={44} color="var(--primary)" style={{ margin: '0 auto 0.65rem' }} aria-hidden="true" />
            <div style={{ fontSize: '1.05rem', fontWeight: 700 }}>Lepaskan berkas di sini untuk masuk daftar cetak</div>
            <p style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: 4 }}>
              Mendukung PDF, Word, Excel, PowerPoint, gambar, dan teks
            </p>
          </div>
        </div>
      )}

      <form ref={formRef} onSubmit={handlePrintSubmit} className="print-workspace">
        {/* Left Column (42%): Printer + Upload + Settings + Print CTA */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.1rem' }}>
          <div className="card" style={{ padding: usablePrinters.length === 1 ? '0.9rem 1.1rem' : undefined }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: usablePrinters.length === 1 ? '0.55rem' : '0.85rem' }}>
              <h2 style={{ fontSize: '0.98rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                <PrinterIcon size={18} color="var(--primary)" aria-hidden="true" /> {t('selectPrinter')}
              </h2>
              <button type="button" onClick={onRefreshPrinters} className="btn btn-outline btn-sm">
                <RefreshCw size={13} className={loadingPrinters ? 'animate-spin' : ''} aria-hidden="true" /> {t('refresh')}
              </button>
            </div>

            {usablePrinters.length === 0 ? (
              <div className="card-subtle" style={{ textAlign: 'center', padding: '1rem', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                {loadingPrinters
                  ? 'Mendeteksi printer aktif...'
                  : 'Belum ada printer aktif yang tersedia untuk akun Anda. Hubungi Admin atau klik Segarkan.'}
              </div>
            ) : usablePrinters.length === 1 ? (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.6rem',
                  padding: '0.65rem 0.85rem',
                  border: '1.5px solid var(--primary)',
                  borderRadius: 8,
                  background: 'var(--primary-soft)'
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {usablePrinters[0].displayName}
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {usablePrinters[0].capabilities.supportsColor ? 'Warna' : 'B&W'} · {usablePrinters[0].capabilities.supportsDuplex ? 'Duplex' : '1-Sisi'}
                  </div>
                </div>
                <span className="badge badge-success">
                  {usablePrinters[0].status === 'idle' ? 'Siap' : usablePrinters[0].status}
                </span>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {usablePrinters.map(p => {
                  const isSelected = selectedPrinterId === p.id;
                  return (
                    <label
                      key={p.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.6rem',
                        padding: '0.7rem 0.85rem',
                        border: isSelected ? '2px solid var(--primary)' : '1px solid var(--border)',
                        borderRadius: 8,
                        background: isSelected ? 'var(--primary-soft)' : 'var(--bg-surface)',
                        cursor: 'pointer'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', minWidth: 0 }}>
                        <input
                          type="radio"
                          name="printer"
                          value={p.id}
                          checked={isSelected}
                          onChange={() => setSelectedPrinterId(p.id)}
                          style={{ accentColor: 'var(--primary)' }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: '0.9rem', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {p.displayName}
                            {p.isDefault && <span className="badge badge-neutral" style={{ marginLeft: 6, fontSize: '0.68rem' }}>Default</span>}
                          </div>
                          <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                            {p.capabilities.supportsColor ? 'Warna' : 'B&W'} · {p.capabilities.supportsDuplex ? 'Duplex' : '1-Sisi'}
                          </div>
                        </div>
                      </div>
                      <span className={`badge ${p.status === 'idle' ? 'badge-success' : 'badge-warning'}`}>
                        {p.status === 'idle' ? 'Siap' : p.status}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {/* Multi-file Dropzone */}
          <div className="card">
            <h3 style={{ fontSize: '1.02rem', fontWeight: 700, marginBottom: '0.75rem', display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <UploadCloud size={18} color="var(--primary)" aria-hidden="true" /> {t('uploadDocs')}
            </h3>

            <div
              role="button"
              tabIndex={0}
              aria-label={t('dropHint')}
              className={`dropzone ${dragActive ? 'active' : ''}`}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={e => {
                e.preventDefault();
                e.stopPropagation();
                setDragActive(true);
              }}
              onDragLeave={e => {
                e.stopPropagation();
                setDragActive(false);
              }}
              onDrop={e => {
                e.preventDefault();
                e.stopPropagation();
                setDragActive(false);
                setWindowDragging(false);
                if (e.dataTransfer.files) addFiles(e.dataTransfer.files);
              }}
            >
              <input
                type="file"
                ref={fileInputRef}
                multiple
                style={{ display: 'none' }}
                accept=".pdf,.png,.jpg,.jpeg,.webp,.bmp,.gif,.txt,.md,.csv,.tsv,.json,.xml,.log,.html,.htm,.docx,.doc,.rtf,.odt,.xlsx,.xls,.ods,.pptx,.ppt,.odp"
                onChange={e => {
                  if (e.target.files) addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <UploadCloud size={38} color="var(--primary)" style={{ marginBottom: '0.4rem' }} aria-hidden="true" />
              <p style={{ fontWeight: 700, fontSize: '0.9rem' }}>{t('dropHint')}</p>
              <p style={{ fontSize: '0.77rem', color: 'var(--text-muted)', marginTop: 3 }}>{t('dropSubHint')}</p>
            </div>

            {files.length > 0 && (
              <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                {files.map((f, idx) => (
                  <div
                    key={`${f.name}-${f.size}-${idx}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      borderRadius: 6,
                      background: previewIdx === idx ? 'var(--primary-soft)' : 'var(--bg-subtle)',
                      border: previewIdx === idx ? '1px solid var(--primary)' : '1px solid var(--border)',
                      padding: '0.25rem 0.45rem'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setPreviewIdx(idx)}
                      aria-pressed={previewIdx === idx}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        padding: '0.35rem 0.35rem',
                        textAlign: 'left',
                        minHeight: 36
                      }}
                    >
                      <FileText size={16} color="var(--primary)" aria-hidden="true" />
                      <span style={{ fontSize: '0.84rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {f.name}
                      </span>
                      <span className="mono" style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', flexShrink: 0 }}>
                        ({(f.size / 1024).toFixed(0)} KB)
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Hapus ${f.name}`}
                      onClick={() => {
                        setFiles(prev => {
                          const next = prev.filter((_, i) => i !== idx);
                          setPreviewIdx(cur => Math.max(0, Math.min(cur, next.length - 1)));
                          return next;
                        });
                      }}
                      style={{ color: 'var(--danger-text)', padding: 6, minWidth: 32, minHeight: 32, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                    >
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Print Settings + Progressive Advanced Options + Primary CTA */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem', paddingBottom: '0.7rem', borderBottom: '1px solid var(--border)' }}>
              <h2 style={{ fontSize: '1rem', fontWeight: 700 }}>{t('printSettings')}</h2>
              <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Ctrl+V / Ctrl+Enter</span>
            </div>

            <div className="grid-form-2">
              <div className="form-group">
                <label htmlFor="copiesInput" className="form-label">{t('copies')}</label>
                <input
                  id="copiesInput"
                  type="number"
                  min={1}
                  max={maxCopies}
                  className="form-control"
                  value={copies}
                  onChange={e => setCopies(Math.min(maxCopies, Math.max(1, parseInt(e.target.value, 10) || 1)))}
                />
              </div>
              <div className="form-group">
                <label htmlFor="paperSizeSelect" className="form-label">{t('paperSize')}</label>
                <select id="paperSizeSelect" className="form-control" value={paperSize} onChange={e => setPaperSize(e.target.value)}>
                  {paperSizeOptions.map(opt => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid-form-2">
              <div className="form-group">
                <label htmlFor="colorModeSelect" className="form-label">{t('colorMode')}</label>
                <select
                  id="colorModeSelect"
                  className="form-control"
                  value={supportsColor ? colorMode : 'monochrome'}
                  disabled={!supportsColor}
                  onChange={e => setColorMode(e.target.value as 'color' | 'monochrome')}
                >
                  {supportsColor && <option value="color">{t('color')}</option>}
                  <option value="monochrome">{t('monochrome')}</option>
                </select>
              </div>
              <div className="form-group">
                <label htmlFor="orientationSelect" className="form-label">{t('orientation')}</label>
                <select id="orientationSelect" className="form-control" value={orientation} onChange={e => setOrientation(e.target.value as 'portrait' | 'landscape')}>
                  <option value="portrait">{t('portrait')}</option>
                  <option value="landscape">{t('landscape')}</option>
                </select>
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="pageRangeInput" className="form-label">{t('pageRange')}</label>
              <input
                id="pageRangeInput"
                type="text"
                className="form-control"
                placeholder="Semua (mis. 1-3, 5)"
                value={pageRange}
                onChange={e => setPageRange(e.target.value)}
              />
            </div>

            {/* Progressive Disclosure: Advanced Settings & Presets */}
            <div style={{ marginBottom: '1rem' }}>
              <button
                type="button"
                onClick={() => setShowAdvanced(v => !v)}
                aria-expanded={showAdvanced}
                className="btn btn-outline"
                style={{ width: '100%', justifyContent: 'space-between', fontSize: '0.84rem' }}
              >
                <span>
                  {t('advancedOptions')}
                  {advancedSummary ? <span style={{ fontWeight: 500, color: 'var(--text-secondary)', marginLeft: 6 }}>({advancedSummary})</span> : null}
                </span>
                {showAdvanced ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
              </button>

              {showAdvanced && (
                <div className="card-subtle" style={{ marginTop: '0.65rem' }}>
                  <div style={{ marginBottom: '0.85rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                      <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Bookmark size={13} aria-hidden="true" /> {t('presets')}
                      </span>
                      <button type="button" onClick={() => setShowSavePreset(v => !v)} className="btn btn-outline btn-sm">
                        <Plus size={13} aria-hidden="true" /> {t('savePreset')}
                      </button>
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                      {BUILTIN_PRESETS.map(p => (
                        <button key={p.name} type="button" onClick={() => applyPreset(p.options)} className="btn btn-outline btn-sm">
                          {p.name}
                        </button>
                      ))}
                      {presets.map(p => (
                        <div key={p.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                          <button type="button" onClick={() => applyPreset(p.options)} className="btn btn-outline btn-sm">
                            {p.name}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeletePreset(p.id, p.name)}
                            aria-label={`Hapus preset ${p.name}`}
                            style={{ color: 'var(--danger-text)', minWidth: 32, minHeight: 32, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                    {showSavePreset && (
                      <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.55rem' }}>
                        <input
                          type="text"
                          className="form-control"
                          aria-label="Nama preset baru"
                          placeholder="Nama preset (mis. Tugas Kuliah)"
                          value={newPresetName}
                          onChange={e => setNewPresetName(e.target.value)}
                        />
                        <button type="button" onClick={() => void handleSavePreset()} className="btn btn-primary btn-sm">
                          {t('save')}
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="form-group">
                    <label htmlFor="duplexSelect" className="form-label">{t('duplex')}</label>
                    <select
                      id="duplexSelect"
                      className="form-control"
                      value={supportsDuplex ? duplex : 'simplex'}
                      disabled={!supportsDuplex}
                      onChange={e => setDuplex(e.target.value as 'simplex' | 'duplex_long' | 'duplex_short')}
                    >
                      <option value="simplex">{t('simplex')}</option>
                      {supportsDuplex && <option value="duplex_long">{t('duplexLong')}</option>}
                      {supportsDuplex && <option value="duplex_short">{t('duplexShort')}</option>}
                    </select>
                  </div>

                  <div className="form-group">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <label htmlFor="scaleRange" className="form-label">{t('scale')}</label>
                      <span className="mono" style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--primary)' }}>{scale}%</span>
                    </div>
                    <input
                      id="scaleRange"
                      type="range"
                      min={50}
                      max={150}
                      step={5}
                      value={scale}
                      onChange={e => setScale(Number(e.target.value))}
                      style={{ accentColor: 'var(--primary)', width: '100%' }}
                    />
                  </div>

                  {user.role === 'admin' && (
                    <div className="form-group">
                      <label htmlFor="prioritySelect" className="form-label">Prioritas Antrean (Admin)</label>
                      <select id="prioritySelect" className="form-control" value={priority} onChange={e => setPriority(e.target.value as 'low' | 'normal' | 'high' | 'urgent')}>
                        <option value="low">Rendah (Low)</option>
                        <option value="normal">Normal</option>
                        <option value="high">Tinggi (High)</option>
                        <option value="urgent">Mendesak (Urgent)</option>
                      </select>
                    </div>
                  )}

                  <div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', cursor: 'pointer', fontWeight: 600, fontSize: '0.85rem' }}>
                      <input
                        type="checkbox"
                        checked={holdForPin}
                        onChange={e => setHoldForPin(e.target.checked)}
                        style={{ accentColor: 'var(--primary)' }}
                      />
                      <Shield size={15} color="var(--primary)" aria-hidden="true" /> {t('securePrint')}
                    </label>
                    {holdForPin && (
                      <input
                        type="password"
                        inputMode="numeric"
                        maxLength={6}
                        aria-label={t('pinPlaceholder')}
                        className="form-control"
                        style={{ marginTop: '0.55rem' }}
                        placeholder={t('pinPlaceholder')}
                        value={pinCode}
                        onChange={e => setPinCode(e.target.value.replace(/\D/g, ''))}
                        required
                      />
                    )}
                  </div>
                </div>
              )}
            </div>

            {selectedPrinter && (
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: '0.55rem', textAlign: 'center' }}>
                {paperSize} · {colorMode === 'color' ? 'Berwarna' : 'Hitam Putih'} · {copies}x salinan ke <strong>{selectedPrinter.displayName}</strong>
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || files.length === 0 || !selectedPrinter?.isEnabled || selectedPrinter?.canPrint === false}
              className="btn btn-primary"
              style={{ width: '100%', minHeight: 46, fontSize: '0.98rem' }}
            >
              {isSubmitting ? (
                <>
                  <Loader2 size={19} className="animate-spin" aria-hidden="true" /> {t('printing')}
                </>
              ) : (
                <>
                  <PrinterIcon size={19} aria-hidden="true" /> {t('printNow')} {files.length > 1 ? `(${files.length} berkas)` : ''}
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right Column (58%): Full-Height Universal Document Preview */}
        <div className="preview-pane-sticky">
          <PrintPreview
            file={activePreviewFile}
            colorMode={colorMode}
            orientation={orientation}
            scale={scale}
            copies={copies}
            paperSize={paperSize}
            pageRange={pageRange}
            quota={quota}
            fileIndex={previewIdx}
            totalFiles={files.length}
            onPrevFile={() => setPreviewIdx(i => (i - 1 + files.length) % files.length)}
            onNextFile={() => setPreviewIdx(i => (i + 1) % files.length)}
          />
        </div>
      </form>
    </>
  );
}
