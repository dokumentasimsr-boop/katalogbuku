import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { apiRequest } from '../api.ts';

export type StockOpnamePrintMode = 'BA' | 'REKAP' | 'RUSAK' | 'HILANG' | 'PACKAGE';

export interface PdfRecapRow {
  no: number;
  label: string;
  count: number;
  percentage: string;
}

export interface PdfStockOpnamePayload {
  opnameCode: string;
  opnameDate: string;
  academicYear: string;
  baNumber: string;
  scopeType: 'ALL' | 'RAK' | 'DDC';
  scopeLabel: string;
  schoolAddress: string;
  headmasterName: string;
  headmasterNiy: string;
  headLibraryName: string;
  headLibraryNiy: string;
  executorName: string;
  executorNiy: string;
  discrepancyNotes: string;
  recommendations: string;
  recap: {
    rows: PdfRecapRow[];
    total_verified: number;
    verified_percentage: string;
  };
  damagedItems: Array<{
    accession_number_snapshot: string;
    barcode?: string;
    ddc_class?: string;
    title_snapshot: string;
    author?: string;
    publisher_year?: string;
    damage_category?: string;
    finding: string;
    physical_damage_detail?: string;
    follow_up_plan?: string;
    notes?: string;
  }>;
  missingItems: Array<{
    accession_number_snapshot: string;
    barcode?: string;
    ddc_class?: string;
    title_snapshot: string;
    author?: string;
    publisher_year?: string;
    last_system_status?: string;
    last_borrower_snapshot?: string;
    follow_up_plan?: string;
    notes?: string;
  }>;
}

const ID_DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const ID_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

function numberToWords(n: number): string {
  const units = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];
  if (n === 0) return 'Nol';
  if (n < 12) return units[n];
  if (n < 20) return `${units[n - 10]} Belas`;
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const rem = n % 10;
    return rem ? `${units[tens]} Puluh ${units[rem]}` : `${units[tens]} Puluh`;
  }
  if (n < 200) return `Seratus ${numberToWords(n - 100)}`.trim();
  if (n < 1000) {
    const hundreds = Math.floor(n / 100);
    const rem = n % 100;
    return rem ? `${units[hundreds]} Ratus ${numberToWords(rem)}` : `${units[hundreds]} Ratus`;
  }
  if (n < 2000) return `Seribu ${numberToWords(n - 1000)}`.trim();
  if (n < 1000000) {
    const thousands = Math.floor(n / 1000);
    const rem = n % 1000;
    return rem ? `${numberToWords(thousands)} Ribu ${numberToWords(rem)}` : `${numberToWords(thousands)} Ribu`;
  }
  return String(n);
}

function getDateParts(isoDate: string) {
  const parts = String(isoDate || '').split('-').map((v) => Number(v));
  const dt =
    parts.length === 3 && parts[0] > 1900 && parts[1] >= 1 && parts[1] <= 12 && parts[2] >= 1 && parts[2] <= 31
      ? new Date(parts[0], parts[1] - 1, parts[2])
      : new Date();
  const dayName = ID_DAYS[dt.getDay()] || 'Senin';
  const dayNum = dt.getDate();
  const monthName = ID_MONTHS[dt.getMonth()] || 'Januari';
  const yearNum = dt.getFullYear();
  return {
    dayName,
    dayNum,
    dayWords: numberToWords(dayNum),
    monthName,
    yearNum,
    yearWords: numberToWords(yearNum),
    longDate: `${dayNum} ${monthName} ${yearNum}`,
  };
}

function getLastTableY(doc: jsPDF, fallbackY: number): number {
  const last = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable;
  return typeof last?.finalY === 'number' ? last.finalY : fallbackY;
}

