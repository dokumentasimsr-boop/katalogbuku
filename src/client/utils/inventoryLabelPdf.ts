import { jsPDF } from 'jspdf';
import QRCode from 'qrcode';

export const INVENTORY_LABEL_WIDTH_MM = 70; // 7 cm
export const INVENTORY_LABEL_HEIGHT_MM = 35; // 3.5 cm

export const A4_LANDSCAPE_COLS = 4;
export const A4_LANDSCAPE_ROWS = 5;
export const A4_LANDSCAPE_PER_PAGE = A4_LANDSCAPE_COLS * A4_LANDSCAPE_ROWS; // 20 stiker

export const A4_PORTRAIT_COLS = 2;
export const A4_PORTRAIT_ROWS = 7;
export const A4_PORTRAIT_PER_PAGE = A4_PORTRAIT_COLS * A4_PORTRAIT_ROWS; // 14 stiker

export type InventoryLabelPaperMode = 'a4' | 'single';
export type InventoryLabelA4Orientation = 'landscape' | 'portrait';
export type InventoryLabelCodeType = 'qr' | 'barcode' | 'none';
export type InventoryLabelCodePosition = 'right' | 'left';
export type InventoryLabelTheme = 'emerald' | 'mono';

export interface InventoryLabelAsset {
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

export interface InventoryLabelOptions {
  paperMode: InventoryLabelPaperMode;
  a4Orientation: InventoryLabelA4Orientation;
  headerLine1: string;
  headerLine2: string;
  logoDataUrl: string;
  showLogo: boolean;
  codeType: InventoryLabelCodeType;
  codePosition: InventoryLabelCodePosition;
  showLocation: boolean;
  showNotes: boolean;
  showCutGuides: boolean;
  theme: InventoryLabelTheme;
  copiesPerAsset: number;
}

export function getInventoryLabelGrid(a4Orientation: InventoryLabelA4Orientation) {
  if (a4Orientation === 'portrait') {
    const cols = A4_PORTRAIT_COLS;
    const rows = A4_PORTRAIT_ROWS;
    const gapX = 10;
    const gapY = 4;
    const pageW = 210;
    const pageH = 297;
    const marginX = (pageW - (cols * INVENTORY_LABEL_WIDTH_MM + (cols - 1) * gapX)) / 2; // 30 mm
    const marginY = (pageH - (rows * INVENTORY_LABEL_HEIGHT_MM + (rows - 1) * gapY)) / 2; // 14 mm
    return { pageW, pageH, cols, rows, perPage: cols * rows, gapX, gapY, marginX, marginY };
  }
  const cols = A4_LANDSCAPE_COLS;
  const rows = A4_LANDSCAPE_ROWS;
  const gapX = 3;
  const gapY = 4;
  const pageW = 297;
  const pageH = 210;
  const marginX = (pageW - (cols * INVENTORY_LABEL_WIDTH_MM + (cols - 1) * gapX)) / 2; // 4 mm
  const marginY = (pageH - (rows * INVENTORY_LABEL_HEIGHT_MM + (rows - 1) * gapY)) / 2; // 9.5 mm
  return { pageW, pageH, cols, rows, perPage: cols * rows, gapX, gapY, marginX, marginY };
}

export function extractAcquisitionYear(acquiredDate: string, fundingSource = ''): string {
  const dateMatch = String(acquiredDate || '').match(/\b(19|20)\d{2}\b/);
  if (dateMatch) return dateMatch[0];
  const srcMatch = String(fundingSource || '').match(/\b(19|20)\d{2}\b/);
  if (srcMatch) return srcMatch[0];
  return String(new Date().getFullYear());
}

export function formatInventorySourceYear(fundingSource: string, acquiredDate: string): string {
  const src = String(fundingSource || '').trim();
  const yearMatch = String(acquiredDate || '').match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : '';

  if (!src && !year) return '-';
  if (!src) return `Th. ${year}`;
  if (!year) return src;
  // Avoid duplicating year if fundingSource already contains it (e.g. "Dana BOS 2026")
  if (src.includes(year)) return src;
  return `${src} - Th. ${year}`;
}

export const INVENTORY_TYPE_CODE_OPTIONS: Array<{ code: string; label: string; category: string }> = [
  { code: 'RAK', label: 'Rak Buku', category: 'Perabot' },
  { code: 'MJA', label: 'Meja Baca / Layanan', category: 'Perabot' },
  { code: 'KRS', label: 'Kursi', category: 'Perabot' },
  { code: 'ALM', label: 'Lemari / Kabinet', category: 'Perabot' },
  { code: 'KMP', label: 'Komputer / Laptop', category: 'TIK' },
  { code: 'PRN', label: 'Printer / Scanner', category: 'TIK' },
  { code: 'ELK', label: 'Elektronik / AC / Kipas', category: 'Elektronik' },
  { code: 'SAR', label: 'Sarana Lainnya', category: 'Umum' },
];

export function suggestAssetTypeCode(category: string, name: string): string {
  const hay = `${name || ''} ${category || ''}`.toLowerCase();
  if (/\brak\b|shelv|display/.test(hay)) return 'RAK';
  if (/\bmeja\b/.test(hay)) return 'MJA';
  if (/\bkursi\b|sofa|bangk/.test(hay)) return 'KRS';
  if (/\blemari\b|kabinet|loker/.test(hay)) return 'ALM';
  if (/komputer|\bpc\b|laptop|monitor|chromebook/.test(hay)) return 'KMP';
  if (/printer|scanner|barcode/.test(hay)) return 'PRN';
  if (/\bac\b|kipas|proyektor|tv|lampu|speaker|router|wifi/.test(hay)) return 'ELK';
  return 'SAR';
}

export function generateInventoryAssetCode(params: {
  unitCode?: string;
  roomCode?: string;
  typeCode?: string;
  year?: string;
  existingCodes?: string[];
}): string {
  const sanitizePart = (raw: string, fallback: string) =>
    String(raw || '')
      .toUpperCase()
      .replace(/[^A-Z0-9-]/g, '')
      .slice(0, 12) || fallback;

  const unit = sanitizePart(params.unitCode || 'PERPUS', 'PERPUS');
  const room = sanitizePart(params.roomCode || 'R-01', 'R-01');
  const type = sanitizePart(params.typeCode || 'SAR', 'SAR');
  const year = String(params.year || new Date().getFullYear()).replace(/\D/g, '').slice(0, 4) || String(new Date().getFullYear());
  const prefix = `${unit}/${room}/${type}/`;
  const suffix = `/${year}`;

  let maxSeq = 0;
  for (const raw of params.existingCodes || []) {
    const code = String(raw || '').trim().toUpperCase();
    if (code.startsWith(prefix) && code.endsWith(suffix)) {
      const mid = code.slice(prefix.length, code.length - suffix.length);
      const n = Number(mid);
      if (Number.isInteger(n) && n > maxSeq) maxSeq = n;
    }
  }
  const nextSeq = String(maxSeq + 1).padStart(3, '0');
  return `${prefix}${nextSeq}${suffix}`;
}

export function expandInventoryAssets(assets: InventoryLabelAsset[], copiesPerAsset: number): InventoryLabelAsset[] {
  const copies = Math.max(1, Math.min(20, Math.round(Number(copiesPerAsset) || 1)));
  const out: InventoryLabelAsset[] = [];
  for (const asset of assets) {
    for (let i = 0; i < copies; i++) {
      out.push(asset);
    }
  }
  return out;
}

export function formatQrPayload(asset: InventoryLabelAsset): string {
  return String(asset.asset_code || '').trim() || `INV-${asset.id}`;
}

// Standard Code 39 encoding table (supports 0-9, A-Z, -, ., space, $, /, +, %)
const CODE39_MAP: Record<string, string> = {
  '0': 'nnnwwnwnn',
  '1': 'wnnwnnnnw',
  '2': 'nnwwnnnnw',
  '3': 'wnwwnnnnn',
  '4': 'nnnwwnnnw',
  '5': 'wnnwwnnnn',
  '6': 'nnwwwnnnn',
  '7': 'nnnwnnwnw',
  '8': 'wnnwnnwnn',
  '9': 'nnwwnnwnn',
  A: 'wnnnnwnnw',
  B: 'nnwnnwnnw',
  C: 'wnwnnwnnn',
  D: 'nnnnwwnnw',
  E: 'wnnnwwnnn',
  F: 'nnwnwwnnn',
  G: 'nnnnnwwnw',
  H: 'wnnnnwwnn',
  I: 'nnwnnwwnn',
  J: 'nnnnwwwnn',
  K: 'wnnnnnnww',
  L: 'nnwnnnnww',
  M: 'wnwnnnnwn',
  N: 'nnnnwnnww',
  O: 'wnnnwnnwn',
  P: 'nnwnwnnwn',
  Q: 'nnnnnnwww',
  R: 'wnnnnnwwn',
  S: 'nnwnnnwwn',
  T: 'nnnnwnwwn',
  U: 'wwnnnnnnw',
  V: 'nwwnnnnnw',
  W: 'wwwnnnnnn',
  X: 'nwnnwnnnw',
  Y: 'wwnnwnnnn',
  Z: 'nwwnwnnnn',
  '-': 'nwnnnnwnw',
  '.': 'wwnnnnwnn',
  ' ': 'nwwnnnwnn',
  $: 'nwnwnwnnn',
  '/': 'nwnwnnnwn',
  '+': 'nwnnnwnwn',
  '%': 'nnnwnwnwn',
  '*': 'nwnnwnwnn',
};

export interface Code39Bar {
  x: number;
  width: number;
}

export function encodeCode39Bars(rawText: string): { bars: Code39Bar[]; totalUnits: number; text: string } {
  const sanitized = String(rawText || '')
    .toUpperCase()
    .split('')
    .filter((ch) => ch !== '*' && Boolean(CODE39_MAP[ch]))
    .join('')
    .slice(0, 28);
  const full = `*${sanitized || '0'}*`;
  const narrow = 1;
  const wide = 2.2;
  const bars: Code39Bar[] = [];
  let cursor = 0;

  for (let i = 0; i < full.length; i++) {
    const pattern = CODE39_MAP[full[i]] || CODE39_MAP['-'];
    for (let j = 0; j < pattern.length; j++) {
      const w = pattern[j] === 'w' ? wide : narrow;
      if (j % 2 === 0) {
        bars.push({ x: cursor, width: w });
      }
      cursor += w;
    }
    if (i < full.length - 1) {
      cursor += narrow; // inter-character narrow gap
    }
  }
  return { bars, totalUnits: Math.max(1, cursor), text: sanitized || '0' };
}

export async function generateQrDataUrl(text: string, sizePx = 220): Promise<string> {
  return QRCode.toDataURL(String(text || '-'), {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: sizePx,
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
}

function detectImageFormat(dataUrl: string): 'PNG' | 'JPEG' | 'WEBP' {
  const lower = String(dataUrl || '').slice(0, 40).toLowerCase();
  if (lower.includes('image/jpeg') || lower.includes('image/jpg')) return 'JPEG';
  if (lower.includes('image/webp')) return 'WEBP';
  return 'PNG';
}

export async function resolveLogoDataUrlForPdf(logoUrl: string, maxPx = 256): Promise<string> {
  const raw = String(logoUrl || '').trim();
  if (!raw) return '';
  if (raw.startsWith('data:image/')) return raw;

  // Browser path: load & downscale onto a crisp square canvas so PDF stays small and sharp
  if (typeof window !== 'undefined' && typeof document !== 'undefined' && typeof Image !== 'undefined') {
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            const w = img.naturalWidth || maxPx;
            const h = img.naturalHeight || maxPx;
            const scale = Math.min(1, maxPx / Math.max(w, h));
            const outW = Math.max(1, Math.round(w * scale));
            const outH = Math.max(1, Math.round(h * scale));
            const canvas = document.createElement('canvas');
            canvas.width = outW;
            canvas.height = outH;
            const ctx = canvas.getContext('2d');
            if (!ctx) return reject(new Error('Canvas context unavailable'));
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, outW, outH);
            ctx.drawImage(img, 0, 0, outW, outH);
            resolve(canvas.toDataURL('image/png'));
          } catch (err) {
            reject(err);
          }
        };
        img.onerror = () => reject(new Error('Failed to load logo image'));
        img.src = raw;
      });
      return dataUrl;
    } catch {
      // Fall through to fetch fallback
    }
  }

  // Fallback via fetch (e.g. same-origin asset when canvas fails)
  if (typeof fetch !== 'undefined' && (raw.startsWith('http://') || raw.startsWith('https://') || (typeof window !== 'undefined' && raw.startsWith('/')))) {
    try {
      const res = await fetch(raw);
      if (!res.ok) return '';
      const blob = await res.blob();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png';
      return `data:${mime};base64,${btoa(binary)}`;
    } catch {
      return '';
    }
  }

  return '';
}

