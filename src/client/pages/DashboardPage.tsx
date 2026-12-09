import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, AlertTriangle, ArrowRight } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AcademicYear, AuthUser } from '../../shared/types.ts';
import { ROLE_PERMISSIONS } from '../../shared/types.ts';
import type { NavKey } from '../components/Layout.tsx';

interface DashboardData {
  period: { startDate: string; endDate: string };
  activeAcademicYear?: AcademicYear;
  selectedAcademicYear?: AcademicYear;
  academicYears?: AcademicYear[];
  kpis: {
    total_titles: number;
    total_copies: number;
    available_copies: number;
    borrowed_copies: number;
    damaged_or_lost_copies: number;
    active_members: number;
    visits_period: number;
    loans_period: number;
    overdue_loans: number;
  };
  collectionByCategory: Array<{
    category: string;
    title_count: number;
    copy_count: number;
    available_count: number;
    borrowed_count: number;
  }>;
  circulationTrend: Array<{ date: string; loans_count: number }>;
  visitTrend: Array<{ date: string; visitors_count: number }>;
  recentOverdue: Array<{
    id: number;
    loan_code: string;
    member_number_snapshot: string;
    member_name_snapshot: string;
    accession_number_snapshot: string;
    title_snapshot: string;
    loan_date: string;
    due_date: string;
  }>;
}