function drawDualSignatures(
  doc: jsPDF,
  startY: number,
  orientation: 'portrait' | 'landscape',
  fontFamily: 'times' | 'helvetica',
  payload: PdfStockOpnamePayload,
  longDate: string
) {
  const pageH = doc.internal.pageSize.getHeight();
  const pageW = doc.internal.pageSize.getWidth();
  let y = startY + 6;
  if (y + 30 > pageH - 10) {
    doc.addPage('a4', orientation);
    y = 20;
  }

  const leftX = pageW * 0.27;
  const rightX = pageW * 0.73;

  doc.setFont(fontFamily, 'normal');
  doc.setFontSize(orientation === 'landscape' ? 9.5 : 10);
  doc.setTextColor(0, 0, 0);

  doc.text('Mengetahui,', leftX, y, { align: 'center' });
  doc.text('Kepala SMP IT ALBASHIROH TUREN', leftX, y + 4.5, { align: 'center' });

  doc.text(`Turen, ${longDate}`, rightX, y, { align: 'center' });
  doc.text('Kepala Perpustakaan,', rightX, y + 4.5, { align: 'center' });

  const nameY = y + 20;
  const hmName = payload.headmasterName || 'Lismaini, S.Pd., M.Pd.';
  const hlName = payload.headLibraryName || 'Ainul Yaqin, S.S.';

  doc.setFont(fontFamily, 'bold');
  doc.text(hmName, leftX, nameY, { align: 'center' });
  const hmW = doc.getTextWidth(hmName);
  doc.setLineWidth(0.3);
  doc.line(leftX - hmW / 2, nameY + 0.8, leftX + hmW / 2, nameY + 0.8);

  doc.text(hlName, rightX, nameY, { align: 'center' });
  const hlW = doc.getTextWidth(hlName);
  doc.line(rightX - hlW / 2, nameY + 0.8, rightX + hlW / 2, nameY + 0.8);

  doc.setFont(fontFamily, 'normal');
  doc.text(`NIY. ${payload.headmasterNiy || '-'}`, leftX, nameY + 4.5, { align: 'center' });
  doc.text(`NIY. ${payload.headLibraryNiy || '-'}`, rightX, nameY + 4.5, { align: 'center' });
}