function drawTruncatedLines(
  doc: jsPDF,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  maxLines: number,
  lineHeight: number
): number {
  const cleaned = String(text || '-').trim() || '-';
  const split = doc.splitTextToSize(cleaned, maxWidth) as string[];
  const lines = split.slice(0, maxLines);
  if (split.length > maxLines && lines.length > 0) {
    let last = lines[maxLines - 1];
    while (last.length > 3 && doc.getTextWidth(`${last}...`) > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[maxLines - 1] = `${last}...`;
  }
  for (let i = 0; i < lines.length; i++) {
    doc.text(lines[i], x, y + i * lineHeight);
  }
  return lines.length;
}

function drawSingleInventorySticker(
  doc: jsPDF,
  asset: InventoryLabelAsset,
  x: number,
  y: number,
  opts: InventoryLabelOptions,
  qrDataUrl?: string
) {
  const w = INVENTORY_LABEL_WIDTH_MM; // 70 mm
  const h = INVENTORY_LABEL_HEIGHT_MM; // 35 mm
  const headerH = 10.5;
  const isMono = opts.theme === 'mono';

  // Outer sticker background & crisp border
  doc.setFillColor(255, 255, 255);
  doc.rect(x, y, w, h, 'F');

  if (opts.showCutGuides && opts.paperMode === 'a4') {
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.2);
    doc.setLineDashPattern([1.2, 1.2], 0);
    doc.rect(x - 0.6, y - 0.6, w + 1.2, h + 1.2);
    doc.setLineDashPattern([], 0);
  }

  doc.setDrawColor(isMono ? 15 : 15, isMono ? 23 : 61, isMono ? 42 : 46);
  doc.setLineWidth(0.45);
  doc.rect(x, y, w, h);

  // Header band
  if (!isMono) {
    doc.setFillColor(15, 61, 46); // SIPUS emerald-950 (#0F3D2E)
    doc.rect(x, y, w, headerH, 'F');
    doc.setDrawColor(16, 185, 129);
    doc.setLineWidth(0.35);
    doc.line(x, y + headerH, x + w, y + headerH);
  } else {
    doc.setFillColor(248, 250, 252);
    doc.rect(x, y, w, headerH, 'F');
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.4);
    doc.line(x, y + headerH, x + w, y + headerH);
  }

  // Logo inside header
  const hasLogo = opts.showLogo && Boolean(opts.logoDataUrl);
  let headerTextX = x + 2.5;
  let headerTextMaxW = w - 5;
  if (opts.showLogo) {
    const logoSize = 7.4;
    const logoX = x + 2.2;
    const logoY = y + (headerH - logoSize) / 2;
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(isMono ? 15 : 226, isMono ? 23 : 232, isMono ? 42 : 240);
    doc.setLineWidth(0.2);
    doc.roundedRect(logoX, logoY, logoSize, logoSize, 1, 1, 'FD');

    let drewImg = false;
    if (hasLogo) {
      try {
        doc.addImage(
          opts.logoDataUrl,
          detectImageFormat(opts.logoDataUrl),
          logoX + 0.45,
          logoY + 0.45,
          logoSize - 0.9,
          logoSize - 0.9,
          undefined,
          'FAST'
        );
        drewImg = true;
      } catch {
        drewImg = false;
      }
    }
    if (!drewImg) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.2);
      doc.setTextColor(isMono ? 15 : 15, isMono ? 23 : 61, isMono ? 42 : 46);
      doc.text('LOGO', logoX + logoSize / 2, logoY + logoSize / 2 + 0.6, { align: 'center' });
    }
    headerTextX = logoX + logoSize + 2.2;
    headerTextMaxW = x + w - headerTextX - 2.2;
  }

  // Header text lines
  const h1 = (opts.headerLine1 || 'INVENTARIS SARPRAS PERPUSTAKAAN').trim().toUpperCase();
  const h2 = (opts.headerLine2 || 'SMP IT ALBASHIROH TUREN').trim().toUpperCase();
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(isMono ? 15 : 255, isMono ? 23 : 255, isMono ? 42 : 255);
  let h1Size = 6.9;
  doc.setFontSize(h1Size);
  while (h1Size > 5.2 && doc.getTextWidth(h1) > headerTextMaxW) {
    h1Size -= 0.25;
    doc.setFontSize(h1Size);
  }
  doc.text(h1, headerTextX, y + 4.45, { maxWidth: headerTextMaxW });

  let h2Size = 6.3;
  doc.setFontSize(h2Size);
  while (h2Size > 4.9 && doc.getTextWidth(h2) > headerTextMaxW) {
    h2Size -= 0.25;
    doc.setFontSize(h2Size);
  }
  doc.setFont('helvetica', isMono ? 'normal' : 'bold');
  doc.text(h2, headerTextX, y + 8.15, { maxWidth: headerTextMaxW });

  // Body area geometry (y + 10.5 .. y + 35 => 24.5 mm height)
  const bodyTop = y + headerH;
  const bodyH = h - headerH; // 24.5 mm
  const padX = 2.4;

  const hasCode = opts.codeType !== 'none';
  const qrBoxSize = 18.2;
  const barcodeBoxW = 24;
  const barcodeBoxH = 14.5;

  let textAreaX = x + padX;
  let textAreaW = w - padX * 2;

  if (hasCode) {
    const codeW = opts.codeType === 'qr' ? qrBoxSize : barcodeBoxW;
    const codeH = opts.codeType === 'qr' ? qrBoxSize : barcodeBoxH;
    const codeX =
      opts.codePosition === 'left'
        ? x + padX
        : x + w - padX - codeW;
    const codeY = bodyTop + (bodyH - codeH) / 2;

    if (opts.codePosition === 'left') {
      textAreaX = codeX + codeW + 2.4;
      textAreaW = x + w - padX - textAreaX;
    } else {
      textAreaX = x + padX;
      textAreaW = codeX - textAreaX - 2.2;
    }

    // Draw subtle frame for code box
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.roundedRect(codeX, codeY, codeW, codeH, 0.8, 0.8, 'FD');

    if (opts.codeType === 'qr' && qrDataUrl) {
      try {
        doc.addImage(qrDataUrl, 'PNG', codeX + 0.6, codeY + 0.6, codeW - 1.2, codeH - 1.2, undefined, 'FAST');
      } catch {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(4.5);
        doc.setTextColor(100, 116, 139);
        doc.text('QR CODE', codeX + codeW / 2, codeY + codeH / 2 + 0.6, { align: 'center' });
      }
    } else if (opts.codeType === 'barcode') {
      const encoded = encodeCode39Bars(asset.asset_code || `INV-${asset.id}`);
      const innerPadX = 1.2;
      const barTop = codeY + 1.6;
      const barH = codeH - 5.2;
      const scaleX = (codeW - innerPadX * 2) / encoded.totalUnits;
      doc.setFillColor(0, 0, 0);
      for (const bar of encoded.bars) {
        doc.rect(codeX + innerPadX + bar.x * scaleX, barTop, bar.width * scaleX, barH, 'F');
      }
      doc.setFont('courier', 'bold');
      let bcFont = 4.2;
      doc.setFontSize(bcFont);
      while (bcFont > 3.1 && doc.getTextWidth(encoded.text) > codeW - 1.5) {
        bcFont -= 0.2;
        doc.setFontSize(bcFont);
      }
      doc.setTextColor(15, 23, 42);
      doc.text(encoded.text, codeX + codeW / 2, codeY + codeH - 1.2, { align: 'center' });
    }
  }

  // Left/right structured text rows: Kode, Barang (+spec), Sumber, optional Lokasi
  const labelColW = 10.6;
  const valX = textAreaX + labelColW;
  const valW = Math.max(10, textAreaW - labelColW);

  const showLocRow = opts.showLocation && Boolean(String(asset.location || '').trim());
  const barangText =
    opts.showNotes && asset.notes?.trim()
      ? `${asset.name} (${asset.notes.trim()})`
      : asset.name;
  const sourceYearText = formatInventorySourceYear(asset.funding_source, asset.acquired_date);

  const rowStartY = bodyTop + (showLocRow ? 4.3 : 5.0);
  const labelColor = isMono ? ([30, 41, 59] as const) : ([15, 61, 46] as const);

  // Row 1: Kode
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.5);
  doc.setTextColor(labelColor[0], labelColor[1], labelColor[2]);
  doc.text('Kode', textAreaX, rowStartY);
  doc.text(':', textAreaX + labelColW - 1.4, rowStartY);

  doc.setFont('courier', 'bold');
  const codeText = String(asset.asset_code || '-').trim();
  let codeFontSize = 6.0;
  doc.setFontSize(codeFontSize);
  while (codeFontSize > 4.2 && doc.getTextWidth(codeText) > valW) {
    codeFontSize -= 0.2;
    doc.setFontSize(codeFontSize);
  }
  doc.setTextColor(15, 23, 42);
  doc.text(codeText, valX, rowStartY, { maxWidth: valW });

  // Thin dotted separator under Kode
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.18);
  doc.line(textAreaX, rowStartY + 1.4, textAreaX + textAreaW, rowStartY + 1.4);

  // Row 2: Barang (allows up to 2 lines cleanly)
  const row2Y = rowStartY + 4.9;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.5);
  doc.setTextColor(labelColor[0], labelColor[1], labelColor[2]);
  doc.text('Barang', textAreaX, row2Y);
  doc.text(':', textAreaX + labelColW - 1.4, row2Y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.75);
  doc.setTextColor(15, 23, 42);
  const barangLines = drawTruncatedLines(doc, barangText, valX, row2Y, valW, 2, 2.75);

  // Row 3: Sumber Dana & Tahun
  const row3Y = row2Y + (barangLines > 1 ? 6.0 : 4.6);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.5);
  doc.setTextColor(labelColor[0], labelColor[1], labelColor[2]);
  doc.text('Sumber', textAreaX, row3Y);
  doc.text(':', textAreaX + labelColW - 1.4, row3Y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(5.45);
  doc.setTextColor(30, 41, 59);
  drawTruncatedLines(doc, sourceYearText, valX, row3Y, valW, 1, 2.5);

  // Optional Row 4: Lokasi
  if (showLocRow && row3Y + 3.6 <= y + h - 1.2) {
    const row4Y = row3Y + 3.8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.2);
    doc.setTextColor(labelColor[0], labelColor[1], labelColor[2]);
    doc.text('Lokasi', textAreaX, row4Y);
    doc.text(':', textAreaX + labelColW - 1.4, row4Y);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(5.2);
    doc.setTextColor(71, 85, 105);
    drawTruncatedLines(doc, asset.location, valX, row4Y, valW, 1, 2.4);
  }

  // Subtle footer accent line inside bottom border
  if (!isMono) {
    doc.setFillColor(16, 185, 129);
    doc.rect(x, y + h - 1.0, w, 1.0, 'F');
  }
}

