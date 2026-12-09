import React, { useEffect, useState } from 'react';
import { FileCheck2, ClipboardList, Plus, CheckSquare } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser } from '../../shared/types.ts';
import { ROLE_PERMISSIONS } from '../../shared/types.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';
import { StockOpnamePage } from './StockOpnamePage.tsx';

interface AdminDocRow {
  id: number;
  doc_type: string;
  doc_number: string;
  doc_date: string;
  title: string;
  party_unit: string;
  summary: string;
  metadata_json: string;
  status: string;
  created_by: string;
  approved_by: string | null;
}

const DOC_TYPE_LABELS: Record<string, string> = {
  SURAT_MASUK: 'Surat Masuk',
  SURAT_KELUAR: 'Surat Keluar',
  NOTULEN: 'Notulen Rapat',
  PROGRAM_KERJA: 'Program Kerja Tahunan',
  SOP: 'Standar Operasional Prosedur (SOP)',
  USULAN_PENGADAAN: 'F-01 Usulan Pengadaan Koleksi',
  PENERIMAAN_KOLEKSI: 'F-02 Berita Acara Penerimaan',
  HIBAH: 'Berita Acara Hibah',
  PENGHAPUSAN: 'F-10 Berita Acara Penghapusan',
  PEMELIHARAAN: 'Catatan Pemeliharaan Ruang/Koleksi',
  CHECKLIST_RUANG: 'F-08 Checklist Kondisi Ruang',
  CHECKLIST_PENGELOLAAN: 'Checklist Pengelolaan (14 Butir)',
};

