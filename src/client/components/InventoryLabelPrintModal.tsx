import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Printer,
  Download,
  QrCode,
  Barcode,
  Ban,
  CheckSquare,
  Square,
  Layers,
  Tag,
} from 'lucide-react';
import {
  buildInventoryLabelsPdfDoc,
  encodeCode39Bars,
  expandInventoryAssets,
  formatInventorySourceYear,
  formatQrPayload,
  generateQrDataUrl,
  getInventoryLabelGrid,
  INVENTORY_LABEL_HEIGHT_MM,
  INVENTORY_LABEL_WIDTH_MM,
  type InventoryLabelA4Orientation,
  type InventoryLabelAsset,
  type InventoryLabelCodePosition,
  type InventoryLabelCodeType,
  type InventoryLabelOptions,
  type InventoryLabelPaperMode,
  type InventoryLabelTheme,
} from '../utils/inventoryLabelPdf.ts';
import { DEFAULT_LIBRARY_LOGO_URL } from '../../shared/branding.ts';
import { useToast } from './ToastContext.tsx';

interface InventoryLabelPrintModalProps {
  open: boolean;
  assets: InventoryLabelAsset[];
  initialSelectedIds: number[];
  initialPaperMode: InventoryLabelPaperMode;
  schoolName?: string;
  libraryName?: string;
  logoDataUrl?: string;
  onClose: () => void;
}

