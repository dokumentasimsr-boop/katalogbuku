import { jsPDF } from 'jspdf';
import { apiRequest } from '../api.ts';

export type CollectionCodeMode = 'AUTO' | 'NONE' | 'R' | 'F';
export type CopyLabelMode = 'MULTI_ONLY' | 'ALWAYS' | 'NEVER';
export type SpineLabelSize = '3x5' | '3x4';
export type CatalogCardType = 'PENGARANG' | 'JUDUL' | 'SUBJEK';
export type CatalogCardPrintType = CatalogCardType | 'ALL_3';

export interface PrintableCopyItem {
  id: number;
  title_id: number;
  accession_number: string;
  barcode: string;
  rack_id: number | null;
  rack_code: string | null;
  rack_name: string | null;
  condition: string;
  status: string;
  notes: string;
  isbn: string;
  title: string;
  author: string;
  editor: string;
  publisher: string;
  publish_place: string;
  publish_year: string;
  edition: string;
  language: string;
  description: string;
  subject: string;
  ddc_class: string;
  category_id: number | null;
  category_code: string | null;
  category_name: string | null;
  is_reference_only: number;
  copy_index: number;
  total_title_copies: number;
}

export interface PrintableTitleItem {
  id: number;
  isbn: string;
  title: string;
  author: string;
  editor: string;
  publisher: string;
  publish_place: string;
  publish_year: string;
  edition: string;
  language: string;
  description: string;
  subject: string;
  ddc_class: string;
  category_id: number | null;
  category_code: string | null;
  category_name: string | null;
  is_reference_only: number;
  total_copies: number;
  first_accession_number: string;
  rack_codes: string[];
  // Optional client-side overrides for AACR2 details when enriching cards in print studio
  collation_override?: string;
  notes_override?: string;
}

export interface SpineLabelOptions {
  size: SpineLabelSize;
  libraryHeader: string;
  collectionCodeMode: CollectionCodeMode;
  copyLabelMode: CopyLabelMode;
  showBarcode: boolean;
  showCutGuides: boolean;
}

export interface CatalogCardOptions {
  cardType: CatalogCardPrintType;
  paperOrientation: 'landscape' | 'portrait';
  collectionCodeMode: CollectionCodeMode;
  showRodHole: boolean;
  showCutBorder: boolean;
  showGuideLines: boolean;
  showAccessionNumber: boolean;
}

export interface SpineLabelParts {
  libraryHeaderLines: string[];
  collectionCode: '' | 'R' | 'F';
  ddc: string;
  authorCode: string;
  titleCode: string;
  copyCode: string;
  barcodeText: string;
}

export interface BookCardOptions {
  libraryHeader: string;
  collectionCodeMode: CollectionCodeMode;
  copyLabelMode: CopyLabelMode;
  rowCount: number;
  showCutGuides: boolean;
}

export interface BookCardModel {
  headerTitle: string;
  headerSubtitle: string;
  callNumber: string;
  accessionNumber: string;
  author: string;
  title: string;
}

/**
 * Exact clean table column widths inside 7.5 cm (75 mm) card with 0.2 cm (2 mm) left & right margins (71 mm clean width):
 * 1. Tgl Pinjam: 1.3 cm (13 mm)
 * 2. Nama Peminjam / Kelas: 2.9 cm (29 mm)
 * 3. Prf (Paraf Pinjam): 0.8 cm (8 mm)
 * 4. Tgl Kembali: 1.3 cm (13 mm)
 * 5. Prf (Paraf Kembali): 0.8 cm (8 mm)
 */
export const BOOK_CARD_WIDTH_MM = 75;
export const BOOK_CARD_HEIGHT_MM = 125;
export const BOOK_CARD_MARGIN_X_MM = 2;
export const BOOK_CARD_COL_WIDTHS_MM = [13, 29, 8, 13, 8] as const;

const INSTITUTIONAL_FIRST_WORDS = new Set([
  'tim',
  'kemendikbud',
  'kemdikbud',
  'kemendikbudristek',
  'kementerian',
  'kemenag',
  'departemen',
  'depdiknas',
  'depag',
  'balai',
  'lembaga',
  'yayasan',
  'redaksi',
  'panitia',
  'pusat',
  'direktorat',
  'badan',
  'perkumpulan',
  'majelis',
  'institut',
  'universitas',
  'smp',
  'sma',
  'mts',
  'ma',
  'sd',
  'mi',
  'cv',
  'pt',
  'penerbit',
  'pemerintah',
  'diknas',
  'bnpb',
  'bps',
  'lipi',
  'brin',
  'mui',
]);

const HONORIFIC_PREFIXES = new Set(['dr', 'prof', 'ir', 'drs', 'dra', 'h', 'hj', 'kh', 'ust', 'ustadz', 'ustadzah', 'syeikh', 'syekh']);

function cleanAlphaLetters(word: string): string {
  return word.replace(/[^a-zA-Z]/g, '');
}

function stripAcademicTitles(raw: string): string {
  let s = raw.trim();
  // Remove trailing comma-separated degrees like ", M.Pd.", ", S.Pd., M.Pd.", ", Lc.", ", Ph.D."
  const degreePattern = /,\s*(?:[A-Z]\.|S\.[A-Za-z.]+|M\.[A-Za-z.]+|Ph\.D\.?|Lc\.?|Dr\.?|Prof\.?|H\.?|Hj\.?|SE\.?|SH\.?|ST\.?|MT\.?)+(?:\s*,\s*(?:[A-Z]\.|S\.[A-Za-z.]+|M\.[A-Za-z.]+|Ph\.D\.?|Lc\.?))*$/i;
  s = s.replace(degreePattern, '').trim();
  return s;
}

