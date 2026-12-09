import React, { useEffect, useState } from 'react';
import { Plus, Wrench } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';

interface AssetRow {
  id: number;
  asset_code: string;
  name: string;
  category: string;
  location: string;
  acquired_date: string;
  condition: string;
  funding_source: string;
  notes: string;
}

interface MaintenanceRow {
  id: number;
  asset_code: string;
  asset_name: string;
  log_date: string;
  log_type: string;
  description: string;
  impact_risk: string;
  temp_action: string;
  reported_by: string;
  status: string;
}

export function InventoryPage() {
  const { showToast } = useToast();
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [maintenance, setMaintenance] = useState<MaintenanceRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [assetModal, setAssetModal] = useState(false);
  const [maintAsset, setMaintAsset] = useState<AssetRow | null>(null);

  const [aForm, setAForm] = useState({
    asset_code: '',
    name: '',
    category: 'Perabot',
    location: 'Ruang Baca Utama',
    acquired_date: new Date().toISOString().slice(0, 10),
    condition: 'BAIK',
    funding_source: 'Dana BOS',
    notes: '',
  });

  const [mForm, setMForm] = useState({
    log_type: 'PEMELIHARAAN',
    log_date: new Date().toISOString().slice(0, 10),
    description: '',
    impact_risk: '',
    temp_action: '',
    cost: '0',
    status: 'SELESAI',
  });

  const loadData = () => {
    setLoading(true);
    apiRequest<{ assets: AssetRow[]; maintenance: MaintenanceRow[] }>('/inventory/assets')
      .then((res) => {
        setAssets(res.assets);
        setMaintenance(res.maintenance);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
    const onUpdated = () => loadData();
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  const handleAddAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/inventory/assets', { method: 'POST', json: aForm });
      showToast('Aset sarana berhasil ditambahkan.');
      setAssetModal(false);
      loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah aset.', 'error');
    }
  };

  const handleAddMaintenance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!maintAsset) return;
    try {
      await apiRequest('/inventory/maintenance', {
        method: 'POST',
        json: {
          asset_id: maintAsset.id,
          ...mForm,
          cost: Number(mForm.cost) || 0,
        },
      });
      showToast('Riwayat pemeliharaan/kerusakan (F-05) berhasil dicatat.');
      setMaintAsset(null);
      loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mencatat riwayat.', 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 flex items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">Inventaris Sarana & Prasarana Perpustakaan</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Pencatatan kode aset, kondisi ruang/perabot/TIK, serta formulir kerusakan/perbaikan sarana (F-05).
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setAForm({
              asset_code: '',
              name: '',
              category: 'Perabot',
              location: 'Ruang Baca Utama',
              acquired_date: new Date().toISOString().slice(0, 10),
              condition: 'BAIK',
              funding_source: 'Dana BOS',
              notes: '',
            });
            setAssetModal(true);
          }}
          className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5 whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>Tambah Aset</span>
        </button>
      </div>

      <div className="rounded-xl bg-white border border-slate-200 overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-500">Memuat data sarana...</div>
        ) : assets.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">Belum ada aset sarana tercatat.</div>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-3 font-medium">Kode Aset</th>
                <th className="px-4 py-3 font-medium">Nama Barang & Kategori</th>
                <th className="px-4 py-3 font-medium">Lokasi & Sumber Dana</th>
                <th className="px-4 py-3 font-medium">Tanggal Perolehan</th>
                <th className="px-4 py-3 font-medium">Kondisi</th>
                <th className="px-4 py-3 font-medium text-right">Pemeliharaan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {assets.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900">{a.asset_code}</td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-900">{a.name}</div>
                    <div className="text-slate-500">{a.category}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-700">
                    <div>{a.location || '-'}</div>
                    <div className="text-slate-500">{a.funding_source || '-'}</div>
                  </td>
                  <td className="px-4 py-3 font-mono">{a.acquired_date || '-'}</td>
                  <td className="px-4 py-3">
                    <StatusText status={a.condition} />
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setMaintAsset(a);
                        setMForm({
                          log_type: 'PEMELIHARAAN',
                          log_date: new Date().toISOString().slice(0, 10),
                          description: '',
                          impact_risk: '',
                          temp_action: '',
                          cost: '0',
                          status: 'SELESAI',
                        });
                      }}
                      className="text-emerald-700 hover:underline font-medium inline-flex items-center gap-1"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>Catat Log / F-05</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Maintenance History */}
      <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
          Riwayat Pemeliharaan & Usulan Perbaikan (F-05)
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="px-4 py-2.5 font-medium">Tanggal</th>
                <th className="px-4 py-2.5 font-medium">Aset</th>
                <th className="px-4 py-2.5 font-medium">Jenis</th>
                <th className="px-4 py-2.5 font-medium">Uraian & Tindak Lanjut</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {maintenance.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                    Belum ada riwayat pemeliharaan.
                  </td>
                </tr>
              ) : (
                maintenance.map((m) => (
                  <tr key={m.id}>
                    <td className="px-4 py-2.5 font-mono">{m.log_date}</td>
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-slate-900">{m.asset_name}</div>
                      <div className="font-mono text-slate-500">{m.asset_code}</div>
                    </td>
                    <td className="px-4 py-2.5">{m.log_type}</td>
                    <td className="px-4 py-2.5 text-slate-700">
                      <div>{m.description}</div>
                      {m.temp_action && <div className="text-slate-500">Tindakan sementara: {m.temp_action}</div>}
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusText status={m.status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Asset Modal */}
      {assetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleAddAsset} className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Tambah Aset Sarana</h3>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Kode Aset *</label>
                  <input
                    required
                    value={aForm.asset_code}
                    onChange={(e) => setAForm({ ...aForm, asset_code: e.target.value })}
                    placeholder="INV-2026-001"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Kategori *</label>
                  <input
                    required
                    value={aForm.category}
                    onChange={(e) => setAForm({ ...aForm, category: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Nama Barang *</label>
                <input
                  required
                  value={aForm.name}
                  onChange={(e) => setAForm({ ...aForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Lokasi</label>
                  <input
                    value={aForm.location}
                    onChange={(e) => setAForm({ ...aForm, location: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Sumber Dana</label>
                  <input
                    value={aForm.funding_source}
                    onChange={(e) => setAForm({ ...aForm, funding_source: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Tanggal Perolehan</label>
                  <input
                    type="date"
                    value={aForm.acquired_date}
                    onChange={(e) => setAForm({ ...aForm, acquired_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Kondisi</label>
                  <select
                    value={aForm.condition}
                    onChange={(e) => setAForm({ ...aForm, condition: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="BAIK">Baik</option>
                    <option value="PERLU_PERBAIKAN">Perlu Perbaikan</option>
                    <option value="RUSAK">Rusak</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setAssetModal(false)} className="px-4 py-2 text-xs border rounded-lg">
                Batal
              </button>
              <button type="submit" className="px-4 py-2 text-xs text-white bg-emerald-700 rounded-lg">
                Simpan Aset
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Maintenance Modal */}
      {maintAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleAddMaintenance} className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Catat Pemeliharaan / F-05 · {maintAsset.name}</h3>
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Jenis Catatan</label>
                  <select
                    value={mForm.log_type}
                    onChange={(e) => setMForm({ ...mForm, log_type: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="PEMELIHARAAN">Pemeliharaan Berkala</option>
                    <option value="KERUSAKAN">Laporan Kerusakan (F-05)</option>
                    <option value="PERBAIKAN">Tindakan Perbaikan</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Status</label>
                  <select
                    value={mForm.status}
                    onChange={(e) => setMForm({ ...mForm, status: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="TERJADWAL">Terjadwal</option>
                    <option value="PROSES">Dalam Proses</option>
                    <option value="SELESAI">Selesai</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Uraian Kerusakan / Pemeliharaan *</label>
                <textarea
                  required
                  rows={2}
                  value={mForm.description}
                  onChange={(e) => setMForm({ ...mForm, description: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Dampak / Risiko</label>
                <input
                  value={mForm.impact_risk}
                  onChange={(e) => setMForm({ ...mForm, impact_risk: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Tindakan Sementara</label>
                <input
                  value={mForm.temp_action}
                  onChange={(e) => setMForm({ ...mForm, temp_action: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button type="button" onClick={() => setMaintAsset(null)} className="px-4 py-2 text-xs border rounded-lg">
                Batal
              </button>
              <button type="submit" className="px-4 py-2 text-xs text-white bg-emerald-700 rounded-lg">
                Simpan Catatan
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