function renderBeritaAcaraSection(doc: jsPDF, payload: PdfStockOpnamePayload) {
  const pageW = doc.internal.pageSize.getWidth();
  const centerX = pageW / 2;
  const marginX = 20;
  const contentW = pageW - marginX * 2;
  const dateInfo = getDateParts(payload.opnameDate);

  doc.setFont('times', 'bold');
  doc.setTextColor(0, 0, 0);
  doc.setFontSize(12);
  doc.text('YAYASAN BASHIROH ROBBANIYAH', centerX, 16, { align: 'center' });
  doc.setFontSize(15);
  doc.text('SMP IT ALBASHIROH TUREN', centerX, 22, { align: 'center' });

  doc.setFont('times', 'italic');
  doc.setFontSize(9.5);
  doc.text(`Alamat: ${payload.schoolAddress || 'Jl. Tendean Ds. Tanggung Kec. Turen Kab. Malang'}`, centerX, 27, {
    align: 'center',
  });

  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.9);
  doc.line(marginX, 30, pageW - marginX, 30);
  doc.setLineWidth(0.3);
  doc.line(marginX, 31.3, pageW - marginX, 31.3);

  doc.setFont('times', 'bold');
  doc.setFontSize(11.5);
  const titleStr = 'BERITA ACARA PELAKSANAAN STOCK OPNAME';
  doc.text(titleStr, centerX, 38.5, { align: 'center' });
  const tw = doc.getTextWidth(titleStr);
  doc.setLineWidth(0.35);
  doc.line(centerX - tw / 2, 39.4, centerX + tw / 2, 39.4);

  doc.setFontSize(11);
  doc.text('PERPUSTAKAAN SMP IT ALBASHIROH TUREN', centerX, 44, { align: 'center' });
  doc.text(`TAHUN PELAJARAN ${payload.academicYear || '2026/2027'}`, centerX, 49, { align: 'center' });
  doc.setFont('times', 'normal');
  doc.setFontSize(10.5);
  doc.text(`Nomor: ${payload.baNumber || `BA-SO/${payload.opnameCode}`}`, centerX, 54, { align: 'center' });

  let y = 60;
  const openText = `Pada hari ini, ${dateInfo.dayName}, tanggal ${dateInfo.dayWords} bulan ${dateInfo.monthName} tahun ${dateInfo.yearWords}, bertempat di Ruang Perpustakaan SMP IT ALBASHIROH TUREN, kami yang bertanda tangan di bawah ini:`;
  const openLines = doc.splitTextToSize(openText, contentW) as string[];
  doc.text(openLines, marginX, y, { maxWidth: contentW });
  y += openLines.length * 4.4 + 2.5;

  const drawSignatory = (num: string, name: string, niy: string, role: string) => {
    const numX = marginX + 4;
    const lblX = marginX + 11;
    const colX = marginX + 46;
    const valX = marginX + 49;

    doc.setFont('times', 'normal');
    doc.text(num, numX, y);
    doc.setFont('times', 'bold');
    doc.text('Nama', lblX, y);
    doc.setFont('times', 'normal');
    doc.text(':', colX, y);
    doc.text(name, valX, y);
    y += 4.4;

    doc.setFont('times', 'bold');
    doc.text('NIY / NUPTK', lblX, y);
    doc.setFont('times', 'normal');
    doc.text(':', colX, y);
    doc.text(niy || '-', valX, y);
    y += 4.4;

    doc.setFont('times', 'bold');
    doc.text('Jabatan', lblX, y);
    doc.setFont('times', 'normal');
    doc.text(':', colX, y);
    doc.text(role, valX, y);
    y += 5.5;
  };

  drawSignatory('1.', payload.headLibraryName || 'Ainul Yaqin, S.S.', payload.headLibraryNiy || '-', 'Kepala Perpustakaan');
  drawSignatory(
    '2.',
    payload.executorName || 'Tim Perpustakaan',
    payload.executorNiy || '-',
    'Tenaga Perpustakaan / Pelaksana Stock Opname'
  );

  const scopeText =
    payload.scopeType === 'RAK' || payload.scopeType === 'DDC'
      ? `koleksi buku pada ${payload.scopeLabel}`
      : 'seluruh koleksi buku';
  const midText = `Telah melaksanakan kegiatan pencocokan data koleksi (stock opname) secara fisik terhadap ${scopeText} yang tercatat dalam sistem aplikasi perpustakaan SIPUS Perpustakaan SMP IT Al Bashiroh Turen. Adapun rekapitulasi hasil kegiatan stock opname tersebut adalah sebagai berikut:`;
  const midLines = doc.splitTextToSize(midText, contentW) as string[];
  doc.text(midLines, marginX, y, { maxWidth: contentW });
  y += midLines.length * 4.4 + 2.5;

  const bodyRows = payload.recap.rows.map((r) => [String(r.no), r.label, String(r.count), r.percentage]);
  bodyRows.push([
    '',
    'Total Koleksi Terverifikasi (Baris 2 + 3 + 4 + 5 + 6)',
    String(payload.recap.total_verified),
    payload.recap.verified_percentage,
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    head: [['No', 'Keterangan Status Koleksi', 'Jumlah\n(Eksemplar)', 'Persentase\n(%)']],
    body: bodyRows,
    styles: {
      font: 'times',
      fontSize: 9.2,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      cellPadding: 1.7,
    },
    headStyles: {
      fillColor: [226, 232, 240],
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      halign: 'center',
      valign: 'middle',
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 12 },
      1: { halign: 'left' },
      2: { halign: 'center', cellWidth: 28 },
      3: { halign: 'center', cellWidth: 25 },
    },
    didParseCell(data) {
      if (data.section === 'body' && (data.row.index === 0 || data.row.index === bodyRows.length - 1)) {
        data.cell.styles.fontStyle = 'bold';
        if (data.row.index === bodyRows.length - 1) {
          data.cell.styles.fillColor = [241, 245, 249];
        }
      }
    },
  });

  y = getLastTableY(doc, y + 48) + 5.5;
  if (y + 38 > doc.internal.pageSize.getHeight() - 12) {
    doc.addPage('a4', 'portrait');
    y = 20;
  }

  doc.setFont('times', 'bold');
  doc.setFontSize(10);
  doc.text('Catatan & Tindak Lanjut:', marginX, y);
  y += 4.5;

  doc.setFont('times', 'normal');
  doc.setFontSize(9.5);
  const notesList = [
    '1. Rincian daftar judul dan nomor eksemplar untuk buku yang berstatus rusak dan hilang terlampir pada dokumen hasil cetak sistem aplikasi perpustakaan.',
    '2. Buku dengan kondisi rusak ringan akan segera dilakukan perbaikan fisik dan pencetakan ulang label/barcode.',
    '3. Terhadap buku yang berstatus hilang (missing), akan dilakukan penelusuran lanjutan dan penagihan kepada peminjam terakhir sesuai catatan sirkulasi.',
  ];
  if (payload.discrepancyNotes) {
    const recPart = payload.recommendations ? ` — Tindak lanjut: ${payload.recommendations}` : '';
    notesList.push(`4. Catatan pemeriksaan: ${payload.discrepancyNotes}${recPart}`);
  }
  for (const item of notesList) {
    const lines = doc.splitTextToSize(item, contentW - 4) as string[];
    doc.text(lines, marginX + 2, y, { maxWidth: contentW - 4 });
    y += lines.length * 4 + 0.8;
  }

  y += 1.5;
  const closeText =
    'Demikian Berita Acara ini dibuat dengan sebenar-benarnya untuk dapat dipergunakan sebagai bahan laporan pertanggungjawaban pengelolaan aset perpustakaan sekolah.';
  const closeLines = doc.splitTextToSize(closeText, contentW) as string[];
  doc.text(closeLines, marginX, y, { maxWidth: contentW });
  y += closeLines.length * 4.1;

  drawDualSignatures(doc, y, 'portrait', 'times', payload, dateInfo.longDate);
}