/**
 * Split multi-author field while keeping already-reversed "SHIHAB, M. Quraish" intact as 1 author.
 */
export function parseAuthorList(rawAuthor: string): string[] {
  const cleaned = String(rawAuthor || '').trim();
  if (!cleaned) return [];

  if (cleaned.includes(';')) {
    return cleaned
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // If "LAST, First" style (single comma, uppercase surname or initials before/after) -> 1 author
  const commaParts = cleaned.split(',').map((s) => s.trim()).filter(Boolean);
  if (commaParts.length === 2) {
    const firstPartWords = commaParts[0].split(/\s+/);
    const secondPartWords = commaParts[1].split(/\s+/);
    const looksReversedSingle =
      firstPartWords.length <= 2 &&
      (commaParts[0] === commaParts[0].toUpperCase() ||
        secondPartWords.length <= 3);
    // Check if it looks like a degree suffix e.g. "Ahmad Munir, M.Pd."
    const isDegree = /^(?:S\.|M\.|Dr\.|Ph\.|Lc\.|H\.|Hj\.|Prof\.)/i.test(commaParts[1]);
    if (isDegree) {
      return [stripAcademicTitles(cleaned)];
    }
    if (looksReversedSingle && !commaParts[1].toLowerCase().includes(' dan ')) {
      return [cleaned];
    }
  }

  // Handle "A, B, C, dan D" or "A dan B"
  const normalized = cleaned.replace(/\s+(?:dan|&)\s+/gi, ' | ');
  if (normalized.includes('|')) {
    const segs = normalized.split('|');
    const out: string[] = [];
    for (const seg of segs) {
      for (const p of seg.split(',')) {
        const t = stripAcademicTitles(p);
        if (t) out.push(t);
      }
    }
    return out.filter(Boolean);
  }

  if (commaParts.length > 2) {
    return commaParts.map(stripAcademicTitles).filter(Boolean);
  }

  return [stripAcademicTitles(cleaned)];
}

/**
 * Per Panduan Label Punggung Buku SMP IT ALBASHIROH TUREN §2.4:
 * 3 huruf pertama nama belakang pengarang (atau kata pertama untuk instansi/tim), HURUF KAPITAL.
 * Contoh:
 * - "Andrea Hirata" -> "HIR"
 * - "M. Quraish Shihab" -> "SHI"
 * - "SHIHAB, M. Quraish" -> "SHI"
 * - "Ahmad Fuadi" -> "FUA"
 * - "Kemendikbud" -> "KEM"
 * - "Tim Penyusun" -> "TIM"
 */
export function extractAuthorCode(rawAuthor: string): string {
  const authors = parseAuthorList(rawAuthor);
  const firstAuthor = (authors[0] || '').trim();
  if (!firstAuthor) return 'AAA';

  // Already reversed "LAST, First"
  if (firstAuthor.includes(',')) {
    const [last] = firstAuthor.split(',');
    const letters = cleanAlphaLetters(last);
    if (letters) return letters.slice(0, 3).toUpperCase();
  }

  const rawWords = firstAuthor
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean);

  if (rawWords.length === 0) return 'AAA';

  const firstLower = cleanAlphaLetters(rawWords[0]).toLowerCase();
  if (INSTITUTIONAL_FIRST_WORDS.has(firstLower)) {
    return firstLower.slice(0, 3).toUpperCase() || 'AAA';
  }

  // Filter out honorifics when picking personal surname
  const personWords = rawWords.filter((w) => {
    const alpha = cleanAlphaLetters(w).toLowerCase();
    return alpha.length > 0 && !HONORIFIC_PREFIXES.has(alpha);
  });

  const targetWord =
    personWords.length > 1
      ? personWords[personWords.length - 1]
      : personWords[0] || rawWords[0];

  const letters = cleanAlphaLetters(targetWord);
  if (!letters) return 'AAA';
  return letters.slice(0, 3).toUpperCase();
}

/**
 * Format author heading per AACR2: "SHIHAB, M. Quraish" for personal names, or keep corporate/team names intact.
 */
export function formatCatalogAuthorHeading(rawAuthor: string): string {
  const authors = parseAuthorList(rawAuthor);
  const first = (authors[0] || '').trim();
  if (!first) return '';

  if (first.includes(',')) {
    const [last, rest] = first.split(',').map((s) => s.trim());
    return rest ? `${last.toUpperCase()}, ${rest}` : last.toUpperCase();
  }

  const rawWords = first.split(/\s+/).filter(Boolean);
  if (rawWords.length <= 1) return first;

  const firstAlphaLower = cleanAlphaLetters(rawWords[0]).toLowerCase();
  if (INSTITUTIONAL_FIRST_WORDS.has(firstAlphaLower)) {
    return first;
  }

  const lastWord = rawWords[rawWords.length - 1];
  const restWords = rawWords.slice(0, -1).join(' ');
  const lastClean = lastWord.replace(/[,.;:]+$/, '').toUpperCase();
  return restWords ? `${lastClean}, ${restWords}` : lastClean;
}

/**
 * Per Panduan §2.5: 1 huruf pertama judul utama (mengabaikan kata sandang The, A, An), huruf kecil.
 */
