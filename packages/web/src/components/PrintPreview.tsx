import React, { useEffect, useMemo, useState } from 'react';
import { Eye, FileText, AlertTriangle, Loader2, RefreshCw, ZoomIn, ZoomOut, Maximize2, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Quota } from '../types';
import { useI18n } from '../context/I18nContext';
import { apiFetchRaw } from '../services/api';

interface PrintPreviewProps {
  file: File | null;
  colorMode: 'color' | 'monochrome';
  orientation: 'portrait' | 'landscape';
  scale: number;
  copies: number;
  paperSize: string;
  pageRange?: string;
  quota: Quota | null;
  fileIndex?: number;
  totalFiles?: number;
  onPrevFile?: () => void;
  onNextFile?: () => void;
}

interface SpreadsheetSheet {
  name: string;
  rows: string[][];
}

type PreviewMode = 'idle' | 'loading' | 'image' | 'pdf' | 'text' | 'docx-html' | 'spreadsheet' | 'error';

const TEXT_EXTS = ['.txt', '.md', '.json', '.xml', '.log', '.html', '.htm'];
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
const SPREADSHEET_EXTS = ['.xlsx', '.xls', '.ods', '.csv', '.tsv'];
const OFFICE_EXTS = ['.docx', '.doc', '.rtf', '.odt', '.xlsx', '.xls', '.ods', '.pptx', '.ppt', '.odp', '.csv', '.tsv'];