function renderRekapSection(doc: jsPDF, payload: PdfStockOpnamePayload) {
  const pageW = doc.internal.pageSize.getWidth();
  const centerX = pageW / 2;
  const marginX = 18;
  const dateInfo = getDateParts(payload.opnameDate);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(0, 0, 0);
  doc.setFontSize(12);
  doc.text('REKAPITULASI HASIL STOCK OPNAME PERPUSTAKAAN SMP IT ALBASHIROH', centerX, 20, { align: 'center' });

  doc.setFontSize(9.5);
  doc.text(
    `${payload.schoolAddress || 'Jl. Tendean Ds. Tanggung Kec. Turen Kab. Malang'} | TAHUN PELAJARAN [ ${
      payload.academicYear || '2026/2027'
    } ]`,
    centerX,
    26,
    { align: 'center' }
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  doc.text(`Kode Sesi: ${payload.opnameCode} · Cakupan: ${payload.scopeLabel}`, centerX, 31.5, { align: 'center' });

  const bodyRows = payload.recap.rows.map((r) => [String(r.no), r.label, String(r.count), r.percentage]);
  bodyRows.push([
    '',
    'Total Koleksi Terverifikasi',
    String(payload.recap.total_verified),
    payload.recap.verified_percentage,
  ]);

  autoTable(doc, {
    startY: 37,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    head: [['No', 'Keterangan Status Koleksi', 'Jumlah (Eksemplar)', 'Persentase (%)']],
    body: bodyRows,
    styles: {
      font: 'helvetica',
      fontSize: 9.5,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      cellPadding: 3,
    },
    headStyles: {
      fillColor: [30, 58, 138], // #1E3A8A
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      halign: 'center',
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 14 },
      1: { halign: 'left' },
      2: { halign: 'center', cellWidth: 36 },
      3: { halign: 'center', cellWidth: 28 },
    },
    didParseCell(data) {
      if (data.section === 'body' && (data.row.index === 0 || data.row.index === bodyRows.length - 1)) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = data.row.index === 0 ? [248, 250, 252] : [241, 245, 249];
      }
    },
  });

  let y = getLastTableY(doc, 105) + 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text('Keterangan Rekapitulasi Otomatis:', marginX, y);
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  const infoLines = [
    '1. Angka Koleksi Rusak Ringan dan Rusak Berat dihitung otomatis dari Lampiran I (Daftar Buku Rusak / sheet Daftar_Buku_Rusak).',
    '2. Angka Koleksi Tidak Ditemukan / Hilang (Missing) dihitung otomatis dari Lampiran II (Daftar Buku Hilang / sheet Daftar_Buku_Hilang).',
    '3. Angka Koleksi Sedang Dipinjam diambil otomatis dari status peminjaman aktif pada modul Sirkulasi SIPUS.',
  ];
  for (const line of infoLines) {
    const wrapped = doc.splitTextToSize(line, pageW - marginX * 2) as string[];
    doc.text(wrapped, marginX, y);
    y += wrapped.length * 4.2 + 0.8;
  }

  drawDualSignatures(doc, y, 'portrait', 'helvetica', payload, dateInfo.longDate);
}