export function extractTitleCode(rawTitle: string): string {
  let s = String(rawTitle || '').trim();
  if (!s) return 'a';
  s = s.replace(/^["'“‘(\[]+/, '').trim();
  s = s.replace(/^(?:the|an|a)\s+/i, '').trim();
  const match = s.match(/[a-zA-Z0-9]/);
  return match ? match[0].toLowerCase() : 'a';
}

export function resolveCollectionCode(
  item: {
    is_reference_only?: number | boolean;
    category_code?: string | null;
    category_name?: string | null;
    ddc_class?: string | null;
    subject?: string | null;
    title?: string | null;
  },
  mode: CollectionCodeMode = 'AUTO'
): '' | 'R' | 'F' {
  if (mode === 'NONE') return '';
  if (mode === 'R') return 'R';
  if (mode === 'F') return 'F';

  const catCode = (item.category_code || '').toUpperCase();
  const catName = (item.category_name || '').toLowerCase();
  const titleLower = (item.title || '').toLowerCase();
  const ddc = (item.ddc_class || '').trim();
  const subjectLower = (item.subject || '').toLowerCase();

  if (
    Boolean(item.is_reference_only) ||
    catCode === 'REF' ||
    catName.includes('referensi') ||
    /^(kamus|ensiklopedi|atlas)\b/i.test(titleLower)
  ) {
    return 'R';
  }

  if (
    ddc.startsWith('8') ||
    catCode.includes('FIK') ||
    catName.includes('fiksi') ||
    subjectLower.includes('fiksi') ||
    subjectLower.includes('novel') ||
    subjectLower.includes('cerpen')
  ) {
    return 'F';
  }

  return '';
}

export function formatHeaderLines(libraryHeader: string): string[] {
  const clean = (libraryHeader || 'PERPUSTAKAAN SMP IT ALBASHIROH').trim().toUpperCase();
  if (!clean) return ['PERPUSTAKAAN', 'SMP IT ALBASHIROH'];
  if (clean.includes('\n')) {
    return clean
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 2);
  }
  if (clean.length <= 18) return [clean];
  if (clean.startsWith('PERPUSTAKAAN ')) {
    const rest = clean.slice('PERPUSTAKAAN '.length).trim();
    return ['PERPUSTAKAAN', rest.replace(/\s+TUREN$/i, '') || rest];
  }
  if (clean.startsWith('PERPUS ')) {
    return ['PERPUS', clean.slice('PERPUS '.length).trim()];
  }
  const words = clean.split(/\s+/);
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(' '), words.slice(mid).join(' ')];
}

export function formatSpineLabelParts(
  item: PrintableCopyItem,
  opts: Pick<SpineLabelOptions, 'libraryHeader' | 'collectionCodeMode' | 'copyLabelMode' | 'showBarcode'>
): SpineLabelParts {
  const collectionCode = resolveCollectionCode(item, opts.collectionCodeMode);
  const ddc = (item.ddc_class || '').trim() || '000';
  const authorCode = extractAuthorCode(item.author || '');
  const titleCode = extractTitleCode(item.title || '');

  let copyCode = '';
  if (opts.copyLabelMode === 'ALWAYS') {
    copyCode = `c.${item.copy_index || 1}`;
  } else if (opts.copyLabelMode === 'MULTI_ONLY' && (item.total_title_copies || 1) > 1) {
    copyCode = `c.${item.copy_index || 1}`;
  }

  return {
    libraryHeaderLines: formatHeaderLines(opts.libraryHeader),
    collectionCode,
    ddc,
    authorCode,
    titleCode,
    copyCode,
    barcodeText: opts.showBarcode ? (item.accession_number || item.barcode || '') : '',
  };
}

/**
 * Extract physical collation (e.g. "420 hlm. : ilus. ; 23 cm.") if present in description/override,
 * and remaining bibliographic notes (e.g. "Bibliografi : hlm. 405-412.", "Indeks.").
 */
