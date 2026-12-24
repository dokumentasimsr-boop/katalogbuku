import React, { useEffect, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type {
  AcademicYear,
  AcquisitionSource,
  AuthUser,
  Category,
  MemberType,
  Rack,
  SchoolClass,
} from '../../shared/types.ts';
import { ROLE_PERMISSIONS, sortSchoolClasses } from '../../shared/types.ts';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';

export function MasterDataPage({ user }: { user: AuthUser }) {
  const { showToast } = useToast();
  const canEditPolicy = ROLE_PERMISSIONS.canManagePolicy(user.role);
  const canManageClasses = ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role);

  const [years, setYears] = useState<AcademicYear[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [sources, setSources] = useState<AcquisitionSource[]>([]);
  const [memberTypes, setMemberTypes] = useState<MemberType[]>([]);

  const [newClass, setNewClass] = useState({ name: '', level: 'Kelas VII' });
  const [deleteClassTarget, setDeleteClassTarget] = useState<SchoolClass | null>(null);
  const [deletingClass, setDeletingClass] = useState(false);
  const [newCat, setNewCat] = useState({ code: '', name: '', ddc_prefix: '' });
  const [newRack, setNewRack] = useState({ code: '', name: '', location_detail: '' });
  const [newYear, setNewYear] = useState({ name: '', start_date: '', end_date: '' });
  const [newMemberType, setNewMemberType] = useState({
    code: '',
    name: '',
    max_loans: '2',
    loan_days: '7',
    max_extensions: '1',
    can_borrow_reference: false,
  });

  const loadMaster = () => {
    apiRequest<{
      academic_years: AcademicYear[];
      classes: SchoolClass[];
      categories: Category[];
      racks: Rack[];
      acquisition_sources: AcquisitionSource[];
      member_types: MemberType[];
    }>('/master/all').then((res) => {
      setYears(res.academic_years);
      setClasses(sortSchoolClasses(res.classes));
      setCategories(res.categories);
      setRacks(res.racks);
      setSources(res.acquisition_sources);
      setMemberTypes(res.member_types);
    });
  };

  useEffect(() => {
    loadMaster();
    const onUpdated = () => loadMaster();
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  const addClass = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/master/classes', { method: 'POST', json: newClass });
      showToast('Kelas baru ditambahkan.');
      setNewClass({ name: '', level: 'Kelas VII' });
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah kelas.', 'error');
    }
  };

  const confirmDeleteClass = async () => {
    if (!deleteClassTarget) return;
    setDeletingClass(true);
    try {
      const res = await apiRequest<{
        ok: boolean;
        deletedId: number;
        name: string;
        sheetsSync?: { connected: boolean; synced: boolean; queued: boolean; background?: boolean };
      }>(`/master/classes/${deleteClassTarget.id}`, { method: 'DELETE' });
      if (res.sheetsSync?.connected) {
        window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed'));
      }
      window.dispatchEvent(new CustomEvent('sipus:data-updated', { detail: { source: 'master-class-delete' } }));
      if (res.sheetsSync?.synced) {
        showToast(`Kelas "${deleteClassTarget.name}" dihapus dan disinkronkan ke Spreadsheet.`);
      } else if (res.sheetsSync?.background) {
        showToast(`Kelas "${deleteClassTarget.name}" dihapus. Spreadsheet diperbarui otomatis di latar belakang.`);
      } else {
        showToast(`Kelas "${deleteClassTarget.name}" dihapus.`);
      }
      setDeleteClassTarget(null);
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menghapus kelas.', 'error');
      setDeleteClassTarget(null);
    } finally {
      setDeletingClass(false);
    }
  };

  const addCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/master/categories', { method: 'POST', json: newCat });
      showToast('Kategori baru ditambahkan.');
      setNewCat({ code: '', name: '', ddc_prefix: '' });
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah kategori.', 'error');
    }
  };

  const addRack = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{
        id: number;
        sheetsSync?: { connected: boolean; synced: boolean; queued: boolean; reason?: string };
      }>('/master/racks', { method: 'POST', json: newRack });
      if (res.sheetsSync?.connected) {
        window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed'));
      }
      if (res.sheetsSync?.synced) {
        showToast('Rak koleksi baru ditambahkan dan tersimpan otomatis ke Spreadsheet.');
      } else {
        showToast('Rak koleksi baru ditambahkan.');
      }
      setNewRack({ code: '', name: '', location_detail: '' });
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah rak.', 'error');
    }
  };

  const addYear = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{
        id: number;
        sheetsSync?: { connected: boolean; synced: boolean; queued: boolean; reason?: string };
      }>('/master/academic-years', { method: 'POST', json: { ...newYear, is_active: true } });
      if (res.sheetsSync?.connected) {
        window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed'));
      }
      window.dispatchEvent(new CustomEvent('sipus:data-updated'));
      if (res.sheetsSync?.synced) {
        showToast('Tahun pelajaran ditambahkan, diaktifkan, dan tersimpan otomatis ke Spreadsheet.');
      } else {
        showToast('Tahun pelajaran ditambahkan dan diaktifkan.');
      }
      setNewYear({ name: '', start_date: '', end_date: '' });
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah tahun pelajaran.', 'error');
    }
  };

  const activateYear = async (year: AcademicYear) => {
    try {
      const res = await apiRequest<{
        ok: boolean;
        sheetsSync?: { connected: boolean; synced: boolean; queued: boolean; reason?: string };
      }>(`/master/academic-years/${year.id}/activate`, { method: 'PATCH' });
      if (res.sheetsSync?.connected) {
        window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed'));
      }
      window.dispatchEvent(new CustomEvent('sipus:data-updated'));
      if (res.sheetsSync?.synced) {
        showToast(`Tahun pelajaran ${year.name} diaktifkan & disinkronkan ke Spreadsheet.`);
      } else {
        showToast(`Tahun pelajaran ${year.name} diaktifkan sebagai acuan laporan.`);
      }
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengaktifkan tahun pelajaran.', 'error');
    }
  };

  const updateMemberTypeRule = async (mt: MemberType) => {
    try {
      await apiRequest(`/master/member-types/${mt.id}`, { method: 'PUT', json: mt });
      showToast(`Aturan sirkulasi untuk ${mt.code} disimpan.`);
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan aturan.', 'error');
    }
  };

  const addMemberType = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/master/member-types', {
        method: 'POST',
        json: {
          code: newMemberType.code,
          name: newMemberType.name,
          max_loans: Number(newMemberType.max_loans) || 2,
          loan_days: Number(newMemberType.loan_days) || 7,
          max_extensions: Number(newMemberType.max_extensions) || 1,
          extension_days: Number(newMemberType.loan_days) || 7,
          can_borrow_reference: newMemberType.can_borrow_reference,
        },
      });
      showToast('Jenis anggota baru ditambahkan.');
      setNewMemberType({
        code: '',
        name: '',
        max_loans: '2',
        loan_days: '7',
        max_extensions: '1',
        can_borrow_reference: false,
      });
      loadMaster();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah jenis anggota.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      {/* Aturan Sirkulasi per Jenis Anggota */}
      <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">Aturan Sirkulasi & Jenis Anggota</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Parameter kebijakan pinjam yang dapat disesuaikan Kepala Perpustakaan sesuai keputusan sekolah.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-3 py-2.5 font-medium">Kode</th>
                <th className="px-3 py-2.5 font-medium">Nama Jenis</th>
                <th className="px-3 py-2.5 font-medium">Maks Pinjam</th>
                <th className="px-3 py-2.5 font-medium">Lama (Hari)</th>
                <th className="px-3 py-2.5 font-medium">Maks Perpanjang</th>
                <th className="px-3 py-2.5 font-medium">Pinjam Referensi</th>
                {canEditPolicy && <th className="px-3 py-2.5 font-medium text-right">Simpan</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {memberTypes.map((mt, idx) => (
                <tr key={mt.id}>
                  <td className="px-3 py-2.5 font-mono font-semibold">{mt.code}</td>
                  <td className="px-3 py-2.5">
                    <input
                      disabled={!canEditPolicy}
                      value={mt.name}
                      onChange={(e) => {
                        const copy = [...memberTypes];
                        copy[idx] = { ...mt, name: e.target.value };
                        setMemberTypes(copy);
                      }}
                      className="w-full px-2 py-1 border border-slate-300 rounded disabled:bg-slate-50"
                    />
                  </td>
                  <td className="px-3 py-2.5">
                    <input
                      type="number"
                      min="1"
                      disabled={!canEditPolicy}
                      value={mt.max_loans}
                      onChange={(e) => {
                        const copy = [...memberTypes];
                        copy[idx] = { ...mt, max_loans: Number(e.target.value) };
                        setMemberTypes(copy);
                      }}
                      className="w-16 px-2 py-1 border border-slate-300 rounded font-mono disabled:bg-slate-50"
                    />
                  </td>
                  <td className="px-3 py-2.5">
                    <input
                      type="number"
                      min="1"
                      disabled={!canEditPolicy}
                      value={mt.loan_days}
                      onChange={(e) => {
                        const copy = [...memberTypes];
                        copy[idx] = { ...mt, loan_days: Number(e.target.value) };
                        setMemberTypes(copy);
                      }}
                      className="w-16 px-2 py-1 border border-slate-300 rounded font-mono disabled:bg-slate-50"
                    />
                  </td>
                  <td className="px-3 py-2.5">
                    <input
                      type="number"
                      min="0"
                      disabled={!canEditPolicy}
                      value={mt.max_extensions}
                      onChange={(e) => {
                        const copy = [...memberTypes];
                        copy[idx] = { ...mt, max_extensions: Number(e.target.value) };
                        setMemberTypes(copy);
                      }}
                      className="w-16 px-2 py-1 border border-slate-300 rounded font-mono disabled:bg-slate-50"
                    />
                  </td>
                  <td className="px-3 py-2.5">
                    <input
                      type="checkbox"
                      disabled={!canEditPolicy}
                      checked={mt.can_borrow_reference === 1}
                      onChange={(e) => {
                        const copy = [...memberTypes];
                        copy[idx] = { ...mt, can_borrow_reference: e.target.checked ? 1 : 0 };
                        setMemberTypes(copy);
                      }}
                    />
                  </td>
                  {canEditPolicy && (
                    <td className="px-3 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => updateMemberTypeRule(mt)}
                        className="px-3 py-1 bg-emerald-700 text-white rounded hover:bg-emerald-800"
                      >
                        Simpan
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {canEditPolicy && (
          <form onSubmit={addMemberType} className="pt-3 border-t border-slate-100 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end text-xs">
            <div className="md:col-span-2">
              <label className="block text-slate-600 mb-1">Kode Jenis *</label>
              <input
                required
                placeholder="mis. ALUMNI"
                value={newMemberType.code}
                onChange={(e) => setNewMemberType({ ...newMemberType, code: e.target.value })}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono uppercase"
              />
            </div>
            <div className="md:col-span-4">
              <label className="block text-slate-600 mb-1">Nama Jenis Anggota *</label>
              <input
                required
                placeholder="mis. Alumni / Wali Murid"
                value={newMemberType.name}
                onChange={(e) => setNewMemberType({ ...newMemberType, name: e.target.value })}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
              />
            </div>
            <div className="md:col-span-1">
              <label className="block text-slate-600 mb-1">Maks</label>
              <input
                type="number"
                min={1}
                value={newMemberType.max_loans}
                onChange={(e) => setNewMemberType({ ...newMemberType, max_loans: e.target.value })}
                className="w-full px-2 py-1.5 border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div className="md:col-span-1">
              <label className="block text-slate-600 mb-1">Hari</label>
              <input
                type="number"
                min={1}
                value={newMemberType.loan_days}
                onChange={(e) => setNewMemberType({ ...newMemberType, loan_days: e.target.value })}
                className="w-full px-2 py-1.5 border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div className="md:col-span-2 flex items-center gap-2 pb-1.5">
              <input
                id="new-mt-ref"
                type="checkbox"
                checked={newMemberType.can_borrow_reference}
                onChange={(e) => setNewMemberType({ ...newMemberType, can_borrow_reference: e.target.checked })}
              />
              <label htmlFor="new-mt-ref" className="text-slate-700">Pinjam Referensi</label>
            </div>
            <div className="md:col-span-2">
              <button
                type="submit"
                className="w-full px-3 py-1.5 bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 inline-flex items-center justify-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Tambah Jenis</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Grid Master: Tahun Pelajaran, Kelas, Kategori, Rak */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Tahun Pelajaran */}
        <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Tahun Pelajaran</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Tahun pelajaran yang dipilih aktif menjadi acuan periode utama laporan dan sinkronisasi spreadsheet.
            </p>
          </div>
          {canEditPolicy && (
            <form onSubmit={addYear} className="grid grid-cols-4 gap-2 text-xs">
              <input
                required
                placeholder="2027/2028"
                value={newYear.name}
                onChange={(e) => setNewYear({ ...newYear, name: e.target.value })}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
              />
              <input
                type="date"
                required
                value={newYear.start_date}
                onChange={(e) => setNewYear({ ...newYear, start_date: e.target.value })}
                className="px-2 py-1.5 border border-slate-300 rounded-lg font-mono"
              />
              <input
                type="date"
                required
                value={newYear.end_date}
                onChange={(e) => setNewYear({ ...newYear, end_date: e.target.value })}
                className="px-2 py-1.5 border border-slate-300 rounded-lg font-mono"
              />
              <button type="submit" className="px-3 py-1.5 bg-emerald-700 text-white rounded-lg inline-flex items-center justify-center gap-1">
                <Plus className="w-3.5 h-3.5" /> Tambah
              </button>
            </form>
          )}
          <div className="divide-y divide-slate-100 text-xs">
            {years.map((y) => (
              <div key={y.id} className="py-2 flex items-center justify-between gap-2">
                <div>
                  <span className="font-mono font-semibold text-slate-900">{y.name}</span>
                  <span className="text-slate-500 ml-2">
                    ({y.start_date} s.d. {y.end_date})
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusText status={y.is_active ? 'AKTIF' : 'NONAKTIF'} />
                  {canEditPolicy && !y.is_active && (
                    <button
                      type="button"
                      onClick={() => activateYear(y)}
                      className="px-2.5 py-1 text-[11px] font-medium bg-emerald-700 text-white rounded hover:bg-emerald-800"
                    >
                      Pilih Aktif
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Kelas */}
        <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">Daftar Kelas / Rombel</h3>
          <form onSubmit={addClass} className="flex gap-2 text-xs">
            <input
              required
              placeholder="Nama Kelas (mis. VII-C)"
              value={newClass.name}
              onChange={(e) => setNewClass({ ...newClass, name: e.target.value })}
              className="flex-1 px-3 py-1.5 border border-slate-300 rounded-lg"
            />
            <input
              placeholder="Tingkat"
              value={newClass.level}
              onChange={(e) => setNewClass({ ...newClass, level: e.target.value })}
              className="w-28 px-3 py-1.5 border border-slate-300 rounded-lg"
            />
            <button type="submit" className="px-3 py-1.5 bg-emerald-700 text-white rounded-lg">
              Tambah
            </button>
          </form>
          <div className="flex flex-wrap gap-2 text-xs">
            {classes.map((c) => (
              <span
                key={c.id}
                className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 bg-slate-100 text-slate-800 rounded-md font-medium"
              >
                <span>{c.name}</span>
                {canManageClasses && (
                  <button
                    type="button"
                    onClick={() => setDeleteClassTarget(c)}
                    aria-label={`Hapus kelas ${c.name}`}
                    title={`Hapus kelas ${c.name}`}
                    className="p-0.5 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </span>
            ))}
            {classes.length === 0 && (
              <p className="text-slate-500">Belum ada kelas/rombel terdaftar.</p>
            )}
          </div>
        </div>

        {/* Kategori / Subjek */}
        <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">Kategori & Klasifikasi DDC</h3>
          <form onSubmit={addCategory} className="grid grid-cols-4 gap-2 text-xs">
            <input
              required
              placeholder="Kode"
              value={newCat.code}
              onChange={(e) => setNewCat({ ...newCat, code: e.target.value })}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
            />
            <input
              required
              placeholder="Nama Kategori"
              value={newCat.name}
              onChange={(e) => setNewCat({ ...newCat, name: e.target.value })}
              className="col-span-2 px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
            <button type="submit" className="px-3 py-1.5 bg-emerald-700 text-white rounded-lg">
              Tambah
            </button>
          </form>
          <div className="divide-y divide-slate-100 text-xs max-h-48 overflow-y-auto">
            {categories.map((c) => (
              <div key={c.id} className="py-2 flex justify-between">
                <span className="font-medium text-slate-800">
                  <span className="font-mono text-slate-500 mr-2">{c.code}</span>
                  {c.name}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Lokasi Rak & Sumber */}
        <div className="rounded-xl bg-white border border-slate-200 p-5 space-y-4">
          <h3 className="text-sm font-bold text-slate-900">Lokasi Rak & Sumber Perolehan</h3>
          <form onSubmit={addRack} className="grid grid-cols-4 gap-2 text-xs">
            <input
              required
              placeholder="Kode Rak"
              value={newRack.code}
              onChange={(e) => setNewRack({ ...newRack, code: e.target.value })}
              className="px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
            />
            <input
              required
              placeholder="Nama Rak"
              value={newRack.name}
              onChange={(e) => setNewRack({ ...newRack, name: e.target.value })}
              className="col-span-2 px-2.5 py-1.5 border border-slate-300 rounded-lg"
            />
            <button type="submit" className="px-3 py-1.5 bg-emerald-700 text-white rounded-lg">
              Tambah
            </button>
          </form>
          <div className="divide-y divide-slate-100 text-xs max-h-36 overflow-y-auto">
            {racks.map((r) => (
              <div key={r.id} className="py-1.5">
                <span className="font-mono font-semibold text-slate-800">{r.code}</span> · {r.name}
              </div>
            ))}
          </div>
          <div className="pt-2 border-t border-slate-100 text-xs text-slate-600">
            Sumber Perolehan aktif: {sources.map((s) => s.name).join(' · ')}
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(deleteClassTarget)}
        title="Hapus Kelas / Rombel"
        description={
          deleteClassTarget
            ? `Yakin ingin menghapus kelas "${deleteClassTarget.name}" dari daftar? Riwayat kunjungan lama tetap tersimpan.`
            : ''
        }
        confirmLabel="Hapus Kelas"
        cancelLabel="Batal"
        destructive
        loading={deletingClass}
        onConfirm={confirmDeleteClass}
        onCancel={() => {
          if (!deletingClass) setDeleteClassTarget(null);
        }}
      />
    </div>
  );
}