function renderBukuRusakSection(doc: jsPDF, payload: PdfStockOpnamePayload) {
  const pageW = doc.internal.pageSize.getWidth();
  const centerX = pageW / 2;
  const marginX = 12;
  const dateInfo = getDateParts(payload.opnameDate);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(0, 0, 0);
  doc.setFontSize(11.5);
  doc.text('LAMPIRAN I: DAFTAR KOLEKSI BUKU RUSAK (HASIL STOCK OPNAME)', centerX, 15, { align: 'center' });
  doc.setFontSize(9.5);
  doc.text(
    `PERPUSTAKAAN SMP IT ALBASHIROH TUREN - TAHUN PELAJARAN [ ${payload.academicYear || '2026/2027'} ]`,
    centerX,
    20.5,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(`Sesi: ${payload.opnameCode} · Cakupan: ${payload.scopeLabel}`, centerX, 25, { align: 'center' });

  const minorCount = payload.damagedItems.filter(
    (it) =>
      it.finding === 'RUSAK_RINGAN' ||
      it.finding === 'PERLU_KOREKSI' ||
      (it.finding === 'RUSAK' && (it.damage_category || '').toLowerCase().includes('ringan'))
  ).length;
  const heavyCount = payload.damagedItems.length - minorCount;

  const bodyRows: string[][] =
    payload.damagedItems.length === 0
      ? [['', '', '', 'Tidak ada koleksi buku rusak terdata pada sesi stock opname ini.', '', '', '', '', '']]
      : payload.damagedItems.map((it, idx) => [
          String(idx + 1),
          it.barcode && it.barcode !== it.accession_number_snapshot
            ? `${it.accession_number_snapshot} / ${it.barcode}`
            : it.accession_number_snapshot,
          it.ddc_class || '-',
          it.title_snapshot,
          it.author || '-',
          it.publisher_year || '-',
          it.damage_category || (it.finding === 'RUSAK_RINGAN' ? 'Rusak Ringan' : 'Rusak Berat'),
          it.physical_damage_detail || it.notes || '-',
          it.follow_up_plan || '-',
        ]);

  autoTable(doc, {
    startY: 29,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    showFoot: 'lastPage',
    head: [
      [
        'No',
        'No. Barcode / Eksemplar',
        'No. Klasifikasi (DDC)',
        'Judul Buku',
        'Pengarang',
        'Penerbit / Tahun',
        'Kategori Kerusakan',
        'Detail Kerusakan Fisik',
        'Rencana Tindak Lanjut',
      ],
    ],
    body: bodyRows,
    foot: [
      [
        { content: 'TOTAL BUKU RUSAK TERDATA', colSpan: 6, styles: { halign: 'right' } },
        { content: `${payload.damagedItems.length} Eksemplar`, styles: { halign: 'center' } },
        { content: `Ringan: ${minorCount} | Berat: ${heavyCount}`, colSpan: 2, styles: { halign: 'left' } },
      ],
    ],
    styles: {
      font: 'helvetica',
      fontSize: 8,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      cellPadding: 2,
    },
    headStyles: {
      fillColor: [30, 58, 138], // #1E3A8A
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      halign: 'center',
      valign: 'middle',
    },
    footStyles: {
      fillColor: [239, 246, 255], // #EFF6FF
      textColor: [0, 0, 0],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 9 },
      1: { cellWidth: 32 },
      2: { halign: 'center', cellWidth: 22 },
      3: { cellWidth: 46 },
      4: { cellWidth: 30 },
      5: { cellWidth: 30 },
      6: { halign: 'center', cellWidth: 25 },
      7: { cellWidth: 41 },
      8: { cellWidth: 38 },
    },
  });

  const y = getLastTableY(doc, 70);
  drawDualSignatures(doc, y, 'landscape', 'helvetica', payload, dateInfo.longDate);
}

