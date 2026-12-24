import React, { useEffect, useState } from 'react';
import { Plus, Printer, Sparkles, Wrench } from 'lucide-react';
import { apiRequest } from '../api.ts';
import { DEFAULT_LIBRARY_LOGO_URL } from '../../shared/branding.ts';
import { InventoryLabelPrintModal } from '../components/InventoryLabelPrintModal.tsx';
import { StatusText } from '../components/StatusBadge.tsx';
import { useToast } from '../components/ToastContext.tsx';
import {
  extractAcquisitionYear,
  generateInventoryAssetCode,
  INVENTORY_TYPE_CODE_OPTIONS,
  suggestAssetTypeCode,
  type InventoryLabelPaperMode,
} from '../utils/inventoryLabelPdf.ts';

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
  const [selectedLabelIds, setSelectedLabelIds] = useState<number[]>([]);
  const [labelModalOpen, setLabelModalOpen] = useState(false);
  const [labelModalInitialIds, setLabelModalInitialIds] = useState<number[]>([]);
  const [labelModalInitialMode, setLabelModalInitialMode] = useState<InventoryLabelPaperMode>('a4');
  const [profileMeta, setProfileMeta] = useState<{ schoolName: string; logoDataUrl: string }>({
    schoolName: 'SMP IT ALBASHIROH TUREN',
    logoDataUrl: DEFAULT_LIBRARY_LOGO_URL,
  });
  const [codeUnit, setCodeUnit] = useState('PERPUS');
  const [codeRoom, setCodeRoom] = useState('R-01');
  const [codeType, setCodeType] = useState('RAK');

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
        setSelectedLabelIds((prev) => prev.filter((id) => res.assets.some((a) => a.id === id)));
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadData();
    apiRequest<{ profile?: { nama_sekolah?: string; logo_data_url?: string } }>('/opac/profile')
      .then((res) => {
        const namaSekolah = res.profile?.nama_sekolah?.trim();
        const logoUrl = res.profile?.logo_data_url?.trim() || DEFAULT_LIBRARY_LOGO_URL;
        setProfileMeta({
          schoolName: namaSekolah || 'SMP IT ALBASHIROH TUREN',
          logoDataUrl: logoUrl,
        });
      })
      .catch(() => {});
    const onUpdated = () => loadData();
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, []);

  const allSelected = assets.length > 0 && assets.every((a) => selectedLabelIds.includes(a.id));

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedLabelIds([]);
    } else {
      setSelectedLabelIds(assets.map((a) => a.id));
    }
  };

  const toggleSelectRow = (id: number) => {
    setSelectedLabelIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const openBatchLabelPrint = () => {
    setLabelModalInitialIds(selectedLabelIds.length > 0 ? selectedLabelIds : assets.map((a) => a.id));
    setLabelModalInitialMode('a4');
    setLabelModalOpen(true);
  };

  const openSingleLabelPrint = (asset: AssetRow) => {
    setLabelModalInitialIds([asset.id]);
    setLabelModalInitialMode('single');
    setLabelModalOpen(true);
  };

  const handleGenerateCode = () => {
    const typeToUse = codeType || suggestAssetTypeCode(aForm.category, aForm.name);
    const year = extractAcquisitionYear(aForm.acquired_date, aForm.funding_source);
    const generated = generateInventoryAssetCode({
      unitCode: codeUnit,
      roomCode: codeRoom,
      typeCode: typeToUse,
      year,
      existingCodes: assets.map((a) => a.asset_code),
    });
    setAForm((prev) => ({ ...prev, asset_code: generated }));
  };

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
    <>
      <div className="no-print space-y-6">
        <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">Inventaris Sarana & Prasarana Perpustakaan</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pencatatan kode aset, cetak stiker label 7 × 3,5 cm, kondisi ruang/perabot/TIK, serta formulir kerusakan/perbaikan (F-05).
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={assets.length === 0}
              onClick={openBatchLabelPrint}
              className="px-3.5 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Printer className="w-4 h-4" />
              <span>Cetak Label ({selectedLabelIds.length > 0 ? selectedLabelIds.length : 'A4'})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setCodeUnit('PERPUS');
                setCodeRoom('R-01');
                setCodeType('RAK');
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
                  <th className="w-10 px-3 py-3 text-center">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleSelectAll}
                      aria-label="Pilih semua aset untuk cetak label"
                      className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                    />
                  </th>
                  <th className="px-4 py-3 font-medium">Kode Aset</th>
                  <th className="px-4 py-3 font-medium">Nama Barang & Kategori</th>
                  <th className="px-4 py-3 font-medium">Lokasi & Sumber Dana</th>
                  <th className="px-4 py-3 font-medium">Tanggal Perolehan</th>
                  <th className="px-4 py-3 font-medium">Kondisi</th>
                  <th className="px-4 py-3 font-medium text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {assets.map((a) => (
                  <tr key={a.id} className={selectedLabelIds.includes(a.id) ? 'bg-emerald-50/40' : ''}>
                    <td className="px-3 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={selectedLabelIds.includes(a.id)}
                        onChange={() => toggleSelectRow(a.id)}
                        aria-label={`Pilih ${a.name}`}
                        className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                    </td>
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">{a.asset_code}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{a.name}</div>
                      <div className="text-slate-500">
                        {a.category}
                        {a.notes ? ` · ${a.notes}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">
                      <div>{a.location || '-'}</div>
                      <div className="text-slate-500">{a.funding_source || '-'}</div>
                    </td>
                    <td className="px-4 py-3 font-mono whitespace-nowrap">{a.acquired_date || '-'}</td>
                    <td className="px-4 py-3">
                      <StatusText status={a.condition} />
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-3">
                        <button
                          type="button"
                          onClick={() => openSingleLabelPrint(a)}
                          className="text-slate-700 hover:text-emerald-700 hover:underline font-medium inline-flex items-center gap-1"
                          title="Cetak stiker label 7 × 3,5 cm untuk barang ini"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          <span>Label</span>
                        </button>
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
                      </div>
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto" role="dialog" aria-modal="true">
          <form onSubmit={handleAddAsset} className="w-full max-w-lg rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Tambah Aset Sarana</h3>
            <div className="space-y-3 text-xs">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-2">
                <div className="text-[11px] font-medium text-slate-700">
                  Generator Kode Standar: <span className="font-mono text-slate-500">[Unit]/[Ruang]/[Jenis]/[No]/[Tahun]</span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={codeUnit}
                    onChange={(e) => setCodeUnit(e.target.value)}
                    placeholder="PERPUS"
                    aria-label="Kode Unit"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-mono uppercase"
                  />
                  <input
                    value={codeRoom}
                    onChange={(e) => setCodeRoom(e.target.value)}
                    placeholder="R-01"
                    aria-label="Kode Ruangan"
                    className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-mono uppercase"
                  />
                  <select
                    value={codeType}
                    onChange={(e) => {
                      const next = e.target.value;
                      setCodeType(next);
                      const opt = INVENTORY_TYPE_CODE_OPTIONS.find((o) => o.code === next);
                      if (opt) setAForm((prev) => ({ ...prev, category: opt.category }));
                    }}
                    aria-label="Kode Jenis Barang"
                    className="px-2 py-1.5 border border-slate-300 rounded-lg bg-white"
                  >
                    {INVENTORY_TYPE_CODE_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.code} · {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={handleGenerateCode}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-medium text-emerald-800 bg-white border border-emerald-300 rounded-lg hover:bg-emerald-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Buat Kode Otomatis</span>
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Kode Aset *</label>
                  <input
                    required
                    value={aForm.asset_code}
                    onChange={(e) => setAForm({ ...aForm, asset_code: e.target.value })}
                    placeholder="PERPUS/R-01/RAK/001/2026"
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
                  onChange={(e) => {
                    const name = e.target.value;
                    setAForm({ ...aForm, name });
                    const suggested = suggestAssetTypeCode(aForm.category, name);
                    if (suggested !== 'SAR') setCodeType(suggested);
                  }}
                  placeholder="Contoh: Rak Buku Besi 5 Susun"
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
              <div>
                <label className="block font-medium text-slate-700 mb-1">Spesifikasi Singkat / Catatan (Opsional)</label>
                <input
                  value={aForm.notes}
                  onChange={(e) => setAForm({ ...aForm, notes: e.target.value })}
                  placeholder="Contoh: Warna abu-abu, 120×40×200 cm"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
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

      <InventoryLabelPrintModal
        open={labelModalOpen}
        assets={assets}
        initialSelectedIds={labelModalInitialIds}
        initialPaperMode={labelModalInitialMode}
        schoolName={profileMeta.schoolName}
        logoDataUrl={profileMeta.logoDataUrl}
        onClose={() => setLabelModalOpen(false)}
      />
    </>
  );
}
