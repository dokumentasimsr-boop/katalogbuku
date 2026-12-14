import React, { useEffect, useState } from 'react';
import {
  FileSpreadsheet,
  ExternalLink,
  RefreshCw,
  Upload,
  Download,
  Link2,
  Plus,
  Unlink,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  ChevronDown,
  ChevronUp,
  KeyRound,
  Code2,
  Clock,
  PauseCircle,
  PlayCircle,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import {
  signInWithGoogleSheets,
  signOutGoogleSheets,
  subscribeGoogleAuth,
} from '../googleAuth.ts';
import { ROLE_PERMISSIONS, type AuthUser } from '../../shared/types.ts';
import { GoogleSignInButton } from './GoogleSignInButton.tsx';
import { ConfirmModal } from './ConfirmModal.tsx';
import { useToast } from './ToastContext.tsx';

export interface SheetsStatusData {
  connected: boolean;
  mode?: 'apps_script' | 'service_account' | 'oauth' | 'none';
  requiresGoogleLogin?: boolean;
  hasServiceAccount?: boolean;
  appsScriptUrl?: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  spreadsheetTitle: string;
  autoSync: boolean;
  autoSyncPaused?: boolean;
  autoSyncPausedUntil?: string;
  autoSyncPauseRemainingSeconds?: number;
  autoSyncPauseDurationMinutes?: number;
  autoSyncPauseReason?: string;
  triggersInstalled?: boolean;
  lastSyncAt: string;
  pullSeq?: number;
  dirty?: boolean;
  lastError?: string;
}

const SHEET_TABS_GUIDE = [
  { tab: 'Judul_Koleksi', desc: 'Data bibliografis judul buku (ISBN, judul, pengarang, penerbit, subjek, DDC, referensi).' },
  { tab: 'Eksemplar', desc: 'Salinan fisik per nomor induk, rak, sumber perolehan, kondisi, status ketersediaan.' },
  { tab: 'Anggota', desc: 'Nomor anggota, nama, jenis kelamin (L/P), NIS/NIP, jenis anggota, kelas/jabatan, tahun masuk, status aktif/nonaktif.' },
  { tab: 'Sirkulasi', desc: 'Transaksi peminjaman/pengembalian, keterlambatan, dan denda (ubah status ke KEMBALI atau perpanjang jatuh tempo).' },
  { tab: 'Kunjungan', desc: 'Catatan kunjungan harian individu & rombongan beserta jenis kelamin (L/P) dan tujuan kunjungan.' },
  { tab: 'Inventaris_Sarana', desc: 'Kode aset, nama barang sarana, kategori, lokasi, kondisi, dan sumber dana.' },
  { tab: 'Literasi_Program', desc: 'Program kegiatan literasi, jadwal, fasilitator, jumlah peserta, evaluasi.' },
  { tab: 'Jurnal_Membaca', desc: 'Jurnal membaca/resensi siswa per judul buku dan kelas.' },
  { tab: 'Survei_Kepuasan', desc: 'Data responden survei kepuasan pemustaka F-06 (tanggal, peran responden, 4 skor indikator 1–4, dan saran perbaikan).' },
  { tab: 'Administrasi_SOP', desc: 'Dokumen administrasi surat, notulen, program kerja, SOP, dan berita acara.' },
  { tab: 'Stock_Opname', desc: 'Daftar sesi stock opname berdasarkan Rak, DDC, atau Seluruh Koleksi beserta rekap ringkas.' },
  { tab: 'Rekap_Stock_Opname', desc: 'Rekapitulasi 6 baris status koleksi hasil stock opname (persentase & jumlah eksemplar).' },
  { tab: 'Daftar_Buku_Rusak', desc: 'Lampiran I buku rusak ringan/berat hasil stock opname beserta detail kerusakan & tindak lanjut (2 arah).' },
  { tab: 'Daftar_Buku_Hilang', desc: 'Lampiran II buku tidak ditemukan / hilang hasil stock opname beserta peminjam terakhir (2 arah).' },
  { tab: 'Keuangan_Perpustakaan', desc: 'Catatan pemasukan & pengeluaran kas manual perpustakaan (sinkron 2 arah).' },
  { tab: 'Rekap_Keuangan', desc: 'Rekap otomatis saldo awal, pemasukan denda keterlambatan, kas manual, dan saldo akhir.' },
  { tab: 'Pengaturan_Profil', desc: 'Identitas perpustakaan, denda per hari, saldo kas periode sebelumnya, jam layanan, tata tertib.' },
  { tab: 'Master_Kelas_Rak_Kategori', desc: 'Daftar master tahun pelajaran (aktif/nonaktif), kelas (VII–XII/UMUM), kategori subjek DDC, lokasi rak, dan jenis anggota.' },
];

export function SheetsSyncPanel({
  user,
  libraryName,
  onDataUpdated,
}: {
  user: AuthUser;
  libraryName?: string;
  onDataUpdated?: () => void;
}) {
  const { showToast } = useToast();
  const canManage = ROLE_PERMISSIONS.canManagePolicy(user.role);
  const canOperate = ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role);

  const [googleAuth, setGoogleAuth] = useState<{ hasToken: boolean; email: string | null }>({
    hasToken: false,
    email: null,
  });
  const [status, setStatus] = useState<SheetsStatusData>({
    connected: false,
    mode: 'none',
    requiresGoogleLogin: false,
    spreadsheetId: '',
    spreadsheetUrl: '',
    spreadsheetTitle: '',
    autoSync: false,
    triggersInstalled: false,
    lastSyncAt: '',
    pullSeq: 0,
    dirty: false,
    lastError: '',
  });
  const [busy, setBusy] = useState(false);
  const [pauseDurationChoice, setPauseDurationChoice] = useState<'5' | '10' | '15' | '20' | '30' | '60' | 'manual'>('15');
  const [remainingPauseSeconds, setRemainingPauseSeconds] = useState(0);

  // Primary loginless Apps Script state
  const [scriptTemplate, setScriptTemplate] = useState<{ syncToken: string; scriptCode: string } | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);
  const [showScriptCode, setShowScriptCode] = useState(false);
  const [appsScriptUrlInput, setAppsScriptUrlInput] = useState('');
  const [appsScriptMode, setAppsScriptMode] = useState<'push' | 'pull'>('push');

  // Optional OAuth state
  const [showOAuthSection, setShowOAuthSection] = useState(false);
  const [newTitle, setNewTitle] = useState(
    `Database SIPUS — ${libraryName || 'Perpustakaan SMP IT Al Bashiroh Turen'}`
  );
  const [existingInput, setExistingInput] = useState('');
  const [connectMode, setConnectMode] = useState<'push' | 'pull'>('push');

  const [confirmAction, setConfirmAction] = useState<
    | null
    | { type: 'connectAppsScript' }
    | { type: 'create' }
    | { type: 'connect' }
    | { type: 'push' }
    | { type: 'enableAutoSync' }
    | { type: 'disconnect' }
  >(null);

  const loadStatus = () => {
    apiRequest<SheetsStatusData>('/sheets/status')
      .then((res) => setStatus(res))
      .catch(() => {});
  };

  useEffect(() => {
    loadStatus();
    if (canManage) {
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      apiRequest<{ syncToken: string; appUrl?: string; scriptCode: string }>(
        `/sheets/apps-script-template?appUrl=${encodeURIComponent(origin)}`
      )
        .then((res) => setScriptTemplate(res))
        .catch(() => {});
    }
    const unsub = subscribeGoogleAuth(setGoogleAuth);
    const onStatusChange = () => loadStatus();
    window.addEventListener('sipus:sheets-status-changed', onStatusChange);
    return () => {
      unsub();
      window.removeEventListener('sipus:sheets-status-changed', onStatusChange);
    };
  }, [canManage]);

  const notifyGlobalStatus = (manualResume = false) => {
    window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed', { detail: { manualResume } }));
  };

  useEffect(() => {
    if (!status.autoSyncPaused || !status.autoSyncPausedUntil) {
      setRemainingPauseSeconds(0);
      return;
    }
    const targetMs = Date.parse(status.autoSyncPausedUntil);
    if (!Number.isFinite(targetMs)) {
      setRemainingPauseSeconds(0);
      return;
    }
    const updateTick = () => {
      const rem = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
      setRemainingPauseSeconds(rem);
      if (rem === 0) {
        loadStatus();
        notifyGlobalStatus(false);
      }
    };
    updateTick();
    const timer = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(timer);
  }, [status.autoSyncPaused, status.autoSyncPausedUntil]);

  const handleCopyScript = async () => {
    if (!scriptTemplate?.scriptCode) return;
    try {
      await navigator.clipboard.writeText(scriptTemplate.scriptCode);
      setCopiedScript(true);
      showToast('Kode Apps Script berhasil disalin. Tempel di Ekstensi -> Apps Script pada Spreadsheet Anda.');
      window.setTimeout(() => setCopiedScript(false), 3000);
    } catch {
      setShowScriptCode(true);
      showToast('Silakan salin kode secara manual dari kotak di bawah.', 'info');
    }
  };

  const handleDownloadScript = () => {
    if (!scriptTemplate?.scriptCode) return;
    const blob = new Blob([scriptTemplate.scriptCode], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SIPUS_Code.gs';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('File SIPUS_Code.gs berhasil diunduh.');
  };

  const handleGoogleSignIn = async () => {
    setBusy(true);
    try {
      const res = await signInWithGoogleSheets();
      showToast(`Akun Google ${res.email || ''} berhasil terhubung ke sesi ini.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal masuk dengan akun Google.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignOut = async () => {
    await signOutGoogleSheets();
    showToast('Sesi Google pada browser ini telah diputus.', 'info');
  };

  const executeConfirmedAction = async () => {
    if (!confirmAction) return;
    const actionType = confirmAction.type;
    setConfirmAction(null);
    setBusy(true);

    try {
      if (actionType === 'connectAppsScript') {
        const res = await apiRequest<SheetsStatusData>('/sheets/connect-apps-script', {
          method: 'POST',
          json: {
            url: appsScriptUrlInput.trim(),
            mode: appsScriptMode,
            syncToken: scriptTemplate?.syncToken,
            appUrl: typeof window !== 'undefined' ? window.location.origin : '',
          },
        });
        setStatus(res);
        setAppsScriptUrlInput('');
        notifyGlobalStatus();
        window.dispatchEvent(new CustomEvent('sipus:data-updated'));
        onDataUpdated?.();
        showToast('Spreadsheet berhasil terhubung Tanpa Login Gmail dan Auto-Sync 2 arah langsung aktif.');
      } else if (actionType === 'create') {
        const res = await apiRequest<SheetsStatusData>('/sheets/create', {
          method: 'POST',
          json: { title: newTitle.trim() },
        });
        setStatus(res);
        notifyGlobalStatus();
        showToast('Google Spreadsheet baru berhasil dibuat dan disinkronkan.');
      } else if (actionType === 'connect') {
        const res = await apiRequest<SheetsStatusData>('/sheets/connect', {
          method: 'POST',
          json: { spreadsheetInput: existingInput.trim(), mode: connectMode },
        });
        setStatus(res);
        setExistingInput('');
        notifyGlobalStatus();
        window.dispatchEvent(new CustomEvent('sipus:data-updated'));
        onDataUpdated?.();
        showToast('Google Spreadsheet berhasil dihubungkan dan disinkronkan.');
      } else if (actionType === 'push') {
        const res = await apiRequest<{ syncedAt: string }>('/sheets/push', { method: 'POST' });
        setStatus((prev) => ({ ...prev, lastSyncAt: res.syncedAt, dirty: false }));
        notifyGlobalStatus();
        showToast('Seluruh data SIPUS berhasil dikirim ke Google Spreadsheet.');
      } else if (actionType === 'enableAutoSync') {
        const res = await apiRequest<SheetsStatusData & { sheetsSync?: { synced?: boolean } }>('/sheets/auto-sync', {
          method: 'POST',
          json: { enabled: true, syncNow: true, reason: 'manual_resume' },
        });
        setStatus(res);
        notifyGlobalStatus(true);
        window.dispatchEvent(new CustomEvent('sipus:data-updated'));
        onDataUpdated?.();
        showToast(
          res.sheetsSync?.synced
            ? 'Sinkronisasi otomatis 2 arah diaktifkan kembali dan antrean data terbaru telah dikirim ke Spreadsheet.'
            : 'Sinkronisasi otomatis real-time 2 arah diaktifkan.'
        );
      } else if (actionType === 'disconnect') {
        const res = await apiRequest<SheetsStatusData>('/sheets/disconnect', { method: 'POST' });
        setStatus(res);
        notifyGlobalStatus(true);
        showToast('Koneksi Spreadsheet diputus. Database SQLite lokal tetap utuh.', 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Operasi Google Sheets gagal.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleAutoSync = async () => {
    if (!status.autoSync) {
      setConfirmAction({ type: 'enableAutoSync' });
      return;
    }
    setBusy(true);
    try {
      const isTimed = pauseDurationChoice !== 'manual';
      const durationMinutes = isTimed ? Number(pauseDurationChoice) : undefined;
      const res = await apiRequest<SheetsStatusData>('/sheets/auto-sync', {
        method: 'POST',
        json: {
          enabled: false,
          ...(durationMinutes ? { durationMinutes, reason: 'stock_opname' } : { reason: 'manual' }),
        },
      });
      setStatus(res);
      notifyGlobalStatus(false);
      showToast(
        durationMinutes
          ? `Sinkronisasi otomatis dijeda selama ${durationMinutes} menit (otomatis aktif kembali setelah waktu selesai).`
          : 'Sinkronisasi otomatis dijeda secara manual.',
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengubah status sinkronisasi.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleResumeAndSyncNow = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<SheetsStatusData & { sheetsSync?: { synced?: boolean } }>('/sheets/auto-sync', {
        method: 'POST',
        json: { enabled: true, syncNow: true, reason: 'stock_opname_finished' },
      });
      setStatus(res);
      notifyGlobalStatus(true);
      window.dispatchEvent(new CustomEvent('sipus:data-updated'));
      onDataUpdated?.();
      showToast(
        res.sheetsSync?.synced
          ? 'Auto-Sync aktif kembali dan seluruh data terbaru berhasil disinkronkan ke Google Spreadsheet.'
          : 'Auto-Sync diaktifkan kembali.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengaktifkan & menyinkronkan Auto-Sync.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const formatCountdown = (totalSecs: number) => {
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const handlePullNow = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{
        changed: boolean;
        updatedCount: number;
        insertedCount: number;
        deletedCount?: number;
        syncedAt: string;
      }>('/sheets/pull', { method: 'POST' });
      loadStatus();
      notifyGlobalStatus();
      if (res.changed) {
        window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: res }));
        onDataUpdated?.();
        const delPart = res.deletedCount ? `, ${res.deletedCount} dihapus` : '';
        showToast(
          `Pembaruan dari Spreadsheet diterapkan: ${res.updatedCount} diubah, ${res.insertedCount} baris baru${delPart}.`
        );
      } else {
        showToast('Data SIPUS sudah sama persis dengan isi Google Spreadsheet.', 'info');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menarik perubahan dari Spreadsheet.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleInstallTriggers = async () => {
    setBusy(true);
    try {
      const res = await apiRequest<{
        triggersInstalled: boolean;
        autoSyncOnChange: boolean;
        triggerError?: string;
      }>('/sheets/install-triggers', { method: 'POST' });
      loadStatus();
      notifyGlobalStatus();
      if (res.triggersInstalled) {
        showToast('Trigger Auto-Sync real-time pada Spreadsheet berhasil dipasang dan aktif.');
      } else {
        showToast(
          res.triggerError ||
            'Trigger belum dapat dipasang otomatis. Buka Spreadsheet -> SIPUS Perpustakaan -> Pasang Trigger Auto-Sync Real-Time.',
          'info'
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memverifikasi trigger Apps Script.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const canRunSyncAction = !status.requiresGoogleLogin || googleAuth.hasToken;
  const modeDescription =
    status.mode === 'apps_script'
      ? 'Google Apps Script Bridge — Tanpa Login Gmail (aktif otomatis di semua komputer/browser petugas)'
      : status.mode === 'service_account'
      ? 'Service Account Server — Tanpa Login Gmail (aktif otomatis di server)'
      : 'Akun Google Browser (OAuth)';

  return (
    <div className="space-y-6 text-xs">
      {/* Connected State */}
      {status.connected ? (
        <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Spreadsheet Terhubung</span>
              </div>
              <h3 className="text-base font-bold text-slate-900 truncate">
                {status.spreadsheetTitle || 'Spreadsheet SIPUS'}
              </h3>
              <div className="text-slate-600 font-medium">{modeDescription}</div>
              {status.spreadsheetId && (
                <div className="font-mono text-[11px] text-slate-500 break-all">
                  ID: {status.spreadsheetId}
                </div>
              )}
              {status.appsScriptUrl && (
                <div className="font-mono text-[11px] text-slate-500 break-all">
                  Endpoint: {status.appsScriptUrl}
                </div>
              )}
              <div className="text-slate-500 pt-1">
                Sinkronisasi terakhir:{' '}
                <span className="font-mono text-slate-700">
                  {status.lastSyncAt ? new Date(status.lastSyncAt).toLocaleString('id-ID') : 'Belum tercatat'}
                </span>
                {status.dirty && (
                  <span className="ml-2 font-medium text-amber-700">
                    (Mengantre kirim perubahan lokal ke Spreadsheet)
                  </span>
                )}
              </div>
              {status.lastError && (
                <div className="text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-1.5 mt-1">
                  Catatan sinkronisasi terakhir: {status.lastError}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {status.spreadsheetUrl && (
                <a
                  href={status.spreadsheetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 font-medium inline-flex items-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Buka Google Spreadsheet</span>
                </a>
              )}
              {canManage && (
                <button
                  type="button"
                  onClick={() => setConfirmAction({ type: 'disconnect' })}
                  disabled={busy}
                  className="px-3.5 py-2 border border-red-200 text-red-700 rounded-lg hover:bg-red-50 font-medium inline-flex items-center gap-1.5"
                >
                  <Unlink className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Putuskan</span>
                </button>
              )}
            </div>
          </div>

          {status.requiresGoogleLogin && !googleAuth.hasToken && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-amber-900">
                <div className="font-semibold">Koneksi Saat Ini Menggunakan Mode Login Google (OAuth)</div>
                <p className="mt-0.5 text-amber-800">
                  Agar tidak perlu login Gmail di browser ini/petugas lain, Anda bisa memutuskan koneksi ini dan
                  menghubungkan kembali melalui <strong>Mode Tanpa Login (Apps Script)</strong>, atau masuk dengan
                  akun Google di samping.
                </p>
              </div>
              <GoogleSignInButton onClick={handleGoogleSignIn} disabled={busy} />
            </div>
          )}

          <div className="pt-4 border-t border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-2">
                <span>
                  Mode Sinkronisasi Real-Time 2 Arah:{' '}
                  <span className={status.autoSync ? 'text-emerald-700' : 'text-amber-700'}>
                    {status.autoSync
                      ? 'AKTIF (Otomatis 24 Jam Tanpa Tombol Manual)'
                      : status.autoSyncPaused && remainingPauseSeconds > 0
                      ? `DIJEDA SEMENTARA (${formatCountdown(remainingPauseSeconds)})`
                      : 'DIJEDA (Manual)'}
                  </span>
                </span>
                {!status.autoSync && status.autoSyncPaused && remainingPauseSeconds > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-mono text-[11px]">
                    <Clock className="w-3 h-3" aria-hidden="true" />
                    <span>
                      Aktif otomatis dalam {formatCountdown(remainingPauseSeconds)}
                    </span>
                  </span>
                )}
              </div>
              <p className="text-slate-500">
                Secara bawaan (default), setiap perubahan dari website maupun edit langsung di Spreadsheet otomatis
                tersinkronisasi 2 arah. Saat melakukan Stock Opname, Anda dapat mengaktifkan jeda sementara (5–60 menit).{' '}
                {status.mode === 'apps_script' && (
                  <span className={status.triggersInstalled ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                    Status Trigger Sheet:{' '}
                    {status.triggersInstalled ? 'Terpasang Aktif' : 'Belum Terverifikasi (klik tombol trigger di bawah)'}.
                  </span>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {canOperate && status.autoSync && (
                <>
                  <select
                    aria-label="Durasi jeda auto-sync"
                    value={pauseDurationChoice}
                    onChange={(e) => setPauseDurationChoice(e.target.value as any)}
                    disabled={busy}
                    className="px-2.5 py-2 border border-slate-300 rounded-lg bg-white text-slate-700 font-medium"
                  >
                    <option value="5">Jeda 5 Menit</option>
                    <option value="10">Jeda 10 Menit</option>
                    <option value="15">Jeda 15 Menit</option>
                    <option value="20">Jeda 20 Menit</option>
                    <option value="30">Jeda 30 Menit</option>
                    <option value="60">Jeda 60 Menit</option>
                    <option value="manual">Jeda Permanen (Manual)</option>
                  </select>
                  <button
                    type="button"
                    onClick={handleToggleAutoSync}
                    disabled={busy}
                    className="px-3.5 py-2 rounded-lg font-medium border border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100 inline-flex items-center gap-1.5 transition-colors"
                  >
                    <PauseCircle className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{pauseDurationChoice === 'manual' ? 'Jeda Auto-Sync' : `Jeda ${pauseDurationChoice} Menit`}</span>
                  </button>
                </>
              )}
              {canOperate && !status.autoSync && (
                <button
                  type="button"
                  onClick={() => void handleResumeAndSyncNow()}
                  disabled={busy}
                  className="px-3.5 py-2 rounded-lg font-medium border border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800 inline-flex items-center gap-1.5 transition-colors"
                >
                  <PlayCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Aktifkan &amp; Sinkronkan Sekarang</span>
                </button>
              )}
              <button
                type="button"
                onClick={handlePullNow}
                disabled={busy || !canRunSyncAction}
                className="px-3.5 py-2 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-50 font-medium inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Tarik Sekarang</span>
              </button>
              <button
                type="button"
                onClick={() => setConfirmAction({ type: 'push' })}
                disabled={busy || !canRunSyncAction}
                className="px-3.5 py-2 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-50 font-medium inline-flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Kirim Sekarang</span>
              </button>
            </div>
          </div>

          {canManage && scriptTemplate && status.mode === 'apps_script' && (
            <div className="pt-4 border-t border-slate-200 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-slate-800 font-semibold">
                  <Code2 className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                  <span>Pembaruan Kode Google Apps Script (Code.gs Versi Terbaru)</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleInstallTriggers}
                    disabled={busy}
                    className="px-3 py-1.5 border border-emerald-300 bg-emerald-50 text-emerald-800 rounded-lg hover:bg-emerald-100 disabled:opacity-50 font-medium inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                    <span>Pasang / Verifikasi Trigger Auto-Sync</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyScript}
                    className="px-3 py-1.5 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 font-medium inline-flex items-center gap-1.5"
                  >
                    {copiedScript ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedScript ? 'Kode Disalin!' : 'Salin Code.gs Terbaru'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadScript}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 font-medium inline-flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Unduh .gs</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowScriptCode((v) => !v)}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 font-medium inline-flex items-center gap-1"
                  >
                    {showScriptCode ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    <span>{showScriptCode ? 'Tutup Kode' : 'Lihat Kode'}</span>
                  </button>
                </div>
              </div>
              <p className="text-slate-500">
                Setelah memperbarui kode di <strong>Ekstensi → Apps Script</strong> lalu{' '}
                <strong>Terapkan → Kelola deployment → Edit → Versi baru</strong>, klik{' '}
                <strong>Pasang / Verifikasi Trigger Auto-Sync</strong> di atas (atau melalui menu di Spreadsheet:{' '}
                <strong>SIPUS Perpustakaan → Pasang Trigger Auto-Sync Real-Time</strong>) agar edit langsung dari Sheet
                otomatis terkirim seketika ke website.
              </p>
              {showScriptCode && (
                <textarea
                  readOnly
                  value={scriptTemplate.scriptCode}
                  rows={10}
                  onFocus={(e) => e.target.select()}
                  className="w-full p-3 rounded-lg border border-slate-300 bg-slate-900 text-emerald-200 font-mono text-[11px]"
                />
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {/* Primary Setup: Loginless Google Apps Script Web App */}
          <div className="rounded-xl bg-white border-2 border-emerald-200 p-5 space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <FileSpreadsheet className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                  <h2 className="text-sm font-bold text-slate-900">
                    Hubungkan Google Spreadsheet Tanpa Login Gmail (Direkomendasikan)
                  </h2>
                </div>
                <p className="text-slate-600">
                  Cukup pasang skrip penghubung satu kali pada Google Spreadsheet sekolah. Setelah itu, seluruh petugas
                  dan komputer perpustakaan dapat membaca dan mengirim data 2 arah secara real-time{' '}
                  <strong>tanpa wajib login ke akun Gmail</strong>.
                </p>
              </div>
              {canManage && scriptTemplate && (
                <div className="flex flex-wrap items-center gap-2 shrink-0 self-start md:self-auto">
                  <button
                    type="button"
                    onClick={handleCopyScript}
                    className="px-4 py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 font-medium inline-flex items-center gap-2"
                  >
                    {copiedScript ? (
                      <Check className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Copy className="w-4 h-4" aria-hidden="true" />
                    )}
                    <span>{copiedScript ? 'Kode Skrip Disalin!' : '1. Salin Kode Apps Script'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadScript}
                    className="px-3 py-2 border border-slate-300 text-slate-700 rounded-lg hover:bg-slate-50 font-medium inline-flex items-center gap-1.5"
                  >
                    <Download className="w-4 h-4" aria-hidden="true" />
                    <span>Unduh .gs</span>
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-lg p-4 text-slate-700">
              <div className="space-y-2">
                <div className="font-semibold text-slate-900">Langkah Pemasangan (Hanya Sekali):</div>
                <ol className="list-decimal list-inside space-y-1 text-slate-600 leading-relaxed">
                  <li>
                    Buka Google Spreadsheet yang ingin dijadikan database SIPUS, lalu klik menu{' '}
                    <strong>Ekstensi → Apps Script</strong>.
                  </li>
                  <li>
                    Klik tombol <strong>Salin Kode Apps Script</strong> di atas, hapus isi bawaan editor, lalu tempel
                    kode tersebut dan simpan (<span className="font-mono">Ctrl+S</span>).
                  </li>
                  <li>
                    Klik <strong>Terapkan (Deploy) → Deployment baru</strong> → pilih jenis <strong>Aplikasi Web</strong>.
                  </li>
                  <li>
                    Atur <strong>Jalankan sebagai: Saya (Me)</strong> dan{' '}
                    <strong>Yang memiliki akses: Siapa saja (Anyone)</strong>, lalu klik <strong>Terapkan</strong> dan
                    salin <strong>URL Aplikasi Web</strong> (<span className="font-mono">.../exec</span>).
                  </li>
                  <li>
                    (Disarankan) Muat ulang tab Google Spreadsheet lalu klik menu{' '}
                    <strong>SIPUS Perpustakaan → Pasang Trigger Auto-Sync Real-Time</strong> agar setiap edit di Sheet
                    otomatis memperbarui website secara instan.
                  </li>
                </ol>
                {canManage && scriptTemplate && (
                  <button
                    type="button"
                    onClick={() => setShowScriptCode((v) => !v)}
                    className="text-emerald-700 hover:underline font-medium inline-flex items-center gap-1 pt-1"
                  >
                    {showScriptCode ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    <span>{showScriptCode ? 'Sembunyikan Kode Skrip' : 'Lihat Kode Apps Script di Sini'}</span>
                  </button>
                )}
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block font-medium text-slate-800 mb-1">
                    2. Tempel URL Web App Apps Script (<span className="font-mono">/exec</span>)
                  </label>
                  <input
                    value={appsScriptUrlInput}
                    onChange={(e) => setAppsScriptUrlInput(e.target.value)}
                    disabled={!canManage}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono bg-white"
                    placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-800 mb-1">Arah Sinkronisasi Awal</label>
                  <select
                    value={appsScriptMode}
                    onChange={(e) => setAppsScriptMode(e.target.value as 'push' | 'pull')}
                    disabled={!canManage}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="push">Kirim seluruh data SIPUS saat ini ke Spreadsheet (Push)</option>
                    <option value="pull">Ambil isi data dari Spreadsheet ke website SIPUS (Pull)</option>
                  </select>
                </div>
                <button
                  type="button"
                  disabled={!canManage || busy || !appsScriptUrlInput.trim()}
                  onClick={() => setConfirmAction({ type: 'connectAppsScript' })}
                  className="w-full sm:w-auto px-4 py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-50 font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Hubungkan & Aktifkan Auto-Sync (Tanpa Login Gmail)</span>
                </button>
                {!canManage && (
                  <p className="text-amber-700">
                    Hanya Super Admin atau Kepala Perpustakaan yang dapat mengatur tautan Spreadsheet.
                  </p>
                )}
              </div>
            </div>

            {showScriptCode && scriptTemplate && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-slate-600">
                  <span>Salin seluruh kode di bawah ini ke file <span className="font-mono">Code.gs</span> di Google Apps Script:</span>
                  <span className="font-mono text-[11px] text-slate-500">Token Keamanan Otomatis Sudah Terpasang</span>
                </div>
                <textarea
                  readOnly
                  value={scriptTemplate.scriptCode}
                  rows={10}
                  onFocus={(e) => e.target.select()}
                  className="w-full p-3 rounded-lg border border-slate-300 bg-slate-900 text-emerald-200 font-mono text-[11px]"
                />
              </div>
            )}
          </div>

          {/* Optional Alternative: OAuth Sign In */}
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowOAuthSection((v) => !v)}
              className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-slate-50 transition-colors"
            >
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-slate-500" aria-hidden="true" />
                <div>
                  <div className="font-semibold text-slate-800">
                    Opsi Alternatif: Hubungkan via Login Akun Google (OAuth)
                  </div>
                  <div className="text-slate-500 text-[11px]">
                    Tidak wajib jika Anda sudah menggunakan Mode Tanpa Login (Apps Script) di atas.
                  </div>
                </div>
              </div>
              {showOAuthSection ? (
                <ChevronUp className="w-4 h-4 text-slate-500" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-500" />
              )}
            </button>

            {showOAuthSection && (
              <div className="p-5 border-t border-slate-200 space-y-5">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-slate-50 rounded-lg p-4 border border-slate-200">
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-900">Sesi Google OAuth Browser</div>
                    <div className="flex items-center gap-2 font-medium">
                      {googleAuth.hasToken ? (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Sesi Google Aktif {googleAuth.email ? `(${googleAuth.email})` : ''}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-slate-600">
                          <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          Sesi Google browser belum masuk
                        </span>
                      )}
                    </div>
                  </div>
                  <div>
                    {!googleAuth.hasToken ? (
                      <GoogleSignInButton onClick={handleGoogleSignIn} disabled={busy} />
                    ) : (
                      <button
                        type="button"
                        onClick={handleGoogleSignOut}
                        disabled={busy}
                        className="px-3.5 py-2 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 font-medium"
                      >
                        Putus Sesi Google
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Plus className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                      <h3 className="font-bold text-slate-900">Buat File Spreadsheet Baru</h3>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Judul Google Spreadsheet</label>
                      <input
                        value={newTitle}
                        onChange={(e) => setNewTitle(e.target.value)}
                        disabled={!canManage}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!canManage || !googleAuth.hasToken || busy || !newTitle.trim()}
                      onClick={() => setConfirmAction({ type: 'create' })}
                      className="px-4 py-2 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-50 font-medium inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                      <span>Buat & Sinkronkan Spreadsheet Baru</span>
                    </button>
                  </div>

                  <div className="rounded-lg border border-slate-200 p-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <Link2 className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                      <h3 className="font-bold text-slate-900">Hubungkan Spreadsheet via ID/URL</h3>
                    </div>
                    <input
                      value={existingInput}
                      onChange={(e) => setExistingInput(e.target.value)}
                      disabled={!canManage}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                      placeholder="https://docs.google.com/spreadsheets/d/..."
                    />
                    <select
                      value={connectMode}
                      onChange={(e) => setConnectMode(e.target.value as 'push' | 'pull')}
                      disabled={!canManage}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="push">Kirim data SIPUS saat ini ke Spreadsheet (Push)</option>
                      <option value="pull">Ambil perubahan isi dari Spreadsheet ke SIPUS (Pull)</option>
                    </select>
                    <button
                      type="button"
                      disabled={!canManage || !googleAuth.hasToken || busy || !existingInput.trim()}
                      onClick={() => setConfirmAction({ type: 'connect' })}
                      className="px-4 py-2 border border-emerald-700 text-emerald-800 bg-emerald-50 rounded-lg hover:bg-emerald-100 disabled:opacity-50 font-medium inline-flex items-center gap-1.5"
                    >
                      <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Hubungkan via Akun Google</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Reference Table: 18 Synced Tabs */}
      <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900">Struktur 18 Tab Sinkronisasi Dua Arah</h3>
          <p className="text-slate-500 mt-0.5">
            Jangan mengubah nama baris header (baris ke-1) dan kolom <span className="font-mono">id</span> agar
            pembaruan 2 arah tetap akurat. Baris baru tanpa <span className="font-mono">id</span> akan otomatis
            ditambahkan ke SIPUS dan diberi <span className="font-mono">id</span> baru.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-2.5 font-medium">Nama Tab Spreadsheet</th>
                <th className="px-4 py-2.5 font-medium">Modul & Data yang Disinkronkan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {SHEET_TABS_GUIDE.map((item) => (
                <tr key={item.tab}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-emerald-800 whitespace-nowrap">
                    {item.tab}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{item.desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Confirmation Modals */}
      <ConfirmModal
        open={confirmAction?.type === 'connectAppsScript'}
        title="Hubungkan Spreadsheet Tanpa Login Gmail?"
        description={
          appsScriptMode === 'push'
            ? 'SIPUS akan memverifikasi URL Apps Script, menulis 18 tab data SIPUS terkini ke Spreadsheet tersebut, dan mengaktifkan sinkronisasi otomatis 2 arah tanpa login Gmail.'
            : 'SIPUS akan membaca isi Google Spreadsheet ke database aplikasi, menyelaraskan kolom ID, lalu mengaktifkan sinkronisasi otomatis 2 arah tanpa login Gmail.'
        }
        confirmLabel="Hubungkan & Aktifkan"
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmModal
        open={confirmAction?.type === 'create'}
        title="Buat Google Spreadsheet Baru?"
        description={`SIPUS akan membuat Spreadsheet baru berjudul "${newTitle}" di akun Google Anda, menuliskan 18 tab data perpustakaan terkini, dan mengaktifkan sinkronisasi otomatis real-time.`}
        confirmLabel="Buat & Sinkronkan"
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmModal
        open={confirmAction?.type === 'connect'}
        title="Hubungkan ke Google Spreadsheet?"
        description={
          connectMode === 'push'
            ? 'Tab SIPUS pada Spreadsheet tujuan akan diperbarui menggunakan data SIPUS saat ini, dan sinkronisasi otomatis real-time akan diaktifkan.'
            : 'SIPUS akan membaca isi tab dari Spreadsheet tujuan ke database SIPUS, lalu menyelaraskan ID baris dan mengaktifkan sinkronisasi otomatis real-time.'
        }
        confirmLabel="Hubungkan & Sinkronkan"
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmModal
        open={confirmAction?.type === 'push'}
        title="Timpa Isi Tab Spreadsheet dengan Data SIPUS?"
        description="Seluruh 18 tab SIPUS di Google Spreadsheet terhubung akan ditulis ulang sesuai data terbaru di aplikasi SIPUS. Tab lain di luar 18 tab SIPUS tidak disentuh."
        confirmLabel="Kirim Sekarang"
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmModal
        open={confirmAction?.type === 'enableAutoSync'}
        title="Aktifkan Sinkronisasi Otomatis Real-Time?"
        description="Setiap perubahan data melalui website SIPUS akan otomatis ditulis ke Google Spreadsheet terhubung, dan edit langsung di Spreadsheet akan ditarik otomatis ke halaman SIPUS terkait."
        confirmLabel="Aktifkan Auto-Sync"
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />

      <ConfirmModal
        open={confirmAction?.type === 'disconnect'}
        title="Putuskan Koneksi Google Spreadsheet?"
        description="Sinkronisasi otomatis akan dihentikan. File Google Spreadsheet Anda tidak dihapus, dan seluruh database lokal SIPUS tetap aman."
        confirmLabel="Putuskan Koneksi"
        destructive
        onConfirm={executeConfirmedAction}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