export function extractCollationAndNotes(
  rawDescription: string,
  collationOverride?: string,
  notesOverride?: string
): { collation: string; notes: string[] } {
  const lines = String(rawDescription || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let detectedCollation = '';
  const detectedNotes: string[] = [];

  for (const line of lines) {
    if (!detectedCollation && /\d+\s*(?:hlm|hal|p)\b|\bcm\.?\s*$/i.test(line)) {
      detectedCollation = line;
    } else {
      detectedNotes.push(line);
    }
  }

  const finalCollation = (collationOverride !== undefined ? collationOverride : detectedCollation).trim();
  const finalNotes =
    notesOverride !== undefined
      ? notesOverride
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : detectedNotes;

  return { collation: finalCollation, notes: finalNotes };
}

export interface CatalogCardContentModel {
  cardType: CatalogCardType;
  callLines: string[];
  accessionNumber: string;
  addedHeadingLine: string; // Title (for JUDUL) or SUBJECT UPPERCASE (for SUBJEK)
  mainHeadingLine: string; // Reversed author or empty if corporate/no author
  titleImprintPara: string;
  collationPara: string;
  noteLines: string[];
  isbnLine: string;
  tracingPara: string;
}

export function buildCatalogCardModel(
  titleItem: PrintableTitleItem,
  cardType: CatalogCardType,
  opts: Pick<CatalogCardOptions, 'collectionCodeMode' | 'showAccessionNumber'>
): CatalogCardContentModel {
  const colCode = resolveCollectionCode(titleItem, opts.collectionCodeMode);
  const ddc = (titleItem.ddc_class || '').trim() || '000';
  const authorCode = extractAuthorCode(titleItem.author || '');
  const titleCode = extractTitleCode(titleItem.title || '');
  const callLines = colCode ? [colCode, ddc, authorCode, titleCode] : [ddc, authorCode, titleCode];

  const authors = parseAuthorList(titleItem.author || '');
  const mainHeadingLine = formatCatalogAuthorHeading(titleItem.author || '');

  // Area 1: Judul & Pernyataan Tanggung Jawab (ISBD: "Judul : anak judul / Pengarang ; penyunting, Editor.")
  const rawTitle = (titleItem.title || '').trim();
  const mainTitleOnly = rawTitle.split(':')[0].trim();

  let addedHeadingLine = '';
  if (cardType === 'JUDUL') {
    addedHeadingLine = mainTitleOnly || rawTitle;
  } else if (cardType === 'SUBJEK') {
    const subj = (titleItem.subject || titleItem.category_name || 'UMUM').trim();
    addedHeadingLine = subj.toUpperCase();
  }

  let respStatement = '';
  if (authors.length > 3) {
    respStatement = `${authors[0]} [et al.]`;
  } else if (authors.length > 1) {
    respStatement = authors.join(', ');
  } else if (authors.length === 1) {
    respStatement = authors[0];
  }

  const editorTrim = (titleItem.editor || '').trim();
  if (editorTrim) {
    respStatement = respStatement
      ? `${respStatement} ; penyunting, ${editorTrim}`
      : `penyunting, ${editorTrim}`;
  }

  // Area 2: Edisi
  const editionStr = (titleItem.edition || '').trim();

  // Area 4: Impresum (Kota : Penerbit, Tahun)
  const place = (titleItem.publish_place || '').trim();
  const publisher = (titleItem.publisher || '').trim();
  const year = (titleItem.publish_year || '').trim();

  let imprint = '';
  if (place && publisher) {
    imprint = `${place} : ${publisher}`;
  } else if (publisher) {
    imprint = publisher;
  } else if (place) {
    imprint = place;
  }
  if (year) {
    imprint = imprint ? `${imprint}, ${year}` : year;
  }

  let titleImprintPara = rawTitle;
  if (respStatement) {
    titleImprintPara += ` / ${respStatement}`;
  }
  if (editionStr) {
    titleImprintPara += `. -- ${editionStr}`;
  }
  if (imprint) {
    titleImprintPara += `. -- ${imprint}`;
  }
  if (titleImprintPara && !titleImprintPara.endsWith('.')) {
    titleImprintPara += '.';
  }

  // Area 5 & 7: Kolasi & Catatan
  const { collation, notes } = extractCollationAndNotes(
    titleItem.description || '',
    titleItem.collation_override,
    titleItem.notes_override
  );
  const collationPara = collation
    ? collation.endsWith('.')
      ? collation
      : `${collation}.`
    : '';

  const isbnClean = (titleItem.isbn || '').trim();
  const isbnLine = isbnClean ? `ISBN ${isbnClean}` : '';

  // Area 8: Jejakan (Tracing) -> "1. SUBJEK. I. Judul. II. Editor."
  const tracingParts: string[] = [];
  const subjList = (titleItem.subject || '')
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean);
  subjList.forEach((s, idx) => {
    tracingParts.push(`${idx + 1}. ${s.toUpperCase()}.`);
  });
  const roman = ['I', 'II', 'III', 'IV', 'V'];
  let romanIdx = 0;
  tracingParts.push(`${roman[romanIdx++]}. Judul.`);
  if (editorTrim) {
    const revEditor = formatCatalogAuthorHeading(editorTrim);
    tracingParts.push(`${roman[romanIdx++]}. ${revEditor || editorTrim}.`);
  }
  const tracingPara = tracingParts.join(' ');

  return {
    cardType,
    callLines,
    accessionNumber: opts.showAccessionNumber ? (titleItem.first_accession_number || '') : '',
    addedHeadingLine,
    mainHeadingLine,
    titleImprintPara,
    collationPara,
    noteLines: notes,
    isbnLine,
    tracingPara,
  };
}

/**
 * Draw Spine Labels PDF (strict 30x50 mm or 30x40 mm grid on A4 Portrait).
 */
