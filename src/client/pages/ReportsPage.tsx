import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileDown,
  CheckCircle2,
  Users,
  Award,
  BookOpenCheck,
  Wallet,
  Plus,
  Trash2,
  Search,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AcademicYear, AuthUser } from '../../shared/types.ts';
import { ROLE_PERMISSIONS } from '../../shared/types.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { exportToCsv, exportToPdf, exportToXlsx } from '../utils/exportUtils.ts';

type ReportTabKey = 'overview' | 'gender' | 'readers' | 'finance';

interface ReportSummary {
  period: { startDate: string; endDate: string };
  activeAcademicYear?: AcademicYear;
  selectedAcademicYear?: AcademicYear;
  academicYears?: AcademicYear[];
  collectionByCategoryAndCondition: Array<{
    category: string;
    total_copies: number;
    baik: number;
    rusak_ringan: number;
    rusak_berat: number;
    hilang: number;
  }>;
  circulationSummary: {
    total_loans: number;
    returned: number;
    active: number;
    currently_overdue: number;
    returned_on_time: number;
    incident_cases: number;
  };
  popularBooks: Array<{ title: string; author: string; ddc_class: string; borrow_count: number }>;
  overdueList: Array<{
    loan_code: string;
    member_number_snapshot: string;
    member_name_snapshot: string;
    accession_number_snapshot: string;
    title_snapshot: string;
    due_date: string;
    late_days: number;
  }>;
  membersByClass: Array<{
    class_name: string;
    member_type: string;
    total_members: number;
    active_members: number;
    male_count?: number;
    female_count?: number;
  }>;
  membersByGender: {
    total: number;
    putra: number;
    putri: number;
    belum_tercatat: number;
  };
  visitsByClass: Array<{ class_name: string; visit_entries: number; total_visitors: number }>;
  visitsByGender: {
    total_entries: number;
    total_visitors: number;
    putra_visitors: number;
    putra_entries: number;
    putri_visitors: number;
    putri_entries: number;
    unclassified_visitors: number;
    unclassified_entries: number;
    individu_visitors: number;
    rombongan_visitors: number;
  };
  visitsGenderByClass: Array<{
    class_name: string;
    visit_entries: number;
    total_visitors: number;
    putra: number;
    putri: number;
    belum_tercatat: number;
  }>;
  topVisitorsWithLoans: Array<{
    visitor_key: string;
    member_id: number | null;
    visitor_name: string;
    member_number: string;
    gender: string;
    class_name: string;
    visit_count: number;
    last_visit_date: string;
    books_borrowed_period: number;
    books_returned_period: number;
    books_borrowed_total: number;
  }>;
  readerBooksRecap: Array<{
    key: string;
    reader_name: string;
    member_number: string;
    gender: string;
    class_name: string;
    borrowed_count: number;
    journal_count: number;
    unique_titles_count: number;
    books: Array<{
      title: string;
      author: string;
      date: string;
      source: 'PEMINJAMAN' | 'JURNAL_MEMBACA';
      status: string;
    }>;
  }>;
  financeSummary: {
    base_opening_balance: number;
    prior_fines_income: number;
    prior_manual_income: number;
    prior_manual_expense: number;
    opening_balance: number;
    period_fines_income: number;
    period_manual_income: number;
    period_manual_expense: number;
    total_income_period: number;
    total_expense_period: number;
    ending_balance: number;
    fine_transactions: Array<{
      id: number;
      loan_code: string;
      tx_date: string;
      member_number_snapshot: string;
      member_name_snapshot: string;
      title_snapshot: string;
      overdue_days: number;
      fine_amount: number;
    }>;
    manual_entries: Array<{
      id: number;
      entry_date: string;
      entry_type: 'PEMASUKAN' | 'PENGELUARAN';
      category: string;
      description: string;
      amount: number;
      reference_note: string;
      recorded_by: string;
    }>;
    ledger: Array<{
      id: string;
      source: 'DENDA' | 'MANUAL';
      date: string;
      entry_type: 'PEMASUKAN' | 'PENGELUARAN';
      category: string;
      description: string;
      amount: number;
      reference_note: string;
      recorded_by: string;
      manual_entry_id: number | null;
    }>;
  };
  acquisitionsBySource: Array<{ source_name: string; copy_count: number; total_value: number }>;
  literacySummary: {
    programs: Array<{ title: string; schedule_date: string; participants_count: number; status: string }>;
    journal_count: number;
    survey_avg: {
      total_responses: number;
      avg_finding: number | null;
      avg_friendliness: number | null;
      avg_comfort: number | null;
      avg_availability: number | null;
    };
  };
  inventorySummary: Array<{ category: string; condition: string; asset_count: number }>;
  validations: Array<{
    id: number;
    period_label: string;
    period_start: string;
    period_end: string;
    report_type: string;
    submitted_by: string;
    validated_by: string | null;
    status: string;
    notes: string;
  }>;
  kpiIndicators: {
    koleksi_aktif: number;
    tingkat_keterpakaian_persen: number;
    kepatuhan_pengembalian_persen: number;
    program_kerja_tercatat: number;
    program_literasi_selesai: number;
  };
}

function formatRupiah(amount: number): string {
  return `Rp ${Number(amount || 0).toLocaleString('id-ID')}`;
}