export function AdminDocsPage({ user }: { user: AuthUser }) {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'docs' | 'opname' | 'checklist'>('docs');
  const [docTypeFilter, setDocTypeFilter] = useState('');
  const [docs, setDocs] = useState<AdminDocRow[]>([]);

  const [newDocOpen, setNewDocOpen] = useState(false);
  const [dForm, setDForm] = useState({
    doc_type: 'SURAT_MASUK',
    doc_number: '',
    doc_date: new Date().toISOString().slice(0, 10),
    title: '',
    party_unit: '',
    summary: '',
  });

  const loadDocs = () => {
    const q = docTypeFilter ? `?doc_type=${encodeURIComponent(docTypeFilter)}` : '';
    apiRequest<{ docs: AdminDocRow[] }>(`/admin-docs${q}`).then((res) => setDocs(res.docs));
  };

  useEffect(() => {
    loadDocs();
    const onUpdated = () => {
      loadDocs();
    };
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, [docTypeFilter]);

  const handleCreateDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/admin-docs', { method: 'POST', json: dForm });
      showToast('Dokumen administrasi berhasil disimpan.');
      setNewDocOpen(false);
      loadDocs();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan dokumen.', 'error');
    }
  };

  const handleApproveDoc = async (id: number) => {
    try {
      await apiRequest(`/admin-docs/${id}`, { method: 'PATCH', json: { status: 'DISETUJUI' } });
      showToast('Dokumen disahkan.');
      loadDocs();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengesahkan.', 'error');
    }
  };

  const checklistDoc = docs.find((d) => d.doc_type === 'CHECKLIST_PENGELOLAAN');
  let checklistItems: Array<{ id: number; label: string; checked: boolean }> = [];
  if (checklistDoc) {
    try {
      checklistItems = JSON.parse(checklistDoc.metadata_json).items || [];
    } catch {
      checklistItems = [];
    }
  }

  const toggleChecklistItem = async (itemId: number) => {
    if (!checklistDoc || user.role === 'KEPALA_SEKOLAH') return;
    const next = checklistItems.map((it) => (it.id === itemId ? { ...it, checked: !it.checked } : it));
    await apiRequest(`/admin-docs/${checklistDoc.id}`, {
      method: 'PATCH',
      json: { metadata: { items: next } },
    });
    loadDocs();
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => setTab('docs')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
              tab === 'docs' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Arsip Surat, SOP & Formulir
          </button>
          <button
            type="button"
            onClick={() => setTab('opname')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
              tab === 'opname' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Stock Opname (SOP-07 & F-09)
          </button>
          <button
            type="button"
            onClick={() => setTab('checklist')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md ${
              tab === 'checklist' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Checklist Pengelolaan (14 Butir)
          </button>
        </div>

        {tab === 'docs' && ROLE_PERMISSIONS.canOperateCatalogAndCirculation(user.role) && (
          <button
            type="button"
            onClick={() => {
              setDForm({
                doc_type: 'SURAT_MASUK',
                doc_number: '',
                doc_date: new Date().toISOString().slice(0, 10),
                title: '',
                party_unit: '',
                summary: '',
              });
              setNewDocOpen(true);
            }}
            className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5 self-start"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Dokumen / Formulir</span>
          </button>
        )}
      </div>

      {tab === 'docs' && (
        <div className="space-y-4">
          <div className="rounded-xl bg-white border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
            <select
              value={docTypeFilter}
              onChange={(e) => setDocTypeFilter(e.target.value)}
              className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="">Semua Jenis Dokumen (Surat, SOP, Program Kerja, Formulir)</option>
              {Object.entries(DOC_TYPE_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lbl}
                </option>
              ))}
            </select>
            <a
              href="/assets/aistudio/Paket_Administrasi_Perpustakaan_Sekolah_d492a44e.pdf"
              target="_blank"
              rel="noreferrer"
              className="text-xs font-medium text-emerald-700 hover:underline inline-flex items-center gap-1"
            >
              <FileCheck2 className="w-4 h-4" />
              <span>Buka Dokumen Acuan Paket Administrasi v1.0 (PDF)</span>
            </a>
          </div>

          <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Jenis & Nomor</th>
                  <th className="px-4 py-3 font-medium">Tanggal</th>
                  <th className="px-4 py-3 font-medium">Judul / Perihal & Ringkasan</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {docs.map((d) => (
                  <tr key={d.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-800">{DOC_TYPE_LABELS[d.doc_type] || d.doc_type}</div>
                      <div className="font-mono text-slate-500">{d.doc_number || '-'}</div>
                    </td>
                    <td className="px-4 py-3 font-mono">{d.doc_date}</td>
                    <td className="px-4 py-3 max-w-md">
                      <div className="font-semibold text-slate-900">{d.title}</div>
                      <div className="text-slate-600 mt-0.5">{d.summary}</div>
                      {d.party_unit && <div className="text-slate-500 mt-0.5">Unit/Pihak: {d.party_unit}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={d.status} />
                      {d.approved_by && <div className="text-slate-500 mt-0.5">Oleh: {d.approved_by}</div>}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {d.status !== 'DISETUJUI' && ROLE_PERMISSIONS.canValidateReports(user.role) && (
                        <button
                          type="button"
                          onClick={() => handleApproveDoc(d.id)}
                          className="text-emerald-700 hover:underline font-medium"
                        >
                          Sahkan
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'opname' && <StockOpnamePage user={user} embedded />}

      {tab === 'checklist' && (
        <div className="rounded-xl bg-white border border-slate-200 p-6 space-y-4">
          <div className="flex items-center gap-2">
            <ClipboardList className="w-5 h-5 text-emerald-700" />
            <div>
              <h3 className="text-base font-bold text-slate-900">Checklist Pengelolaan Perpustakaan Sekolah (14 Butir)</h3>
              <p className="text-xs text-slate-500">
                Evaluasi kepatuhan dokumen dan operasional berdasarkan Paket Administrasi Perpustakaan v1.0.
              </p>
            </div>
          </div>
          <div className="divide-y divide-slate-100">
            {checklistItems.map((it) => (
              <label key={it.id} className="flex items-center gap-3 py-3 cursor-pointer hover:bg-slate-50/60 px-2 rounded">
                <input
                  type="checkbox"
                  checked={it.checked}
                  disabled={user.role === 'KEPALA_SEKOLAH'}
                  onChange={() => toggleChecklistItem(it.id)}
                  className="w-4 h-4 accent-emerald-700"
                />
                <span className={`text-sm ${it.checked ? 'text-slate-900 font-medium' : 'text-slate-600'}`}>
                  {it.id}. {it.label}
                </span>
                {it.checked && <CheckSquare className="w-4 h-4 text-emerald-700 ml-auto shrink-0" />}
              </label>
            ))}
          </div>
        </div>
      )}

      {/* New Admin Doc Modal */}
      {newDocOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleCreateDoc} className="w-full max-w-lg rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Catat Dokumen / Formulir Administrasi</h3>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Jenis Dokumen</label>
                  <select
                    value={dForm.doc_type}
                    onChange={(e) => setDForm({ ...dForm, doc_type: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {Object.entries(DOC_TYPE_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Tanggal</label>
                  <input
                    type="date"
                    value={dForm.doc_date}
                    onChange={(e) => setDForm({ ...dForm, doc_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Nomor Surat / Dokumen</label>
                  <input
                    value={dForm.doc_number}
                    onChange={(e) => setDForm({ ...dForm, doc_number: e.target.value })}
                    placeholder="mis. 012/PERPUS/2026"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Unit / Pengusul / Pihak</label>
                  <input
                    value={dForm.party_unit}
                    onChange={(e) => setDForm({ ...dForm, party_unit: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Judul / Perihal *</label>
                <input
                  required
                  value={dForm.title}
                  onChange={(e) => setDForm({ ...dForm, title: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Uraian / Hasil / Kondisi (F-01..F-10)</label>
                <textarea
                  rows={3}
                  value={dForm.summary}
                  onChange={(e) => setDForm({ ...dForm, summary: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setNewDocOpen(false)} className="px-4 py-2 text-xs border rounded-lg">
                Batal
              </button>
              <button type="submit" className="px-4 py-2 text-xs text-white bg-emerald-700 rounded-lg">
                Simpan Dokumen
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
