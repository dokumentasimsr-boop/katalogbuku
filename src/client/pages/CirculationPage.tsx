import React, { useEffect, useState } from 'react';
import { ArrowLeftRight, RotateCcw, CalendarPlus, AlertTriangle, BookmarkPlus, Settings2, Check, Trash2 } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { LoanRecord, BookTitle } from '../../shared/types.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';

interface LoanItem extends LoanRecord {
  member_class_name?: string;
  is_overdue?: boolean;
  computed_overdue_days?: number;
  estimated_fine_amount?: number;
}

interface FinePolicy {
  enabled: boolean;
  per_day: number;
}

function formatRupiah(amount: number): string {
  return `Rp ${Math.max(0, Math.round(amount || 0)).toLocaleString('id-ID')}`;
}

function calcDiffDays(laterDate: string, earlierDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(laterDate) || !/^\d{4}-\d{2}-\d{2}$/.test(earlierDate)) return 0;
  const a = new Date(`${laterDate}T00:00:00Z`).getTime();
  const b = new Date(`${earlierDate}T00:00:00Z`).getTime();
  return Math.max(0, Math.floor((a - b) / 86400_000));
}

interface ReservationRow {
  id: number;
  title: string;
  member_number: string;
  member_name: string;
  reserved_at: string;
  expires_at: string;
  status: string;
}

interface IncidentRow {
  id: number;
  loan_code: string;
  accession_number_snapshot: string;
  title_snapshot: string;
  member_number: string;
  member_name: string;
  incident_date: string;
  incident_type: string;
  chronology: string;
  resolution_type: string;
  resolution_notes: string;
  status: string;
}