export async function buildInventoryLabelsPdfDoc(
  assets: InventoryLabelAsset[],
  options: InventoryLabelOptions
): Promise<jsPDF> {
  const expanded = expandInventoryAssets(assets, options.copiesPerAsset);
  const qrMap = new Map<string, string>();
  if (options.codeType === 'qr') {
    const uniquePayloads = Array.from(new Set(expanded.map((a) => formatQrPayload(a))));
    await Promise.all(
      uniquePayloads.map(async (payload) => {
        try {
          qrMap.set(payload, await generateQrDataUrl(payload, 240));
        } catch {
          // Fallback gracefully if QR fails
        }
      })
    );
  }

  const resolvedLogoDataUrl =
    options.showLogo && options.logoDataUrl
      ? await resolveLogoDataUrlForPdf(options.logoDataUrl)
      : '';
  const effectiveOptions: InventoryLabelOptions = {
    ...options,
    logoDataUrl: resolvedLogoDataUrl,
  };

  if (effectiveOptions.paperMode === 'single') {
    const doc = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: [INVENTORY_LABEL_WIDTH_MM, INVENTORY_LABEL_HEIGHT_MM],
    });
    if (expanded.length === 0) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.text('Tidak ada aset yang dipilih.', 5, 18);
      return doc;
    }
    expanded.forEach((asset, idx) => {
      if (idx > 0) {
        doc.addPage([INVENTORY_LABEL_WIDTH_MM, INVENTORY_LABEL_HEIGHT_MM], 'landscape');
      }
      drawSingleInventorySticker(doc, asset, 0, 0, effectiveOptions, qrMap.get(formatQrPayload(asset)));
    });
    return doc;
  }

  const grid = getInventoryLabelGrid(effectiveOptions.a4Orientation);
  const doc = new jsPDF({
    orientation: effectiveOptions.a4Orientation,
    unit: 'mm',
    format: 'a4',
  });

  if (expanded.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Tidak ada label inventaris sarana yang dipilih.', 15, 20);
    return doc;
  }

  expanded.forEach((asset, idx) => {
    if (idx > 0 && idx % grid.perPage === 0) {
      doc.addPage('a4', effectiveOptions.a4Orientation);
    }
    const pos = idx % grid.perPage;
    const col = pos % grid.cols;
    const row = Math.floor(pos / grid.cols);
    const x = grid.marginX + col * (INVENTORY_LABEL_WIDTH_MM + grid.gapX);
    const y = grid.marginY + row * (INVENTORY_LABEL_HEIGHT_MM + grid.gapY);
    drawSingleInventorySticker(doc, asset, x, y, effectiveOptions, qrMap.get(formatQrPayload(asset)));
  });

  return doc;
}
