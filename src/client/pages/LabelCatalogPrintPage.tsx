import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  CheckSquare,
  FileDown,
  Library,
  Printer,
  RotateCcw,
  Search,
  Square,
  Tag,
  CreditCard,
} from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { Category, Rack } from '../../shared/types.ts';
import { useToast } from '../components/ToastContext.tsx';
import {
  BOOK_CARD_COL_WIDTHS_MM,
  buildBookCardModel,
  buildCatalogCardModel,
  downloadBookCardsPdf,
  downloadCatalogCardsPdf,
  downloadSpineLabelsPdf,
  formatBookCardSubtitle,
  formatSpineLabelParts,
  resolveCollectionCode,
  type BookCardOptions,
  type CatalogCardOptions,
  type CatalogCardPrintType,
  type CollectionCodeMode,
  type CopyLabelMode,
  type PrintableCopyItem,
  type PrintableTitleItem,
  type SpineLabelOptions,
  type SpineLabelSize,
} from '../utils/catalogPrintPdf.ts';

type PrintTab = 'labels' | 'cards' | 'bookCards';

interface PrintDataResponse {
  libraryName: string;
  titles: PrintableTitleItem[];
  copies: PrintableCopyItem[];
  racks: Array<Pick<Rack, 'id' | 'code' | 'name'>>;
  categories: Array<Pick<Category, 'id' | 'code' | 'name' | 'ddc_prefix'>>;
}

const CARD_TYPE_LABELS: Record<CatalogCardPrintType, string> = {
  PENGARANG: 'Kartu Pengarang (Utama)',
  JUDUL: 'Kartu Judul',
  SUBJEK: 'Kartu Subjek',
  ALL_3: 'Paket Lengkap 3 Kartu (Pengarang + Judul + Subjek)',
};

