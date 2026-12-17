import React, { useEffect, useState } from 'react';
import { Clock, RefreshCw, Search, KeyRound, Check, X, RotateCcw } from 'lucide-react';
import { PrintJob, UserProfile } from '../types';
import { apiFetch } from '../services/api';
import { useToast } from '../components/Toast';

interface QueuePageProps {
  user: UserProfile;
  refreshTrigger: number;
  onQuotaChanged: () => void;
}

function parseSqliteUtc(ts: string): Date {
  if (!ts) return new Date();
  const trimmed = String(ts).trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed.replace(' ', 'T')}Z`);
  }
  return new Date(trimmed);
}

export function QueuePage({ user, refreshTrigger, onQuotaChanged }: QueuePageProps) {
  const { showToast } = useToast();
  const [jobs, setJobs] = useState<PrintJob[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  const [pinJobId, setPinJobId] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState('');

  const fetchJobs = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const data = await apiFetch(`/api/v1/jobs/print?${qs.toString()}`);
      if (data.success && Array.isArray(data.jobs)) {
        setJobs(data.jobs);
      }
    } catch {
      // silent
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchJobs();
    }, 320);
    return () => clearTimeout(timer);
  }, [statusFilter, search, refreshTrigger]);

  useEffect(() => {
    if (!pinJobId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPinJobId(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pinJobId]);

  const handleCancel = async (id: string) => {
    const data = await apiFetch(`/api/v1/jobs/print/${id}/cancel`, { method: 'POST' });
    if (data.success) {
      showToast('success', 'Job dibatalkan.');
      fetchJobs();
    } else {
      showToast('error', data.message || 'Gagal membatalkan.');
    }
  };

  const handleReleasePin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinJobId) return;
    const data = await apiFetch(`/api/v1/jobs/print/${pinJobId}/release-pin`, {
      method: 'POST',
      body: JSON.stringify({ pinCode: pinInput.trim() })
    });
    if (data.success) {
      showToast('success', data.message || 'Dokumen dilepas dan dicetak.');
      setPinJobId(null);
      setPinInput('');
      fetchJobs();
      onQuotaChanged();
    } else {
      showToast('error', data.message || 'Kode PIN salah.');
    }
  };

  const handleApprove = async (id: string) => {
    const data = await apiFetch(`/api/v1/jobs/print/${id}/approve`, { method: 'POST' });
    if (data.success) {
      showToast('success', 'Job tamu disetujui.');
      fetchJobs();
    } else {
      showToast('error', data.message || 'Gagal menyetujui job.');
    }
  };

  const handleReject = async (id: string) => {
    const data = await apiFetch(`/api/v1/jobs/print/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Ditolak oleh Admin' })
    });
    if (data.success) {
      showToast('info', 'Job tamu ditolak.');
      fetchJobs();
    } else {
      showToast('error', data.message || 'Gagal menolak job.');
    }
  };

  const handlePriorityChange = async (id: string, priority: string) => {
    const data = await apiFetch(`/api/v1/jobs/print/${id}/priority`, {
      method: 'PATCH',
      body: JSON.stringify({ priority })
    });
    if (data.success) {
      showToast('success', data.message);
      fetchJobs();
    }
  };

  const handleRetry = async (id: string) => {
    const data = await apiFetch(`/api/v1/jobs/print/${id}/retry`, { method: 'POST' });
    if (data.success) {
      showToast('success', 'Dokumen dicetak ulang.');
      fetchJobs();
      onQuotaChanged();
    } else {
      showToast('error', data.message || 'Gagal mencetak ulang.');
    }
  };

  const statusBadge = (status: string) => {
    if (status === 'completed') return 'badge-success';
    if (status === 'queued' || status === 'processing') return 'badge-primary';
    if (status === 'held_for_pin' || status === 'pending_approval') return 'badge-warning';
    return 'badge-danger';
  };

  return (
    <div className="card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
        <h3 style={{ fontSize: '1.08rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
          <Clock size={19} color="var(--primary)" /> Antrean &amp; Riwayat Cetak
        </h3>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, top: 13, color: 'var(--text-muted)' }} aria-hidden="true" />
            <input
              type="text"
              className="form-control"
              style={{ paddingLeft: 30, paddingRight: search ? 30 : 12, minWidth: 200 }}
              placeholder="Cari berkas / pengguna..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') fetchJobs();
              }}
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Hapus pencarian"
                style={{ position: 'absolute', right: 8, top: 10, color: 'var(--text-muted)', padding: 2 }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <button type="button" onClick={fetchJobs} className="btn btn-outline btn-sm">
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" /> Segarkan
          </button>
        </div>
      </div>

      {/* Status Filter Pills */}
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        {[
          ['all', 'Semua'],
          ['active', 'Aktif'],
          ['held_for_pin', 'Tertahan PIN'],
          ['pending_approval', 'Menunggu Persetujuan'],
          ['completed', 'Selesai'],
          ['failed', 'Gagal']
        ].map(([val, label]) => (
          <button
            key={val}
            onClick={() => setStatusFilter(val)}
            className={`btn btn-sm ${statusFilter === val ? 'btn-primary' : 'btn-outline'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {jobs.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '2.5rem 1rem', color: 'var(--text-muted)' }}>
          Tidak ada riwayat cetak yang sesuai filter.
        </div>
      ) : (
        <>
        <div className="table-responsive queue-desktop-table">
          <table className="data-table">
            <thead>
              <tr>
                <th>Waktu</th>
                <th>Dokumen</th>
                <th>Printer</th>
                <th>Pengguna</th>
                <th>Lembar</th>
                <th>Prioritas</th>
                <th>Status</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map(job => (
                <tr key={job.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{parseSqliteUtc(job.created_at).toLocaleTimeString('id-ID')}</div>
                    <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                      {parseSqliteUtc(job.created_at).toLocaleDateString('id-ID')}
                    </div>
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{job.file_name}</div>
                    {job.error_message && (
                      <div style={{ fontSize: '0.74rem', color: 'var(--danger-text)' }}>{job.error_message}</div>
                    )}
                  </td>
                  <td>{job.printer_display_name || job.printer_id}</td>
                  <td>{job.user_display_name || job.user_name || '-'}</td>
                  <td>
                    {job.pages_count} hal x {job.copies}
                  </td>
                  <td>
                    {user.role === 'admin' && ['queued', 'held_for_pin', 'pending_approval'].includes(job.status) ? (
                      <select
                        className="form-control"
                        style={{ minHeight: 30, padding: '0.2rem 0.4rem', fontSize: '0.78rem', width: 96 }}
                        value={job.priority || 'normal'}
                        onChange={e => handlePriorityChange(job.id, e.target.value)}
                      >
                        <option value="low">Low</option>
                        <option value="normal">Normal</option>
                        <option value="high">High</option>
                        <option value="urgent">Urgent</option>
                      </select>
                    ) : (
                      <span className="badge badge-neutral">{job.priority || 'normal'}</span>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${statusBadge(job.status)}`}>{job.status}</span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                      {job.status === 'held_for_pin' && (
                        <button
                          onClick={() => {
                            setPinJobId(job.id);
                            setPinInput('');
                          }}
                          className="btn btn-primary btn-sm"
                        >
                          <KeyRound size={13} /> Masukkan PIN
                        </button>
                      )}
                      {job.status === 'pending_approval' && user.role === 'admin' && (
                        <>
                          <button onClick={() => handleApprove(job.id)} className="btn btn-success btn-sm">
                            <Check size={13} /> Setujui
                          </button>
                          <button onClick={() => handleReject(job.id)} className="btn btn-danger btn-sm">
                            <X size={13} /> Tolak
                          </button>
                        </>
                      )}
                      {['queued', 'processing', 'held_for_pin', 'pending_approval'].includes(job.status) && (
                        <button onClick={() => handleCancel(job.id)} className="btn btn-danger btn-sm">
                          Batalkan
                        </button>
                      )}
                      {['completed', 'failed', 'cancelled'].includes(job.status) && job.hasFile && (
                        <button onClick={() => handleRetry(job.id)} className="btn btn-outline btn-sm">
                          <RotateCcw size={13} /> Cetak Ulang
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="queue-mobile-cards">
          {jobs.map(job => (
            <div key={job.id} className="card-subtle" style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
                <div style={{ fontWeight: 700, fontSize: '0.9rem', wordBreak: 'break-word' }}>{job.file_name}</div>
                <span className={`badge ${statusBadge(job.status)}`}>{job.status}</span>
              </div>
              {job.error_message && (
                <div style={{ fontSize: '0.76rem', color: 'var(--danger-text)' }}>{job.error_message}</div>
              )}
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                {job.printer_display_name || job.printer_id} · {job.user_display_name || job.user_name || '-'} · {job.pages_count} hal x {job.copies} · {parseSqliteUtc(job.created_at).toLocaleString('id-ID')}
              </div>
              <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                {job.status === 'held_for_pin' && (
                  <button
                    type="button"
                    onClick={() => {
                      setPinJobId(job.id);
                      setPinInput('');
                    }}
                    className="btn btn-primary btn-sm"
                  >
                    <KeyRound size={13} aria-hidden="true" /> Masukkan PIN
                  </button>
                )}
                {job.status === 'pending_approval' && user.role === 'admin' && (
                  <>
                    <button type="button" onClick={() => handleApprove(job.id)} className="btn btn-success btn-sm">
                      <Check size={13} aria-hidden="true" /> Setujui
                    </button>
                    <button type="button" onClick={() => handleReject(job.id)} className="btn btn-danger btn-sm">
                      <X size={13} aria-hidden="true" /> Tolak
                    </button>
                  </>
                )}
                {['queued', 'processing', 'held_for_pin', 'pending_approval'].includes(job.status) && (
                  <button type="button" onClick={() => handleCancel(job.id)} className="btn btn-danger btn-sm">
                    Batalkan
                  </button>
                )}
                {['completed', 'failed', 'cancelled'].includes(job.status) && job.hasFile && (
                  <button type="button" onClick={() => handleRetry(job.id)} className="btn btn-outline btn-sm">
                    <RotateCcw size={13} aria-hidden="true" /> Cetak Ulang
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        </>
      )}

      {/* Release Secure Print PIN Modal */}
      {pinJobId && (
        <div className="modal-overlay" onClick={() => setPinJobId(null)}>
          <div className="card modal-card" onClick={e => e.stopPropagation()}>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, marginBottom: '0.75rem' }}>
              Lepas Dokumen Secure Print
            </h3>
            <form onSubmit={handleReleasePin}>
              <div className="form-group">
                <label className="form-label">Masukkan Kode PIN (4-6 digit)</label>
                <input
                  type="password"
                  inputMode="numeric"
                  className="form-control"
                  value={pinInput}
                  onChange={e => setPinInput(e.target.value.replace(/\D/g, ''))}
                  autoFocus
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setPinJobId(null)} className="btn btn-outline">
                  Batal
                </button>
                <button type="submit" className="btn btn-primary">
                  Cetak Sekarang
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