export function DashboardPage({ user, onNavigate }: { user: AuthUser; onNavigate: (nav: NavKey) => void }) {
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isCustomRange, setIsCustomRange] = useState(false);
  const useCustomRangeRef = useRef(false);
  const dateRangeRef = useRef({ start: '', end: '' });
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);

  const loadDashboard = (opts?: { customStart?: string; customEnd?: string; forceActiveYear?: boolean; silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    const useDefaultYear = opts?.forceActiveYear || !useCustomRangeRef.current;
    const s = opts?.customStart ?? dateRangeRef.current.start;
    const e = opts?.customEnd ?? dateRangeRef.current.end;
    const url =
      !useDefaultYear && s && e
        ? `/dashboard?start_date=${encodeURIComponent(s)}&end_date=${encodeURIComponent(e)}`
        : '/dashboard';
    apiRequest<DashboardData>(url)
      .then((res) => {
        setData(res);
        if (useDefaultYear && res.period) {
          dateRangeRef.current = { start: res.period.startDate, end: res.period.endDate };
          setStartDate(res.period.startDate);
          setEndDate(res.period.endDate);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!opts?.silent) setLoading(false);
      });
  };

  useEffect(() => {
    loadDashboard({ forceActiveYear: !useCustomRangeRef.current });
    const onUpdated = () => loadDashboard({ silent: true });
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  const handleDateChange = (nextStart: string, nextEnd: string) => {
    useCustomRangeRef.current = true;
    setIsCustomRange(true);
    setStartDate(nextStart);
    setEndDate(nextEnd);
    dateRangeRef.current = { start: nextStart, end: nextEnd };
    if (nextStart && nextEnd && nextStart <= nextEnd) {
      loadDashboard({ customStart: nextStart, customEnd: nextEnd });
    }
  };

  const resetToActiveYear = () => {
    useCustomRangeRef.current = false;
    setIsCustomRange(false);
    loadDashboard({ forceActiveYear: true });
  };

  const kpis = data?.kpis;
  const maxCatCopy = Math.max(1, ...(data?.collectionByCategory.map((c) => c.copy_count) || [1]));
  const maxTrend = Math.max(
    1,
    ...(data?.circulationTrend.map((c) => c.loans_count) || [1]),
    ...(data?.visitTrend.map((v) => v.visitors_count) || [1])
  );

  return (
    <div className="space-y-6">
      {/* Period Filter & Header Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-slate-900">Ringkasan Operasional Perpustakaan</h2>
            {data?.activeAcademicYear && (
              <span className="px-2 py-0.5 text-[11px] font-semibold font-mono bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                TA Aktif: {data.activeAcademicYear.name}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Angka dihitung langsung dari basis data transaksi dan inventaris aktual sesuai tahun pelajaran aktif.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-slate-600 flex items-center gap-1.5">
            <span>Dari</span>
            <input
              type="date"
              value={startDate}
              onChange={(e) => handleDateChange(e.target.value, endDate)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
            />
          </label>
          <label className="text-xs text-slate-600 flex items-center gap-1.5">
            <span>s.d.</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => handleDateChange(startDate, e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
            />
          </label>
          {isCustomRange && (
            <button
              type="button"
              onClick={resetToActiveYear}
              className="px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100"
            >
              Ikuti TA Aktif
            </button>
          )}
          <button
            type="button"
            onClick={() => loadDashboard()}
            className="p-2 border border-slate-300 rounded-lg text-slate-600 hover:bg-slate-50"
            aria-label="Muat ulang statistik"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* KPI Metrics Grid */}
      {loading && !data ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {[1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="h-24 rounded-xl bg-white border border-slate-200 p-4 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          <MetricCard label="Total Judul" value={kpis?.total_titles ?? 0} sub="Bibliografis aktif" />
          <MetricCard label="Total Eksemplar" value={kpis?.total_copies ?? 0} sub={`${kpis?.available_copies ?? 0} tersedia`} />
          <MetricCard label="Sedang Dipinjam" value={kpis?.borrowed_copies ?? 0} sub={`${kpis?.loans_period ?? 0} transaksi periode`} />
          <MetricCard label="Anggota Aktif" value={kpis?.active_members ?? 0} sub={`${kpis?.visits_period ?? 0} kunjungan periode`} />
          <MetricCard
            label="Keterlambatan / Rusak"
            value={kpis?.overdue_loans ?? 0}
            sub={`${kpis?.damaged_or_lost_copies ?? 0} eksemplar rusak/hilang`}
            alert={(kpis?.overdue_loans ?? 0) > 0}
          />
        </div>
      )}

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl bg-white border border-slate-200 p-5 sm:p-6">
          <h3 className="text-sm font-semibold text-slate-900">Sebaran Eksemplar per Kategori</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Total koleksi per kategori beserta status tersedia dan sedang dipinjam
          </p>

          <div className="mt-5 space-y-3">
            {(!data || data.collectionByCategory.length === 0) ? (
              <p className="text-xs text-slate-500 py-8 text-center">Belum ada data koleksi.</p>
            ) : (
              data.collectionByCategory.slice(0, 8).map((row) => (
                <div key={row.category} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-700 truncate pr-2">{row.category}</span>
                    <span className="font-mono tabular-nums text-slate-600 shrink-0">
                      {row.copy_count} eks · {row.title_count} jdl · {row.available_count} tersedia ·{' '}
                      <span className={row.borrowed_count > 0 ? 'text-amber-700 font-semibold' : 'text-slate-500'}>
                        {row.borrowed_count} dipinjam
                      </span>
                    </span>
                  </div>
                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-emerald-700 rounded-full transition-all duration-300"
                      style={{ width: `${Math.max(4, Math.round((row.copy_count / maxCatCopy) * 100))}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-xl bg-white border border-slate-200 p-5 sm:p-6">
          <h3 className="text-sm font-semibold text-slate-900">Tren Sirkulasi & Kunjungan Periode</h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {startDate} s.d. {endDate}
          </p>

          <div className="mt-5">
            {(!data || (data.circulationTrend.length === 0 && data.visitTrend.length === 0)) ? (
              <p className="text-xs text-slate-500 py-8 text-center">
                Belum ada catatan transaksi atau kunjungan pada rentang tanggal ini.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center gap-4 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-2 rounded-sm bg-emerald-700 inline-block" /> Kunjungan
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-2 rounded-sm bg-amber-600 inline-block" /> Peminjaman
                  </span>
                </div>
                <div className="space-y-2.5 max-h-64 overflow-y-auto pr-1">
                  {Array.from(
                    new Set([
                      ...data.visitTrend.map((v) => v.date),
                      ...data.circulationTrend.map((c) => c.date),
                    ])
                  )
                    .sort()
                    .slice(-10)
                    .map((dt) => {
                      const vis = data.visitTrend.find((v) => v.date === dt)?.visitors_count || 0;
                      const ln = data.circulationTrend.find((c) => c.date === dt)?.loans_count || 0;
                      return (
                        <div key={dt} className="grid grid-cols-12 items-center gap-2 text-xs">
                          <span className="col-span-3 font-mono tabular-nums text-slate-600">{dt}</span>
                          <div className="col-span-7 space-y-1">
                            <div
                              className="h-2 bg-emerald-700 rounded-r"
                              style={{ width: `${vis > 0 ? Math.max(6, Math.round((vis / maxTrend) * 100)) : 0}%` }}
                            />
                            <div
                              className="h-2 bg-amber-600 rounded-r"
                              style={{ width: `${ln > 0 ? Math.max(6, Math.round((ln / maxTrend) * 100)) : 0}%` }}
                            />
                          </div>
                          <span className="col-span-2 text-right font-mono tabular-nums text-slate-700">
                            {vis}/{ln}
                          </span>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Overdue Attention Table + Quick Links */}
      <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900">Pinjaman Melewati Jatuh Tempo</h3>
          </div>
          {ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role) && (
            <button
              type="button"
              onClick={() => onNavigate('circulation')}
              className="text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1 whitespace-nowrap"
            >
              <span>Kelola di Sirkulasi</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {!data || data.recentOverdue.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            Tidak ada keterlambatan pengembalian saat ini.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Kode Transaksi</th>
                  <th className="px-4 py-3 font-medium">Anggota</th>
                  <th className="px-4 py-3 font-medium">No. Induk & Judul</th>
                  <th className="px-4 py-3 font-medium">Jatuh Tempo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.recentOverdue.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-800">{row.loan_code}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{row.member_name_snapshot}</div>
                      <div className="font-mono text-slate-500">{row.member_number_snapshot}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{row.title_snapshot}</div>
                      <div className="font-mono text-slate-500">{row.accession_number_snapshot}</div>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-red-700 font-medium">{row.due_date}</td>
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

function MetricCard({ label, value, sub, alert = false }: { label: string; value: number; sub: string; alert?: boolean }) {
  return (
    <div className="rounded-xl bg-white border border-slate-200 p-4 flex flex-col justify-between">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={`mt-2 text-2xl font-bold font-mono tabular-nums ${alert ? 'text-red-700' : 'text-slate-900'}`}>
        {value}
      </div>
      <div className="mt-1 text-xs text-slate-500 truncate">{sub}</div>
    </div>
  );
}