export function buildSpineLabelsPdfDoc(items: PrintableCopyItem[], options: SpineLabelOptions): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const labelW = 30; // 3 cm
  const labelH = options.size === '3x4' ? 40 : 50; // 4 cm or 5 cm
  const cols = 5;
  const rows = options.size === '3x4' ? 6 : 5;
  const perPage = cols * rows;
  const gapX = 5;
  const gapY = 5;
  const marginX = (210 - (cols * labelW + (cols - 1) * gapX)) / 2; // 20 mm
  const marginY = (297 - (rows * labelH + (rows - 1) * gapY)) / 2; // 13.5 mm (3x5) or 16 mm (3x4)

  if (items.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Tidak ada label yang dipilih.', 15, 20);
    return doc;
  }

  items.forEach((item, index) => {
    if (index > 0 && index % perPage === 0) {
      doc.addPage('a4', 'portrait');
    }
    const posInPage = index % perPage;
    const col = posInPage % cols;
    const row = Math.floor(posInPage / cols);
    const x = marginX + col * (labelW + gapX);
    const y = marginY + row * (labelH + gapY);

    const parts = formatSpineLabelParts(item, options);

    // Outer card border / cut boundary
    doc.setDrawColor(options.showCutGuides ? 71 : 203, options.showCutGuides ? 85 : 213, options.showCutGuides ? 105 : 225);
    doc.setLineWidth(0.25);
    doc.setFillColor(255, 255, 255);
    doc.rect(x, y, labelW, labelH, 'FD');

    // Top dark navy header band (#1E3A8A)
    const headerH = options.size === '3x4' ? 7.2 : 8.5;
    doc.setFillColor(30, 58, 138);
    doc.rect(x, y, labelW, headerH, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(parts.libraryHeaderLines.length > 1 ? 5.2 : 5.6);
    if (parts.libraryHeaderLines.length > 1) {
      doc.text(parts.libraryHeaderLines[0], x + labelW / 2, y + headerH * 0.42, { align: 'center', maxWidth: labelW - 2 });
      doc.text(parts.libraryHeaderLines[1], x + labelW / 2, y + headerH * 0.78, { align: 'center', maxWidth: labelW - 2 });
    } else {
      doc.text(parts.libraryHeaderLines[0], x + labelW / 2, y + headerH * 0.62, { align: 'center', maxWidth: labelW - 2 });
    }

    // Bottom barcode / accession number strip
    const hasFooter = Boolean(parts.barcodeText);
    const footerH = hasFooter ? 5.8 : 0;
    if (hasFooter) {
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.2);
      doc.line(x + 1.5, y + labelH - footerH, x + labelW - 1.5, y + labelH - footerH);
      doc.setTextColor(30, 41, 59);
      doc.setFont('courier', 'normal');
      doc.setFontSize(6.6);
      doc.text(parts.barcodeText, x + labelW / 2, y + labelH - 1.9, { align: 'center', maxWidth: labelW - 3 });
    }

    // Call Number Lines stacked vertically centered inside body area
    const bodyLines: Array<{ text: string; size: number; bold: boolean }> = [];
    if (parts.collectionCode) {
      bodyLines.push({ text: parts.collectionCode, size: options.size === '3x4' ? 9.5 : 10.5, bold: true });
    }
    bodyLines.push({ text: parts.ddc, size: options.size === '3x4' ? 10 : 11, bold: true });
    bodyLines.push({ text: parts.authorCode, size: options.size === '3x4' ? 9.5 : 10.5, bold: true });
    bodyLines.push({ text: parts.titleCode, size: options.size === '3x4' ? 9.5 : 10.5, bold: true });
    if (parts.copyCode) {
      bodyLines.push({ text: parts.copyCode, size: options.size === '3x4' ? 8.2 : 9, bold: false });
    }

    const bodyTop = y + headerH + 1.5;
    const bodyBottom = y + labelH - footerH - 1.5;
    const bodyAvailH = bodyBottom - bodyTop;
    const step = Math.min(options.size === '3x4' ? 5.2 : 6.0, bodyAvailH / Math.max(1, bodyLines.length));
    const blockH = (bodyLines.length - 1) * step;
    let curY = bodyTop + (bodyAvailH - blockH) / 2 + 1.2;

    doc.setTextColor(15, 23, 42);
    for (const ln of bodyLines) {
      doc.setFont('helvetica', ln.bold ? 'bold' : 'normal');
      doc.setFontSize(ln.size);
      doc.text(ln.text, x + labelW / 2, curY, { align: 'center', maxWidth: labelW - 3 });
      curY += step;
    }
  });

  return doc;
}

/**
 * Helper to split text where line 1 starts at xFirst (`2.0 cm`) and continuation lines wrap cleanly at xCont (`1.5 cm`).
 */
function splitTwoStopLines(doc: jsPDF, text: string, widthFirst: number, widthCont: number): string[] {
  const clean = text.trim();
  if (!clean) return [];

  const firstPass = doc.splitTextToSize(clean, widthFirst) as string[];
  if (firstPass.length <= 1) return firstPass;

  const line1 = firstPass[0];
  const remainder = clean.slice(line1.length).trimStart();
  if (!remainder) return [line1];

  const restLines = doc.splitTextToSize(remainder, widthCont) as string[];
  return [line1, ...restLines];
}

/**
 * Draw AACR2 / ISBD Catalog Cards PDF at true 1:1 physical dimensions (125 mm wide × 75 mm tall).
 */
