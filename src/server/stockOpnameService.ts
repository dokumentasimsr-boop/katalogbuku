import type { DatabaseSync } from 'node:sqlite';

export const VALID_OPNAME_FINDINGS = [
  'SESUAI',
  'RUSAK_RINGAN',
  'SEDANG_DIPINJAM',
  'RUSAK_BERAT',
  'TIDAK_DITEMUKAN',
  'RUSAK',
  'PERLU_KOREKSI',
] as const;

export type OpnameFinding = (typeof VALID_OPNAME_FINDINGS)[number];

export const DDC_HUNDRED_LABELS: Record<string, string> = {
  '000': '000 — Karya Umum & Komputer',
  '100': '100 — Filsafat & Psikologi',
  '200': '200 — Agama Islam & Karakter',
  '300': '300 — Ilmu Sosial & PPKn',
  '400': '400 — Bahasa (Indonesia, Arab, Inggris)',
  '500': '500 — Matematika & IPA',
  '600': '600 — Teknologi & Keterampilan',
  '700': '700 — Kesenian, Musik & Olahraga',
  '800': '800 — Sastra & Fiksi',
  '900': '900 — Sejarah & Geografi',
};

export interface OpnameRecapRow {
  no: number;
  label: string;
  count: number;
  percentage: string;
}

export interface OpnameRecapSummary {
  rows: OpnameRecapRow[];
  total_verified: number;
  verified_percentage: string;
}

function formatPct(count: number, total: number): string {
  if (!total || total <= 0) return '0.0%';
  return `${((count / total) * 100).toFixed(1)}%`;
}

export function normalizeDamageCategory(finding: string, explicitCategory?: string): string {
  const f = finding.toUpperCase();
  const exp = String(explicitCategory || '').trim();
  if (f === 'RUSAK_RINGAN' || f === 'PERLU_KOREKSI') return 'Rusak Ringan';
  if (f === 'RUSAK_BERAT') return 'Rusak Berat';
  if (f === 'RUSAK') {
    if (exp.toLowerCase().includes('ringan')) return 'Rusak Ringan';
    return 'Rusak Berat';
  }
  return '';
}

export function isDamagedFinding(finding: string): boolean {
  return ['RUSAK_RINGAN', 'RUSAK_BERAT', 'RUSAK', 'PERLU_KOREKSI'].includes(String(finding || '').toUpperCase());
}

export function isMinorDamagedRow(finding: string, damageCategory?: string): boolean {
  const f = String(finding || '').toUpperCase();
  if (f === 'RUSAK_RINGAN' || f === 'PERLU_KOREKSI') return true;
  if (f === 'RUSAK' && String(damageCategory || '').toLowerCase().includes('ringan')) return true;
  return false;
}

export function isHeavyDamagedRow(finding: string, damageCategory?: string): boolean {
  const f = String(finding || '').toUpperCase();
  if (f === 'RUSAK_BERAT') return true;
  if (f === 'RUSAK' && !String(damageCategory || '').toLowerCase().includes('ringan')) return true;
  return false;
}

export function recomputeOpnameTotals(db: DatabaseSync, opnameId: number) {
  const counts = db
    .prepare(
      `SELECT
         COUNT(*) as total_expected,
         SUM(CASE WHEN finding = 'SESUAI' THEN 1 ELSE 0 END) as total_found,
         SUM(CASE WHEN finding IN ('RUSAK_RINGAN', 'PERLU_KOREKSI') OR (finding = 'RUSAK' AND LOWER(COALESCE(damage_category,'')) LIKE '%ringan%') THEN 1 ELSE 0 END) as total_minor_damage,
         SUM(CASE WHEN finding = 'SEDANG_DIPINJAM' THEN 1 ELSE 0 END) as total_borrowed,
         SUM(CASE WHEN finding = 'RUSAK_BERAT' OR (finding = 'RUSAK' AND LOWER(COALESCE(damage_category,'')) NOT LIKE '%ringan%') THEN 1 ELSE 0 END) as total_heavy_damage,
         SUM(CASE WHEN finding = 'TIDAK_DITEMUKAN' THEN 1 ELSE 0 END) as total_missing
       FROM stock_opname_items
       WHERE opname_id = ?`
    )
    .get(opnameId) as {
    total_expected: number;
    total_found: number | null;
    total_minor_damage: number | null;
    total_borrowed: number | null;
    total_heavy_damage: number | null;
    total_missing: number | null;
  };

  const totalExpected = Number(counts.total_expected || 0);
  const totalFound = Number(counts.total_found || 0);
  const totalMinor = Number(counts.total_minor_damage || 0);
  const totalBorrowed = Number(counts.total_borrowed || 0);
  const totalHeavy = Number(counts.total_heavy_damage || 0);
  const totalMissing = Number(counts.total_missing || 0);
  const totalDamaged = totalMinor + totalHeavy;

  db.prepare(
    `UPDATE stock_opnames
     SET total_expected = ?, total_found = ?, total_minor_damage = ?, total_borrowed = ?,
         total_heavy_damage = ?, total_missing = ?, total_damaged = ?
     WHERE id = ?`
  ).run(totalExpected, totalFound, totalMinor, totalBorrowed, totalHeavy, totalMissing, totalDamaged, opnameId);

  return {
    total_expected: totalExpected,
    total_found: totalFound,
    total_minor_damage: totalMinor,
    total_borrowed: totalBorrowed,
    total_heavy_damage: totalHeavy,
    total_missing: totalMissing,
    total_damaged: totalDamaged,
  };
}