export function CirculationPage() {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'active' | 'overdue' | 'history' | 'reservations' | 'incidents'>('active');
  const [q, setQ] = useState('');
  const [loans, setLoans] = useState<LoanItem[]>([]);
  const [reservations, setReservations] = useState<ReservationRow[]>([]);
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [titles, setTitles] = useState<BookTitle[]>([]);
  const [loading, setLoading] = useState(true);

  // Borrow form
  const [memberInput, setMemberInput] = useState('');
  const [copyInput, setCopyInput] = useState('');
  const [borrowNotes, setBorrowNotes] = useState('');
  const [borrowing, setBorrowing] = useState(false);

  // Fine policy state
  const [finePolicy, setFinePolicy] = useState<FinePolicy>({ enabled: true, per_day: 1000 });
  const [editingFinePolicy, setEditingFinePolicy] = useState(false);
  const [fineEnabledDraft, setFineEnabledDraft] = useState(true);
  const [finePerDayDraft, setFinePerDayDraft] = useState('1000');
  const [savingFinePolicy, setSavingFinePolicy] = useState(false);

  // Return modal
  const [returnTarget, setReturnTarget] = useState<LoanItem | null>(null);
  const [returnDate, setReturnDate] = useState(new Date().toISOString().slice(0, 10));
  const [returnCondition, setReturnCondition] = useState<'BAIK' | 'RUSAK_RINGAN' | 'RUSAK_BERAT' | 'HILANG'>('BAIK');
  const [returnNotes, setReturnNotes] = useState('');
  const [returnFinePerDay, setReturnFinePerDay] = useState('1000');
  const [returnFineTotal, setReturnFineTotal] = useState('0');
  const [returnFineManual, setReturnFineManual] = useState(false);
  const [returning, setReturning] = useState(false);
  const [extendingId, setExtendingId] = useState<number | null>(null);

  // Reservation form
  const [resTitleId, setResTitleId] = useState('');
  const [resMemberNo, setResMemberNo] = useState('');

  // Resolve incident modal
  const [resolveTarget, setResolveTarget] = useState<IncidentRow | null>(null);
  const [resType, setResType] = useState('GANTI_BUKU_SETARA');
  const [resNotes, setResNotes] = useState('');
  const [resProof, setResProof] = useState('');
  const [restoreCopy, setRestoreCopy] = useState(true);

  // Delete loan confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<LoanItem | null>(null);
  const [deletingLoan, setDeletingLoan] = useState(false);

  const loadData = (silent = false) => {
    if (!silent) setLoading(true);
    if (tab === 'reservations') {
      Promise.all([
        apiRequest<{ items: ReservationRow[] }>('/circulation/reservations'),
        apiRequest<{ items: BookTitle[] }>('/catalog/titles?limit=100'),
      ])
        .then(([r, t]) => {
          setReservations(r.items);
          setTitles(t.items);
          if (!resTitleId && t.items[0]) setResTitleId(String(t.items[0].id));
        })
        .finally(() => {
          if (!silent) setLoading(false);
        });
    } else if (tab === 'incidents') {
      apiRequest<{ items: IncidentRow[] }>('/circulation/incidents')
        .then((res) => setIncidents(res.items))
        .finally(() => {
          if (!silent) setLoading(false);
        });
    } else {
      const statusParam = tab === 'active' ? 'AKTIF' : tab === 'overdue' ? 'OVERDUE' : '';
      const params = new URLSearchParams();
      if (statusParam) params.set('status', statusParam);
      if (q.trim()) params.set('q', q.trim());
      apiRequest<{ items: LoanItem[]; fine_policy?: FinePolicy }>(`/circulation/loans?${params.toString()}`)
        .then((res) => {
          setLoans(res.items);
          if (res.fine_policy) {
            setFinePolicy(res.fine_policy);
            if (!editingFinePolicy) {
              setFineEnabledDraft(res.fine_policy.enabled);
              setFinePerDayDraft(String(res.fine_policy.per_day));
            }
          }
        })
        .finally(() => {
          if (!silent) setLoading(false);
        });
    }
  };

  useEffect(() => {
    apiRequest<FinePolicy>('/circulation/fine-policy')
      .then((fp) => {
        setFinePolicy(fp);
        setFineEnabledDraft(fp.enabled);
        setFinePerDayDraft(String(fp.per_day));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadData(false);
    const onUpdated = () => loadData(true);
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, [tab, q]);

  const handleBorrow = async (e: React.FormEvent) => {
    e.preventDefault();
    setBorrowing(true);
    try {
      const res = await apiRequest<{
        loan: LoanItem;
        sheetsSync?: { connected?: boolean; synced?: boolean; queued?: boolean; background?: boolean; reason?: string };
      }>('/circulation/borrow', {
        method: 'POST',
        json: {
          member_number: memberInput.trim(),
          accession_number: copyInput.trim(),
          notes: borrowNotes.trim(),
        },
      });
      const baseMsg = `Peminjaman ${res.loan.loan_code} berhasil dicatat. Jatuh tempo: ${res.loan.due_date}.`;
      if (res.sheetsSync?.connected && res.sheetsSync.synced) {
        showToast(`${baseMsg} Tersimpan ke Spreadsheet.`);
      } else if (res.sheetsSync?.connected && res.sheetsSync.background) {
        showToast(`${baseMsg} Sedang disinkronkan ke Spreadsheet.`);
      } else if (res.sheetsSync?.connected && !res.sheetsSync.synced) {
        showToast(
          `${baseMsg} Menunggu sinkronisasi Spreadsheet${res.sheetsSync.reason ? `: ${res.sheetsSync.reason}` : '.'}`,
          'info'
        );
      } else {
        showToast(baseMsg);
      }
      setCopyInput('');
      setBorrowNotes('');
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'circulation-borrow' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memproses peminjaman.', 'error');
    } finally {
      setBorrowing(false);
    }
  };

  const handleSaveFinePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericRate = Math.max(0, Math.round(Number(finePerDayDraft) || 0));
    setSavingFinePolicy(true);
    try {
      const saved = await apiRequest<FinePolicy>('/circulation/fine-policy', {
        method: 'PUT',
        json: {
          enabled: fineEnabledDraft,
          per_day: numericRate,
        },
      });
      setFinePolicy(saved);
      setFineEnabledDraft(saved.enabled);
      setFinePerDayDraft(String(saved.per_day));
      setEditingFinePolicy(false);
      showToast(
        saved.enabled
          ? `Ketentuan denda keterlambatan diperbarui: ${formatRupiah(saved.per_day)}/hari.`
          : 'Denda keterlambatan dinonaktifkan (Rp 0/hari).'
      );
      loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan tarif denda.', 'error');
    } finally {
      setSavingFinePolicy(false);
    }
  };

  const openReturnModal = (loan: LoanItem) => {
    const todayStr = new Date().toISOString().slice(0, 10);
    const activeRate = finePolicy.enabled ? finePolicy.per_day : 0;
    const lateDays = calcDiffDays(todayStr, loan.due_date);
    setReturnTarget(loan);
    setReturnDate(todayStr);
    setReturnCondition('BAIK');
    setReturnNotes('');
    setReturnFinePerDay(String(activeRate));
    setReturnFineTotal(String(lateDays * activeRate));
    setReturnFineManual(false);
  };

  const formatSheetsSyncSuffix = (sync?: {
    connected?: boolean;
    synced?: boolean;
    background?: boolean;
    reason?: string;
  }) => {
    if (!sync?.connected) return { text: '', level: 'success' as const };
    if (sync.synced) return { text: ' Tersimpan ke Spreadsheet.', level: 'success' as const };
    if (sync.background) return { text: ' Sedang disinkronkan ke Spreadsheet.', level: 'success' as const };
    return {
      text: ` Menunggu sinkronisasi Spreadsheet${sync.reason ? `: ${sync.reason}` : '.'}`,
      level: 'info' as const,
    };
  };

  const handleReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnTarget || returning) return;
    const targetId = returnTarget.id;
    const rateVal = Math.max(0, Math.round(Number(returnFinePerDay) || 0));
    const totalVal = Math.max(0, Math.round(Number(returnFineTotal) || 0));
    setReturning(true);
    try {
      const res = await apiRequest<{
        loan: LoanItem;
        sheetsSync?: { connected?: boolean; synced?: boolean; queued?: boolean; background?: boolean; reason?: string };
      }>(`/circulation/return/${targetId}`, {
        method: 'POST',
        json: {
          return_date: returnDate,
          condition: returnCondition,
          notes: returnNotes,
          custom_fine_per_day: rateVal,
          custom_fine_amount: returnFineManual ? totalVal : undefined,
        },
      });
      const recordedFine = Number(res.loan?.fine_amount || 0);
      const baseMsg =
        returnCondition !== 'BAIK'
          ? `Pengembalian dicatat bersama register F-04 untuk tindak lanjut kerusakan/hilang${
              recordedFine > 0 ? ` (Denda: ${formatRupiah(recordedFine)})` : ''
            }.`
          : recordedFine > 0
            ? `Buku dikembalikan. Denda keterlambatan tercatat: ${formatRupiah(recordedFine)}.`
            : 'Buku berhasil dikembalikan dan status tersedia kembali.';
      const syncSuffix = formatSheetsSyncSuffix(res.sheetsSync);
      showToast(`${baseMsg}${syncSuffix.text}`, syncSuffix.level);
      setLoans((prev) =>
        tab === 'active' || tab === 'overdue'
          ? prev.filter((item) => item.id !== targetId)
          : prev.map((item) => (item.id === targetId ? { ...item, ...res.loan, is_overdue: false } : item))
      );
      setReturnTarget(null);
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'circulation-return' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memproses pengembalian.', 'error');
    } finally {
      setReturning(false);
    }
  };

  const handleExtend = async (loan: LoanItem) => {
    if (extendingId !== null) return;
    setExtendingId(loan.id);
    try {
      const res = await apiRequest<{
        loan: LoanItem;
        sheetsSync?: { connected?: boolean; synced?: boolean; queued?: boolean; background?: boolean; reason?: string };
      }>(`/circulation/extend/${loan.id}`, { method: 'POST' });
      const syncSuffix = formatSheetsSyncSuffix(res.sheetsSync);
      showToast(`Pinjaman diperpanjang hingga ${res.loan.due_date}.${syncSuffix.text}`, syncSuffix.level);
      setLoans((prev) =>
        prev.map((item) =>
          item.id === loan.id
            ? { ...item, ...res.loan, is_overdue: false, computed_overdue_days: 0, estimated_fine_amount: 0 }
            : item
        )
      );
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'circulation-extend' } }));
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Perpanjangan ditolak.', 'error');
    } finally {
      setExtendingId(null);
    }
  };

  const handleDeleteLoan = async () => {
    if (!deleteTarget) return;
    setDeletingLoan(true);
    try {
      await apiRequest(`/circulation/loans/${deleteTarget.id}`, { method: 'DELETE' });
      showToast(`Transaksi ${deleteTarget.loan_code} berhasil dihapus.`);
      setDeleteTarget(null);
      loadData(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menghapus transaksi peminjaman.', 'error');
    } finally {
      setDeletingLoan(false);
    }
  };

  const handleCreateReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/circulation/reservations', {
        method: 'POST',
        json: { title_id: Number(resTitleId), member_number: resMemberNo.trim() },
      });
      showToast('Antrean reservasi berhasil ditambahkan.');
      setResMemberNo('');
      loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membuat reservasi.', 'error');
    }
  };

  const handleResolveIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveTarget) return;
    try {
      await apiRequest(`/circulation/incidents/${resolveTarget.id}/resolve`, {
        method: 'POST',
        json: {
          resolution_type: resType,
          resolution_notes: resNotes,
          proof_note: resProof,
          restore_copy_available: restoreCopy,
        },
      });
      showToast('Penyelesaian kejadian buku hilang/rusak berhasil disimpan.');
      setResolveTarget(null);
      loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyelesaikan kejadian.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Quick Borrow Form (SOP-03) */}
      <form onSubmit={handleBorrow} className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-emerald-700" aria-hidden="true" />
            <h2 className="text-sm font-bold text-slate-900">Transaksi Peminjaman Cepat (SOP-03)</h2>
          </div>
          <span className="text-xs text-slate-500">Validasi kuota, status anggota, & penguncian stok otomatis</span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">Nomor Anggota *</label>
            <input
              required
              value={memberInput}
              onChange={(e) => setMemberInput(e.target.value)}
              placeholder="mis. ANG-2026-0001 / DEMO-ANG-..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-700 mb-1">Nomor Induk Eksemplar *</label>
            <input
              required
              value={copyInput}
              onChange={(e) => setCopyInput(e.target.value)}
              placeholder="mis. ABT-2026-0001 / DEMO-ABT-..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">Catatan</label>
            <input
              value={borrowNotes}
              onChange={(e) => setBorrowNotes(e.target.value)}
              placeholder="Opsional"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div className="md:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={borrowing}
              className="w-full py-2 px-4 text-sm font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
            >
              {borrowing ? 'Memproses...' : 'Pinjamkan'}
            </button>
          </div>
        </div>
      </form>

      {/* Customizable Daily Overdue Fine Policy Bar */}
      <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-2.5 text-xs">
            <Settings2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
            <div>
              <span className="font-semibold text-slate-900">Ketentuan Denda Keterlambatan: </span>
              {finePolicy.enabled && finePolicy.per_day > 0 ? (
                <span className="font-mono font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                  {formatRupiah(finePolicy.per_day)} / hari
                </span>
              ) : (
                <span className="text-slate-600 bg-slate-100 px-2 py-0.5 rounded font-medium">
                  Nonaktif (Rp 0 / hari)
                </span>
              )}
              <span className="text-slate-500 ml-2 hidden md:inline">
                Dihitung otomatis per hari keterlambatan saat pengembalian buku.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setFineEnabledDraft(finePolicy.enabled);
              setFinePerDayDraft(String(finePolicy.per_day));
              setEditingFinePolicy((v) => !v);
            }}
            className="px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 self-start sm:self-auto"
          >
            {editingFinePolicy ? 'Tutup Pengaturan' : 'Kustom Tarif Denda'}
          </button>
        </div>

        {editingFinePolicy && (
          <form onSubmit={handleSaveFinePolicy} className="pt-3 border-t border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-3 items-end text-xs">
            <div className="md:col-span-4">
              <label className="block font-medium text-slate-700 mb-1">Status Denda Keterlambatan</label>
              <select
                value={fineEnabledDraft ? '1' : '0'}
                onChange={(e) => setFineEnabledDraft(e.target.value === '1')}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-sm"
              >
                <option value="1">Aktif — Kenakan Denda Harian</option>
                <option value="0">Nonaktif — Rp 0 (Pembinaan)</option>
              </select>
            </div>
            <div className="md:col-span-5">
              <label className="block font-medium text-slate-700 mb-1">Nominal Denda Per Hari (Rp)</label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={0}
                  max={1000000}
                  step={100}
                  disabled={!fineEnabledDraft}
                  value={finePerDayDraft}
                  onChange={(e) => setFinePerDayDraft(e.target.value)}
                  className="w-36 px-3 py-2 border border-slate-300 rounded-lg font-mono text-sm disabled:bg-slate-100"
                />
                <div className="flex flex-wrap gap-1">
                  {[500, 1000, 2000, 5000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={!fineEnabledDraft}
                      onClick={() => setFinePerDayDraft(String(preset))}
                      className="px-2 py-1.5 border border-slate-300 rounded text-[11px] font-mono text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {preset.toLocaleString('id-ID')}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={savingFinePolicy}
                className="w-full md:w-auto px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{savingFinePolicy ? 'Menyimpan...' : 'Simpan Tarif'}</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Tabs & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {[
            { k: 'active', label: 'Sedang Dipinjam' },
            { k: 'overdue', label: 'Terlambat' },
            { k: 'history', label: 'Semua Riwayat' },
            { k: 'reservations', label: 'Antrean Reservasi' },
            { k: 'incidents', label: 'Hilang / Rusak (F-04)' },
          ].map((item) => (
            <button
              key={item.k}
              type="button"
              onClick={() => setTab(item.k as typeof tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                tab === item.k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {(tab === 'active' || tab === 'overdue' || tab === 'history') && (
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Cari kode transaksi, anggota, no induk..."
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white w-full sm:w-64"
          />
        )}
      </div>

      {/* Tab Contents */}
      {tab === 'reservations' ? (
        <div className="space-y-4">
          <form onSubmit={handleCreateReservation} className="rounded-xl bg-white border border-slate-200 p-4 grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-6">
              <label className="block text-xs font-medium text-slate-700 mb-1">Judul Buku yang Direservasi</label>
              <select
                value={resTitleId}
                onChange={(e) => setResTitleId(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                {titles.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title} (Tersedia: {t.available_copies ?? 0})
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-4">
              <label className="block text-xs font-medium text-slate-700 mb-1">Nomor Anggota Pemesan</label>
              <input
                required
                value={resMemberNo}
                onChange={(e) => setResMemberNo(e.target.value)}
                placeholder="mis. ANG-2026-0001"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div className="md:col-span-2 flex items-end">
              <button
                type="submit"
                className="w-full py-2 px-3 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center justify-center gap-1"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                <span>Antrekan</span>
              </button>
            </div>
          </form>

          <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Judul Buku</th>
                  <th className="px-4 py-3 font-medium">Anggota</th>
                  <th className="px-4 py-3 font-medium">Batas Ambil</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reservations.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                      Belum ada antrean reservasi.
                    </td>
                  </tr>
                ) : (
                  reservations.map((r) => (
                    <tr key={r.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{r.title}</td>
                      <td className="px-4 py-3">
                        {r.member_name} <span className="font-mono text-slate-500">({r.member_number})</span>
                      </td>
                      <td className="px-4 py-3 font-mono">{r.expires_at}</td>
                      <td className="px-4 py-3">
                        <StatusText status={r.status} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : tab === 'incidents' ? (
        <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-medium">Tanggal & Kode</th>
                <th className="px-4 py-3 font-medium">Anggota & Buku</th>
                <th className="px-4 py-3 font-medium">Kejadian & Kronologi</th>
                <th className="px-4 py-3 font-medium">Status / Tindak Lanjut</th>
                <th className="px-4 py-3 font-medium text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {incidents.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    Tidak ada laporan buku hilang/rusak (F-04).
                  </td>
                </tr>
              ) : (
                incidents.map((inc) => (
                  <tr key={inc.id}>
                    <td className="px-4 py-3 font-mono">
                      <div>{inc.incident_date}</div>
                      <div className="text-slate-500">{inc.loan_code}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">
                        {inc.member_name} ({inc.member_number})
                      </div>
                      <div className="text-slate-600">
                        {inc.accession_number_snapshot} · {inc.title_snapshot}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={inc.incident_type} />
                      <div className="text-slate-600 mt-1">{inc.chronology}</div>
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={inc.status} />
                      {inc.resolution_type !== 'BELUM_SELESAI' && (
                        <div className="text-slate-600 mt-1">
                          {inc.resolution_type}: {inc.resolution_notes}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {inc.status === 'PROSES' && (
                        <button
                          type="button"
                          onClick={() => {
                            setResolveTarget(inc);
                            setResNotes('');
                            setResProof('');
                          }}
                          className="text-emerald-700 hover:underline font-medium"
                        >
                          Selesaikan
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Memuat data transaksi...</div>
          ) : loans.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">Belum ada transaksi untuk filter ini.</div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Transaksi & Petugas</th>
                  <th className="px-4 py-3 font-medium">Peminjam</th>
                  <th className="px-4 py-3 font-medium">Eksemplar</th>
                  <th className="px-4 py-3 font-medium">Pinjam / Jatuh Tempo</th>
                  <th className="px-4 py-3 font-medium">Denda</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loans.map((l) => {
                  const isActiveLoan = l.status === 'DIPINJAM' || l.status === 'TERLAMBAT';
                  const displayFine = isActiveLoan ? l.estimated_fine_amount ?? 0 : l.fine_amount ?? 0;
                  return (
                    <tr key={l.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-mono font-medium text-slate-900">{l.loan_code}</div>
                        <div className="text-slate-500">Petugas: {l.processed_by_name}</div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{l.member_name_snapshot}</div>
                        <div className="font-mono text-slate-500">
                          {l.member_number_snapshot} {l.member_class_name ? `· ${l.member_class_name}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900">{l.title_snapshot}</div>
                        <div className="font-mono text-slate-500">{l.accession_number_snapshot}</div>
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums">
                        <div className="text-slate-600">Pinjam: {l.loan_date}</div>
                        <div className={l.is_overdue ? 'text-red-700 font-semibold' : 'text-slate-900'}>
                          Tempo: {l.due_date}
                          {l.is_overdue ? ` (+${l.computed_overdue_days} hr)` : ''}
                        </div>
                        {l.return_date && <div className="text-emerald-700">Kembali: {l.return_date}</div>}
                      </td>
                      <td className="px-4 py-3 font-mono tabular-nums">
                        {displayFine > 0 ? (
                          <div>
                            <div className={isActiveLoan ? 'text-red-700 font-semibold' : 'text-amber-800 font-semibold'}>
                              {formatRupiah(displayFine)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {isActiveLoan ? 'Estimasi berjalan' : `${l.overdue_days} hr terlambat`}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">Rp 0</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <StatusText status={l.is_overdue ? 'TERLAMBAT' : l.status} />
                        {l.extended_count > 0 && (
                          <div className="text-slate-500 mt-0.5">Perpanjangan: {l.extended_count}x</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        {isActiveLoan && (
                          <>
                            <button
                              type="button"
                              disabled={extendingId === l.id || returning}
                              onClick={() => openReturnModal(l)}
                              className="px-2.5 py-1 text-xs font-medium text-white bg-emerald-700 rounded hover:bg-emerald-800 disabled:opacity-60 inline-flex items-center gap-1"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Kembali</span>
                            </button>
                            <button
                              type="button"
                              disabled={extendingId === l.id}
                              onClick={() => handleExtend(l)}
                              className="px-2.5 py-1 text-xs font-medium text-slate-700 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-60 inline-flex items-center gap-1"
                            >
                              <CalendarPlus className={`w-3 h-3 ${extendingId === l.id ? 'animate-pulse' : ''}`} />
                              <span>{extendingId === l.id ? 'Memproses...' : 'Perpanjang'}</span>
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(l)}
                          title="Hapus transaksi peminjaman"
                          className="px-2.5 py-1 text-xs font-medium text-red-700 border border-red-200 rounded hover:bg-red-50 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Hapus</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Return Modal */}
      {returnTarget && (() => {
        const previewLateDays = calcDiffDays(returnDate, returnTarget.due_date);
        const previewRate = Math.max(0, Math.round(Number(returnFinePerDay) || 0));
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
            <form onSubmit={handleReturn} className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
              <h3 className="text-base font-bold text-slate-900">Proses Pengembalian (SOP-04)</h3>
              <div className="text-xs text-slate-600 space-y-1 bg-slate-50 p-3 rounded-lg">
                <div>
                  <strong>{returnTarget.title_snapshot}</strong> ({returnTarget.accession_number_snapshot})
                </div>
                <div>
                  Peminjam: {returnTarget.member_name_snapshot} ({returnTarget.member_number_snapshot})
                </div>
                <div>Jatuh Tempo: <span className="font-mono">{returnTarget.due_date}</span></div>
                {previewLateDays > 0 && (
                  <div className="text-red-700 font-medium flex items-center gap-1 pt-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>Terlambat {previewLateDays} hari (Tarif: {formatRupiah(previewRate)}/hari)</span>
                  </div>
                )}
              </div>

              <div className="space-y-3 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Tanggal Kembali</label>
                    <input
                      type="date"
                      required
                      value={returnDate}
                      onChange={(e) => {
                        const nextDate = e.target.value;
                        setReturnDate(nextDate);
                        const days = calcDiffDays(nextDate, returnTarget.due_date);
                        setReturnFineTotal(String(days * previewRate));
                        setReturnFineManual(false);
                      }}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Kondisi Fisik Saat Kembali</label>
                    <select
                      value={returnCondition}
                      onChange={(e) => setReturnCondition(e.target.value as typeof returnCondition)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
                    >
                      <option value="BAIK">Baik — TERSEDIA</option>
                      <option value="RUSAK_RINGAN">Rusak Ringan — Perbaikan</option>
                      <option value="RUSAK_BERAT">Rusak Berat — F-04</option>
                      <option value="HILANG">Hilang — F-04</option>
                    </select>
                  </div>
                </div>

                {previewLateDays > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-2.5 text-xs">
                    <div className="font-semibold text-amber-900">
                      Perhitungan Denda Keterlambatan ({previewLateDays} hari)
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-amber-900/90 mb-1">Tarif / Hari (Rp)</label>
                        <input
                          type="number"
                          min={0}
                          max={1000000}
                          value={returnFinePerDay}
                          onChange={(e) => {
                            const val = e.target.value;
                            setReturnFinePerDay(val);
                            const nextRate = Math.max(0, Math.round(Number(val) || 0));
                            setReturnFineTotal(String(previewLateDays * nextRate));
                            setReturnFineManual(false);
                          }}
                          className="w-full px-2.5 py-1.5 border border-amber-300 rounded bg-white font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-amber-900/90 mb-1">Total Denda (Rp)</label>
                        <input
                          type="number"
                          min={0}
                          max={50000000}
                          value={returnFineTotal}
                          onChange={(e) => {
                            setReturnFineTotal(e.target.value);
                            setReturnFineManual(true);
                          }}
                          className="w-full px-2.5 py-1.5 border border-amber-300 rounded bg-white font-mono font-semibold"
                        />
                      </div>
                    </div>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Catatan Pemeriksaan</label>
                  <textarea
                    rows={2}
                    value={returnNotes}
                    onChange={(e) => setReturnNotes(e.target.value)}
                    placeholder="Kronologi singkat bila ada kerusakan/keterlambatan..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  disabled={returning}
                  onClick={() => setReturnTarget(null)}
                  className="px-4 py-2 text-xs border rounded-lg disabled:opacity-60"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={returning}
                  className="px-4 py-2 text-xs text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
                >
                  {returning ? 'Menyimpan...' : 'Simpan Pengembalian'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Resolve Incident Modal */}
      {resolveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleResolveIncident} className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Penyelesaian Kejadian F-04 (SOP-05)</h3>
            <p className="text-xs text-slate-600">
              {resolveTarget.title_snapshot} · {resolveTarget.member_name}
            </p>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Keputusan Penyelesaian</label>
                <select
                  value={resType}
                  onChange={(e) => setResType(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
                >
                  <option value="GANTI_BUKU_SETARA">Penggantian Buku Setara</option>
                  <option value="GANTI_NILAI">Penggantian Nilai Buku sesuai Kebijakan</option>
                  <option value="PERBAIKAN">Perbaikan Fisik Koleksi</option>
                  <option value="PEMBINAAN">Pembinaan Edukatif</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Uraian Keputusan</label>
                <textarea
                  required
                  rows={2}
                  value={resNotes}
                  onChange={(e) => setResNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Bukti Penyelesaian</label>
                <input
                  value={resProof}
                  onChange={(e) => setResProof(e.target.value)}
                  placeholder="mis. Nomor tanda terima penggantian"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={restoreCopy} onChange={(e) => setRestoreCopy(e.target.checked)} />
                <span>Pulihkan status eksemplar menjadi BAIK & TERSEDIA</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setResolveTarget(null)} className="px-4 py-2 text-xs border rounded-lg">
                Batal
              </button>
              <button type="submit" className="px-4 py-2 text-xs text-white bg-emerald-700 rounded-lg hover:bg-emerald-800">
                Selesaikan Kasus
              </button>
            </div>
          </form>
        </div>
      )}
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Transaksi Sirkulasi?"
        description={
          deleteTarget
            ? `Transaksi ${deleteTarget.loan_code} (${deleteTarget.member_name_snapshot} — ${deleteTarget.title_snapshot}) akan dihapus permanen dari aplikasi dan Google Spreadsheet. Jika masih dipinjam, status eksemplar kembali TERSEDIA.`
            : ''
        }
        confirmLabel="Hapus"
        destructive
        loading={deletingLoan}
        onConfirm={handleDeleteLoan}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