export function LabelCatalogPrintPage() {
  const { showToast } = useToast();
  const [activeTab, setActiveTab] = useState<PrintTab>('labels');
  const [loading, setLoading] = useState(true);

  const [copies, setCopies] = useState<PrintableCopyItem[]>([]);
  const [titles, setTitles] = useState<PrintableTitleItem[]>([]);
  const [racks, setRacks] = useState<Array<Pick<Rack, 'id' | 'code' | 'name'>>>([]);
  const [categories, setCategories] = useState<Array<Pick<Category, 'id' | 'code' | 'name' | 'ddc_prefix'>>>([]);

  // Shared filters
  const [searchQuery, setSearchQuery] = useState('');
  const [rackFilter, setRackFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [collectionFilter, setCollectionFilter] = useState<'' | 'UMUM' | 'R' | 'F'>('');

  // Checklist state
  const [selectedCopyIds, setSelectedCopyIds] = useState<Set<number>>(new Set());
  const [selectedTitleIds, setSelectedTitleIds] = useState<Set<number>>(new Set());

  // Preview focus items
  const [previewCopyId, setPreviewCopyId] = useState<number | null>(null);
  const [previewTitleId, setPreviewTitleId] = useState<number | null>(null);

  // Per-title optional AACR2 enrichment overrides in Print Studio
  const [collationOverrides, setCollationOverrides] = useState<Record<number, string>>({});
  const [notesOverrides, setNotesOverrides] = useState<Record<number, string>>({});

  // Spine Label Settings
  const [labelOpts, setLabelOpts] = useState<SpineLabelOptions>({
    size: '3x5',
    libraryHeader: 'PERPUSTAKAAN SMP IT ALBASHIROH',
    collectionCodeMode: 'AUTO',
    copyLabelMode: 'MULTI_ONLY',
    showBarcode: true,
    showCutGuides: true,
  });

  // Catalog Card Settings
  const [cardOpts, setCardOpts] = useState<CatalogCardOptions>({
    cardType: 'PENGARANG',
    paperOrientation: 'landscape',
    collectionCodeMode: 'AUTO',
    showRodHole: true,
    showCutBorder: true,
    showGuideLines: true,
    showAccessionNumber: true,
  });

  // Book Card (Kartu Buku 7.5 x 12.5 cm Portrait) Settings
  const [bookCardOpts, setBookCardOpts] = useState<BookCardOptions>({
    libraryHeader: 'PERPUSTAKAAN SMP IT ALBASHIROH TUREN',
    collectionCodeMode: 'AUTO',
    copyLabelMode: 'MULTI_ONLY',
    rowCount: 11,
    showCutGuides: true,
  });

  // Browser print active batch
  const [browserPrintState, setBrowserPrintState] = useState<
    | { kind: 'NONE' }
    | { kind: 'LABELS'; items: PrintableCopyItem[] }
    | { kind: 'CARDS'; items: PrintableTitleItem[] }
    | { kind: 'BOOK_CARDS'; items: PrintableCopyItem[] }
  >({ kind: 'NONE' });

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<PrintDataResponse>('/catalog/print-data');
      setCopies(res.copies || []);
      setTitles(res.titles || []);
      setRacks(res.racks || []);
      setCategories(res.categories || []);
      if (res.libraryName) {
        const cleanHeader = res.libraryName.trim().toUpperCase();
        setLabelOpts((prev) => ({
          ...prev,
          libraryHeader: prev.libraryHeader === 'PERPUSTAKAAN SMP IT ALBASHIROH' ? cleanHeader : prev.libraryHeader,
        }));
        setBookCardOpts((prev) => ({
          ...prev,
          libraryHeader:
            prev.libraryHeader === 'PERPUSTAKAAN SMP IT ALBASHIROH TUREN'
              ? formatBookCardSubtitle(cleanHeader)
              : prev.libraryHeader,
        }));
      }
      if (res.copies?.length > 0) {
        setPreviewCopyId((cur) => cur ?? res.copies[0].id);
      }
      if (res.titles?.length > 0) {
        setPreviewTitleId((cur) => cur ?? res.titles[0].id);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memuat data koleksi siap cetak.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadData();
    const onDataUpdated = () => void loadData();
    const onAfterPrint = () => setBrowserPrintState({ kind: 'NONE' });
    window.addEventListener('sipus:data-updated', onDataUpdated);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('sipus:data-updated', onDataUpdated);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, [loadData]);

  // Filtered copies for Label Punggung Buku
  const filteredCopies = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return copies.filter((cp) => {
      if (rackFilter === '__NONE__' && cp.rack_id !== null) return false;
      if (rackFilter && rackFilter !== '__NONE__' && String(cp.rack_id || '') !== rackFilter) return false;

      if (categoryFilter === '__NONE__' && cp.category_id !== null) return false;
      if (categoryFilter && categoryFilter !== '__NONE__' && String(cp.category_id || '') !== categoryFilter) return false;

      if (collectionFilter) {
        const autoCode = resolveCollectionCode(cp, 'AUTO');
        if (collectionFilter === 'UMUM' && autoCode !== '') return false;
        if (collectionFilter === 'R' && autoCode !== 'R') return false;
        if (collectionFilter === 'F' && autoCode !== 'F') return false;
      }

      if (!q) return true;
      return (
        cp.title.toLowerCase().includes(q) ||
        cp.author.toLowerCase().includes(q) ||
        cp.accession_number.toLowerCase().includes(q) ||
        cp.barcode.toLowerCase().includes(q) ||
        cp.ddc_class.toLowerCase().includes(q) ||
        (cp.rack_code || '').toLowerCase().includes(q)
      );
    });
  }, [copies, searchQuery, rackFilter, categoryFilter, collectionFilter]);

  // Filtered titles for Kartu Katalog
  const filteredTitles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return titles.filter((t) => {
      if (rackFilter === '__NONE__' && t.rack_codes.length > 0) return false;
      if (rackFilter && rackFilter !== '__NONE__') {
        const rackObj = racks.find((r) => String(r.id) === rackFilter);
        if (!rackObj || !t.rack_codes.includes(rackObj.code)) return false;
      }

      if (categoryFilter === '__NONE__' && t.category_id !== null) return false;
      if (categoryFilter && categoryFilter !== '__NONE__' && String(t.category_id || '') !== categoryFilter) return false;

      if (collectionFilter) {
        const autoCode = resolveCollectionCode(t, 'AUTO');
        if (collectionFilter === 'UMUM' && autoCode !== '') return false;
        if (collectionFilter === 'R' && autoCode !== 'R') return false;
        if (collectionFilter === 'F' && autoCode !== 'F') return false;
      }

      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        t.author.toLowerCase().includes(q) ||
        t.isbn.toLowerCase().includes(q) ||
        t.subject.toLowerCase().includes(q) ||
        t.ddc_class.toLowerCase().includes(q) ||
        t.first_accession_number.toLowerCase().includes(q)
      );
    });
  }, [titles, racks, searchQuery, rackFilter, categoryFilter, collectionFilter]);

  const enrichedTitles = useMemo(
    () =>
      titles.map((t) => ({
        ...t,
        collation_override: collationOverrides[t.id],
        notes_override: notesOverrides[t.id],
      })),
    [titles, collationOverrides, notesOverrides]
  );

  // Selected items resolved cleanly in display order
  const selectedCopiesList = useMemo(
    () => copies.filter((c) => selectedCopyIds.has(c.id)),
    [copies, selectedCopyIds]
  );
  const selectedTitlesList = useMemo(
    () => enrichedTitles.filter((t) => selectedTitleIds.has(t.id)),
    [enrichedTitles, selectedTitleIds]
  );

  const allVisibleCopiesSelected =
    filteredCopies.length > 0 && filteredCopies.every((c) => selectedCopyIds.has(c.id));
  const allVisibleTitlesSelected =
    filteredTitles.length > 0 && filteredTitles.every((t) => selectedTitleIds.has(t.id));

  const toggleCopyCheck = (id: number) => {
    setSelectedCopyIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setPreviewCopyId(id);
  };

  const toggleAllVisibleCopies = () => {
    setSelectedCopyIds((prev) => {
      const next = new Set(prev);
      if (allVisibleCopiesSelected) {
        filteredCopies.forEach((c) => next.delete(c.id));
      } else {
        filteredCopies.forEach((c) => next.add(c.id));
      }
      return next;
    });
  };

  const toggleTitleCheck = (id: number) => {
    setSelectedTitleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setPreviewTitleId(id);
  };

  const toggleAllVisibleTitles = () => {
    setSelectedTitleIds((prev) => {
      const next = new Set(prev);
      if (allVisibleTitlesSelected) {
        filteredTitles.forEach((t) => next.delete(t.id));
      } else {
        filteredTitles.forEach((t) => next.add(t.id));
      }
      return next;
    });
  };

  const activePreviewCopy = useMemo(() => {
    if (previewCopyId) {
      const found = copies.find((c) => c.id === previewCopyId);
      if (found) return found;
    }
    return selectedCopiesList[0] || filteredCopies[0] || copies[0] || null;
  }, [previewCopyId, copies, selectedCopiesList, filteredCopies]);

  const activePreviewTitle = useMemo(() => {
    if (previewTitleId) {
      const found = enrichedTitles.find((t) => t.id === previewTitleId);
      if (found) return found;
    }
    return selectedTitlesList[0] || (filteredTitles[0] ? enrichedTitles.find((e) => e.id === filteredTitles[0].id) : null) || enrichedTitles[0] || null;
  }, [previewTitleId, enrichedTitles, selectedTitlesList, filteredTitles]);

  const previewSpineParts = useMemo(
    () => (activePreviewCopy ? formatSpineLabelParts(activePreviewCopy, labelOpts) : null),
    [activePreviewCopy, labelOpts]
  );

  const previewBookCardModel = useMemo(
    () => (activePreviewCopy ? buildBookCardModel(activePreviewCopy, bookCardOpts) : null),
    [activePreviewCopy, bookCardOpts]
  );

  const previewCardModels = useMemo(() => {
    if (!activePreviewTitle) return [];
    const types =
      cardOpts.cardType === 'ALL_3'
        ? (['PENGARANG', 'JUDUL', 'SUBJEK'] as const)
        : ([cardOpts.cardType] as const);
    return types.map((ct) => buildCatalogCardModel(activePreviewTitle, ct, cardOpts));
  }, [activePreviewTitle, cardOpts]);

  const handlePrintLabelsPdf = (mode: 'SELECTED' | 'ALL') => {
    const target = mode === 'SELECTED' ? selectedCopiesList : copies;
    if (target.length === 0) {
      showToast('Pilih minimal 1 eksemplar buku atau klik Cetak Semua.', 'error');
      return;
    }
    downloadSpineLabelsPdf(target, labelOpts, mode === 'ALL' ? 'semua' : `${target.length}-eksemplar`);
    showToast(`PDF ${target.length} label punggung buku (${labelOpts.size === '3x5' ? '3×5 cm' : '3×4 cm'}) siap dicetak.`);
  };

  const handlePrintBookCardsPdf = (mode: 'SELECTED' | 'ALL') => {
    const target = mode === 'SELECTED' ? selectedCopiesList : copies;
    if (target.length === 0) {
      showToast('Pilih minimal 1 eksemplar buku atau klik Cetak Semua Kartu Buku.', 'error');
      return;
    }
    downloadBookCardsPdf(target, bookCardOpts, mode === 'ALL' ? 'semua' : `${target.length}-eksemplar`);
    showToast(`PDF ${target.length} Kartu Buku (7,5 × 12,5 cm Potret) siap dicetak.`);
  };

  const handlePrintCardsPdf = (mode: 'SELECTED' | 'ALL') => {
    const target = mode === 'SELECTED' ? selectedTitlesList : enrichedTitles;
    if (target.length === 0) {
      showToast('Pilih minimal 1 judul buku atau klik Cetak Semua Kartu Katalog.', 'error');
      return;
    }
    downloadCatalogCardsPdf(target, cardOpts, mode === 'ALL' ? 'semua' : `${target.length}-judul`);
    const mult = cardOpts.cardType === 'ALL_3' ? 3 : 1;
    showToast(`PDF ${target.length * mult} kartu katalog (7,5 × 12,5 cm) siap dicetak.`);
  };

  const triggerBrowserPrintLabels = (mode: 'SELECTED' | 'ALL') => {
    const target = mode === 'SELECTED' ? selectedCopiesList : copies;
    if (target.length === 0) {
      showToast('Pilih minimal 1 eksemplar buku terlebih dahulu.', 'error');
      return;
    }
    flushSync(() => {
      setBrowserPrintState({ kind: 'LABELS', items: target });
    });
    const t0 = performance.now();
    window.print();
    const elapsed = performance.now() - t0;
    if (elapsed < 80 && window.self !== window.top) {
      downloadSpineLabelsPdf(target, labelOpts, mode === 'ALL' ? 'semua' : `${target.length}-eksemplar`);
      showToast('Dialog print browser diblokir di mode preview — PDF Label Punggung otomatis diunduh.', 'info');
      setBrowserPrintState({ kind: 'NONE' });
    }
  };

  const triggerBrowserPrintBookCards = (mode: 'SELECTED' | 'ALL') => {
    const target = mode === 'SELECTED' ? selectedCopiesList : copies;
    if (target.length === 0) {
      showToast('Pilih minimal 1 eksemplar buku terlebih dahulu.', 'error');
      return;
    }
    flushSync(() => {
      setBrowserPrintState({ kind: 'BOOK_CARDS', items: target });
    });
    const t0 = performance.now();
    window.print();
    const elapsed = performance.now() - t0;
    if (elapsed < 80 && window.self !== window.top) {
      downloadBookCardsPdf(target, bookCardOpts, mode === 'ALL' ? 'semua' : `${target.length}-eksemplar`);
      showToast('Dialog print browser diblokir di mode preview — PDF Kartu Buku otomatis diunduh.', 'info');
      setBrowserPrintState({ kind: 'NONE' });
    }
  };

  const triggerBrowserPrintCards = (mode: 'SELECTED' | 'ALL') => {
    const target = mode === 'SELECTED' ? selectedTitlesList : enrichedTitles;
    if (target.length === 0) {
      showToast('Pilih minimal 1 judul buku terlebih dahulu.', 'error');
      return;
    }
    flushSync(() => {
      setBrowserPrintState({ kind: 'CARDS', items: target });
    });
    const t0 = performance.now();
    window.print();
    const elapsed = performance.now() - t0;
    if (elapsed < 80 && window.self !== window.top) {
      downloadCatalogCardsPdf(target, cardOpts, mode === 'ALL' ? 'semua' : `${target.length}-judul`);
      showToast('Dialog print browser diblokir di mode preview — PDF Kartu Katalog otomatis diunduh.', 'info');
      setBrowserPrintState({ kind: 'NONE' });
    }
  };

  const cardPrintModelsForBrowser = useMemo(() => {
    if (browserPrintState.kind !== 'CARDS') return [];
    const types =
      cardOpts.cardType === 'ALL_3'
        ? (['PENGARANG', 'JUDUL', 'SUBJEK'] as const)
        : ([cardOpts.cardType] as const);
    return browserPrintState.items.flatMap((t) => types.map((ct) => ({ titleItem: t, model: buildCatalogCardModel(t, ct, cardOpts) })));
  }, [browserPrintState, cardOpts]);

  return (
    <div className="space-y-6">
      {browserPrintState.kind !== 'NONE' && (
        <style media="print">{`
          @page {
            size: ${browserPrintState.kind === 'CARDS' && cardOpts.paperOrientation === 'landscape' ? 'A4 landscape' : 'A4 portrait'};
            margin: 10mm;
          }
        `}</style>
      )}

      {/* Workspace UI (hidden during direct browser print) */}
      <div className="no-print space-y-5">
        {/* Top Header & Tab Switcher */}
        <div className="rounded-xl bg-white border border-slate-200 p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Tag className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">Cetak Label Punggung, Kartu Katalog &amp; Kartu Buku</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Format standar Perpustakaan SMP IT Albashiroh Turen (Label 3×5 / 3×4 cm, Kartu Katalog 7,5×12,5 cm, dan Kartu Buku 7,5×12,5 cm Potret).
              </p>
            </div>
          </div>

          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start lg:self-auto">
            <button
              type="button"
              onClick={() => setActiveTab('labels')}
              className={`px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'labels' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Label Punggung ({copies.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('cards')}
              className={`px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'cards' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Kartu Katalog ({titles.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('bookCards')}
              className={`px-3 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'bookCards' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Kartu Buku ({copies.length})
            </button>
          </div>
        </div>

        {/* Filter & Batch Action Bar */}
        <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-5 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  activeTab === 'labels' || activeTab === 'bookCards'
                    ? 'Cari judul, pengarang, DDC, atau no. induk...'
                    : 'Cari judul, pengarang, subjek, ISBN, atau DDC...'
                }
                className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
              />
            </div>
            <div className="md:col-span-3">
              <select
                value={rackFilter}
                onChange={(e) => setRackFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Rak</option>
                <option value="__NONE__">Belum Ditentukan Rak</option>
                {racks.map((r) => (
                  <option key={r.id} value={String(r.id)}>
                    {r.code} · {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Kategori</option>
                <option value="__NONE__">Tanpa Kategori</option>
                {categories.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <select
                value={collectionFilter}
                onChange={(e) => setCollectionFilter(e.target.value as '' | 'UMUM' | 'R' | 'F')}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Semua Jenis</option>
                <option value="UMUM">Umum / Pelajaran</option>
                <option value="R">Referensi (R)</option>
                <option value="F">Fiksi / Novel (F)</option>
              </select>
            </div>
          </div>

          {/* Action Toolbar for Active Tab */}
          {activeTab === 'labels' || activeTab === 'bookCards' ? (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={toggleAllVisibleCopies}
                  disabled={filteredCopies.length === 0}
                  className="px-3 py-1.5 font-medium text-slate-700 bg-slate-50 border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {allVisibleCopiesSelected ? <CheckSquare className="w-3.5 h-3.5 text-emerald-700" /> : <Square className="w-3.5 h-3.5" />}
                  <span>{allVisibleCopiesSelected ? 'Batal Pilih Tampil' : `Pilih Semua Tampil (${filteredCopies.length})`}</span>
                </button>
                {selectedCopyIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedCopyIds(new Set())}
                    className="px-2.5 py-1.5 font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Kosongkan ({selectedCopyIds.size})</span>
                  </button>
                )}
                <span className="text-slate-500 tabular-nums">
                  Terpilih: <strong className="text-slate-900">{selectedCopyIds.size}</strong> / {copies.length} eksemplar
                </span>
              </div>

              {activeTab === 'labels' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedCopiesList.length === 0}
                    onClick={() => handlePrintLabelsPdf('SELECTED')}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    <span>Cetak Terpilih ({selectedCopiesList.length})</span>
                  </button>
                  <button
                    type="button"
                    disabled={copies.length === 0}
                    onClick={() => handlePrintLabelsPdf('ALL')}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    <span>Cetak Semua Label ({copies.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('bookCards')}
                    className="px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    <span>Cetak Kartu Buku</span>
                  </button>
                  <button
                    type="button"
                    disabled={copies.length === 0}
                    onClick={() => triggerBrowserPrintLabels(selectedCopiesList.length > 0 ? 'SELECTED' : 'ALL')}
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print Langsung</span>
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={selectedCopiesList.length === 0}
                    onClick={() => handlePrintBookCardsPdf('SELECTED')}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    <span>Cetak Kartu Buku Terpilih ({selectedCopiesList.length})</span>
                  </button>
                  <button
                    type="button"
                    disabled={copies.length === 0}
                    onClick={() => handlePrintBookCardsPdf('ALL')}
                    className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    <span>Cetak Semua Kartu Buku ({copies.length})</span>
                  </button>
                  <button
                    type="button"
                    disabled={copies.length === 0}
                    onClick={() => triggerBrowserPrintBookCards(selectedCopiesList.length > 0 ? 'SELECTED' : 'ALL')}
                    className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Print Langsung</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={toggleAllVisibleTitles}
                  disabled={filteredTitles.length === 0}
                  className="px-3 py-1.5 font-medium text-slate-700 bg-slate-50 border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {allVisibleTitlesSelected ? <CheckSquare className="w-3.5 h-3.5 text-emerald-700" /> : <Square className="w-3.5 h-3.5" />}
                  <span>{allVisibleTitlesSelected ? 'Batal Pilih Tampil' : `Pilih Semua Tampil (${filteredTitles.length})`}</span>
                </button>
                {selectedTitleIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedTitleIds(new Set())}
                    className="px-2.5 py-1.5 font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Kosongkan ({selectedTitleIds.size})</span>
                  </button>
                )}
                <span className="text-slate-500 tabular-nums">
                  Terpilih: <strong className="text-slate-900">{selectedTitleIds.size}</strong> / {titles.length} judul
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={selectedTitlesList.length === 0}
                  onClick={() => handlePrintCardsPdf('SELECTED')}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>Cetak Kartu Terpilih ({selectedTitlesList.length})</span>
                </button>
                <button
                  type="button"
                  disabled={titles.length === 0}
                  onClick={() => handlePrintCardsPdf('ALL')}
                  className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  <span>Cetak Semua Kartu Katalog ({titles.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('bookCards')}
                  className="px-3 py-2 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>Cetak Kartu Buku</span>
                </button>
                <button
                  type="button"
                  disabled={titles.length === 0}
                  onClick={() => triggerBrowserPrintCards(selectedTitlesList.length > 0 ? 'SELECTED' : 'ALL')}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Langsung</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Main 2-Column Content: Checklist Table + Live 1:1 Format Studio */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left 7 cols: Checklist Table */}
          <div className="xl:col-span-7 rounded-xl bg-white border border-slate-200 overflow-hidden">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Memuat data koleksi katalog...</div>
            ) : activeTab === 'labels' || activeTab === 'bookCards' ? (
              filteredCopies.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <Library className="w-8 h-8 text-slate-300 mx-auto" />
                  <div className="text-sm font-semibold text-slate-700">Tidak ada eksemplar yang cocok</div>
                  <p className="text-xs text-slate-500">Ubah kata kunci pencarian atau reset filter rak dan kategori.</p>
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10">
                      <tr>
                        <th className="py-2.5 px-3 w-10 text-center">
                          <input
                            type="checkbox"
                            aria-label="Pilih semua label tampil"
                            checked={allVisibleCopiesSelected}
                            onChange={toggleAllVisibleCopies}
                            className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                          />
                        </th>
                        <th className="py-2.5 px-3 font-semibold text-slate-700">No. Induk</th>
                        <th className="py-2.5 px-3 font-semibold text-slate-700">Judul &amp; Pengarang</th>
                        <th className="py-2.5 px-3 font-semibold text-slate-700">Rak</th>
                        <th className="py-2.5 px-3 font-semibold text-slate-700 text-right">Nomor Panggil</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredCopies.map((cp) => {
                        const checked = selectedCopyIds.has(cp.id);
                        const isInspected = activePreviewCopy?.id === cp.id;
                        const parts = formatSpineLabelParts(cp, labelOpts);
                        const callStr = [parts.collectionCode, parts.ddc, parts.authorCode, parts.titleCode, parts.copyCode]
                          .filter(Boolean)
                          .join(' ');
                        return (
                          <tr
                            key={cp.id}
                            onClick={() => toggleCopyCheck(cp.id)}
                            className={`cursor-pointer transition-colors ${
                              checked
                                ? 'bg-emerald-50/70 hover:bg-emerald-50'
                                : isInspected
                                ? 'bg-slate-50'
                                : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="py-2.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleCopyCheck(cp.id)}
                                aria-label={`Pilih label ${cp.accession_number}`}
                                className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                              />
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                              {cp.accession_number}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-slate-900 line-clamp-1">{cp.title}</div>
                              <div className="text-[11px] text-slate-500 line-clamp-1">
                                {cp.author || 'Tanpa Pengarang'}
                                {cp.total_title_copies > 1 ? ` · c.${cp.copy_index}/${cp.total_title_copies}` : ''}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                              {cp.rack_code || '-'}
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-800 text-right whitespace-nowrap tabular-nums">
                              {callStr}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            ) : filteredTitles.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Library className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="text-sm font-semibold text-slate-700">Tidak ada judul buku yang cocok</div>
                <p className="text-xs text-slate-500">Ubah kata kunci pencarian atau reset filter rak dan kategori.</p>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[640px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10">
                    <tr>
                      <th className="py-2.5 px-3 w-10 text-center">
                        <input
                          type="checkbox"
                          aria-label="Pilih semua judul tampil"
                          checked={allVisibleTitlesSelected}
                          onChange={toggleAllVisibleTitles}
                          className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                        />
                      </th>
                      <th className="py-2.5 px-3 font-semibold text-slate-700">DDC</th>
                      <th className="py-2.5 px-3 font-semibold text-slate-700">Judul &amp; Pengarang</th>
                      <th className="py-2.5 px-3 font-semibold text-slate-700">Impresum</th>
                      <th className="py-2.5 px-3 font-semibold text-slate-700 text-right">Eks.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredTitles.map((t) => {
                      const checked = selectedTitleIds.has(t.id);
                      const isInspected = activePreviewTitle?.id === t.id;
                      const colCode = resolveCollectionCode(t, cardOpts.collectionCodeMode);
                      const ddcText = colCode ? `${colCode} ${t.ddc_class || '000'}` : t.ddc_class || '000';
                      const imprintShort = [t.publish_place, t.publisher, t.publish_year].filter(Boolean).join(', ');
                      return (
                        <tr
                          key={t.id}
                          onClick={() => toggleTitleCheck(t.id)}
                          className={`cursor-pointer transition-colors ${
                            checked
                              ? 'bg-emerald-50/70 hover:bg-emerald-50'
                              : isInspected
                              ? 'bg-slate-50'
                              : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-2.5 px-3 text-center" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleTitleCheck(t.id)}
                              aria-label={`Pilih kartu katalog ${t.title}`}
                              className="w-4 h-4 rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                            />
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] font-semibold text-slate-900 whitespace-nowrap tabular-nums">
                            {ddcText}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-medium text-slate-900 line-clamp-1">{t.title}</div>
                            <div className="text-[11px] text-slate-500 line-clamp-1">
                              {t.author || 'Tanpa Pengarang'}
                              {t.subject ? ` · ${t.subject}` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-slate-600 line-clamp-1">
                            {imprintShort || '-'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                            {t.total_copies}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Right 5 cols: Configuration + Live WYSIWYG Preview */}
          <div className="xl:col-span-5 space-y-4">
            {activeTab === 'labels' ? (
              <>
                <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3 text-xs">
                  <div className="font-bold text-slate-900 border-b border-slate-100 pb-2">
                    Pengaturan Format Label Punggung Buku
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Ukuran Stiker</label>
                      <select
                        value={labelOpts.size}
                        onChange={(e) => setLabelOpts((o) => ({ ...o, size: e.target.value as SpineLabelSize }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="3x5">3 cm × 5 cm (25 label/A4)</option>
                        <option value="3x4">3 cm × 4 cm (30 label/A4, TJ 103/121)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Kode Koleksi (R / F)</label>
                      <select
                        value={labelOpts.collectionCodeMode}
                        onChange={(e) =>
                          setLabelOpts((o) => ({ ...o, collectionCodeMode: e.target.value as CollectionCodeMode }))
                        }
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="AUTO">Otomatis (R Referensi / F Fiksi)</option>
                        <option value="NONE">Tanpa Kode (Pelajaran / Umum)</option>
                        <option value="R">Paksa R (Referensi)</option>
                        <option value="F">Paksa F (Fiksi / Novel)</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 mb-1">Header Nama Perpustakaan (Baris Atas)</label>
                      <input
                        value={labelOpts.libraryHeader}
                        onChange={(e) => setLabelOpts((o) => ({ ...o, libraryHeader: e.target.value }))}
                        placeholder="PERPUSTAKAAN SMP IT ALBASHIROH"
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg uppercase"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Nomor Kopi (c.1, c.2)</label>
                      <select
                        value={labelOpts.copyLabelMode}
                        onChange={(e) => setLabelOpts((o) => ({ ...o, copyLabelMode: e.target.value as CopyLabelMode }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="MULTI_ONLY">Otomatis jika &gt; 1 eksemplar</option>
                        <option value="ALWAYS">Selalu tampilkan c.N</option>
                        <option value="NEVER">Sembunyikan c.N</option>
                      </select>
                    </div>
                    <div className="flex flex-col justify-end gap-1.5 pb-1">
                      <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700">
                        <input
                          type="checkbox"
                          checked={labelOpts.showBarcode}
                          onChange={(e) => setLabelOpts((o) => ({ ...o, showBarcode: e.target.checked }))}
                          className="rounded border-slate-300 text-emerald-700"
                        />
                        <span>Tampilkan No. Induk di bawah</span>
                      </label>
                      <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700">
                        <input
                          type="checkbox"
                          checked={labelOpts.showCutGuides}
                          onChange={(e) => setLabelOpts((o) => ({ ...o, showCutGuides: e.target.checked }))}
                          className="rounded border-slate-300 text-emerald-700"
                        />
                        <span>Garis potong stiker</span>
                      </label>
                    </div>
                  </div>
                </div>

                {/* Live Label WYSIWYG Preview */}
                <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs border-b border-slate-100 pb-2">
                    <span className="font-bold text-slate-900">Pratinjau Label Punggung (Skala Panduan)</span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {labelOpts.size === '3x5' ? '3 cm × 5 cm' : '3 cm × 4 cm'}
                    </span>
                  </div>

                  {previewSpineParts && activePreviewCopy ? (
                    <div className="flex flex-col sm:flex-row items-center gap-5 py-2">
                      <div
                        className="bg-white border border-slate-700 flex flex-col justify-between shrink-0 select-none"
                        style={{
                          width: '132px',
                          height: labelOpts.size === '3x5' ? '220px' : '176px',
                        }}
                      >
                        <div className="bg-[#1E3A8A] text-white text-center px-1.5 py-2 font-bold leading-tight text-[9px] tracking-wide uppercase">
                          {previewSpineParts.libraryHeaderLines.map((line, idx) => (
                            <div key={idx}>{line}</div>
                          ))}
                        </div>

                        <div className="flex-1 flex flex-col items-center justify-center px-2 text-center text-slate-950 leading-snug">
                          {previewSpineParts.collectionCode && (
                            <div className="text-[15px] font-bold tracking-tight">{previewSpineParts.collectionCode}</div>
                          )}
                          <div className="text-[16px] font-bold tracking-tight">{previewSpineParts.ddc}</div>
                          <div className="text-[15px] font-bold tracking-wide">{previewSpineParts.authorCode}</div>
                          <div className="text-[15px] font-bold">{previewSpineParts.titleCode}</div>
                          {previewSpineParts.copyCode && (
                            <div className="text-[13px] font-medium text-slate-800 mt-0.5">{previewSpineParts.copyCode}</div>
                          )}
                        </div>

                        {previewSpineParts.barcodeText && (
                          <div className="border-t border-slate-200 py-1 text-center font-mono text-[10px] text-slate-800 tabular-nums">
                            {previewSpineParts.barcodeText}
                          </div>
                        )}
                      </div>

                      <div className="text-xs space-y-1.5 text-slate-600">
                        <div className="font-semibold text-slate-900">{activePreviewCopy.title}</div>
                        <div>Pengarang: {activePreviewCopy.author || '-'}</div>
                        <div>No. Induk: <span className="font-mono text-slate-800">{activePreviewCopy.accession_number}</span></div>
                        <div>Posisi tempel standar: tepat <strong>3 cm dari ujung bawah</strong> punggung buku, dilapisi selotip bening lebar 5 cm.</div>
                      </div>
                    </div>
                  ) : (
                    <div className="py-8 text-center text-xs text-slate-400">Belum ada buku untuk dipratinjau.</div>
                  )}
                </div>
              </>
            ) : activeTab === 'bookCards' ? (
              <>
                <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3 text-xs">
                  <div className="font-bold text-slate-900 border-b border-slate-100 pb-2">
                    Pengaturan Kartu Buku (Potret 7,5 × 12,5 cm · Margin 0,2 cm)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 mb-1">Header Nama Perpustakaan / Sekolah</label>
                      <input
                        value={bookCardOpts.libraryHeader}
                        onChange={(e) => setBookCardOpts((o) => ({ ...o, libraryHeader: e.target.value }))}
                        placeholder="PERPUSTAKAAN SMP IT ALBASHIROH TUREN"
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg uppercase"
                      />
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Kode Koleksi (R / F)</label>
                      <select
                        value={bookCardOpts.collectionCodeMode}
                        onChange={(e) =>
                          setBookCardOpts((o) => ({ ...o, collectionCodeMode: e.target.value as CollectionCodeMode }))
                        }
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="AUTO">Otomatis (R / F / Umum)</option>
                        <option value="NONE">Tanpa Kode</option>
                        <option value="R">Paksa R (Referensi)</option>
                        <option value="F">Paksa F (Fiksi)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Nomor Kopi (c.1, c.2)</label>
                      <select
                        value={bookCardOpts.copyLabelMode}
                        onChange={(e) =>
                          setBookCardOpts((o) => ({ ...o, copyLabelMode: e.target.value as CopyLabelMode }))
                        }
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="MULTI_ONLY">Otomatis jika &gt; 1 eksemplar</option>
                        <option value="ALWAYS">Selalu tampilkan c.N</option>
                        <option value="NEVER">Sembunyikan c.N</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Jumlah Baris Isian Peminjam</label>
                      <input
                        type="number"
                        min={5}
                        max={15}
                        value={bookCardOpts.rowCount}
                        onChange={(e) =>
                          setBookCardOpts((o) => ({
                            ...o,
                            rowCount: Math.max(5, Math.min(15, Number(e.target.value) || 11)),
                          }))
                        }
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                      />
                    </div>
                    <div className="flex items-end pb-2">
                      <label className="inline-flex items-center gap-2 cursor-pointer text-slate-700">
                        <input
                          type="checkbox"
                          checked={bookCardOpts.showCutGuides}
                          onChange={(e) => setBookCardOpts((o) => ({ ...o, showCutGuides: e.target.checked }))}
                          className="rounded border-slate-300 text-emerald-700"
                        />
                        <span>Garis batas potong 7,5×12,5 cm</span>
                      </label>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono tabular-nums">
                    Kolom bersih 7,1 cm: Tgl Pinjam 1,3 | Peminjam/Kelas 2,9 | Prf 0,8 | Tgl Kembali 1,3 | Prf 0,8 cm (4 kartu/A4 Potret)
                  </div>
                </div>

                {/* Live Kartu Buku WYSIWYG Preview */}
                <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs border-b border-slate-100 pb-2">
                    <span className="font-bold text-slate-900">Pratinjau Kartu Buku (Potret 7,5 × 12,5 cm)</span>
                    <span className="font-mono text-[11px] text-slate-500">Margin 0,2 cm · Tabel 7,1 cm</span>
                  </div>

                  {previewBookCardModel ? (
                    <div className="py-1 flex justify-center">
                      <div
                        className="bg-white border border-slate-500 text-slate-950 flex flex-col select-none"
                        style={{
                          width: '284px',
                          aspectRatio: '75 / 125',
                          padding: '9px 7.5px',
                        }}
                      >
                        <div className="border border-slate-900 bg-slate-50 py-1.5 px-1 text-center shrink-0">
                          <div className="text-[11px] font-bold tracking-wide leading-tight">
                            {previewBookCardModel.headerTitle}
                          </div>
                          <div className="text-[8.5px] font-bold uppercase leading-tight mt-0.5 truncate">
                            {previewBookCardModel.headerSubtitle}
                          </div>
                        </div>

                        <div className="border-x border-b border-slate-900 px-1.5 py-1.5 text-[9px] leading-[1.35] space-y-0.5 shrink-0">
                          <div className="grid grid-cols-[62px_6px_1fr] items-baseline">
                            <span className="font-semibold">No. Panggil</span>
                            <span>:</span>
                            <span className="font-mono font-bold truncate">{previewBookCardModel.callNumber}</span>
                          </div>
                          <div className="grid grid-cols-[62px_6px_1fr] items-baseline">
                            <span className="font-semibold">No. Induk</span>
                            <span>:</span>
                            <span className="font-mono truncate">{previewBookCardModel.accessionNumber}</span>
                          </div>
                          <div className="grid grid-cols-[62px_6px_1fr] items-baseline">
                            <span className="font-semibold">Pengarang</span>
                            <span>:</span>
                            <span className="truncate">{previewBookCardModel.author}</span>
                          </div>
                          <div className="grid grid-cols-[62px_6px_1fr] items-start">
                            <span className="font-semibold">Judul</span>
                            <span>:</span>
                            <span className="line-clamp-2 min-h-[24px]">{previewBookCardModel.title}</span>
                          </div>
                        </div>

                        <div className="flex-1 flex flex-col border-x border-b border-slate-900 overflow-hidden">
                          <table className="w-full h-full border-collapse table-fixed text-[7.5px]">
                            <colgroup>
                              <col style={{ width: '18.31%' }} />
                              <col style={{ width: '40.85%' }} />
                              <col style={{ width: '11.27%' }} />
                              <col style={{ width: '18.31%' }} />
                              <col style={{ width: '11.27%' }} />
                            </colgroup>
                            <thead>
                              <tr className="bg-slate-100 border-b border-slate-900 font-bold text-center leading-tight">
                                <th className="py-1 border-r border-slate-900 font-bold">
                                  Tgl
                                  <br />
                                  Pinjam
                                </th>
                                <th className="py-1 border-r border-slate-900 font-bold">
                                  Nama Peminjam
                                  <br />/ Kelas
                                </th>
                                <th className="py-1 border-r border-slate-900 font-bold">Prf</th>
                                <th className="py-1 border-r border-slate-900 font-bold">
                                  Tgl
                                  <br />
                                  Kembali
                                </th>
                                <th className="py-1 font-bold">Prf</th>
                              </tr>
                            </thead>
                            <tbody>
                              {Array.from({ length: Math.max(5, Math.min(15, bookCardOpts.rowCount)) }).map((_, rIdx, arr) => (
                                <tr
                                  key={rIdx}
                                  className={rIdx < arr.length - 1 ? 'border-b border-slate-800' : ''}
                                >
                                  <td className="border-r border-slate-900">&nbsp;</td>
                                  <td className="border-r border-slate-900">&nbsp;</td>
                                  <td className="border-r border-slate-900">&nbsp;</td>
                                  <td className="border-r border-slate-900">&nbsp;</td>
                                  <td>&nbsp;</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="py-8 text-center text-xs text-slate-400">Belum ada buku untuk dipratinjau.</div>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3 text-xs">
                  <div className="font-bold text-slate-900 border-b border-slate-100 pb-2">
                    Pengaturan Kartu Katalog Baku (7,5 × 12,5 cm · AACR2/ISBD)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 mb-1">Jenis Kartu Katalog</label>
                      <select
                        value={cardOpts.cardType}
                        onChange={(e) => setCardOpts((o) => ({ ...o, cardType: e.target.value as CatalogCardPrintType }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        {Object.entries(CARD_TYPE_LABELS).map(([k, lbl]) => (
                          <option key={k} value={k}>
                            {lbl}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Tata Letak Kertas A4</label>
                      <select
                        value={cardOpts.paperOrientation}
                        onChange={(e) =>
                          setCardOpts((o) => ({ ...o, paperOrientation: e.target.value as 'landscape' | 'portrait' }))
                        }
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="landscape">A4 Lanskap (4 kartu/lembar, 2×2)</option>
                        <option value="portrait">A4 Potret (3 kartu/lembar, 1×3)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Kode Koleksi Nomor Panggil</label>
                      <select
                        value={cardOpts.collectionCodeMode}
                        onChange={(e) =>
                          setCardOpts((o) => ({ ...o, collectionCodeMode: e.target.value as CollectionCodeMode }))
                        }
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="AUTO">Otomatis (R / F / Umum)</option>
                        <option value="NONE">Tanpa Kode Huruf</option>
                        <option value="R">Paksa R (Referensi)</option>
                        <option value="F">Paksa F (Fiksi)</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                      <input
                        type="checkbox"
                        checked={cardOpts.showAccessionNumber}
                        onChange={(e) => setCardOpts((o) => ({ ...o, showAccessionNumber: e.target.checked }))}
                        className="rounded border-slate-300 text-emerald-700"
                      />
                      <span>No. Induk pojok kiri bawah</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                      <input
                        type="checkbox"
                        checked={cardOpts.showRodHole}
                        onChange={(e) => setCardOpts((o) => ({ ...o, showRodHole: e.target.checked }))}
                        className="rounded border-slate-300 text-emerald-700"
                      />
                      <span>Lubang laci (∅ 0,8 cm)</span>
                    </label>
                    <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-700">
                      <input
                        type="checkbox"
                        checked={cardOpts.showGuideLines}
                        onChange={(e) => setCardOpts((o) => ({ ...o, showGuideLines: e.target.checked }))}
                        className="rounded border-slate-300 text-emerald-700"
                      />
                      <span>Garis indensi 0,5 / 1,5 / 2,0 cm</span>
                    </label>
                  </div>

                  {activePreviewTitle && (
                    <div className="pt-2 border-t border-slate-100 space-y-2">
                      <div className="font-semibold text-slate-800">
                        Lengkapi Kolasi / Catatan (Opsional untuk "{activePreviewTitle.title}"):
                      </div>
                      <div className="grid grid-cols-1 gap-2">
                        <input
                          value={collationOverrides[activePreviewTitle.id] ?? activePreviewTitle.description ?? ''}
                          onChange={(e) =>
                            setCollationOverrides((prev) => ({ ...prev, [activePreviewTitle.id]: e.target.value }))
                          }
                          placeholder="Kolasi fisik, mis. 420 hlm. : ilus. ; 23 cm."
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                        />
                        <input
                          value={notesOverrides[activePreviewTitle.id] ?? ''}
                          onChange={(e) =>
                            setNotesOverrides((prev) => ({ ...prev, [activePreviewTitle.id]: e.target.value }))
                          }
                          placeholder="Catatan tambahan, mis. Bibliografi : hlm. 405-412. Indeks."
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg font-mono"
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Live AACR2 Catalog Card Preview */}
                <div className="rounded-xl bg-white border border-slate-200 p-4 space-y-3">
                  <div className="flex items-center justify-between text-xs border-b border-slate-100 pb-2">
                    <span className="font-bold text-slate-900">Pratinjau Kartu Katalog (12,5 × 7,5 cm)</span>
                    <span className="font-mono text-[11px] text-slate-500">Batas 0,5 · 1,5 · 2,0 cm</span>
                  </div>

                  {previewCardModels.length > 0 ? (
                    <div className="space-y-4">
                      {previewCardModels.map((model, mIdx) => (
                        <div key={mIdx} className="space-y-1">
                          {cardOpts.cardType === 'ALL_3' && (
                            <div className="text-[11px] font-semibold text-slate-600">{CARD_TYPE_LABELS[model.cardType]}</div>
                          )}
                          <div
                            className="relative bg-white border border-slate-500 mx-auto overflow-hidden font-mono text-[10px] leading-[1.35] text-slate-950 select-text"
                            style={{ width: '100%', maxWidth: '472px', aspectRatio: '125 / 75' }}
                          >
                            {/* Indentation guide lines at 4% (0.5cm), 12% (1.5cm), 16% (2.0cm) */}
                            {cardOpts.showGuideLines && (
                              <>
                                <div className="absolute top-0 bottom-0 border-l border-dashed border-red-400/80" style={{ left: '4%' }} />
                                <div className="absolute top-0 bottom-0 border-l border-dashed border-emerald-500/80" style={{ left: '12%' }} />
                                <div className="absolute top-0 bottom-0 border-l border-dashed border-blue-500/80" style={{ left: '16%' }} />
                              </>
                            )}

                            {/* Call number top-left at 0.5 cm (4%) */}
                            <div className="absolute top-[8%] font-bold leading-tight" style={{ left: '4%' }}>
                              {model.callLines.map((cl, idx) => (
                                <div key={idx}>{cl}</div>
                              ))}
                            </div>

                            {/* Accession number bottom-left at 0.5 cm (4%) */}
                            {model.accessionNumber && (
                              <div className="absolute bottom-[10%] font-bold" style={{ left: '4%' }}>
                                {model.accessionNumber}
                              </div>
                            )}

                            {/* Main card text body with 1.5cm (12%) and 2.0cm (16%) stops */}
                            <div className="absolute top-[8%] right-[4%]" style={{ left: '12%' }}>
                              {model.addedHeadingLine && (
                                <div
                                  className={model.cardType === 'SUBJEK' ? 'font-bold' : ''}
                                  style={{ paddingLeft: '4.76%' }}
                                >
                                  {model.addedHeadingLine}
                                </div>
                              )}
                              {model.mainHeadingLine && (
                                <div className="font-bold">{model.mainHeadingLine}</div>
                              )}
                              {model.titleImprintPara && (
                                <p style={{ textIndent: '4.76%' }}>{model.titleImprintPara}</p>
                              )}
                              {model.collationPara && (
                                <p style={{ textIndent: '4.76%' }}>{model.collationPara}</p>
                              )}
                              {(model.noteLines.length > 0 || model.isbnLine) && (
                                <div className="mt-1.5">
                                  {model.noteLines.map((nl, nIdx) => (
                                    <p key={nIdx} style={{ textIndent: '4.76%' }}>
                                      {nl}
                                    </p>
                                  ))}
                                  {model.isbnLine && <p style={{ textIndent: '4.76%' }}>{model.isbnLine}</p>}
                                </div>
                              )}
                              {model.tracingPara && (
                                <p className="mt-1.5" style={{ textIndent: '4.76%' }}>
                                  {model.tracingPara}
                                </p>
                              )}
                            </div>

                            {/* Rod hole ∅ 0.8cm at horizontal center, 1cm from bottom */}
                            {cardOpts.showRodHole && (
                              <div
                                className="absolute rounded-full border border-slate-400 bg-slate-100 -translate-x-1/2"
                                style={{
                                  width: '6.4%',
                                  aspectRatio: '1 / 1',
                                  left: '50%',
                                  bottom: '8%',
                                }}
                              />
                            )}
                          </div>
                        </div>
                      ))}
                      {cardOpts.showGuideLines && (
                        <div className="text-[11px] text-slate-500 flex flex-wrap justify-center gap-4">
                          <span className="text-red-600">Merah: 0,5 cm (Panggil &amp; Induk)</span>
                          <span className="text-emerald-700">Hijau: 1,5 cm (Indensi Ke-1)</span>
                          <span className="text-blue-700">Biru: 2,0 cm (Indensi Ke-2)</span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="py-8 text-center text-xs text-slate-400">Belum ada judul buku untuk dipratinjau.</div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Print-Only Sheet (when browser print succeeds directly outside restrictive iframe) */}
      {browserPrintState.kind === 'LABELS' && (
        <div className="hidden print-only">
          <div className="flex flex-wrap gap-[5mm]">
            {browserPrintState.items.map((cp) => {
              const p = formatSpineLabelParts(cp, labelOpts);
              return (
                <div
                  key={cp.id}
                  className="border border-slate-700 flex flex-col justify-between bg-white print-avoid-break"
                  style={{ width: '30mm', height: labelOpts.size === '3x5' ? '50mm' : '40mm' }}
                >
                  <div className="bg-[#1E3A8A] text-white text-center px-1 py-1 font-bold uppercase text-[6pt] leading-tight">
                    {p.libraryHeaderLines.map((l, i) => (
                      <div key={i}>{l}</div>
                    ))}
                  </div>
                  <div className="flex-1 flex flex-col items-center justify-center text-center text-black leading-tight px-1">
                    {p.collectionCode && <div className="text-[10.5pt] font-bold">{p.collectionCode}</div>}
                    <div className="text-[11pt] font-bold">{p.ddc}</div>
                    <div className="text-[10.5pt] font-bold">{p.authorCode}</div>
                    <div className="text-[10.5pt] font-bold">{p.titleCode}</div>
                    {p.copyCode && <div className="text-[8.5pt]">{p.copyCode}</div>}
                  </div>
                  {p.barcodeText && (
                    <div className="border-t border-slate-300 py-0.5 text-center font-mono text-[6.8pt] text-black">
                      {p.barcodeText}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {browserPrintState.kind === 'CARDS' && (
        <div className="hidden print-only">
          <div className="flex flex-wrap gap-[8mm]">
            {cardPrintModelsForBrowser.map(({ titleItem, model }, idx) => (
              <div
                key={`${titleItem.id}-${model.cardType}-${idx}`}
                className="relative bg-white border border-slate-600 font-mono text-[8pt] leading-[3.55mm] text-black print-avoid-break"
                style={{ width: '125mm', height: '75mm' }}
              >
                <div className="absolute font-bold" style={{ left: '5mm', top: '7mm' }}>
                  {model.callLines.map((c, ci) => (
                    <div key={ci}>{c}</div>
                  ))}
                </div>
                {model.accessionNumber && (
                  <div className="absolute font-bold" style={{ left: '5mm', bottom: '8.5mm' }}>
                    {model.accessionNumber}
                  </div>
                )}
                <div className="absolute" style={{ left: '15mm', top: '7mm', right: '5mm' }}>
                  {model.addedHeadingLine && (
                    <div className={model.cardType === 'SUBJEK' ? 'font-bold' : ''} style={{ paddingLeft: '5mm' }}>
                      {model.addedHeadingLine}
                    </div>
                  )}
                  {model.mainHeadingLine && <div className="font-bold">{model.mainHeadingLine}</div>}
                  {model.titleImprintPara && <p style={{ textIndent: '5mm' }}>{model.titleImprintPara}</p>}
                  {model.collationPara && <p style={{ textIndent: '5mm' }}>{model.collationPara}</p>}
                  {(model.noteLines.length > 0 || model.isbnLine) && (
                    <div style={{ marginTop: '2mm' }}>
                      {model.noteLines.map((nl, ni) => (
                        <p key={ni} style={{ textIndent: '5mm' }}>
                          {nl}
                        </p>
                      ))}
                      {model.isbnLine && <p style={{ textIndent: '5mm' }}>{model.isbnLine}</p>}
                    </div>
                  )}
                  {model.tracingPara && (
                    <p style={{ marginTop: '2mm', textIndent: '5mm' }}>{model.tracingPara}</p>
                  )}
                </div>
                {cardOpts.showRodHole && (
                  <div
                    className="absolute rounded-full border border-slate-400"
                    style={{
                      width: '8mm',
                      height: '8mm',
                      left: '58.5mm',
                      bottom: '6mm',
                    }}
                  />
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {browserPrintState.kind === 'BOOK_CARDS' && (
        <div className="hidden print-only">
          <div className="flex flex-wrap gap-[10mm]">
            {browserPrintState.items.map((cp) => {
              const m = buildBookCardModel(cp, bookCardOpts);
              const rows = Math.max(5, Math.min(15, Math.round(bookCardOpts.rowCount || 11)));
              return (
                <div
                  key={cp.id}
                  className="bg-white border border-slate-500 text-black flex flex-col print-avoid-break"
                  style={{
                    width: '75mm',
                    height: '125mm',
                    paddingTop: '2.5mm',
                    paddingBottom: '2.5mm',
                    paddingLeft: '2mm',
                    paddingRight: '2mm',
                  }}
                >
                  <div className="border border-black bg-slate-100 text-center flex flex-col justify-center shrink-0" style={{ height: '10.5mm' }}>
                    <div className="font-bold text-[8.5pt] leading-tight">{m.headerTitle}</div>
                    <div className="font-bold text-[6.2pt] uppercase leading-tight">{m.headerSubtitle}</div>
                  </div>

                  <div className="border-x border-b border-black px-[1.5mm] py-[1.2mm] text-[6.5pt] leading-[1.35] shrink-0" style={{ height: '23.5mm' }}>
                    <div className="flex">
                      <span className="font-bold w-[16.5mm] shrink-0">No. Panggil</span>
                      <span className="w-[1.5mm]">:</span>
                      <span className="font-mono font-bold truncate">{m.callNumber}</span>
                    </div>
                    <div className="flex">
                      <span className="font-bold w-[16.5mm] shrink-0">No. Induk</span>
                      <span className="w-[1.5mm]">:</span>
                      <span className="font-mono truncate">{m.accessionNumber}</span>
                    </div>
                    <div className="flex">
                      <span className="font-bold w-[16.5mm] shrink-0">Pengarang</span>
                      <span className="w-[1.5mm]">:</span>
                      <span className="truncate">{m.author}</span>
                    </div>
                    <div className="flex items-start">
                      <span className="font-bold w-[16.5mm] shrink-0">Judul</span>
                      <span className="w-[1.5mm]">:</span>
                      <span className="line-clamp-2">{m.title}</span>
                    </div>
                  </div>

                  <div className="flex-1 border-x border-b border-black flex flex-col overflow-hidden" style={{ width: '71mm' }}>
                    <table className="w-full h-full border-collapse table-fixed text-[5.8pt]">
                      <colgroup>
                        <col style={{ width: `${BOOK_CARD_COL_WIDTHS_MM[0]}mm` }} />
                        <col style={{ width: `${BOOK_CARD_COL_WIDTHS_MM[1]}mm` }} />
                        <col style={{ width: `${BOOK_CARD_COL_WIDTHS_MM[2]}mm` }} />
                        <col style={{ width: `${BOOK_CARD_COL_WIDTHS_MM[3]}mm` }} />
                        <col style={{ width: `${BOOK_CARD_COL_WIDTHS_MM[4]}mm` }} />
                      </colgroup>
                      <thead>
                        <tr className="bg-slate-100 border-b border-black font-bold text-center leading-tight" style={{ height: '8.2mm' }}>
                          <th className="border-r border-black">
                            Tgl
                            <br />
                            Pinjam
                          </th>
                          <th className="border-r border-black">
                            Nama Peminjam
                            <br />/ Kelas
                          </th>
                          <th className="border-r border-black">Prf</th>
                          <th className="border-r border-black">
                            Tgl
                            <br />
                            Kembali
                          </th>
                          <th>Prf</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from({ length: rows }).map((_, rIdx) => (
                          <tr key={rIdx} className={rIdx < rows - 1 ? 'border-b border-black' : ''}>
                            <td className="border-r border-black">&nbsp;</td>
                            <td className="border-r border-black">&nbsp;</td>
                            <td className="border-r border-black">&nbsp;</td>
                            <td className="border-r border-black">&nbsp;</td>
                            <td>&nbsp;</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