export function buildCatalogCardsPdfDoc(titles: PrintableTitleItem[], options: CatalogCardOptions): jsPDF {
  const orientation = options.paperOrientation || 'landscape';
  const doc = new jsPDF({ orientation, unit: 'mm', format: 'a4' });

  const cardTypesToEmit: CatalogCardType[] =
    options.cardType === 'ALL_3' ? ['PENGARANG', 'JUDUL', 'SUBJEK'] : [options.cardType];

  const queue: CatalogCardContentModel[] = [];
  for (const t of titles) {
    for (const ct of cardTypesToEmit) {
      queue.push(buildCatalogCardModel(t, ct, options));
    }
  }

  if (queue.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Tidak ada kartu katalog yang dipilih.', 15, 20);
    return doc;
  }

  const cardW = 125; // 12.5 cm
  const cardH = 75; // 7.5 cm
  const cols = orientation === 'landscape' ? 2 : 1;
  const rows = orientation === 'landscape' ? 2 : 3;
  const perPage = cols * rows;
  const pageW = orientation === 'landscape' ? 297 : 210;
  const pageH = orientation === 'landscape' ? 210 : 297;
  const gapX = 12;
  const gapY = 12;
  const marginX = (pageW - (cols * cardW + (cols - 1) * gapX)) / 2;
  const marginY = (pageH - (rows * cardH + (rows - 1) * gapY)) / 2;

  queue.forEach((model, idx) => {
    if (idx > 0 && idx % perPage === 0) {
      doc.addPage('a4', orientation);
    }

    const pos = idx % perPage;
    const col = pos % cols;
    const row = Math.floor(pos / cols);
    const x0 = marginX + col * (cardW + gapX);
    const y0 = marginY + row * (cardH + gapY);

    // Outer card border (12.5 cm × 7.5 cm)
    doc.setFillColor(255, 255, 255);
    if (options.showCutBorder) {
      doc.setDrawColor(100, 116, 139);
      doc.setLineWidth(0.25);
      doc.rect(x0, y0, cardW, cardH, 'FD');
    } else {
      doc.rect(x0, y0, cardW, cardH, 'F');
    }

    // 3 standard vertical stops from Perpusnas/AACR2 guide: 0.5 cm, 1.5 cm, 2.0 cm
    const xCall = x0 + 5; // 0.5 cm
    const xInd1 = x0 + 15; // 1.5 cm
    const xInd2 = x0 + 20; // 2.0 cm
    const xRight = x0 + 120; // 5 mm right margin
    const wInd1 = xRight - xInd1; // 105 mm
    const wInd2 = xRight - xInd2; // 100 mm

    if (options.showGuideLines) {
      doc.setLineDashPattern([1, 1], 0);
      doc.setLineWidth(0.15);
      doc.setDrawColor(239, 68, 68);
      doc.line(xCall, y0 + 2, xCall, y0 + cardH - 2);
      doc.setDrawColor(16, 185, 129);
      doc.line(xInd1, y0 + 2, xInd1, y0 + cardH - 2);
      doc.setDrawColor(37, 99, 235);
      doc.line(xInd2, y0 + 2, xInd2, y0 + cardH - 2);
      doc.setLineDashPattern([], 0);
    }

    // Center bottom drawer rod hole (∅ 0.8 cm = 8 mm, radius 4 mm, centered 1 cm = 10 mm from bottom edge)
    if (options.showRodHole) {
      doc.setDrawColor(148, 163, 184);
      doc.setFillColor(241, 245, 249);
      doc.setLineWidth(0.25);
      doc.circle(x0 + cardW / 2, y0 + cardH - 10, 4, 'FD');
    }

    // Monospace typewriter styling matching Pedoman Kartu Katalog diagram
    doc.setFont('courier', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(15, 23, 42);
    const lineH = 3.55;

    // 1) Top-left Call Number at 0.5 cm
    let callY = y0 + 7;
    doc.setFont('courier', 'bold');
    for (const cLine of model.callLines) {
      doc.text(cLine, xCall, callY);
      callY += lineH;
    }

    // 2) Bottom-left Accession Number at 0.5 cm
    if (model.accessionNumber) {
      doc.setFont('courier', 'bold');
      doc.setFontSize(7.8);
      doc.text(model.accessionNumber, xCall, y0 + cardH - 8.5);
    }

    // Main body cursor
    doc.setFontSize(8);
    let y = y0 + 7;
    const maxBodyY = y0 + cardH - 14; // stay safely above bottom hole & accession number

    // Optional Added Entry Heading (Judul or SUBJEK at 2.0 cm above Author)
    if (model.addedHeadingLine) {
      doc.setFont('courier', model.cardType === 'SUBJEK' ? 'bold' : 'normal');
      const headingLines = splitTwoStopLines(doc, model.addedHeadingLine, wInd2, wInd2);
      for (const hl of headingLines) {
        if (y > maxBodyY) break;
        doc.text(hl, xInd2, y);
        y += lineH;
      }
    }

    // Main Author Entry at 1.5 cm
    if (model.mainHeadingLine) {
      doc.setFont('courier', 'bold');
      const authLines = doc.splitTextToSize(model.mainHeadingLine, wInd1) as string[];
      for (const al of authLines) {
        if (y > maxBodyY) break;
        doc.text(al, xInd1, y);
        y += lineH;
      }
    }

    doc.setFont('courier', 'normal');

    // Area 1-4: Judul, Tanggung Jawab, Edisi, Impresum (first line 2.0 cm, continuation 1.5 cm)
    if (model.titleImprintPara) {
      const descLines = splitTwoStopLines(doc, model.titleImprintPara, wInd2, wInd1);
      descLines.forEach((dl, i) => {
        if (y > maxBodyY) return;
        doc.text(dl, i === 0 ? xInd2 : xInd1, y);
        y += lineH;
      });
    }

    // Area 5: Kolasi (Fisik) (first line 2.0 cm, continuation 1.5 cm)
    if (model.collationPara) {
      const colLines = splitTwoStopLines(doc, model.collationPara, wInd2, wInd1);
      colLines.forEach((cl, i) => {
        if (y > maxBodyY) return;
        doc.text(cl, i === 0 ? xInd2 : xInd1, y);
        y += lineH;
      });
    }

    // Blank separator before Catatan/ISBN if room
    if ((model.noteLines.length > 0 || model.isbnLine) && y + lineH < maxBodyY) {
      y += 2.2;
    }

    // Area 7: Catatan
    for (const note of model.noteLines) {
      const nLines = splitTwoStopLines(doc, note, wInd2, wInd1);
      nLines.forEach((nl, i) => {
        if (y > maxBodyY) return;
        doc.text(nl, i === 0 ? xInd2 : xInd1, y);
        y += lineH;
      });
    }

    // Area 8a: ISBN
    if (model.isbnLine && y <= maxBodyY) {
      doc.text(model.isbnLine, xInd2, y);
      y += lineH;
    }

    // Blank separator before Jejakan (Tracing)
    if (model.tracingPara && y + lineH < maxBodyY) {
      y += 2.2;
    }

    // Area 8b: Jejakan (Tracing)
    if (model.tracingPara) {
      const tLines = splitTwoStopLines(doc, model.tracingPara, wInd2, wInd1);
      tLines.forEach((tl, i) => {
        if (y > maxBodyY) return;
        doc.text(tl, i === 0 ? xInd2 : xInd1, y);
        y += lineH;
      });
    }
  });

  return doc;
}

export function formatBookCardSubtitle(libraryHeader: string): string {
  const clean = (libraryHeader || 'PERPUSTAKAAN SMP IT ALBASHIROH TUREN').trim().toUpperCase();
  if (!clean) return 'PERPUSTAKAAN SMP IT ALBASHIROH TUREN';
  return clean.startsWith('PERPUSTAKAAN') || clean.startsWith('PERPUS ')
    ? clean
    : `PERPUSTAKAAN ${clean}`;
}

export function buildBookCardModel(
  item: PrintableCopyItem,
  opts: Pick<BookCardOptions, 'libraryHeader' | 'collectionCodeMode' | 'copyLabelMode'>
): BookCardModel {
  const parts = formatSpineLabelParts(item, {
    libraryHeader: opts.libraryHeader,
    collectionCodeMode: opts.collectionCodeMode,
    copyLabelMode: opts.copyLabelMode,
    showBarcode: true,
  });

  const callNumber = [parts.collectionCode, parts.ddc, parts.authorCode, parts.titleCode, parts.copyCode]
    .filter(Boolean)
    .join(' ');

  return {
    headerTitle: 'KARTU BUKU',
    headerSubtitle: formatBookCardSubtitle(opts.libraryHeader),
    callNumber,
    accessionNumber: item.accession_number || item.barcode || '-',
    author: (item.author || '-').trim() || '-',
    title: (item.title || '-').trim() || '-',
  };
}

/**
 * Draw Kartu Buku PDF at exact 7.5 cm × 12.5 cm Portrait dimensions per card on A4 Portrait (2×2 = 4 cards/page).
 * Left/right inner margin: 0.2 cm (2 mm) -> 7.1 cm (71 mm) clean table width:
 * 1.3 cm | 2.9 cm | 0.8 cm | 1.3 cm | 0.8 cm
 */
export function buildBookCardsPdfDoc(items: PrintableCopyItem[], options: BookCardOptions): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const cardW = BOOK_CARD_WIDTH_MM; // 75 mm (7.5 cm)
  const cardH = BOOK_CARD_HEIGHT_MM; // 125 mm (12.5 cm) Portrait
  const cols = 2;
  const rows = 2;
  const perPage = cols * rows; // 4 cards/page on A4 Portrait (210 x 297 mm)
  const gapX = 12;
  const gapY = 12;
  const marginX = (210 - (cols * cardW + (cols - 1) * gapX)) / 2; // 24 mm
  const marginY = (297 - (rows * cardH + (rows - 1) * gapY)) / 2; // 17.5 mm

  if (items.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text('Tidak ada kartu buku yang dipilih.', 15, 20);
    return doc;
  }

  const rowCount = Math.max(5, Math.min(15, Math.round(options.rowCount || 11)));

  items.forEach((item, index) => {
    if (index > 0 && index % perPage === 0) {
      doc.addPage('a4', 'portrait');
    }

    const pos = index % perPage;
    const col = pos % cols;
    const row = Math.floor(pos / cols);
    const x0 = marginX + col * (cardW + gapX);
    const y0 = marginY + row * (cardH + gapY);

    const model = buildBookCardModel(item, options);

    // Outer card cut boundary (75 mm x 125 mm)
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(options.showCutGuides ? 100 : 226, options.showCutGuides ? 116 : 232, options.showCutGuides ? 139 : 240);
    doc.setLineWidth(0.25);
    doc.rect(x0, y0, cardW, cardH, 'FD');

    const xIn = x0 + BOOK_CARD_MARGIN_X_MM; // 0.2 cm left margin
    const wIn = cardW - BOOK_CARD_MARGIN_X_MM * 2; // 7.1 cm = 71 mm clean table width
    const topY = y0 + 2.5;
    const bottomY = y0 + cardH - 2.5;

    // 1. Header box ("KARTU BUKU" + "PERPUSTAKAAN [NAMA SEKOLAH]")
    const headerBoxH = 10.5;
    doc.setDrawColor(15, 23, 42);
    doc.setFillColor(248, 250, 252);
    doc.setLineWidth(0.28);
    doc.rect(xIn, topY, wIn, headerBoxH, 'FD');

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(model.headerTitle, x0 + cardW / 2, topY + 4.3, { align: 'center', maxWidth: wIn - 2 });

    doc.setFontSize(6.2);
    doc.text(model.headerSubtitle, x0 + cardW / 2, topY + 8.3, { align: 'center', maxWidth: wIn - 2 });

    // 2. Bibliographic metadata box
    const metaY = topY + headerBoxH;
    const metaH = 23.5;
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.25);
    doc.rect(xIn, metaY, wIn, metaH, 'FD');

    const labelX = xIn + 1.5;
    const colonX = xIn + 16.5;
    const valX = xIn + 18.2;
    const valMaxW = wIn - 19.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.text('No. Panggil', labelX, metaY + 4.3);
    doc.text(':', colonX, metaY + 4.3);
    doc.setFont('courier', 'bold');
    doc.setFontSize(6.8);
    doc.text(model.callNumber, valX, metaY + 4.3, { maxWidth: valMaxW });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.text('No. Induk', labelX, metaY + 8.5);
    doc.text(':', colonX, metaY + 8.5);
    doc.setFont('courier', 'normal');
    doc.setFontSize(6.8);
    doc.text(model.accessionNumber, valX, metaY + 8.5, { maxWidth: valMaxW });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.text('Pengarang', labelX, metaY + 12.7);
    doc.text(':', colonX, metaY + 12.7);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    const authorClip = (doc.splitTextToSize(model.author, valMaxW) as string[])[0] || '-';
    doc.text(authorClip, valX, metaY + 12.7);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.text('Judul', labelX, metaY + 16.9);
    doc.text(':', colonX, metaY + 16.9);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    const titleLines = (doc.splitTextToSize(model.title, valMaxW) as string[]).slice(0, 2);
    if (titleLines[0]) doc.text(titleLines[0], valX, metaY + 16.9);
    if (titleLines[1]) doc.text(titleLines[1], valX, metaY + 20.6);

    // 3. Circulation Table Header & 11 Rows (Total 71 mm = 13 + 29 + 8 + 13 + 8 mm)
    const tableY = metaY + metaH;
    const tableHeaderH = 8.2;
    const bodyAvailH = bottomY - (tableY + tableHeaderH);
    const rowH = bodyAvailH / rowCount;

    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.25);
    doc.rect(xIn, tableY, wIn, tableHeaderH, 'FD');

    const headers: Array<{ lines: string[]; w: number }> = [
      { lines: ['Tgl', 'Pinjam'], w: BOOK_CARD_COL_WIDTHS_MM[0] },
      { lines: ['Nama Peminjam', '/ Kelas'], w: BOOK_CARD_COL_WIDTHS_MM[1] },
      { lines: ['Prf'], w: BOOK_CARD_COL_WIDTHS_MM[2] },
      { lines: ['Tgl', 'Kembali'], w: BOOK_CARD_COL_WIDTHS_MM[3] },
      { lines: ['Prf'], w: BOOK_CARD_COL_WIDTHS_MM[4] },
    ];

    let curX = xIn;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.8);
    doc.setTextColor(15, 23, 42);
    headers.forEach((h, hIdx) => {
      if (hIdx > 0) {
        doc.line(curX, tableY, curX, bottomY);
      }
      const centerX = curX + h.w / 2;
      if (h.lines.length === 2) {
        doc.text(h.lines[0], centerX, tableY + 3.4, { align: 'center' });
        doc.text(h.lines[1], centerX, tableY + 6.5, { align: 'center' });
      } else {
        doc.text(h.lines[0], centerX, tableY + 5.0, { align: 'center' });
      }
      curX += h.w;
    });

    // Outer table rectangle + horizontal row dividers
    doc.rect(xIn, tableY, wIn, tableHeaderH + bodyAvailH, 'S');
    for (let r = 1; r <= rowCount; r++) {
      const lineY = tableY + tableHeaderH + r * rowH;
      if (r < rowCount) {
        doc.setLineWidth(0.2);
        doc.line(xIn, lineY, xIn + wIn, lineY);
      }
    }
  });

  return doc;
}