function getExt(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

function stripHtmlForPreview(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildSandboxedDocxSrcDoc(htmlBody: string, fontSizeRem: number, isMono: boolean): string {
  const filterRule = isMono ? 'filter: grayscale(100%);' : '';
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 18px 20px;
    background: #ffffff;
    color: #1c1917;
    font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: ${fontSizeRem.toFixed(3)}rem;
    line-height: 1.55;
    word-wrap: break-word;
    ${filterRule}
  }
  img { max-width: 100%; height: auto; }
  table { border-collapse: collapse; width: 100%; margin: 0.5rem 0; }
  td, th { border: 1px solid #cbd5e1; padding: 4px 7px; text-align: left; }
</style>
</head>
<body>${htmlBody}</body>
</html>`;
}

async function estimateLocalPdfPages(file: File): Promise<number> {
  try {
    // Read up to 4MB to count /Type /Page markers quickly
    const slice = file.slice(0, Math.min(file.size, 4 * 1024 * 1024));
    const buf = await slice.arrayBuffer();
    const text = new TextDecoder('latin1').decode(buf);
    const matches = text.match(/\/Type\s*\/Page\b(?!s)/g);
    if (matches && matches.length > 0) {
      return matches.length;
    }
  } catch {
    // fallback to 1
  }
  return 1;
}

function countPagesInRange(rangeStr: string | undefined, totalPages: number): number {
  const cleaned = (rangeStr || '').trim();
  if (!cleaned) return totalPages;
  const pages = new Set<number>();
  for (const part of cleaned.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = trimmed.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = Math.max(1, parseInt(rangeMatch[1], 10));
      const end = Math.min(totalPages, parseInt(rangeMatch[2], 10));
      for (let p = start; p <= end; p++) pages.add(p);
    } else if (/^\d+$/.test(trimmed)) {
      const p = parseInt(trimmed, 10);
      if (p >= 1 && p <= totalPages) pages.add(p);
    }
  }
  return pages.size > 0 ? pages.size : totalPages;
}

export function PrintPreview({
  file,
  colorMode,
  orientation,
  scale,
  copies,
  paperSize,
  pageRange,
  quota,
  fileIndex = 0,
  totalFiles = 1,
  onPrevFile,
  onNextFile
}: PrintPreviewProps) {
  const { t } = useI18n();
  const [mode, setMode] = useState<PreviewMode>('idle');
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [textPreview, setTextPreview] = useState<string>('');
  const [docxHtml, setDocxHtml] = useState<string>('');
  const [sheets, setSheets] = useState<SpreadsheetSheet[]>([]);
  const [activeSheetIdx, setActiveSheetIdx] = useState<number>(0);
  const [estimatedPages, setEstimatedPages] = useState<number>(1);
  const [engineNote, setEngineNote] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [reloadTick, setReloadTick] = useState<number>(0);
  const [previewZoom, setPreviewZoom] = useState<number>(100);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  const fileKind = useMemo(() => {
    if (!file) return 'none' as const;
    const ext = getExt(file.name);
    if (file.type.startsWith('image/') || IMAGE_EXTS.includes(ext)) return 'image' as const;
    if (ext === '.pdf' || file.type === 'application/pdf') return 'pdf' as const;
    if (TEXT_EXTS.includes(ext)) return 'text' as const;
    if (OFFICE_EXTS.includes(ext)) return 'office' as const;
    return 'unsupported' as const;
  }, [file]);

  // Effect 1: Local files (image, pdf, text, unsupported) - does NOT re-run on paperSize/orientation changes
  useEffect(() => {
    if (fileKind === 'office') return;

    let cancelled = false;
    let createdUrl = '';

    const revokePrevious = () => {
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
        createdUrl = '';
      }
    };

    if (!file || fileKind === 'none') {
      setMode('idle');
      setBlobUrl('');
      setTextPreview('');
      setDocxHtml('');
      setSheets([]);
      setEstimatedPages(1);
      setEngineNote('');
      setErrorMessage('');
      return;
    }

    const ext = getExt(file.name);
    setErrorMessage('');
    setEngineNote('');
    setActiveSheetIdx(0);

    if (fileKind === 'image') {
      createdUrl = URL.createObjectURL(file);
      setBlobUrl(createdUrl);
      setEstimatedPages(1);
      setMode('image');
      return () => revokePrevious();
    }

    if (fileKind === 'pdf') {
      createdUrl = URL.createObjectURL(file);
      setBlobUrl(createdUrl);
      setEstimatedPages(1);
      setMode('pdf');
      void estimateLocalPdfPages(file).then(count => {
        if (!cancelled) setEstimatedPages(count);
      });
      return () => {
        cancelled = true;
        revokePrevious();
      };
    }

    if (fileKind === 'text') {
      setMode('loading');
      file
        .slice(0, 24000)
        .text()
        .then(raw => {
          if (cancelled) return;
          let content = raw;
          if (ext === '.json') {
            try {
              content = JSON.stringify(JSON.parse(raw), null, 2);
            } catch {}
          } else if (ext === '.html' || ext === '.htm') {
            content = stripHtmlForPreview(raw);
          }
          setTextPreview(content);
          setEstimatedPages(Math.max(1, Math.ceil(content.split('\n').length / 45)));
          setMode('text');
        })
        .catch(() => {
          if (cancelled) return;
          setErrorMessage('Gagal membaca berkas teks di browser.');
          setMode('error');
        });
      return () => {
        cancelled = true;
      };
    }

    setErrorMessage(`Format '${ext || file.name}' belum mendukung pratinjau langsung.`);
    setMode('error');
    return () => revokePrevious();
  }, [file, fileKind, reloadTick]);

  // Effect 2: Office files - debounced server conversion with client fallback
  useEffect(() => {
    if (!file || fileKind !== 'office') return;

    let cancelled = false;
    let createdUrl = '';
    const controller = new AbortController();
    const ext = getExt(file.name);

    const revokePrevious = () => {
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
        createdUrl = '';
      }
    };

    setErrorMessage('');
    setEngineNote('');
    setActiveSheetIdx(0);
    setMode('loading');
    setBlobUrl('');
    setDocxHtml('');
    setSheets([]);

    const runClientFallback = async (reason?: string): Promise<boolean> => {
      if (ext === '.docx') {
        try {
          const mammoth = await import('mammoth');
          const arrBuf = await file.arrayBuffer();
          const result = await mammoth.convertToHtml({ arrayBuffer: arrBuf });
          if (cancelled) return true;
          const html = result.value || '<p>(Dokumen Word kosong)</p>';
          setDocxHtml(html);
          setEstimatedPages(Math.max(1, Math.ceil(html.length / 2600)));
          setEngineNote('Pratinjau cepat browser (DOCX)');
          setMode('docx-html');
          return true;
        } catch {
          return false;
        }
      }

      if (SPREADSHEET_EXTS.includes(ext)) {
        try {
          const XLSX = await import('xlsx');
          const arrBuf = await file.arrayBuffer();
          const wb = XLSX.read(arrBuf, { type: 'array' });
          if (cancelled) return true;
          const parsedSheets: SpreadsheetSheet[] = wb.SheetNames.map(name => {
            const ws = wb.Sheets[name];
            const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as unknown[][];
            const rows = aoa.slice(0, 150).map(r => r.slice(0, 20).map(cell => String(cell ?? '')));
            return { name, rows };
          });
          setSheets(parsedSheets);
          setActiveSheetIdx(0);
          const firstRowCount = parsedSheets[0]?.rows.length || 1;
          setEstimatedPages(Math.max(1, Math.ceil(firstRowCount / 38)));
          setEngineNote('Pratinjau cepat tabel di browser');
          setMode('spreadsheet');
          return true;
        } catch {
          return false;
        }
      }

      if (!cancelled) {
        setErrorMessage(
          reason ||
            `Pratinjau langsung untuk format '${ext}' memerlukan LibreOffice atau Microsoft Office di PC Host.`
        );
        setMode('error');
      }
      return false;
    };

    const debounceTimer = setTimeout(async () => {
      if (cancelled) return;
      try {
        const form = new FormData();
        form.append('file', file);
        form.append('options', JSON.stringify({ paperSize, orientation }));
        const res = await apiFetchRaw('/api/v1/preview', {
          method: 'POST',
          body: form,
          signal: controller.signal
        });

        if (cancelled) return;

        if (res.ok && res.blob && res.contentType.includes('application/pdf')) {
          createdUrl = URL.createObjectURL(res.blob);
          const pagesHeader = Number(res.headers.get('X-Preview-Pages') || '1');
          const engineHeader = res.headers.get('X-Preview-Engine') || 'server';
          setBlobUrl(createdUrl);
          setEstimatedPages(Number.isFinite(pagesHeader) && pagesHeader > 0 ? pagesHeader : 1);
          setEngineNote(`Konversi PDF akurat (${engineHeader})`);
          setMode('pdf');
          return;
        }

        const fallbackOk = await runClientFallback(res.json?.message);
        if (!fallbackOk && !cancelled) {
          setErrorMessage(
            res.json?.message || 'PC Host belum memiliki konverter Office untuk mempratinjau berkas ini.'
          );
          setMode('error');
        }
      } catch (err: any) {
        if (cancelled || err?.name === 'AbortError') return;
        const fallbackOk = await runClientFallback();
        if (!fallbackOk && !cancelled) {
          setErrorMessage('Gagal menghubungi server untuk pratinjau dokumen.');
          setMode('error');
        }
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(debounceTimer);
      controller.abort();
      revokePrevious();
    };
  }, [file, fileKind, paperSize, orientation, reloadTick]);

  const isPortrait = orientation === 'portrait';
  const isMono = colorMode === 'monochrome';
  const scaleFactor = Math.min(Math.max((scale * (previewZoom / 100)) / 100, 0.5), 1.6);
  const effectivePages = countPagesInRange(pageRange, estimatedPages);
  const totalEstimatedSheets = effectivePages * copies;
  const lowQuota = Boolean(file && quota && quota.periodType !== 'unlimited' && quota.remainingPages < totalEstimatedSheets);
  const activeSheet = sheets[activeSheetIdx] || null;
  const docxSrcDoc = useMemo(
    () => (mode === 'docx-html' ? buildSandboxedDocxSrcDoc(docxHtml, 0.82 * scaleFactor, isMono) : ''),
    [mode, docxHtml, scaleFactor, isMono]
  );
  const docxFullscreenSrcDoc = useMemo(
    () => (mode === 'docx-html' ? buildSandboxedDocxSrcDoc(docxHtml, 0.92, isMono) : ''),
    [mode, docxHtml, isMono]
  );

  if (!file) {
    return (
      <div className="card" style={{ minHeight: 520, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            paddingBottom: '0.85rem',
            borderBottom: '1px solid var(--border)'
          }}
        >
          <h2 style={{ fontSize: '0.98rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <Eye size={17} color="var(--primary)" aria-hidden="true" /> {t('livePreview')}
          </h2>
          <span className="badge badge-neutral mono">{paperSize}</span>
        </div>

        <div
          className="card-subtle"
          style={{
            flex: 1,
            margin: '1rem 0',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            padding: '2.5rem 1.5rem'
          }}
        >
          <div className="paper-sheet" style={{ width: 140, height: 185, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '1.15rem' }}>
            <FileText size={34} color="var(--text-secondary)" aria-hidden="true" />
          </div>
          <div style={{ fontWeight: 700, fontSize: '0.96rem', marginBottom: '0.35rem' }}>
            Belum ada dokumen yang dipilih
          </div>
          <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', maxWidth: 380, lineHeight: 1.5 }}>
            Unggah berkas di panel kiri untuk melihat pratinjau halaman siap cetak. Mendukung PDF, Word (DOCX/DOC), Excel (XLSX/CSV), PowerPoint (PPTX), gambar, dan teks.
          </p>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '0.4rem' }}>
          <span>Pratinjau otomatis menyesuaikan kertas &amp; orientasi</span>
          {quota && (
            <span>
              Sisa kuota:{' '}
              <strong className="mono">{quota.periodType === 'unlimited' ? 'Tanpa batas' : `${quota.remainingPages} halaman`}</strong>
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="card">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '0.85rem',
          flexWrap: 'wrap',
          gap: '0.5rem'
        }}
      >
        <h2 style={{ fontSize: '0.98rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <Eye size={17} color="var(--primary)" aria-hidden="true" /> {t('livePreview')}
        </h2>
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {totalFiles > 1 && (
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginRight: 4 }}>
              <button
                type="button"
                onClick={onPrevFile}
                className="btn btn-outline btn-sm"
                style={{ minWidth: 32, padding: '0.2rem 0.45rem' }}
                aria-label="Berkas sebelumnya"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span className="mono" style={{ fontSize: '0.75rem', fontWeight: 600 }}>
                {fileIndex + 1}/{totalFiles}
              </span>
              <button
                type="button"
                onClick={onNextFile}
                className="btn btn-outline btn-sm"
                style={{ minWidth: 32, padding: '0.2rem 0.45rem' }}
                aria-label="Berkas berikutnya"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          {engineNote && <span className="badge badge-neutral">{engineNote}</span>}
          <span className="badge badge-neutral mono">{paperSize}</span>
          <span className="badge badge-neutral">{isPortrait ? 'Portrait' : 'Landscape'}</span>
          <span className={`badge ${isMono ? 'badge-neutral' : 'badge-primary'}`}>
            {isMono ? 'B&W' : 'Color'}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, marginLeft: 4 }}>
            <button
              type="button"
              onClick={() => setPreviewZoom(z => Math.max(70, z - 15))}
              className="btn btn-outline btn-sm"
              style={{ minWidth: 32, padding: '0.2rem 0.45rem' }}
              aria-label="Perkecil pratinjau"
            >
              <ZoomOut size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setPreviewZoom(100)}
              className="btn btn-outline btn-sm mono"
              style={{ minWidth: 48, padding: '0.2rem 0.45rem' }}
              aria-label="Reset zoom pratinjau"
            >
              {previewZoom}%
            </button>
            <button
              type="button"
              onClick={() => setPreviewZoom(z => Math.min(145, z + 15))}
              className="btn btn-outline btn-sm"
              style={{ minWidth: 32, padding: '0.2rem 0.45rem' }}
              aria-label="Perbesar pratinjau"
            >
              <ZoomIn size={13} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setIsFullscreen(true)}
              className="btn btn-outline btn-sm"
              style={{ minWidth: 32, padding: '0.2rem 0.45rem' }}
              aria-label="Buka pratinjau layar penuh"
              title="Layar Penuh"
            >
              <Maximize2 size={13} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Preview Stage */}
      <div
        className="card-subtle"
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          minHeight: 420,
          overflow: 'hidden',
          padding: '1.15rem'
        }}
      >
        {mode === 'loading' && (
          <div style={{ textAlign: 'center', padding: '2rem 1rem', color: 'var(--text-secondary)' }}>
            <Loader2 size={28} className="animate-spin" style={{ margin: '0 auto 0.65rem', color: 'var(--primary)' }} aria-hidden="true" />
            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>Menyiapkan pratinjau {file.name}</div>
            <div style={{ fontSize: '0.8rem', marginTop: 4 }}>
              Mengonversi dokumen kerja ke pratinjau halaman siap cetak...
            </div>
          </div>
        )}

        {mode === 'image' && blobUrl && (
          <div className={`preview-paper-frame ${isPortrait ? 'portrait' : 'landscape'}`}>
            <img
              src={blobUrl}
              alt={`Pratinjau ${file.name}`}
              style={{
                maxWidth: '100%',
                maxHeight: '100%',
                objectFit: 'contain',
                filter: isMono ? 'grayscale(100%)' : 'none',
                transform: `scale(${scaleFactor})`,
                transition: 'transform 0.15s ease, filter 0.15s ease'
              }}
            />
          </div>
        )}

        {mode === 'pdf' && blobUrl && (
          <div style={{ width: '100%', maxWidth: isPortrait ? 520 : 660 }}>
            <iframe
              title={`Pratinjau PDF ${file.name}`}
              src={`${blobUrl}#toolbar=0&navpanes=0`}
              width="100%"
              height={isPortrait ? 480 : 340}
              style={{
                width: '100%',
                height: isPortrait ? 480 : 340,
                border: '1px solid var(--border-strong)',
                borderRadius: 4,
                background: '#ffffff',
                boxShadow: 'var(--shadow-paper)',
                filter: isMono ? 'grayscale(100%)' : 'none'
              }}
            />
          </div>
        )}

        {mode === 'text' && (
          <div
            style={{
              width: '100%',
              maxWidth: isPortrait ? 340 : 480,
              height: isPortrait ? 340 : 250,
              background: '#ffffff',
              color: '#1e293b',
              borderRadius: 4,
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-md)',
              padding: '0.9rem',
              overflow: 'auto',
              fontSize: `${0.72 * scaleFactor}rem`,
              fontFamily: /\.(md|json|xml|log)$/i.test(file.name) ? 'ui-monospace, Consolas, monospace' : 'inherit',
              whiteSpace: 'pre-wrap',
              lineHeight: 1.48,
              filter: isMono ? 'grayscale(100%)' : 'none'
            }}
          >
            {textPreview || '(Berkas teks kosong)'}
          </div>
        )}

        {mode === 'docx-html' && (
          <iframe
            title={`Pratinjau DOCX ${file.name}`}
            sandbox=""
            srcDoc={docxSrcDoc}
            style={{
              width: '100%',
              maxWidth: isPortrait ? 460 : 600,
              height: 380,
              background: '#ffffff',
              borderRadius: 4,
              border: '1px solid var(--border-strong)',
              boxShadow: 'var(--shadow-md)'
            }}
          />
        )}

        {mode === 'spreadsheet' && (
          <div style={{ width: '100%' }}>
            {sheets.length > 1 && (
              <div
                role="tablist"
                aria-label="Daftar sheet spreadsheet"
                style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}
              >
                {sheets.map((sh, idx) => (
                  <button
                    key={sh.name}
                    type="button"
                    role="tab"
                    aria-selected={idx === activeSheetIdx}
                    onClick={() => setActiveSheetIdx(idx)}
                    className={`btn btn-sm ${idx === activeSheetIdx ? 'btn-primary' : 'btn-outline'}`}
                    style={{ cursor: 'pointer', minHeight: 34 }}
                  >
                    {sh.name}
                  </button>
                ))}
              </div>
            )}

            <div
              style={{
                width: '100%',
                maxHeight: 340,
                overflow: 'auto',
                background: '#ffffff',
                color: '#1e293b',
                borderRadius: 4,
                border: '1px solid var(--border-strong)',
                filter: isMono ? 'grayscale(100%)' : 'none'
              }}
            >
              {activeSheet && activeSheet.rows.length > 0 ? (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: `${0.75 * scaleFactor}rem` }}>
                  <tbody>
                    {activeSheet.rows.map((row, rIdx) => (
                      <tr
                        key={rIdx}
                        style={{
                          background: rIdx === 0 ? '#f1f5f9' : '#ffffff',
                          fontWeight: rIdx === 0 ? 700 : 400
                        }}
                      >
                        {row.map((cell, cIdx) => (
                          <td
                            key={cIdx}
                            style={{
                              border: '1px solid #cbd5e1',
                              padding: '4px 7px',
                              whiteSpace: 'nowrap',
                              maxWidth: 200,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis'
                            }}
                          >
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div style={{ padding: '1.5rem', textAlign: 'center', color: '#475569' }}>
                  Sheet ini tidak memiliki data.
                </div>
              )}
            </div>
          </div>
        )}

        {mode === 'error' && (
          <div style={{ textAlign: 'center', color: 'var(--text-secondary)', padding: '1.5rem 1rem' }}>
            <FileText size={34} style={{ margin: '0 auto 0.5rem' }} aria-hidden="true" />
            <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{file.name}</div>
            <div style={{ fontSize: '0.82rem', marginTop: 6, maxWidth: 420 }}>
              {errorMessage || 'Pratinjau tidak tersedia untuk berkas ini.'}
            </div>
            <button
              type="button"
              onClick={() => setReloadTick(v => v + 1)}
              className="btn btn-outline btn-sm"
              style={{ marginTop: '0.85rem', cursor: 'pointer', minHeight: 38 }}
            >
              <RefreshCw size={14} aria-hidden="true" /> Coba Muat Ulang Pratinjau
            </button>
          </div>
        )}
      </div>

      {/* Quota Impact Row */}
      <div
        style={{
          marginTop: '0.75rem',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          fontSize: '0.8rem',
          color: 'var(--text-secondary)',
          flexWrap: 'wrap',
          gap: '0.4rem'
        }}
      >
        <span>
          Estimasi cetak: <strong>{effectivePages} hal x {copies} salinan ({totalEstimatedSheets} lembar)</strong> · {(file.size / 1024 / 1024).toFixed(2)} MB
        </span>
        {quota && (
          <span>
            Sisa kuota:{' '}
            <strong>
              {quota.periodType === 'unlimited' ? 'Tanpa batas' : `${quota.remainingPages} halaman`}
            </strong>
          </span>
        )}
      </div>

      {lowQuota && (
        <div
          style={{
            marginTop: '0.6rem',
            padding: '0.55rem 0.75rem',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--warning-soft)',
            color: 'var(--warning-text)',
            fontSize: '0.8rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem'
          }}
        >
          <AlertTriangle size={15} aria-hidden="true" />
          Kuota halaman tersisa lebih kecil dari estimasi total lembar cetak ({totalEstimatedSheets} lembar).
        </div>
      )}

      {isFullscreen && (
        <div className="modal-overlay" onClick={() => setIsFullscreen(false)}>
          <div
            className="card fullscreen-modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="fullscreenPreviewTitle"
            onClick={e => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.85rem', paddingBottom: '0.65rem', borderBottom: '1px solid var(--border)', gap: '0.5rem', flexWrap: 'wrap' }}>
              <div id="fullscreenPreviewTitle" style={{ fontWeight: 700, fontSize: '1rem' }}>{file.name}</div>
              <button type="button" onClick={() => setIsFullscreen(false)} className="icon-btn" aria-label="Tutup layar penuh">
                <X size={17} aria-hidden="true" />
              </button>
            </div>

            {mode === 'pdf' && blobUrl && (
              <iframe
                title={`Layar Penuh ${file.name}`}
                src={`${blobUrl}#toolbar=1`}
                width="100%"
                height="78vh"
                style={{ width: '100%', height: '78vh', border: '1px solid var(--border-strong)', borderRadius: 4, background: '#ffffff', filter: isMono ? 'grayscale(100%)' : 'none' }}
              />
            )}

            {mode === 'image' && blobUrl && (
              <div style={{ textAlign: 'center', background: 'var(--bg-subtle)', padding: '1rem', borderRadius: 6 }}>
                <img
                  src={blobUrl}
                  alt={`Layar Penuh ${file.name}`}
                  style={{ maxWidth: '100%', maxHeight: '76vh', objectFit: 'contain', filter: isMono ? 'grayscale(100%)' : 'none' }}
                />
              </div>
            )}

            {mode === 'text' && (
              <div style={{ background: '#ffffff', color: '#1c1917', padding: '1.25rem', borderRadius: 4, border: '1px solid var(--border-strong)', maxHeight: '76vh', overflow: 'auto', whiteSpace: 'pre-wrap', fontFamily: /\.(md|json|xml|log)$/i.test(file.name) ? 'ui-monospace, Consolas, monospace' : 'inherit', fontSize: '0.86rem' }}>
                {textPreview}
              </div>
            )}

            {mode === 'docx-html' && (
              <iframe
                title={`Layar Penuh DOCX ${file.name}`}
                sandbox=""
                srcDoc={docxFullscreenSrcDoc}
                style={{ width: '100%', height: '76vh', background: '#ffffff', borderRadius: 4, border: '1px solid var(--border-strong)' }}
              />
            )}

            {mode === 'spreadsheet' && activeSheet && (
              <div style={{ background: '#ffffff', color: '#1c1917', borderRadius: 4, border: '1px solid var(--border-strong)', maxHeight: '76vh', overflow: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                  <tbody>
                    {activeSheet.rows.map((row, rIdx) => (
                      <tr key={rIdx} style={{ background: rIdx === 0 ? '#f1f5f9' : '#ffffff', fontWeight: rIdx === 0 ? 700 : 400 }}>
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} style={{ border: '1px solid #cbd5e1', padding: '5px 8px', whiteSpace: 'nowrap' }}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
