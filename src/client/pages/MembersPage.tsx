import React, { useEffect, useState } from 'react';
import { Plus, Upload, Download, Archive, Search } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser, Member, MemberType, SchoolClass } from '../../shared/types.ts';
import { ROLE_PERMISSIONS, sortSchoolClasses } from '../../shared/types.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { useToast } from '../components/ToastContext.tsx';
import {
  downloadMembersTemplate,
  exportToCsv,
  exportToXlsx,
  parseSpreadsheetFile,
} from '../utils/exportUtils.ts';

export function MembersPage({ user }: { user: AuthUser }) {
  const { showToast } = useToast();
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [genderFilter, setGenderFilter] = useState('');
  const [memberTypeFilter, setMemberTypeFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [page, setPage] = useState(1);

  const [members, setMembers] = useState<Member[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);

  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [memberTypes, setMemberTypes] = useState<MemberType[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Member | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Member | null>(null);

  const [form, setForm] = useState({
    member_number: '',
    full_name: '',
    gender: '' as '' | 'L' | 'P',
    student_emp_id: '',
    member_type_id: '',
    class_id: '',
    entry_year: String(new Date().getFullYear()),
    status: 'AKTIF',
    registered_at: new Date().toISOString().slice(0, 10),
    notes: '',
  });

  useEffect(() => {
    apiRequest<{ classes: SchoolClass[]; member_types: MemberType[] }>('/master/all')
      .then((res) => {
        setClasses(sortSchoolClasses(res.classes));
        setMemberTypes(res.member_types);
      })
      .catch(() => {});
  }, []);

  const fetchMembers = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (statusFilter) params.set('status', statusFilter);
    if (genderFilter) params.set('gender', genderFilter);
    if (memberTypeFilter) params.set('member_type_id', memberTypeFilter);
    if (classFilter) params.set('class_id', classFilter);
    params.set('page', String(page));
    params.set('limit', '25');

    apiRequest<{ items: Member[]; total: number; totalPages: number }>(`/members?${params.toString()}`)
      .then((res) => {
        setMembers(res.items);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchMembers();
    const onUpdated = () => fetchMembers();
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, [q, statusFilter, genderFilter, memberTypeFilter, classFilter, page]);

  const openNew = () => {
    setEditing(null);
    setForm({
      member_number: '',
      full_name: '',
      gender: '',
      student_emp_id: '',
      member_type_id: memberTypes[0]?.id ? String(memberTypes[0].id) : '',
      class_id: classes[0]?.id ? String(classes[0].id) : '',
      entry_year: String(new Date().getFullYear()),
      status: 'AKTIF',
      registered_at: new Date().toISOString().slice(0, 10),
      notes: '',
    });
    setModalOpen(true);
  };

  const openEdit = (m: Member) => {
    setEditing(m);
    setForm({
      member_number: m.member_number,
      full_name: m.full_name,
      gender: m.gender || '',
      student_emp_id: m.student_emp_id,
      member_type_id: String(m.member_type_id),
      class_id: m.class_id ? String(m.class_id) : '',
      entry_year: m.entry_year,
      status: m.status,
      registered_at: m.registered_at,
      notes: m.notes,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        ...form,
        member_type_id: Number(form.member_type_id),
        class_id: form.class_id ? Number(form.class_id) : null,
      };
      if (editing) {
        await apiRequest(`/members/${editing.id}`, { method: 'PUT', json: payload });
        showToast('Data anggota berhasil diperbarui.');
      } else {
        await apiRequest('/members', { method: 'POST', json: payload });
        showToast('Anggota baru berhasil didaftarkan.');
      }
      setModalOpen(false);
      fetchMembers();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan anggota.', 'error');
    }
  };

  const handleArchive = async () => {
    if (!archiveTarget) return;
    try {
      await apiRequest(`/members/${archiveTarget.id}/archive`, { method: 'POST' });
      showToast('Anggota berhasil diarsipkan.');
      setArchiveTarget(null);
      fetchMembers();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengarsipkan anggota.', 'error');
    }
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rows = await parseSpreadsheetFile(file);
      const res = await apiRequest<{ imported: number; errors: Array<{ row: number; message: string }> }>('/members/import', {
        method: 'POST',
        json: { rows },
      });
      showToast(
        `Impor anggota selesai: ${res.imported} anggota baru ditambahkan${
          res.errors.length > 0 ? ` (${res.errors.length} baris dilewati)` : ''
        }.`
      );
      fetchMembers();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengimpor anggota.', 'error');
    }
  };

  const handleExportLimited = async (fmt: 'csv' | 'xlsx') => {
    // Limited export: omits unnecessary personal details
    const res = await apiRequest<{ items: Member[] }>('/members?limit=200&page=1');
    const headers = ['Nomor Anggota', 'Nama', 'Jenis Kelamin (L/P)', 'Kelas/Jabatan', 'Jenis Anggota', 'Tahun Masuk', 'Status', 'Tanggal Daftar'];
    const rows = res.items.map((m) => [
      m.member_number,
      m.full_name,
      m.gender || '-',
      m.class_name || '-',
      m.member_type_name || '-',
      m.entry_year,
      m.status,
      m.registered_at,
    ]);
    if (fmt === 'csv') exportToCsv('daftar-anggota-terbatas.csv', headers, rows, 'Daftar Anggota Terbatas');
    else exportToXlsx('daftar-anggota-terbatas.xlsx', 'Anggota', headers, rows, 'Daftar Anggota Terbatas');
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">Data Anggota Perpustakaan (F-03)</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Prinsip minimalisasi data: hanya mencatat identitas operasional tanpa alamat rumah, tanggal lahir, atau telepon pribadi.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => downloadMembersTemplate('xlsx')}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Template XLSX</span>
          </button>
          <label className="cursor-pointer px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5">
            <Upload className="w-3.5 h-3.5" />
            <span>Impor CSV/XLSX</span>
            <input type="file" accept=".csv,.xlsx,.xls" onChange={handleImport} className="hidden" />
          </label>
          <button
            type="button"
            onClick={() => handleExportLimited('xlsx')}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Ekspor Terbatas</span>
          </button>
          <button
            type="button"
            onClick={openNew}
            className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>Daftar Anggota</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl bg-white border border-slate-200 p-4 grid grid-cols-1 md:grid-cols-6 gap-3">
        <div className="md:col-span-2 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Cari nomor anggota, nama, atau NIS/NISN/NIP..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
        <select
          value={memberTypeFilter}
          onChange={(e) => {
            setMemberTypeFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          aria-label="Filter jenis anggota"
        >
          <option value="">Semua Jenis Anggota</option>
          {memberTypes.map((mt) => (
            <option key={mt.id} value={mt.id}>
              {mt.code} · {mt.name.split(' (')[0]}
            </option>
          ))}
        </select>
        <select
          value={classFilter}
          onChange={(e) => {
            setClassFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Kelas / Kategori</option>
          {classes.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select
          value={genderFilter}
          onChange={(e) => {
            setGenderFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          aria-label="Filter jenis kelamin"
        >
          <option value="">Semua JK (L/P)</option>
          <option value="L">L — Laki-laki</option>
          <option value="P">P — Perempuan</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
        >
          <option value="">Semua Status</option>
          <option value="AKTIF">Aktif</option>
          <option value="NONAKTIF">Nonaktif</option>
          <option value="LULUS_PINDAH">Lulus / Pindah</option>
        </select>
      </div>

      {/* Table */}
      <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Memuat data anggota...</div>
        ) : members.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">Belum ada anggota terdaftar.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Nomor Anggota</th>
                  <th className="px-4 py-3 font-medium">Nama Lengkap</th>
                  <th className="px-4 py-3 font-medium">JK (L/P)</th>
                  <th className="px-4 py-3 font-medium">Kelas / Jenis</th>
                  <th className="px-4 py-3 font-medium">Pinjaman Aktif</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {members.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">{m.member_number}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900 text-sm">{m.full_name}</div>
                      {m.student_emp_id && <div className="font-mono text-slate-500">ID: {m.student_emp_id}</div>}
                    </td>
                    <td className="px-4 py-3">
                      {m.gender === 'L' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 font-semibold">
                          L <span className="font-normal text-sky-700 hidden sm:inline">· Laki-laki</span>
                        </span>
                      ) : m.gender === 'P' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 font-semibold">
                          P <span className="font-normal text-rose-700 hidden sm:inline">· Perempuan</span>
                        </span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      <div>{m.class_name || '-'}</div>
                      <div className="text-slate-500">{m.member_type_name}</div>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-slate-800">{m.active_loans_count ?? 0}</td>
                    <td className="px-4 py-3">
                      <StatusText status={m.status} />
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap space-x-3">
                      <button type="button" onClick={() => openEdit(m)} className="text-emerald-700 hover:underline font-medium">
                        Ubah
                      </button>
                      {ROLE_PERMISSIONS.canArchiveCriticalData(user.role) && (
                        <button
                          type="button"
                          onClick={() => setArchiveTarget(m)}
                          className="text-red-600 hover:text-red-800 inline-flex items-center"
                          aria-label="Arsipkan anggota"
                        >
                          <Archive className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>Total {total} anggota</span>
            <div className="space-x-2">
              <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="px-3 py-1 border rounded">
                Sebelumnya
              </button>
              <button disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)} className="px-3 py-1 border rounded">
                Berikutnya
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add/Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleSave} className="w-full max-w-lg rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">{editing ? 'Ubah Data Anggota' : 'Pendaftaran Anggota Baru'}</h3>
              <button type="button" onClick={() => setModalOpen(false)} className="text-xs text-slate-500">
                Tutup
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nomor Anggota Unik *</label>
                <input
                  required
                  disabled={Boolean(editing)}
                  value={form.member_number}
                  onChange={(e) => setForm({ ...form, member_number: e.target.value })}
                  placeholder="mis. ANG-2026-0001"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">NIS / NISN / NIP (Opsional)</label>
                <input
                  value={form.student_emp_id}
                  onChange={(e) => setForm({ ...form, student_emp_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nama Lengkap *</label>
                <input
                  required
                  value={form.full_name}
                  onChange={(e) => setForm({ ...form, full_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Jenis Kelamin (L / P) *</label>
                <select
                  required={!editing}
                  value={form.gender}
                  onChange={(e) => setForm({ ...form, gender: e.target.value as '' | 'L' | 'P' })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Pilih (L / P) --</option>
                  <option value="L">L — Laki-laki</option>
                  <option value="P">P — Perempuan</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Jenis Anggota *</label>
                <select
                  required
                  value={form.member_type_id}
                  onChange={(e) => setForm({ ...form, member_type_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {memberTypes.map((mt) => (
                    <option key={mt.id} value={mt.id}>
                      {mt.code} · {mt.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Kelas / Jabatan</label>
                <select
                  value={form.class_id}
                  onChange={(e) => setForm({ ...form, class_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Pilih --</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tahun Masuk</label>
                <input
                  value={form.entry_year}
                  onChange={(e) => setForm({ ...form, entry_year: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Status</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="AKTIF">Aktif</option>
                  <option value="NONAKTIF">Nonaktif</option>
                  <option value="LULUS_PINDAH">Lulus / Pindah</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 text-xs border rounded-lg">
                Batal
              </button>
              <button type="submit" className="px-4 py-2 text-xs text-white bg-emerald-700 rounded-lg hover:bg-emerald-800">
                Simpan Anggota
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={Boolean(archiveTarget)}
        title="Arsipkan Anggota?"
        description={`Anggota "${archiveTarget?.full_name}" (${archiveTarget?.member_number}) akan dinonaktifkan dan diarsipkan tanpa menghapus histori sirkulasi yang pernah terjadi.`}
        confirmLabel="Arsipkan"
        destructive
        onConfirm={handleArchive}
        onCancel={() => setArchiveTarget(null)}
      />
    </div>
  );
}