export function buildOpnameRecap(header: Record<string, any>): OpnameRecapSummary {
  const totalExpected = Number(header.total_expected || 0);
  const good = Number(header.total_found || 0);
  const minor = Number(header.total_minor_damage || 0);
  const borrowed = Number(header.total_borrowed || 0);
  const heavy = Number(header.total_heavy_damage || 0);
  const missing = Number(header.total_missing || 0);
  // Fallback for legacy rows migrated where total_damaged was set but split columns were 0
  const legacyDamaged = Number(header.total_damaged || 0);
  const effectiveMinor = minor === 0 && heavy === 0 && legacyDamaged > 0 ? 0 : minor;
  const effectiveHeavy = minor === 0 && heavy === 0 && legacyDamaged > 0 ? legacyDamaged : heavy;

  const totalVerified = good + effectiveMinor + borrowed + effectiveHeavy + missing;
  const baseTotal = totalExpected > 0 ? totalExpected : totalVerified;

  return {
    rows: [
      {
        no: 1,
        label: 'Total Koleksi Awal (Tercatat di Aplikasi)',
        count: totalExpected,
        percentage: baseTotal > 0 ? '100.0%' : '0.0%',
      },
      {
        no: 2,
        label: 'Koleksi Tersedia di Rak (Kondisi Baik)',
        count: good,
        percentage: formatPct(good, baseTotal),
      },
      {
        no: 3,
        label: 'Koleksi Tersedia di Rak (Kondisi Rusak Ringan/Perlu Perbaikan)',
        count: effectiveMinor,
        percentage: formatPct(effectiveMinor, baseTotal),
      },
      {
        no: 4,
        label: 'Koleksi Sedang Dipinjam (Belum Kembali)',
        count: borrowed,
        percentage: formatPct(borrowed, baseTotal),
      },
      {
        no: 5,
        label: 'Koleksi Rusak Berat / Usang (Usul Penyiangan)',
        count: effectiveHeavy,
        percentage: formatPct(effectiveHeavy, baseTotal),
      },
      {
        no: 6,
        label: 'Koleksi Tidak Ditemukan / Hilang (Missing)',
        count: missing,
        percentage: formatPct(missing, baseTotal),
      },
    ],
    total_verified: totalVerified,
    verified_percentage: formatPct(totalVerified, baseTotal),
  };
}

export function getSchoolPrintDefaults(db: DatabaseSync) {
  const rows = db
    .prepare(
      "SELECT key, value FROM library_settings WHERE key IN ('nama_sekolah','nama_perpustakaan','alamat','kepala_sekolah','kepala_perpustakaan')"
    )
    .all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const ay = db.prepare('SELECT name FROM academic_years WHERE is_active = 1 LIMIT 1').get() as { name: string } | undefined;

  const rawHeadmaster = (map.get('kepala_sekolah') || '').trim();
  const rawHeadLib = (map.get('kepala_perpustakaan') || '').trim();
  const rawAddress = (map.get('alamat') || '').trim();

  return {
    schoolName: map.get('nama_sekolah') || 'SMP IT Al Bashiroh Turen',
    libraryName: map.get('nama_perpustakaan') || 'Perpustakaan SMP IT Al Bashiroh Turen',
    schoolAddress:
      !rawAddress || rawAddress.includes('(Lengkapi melalui Pengaturan)')
        ? 'Jl. Tendean Ds. Tanggung Kec. Turen Kab. Malang'
        : rawAddress,
    headmasterName:
      !rawHeadmaster || rawHeadmaster.startsWith('(') ? 'Lismaini, S.Pd., M.Pd.' : rawHeadmaster,
    headLibraryName:
      !rawHeadLib || rawHeadLib.startsWith('(') ? 'Ainul Yaqin, S.S.' : rawHeadLib,
    academicYear: ay?.name || '2026/2027',
  };
}

export function lookupLastBorrowerSnapshot(db: DatabaseSync, copyId: number): string {
  const latest = db
    .prepare(
      `SELECT member_name_snapshot, member_number_snapshot, loan_date, status
       FROM loans WHERE copy_id = ? ORDER BY id DESC LIMIT 1`
    )
    .get(copyId) as
    | { member_name_snapshot: string; member_number_snapshot: string; loan_date: string; status: string }
    | undefined;
  if (!latest) return '-';
  return `${latest.member_name_snapshot} (${latest.member_number_snapshot}) · ${latest.loan_date} [${latest.status}]`;
}