export function ReportsPage({ user }: { user: AuthUser }) {
  const { showToast } = useToast();
  const today = new Date().toISOString().slice(0, 10);
  const [activeTab, setActiveTab] = useState<ReportTabKey>('overview');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isCustomRange, setIsCustomRange] = useState(false);
  const useCustomRangeRef = useRef(false);
  const dateRangeRef = useRef({ start: '', end: '' });
  const [reportType, setReportType] = useState('TAHUNAN');
  const [data, setData] = useState<ReportSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [periodLabel, setPeriodLabel] = useState('');

  // Reader books search & expand state
  const [readerSearch, setReaderSearch] = useState('');
  const [expandedReaders, setExpandedReaders] = useState<Record<string, boolean>>({});

  // Finance form states
  const [baseBalanceInput, setBaseBalanceInput] = useState('0');
  const [savingBaseBalance, setSavingBaseBalance] = useState(false);
  const [financeEntryForm, setFinanceEntryForm] = useState({
    entry_date: today,
    entry_type: 'PEMASUKAN' as 'PEMASUKAN' | 'PENGELUARAN',
    category: 'Sumbangan / Hibah',
    description: '',
    amount: '',
    reference_note: '',
  });
  const [savingFinanceEntry, setSavingFinanceEntry] = useState(false);
  const lastServerBaseBalanceRef = useRef<string | null>(null);

  const canManageOperations = ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role);

  const loadReports = (opts?: {
    silent?: boolean;
    customStart?: string;
    customEnd?: string;
    forceActiveYear?: boolean;
  }) => {
    const silent = Boolean(opts?.silent);
    if (!silent) setLoading(true);
    const useDefaultYear = opts?.forceActiveYear || !useCustomRangeRef.current;
    const s = opts?.customStart ?? dateRangeRef.current.start;
    const e = opts?.customEnd ?? dateRangeRef.current.end;
    const url =
      !useDefaultYear && s && e
        ? `/reports/summary?start_date=${encodeURIComponent(s)}&end_date=${encodeURIComponent(e)}`
        : '/reports/summary';
    apiRequest<ReportSummary>(url)
      .then((res) => {
        setData(res);
        if (useDefaultYear && res.period) {
          dateRangeRef.current = { start: res.period.startDate, end: res.period.endDate };
          setStartDate(res.period.startDate);
          setEndDate(res.period.endDate);
          if (res.activeAcademicYear?.name) {
            setPeriodLabel((prev) =>
              !prev || prev.startsWith('Laporan TA ') ? `Laporan TA ${res.activeAcademicYear!.name}` : prev
            );
          }
        }
        const serverBal = String(res.financeSummary?.base_opening_balance ?? 0);
        if (lastServerBaseBalanceRef.current === null || lastServerBaseBalanceRef.current !== serverBal) {
          lastServerBaseBalanceRef.current = serverBal;
          setBaseBalanceInput(serverBal);
        }
      })
      .finally(() => {
        if (!silent) setLoading(false);
      });
  };

  useEffect(() => {
    loadReports({ silent: false, forceActiveYear: !useCustomRangeRef.current });
    const onUpdated = () => loadReports({ silent: true });
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  const handleCustomDateChange = (nextStart: string, nextEnd: string) => {
    useCustomRangeRef.current = true;
    setIsCustomRange(true);
    setStartDate(nextStart);
    setEndDate(nextEnd);
    dateRangeRef.current = { start: nextStart, end: nextEnd };
    if (nextStart && nextEnd && nextStart <= nextEnd) {
      loadReports({ silent: false, customStart: nextStart, customEnd: nextEnd });
    }
  };

  const handleResetActiveYear = () => {
    useCustomRangeRef.current = false;
    setIsCustomRange(false);
    setReportType('TAHUNAN');
    setPeriodLabel('');
    loadReports({ silent: false, forceActiveYear: true });
  };

  const handlePickCurrentMonth = () => {
    const mStart = `${today.slice(0, 7)}-01`;
    useCustomRangeRef.current = true;
    setIsCustomRange(true);
    setReportType('BULANAN');
    setStartDate(mStart);
    setEndDate(today);
    dateRangeRef.current = { start: mStart, end: today };
    setPeriodLabel(`Laporan ${today.slice(0, 7)}`);
    loadReports({ silent: false, customStart: mStart, customEnd: today });
  };

  const filteredReaders = useMemo(() => {
    if (!data) return [];
    const term = readerSearch.trim().toLowerCase();
    if (!term) return data.readerBooksRecap;
    return data.readerBooksRecap.filter(
      (r) =>
        r.reader_name.toLowerCase().includes(term) ||
        r.member_number.toLowerCase().includes(term) ||
        r.class_name.toLowerCase().includes(term) ||
        r.books.some((b) => b.title.toLowerCase().includes(term))
    );
  }, [data, readerSearch]);

  const handleSubmitValidation = async () => {
    if (!data) return;
    try {
      await apiRequest('/reports/validations', {
        method: 'POST',
        json: {
          period_label: periodLabel,
          period_start: startDate,
          period_end: endDate,
          report_type: reportType,
          summary: {
            kpi: data.kpiIndicators,
            circulation: data.circulationSummary,
            visits_gender: data.visitsByGender,
            finance: {
              opening_balance: data.financeSummary.opening_balance,
              total_income_period: data.financeSummary.total_income_period,
              total_expense_period: data.financeSummary.total_expense_period,
              ending_balance: data.financeSummary.ending_balance,
            },
          },
        },
      });
      showToast('Laporan periode diajukan untuk validasi Kepala Perpustakaan.');
      loadReports();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengajukan validasi.', 'error');
    }
  };

  const handleValidate = async (id: number, status: 'VALID' | 'PERLU_REVISI') => {
    try {
      await apiRequest(`/reports/validations/${id}`, { method: 'PATCH', json: { status } });
      showToast(`Laporan ditandai ${status}.`);
      loadReports();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memvalidasi laporan.', 'error');
    }
  };

  const handleSaveBaseBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(baseBalanceInput);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
      showToast('Saldo awal dasar harus berupa angka bulat non-negatif.', 'error');
      return;
    }
    setSavingBaseBalance(true);
    try {
      await apiRequest('/reports/finance/opening-balance', {
        method: 'PUT',
        json: { base_opening_balance: num },
      });
      showToast('Saldo awal dasar keuangan berhasil diperbarui.');
      loadReports();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan saldo awal.', 'error');
    } finally {
      setSavingBaseBalance(false);
    }
  };

  const handleAddFinanceEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(financeEntryForm.amount);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
      showToast('Nominal transaksi harus angka bulat lebih dari 0.', 'error');
      return;
    }
    setSavingFinanceEntry(true);
    try {
      await apiRequest('/reports/finance/entries', {
        method: 'POST',
        json: {
          entry_date: financeEntryForm.entry_date,
          entry_type: financeEntryForm.entry_type,
          category: financeEntryForm.category.trim(),
          description: financeEntryForm.description.trim(),
          amount: num,
          reference_note: financeEntryForm.reference_note.trim(),
        },
      });
      showToast(
        `${financeEntryForm.entry_type === 'PEMASUKAN' ? 'Pemasukan' : 'Pengeluaran'} manual berhasil disimpan.`
      );
      setFinanceEntryForm((prev) => ({
        ...prev,
        description: '',
        amount: '',
        reference_note: '',
      }));
      loadReports();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan transaksi keuangan.', 'error');
    } finally {
      setSavingFinanceEntry(false);
    }
  };

  const handleDeleteFinanceEntry = async (id: number) => {
    try {
      await apiRequest(`/reports/finance/entries/${id}`, { method: 'DELETE' });
      showToast('Entri keuangan manual berhasil dihapus.');
      loadReports();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menghapus entri keuangan.', 'error');
    }
  };

  const runTabularExport = (
    fmt: 'pdf' | 'xlsx' | 'csv',
    baseName: string,
    sheetName: string,
    title: string,
    subtitle: string,
    headers: string[],
    rows: Array<Array<string | number>>,
    auditLabel: string
  ) => {
    if (fmt === 'pdf') {
      exportToPdf(`${baseName}-${startDate}-${endDate}.pdf`, title, subtitle, headers, rows, auditLabel);
    } else if (fmt === 'xlsx') {
      exportToXlsx(`${baseName}-${startDate}-${endDate}.xlsx`, sheetName, headers, rows, auditLabel);
    } else {
      exportToCsv(`${baseName}-${startDate}-${endDate}.csv`, headers, rows, auditLabel);
    }
    showToast(`Laporan berhasil diekspor ke format ${fmt.toUpperCase()}.`);
  };

  const exportCurrentTab = (fmt: 'pdf' | 'xlsx' | 'csv') => {
    if (!data) return;
    const yearPrefix = data.activeAcademicYear?.name ? `TA ${data.activeAcademicYear.name} | ` : '';

    if (activeTab === 'gender') {
      const headers = ['Kelas / Kategori', 'Putra (L)', 'Putri (P)', 'Lainnya / Rombongan', 'Total Pengunjung', 'Entri Kunjungan'];
      const rows = data.visitsGenderByClass.map((r) => [
        r.class_name,
        r.putra,
        r.putri,
        r.belum_tercatat,
        r.total_visitors,
        r.visit_entries,
      ]);
      runTabularExport(
        fmt,
        'laporan-pengunjung-putra-putri',
        'Pengunjung Putra Putri',
        'Laporan Pengunjung Putra & Putri Perpustakaan',
        `${yearPrefix}Periode: ${startDate} s.d. ${endDate} | Putra: ${data.visitsByGender.putra_visitors} | Putri: ${data.visitsByGender.putri_visitors} | Total: ${data.visitsByGender.total_visitors}`,
        headers,
        rows,
        'Laporan Pengunjung Putra & Putri'
      );
      return;
    }

    if (activeTab === 'readers') {
      const headers = [
        'Nama Pemustaka',
        'No. Anggota',
        'L/P',
        'Kelas',
        'Judul Unik',
        'Jml Pinjam',
        'Jml Resensi (F-07)',
        'Daftar Buku Dibaca / Dipinjam',
      ];
      const rows = filteredReaders.map((r) => [
        r.reader_name,
        r.member_number || '-',
        r.gender || '-',
        r.class_name,
        r.unique_titles_count,
        r.borrowed_count,
        r.journal_count,
        r.books.map((b) => `${b.title} (${b.source === 'PEMINJAMAN' ? 'Pinjam' : 'Jurnal'} ${b.date})`).join('; '),
      ]);
      runTabularExport(
        fmt,
        'rekap-buku-dibaca-pemustaka',
        'Buku Dibaca Pemustaka',
        'Rekap Buku yang Telah Dibaca Setiap Pemustaka',
        `${yearPrefix}Periode: ${startDate} s.d. ${endDate} | Total Pemustaka Aktif Membaca: ${filteredReaders.length}`,
        headers,
        rows,
        'Rekap Buku Dibaca Pemustaka'
      );
      return;
    }

    if (activeTab === 'finance') {
      const fin = data.financeSummary;
      const headers = ['Tanggal', 'Sumber', 'Jenis', 'Kategori', 'Uraian', 'Nominal (Rp)', 'Referensi', 'Petugas'];
      const rows: Array<Array<string | number>> = [
        [
          startDate,
          'SALDO AWAL',
          'SALDO',
          'Saldo Periode Sebelumnya',
          `Saldo dasar (${formatRupiah(fin.base_opening_balance)}) + akumulasi periode sebelum ${startDate}`,
          fin.opening_balance,
          '-',
          'Sistem',
        ],
        ...fin.ledger.map((item) => [
          item.date,
          item.source,
          item.entry_type,
          item.category,
          item.description,
          item.entry_type === 'PEMASUKAN' ? item.amount : -item.amount,
          item.reference_note,
          item.recorded_by,
        ]),
        [
          endDate,
          'REKAP',
          'SALDO AKHIR',
          'Saldo Akhir Periode',
          `Pemasukan: ${formatRupiah(fin.total_income_period)} | Pengeluaran: ${formatRupiah(fin.total_expense_period)}`,
          fin.ending_balance,
          '-',
          'Sistem',
        ],
      ];
      runTabularExport(
        fmt,
        'laporan-keuangan-perpustakaan',
        'Keuangan Perpustakaan',
        'Laporan Rekap Keuangan Perpustakaan SMP IT Al Bashiroh',
        `${yearPrefix}Periode: ${startDate} s.d. ${endDate} | Saldo Awal: ${formatRupiah(fin.opening_balance)} | Denda: ${formatRupiah(fin.period_fines_income)} | Saldo Akhir: ${formatRupiah(fin.ending_balance)}`,
        headers,
        rows,
        'Laporan Keuangan Perpustakaan'
      );
      return;
    }

    const headers = ['Kategori Koleksi', 'Total Eksemplar', 'Baik', 'Rusak Ringan', 'Rusak Berat', 'Hilang'];
    const rows = data.collectionByCategoryAndCondition.map((r) => [
      r.category,
      r.total_copies,
      r.baik,
      r.rusak_ringan,
      r.rusak_berat,
      r.hilang,
    ]);
    const subtitle = `${yearPrefix}Periode: ${startDate} s.d. ${endDate} | Sirkulasi: ${data.circulationSummary.total_loans} pinjam | Kepatuhan: ${data.kpiIndicators.kepatuhan_pengembalian_persen}%`;
    runTabularExport(
      fmt,
      'laporan-perpustakaan',
      'Koleksi & Kondisi',
      'Laporan Pengelolaan Perpustakaan SMP IT Al Bashiroh Turen',
      subtitle,
      headers,
      rows,
      'Laporan Koleksi & Kinerja'
    );
  };

  const exportTopVisitors = (fmt: 'pdf' | 'xlsx' | 'csv') => {
    if (!data) return;
    const yearPrefix = data.activeAcademicYear?.name ? `TA ${data.activeAcademicYear.name} | ` : '';
    const headers = [
      'Peringkat',
      'Nama Pengunjung',
      'No. Anggota',
      'L/P',
      'Kelas',
      'Jml Kunjungan',
      'Buku Dipinjam (Periode)',
      'Total Pinjam Keseluruhan',
      'Kunjungan Terakhir',
    ];
    const rows = data.topVisitorsWithLoans.map((v, idx) => [
      idx + 1,
      v.visitor_name,
      v.member_number || 'Non-Anggota',
      v.gender || '-',
      v.class_name,
      v.visit_count,
      v.books_borrowed_period,
      v.books_borrowed_total,
      v.last_visit_date,
    ]);
    runTabularExport(
      fmt,
      'laporan-pengunjung-teraktif',
      'Pengunjung Teraktif',
      'Laporan Pengunjung Teraktif & Jumlah Buku Dipinjam',
      `${yearPrefix}Periode: ${startDate} s.d. ${endDate} | Total Pengunjung Terdaftar: ${data.topVisitorsWithLoans.length}`,
      headers,
      rows,
      'Laporan Pengunjung Teraktif'
    );
  };

  const tabs: Array<{ key: ReportTabKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { key: 'overview', label: 'Ringkasan & Validasi', icon: CheckCircle2 },
    { key: 'gender', label: 'Pengunjung Putra & Putri', icon: Users },
    { key: 'readers', label: 'Pengunjung Teraktif & Buku Dibaca', icon: BookOpenCheck },
    { key: 'finance', label: 'Keuangan Perpustakaan', icon: Wallet },
  ];

  return (
    <div className="space-y-6">
      {/* Period & Export Bar */}
      <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2.5">
            {data?.activeAcademicYear && (
              <span className="px-2.5 py-1.5 text-xs font-semibold font-mono bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-lg">
                Tahun Pelajaran Aktif: {data.activeAcademicYear.name}
              </span>
            )}
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="HARIAN">Harian</option>
              <option value="BULANAN">Bulanan</option>
              <option value="SEMESTER">Semester</option>
              <option value="TAHUNAN">Tahunan</option>
            </select>
            <input
              type="date"
              value={startDate}
              onChange={(e) => handleCustomDateChange(e.target.value, endDate)}
              className="px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
            />
            <span className="text-xs text-slate-500">s.d.</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => handleCustomDateChange(startDate, e.target.value)}
              className="px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
            />
            {isCustomRange && (
              <button
                type="button"
                onClick={handleResetActiveYear}
                className="px-2.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
              >
                Sesuai TA Aktif
              </button>
            )}
            <button
              type="button"
              onClick={handlePickCurrentMonth}
              className="px-2.5 py-2 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100"
            >
              Bulan Ini
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => exportCurrentTab('pdf')}
              className="px-3 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>Ekspor PDF</span>
            </button>
            <button
              type="button"
              onClick={() => exportCurrentTab('xlsx')}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Ekspor XLSX
            </button>
            <button
              type="button"
              onClick={() => exportCurrentTab('csv')}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Ekspor CSV
            </button>
          </div>
        </div>

        {/* Sub-navigation tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-3 border-t border-slate-100">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`px-3.5 py-2 text-xs font-medium rounded-lg inline-flex items-center gap-2 transition-colors ${
                  active
                    ? 'bg-[#0F241D] text-white shadow-sm'
                    : 'bg-slate-50 text-slate-700 border border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {loading || !data ? (
        <div className="p-10 text-center text-sm text-slate-500 bg-white border border-slate-200 rounded-xl">
          Menghitung statistik laporan aktual...
        </div>
      ) : activeTab === 'overview' ? (
        <>
          {/* Indikator Kinerja Sederhana (Paket Administrasi Bab 7) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Koleksi Aktif (Tersedia + Dipinjam)</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {data.kpiIndicators.koleksi_aktif}
              </div>
            </div>
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Pengunjung Putra / Putri</div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-700">
                {data.visitsByGender.putra_visitors} L · {data.visitsByGender.putri_visitors} P
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Total hadir: {data.visitsByGender.total_visitors} orang
              </div>
            </div>
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Kepatuhan Pengembalian Tepat Waktu</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900">
                {data.kpiIndicators.kepatuhan_pengembalian_persen}%
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Keterpakaian: {data.kpiIndicators.tingkat_keterpakaian_persen}%
              </div>
            </div>
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Saldo Kas Akhir Perpustakaan</div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-800">
                {formatRupiah(data.financeSummary.ending_balance)}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Denda periode: {formatRupiah(data.financeSummary.period_fines_income)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Koleksi per Kategori & Kondisi */}
            <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                Koleksi per Kategori dan Kondisi
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Kategori</th>
                      <th className="px-4 py-2.5 font-medium text-right">Total</th>
                      <th className="px-4 py-2.5 font-medium text-right">Baik</th>
                      <th className="px-4 py-2.5 font-medium text-right">Rusak</th>
                      <th className="px-4 py-2.5 font-medium text-right">Hilang</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {data.collectionByCategoryAndCondition.map((r) => (
                      <tr key={r.category}>
                        <td className="px-4 py-2.5 font-sans text-slate-800">{r.category}</td>
                        <td className="px-4 py-2.5 text-right font-semibold">{r.total_copies}</td>
                        <td className="px-4 py-2.5 text-right text-emerald-700">{r.baik}</td>
                        <td className="px-4 py-2.5 text-right text-amber-700">{r.rusak_ringan + r.rusak_berat}</td>
                        <td className="px-4 py-2.5 text-right text-red-700">{r.hilang}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Buku Populer & Kunjungan per Kelas */}
            <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                Buku Terpopuler & Kunjungan per Kelas
              </div>
              <div className="p-4 space-y-5 text-xs">
                <div>
                  <div className="font-semibold text-slate-800 mb-2">Judul Paling Sering Dipinjam</div>
                  {data.popularBooks.length === 0 ? (
                    <p className="text-slate-500">Belum ada peminjaman pada periode ini.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {data.popularBooks.slice(0, 5).map((b, idx) => (
                        <li key={idx} className="py-1.5 flex items-center justify-between">
                          <span className="text-slate-800 truncate pr-2">
                            {idx + 1}. {b.title}
                          </span>
                          <span className="font-mono font-semibold text-emerald-700 shrink-0">{b.borrow_count}x</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="border-t border-slate-100 pt-3">
                  <div className="font-semibold text-slate-800 mb-2">Kunjungan per Kelas</div>
                  {data.visitsByClass.length === 0 ? (
                    <p className="text-slate-500">Belum ada catatan kunjungan pada periode ini.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {data.visitsByClass.map((v) => (
                        <li key={v.class_name} className="py-1.5 flex items-center justify-between">
                          <span className="text-slate-800">{v.class_name}</span>
                          <span className="font-mono text-slate-700">{v.total_visitors} orang</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>

            {/* Pengadaan & Anggota per Kelas */}
            <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                Pengadaan per Sumber & Literasi
              </div>
              <div className="p-4 space-y-4 text-xs">
                <table className="w-full text-left">
                  <thead className="text-slate-500 border-b border-slate-100">
                    <tr>
                      <th className="py-1.5 font-medium">Sumber Perolehan</th>
                      <th className="py-1.5 font-medium text-right">Eksemplar</th>
                      <th className="py-1.5 font-medium text-right">Nilai (Rp)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.acquisitionsBySource.map((a) => (
                      <tr key={a.source_name}>
                        <td className="py-2 text-slate-800">{a.source_name}</td>
                        <td className="py-2 text-right font-mono">{a.copy_count}</td>
                        <td className="py-2 text-right font-mono">{Number(a.total_value).toLocaleString('id-ID')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-slate-600">
                  <span>Jurnal Membaca (F-07): {data.literacySummary.journal_count} resensi</span>
                  <span>Survei (F-06): {data.literacySummary.survey_avg.total_responses} responden</span>
                </div>
              </div>
            </div>

            {/* Validasi Laporan Kepala Perpustakaan */}
            <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                <h3 className="text-sm font-semibold text-slate-900">Pengesahan & Validasi Laporan Periode</h3>
              </div>

              {canManageOperations && (
                <div className="flex items-center gap-2">
                  <input
                    value={periodLabel}
                    onChange={(e) => setPeriodLabel(e.target.value)}
                    placeholder="Label Periode (mis. Laporan November 2026)"
                    className="flex-1 px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={handleSubmitValidation}
                    className="px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap"
                  >
                    Ajukan Validasi
                  </button>
                </div>
              )}

              <div className="divide-y divide-slate-100 text-xs max-h-56 overflow-y-auto">
                {data.validations.length === 0 ? (
                  <p className="py-4 text-slate-500 text-center">Belum ada laporan yang diajukan untuk validasi.</p>
                ) : (
                  data.validations.map((v) => (
                    <div key={v.id} className="py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-900">
                          {v.period_label} ({v.report_type})
                        </div>
                        <div className="text-slate-500">
                          {v.period_start} s.d. {v.period_end} · Diajukan: {v.submitted_by}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <StatusText status={v.status} />
                        {v.status === 'MENUNGGU' && ROLE_PERMISSIONS.canValidateReports(user.role) && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleValidate(v.id, 'VALID')}
                              className="px-2 py-1 text-[11px] bg-emerald-700 text-white rounded"
                            >
                              Validasi
                            </button>
                            <button
                              type="button"
                              onClick={() => handleValidate(v.id, 'PERLU_REVISI')}
                              className="px-2 py-1 text-[11px] border border-red-300 text-red-700 rounded"
                            >
                              Revisi
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </>
      ) : activeTab === 'gender' ? (
        <div className="space-y-6">
          {/* KPI Pengunjung Putra vs Putri */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Pengunjung Putra (L)</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-sky-700">
                {data.visitsByGender.putra_visitors} orang
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                {data.visitsByGender.total_visitors > 0
                  ? `${((data.visitsByGender.putra_visitors / data.visitsByGender.total_visitors) * 100).toFixed(1)}% dari total hadir`
                  : '0% dari total hadir'}
              </div>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Pengunjung Putri (P)</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-rose-700">
                {data.visitsByGender.putri_visitors} orang
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                {data.visitsByGender.total_visitors > 0
                  ? `${((data.visitsByGender.putri_visitors / data.visitsByGender.total_visitors) * 100).toFixed(1)}% dari total hadir`
                  : '0% dari total hadir'}
              </div>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Rombongan / Belum Tercatat L-P</div>
              <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-700">
                {data.visitsByGender.unclassified_visitors} orang
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Rombongan kelas: {data.visitsByGender.rombongan_visitors} orang
              </div>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Anggota Terdaftar (L / P)</div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-emerald-800">
                {data.membersByGender.putra} L · {data.membersByGender.putri} P
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Total anggota: {data.membersByGender.total} (belum diisi: {data.membersByGender.belum_tercatat})
              </div>
            </div>
          </div>

          {/* Visual Proportion Bar */}
          <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Komposisi Kunjungan Putra & Putri</h3>
              <span className="text-xs font-mono text-slate-500">
                Total Kehadiran: {data.visitsByGender.total_visitors} orang ({data.visitsByGender.total_entries} catatan)
              </span>
            </div>
            {data.visitsByGender.putra_visitors + data.visitsByGender.putri_visitors === 0 ? (
              <p className="text-xs text-slate-500">
                Belum ada kunjungan dengan data jenis kelamin (L/P) pada periode {startDate} s.d. {endDate}. Pastikan data anggota memiliki jenis kelamin L/P atau pilih L/P saat mencatat kunjungan tamu.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="h-4 w-full rounded-full bg-slate-100 overflow-hidden flex">
                  <div
                    className="bg-sky-600 h-full transition-all"
                    style={{
                      width: `${
                        (data.visitsByGender.putra_visitors /
                          Math.max(1, data.visitsByGender.putra_visitors + data.visitsByGender.putri_visitors)) *
                        100
                      }%`,
                    }}
                    title={`Putra (L): ${data.visitsByGender.putra_visitors}`}
                  />
                  <div
                    className="bg-rose-500 h-full transition-all"
                    style={{
                      width: `${
                        (data.visitsByGender.putri_visitors /
                          Math.max(1, data.visitsByGender.putra_visitors + data.visitsByGender.putri_visitors)) *
                        100
                      }%`,
                    }}
                    title={`Putri (P): ${data.visitsByGender.putri_visitors}`}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-sky-600 inline-block" />
                    Putra (L): <strong className="font-mono text-slate-900">{data.visitsByGender.putra_visitors}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-rose-500 inline-block" />
                    Putri (P): <strong className="font-mono text-slate-900">{data.visitsByGender.putri_visitors}</strong>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Breakdown per Kelas */}
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Rincian Pengunjung Putra & Putri per Kelas / Kategori</h3>
              <span className="text-xs text-slate-500">{data.visitsGenderByClass.length} kelompok</span>
            </div>
            {data.visitsGenderByClass.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">Belum ada data kunjungan pada periode ini.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Kelas / Kategori</th>
                      <th className="px-4 py-2.5 font-medium text-right">Putra (L)</th>
                      <th className="px-4 py-2.5 font-medium text-right">Putri (P)</th>
                      <th className="px-4 py-2.5 font-medium text-right">Rombongan / Lainnya</th>
                      <th className="px-4 py-2.5 font-medium text-right">Total Pengunjung</th>
                      <th className="px-4 py-2.5 font-medium text-right">Catatan Hadir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {data.visitsGenderByClass.map((row) => (
                      <tr key={row.class_name} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-sans font-medium text-slate-900">{row.class_name}</td>
                        <td className="px-4 py-2.5 text-right text-sky-700 font-semibold">{row.putra}</td>
                        <td className="px-4 py-2.5 text-right text-rose-700 font-semibold">{row.putri}</td>
                        <td className="px-4 py-2.5 text-right text-slate-500">{row.belum_tercatat}</td>
                        <td className="px-4 py-2.5 text-right font-bold text-slate-900">{row.total_visitors}</td>
                        <td className="px-4 py-2.5 text-right text-slate-600">{row.visit_entries}x</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : activeTab === 'readers' ? (
        <div className="space-y-6">
          {/* Section A: Pengunjung Teraktif beserta jumlah buku yang telah dipinjam */}
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-emerald-700" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Pengunjung Teraktif & Jumlah Buku yang Dipinjam
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Peringkat kunjungan individu pada periode {startDate} s.d. {endDate} beserta jumlah buku yang dipinjam.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => exportTopVisitors('pdf')}
                  className="px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
                >
                  PDF Teraktif
                </button>
                <button
                  type="button"
                  onClick={() => exportTopVisitors('xlsx')}
                  className="px-2.5 py-1.5 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                >
                  XLSX Teraktif
                </button>
              </div>
            </div>

            {data.topVisitorsWithLoans.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Belum ada kunjungan individu tercatat pada periode ini.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-medium w-14">Rank</th>
                      <th className="px-4 py-2.5 font-medium">Nama Pengunjung</th>
                      <th className="px-4 py-2.5 font-medium">L/P</th>
                      <th className="px-4 py-2.5 font-medium">Kelas / Kategori</th>
                      <th className="px-4 py-2.5 font-medium text-right">Jml Kunjungan</th>
                      <th className="px-4 py-2.5 font-medium text-right">Buku Dipinjam (Periode)</th>
                      <th className="px-4 py-2.5 font-medium text-right">Total Pinjam Akumulasi</th>
                      <th className="px-4 py-2.5 font-medium">Kunjungan Terakhir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.topVisitorsWithLoans.map((v, idx) => (
                      <tr key={v.visitor_key} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono font-bold text-slate-700">#{idx + 1}</td>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{v.visitor_name}</div>
                          <div className="text-[11px] font-mono text-slate-500">
                            {v.member_number || 'Pengunjung Non-Anggota'}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-700">{v.gender || '-'}</td>
                        <td className="px-4 py-2.5 text-slate-700">{v.class_name}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-emerald-700 tabular-nums">
                          {v.visit_count}x
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {v.books_borrowed_period} buku
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-600 tabular-nums">
                          {v.books_borrowed_total} buku
                        </td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{v.last_visit_date}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Section B: Rekap buku-buku yang telah dibaca oleh setiap pemustaka */}
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <BookOpenCheck className="w-4 h-4 text-emerald-700" />
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Rekap Buku yang Telah Dibaca Setiap Pemustaka
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Gabungan riwayat peminjaman sirkulasi dan resensi Jurnal Membaca (F-07) pada periode terpilih.
                  </p>
                </div>
              </div>
              <div className="relative w-full md:w-72">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={readerSearch}
                  onChange={(e) => setReaderSearch(e.target.value)}
                  placeholder="Cari nama pemustaka, kelas, atau judul buku..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
            </div>

            {filteredReaders.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Belum ada catatan buku yang dipinjam atau diulas pada periode ini.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredReaders.map((reader) => {
                  const isExpanded = Boolean(expandedReaders[reader.key]);
                  const visibleBooks = isExpanded ? reader.books : reader.books.slice(0, 4);
                  return (
                    <div key={reader.key} className="p-4 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900">{reader.reader_name}</span>
                            {reader.gender && (
                              <span
                                className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                  reader.gender === 'L' ? 'bg-sky-50 text-sky-700' : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {reader.gender}
                              </span>
                            )}
                            <span className="text-xs text-slate-500">{reader.class_name}</span>
                            {reader.member_number && (
                              <span className="text-[11px] font-mono text-slate-400">{reader.member_number}</span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 font-semibold">
                            {reader.unique_titles_count} judul unik
                          </span>
                          <span className="text-slate-600">{reader.borrowed_count} pinjam</span>
                          <span className="text-slate-600">{reader.journal_count} resensi F-07</span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        {visibleBooks.map((book, bIdx) => (
                          <div
                            key={`${reader.key}-${bIdx}`}
                            className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-100 flex items-start justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-slate-900 truncate">{book.title}</div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {book.author ? `${book.author} · ` : ''}
                                {book.date}
                              </div>
                            </div>
                            <span
                              className={`text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0 ${
                                book.source === 'PEMINJAMAN'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {book.source === 'PEMINJAMAN' ? `Pinjam (${book.status})` : 'Jurnal F-07'}
                            </span>
                          </div>
                        ))}
                      </div>

                      {reader.books.length > 4 && (
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedReaders((prev) => ({
                              ...prev,
                              [reader.key]: !prev[reader.key],
                            }))
                          }
                          className="text-xs font-medium text-emerald-700 hover:underline inline-flex items-center gap-1"
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="w-3.5 h-3.5" />
                              <span>Tampilkan lebih ringkas</span>
                            </>
                          ) : (
                            <>
                              <ChevronDown className="w-3.5 h-3.5" />
                              <span>Lihat semua {reader.books.length} riwayat buku</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Tab 4: Keuangan Perpustakaan */
        <div className="space-y-6">
          {/* 5 KPI Cards Keuangan */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Saldo Periode Sebelumnya</div>
              <div className="mt-1.5 text-lg font-bold font-mono tabular-nums text-slate-900">
                {formatRupiah(data.financeSummary.opening_balance)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Dasar: {formatRupiah(data.financeSummary.base_opening_balance)}
              </div>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Pemasukan Denda Keterlambatan</div>
              <div className="mt-1.5 text-lg font-bold font-mono tabular-nums text-emerald-700">
                + {formatRupiah(data.financeSummary.period_fines_income)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {data.financeSummary.fine_transactions.length} transaksi denda
              </div>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Pemasukan Manual Lainnya</div>
              <div className="mt-1.5 text-lg font-bold font-mono tabular-nums text-emerald-700">
                + {formatRupiah(data.financeSummary.period_manual_income)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Total masuk: {formatRupiah(data.financeSummary.total_income_period)}
              </div>
            </div>

            <div className="rounded-xl bg-white border border-slate-200 p-4">
              <div className="text-xs text-slate-500">Pengeluaran Manual</div>
              <div className="mt-1.5 text-lg font-bold font-mono tabular-nums text-red-700">
                - {formatRupiah(data.financeSummary.period_manual_expense)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">Biaya & operasional</div>
            </div>

            <div className="rounded-xl bg-[#0F241D] text-white p-4">
              <div className="text-xs text-emerald-200">Saldo Akhir Kas Periode</div>
              <div className="mt-1.5 text-lg font-bold font-mono tabular-nums">
                {formatRupiah(data.financeSummary.ending_balance)}
              </div>
              <div className="text-[11px] text-emerald-200/80 mt-0.5">s.d. {endDate}</div>
            </div>
          </div>

          {canManageOperations && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Form Saldo Awal Dasar */}
              <form
                onSubmit={handleSaveBaseBalance}
                className="lg:col-span-4 rounded-xl bg-white border border-slate-200 p-5 space-y-3"
              >
                <h3 className="text-sm font-semibold text-slate-900">Pengaturan Saldo Awal Dasar</h3>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Saldo Periode Sebelumnya otomatis menjumlahkan Saldo Awal Dasar ini ditambah seluruh denda dan transaksi kas sebelum tanggal{' '}
                  <span className="font-mono font-medium text-slate-700">{startDate}</span>.
                </p>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Saldo Awal Dasar (Rp)</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={baseBalanceInput}
                    onChange={(e) => setBaseBalanceInput(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="text-[11px] text-slate-500 space-y-0.5 bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                  <div className="flex justify-between">
                    <span>Denda sebelum {startDate}:</span>
                    <span className="font-mono">{formatRupiah(data.financeSummary.prior_fines_income)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Pemasukan manual sblm {startDate}:</span>
                    <span className="font-mono">{formatRupiah(data.financeSummary.prior_manual_income)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Pengeluaran manual sblm {startDate}:</span>
                    <span className="font-mono">-{formatRupiah(data.financeSummary.prior_manual_expense)}</span>
                  </div>
                  <div className="flex justify-between font-semibold text-slate-800 pt-1 border-t border-slate-200">
                    <span>Saldo Awal Periode Ini:</span>
                    <span className="font-mono">{formatRupiah(data.financeSummary.opening_balance)}</span>
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={savingBaseBalance}
                  className="w-full py-2 px-3 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                >
                  {savingBaseBalance ? 'Menyimpan...' : 'Simpan Saldo Awal Dasar'}
                </button>
              </form>

              {/* Form Input Pemasukan / Pengeluaran Manual */}
              <form
                onSubmit={handleAddFinanceEntry}
                className="lg:col-span-8 rounded-xl bg-white border border-slate-200 p-5 space-y-4"
              >
                <div className="flex items-center gap-2">
                  <Plus className="w-4 h-4 text-emerald-700" />
                  <h3 className="text-sm font-semibold text-slate-900">Input Pemasukan / Pengeluaran Manual</h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 text-xs">
                  <div className="sm:col-span-3">
                    <label className="block font-medium text-slate-700 mb-1">Tanggal</label>
                    <input
                      type="date"
                      required
                      value={financeEntryForm.entry_date}
                      onChange={(e) => setFinanceEntryForm({ ...financeEntryForm, entry_date: e.target.value })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block font-medium text-slate-700 mb-1">Jenis Transaksi</label>
                    <select
                      value={financeEntryForm.entry_type}
                      onChange={(e) => {
                        const nextType = e.target.value as 'PEMASUKAN' | 'PENGELUARAN';
                        setFinanceEntryForm({
                          ...financeEntryForm,
                          entry_type: nextType,
                          category: nextType === 'PEMASUKAN' ? 'Sumbangan / Hibah' : 'Pembelian ATK & Sampul',
                        });
                      }}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="PEMASUKAN">Pemasukan (+)</option>
                      <option value="PENGELUARAN">Pengeluaran (-)</option>
                    </select>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block font-medium text-slate-700 mb-1">Kategori</label>
                    <input
                      list="finance-categories"
                      value={financeEntryForm.category}
                      onChange={(e) => setFinanceEntryForm({ ...financeEntryForm, category: e.target.value })}
                      placeholder="mis. Pembelian Buku"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                    <datalist id="finance-categories">
                      <option value="Sumbangan / Hibah" />
                      <option value="Penggantian Buku Hilang" />
                      <option value="Anggaran Sekolah" />
                      <option value="Pembelian ATK & Sampul" />
                      <option value="Pembelian Buku Baru" />
                      <option value="Perawatan Koleksi & Rak" />
                    </datalist>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block font-medium text-slate-700 mb-1">Nominal (Rp)</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={financeEntryForm.amount}
                      onChange={(e) => setFinanceEntryForm({ ...financeEntryForm, amount: e.target.value })}
                      placeholder="mis. 50000"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div className="sm:col-span-8">
                    <label className="block font-medium text-slate-700 mb-1">Uraian Transaksi</label>
                    <input
                      required
                      value={financeEntryForm.description}
                      onChange={(e) => setFinanceEntryForm({ ...financeEntryForm, description: e.target.value })}
                      placeholder="Contoh: Pembelian sampul plastik & label barcode 2 pak"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <label className="block font-medium text-slate-700 mb-1">No. Bukti / Catatan</label>
                    <input
                      value={financeEntryForm.reference_note}
                      onChange={(e) => setFinanceEntryForm({ ...financeEntryForm, reference_note: e.target.value })}
                      placeholder="Opsional (mis. KW-012)"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingFinanceEntry}
                    className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{savingFinanceEntry ? 'Menyimpan...' : 'Catat Transaksi Kas'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Buku Kas Gabungan (Denda Otomatis + Input Manual) */}
          <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Rincian Buku Kas Perpustakaan (Denda & Transaksi Manual)
              </h3>
              <span className="text-xs text-slate-500">{data.financeSummary.ledger.length} transaksi pada periode</span>
            </div>

            {data.financeSummary.ledger.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Belum ada pemasukan denda maupun transaksi manual pada periode {startDate} s.d. {endDate}.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Tanggal</th>
                      <th className="px-4 py-2.5 font-medium">Sumber</th>
                      <th className="px-4 py-2.5 font-medium">Kategori & Uraian</th>
                      <th className="px-4 py-2.5 font-medium">Referensi / Petugas</th>
                      <th className="px-4 py-2.5 font-medium text-right">Pemasukan</th>
                      <th className="px-4 py-2.5 font-medium text-right">Pengeluaran</th>
                      {canManageOperations && <th className="px-4 py-2.5 font-medium text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.financeSummary.ledger.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">{item.date}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`text-[10px] font-medium px-2 py-0.5 rounded ${
                              item.source === 'DENDA'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {item.source === 'DENDA' ? 'Denda Otomatis' : 'Input Manual'}
                          </span>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{item.category}</div>
                          <div className="text-slate-600">{item.description}</div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-500">
                          <div className="font-mono">{item.reference_note}</div>
                          <div className="text-[11px]">{item.recorded_by}</div>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                          {item.entry_type === 'PEMASUKAN' ? `+ ${formatRupiah(item.amount)}` : '-'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-semibold text-red-700 tabular-nums whitespace-nowrap">
                          {item.entry_type === 'PENGELUARAN' ? `- ${formatRupiah(item.amount)}` : '-'}
                        </td>
                        {canManageOperations && (
                          <td className="px-4 py-2.5 text-right">
                            {item.manual_entry_id ? (
                              <button
                                type="button"
                                onClick={() => handleDeleteFinanceEntry(item.manual_entry_id!)}
                                title="Hapus transaksi manual"
                                className="p-1.5 text-red-600 hover:bg-red-50 rounded"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">Otomatis</span>
                            )}
                          </td>
                        )}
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