function renderBukuHilangSection(doc: jsPDF, payload: PdfStockOpnamePayload) {
  const pageW = doc.internal.pageSize.getWidth();
  const centerX = pageW / 2;
  const marginX = 12;
  const dateInfo = getDateParts(payload.opnameDate);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(0, 0, 0);
  doc.setFontSize(11.5);
  doc.text('LAMPIRAN II: DAFTAR KOLEKSI BUKU HILANG / MISSING (HASIL STOCK OPNAME)', centerX, 15, {
    align: 'center',
  });
  doc.setFontSize(9.5);
  doc.text(
    `PERPUSTAKAAN SMP IT ALBASHIROH TUREN - TAHUN PELAJARAN [ ${payload.academicYear || '2026/2027'} ]`,
    centerX,
    20.5,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(`Sesi: ${payload.opnameCode} · Cakupan: ${payload.scopeLabel}`, centerX, 25, { align: 'center' });

  const bodyRows: string[][] =
    payload.missingItems.length === 0
      ? [['', '', '', 'Tidak ada koleksi buku hilang (missing) terdata pada sesi stock opname ini.', '', '', '', '', '']]
      : payload.missingItems.map((it, idx) => [
          String(idx + 1),
          it.barcode && it.barcode !== it.accession_number_snapshot
            ? `${it.accession_number_snapshot} / ${it.barcode}`
            : it.accession_number_snapshot,
          it.ddc_class || '-',
          it.title_snapshot,
          it.author || '-',
          it.publisher_year || '-',
          it.last_system_status || 'TERSEDIA',
          it.last_borrower_snapshot || '-',
          it.follow_up_plan || it.notes || '-',
        ]);

  autoTable(doc, {
    startY: 29,
    margin: { left: marginX, right: marginX },
    theme: 'grid',
    showFoot: 'lastPage',
    head: [
      [
        'No',
        'No. Barcode / Eksemplar',
        'No. Klasifikasi (DDC)',
        'Judul Buku',
        'Pengarang',
        'Penerbit / Tahun',
        'Status Terakhir di Sistem',
        'Peminjam Terakhir (Jika Ada)',
        'Keterangan / Tindak Lanjut',
      ],
    ],
    body: bodyRows,
    foot: [
      [
        { content: 'TOTAL BUKU HILANG (MISSING) TERDATA', colSpan: 6, styles: { halign: 'right' } },
        { content: `${payload.missingItems.length} Eksemplar`, colSpan: 3, styles: { halign: 'left' } },
      ],
    ],
    styles: {
      font: 'helvetica',
      fontSize: 8,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.25,
      cellPadding: 2,
    },
    headStyles: {
      fillColor: [153, 27, 27], // #991B1B
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      halign: 'center',
      valign: 'middle',
    },
    footStyles: {
      fillColor: [254, 242, 242], // #FEF2F2
      textColor: [0, 0, 0],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 9 },
      1: { cellWidth: 32 },
      2: { halign: 'center', cellWidth: 22 },
      3: { cellWidth: 46 },
      4: { cellWidth: 28 },
      5: { cellWidth: 28 },
      6: { halign: 'center', cellWidth: 28 },
      7: { cellWidth: 40 },
      8: { cellWidth: 40 },
    },
  });

  const y = getLastTableY(doc, 70);
  drawDualSignatures(doc, y, 'landscape', 'helvetica', payload, dateInfo.longDate);
}

export function buildStockOpnamePdfDoc(mode: StockOpnamePrintMode, payload: PdfStockOpnamePayload): jsPDF {
  const initialOrientation = mode === 'RUSAK' || mode === 'HILANG' ? 'landscape' : 'portrait';
  const doc = new jsPDF({ orientation: initialOrientation, unit: 'mm', format: 'a4' });

  if (mode === 'BA') {
    renderBeritaAcaraSection(doc, payload);
  } else if (mode === 'REKAP') {
    renderRekapSection(doc, payload);
  } else if (mode === 'RUSAK') {
    renderBukuRusakSection(doc, payload);
  } else if (mode === 'HILANG') {
    renderBukuHilangSection(doc, payload);
  } else {
    renderBeritaAcaraSection(doc, payload);
    doc.addPage('a4', 'portrait');
    renderRekapSection(doc, payload);
    doc.addPage('a4', 'landscape');
    renderBukuRusakSection(doc, payload);
    doc.addPage('a4', 'landscape');
    renderBukuHilangSection(doc, payload);
  }

  return doc;
}

export function downloadStockOpnamePdf(mode: StockOpnamePrintMode, payload: PdfStockOpnamePayload) {
  const doc = buildStockOpnamePdfDoc(mode, payload);

  const safeCode = payload.opnameCode.replace(/[^a-zA-Z0-9_-]+/g, '-');
  const fileMap: Record<StockOpnamePrintMode, string> = {
    BA: `Berita-Acara-Stock-Opname-${safeCode}.pdf`,
    REKAP: `Rekapitulasi-Stock-Opname-${safeCode}.pdf`,
    RUSAK: `Lampiran-I-Daftar-Buku-Rusak-${safeCode}.pdf`,
    HILANG: `Lampiran-II-Daftar-Buku-Hilang-${safeCode}.pdf`,
    PACKAGE: `Paket-Lengkap-Stock-Opname-${safeCode}.pdf`,
  };

  doc.save(fileMap[mode]);

  apiRequest('/reports/audit-export', {
    method: 'POST',
    json: { report_name: `Stock Opname (${mode}) - ${payload.opnameCode}`, format: 'PDF' },
  }).catch(() => {});
}
