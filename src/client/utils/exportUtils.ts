import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { apiRequest } from '../api.ts';

function neutralizeFormula(val: unknown): string | number {
  if (typeof val === 'number') return val;
  const s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

export function exportToCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>, auditLabel?: string) {
  const safeHeaders = headers.map((h) => `"${String(neutralizeFormula(h)).replace(/"/g, '""')}"`);
  const lines = [safeHeaders.join(',')];
  for (const row of rows) {
    const cells = row.map((cell) => `"${String(neutralizeFormula(cell ?? '')).replace(/"/g, '""')}"`);
    lines.push(cells.join(','));
  }
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  triggerDownload(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
  if (auditLabel) {
    apiRequest('/reports/audit-export', { method: 'POST', json: { report_name: auditLabel, format: 'CSV' } }).catch(() => {});
  }
}

export function exportToXlsx(
  filename: string,
  sheetName: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
  auditLabel?: string
) {
  const data = [headers, ...rows.map((r) => r.map((c) => neutralizeFormula(c ?? '')))];
  const ws = XLSX.utils.aoa_to_sheet(data);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  XLSX.writeFile(wb, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
  if (auditLabel) {
    apiRequest('/reports/audit-export', { method: 'POST', json: { report_name: auditLabel, format: 'XLSX' } }).catch(() => {});
  }
}

export function exportToXlsxMulti(
  filename: string,
  sheets: Array<{
    sheetName: string;
    headers: string[];
    rows: Array<Array<string | number | null | undefined>>;
  }>,
  auditLabel?: string
) {
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  for (const sheet of sheets) {
    const data = [sheet.headers, ...sheet.rows.map((r) => r.map((c) => neutralizeFormula(c ?? '')))];
    const ws = XLSX.utils.aoa_to_sheet(data);
    let safeName = (sheet.sheetName || 'Data').slice(0, 31);
    let suffix = 2;
    while (usedNames.has(safeName.toLowerCase())) {
      const tag = `_${suffix++}`;
      safeName = `${(sheet.sheetName || 'Data').slice(0, 31 - tag.length)}${tag}`;
    }
    usedNames.add(safeName.toLowerCase());
    XLSX.utils.book_append_sheet(wb, ws, safeName);
  }
  XLSX.writeFile(wb, filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`);
  if (auditLabel) {
    apiRequest('/reports/audit-export', { method: 'POST', json: { report_name: auditLabel, format: 'XLSX' } }).catch(() => {});
  }
}

export function exportToPdf(
  filename: string,
  title: string,
  subtitle: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
  auditLabel?: string
) {
  const doc = new jsPDF({ orientation: headers.length > 6 ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  doc.setFontSize(13);
  doc.text(title, 14, 16);
  doc.setFontSize(9.5);
  doc.setTextColor(80, 80, 80);
  doc.text(subtitle, 14, 22);

  autoTable(doc, {
    startY: 27,
    head: [headers],
    body: rows.map((r) => r.map((c) => String(c ?? ''))),
    styles: { fontSize: 8, cellPadding: 2.2 },
    headStyles: { fillColor: [15, 61, 46], textColor: 255 },
    alternateRowStyles: { fillColor: [248, 250, 252] },
  });

  doc.save(filename.endsWith('.pdf') ? filename : `${filename}.pdf`);
  if (auditLabel) {
    apiRequest('/reports/audit-export', { method: 'POST', json: { report_name: auditLabel, format: 'PDF' } }).catch(() => {});
  }
}

export async function parseSpreadsheetFile(file: File): Promise<Array<Record<string, unknown>>> {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  // Normalize keys to lowercase snake_case
  return rawRows.map((row) => {
    const normalized: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      const nk = k
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      normalized[nk] = v;
    }
    return normalized;
  });
}

export function downloadCatalogTemplate(format: 'csv' | 'xlsx') {
  const headers = [
    'nomor_induk',
    'isbn',
    'judul',
    'pengarang',
    'editor',
    'penerbit',
    'tempat_terbit',
    'tahun_terbit',
    'edisi',
    'bahasa',
    'subjek',
    'ddc',
    'kategori',
    'sumber_perolehan',
    'tanggal_terima',
    'harga',
    'kondisi',
    'lokasi_rak',
    'referensi',
    'catatan',
  ];
  const sampleRow = [
    'ABT-2026-0101',
    '978-602-000-001-1',
    'Bahasa Indonesia SMP Kelas VII',
    'Tim Penyusun',
    '',
    'Kemendikbudristek',
    'Jakarta',
    '2024',
    'Cet. 1',
    'Indonesia',
    'Bahasa Indonesia',
    '499.221',
    '400',
    'Pembelian Dana BOS',
    '2026-07-15',
    50000,
    'BAIK',
    'R-03',
    'Tidak',
    'Contoh format pengisian — hapus atau ganti sebelum impor',
  ];
  if (format === 'csv') {
    exportToCsv('template-impor-koleksi-sipus.csv', headers, [sampleRow]);
  } else {
    exportToXlsx('template-impor-koleksi-sipus.xlsx', 'Template Koleksi', headers, [sampleRow]);
  }
}

export function downloadMembersTemplate(format: 'csv' | 'xlsx') {
  const headers = [
    'nomor_anggota',
    'nama',
    'jenis_kelamin',
    'nis_nisn_nip',
    'jenis_anggota',
    'kelas',
    'tahun_masuk',
    'status',
    'tanggal_daftar',
    'catatan',
  ];
  const sampleRow = [
    'ANG-2026-0101',
    'Contoh Nama Siswa',
    'L',
    '2026101',
    'SISWA',
    'VII-A',
    '2026',
    'AKTIF',
    '2026-07-15',
    'Jenis kelamin: L (Laki-laki) atau P (Perempuan)',
  ];
  if (format === 'csv') {
    exportToCsv('template-impor-anggota-sipus.csv', headers, [sampleRow]);
  } else {
    exportToXlsx('template-impor-anggota-sipus.xlsx', 'Template Anggota', headers, [sampleRow]);
  }
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
