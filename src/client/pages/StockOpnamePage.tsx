import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  Barcode,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileCheck2,
  FileDown,
  FileSpreadsheet,
  Filter,
  FolderOpen,
  Layers,
  PauseCircle,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser } from '../../shared/types.ts';
import { ROLE_PERMISSIONS } from '../../shared/types.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import type { SheetsStatusData } from '../components/SheetsSyncPanel.tsx';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { downloadStockOpnamePdf, type StockOpnamePrintMode } from '../utils/stockOpnamePdf.ts';

const STOCK_OPNAME_PAUSE_PRESETS = [5, 10, 15, 20, 30, 60] as const;

function formatPauseCountdown(totalSecs: number): string {
  const mins = Math.floor(Math.max(0, totalSecs) / 60);
  const secs = Math.max(0, totalSecs) % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface ScopeRackOption {
  value: string;
  id: number | null;
  code: string;
  name: string;
  label: string;
  copy_count: number;
}

interface ScopeDdcOption {
  value: string;
  label: string;
  copy_count: number;
  kind: 'DIVISION' | 'EXACT' | 'EMPTY';
}

interface PrintDefaults {
  schoolName: string;
  libraryName: string;
  schoolAddress: string;
  headmasterName: string;
  headLibraryName: string;
  academicYear: string;
}

interface OpnameRecapRow {
  no: number;
  label: string;
  count: number;
  percentage: string;
}

interface OpnameRecapSummary {
  rows: OpnameRecapRow[];
  total_verified: number;
  verified_percentage: string;
}

interface StockOpnameHeader {
  id: number;
  opname_code: string;
  opname_date: string;
  scope_type: 'ALL' | 'RAK' | 'DDC';
  scope_value: string;
  scope_label: string;
  ba_number: string;
  academic_year: string;
  headmaster_name: string;
  headmaster_niy: string;
  head_library_name: string;
  head_library_niy: string;
  executor_name: string;
  executor_niy: string;
  team_members: string;
  total_expected: number;
  total_found: number;
  total_minor_damage: number;
  total_borrowed: number;
  total_heavy_damage: number;
  total_missing: number;
  total_damaged: number;
  discrepancy_notes: string;
  recommendations: string;
  status: string;
  created_by: string;
  updated_at?: string;
  is_latest?: boolean;
  approved_by: string | null;
  approved_at: string | null;
  recap?: OpnameRecapSummary;
}

interface StockOpnameItem {
  id: number;
  opname_id: number;
  copy_id: number;
  accession_number_snapshot: string;
  barcode_snapshot: string;
  barcode: string;
  ddc_class_snapshot: string;
  ddc_class: string;
  title_snapshot: string;
  author_snapshot: string;
  author: string;
  publisher_year_snapshot: string;
  publisher_year: string;
  rack_code_snapshot: string;
  rack_code: string;
  finding: 'SESUAI' | 'RUSAK_RINGAN' | 'SEDANG_DIPINJAM' | 'RUSAK_BERAT' | 'TIDAK_DITEMUKAN' | 'RUSAK' | 'PERLU_KOREKSI';
  damage_category: string;
  physical_damage_detail: string;
  follow_up_plan: string;
  last_system_status: string;
  last_borrower_snapshot: string;
  notes: string;
  checked_by: string | null;
}

type OpnameDocTab = 'worksheet' | 'rekap' | 'rusak' | 'hilang' | 'ba';
type PrintMode = 'NONE' | 'BA' | 'REKAP' | 'RUSAK' | 'HILANG' | 'PACKAGE';

const ID_DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const ID_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

function numberToIndonesianWords(n: number): string {
  const units = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];
  if (n === 0) return 'Nol';
  if (n < 12) return units[n];
  if (n < 20) return `${units[n - 10]} Belas`;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const rem = n % 10;
    return rem ? `${units[tens]} Puluh ${units[rem]}` : `${units[tens]} Puluh`;
  }
  if (n < 200) return `Seratus ${numberToIndonesianWords(n - 100)}`.trim();
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    return rem ? `${units[hundreds]} Ratus ${numberToIndonesianWords(rem)}` : `${units[hundreds]} Ratus`;
  }
  if (n < 2000) return `Seribu ${numberToIndonesianWords(n - 1000)}`.trim();
  if (n < 1000000) {
    const thousands = Math.floor(n / 1000);
    const rem = n % 1000;
    return rem
      ? `${numberToIndonesianWords(thousands)} Ribu ${numberToIndonesianWords(rem)}`
      : `${numberToIndonesianWords(thousands)} Ribu`;
  }
  return String(n);
}

function formatIndonesianDateInfo(isoDate: string) {
  const parts = String(isoDate || '').split('-').map((v) => Number(v));
  const dt =
    parts.length === 3 && parts[0] > 1900 && parts[1] >= 1 && parts[1] <= 12 && parts[2] >= 1 && parts[2] <= 31
      ? new Date(parts[0], parts[1] - 1, parts[2])
      : new Date();

  const dayName = ID_DAYS[dt.getDay()] || 'Senin';
  const dayNum = dt.getDate();
  const monthName = ID_MONTHS[dt.getMonth()] || 'Januari';
  const yearNum = dt.getFullYear();

  return {
    dayName,
    dayNum,
    dayWords: numberToIndonesianWords(dayNum),
    monthName,
    yearNum,
    yearWords: numberToIndonesianWords(yearNum),
    formattedLongDate: `${dayNum} ${monthName} ${yearNum}`,
  };
}

function SignatureDualBlock({
  headmasterName,
  headmasterNiy,
  headLibraryName,
  headLibraryNiy,
  formattedDate,
}: {
  headmasterName: string;
  headmasterNiy: string;
  headLibraryName: string;
  headLibraryNiy: string;
  formattedDate: string;
}) {
  return (
    <div className="mt-10 grid grid-cols-2 gap-8 text-[12px] text-black print-avoid-break">
      <div className="text-center">
        <div>Mengetahui,</div>
        <div>Kepala SMP IT ALBASHIROH TUREN</div>
        <div className="h-16" />
        <div className="font-bold underline">{headmasterName || 'Lismaini, S.Pd., M.Pd.'}</div>
        <div>NIY. {headmasterNiy || '-'}</div>
      </div>
      <div className="text-center">
        <div>Turen, {formattedDate}</div>
        <div>Kepala Perpustakaan,</div>
        <div className="h-16" />
        <div className="font-bold underline">{headLibraryName || 'Ainul Yaqin, S.S.'}</div>
        <div>NIY. {headLibraryNiy || '-'}</div>
      </div>
    </div>
  );
}

