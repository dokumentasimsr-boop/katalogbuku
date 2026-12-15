import React, { useEffect, useState } from 'react';
import { Plus, Upload, Download, History, Archive, BookCopy as CopyIcon, Search } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AuthUser, BookCopy, BookTitle, Category, Rack, AcquisitionSource } from '../../shared/types.ts';
import { ROLE_PERMISSIONS } from '../../shared/types.ts';
import { StatusText } from '../components/StatusBadge.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { useToast } from '../components/ToastContext.tsx';
import {
  downloadCatalogTemplate,
  exportToCsv,
  exportToXlsxMulti,
  parseSpreadsheetFile,
} from '../utils/exportUtils.ts';

export function CatalogPage({ user }: { user: AuthUser }) {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'titles' | 'copies'>('titles');
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [page, setPage] = useState(1);

  const [titles, setTitles] = useState<BookTitle[]>([]);
  const [copies, setCopies] = useState<BookCopy[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [categories, setCategories] = useState<Category[]>([]);
  const [racks, setRacks] = useState<Rack[]>([]);
  const [sources, setSources] = useState<AcquisitionSource[]>([]);

  // Modals
  const [titleModalOpen, setTitleModalOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState<BookTitle | null>(null);
  const [copyModalTitle, setCopyModalTitle] = useState<BookTitle | null>(null);
  const [historyModal, setHistoryModal] = useState<{ entityType: 'TITLE' | 'COPY'; id: number; label: string } | null>(null);
  const [historyRows, setHistoryRows] = useState<Array<{ id: number; action: string; changes_json: string; changed_by: string; changed_at: string }>>([]);
  const [archiveTarget, setArchiveTarget] = useState<BookTitle | null>(null);

  // Title form state
  const [tForm, setTForm] = useState({
    isbn: '',
    title: '',
    author: '',
    editor: '',
    publisher: '',
    publish_place: '',
    publish_year: '',
    edition: '',
    language: 'Indonesia',
    description: '',
    subject: '',
    ddc_class: '',
    category_id: '',
    rack_id: '',
    is_reference_only: false,
    initial_accession: '',
    initial_rack_id: '',
    initial_source_id: '',
    initial_price: '0',
  });

  // Add copy form state
  const [cForm, setCForm] = useState({
    accession_number: '',
    rack_id: '',
    source_id: '',
    received_date: new Date().toISOString().slice(0, 10),
    price: '0',
    condition: 'BAIK',
    notes: '',
  });

  // Quick add rack inside title edit modal
  const [quickRackOpen, setQuickRackOpen] = useState(false);
  const [savingQuickRack, setSavingQuickRack] = useState(false);
  const [quickRackForm, setQuickRackForm] = useState({
    code: '',
    name: '',
    location_detail: '',
  });

  useEffect(() => {
    apiRequest<{ categories: Category[]; racks: Rack[]; acquisition_sources: AcquisitionSource[] }>('/master/all')
      .then((res) => {
        setCategories(res.categories);
        setRacks(res.racks);
        setSources(res.acquisition_sources);
      })
      .catch(() => {});
  }, []);

  const fetchData = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    params.set('page', String(page));
    params.set('limit', '20');

    if (tab === 'titles') {
      if (categoryId) params.set('category_id', categoryId);
      apiRequest<{ items: BookTitle[]; total: number; totalPages: number }>(`/catalog/titles?${params.toString()}`)
        .then((res) => {
          setTitles(res.items);
          setTotal(res.total);
          setTotalPages(res.totalPages);
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    } else {
      if (copyStatus) params.set('status', copyStatus);
      apiRequest<{ items: BookCopy[]; total: number; totalPages: number }>(`/catalog/copies?${params.toString()}`)
        .then((res) => {
          setCopies(res.items);
          setTotal(res.total);
          setTotalPages(res.totalPages);
        })
        .catch(() => {})
        .finally(() => setLoading(false));
    }
  };

  useEffect(() => {
    fetchData();
    const onUpdated = () => {
      fetchData();
      apiRequest<{ categories: Category[]; racks: Rack[]; acquisition_sources: AcquisitionSource[] }>('/master/all')
        .then((res) => {
          setCategories(res.categories);
          setRacks(res.racks);
          setSources(res.acquisition_sources);
        })
        .catch(() => {});
    };
    window.addEventListener('sipus:data-updated', onUpdated);
    return () => window.removeEventListener('sipus:data-updated', onUpdated);
  }, [tab, q, categoryId, copyStatus, page]);

  const openNewTitleModal = () => {
    setEditingTitle(null);
    setQuickRackOpen(false);
    setQuickRackForm({ code: '', name: '', location_detail: '' });
    setTForm({
      isbn: '',
      title: '',
      author: '',
      editor: '',
      publisher: '',
      publish_place: '',
      publish_year: '',
      edition: '',
      language: 'Indonesia',
      description: '',
      subject: '',
      ddc_class: '',
      category_id: categories[0]?.id ? String(categories[0].id) : '',
      rack_id: '',
      is_reference_only: false,
      initial_accession: '',
      initial_rack_id: racks[0]?.id ? String(racks[0].id) : '',
      initial_source_id: sources[0]?.id ? String(sources[0].id) : '',
      initial_price: '0',
    });
    setTitleModalOpen(true);
  };

  const openEditTitleModal = (t: BookTitle) => {
    setEditingTitle(t);
    setQuickRackOpen(false);
    setQuickRackForm({ code: '', name: '', location_detail: '' });
    const initialEditRackId =
      (t.distinct_rack_count ?? 0) > 1 ? '__KEEP_MIXED__' : t.rack_id ? String(t.rack_id) : '';
    setTForm({
      isbn: t.isbn,
      title: t.title,
      author: t.author,
      editor: t.editor,
      publisher: t.publisher,
      publish_place: t.publish_place,
      publish_year: t.publish_year,
      edition: t.edition,
      language: t.language,
      description: t.description,
      subject: t.subject,
      ddc_class: t.ddc_class,
      category_id: t.category_id ? String(t.category_id) : '',
      rack_id: initialEditRackId,
      is_reference_only: t.is_reference_only === 1,
      initial_accession: '',
      initial_rack_id: '',
      initial_source_id: '',
      initial_price: '0',
    });
    setTitleModalOpen(true);
  };

  const handleQuickAddRack = async () => {
    const code = quickRackForm.code.trim().toUpperCase();
    const name = quickRackForm.name.trim();
    const location_detail = quickRackForm.location_detail.trim();
    if (!code || !name) {
      showToast('Kode dan nama rak wajib diisi.', 'error');
      return;
    }
    setSavingQuickRack(true);
    try {
      const created = await apiRequest<{
        id: number;
        rack?: Rack;
        sheetsSync?: { connected: boolean; synced: boolean; queued: boolean; reason?: string };
      }>('/master/racks', {
        method: 'POST',
        json: { code, name, location_detail },
      });
      const masterRes = await apiRequest<{ categories: Category[]; racks: Rack[]; acquisition_sources: AcquisitionSource[] }>(
        '/master/all'
      );
      setRacks(masterRes.racks);
      const newRackId = String(created.id);
      setTForm((prev) => ({
        ...prev,
        rack_id: newRackId,
        initial_rack_id: prev.initial_rack_id || newRackId,
      }));
      setQuickRackForm({ code: '', name: '', location_detail: '' });
      setQuickRackOpen(false);
      if (created.sheetsSync?.connected) {
        window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed'));
      }
      if (created.sheetsSync?.synced) {
        showToast(`Rak ${code} · ${name} berhasil ditambahkan, dipilih, dan tersimpan di kode RAK Spreadsheet.`);
      } else if (created.sheetsSync?.connected && !created.sheetsSync?.synced) {
        showToast(
          `Rak ${code} · ${name} ditambahkan & dipilih. Antrean Spreadsheet: ${created.sheetsSync.reason || 'Menunggu sinkronisasi.'}`,
          'info'
        );
      } else {
        showToast(`Rak ${code} · ${name} berhasil ditambahkan dan dipilih.`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambahkan rak baru.', 'error');
    } finally {
      setSavingQuickRack(false);
    }
  };

  const handleSaveTitle = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingTitle) {
        const saved = await apiRequest<{
          ok: boolean;
          sheetsSync?: { connected: boolean; synced: boolean; queued: boolean; reason?: string };
        }>(`/catalog/titles/${editingTitle.id}`, {
          method: 'PUT',
          json: {
            ...tForm,
            category_id: tForm.category_id ? Number(tForm.category_id) : null,
            rack_id:
              tForm.rack_id === '__KEEP_MIXED__'
                ? '__KEEP_MIXED__'
                : tForm.rack_id
                ? Number(tForm.rack_id)
                : null,
          },
        });
        if (saved.sheetsSync?.connected) {
          window.dispatchEvent(new CustomEvent('sipus:sheets-status-changed'));
        }
        if (saved.sheetsSync?.synced) {
          showToast('Data bibliografis judul & lokasi rak berhasil diperbarui dan tersinkron ke Spreadsheet.');
        } else {
          showToast('Data bibliografis judul & lokasi rak berhasil diperbarui.');
        }
      } else {
        const copiesPayload = tForm.initial_accession.trim()
          ? [
              {
                accession_number: tForm.initial_accession.trim(),
                rack_id: tForm.initial_rack_id ? Number(tForm.initial_rack_id) : null,
                source_id: tForm.initial_source_id ? Number(tForm.initial_source_id) : null,
                price: Number(tForm.initial_price) || 0,
              },
            ]
          : [];
        await apiRequest('/catalog/titles', {
          method: 'POST',
          json: {
            ...tForm,
            category_id: tForm.category_id ? Number(tForm.category_id) : null,
            copies: copiesPayload,
          },
        });
        showToast('Judul koleksi baru berhasil disimpan.');
      }
      setTitleModalOpen(false);
      fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan judul.', 'error');
    }
  };

  const handleAddCopy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!copyModalTitle) return;
    try {
      await apiRequest('/catalog/copies', {
        method: 'POST',
        json: {
          title_id: copyModalTitle.id,
          ...cForm,
          rack_id: cForm.rack_id ? Number(cForm.rack_id) : null,
          source_id: cForm.source_id ? Number(cForm.source_id) : null,
          price: Number(cForm.price) || 0,
        },
      });
      showToast(`Eksemplar ${cForm.accession_number} berhasil ditambahkan.`);
      setCopyModalTitle(null);
      fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menambah eksemplar.', 'error');
    }
  };

  const handleUpdateCopyStatus = async (copyId: number, condition: string, status: string, rackId?: string) => {
    try {
      const payload: { condition: string; status: string; rack_id?: number | null } = { condition, status };
      if (rackId !== undefined) {
        payload.rack_id = rackId ? Number(rackId) : null;
      }
      await apiRequest(`/catalog/copies/${copyId}`, {
        method: 'PATCH',
        json: payload,
      });
      showToast(rackId !== undefined ? 'Lokasi rak eksemplar diperbarui.' : 'Status/kondisi eksemplar diperbarui.');
      fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memperbarui eksemplar.', 'error');
    }
  };

  const handleArchiveTitle = async () => {
    if (!archiveTarget) return;
    try {
      await apiRequest(`/catalog/titles/${archiveTarget.id}/archive`, { method: 'POST' });
      showToast('Judul koleksi berhasil diarsipkan.');
      setArchiveTarget(null);
      fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengarsipkan.', 'error');
    }
  };

  const openHistory = async (entityType: 'TITLE' | 'COPY', id: number, label: string) => {
    setHistoryModal({ entityType, id, label });
    try {
      const res = await apiRequest<{ history: Array<{ id: number; action: string; changes_json: string; changed_by: string; changed_at: string }> }>(
        `/catalog/history/${entityType}/${id}`
      );
      setHistoryRows(res.history);
    } catch {
      setHistoryRows([]);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rows = await parseSpreadsheetFile(file);
      if (rows.length === 0) {
        showToast('File kosong atau format kolom tidak terbaca.', 'error');
        return;
      }
      const res = await apiRequest<{ importedTitles: number; importedCopies: number; errors: Array<{ row: number; message: string }> }>(
        '/catalog/import',
        { method: 'POST', json: { rows } }
      );
      showToast(
        `Impor selesai: ${res.importedTitles} judul baru, ${res.importedCopies} eksemplar ditambahkan${
          res.errors.length > 0 ? ` (${res.errors.length} baris dilewati)` : ''
        }.`
      );
      fetchData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengimpor file.', 'error');
    }
  };

  const handleExport = async (fmt: 'csv' | 'xlsx') => {
    setExporting(true);
    try {
      const res = await apiRequest<{
        titles: Array<BookTitle & { category_code?: string; accession_numbers?: string }>;
        copies: Array<BookCopy & { category_name?: string }>;
      }>('/catalog/export');

      const titleHeaders = [
        'ID',
        'ISBN',
        'Judul Buku',
        'Pengarang',
        'Editor',
        'Penerbit',
        'Kota Terbit',
        'Tahun Terbit',
        'Edisi',
        'Bahasa',
        'Subjek',
        'DDC',
        'Kategori',
        'Lokasi Rak',
        'Referensi',
        'Total Eksemplar',
        'Tersedia',
        'No. Induk Eksemplar',
      ];
      const titleRows = res.titles.map((t) => [
        t.id,
        t.isbn || '',
        t.title || '',
        t.author || '',
        t.editor || '',
        t.publisher || '',
        t.publish_place || '',
        t.publish_year || '',
        t.edition || '',
        t.language || 'Indonesia',
        t.subject || '',
        t.ddc_class || '',
        t.category_name || t.category_code || '',
        t.rack_locations || '',
        t.is_reference_only ? 'Ya' : 'Tidak',
        Number(t.total_copies ?? 0),
        Number(t.available_copies ?? 0),
        t.accession_numbers || '',
      ]);

      const copyHeaders = [
        'Nomor Induk',
        'Barcode',
        'ISBN',
        'Judul',
        'Pengarang',
        'DDC',
        'Kategori',
        'Rak',
        'Sumber',
        'Tanggal Terima',
        'Kondisi',
        'Status',
        'Harga',
        'Catatan',
      ];
      const copyRows = res.copies.map((c) => [
        c.accession_number,
        c.barcode || '',
        c.isbn || '',
        c.title || '',
        c.author || '',
        c.ddc_class || '',
        c.category_name || '',
        c.rack_code || '',
        c.source_name || '',
        c.received_date || '',
        c.condition,
        c.status,
        c.price,
        c.notes || '',
      ]);

      if (fmt === 'csv') {
        if (tab === 'titles') {
          exportToCsv('katalog-judul-buku-sipus.csv', titleHeaders, titleRows, 'Katalog Judul Buku Lengkap');
        } else {
          exportToCsv('katalog-eksemplar-sipus.csv', copyHeaders, copyRows, 'Katalog Eksemplar Lengkap');
        }
      } else {
        const sheets =
          tab === 'titles'
            ? [
                { sheetName: 'Judul Buku', headers: titleHeaders, rows: titleRows },
                { sheetName: 'Daftar Eksemplar', headers: copyHeaders, rows: copyRows },
              ]
            : [
                { sheetName: 'Daftar Eksemplar', headers: copyHeaders, rows: copyRows },
                { sheetName: 'Judul Buku', headers: titleHeaders, rows: titleRows },
              ];
        exportToXlsxMulti(
          tab === 'titles' ? 'katalog-judul-buku-sipus.xlsx' : 'katalog-eksemplar-sipus.xlsx',
          sheets,
          tab === 'titles' ? 'Katalog Judul Buku Lengkap' : 'Katalog Eksemplar Lengkap'
        );
      }

      showToast(
        `Berhasil mengekspor ${res.titles.length} judul buku dan ${res.copies.length} eksemplar.`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengekspor data katalog.', 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="rounded-xl bg-white border border-slate-200 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          <button
            type="button"
            onClick={() => {
              setTab('titles');
              setPage(1);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === 'titles' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Judul Bibliografis
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('copies');
              setPage(1);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === 'copies' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Daftar Eksemplar (Nomor Induk)
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => downloadCatalogTemplate('xlsx')}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Template XLSX</span>
          </button>
          <label className="cursor-pointer px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap">
            <Upload className="w-3.5 h-3.5" />
            <span>Impor CSV/XLSX</span>
            <input type="file" accept=".csv,.xlsx,.xls" onChange={handleImportFile} className="hidden" />
          </label>
          <button
            type="button"
            disabled={exporting}
            onClick={() => handleExport('xlsx')}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exporting ? 'Mengekspor...' : 'Ekspor XLSX'}</span>
          </button>
          <button
            type="button"
            onClick={openNewTitleModal}
            className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Tambah Judul</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="rounded-xl bg-white border border-slate-200 p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="md:col-span-2 relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setPage(1);
            }}
            placeholder="Cari judul, pengarang, ISBN, DDC, atau nomor induk eksemplar..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
          />
        </div>
        {tab === 'titles' ? (
          <select
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value="">Semua Kategori</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.code} · {c.name}
              </option>
            ))}
          </select>
        ) : (
          <select
            value={copyStatus}
            onChange={(e) => {
              setCopyStatus(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value="">Semua Status Eksemplar</option>
            <option value="TERSEDIA">Tersedia</option>
            <option value="DIPINJAM">Dipinjam</option>
            <option value="PERBAIKAN">Perbaikan</option>
            <option value="RUSAK">Rusak</option>
            <option value="HILANG">Hilang</option>
          </select>
        )}
      </div>

      {/* Data Table */}
      <div className="rounded-xl bg-white border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Memuat data katalog...</div>
        ) : tab === 'titles' ? (
          titles.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">Belum ada judul koleksi tercatat</p>
              <p className="text-xs text-slate-500">Tambahkan judul baru atau impor data menggunakan template Excel/CSV.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-medium">Judul & Pengarang</th>
                    <th className="px-4 py-3 font-medium">ISBN / DDC</th>
                    <th className="px-4 py-3 font-medium">Kategori / Rak</th>
                    <th className="px-4 py-3 font-medium text-right">Eksemplar</th>
                    <th className="px-4 py-3 font-medium text-right">Tersedia</th>
                    <th className="px-4 py-3 font-medium text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {titles.map((t) => (
                    <tr key={t.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900 text-sm">{t.title}</div>
                        <div className="text-slate-500 mt-0.5">
                          {t.author || '-'} · {t.publisher || '-'} {t.publish_year ? `(${t.publish_year})` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-700">
                        <div>{t.isbn || '-'}</div>
                        <div className="text-slate-500">DDC {t.ddc_class || '-'}</div>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>{t.category_name || '-'}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {t.rack_locations ? `Rak: ${t.rack_locations}` : 'Rak: -'}
                        </div>
                        {t.is_reference_only === 1 && <div className="text-amber-700 font-medium">Referensi</div>}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-slate-900">
                        {t.total_copies ?? 0}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-medium text-emerald-700">
                        {t.available_copies ?? 0}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => {
                            setCopyModalTitle(t);
                            setCForm({
                              accession_number: '',
                              rack_id: racks[0]?.id ? String(racks[0].id) : '',
                              source_id: sources[0]?.id ? String(sources[0].id) : '',
                              received_date: new Date().toISOString().slice(0, 10),
                              price: '0',
                              condition: 'BAIK',
                              notes: '',
                            });
                          }}
                          className="text-emerald-700 hover:underline font-medium inline-flex items-center gap-1"
                        >
                          <CopyIcon className="w-3.5 h-3.5" />
                          <span>+ Salinan</span>
                        </button>
                        <button type="button" onClick={() => openEditTitleModal(t)} className="text-slate-700 hover:underline">
                          Ubah
                        </button>
                        <button
                          type="button"
                          onClick={() => openHistory('TITLE', t.id, t.title)}
                          className="text-slate-500 hover:text-slate-800 inline-flex items-center gap-0.5"
                        >
                          <History className="w-3.5 h-3.5" />
                        </button>
                        {ROLE_PERMISSIONS.canArchiveCriticalData(user.role) && (
                          <button
                            type="button"
                            onClick={() => setArchiveTarget(t)}
                            className="text-red-600 hover:text-red-800 inline-flex items-center gap-0.5"
                            aria-label="Arsipkan judul"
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
          )
        ) : copies.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500">Tidak ada eksemplar ditemukan.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-medium">Nomor Induk</th>
                  <th className="px-4 py-3 font-medium">Judul Buku</th>
                  <th className="px-4 py-3 font-medium">Rak / Sumber</th>
                  <th className="px-4 py-3 font-medium">Kondisi</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium text-right">Riwayat</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {copies.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3 font-mono font-semibold text-slate-900">{c.accession_number}</td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{c.title}</div>
                      <div className="text-slate-500">{c.author || '-'}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700 space-y-1">
                      <select
                        aria-label={`Lokasi Rak ${c.accession_number}`}
                        value={c.rack_id ? String(c.rack_id) : ''}
                        onChange={(e) => handleUpdateCopyStatus(c.id, c.condition, c.status, e.target.value)}
                        className="px-2 py-1 text-xs border border-slate-300 rounded bg-white max-w-[180px]"
                      >
                        <option value="">-- Tanpa Rak --</option>
                        {racks.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.code} · {r.name}
                          </option>
                        ))}
                      </select>
                      <div className="text-slate-500">{c.source_name || '-'}</div>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={c.condition}
                        disabled={c.status === 'DIPINJAM'}
                        onChange={(e) => handleUpdateCopyStatus(c.id, e.target.value, c.status)}
                        className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                      >
                        <option value="BAIK">Baik</option>
                        <option value="RUSAK_RINGAN">Rusak Ringan</option>
                        <option value="RUSAK_BERAT">Rusak Berat</option>
                        <option value="HILANG">Hilang</option>
                      </select>
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={c.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => openHistory('COPY', c.id, c.accession_number)}
                        className="text-slate-500 hover:text-slate-900 inline-flex items-center gap-1"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>Riwayat</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Total {total} data · Halaman {page} dari {totalPages}
            </span>
            <div className="space-x-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-3 py-1 border border-slate-300 rounded bg-white disabled:opacity-40"
              >
                Sebelumnya
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1 border border-slate-300 rounded bg-white disabled:opacity-40"
              >
                Berikutnya
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add/Edit Title Modal */}
      {titleModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 overflow-y-auto" role="dialog" aria-modal="true">
          <form
            onSubmit={handleSaveTitle}
            className="w-full max-w-2xl rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-slate-900">
                {editingTitle ? 'Ubah Data Bibliografis Judul' : 'Tambah Judul Koleksi Baru'}
              </h3>
              <button type="button" onClick={() => setTitleModalOpen(false)} className="text-sm text-slate-500">
                Tutup
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Judul Buku *</label>
                <input
                  required
                  value={tForm.title}
                  onChange={(e) => setTForm({ ...tForm, title: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Pengarang</label>
                <input
                  value={tForm.author}
                  onChange={(e) => setTForm({ ...tForm, author: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">ISBN</label>
                <input
                  value={tForm.isbn}
                  onChange={(e) => setTForm({ ...tForm, isbn: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Penerbit</label>
                <input
                  value={tForm.publisher}
                  onChange={(e) => setTForm({ ...tForm, publisher: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Tahun / Tempat Terbit</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    placeholder="Tahun"
                    value={tForm.publish_year}
                    onChange={(e) => setTForm({ ...tForm, publish_year: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                  <input
                    placeholder="Kota"
                    value={tForm.publish_place}
                    onChange={(e) => setTForm({ ...tForm, publish_place: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Klasifikasi DDC & Subjek</label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    placeholder="DDC (mis. 297)"
                    value={tForm.ddc_class}
                    onChange={(e) => setTForm({ ...tForm, ddc_class: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                  <input
                    placeholder="Subjek"
                    value={tForm.subject}
                    onChange={(e) => setTForm({ ...tForm, subject: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Kategori</label>
                <select
                  value={tForm.category_id}
                  onChange={(e) => setTForm({ ...tForm, category_id: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Pilih Kategori --</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.code} · {c.name}
                    </option>
                  ))}
                </select>
              </div>
              {editingTitle && (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Lokasi Rak {(editingTitle.total_copies ?? 0) > 0 ? `(terapkan ke ${editingTitle.total_copies} eksemplar)` : ''}
                    </label>
                    <button
                      type="button"
                      onClick={() => setQuickRackOpen((v) => !v)}
                      className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" />
                      <span>{quickRackOpen ? 'Tutup Form Rak' : 'Tambahkan Rak'}</span>
                    </button>
                  </div>
                  <select
                    value={tForm.rack_id}
                    onChange={(e) => setTForm({ ...tForm, rack_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {tForm.rack_id === '__KEEP_MIXED__' && (
                      <option value="__KEEP_MIXED__">
                        -- Pertahankan rak masing-masing ({editingTitle.rack_locations || 'Campuran'}) --
                      </option>
                    )}
                    <option value="">-- Belum Ditentukan / Tanpa Rak --</option>
                    {racks.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.code} · {r.name}
                      </option>
                    ))}
                  </select>
                  {quickRackOpen && (
                    <div className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 space-y-2">
                      <div className="text-[11px] font-semibold text-emerald-900">Tambah Lokasi Rak Baru</div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          placeholder="Kode Rak * (mis. R-09)"
                          value={quickRackForm.code}
                          onChange={(e) => setQuickRackForm({ ...quickRackForm, code: e.target.value.toUpperCase() })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleQuickAddRack();
                            }
                          }}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-mono"
                        />
                        <input
                          placeholder="Nama Rak * (mis. Rak IPS)"
                          value={quickRackForm.name}
                          onChange={(e) => setQuickRackForm({ ...quickRackForm, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleQuickAddRack();
                            }
                          }}
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                        />
                      </div>
                      <input
                        placeholder="Keterangan Lokasi (opsional, mis. Ruang Baca Timur)"
                        value={quickRackForm.location_detail}
                        onChange={(e) => setQuickRackForm({ ...quickRackForm, location_detail: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleQuickAddRack();
                          }
                        }}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      />
                      <div className="flex justify-end gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setQuickRackOpen(false)}
                          className="px-2.5 py-1 text-[11px] font-medium text-slate-600 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                        >
                          Batal
                        </button>
                        <button
                          type="button"
                          disabled={savingQuickRack}
                          onClick={() => void handleQuickAddRack()}
                          className="px-3 py-1 text-[11px] font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50"
                        >
                          {savingQuickRack ? 'Menyimpan...' : 'Simpan & Pilih Rak'}
                        </button>
                      </div>
                    </div>
                  )}
                  {(editingTitle.total_copies ?? 0) === 0 ? (
                    <p className="text-[11px] text-amber-700 mt-1">
                      Judul ini belum memiliki eksemplar. Tambahkan salinan melalui &quot;+ Salinan&quot; agar lokasi rak tersimpan di eksemplar.
                    </p>
                  ) : (
                    <p className="text-[11px] text-slate-500 mt-1">
                      Klik &quot;Simpan Judul&quot; di bawah untuk menerapkan pilihan rak ini ke kolom rack_code seluruh eksemplar.
                    </p>
                  )}
                </div>
              )}
              <div className="sm:col-span-2 flex items-center gap-2 pt-1">
                <input
                  id="ref-only"
                  type="checkbox"
                  checked={tForm.is_reference_only}
                  onChange={(e) => setTForm({ ...tForm, is_reference_only: e.target.checked })}
                />
                <label htmlFor="ref-only" className="text-xs text-slate-700">
                  Koleksi Referensi (tidak dipinjamkan keluar oleh siswa)
                </label>
              </div>

              {!editingTitle && (
                <div className="sm:col-span-2 border-t border-slate-200 pt-3 mt-1 space-y-3">
                  <div className="text-xs font-semibold text-slate-800">Eksemplar Pertama (Opsional)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      placeholder="No. Induk Unik (mis. ABT-2026-0001)"
                      value={tForm.initial_accession}
                      onChange={(e) => setTForm({ ...tForm, initial_accession: e.target.value })}
                      className="px-3 py-2 border border-slate-300 rounded-lg font-mono text-xs"
                    />
                    <select
                      value={tForm.initial_rack_id}
                      onChange={(e) => setTForm({ ...tForm, initial_rack_id: e.target.value })}
                      className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
                    >
                      {racks.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.code} · {r.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={tForm.initial_source_id}
                      onChange={(e) => setTForm({ ...tForm, initial_source_id: e.target.value })}
                      className="px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
                    >
                      {sources.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setTitleModalOpen(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                Simpan Judul
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Add Copy Modal */}
      {copyModalTitle && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleAddCopy}
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">Tambah Eksemplar Baru</h3>
              <p className="text-xs text-slate-500 mt-0.5 truncate">{copyModalTitle.title}</p>
            </div>

            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nomor Induk Unik *</label>
                <input
                  required
                  value={cForm.accession_number}
                  onChange={(e) => setCForm({ ...cForm, accession_number: e.target.value })}
                  placeholder="mis. ABT-2026-0015"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Lokasi Rak</label>
                  <select
                    value={cForm.rack_id}
                    onChange={(e) => setCForm({ ...cForm, rack_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
                  >
                    {racks.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.code} · {r.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Sumber Perolehan</label>
                  <select
                    value={cForm.source_id}
                    onChange={(e) => setCForm({ ...cForm, source_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs"
                  >
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Tanggal Terima</label>
                  <input
                    type="date"
                    value={cForm.received_date}
                    onChange={(e) => setCForm({ ...cForm, received_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Harga / Nilai (Rp)</label>
                  <input
                    type="number"
                    min="0"
                    value={cForm.price}
                    onChange={(e) => setCForm({ ...cForm, price: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setCopyModalTitle(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                Simpan Eksemplar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* History Modal */}
      {historyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Riwayat Perubahan · {historyModal.label}</h3>
              <button type="button" onClick={() => setHistoryModal(null)} className="text-xs text-slate-500">
                Tutup
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 text-xs">
              {historyRows.length === 0 ? (
                <p className="py-6 text-center text-slate-500">Belum ada riwayat tercatat.</p>
              ) : (
                historyRows.map((h) => (
                  <div key={h.id} className="py-2.5">
                    <div className="flex items-center justify-between font-medium text-slate-800">
                      <span>{h.action}</span>
                      <span className="font-mono text-slate-500">{h.changed_at}</span>
                    </div>
                    <div className="text-slate-600 mt-0.5">Oleh: {h.changed_by}</div>
                    <pre className="mt-1 text-[11px] font-mono bg-slate-50 p-2 rounded overflow-x-auto text-slate-600">
                      {h.changes_json}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(archiveTarget)}
        title="Arsipkan Judul Koleksi?"
        description={`Judul "${archiveTarget?.title}" akan diarsipkan (soft delete) dan disembunyikan dari OPAC publik tanpa menghapus histori transaksi peminjaman.`}
        confirmLabel="Arsipkan"
        destructive
        onConfirm={handleArchiveTitle}
        onCancel={() => setArchiveTarget(null)}
      />
    </div>
  );
}