function InventoryStickerPreviewCard({
  asset,
  opts,
  qrDataUrl,
  scale = 1,
  forPrint = false,
}: {
  asset: InventoryLabelAsset;
  opts: InventoryLabelOptions;
  qrDataUrl?: string;
  scale?: number;
  forPrint?: boolean;
}) {
  const isMono = opts.theme === 'mono';
  const showLocRow = opts.showLocation && Boolean(String(asset.location || '').trim());
  const barangText =
    opts.showNotes && asset.notes?.trim()
      ? `${asset.name} (${asset.notes.trim()})`
      : asset.name;
  const sourceYearText = formatInventorySourceYear(asset.funding_source, asset.acquired_date);
  const encodedBarcode = useMemo(
    () => (opts.codeType === 'barcode' ? encodeCode39Bars(asset.asset_code || `INV-${asset.id}`) : null),
    [opts.codeType, asset.asset_code, asset.id]
  );

  const wMm = INVENTORY_LABEL_WIDTH_MM;
  const hMm = INVENTORY_LABEL_HEIGHT_MM;

  const wrapperStyle: React.CSSProperties = forPrint
    ? {
        width: `${wMm}mm`,
        height: `${hMm}mm`,
        borderColor: isMono ? '#0f172a' : '#0f3d2e',
        borderWidth: '0.45mm',
        borderStyle: 'solid',
        boxSizing: 'border-box',
      }
    : {
        width: `${wMm * scale}mm`,
        height: `${hMm * scale}mm`,
        borderColor: isMono ? '#0f172a' : '#0f3d2e',
        borderWidth: `${Math.max(1, 0.45 * scale)}px`,
        borderStyle: 'solid',
        boxSizing: 'border-box',
      };

  const s = forPrint ? 1 : scale;

  return (
    <div
      className="bg-white overflow-hidden flex flex-col justify-between select-none print-avoid-break relative"
      style={wrapperStyle}
    >
      {/* Header */}
      <div
        className="flex items-center shrink-0"
        style={{
          height: `${10.5 * s}mm`,
          paddingLeft: `${2.2 * s}mm`,
          paddingRight: `${2.2 * s}mm`,
          gap: `${2.2 * s}mm`,
          backgroundColor: isMono ? '#f8fafc' : '#0f3d2e',
          borderBottom: `${0.35 * s}mm solid ${isMono ? '#0f172a' : '#10b981'}`,
        }}
      >
        {opts.showLogo && (
          <div
            className="bg-white flex items-center justify-center shrink-0 overflow-hidden"
            style={{
              width: `${7.4 * s}mm`,
              height: `${7.4 * s}mm`,
              borderRadius: `${1 * s}mm`,
              border: `${0.2 * s}mm solid ${isMono ? '#0f172a' : '#e2e8f0'}`,
              padding: `${0.4 * s}mm`,
            }}
          >
            {opts.logoDataUrl ? (
              <img src={opts.logoDataUrl} alt="Logo" className="w-full h-full object-contain" />
            ) : (
              <span
                className="font-bold tracking-tight"
                style={{
                  fontSize: `${4.8 * s}pt`,
                  color: isMono ? '#0f172a' : '#0f3d2e',
                  lineHeight: 1,
                }}
              >
                LOGO
              </span>
            )}
          </div>
        )}
        <div className="min-w-0 flex-1 flex flex-col justify-center">
          <div
            className="font-bold uppercase truncate"
            style={{
              fontSize: `${6.2 * s}pt`,
              lineHeight: 1.18,
              color: isMono ? '#0f172a' : '#ffffff',
            }}
          >
            {opts.headerLine1 || 'INVENTARIS SARPRAS PERPUSTAKAAN'}
          </div>
          <div
            className={`${isMono ? 'font-medium' : 'font-bold'} uppercase truncate`}
            style={{
              fontSize: `${5.7 * s}pt`,
              lineHeight: 1.18,
              color: isMono ? '#1e293b' : '#ecfdf5',
            }}
          >
            {opts.headerLine2 || 'SMP IT ALBASHIROH TUREN'}
          </div>
        </div>
      </div>

      {/* Body */}
      <div
        className={`flex-1 flex items-center min-h-0 ${opts.codePosition === 'left' ? 'flex-row-reverse' : 'flex-row'}`}
        style={{
          paddingLeft: `${2.4 * s}mm`,
          paddingRight: `${2.4 * s}mm`,
          gap: `${2.2 * s}mm`,
        }}
      >
        {/* Text columns */}
        <div className="flex-1 min-w-0 flex flex-col justify-center" style={{ gap: `${0.9 * s}mm` }}>
          <div
            className="flex items-baseline"
            style={{
              borderBottom: `${0.18 * s}mm solid #e2e8f0`,
              paddingBottom: `${0.7 * s}mm`,
            }}
          >
            <span
              className="font-bold shrink-0"
              style={{
                width: `${10.6 * s}mm`,
                fontSize: `${5.4 * s}pt`,
                color: isMono ? '#1e293b' : '#0f3d2e',
              }}
            >
              Kode<span className="float-right" style={{ paddingRight: `${0.9 * s}mm` }}>:</span>
            </span>
            <span
              className="font-mono font-bold text-slate-900 truncate"
              style={{ fontSize: `${5.5 * s}pt`, lineHeight: 1.15 }}
              title={asset.asset_code}
            >
              {asset.asset_code || '-'}
            </span>
          </div>

          <div className="flex items-start">
            <span
              className="font-bold shrink-0"
              style={{
                width: `${10.6 * s}mm`,
                fontSize: `${5.4 * s}pt`,
                color: isMono ? '#1e293b' : '#0f3d2e',
                lineHeight: 1.18,
              }}
            >
              Barang<span className="float-right" style={{ paddingRight: `${0.9 * s}mm` }}>:</span>
            </span>
            <span
              className="font-bold text-slate-900 line-clamp-2 break-words"
              style={{ fontSize: `${5.55 * s}pt`, lineHeight: 1.18 }}
            >
              {barangText || '-'}
            </span>
          </div>

          <div className="flex items-baseline">
            <span
              className="font-bold shrink-0"
              style={{
                width: `${10.6 * s}mm`,
                fontSize: `${5.4 * s}pt`,
                color: isMono ? '#1e293b' : '#0f3d2e',
              }}
            >
              Sumber<span className="float-right" style={{ paddingRight: `${0.9 * s}mm` }}>:</span>
            </span>
            <span
              className="text-slate-800 truncate"
              style={{ fontSize: `${5.3 * s}pt`, lineHeight: 1.15 }}
            >
              {sourceYearText}
            </span>
          </div>

          {showLocRow && (
            <div className="flex items-baseline">
              <span
                className="font-bold shrink-0"
                style={{
                  width: `${10.6 * s}mm`,
                  fontSize: `${5.0 * s}pt`,
                  color: isMono ? '#1e293b' : '#0f3d2e',
                }}
              >
                Lokasi<span className="float-right" style={{ paddingRight: `${0.9 * s}mm` }}>:</span>
              </span>
              <span
                className="text-slate-600 truncate"
                style={{ fontSize: `${5.0 * s}pt`, lineHeight: 1.15 }}
              >
                {asset.location}
              </span>
            </div>
          )}
        </div>

        {/* Code box */}
        {opts.codeType !== 'none' && (
          <div
            className="shrink-0 bg-white flex flex-col items-center justify-center overflow-hidden"
            style={{
              width: `${(opts.codeType === 'qr' ? 18.2 : 24) * s}mm`,
              height: `${(opts.codeType === 'qr' ? 18.2 : 14.5) * s}mm`,
              border: `${0.25 * s}mm solid #cbd5e1`,
              borderRadius: `${0.8 * s}mm`,
              padding: `${0.6 * s}mm`,
            }}
          >
            {opts.codeType === 'qr' ? (
              qrDataUrl ? (
                <img src={qrDataUrl} alt={`QR ${asset.asset_code}`} className="w-full h-full object-contain" />
              ) : (
                <div className="text-[7px] text-slate-400 font-mono">QR</div>
              )
            ) : encodedBarcode ? (
              <div className="w-full h-full flex flex-col items-center justify-center">
                <svg
                  viewBox={`0 0 ${encodedBarcode.totalUnits} 40`}
                  preserveAspectRatio="none"
                  className="w-full flex-1"
                >
                  {encodedBarcode.bars.map((bar, idx) => (
                    <rect key={idx} x={bar.x} y={0} width={bar.width} height={40} fill="#000000" />
                  ))}
                </svg>
                <div
                  className="font-mono font-bold text-slate-900 truncate max-w-full text-center"
                  style={{ fontSize: `${3.6 * s}pt`, lineHeight: 1.1, marginTop: `${0.5 * s}mm` }}
                >
                  {encodedBarcode.text}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Bottom accent bar */}
      {!isMono && (
        <div
          className="w-full shrink-0"
          style={{
            height: `${1.0 * s}mm`,
            backgroundColor: '#10b981',
          }}
        />
      )}
    </div>
  );
}

export function InventoryLabelPrintModal({
  open,
  assets,
  initialSelectedIds,
  initialPaperMode,
  schoolName,
  libraryName,
  logoDataUrl,
  onClose,
}: InventoryLabelPrintModalProps) {
  const { showToast } = useToast();

  const [selectedIds, setSelectedIds] = useState<number[]>(initialSelectedIds);
  const [paperMode, setPaperMode] = useState<InventoryLabelPaperMode>(initialPaperMode);
  const [a4Orientation, setA4Orientation] = useState<InventoryLabelA4Orientation>('landscape');
  const [headerLine1, setHeaderLine1] = useState('INVENTARIS SARPRAS PERPUSTAKAAN');
  const [headerLine2, setHeaderLine2] = useState(
    (schoolName || 'SMP IT ALBASHIROH TUREN').trim().toUpperCase()
  );
  const [showLogo, setShowLogo] = useState(true);
  const [codeType, setCodeType] = useState<InventoryLabelCodeType>('qr');
  const [codePosition, setCodePosition] = useState<InventoryLabelCodePosition>('right');
  const [showLocation, setShowLocation] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const [showCutGuides, setShowCutGuides] = useState(true);
  const [theme, setTheme] = useState<InventoryLabelTheme>('emerald');
  const [copiesPerAsset, setCopiesPerAsset] = useState(1);
  const [generatingPdf, setGeneratingPdf] = useState(false);
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [printActive, setPrintActive] = useState(false);

  // Sync initial selection & profile defaults whenever modal opens
  useEffect(() => {
    if (!open) return;
    setSelectedIds(
      initialSelectedIds.length > 0 ? initialSelectedIds : assets.map((a) => a.id)
    );
    setPaperMode(initialPaperMode);
    if (schoolName?.trim()) {
      setHeaderLine2(schoolName.trim().toUpperCase());
    }
    if (libraryName?.trim()) {
      setHeaderLine1(`INVENTARIS SARPRAS ${libraryName.trim().toUpperCase().replace(/^PERPUSTAKAAN\s+/i, 'PERPUSTAKAAN ')}`);
    }
  }, [open, initialSelectedIds, initialPaperMode, schoolName, libraryName, assets]);

  useEffect(() => {
    const onAfterPrint = () => setPrintActive(false);
    window.addEventListener('afterprint', onAfterPrint);
    return () => window.removeEventListener('afterprint', onAfterPrint);
  }, []);

  const selectedAssets = useMemo(() => {
    const idSet = new Set(selectedIds);
    return assets.filter((a) => idSet.has(a.id));
  }, [assets, selectedIds]);

  const expandedAssets = useMemo(
    () => expandInventoryAssets(selectedAssets, copiesPerAsset),
    [selectedAssets, copiesPerAsset]
  );

  const labelOptions: InventoryLabelOptions = useMemo(
    () => ({
      paperMode,
      a4Orientation,
      headerLine1: headerLine1.trim() || 'INVENTARIS SARPRAS PERPUSTAKAAN',
      headerLine2: headerLine2.trim() || 'SMP IT ALBASHIROH TUREN',
      logoDataUrl: logoDataUrl || DEFAULT_LIBRARY_LOGO_URL,
      showLogo,
      codeType,
      codePosition,
      showLocation,
      showNotes,
      showCutGuides,
      theme,
      copiesPerAsset,
    }),
    [
      paperMode,
      a4Orientation,
      headerLine1,
      headerLine2,
      logoDataUrl,
      showLogo,
      codeType,
      codePosition,
      showLocation,
      showNotes,
      showCutGuides,
      theme,
      copiesPerAsset,
    ]
  );

  // Pre-generate QR data URLs for live preview & browser print
  useEffect(() => {
    if (!open || codeType !== 'qr') return;
    let alive = true;
    const uniquePayloads = Array.from(new Set(selectedAssets.map((a) => formatQrPayload(a))));
    const missing = uniquePayloads.filter((p) => !qrMap[p]);
    if (missing.length === 0) return;

    Promise.all(
      missing.map(async (p) => [p, await generateQrDataUrl(p, 220)] as const)
    )
      .then((entries) => {
        if (!alive) return;
        setQrMap((prev) => {
          const next = { ...prev };
          for (const [k, v] of entries) next[k] = v;
          return next;
        });
      })
      .catch(() => {});

    return () => {
      alive = false;
    };
  }, [open, codeType, selectedAssets, qrMap]);

  if (!open) return null;

  const grid = getInventoryLabelGrid(a4Orientation);
  const totalPages =
    paperMode === 'single'
      ? Math.max(0, expandedAssets.length)
      : expandedAssets.length === 0
        ? 0
        : Math.ceil(expandedAssets.length / grid.perPage);

  const previewAsset: InventoryLabelAsset = selectedAssets[0] || {
    id: 0,
    asset_code: 'PERPUS/R-01/RAK/001/2026',
    name: 'Rak Buku Besi 5 Susun',
    category: 'Perabot',
    location: 'Ruang Baca Utama',
    acquired_date: '2026-01-15',
    condition: 'BAIK',
    funding_source: 'Dana BOS',
    notes: '',
  };

  const toggleAsset = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const selectAll = () => setSelectedIds(assets.map((a) => a.id));
  const clearAll = () => setSelectedIds([]);

  const handleDownloadPdf = async () => {
    if (selectedAssets.length === 0) {
      showToast('Pilih minimal 1 barang inventaris terlebih dahulu.', 'error');
      return;
    }
    setGeneratingPdf(true);
    try {
      const doc = await buildInventoryLabelsPdfDoc(selectedAssets, labelOptions);
      const stamp = new Date().toISOString().slice(0, 10);
      const safeSingleCode =
        selectedAssets.length === 1
          ? selectedAssets[0].asset_code.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 32)
          : '';
      const filename =
        paperMode === 'single'
          ? `label-sarpras-7x3.5cm-${safeSingleCode || stamp}.pdf`
          : `label-sarpras-a4-${a4Orientation}-${stamp}.pdf`;
      doc.save(filename);
      showToast(
        paperMode === 'single'
          ? `PDF stiker satuan 7 × 3,5 cm berhasil diunduh (${expandedAssets.length} stiker).`
          : `PDF label A4 ${a4Orientation === 'landscape' ? 'lanskap' : 'potret'} berhasil diunduh (${expandedAssets.length} stiker, ${totalPages} halaman).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membuat PDF label sarpras.', 'error');
    } finally {
      setGeneratingPdf(false);
    }
  };

  const handleBrowserPrint = async () => {
    if (selectedAssets.length === 0) {
      showToast('Pilih minimal 1 barang inventaris terlebih dahulu.', 'error');
      return;
    }
    setPrintActive(true);
    await new Promise((r) => setTimeout(r, 80));
    try {
      window.print();
    } catch {
      setPrintActive(false);
      await handleDownloadPdf();
      showToast('Dialog cetak browser diblokir di mode pratinjau — PDF otomatis diunduh.', 'info');
    }
  };

  return (
    <>
      {printActive && (
        <style media="print">{`
          @page {
            size: ${
              paperMode === 'single'
                ? `${INVENTORY_LABEL_WIDTH_MM}mm ${INVENTORY_LABEL_HEIGHT_MM}mm`
                : `A4 ${a4Orientation}`
            };
            margin: ${paperMode === 'single' ? '0mm' : `${grid.marginY}mm ${grid.marginX}mm`};
          }
          body {
            background: #ffffff !important;
          }
          .no-print {
            display: none !important;
          }
          .inv-label-print-sheet {
            display: block !important;
          }
        `}</style>
      )}

      {/* Modal Workspace (hidden during direct print) */}
      <div
        className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 sm:p-5 overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-label="Cetak Stiker Label Inventaris Sarpras"
      >
        <div className="w-full max-w-5xl rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
          {/* Header */}
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Tag className="w-4 h-4 text-emerald-700 shrink-0" />
                <h3 className="text-base font-bold text-slate-900 truncate">
                  Cetak Label Inventaris Sarpras (7 × 3,5 cm)
                </h3>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Format stiker lanskap standar audit Dapodik/BOS — siap cetak satuan maupun sekaligus di kertas A4.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-800"
              aria-label="Tutup"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* Left Settings Column */}
            <div className="lg:col-span-5 p-4 sm:p-5 space-y-4 text-xs">
              {/* Paper Mode */}
              <div>
                <label className="block font-semibold text-slate-800 mb-1.5">Mode Ukuran Kertas</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setPaperMode('a4')}
                    className={`px-3 py-2 rounded-lg border text-left transition ${
                      paperMode === 'a4'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5" />
                      <span>Lembar A4</span>
                    </div>
                    <div className="text-[11px] font-normal text-slate-500 mt-0.5">Banyak stiker sekaligus</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaperMode('single')}
                    className={`px-3 py-2 rounded-lg border text-left transition ${
                      paperMode === 'single'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5" />
                      <span>Satuan 7×3,5 cm</span>
                    </div>
                    <div className="text-[11px] font-normal text-slate-500 mt-0.5">1 stiker per halaman</div>
                  </button>
                </div>
              </div>

              {paperMode === 'a4' && (
                <div>
                  <label className="block font-semibold text-slate-800 mb-1.5">Tata Letak Kertas A4</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setA4Orientation('landscape')}
                      className={`px-3 py-1.5 rounded-lg border ${
                        a4Orientation === 'landscape'
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold'
                          : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      Lanskap (20/hal · 4×5)
                    </button>
                    <button
                      type="button"
                      onClick={() => setA4Orientation('portrait')}
                      className={`px-3 py-1.5 rounded-lg border ${
                        a4Orientation === 'portrait'
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold'
                          : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      Potret (14/hal · 2×7)
                    </button>
                  </div>
                </div>
              )}

              {/* Header Identity */}
              <div className="space-y-2">
                <label className="block font-semibold text-slate-800">Identitas Header Stiker</label>
                <input
                  value={headerLine1}
                  onChange={(e) => setHeaderLine1(e.target.value)}
                  placeholder="INVENTARIS SARPRAS PERPUSTAKAAN"
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg uppercase"
                />
                <input
                  value={headerLine2}
                  onChange={(e) => setHeaderLine2(e.target.value)}
                  placeholder="SMP IT ALBASHIROH TUREN"
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg uppercase"
                />
              </div>

              {/* Scan Code Options */}
              <div className="space-y-2">
                <label className="block font-semibold text-slate-800">Kode Pemindaian (Opsional)</label>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCodeType('qr')}
                    className={`px-2 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1 ${
                      codeType === 'qr'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>QR Code</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCodeType('barcode')}
                    className={`px-2 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1 ${
                      codeType === 'barcode'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <Barcode className="w-3.5 h-3.5" />
                    <span>Barcode</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCodeType('none')}
                    className={`px-2 py-1.5 rounded-lg border inline-flex items-center justify-center gap-1 ${
                      codeType === 'none'
                        ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold'
                        : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                    }`}
                  >
                    <Ban className="w-3.5 h-3.5" />
                    <span>Tanpa</span>
                  </button>
                </div>
                {codeType !== 'none' && (
                  <div className="grid grid-cols-2 gap-2 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setCodePosition('right')}
                      className={`px-2.5 py-1 rounded border ${
                        codePosition === 'right'
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-medium'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      Posisi Kanan
                    </button>
                    <button
                      type="button"
                      onClick={() => setCodePosition('left')}
                      className={`px-2.5 py-1 rounded border ${
                        codePosition === 'left'
                          ? 'border-emerald-700 bg-emerald-50 text-emerald-900 font-medium'
                          : 'border-slate-200 text-slate-600'
                      }`}
                    >
                      Posisi Kiri
                    </button>
                  </div>
                )}
              </div>

              {/* Theme & Copies */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-800 mb-1">Gaya Warna</label>
                  <select
                    value={theme}
                    onChange={(e) => setTheme(e.target.value as InventoryLabelTheme)}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="emerald">Hijau Tua (Berwarna)</option>
                    <option value="mono">Hitam Putih (Hemat Tinta)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-800 mb-1">Salinan / Barang</label>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={copiesPerAsset}
                    onChange={(e) => setCopiesPerAsset(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>

              {/* Toggles */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={showLogo} onChange={(e) => setShowLogo(e.target.checked)} />
                  <span>Logo Sekolah</span>
                  {showLogo && (
                    <img
                      src={labelOptions.logoDataUrl}
                      alt="Preview Logo"
                      className="w-5 h-5 rounded object-contain bg-white border border-slate-200 p-[1px]"
                    />
                  )}
                </label>
                <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={showLocation} onChange={(e) => setShowLocation(e.target.checked)} />
                  <span>Lokasi Ruangan</span>
                </label>
                <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} />
                  <span>Catatan / Spesifikasi</span>
                </label>
                {paperMode === 'a4' && (
                  <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showCutGuides}
                      onChange={(e) => setShowCutGuides(e.target.checked)}
                    />
                    <span>Garis Potong</span>
                  </label>
                )}
              </div>

              {/* Asset selector list */}
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">
                    Barang Dipilih ({selectedAssets.length}/{assets.length})
                  </span>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button type="button" onClick={selectAll} className="text-emerald-700 hover:underline font-medium">
                      Pilih Semua
                    </button>
                    <span className="text-slate-300">|</span>
                    <button type="button" onClick={clearAll} className="text-slate-600 hover:underline">
                      Kosongkan
                    </button>
                  </div>
                </div>
                <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 bg-slate-50/40">
                  {assets.length === 0 ? (
                    <div className="p-3 text-center text-slate-500">Belum ada data barang inventaris.</div>
                  ) : (
                    assets.map((a) => {
                      const checked = selectedIds.includes(a.id);
                      return (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => toggleAsset(a.id)}
                          className={`w-full px-2.5 py-2 flex items-center gap-2 text-left hover:bg-emerald-50/60 ${
                            checked ? 'bg-white' : 'opacity-70'
                          }`}
                        >
                          {checked ? (
                            <CheckSquare className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          ) : (
                            <Square className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-slate-900 truncate">{a.name}</div>
                            <div className="font-mono text-[10.5px] text-slate-500 truncate">{a.asset_code}</div>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            {/* Right Live Preview Column */}
            <div className="lg:col-span-7 p-4 sm:p-5 bg-slate-100/80 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Pratinjau Stiker 7 × 3,5 cm (Lanskap)
                  </h4>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {selectedAssets.length > 0
                      ? `Menampilkan contoh: ${previewAsset.name}`
                      : 'Contoh tampilan format standar audit Dapodik/BOS.'}
                  </p>
                </div>
                <span className="text-[11px] font-medium px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-700">
                  {expandedAssets.length} stiker ·{' '}
                  {paperMode === 'single'
                    ? `${totalPages} halaman satuan`
                    : `${totalPages} halaman A4 ${a4Orientation === 'landscape' ? 'lanskap' : 'potret'}`}
                </span>
              </div>

              {/* Large scaled preview of exact 70x35 mm sticker */}
              <div className="flex items-center justify-center py-4 px-2 rounded-xl bg-white border border-dashed border-slate-300 overflow-x-auto">
                <div className="shadow-md">
                  <InventoryStickerPreviewCard
                    asset={previewAsset}
                    opts={labelOptions}
                    qrDataUrl={qrMap[formatQrPayload(previewAsset)]}
                    scale={1.55}
                  />
                </div>
              </div>

              {/* Mini list preview when multiple selected */}
              {expandedAssets.length > 1 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-slate-600">
                    Pratinjau Batch ({Math.min(expandedAssets.length, 4)} dari {expandedAssets.length} stiker)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {expandedAssets.slice(0, 4).map((asset, idx) => (
                      <div key={`${asset.id}-${idx}`} className="flex justify-center overflow-hidden rounded bg-white p-1.5 border border-slate-200">
                        <InventoryStickerPreviewCard
                          asset={asset}
                          opts={labelOptions}
                          qrDataUrl={qrMap[formatQrPayload(asset)]}
                          scale={0.95}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="text-[11px] text-slate-600 bg-emerald-50/70 border border-emerald-200 rounded-lg px-3 py-2 leading-relaxed">
                <strong>Tips Cetak Presisi:</strong> Gunakan tombol <strong>Unduh PDF</strong> lalu cetak dengan skala{' '}
                <strong>100% / Ukuran Aktual</strong> (bukan Fit to Page) agar ukuran fisik tepat{' '}
                <strong>7 × 3,5 cm</strong>.
                {paperMode === 'a4'
                  ? ` Dalam 1 lembar A4 ${a4Orientation === 'landscape' ? 'Lanskap muat 20 stiker (4×5)' : 'Potret muat 14 stiker (2×7)'}.`
                  : ' Mode satuan menghasilkan ukuran halaman pas 7 × 3,5 cm untuk printer label thermal maupun stiker tunggal.'}
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3 flex-wrap">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100"
            >
              Tutup
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedAssets.length === 0 || generatingPdf}
                onClick={handleBrowserPrint}
                className="px-4 py-2 text-xs font-medium text-emerald-800 bg-white border border-emerald-700 rounded-lg hover:bg-emerald-50 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Cetak Langsung</span>
              </button>
              <button
                type="button"
                disabled={selectedAssets.length === 0 || generatingPdf}
                onClick={handleDownloadPdf}
                className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{generatingPdf ? 'Membuat PDF...' : 'Unduh PDF Presisi'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Print-only exact-dimension sheet */}
      {printActive && (
        <div className="hidden inv-label-print-sheet">
          {paperMode === 'single' ? (
            expandedAssets.map((asset, idx) => (
              <div
                key={`ps-${asset.id}-${idx}`}
                style={{
                  pageBreakAfter: idx < expandedAssets.length - 1 ? 'always' : 'auto',
                  breakAfter: idx < expandedAssets.length - 1 ? 'page' : 'auto',
                }}
              >
                <InventoryStickerPreviewCard
                  asset={asset}
                  opts={labelOptions}
                  qrDataUrl={qrMap[formatQrPayload(asset)]}
                  forPrint
                />
              </div>
            ))
          ) : (
            Array.from({ length: totalPages }).map((_, pageIdx) => {
              const slice = expandedAssets.slice(pageIdx * grid.perPage, (pageIdx + 1) * grid.perPage);
              return (
                <div
                  key={`pa-${pageIdx}`}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${grid.cols}, ${INVENTORY_LABEL_WIDTH_MM}mm)`,
                    columnGap: `${grid.gapX}mm`,
                    rowGap: `${grid.gapY}mm`,
                    pageBreakAfter: pageIdx < totalPages - 1 ? 'always' : 'auto',
                    breakAfter: pageIdx < totalPages - 1 ? 'page' : 'auto',
                  }}
                >
                  {slice.map((asset, idx) => (
                    <div
                      key={`p-${pageIdx}-${asset.id}-${idx}`}
                      style={
                        showCutGuides
                          ? { outline: '0.2mm dashed #94a3b8', outlineOffset: '0.5mm' }
                          : undefined
                      }
                    >
                      <InventoryStickerPreviewCard
                        asset={asset}
                        opts={labelOptions}
                        qrDataUrl={qrMap[formatQrPayload(asset)]}
                        forPrint
                      />
                    </div>
                  ))}
                </div>
              );
            })
          )}
        </div>
      )}
    </>
  );
}