export function downloadSpineLabelsPdf(items: PrintableCopyItem[], options: SpineLabelOptions, fileSuffix = 'terpilih') {
  const doc = buildSpineLabelsPdfDoc(items, options);
  const stamp = new Date().toISOString().slice(0, 10);
  doc.save(`Label-Punggung-Buku-${options.size}-${fileSuffix}-${stamp}.pdf`);

  apiRequest('/reports/audit-export', {
    method: 'POST',
    json: { report_name: `Cetak Label Punggung Buku (${items.length} label, ${options.size})`, format: 'PDF' },
  }).catch(() => {});
}

export function downloadCatalogCardsPdf(titles: PrintableTitleItem[], options: CatalogCardOptions, fileSuffix = 'terpilih') {
  const doc = buildCatalogCardsPdfDoc(titles, options);
  const stamp = new Date().toISOString().slice(0, 10);
  doc.save(`Kartu-Katalog-${options.cardType}-${fileSuffix}-${stamp}.pdf`);

  apiRequest('/reports/audit-export', {
    method: 'POST',
    json: { report_name: `Cetak Kartu Katalog (${titles.length} judul, jenis ${options.cardType})`, format: 'PDF' },
  }).catch(() => {});
}

export function downloadBookCardsPdf(items: PrintableCopyItem[], options: BookCardOptions, fileSuffix = 'terpilih') {
  const doc = buildBookCardsPdfDoc(items, options);
  const stamp = new Date().toISOString().slice(0, 10);
  doc.save(`Kartu-Buku-7.5x12.5cm-${fileSuffix}-${stamp}.pdf`);

  apiRequest('/reports/audit-export', {
    method: 'POST',
    json: { report_name: `Cetak Kartu Buku 7.5x12.5 cm (${items.length} kartu)`, format: 'PDF' },
  }).catch(() => {});
}