export function StockOpnamePage({ user, embedded = false }: { user: AuthUser; embedded?: boolean }) {
  const { showToast } = useToast();
  const canOperate = ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role);
  const canValidate = ROLE_PERMISSIONS.canValidateReports(user.role);

  const [defaults, setDefaults] = useState<PrintDefaults>({
    schoolName: 'SMP IT Al Bashiroh Turen',
    libraryName: 'Perpustakaan SMP IT Al Bashiroh Turen',
    schoolAddress: 'Jl. Tendean Ds. Tanggung Kec. Turen Kab. Malang',
    headmasterName: 'Lismaini, S.Pd., M.Pd.',
    headLibraryName: 'Ainul Yaqin, S.S.',
    academicYear: '2026/2027',
  });
  const [totalCatalogCopies, setTotalCatalogCopies] = useState(0);
  const [rackOptions, setRackOptions] = useState<ScopeRackOption[]>([]);
  const [ddcOptions, setDdcOptions] = useState<ScopeDdcOption[]>([]);

  const [opnames, setOpnames] = useState<StockOpnameHeader[]>([]);
  const [activeOpname, setActiveOpname] = useState<StockOpnameHeader | null>(null);
  const [recap, setRecap] = useState<OpnameRecapSummary | null>(null);
  const [items, setItems] = useState<StockOpnameItem[]>([]);
  const [damagedItems, setDamagedItems] = useState<StockOpnameItem[]>([]);
  const [missingItems, setMissingItems] = useState<StockOpnameItem[]>([]);

  // New session form
  const [createOpen, setCreateOpen] = useState(false);
  const [scopeType, setScopeType] = useState<'ALL' | 'RAK' | 'DDC'>('ALL');
  const [scopeValue, setScopeValue] = useState('');
  const [newDate, setNewDate] = useState(new Date().toISOString().slice(0, 10));
  const [newBaNumber, setNewBaNumber] = useState('');
  const [newAcademicYear, setNewAcademicYear] = useState('2026/2027');
  const [newTeam, setNewTeam] = useState(user.full_name);
  const [newExecutorNiy, setNewExecutorNiy] = useState('-');
  const [newHeadLib, setNewHeadLib] = useState('Ainul Yaqin, S.S.');
  const [newHeadLibNiy, setNewHeadLibNiy] = useState('-');
  const [newHeadmaster, setNewHeadmaster] = useState('Lismaini, S.Pd., M.Pd.');
  const [newHeadmasterNiy, setNewHeadmasterNiy] = useState('-');
  const [startingSession, setStartingSession] = useState(false);

  // Active workspace controls
  const [docTab, setDocTab] = useState<OpnameDocTab>('worksheet');
  const [scanCode, setScanCode] = useState('');
  const [scanFinding, setScanFinding] = useState<string>('SESUAI');
  const [itemSearch, setItemSearch] = useState('');
  const [findingFilter, setFindingFilter] = useState('');
  const [editingItem, setEditingItem] = useState<StockOpnameItem | null>(null);
  const [itemModalForm, setItemModalForm] = useState({
    finding: 'SESUAI',
    damage_category: '',
    physical_damage_detail: '',
    follow_up_plan: '',
    last_borrower_snapshot: '',
    notes: '',
  });

  // Finalize & BA metadata form
  const [baForm, setBaForm] = useState({
    opname_date: '',
    ba_number: '',
    academic_year: '2026/2027',
    headmaster_name: '',
    headmaster_niy: '-',
    head_library_name: '',
    head_library_niy: '-',
    executor_name: '',
    executor_niy: '-',
    discrepancy_notes: '',
    recommendations: '',
  });
  const [savingBa, setSavingBa] = useState(false);
  const [syncToCatalog, setSyncToCatalog] = useState(true);
  const [finalizeConfirmOpen, setFinalizeConfirmOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<StockOpnameHeader | null>(null);
  const [deletingOpname, setDeletingOpname] = useState(false);
  const [printMode, setPrintMode] = useState<PrintMode>('NONE');

  const opnameListSeqRef = useRef(0);
  const opnameDetailSeqRef = useRef(0);

  // Auto-Sync timed pause state during Stock Opname
  const [sheetsStatus, setSheetsStatus] = useState<SheetsStatusData | null>(null);
  const [pauseDurationMinutes, setPauseDurationMinutes] = useState<number>(15);
  const [createPauseMinutes, setCreatePauseMinutes] = useState<number>(15);
  const [remainingPauseSeconds, setRemainingPauseSeconds] = useState<number>(0);
  const [syncActionBusy, setSyncActionBusy] = useState(false);
  const [settingLatestBusy, setSettingLatestBusy] = useState(false);

  const loadScopeOptions = useCallback(async () => {
    try {
      const res = await apiRequest<{
        totalCopies: number;
        racks: ScopeRackOption[];
        ddcOptions: ScopeDdcOption[];
        defaults: PrintDefaults;
      }>('/stock-opnames/scope-options');
      setTotalCatalogCopies(res.totalCopies || 0);
      setRackOptions(res.racks || []);
      setDdcOptions(res.ddcOptions || []);
      if (res.defaults) {
        setDefaults(res.defaults);
        setNewAcademicYear((prev) => prev || res.defaults.academicYear);
        setNewHeadLib(res.defaults.headLibraryName || 'Ainul Yaqin, S.S.');
        setNewHeadmaster(res.defaults.headmasterName || 'Lismaini, S.Pd., M.Pd.');
      }
    } catch {
      // ignore initial error
    }
  }, []);

  const openOpnameDetail = useCallback(async (id: number) => {
    const seq = ++opnameDetailSeqRef.current;
    try {
      const res = await apiRequest<{
        stock_opname: StockOpnameHeader;
        recap: OpnameRecapSummary;
        items: StockOpnameItem[];
        damaged_items: StockOpnameItem[];
        missing_items: StockOpnameItem[];
        defaults: PrintDefaults;
      }>(`/stock-opnames/${id}`);
      if (seq !== opnameDetailSeqRef.current) return;
      const h = res.stock_opname;
      setActiveOpname(h);
      setRecap(res.recap);
      setItems(res.items || []);
      setDamagedItems(res.damaged_items || []);
      setMissingItems(res.missing_items || []);
      if (res.defaults) setDefaults(res.defaults);
      setBaForm({
        opname_date: h.opname_date || new Date().toISOString().slice(0, 10),
        ba_number: h.ba_number || '',
        academic_year: h.academic_year || res.defaults?.academicYear || '2026/2027',
        headmaster_name: h.headmaster_name || res.defaults?.headmasterName || 'Lismaini, S.Pd., M.Pd.',
        headmaster_niy: h.headmaster_niy || '-',
        head_library_name: h.head_library_name || res.defaults?.headLibraryName || 'Ainul Yaqin, S.S.',
        head_library_niy: h.head_library_niy || '-',
        executor_name: h.executor_name || h.team_members || user.full_name,
        executor_niy: h.executor_niy || '-',
        discrepancy_notes: h.discrepancy_notes || '',
        recommendations: h.recommendations || '',
      });
    } catch (err) {
      if (seq !== opnameDetailSeqRef.current) return;
      showToast(err instanceof Error ? err.message : 'Gagal memuat detail stock opname.', 'error');
    }
  }, [showToast, user.full_name]);

  const loadOpnames = useCallback(
    async (selectId?: number) => {
      const seq = ++opnameListSeqRef.current;
      try {
        const res = await apiRequest<{ stock_opnames: StockOpnameHeader[] }>('/stock-opnames');
        if (seq !== opnameListSeqRef.current) return;
        const list = res.stock_opnames || [];
        setOpnames(list);
        const preferredId = selectId ?? activeOpname?.id;
        const targetId =
          preferredId && list.some((s) => s.id === preferredId)
            ? preferredId
            : list.length > 0
            ? list[0].id
            : undefined;
        if (targetId !== undefined) {
          await openOpnameDetail(targetId);
        } else {
          opnameDetailSeqRef.current++;
          setActiveOpname(null);
          setRecap(null);
          setItems([]);
          setDamagedItems([]);
          setMissingItems([]);
        }
      } catch (err) {
        if (seq !== opnameListSeqRef.current) return;
        showToast(err instanceof Error ? err.message : 'Gagal memuat daftar stock opname.', 'error');
      }
    },
    [activeOpname?.id, openOpnameDetail, showToast]
  );

  const loadSheetsStatus = useCallback(async () => {
    try {
      const res = await apiRequest<SheetsStatusData>('/sheets/status');
      setSheetsStatus(res);
    } catch {
      // ignore initial error
    }
  }, []);

  useEffect(() => {
    void loadScopeOptions();
    void loadOpnames();
    void loadSheetsStatus();
  }, []);

  useEffect(() => {
    const onUpdated = () => {
      void loadScopeOptions();
      void loadOpnames();
      void loadSheetsStatus();
    };
    const onSheetsStatusChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ sheetsStatus?: SheetsStatusData }>)?.detail;
      if (detail?.sheetsStatus) {
        setSheetsStatus(detail.sheetsStatus);
      } else {
        void loadSheetsStatus();
      }
    };
    window.addEventListener('sipus:data-updated', onUpdated);
    window.addEventListener('sipus:sheets-status-changed', onSheetsStatusChanged);
    return () => {
      window.removeEventListener('sipus:data-updated', onUpdated);
      window.removeEventListener('sipus:sheets-status-changed', onSheetsStatusChanged);
    };
  }, [loadScopeOptions, loadOpnames, loadSheetsStatus]);

  useEffect(() => {
    if (!sheetsStatus?.connected || sheetsStatus.autoSync || !sheetsStatus.autoSyncPausedUntil) {
      setRemainingPauseSeconds(0);
      return;
    }
    const serverRemaining = Number(sheetsStatus.autoSyncPauseRemainingSeconds || 0);
    const parsedTarget = Date.parse(sheetsStatus.autoSyncPausedUntil);
    const targetMs =
      Number.isFinite(serverRemaining) && serverRemaining > 0
        ? Date.now() + serverRemaining * 1000
        : parsedTarget;
    if (!Number.isFinite(targetMs)) {
      setRemainingPauseSeconds(0);
      return;
    }
    let expiredTriggered = false;
    const tick = () => {
      const rem = Math.max(0, Math.ceil((targetMs - Date.now()) / 1000));
      setRemainingPauseSeconds(rem);
      if (rem === 0 && !expiredTriggered) {
        expiredTriggered = true;
        void (async () => {
          try {
            const fresh = await apiRequest<SheetsStatusData>('/sheets/status');
            setSheetsStatus(fresh);
            if (!fresh.autoSync) {
              return;
            }
            window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed', { detail: { sheetsStatus: fresh } }));
            if (fresh.dirty) {
              await apiRequest('/sheets/sync-auto', { method: 'POST', json: { manual: false } });
              window.dispatchEvent(new CustomEvent('sipus:data-updated'));
            }
          } catch {
            // handled by App root sync loop / status error
          }
        })();
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [
    sheetsStatus?.connected,
    sheetsStatus?.autoSync,
    sheetsStatus?.autoSyncPausedUntil,
    sheetsStatus?.autoSyncPauseRemainingSeconds,
  ]);

  useEffect(() => {
    const resetPrint = () => setPrintMode('NONE');
    window.addEventListener('afterprint', resetPrint);
    return () => window.removeEventListener('afterprint', resetPrint);
  }, []);

  const handleActivateAutoSyncPause = async (minutes: number) => {
    if (!activeOpname || activeOpname.status === 'DISAHKAN') return;
    setPauseDurationMinutes(minutes);
    setSyncActionBusy(true);
    try {
      const res = await apiRequest<SheetsStatusData>('/sheets/auto-sync', {
        method: 'POST',
        json: { enabled: false, durationMinutes: minutes, reason: 'stock_opname' },
      });
      setSheetsStatus(res);
      window.dispatchEvent(
        new CustomEvent('sipus:sheets-status-changed', { detail: { manualResume: false, sheetsStatus: res } })
      );
      showToast(
        `Jeda Auto-Sync Stock Opname aktif selama ${minutes} menit. Auto-Sync dan sinkronisasi ke Spreadsheet akan aktif kembali secara otomatis setelah durasi selesai atau Berita Acara disahkan.`,
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengaktifkan jeda Auto-Sync.', 'error');
    } finally {
      setSyncActionBusy(false);
    }
  };

  const selectedScopePreviewCount = useMemo(() => {
    if (scopeType === 'ALL') return totalCatalogCopies;
    if (scopeType === 'RAK') {
      return rackOptions.find((r) => r.value === scopeValue)?.copy_count ?? 0;
    }
    return ddcOptions.find((d) => d.value === scopeValue)?.copy_count ?? 0;
  }, [scopeType, scopeValue, totalCatalogCopies, rackOptions, ddcOptions]);

  const handleStartSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((scopeType === 'RAK' || scopeType === 'DDC') && !scopeValue) {
      showToast(
        scopeType === 'RAK' ? 'Pilih lokasi Rak terlebih dahulu.' : 'Pilih klasifikasi DDC terlebih dahulu.',
        'error'
      );
      return;
    }
    setStartingSession(true);
    try {
      const pauseMinsToSend = createPauseMinutes > 0 ? createPauseMinutes : 0;
      const res = await apiRequest<{
        id: number;
        opnameCode: string;
        scopeLabel: string;
        sheetsStatus?: SheetsStatusData;
      }>('/stock-opnames', {
        method: 'POST',
        json: {
          opname_date: newDate,
          scope_type: scopeType,
          scope_value: scopeType === 'ALL' ? '' : scopeValue,
          ba_number: newBaNumber,
          academic_year: newAcademicYear,
          team_members: newTeam,
          executor_name: newTeam,
          executor_niy: newExecutorNiy,
          head_library_name: newHeadLib,
          head_library_niy: newHeadLibNiy,
          headmaster_name: newHeadmaster,
          headmaster_niy: newHeadmasterNiy,
          auto_sync_pause_minutes: pauseMinsToSend,
        },
      });
      if (res.sheetsStatus) {
        setSheetsStatus(res.sheetsStatus);
        window.dispatchEvent(
          new CustomEvent('sipus:sheets-status-changed', {
            detail: { manualResume: false, sheetsStatus: res.sheetsStatus },
          })
        );
      }
      const pauseActivated = Boolean(res.sheetsStatus?.connected && pauseMinsToSend > 0 && res.sheetsStatus.autoSyncPaused);
      showToast(
        pauseActivated
          ? `Sesi Stock Opname ${res.opnameCode} (${res.scopeLabel}) dimulai — Jeda Auto-Sync ${pauseMinsToSend} menit aktif.`
          : `Sesi Stock Opname ${res.opnameCode} (${res.scopeLabel}) berhasil dibuat.`
      );
      setCreateOpen(false);
      await loadOpnames(res.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memulai stock opname.', 'error');
    } finally {
      setStartingSession(false);
    }
  };

  const handleQuickFindingChange = async (itemId: number, finding: string) => {
    if (!activeOpname || activeOpname.status === 'DISAHKAN') return;
    try {
      await apiRequest(`/stock-opnames/${activeOpname.id}/items/${itemId}`, {
        method: 'PATCH',
        json: { finding },
      });
      await loadOpnames(activeOpname.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memperbarui status eksemplar.', 'error');
    }
  };

  const handleScanBarcode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOpname || !scanCode.trim()) return;
    try {
      const res = await apiRequest<{ ok: boolean; item: StockOpnameItem }>(`/stock-opnames/${activeOpname.id}/scan`, {
        method: 'POST',
        json: { code: scanCode.trim(), finding: scanFinding },
      });
      showToast(`${res.item.accession_number_snapshot} ditandai sebagai ${scanFinding.replace(/_/g, ' ')}.`);
      setScanCode('');
      await loadOpnames(activeOpname.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Barcode / No. Induk tidak ditemukan di sesi ini.', 'error');
    }
  };

  const openEditDetailModal = (it: StockOpnameItem) => {
    setEditingItem(it);
    setItemModalForm({
      finding: it.finding,
      damage_category:
        it.damage_category ||
        (it.finding === 'RUSAK_RINGAN' || it.finding === 'PERLU_KOREKSI'
          ? 'Rusak Ringan'
          : it.finding === 'RUSAK_BERAT' || it.finding === 'RUSAK'
          ? 'Rusak Berat'
          : ''),
      physical_damage_detail: it.physical_damage_detail || '',
      follow_up_plan: it.follow_up_plan || '',
      last_borrower_snapshot: it.last_borrower_snapshot || '',
      notes: it.notes || '',
    });
  };

  const handleSaveItemDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOpname || !editingItem) return;
    try {
      await apiRequest(`/stock-opnames/${activeOpname.id}/items/${editingItem.id}`, {
        method: 'PATCH',
        json: itemModalForm,
      });
      showToast(`Detail pemeriksaan ${editingItem.accession_number_snapshot} tersimpan.`);
      setEditingItem(null);
      await loadOpnames(activeOpname.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan detail item.', 'error');
    }
  };

  const handleSaveBaMetadata = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!activeOpname) return;
    setSavingBa(true);
    try {
      await apiRequest(`/stock-opnames/${activeOpname.id}`, {
        method: 'PATCH',
        json: baForm,
      });
      showToast('Data Berita Acara & penandatangan berhasil disimpan.');
      await loadOpnames(activeOpname.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan Berita Acara.', 'error');
    } finally {
      setSavingBa(false);
    }
  };

  const handleFinalize = async () => {
    if (!activeOpname) return;
    try {
      await apiRequest(`/stock-opnames/${activeOpname.id}`, { method: 'PATCH', json: baForm });
      const res = await apiRequest<{
        ok: boolean;
        sheetsSync?: { connected?: boolean; synced?: boolean; reason?: string; error?: string };
        sheetsStatus?: SheetsStatusData;
      }>(`/stock-opnames/${activeOpname.id}/finalize`, {
        method: 'POST',
        json: {
          discrepancy_notes: baForm.discrepancy_notes,
          recommendations: baForm.recommendations,
          sync_to_catalog: syncToCatalog,
        },
      });
      if (res.sheetsStatus) {
        setSheetsStatus(res.sheetsStatus);
      }
      window.dispatchEvent(
        new CustomEvent('sipus:sheets-status-changed', {
          detail: { manualResume: true, sheetsStatus: res.sheetsStatus },
        })
      );
      window.dispatchEvent(new CustomEvent('sipus:data-updated'));
      showToast(
        res.sheetsSync?.synced
          ? 'Berita Acara Stock Opname (F-09) disahkan & seluruh hasil otomatis tersimpan di Google Spreadsheet.'
          : res.sheetsSync?.connected
          ? 'Berita Acara Stock Opname (F-09) disahkan & sinkronisasi ke Spreadsheet sedang diantrekan otomatis.'
          : 'Berita Acara Stock Opname (F-09) disahkan.',
        res.sheetsSync?.connected && !res.sheetsSync?.synced ? 'info' : 'success'
      );
      setFinalizeConfirmOpen(false);
      await loadOpnames(activeOpname.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengesahkan Stock Opname.', 'error');
    }
  };

  const handleDeleteOpname = async () => {
    if (!deleteTarget || deletingOpname) return;
    const target = deleteTarget;
    setDeletingOpname(true);
    try {
      const res = await apiRequest<{ ok: boolean; sheetsStatus?: SheetsStatusData }>(
        `/stock-opnames/${target.id}`,
        { method: 'DELETE' }
      );
      if (res.sheetsStatus) {
        setSheetsStatus(res.sheetsStatus);
        window.dispatchEvent(
          new CustomEvent('sipus:sheets-status-changed', {
            detail: { manualResume: true, sheetsStatus: res.sheetsStatus },
          })
        );
      }
      const remaining = opnames.filter((s) => s.id !== target.id);
      const nextSelectId =
        activeOpname?.id === target.id ? remaining[0]?.id : activeOpname?.id ?? remaining[0]?.id;
      setOpnames(remaining);
      if (activeOpname?.id === target.id) {
        opnameDetailSeqRef.current++;
        setActiveOpname(null);
        setRecap(null);
        setItems([]);
        setDamagedItems([]);
        setMissingItems([]);
      }
      setDeleteTarget(null);
      showToast(`Sesi ${target.opname_code} dihapus.`);
      await loadOpnames(nextSelectId);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menghapus sesi stock opname.', 'error');
    } finally {
      setDeletingOpname(false);
    }
  };

  const handleSetLatest = async (id: number, refreshFromCatalog = false) => {
    setSettingLatestBusy(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        addedCount?: number;
        syncedLoanCount?: number;
        stock_opname?: StockOpnameHeader;
        sheetsSync?: { connected?: boolean; synced?: boolean };
        sheetsStatus?: SheetsStatusData;
      }>(`/stock-opnames/${id}/set-latest`, {
        method: 'POST',
        json: { refresh_from_catalog: refreshFromCatalog },
      });
      if (res.sheetsStatus) {
        setSheetsStatus(res.sheetsStatus);
        window.dispatchEvent(
          new CustomEvent('sipus:sheets-status-changed', {
            detail: { manualResume: false, sheetsStatus: res.sheetsStatus },
          })
        );
      }
      window.dispatchEvent(new CustomEvent('sipus:data-updated'));
      const code = res.stock_opname?.opname_code || activeOpname?.opname_code || '';
      if (refreshFromCatalog) {
        const extra =
          (res.addedCount || 0) > 0 || (res.syncedLoanCount || 0) > 0
            ? ` (+${res.addedCount || 0} eksemplar baru, ${res.syncedLoanCount || 0} status pinjam diperbarui)`
            : '';
        showToast(`Sesi ${code} diperbarui dari katalog & dijadikan sesi terupdate${extra}.`);
      } else {
        showToast(`Sesi ${code} dijadikan sesi Stock Opname terupdate dan disinkronkan.`);
      }
      await loadOpnames(id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menjadikan sesi terupdate.', 'error');
    } finally {
      setSettingLatestBusy(false);
    }
  };

  const buildPdfPayload = () => {
    if (!activeOpname || !recap) return null;
    return {
      opnameCode: activeOpname.opname_code,
      opnameDate: baForm.opname_date || activeOpname.opname_date,
      academicYear: displayYear,
      baNumber: displayBaNumber,
      scopeType: activeOpname.scope_type,
      scopeLabel: activeOpname.scope_label || 'Seluruh Koleksi',
      schoolAddress: displaySchoolAddr,
      headmasterName: displayHeadmaster,
      headmasterNiy: displayHeadmasterNiy,
      headLibraryName: displayHeadLib,
      headLibraryNiy: displayHeadLibNiy,
      executorName: displayExecutor,
      executorNiy: displayExecutorNiy,
      discrepancyNotes: baForm.discrepancy_notes,
      recommendations: baForm.recommendations,
      recap,
      damagedItems,
      missingItems,
    };
  };

  const handleDownloadPdf = (mode: StockOpnamePrintMode) => {
    const payload = buildPdfPayload();
    if (!payload) return;
    try {
      downloadStockOpnamePdf(mode, payload);
      showToast('Dokumen PDF siap cetak berhasil dibuat & diunduh.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membuat file PDF.', 'error');
    }
  };

  const triggerPrint = (mode: Exclude<PrintMode, 'NONE'>) => {
    flushSync(() => {
      setPrintMode(mode);
    });
    const t0 = performance.now();
    window.print();
    const elapsed = performance.now() - t0;
    if (elapsed < 80 && window.self !== window.top) {
      const payload = buildPdfPayload();
      if (payload) {
        try {
          downloadStockOpnamePdf(mode, payload);
          showToast('Dialog print browser diblokir di mode preview — PDF siap cetak langsung diunduh otomatis.', 'info');
        } catch {
          showToast('Dialog print browser diblokir di mode preview. Gunakan tombol "Cetak PDF" untuk mengunduh PDF siap print.', 'info');
        }
      } else {
        showToast('Dialog print browser diblokir di mode preview. Gunakan tombol "Cetak PDF" untuk mengunduh PDF siap print.', 'info');
      }
      setPrintMode('NONE');
    }
  };

  const filteredItems = useMemo(() => {
    const q = itemSearch.trim().toLowerCase();
    return items.filter((it) => {
      if (findingFilter) {
        if (findingFilter === 'RUSAK_GROUP') {
          if (!['RUSAK_RINGAN', 'RUSAK_BERAT', 'RUSAK', 'PERLU_KOREKSI'].includes(it.finding)) return false;
        } else if (it.finding !== findingFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        it.accession_number_snapshot.toLowerCase().includes(q) ||
        (it.barcode || '').toLowerCase().includes(q) ||
        it.title_snapshot.toLowerCase().includes(q) ||
        (it.ddc_class || '').toLowerCase().includes(q) ||
        (it.rack_code || '').toLowerCase().includes(q)
      );
    });
  }, [items, itemSearch, findingFilter]);

  const effectivePrintMode: Exclude<PrintMode, 'NONE'> =
    printMode !== 'NONE'
      ? printMode
      : docTab === 'rekap'
      ? 'REKAP'
      : docTab === 'rusak'
      ? 'RUSAK'
      : docTab === 'hilang'
      ? 'HILANG'
      : docTab === 'ba'
      ? 'BA'
      : 'PACKAGE';

  const isSingleLandscape = effectivePrintMode === 'RUSAK' || effectivePrintMode === 'HILANG';
  const dateInfo = formatIndonesianDateInfo(baForm.opname_date || activeOpname?.opname_date || new Date().toISOString().slice(0, 10));

  const minorCount = damagedItems.filter(
    (it) =>
      it.finding === 'RUSAK_RINGAN' ||
      it.finding === 'PERLU_KOREKSI' ||
      (it.finding === 'RUSAK' && it.damage_category.toLowerCase().includes('ringan'))
  ).length;
  const heavyCount = damagedItems.length - minorCount;

  const displayBaNumber =
    baForm.ba_number?.trim() ||
    (activeOpname ? `BA-SO/${activeOpname.opname_code}` : '001/PERPUS-BA/2026');

  const displayYear = baForm.academic_year || defaults.academicYear || '2026/2027';
  const displaySchoolAddr = defaults.schoolAddress || 'Jl. Tendean Ds. Tanggung Kec. Turen Kab. Malang';
  const displayHeadmaster = baForm.headmaster_name || defaults.headmasterName || 'Lismaini, S.Pd., M.Pd.';
  const displayHeadmasterNiy = baForm.headmaster_niy || '-';
  const displayHeadLib = baForm.head_library_name || defaults.headLibraryName || 'Ainul Yaqin, S.S.';
  const displayHeadLibNiy = baForm.head_library_niy || '-';
  const displayExecutor = baForm.executor_name || activeOpname?.team_members || user.full_name;
  const displayExecutorNiy = baForm.executor_niy || '-';

  const scopeNarrative =
    activeOpname?.scope_type === 'RAK'
      ? `koleksi buku pada ${activeOpname.scope_label}`
      : activeOpname?.scope_type === 'DDC'
      ? `koleksi buku pada ${activeOpname.scope_label}`
      : 'seluruh koleksi buku';

  const showBaPrint = effectivePrintMode === 'BA' || effectivePrintMode === 'PACKAGE';
  const showRekapPrint = effectivePrintMode === 'REKAP' || effectivePrintMode === 'PACKAGE';
  const showRusakPrint = effectivePrintMode === 'RUSAK' || effectivePrintMode === 'PACKAGE';
  const showHilangPrint = effectivePrintMode === 'HILANG' || effectivePrintMode === 'PACKAGE';

  return (
    <div className="space-y-6">
      <style media="print">{`
        @page {
          size: ${isSingleLandscape ? 'A4 landscape' : 'A4 portrait'};
          margin: ${isSingleLandscape ? '10mm 12mm' : '14mm 15mm'};
        }
        @page portraitDoc { size: A4 portrait; margin: 14mm 15mm; }
        @page landscapeDoc { size: A4 landscape; margin: 10mm 12mm; }
        .doc-portrait { page: portraitDoc; }
        .doc-landscape { page: landscapeDoc; }
      `}</style>

      {/* Header + Action bar (hidden when printing) */}
      <div className="no-print space-y-4">
        {!embedded && (
          <div className="rounded-xl bg-white border border-slate-200 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                <ClipboardCheck className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-slate-900">Stock Opname Koleksi (SOP-07 &amp; F-09)</h2>
                <p className="text-xs text-slate-600 mt-0.5">
                  Pilih cakupan pemeriksaan berdasarkan <strong>Rak</strong>, <strong>Klasifikasi DDC</strong>, atau{' '}
                  <strong>Keseluruhan Koleksi</strong>, lengkap dengan Rekapitulasi, Daftar Buku Rusak, Daftar Buku Hilang, dan Berita Acara siap cetak.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeOpname && (
                <>
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf('PACKAGE')}
                    className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 inline-flex items-center gap-1.5"
                  >
                    <FileDown className="w-4 h-4" />
                    <span>Cetak Paket Lengkap (PDF)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerPrint('PACKAGE')}
                    title="Print langsung melalui dialog printer browser"
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <Printer className="w-4 h-4" />
                    <span>Print Browser</span>
                  </button>
                </>
              )}
              {canOperate && (
                <button
                  type="button"
                  onClick={() => setCreateOpen((v) => !v)}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{createOpen ? 'Tutup Form Sesi Baru' : 'Mulai Stock Opname Baru'}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {embedded && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-600">
              Pilih Rak, Klasifikasi DDC, atau Keseluruhan Koleksi beserta Berita Acara siap cetak dan sinkronisasi 2 arah Google Spreadsheet.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeOpname && (
                <>
                  <button
                    type="button"
                    onClick={() => handleDownloadPdf('PACKAGE')}
                    className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 inline-flex items-center gap-1.5"
                  >
                    <FileDown className="w-4 h-4" />
                    <span>Cetak Paket Lengkap (PDF)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerPrint('PACKAGE')}
                    title="Print langsung melalui dialog printer browser"
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                  >
                    <Printer className="w-4 h-4" />
                    <span>Print Browser</span>
                  </button>
                </>
              )}
              {canOperate && (
                <button
                  type="button"
                  onClick={() => setCreateOpen((v) => !v)}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>{createOpen ? 'Tutup Form Sesi Baru' : 'Mulai Stock Opname Baru'}</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Auto-Sync Timed Pause Bar — strictly active during an in-progress Stock Opname session */}
        {canOperate && sheetsStatus?.connected && activeOpname && activeOpname.status !== 'DISAHKAN' && (
          <div
            className={`rounded-xl border p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
              !sheetsStatus.autoSync
                ? 'bg-amber-50/90 border-amber-300'
                : 'bg-white border-slate-200'
            }`}
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-900">
                {!sheetsStatus.autoSync ? (
                  <PauseCircle className="w-4 h-4 text-amber-700 shrink-0" />
                ) : (
                  <RefreshCw className="w-4 h-4 text-emerald-700 shrink-0" />
                )}
                <span>
                  {!sheetsStatus.autoSync
                    ? 'Jeda Auto-Sync Stock Opname Aktif'
                    : 'Auto-Sync Google Spreadsheet Aktif'}
                </span>
                {!sheetsStatus.autoSync && remainingPauseSeconds > 0 && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-amber-300 text-amber-900 font-mono text-[11px] tabular-nums">
                    <Clock className="w-3 h-3" />
                    <span>Sisa {formatPauseCountdown(remainingPauseSeconds)}</span>
                  </span>
                )}
                {sheetsStatus.dirty && (
                  <span className="text-[11px] font-medium text-amber-800">
                    (Perubahan stock opname tersimpan lokal &amp; akan otomatis dikirim ke Spreadsheet)
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-600">
                {!sheetsStatus.autoSync
                  ? 'Selama jeda berlangsung, pemeriksaan buku berjalan cepat di database lokal. Setelah durasi selesai atau Berita Acara (F-09) disahkan, Auto-Sync langsung aktif kembali secara otomatis tanpa menekan tombol apa pun.'
                  : 'Anda dapat mengaktifkan jeda Auto-Sync selama proses Stock Opname (5–60 menit). Auto-Sync akan otomatis aktif kembali dan menyinkronkan data begitu durasi berakhir atau Stock Opname selesai.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="inline-flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200">
                {STOCK_OPNAME_PAUSE_PRESETS.map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    disabled={syncActionBusy}
                    onClick={() => void handleActivateAutoSyncPause(mins)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
                      !sheetsStatus.autoSync && sheetsStatus.autoSyncPauseDurationMinutes === mins
                        ? 'bg-amber-600 text-white'
                        : pauseDurationMinutes === mins && sheetsStatus.autoSync
                        ? 'bg-white text-slate-900 border border-slate-300'
                        : 'text-slate-700 hover:bg-white'
                    }`}
                  >
                    Jeda {mins}m
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Create Scope Wizard */}
        {createOpen && canOperate && (
          <form onSubmit={handleStartSession} className="rounded-xl bg-white border border-emerald-200 p-5 shadow-sm space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-emerald-700" />
                <h3 className="text-sm font-bold text-slate-900">Buat Sesi Stock Opname Baru</h3>
              </div>
              <span className="text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-md tabular-nums">
                Cakupan: {selectedScopePreviewCount} Eksemplar
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => {
                  setScopeType('ALL');
                  setScopeValue('');
                }}
                className={`p-3.5 rounded-xl border text-left transition-colors ${
                  scopeType === 'ALL'
                    ? 'border-emerald-600 bg-emerald-50/70'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                }`}
              >
                <div className="text-xs font-bold text-slate-900">1. Secara Keseluruhan</div>
                <div className="text-[11px] text-slate-600 mt-1">
                  Seluruh koleksi aktif ({totalCatalogCopies} eksemplar).
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setScopeType('RAK');
                  setScopeValue(rackOptions[0]?.value || '');
                }}
                className={`p-3.5 rounded-xl border text-left transition-colors ${
                  scopeType === 'RAK'
                    ? 'border-emerald-600 bg-emerald-50/70'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                }`}
              >
                <div className="text-xs font-bold text-slate-900">2. Berdasarkan Rak</div>
                <div className="text-[11px] text-slate-600 mt-1">
                  Pilih satu rak penyimpanan tertentu atau buku tanpa rak.
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setScopeType('DDC');
                  setScopeValue(ddcOptions[0]?.value || '');
                }}
                className={`p-3.5 rounded-xl border text-left transition-colors ${
                  scopeType === 'DDC'
                    ? 'border-emerald-600 bg-emerald-50/70'
                    : 'border-slate-200 hover:border-slate-300 bg-white'
                }`}
              >
                <div className="text-xs font-bold text-slate-900">3. Berdasarkan Klasifikasi DDC</div>
                <div className="text-[11px] text-slate-600 mt-1">
                  Kelompok DDC 000–900, nomor spesifik, atau belum ber-DDC.
                </div>
              </button>
            </div>

            {scopeType === 'RAK' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Pilih Lokasi Rak *</label>
                <select
                  required
                  value={scopeValue}
                  onChange={(e) => setScopeValue(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Pilih Rak --</option>
                  {rackOptions.map((r) => (
                    <option key={r.value} value={r.value}>
                      {r.label} ({r.copy_count} eksemplar)
                    </option>
                  ))}
                </select>
              </div>
            )}

            {scopeType === 'DDC' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Pilih Klasifikasi DDC *</label>
                <select
                  required
                  value={scopeValue}
                  onChange={(e) => setScopeValue(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Pilih Klasifikasi DDC --</option>
                  {ddcOptions.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label} ({d.copy_count} eksemplar)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Tanggal Pelaksanaan</label>
                <input
                  type="date"
                  required
                  value={newDate}
                  onChange={(e) => setNewDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Tahun Pelajaran</label>
                <input
                  value={newAcademicYear}
                  onChange={(e) => setNewAcademicYear(e.target.value)}
                  placeholder="2026/2027"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Nomor Surat / BA Perpustakaan</label>
                <input
                  value={newBaNumber}
                  onChange={(e) => setNewBaNumber(e.target.value)}
                  placeholder="mis. 001/PERPUS-BA/2026"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Petugas Pelaksana Stock Opname</label>
                <input
                  required
                  value={newTeam}
                  onChange={(e) => setNewTeam(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">NIY / NUPTK Pelaksana</label>
                <input
                  value={newExecutorNiy}
                  onChange={(e) => setNewExecutorNiy(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Kepala Perpustakaan</label>
                <input
                  value={newHeadLib}
                  onChange={(e) => setNewHeadLib(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">NIY Kepala Perpustakaan</label>
                <input
                  value={newHeadLibNiy}
                  onChange={(e) => setNewHeadLibNiy(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Kepala Sekolah (Mengetahui)</label>
                <input
                  value={newHeadmaster}
                  onChange={(e) => setNewHeadmaster(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              {sheetsStatus?.connected && (
                <div className="sm:col-span-2 lg:col-span-4">
                  <label className="block font-medium text-slate-700 mb-1">
                    Jeda Auto-Sync Google Spreadsheet Saat Pemeriksaan Dimulai
                  </label>
                  <select
                    value={createPauseMinutes}
                    onChange={(e) => setCreatePauseMinutes(Number(e.target.value))}
                    className="w-full sm:w-96 px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value={0}>Tanpa Jeda (Auto-Sync tetap berjalan setiap perubahan)</option>
                    <option value={5}>Jeda 5 Menit (otomatis sinkronisasi setelah selesai)</option>
                    <option value={10}>Jeda 10 Menit (otomatis sinkronisasi setelah selesai)</option>
                    <option value={15}>Jeda 15 Menit — Disarankan</option>
                    <option value={20}>Jeda 20 Menit (otomatis sinkronisasi setelah selesai)</option>
                    <option value={30}>Jeda 30 Menit (otomatis sinkronisasi setelah selesai)</option>
                    <option value={60}>Jeda 60 Menit (otomatis sinkronisasi setelah selesai)</option>
                  </select>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={startingSession || selectedScopePreviewCount === 0}
                className="px-5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
              >
                {startingSession ? 'Membuat Sesi...' : `Mulai Pemeriksaan (${selectedScopePreviewCount} Eksemplar)`}
              </button>
            </div>
          </form>
        )}

        {/* Session Selector + Active Sub-Navigation */}
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
          {/* Left column: Session list */}
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden self-start">
            <div className="px-4 py-3 border-b border-slate-200 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-900">Riwayat Sesi Stock Opname</span>
                <span className="text-[11px] text-slate-500 tabular-nums">{opnames.length} sesi</span>
              </div>
              <p className="text-[11px] text-slate-500 leading-snug">
                Riwayat tersimpan permanen &amp; siap cetak Berita Acara kapan saja; hanya terhapus jika Anda menekan <strong>Hapus Sesi</strong>.
              </p>
            </div>
            <div className="divide-y divide-slate-100 max-h-[520px] overflow-y-auto">
              {opnames.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  Belum ada sesi stock opname. Klik <strong>Mulai Stock Opname Baru</strong> untuk memilih Rak, DDC, atau Seluruh Koleksi.
                </div>
              ) : (
                opnames.map((so, idx) => {
                  const isActive = activeOpname?.id === so.id;
                  const isLatestSession = Boolean(so.is_latest || idx === 0);
                  return (
                    <div
                      key={so.id}
                      className={`p-3.5 transition-colors ${isActive ? 'bg-emerald-50/70' : 'hover:bg-slate-50'}`}
                    >
                      <button
                        type="button"
                        onClick={() => void openOpnameDetail(so.id)}
                        className="w-full text-left"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-mono text-xs font-bold text-slate-900 truncate">{so.opname_code}</span>
                            {isLatestSession && (
                              <span className="shrink-0 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                                Terupdate
                              </span>
                            )}
                          </div>
                          <StatusText status={so.status} />
                        </div>
                        <div className="mt-1 text-[11px] font-medium text-emerald-800 truncate">
                          {so.scope_label || 'Seluruh Koleksi'}
                        </div>
                        <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
                          {so.opname_date} · Awal {so.total_expected} · Baik {so.total_found} · Pinjam {so.total_borrowed || 0} · Rusak {so.total_damaged} · Hilang {so.total_missing}
                        </div>
                      </button>
                      {canOperate && (
                        <div className="mt-2 flex items-center justify-between gap-2">
                          {!isLatestSession ? (
                            <button
                              type="button"
                              disabled={settingLatestBusy}
                              onClick={() => void handleSetLatest(so.id, false)}
                              className="text-[11px] text-emerald-700 hover:underline font-medium disabled:opacity-50"
                            >
                              Jadikan Terupdate
                            </button>
                          ) : (
                            <span className="text-[11px] text-emerald-700 font-medium">Data aktif terbaru</span>
                          )}
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(so)}
                            className="text-[11px] text-red-600 hover:underline inline-flex items-center gap-1"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Hapus Sesi</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right 3 columns: Active Stock Opname workspace */}
          <div className="lg:col-span-3 space-y-4">
            {!activeOpname ? (
              <div className="rounded-xl bg-white border border-slate-200 p-10 text-center text-xs text-slate-500">
                <FolderOpen className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                Pilih sesi stock opname di sebelah kiri atau buat sesi baru untuk mulai melakukan stock opname dan mencetak Berita Acara.
              </div>
            ) : (
              <>
                {/* Sub-tabs */}
                <div className="rounded-xl bg-white border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {(
                      [
                        ['worksheet', `Lembar Pemeriksaan (${items.length})`],
                        ['rekap', 'Rekapitulasi'],
                        ['rusak', `Buku Rusak (${damagedItems.length})`],
                        ['hilang', `Buku Hilang (${missingItems.length})`],
                        ['ba', 'Berita Acara (F-09)'],
                      ] as Array<[OpnameDocTab, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setDocTab(key)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                          docTab === key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {(activeOpname.is_latest || (opnames.length > 0 && opnames[0].id === activeOpname.id)) && (
                      <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                        Sesi Terupdate
                      </span>
                    )}
                    <span className="text-slate-500 font-medium">{activeOpname.scope_label}</span>
                    <StatusText status={activeOpname.status} />
                    {canOperate &&
                      !(activeOpname.is_latest || (opnames.length > 0 && opnames[0].id === activeOpname.id)) && (
                        <button
                          type="button"
                          disabled={settingLatestBusy}
                          onClick={() => void handleSetLatest(activeOpname.id, false)}
                          className="px-2.5 py-1 text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-300 rounded-md hover:bg-emerald-100 disabled:opacity-50"
                        >
                          {settingLatestBusy ? 'Memproses...' : 'Jadikan Terupdate'}
                        </button>
                      )}
                    {canOperate && activeOpname.status !== 'DISAHKAN' && (
                      <button
                        type="button"
                        disabled={settingLatestBusy}
                        onClick={() => void handleSetLatest(activeOpname.id, true)}
                        title="Sinkronkan koleksi baru di katalog & jadikan sesi ini sebagai data Stock Opname terupdate"
                        className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-300 rounded-md hover:bg-slate-100 inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${settingLatestBusy ? 'animate-spin' : ''}`} />
                        <span>Perbarui dari Katalog</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Summary Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  <div className="rounded-xl bg-white border border-slate-200 p-3">
                    <div className="text-[11px] text-slate-500">Total Awal</div>
                    <div className="text-lg font-bold text-slate-900 tabular-nums mt-0.5">{activeOpname.total_expected}</div>
                  </div>
                  <div className="rounded-xl bg-white border border-emerald-200 p-3">
                    <div className="text-[11px] text-emerald-700">Kondisi Baik</div>
                    <div className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5">{activeOpname.total_found}</div>
                  </div>
                  <div className="rounded-xl bg-white border border-amber-200 p-3">
                    <div className="text-[11px] text-amber-700">Rusak Ringan</div>
                    <div className="text-lg font-bold text-amber-700 tabular-nums mt-0.5">{activeOpname.total_minor_damage || 0}</div>
                  </div>
                  <div className="rounded-xl bg-white border border-blue-200 p-3">
                    <div className="text-[11px] text-blue-700">Sedang Dipinjam</div>
                    <div className="text-lg font-bold text-blue-700 tabular-nums mt-0.5">{activeOpname.total_borrowed || 0}</div>
                  </div>
                  <div className="rounded-xl bg-white border border-orange-200 p-3">
                    <div className="text-[11px] text-orange-700">Rusak Berat</div>
                    <div className="text-lg font-bold text-orange-700 tabular-nums mt-0.5">{activeOpname.total_heavy_damage || 0}</div>
                  </div>
                  <div className="rounded-xl bg-white border border-red-200 p-3">
                    <div className="text-[11px] text-red-700">Hilang (Missing)</div>
                    <div className="text-lg font-bold text-red-700 tabular-nums mt-0.5">{activeOpname.total_missing}</div>
                  </div>
                </div>

                {/* TAB 1: WORKSHEET */}
                {docTab === 'worksheet' && (
                  <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
                    {canOperate && activeOpname.status !== 'DISAHKAN' && (
                      <form onSubmit={handleScanBarcode} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                        <div className="sm:col-span-5 relative">
                          <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                          <input
                            value={scanCode}
                            onChange={(e) => setScanCode(e.target.value)}
                            placeholder="Scan Barcode atau Ketik No. Induk lalu Enter..."
                            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg bg-white font-mono"
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <select
                            value={scanFinding}
                            onChange={(e) => setScanFinding(e.target.value)}
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                          >
                            <option value="SESUAI">Tandai: Tersedia di Rak (Kondisi Baik)</option>
                            <option value="RUSAK_RINGAN">Tandai: Rusak Ringan (Perlu Perbaikan)</option>
                            <option value="SEDANG_DIPINJAM">Tandai: Sedang Dipinjam</option>
                            <option value="RUSAK_BERAT">Tandai: Rusak Berat (Usul Penyiangan)</option>
                            <option value="TIDAK_DITEMUKAN">Tandai: Tidak Ditemukan / Hilang</option>
                          </select>
                        </div>
                        <div className="sm:col-span-3">
                          <button
                            type="submit"
                            className="w-full px-3 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
                          >
                            Verifikasi Eksemplar
                          </button>
                        </div>
                      </form>
                    )}

                    {/* Filter & Search bar */}
                    <div className="flex flex-col sm:flex-row gap-2.5">
                      <div className="relative flex-1">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                        <input
                          value={itemSearch}
                          onChange={(e) => setItemSearch(e.target.value)}
                          placeholder="Cari No. Induk, Barcode, Judul, Klasifikasi DDC, atau Rak..."
                          className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div className="relative sm:w-64">
                        <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                        <select
                          value={findingFilter}
                          onChange={(e) => setFindingFilter(e.target.value)}
                          className="w-full pl-8 pr-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                        >
                          <option value="">Semua Status Temuan ({items.length})</option>
                          <option value="SESUAI">Kondisi Baik ({activeOpname.total_found})</option>
                          <option value="RUSAK_GROUP">Semua Buku Rusak ({damagedItems.length})</option>
                          <option value="RUSAK_RINGAN">Rusak Ringan ({activeOpname.total_minor_damage || 0})</option>
                          <option value="RUSAK_BERAT">Rusak Berat ({activeOpname.total_heavy_damage || 0})</option>
                          <option value="SEDANG_DIPINJAM">Sedang Dipinjam ({activeOpname.total_borrowed || 0})</option>
                          <option value="TIDAK_DITEMUKAN">Hilang / Missing ({activeOpname.total_missing})</option>
                        </select>
                      </div>
                    </div>

                    <div className="max-h-[460px] overflow-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
                          <tr>
                            <th className="px-3 py-2.5 font-medium">No. Induk / Barcode</th>
                            <th className="px-3 py-2.5 font-medium">DDC</th>
                            <th className="px-3 py-2.5 font-medium">Judul &amp; Pengarang</th>
                            <th className="px-3 py-2.5 font-medium">Rak</th>
                            <th className="px-3 py-2.5 font-medium">Status Temuan Fisik</th>
                            <th className="px-3 py-2.5 font-medium text-right">Detail</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredItems.map((it) => (
                            <tr key={it.id} className="hover:bg-slate-50/80">
                              <td className="px-3 py-2 font-mono">
                                <div className="font-semibold text-slate-900">{it.accession_number_snapshot}</div>
                                {it.barcode && it.barcode !== it.accession_number_snapshot && (
                                  <div className="text-[11px] text-slate-500">{it.barcode}</div>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-600">{it.ddc_class || '-'}</td>
                              <td className="px-3 py-2">
                                <div className="font-medium text-slate-900">{it.title_snapshot}</div>
                                <div className="text-[11px] text-slate-500">{it.author || '-'}</div>
                                {it.physical_damage_detail && (
                                  <div className="text-[11px] text-amber-700 mt-0.5">Kerusakan: {it.physical_damage_detail}</div>
                                )}
                                {it.finding === 'TIDAK_DITEMUKAN' && it.last_borrower_snapshot && it.last_borrower_snapshot !== '-' && (
                                  <div className="text-[11px] text-red-700 mt-0.5">Peminjam terakhir: {it.last_borrower_snapshot}</div>
                                )}
                              </td>
                              <td className="px-3 py-2 font-mono text-slate-600">{it.rack_code || '-'}</td>
                              <td className="px-3 py-2">
                                <select
                                  disabled={!canOperate || activeOpname.status === 'DISAHKAN'}
                                  value={it.finding}
                                  onChange={(e) => void handleQuickFindingChange(it.id, e.target.value)}
                                  className="px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                                >
                                  <option value="SESUAI">Tersedia (Kondisi Baik)</option>
                                  <option value="RUSAK_RINGAN">Rusak Ringan (Perlu Perbaikan)</option>
                                  <option value="SEDANG_DIPINJAM">Sedang Dipinjam</option>
                                  <option value="RUSAK_BERAT">Rusak Berat (Usul Penyiangan)</option>
                                  <option value="TIDAK_DITEMUKAN">Tidak Ditemukan / Hilang</option>
                                </select>
                              </td>
                              <td className="px-3 py-2 text-right">
                                {canOperate && activeOpname.status !== 'DISAHKAN' && (
                                  <button
                                    type="button"
                                    onClick={() => openEditDetailModal(it)}
                                    className="text-emerald-700 hover:underline font-medium whitespace-nowrap"
                                  >
                                    Detail / Catatan
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))}
                          {filteredItems.length === 0 && (
                            <tr>
                              <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                                Tidak ada eksemplar yang cocok dengan filter pencarian.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Finalize Bar */}
                    {canValidate && activeOpname.status !== 'DISAHKAN' && (
                      <div className="rounded-xl bg-emerald-50/60 border border-emerald-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={syncToCatalog}
                            onChange={(e) => setSyncToCatalog(e.target.checked)}
                            className="w-4 h-4 accent-emerald-700"
                          />
                          <span>
                            Perbarui otomatis kondisi/status eksemplar di Katalog &amp; Google Sheets (Perbaikan, Rusak, Hilang) saat disahkan
                          </span>
                        </label>
                        <button
                          type="button"
                          onClick={() => setFinalizeConfirmOpen(true)}
                          className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5 whitespace-nowrap self-start sm:self-auto"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          <span>Sahkan Berita Acara (F-09)</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* TAB 2: REKAPITULASI */}
                {docTab === 'rekap' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl p-4">
                      <div className="flex items-center gap-2 text-xs text-slate-600">
                        <FileSpreadsheet className="w-4 h-4 text-[#1E3A8A]" />
                        <span>Angka terhitung otomatis dari Lembar Pemeriksaan, Lampiran I (Buku Rusak), dan Lampiran II (Buku Hilang) &amp; tersinkron ke sheet <strong>Rekap_Stock_Opname</strong>.</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDownloadPdf('REKAP')}
                          className="px-4 py-2 text-xs font-medium text-white bg-[#1E3A8A] rounded-lg hover:opacity-95 inline-flex items-center gap-1.5"
                        >
                          <FileDown className="w-4 h-4" />
                          <span>Cetak Rekapitulasi (PDF)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerPrint('REKAP')}
                          className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                        >
                          <Printer className="w-4 h-4" />
                          <span>Print</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 3: LAMPIRAN I RUSAK */}
                {docTab === 'rusak' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl p-4">
                      <div className="text-xs text-slate-600">
                        Menampilkan <strong>{damagedItems.length}</strong> eksemplar rusak (Ringan: {minorCount} | Berat: {heavyCount}) yang tersinkron ke sheet <strong>Daftar_Buku_Rusak</strong>.
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDownloadPdf('RUSAK')}
                          className="px-4 py-2 text-xs font-medium text-white bg-[#1E3A8A] rounded-lg hover:opacity-95 inline-flex items-center gap-1.5"
                        >
                          <FileDown className="w-4 h-4" />
                          <span>Cetak Lampiran I: Buku Rusak (PDF)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerPrint('RUSAK')}
                          className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                        >
                          <Printer className="w-4 h-4" />
                          <span>Print</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 4: LAMPIRAN II HILANG */}
                {docTab === 'hilang' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl p-4">
                      <div className="text-xs text-slate-600">
                        Menampilkan <strong>{missingItems.length}</strong> eksemplar hilang / missing yang tersinkron ke sheet <strong>Daftar_Buku_Hilang</strong>.
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleDownloadPdf('HILANG')}
                          className="px-4 py-2 text-xs font-medium text-white bg-[#991B1B] rounded-lg hover:opacity-95 inline-flex items-center gap-1.5"
                        >
                          <FileDown className="w-4 h-4" />
                          <span>Cetak Lampiran II: Buku Hilang (PDF)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerPrint('HILANG')}
                          className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                        >
                          <Printer className="w-4 h-4" />
                          <span>Print</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* TAB 5: BERITA ACARA EDITOR BAR */}
                {docTab === 'ba' && (
                  <form onSubmit={handleSaveBaMetadata} className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div className="flex items-center gap-2">
                        <FileCheck2 className="w-4 h-4 text-emerald-700" />
                        <h3 className="text-sm font-bold text-slate-900">Lengkapi Data Berita Acara Stock Opname</h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {canOperate && (
                          <button
                            type="submit"
                            disabled={savingBa}
                            className="px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5 disabled:opacity-60"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>{savingBa ? 'Menyimpan...' : 'Simpan Data BA'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDownloadPdf('BA')}
                          className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 border border-slate-300 rounded-lg hover:bg-slate-200 inline-flex items-center gap-1.5"
                        >
                          <FileDown className="w-3.5 h-3.5" />
                          <span>Cetak Berita Acara (PDF)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerPrint('BA')}
                          className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Print</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Nomor Surat / BA Perpustakaan</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.ba_number}
                          onChange={(e) => setBaForm({ ...baForm, ba_number: e.target.value })}
                          placeholder={`mis. ${activeOpname.opname_code}`}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Tanggal Berita Acara</label>
                        <input
                          type="date"
                          disabled={!canOperate}
                          value={baForm.opname_date}
                          onChange={(e) => setBaForm({ ...baForm, opname_date: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Tahun Pelajaran</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.academic_year}
                          onChange={(e) => setBaForm({ ...baForm, academic_year: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">1. Nama Kepala Perpustakaan</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.head_library_name}
                          onChange={(e) => setBaForm({ ...baForm, head_library_name: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">NIY / NUPTK Kepala Perpustakaan</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.head_library_niy}
                          onChange={(e) => setBaForm({ ...baForm, head_library_niy: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">2. Tenaga Perpustakaan / Pelaksana</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.executor_name}
                          onChange={(e) => setBaForm({ ...baForm, executor_name: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">NIY / NUPTK Pelaksana</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.executor_niy}
                          onChange={(e) => setBaForm({ ...baForm, executor_niy: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Kepala SMP IT Al Bashiroh Turen</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.headmaster_name}
                          onChange={(e) => setBaForm({ ...baForm, headmaster_name: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">NIY Kepala Sekolah</label>
                        <input
                          disabled={!canOperate}
                          value={baForm.headmaster_niy}
                          onChange={(e) => setBaForm({ ...baForm, headmaster_niy: e.target.value })}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Catatan Tambahan Selisih / Koreksi</label>
                        <textarea
                          rows={2}
                          disabled={!canOperate}
                          value={baForm.discrepancy_notes}
                          onChange={(e) => setBaForm({ ...baForm, discrepancy_notes: e.target.value })}
                          placeholder="Opsional..."
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Rekomendasi Tindak Lanjut</label>
                        <textarea
                          rows={2}
                          disabled={!canOperate}
                          value={baForm.recommendations}
                          onChange={(e) => setBaForm({ ...baForm, recommendations: e.target.value })}
                          placeholder="Opsional..."
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                  </form>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* =====================================================================
          PRINTABLE & PREVIEW SHEETS
          Visible in screen preview when corresponding docTab is active,
          and printed cleanly based on effectivePrintMode.
         ===================================================================== */}
      {activeOpname && recap && (
        <div className="space-y-8">
          {/* SHEET 1: BERITA ACARA STOCK OPNAME (Portrait) */}
          <section
            className={`doc-portrait print-sheet print-page-break bg-white border border-slate-300 rounded-xl p-8 sm:p-12 shadow-sm max-w-[820px] mx-auto font-serif text-black ${
              docTab === 'ba' ? 'block' : 'hidden'
            } ${showBaPrint ? 'print-doc-show' : 'print-doc-hide'}`}
          >
            {/* Letterhead */}
            <div className="text-center pb-3 border-b-[3px] border-black">
              <div className="text-[14px] font-semibold tracking-wide">YAYASAN BASHIROH ROBBANIYAH</div>
              <div className="text-[18px] font-bold tracking-wide">SMP IT ALBASHIROH TUREN</div>
              <div className="text-[11px] italic mt-0.5">Alamat: {displaySchoolAddr}</div>
            </div>
            <div className="border-t border-black mt-[2px] mb-5" />

            {/* Title */}
            <div className="text-center mb-5 leading-snug">
              <div className="text-[14px] font-bold underline uppercase">BERITA ACARA PELAKSANAAN STOCK OPNAME</div>
              <div className="text-[13px] font-bold uppercase">PERPUSTAKAAN SMP IT ALBASHIROH TUREN</div>
              <div className="text-[13px] font-bold uppercase">TAHUN PELAJARAN {displayYear}</div>
              <div className="text-[12px] mt-0.5">Nomor: {displayBaNumber}</div>
            </div>

            {/* Opening Paragraph */}
            <p className="text-[12px] leading-relaxed text-justify mb-4">
              Pada hari ini, <strong>{dateInfo.dayName}</strong>, tanggal <strong>{dateInfo.dayWords}</strong> bulan{' '}
              <strong>{dateInfo.monthName}</strong> tahun <strong>{dateInfo.yearWords}</strong>, bertempat di Ruang Perpustakaan{' '}
              <strong>SMP IT ALBASHIROH TUREN</strong>, kami yang bertanda tangan di bawah ini:
            </p>

            {/* Signatories */}
            <div className="text-[12px] space-y-2.5 pl-4 mb-4">
              <div className="grid grid-cols-[20px_125px_10px_1fr] leading-snug">
                <span>1.</span>
                <span className="font-bold">Nama</span>
                <span>:</span>
                <span>{displayHeadLib}</span>
                <span />
                <span className="font-bold">NIY / NUPTK</span>
                <span>:</span>
                <span>{displayHeadLibNiy}</span>
                <span />
                <span className="font-bold">Jabatan</span>
                <span>:</span>
                <span>Kepala Perpustakaan</span>
              </div>
              <div className="grid grid-cols-[20px_125px_10px_1fr] leading-snug">
                <span>2.</span>
                <span className="font-bold">Nama</span>
                <span>:</span>
                <span>{displayExecutor}</span>
                <span />
                <span className="font-bold">NIY / NUPTK</span>
                <span>:</span>
                <span>{displayExecutorNiy}</span>
                <span />
                <span className="font-bold">Jabatan</span>
                <span>:</span>
                <span>Tenaga Perpustakaan / Pelaksana Stock Opname</span>
              </div>
            </div>

            <p className="text-[12px] leading-relaxed text-justify mb-4">
              Telah melaksanakan kegiatan pencocokan data koleksi (<em>stock opname</em>) secara fisik terhadap{' '}
              <strong>{scopeNarrative}</strong> yang tercatat dalam sistem aplikasi perpustakaan{' '}
              <strong>SIPUS Perpustakaan SMP IT Al Bashiroh Turen</strong>. Adapun rekapitulasi hasil kegiatan{' '}
              <em>stock opname</em> tersebut adalah sebagai berikut:
            </p>

            {/* 6-Row Recap Table */}
            <table className="w-full border-collapse border border-black text-[11.5px] mb-4">
              <thead>
                <tr className="bg-slate-200 font-bold text-center">
                  <th className="border border-black px-2 py-2 w-10">No</th>
                  <th className="border border-black px-3 py-2 text-center">Keterangan Status Koleksi</th>
                  <th className="border border-black px-2 py-2 w-28">
                    Jumlah
                    <br />
                    (Eksemplar)
                  </th>
                  <th className="border border-black px-2 py-2 w-24">
                    Persentase
                    <br />
                    (%)
                  </th>
                </tr>
              </thead>
              <tbody>
                {recap.rows.map((row) => (
                  <tr key={row.no} className={row.no === 1 ? 'font-bold' : ''}>
                    <td className="border border-black px-2 py-1.5 text-center tabular-nums">{row.no}</td>
                    <td className="border border-black px-3 py-1.5">{row.label}</td>
                    <td className="border border-black px-2 py-1.5 text-center tabular-nums">{row.count}</td>
                    <td className="border border-black px-2 py-1.5 text-center tabular-nums">{row.percentage}</td>
                  </tr>
                ))}
                <tr className="font-bold bg-slate-100">
                  <td className="border border-black px-2 py-1.5 text-center" />
                  <td className="border border-black px-3 py-1.5">Total Koleksi Terverifikasi (Baris 2 + 3 + 4 + 5 + 6)</td>
                  <td className="border border-black px-2 py-1.5 text-center tabular-nums">{recap.total_verified}</td>
                  <td className="border border-black px-2 py-1.5 text-center tabular-nums">{recap.verified_percentage}</td>
                </tr>
              </tbody>
            </table>

            {/* Notes & Follow up */}
            <div className="text-[12px] space-y-1.5 mb-4">
              <div className="font-bold">Catatan &amp; Tindak Lanjut:</div>
              <ol className="list-decimal pl-5 space-y-1 leading-snug text-justify">
                <li>
                  Rincian daftar judul dan nomor eksemplar untuk buku yang berstatus rusak dan hilang terlampir pada dokumen hasil cetak sistem aplikasi perpustakaan.
                </li>
                <li>
                  Buku dengan kondisi rusak ringan akan segera dilakukan perbaikan fisik dan pencetakan ulang label/barcode.
                </li>
                <li>
                  Terhadap buku yang berstatus hilang (<em>missing</em>), akan dilakukan penelusuran lanjutan dan penagihan kepada peminjam terakhir sesuai catatan sirkulasi.
                </li>
                {baForm.discrepancy_notes && (
                  <li>
                    Catatan pemeriksaan: {baForm.discrepancy_notes}
                    {baForm.recommendations ? ` — Tindak lanjut: ${baForm.recommendations}` : ''}
                  </li>
                )}
              </ol>
            </div>

            <p className="text-[12px] leading-relaxed text-justify mb-6">
              Demikian Berita Acara ini dibuat dengan sebenar-benarnya untuk dapat dipergunakan sebagai bahan laporan pertanggungjawaban pengelolaan aset perpustakaan sekolah.
            </p>

            <SignatureDualBlock
              headmasterName={displayHeadmaster}
              headmasterNiy={displayHeadmasterNiy}
              headLibraryName={displayHeadLib}
              headLibraryNiy={displayHeadLibNiy}
              formattedDate={dateInfo.formattedLongDate}
            />
          </section>

          {/* SHEET 2: REKAPITULASI HASIL STOCK OPNAME (Portrait, #1E3A8A header) */}
          <section
            className={`doc-portrait print-sheet print-page-break bg-white border border-slate-300 rounded-xl p-8 sm:p-10 shadow-sm max-w-[820px] mx-auto text-black ${
              docTab === 'rekap' ? 'block' : 'hidden'
            } ${showRekapPrint ? 'print-doc-show' : 'print-doc-hide'}`}
          >
            <div className="text-center mb-5">
              <div className="text-[14px] font-bold uppercase tracking-wide">
                REKAPITULASI HASIL STOCK OPNAME PERPUSTAKAAN SMP IT ALBASHIROH
              </div>
              <div className="text-[11px] font-semibold mt-1">
                {displaySchoolAddr} | TAHUN PELAJARAN [ {displayYear} ]
              </div>
              <div className="text-[11px] text-slate-700 mt-1">
                Kode Sesi: <span className="font-mono font-semibold">{activeOpname.opname_code}</span> · Cakupan:{' '}
                <strong>{activeOpname.scope_label}</strong>
              </div>
            </div>

            <table className="w-full border-collapse border border-black text-[12px]">
              <thead>
                <tr className="bg-[#1E3A8A] text-white font-bold text-center">
                  <th className="border border-black px-2 py-2.5 w-12">No</th>
                  <th className="border border-black px-3 py-2.5 text-center">Keterangan Status Koleksi</th>
                  <th className="border border-black px-3 py-2.5 w-36">Jumlah (Eksemplar)</th>
                  <th className="border border-black px-3 py-2.5 w-28">Persentase (%)</th>
                </tr>
              </thead>
              <tbody>
                {recap.rows.map((row) => (
                  <tr key={row.no} className={row.no === 1 ? 'font-bold bg-slate-50' : ''}>
                    <td className="border border-black px-2 py-2 text-center tabular-nums">{row.no}</td>
                    <td className="border border-black px-3 py-2">{row.label}</td>
                    <td className="border border-black px-3 py-2 text-center tabular-nums">{row.count}</td>
                    <td className="border border-black px-3 py-2 text-center tabular-nums">{row.percentage}</td>
                  </tr>
                ))}
                <tr className="font-bold bg-slate-100">
                  <td className="border border-black px-2 py-2" />
                  <td className="border border-black px-3 py-2">Total Koleksi Terverifikasi</td>
                  <td className="border border-black px-3 py-2 text-center tabular-nums">{recap.total_verified}</td>
                  <td className="border border-black px-3 py-2 text-center tabular-nums">{recap.verified_percentage}</td>
                </tr>
              </tbody>
            </table>

            <div className="mt-5 text-[11px] text-slate-700 leading-relaxed">
              <div className="font-bold text-black mb-1">Keterangan Rekapitulasi Otomatis:</div>
              <ol className="list-decimal pl-5 space-y-0.5">
                <li>
                  Angka Koleksi Rusak Ringan dan Rusak Berat dihitung otomatis dari Lampiran I (Daftar Buku Rusak / sheet{' '}
                  <span className="font-mono">Daftar_Buku_Rusak</span>).
                </li>
                <li>
                  Angka Koleksi Tidak Ditemukan / Hilang (Missing) dihitung otomatis dari Lampiran II (Daftar Buku Hilang / sheet{' '}
                  <span className="font-mono">Daftar_Buku_Hilang</span>).
                </li>
                <li>
                  Angka Koleksi Sedang Dipinjam diambil otomatis dari status peminjaman aktif pada modul Sirkulasi SIPUS.
                </li>
              </ol>
            </div>

            <SignatureDualBlock
              headmasterName={displayHeadmaster}
              headmasterNiy={displayHeadmasterNiy}
              headLibraryName={displayHeadLib}
              headLibraryNiy={displayHeadLibNiy}
              formattedDate={dateInfo.formattedLongDate}
            />
          </section>

          {/* SHEET 3: LAMPIRAN I - DAFTAR KOLEKSI BUKU RUSAK (Landscape A4, #1E3A8A header) */}
          <section
            className={`doc-landscape print-sheet print-page-break bg-white border border-slate-300 rounded-xl p-6 sm:p-8 shadow-sm text-black ${
              docTab === 'rusak' ? 'block' : 'hidden'
            } ${showRusakPrint ? 'print-doc-show' : 'print-doc-hide'}`}
          >
            <div className="text-center mb-4">
              <div className="text-[13px] font-bold uppercase">
                LAMPIRAN I: DAFTAR KOLEKSI BUKU RUSAK (HASIL STOCK OPNAME)
              </div>
              <div className="text-[11px] font-bold uppercase mt-0.5">
                PERPUSTAKAAN SMP IT ALBASHIROH TUREN - TAHUN PELAJARAN [ {displayYear} ]
              </div>
              <div className="text-[10.5px] text-slate-700 mt-0.5">
                Sesi: <span className="font-mono">{activeOpname.opname_code}</span> · Cakupan: {activeOpname.scope_label}
              </div>
            </div>

            <table className="w-full border-collapse border border-black text-[10.5px]">
              <thead>
                <tr className="bg-[#1E3A8A] text-white font-bold text-center">
                  <th className="border border-black px-1.5 py-2 w-8">No</th>
                  <th className="border border-black px-2 py-2 w-32">No. Barcode / Eksemplar</th>
                  <th className="border border-black px-2 py-2 w-24">No. Klasifikasi (DDC)</th>
                  <th className="border border-black px-2 py-2">Judul Buku</th>
                  <th className="border border-black px-2 py-2 w-32">Pengarang</th>
                  <th className="border border-black px-2 py-2 w-32">Penerbit / Tahun</th>
                  <th className="border border-black px-2 py-2 w-24">Kategori Kerusakan</th>
                  <th className="border border-black px-2 py-2">Detail Kerusakan Fisik</th>
                  <th className="border border-black px-2 py-2">Rencana Tindak Lanjut</th>
                </tr>
              </thead>
              <tbody>
                {damagedItems.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="border border-black px-3 py-6 text-center text-slate-500">
                      Tidak ada koleksi buku rusak terdata pada sesi stock opname ini.
                    </td>
                  </tr>
                ) : (
                  damagedItems.map((it, idx) => (
                    <tr key={it.id}>
                      <td className="border border-black px-1.5 py-1.5 text-center tabular-nums">{idx + 1}</td>
                      <td className="border border-black px-2 py-1.5 font-mono">
                        {it.barcode && it.barcode !== it.accession_number_snapshot
                          ? `${it.accession_number_snapshot} / ${it.barcode}`
                          : it.accession_number_snapshot}
                      </td>
                      <td className="border border-black px-2 py-1.5 text-center font-mono">{it.ddc_class || '-'}</td>
                      <td className="border border-black px-2 py-1.5 font-medium">{it.title_snapshot}</td>
                      <td className="border border-black px-2 py-1.5">{it.author || '-'}</td>
                      <td className="border border-black px-2 py-1.5">{it.publisher_year || '-'}</td>
                      <td className="border border-black px-2 py-1.5 text-center font-semibold">
                        {it.damage_category || (it.finding === 'RUSAK_RINGAN' ? 'Rusak Ringan' : 'Rusak Berat')}
                      </td>
                      <td className="border border-black px-2 py-1.5">{it.physical_damage_detail || it.notes || '-'}</td>
                      <td className="border border-black px-2 py-1.5">{it.follow_up_plan || '-'}</td>
                    </tr>
                  ))
                )}
                <tr className="font-bold bg-[#EFF6FF]">
                  <td colSpan={6} className="border border-black px-3 py-2 text-right">
                    TOTAL BUKU RUSAK TERDATA
                  </td>
                  <td className="border border-black px-2 py-2 text-center tabular-nums">
                    {damagedItems.length} Eksemplar
                  </td>
                  <td colSpan={2} className="border border-black px-2 py-2 tabular-nums">
                    Ringan: {minorCount} | Berat: {heavyCount}
                  </td>
                </tr>
              </tbody>
            </table>

            <SignatureDualBlock
              headmasterName={displayHeadmaster}
              headmasterNiy={displayHeadmasterNiy}
              headLibraryName={displayHeadLib}
              headLibraryNiy={displayHeadLibNiy}
              formattedDate={dateInfo.formattedLongDate}
            />
          </section>

          {/* SHEET 4: LAMPIRAN II - DAFTAR KOLEKSI BUKU HILANG (Landscape A4, #991B1B header) */}
          <section
            className={`doc-landscape print-sheet print-page-break bg-white border border-slate-300 rounded-xl p-6 sm:p-8 shadow-sm text-black ${
              docTab === 'hilang' ? 'block' : 'hidden'
            } ${showHilangPrint ? 'print-doc-show' : 'print-doc-hide'}`}
          >
            <div className="text-center mb-4">
              <div className="text-[13px] font-bold uppercase">
                LAMPIRAN II: DAFTAR KOLEKSI BUKU HILANG / MISSING (HASIL STOCK OPNAME)
              </div>
              <div className="text-[11px] font-bold uppercase mt-0.5">
                PERPUSTAKAAN SMP IT ALBASHIROH TUREN - TAHUN PELAJARAN [ {displayYear} ]
              </div>
              <div className="text-[10.5px] text-slate-700 mt-0.5">
                Sesi: <span className="font-mono">{activeOpname.opname_code}</span> · Cakupan: {activeOpname.scope_label}
              </div>
            </div>

            <table className="w-full border-collapse border border-black text-[10.5px]">
              <thead>
                <tr className="bg-[#991B1B] text-white font-bold text-center">
                  <th className="border border-black px-1.5 py-2 w-8">No</th>
                  <th className="border border-black px-2 py-2 w-32">No. Barcode / Eksemplar</th>
                  <th className="border border-black px-2 py-2 w-24">No. Klasifikasi (DDC)</th>
                  <th className="border border-black px-2 py-2">Judul Buku</th>
                  <th className="border border-black px-2 py-2 w-32">Pengarang</th>
                  <th className="border border-black px-2 py-2 w-32">Penerbit / Tahun</th>
                  <th className="border border-black px-2 py-2 w-28">Status Terakhir di Sistem</th>
                  <th className="border border-black px-2 py-2 w-40">Peminjam Terakhir (Jika Ada)</th>
                  <th className="border border-black px-2 py-2">Keterangan / Tindak Lanjut</th>
                </tr>
              </thead>
              <tbody>
                {missingItems.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="border border-black px-3 py-6 text-center text-slate-500">
                      Tidak ada koleksi buku hilang (missing) terdata pada sesi stock opname ini.
                    </td>
                  </tr>
                ) : (
                  missingItems.map((it, idx) => (
                    <tr key={it.id}>
                      <td className="border border-black px-1.5 py-1.5 text-center tabular-nums">{idx + 1}</td>
                      <td className="border border-black px-2 py-1.5 font-mono">
                        {it.barcode && it.barcode !== it.accession_number_snapshot
                          ? `${it.accession_number_snapshot} / ${it.barcode}`
                          : it.accession_number_snapshot}
                      </td>
                      <td className="border border-black px-2 py-1.5 text-center font-mono">{it.ddc_class || '-'}</td>
                      <td className="border border-black px-2 py-1.5 font-medium">{it.title_snapshot}</td>
                      <td className="border border-black px-2 py-1.5">{it.author || '-'}</td>
                      <td className="border border-black px-2 py-1.5">{it.publisher_year || '-'}</td>
                      <td className="border border-black px-2 py-1.5 text-center font-mono">
                        {it.last_system_status || 'TERSEDIA'}
                      </td>
                      <td className="border border-black px-2 py-1.5">{it.last_borrower_snapshot || '-'}</td>
                      <td className="border border-black px-2 py-1.5">{it.follow_up_plan || it.notes || '-'}</td>
                    </tr>
                  ))
                )}
                <tr className="font-bold bg-[#FEF2F2]">
                  <td colSpan={6} className="border border-black px-3 py-2 text-right">
                    TOTAL BUKU HILANG (MISSING) TERDATA
                  </td>
                  <td colSpan={3} className="border border-black px-3 py-2 tabular-nums">
                    {missingItems.length} Eksemplar
                  </td>
                </tr>
              </tbody>
            </table>

            <SignatureDualBlock
              headmasterName={displayHeadmaster}
              headmasterNiy={displayHeadmasterNiy}
              headLibraryName={displayHeadLib}
              headLibraryNiy={displayHeadLibNiy}
              formattedDate={dateInfo.formattedLongDate}
            />
          </section>
        </div>
      )}

      {/* Modal Detail Kerusakan / Kehilangan Item */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 no-print" role="dialog" aria-modal="true">
          <form onSubmit={handleSaveItemDetail} className="w-full max-w-lg rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">Detail Pemeriksaan Eksemplar</h3>
              <p className="text-xs text-slate-600 mt-0.5">
                <span className="font-mono font-semibold">{editingItem.accession_number_snapshot}</span> — {editingItem.title_snapshot}
              </p>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Status Temuan</label>
                <select
                  value={itemModalForm.finding}
                  onChange={(e) => {
                    const nextFinding = e.target.value;
                    setItemModalForm({
                      ...itemModalForm,
                      finding: nextFinding,
                      damage_category:
                        nextFinding === 'RUSAK_RINGAN'
                          ? 'Rusak Ringan'
                          : nextFinding === 'RUSAK_BERAT'
                          ? 'Rusak Berat'
                          : '',
                    });
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="SESUAI">Tersedia di Rak (Kondisi Baik)</option>
                  <option value="RUSAK_RINGAN">Rusak Ringan (Perlu Perbaikan)</option>
                  <option value="SEDANG_DIPINJAM">Sedang Dipinjam</option>
                  <option value="RUSAK_BERAT">Rusak Berat (Usul Penyiangan)</option>
                  <option value="TIDAK_DITEMUKAN">Tidak Ditemukan / Hilang (Missing)</option>
                </select>
              </div>

              {(itemModalForm.finding === 'RUSAK_RINGAN' || itemModalForm.finding === 'RUSAK_BERAT' || itemModalForm.finding === 'RUSAK') && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Detail Kerusakan Fisik (Lampiran I)</label>
                  <input
                    value={itemModalForm.physical_damage_detail}
                    onChange={(e) => setItemModalForm({ ...itemModalForm, physical_damage_detail: e.target.value })}
                    placeholder="mis. Jilid lepas, sampul sobek, halaman 12-15 hilang"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              )}

              {itemModalForm.finding === 'TIDAK_DITEMUKAN' && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Peminjam Terakhir (Lampiran II)</label>
                  <input
                    value={itemModalForm.last_borrower_snapshot}
                    onChange={(e) => setItemModalForm({ ...itemModalForm, last_borrower_snapshot: e.target.value })}
                    placeholder="Otomatis dari riwayat sirkulasi atau isi manual"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              )}

              <div>
                <label className="block font-medium text-slate-700 mb-1">Rencana Tindak Lanjut / Keterangan</label>
                <input
                  value={itemModalForm.follow_up_plan}
                  onChange={(e) => setItemModalForm({ ...itemModalForm, follow_up_plan: e.target.value })}
                  placeholder="mis. Perbaikan jilid / Penagihan ke peminjam terakhir / Usul penyiangan"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Catatan Internal</label>
                <input
                  value={itemModalForm.notes}
                  onChange={(e) => setItemModalForm({ ...itemModalForm, notes: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setEditingItem(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                Simpan Detail
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={finalizeConfirmOpen}
        title="Sahkan Berita Acara Stock Opname?"
        description="Setelah disahkan, sesi pemeriksaan ini dikunci sebagai arsip resmi F-09 dan siap dicetak bersama Lampiran I & II."
        confirmLabel="Sahkan Berita Acara"
        onConfirm={handleFinalize}
        onCancel={() => setFinalizeConfirmOpen(false)}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Sesi Stock Opname?"
        description={`Sesi "${deleteTarget?.opname_code}" dan seluruh daftar pemeriksaannya akan dihapus dari aplikasi dan Google Sheets.`}
        confirmLabel="Hapus Sesi"
        destructive
        loading={deletingOpname}
        onConfirm={handleDeleteOpname}
        onCancel={() => {
          if (!deletingOpname) setDeleteTarget(null);
        }}
      />
    </div>
  );
}
