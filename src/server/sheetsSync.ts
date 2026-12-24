import crypto from 'node:crypto';
import zlib from 'node:zlib';
import type { DatabaseSync } from 'node:sqlite';
import { reconcileOrphanedBorrowedCopies, withImmediateTransaction } from './db.ts';
import { writeAuditLog } from './audit.ts';
import { cleanStr } from './security.ts';
import {
  buildOpnameRecap,
  getSchoolPrintDefaults,
  isDamagedFinding,
  lookupLastBorrowerSnapshot,
  normalizeDamageCategory,
  recomputeOpnameTotals,
} from './stockOpnameService.ts';

export const SIPUS_SHEET_TABS = [
  'Judul_Koleksi',
  'Eksemplar',
  'Anggota',
  'Sirkulasi',
  'Kunjungan',
  'Inventaris_Sarana',
  'Literasi_Program',
  'Jurnal_Membaca',
  'Survei_Kepuasan',
  'Administrasi_SOP',
  'Stock_Opname',
  'Rekap_Stock_Opname',
  'Daftar_Buku_Rusak',
  'Daftar_Buku_Hilang',
  'Keuangan_Perpustakaan',
  'Rekap_Keuangan',
  'Pengaturan_Profil',
  'Master_Kelas_Rak_Kategori',
] as const;

export type SipusTabName = (typeof SIPUS_SHEET_TABS)[number];

const TAB_HEADERS: Record<SipusTabName, string[]> = {
  Judul_Koleksi: [
    'id',
    'isbn',
    'title',
    'author',
    'editor',
    'publisher',
    'publish_place',
    'publish_year',
    'edition',
    'language',
    'subject',
    'ddc_class',
    'category_code',
    'is_reference_only',
    'description',
  ],
  Eksemplar: [
    'id',
    'title_id',
    'accession_number',
    'barcode',
    'rack_code',
    'source_name',
    'received_date',
    'price',
    'condition',
    'status',
    'notes',
  ],
  Anggota: [
    'id',
    'member_number',
    'full_name',
    'student_emp_id',
    'member_type_code',
    'class_name',
    'entry_year',
    'status',
    'registered_at',
    'notes',
    'gender',
  ],
  Sirkulasi: [
    'id',
    'loan_code',
    'accession_number',
    'member_number',
    'member_name',
    'title',
    'loan_date',
    'due_date',
    'return_date',
    'extended_count',
    'status',
    'overdue_days',
    'fine_amount',
    'processed_by_name',
    'returned_by_name',
    'notes',
  ],
  Kunjungan: [
    'id',
    'visit_date',
    'visit_time',
    'visit_type',
    'member_number',
    'visitor_name',
    'class_name',
    'group_count',
    'purpose',
    'recorded_by',
    'gender',
  ],
  Inventaris_Sarana: [
    'id',
    'asset_code',
    'name',
    'category',
    'location',
    'acquired_date',
    'condition',
    'funding_source',
    'notes',
  ],
  Literasi_Program: [
    'id',
    'title',
    'schedule_date',
    'facilitator',
    'target_participants',
    'participants_count',
    'status',
    'documentation_notes',
    'evaluation_summary',
  ],
  Jurnal_Membaca: [
    'id',
    'student_name',
    'class_name',
    'journal_date',
    'book_title',
    'book_author',
    'summary',
    'key_lesson',
    'recommendation',
  ],
  Survei_Kepuasan: [
    'id',
    'survey_date',
    'respondent_role',
    'ease_finding_books',
    'staff_friendliness',
    'room_comfort',
    'collection_availability',
    'suggestion',
  ],
  Administrasi_SOP: [
    'id',
    'doc_type',
    'doc_number',
    'doc_date',
    'title',
    'party_unit',
    'summary',
    'status',
    'created_by',
    'approved_by',
  ],
  Stock_Opname: [
    'id',
    'opname_code',
    'opname_date',
    'scope_type',
    'scope_label',
    'ba_number',
    'academic_year',
    'team_members',
    'total_expected',
    'total_found',
    'total_minor_damage',
    'total_borrowed',
    'total_heavy_damage',
    'total_missing',
    'status',
    'approved_by',
  ],
  Rekap_Stock_Opname: [
    'opname_code',
    'no',
    'keterangan_status_koleksi',
    'jumlah_eksemplar',
    'persentase',
    'cakupan_opname',
    'tahun_pelajaran',
  ],
  Daftar_Buku_Rusak: [
    'id',
    'opname_code',
    'no',
    'barcode_eksemplar',
    'no_klasifikasi_ddc',
    'judul_buku',
    'pengarang',
    'penerbit_tahun',
    'kategori_kerusakan',
    'detail_kerusakan_fisik',
    'rencana_tindak_lanjut',
  ],
  Daftar_Buku_Hilang: [
    'id',
    'opname_code',
    'no',
    'barcode_eksemplar',
    'no_klasifikasi_ddc',
    'judul_buku',
    'pengarang',
    'penerbit_tahun',
    'status_terakhir_sistem',
    'peminjam_terakhir',
    'keterangan_tindak_lanjut',
  ],
  Keuangan_Perpustakaan: [
    'id',
    'entry_date',
    'entry_type',
    'category',
    'description',
    'amount',
    'reference_note',
    'recorded_by',
  ],
  Rekap_Keuangan: [
    'kode',
    'tanggal',
    'sumber',
    'jenis_transaksi',
    'kategori',
    'uraian',
    'pemasukan',
    'pengeluaran',
    'saldo_berjalan',
    'referensi',
    'petugas',
  ],
  Pengaturan_Profil: ['key', 'value'],
  Master_Kelas_Rak_Kategori: ['type', 'code', 'name', 'extra'],
};

const EDITABLE_SETTING_KEYS = new Set([
  'nama_perpustakaan',
  'nama_sekolah',
  'alamat',
  'kepala_sekolah',
  'kepala_perpustakaan',
  'jumlah_sasaran',
  'luas_ruang',
  'jam_layanan',
  'visi',
  'misi',
  'tujuan',
  'format_nomor_induk',
  'format_nomor_anggota',
  'format_nomor_transaksi',
  'periode_laporan_default',
  'backup_interval_hours',
  'reservasi_aktif',
  'denda_aktif',
  'denda_per_hari',
  'finance_opening_balance',
  'tata_tertib',
  'stock_opname_deleted_codes',
]);

const MAX_DELETED_OPNAME_TOMBSTONES = 150;

export function parseDeletedOpnameCodes(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const code = String(item ?? '').trim().toUpperCase();
      if (code && !seen.has(code)) {
        seen.add(code);
        out.push(code);
      }
    }
    return out.slice(-MAX_DELETED_OPNAME_TOMBSTONES);
  } catch {
    return [];
  }
}

export function getDeletedOpnameCodes(db: DatabaseSync): Set<string> {
  return new Set(parseDeletedOpnameCodes(getSettingValue(db, 'stock_opname_deleted_codes')));
}

export function mergeDeletedOpnameCodesRaw(
  localRaw: string | null | undefined,
  incomingRaw: string | null | undefined
): string {
  const merged = new Set<string>([
    ...parseDeletedOpnameCodes(localRaw),
    ...parseDeletedOpnameCodes(incomingRaw),
  ]);
  return JSON.stringify([...merged].slice(-MAX_DELETED_OPNAME_TOMBSTONES));
}

export function recordDeletedOpnameCode(
  db: DatabaseSync,
  opnameCode: string,
  actorUsername = 'system'
): string[] {
  const code = String(opnameCode || '').trim().toUpperCase();
  const current = parseDeletedOpnameCodes(getSettingValue(db, 'stock_opname_deleted_codes'));
  if (code && !current.includes(code)) {
    current.push(code);
  }
  const nextList = current.slice(-MAX_DELETED_OPNAME_TOMBSTONES);
  setSettingValue(db, 'stock_opname_deleted_codes', JSON.stringify(nextList), actorUsername);
  return nextList;
}

export function clearDeletedOpnameCode(
  db: DatabaseSync,
  opnameCode: string,
  actorUsername = 'system'
): void {
  const code = String(opnameCode || '').trim().toUpperCase();
  if (!code) return;
  const raw = getSettingValue(db, 'stock_opname_deleted_codes');
  if (!raw) return;
  const current = parseDeletedOpnameCodes(raw);
  if (!current.includes(code)) return;
  const nextList = current.filter((c) => c !== code);
  setSettingValue(db, 'stock_opname_deleted_codes', JSON.stringify(nextList), actorUsername);
}

export type SyncMode = 'apps_script' | 'service_account' | 'oauth' | 'none';

export type SyncTarget =
  | { mode: 'apps_script'; url: string; token: string; spreadsheetId: string; lockKey: string }
  | { mode: 'service_account' | 'oauth'; accessToken: string; spreadsheetId: string; lockKey: string };

export function parseSpreadsheetId(input: string): string {
  const trimmed = input.trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9-_]{15,120}$/.test(trimmed)) return trimmed;
  throw new Error('ID atau URL Google Spreadsheet tidak valid.');
}

export function parseAppsScriptUrl(input: string): string {
  const trimmed = input.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('URL Web App Google Apps Script tidak valid.');
  }
  if (parsed.hostname.includes('docs.google.com') && parsed.pathname.includes('/spreadsheets/')) {
    throw new Error('URL tersebut adalah tautan Google Spreadsheet, bukan URL Web App Apps Script (.../exec).');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'script.google.com') {
    throw new Error('URL harus berasal dari https://script.google.com/macros/...');
  }
  if (parsed.pathname.endsWith('/dev')) {
    throw new Error('Gunakan URL Deployment Web App yang berakhiran /exec, bukan URL uji coba /dev.');
  }
  if (!parsed.pathname.includes('/macros/') || !parsed.pathname.endsWith('/exec')) {
    throw new Error('Gunakan URL Deployment Web App yang berakhiran /exec.');
  }
  return `${parsed.origin}${parsed.pathname}`;
}

async function sheetsFetch(url: string, accessToken: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(25_000),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { error: { message: text } };
  }
  if (!res.ok) {
    const msg = json?.error?.message || `Google Sheets API error (HTTP ${res.status})`;
    const err = new Error(msg) as Error & { statusCode?: number };
    err.statusCode = res.status;
    throw err;
  }
  return json;
}

function isRetryableAppsScriptFailure(status: number, message: string): boolean {
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const lower = message.toLowerCase();
  return (
    lower.includes('service spreadsheets failed') ||
    lower.includes('service spreadsheets timed out') ||
    lower.includes('server error occurred') ||
    lower.includes("we're sorry") ||
    lower.includes('try again') ||
    lower.includes('service error') ||
    lower.includes('internal error') ||
    lower.includes('unavailable') ||
    lower.includes('could not obtain lock') ||
    lower.includes('service invoked too many times') ||
    lower.includes('too many scripts') ||
    lower.includes('exceeded maximum execution time') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('eai_again') ||
    lower.includes('socket hang up') ||
    lower.includes('fetch failed') ||
    lower.includes('aborted')
  );
}

function getAppsScriptRetryDelayMs(attempt: number, status: number, message: string): number {
  const lower = message.toLowerCase();
  const isSheetBackendContention =
    status === 429 ||
    lower.includes('service spreadsheets') ||
    lower.includes('could not obtain lock') ||
    lower.includes('service invoked too many times') ||
    lower.includes('too many scripts') ||
    lower.includes('server error');
  return isSheetBackendContention ? 1100 * attempt : 400 * attempt;
}

function classifyAppsScriptHtmlError(status: number, htmlText: string): string {
  const lower = htmlText.toLowerCase();
  if (
    lower.includes('servicelogin') ||
    lower.includes('accounts.google.com') ||
    lower.includes('sign in') ||
    lower.includes('authorization is required') ||
    lower.includes('ijin diperlukan') ||
    lower.includes('izin diperlukan')
  ) {
    return 'URL Apps Script meminta login Google. Saat Deploy Web App di Google Sheets, pilih "Execute as: Me" dan "Who has access: Anyone (Siapa saja)".';
  }
  if (status === 404 || lower.includes('page not found') || lower.includes('unable to open the file')) {
    return 'URL Web App Apps Script tidak ditemukan (HTTP 404). Pastikan URL .../exec sudah benar dan deployment masih aktif.';
  }
  if (lower.includes('script function not found')) {
    return 'Fungsi doPost/doGet belum ditemukan pada Apps Script. Pastikan seluruh kode SIPUS Code.gs sudah ditempel dan disimpan.';
  }
  return `Apps Script mengembalikan halaman error HTML (HTTP ${status}). Periksa kembali deployment Web App di Google Sheets.`;
}

async function appsScriptFetch(
  url: string,
  bodyPayload: Record<string, unknown>,
  options?: { timeoutMs?: number; maxAttempts?: number }
) {
  const defaultTimeout = bodyPayload.action === 'push' ? 60_000 : 45_000;
  const timeoutMs = options?.timeoutMs ?? defaultTimeout;
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 4);
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'Content-Type': 'text/plain;charset=utf-8',
        },
        body: JSON.stringify(bodyPayload),
      });
      const text = await res.text();
      if (text.trimStart().startsWith('<')) {
        const htmlMsg = classifyAppsScriptHtmlError(res.status, text);
        const retryableHtml = res.status >= 500 || res.status === 429;
        if (retryableHtml && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, getAppsScriptRetryDelayMs(attempt, res.status, htmlMsg)));
          continue;
        }
        throw new Error(htmlMsg);
      }

      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        const parseErr = new Error(`Respons Apps Script tidak valid (HTTP ${res.status}).`);
        if (isRetryableAppsScriptFailure(res.status, parseErr.message) && attempt < maxAttempts) {
          lastError = parseErr;
          await new Promise((r) => setTimeout(r, getAppsScriptRetryDelayMs(attempt, res.status, parseErr.message)));
          continue;
        }
        throw parseErr;
      }

      if (!res.ok || !json || json.ok === false) {
        const errMsg = json?.error || `Apps Script error (HTTP ${res.status})`;
        if (isRetryableAppsScriptFailure(res.status, errMsg) && attempt < maxAttempts) {
          lastError = new Error(errMsg);
          await new Promise((r) => setTimeout(r, getAppsScriptRetryDelayMs(attempt, res.status, errMsg)));
          continue;
        }
        throw new Error(errMsg);
      }
      return json;
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      lastError = e;
      if (attempt < maxAttempts && isRetryableAppsScriptFailure(0, e.message)) {
        await new Promise((r) => setTimeout(r, getAppsScriptRetryDelayMs(attempt, 0, e.message)));
        continue;
      }
      throw e;
    }
  }

  throw lastError || new Error('Gagal menghubungi Web App Google Apps Script.');
}

let cachedServiceToken: { token: string; expiresAt: number } | null = null;

async function getServiceAccountAccessToken(): Promise<string | null> {
  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!rawJson) return null;
  if (cachedServiceToken && Date.now() < cachedServiceToken.expiresAt - 60_000) {
    return cachedServiceToken.token;
  }
  let creds: { client_email?: string; private_key?: string; token_uri?: string };
  try {
    creds = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!creds.client_email || !creds.private_key) return null;

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/spreadsheets',
      aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
      exp: now + 3600,
      iat: now,
    })
  ).toString('base64url');

  const unsigned = `${header}.${claim}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), creds.private_key).toString('base64url');
  const jwt = `${unsigned}.${signature}`;

  const tokenRes = await fetch(creds.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }).toString(),
  });
  if (!tokenRes.ok) return null;
  const tokenJson = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!tokenJson.access_token) return null;
  cachedServiceToken = {
    token: tokenJson.access_token,
    expiresAt: Date.now() + (tokenJson.expires_in || 3600) * 1000,
  };
  return tokenJson.access_token;
}

export async function createSipusSpreadsheet(
  accessToken: string,
  title: string
): Promise<{ spreadsheetId: string; spreadsheetUrl: string; title: string }> {
  const body = {
    properties: {
      title: cleanStr(title, 120) || 'Database SIPUS — Perpustakaan SMP IT Al Bashiroh Turen',
      locale: 'id_ID',
    },
    sheets: SIPUS_SHEET_TABS.map((tabName) => ({
      properties: {
        title: tabName,
        gridProperties: { frozenRowCount: 1 },
      },
    })),
  };

  const created = await sheetsFetch('https://sheets.googleapis.com/v4/spreadsheets', accessToken, {
    method: 'POST',
    body: JSON.stringify(body),
  });

  const spreadsheetId = created.spreadsheetId as string;
  const spreadsheetUrl = created.spreadsheetUrl as string;

  // Format header rows on all created sheets
  const formatRequests = (created.sheets || []).map((sh: any) => ({
    repeatCell: {
      range: {
        sheetId: sh.properties.sheetId,
        startRowIndex: 0,
        endRowIndex: 1,
      },
      cell: {
        userEnteredFormat: {
          backgroundColor: { red: 0.059, green: 0.239, blue: 0.18 },
          textFormat: { foregroundColor: { red: 1, green: 1, blue: 1 }, bold: true },
        },
      },
      fields: 'userEnteredFormat(backgroundColor,textFormat)',
    },
  }));

  if (formatRequests.length > 0) {
    await sheetsFetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({ requests: formatRequests }),
    }).catch(() => {});
  }

  return {
    spreadsheetId,
    spreadsheetUrl,
    title: created.properties?.title || title,
  };
}

export async function ensureSipusTabs(
  accessToken: string,
  spreadsheetId: string
): Promise<{ title: string; existingTabs: string[] }> {
  const meta = await sheetsFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=properties.title,sheets.properties(sheetId,title)`,
    accessToken
  );

  const existingTabs: string[] = (meta.sheets || []).map((s: any) => String(s.properties?.title || ''));
  const missing = SIPUS_SHEET_TABS.filter((tab) => !existingTabs.includes(tab));

  if (missing.length > 0) {
    const requests = missing.map((tab) => ({
      addSheet: {
        properties: {
          title: tab,
          gridProperties: { frozenRowCount: 1 },
        },
      },
    }));
    await sheetsFetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({ requests }),
    });
  }

  return {
    title: meta.properties?.title || 'Spreadsheet SIPUS',
    existingTabs: [...existingTabs, ...missing],
  };
}

function buildExportPayloads(db: DatabaseSync): Record<SipusTabName, Array<Array<string | number>>> {
  const titles = db
    .prepare(
      `SELECT t.*, c.code as category_code
       FROM book_titles t LEFT JOIN categories c ON c.id = t.category_id
       WHERE t.archived_at IS NULL ORDER BY t.id ASC`
    )
    .all() as Array<Record<string, any>>;

  const copies = db
    .prepare(
      `SELECT bc.*, r.code as rack_code, s.name as source_name
       FROM book_copies bc
       LEFT JOIN racks r ON r.id = bc.rack_id
       LEFT JOIN acquisition_sources s ON s.id = bc.source_id
       WHERE bc.archived_at IS NULL ORDER BY bc.id ASC`
    )
    .all() as Array<Record<string, any>>;

  const members = db
    .prepare(
      `SELECT m.*, mt.code as member_type_code, c.name as class_name
       FROM members m
       JOIN member_types mt ON mt.id = m.member_type_id
       LEFT JOIN classes c ON c.id = m.class_id
       WHERE m.archived_at IS NULL ORDER BY m.id ASC`
    )
    .all() as Array<Record<string, any>>;

  const loans = db.prepare('SELECT * FROM loans ORDER BY id ASC').all() as Array<Record<string, any>>;
  const visits = db.prepare('SELECT * FROM visits ORDER BY id ASC').all() as Array<Record<string, any>>;
  const assets = db
    .prepare('SELECT * FROM inventory_assets WHERE archived_at IS NULL ORDER BY id ASC')
    .all() as Array<Record<string, any>>;
  const programs = db.prepare('SELECT * FROM literacy_programs ORDER BY id ASC').all() as Array<Record<string, any>>;
  const journals = db.prepare('SELECT * FROM reading_journals ORDER BY id ASC').all() as Array<Record<string, any>>;
  const surveys = db.prepare('SELECT * FROM satisfaction_surveys ORDER BY id ASC').all() as Array<Record<string, any>>;
  const docs = db.prepare('SELECT * FROM admin_documents ORDER BY id ASC').all() as Array<Record<string, any>>;
  const financeEntries = db.prepare('SELECT * FROM library_finance_entries ORDER BY id ASC').all() as Array<Record<string, any>>;

  const settingsRows = db
    .prepare('SELECT key, value FROM library_settings ORDER BY key ASC')
    .all() as Array<{ key: string; value: string }>;
  const editableSettings = settingsRows.filter((r) => EDITABLE_SETTING_KEYS.has(r.key));

  const openingRow = settingsRows.find((r) => r.key === 'finance_opening_balance');
  const baseOpeningBalance = parseSheetMoneyInt(openingRow?.value, 0);
  const fineLoans = loans.filter((l) => Number(l.fine_amount || 0) > 0);

  type RekapTx = {
    kode: string;
    tanggal: string;
    sumber: string;
    jenis: 'PEMASUKAN' | 'PENGELUARAN';
    kategori: string;
    uraian: string;
    pemasukan: number;
    pengeluaran: number;
    referensi: string;
    petugas: string;
    sortId: number;
  };
  const rekapTxList: RekapTx[] = [
    ...fineLoans.map((l) => ({
      kode: `DENDA-${l.id}`,
      tanggal: String(l.return_date || l.loan_date || ''),
      sumber: 'DENDA_SIRKULASI',
      jenis: 'PEMASUKAN' as const,
      kategori: 'Denda Keterlambatan',
      uraian: `${l.member_name_snapshot || ''} · ${l.title_snapshot || ''} (Telat ${l.overdue_days || 0} hari)`,
      pemasukan: Math.max(0, Math.trunc(Number(l.fine_amount || 0))),
      pengeluaran: 0,
      referensi: String(l.loan_code || ''),
      petugas: String(l.returned_by_name || l.processed_by_name || 'Sistem Sirkulasi'),
      sortId: Number(l.id),
    })),
    ...financeEntries.map((f) => {
      const isIncome = String(f.entry_type || 'PEMASUKAN').toUpperCase() !== 'PENGELUARAN';
      const amt = Math.max(0, Math.trunc(Number(f.amount || 0)));
      return {
        kode: `MANUAL-${f.id}`,
        tanggal: String(f.entry_date || ''),
        sumber: 'INPUT_MANUAL',
        jenis: (isIncome ? 'PEMASUKAN' : 'PENGELUARAN') as 'PEMASUKAN' | 'PENGELUARAN',
        kategori: String(f.category || ''),
        uraian: String(f.description || ''),
        pemasukan: isIncome ? amt : 0,
        pengeluaran: isIncome ? 0 : amt,
        referensi: String(f.reference_note || '-'),
        petugas: String(f.recorded_by || 'Petugas'),
        sortId: Number(f.id),
      };
    }),
  ].sort((a, b) => a.tanggal.localeCompare(b.tanggal) || a.kode.localeCompare(b.kode));

  let runningBalance = baseOpeningBalance;
  let totalFinesAll = 0;
  let totalManualIncomeAll = 0;
  let totalManualExpenseAll = 0;
  const rekapRows: Array<Array<string | number>> = [];
  if (baseOpeningBalance > 0 || rekapTxList.length > 0) {
    rekapRows.push([
      'SALDO_AWAL',
      '-',
      'PENGATURAN',
      'SALDO_AWAL',
      'Saldo Periode Sebelumnya',
      'Saldo Awal Dasar Kas Perpustakaan',
      baseOpeningBalance,
      0,
      baseOpeningBalance,
      'finance_opening_balance',
      '-',
    ]);
    for (const tx of rekapTxList) {
      if (tx.sumber === 'DENDA_SIRKULASI') {
        totalFinesAll += tx.pemasukan;
      } else {
        totalManualIncomeAll += tx.pemasukan;
        totalManualExpenseAll += tx.pengeluaran;
      }
      runningBalance += tx.pemasukan - tx.pengeluaran;
      rekapRows.push([
        tx.kode,
        tx.tanggal,
        tx.sumber,
        tx.jenis,
        tx.kategori,
        tx.uraian,
        tx.pemasukan,
        tx.pengeluaran,
        runningBalance,
        tx.referensi,
        tx.petugas,
      ]);
    }
    rekapRows.push([
      'TOTAL_KAS',
      '',
      'RINGKASAN',
      'SALDO_AKHIR',
      'Total Akumulasi Kas Perpustakaan',
      `Saldo Awal: Rp ${baseOpeningBalance.toLocaleString('id-ID')} | Denda: Rp ${totalFinesAll.toLocaleString('id-ID')} | Pemasukan Manual: Rp ${totalManualIncomeAll.toLocaleString('id-ID')} | Pengeluaran Manual: Rp ${totalManualExpenseAll.toLocaleString('id-ID')}`,
      baseOpeningBalance + totalFinesAll + totalManualIncomeAll,
      totalManualExpenseAll,
      runningBalance,
      'Otomatis 2 Arah',
      'SIPUS',
    ]);
  }

  const academicYears = db
    .prepare('SELECT id, name, start_date, end_date, is_active FROM academic_years ORDER BY is_active DESC, start_date DESC, id ASC')
    .all() as Array<{ id: number; name: string; start_date: string; end_date: string; is_active: number }>;
  const activeAcademicYearName =
    academicYears.find((ay) => Number(ay.is_active) === 1)?.name || academicYears[0]?.name || '2026/2027';
  const classes = db.prepare('SELECT name, level FROM classes WHERE is_active = 1 ORDER BY name ASC').all() as Array<Record<string, any>>;
  const categories = db.prepare('SELECT code, name, ddc_prefix FROM categories WHERE is_active = 1 ORDER BY code ASC').all() as Array<Record<string, any>>;
  const racks = db.prepare('SELECT code, name, location_detail FROM racks WHERE is_active = 1 ORDER BY code ASC').all() as Array<Record<string, any>>;
  const memberTypes = db
    .prepare('SELECT code, name, max_loans, loan_days, max_extensions, extension_days, can_borrow_reference FROM member_types WHERE is_active = 1 ORDER BY id ASC')
    .all() as Array<Record<string, any>>;

  const stockOpnames = db
    .prepare(
      "SELECT * FROM stock_opnames ORDER BY replace(replace(COALESCE(NULLIF(updated_at, ''), created_at), 'T', ' '), 'Z', '') DESC, id DESC"
    )
    .all() as Array<Record<string, any>>;
  const latestOpname = stockOpnames[0];
  let rekapOpnameRows: Array<Array<string | number>> = [];
  let damagedSheetRows: Array<Array<string | number>> = [];
  let missingSheetRows: Array<Array<string | number>> = [];

  if (latestOpname) {
    const recap = buildOpnameRecap(latestOpname);
    const scopeText = latestOpname.scope_label || 'Seluruh Koleksi';
    const yearText = latestOpname.academic_year || activeAcademicYearName;
    rekapOpnameRows = [
      ...recap.rows.map((r) => [
        latestOpname.opname_code || '',
        r.no,
        r.label,
        r.count,
        r.percentage,
        scopeText,
        yearText,
      ]),
      [
        latestOpname.opname_code || '',
        'TOTAL',
        'Total Koleksi Terverifikasi (Baris 2 + 3 + 4 + 5 + 6)',
        recap.total_verified,
        recap.verified_percentage,
        scopeText,
        yearText,
      ],
    ];

    const opItems = db
      .prepare(
        `SELECT soi.*,
                COALESCE(NULLIF(soi.barcode_snapshot, ''), bc.barcode, soi.accession_number_snapshot) as barcode,
                COALESCE(NULLIF(soi.ddc_class_snapshot, ''), t.ddc_class, '') as ddc_class,
                COALESCE(NULLIF(soi.author_snapshot, ''), t.author, '') as author,
                COALESCE(NULLIF(soi.publisher_year_snapshot, ''),
                  CASE
                    WHEN COALESCE(t.publisher,'') != '' AND COALESCE(t.publish_year,'') != '' THEN t.publisher || ' / ' || t.publish_year
                    WHEN COALESCE(t.publisher,'') != '' THEN t.publisher
                    WHEN COALESCE(t.publish_year,'') != '' THEN t.publish_year
                    ELSE '-'
                  END
                ) as publisher_year
         FROM stock_opname_items soi
         LEFT JOIN book_copies bc ON bc.id = soi.copy_id
         LEFT JOIN book_titles t ON t.id = bc.title_id
         WHERE soi.opname_id = ?
         ORDER BY soi.accession_number_snapshot ASC`
      )
      .all(latestOpname.id) as Array<Record<string, any>>;

    const damagedList = opItems.filter((it) => isDamagedFinding(it.finding));
    damagedSheetRows = damagedList.map((it, idx) => [
      it.id,
      latestOpname.opname_code || '',
      idx + 1,
      it.barcode || it.accession_number_snapshot || '',
      it.ddc_class || '',
      it.title_snapshot || '',
      it.author || '-',
      it.publisher_year || '-',
      it.damage_category || (it.finding === 'RUSAK_RINGAN' ? 'Rusak Ringan' : 'Rusak Berat'),
      it.physical_damage_detail || it.notes || '',
      it.follow_up_plan || '',
    ]);

    const missingList = opItems.filter((it) => String(it.finding || '').toUpperCase() === 'TIDAK_DITEMUKAN');
    missingSheetRows = missingList.map((it, idx) => [
      it.id,
      latestOpname.opname_code || '',
      idx + 1,
      it.barcode || it.accession_number_snapshot || '',
      it.ddc_class || '',
      it.title_snapshot || '',
      it.author || '-',
      it.publisher_year || '-',
      it.last_system_status || 'TERSEDIA',
      it.last_borrower_snapshot || '-',
      it.follow_up_plan || it.notes || '',
    ]);
  } else {
    const activeBorrowed = copies.filter((c) => c.status === 'DIPINJAM').length;
    const minorDmg = copies.filter((c) => c.status !== 'DIHAPUS' && (c.condition === 'RUSAK_RINGAN' || c.status === 'PERBAIKAN')).length;
    const heavyDmg = copies.filter((c) => c.status !== 'DIHAPUS' && (c.condition === 'RUSAK_BERAT' || c.status === 'RUSAK')).length;
    const missingCnt = copies.filter((c) => c.status !== 'DIHAPUS' && (c.condition === 'HILANG' || c.status === 'HILANG')).length;
    const activeTotal = copies.filter((c) => c.status !== 'DIHAPUS').length;
    const goodCnt = Math.max(0, activeTotal - activeBorrowed - minorDmg - heavyDmg - missingCnt);
    const liveRecap = buildOpnameRecap({
      total_expected: activeTotal,
      total_found: goodCnt,
      total_minor_damage: minorDmg,
      total_borrowed: activeBorrowed,
      total_heavy_damage: heavyDmg,
      total_missing: missingCnt,
    });
    rekapOpnameRows = [
      ...liveRecap.rows.map((r) => [
        'LIVE_KATALOG',
        r.no,
        r.label,
        r.count,
        r.percentage,
        'Seluruh Koleksi Aktif (Belum Ada Sesi Opname)',
        activeAcademicYearName,
      ]),
      [
        'LIVE_KATALOG',
        'TOTAL',
        'Total Koleksi Terverifikasi (Baris 2 + 3 + 4 + 5 + 6)',
        liveRecap.total_verified,
        liveRecap.verified_percentage,
        'Seluruh Koleksi Aktif (Belum Ada Sesi Opname)',
        activeAcademicYearName,
      ],
    ];
  }

  return {
    Judul_Koleksi: [
      TAB_HEADERS.Judul_Koleksi,
      ...titles.map((t) => [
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
        t.category_code || '',
        t.is_reference_only ? 1 : 0,
        t.description || '',
      ]),
    ],
    Eksemplar: [
      TAB_HEADERS.Eksemplar,
      ...copies.map((c) => [
        c.id,
        c.title_id,
        c.accession_number || '',
        c.barcode || '',
        c.rack_code || '',
        c.source_name || '',
        c.received_date || '',
        c.price ?? 0,
        c.condition || 'BAIK',
        c.status || 'TERSEDIA',
        c.notes || '',
      ]),
    ],
    Anggota: [
      TAB_HEADERS.Anggota,
      ...members.map((m) => [
        m.id,
        m.member_number || '',
        m.full_name || '',
        m.student_emp_id || '',
        m.member_type_code || 'SISWA',
        m.class_name || '',
        m.entry_year || '',
        m.status || 'AKTIF',
        m.registered_at || '',
        m.notes || '',
        m.gender || '',
      ]),
    ],
    Sirkulasi: [
      TAB_HEADERS.Sirkulasi,
      ...loans.map((l) => [
        l.id,
        l.loan_code || '',
        l.accession_number_snapshot || '',
        l.member_number_snapshot || '',
        l.member_name_snapshot || '',
        l.title_snapshot || '',
        l.loan_date || '',
        l.due_date || '',
        l.return_date || '',
        l.extended_count ?? 0,
        l.status || 'DIPINJAM',
        l.overdue_days ?? 0,
        l.fine_amount ?? 0,
        l.processed_by_name || '',
        l.returned_by_name || '',
        l.notes || '',
      ]),
    ],
    Kunjungan: [
      TAB_HEADERS.Kunjungan,
      ...visits.map((v) => [
        v.id,
        v.visit_date || '',
        v.visit_time || '',
        v.visit_type || 'INDIVIDU',
        v.member_number_snapshot || '',
        v.visitor_name || '',
        v.class_name_snapshot || '',
        v.group_count ?? 1,
        v.purpose || '',
        v.recorded_by || '',
        v.gender || '',
      ]),
    ],
    Inventaris_Sarana: [
      TAB_HEADERS.Inventaris_Sarana,
      ...assets.map((a) => [
        a.id,
        a.asset_code || '',
        a.name || '',
        a.category || '',
        a.location || '',
        a.acquired_date || '',
        a.condition || 'BAIK',
        a.funding_source || '',
        a.notes || '',
      ]),
    ],
    Literasi_Program: [
      TAB_HEADERS.Literasi_Program,
      ...programs.map((p) => [
        p.id,
        p.title || '',
        p.schedule_date || '',
        p.facilitator || '',
        p.target_participants || '',
        p.participants_count ?? 0,
        p.status || 'DIRENCANAKAN',
        p.documentation_notes || '',
        p.evaluation_summary || '',
      ]),
    ],
    Jurnal_Membaca: [
      TAB_HEADERS.Jurnal_Membaca,
      ...journals.map((j) => [
        j.id,
        j.student_name || '',
        j.class_name || '',
        j.journal_date || '',
        j.book_title || '',
        j.book_author || '',
        j.summary || '',
        j.key_lesson || '',
        j.recommendation || '',
      ]),
    ],
    Survei_Kepuasan: [
      TAB_HEADERS.Survei_Kepuasan,
      ...surveys.map((sv) => [
        sv.id,
        sv.survey_date || '',
        sv.respondent_role || 'Siswa',
        sv.ease_finding_books ?? 4,
        sv.staff_friendliness ?? 4,
        sv.room_comfort ?? 4,
        sv.collection_availability ?? 4,
        sv.suggestion || '',
      ]),
    ],
    Administrasi_SOP: [
      TAB_HEADERS.Administrasi_SOP,
      ...docs.map((d) => [
        d.id,
        d.doc_type || '',
        d.doc_number || '',
        d.doc_date || '',
        d.title || '',
        d.party_unit || '',
        d.summary || '',
        d.status || 'DRAFT',
        d.created_by || '',
        d.approved_by || '',
      ]),
    ],
    Stock_Opname: [
      TAB_HEADERS.Stock_Opname,
      ...stockOpnames.map((so) => [
        so.id,
        so.opname_code || '',
        so.opname_date || '',
        so.scope_type || 'ALL',
        so.scope_label || 'Seluruh Koleksi',
        so.ba_number || '',
        so.academic_year || activeAcademicYearName,
        so.team_members || '',
        so.total_expected ?? 0,
        so.total_found ?? 0,
        so.total_minor_damage ?? 0,
        so.total_borrowed ?? 0,
        so.total_heavy_damage ?? 0,
        so.total_missing ?? 0,
        so.status || 'BERJALAN',
        so.approved_by || '',
      ]),
    ],
    Rekap_Stock_Opname: [TAB_HEADERS.Rekap_Stock_Opname, ...rekapOpnameRows],
    Daftar_Buku_Rusak: [TAB_HEADERS.Daftar_Buku_Rusak, ...damagedSheetRows],
    Daftar_Buku_Hilang: [TAB_HEADERS.Daftar_Buku_Hilang, ...missingSheetRows],
    Keuangan_Perpustakaan: [
      TAB_HEADERS.Keuangan_Perpustakaan,
      ...financeEntries.map((f) => [
        f.id,
        f.entry_date || '',
        f.entry_type || 'PEMASUKAN',
        f.category || '',
        f.description || '',
        f.amount ?? 0,
        f.reference_note || '',
        f.recorded_by || '',
      ]),
    ],
    Rekap_Keuangan: [TAB_HEADERS.Rekap_Keuangan, ...rekapRows],
    Pengaturan_Profil: [TAB_HEADERS.Pengaturan_Profil, ...editableSettings.map((s) => [s.key, s.value])],
    Master_Kelas_Rak_Kategori: [
      TAB_HEADERS.Master_Kelas_Rak_Kategori,
      ...academicYears.map((ay) => [
        'TAHUN_PELAJARAN',
        ay.name,
        ay.name,
        `${ay.start_date || ''}|${ay.end_date || ''}|${ay.is_active ? 'AKTIF' : 'NONAKTIF'}`,
      ]),
      ...classes.map((c) => ['KELAS', c.name, c.name, c.level || '']),
      ...categories.map((c) => ['KATEGORI', c.code, c.name, c.ddc_prefix || '']),
      ...racks.map((r) => ['RAK', r.code, r.name, r.location_detail || '']),
      ...memberTypes.map((mt) => [
        'JENIS_ANGGOTA',
        mt.code,
        mt.name,
        `${mt.max_loans ?? 2}|${mt.loan_days ?? 7}|${mt.max_extensions ?? 1}|${mt.extension_days ?? 7}|${mt.can_borrow_reference ? 1 : 0}`,
      ]),
    ],
  };
}

type SnapshotPayloads = Record<SipusTabName, Array<Array<string | number>>>;

function computeSnapshotHash(payloads: Record<string, Array<Array<string | number>>>): string {
  return crypto.createHash('sha256').update(JSON.stringify(payloads)).digest('hex');
}

const syncedSnapshotByDb = new WeakMap<DatabaseSync, { raw: string; parsed: SnapshotPayloads }>();

function saveSyncedSnapshot(db: DatabaseSync, payloads: SnapshotPayloads) {
  try {
    const b64 = zlib
      .gzipSync(Buffer.from(JSON.stringify(payloads)), { level: zlib.constants.Z_BEST_SPEED })
      .toString('base64');
    setSettingValue(db, 'google_sheets_last_snapshot', b64, 'sheets-sync');
    syncedSnapshotByDb.set(db, { raw: b64, parsed: payloads });
  } catch {
    // ignore snapshot compression errors
  }
}

function loadSyncedSnapshot(db: DatabaseSync): SnapshotPayloads | null {
  const raw = getSettingValue(db, 'google_sheets_last_snapshot');
  if (!raw) {
    syncedSnapshotByDb.delete(db);
    return null;
  }
  const cached = syncedSnapshotByDb.get(db);
  if (cached && cached.raw === raw) {
    return cached.parsed;
  }
  try {
    const jsonStr = zlib.gunzipSync(Buffer.from(raw, 'base64')).toString('utf8');
    const parsed = JSON.parse(jsonStr) as SnapshotPayloads;
    syncedSnapshotByDb.set(db, { raw, parsed });
    return parsed;
  } catch {
    return null;
  }
}

function normalizeSheetDate(val: unknown, fallback = ''): string {
  const s = cleanStr(val, 30);
  if (!s) return fallback;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ymd = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return s;
}

function normalizeSheetTime(val: unknown, fallback = '08:00'): string {
  const s = cleanStr(val, 20);
  if (!s) return fallback;
  const m = s.match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
  if (m) {
    const hh = Math.min(23, Math.max(0, Number(m[1])));
    const mm = Math.min(59, Math.max(0, Number(m[2])));
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }
  return s.slice(0, 10);
}

function normalizeSheetGender(val: unknown): '' | 'L' | 'P' {
  const raw = cleanStr(val, 30).toUpperCase().replace(/\s+/g, ' ');
  if (raw === 'L' || raw === 'LAKI-LAKI' || raw === 'LAKI LAKI' || raw === 'PUTRA' || raw === 'LK' || raw === 'M') {
    return 'L';
  }
  if (raw === 'P' || raw === 'PEREMPUAN' || raw === 'PUTRI' || raw === 'PR' || raw === 'F') {
    return 'P';
  }
  return '';
}

function parseSheetMoneyInt(val: unknown, fallback = 0): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.max(0, Math.round(val)) : fallback;
  }
  const raw = cleanStr(val, 60).replace(/rp\.?/gi, '').replace(/\s+/g, '');
  if (!raw) return fallback;
  let cleaned = raw;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(cleaned)) {
    cleaned = cleaned.replace(/,\d{1,2}$/, '').replace(/\./g, '');
  } else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(cleaned)) {
    cleaned = cleaned.replace(/\.\d{1,2}$/, '').replace(/,/g, '');
  } else if (/^\d+[.,]\d{1,2}$/.test(cleaned)) {
    cleaned = cleaned.replace(/[.,]\d{1,2}$/, '');
  } else {
    cleaned = cleaned.replace(/[^0-9-]/g, '');
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : fallback;
}

const statusDirtyCheckCache = new WeakMap<
  DatabaseSync,
  { lastHash: string; checkedAt: number; dirty: boolean }
>();

type RawTabCache = {
  hashes: Record<string, string>;
  values: Record<string, unknown[][]>;
};
const rawTabCacheByDb = new WeakMap<DatabaseSync, RawTabCache>();

function computeRawMatrixSha256(rows: unknown[][] | undefined): string {
  return crypto.createHash('sha256').update(JSON.stringify(rows || []), 'utf8').digest('hex');
}

function loadRawTabCache(db: DatabaseSync): RawTabCache {
  const mem = rawTabCacheByDb.get(db);
  if (mem) return mem;
  const raw = getSettingValue(db, 'google_sheets_raw_cache');
  if (raw) {
    try {
      const parsed = JSON.parse(zlib.gunzipSync(Buffer.from(raw, 'base64')).toString('utf8')) as RawTabCache;
      if (parsed && typeof parsed === 'object' && parsed.hashes && parsed.values) {
        rawTabCacheByDb.set(db, parsed);
        return parsed;
      }
    } catch {
      // Ignore corrupt cache
    }
  }
  const empty: RawTabCache = { hashes: {}, values: {} };
  rawTabCacheByDb.set(db, empty);
  return empty;
}

function saveRawTabCache(db: DatabaseSync, cache: RawTabCache) {
  rawTabCacheByDb.set(db, cache);
  try {
    const b64 = zlib
      .gzipSync(Buffer.from(JSON.stringify(cache)), { level: zlib.constants.Z_BEST_SPEED })
      .toString('base64');
    setSettingValue(db, 'google_sheets_raw_cache', b64, 'sheets-sync');
  } catch {
    // Ignore compression errors
  }
}

function invalidateRawTabCacheTabs(db: DatabaseSync, tabs: string[]) {
  if (tabs.length === 0) return;
  const cache = loadRawTabCache(db);
  let changed = false;
  for (const t of tabs) {
    if (cache.hashes[t] !== undefined || cache.values[t] !== undefined) {
      delete cache.hashes[t];
      delete cache.values[t];
      changed = true;
    }
  }
  if (changed) {
    saveRawTabCache(db, cache);
  }
}

function getSettingValue(db: DatabaseSync, key: string): string {
  const row = db.prepare('SELECT value FROM library_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value || '';
}

function getSettingValues(db: DatabaseSync, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (keys.length === 0) return out;
  const placeholders = keys.map(() => '?').join(', ');
  const rows = db
    .prepare(`SELECT key, value FROM library_settings WHERE key IN (${placeholders})`)
    .all(...keys) as Array<{ key: string; value: string }>;
  for (const row of rows) {
    out[row.key] = row.value || '';
  }
  return out;
}

function setSettingValue(db: DatabaseSync, key: string, value: string, updatedBy = 'sheets-sync') {
  db.prepare(
    `INSERT INTO library_settings (key, value, updated_at, updated_by)
     VALUES (?, ?, datetime('now'), ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`
  ).run(key, value, updatedBy);
  if (
    key === 'google_sheets_dirty' ||
    key === 'google_sheets_last_hash' ||
    key === 'google_sheets_last_sync_at' ||
    key === 'google_sheets_pull_seq'
  ) {
    statusDirtyCheckCache.delete(db);
  }
}

function setSettingValuesBatch(
  db: DatabaseSync,
  entries: ReadonlyArray<readonly [string, string]>,
  updatedBy = 'sheets-sync'
) {
  if (entries.length === 0) return;
  if (entries.length === 1) {
    setSettingValue(db, entries[0][0], entries[0][1], updatedBy);
    return;
  }
  withImmediateTransaction(db, () => {
    const stmt = db.prepare(
      `INSERT INTO library_settings (key, value, updated_at, updated_by)
       VALUES (?, ?, datetime('now'), ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`
    );
    let invalidateStatus = false;
    for (const [key, value] of entries) {
      stmt.run(key, value, updatedBy);
      if (
        key === 'google_sheets_dirty' ||
        key === 'google_sheets_last_hash' ||
        key === 'google_sheets_last_sync_at' ||
        key === 'google_sheets_pull_seq'
      ) {
        invalidateStatus = true;
      }
    }
    if (invalidateStatus) {
      statusDirtyCheckCache.delete(db);
    }
  });
}

export function getOrCreateAppsScriptSyncToken(db: DatabaseSync): string {
  const existing = getSettingValue(db, 'google_apps_script_token');
  if (existing) return existing;
  const generated = crypto.randomBytes(20).toString('hex');
  setSettingValue(db, 'google_apps_script_token', generated, 'system');
  return generated;
}

export function generateAppsScriptCode(syncToken: string, appUrl = ''): string {
  const safeToken = String(syncToken || '').replace(/['\\\r\n]/g, '');
  const safeAppUrl = String(appUrl || '').replace(/['\\\r\n]/g, '').replace(/\/+$/, '');
  return `// ============================================================================
// SIPUS BRIDGE — GOOGLE APPS SCRIPT (AUTO-SYNC ON CHANGE BY DEFAULT 2 ARAH)
// ============================================================================
// Cara Pasang (Sekali Saja):
// 1. Buka Google Spreadsheet -> Ekstensi -> Apps Script -> tempel seluruh kode ini.
// 2. Simpan (Ctrl+S).
// 3. Klik Terapkan (Deploy) -> Deployment baru -> pilih jenis: Aplikasi Web (Web App).
// 4. Jalankan sebagai: Saya (Me) | Yang memiliki akses: Siapa saja (Anyone).
// 5. Salin URL Web App (.../exec) lalu tempel di menu SIPUS:
//    Pengaturan & Audit -> Sinkronisasi Spreadsheet -> Mode Tanpa Login (Apps Script).
// 6. Trigger Auto-Sync pada perubahan (onEdit, onChange, & berkala) AKTIF OTOMATIS
//    secara default; Anda juga bisa memverifikasinya lewat menu Spreadsheet:
//    "SIPUS Perpustakaan -> Pasang Trigger Auto-Sync Real-Time".
// ============================================================================

var SIPUS_SYNC_TOKEN = '${safeToken}';
var SIPUS_APP_URL = '${safeAppUrl}';
var SIPUS_AUTO_SYNC_DEFAULT = '1';
var SIPUS_SCHEMA_VERSION = '2026.12-GAS5';
var SIPUS_TAB_NAMES = [
  'Judul_Koleksi',
  'Eksemplar',
  'Anggota',
  'Sirkulasi',
  'Kunjungan',
  'Inventaris_Sarana',
  'Literasi_Program',
  'Jurnal_Membaca',
  'Survei_Kepuasan',
  'Administrasi_SOP',
  'Stock_Opname',
  'Rekap_Stock_Opname',
  'Daftar_Buku_Rusak',
  'Daftar_Buku_Hilang',
  'Keuangan_Perpustakaan',
  'Rekap_Keuangan',
  'Pengaturan_Profil',
  'Master_Kelas_Rak_Kategori'
];

function isLoopbackAppUrl_(url) {
  var u = String(url || '').trim().toLowerCase();
  return /^https?:\\/\\/(localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\])(:\\d+)?(\\/|$)/i.test(u);
}

function normalizePublicAppUrl_(url) {
  var cleaned = String(url || '').trim().replace(/\\/+$/, '');
  if (cleaned && /^https?:\\/\\//i.test(cleaned) && !isLoopbackAppUrl_(cleaned)) {
    return cleaned;
  }
  return '';
}

function getSipusConfigFromProps_(allProps) {
  var map = allProps || {};
  var storedUrl = (map['SIPUS_APP_URL'] || SIPUS_APP_URL || '').replace(/\\/+$/, '');
  if (isLoopbackAppUrl_(storedUrl) && SIPUS_APP_URL && !isLoopbackAppUrl_(SIPUS_APP_URL)) {
    storedUrl = SIPUS_APP_URL.replace(/\\/+$/, '');
  }
  return {
    token: map['SIPUS_SYNC_TOKEN'] || SIPUS_SYNC_TOKEN,
    appUrl: storedUrl,
    autoSyncOnChange: (map['SIPUS_AUTO_SYNC_ON_CHANGE'] || SIPUS_AUTO_SYNC_DEFAULT) !== '0'
  };
}

function getSipusConfig_() {
  return getSipusConfigFromProps_(PropertiesService.getScriptProperties().getProperties());
}

function isAutoSyncOnChangeEnabled_() {
  return getSipusConfig_().autoSyncOnChange;
}

function saveSipusAppUrl_(url) {
  var cleaned = normalizePublicAppUrl_(url);
  if (!cleaned) return;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('SIPUS_APP_URL') !== cleaned) {
    props.setProperty('SIPUS_APP_URL', cleaned);
  }
}

function checkSipusAuthWithProps_(token, allProps) {
  var cfg = getSipusConfigFromProps_(allProps);
  if (cfg.token && String(token || '') !== cfg.token) {
    throw new Error('Token sinkronisasi SIPUS tidak cocok.');
  }
  return cfg;
}

function checkSipusAuth_(token) {
  return checkSipusAuthWithProps_(token, PropertiesService.getScriptProperties().getProperties());
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getColumnOptionsByHeader_(tabName, headerName) {
  var t = String(tabName || '').trim().toLowerCase();
  var h = String(headerName || '').trim().toLowerCase();
  if (h === 'gender' || h === 'jenis_kelamin') return ['L', 'P'];
  if (t === 'anggota' && h === 'status') return ['AKTIF', 'NONAKTIF', 'LULUS_PINDAH'];
  if (t === 'eksemplar' && h === 'condition') return ['BAIK', 'RUSAK_RINGAN', 'RUSAK_BERAT', 'HILANG'];
  if (t === 'eksemplar' && h === 'status') return ['TERSEDIA', 'DIPINJAM', 'RUSAK', 'HILANG', 'DIHAPUS', 'PERBAIKAN'];
  if (t === 'sirkulasi' && h === 'status') return ['DIPINJAM', 'KEMBALI', 'TERLAMBAT', 'HILANG', 'RUSAK', 'SELESAI_GANTI'];
  if (t === 'kunjungan' && h === 'visit_type') return ['INDIVIDU', 'ROMBONGAN'];
  if (t === 'literasi_program' && h === 'status') return ['DIRENCANAKAN', 'BERJALAN', 'SELESAI'];
  if (t === 'survei_kepuasan' && h === 'respondent_role') return ['Siswa', 'Guru', 'Staf', 'Umum'];
  if (
    t === 'survei_kepuasan' &&
    (h === 'ease_finding_books' || h === 'staff_friendliness' || h === 'room_comfort' || h === 'collection_availability')
  ) {
    return ['4', '3', '2', '1'];
  }
  if (t === 'administrasi_sop' && h === 'status') return ['DRAFT', 'DIAJUKAN', 'DISETUJUI', 'ARSIP'];
  if (t === 'stock_opname' && h === 'scope_type') return ['ALL', 'RAK', 'DDC'];
  if (t === 'stock_opname' && h === 'status') return ['BERJALAN', 'MENUNGGU_PENGESAHAN', 'DISAHKAN'];
  if (t === 'daftar_buku_rusak' && h === 'kategori_kerusakan') return ['Rusak Ringan', 'Rusak Berat'];
  if (t === 'keuangan_perpustakaan' && h === 'entry_type') return ['PEMASUKAN', 'PENGELUARAN'];
  if (t === 'master_kelas_rak_kategori' && h === 'type') return ['TAHUN_PELAJARAN', 'KELAS', 'KATEGORI', 'RAK', 'JENIS_ANGGOTA'];
  return null;
}

function applySipusTabFormatting_(sh, tabName, headers, rowCount, headerChanged, prevValidatedRows) {
  var maxCols = headers.length;
  if (maxCols < 1) return prevValidatedRows || 0;
  var targetRows = Math.max(rowCount, 200);
  if (!headerChanged && prevValidatedRows >= targetRows) {
    return prevValidatedRows;
  }

  var t = String(tabName || '').trim().toLowerCase();
  var headerBg = '#0F3D2E';
  if (t === 'rekap_stock_opname' || t === 'daftar_buku_rusak') {
    headerBg = '#1E3A8A';
  } else if (t === 'daftar_buku_hilang') {
    headerBg = '#991B1B';
  }

  if (headerChanged) {
    sh.setFrozenRows(1);
    var headerRange = sh.getRange(1, 1, 1, maxCols);
    headerRange
      .setBackground(headerBg)
      .setFontColor('#FFFFFF')
      .setFontWeight('bold')
      .setVerticalAlignment('middle');
    sh.getRange(2, 1, Math.max(sh.getMaxRows() - 1, 1), Math.max(sh.getMaxColumns(), 1)).clearDataValidations();
  }
  for (var col = 0; col < maxCols; col++) {
    var options = getColumnOptionsByHeader_(tabName, headers[col]);
    if (options && options.length > 0) {
      var rule = SpreadsheetApp.newDataValidation()
        .requireValueInList(options, true)
        .setAllowInvalid(true)
        .build();
      sh.getRange(2, col + 1, targetRows, 1).setDataValidation(rule);
    }
  }

  if (headerChanged) {
    try {
      sh.autoResizeColumns(1, maxCols);
    } catch (_err) {
      // Abaikan bila lebar otomatis melebihi batas waktu
    }
  }
  return targetRows;
}

function withSpreadsheetRetry_(fn) {
  var lastErr;
  for (var attempt = 0; attempt < 2; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      var msg = String(err && err.message ? err.message : err).toLowerCase();
      var retryable =
        msg.indexOf('service spreadsheets') !== -1 ||
        msg.indexOf('timed out') !== -1 ||
        msg.indexOf('server error') !== -1 ||
        msg.indexOf('lock') !== -1;
      if (!retryable || attempt === 1) {
        throw err;
      }
      Utilities.sleep(700);
    }
  }
  throw lastErr;
}

function computeRawMatrixSha256_(rows) {
  var bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    JSON.stringify(rows || []),
    Utilities.Charset.UTF_8
  );
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i];
    if (b < 0) b += 256;
    var h = b.toString(16);
    hex += h.length === 1 ? '0' + h : h;
  }
  return hex;
}

function trimTrailingEmptyRows_(rows) {
  if (!rows || !rows.length) return [];
  var end = rows.length;
  while (end > 0) {
    var r = rows[end - 1];
    var hasVal = false;
    for (var c = 0; c < r.length; c++) {
      if (String(r[c] === null || r[c] === undefined ? '' : r[c]).trim() !== '') {
        hasVal = true;
        break;
      }
    }
    if (hasVal) break;
    end--;
  }
  return end === rows.length ? rows : rows.slice(0, end);
}

function createSheetLookupCache_(ss, preloadAll) {
  var cache = { byName: {}, byLower: null };
  if (preloadAll) {
    var allSheets = ss.getSheets();
    cache.byLower = {};
    for (var i = 0; i < allSheets.length; i++) {
      var sName = allSheets[i].getName();
      cache.byName[sName] = allSheets[i];
      cache.byLower[sName.toLowerCase()] = allSheets[i];
    }
  }
  return cache;
}

function findSheetCaseInsensitive_(ss, name, cache) {
  if (Object.prototype.hasOwnProperty.call(cache.byName, name)) {
    return cache.byName[name];
  }
  var lower = String(name || '').toLowerCase();
  if (cache.byLower !== null) {
    return cache.byLower[lower] || null;
  }
  var direct = ss.getSheetByName(name);
  if (direct) {
    cache.byName[name] = direct;
    return direct;
  }
  var allSheets = ss.getSheets();
  cache.byLower = {};
  for (var i = 0; i < allSheets.length; i++) {
    var sName = allSheets[i].getName();
    cache.byName[sName] = allSheets[i];
    cache.byLower[sName.toLowerCase()] = allSheets[i];
  }
  return cache.byLower[lower] || null;
}

function readAllSipusTabs_(tabs, knownRawHashes, allProps, skipMeta) {
  return withSpreadsheetRetry_(function() {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var hasExplicitTabs = tabs && tabs.length > 0;
    var sheetCache = createSheetLookupCache_(ss, !hasExplicitTabs || tabs.length > 6);
    var sheetList = hasExplicitTabs
      ? tabs
      : Object.keys(sheetCache.byName);
    var hasKnown = knownRawHashes && typeof knownRawHashes === 'object';
    var valueRanges = sheetList.map(function(name) {
      var sh = findSheetCaseInsensitive_(ss, name, sheetCache);
      if (!sh) return { range: name + '!A:ZZ', values: [] };
      var clean = trimTrailingEmptyRows_(sh.getDataRange().getDisplayValues());
      if (clean.length === 1 && clean[0].length === 1 && clean[0][0] === '') {
        clean = [];
      }
      if (hasKnown) {
        var rawHash = computeRawMatrixSha256_(clean);
        if (knownRawHashes[name] && knownRawHashes[name] === rawHash) {
          return { range: name + '!A:ZZ', unchanged: true, rawHash: rawHash };
        }
        return { range: name + '!A:ZZ', values: clean, rawHash: rawHash };
      }
      return { range: name + '!A:ZZ', values: clean };
    });
    var propsMap = allProps || PropertiesService.getScriptProperties().getProperties();
    var cfg = getSipusConfigFromProps_(propsMap);
    var triggersInstalled = propsMap['SIPUS_TRIGGERS_INSTALLED'] === '1'
      ? true
      : ensureSipusAutoTriggers_(false).installed;
    var res = {
      ok: true,
      schemaVersion: SIPUS_SCHEMA_VERSION,
      autoSyncOnChange: cfg.autoSyncOnChange,
      triggersInstalled: triggersInstalled,
      valueRanges: valueRanges
    };
    if (!skipMeta) {
      res.spreadsheetId = ss.getId();
      res.spreadsheetUrl = ss.getUrl();
      res.title = ss.getName();
    }
    return res;
  });
}

function writeSipusPayloadToSheet_(payload, existingProps, existingAllProps, pendingPropUpdates) {
  return withSpreadsheetRetry_(function() {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var data = payload.data || {};
    var tabNames = Object.keys(data);
    var sheetCache = createSheetLookupCache_(ss, tabNames.length > 6);
    var cache = CacheService.getScriptCache();
    var props = existingProps || PropertiesService.getScriptProperties();
    var allProps = existingAllProps || props.getProperties();
    var cfg = getSipusConfigFromProps_(allProps);
    var propUpdates = pendingPropUpdates ? Object.assign({}, pendingPropUpdates) : {};
    var hasPropUpdates = Object.keys(propUpdates).length > 0;
    cache.put('SIPUS_INTERNAL_WRITE', '1', 25);
    propUpdates['SIPUS_LAST_INTERNAL_WRITE_MS'] = String(Date.now());
    hasPropUpdates = true;
    if (payload.enableAutoSyncOnChange === true && allProps['SIPUS_AUTO_SYNC_ON_CHANGE'] !== '1') {
      propUpdates['SIPUS_AUTO_SYNC_ON_CHANGE'] = '1';
    }
    try {
      if (payload.appUrl) {
        var cleanedUrl = normalizePublicAppUrl_(payload.appUrl);
        if (cleanedUrl && allProps['SIPUS_APP_URL'] !== cleanedUrl) {
          propUpdates['SIPUS_APP_URL'] = cleanedUrl;
        }
      }

      for (var i = 0; i < tabNames.length; i++) {
        var name = tabNames[i];
        var rows = data[name] || [];
        var sh = findSheetCaseInsensitive_(ss, name, sheetCache);
        var isNewSheet = false;
        if (!sh) {
          sh = ss.insertSheet(name);
          sheetCache.byName[name] = sh;
          if (sheetCache.byLower !== null) {
            sheetCache.byLower[String(name).toLowerCase()] = sh;
          }
          isNewSheet = true;
        }

        if (rows.length === 0 || !rows[0] || rows[0].length === 0) {
          sh.clearContents();
          continue;
        }

        var maxCols = rows[0].length;
        var headers = rows[0].map(function(h) { return String(h === null || h === undefined ? '' : h); });
        var headerKey = 'SIPUS_HDR_' + name;
        var vrowsKey = 'SIPUS_VROWS_' + name;
        var prevHeaderStr = allProps[headerKey] || '';
        var prevValidatedRows = Number(allProps[vrowsKey] || '0') || 0;
        var curHeaderStr = headers.join('|');
        var headerChanged = isNewSheet || prevHeaderStr !== curHeaderStr;

        var formatted = rows.map(function(r) {
          var out = [];
          for (var c = 0; c < maxCols; c++) {
            var v = r[c];
            out.push(v === null || v === undefined ? '' : String(v));
          }
          return out;
        });

        var prevLastRow = isNewSheet ? 0 : sh.getLastRow();
        var prevLastCol = isNewSheet ? 0 : sh.getLastColumn();

        if (prevLastRow > formatted.length) {
          sh.getRange(formatted.length + 1, 1, prevLastRow - formatted.length, Math.max(prevLastCol, maxCols)).clearContent();
        }
        if (prevLastCol > maxCols && prevLastRow > 0) {
          sh.getRange(1, maxCols + 1, prevLastRow, prevLastCol - maxCols).clearContent();
        }

        var rng = sh.getRange(1, 1, formatted.length, maxCols);
        if (isNewSheet || headerChanged) {
          rng.setNumberFormat('@');
        } else if (formatted.length > prevLastRow) {
          sh.getRange(prevLastRow + 1, 1, formatted.length - prevLastRow, maxCols).setNumberFormat('@');
        }
        rng.setValues(formatted);

        var newValidatedRows = applySipusTabFormatting_(
          sh,
          name,
          headers,
          Math.max(0, formatted.length - 1),
          headerChanged,
          prevValidatedRows
        );
        if (headerChanged) {
          propUpdates[headerKey] = curHeaderStr;
          hasPropUpdates = true;
        }
        if (newValidatedRows !== prevValidatedRows) {
          propUpdates[vrowsKey] = String(newValidatedRows);
          hasPropUpdates = true;
        }
      }

      SpreadsheetApp.flush();
      var newRawHashes = {};
      for (var k = 0; k < tabNames.length; k++) {
        var tName = tabNames[k];
        var tSheet = findSheetCaseInsensitive_(ss, tName, sheetCache);
        if (tSheet) {
          var tClean = trimTrailingEmptyRows_(tSheet.getDataRange().getDisplayValues());
          if (tClean.length === 1 && tClean[0].length === 1 && tClean[0][0] === '') {
            tClean = [];
          }
          newRawHashes[tName] = computeRawMatrixSha256_(tClean);
        }
      }
      var triggersOk = allProps['SIPUS_TRIGGERS_INSTALLED'] === '1'
        ? true
        : ensureSipusAutoTriggers_(false).installed;
      return {
        ok: true,
        schemaVersion: SIPUS_SCHEMA_VERSION,
        spreadsheetId: ss.getId(),
        spreadsheetUrl: ss.getUrl(),
        title: ss.getName(),
        autoSyncOnChange: payload.enableAutoSyncOnChange === true ? true : cfg.autoSyncOnChange,
        triggersInstalled: triggersOk,
        newRawHashes: newRawHashes,
        syncedAt: new Date().toISOString()
      };
    } finally {
      propUpdates['SIPUS_LAST_INTERNAL_WRITE_MS'] = String(Date.now());
      if (hasPropUpdates) {
        props.setProperties(propUpdates, false);
      }
      cache.put('SIPUS_INTERNAL_WRITE', '1', 3);
    }
  });
}

function smartPushSipusPayload_(payload, existingProps, existingAllProps, pendingPropUpdates) {
  return withSpreadsheetRetry_(function() {
    var props = existingProps || PropertiesService.getScriptProperties();
    var allProps = existingAllProps || props.getProperties();
    var cfg = getSipusConfigFromProps_(allProps);
    var propUpdates = pendingPropUpdates ? Object.assign({}, pendingPropUpdates) : {};
    var hasPropUpdates = Object.keys(propUpdates).length > 0;
    var checkTabs = payload.tabs && payload.tabs.length ? payload.tabs : SIPUS_TAB_NAMES;
    var known = payload.knownRawHashes && typeof payload.knownRawHashes === 'object' ? payload.knownRawHashes : {};
    var data = payload.data && typeof payload.data === 'object' ? payload.data : {};
    var patches = payload.patches && typeof payload.patches === 'object' ? payload.patches : {};
    var patchNames = Object.keys(patches);
    var dataNames = Object.keys(data);
    var skipMeta = payload.skipMeta === true;

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetCache = createSheetLookupCache_(ss, checkTabs.length > 6);
    var cleanByTab = {};
    var sheetByTab = {};
    var rawHashByTab = {};
    var ranges = [];
    var allUnchanged = checkTabs.length > 0;

    for (var i = 0; i < checkTabs.length; i++) {
      var name = checkTabs[i];
      var sh = findSheetCaseInsensitive_(ss, name, sheetCache);
      sheetByTab[name] = sh;
      if (!sh) {
        cleanByTab[name] = [];
        rawHashByTab[name] = '';
        allUnchanged = false;
        ranges.push({ range: name + '!A:ZZ', values: [] });
        continue;
      }
      var clean = trimTrailingEmptyRows_(sh.getDataRange().getDisplayValues());
      if (clean.length === 1 && clean[0].length === 1 && clean[0][0] === '') {
        clean = [];
      }
      cleanByTab[name] = clean;
      var rawHash = computeRawMatrixSha256_(clean);
      rawHashByTab[name] = rawHash;
      if (known[name] && known[name] === rawHash) {
        ranges.push({ range: name + '!A:ZZ', unchanged: true, rawHash: rawHash });
      } else {
        allUnchanged = false;
        ranges.push({ range: name + '!A:ZZ', values: clean, rawHash: rawHash });
      }
    }

    if (allUnchanged && patchNames.length > 0) {
      for (var pIdx = 0; pIdx < patchNames.length; pIdx++) {
        var pName = patchNames[pIdx];
        var p = patches[pName];
        var pSh = sheetByTab[pName] || findSheetCaseInsensitive_(ss, pName, sheetCache);
        var pClean = cleanByTab[pName];
        var validPatch = Boolean(
          p &&
          pSh &&
          Array.isArray(pClean) &&
          pClean.length > 0 &&
          pClean.length === p.prevRows &&
          pClean[0].length === p.totalCols &&
          Array.isArray(p.ranges)
        );
        if (!validPatch) {
          allUnchanged = false;
          var replaced = false;
          var fallbackClean = Array.isArray(pClean)
            ? pClean
            : (pSh ? trimTrailingEmptyRows_(pSh.getDataRange().getDisplayValues()) : []);
          var fallbackHash = computeRawMatrixSha256_(fallbackClean);
          for (var rIdx = 0; rIdx < ranges.length; rIdx++) {
            if (ranges[rIdx].range === pName + '!A:ZZ') {
              ranges[rIdx] = { range: pName + '!A:ZZ', values: fallbackClean, rawHash: fallbackHash };
              replaced = true;
              break;
            }
          }
          if (!replaced) {
            ranges.push({ range: pName + '!A:ZZ', values: fallbackClean, rawHash: fallbackHash });
          }
        }
      }
    }

    var triggersOk = allProps['SIPUS_TRIGGERS_INSTALLED'] === '1'
      ? true
      : ensureSipusAutoTriggers_(false).installed;

    if (!allUnchanged) {
      if (hasPropUpdates) {
        props.setProperties(propUpdates, false);
      }
      var conflictRes = {
        ok: true,
        mode: 'conflict_pull',
        schemaVersion: SIPUS_SCHEMA_VERSION,
        autoSyncOnChange: cfg.autoSyncOnChange,
        triggersInstalled: triggersOk,
        valueRanges: ranges
      };
      if (!skipMeta) {
        conflictRes.spreadsheetId = ss.getId();
        conflictRes.spreadsheetUrl = ss.getUrl();
        conflictRes.title = ss.getName();
      }
      return conflictRes;
    }

    var cache = CacheService.getScriptCache();
    var writeStartedMs = Date.now();
    cache.put('SIPUS_INTERNAL_WRITE', '1', 20);
    if (payload.enableAutoSyncOnChange === true && allProps['SIPUS_AUTO_SYNC_ON_CHANGE'] !== '1') {
      propUpdates['SIPUS_AUTO_SYNC_ON_CHANGE'] = '1';
      hasPropUpdates = true;
    }
    var newRawHashes = {};

    try {
      // 1) Row-level patches (write only changed/appended rows)
      for (var pi = 0; pi < patchNames.length; pi++) {
        var ptName = patchNames[pi];
        var patch = patches[ptName];
        var ptSheet = sheetByTab[ptName] || findSheetCaseInsensitive_(ss, ptName, sheetCache);
        var ptClean = cleanByTab[ptName];
        var maxCols = patch.totalCols;
        var prevCleanLen = ptClean.length;
        var nextMatrix = ptClean.slice(0);
        var curMaxRows = ptSheet.getMaxRows();
        var curMaxCols = ptSheet.getMaxColumns();
        if (curMaxCols < maxCols) {
          ptSheet.insertColumnsAfter(curMaxCols, maxCols - curMaxCols);
          curMaxCols = maxCols;
        }

        for (var ci = 0; ci < patch.ranges.length; ci++) {
          var chunk = patch.ranges[ci];
          var startRow = Number(chunk.startRow);
          var chunkRows = chunk.rows || [];
          if (!chunkRows.length || startRow < 1) continue;
          var endRow = startRow + chunkRows.length - 1;
          if (curMaxRows < endRow) {
            ptSheet.insertRowsAfter(curMaxRows, endRow - curMaxRows);
            curMaxRows = endRow;
          }
          var formattedChunk = [];
          for (var ri = 0; ri < chunkRows.length; ri++) {
            var srcRow = chunkRows[ri] || [];
            var dstRow = [];
            for (var col = 0; col < maxCols; col++) {
              var cv = srcRow[col];
              dstRow.push(cv === null || cv === undefined ? '' : String(cv));
            }
            formattedChunk.push(dstRow);
            nextMatrix[startRow - 1 + ri] = dstRow;
          }
          var chunkRng = ptSheet.getRange(startRow, 1, formattedChunk.length, maxCols);
          if (endRow > prevCleanLen) {
            var fmtStart = Math.max(startRow, prevCleanLen + 1);
            ptSheet.getRange(fmtStart, 1, endRow - fmtStart + 1, maxCols).setNumberFormat('@');
          }
          chunkRng.setValues(formattedChunk);
        }

        if (patch.totalRows < ptClean.length) {
          ptSheet
            .getRange(patch.totalRows + 1, 1, ptClean.length - patch.totalRows, maxCols)
            .clearContent();
          nextMatrix = nextMatrix.slice(0, patch.totalRows);
        }

        // Row-level patches never modify headers; skip expensive restyling, data-validation
        // clearing, and autoResizeColumns so borrows/mutations persist immediately.
        var ptHeaders = nextMatrix[0] || [];
        var ptHdrKey = 'SIPUS_HDR_' + ptName;
        var ptCurHdr = ptHeaders.join('|');
        if ((allProps[ptHdrKey] || '') !== ptCurHdr) {
          propUpdates[ptHdrKey] = ptCurHdr;
          hasPropUpdates = true;
        }

        var ptTrimmed = trimTrailingEmptyRows_(nextMatrix);
        if (ptTrimmed.length === 1 && ptTrimmed[0].length === 1 && ptTrimmed[0][0] === '') {
          ptTrimmed = [];
        }
        newRawHashes[ptName] = computeRawMatrixSha256_(ptTrimmed);
      }

      // 2) Full-tab writes for any tab not represented as a patch
      for (var di = 0; di < dataNames.length; di++) {
        var dName = dataNames[di];
        if (Object.prototype.hasOwnProperty.call(patches, dName)) continue;
        var dRows = data[dName] || [];
        var dSheet = sheetByTab[dName] || findSheetCaseInsensitive_(ss, dName, sheetCache);
        var isNewSheet = false;
        if (!dSheet) {
          dSheet = ss.insertSheet(dName);
          sheetCache.byName[dName] = dSheet;
          if (sheetCache.byLower !== null) {
            sheetCache.byLower[String(dName).toLowerCase()] = dSheet;
          }
          isNewSheet = true;
        }

        if (dRows.length === 0 || !dRows[0] || dRows[0].length === 0) {
          dSheet.clearContents();
          newRawHashes[dName] = computeRawMatrixSha256_([]);
          continue;
        }

        var dMaxCols = dRows[0].length;
        var dHeaders = dRows[0].map(function(h) { return String(h === null || h === undefined ? '' : h); });
        var dHdrKey = 'SIPUS_HDR_' + dName;
        var dVrowsKey = 'SIPUS_VROWS_' + dName;
        var dPrevHdr = allProps[dHdrKey] || '';
        var dPrevVrows = Number(allProps[dVrowsKey] || '0') || 0;
        var dCurHdr = dHeaders.join('|');
        var dHdrChanged = isNewSheet || dPrevHdr !== dCurHdr;

        var dFormatted = dRows.map(function(r) {
          var out = [];
          for (var c = 0; c < dMaxCols; c++) {
            var v = r[c];
            out.push(v === null || v === undefined ? '' : String(v));
          }
          return out;
        });

        var hasCachedClean = !isNewSheet && Array.isArray(cleanByTab[dName]);
        var prevLastRow = isNewSheet
          ? 0
          : (hasCachedClean ? cleanByTab[dName].length : dSheet.getLastRow());
        var prevLastCol = isNewSheet
          ? 0
          : (hasCachedClean ? (cleanByTab[dName].length > 0 ? cleanByTab[dName][0].length : 0) : dSheet.getLastColumn());

        if (prevLastRow > dFormatted.length) {
          dSheet.getRange(dFormatted.length + 1, 1, prevLastRow - dFormatted.length, Math.max(prevLastCol, dMaxCols)).clearContent();
        }
        if (prevLastCol > dMaxCols && prevLastRow > 0) {
          dSheet.getRange(1, dMaxCols + 1, prevLastRow, prevLastCol - dMaxCols).clearContent();
        }

        var dRng = dSheet.getRange(1, 1, dFormatted.length, dMaxCols);
        if (isNewSheet || dHdrChanged) {
          dRng.setNumberFormat('@');
        } else if (dFormatted.length > prevLastRow) {
          dSheet.getRange(prevLastRow + 1, 1, dFormatted.length - prevLastRow, dMaxCols).setNumberFormat('@');
        }
        dRng.setValues(dFormatted);

        var dNewVrows = applySipusTabFormatting_(
          dSheet,
          dName,
          dHeaders,
          Math.max(0, dFormatted.length - 1),
          dHdrChanged,
          dPrevVrows
        );
        if (dHdrChanged) {
          propUpdates[dHdrKey] = dCurHdr;
          hasPropUpdates = true;
        }
        if (dNewVrows !== dPrevVrows) {
          propUpdates[dVrowsKey] = String(dNewVrows);
          hasPropUpdates = true;
        }

        var dTrimmed = trimTrailingEmptyRows_(dFormatted);
        if (dTrimmed.length === 1 && dTrimmed[0].length === 1 && dTrimmed[0][0] === '') {
          dTrimmed = [];
        }
        newRawHashes[dName] = computeRawMatrixSha256_(dTrimmed);
      }

      // Skip explicit SpreadsheetApp.flush() and read-back getDisplayValues() on smart_push;
      // Apps Script flushes automatically on return, and next sync self-heals if display format differs.
      var okRes = {
        ok: true,
        mode: 'pushed',
        schemaVersion: SIPUS_SCHEMA_VERSION,
        autoSyncOnChange: payload.enableAutoSyncOnChange === true ? true : cfg.autoSyncOnChange,
        triggersInstalled: triggersOk,
        newRawHashes: newRawHashes,
        syncedAt: new Date().toISOString()
      };
      if (!skipMeta) {
        okRes.spreadsheetId = ss.getId();
        okRes.spreadsheetUrl = ss.getUrl();
        okRes.title = ss.getName();
      }
      return okRes;
    } finally {
      if (Date.now() - writeStartedMs > 10000) {
        cache.put('SIPUS_INTERNAL_WRITE', '1', 5);
      }
      if (hasPropUpdates) {
        propUpdates['SIPUS_LAST_INTERNAL_WRITE_MS'] = String(Date.now());
        props.setProperties(propUpdates, false);
      }
    }
  });
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    var props = PropertiesService.getScriptProperties();
    var allProps = props.getProperties();
    var cfg = checkSipusAuthWithProps_(p.token || '', allProps);
    var action = String(p.action || 'pull').toLowerCase();
    if (action === 'ping' || action === 'status') {
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var trig = ensureSipusAutoTriggers_(false);
      return jsonOut_({
        ok: true,
        schemaVersion: SIPUS_SCHEMA_VERSION,
        spreadsheetId: ss.getId(),
        spreadsheetUrl: ss.getUrl(),
        title: ss.getName(),
        appUrl: cfg.appUrl,
        autoSyncOnChange: cfg.autoSyncOnChange,
        triggersInstalled: trig.installed
      });
    }
    var tabs = String(p.tabs || '').split(',').map(function(s) { return s.trim(); }).filter(Boolean);
    return jsonOut_(readAllSipusTabs_(tabs, null, allProps, false));
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  var lock = null;
  var lockAcquired = false;
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var props = PropertiesService.getScriptProperties();
    var allProps = props.getProperties();
    var cfg = checkSipusAuthWithProps_(payload.token || '', allProps);
    var pendingPropUpdates = {};
    if (payload.appUrl) {
      var cleanedUrl = normalizePublicAppUrl_(payload.appUrl);
      if (cleanedUrl && allProps['SIPUS_APP_URL'] !== cleanedUrl) {
        pendingPropUpdates['SIPUS_APP_URL'] = cleanedUrl;
        allProps['SIPUS_APP_URL'] = cleanedUrl;
        cfg.appUrl = cleanedUrl;
      }
    }
    // Read-only actions never acquire ScriptLock so background polls cannot stall urgent writes.
    if (payload.action === 'pull') {
      if (Object.keys(pendingPropUpdates).length > 0) {
        props.setProperties(pendingPropUpdates, false);
      }
      return jsonOut_(readAllSipusTabs_(payload.tabs || [], payload.knownRawHashes || null, allProps, payload.skipMeta === true));
    }
    if (payload.action === 'ping') {
      if (Object.keys(pendingPropUpdates).length > 0) {
        props.setProperties(pendingPropUpdates, false);
      }
      var ss = SpreadsheetApp.getActiveSpreadsheet();
      var trigPing = ensureSipusAutoTriggers_(Boolean(payload.ensureTriggers));
      return jsonOut_({
        ok: true,
        schemaVersion: SIPUS_SCHEMA_VERSION,
        spreadsheetId: ss.getId(),
        spreadsheetUrl: ss.getUrl(),
        title: ss.getName(),
        appUrl: cfg.appUrl,
        autoSyncOnChange: cfg.autoSyncOnChange,
        triggersInstalled: trigPing.installed
      });
    }
    lock = LockService.getScriptLock();
    lock.waitLock(20000);
    lockAcquired = true;
    allProps = props.getProperties();
    if (payload.action === 'smart_push') {
      return jsonOut_(smartPushSipusPayload_(payload, props, allProps, pendingPropUpdates));
    }
    if (payload.action === 'set_auto_sync') {
      var nextVal = payload.enabled === false ? '0' : '1';
      if (allProps['SIPUS_AUTO_SYNC_ON_CHANGE'] !== nextVal) {
        pendingPropUpdates['SIPUS_AUTO_SYNC_ON_CHANGE'] = nextVal;
      }
      if (Object.keys(pendingPropUpdates).length > 0) {
        props.setProperties(pendingPropUpdates, false);
      }
      var trigSet = payload.enabled === false
        ? { installed: allProps['SIPUS_TRIGGERS_INSTALLED'] === '1' }
        : ensureSipusAutoTriggers_(false);
      return jsonOut_({
        ok: true,
        schemaVersion: SIPUS_SCHEMA_VERSION,
        autoSyncOnChange: nextVal !== '0',
        triggersInstalled: trigSet.installed
      });
    }
    if (payload.action === 'install_triggers') {
      if (Object.keys(pendingPropUpdates).length > 0) {
        props.setProperties(pendingPropUpdates, false);
      }
      var trigInstall = ensureSipusAutoTriggers_(true);
      return jsonOut_({
        ok: true,
        schemaVersion: SIPUS_SCHEMA_VERSION,
        autoSyncOnChange: cfg.autoSyncOnChange,
        triggersInstalled: trigInstall.installed,
        triggerError: trigInstall.error || ''
      });
    }
    return jsonOut_(writeSipusPayloadToSheet_(payload, props, allProps, pendingPropUpdates));
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    if (lockAcquired && lock) {
      lock.releaseLock();
    }
  }
}

// ============================================================================
// MENU & AUTO-SYNC REAL-TIME DARI SPREADSHEET -> WEBSITE SIPUS
// ============================================================================

function onOpen() {
  ensureSipusAutoTriggers_(false);
  try {
    var autoLabel = isAutoSyncOnChangeEnabled_()
      ? 'Jeda Auto-Sync Saat Perubahan'
      : 'Aktifkan Auto-Sync Saat Perubahan';
    SpreadsheetApp.getUi()
      .createMenu('SIPUS Perpustakaan')
      .addItem('Kirim Perubahan Sheet ke SIPUS Sekarang', 'sipusSyncPushToServer')
      .addItem('Tarik Data Terbaru dari SIPUS Sekarang', 'sipusSyncPullFromServer')
      .addSeparator()
      .addItem(autoLabel, 'toggleSipusAutoSync')
      .addItem('Pasang Trigger Auto-Sync Real-Time', 'installSipusAutoTriggers')
      .addItem('Atur URL Server SIPUS', 'configureSipusServerUrl')
      .addItem('Uji Koneksi ke Server SIPUS', 'testSipusConnection')
      .addToUi();
  } catch (_err) {
    // Abaikan jika dipanggil di luar konteks UI
  }
}

function notifySipusServer_(mode, meta) {
  var cfg = getSipusConfig_();
  if (!cfg.appUrl) {
    return { ok: false, skipped: true, reason: 'URL server SIPUS belum diatur.' };
  }
  if (isLoopbackAppUrl_(cfg.appUrl)) {
    return { ok: false, skipped: true, reason: 'URL server masih localhost; hubungkan dari domain publik/Vercel agar Spreadsheet dapat mengirim webhook.' };
  }

  // Use CacheService debounce instead of holding ScriptLock across UrlFetchApp.fetch(),
  // preventing self-deadlock when the SIPUS webhook calls back into doPost.
  var scriptCache = CacheService.getScriptCache();
  if (scriptCache.get('SIPUS_WEBHOOK_INFLIGHT') === '1') {
    return { ok: true, coalesced: true };
  }
  scriptCache.put('SIPUS_WEBHOOK_INFLIGHT', '1', 15);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var endpoint = cfg.appUrl + '/api/sheets/webhook';
    var body = {
      token: cfg.token,
      action: mode || 'sync',
      spreadsheetId: ss.getId(),
      changedSheet: (meta && meta.changedSheet) || ''
    };
    var options = {
      method: 'post',
      contentType: 'application/json',
      headers: {
        'X-Sipus-Sync-Token': cfg.token
      },
      payload: JSON.stringify(body),
      followRedirects: true,
      muteHttpExceptions: true
    };

    var res = UrlFetchApp.fetch(endpoint, options);
    var code = res.getResponseCode();
    if (code === 429 || code === 502 || code === 503 || code === 504) {
      Utilities.sleep(800);
      res = UrlFetchApp.fetch(endpoint, options);
      code = res.getResponseCode();
    }

    var text = res.getContentText() || '{}';
    if (String(text).trim().indexOf('<') === 0) {
      throw new Error('Server SIPUS mengembalikan halaman HTML (HTTP ' + code + '). Pastikan SIPUS_APP_URL benar.');
    }
    var json = {};
    try {
      json = JSON.parse(text);
    } catch (_e) {
      json = { ok: false, error: text };
    }
    if (code < 200 || code >= 300 || json.ok === false) {
      throw new Error(json.error || ('HTTP ' + code + ' saat menghubungi server SIPUS'));
    }
    return json;
  } finally {
    try {
      scriptCache.remove('SIPUS_WEBHOOK_INFLIGHT');
    } catch (_rmErr) {
      // Abaikan bila gagal membersihkan flag cache
    }
  }
}

function isSipusTabName_(sheetName) {
  var target = String(sheetName || '').trim().toLowerCase();
  if (!target) return false;
  for (var i = 0; i < SIPUS_TAB_NAMES.length; i++) {
    if (SIPUS_TAB_NAMES[i].toLowerCase() === target) return true;
  }
  return false;
}

function isRecentInternalWrite_() {
  if (CacheService.getScriptCache().get('SIPUS_INTERNAL_WRITE') === '1') return true;
  var props = PropertiesService.getScriptProperties();
  var lastMs = Number(props.getProperty('SIPUS_LAST_INTERNAL_WRITE_MS') || '0') || 0;
  return lastMs > 0 && (Date.now() - lastMs) < 1500;
}

function onSipusSheetEdit(e) {
  try {
    if (!isAutoSyncOnChangeEnabled_()) return;
    if (isRecentInternalWrite_()) return;
    var sheetName = e && e.range && e.range.getSheet ? e.range.getSheet().getName() : '';
    if (sheetName && !isSipusTabName_(sheetName)) return;
    notifySipusServer_('sync', { changedSheet: sheetName });
  } catch (err) {
    Logger.log('SIPUS onEdit sync error: ' + err);
  }
}

function onSipusSheetChange(e) {
  try {
    if (!isAutoSyncOnChangeEnabled_()) return;
    if (isRecentInternalWrite_()) return;
    var changeType = (e && e.changeType) || '';
    if (changeType === 'FORMAT') return;
    if (
      changeType === 'INSERT_ROW' ||
      changeType === 'REMOVE_ROW' ||
      changeType === 'EDIT' ||
      changeType === 'INSERT_COLUMN' ||
      changeType === 'REMOVE_COLUMN' ||
      changeType === 'OTHER'
    ) {
      notifySipusServer_('sync', { changedSheet: changeType });
    }
  } catch (err) {
    Logger.log('SIPUS onChange sync error: ' + err);
  }
}

function sipusScheduledSync() {
  try {
    if (!isAutoSyncOnChangeEnabled_()) return;
    notifySipusServer_('sync', { changedSheet: 'SCHEDULED' });
  } catch (err) {
    Logger.log('SIPUS scheduled sync error: ' + err);
  }
}

function toggleSipusAutoSync() {
  var props = PropertiesService.getScriptProperties();
  var nextVal = isAutoSyncOnChangeEnabled_() ? '0' : '1';
  props.setProperty('SIPUS_AUTO_SYNC_ON_CHANGE', nextVal);
  if (nextVal === '1') {
    ensureSipusAutoTriggers_(false);
  }
  onOpen();
  try {
    SpreadsheetApp.getUi().alert(
      'Status Auto-Sync Diperbarui',
      nextVal === '1'
        ? 'Auto-Sync saat ada perubahan sekarang AKTIF.'
        : 'Auto-Sync saat ada perubahan dijeda sementara.',
      SpreadsheetApp.getUi().ButtonSet.OK
    );
  } catch (_e) {
    // Abaikan di luar konteks UI
  }
}

function sipusSyncPushToServer() {
  var ui = SpreadsheetApp.getUi();
  try {
    var res = notifySipusServer_('sync', { changedSheet: 'MANUAL_MENU' });
    if (res.skipped) {
      ui.alert('SIPUS Perpustakaan', res.reason + '\\nJalankan "Atur URL Server SIPUS" atau hubungkan ulang dari SIPUS.', ui.ButtonSet.OK);
      return;
    }
    ui.alert(
      'Sinkronisasi Berhasil',
      'Perubahan Spreadsheet telah disinkronkan dengan SIPUS.\\nDiperbarui: ' +
        (res.updatedCount || 0) +
        ' | Ditambah: ' +
        (res.insertedCount || 0) +
        ' | Dihapus: ' +
        (res.deletedCount || 0),
      ui.ButtonSet.OK
    );
  } catch (err) {
    ui.alert('Gagal Sinkronisasi', String(err && err.message ? err.message : err), ui.ButtonSet.OK);
  }
}

function sipusSyncPullFromServer() {
  var ui = SpreadsheetApp.getUi();
  try {
    var res = notifySipusServer_('push', { changedSheet: 'MANUAL_MENU' });
    if (res.skipped) {
      ui.alert('SIPUS Perpustakaan', res.reason + '\\nJalankan "Atur URL Server SIPUS" atau hubungkan ulang dari SIPUS.', ui.ButtonSet.OK);
      return;
    }
    ui.alert('Data Diperbarui', 'Data terbaru dari website SIPUS berhasil dimuat ke seluruh tab Spreadsheet.', ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Gagal Tarik Data', String(err && err.message ? err.message : err), ui.ButtonSet.OK);
  }
}

function configureSipusServerUrl() {
  var ui = SpreadsheetApp.getUi();
  var cur = getSipusConfig_().appUrl;
  var resp = ui.prompt(
    'Atur URL Server SIPUS',
    'Masukkan alamat website SIPUS (contoh: https://katalogbuku.vercel.app):\\nSaat ini: ' + (cur || '(belum diatur)'),
    ui.ButtonSet.OK_CANCEL
  );
  if (resp.getSelectedButton() !== ui.Button.OK) return;
  var val = String(resp.getResponseText() || '').trim().replace(/\\/+$/, '');
  if (!/^https?:\\/\\//i.test(val)) {
    ui.alert('URL tidak valid', 'URL harus diawali https:// atau http://', ui.ButtonSet.OK);
    return;
  }
  saveSipusAppUrl_(val);
  ui.alert('Tersimpan', 'URL server SIPUS disimpan: ' + val, ui.ButtonSet.OK);
}

function testSipusConnection() {
  var ui = SpreadsheetApp.getUi();
  try {
    var res = notifySipusServer_('ping', { changedSheet: 'TEST_PING' });
    if (res.skipped) {
      ui.alert('Uji Koneksi SIPUS', res.reason, ui.ButtonSet.OK);
      return;
    }
    ui.alert('Koneksi Berhasil', 'Spreadsheet terhubung aktif ke server SIPUS (' + getSipusConfig_().appUrl + ').', ui.ButtonSet.OK);
  } catch (err) {
    ui.alert('Uji Koneksi Gagal', String(err && err.message ? err.message : err), ui.ButtonSet.OK);
  }
}

function ensureSipusAutoTriggers_(forceRecreate) {
  try {
    var scriptCache = CacheService.getScriptCache();
    if (!forceRecreate && scriptCache.get('SIPUS_TRIG_OK') === '1') {
      return { installed: true, error: '' };
    }
    var props = PropertiesService.getScriptProperties();
    var verifiedMs = Number(props.getProperty('SIPUS_TRIGGERS_VERIFIED_MS') || '0') || 0;
    if (!forceRecreate && props.getProperty('SIPUS_TRIGGERS_INSTALLED') === '1' && verifiedMs > 0 && (Date.now() - verifiedMs) < 1800000) {
      scriptCache.put('SIPUS_TRIG_OK', '1', 1800);
      return { installed: true, error: '' };
    }
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var triggers = ScriptApp.getProjectTriggers();
    var hasEdit = false;
    var hasChange = false;
    var hasTime = false;

    for (var i = 0; i < triggers.length; i++) {
      var fn = triggers[i].getHandlerFunction();
      if (fn === 'onSipusSheetEdit' || fn === 'onSipusSheetChange' || fn === 'sipusScheduledSync') {
        if (forceRecreate) {
          ScriptApp.deleteTrigger(triggers[i]);
        } else {
          if (fn === 'onSipusSheetEdit') hasEdit = true;
          if (fn === 'onSipusSheetChange') hasChange = true;
          if (fn === 'sipusScheduledSync') hasTime = true;
        }
      }
    }

    if (forceRecreate || !hasEdit) {
      ScriptApp.newTrigger('onSipusSheetEdit').forSpreadsheet(ss).onEdit().create();
    }
    if (forceRecreate || !hasChange) {
      ScriptApp.newTrigger('onSipusSheetChange').forSpreadsheet(ss).onChange().create();
    }
    if (forceRecreate || !hasTime) {
      ScriptApp.newTrigger('sipusScheduledSync').timeBased().everyMinutes(1).create();
    }
    props.setProperties({
      SIPUS_TRIGGERS_INSTALLED: '1',
      SIPUS_TRIGGERS_VERIFIED_MS: String(Date.now())
    }, false);
    scriptCache.put('SIPUS_TRIG_OK', '1', 1800);
    return { installed: true, error: '' };
  } catch (err) {
    return {
      installed: false,
      error: String(err && err.message ? err.message : err)
    };
  }
}

function installSipusAutoTriggers() {
  var res = ensureSipusAutoTriggers_(true);
  try {
    var ui = SpreadsheetApp.getUi();
    if (res.installed) {
      ui.alert(
        'Trigger Auto-Sync Aktif',
        'Trigger Edit, Perubahan Baris, dan Jadwal Berkala (1 menit) telah terpasang. Setiap perubahan akan langsung tersinkronisasi 2 arah dengan SIPUS.',
        ui.ButtonSet.OK
      );
    } else {
      ui.alert('Gagal Memasang Trigger', res.error || 'Izin Apps Script belum diberikan.', ui.ButtonSet.OK);
    }
  } catch (_e) {
    Logger.log('SIPUS triggers installed: ' + res.installed + ' ' + res.error);
  }
}`;
}

export async function resolveSyncTarget(
  db: DatabaseSync,
  oauthAccessToken?: string
): Promise<SyncTarget | null> {
  const prefMode = getSettingValue(db, 'sheets_sync_mode');
  const appsScriptUrl = getSettingValue(db, 'google_apps_script_url');
  const spreadsheetId = getSettingValue(db, 'google_spreadsheet_id');

  if (appsScriptUrl && prefMode !== 'oauth') {
    return {
      mode: 'apps_script',
      url: appsScriptUrl,
      token: getSettingValue(db, 'google_apps_script_token'),
      spreadsheetId,
      lockKey: spreadsheetId || appsScriptUrl,
    };
  }

  if (spreadsheetId) {
    const saToken = await getServiceAccountAccessToken();
    if (saToken && prefMode !== 'oauth') {
      return {
        mode: 'service_account',
        accessToken: saToken,
        spreadsheetId,
        lockKey: spreadsheetId,
      };
    }
    if (oauthAccessToken) {
      return {
        mode: 'oauth',
        accessToken: oauthAccessToken,
        spreadsheetId,
        lockKey: spreadsheetId,
      };
    }
  }

  return null;
}

const timedResumeTimers = new WeakMap<DatabaseSync, ReturnType<typeof setTimeout>>();
const autoResumeInFlightByDb = new WeakMap<DatabaseSync, Promise<unknown>>();

export function hasActiveStockOpnameSession(db: DatabaseSync): boolean {
  try {
    return Boolean(db.prepare("SELECT 1 FROM stock_opnames WHERE status != 'DISAHKAN' LIMIT 1").get());
  } catch {
    return false;
  }
}

export function cancelTimedAutoSyncResume(db: DatabaseSync) {
  const existing = timedResumeTimers.get(db);
  if (existing) {
    clearTimeout(existing);
    timedResumeTimers.delete(db);
  }
}

function runAutoResumeAfterPauseOnce(
  db: DatabaseSync,
  mode: SyncMode,
  actorUsername = 'auto-resume'
): Promise<unknown> {
  const existing = autoResumeInFlightByDb.get(db);
  if (existing) return existing;

  const task = (async () => {
    try {
      if (mode !== 'oauth' && hasPendingLocalChanges(db)) {
        await syncMutationToSheetsNow(db, actorUsername);
      }
      if (mode === 'apps_script') {
        await Promise.race([
          setAppsScriptAutoSyncRemote(db, true, actorUsername),
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
      }
    } catch {
      // Ignore transient/shutdown errors during background resume
    } finally {
      autoResumeInFlightByDb.delete(db);
    }
  })();

  autoResumeInFlightByDb.set(db, task);
  return task;
}

export function scheduleTimedAutoSyncResume(
  db: DatabaseSync,
  pausedUntilMs: number,
  actorUsername = 'auto-resume'
) {
  cancelTimedAutoSyncResume(db);
  if (!Number.isFinite(pausedUntilMs)) return;
  const delayMs = Math.max(50, pausedUntilMs - Date.now() + 50);
  const timer = setTimeout(() => {
    timedResumeTimers.delete(db);
    void (async () => {
      try {
        const st = getSheetsIntegrationStatus(db);
        const pending = autoResumeInFlightByDb.get(db);
        if (pending) {
          await pending;
          return;
        }
        if (st.connected && st.autoSync) {
          await runAutoResumeAfterPauseOnce(db, st.mode, actorUsername);
        }
      } catch {
        // Ignore if database already closed during shutdown/tests
      }
    })();
  }, delayMs);
  if (typeof timer.unref === 'function') {
    timer.unref();
  }
  timedResumeTimers.set(db, timer);
}

export function resolveEffectiveAutoSyncPause(db: DatabaseSync): {
  autoSyncEnabled: boolean;
  isTimedPause: boolean;
  pausedUntil: string;
  remainingSeconds: number;
  durationMinutes: number;
  reason: string;
  justExpired: boolean;
} {
  const autoSyncSetting = getSettingValue(db, 'google_sheets_auto_sync');
  const pausedUntilRaw = getSettingValue(db, 'google_sheets_auto_sync_paused_until');
  const reasonRaw = getSettingValue(db, 'google_sheets_auto_sync_pause_reason');
  const minutesRaw = getSettingValue(db, 'google_sheets_auto_sync_pause_minutes');

  if (pausedUntilRaw) {
    const pausedUntilMs = Date.parse(pausedUntilRaw);
    const now = Date.now();
    const isStockOpnamePause = !reasonRaw || reasonRaw === 'stock_opname';
    const stillInStockOpname = !isStockOpnamePause || hasActiveStockOpnameSession(db);
    if (Number.isFinite(pausedUntilMs) && pausedUntilMs > now && stillInStockOpname) {
      const remainingSeconds = Math.max(1, Math.ceil((pausedUntilMs - now) / 1000));
      const durationMinutes = Number(minutesRaw || 0) || Math.max(1, Math.ceil(remainingSeconds / 60));
      return {
        autoSyncEnabled: false,
        isTimedPause: true,
        pausedUntil: new Date(pausedUntilMs).toISOString(),
        remainingSeconds,
        durationMinutes,
        reason: reasonRaw || 'stock_opname',
        justExpired: false,
      };
    }

    // Timed pause expired or Stock Opname process already finished -> automatically clear pause and re-enable auto-sync
    cancelTimedAutoSyncResume(db);
    setSettingValue(db, 'google_sheets_auto_sync_paused_until', '', 'auto-resume');
    setSettingValue(db, 'google_sheets_auto_sync_pause_reason', '', 'auto-resume');
    setSettingValue(db, 'google_sheets_auto_sync_pause_minutes', '', 'auto-resume');
    if (autoSyncSetting === '0') {
      setSettingValue(db, 'google_sheets_auto_sync', '1', 'auto-resume');
    }
    return {
      autoSyncEnabled: true,
      isTimedPause: false,
      pausedUntil: '',
      remainingSeconds: 0,
      durationMinutes: 0,
      reason: '',
      justExpired: true,
    };
  }

  return {
    autoSyncEnabled: autoSyncSetting !== '0',
    isTimedPause: false,
    pausedUntil: '',
    remainingSeconds: 0,
    durationMinutes: 0,
    reason: autoSyncSetting === '0' ? reasonRaw || 'manual' : '',
    justExpired: false,
  };
}

export function setAutoSyncPauseState(
  db: DatabaseSync,
  options: {
    enabled: boolean;
    durationMinutes?: number | null;
    reason?: string;
    actorUsername: string;
  }
) {
  const actor = options.actorUsername || 'system';
  if (options.enabled) {
    cancelTimedAutoSyncResume(db);
    setSettingValue(db, 'google_sheets_auto_sync', '1', actor);
    setSettingValue(db, 'google_sheets_auto_sync_paused_until', '', actor);
    setSettingValue(db, 'google_sheets_auto_sync_pause_reason', '', actor);
    setSettingValue(db, 'google_sheets_auto_sync_pause_minutes', '', actor);
    return getSheetsIntegrationStatus(db);
  }

  const mins = Number(options.durationMinutes || 0);
  if (Number.isFinite(mins) && mins > 0) {
    const clampedMins = Math.min(240, Math.max(1, Math.round(mins)));
    const pausedUntilMs = Date.now() + clampedMins * 60_000;
    const pausedUntilIso = new Date(pausedUntilMs).toISOString();
    setSettingValue(db, 'google_sheets_auto_sync', '1', actor);
    setSettingValue(db, 'google_sheets_auto_sync_paused_until', pausedUntilIso, actor);
    setSettingValue(db, 'google_sheets_auto_sync_pause_minutes', String(clampedMins), actor);
    setSettingValue(db, 'google_sheets_auto_sync_pause_reason', 'stock_opname', actor);
    scheduleTimedAutoSyncResume(db, pausedUntilMs, actor);
  } else {
    cancelTimedAutoSyncResume(db);
    setSettingValue(db, 'google_sheets_auto_sync', '0', actor);
    setSettingValue(db, 'google_sheets_auto_sync_paused_until', '', actor);
    setSettingValue(db, 'google_sheets_auto_sync_pause_minutes', '', actor);
    setSettingValue(db, 'google_sheets_auto_sync_pause_reason', cleanStr(options.reason, 50) || 'manual', actor);
  }
  return getSheetsIntegrationStatus(db);
}

export type SheetsDispatchState = {
  connected: boolean;
  mode: SyncMode;
  requiresGoogleLogin: boolean;
  autoSync: boolean;
};

function resolveSyncModeFromSettings(vals: Record<string, string>): SyncMode {
  const appsScriptUrl = vals.google_apps_script_url || '';
  const spreadsheetId = vals.google_spreadsheet_id || '';
  const prefMode = (vals.sheets_sync_mode || '') as SyncMode | '';
  const hasServiceAccount = Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim());
  if (appsScriptUrl && prefMode !== 'oauth') return 'apps_script';
  if (spreadsheetId && hasServiceAccount && prefMode !== 'oauth') return 'service_account';
  if (spreadsheetId) return 'oauth';
  return 'none';
}

export function getSheetsDispatchState(db: DatabaseSync): SheetsDispatchState {
  const vals = getSettingValues(db, ['google_apps_script_url', 'google_spreadsheet_id', 'sheets_sync_mode']);
  const mode = resolveSyncModeFromSettings(vals);
  const connected = mode !== 'none';
  if (!connected) {
    return { connected: false, mode: 'none', requiresGoogleLogin: false, autoSync: false };
  }
  const pauseState = resolveEffectiveAutoSyncPause(db);
  if (pauseState.isTimedPause && pauseState.pausedUntil && !timedResumeTimers.has(db)) {
    scheduleTimedAutoSyncResume(db, Date.parse(pauseState.pausedUntil), 'auto-resume');
  }
  if (pauseState.justExpired) {
    void runAutoResumeAfterPauseOnce(db, mode, 'auto-resume');
  }
  return {
    connected: true,
    mode,
    requiresGoogleLogin: mode === 'oauth',
    autoSync: pauseState.autoSyncEnabled,
  };
}

export function getSheetsIntegrationStatus(db: DatabaseSync) {
  const vals = getSettingValues(db, [
    'google_apps_script_url',
    'google_spreadsheet_id',
    'google_spreadsheet_url',
    'google_spreadsheet_title',
    'sheets_sync_mode',
    'google_sheets_last_sync_at',
    'google_sheets_last_error',
    'google_sheets_pull_seq',
    'google_apps_script_triggers_ok',
    'google_apps_script_schema_version',
  ]);
  const appsScriptUrl = vals.google_apps_script_url || '';
  const spreadsheetId = vals.google_spreadsheet_id || '';
  const spreadsheetUrl = vals.google_spreadsheet_url || '';
  const spreadsheetTitle = vals.google_spreadsheet_title || '';
  const hasServiceAccount = Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim());
  const mode = resolveSyncModeFromSettings(vals);

  const connected = mode !== 'none';
  const requiresGoogleLogin = mode === 'oauth';
  const pauseState = connected
    ? resolveEffectiveAutoSyncPause(db)
    : {
        autoSyncEnabled: false,
        isTimedPause: false,
        pausedUntil: '',
        remainingSeconds: 0,
        durationMinutes: 0,
        reason: '',
        justExpired: false,
      };
  if (connected && pauseState.isTimedPause && pauseState.pausedUntil && !timedResumeTimers.has(db)) {
    scheduleTimedAutoSyncResume(db, Date.parse(pauseState.pausedUntil), 'auto-resume');
  }
  if (connected && pauseState.justExpired) {
    void runAutoResumeAfterPauseOnce(db, mode, 'auto-resume');
  }

  const autoSync = connected ? pauseState.autoSyncEnabled : false;
  const lastSyncAt = vals.google_sheets_last_sync_at || '';
  const lastError = vals.google_sheets_last_error || '';
  const pullSeq = Number(vals.google_sheets_pull_seq || 0);
  const dirty = connected && getCachedPendingLocalChangesForStatus(db);
  const triggersInstalled = mode === 'apps_script' ? vals.google_apps_script_triggers_ok === '1' : false;
  const appsScriptSchemaVersion = mode === 'apps_script' ? vals.google_apps_script_schema_version || '' : '';
  const scriptUpdateAvailable =
    mode === 'apps_script' && appsScriptSchemaVersion !== LATEST_APPS_SCRIPT_SCHEMA_VERSION;

  return {
    connected,
    mode,
    requiresGoogleLogin,
    hasServiceAccount,
    appsScriptUrl,
    appsScriptSchemaVersion,
    latestAppsScriptSchemaVersion: LATEST_APPS_SCRIPT_SCHEMA_VERSION,
    scriptUpdateAvailable,
    spreadsheetId,
    spreadsheetUrl,
    spreadsheetTitle,
    autoSync,
    autoSyncPaused: connected && !autoSync,
    autoSyncPausedUntil: pauseState.pausedUntil,
    autoSyncPauseRemainingSeconds: pauseState.remainingSeconds,
    autoSyncPauseDurationMinutes: pauseState.durationMinutes,
    autoSyncPauseReason: pauseState.reason,
    triggersInstalled,
    lastSyncAt,
    lastError,
    pullSeq,
    dirty,
  };
}

function getCachedPendingLocalChangesForStatus(db: DatabaseSync): boolean {
  if (getSettingValue(db, 'google_sheets_dirty') === '1') return true;
  const lastHash = getSettingValue(db, 'google_sheets_last_hash');
  if (!lastHash) return false;
  const cached = statusDirtyCheckCache.get(db);
  const now = Date.now();
  if (cached && cached.lastHash === lastHash && now - cached.checkedAt < 15_000) {
    return cached.dirty;
  }
  const currentHash = computeSnapshotHash(buildExportPayloads(db));
  const dirty = currentHash !== lastHash;
  statusDirtyCheckCache.set(db, { lastHash, checkedAt: now, dirty });
  return dirty;
}

export function hasPendingLocalChanges(db: DatabaseSync): boolean {
  if (getSettingValue(db, 'google_sheets_dirty') === '1') return true;
  const lastHash = getSettingValue(db, 'google_sheets_last_hash');
  if (!lastHash) return false;
  const currentHash = computeSnapshotHash(buildExportPayloads(db));
  statusDirtyCheckCache.set(db, { lastHash, checkedAt: Date.now(), dirty: currentHash !== lastHash });
  return currentHash !== lastHash;
}

// Unified per-spreadsheet mutex queue so push and pull never race each other
const sheetQueues = new Map<string, Promise<unknown>>();
const verifiedTabsCache = new Map<string, number>();

function runWithSheetLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const prev = sheetQueues.get(lockKey) || Promise.resolve();
  const next = prev.catch(() => {}).then(task);
  const cleanup = next.then(
    () => undefined,
    () => undefined
  );
  sheetQueues.set(lockKey, cleanup);
  return next;
}

function normalizeSheetMatrix(rows: unknown[][] | undefined): string[][] {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  return rows
    .map((row) => {
      if (!Array.isArray(row)) return [];
      const normalized = row.map((cell) => String(cell ?? '').trim());
      while (normalized.length > 0 && normalized[normalized.length - 1] === '') {
        normalized.pop();
      }
      return normalized;
    })
    .filter((row, idx) => idx === 0 || row.length > 0);
}

function areSheetMatricesEqual(a: unknown[][] | undefined, b: unknown[][] | undefined): boolean {
  const na = normalizeSheetMatrix(a);
  const nb = normalizeSheetMatrix(b);
  if (na.length !== nb.length) return false;
  for (let i = 0; i < na.length; i++) {
    const ra = na[i];
    const rb = nb[i];
    if (ra.length !== rb.length) return false;
    for (let j = 0; j < ra.length; j++) {
      if (ra[j] !== rb[j]) return false;
    }
  }
  return true;
}

type TabRowPatch = {
  prevRows: number;
  totalRows: number;
  totalCols: number;
  ranges: Array<{ startRow: number; rows: string[][] }>;
};

function buildTabRowPatch(
  prevRawRows: unknown[][] | undefined,
  nextRows: Array<Array<string | number>>
): TabRowPatch | null {
  if (!Array.isArray(prevRawRows) || prevRawRows.length === 0 || !Array.isArray(nextRows) || nextRows.length === 0) {
    return null;
  }
  const header = nextRows[0];
  if (!Array.isArray(header) || header.length === 0) return null;
  const totalCols = header.length;
  const prevRows = prevRawRows.length;
  const totalRows = nextRows.length;
  if (!Array.isArray(prevRawRows[0]) || prevRawRows[0].length !== totalCols) return null;

  for (let c = 0; c < totalCols; c++) {
    const a = prevRawRows[0][c] === null || prevRawRows[0][c] === undefined ? '' : String(prevRawRows[0][c]);
    const b = header[c] === null || header[c] === undefined ? '' : String(header[c]);
    if (a !== b) return null;
  }

  const maxChanged = Math.max(12, Math.floor(Math.max(prevRows, totalRows) * 0.25));
  const maxRanges = 12;
  const ranges: Array<{ startRow: number; rows: string[][] }> = [];
  let changedCount = 0;
  let currentStart = -1;
  let currentRows: string[][] = [];

  for (let r = 1; r < totalRows; r++) {
    const nextRow = nextRows[r] || [];
    const strRow: string[] = new Array(totalCols);
    for (let c = 0; c < totalCols; c++) {
      const v = nextRow[c];
      strRow[c] = v === null || v === undefined ? '' : String(v);
    }
    let same = false;
    if (r < prevRows) {
      const prevRow = prevRawRows[r];
      if (!Array.isArray(prevRow) || prevRow.length !== totalCols) return null;
      same = true;
      for (let c = 0; c < totalCols; c++) {
        const pv = prevRow[c] === null || prevRow[c] === undefined ? '' : String(prevRow[c]);
        if (pv !== strRow[c]) {
          same = false;
          break;
        }
      }
    }
    if (!same) {
      changedCount++;
      if (changedCount > maxChanged) return null;
      if (currentStart === -1) {
        currentStart = r + 1;
        currentRows = [strRow];
      } else {
        currentRows.push(strRow);
      }
    } else if (currentStart !== -1) {
      ranges.push({ startRow: currentStart, rows: currentRows });
      if (ranges.length > maxRanges) return null;
      currentStart = -1;
      currentRows = [];
    }
  }
  if (currentStart !== -1) {
    ranges.push({ startRow: currentStart, rows: currentRows });
    if (ranges.length > maxRanges) return null;
  }
  for (let r = totalRows; r < prevRows; r++) {
    const prevRow = prevRawRows[r];
    if (!Array.isArray(prevRow) || prevRow.length !== totalCols) return null;
  }
  if (ranges.length === 0 && totalRows === prevRows) {
    return null;
  }
  return { prevRows, totalRows, totalCols, ranges };
}

function computeNormalizedSheetHashFromPayloads(payloads: SnapshotPayloads): string {
  const normalized = SIPUS_SHEET_TABS.map((tab) => normalizeSheetMatrix(payloads[tab]));
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function computeNormalizedSheetHashFromValueRanges(
  valueRanges: Array<{ range?: string; values?: unknown[][] }>
): string {
  const rangeLookup = new Map<string, unknown[][]>();
  for (const vr of valueRanges) {
    const tabKey = String(vr.range || '').split('!')[0].replace(/^'|'$/g, '').trim();
    if (tabKey) {
      rangeLookup.set(tabKey.toLowerCase(), vr.values || []);
    }
  }
  const normalized = SIPUS_SHEET_TABS.map((tab, idx) => {
    const rawVals =
      rangeLookup.get(tab.toLowerCase()) ??
      (rangeLookup.size === 0 ? valueRanges[idx]?.values : undefined);
    return normalizeSheetMatrix(rawVals);
  });
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function getNonLoopbackPublicAppUrl(db: DatabaseSync): string {
  const storedPublicUrl = getSettingValue(db, 'sipus_public_app_url');
  const onVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const storedIsOldCloudRunOnVercel = onVercel && storedPublicUrl.includes('.run.app');
  const candidates = [
    ...(storedIsOldCloudRunOnVercel ? [] : [storedPublicUrl]),
    process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}` : '',
    process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL.trim()}` : '',
    String(process.env.APP_URL || '').trim(),
    ...(storedIsOldCloudRunOnVercel ? [storedPublicUrl] : []),
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const host = parsed.hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]') {
        continue;
      }
      return parsed.origin.replace(/\/+$/, '');
    } catch {
      // ignore invalid URL
    }
  }
  return '';
}

type PushTargetOptions = {
  prebuiltPayloads?: SnapshotPayloads;
  currentSheetValueRanges?: Array<{ range?: string; values?: unknown[][] }>;
  forceFull?: boolean;
  enableAutoSyncOnChange?: boolean;
};

async function pushTargetUnlocked(
  db: DatabaseSync,
  target: SyncTarget,
  options?: PushTargetOptions
): Promise<{
  syncedAt: string;
  rowCounts: Record<string, number>;
  pushedTabs: SipusTabName[];
  inlineEnabledAutoSync?: boolean;
}> {
  const payloads = options?.prebuiltPayloads ?? buildExportPayloads(db);

  let tabsToPush: SipusTabName[] = [...SIPUS_SHEET_TABS];
  let missingTabInSheet = false;
  const sheetLookup = new Map<string, unknown[][]>();
  if (
    !options?.forceFull &&
    Array.isArray(options?.currentSheetValueRanges) &&
    options.currentSheetValueRanges.length > 0
  ) {
    for (const vr of options.currentSheetValueRanges) {
      const tabKey = String(vr.range || '').split('!')[0].replace(/^'|'$/g, '').trim();
      if (tabKey) {
        sheetLookup.set(tabKey.toLowerCase(), vr.values || []);
      }
    }
    if (sheetLookup.size > 0) {
      const changedTabs: SipusTabName[] = [];
      for (const tab of SIPUS_SHEET_TABS) {
        const sheetRows = sheetLookup.get(tab.toLowerCase());
        if (sheetRows === undefined) {
          missingTabInSheet = true;
          changedTabs.push(tab);
          continue;
        }
        if (!areSheetMatricesEqual(sheetRows, payloads[tab])) {
          changedTabs.push(tab);
        }
      }
      tabsToPush = changedTabs;
    }
  }

  let inlineEnabledAutoSync = false;
  let pendingRawCacheUpdate: {
    tabs: SipusTabName[];
    partialData: Partial<Record<SipusTabName, Array<Array<string | number>>>>;
    newRawHashes: unknown;
  } | null = null;

  try {
    if (tabsToPush.length > 0) {
      if (target.mode === 'apps_script') {
        const appUrl = getNonLoopbackPublicAppUrl(db);
        const partialData: Partial<Record<SipusTabName, Array<Array<string | number>>>> = {};
        for (const tab of tabsToPush) {
          partialData[tab] = payloads[tab];
        }

        const metaVals = !options?.forceFull
          ? getSettingValues(db, [
              'google_apps_script_schema_version',
              'google_spreadsheet_id',
              'google_spreadsheet_url',
            ])
          : {};
        const remoteSchemaVersion = metaVals.google_apps_script_schema_version || '';
        const remoteGasNum = parseGasSchemaVersion(remoteSchemaVersion);

        let pushedViaSmartPatch = false;
        if (!options?.forceFull && remoteGasNum >= 4 && !missingTabInSheet) {
          const rawCache = loadRawTabCache(db);
          const knownRawHashes: Record<string, string> = {};
          let allTabsReady = true;
          for (const tab of tabsToPush) {
            if (rawCache.hashes[tab] && Array.isArray(rawCache.values[tab])) {
              knownRawHashes[tab] = rawCache.hashes[tab];
            } else {
              allTabsReady = false;
              break;
            }
          }
          if (allTabsReady) {
            const patchData: Partial<Record<SipusTabName, Array<Array<string | number>>>> = {};
            const patches: Partial<Record<SipusTabName, TabRowPatch>> = {};
            for (const tab of tabsToPush) {
              const patch = buildTabRowPatch(rawCache.values[tab], payloads[tab]);
              if (patch) {
                patches[tab] = patch;
              } else {
                patchData[tab] = payloads[tab];
              }
            }
            const skipMeta = Boolean(metaVals.google_spreadsheet_id && metaVals.google_spreadsheet_url);
            const smartRes = await appsScriptFetch(target.url, {
              action: 'smart_push',
              schemaVersion: remoteSchemaVersion,
              token: target.token,
              ...(appUrl ? { appUrl } : {}),
              ...(options?.enableAutoSyncOnChange ? { enableAutoSyncOnChange: true } : {}),
              ...(skipMeta ? { skipMeta: true } : {}),
              tabs: tabsToPush,
              knownRawHashes,
              ...(Object.keys(patchData).length > 0 ? { data: patchData } : {}),
              ...(Object.keys(patches).length > 0 ? { patches } : {}),
            });
            applyAppsScriptMetadata(db, smartRes);
            if (smartRes.mode === 'pushed') {
              if (options?.enableAutoSyncOnChange && smartRes.autoSyncOnChange === true) {
                inlineEnabledAutoSync = true;
              }
              pendingRawCacheUpdate = { tabs: tabsToPush, partialData, newRawHashes: smartRes.newRawHashes };
              pushedViaSmartPatch = true;
            }
          }
        }

        if (!pushedViaSmartPatch) {
          const res = await appsScriptFetch(target.url, {
            action: 'push',
            schemaVersion: LATEST_APPS_SCRIPT_SCHEMA_VERSION,
            token: target.token,
            ...(appUrl ? { appUrl } : {}),
            ...(options?.enableAutoSyncOnChange ? { enableAutoSyncOnChange: true } : {}),
            data: partialData,
          });
          applyAppsScriptMetadata(db, res);
          if (options?.enableAutoSyncOnChange && res.autoSyncOnChange === true) {
            inlineEnabledAutoSync = true;
          }
          pendingRawCacheUpdate = { tabs: tabsToPush, partialData, newRawHashes: res.newRawHashes };
        }
      } else {
        const lastVerified = verifiedTabsCache.get(target.spreadsheetId) || 0;
        if (missingTabInSheet || Date.now() - lastVerified > 10 * 60_000) {
          await ensureSipusTabs(target.accessToken, target.spreadsheetId);
          verifiedTabsCache.set(target.spreadsheetId, Date.now());
        }

        const tabsToClear =
          options?.forceFull || missingTabInSheet || sheetLookup.size === 0
            ? tabsToPush
            : tabsToPush.filter((tab) => {
                const prevRows = sheetLookup.get(tab.toLowerCase());
                if (!prevRows) return true;
                const nextRows = payloads[tab] || [];
                if (prevRows.length > nextRows.length) return true;
                const nextCols = nextRows[0]?.length || 0;
                for (let r = 0; r < prevRows.length; r++) {
                  if (Array.isArray(prevRows[r]) && prevRows[r].length > nextCols) return true;
                }
                return false;
              });

        if (tabsToClear.length > 0) {
          await sheetsFetch(
            `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values:batchClear`,
            target.accessToken,
            {
              method: 'POST',
              body: JSON.stringify({
                ranges: tabsToClear.map((t) => `${t}!A:Z`),
              }),
            }
          );
        }

        const data = tabsToPush.map((tab) => ({
          range: `${tab}!A1`,
          majorDimension: 'ROWS',
          values: payloads[tab],
        }));

        await sheetsFetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values:batchUpdate`,
          target.accessToken,
          {
            method: 'POST',
            body: JSON.stringify({
              valueInputOption: 'RAW',
              data,
            }),
          }
        );
      }
    }
  } catch (err) {
    if (target.mode !== 'apps_script') {
      verifiedTabsCache.delete(target.spreadsheetId);
    }
    const msg = err instanceof Error ? err.message : 'Gagal mengirim ke Google Sheets';
    setSettingValuesBatch(db, [
      ['google_sheets_last_error', msg.slice(0, 300)],
      ['google_sheets_dirty', '1'],
    ]);
    throw err;
  }

  const syncedAt = new Date().toISOString();
  const snapshotHash = computeSnapshotHash(payloads);
  const pushedValuesHash = computeNormalizedSheetHashFromPayloads(payloads);
  withImmediateTransaction(db, () => {
    if (pendingRawCacheUpdate) {
      updateRawTabCacheAfterPush(
        db,
        pendingRawCacheUpdate.tabs,
        pendingRawCacheUpdate.partialData,
        pendingRawCacheUpdate.newRawHashes
      );
    }
    setSettingValue(db, 'google_sheets_last_sync_at', syncedAt);
    setSettingValue(db, 'google_sheets_last_hash', snapshotHash);
    setSettingValue(db, 'google_sheets_last_pull_hash', pushedValuesHash);
    setSettingValue(db, 'google_sheets_dirty', '0');
    setSettingValue(db, 'google_sheets_last_error', '');
    saveSyncedSnapshot(db, payloads);
  });

  const rowCounts: Record<string, number> = {};
  for (const t of SIPUS_SHEET_TABS) {
    rowCounts[t] = Math.max(0, payloads[t].length - 1);
  }
  return { syncedAt, rowCounts, pushedTabs: tabsToPush, inlineEnabledAutoSync };
}

export function pushDatabaseToSheets(
  db: DatabaseSync,
  accessToken: string,
  spreadsheetId: string
): Promise<{ syncedAt: string; rowCounts: Record<string, number> }> {
  return runWithSheetLock(spreadsheetId, () =>
    pushTargetUnlocked(
      db,
      {
        mode: 'oauth',
        accessToken,
        spreadsheetId,
        lockKey: spreadsheetId,
      },
      { forceFull: true }
    )
  );
}

export async function pushDatabaseToSheetsAuto(
  db: DatabaseSync,
  oauthAccessToken?: string
): Promise<{ syncedAt: string; rowCounts: Record<string, number> }> {
  const target = await resolveSyncTarget(db, oauthAccessToken);
  if (!target) {
    throw new Error('Sinkronisasi Spreadsheet belum terkonfigurasi atau sesi Google belum aktif.');
  }
  return runWithSheetLock(target.lockKey, () => pushTargetUnlocked(db, target, { forceFull: true }));
}

function mapRowsToObjects(values: unknown[][] | undefined, expectedHeaders: string[]): Array<Record<string, string>> {
  if (!Array.isArray(values) || values.length < 2) return [];
  const headerRow = values[0].map((h) => String(h ?? '').trim());
  const colCount = Math.max(headerRow.length, expectedHeaders.length);
  const out: Array<Record<string, string>> = [];
  for (let i = 1; i < values.length; i++) {
    const raw = values[i];
    if (!Array.isArray(raw) || raw.every((c) => String(c ?? '').trim() === '')) continue;
    const obj: Record<string, string> = {};
    for (let colIdx = 0; colIdx < colCount; colIdx++) {
      const hName = headerRow[colIdx] || expectedHeaders[colIdx];
      if (!hName) continue;
      obj[hName] = raw[colIdx] !== undefined && raw[colIdx] !== null ? String(raw[colIdx]).trim() : '';
    }
    out.push(obj);
  }
  return out;
}

const LATEST_APPS_SCRIPT_SCHEMA_VERSION = '2026.12-GAS5';

function parseGasSchemaVersion(version: string): number {
  const m = String(version || '').match(/-GAS(\d+)$/i);
  return m ? Number(m[1]) || 0 : 0;
}

const CANONICAL_TAB_BY_LOWER = new Map<string, SipusTabName>(
  SIPUS_SHEET_TABS.map((t) => [t.toLowerCase(), t])
);

function applyAppsScriptMetadata(db: DatabaseSync, res: Record<string, any>) {
  const candidates: Array<[string, string]> = [];
  if (res.spreadsheetId) candidates.push(['google_spreadsheet_id', String(res.spreadsheetId)]);
  if (res.spreadsheetUrl) candidates.push(['google_spreadsheet_url', String(res.spreadsheetUrl)]);
  if (res.title) candidates.push(['google_spreadsheet_title', String(res.title)]);
  if (typeof res.triggersInstalled === 'boolean') {
    candidates.push(['google_apps_script_triggers_ok', res.triggersInstalled ? '1' : '0']);
  }
  if (res.schemaVersion) {
    candidates.push(['google_apps_script_schema_version', String(res.schemaVersion)]);
  }
  if (candidates.length === 0) return;
  const current = getSettingValues(
    db,
    candidates.map(([k]) => k)
  );
  const changed = candidates.filter(([k, v]) => (current[k] || '') !== v);
  if (changed.length > 0) {
    setSettingValuesBatch(db, changed, 'sheets-sync');
  }
}

function updateRawTabCacheAfterPush(
  db: DatabaseSync,
  tabsToPush: SipusTabName[],
  partialData: Partial<Record<SipusTabName, Array<Array<string | number>>>>,
  newRawHashes: unknown
) {
  if (newRawHashes && typeof newRawHashes === 'object') {
    const hashMap = newRawHashes as Record<string, unknown>;
    const rawCache = loadRawTabCache(db);
    const toInvalidate: SipusTabName[] = [];
    for (const tab of tabsToPush) {
      const nextHash = hashMap[tab];
      if (typeof nextHash === 'string' && nextHash) {
        rawCache.hashes[tab] = nextHash;
        rawCache.values[tab] = (partialData[tab] || []).map((row) =>
          row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))
        );
      } else {
        toInvalidate.push(tab);
      }
    }
    saveRawTabCache(db, rawCache);
    if (toInvalidate.length > 0) {
      invalidateRawTabCacheTabs(db, toInvalidate);
    }
  } else {
    invalidateRawTabCacheTabs(db, tabsToPush);
  }
}

function hydrateAppsScriptValueRanges(
  db: DatabaseSync,
  batchRes: any,
  activeCache: RawTabCache
): { missingCachedEntry: boolean } {
  const vrs = Array.isArray(batchRes?.valueRanges) ? (batchRes.valueRanges as Array<any>) : [];
  let cacheUpdated = false;
  let missingCachedEntry = false;

  for (const vr of vrs) {
    const tabKey = String(vr?.range || '').split('!')[0].replace(/^'|'$/g, '').trim();
    const canonTab = tabKey ? CANONICAL_TAB_BY_LOWER.get(tabKey.toLowerCase()) : undefined;
    if (!canonTab) continue;
    if (vr.unchanged === true) {
      if (Array.isArray(activeCache.values[canonTab])) {
        vr.values = activeCache.values[canonTab];
        if (vr.rawHash && activeCache.hashes[canonTab] !== String(vr.rawHash)) {
          activeCache.hashes[canonTab] = String(vr.rawHash);
          cacheUpdated = true;
        }
      } else {
        missingCachedEntry = true;
      }
    } else if (Array.isArray(vr.values)) {
      const nextHash = String(vr.rawHash || computeRawMatrixSha256(vr.values));
      if (activeCache.hashes[canonTab] !== nextHash) {
        activeCache.hashes[canonTab] = nextHash;
        activeCache.values[canonTab] = vr.values;
        cacheUpdated = true;
      }
    }
  }

  if (cacheUpdated && !missingCachedEntry) {
    saveRawTabCache(db, activeCache);
  }
  return { missingCachedEntry };
}

async function fetchSheetBatchValues(
  db: DatabaseSync,
  target: SyncTarget,
  options?: { bypassRawCache?: boolean; tabs?: SipusTabName[] }
): Promise<any> {
  const requestedTabs =
    Array.isArray(options?.tabs) && options.tabs.length > 0 ? options.tabs : [...SIPUS_SHEET_TABS];
  let batchRes: any;
  if (target.mode === 'apps_script') {
    const appUrl = getNonLoopbackPublicAppUrl(db);
    const rawCache = !options?.bypassRawCache ? loadRawTabCache(db) : null;
    const knownRawHashes: Record<string, string> = {};
    if (rawCache) {
      for (const tab of requestedTabs) {
        if (rawCache.hashes[tab] && Array.isArray(rawCache.values[tab])) {
          knownRawHashes[tab] = rawCache.hashes[tab];
        }
      }
    }
    batchRes = await appsScriptFetch(target.url, {
      action: 'pull',
      token: target.token,
      ...(appUrl ? { appUrl } : {}),
      tabs: requestedTabs,
      ...(Object.keys(knownRawHashes).length > 0 ? { knownRawHashes } : {}),
    });
    applyAppsScriptMetadata(db, batchRes);

    const activeCache = rawCache ?? loadRawTabCache(db);
    const { missingCachedEntry } = hydrateAppsScriptValueRanges(db, batchRes, activeCache);

    if (missingCachedEntry && !options?.bypassRawCache) {
      return fetchSheetBatchValues(db, target, { bypassRawCache: true, tabs: requestedTabs });
    }
  } else {
    const rangesParam = requestedTabs.map((t) => `ranges=${encodeURIComponent(`${t}!A:Z`)}`).join('&');
    batchRes = await sheetsFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${target.spreadsheetId}/values:batchGet?${rangesParam}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,
      target.accessToken
    );
  }
  return batchRes;
}

function makeSnapshotRowKey(tab: SipusTabName, row: Array<string | number>): string {
  if (tab === 'Master_Kelas_Rak_Kategori') {
    return `${String(row[0] ?? '').trim().toUpperCase()}|${String(row[1] ?? '').trim().toUpperCase()}`;
  }
  if (tab === 'Rekap_Stock_Opname') {
    return `${String(row[0] ?? '').trim().toUpperCase()}|${String(row[1] ?? '').trim().toUpperCase()}`;
  }
  return String(row[0] ?? '').trim();
}

function buildLocalDiffKeySets(
  baseSnapshot: SnapshotPayloads | null | undefined,
  currentPayloads: SnapshotPayloads | null | undefined
): {
  edited: Record<SipusTabName, Set<string>>;
  added: Record<SipusTabName, Set<string>>;
  deleted: Record<SipusTabName, Set<string>>;
  baseKeys: Record<SipusTabName, Set<string>>;
  missingTabsInBase: Set<SipusTabName>;
} {
  const edited = {} as Record<SipusTabName, Set<string>>;
  const added = {} as Record<SipusTabName, Set<string>>;
  const deleted = {} as Record<SipusTabName, Set<string>>;
  const baseKeys = {} as Record<SipusTabName, Set<string>>;
  const missingTabsInBase = new Set<SipusTabName>();
  for (const tab of SIPUS_SHEET_TABS) {
    edited[tab] = new Set<string>();
    added[tab] = new Set<string>();
    deleted[tab] = new Set<string>();
    baseKeys[tab] = new Set<string>();
    if (!baseSnapshot) continue;
    const hasTabInBase = Object.prototype.hasOwnProperty.call(baseSnapshot, tab);
    if (!hasTabInBase) {
      missingTabsInBase.add(tab);
      continue;
    }
    const baseRows = baseSnapshot[tab] || [];
    const baseMap = new Map<string, string>();
    for (let i = 1; i < baseRows.length; i++) {
      const k = makeSnapshotRowKey(tab, baseRows[i]);
      if (k) {
        baseKeys[tab].add(k);
        baseMap.set(k, JSON.stringify(baseRows[i]));
      }
    }
    if (!currentPayloads) continue;
    const curRows = currentPayloads[tab] || [];
    const curKeys = new Set<string>();
    for (let i = 1; i < curRows.length; i++) {
      const k = makeSnapshotRowKey(tab, curRows[i]);
      if (!k) continue;
      curKeys.add(k);
      const prevStr = baseMap.get(k);
      if (prevStr === undefined) {
        added[tab].add(k);
      } else if (prevStr !== JSON.stringify(curRows[i])) {
        edited[tab].add(k);
      }
    }
    for (const bk of baseKeys[tab]) {
      if (!curKeys.has(bk)) {
        deleted[tab].add(bk);
      }
    }
  }
  return { edited, added, deleted, baseKeys, missingTabsInBase };
}

async function pullTargetUnlocked(
  db: DatabaseSync,
  target: SyncTarget,
  actorUsername: string,
  options?: {
    preFetchedBatch?: any;
    baseSnapshot?: SnapshotPayloads | null;
    currentLocalPayloads?: SnapshotPayloads | null;
    skipPushBack?: boolean;
    hasPendingLocal?: boolean;
    isInitialConnectPull?: boolean;
  }
): Promise<{ changed: boolean; updatedCount: number; insertedCount: number; deletedCount: number; syncedAt: string }> {
  const batchRes = options?.preFetchedBatch ?? (await fetchSheetBatchValues(db, target));

  const valueRanges: Array<{ range: string; values?: unknown[][] }> = batchRes.valueRanges || [];
  const rawHash = computeNormalizedSheetHashFromValueRanges(valueRanges);

  const dirtyFlag = getSettingValue(db, 'google_sheets_dirty') === '1';
  const hasMissingTabInBase = Boolean(
    options?.baseSnapshot &&
      SIPUS_SHEET_TABS.some((t) => !Object.prototype.hasOwnProperty.call(options.baseSnapshot, t))
  );

  const lastPullHash = getSettingValue(db, 'google_sheets_last_pull_hash');
  if (!options?.isInitialConnectPull && lastPullHash === rawHash && !(hasMissingTabInBase && !dirtyFlag)) {
    setSettingValue(db, 'google_sheets_last_error', '');
    return { changed: false, updatedCount: 0, insertedCount: 0, deletedCount: 0, syncedAt: new Date().toISOString() };
  }

  const pendingLocal = options?.hasPendingLocal ?? Boolean(options?.currentLocalPayloads);
  const localDiff = buildLocalDiffKeySets(options?.baseSnapshot, options?.currentLocalPayloads);
  const locallyEdited = localDiff.edited;
  const locallyDeleted = localDiff.deleted;

  const rangeLookup = new Map<string, unknown[][]>();
  for (const vr of valueRanges) {
    const tabKey = String(vr.range || '').split('!')[0].replace(/^'|'$/g, '').trim();
    if (tabKey) {
      rangeLookup.set(tabKey.toLowerCase(), vr.values || []);
    }
  }

  const sheetMap: Partial<Record<SipusTabName, Array<Record<string, string>>>> = {};
  const validHeaderTabs = new Set<SipusTabName>();
  SIPUS_SHEET_TABS.forEach((tab, idx) => {
    const rawVals =
      rangeLookup.get(tab.toLowerCase()) ??
      (rangeLookup.size === 0 ? valueRanges[idx]?.values : undefined);
    if (Array.isArray(rawVals) && rawVals.length >= 1 && Array.isArray(rawVals[0])) {
      const firstHeader = String(rawVals[0][0] ?? '').trim().toLowerCase();
      if (firstHeader && firstHeader === TAB_HEADERS[tab][0].toLowerCase()) {
        validHeaderTabs.add(tab);
      }
    }
    sheetMap[tab] = mapRowsToObjects(rawVals, TAB_HEADERS[tab]);
  });

  const shouldDeleteMissingKey = (tab: SipusTabName, key: string): boolean => {
    if (!validHeaderTabs.has(tab)) return false;
    if (localDiff.missingTabsInBase.has(tab) && !dirtyFlag) return true;
    if (localDiff.added[tab].has(key) || localDiff.edited[tab].has(key)) return false;
    if (options?.baseSnapshot) {
      if (localDiff.baseKeys[tab].has(key)) return true;
      return !pendingLocal;
    }
    return !pendingLocal;
  };

  let updatedCount = 0;
  let insertedCount = 0;
  let deletedCount = 0;

  const presentMasterKeys = new Set<string>();
  const presentTitleIds = new Set<number>();
  const presentCopyIds = new Set<number>();
  const presentMemberIds = new Set<number>();
  const presentLoanIds = new Set<number>();
  const presentAssetIds = new Set<number>();
  const presentProgramIds = new Set<number>();
  const presentJournalIds = new Set<number>();
  const presentSurveyIds = new Set<number>();
  const presentVisitIds = new Set<number>();
  const presentAdminDocIds = new Set<number>();
  const presentFinanceIds = new Set<number>();
  const presentStockOpnameIds = new Set<number>();
  const presentDamagedItemIds = new Set<number>();
  const presentMissingItemIds = new Set<number>();
  const touchedOpnameIds = new Set<number>();
  const sheetModifiedFinanceIds = new Set<number>();
  const sheetModifiedLoanIds = new Set<number>();
  let sheetEditedOpeningBalanceInProfile = false;
  let needPushBackFromRekap = false;
  let needPushBackFromStockOpname = false;
  let needPushBackFromAcademicYears = false;
  let needPushBackFromMaster = false;
  let sheetAcademicYearRowsCount = 0;
  let sheetAcademicYearActiveFlags = 0;

  withImmediateTransaction(db, () => {
    // 1. Master_Kelas_Rak_Kategori
    for (const row of sheetMap.Master_Kelas_Rak_Kategori || []) {
      const kind = (row.type || '').toUpperCase();
      const code = cleanStr(row.code, 40) || (kind === 'TAHUN_PELAJARAN' ? cleanStr(row.name, 40) : '');
      const name = cleanStr(row.name, 100) || (kind === 'TAHUN_PELAJARAN' ? code : '');
      const extra = cleanStr(row.extra, 120);
      if (!code || !name) continue;
      const masterKey = `${kind}|${(kind === 'KELAS' ? name : code).toUpperCase()}`;
      presentMasterKeys.add(masterKey);
      if (kind === 'TAHUN_PELAJARAN') {
        sheetAcademicYearRowsCount++;
        const partsPre = extra.split('|').map((p) => p.trim().toUpperCase());
        const flagPre = partsPre[2] || '';
        if (flagPre === '1' || flagPre === 'AKTIF' || flagPre === 'TRUE' || flagPre === 'YA') {
          sheetAcademicYearActiveFlags++;
        }
      }
      if (locallyDeleted.Master_Kelas_Rak_Kategori.has(masterKey)) {
        needPushBackFromMaster = true;
        continue;
      }
      if (locallyEdited.Master_Kelas_Rak_Kategori.has(masterKey)) continue;
      if (kind === 'TAHUN_PELAJARAN') {
        const yearName = cleanStr(code || name, 30);
        const parts = extra.split('|').map((p) => p.trim());
        const yearMatch = yearName.match(/^(\d{4})\s*\/\s*(\d{4})$/);
        const fallbackStart = yearMatch ? `${yearMatch[1]}-07-01` : `${new Date().getFullYear()}-07-01`;
        const fallbackEnd = yearMatch ? `${yearMatch[2]}-06-30` : `${new Date().getFullYear() + 1}-06-30`;
        const startDate = normalizeSheetDate(parts[0], fallbackStart);
        const endDate = normalizeSheetDate(parts[1], fallbackEnd);
        const activeFlagRaw = (parts[2] || '').toUpperCase();
        const wantsActive =
          activeFlagRaw === '1' ||
          activeFlagRaw === 'AKTIF' ||
          activeFlagRaw === 'TRUE' ||
          activeFlagRaw === 'YA';
        const hasExplicitFlag = parts.length >= 3 && activeFlagRaw !== '';
        const exists = db
          .prepare('SELECT id, name, start_date, end_date, is_active FROM academic_years WHERE LOWER(name) = LOWER(?)')
          .get(yearName) as
          | { id: number; name: string; start_date: string; end_date: string; is_active: number }
          | undefined;
        if (!exists) {
          const nextActive = wantsActive ? 1 : 0;
          if (nextActive === 1) {
            db.prepare('UPDATE academic_years SET is_active = 0').run();
          }
          db.prepare('INSERT INTO academic_years (name, start_date, end_date, is_active) VALUES (?, ?, ?, ?)').run(
            yearName,
            startDate,
            endDate,
            nextActive
          );
          insertedCount++;
        } else {
          const nextActive = hasExplicitFlag ? (wantsActive ? 1 : 0) : Number(exists.is_active);
          const nextStart = parts[0] ? startDate : exists.start_date;
          const nextEnd = parts[1] ? endDate : exists.end_date;
          if (
            exists.start_date !== nextStart ||
            exists.end_date !== nextEnd ||
            Number(exists.is_active) !== nextActive
          ) {
            if (nextActive === 1) {
              db.prepare('UPDATE academic_years SET is_active = 0 WHERE id != ?').run(exists.id);
            }
            db.prepare('UPDATE academic_years SET start_date = ?, end_date = ?, is_active = ? WHERE id = ?').run(
              nextStart,
              nextEnd,
              nextActive,
              exists.id
            );
            updatedCount++;
          }
        }
      } else if (kind === 'KELAS') {
        const exists = db.prepare('SELECT id, level, is_active FROM classes WHERE name = ?').get(name) as
          | { id: number; level: string; is_active: number }
          | undefined;
        if (!exists) {
          db.prepare('INSERT INTO classes (name, level, is_active) VALUES (?, ?, 1)').run(name, extra);
          insertedCount++;
        } else if ((exists.level || '') !== extra || Number(exists.is_active) !== 1) {
          db.prepare('UPDATE classes SET level = ?, is_active = 1 WHERE id = ?').run(extra, exists.id);
          updatedCount++;
        }
      } else if (kind === 'KATEGORI') {
        const normCode = code.toUpperCase();
        const exists = db
          .prepare('SELECT id, code, name, ddc_prefix, is_active FROM categories WHERE UPPER(code) = UPPER(?)')
          .get(normCode) as
          | { id: number; code: string; name: string; ddc_prefix: string; is_active: number }
          | undefined;
        if (!exists) {
          db.prepare('INSERT INTO categories (code, name, ddc_prefix, is_active) VALUES (?, ?, ?, 1)').run(
            normCode,
            name,
            extra
          );
          insertedCount++;
        } else if (
          exists.code !== normCode ||
          exists.name !== name ||
          (exists.ddc_prefix || '') !== extra ||
          Number(exists.is_active) !== 1
        ) {
          db.prepare('UPDATE categories SET code = ?, name = ?, ddc_prefix = ?, is_active = 1 WHERE id = ?').run(
            normCode,
            name,
            extra,
            exists.id
          );
          updatedCount++;
        }
      } else if (kind === 'RAK') {
        const normCode = code.toUpperCase();
        const exists = db
          .prepare('SELECT id, code, name, location_detail, is_active FROM racks WHERE UPPER(code) = UPPER(?)')
          .get(normCode) as
          | { id: number; code: string; name: string; location_detail: string; is_active: number }
          | undefined;
        if (!exists) {
          db.prepare('INSERT INTO racks (code, name, location_detail, is_active) VALUES (?, ?, ?, 1)').run(
            normCode,
            name,
            extra
          );
          insertedCount++;
        } else if (
          exists.code !== normCode ||
          exists.name !== name ||
          (exists.location_detail || '') !== extra ||
          Number(exists.is_active) !== 1
        ) {
          db.prepare('UPDATE racks SET code = ?, name = ?, location_detail = ?, is_active = 1 WHERE id = ?').run(
            normCode,
            name,
            extra,
            exists.id
          );
          updatedCount++;
        }
      } else if (kind === 'JENIS_ANGGOTA') {
        const parts = extra.split('|');
        const numOr = (v: string | undefined, fb: number) =>
          v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : fb;
        const maxLoans = Math.max(0, numOr(parts[0], 2));
        const loanDays = Math.max(1, numOr(parts[1], 7));
        const maxExt = Math.max(0, numOr(parts[2], 1));
        const extDays = Math.max(1, numOr(parts[3], 7));
        const canRef = parts[4] === '1' ? 1 : 0;
        const exists = db
          .prepare('SELECT id, name, max_loans, loan_days, max_extensions, extension_days, can_borrow_reference, is_active FROM member_types WHERE code = ?')
          .get(code.toUpperCase()) as
          | {
              id: number;
              name: string;
              max_loans: number;
              loan_days: number;
              max_extensions: number;
              extension_days: number;
              can_borrow_reference: number;
              is_active: number;
            }
          | undefined;
        if (!exists) {
          db.prepare(
            'INSERT INTO member_types (code, name, max_loans, loan_days, max_extensions, extension_days, can_borrow_reference, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)'
          ).run(code.toUpperCase(), name, maxLoans, loanDays, maxExt, extDays, canRef);
          insertedCount++;
        } else if (
          Number(exists.is_active) !== 1 ||
          exists.name !== name ||
          (parts.length >= 2 &&
            (Number(exists.max_loans) !== maxLoans ||
              Number(exists.loan_days) !== loanDays ||
              Number(exists.max_extensions) !== maxExt ||
              Number(exists.extension_days) !== extDays ||
              Number(exists.can_borrow_reference) !== canRef))
        ) {
          if (parts.length >= 2) {
            db.prepare(
              'UPDATE member_types SET name = ?, max_loans = ?, loan_days = ?, max_extensions = ?, extension_days = ?, can_borrow_reference = ?, is_active = 1 WHERE id = ?'
            ).run(name, maxLoans, loanDays, maxExt, extDays, canRef, exists.id);
          } else {
            db.prepare('UPDATE member_types SET name = ?, is_active = 1 WHERE id = ?').run(name, exists.id);
          }
          updatedCount++;
        }
      }
    }

    // Lookup maps for foreign keys
    const catByCode = new Map<string, number>();
    const catByName = new Map<string, number>();
    for (const c of db.prepare('SELECT id, code, name FROM categories').all() as Array<{ id: number; code: string; name: string }>) {
      catByCode.set(c.code.toUpperCase(), c.id);
      catByName.set(c.name.toLowerCase(), c.id);
    }
    const rackByCode = new Map<string, number>();
    const rackByName = new Map<string, number>();
    for (const r of db.prepare('SELECT id, code, name FROM racks').all() as Array<{ id: number; code: string; name: string }>) {
      rackByCode.set(r.code.toUpperCase(), r.id);
      rackByName.set(r.name.toLowerCase(), r.id);
    }
    const sourceByName = new Map<string, number>();
    for (const s of db.prepare('SELECT id, name FROM acquisition_sources').all() as Array<{ id: number; name: string }>) {
      sourceByName.set(s.name.toLowerCase(), s.id);
    }
    const mtByCode = new Map<string, number>();
    const mtByName = new Map<string, number>();
    for (const m of db.prepare('SELECT id, code, name FROM member_types').all() as Array<{ id: number; code: string; name: string }>) {
      mtByCode.set(m.code.toUpperCase(), m.id);
      mtByName.set(m.name.toLowerCase(), m.id);
    }
    const classByName = new Map<string, number>();
    const classByNorm = new Map<string, number>();
    for (const cl of db.prepare('SELECT id, name FROM classes').all() as Array<{ id: number; name: string }>) {
      classByName.set(cl.name.toLowerCase(), cl.id);
      classByNorm.set(cl.name.toLowerCase().replace(/[\s-]+/g, ''), cl.id);
    }

    // 2. Pengaturan_Profil (preloaded settingValueMap avoids per-key SQLite lookups)
    const settingValueMap = new Map<string, string>();
    for (const s of db.prepare('SELECT key, value FROM library_settings').all() as Array<{ key: string; value: string }>) {
      settingValueMap.set(s.key, s.value);
    }
    const baseProfileBalRow = options?.baseSnapshot?.Pengaturan_Profil?.find(
      (r) => String(r[0] ?? '').trim() === 'finance_opening_balance'
    );
    const baseProfileBalVal = baseProfileBalRow ? String(parseSheetMoneyInt(baseProfileBalRow[1], 0)) : null;
    for (const row of sheetMap.Pengaturan_Profil || []) {
      const key = cleanStr(row.key, 80);
      if (!EDITABLE_SETTING_KEYS.has(key)) continue;
      if (key === 'stock_opname_deleted_codes') {
        const rawVal = cleanStr(row.value, 20000);
        const curVal = settingValueMap.get(key);
        const mergedVal = mergeDeletedOpnameCodesRaw(curVal, rawVal);
        if (curVal === undefined || curVal !== mergedVal) {
          setSettingValue(db, key, mergedVal, `${actorUsername} (Sheets)`);
          settingValueMap.set(key, mergedVal);
          updatedCount++;
        }
        if (mergedVal !== rawVal) {
          needPushBackFromStockOpname = true;
        }
        continue;
      }
      if (locallyEdited.Pengaturan_Profil.has(key)) continue;
      let val = cleanStr(row.value, 5000);
      if (key === 'finance_opening_balance' || key === 'denda_per_hari') {
        val = String(parseSheetMoneyInt(row.value, 0));
      }
      const curVal = settingValueMap.get(key);
      if (key === 'finance_opening_balance') {
        if (baseProfileBalVal !== null ? val !== baseProfileBalVal : curVal === undefined || curVal !== val) {
          sheetEditedOpeningBalanceInProfile = true;
        }
      }
      if (curVal === undefined || curVal !== val) {
        setSettingValue(db, key, val, `${actorUsername} (Sheets)`);
        settingValueMap.set(key, val);
        updatedCount++;
      }
    }

    // Preload lookup maps for Judul_Koleksi, Eksemplar, Anggota, and Sirkulasi (avoids N+1 queries)
    const titleByIdMap = new Map<number, Record<string, any>>();
    for (const bt of db.prepare('SELECT * FROM book_titles').all() as Array<Record<string, any>>) {
      titleByIdMap.set(Number(bt.id), bt);
    }

    // 3. Judul_Koleksi
    for (const row of sheetMap.Judul_Koleksi || []) {
      const title = cleanStr(row.title, 250);
      if (!title) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Judul_Koleksi.has(String(idNum))) continue;
        presentTitleIds.add(idNum);
        if (locallyEdited.Judul_Koleksi.has(String(idNum))) continue;
      }
      const catKey = cleanStr(row.category_code, 80);
      const catId = catKey ? catByCode.get(catKey.toUpperCase()) ?? catByName.get(catKey.toLowerCase()) ?? null : null;
      const isRef = row.is_reference_only === '1' || row.is_reference_only.toLowerCase() === 'ya' ? 1 : 0;
      const isbn = cleanStr(row.isbn, 40);
      const author = cleanStr(row.author, 180);
      const editor = cleanStr(row.editor, 120);
      const publisher = cleanStr(row.publisher, 150);
      const publishPlace = cleanStr(row.publish_place, 100);
      const publishYear = cleanStr(row.publish_year, 10);
      const edition = cleanStr(row.edition, 50);
      const language = cleanStr(row.language, 50) || 'Indonesia';
      const subject = cleanStr(row.subject, 150);
      const ddcClass = cleanStr(row.ddc_class, 30);
      const description = cleanStr(row.description, 2000);

      if (Number.isInteger(idNum) && idNum > 0) {
        const cur = titleByIdMap.get(idNum);
        if (cur) {
          const changed =
            cur.archived_at !== null ||
            cur.title !== title ||
            (cur.isbn || '') !== isbn ||
            (cur.author || '') !== author ||
            (cur.editor || '') !== editor ||
            (cur.publisher || '') !== publisher ||
            (cur.publish_place || '') !== publishPlace ||
            (cur.publish_year || '') !== publishYear ||
            (cur.edition || '') !== edition ||
            (cur.language || 'Indonesia') !== language ||
            (cur.subject || '') !== subject ||
            (cur.ddc_class || '') !== ddcClass ||
            (cur.description || '') !== description ||
            Number(cur.is_reference_only) !== isRef ||
            (cur.category_id ?? null) !== catId;
          if (changed) {
            db.prepare(
              `UPDATE book_titles SET
                 isbn = ?, title = ?, author = ?, editor = ?, publisher = ?, publish_place = ?,
                 publish_year = ?, edition = ?, language = ?, subject = ?, ddc_class = ?,
                 category_id = ?, is_reference_only = ?, description = ?, archived_at = NULL, updated_at = datetime('now')
               WHERE id = ?`
            ).run(
              isbn,
              title,
              author,
              editor,
              publisher,
              publishPlace,
              publishYear,
              edition,
              language,
              subject,
              ddcClass,
              catId,
              isRef,
              description,
              idNum
            );
            updatedCount++;
          }
          continue;
        }
      }

      const titleIns = db.prepare(
        `INSERT INTO book_titles (
           isbn, title, author, editor, publisher, publish_place, publish_year, edition,
           language, subject, ddc_class, category_id, is_reference_only, description
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        isbn,
        title,
        author,
        editor,
        publisher,
        publishPlace,
        publishYear,
        edition,
        language,
        subject,
        ddcClass,
        catId,
        isRef,
        description
      );
      const newTitleId = Number(titleIns.lastInsertRowid);
      presentTitleIds.add(newTitleId);
      titleByIdMap.set(newTitleId, { id: newTitleId, title, archived_at: null });
      insertedCount++;
    }

    // 4. Eksemplar
    const copyByIdMap = new Map<number, Record<string, any>>();
    const copyByAccMap = new Map<string, Record<string, any>>();
    for (const bc of db.prepare('SELECT * FROM book_copies').all() as Array<Record<string, any>>) {
      copyByIdMap.set(Number(bc.id), bc);
      if (bc.accession_number) copyByAccMap.set(String(bc.accession_number), bc);
    }
    const activeLoanCopyIds = new Set<number>();
    for (const al of db.prepare("SELECT DISTINCT copy_id FROM loans WHERE status IN ('DIPINJAM','TERLAMBAT')").all() as Array<{ copy_id: number }>) {
      activeLoanCopyIds.add(Number(al.copy_id));
    }

    const activeSheetLoanAccessions = new Set<string>();
    for (const lRow of sheetMap.Sirkulasi || []) {
      const lAcc = cleanStr(lRow.accession_number, 60);
      if (!lAcc) continue;
      const lIdNum = Number(lRow.id);
      const hasId = Number.isInteger(lIdNum) && lIdNum > 0;
      if (hasId && (locallyDeleted.Sirkulasi.has(String(lIdNum)) || locallyEdited.Sirkulasi.has(String(lIdNum)))) {
        continue;
      }
      const lStatus = (lRow.status || '').toUpperCase();
      if (lStatus === 'DIPINJAM' || lStatus === 'TERLAMBAT' || (!hasId && lStatus === '')) {
        activeSheetLoanAccessions.add(lAcc);
      }
    }

    for (const row of sheetMap.Eksemplar || []) {
      const acc = cleanStr(row.accession_number, 60);
      const titleId = Number(row.title_id);
      if (!acc || !Number.isInteger(titleId) || titleId <= 0) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Eksemplar.has(String(idNum))) continue;
        presentCopyIds.add(idNum);
        if (locallyEdited.Eksemplar.has(String(idNum))) continue;
      }
      if (!titleByIdMap.has(titleId)) continue;

      const rackKey = cleanStr(row.rack_code, 80);
      const rackId = rackKey ? rackByCode.get(rackKey.toUpperCase()) ?? rackByName.get(rackKey.toLowerCase()) ?? null : null;
      const sourceName = cleanStr(row.source_name, 100);
      let sourceId = sourceName ? sourceByName.get(sourceName.toLowerCase()) ?? null : null;
      if (sourceName && !sourceId) {
        const res = db.prepare('INSERT OR IGNORE INTO acquisition_sources (name, is_active) VALUES (?, 1)').run(sourceName);
        if (res.lastInsertRowid) {
          sourceId = Number(res.lastInsertRowid);
        } else {
          sourceId = (db.prepare('SELECT id FROM acquisition_sources WHERE LOWER(name) = LOWER(?)').get(sourceName) as { id: number } | undefined)?.id ?? null;
        }
        if (sourceId) sourceByName.set(sourceName.toLowerCase(), sourceId);
      }

      const condition = ['BAIK', 'RUSAK_RINGAN', 'RUSAK_BERAT', 'HILANG'].includes((row.condition || '').toUpperCase())
        ? row.condition.toUpperCase()
        : 'BAIK';
      const rawSheetStatus = ['TERSEDIA', 'DIPINJAM', 'RUSAK', 'HILANG', 'DIHAPUS', 'PERBAIKAN'].includes((row.status || '').toUpperCase())
        ? row.status.toUpperCase()
        : 'TERSEDIA';
      const price = parseSheetMoneyInt(row.price, 0);
      const notes = cleanStr(row.notes, 300);
      const barcode = cleanStr(row.barcode, 60) || acc;
      const receivedDate = normalizeSheetDate(row.received_date, new Date().toISOString().slice(0, 10));

      const existing =
        (Number.isInteger(idNum) && idNum > 0 ? copyByIdMap.get(idNum) : undefined) ||
        copyByAccMap.get(acc);

      if (existing) {
        if (locallyDeleted.Eksemplar.has(String(existing.id))) continue;
        presentCopyIds.add(Number(existing.id));
        if (locallyEdited.Eksemplar.has(String(existing.id))) continue;
        const hasActiveDbLoan = activeLoanCopyIds.has(Number(existing.id));
        const safeSheetStatus =
          rawSheetStatus === 'DIPINJAM' && !hasActiveDbLoan && !activeSheetLoanAccessions.has(acc)
            ? 'TERSEDIA'
            : rawSheetStatus;
        const targetStatus = existing.status === 'DIPINJAM' ? existing.status : safeSheetStatus;
        const changed =
          existing.archived_at !== null ||
          Number(existing.title_id) !== titleId ||
          existing.accession_number !== acc ||
          (existing.barcode || '') !== barcode ||
          (existing.rack_id ?? null) !== rackId ||
          (existing.source_id ?? null) !== sourceId ||
          (existing.received_date || '') !== receivedDate ||
          existing.condition !== condition ||
          existing.status !== targetStatus ||
          Number(existing.price) !== price ||
          (existing.notes || '') !== notes;
        if (changed) {
          db.prepare(
            `UPDATE book_copies SET title_id = ?, accession_number = ?, barcode = ?, rack_id = ?, source_id = ?, received_date = ?, price = ?, condition = ?, status = ?, notes = ?, archived_at = NULL, updated_at = datetime('now') WHERE id = ?`
          ).run(titleId, acc, barcode, rackId, sourceId, receivedDate, price, condition, targetStatus, notes, existing.id);
          updatedCount++;
        }
      } else {
        const insertStatus =
          rawSheetStatus === 'DIPINJAM' && !activeSheetLoanAccessions.has(acc) ? 'TERSEDIA' : rawSheetStatus;
        const copyIns = db.prepare(
          `INSERT INTO book_copies (title_id, accession_number, barcode, rack_id, source_id, received_date, price, condition, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(titleId, acc, barcode, rackId, sourceId, receivedDate, price, condition, insertStatus, notes);
        const newCopyId = Number(copyIns.lastInsertRowid);
        presentCopyIds.add(newCopyId);
        const newCopyRec = {
          id: newCopyId,
          title_id: titleId,
          accession_number: acc,
          barcode,
          rack_id: rackId,
          source_id: sourceId,
          received_date: receivedDate,
          price,
          condition,
          status: insertStatus,
          notes,
          archived_at: null,
        };
        copyByIdMap.set(newCopyId, newCopyRec);
        copyByAccMap.set(acc, newCopyRec);
        insertedCount++;
      }
    }

    // 5. Anggota
    const memberByIdMap = new Map<number, Record<string, any>>();
    const memberByNoMap = new Map<string, Record<string, any>>();
    for (const m of db.prepare('SELECT * FROM members').all() as Array<Record<string, any>>) {
      memberByIdMap.set(Number(m.id), m);
      if (m.member_number) memberByNoMap.set(String(m.member_number), m);
    }

    const anggotaHeaderRow = (rangeLookup.get('anggota')?.[0] || []).map((h) =>
      String(h ?? '').trim().toLowerCase()
    );
    const anggotaHasGenderCol = anggotaHeaderRow.includes('gender') || anggotaHeaderRow.includes('jenis_kelamin');
    for (const row of sheetMap.Anggota || []) {
      const memNo = cleanStr(row.member_number, 60);
      const fullName = cleanStr(row.full_name, 140);
      if (!memNo || !fullName) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Anggota.has(String(idNum))) continue;
        presentMemberIds.add(idNum);
        if (locallyEdited.Anggota.has(String(idNum))) continue;
      }
      const rawMtCode = (row.member_type_code || 'SISWA').trim().toUpperCase();
      const normMtCode = rawMtCode.replace(/\s+/g, '_');
      const mtId =
        mtByCode.get(rawMtCode) ??
        mtByCode.get(normMtCode) ??
        mtByName.get(rawMtCode.toLowerCase()) ??
        (normMtCode === 'SISWA_SMP' ? mtByCode.get('SISWA') : undefined) ??
        mtByCode.values().next().value;
      if (!mtId) continue;
      const rawCls = (row.class_name || '').trim().toLowerCase();
      const clsId = rawCls
        ? classByName.get(rawCls) ?? classByNorm.get(rawCls.replace(/[\s-]+/g, '')) ?? null
        : null;
      const status = ['AKTIF', 'NONAKTIF', 'LULUS_PINDAH'].includes((row.status || '').toUpperCase())
        ? row.status.toUpperCase()
        : 'AKTIF';
      const parsedGender = normalizeSheetGender(row.gender || row.jenis_kelamin);
      const studentEmpId = cleanStr(row.student_emp_id, 50);
      const entryYear = cleanStr(row.entry_year, 10);
      const registeredAt = normalizeSheetDate(row.registered_at, new Date().toISOString().slice(0, 10));
      const notes = cleanStr(row.notes, 300);

      const existing =
        (Number.isInteger(idNum) && idNum > 0 ? memberByIdMap.get(idNum) : undefined) ||
        memberByNoMap.get(memNo);

      if (existing) {
        if (locallyDeleted.Anggota.has(String(existing.id))) continue;
        presentMemberIds.add(Number(existing.id));
        if (locallyEdited.Anggota.has(String(existing.id))) continue;
        const nextGender = anggotaHasGenderCol || parsedGender !== '' ? parsedGender : existing.gender || '';
        const changed =
          existing.archived_at !== null ||
          existing.member_number !== memNo ||
          existing.full_name !== fullName ||
          (existing.gender || '') !== nextGender ||
          (existing.student_emp_id || '') !== studentEmpId ||
          existing.member_type_id !== mtId ||
          (existing.class_id ?? null) !== clsId ||
          (existing.entry_year || '') !== entryYear ||
          existing.status !== status ||
          (existing.registered_at || '') !== registeredAt ||
          (existing.notes || '') !== notes;
        if (changed) {
          db.prepare(
            `UPDATE members SET member_number = ?, full_name = ?, gender = ?, student_emp_id = ?, member_type_id = ?, class_id = ?, entry_year = ?, status = ?, registered_at = ?, notes = ?, archived_at = NULL, updated_at = datetime('now') WHERE id = ?`
          ).run(memNo, fullName, nextGender, studentEmpId, mtId, clsId, entryYear, status, registeredAt, notes, existing.id);
          updatedCount++;
        }
      } else {
        const memIns = db.prepare(
          `INSERT INTO members (member_number, full_name, gender, student_emp_id, member_type_id, class_id, entry_year, status, registered_at, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(memNo, fullName, parsedGender, studentEmpId, mtId, clsId, entryYear, status, registeredAt, notes);
        const newMemberId = Number(memIns.lastInsertRowid);
        presentMemberIds.add(newMemberId);
        const newMemberRec = {
          id: newMemberId,
          member_number: memNo,
          full_name: fullName,
          gender: parsedGender,
          student_emp_id: studentEmpId,
          member_type_id: mtId,
          class_id: clsId,
          entry_year: entryYear,
          status,
          registered_at: registeredAt,
          notes,
          archived_at: null,
        };
        memberByIdMap.set(newMemberId, newMemberRec);
        memberByNoMap.set(memNo, newMemberRec);
        insertedCount++;
      }
    }

    // 6. Sirkulasi (edit existing + insert new loans from Sheet)
    const loanByIdMap = new Map<number, Record<string, any>>();
    const loanIdByCodeMap = new Map<string, number>();
    for (const l of db.prepare('SELECT * FROM loans').all() as Array<Record<string, any>>) {
      loanByIdMap.set(Number(l.id), l);
      if (l.loan_code) loanIdByCodeMap.set(String(l.loan_code), Number(l.id));
    }
    for (const row of sheetMap.Sirkulasi || []) {
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Sirkulasi.has(String(idNum))) continue;
        presentLoanIds.add(idNum);
        if (locallyEdited.Sirkulasi.has(String(idNum))) continue;
        const cur = loanByIdMap.get(idNum);
        if (!cur) {
          // Loan created on another app instance (e.g. Vercel / OPAC) or assigned an ID in Sheets
          const acc = cleanStr(row.accession_number, 60);
          const memNo = cleanStr(row.member_number, 60);
          if (!acc || !memNo) continue;
          const rawLoanCode = cleanStr(row.loan_code, 60);
          const loanCode =
            rawLoanCode ||
            `PJ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
          const dupId = loanIdByCodeMap.get(loanCode);
          if (dupId) {
            presentLoanIds.add(dupId);
            continue;
          }
          const copy = db
            .prepare(
              `SELECT bc.id, bc.accession_number, bc.status, bt.title
               FROM book_copies bc JOIN book_titles bt ON bt.id = bc.title_id
               WHERE bc.accession_number = ?
               ORDER BY (bc.archived_at IS NULL) DESC, bc.id ASC
               LIMIT 1`
            )
            .get(acc) as { id: number; accession_number: string; status: string; title: string } | undefined;
          const member = db
            .prepare(
              `SELECT m.id, m.member_number, m.full_name, m.status, mt.loan_days
               FROM members m
               JOIN member_types mt ON mt.id = m.member_type_id
               WHERE m.member_number = ?
               ORDER BY (m.archived_at IS NULL) DESC, m.id ASC
               LIMIT 1`
            )
            .get(memNo) as
            | { id: number; member_number: string; full_name: string; status: string; loan_days: number }
            | undefined;
          if (!copy || !member) continue;

          const today = new Date().toISOString().slice(0, 10);
          const loanDate = normalizeSheetDate(row.loan_date, today);
          const defaultDue = new Date(new Date(loanDate + 'T00:00:00Z').getTime() + (member.loan_days || 7) * 86400_000)
            .toISOString()
            .slice(0, 10);
          const dueDate = normalizeSheetDate(row.due_date, defaultDue);
          const sheetStatus = ['DIPINJAM', 'KEMBALI', 'TERLAMBAT', 'HILANG', 'RUSAK', 'SELESAI_GANTI'].includes(
            (row.status || '').toUpperCase()
          )
            ? row.status.toUpperCase()
            : 'DIPINJAM';
          const retDate =
            sheetStatus === 'KEMBALI' || sheetStatus === 'SELESAI_GANTI'
              ? normalizeSheetDate(row.return_date, today)
              : cleanStr(row.return_date, 20)
                ? normalizeSheetDate(row.return_date, '') || null
                : null;
          const extCount = Math.max(0, Number(row.extended_count) || 0);
          const overdueDays = Math.max(0, Number(row.overdue_days) || 0);
          const fineAmount = parseSheetMoneyInt(row.fine_amount, 0);
          const processedByName = cleanStr(row.processed_by_name, 100) || `${actorUsername} (Sheets)`;
          const returnedByName = cleanStr(row.returned_by_name, 100) || null;
          const notes = cleanStr(row.notes, 250);
          const memberNameSnapshot = cleanStr(row.member_name, 140) || member.full_name;
          const titleSnapshot = cleanStr(row.title, 200) || copy.title;

          db.prepare(
            `INSERT INTO loans (
               id, loan_code, copy_id, member_id, member_number_snapshot, member_name_snapshot,
               accession_number_snapshot, title_snapshot, loan_date, due_date, return_date, extended_count,
               status, overdue_days, fine_amount, processed_by_name, returned_by_name, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            idNum,
            loanCode,
            copy.id,
            member.id,
            member.member_number,
            memberNameSnapshot,
            copy.accession_number,
            titleSnapshot,
            loanDate,
            dueDate,
            retDate,
            extCount,
            sheetStatus,
            overdueDays,
            fineAmount,
            processedByName,
            returnedByName,
            notes
          );

          if (sheetStatus === 'DIPINJAM' || sheetStatus === 'TERLAMBAT') {
            db.prepare("UPDATE book_copies SET status = 'DIPINJAM', updated_at = datetime('now') WHERE id = ?").run(copy.id);
          } else if (sheetStatus === 'HILANG') {
            db.prepare("UPDATE book_copies SET status = 'HILANG', condition = 'HILANG', updated_at = datetime('now') WHERE id = ?").run(copy.id);
          } else if (sheetStatus === 'RUSAK') {
            db.prepare("UPDATE book_copies SET status = 'RUSAK', condition = 'RUSAK_BERAT', updated_at = datetime('now') WHERE id = ?").run(copy.id);
          } else if (sheetStatus === 'KEMBALI' || sheetStatus === 'SELESAI_GANTI') {
            const otherActive = db
              .prepare("SELECT id FROM loans WHERE copy_id = ? AND id != ? AND status IN ('DIPINJAM','TERLAMBAT') LIMIT 1")
              .get(copy.id, idNum);
            if (!otherActive) {
              db.prepare("UPDATE book_copies SET status = 'TERSEDIA', updated_at = datetime('now') WHERE id = ? AND status = 'DIPINJAM'").run(copy.id);
            }
          }

          presentLoanIds.add(idNum);
          loanByIdMap.set(idNum, {
            id: idNum,
            loan_code: loanCode,
            copy_id: copy.id,
            member_id: member.id,
            status: sheetStatus,
            due_date: dueDate,
            return_date: retDate,
            extended_count: extCount,
            overdue_days: overdueDays,
            fine_amount: fineAmount,
            notes,
          });
          loanIdByCodeMap.set(loanCode, idNum);
          sheetModifiedLoanIds.add(idNum);
          insertedCount++;
          continue;
        }
        const dueDate = normalizeSheetDate(row.due_date, cur.due_date);
        const notes = cleanStr(row.notes, 250);
        const overdueDays = Math.max(0, Number(row.overdue_days) || 0);
        const fineAmount = parseSheetMoneyInt(row.fine_amount, 0);
        const extCount = Math.max(0, Number(row.extended_count) || 0);
        const sheetStatus = ['DIPINJAM', 'KEMBALI', 'TERLAMBAT', 'HILANG', 'RUSAK', 'SELESAI_GANTI'].includes(
          (row.status || '').toUpperCase()
        )
          ? row.status.toUpperCase()
          : cur.status;
        const retDate =
          sheetStatus === 'KEMBALI' || sheetStatus === 'SELESAI_GANTI'
            ? normalizeSheetDate(row.return_date, cur.return_date || new Date().toISOString().slice(0, 10))
            : cur.return_date;

        if (['DIPINJAM', 'TERLAMBAT'].includes(cur.status) && sheetStatus === 'KEMBALI') {
          db.prepare(
            "UPDATE loans SET status = 'KEMBALI', return_date = ?, due_date = ?, extended_count = ?, overdue_days = ?, fine_amount = ?, returned_by_name = ?, notes = ?, updated_at = datetime('now') WHERE id = ?"
          ).run(retDate, dueDate, extCount, overdueDays, fineAmount, `${actorUsername} (Sheets)`, notes, cur.id);
          db.prepare("UPDATE book_copies SET status = 'TERSEDIA', updated_at = datetime('now') WHERE id = ?").run(cur.copy_id);
          sheetModifiedLoanIds.add(Number(cur.id));
          updatedCount++;
        } else if (
          cur.status !== sheetStatus ||
          cur.due_date !== dueDate ||
          (cur.return_date || '') !== (retDate || '') ||
          Number(cur.extended_count || 0) !== extCount ||
          Number(cur.overdue_days || 0) !== overdueDays ||
          (cur.notes || '') !== notes ||
          Number(cur.fine_amount || 0) !== fineAmount
        ) {
          db.prepare(
            "UPDATE loans SET status = ?, return_date = ?, due_date = ?, extended_count = ?, overdue_days = ?, fine_amount = ?, notes = ?, updated_at = datetime('now') WHERE id = ?"
          ).run(sheetStatus, retDate, dueDate, extCount, overdueDays, fineAmount, notes, cur.id);
          if (sheetStatus === 'HILANG') {
            db.prepare("UPDATE book_copies SET status = 'HILANG', condition = 'HILANG', updated_at = datetime('now') WHERE id = ?").run(cur.copy_id);
          } else if (sheetStatus === 'RUSAK') {
            db.prepare("UPDATE book_copies SET status = 'RUSAK', condition = 'RUSAK_BERAT', updated_at = datetime('now') WHERE id = ?").run(cur.copy_id);
          } else if (sheetStatus === 'SELESAI_GANTI' || sheetStatus === 'KEMBALI') {
            db.prepare("UPDATE book_copies SET status = 'TERSEDIA', condition = 'BAIK', updated_at = datetime('now') WHERE id = ?").run(cur.copy_id);
          } else if (sheetStatus === 'DIPINJAM' || sheetStatus === 'TERLAMBAT') {
            db.prepare("UPDATE book_copies SET status = 'DIPINJAM', updated_at = datetime('now') WHERE id = ?").run(cur.copy_id);
          }
          sheetModifiedLoanIds.add(Number(cur.id));
          updatedCount++;
        }
      } else {
        // New loan added directly in Google Spreadsheet
        const acc = cleanStr(row.accession_number, 60);
        const memNo = cleanStr(row.member_number, 60);
        if (!acc || !memNo) continue;
        const loanCode = cleanStr(row.loan_code, 60) || `PJ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
        const dupId = loanIdByCodeMap.get(loanCode);
        if (dupId) {
          presentLoanIds.add(dupId);
          continue;
        }
        const copy = db
          .prepare(
            `SELECT bc.id, bc.accession_number, bc.status, bt.title
             FROM book_copies bc JOIN book_titles bt ON bt.id = bc.title_id
             WHERE bc.accession_number = ? AND bc.archived_at IS NULL`
          )
          .get(acc) as { id: number; accession_number: string; status: string; title: string } | undefined;
        const member = db
          .prepare(
            `SELECT m.id, m.member_number, m.full_name, m.gender, m.status, c.name as class_name, mt.loan_days
             FROM members m
             JOIN member_types mt ON mt.id = m.member_type_id
             LEFT JOIN classes c ON c.id = m.class_id
             WHERE m.member_number = ? AND m.archived_at IS NULL`
          )
          .get(memNo) as
          | { id: number; member_number: string; full_name: string; gender: string; status: string; class_name: string | null; loan_days: number }
          | undefined;
        if (!copy || !member || copy.status !== 'TERSEDIA' || member.status !== 'AKTIF') continue;

        const today = new Date().toISOString().slice(0, 10);
        const loanDate = normalizeSheetDate(row.loan_date, today);
        const defaultDue = new Date(new Date(loanDate + 'T00:00:00Z').getTime() + (member.loan_days || 7) * 86400_000)
          .toISOString()
          .slice(0, 10);
        const dueDate = normalizeSheetDate(row.due_date, defaultDue);

        const loanIns = db.prepare(
          `INSERT INTO loans (
             loan_code, copy_id, member_id, member_number_snapshot, member_name_snapshot,
             accession_number_snapshot, title_snapshot, loan_date, due_date, extended_count,
             status, overdue_days, fine_amount, processed_by_name, notes
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'DIPINJAM', 0, ?, ?, ?)`
        ).run(
          loanCode,
          copy.id,
          member.id,
          member.member_number,
          member.full_name,
          copy.accession_number,
          copy.title,
          loanDate,
          dueDate,
          parseSheetMoneyInt(row.fine_amount, 0),
          cleanStr(row.processed_by_name, 100) || `${actorUsername} (Sheets)`,
          cleanStr(row.notes, 250)
        );
        const newLoanId = Number(loanIns.lastInsertRowid);
        presentLoanIds.add(newLoanId);
        loanIdByCodeMap.set(loanCode, newLoanId);
        db.prepare("UPDATE book_copies SET status = 'DIPINJAM', updated_at = datetime('now') WHERE id = ?").run(copy.id);
        const autoVisitIns = db.prepare(
          `INSERT INTO visits (visit_date, visit_time, visit_type, member_id, member_number_snapshot, visitor_name, gender, class_name_snapshot, group_count, purpose, recorded_by)
           VALUES (?, ?, 'INDIVIDU', ?, ?, ?, ?, ?, 1, 'Peminjaman Buku', ?)`
        ).run(
          loanDate,
          new Date().toTimeString().slice(0, 5),
          member.id,
          member.member_number,
          member.full_name,
          member.gender || '',
          member.class_name || '',
          `${actorUsername} (Sheets)`
        );
        presentVisitIds.add(Number(autoVisitIns.lastInsertRowid));
        insertedCount++;
      }
    }

    // 7. Inventaris_Sarana (preloaded maps avoid N+1 SQLite queries)
    const assetByIdMap = new Map<number, Record<string, any>>();
    const assetByCodeMap = new Map<string, Record<string, any>>();
    for (const a of db.prepare('SELECT * FROM inventory_assets').all() as Array<Record<string, any>>) {
      assetByIdMap.set(Number(a.id), a);
      if (a.asset_code) assetByCodeMap.set(String(a.asset_code), a);
    }
    for (const row of sheetMap.Inventaris_Sarana || []) {
      const code = cleanStr(row.asset_code, 50);
      const name = cleanStr(row.name, 140);
      if (!code || !name) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Inventaris_Sarana.has(String(idNum))) continue;
        presentAssetIds.add(idNum);
        if (locallyEdited.Inventaris_Sarana.has(String(idNum))) continue;
      }
      const condition = ['BAIK', 'PERLU_PERBAIKAN', 'RUSAK'].includes((row.condition || '').toUpperCase())
        ? row.condition.toUpperCase()
        : 'BAIK';
      const category = cleanStr(row.category, 80) || 'Umum';
      const location = cleanStr(row.location, 120);
      const acquiredDate = normalizeSheetDate(row.acquired_date, new Date().toISOString().slice(0, 10));
      const fundingSource = cleanStr(row.funding_source, 100);
      const notes = cleanStr(row.notes, 300);

      const existing =
        (Number.isInteger(idNum) && idNum > 0 ? assetByIdMap.get(idNum) : undefined) ||
        assetByCodeMap.get(code);

      if (existing) {
        if (locallyDeleted.Inventaris_Sarana.has(String(existing.id))) continue;
        presentAssetIds.add(Number(existing.id));
        if (locallyEdited.Inventaris_Sarana.has(String(existing.id))) continue;
        const changed =
          existing.archived_at !== null ||
          existing.asset_code !== code ||
          existing.name !== name ||
          existing.category !== category ||
          (existing.location || '') !== location ||
          (existing.acquired_date || '') !== acquiredDate ||
          existing.condition !== condition ||
          (existing.funding_source || '') !== fundingSource ||
          (existing.notes || '') !== notes;
        if (changed) {
          db.prepare(
            `UPDATE inventory_assets SET asset_code = ?, name = ?, category = ?, location = ?, acquired_date = ?, condition = ?, funding_source = ?, notes = ?, archived_at = NULL, updated_at = datetime('now') WHERE id = ?`
          ).run(code, name, category, location, acquiredDate, condition, fundingSource, notes, existing.id);
          updatedCount++;
        }
      } else {
        const assetIns = db.prepare(
          `INSERT INTO inventory_assets (asset_code, name, category, location, acquired_date, condition, funding_source, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(code, name, category, location, acquiredDate, condition, fundingSource, notes);
        const newAssetId = Number(assetIns.lastInsertRowid);
        const insertedAsset = {
          id: newAssetId,
          asset_code: code,
          name,
          category,
          location,
          acquired_date: acquiredDate,
          condition,
          funding_source: fundingSource,
          notes,
          archived_at: null,
        };
        assetByIdMap.set(newAssetId, insertedAsset);
        assetByCodeMap.set(code, insertedAsset);
        presentAssetIds.add(newAssetId);
        insertedCount++;
      }
    }

    // 8. Literasi_Program (preloaded map avoids N+1 SQLite queries)
    const programByIdMap = new Map<number, Record<string, any>>();
    for (const lp of db.prepare('SELECT * FROM literacy_programs').all() as Array<Record<string, any>>) {
      programByIdMap.set(Number(lp.id), lp);
    }
    for (const row of sheetMap.Literasi_Program || []) {
      const title = cleanStr(row.title, 180);
      if (!title) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Literasi_Program.has(String(idNum))) continue;
        presentProgramIds.add(idNum);
        if (locallyEdited.Literasi_Program.has(String(idNum))) continue;
      }
      const status = ['DIRENCANAKAN', 'BERJALAN', 'SELESAI'].includes((row.status || '').toUpperCase())
        ? row.status.toUpperCase()
        : 'DIRENCANAKAN';
      const scheduleDate = normalizeSheetDate(row.schedule_date, new Date().toISOString().slice(0, 10));
      const facilitator = cleanStr(row.facilitator, 120);
      const targetParticipants = cleanStr(row.target_participants, 120);
      const pCount = Math.max(0, Number(row.participants_count) || 0);
      const docNotes = cleanStr(row.documentation_notes, 1000);
      const evalSummary = cleanStr(row.evaluation_summary, 1000);

      const existing = Number.isInteger(idNum) && idNum > 0 ? programByIdMap.get(idNum) : undefined;
      if (existing) {
        presentProgramIds.add(Number(existing.id));
        const changed =
          existing.title !== title ||
          (existing.schedule_date || '') !== scheduleDate ||
          (existing.facilitator || '') !== facilitator ||
          (existing.target_participants || '') !== targetParticipants ||
          existing.status !== status ||
          existing.participants_count !== pCount ||
          (existing.documentation_notes || '') !== docNotes ||
          (existing.evaluation_summary || '') !== evalSummary;
        if (changed) {
          db.prepare(
            `UPDATE literacy_programs SET title = ?, schedule_date = ?, facilitator = ?, target_participants = ?, participants_count = ?, status = ?, documentation_notes = ?, evaluation_summary = ? WHERE id = ?`
          ).run(title, scheduleDate, facilitator, targetParticipants, pCount, status, docNotes, evalSummary, existing.id);
          updatedCount++;
        }
      } else {
        const progIns = db.prepare(
          `INSERT INTO literacy_programs (title, schedule_date, facilitator, target_participants, participants_count, status, documentation_notes, evaluation_summary)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(title, scheduleDate, facilitator, targetParticipants, pCount, status, docNotes, evalSummary);
        const newProgId = Number(progIns.lastInsertRowid);
        programByIdMap.set(newProgId, { id: newProgId, title });
        presentProgramIds.add(newProgId);
        insertedCount++;
      }
    }

    // 9. Jurnal_Membaca (preloaded map avoids N+1 SQLite queries)
    const journalByIdMap = new Map<number, Record<string, any>>();
    for (const rj of db.prepare('SELECT * FROM reading_journals').all() as Array<Record<string, any>>) {
      journalByIdMap.set(Number(rj.id), rj);
    }
    for (const row of sheetMap.Jurnal_Membaca || []) {
      const studentName = cleanStr(row.student_name, 140);
      const bookTitle = cleanStr(row.book_title, 200);
      if (!studentName || !bookTitle) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Jurnal_Membaca.has(String(idNum))) continue;
        presentJournalIds.add(idNum);
        if (locallyEdited.Jurnal_Membaca.has(String(idNum))) continue;
      }
      const className = cleanStr(row.class_name, 50);
      const journalDate = normalizeSheetDate(row.journal_date, new Date().toISOString().slice(0, 10));
      const bookAuthor = cleanStr(row.book_author, 150);
      const summary = cleanStr(row.summary, 1000);
      const keyLesson = cleanStr(row.key_lesson, 600);
      const recommendation = cleanStr(row.recommendation, 500);

      const existing = Number.isInteger(idNum) && idNum > 0 ? journalByIdMap.get(idNum) : undefined;
      if (existing) {
        presentJournalIds.add(Number(existing.id));
        const changed =
          existing.student_name !== studentName ||
          (existing.class_name || '') !== className ||
          (existing.journal_date || '') !== journalDate ||
          existing.book_title !== bookTitle ||
          (existing.book_author || '') !== bookAuthor ||
          (existing.summary || '') !== summary ||
          (existing.key_lesson || '') !== keyLesson ||
          (existing.recommendation || '') !== recommendation;
        if (changed) {
          db.prepare(
            `UPDATE reading_journals SET student_name = ?, class_name = ?, journal_date = ?, book_title = ?, book_author = ?, summary = ?, key_lesson = ?, recommendation = ? WHERE id = ?`
          ).run(studentName, className, journalDate, bookTitle, bookAuthor, summary, keyLesson, recommendation, existing.id);
          updatedCount++;
        }
      } else {
        const jIns = db.prepare(
          `INSERT INTO reading_journals (student_name, class_name, journal_date, book_title, book_author, summary, key_lesson, recommendation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(studentName, className, journalDate, bookTitle, bookAuthor, summary, keyLesson, recommendation);
        const newJId = Number(jIns.lastInsertRowid);
        journalByIdMap.set(newJId, { id: newJId, student_name: studentName, book_title: bookTitle });
        presentJournalIds.add(newJId);
        insertedCount++;
      }
    }

    // 9b. Survei_Kepuasan (F-06 Survei Kepuasan Pemustaka; preloaded map avoids N+1 queries)
    const surveyByIdMap = new Map<number, Record<string, any>>();
    for (const sv of db.prepare('SELECT * FROM satisfaction_surveys').all() as Array<Record<string, any>>) {
      surveyByIdMap.set(Number(sv.id), sv);
    }
    const parseSurveyScoreCell = (val: unknown, fallback = 3): number => {
      const s = String(val ?? '').trim();
      const lead = s.match(/^([1-4])(?:\b|\s|\()/);
      if (lead) return Number(lead[1]);
      const n = Number(s);
      if (Number.isFinite(n) && n >= 1 && n <= 4) return Math.round(n);
      return fallback;
    };

    for (const row of sheetMap.Survei_Kepuasan || []) {
      const hasAnyValue = Boolean(
        cleanStr(row.survey_date, 20) ||
          cleanStr(row.respondent_role, 50) ||
          cleanStr(row.ease_finding_books, 20) ||
          cleanStr(row.staff_friendliness, 20) ||
          cleanStr(row.room_comfort, 20) ||
          cleanStr(row.collection_availability, 20) ||
          cleanStr(row.suggestion, 600)
      );
      if (!hasAnyValue) continue;

      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Survei_Kepuasan.has(String(idNum))) continue;
        presentSurveyIds.add(idNum);
        if (locallyEdited.Survei_Kepuasan.has(String(idNum))) continue;
      }

      const surveyDate = normalizeSheetDate(row.survey_date, new Date().toISOString().slice(0, 10));
      const respondentRole = cleanStr(row.respondent_role, 50) || 'Siswa';
      const easeFinding = parseSurveyScoreCell(row.ease_finding_books, 3);
      const staffFriendly = parseSurveyScoreCell(row.staff_friendliness, 3);
      const roomComfort = parseSurveyScoreCell(row.room_comfort, 3);
      const collectionAvail = parseSurveyScoreCell(row.collection_availability, 3);
      const suggestion = cleanStr(row.suggestion, 600);

      const existing = Number.isInteger(idNum) && idNum > 0 ? surveyByIdMap.get(idNum) : undefined;
      if (existing) {
        presentSurveyIds.add(Number(existing.id));
        const changed =
          (existing.survey_date || '') !== surveyDate ||
          (existing.respondent_role || 'Siswa') !== respondentRole ||
          Number(existing.ease_finding_books) !== easeFinding ||
          Number(existing.staff_friendliness) !== staffFriendly ||
          Number(existing.room_comfort) !== roomComfort ||
          Number(existing.collection_availability) !== collectionAvail ||
          (existing.suggestion || '') !== suggestion;
        if (changed) {
          db.prepare(
            `UPDATE satisfaction_surveys
             SET survey_date = ?, respondent_role = ?, ease_finding_books = ?, staff_friendliness = ?, room_comfort = ?, collection_availability = ?, suggestion = ?
             WHERE id = ?`
          ).run(surveyDate, respondentRole, easeFinding, staffFriendly, roomComfort, collectionAvail, suggestion, existing.id);
          updatedCount++;
        }
      } else if (Number.isInteger(idNum) && idNum > 0) {
        db.prepare(
          `INSERT INTO satisfaction_surveys (id, survey_date, respondent_role, ease_finding_books, staff_friendliness, room_comfort, collection_availability, suggestion)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(idNum, surveyDate, respondentRole, easeFinding, staffFriendly, roomComfort, collectionAvail, suggestion);
        surveyByIdMap.set(idNum, { id: idNum });
        presentSurveyIds.add(idNum);
        insertedCount++;
      } else {
        const svIns = db
          .prepare(
            `INSERT INTO satisfaction_surveys (survey_date, respondent_role, ease_finding_books, staff_friendliness, room_comfort, collection_availability, suggestion)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(surveyDate, respondentRole, easeFinding, staffFriendly, roomComfort, collectionAvail, suggestion);
        const newSvId = Number(svIns.lastInsertRowid);
        surveyByIdMap.set(newSvId, { id: newSvId });
        presentSurveyIds.add(newSvId);
        insertedCount++;
      }
    }

    // 10. Kunjungan (edit existing & insert new; preloaded map avoids N+1 queries)
    const visitByIdMap = new Map<number, Record<string, any>>();
    for (const v of db.prepare('SELECT * FROM visits').all() as Array<Record<string, any>>) {
      visitByIdMap.set(Number(v.id), v);
    }
    const kunjunganHeaderRow = (rangeLookup.get('kunjungan')?.[0] || []).map((h) =>
      String(h ?? '').trim().toLowerCase()
    );
    const kunjunganHasGenderCol = kunjunganHeaderRow.includes('gender') || kunjunganHeaderRow.includes('jenis_kelamin');
    for (const row of sheetMap.Kunjungan || []) {
      const visitorName = cleanStr(row.visitor_name, 140);
      if (!visitorName) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Kunjungan.has(String(idNum))) continue;
        presentVisitIds.add(idNum);
        if (locallyEdited.Kunjungan.has(String(idNum))) continue;
      }
      const vType = (row.visit_type || '').toUpperCase() === 'ROMBONGAN' ? 'ROMBONGAN' : 'INDIVIDU';
      const visitDate = normalizeSheetDate(row.visit_date, new Date().toISOString().slice(0, 10));
      const visitTime = normalizeSheetTime(row.visit_time, '08:00');
      const memberNo = cleanStr(row.member_number, 60);
      const className = cleanStr(row.class_name, 50);
      const groupCount = Math.max(1, Number(row.group_count) || 1);
      const purpose = cleanStr(row.purpose, 200);
      const parsedVGender = vType === 'INDIVIDU' ? normalizeSheetGender(row.gender || row.jenis_kelamin) : '';

      const existing = Number.isInteger(idNum) && idNum > 0 ? visitByIdMap.get(idNum) : undefined;

      if (existing) {
        presentVisitIds.add(Number(existing.id));
        const nextVGender = kunjunganHasGenderCol || parsedVGender !== '' ? parsedVGender : existing.gender || '';
        const changed =
          existing.visit_date !== visitDate ||
          existing.visit_time !== visitTime ||
          existing.visit_type !== vType ||
          (existing.member_number_snapshot || '') !== memberNo ||
          existing.visitor_name !== visitorName ||
          (existing.class_name_snapshot || '') !== className ||
          Number(existing.group_count) !== groupCount ||
          (existing.purpose || '') !== purpose ||
          (existing.gender || '') !== nextVGender;
        if (changed) {
          db.prepare(
            `UPDATE visits SET visit_date = ?, visit_time = ?, visit_type = ?, member_number_snapshot = ?, visitor_name = ?, class_name_snapshot = ?, group_count = ?, purpose = ?, gender = ? WHERE id = ?`
          ).run(visitDate, visitTime, vType, memberNo, visitorName, className, groupCount, purpose, nextVGender, existing.id);
          updatedCount++;
        }
      } else {
        const vIns = db.prepare(
          `INSERT INTO visits (visit_date, visit_time, visit_type, member_number_snapshot, visitor_name, gender, class_name_snapshot, group_count, purpose, recorded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          visitDate,
          visitTime,
          vType,
          memberNo,
          visitorName,
          parsedVGender,
          className,
          groupCount,
          purpose,
          cleanStr(row.recorded_by, 100) || `${actorUsername} (Sheets)`
        );
        const newVId = Number(vIns.lastInsertRowid);
        visitByIdMap.set(newVId, { id: newVId });
        presentVisitIds.add(newVId);
        insertedCount++;
      }
    }

    // 11. Administrasi_SOP (preloaded map avoids N+1 queries)
    const adminDocByIdMap = new Map<number, Record<string, any>>();
    for (const ad of db.prepare('SELECT * FROM admin_documents').all() as Array<Record<string, any>>) {
      adminDocByIdMap.set(Number(ad.id), ad);
    }
    for (const row of sheetMap.Administrasi_SOP || []) {
      const title = cleanStr(row.title, 200);
      const docType = cleanStr(row.doc_type, 40);
      if (!title || !docType) continue;
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Administrasi_SOP.has(String(idNum))) continue;
        presentAdminDocIds.add(idNum);
        if (locallyEdited.Administrasi_SOP.has(String(idNum))) continue;
      }
      const docNumber = cleanStr(row.doc_number, 60);
      const docDate = normalizeSheetDate(row.doc_date, new Date().toISOString().slice(0, 10));
      const partyUnit = cleanStr(row.party_unit, 150);
      const summary = cleanStr(row.summary, 2000);
      const status = ['DRAFT', 'DIAJUKAN', 'DISETUJUI', 'ARSIP'].includes((row.status || '').toUpperCase())
        ? row.status.toUpperCase()
        : 'DRAFT';
      const approvedBy = cleanStr(row.approved_by, 100);

      const existing = Number.isInteger(idNum) && idNum > 0 ? adminDocByIdMap.get(idNum) : undefined;
      if (existing) {
        presentAdminDocIds.add(Number(existing.id));
        const changed =
          existing.doc_type !== docType ||
          (existing.doc_number || '') !== docNumber ||
          (existing.doc_date || '') !== docDate ||
          existing.title !== title ||
          (existing.party_unit || '') !== partyUnit ||
          (existing.summary || '') !== summary ||
          existing.status !== status ||
          (existing.approved_by || '') !== approvedBy;
        if (changed) {
          db.prepare(
            "UPDATE admin_documents SET doc_type = ?, doc_number = ?, doc_date = ?, title = ?, party_unit = ?, summary = ?, status = ?, approved_by = ?, updated_at = datetime('now') WHERE id = ?"
          ).run(docType, docNumber, docDate, title, partyUnit, summary, status, approvedBy, existing.id);
          updatedCount++;
        }
      } else {
        const docIns = db.prepare(
          `INSERT INTO admin_documents (doc_type, doc_number, doc_date, title, party_unit, summary, status, created_by, approved_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          docType,
          docNumber,
          docDate,
          title,
          partyUnit,
          summary,
          status,
          cleanStr(row.created_by, 100) || `${actorUsername} (Sheets)`,
          approvedBy
        );
        const newDocId = Number(docIns.lastInsertRowid);
        adminDocByIdMap.set(newDocId, { id: newDocId });
        presentAdminDocIds.add(newDocId);
        insertedCount++;
      }
    }

    // 11b. Keuangan_Perpustakaan (Pemasukan & Pengeluaran Manual 2 arah; preloaded map avoids N+1 queries)
    const financeByIdMap = new Map<number, Record<string, any>>();
    for (const fe of db.prepare('SELECT * FROM library_finance_entries').all() as Array<Record<string, any>>) {
      financeByIdMap.set(Number(fe.id), fe);
    }
    for (const row of sheetMap.Keuangan_Perpustakaan || []) {
      const description = cleanStr(row.description, 300);
      const amount = parseSheetMoneyInt(row.amount, 0);
      if (!description || amount <= 0 || amount > 1_000_000_000_000) continue;

      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Keuangan_Perpustakaan.has(String(idNum))) continue;
        presentFinanceIds.add(idNum);
        if (locallyEdited.Keuangan_Perpustakaan.has(String(idNum))) continue;
      }

      const rawType = cleanStr(row.entry_type, 30).toUpperCase();
      const entryType: 'PEMASUKAN' | 'PENGELUARAN' =
        rawType.includes('PENGELUARAN') ||
        rawType.includes('KELUAR') ||
        rawType.includes('EXPENSE') ||
        rawType === '-'
          ? 'PENGELUARAN'
          : 'PEMASUKAN';
      const entryDate = normalizeSheetDate(row.entry_date, new Date().toISOString().slice(0, 10));
      const category =
        cleanStr(row.category, 80) ||
        (entryType === 'PEMASUKAN' ? 'Pemasukan Lainnya' : 'Pengeluaran Operasional');
      const referenceNote = cleanStr(row.reference_note, 150);
      const recordedBy = cleanStr(row.recorded_by, 100) || `${actorUsername} (Sheets)`;

      const existing = Number.isInteger(idNum) && idNum > 0 ? financeByIdMap.get(idNum) : undefined;

      if (existing) {
        presentFinanceIds.add(Number(existing.id));
        const changed =
          (existing.entry_date || '') !== entryDate ||
          existing.entry_type !== entryType ||
          (existing.category || '') !== category ||
          existing.description !== description ||
          Number(existing.amount) !== amount ||
          (existing.reference_note || '') !== referenceNote ||
          (existing.recorded_by || '') !== recordedBy;
        if (changed) {
          db.prepare(
            `UPDATE library_finance_entries
             SET entry_date = ?, entry_type = ?, category = ?, description = ?, amount = ?, reference_note = ?, recorded_by = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(entryDate, entryType, category, description, amount, referenceNote, recordedBy, existing.id);
          sheetModifiedFinanceIds.add(Number(existing.id));
          updatedCount++;
        }
      } else if (Number.isInteger(idNum) && idNum > 0) {
        db.prepare(
          `INSERT INTO library_finance_entries (id, entry_date, entry_type, category, description, amount, reference_note, recorded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(idNum, entryDate, entryType, category, description, amount, referenceNote, recordedBy);
        financeByIdMap.set(idNum, { id: idNum });
        presentFinanceIds.add(idNum);
        sheetModifiedFinanceIds.add(idNum);
        insertedCount++;
      } else {
        const finIns = db
          .prepare(
            `INSERT INTO library_finance_entries (entry_date, entry_type, category, description, amount, reference_note, recorded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(entryDate, entryType, category, description, amount, referenceNote, recordedBy);
        const newFinId = Number(finIns.lastInsertRowid);
        financeByIdMap.set(newFinId, { id: newFinId });
        presentFinanceIds.add(newFinId);
        sheetModifiedFinanceIds.add(newFinId);
        insertedCount++;
      }
    }

    // 11c. Stock_Opname, Daftar_Buku_Rusak & Daftar_Buku_Hilang (Sinkronisasi 2 Arah — Riwayat TIDAK pernah dihapus otomatis)
    const deletedOpnameCodes = getDeletedOpnameCodes(db);
    if (deletedOpnameCodes.size > 0) {
      const localSoRows = db.prepare('SELECT id, opname_code FROM stock_opnames').all() as Array<{
        id: number;
        opname_code: string;
      }>;
      for (const soRow of localSoRows) {
        const codeUpper = String(soRow.opname_code || '').trim().toUpperCase();
        if (codeUpper && deletedOpnameCodes.has(codeUpper)) {
          db.prepare('DELETE FROM stock_opnames WHERE id = ?').run(soRow.id);
          deletedCount++;
          needPushBackFromStockOpname = true;
        }
      }
    }

    const restoredOpnameByCode = new Map<string, number>();
    const printDefaults = getSchoolPrintDefaults(db);
    for (const row of sheetMap.Stock_Opname || []) {
      const idNum = Number(row.id);
      const opnameCode = cleanStr(row.opname_code, 60);
      if (!Number.isInteger(idNum) || idNum <= 0 || !opnameCode) continue;
      const opnameCodeUpper = opnameCode.toUpperCase();
      if (deletedOpnameCodes.has(opnameCodeUpper) || locallyDeleted.Stock_Opname.has(String(idNum))) {
        needPushBackFromStockOpname = true;
        continue;
      }
      presentStockOpnameIds.add(idNum);
      if (locallyEdited.Stock_Opname.has(String(idNum))) continue;
      const existing = db
        .prepare('SELECT * FROM stock_opnames WHERE id = ? OR opname_code = ? LIMIT 1')
        .get(idNum, opnameCode) as Record<string, any> | undefined;
      const opnameDate = normalizeSheetDate(row.opname_date, existing?.opname_date || new Date().toISOString().slice(0, 10));
      const baNumber = cleanStr(row.ba_number, 100);
      const academicYear = cleanStr(row.academic_year, 30) || existing?.academic_year || printDefaults.academicYear;
      const teamMembers = cleanStr(row.team_members, 250) || existing?.team_members || actorUsername;
      const rawStatus = cleanStr(row.status, 30).toUpperCase();
      const rowStatus: 'BERJALAN' | 'MENUNGGU_PENGESAHAN' | 'DISAHKAN' =
        rawStatus === 'DISAHKAN' || rawStatus === 'MENUNGGU_PENGESAHAN' ? rawStatus : 'BERJALAN';
      const approvedBy = cleanStr(row.approved_by, 120) || null;

      if (!existing) {
        const rawScope = cleanStr(row.scope_type, 20).toUpperCase();
        const scopeType: 'ALL' | 'RAK' | 'DDC' =
          rawScope === 'RAK' || rawScope === 'DDC' ? rawScope : 'ALL';
        const scopeLabel = cleanStr(row.scope_label, 140) || 'Seluruh Koleksi';
        const totExpected = parseSheetMoneyInt(row.total_expected, 0);
        const totFound = parseSheetMoneyInt(row.total_found, 0);
        const totMinor = parseSheetMoneyInt(row.total_minor_damage, 0);
        const totBorrowed = parseSheetMoneyInt(row.total_borrowed, 0);
        const totHeavy = parseSheetMoneyInt(row.total_heavy_damage, 0);
        const totMissing = parseSheetMoneyInt(row.total_missing, 0);
        const totDamaged = totMinor + totHeavy;
        db.prepare(
          `INSERT INTO stock_opnames (
             id, opname_code, opname_date, scope_type, scope_value, scope_label,
             ba_number, academic_year, headmaster_name, head_library_name,
             executor_name, team_members, total_expected, total_found, total_minor_damage,
             total_borrowed, total_heavy_damage, total_missing, total_damaged,
             status, approved_by, approved_at, created_by, updated_at
           ) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          idNum,
          opnameCode,
          opnameDate,
          scopeType,
          scopeLabel,
          baNumber,
          academicYear,
          printDefaults.headmasterName,
          printDefaults.headLibraryName,
          teamMembers,
          teamMembers,
          totExpected,
          totFound,
          totMinor,
          totBorrowed,
          totHeavy,
          totMissing,
          totDamaged,
          rowStatus,
          approvedBy,
          rowStatus === 'DISAHKAN' ? `${opnameDate} 00:00:00` : null,
          teamMembers,
          `${opnameDate} 00:00:00`
        );
        restoredOpnameByCode.set(opnameCode, idNum);
        insertedCount++;
      } else {
        presentStockOpnameIds.add(Number(existing.id));
        const shouldApprove = rowStatus === 'DISAHKAN' && existing.status !== 'DISAHKAN';
        if (
          existing.opname_date !== opnameDate ||
          (existing.ba_number || '') !== baNumber ||
          (existing.academic_year || '') !== academicYear ||
          (existing.team_members || '') !== teamMembers ||
          shouldApprove
        ) {
          db.prepare(
            `UPDATE stock_opnames
             SET opname_date = ?, ba_number = ?, academic_year = ?, team_members = ?,
                 status = ?, approved_by = ?, approved_at = COALESCE(approved_at, CASE WHEN ? = 'DISAHKAN' THEN datetime('now') ELSE NULL END)
             WHERE id = ?`
          ).run(
            opnameDate,
            baNumber,
            academicYear,
            teamMembers,
            shouldApprove ? 'DISAHKAN' : existing.status,
            shouldApprove ? approvedBy : existing.approved_by,
            shouldApprove ? 'DISAHKAN' : existing.status,
            existing.id
          );
          updatedCount++;
        }
      }
    }

    const latestSoRow = db
      .prepare(
        "SELECT id, opname_code, status FROM stock_opnames ORDER BY replace(replace(COALESCE(NULLIF(updated_at, ''), created_at), 'T', ' '), 'Z', '') DESC, id DESC LIMIT 1"
      )
      .get() as { id: number; opname_code: string; status: string } | undefined;

    for (const row of sheetMap.Daftar_Buku_Rusak || []) {
      const targetOpCodeRow = cleanStr(row.opname_code, 60);
      if (targetOpCodeRow && deletedOpnameCodes.has(targetOpCodeRow.toUpperCase())) {
        needPushBackFromStockOpname = true;
        continue;
      }
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Daftar_Buku_Rusak.has(String(idNum))) continue;
        presentDamagedItemIds.add(idNum);
        if (locallyEdited.Daftar_Buku_Rusak.has(String(idNum))) continue;
        const cur = db
          .prepare(
            `SELECT soi.*, so.status as op_status
             FROM stock_opname_items soi JOIN stock_opnames so ON so.id = soi.opname_id
             WHERE soi.id = ?`
          )
          .get(idNum) as Record<string, any> | undefined;
        if (!cur) {
          const targetOpCode = cleanStr(row.opname_code, 60);
          const restoredId = restoredOpnameByCode.get(targetOpCode);
          const code = cleanStr(row.barcode_eksemplar, 80);
          if (restoredId && code) {
            const copyRow = db
              .prepare(
                `SELECT bc.id, bc.accession_number, bc.barcode, bc.status as copy_status,
                        t.title, t.author, t.publisher, t.publish_year, t.ddc_class, COALESCE(r.code, '') as rack_code
                 FROM book_copies bc
                 JOIN book_titles t ON t.id = bc.title_id
                 LEFT JOIN racks r ON r.id = bc.rack_id
                 WHERE UPPER(bc.accession_number) = UPPER(?) OR UPPER(bc.barcode) = UPPER(?)
                 LIMIT 1`
              )
              .get(code, code) as Record<string, any> | undefined;
            if (copyRow) {
              const rawCat = cleanStr(row.kategori_kerusakan, 40);
              const nextFinding = rawCat.toLowerCase().includes('ringan') ? 'RUSAK_RINGAN' : 'RUSAK_BERAT';
              const nextCategory = normalizeDamageCategory(nextFinding, rawCat);
              const nextDetail = cleanStr(row.detail_kerusakan_fisik, 300);
              const nextPlan = cleanStr(row.rencana_tindak_lanjut, 300);
              const pubYear = cleanStr(row.penerbit_tahun, 120) || [copyRow.publisher, copyRow.publish_year].filter(Boolean).join(' / ') || '-';
              const idTaken = db.prepare('SELECT 1 FROM stock_opname_items WHERE id = ?').get(idNum);
              if (idTaken) {
                db.prepare(
                  `INSERT INTO stock_opname_items (
                     opname_id, copy_id, accession_number_snapshot, barcode_snapshot, ddc_class_snapshot,
                     title_snapshot, author_snapshot, publisher_year_snapshot, rack_code_snapshot,
                     finding, damage_category, physical_damage_detail, follow_up_plan, last_system_status, checked_by
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                ).run(
                  restoredId,
                  copyRow.id,
                  copyRow.accession_number,
                  copyRow.barcode || copyRow.accession_number,
                  cleanStr(row.no_klasifikasi_ddc, 40) || copyRow.ddc_class || '',
                  cleanStr(row.judul_buku, 200) || copyRow.title,
                  cleanStr(row.pengarang, 120) || copyRow.author || '-',
                  pubYear,
                  copyRow.rack_code || '',
                  nextFinding,
                  nextCategory,
                  nextDetail,
                  nextPlan,
                  copyRow.copy_status || 'TERSEDIA',
                  `${actorUsername} (Sheets)`
                );
              } else {
                db.prepare(
                  `INSERT INTO stock_opname_items (
                     id, opname_id, copy_id, accession_number_snapshot, barcode_snapshot, ddc_class_snapshot,
                     title_snapshot, author_snapshot, publisher_year_snapshot, rack_code_snapshot,
                     finding, damage_category, physical_damage_detail, follow_up_plan, last_system_status, checked_by
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
                ).run(
                  idNum,
                  restoredId,
                  copyRow.id,
                  copyRow.accession_number,
                  copyRow.barcode || copyRow.accession_number,
                  cleanStr(row.no_klasifikasi_ddc, 40) || copyRow.ddc_class || '',
                  cleanStr(row.judul_buku, 200) || copyRow.title,
                  cleanStr(row.pengarang, 120) || copyRow.author || '-',
                  pubYear,
                  copyRow.rack_code || '',
                  nextFinding,
                  nextCategory,
                  nextDetail,
                  nextPlan,
                  copyRow.copy_status || 'TERSEDIA',
                  `${actorUsername} (Sheets)`
                );
              }
            }
          }
          continue;
        }
        if (cur.op_status === 'DISAHKAN') continue;
        const rawCat = cleanStr(row.kategori_kerusakan, 40);
        const nextFinding = rawCat.toLowerCase().includes('ringan') ? 'RUSAK_RINGAN' : 'RUSAK_BERAT';
        const nextCategory = normalizeDamageCategory(nextFinding, rawCat);
        const nextDetail = cleanStr(row.detail_kerusakan_fisik, 300);
        const nextPlan = cleanStr(row.rencana_tindak_lanjut, 300);
        if (
          cur.finding !== nextFinding ||
          (cur.damage_category || '') !== nextCategory ||
          (cur.physical_damage_detail || '') !== nextDetail ||
          (cur.follow_up_plan || '') !== nextPlan
        ) {
          db.prepare(
            `UPDATE stock_opname_items
             SET finding = ?, damage_category = ?, physical_damage_detail = ?, follow_up_plan = ?, checked_by = ?, checked_at = datetime('now')
             WHERE id = ?`
          ).run(nextFinding, nextCategory, nextDetail, nextPlan, `${actorUsername} (Sheets)`, cur.id);
          touchedOpnameIds.add(Number(cur.opname_id));
          updatedCount++;
        }
      } else {
        const code = cleanStr(row.barcode_eksemplar, 80);
        const targetOpCode = targetOpCodeRow;
        const targetSo = targetOpCode
          ? (db.prepare('SELECT id, status FROM stock_opnames WHERE UPPER(opname_code) = UPPER(?)').get(targetOpCode) as
              | { id: number; status: string }
              | undefined)
          : latestSoRow;
        if (!code || !targetSo || targetSo.status === 'DISAHKAN') continue;
        const matched = db
          .prepare(
            `SELECT * FROM stock_opname_items
             WHERE opname_id = ?
               AND (UPPER(accession_number_snapshot) = UPPER(?) OR UPPER(barcode_snapshot) = UPPER(?))
             LIMIT 1`
          )
          .get(targetSo.id, code, code) as Record<string, any> | undefined;
        if (!matched) continue;
        presentDamagedItemIds.add(Number(matched.id));
        const rawCat = cleanStr(row.kategori_kerusakan, 40);
        const nextFinding = rawCat.toLowerCase().includes('ringan') ? 'RUSAK_RINGAN' : 'RUSAK_BERAT';
        const nextCategory = normalizeDamageCategory(nextFinding, rawCat);
        const nextDetail = cleanStr(row.detail_kerusakan_fisik, 300);
        const nextPlan = cleanStr(row.rencana_tindak_lanjut, 300);
        db.prepare(
          `UPDATE stock_opname_items
           SET finding = ?, damage_category = ?, physical_damage_detail = ?, follow_up_plan = ?, checked_by = ?, checked_at = datetime('now')
           WHERE id = ?`
        ).run(nextFinding, nextCategory, nextDetail, nextPlan, `${actorUsername} (Sheets)`, matched.id);
        touchedOpnameIds.add(targetSo.id);
        updatedCount++;
      }
    }

    for (const row of sheetMap.Daftar_Buku_Hilang || []) {
      const targetOpCodeRow = cleanStr(row.opname_code, 60);
      if (targetOpCodeRow && deletedOpnameCodes.has(targetOpCodeRow.toUpperCase())) {
        needPushBackFromStockOpname = true;
        continue;
      }
      const idNum = Number(row.id);
      if (Number.isInteger(idNum) && idNum > 0) {
        if (locallyDeleted.Daftar_Buku_Hilang.has(String(idNum))) continue;
        presentMissingItemIds.add(idNum);
        if (locallyEdited.Daftar_Buku_Hilang.has(String(idNum))) continue;
        const cur = db
          .prepare(
            `SELECT soi.*, so.status as op_status
             FROM stock_opname_items soi JOIN stock_opnames so ON so.id = soi.opname_id
             WHERE soi.id = ?`
          )
          .get(idNum) as Record<string, any> | undefined;
        if (!cur) {
          const targetOpCode = cleanStr(row.opname_code, 60);
          const restoredId = restoredOpnameByCode.get(targetOpCode);
          const code = cleanStr(row.barcode_eksemplar, 80);
          if (restoredId && code) {
            const copyRow = db
              .prepare(
                `SELECT bc.id, bc.accession_number, bc.barcode, bc.status as copy_status,
                        t.title, t.author, t.publisher, t.publish_year, t.ddc_class, COALESCE(r.code, '') as rack_code
                 FROM book_copies bc
                 JOIN book_titles t ON t.id = bc.title_id
                 LEFT JOIN racks r ON r.id = bc.rack_id
                 WHERE UPPER(bc.accession_number) = UPPER(?) OR UPPER(bc.barcode) = UPPER(?)
                 LIMIT 1`
              )
              .get(code, code) as Record<string, any> | undefined;
            if (copyRow) {
              const nextBorrower = cleanStr(row.peminjam_terakhir, 200) || lookupLastBorrowerSnapshot(db, Number(copyRow.id));
              const nextPlan = cleanStr(row.keterangan_tindak_lanjut, 300);
              const pubYear = cleanStr(row.penerbit_tahun, 120) || [copyRow.publisher, copyRow.publish_year].filter(Boolean).join(' / ') || '-';
              const idTaken = db.prepare('SELECT 1 FROM stock_opname_items WHERE id = ?').get(idNum);
              if (idTaken) {
                db.prepare(
                  `INSERT INTO stock_opname_items (
                     opname_id, copy_id, accession_number_snapshot, barcode_snapshot, ddc_class_snapshot,
                     title_snapshot, author_snapshot, publisher_year_snapshot, rack_code_snapshot,
                     finding, damage_category, last_system_status, last_borrower_snapshot, follow_up_plan, checked_by
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'TIDAK_DITEMUKAN', '', ?, ?, ?, ?)`
                ).run(
                  restoredId,
                  copyRow.id,
                  copyRow.accession_number,
                  copyRow.barcode || copyRow.accession_number,
                  cleanStr(row.no_klasifikasi_ddc, 40) || copyRow.ddc_class || '',
                  cleanStr(row.judul_buku, 200) || copyRow.title,
                  cleanStr(row.pengarang, 120) || copyRow.author || '-',
                  pubYear,
                  copyRow.rack_code || '',
                  cleanStr(row.status_terakhir_di_sistem, 40) || copyRow.copy_status || 'TERSEDIA',
                  nextBorrower,
                  nextPlan,
                  `${actorUsername} (Sheets)`
                );
              } else {
                db.prepare(
                  `INSERT INTO stock_opname_items (
                     id, opname_id, copy_id, accession_number_snapshot, barcode_snapshot, ddc_class_snapshot,
                     title_snapshot, author_snapshot, publisher_year_snapshot, rack_code_snapshot,
                     finding, damage_category, last_system_status, last_borrower_snapshot, follow_up_plan, checked_by
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'TIDAK_DITEMUKAN', '', ?, ?, ?, ?)`
                ).run(
                  idNum,
                  restoredId,
                  copyRow.id,
                  copyRow.accession_number,
                  copyRow.barcode || copyRow.accession_number,
                  cleanStr(row.no_klasifikasi_ddc, 40) || copyRow.ddc_class || '',
                  cleanStr(row.judul_buku, 200) || copyRow.title,
                  cleanStr(row.pengarang, 120) || copyRow.author || '-',
                  pubYear,
                  copyRow.rack_code || '',
                  cleanStr(row.status_terakhir_di_sistem, 40) || copyRow.copy_status || 'TERSEDIA',
                  nextBorrower,
                  nextPlan,
                  `${actorUsername} (Sheets)`
                );
              }
            }
          }
          continue;
        }
        if (cur.op_status === 'DISAHKAN') continue;
        const nextBorrower = cleanStr(row.peminjam_terakhir, 200) || lookupLastBorrowerSnapshot(db, Number(cur.copy_id));
        const nextPlan = cleanStr(row.keterangan_tindak_lanjut, 300);
        if (
          cur.finding !== 'TIDAK_DITEMUKAN' ||
          (cur.last_borrower_snapshot || '') !== nextBorrower ||
          (cur.follow_up_plan || '') !== nextPlan
        ) {
          db.prepare(
            `UPDATE stock_opname_items
             SET finding = 'TIDAK_DITEMUKAN', damage_category = '', last_borrower_snapshot = ?, follow_up_plan = ?, checked_by = ?, checked_at = datetime('now')
             WHERE id = ?`
          ).run(nextBorrower, nextPlan, `${actorUsername} (Sheets)`, cur.id);
          touchedOpnameIds.add(Number(cur.opname_id));
          updatedCount++;
        }
      } else {
        const code = cleanStr(row.barcode_eksemplar, 80);
        const targetOpCode = targetOpCodeRow;
        const targetSo = targetOpCode
          ? (db.prepare('SELECT id, status FROM stock_opnames WHERE UPPER(opname_code) = UPPER(?)').get(targetOpCode) as
              | { id: number; status: string }
              | undefined)
          : latestSoRow;
        if (!code || !targetSo || targetSo.status === 'DISAHKAN') continue;
        const matched = db
          .prepare(
            `SELECT * FROM stock_opname_items
             WHERE opname_id = ?
               AND (UPPER(accession_number_snapshot) = UPPER(?) OR UPPER(barcode_snapshot) = UPPER(?))
             LIMIT 1`
          )
          .get(targetSo.id, code, code) as Record<string, any> | undefined;
        if (!matched) continue;
        presentMissingItemIds.add(Number(matched.id));
        const nextBorrower = cleanStr(row.peminjam_terakhir, 200) || lookupLastBorrowerSnapshot(db, Number(matched.copy_id));
        const nextPlan = cleanStr(row.keterangan_tindak_lanjut, 300);
        db.prepare(
          `UPDATE stock_opname_items
           SET finding = 'TIDAK_DITEMUKAN', damage_category = '', last_borrower_snapshot = ?, follow_up_plan = ?, checked_by = ?, checked_at = datetime('now')
           WHERE id = ?`
        ).run(nextBorrower, nextPlan, `${actorUsername} (Sheets)`, matched.id);
        touchedOpnameIds.add(targetSo.id);
        updatedCount++;
      }
    }

    if (latestSoRow && latestSoRow.status !== 'DISAHKAN' && !options?.isInitialConnectPull) {
      if (validHeaderTabs.has('Daftar_Buku_Rusak')) {
        const damagedInDb = db
          .prepare(
            "SELECT id, finding FROM stock_opname_items WHERE opname_id = ? AND finding IN ('RUSAK_RINGAN','RUSAK_BERAT','RUSAK','PERLU_KOREKSI')"
          )
          .all(latestSoRow.id) as Array<{ id: number; finding: string }>;
        for (const it of damagedInDb) {
          if (
            !presentDamagedItemIds.has(it.id) &&
            !presentMissingItemIds.has(it.id) &&
            !locallyEdited.Daftar_Buku_Rusak.has(String(it.id)) &&
            localDiff.baseKeys.Daftar_Buku_Rusak.has(String(it.id))
          ) {
            db.prepare(
              "UPDATE stock_opname_items SET finding = 'SESUAI', damage_category = '', physical_damage_detail = '', follow_up_plan = '', checked_at = datetime('now') WHERE id = ?"
            ).run(it.id);
            touchedOpnameIds.add(latestSoRow.id);
            deletedCount++;
          }
        }
      }
      if (validHeaderTabs.has('Daftar_Buku_Hilang')) {
        const missingInDb = db
          .prepare("SELECT id FROM stock_opname_items WHERE opname_id = ? AND finding = 'TIDAK_DITEMUKAN'")
          .all(latestSoRow.id) as Array<{ id: number }>;
        for (const it of missingInDb) {
          if (
            !presentMissingItemIds.has(it.id) &&
            !presentDamagedItemIds.has(it.id) &&
            !locallyEdited.Daftar_Buku_Hilang.has(String(it.id)) &&
            localDiff.baseKeys.Daftar_Buku_Hilang.has(String(it.id))
          ) {
            db.prepare(
              "UPDATE stock_opname_items SET finding = 'SESUAI', damage_category = '', follow_up_plan = '', checked_at = datetime('now') WHERE id = ?"
            ).run(it.id);
            touchedOpnameIds.add(latestSoRow.id);
            deletedCount++;
          }
        }
      }
    }

    // Riwayat Stock Opname TIDAK PERNAH dihapus otomatis saat pull dari Spreadsheet — hanya bisa dihapus manual lewat tombol Hapus Sesi.
    if (validHeaderTabs.has('Stock_Opname') && !options?.isInitialConnectPull && !options?.skipPushBack) {
      const localOpnames = db.prepare('SELECT id FROM stock_opnames').all() as Array<{ id: number }>;
      if (localOpnames.some((so) => !presentStockOpnameIds.has(so.id))) {
        needPushBackFromStockOpname = true;
      }
    }

    for (const opId of touchedOpnameIds) {
      recomputeOpnameTotals(db, opId);
      needPushBackFromStockOpname = true;
    }

    // 12. Sinkronisasi Penghapusan Baris dari Google Spreadsheet (urut terbalik sesuai Foreign Key)
    if (validHeaderTabs.has('Keuangan_Perpustakaan')) {
      for (const r of db.prepare('SELECT id FROM library_finance_entries').all() as Array<{ id: number }>) {
        if (!presentFinanceIds.has(r.id) && shouldDeleteMissingKey('Keuangan_Perpustakaan', String(r.id))) {
          db.prepare('DELETE FROM library_finance_entries WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Jurnal_Membaca')) {
      for (const r of db.prepare('SELECT id FROM reading_journals').all() as Array<{ id: number }>) {
        if (!presentJournalIds.has(r.id) && shouldDeleteMissingKey('Jurnal_Membaca', String(r.id))) {
          db.prepare('DELETE FROM reading_journals WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Survei_Kepuasan')) {
      for (const r of db.prepare('SELECT id FROM satisfaction_surveys').all() as Array<{ id: number }>) {
        if (!presentSurveyIds.has(r.id) && shouldDeleteMissingKey('Survei_Kepuasan', String(r.id))) {
          db.prepare('DELETE FROM satisfaction_surveys WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Kunjungan')) {
      for (const r of db.prepare('SELECT id FROM visits').all() as Array<{ id: number }>) {
        if (!presentVisitIds.has(r.id) && shouldDeleteMissingKey('Kunjungan', String(r.id))) {
          db.prepare('DELETE FROM visits WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Literasi_Program')) {
      for (const r of db.prepare('SELECT id FROM literacy_programs').all() as Array<{ id: number }>) {
        if (!presentProgramIds.has(r.id) && shouldDeleteMissingKey('Literasi_Program', String(r.id))) {
          db.prepare('DELETE FROM literacy_programs WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Administrasi_SOP')) {
      for (const r of db.prepare('SELECT id FROM admin_documents').all() as Array<{ id: number }>) {
        if (!presentAdminDocIds.has(r.id) && shouldDeleteMissingKey('Administrasi_SOP', String(r.id))) {
          db.prepare('DELETE FROM admin_documents WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Inventaris_Sarana')) {
      for (const r of db.prepare('SELECT id FROM inventory_assets WHERE archived_at IS NULL').all() as Array<{ id: number }>) {
        if (!presentAssetIds.has(r.id) && shouldDeleteMissingKey('Inventaris_Sarana', String(r.id))) {
          db.prepare("UPDATE inventory_assets SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Sirkulasi')) {
      for (const r of db.prepare('SELECT id, copy_id, status FROM loans').all() as Array<{ id: number; copy_id: number; status: string }>) {
        if (!presentLoanIds.has(r.id) && shouldDeleteMissingKey('Sirkulasi', String(r.id))) {
          if (['DIPINJAM', 'TERLAMBAT'].includes(r.status)) {
            db.prepare("UPDATE book_copies SET status = 'TERSEDIA', updated_at = datetime('now') WHERE id = ? AND status = 'DIPINJAM'").run(r.copy_id);
          }
          db.prepare('DELETE FROM circulation_incidents WHERE loan_id = ?').run(r.id);
          db.prepare('DELETE FROM loans WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
    }

    if (validHeaderTabs.has('Eksemplar')) {
      for (const r of db.prepare('SELECT id FROM book_copies WHERE archived_at IS NULL').all() as Array<{ id: number }>) {
        if (!presentCopyIds.has(r.id) && shouldDeleteMissingKey('Eksemplar', String(r.id))) {
          const activeLoan = db
            .prepare("SELECT id FROM loans WHERE copy_id = ? AND status IN ('DIPINJAM','TERLAMBAT') LIMIT 1")
            .get(r.id);
          if (!activeLoan) {
            db.prepare("UPDATE book_copies SET archived_at = datetime('now'), status = 'DIHAPUS', updated_at = datetime('now') WHERE id = ?").run(r.id);
            deletedCount++;
          }
        }
      }
    }

    if (validHeaderTabs.has('Judul_Koleksi')) {
      for (const r of db.prepare('SELECT id FROM book_titles WHERE archived_at IS NULL').all() as Array<{ id: number }>) {
        if (!presentTitleIds.has(r.id) && shouldDeleteMissingKey('Judul_Koleksi', String(r.id))) {
          const activeLoan = db
            .prepare(
              `SELECT l.id FROM loans l JOIN book_copies bc ON bc.id = l.copy_id
               WHERE bc.title_id = ? AND l.status IN ('DIPINJAM','TERLAMBAT') LIMIT 1`
            )
            .get(r.id);
          if (!activeLoan) {
            db.prepare(
              "UPDATE book_copies SET archived_at = datetime('now'), status = 'DIHAPUS', updated_at = datetime('now') WHERE title_id = ? AND archived_at IS NULL AND status != 'DIPINJAM'"
            ).run(r.id);
            db.prepare("UPDATE book_titles SET archived_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(r.id);
            deletedCount++;
          }
        }
      }
    }

    if (validHeaderTabs.has('Anggota')) {
      for (const r of db.prepare('SELECT id FROM members WHERE archived_at IS NULL').all() as Array<{ id: number }>) {
        if (!presentMemberIds.has(r.id) && shouldDeleteMissingKey('Anggota', String(r.id))) {
          const activeLoan = db
            .prepare("SELECT id FROM loans WHERE member_id = ? AND status IN ('DIPINJAM','TERLAMBAT') LIMIT 1")
            .get(r.id);
          if (!activeLoan) {
            db.prepare("UPDATE members SET archived_at = datetime('now'), status = 'NONAKTIF', updated_at = datetime('now') WHERE id = ?").run(r.id);
            deletedCount++;
          }
        }
      }
    }

    if (validHeaderTabs.has('Master_Kelas_Rak_Kategori') && (sheetMap.Master_Kelas_Rak_Kategori?.length || 0) > 0) {
      for (const c of db.prepare('SELECT id, name FROM classes WHERE is_active = 1').all() as Array<{ id: number; name: string }>) {
        const key = `KELAS|${c.name.toUpperCase()}`;
        if (!presentMasterKeys.has(key) && shouldDeleteMissingKey('Master_Kelas_Rak_Kategori', key)) {
          db.prepare('UPDATE classes SET is_active = 0 WHERE id = ?').run(c.id);
          deletedCount++;
        }
      }
      for (const c of db.prepare('SELECT id, code FROM categories WHERE is_active = 1').all() as Array<{ id: number; code: string }>) {
        const key = `KATEGORI|${c.code.toUpperCase()}`;
        if (!presentMasterKeys.has(key) && shouldDeleteMissingKey('Master_Kelas_Rak_Kategori', key)) {
          db.prepare('UPDATE categories SET is_active = 0 WHERE id = ?').run(c.id);
          deletedCount++;
        }
      }
      for (const r of db.prepare('SELECT id, code FROM racks WHERE is_active = 1').all() as Array<{ id: number; code: string }>) {
        const key = `RAK|${r.code.toUpperCase()}`;
        if (!presentMasterKeys.has(key) && shouldDeleteMissingKey('Master_Kelas_Rak_Kategori', key)) {
          db.prepare('UPDATE racks SET is_active = 0 WHERE id = ?').run(r.id);
          deletedCount++;
        }
      }
      for (const m of db.prepare('SELECT id, code FROM member_types WHERE is_active = 1').all() as Array<{ id: number; code: string }>) {
        const key = `JENIS_ANGGOTA|${m.code.toUpperCase()}`;
        if (!presentMasterKeys.has(key) && shouldDeleteMissingKey('Master_Kelas_Rak_Kategori', key)) {
          db.prepare('UPDATE member_types SET is_active = 0 WHERE id = ?').run(m.id);
          deletedCount++;
        }
      }
      if (sheetAcademicYearRowsCount > 0) {
        const allYears = db.prepare('SELECT id, name FROM academic_years').all() as Array<{ id: number; name: string }>;
        if (allYears.length > 1) {
          for (const ay of allYears) {
            const key = `TAHUN_PELAJARAN|${ay.name.toUpperCase()}`;
            if (!presentMasterKeys.has(key) && shouldDeleteMissingKey('Master_Kelas_Rak_Kategori', key)) {
              const totalLeft = (db.prepare('SELECT COUNT(*) as cnt FROM academic_years').get() as { cnt: number }).cnt;
              if (totalLeft > 1) {
                db.prepare('DELETE FROM academic_years WHERE id = ?').run(ay.id);
                deletedCount++;
              }
            }
          }
        }
        if (sheetAcademicYearActiveFlags !== 1) {
          needPushBackFromAcademicYears = true;
        }
      }
    }

    const activeYearsCount = (db.prepare('SELECT COUNT(*) as cnt FROM academic_years WHERE is_active = 1').get() as { cnt: number }).cnt;
    if (activeYearsCount === 0) {
      const fallbackAy = db.prepare('SELECT id FROM academic_years ORDER BY start_date DESC, id DESC LIMIT 1').get() as
        | { id: number }
        | undefined;
      if (fallbackAy) {
        db.prepare('UPDATE academic_years SET is_active = 1 WHERE id = ?').run(fallbackAy.id);
        needPushBackFromAcademicYears = true;
      }
    } else if (activeYearsCount > 1) {
      const keepAy = db.prepare('SELECT id FROM academic_years WHERE is_active = 1 ORDER BY id DESC LIMIT 1').get() as { id: number };
      db.prepare('UPDATE academic_years SET is_active = 0 WHERE id != ?').run(keepAy.id);
      needPushBackFromAcademicYears = true;
    }

    // 12b. Sinkronisasi Penghapusan / Pengosongan langsung di Rekap_Keuangan
    if (validHeaderTabs.has('Rekap_Keuangan') && !options?.isInitialConnectPull) {
      const rekapRows = sheetMap.Rekap_Keuangan || [];
      const presentRekapCodes = new Set<string>();
      let rekapSaldoAwalRow: Record<string, string> | undefined;
      for (const r of rekapRows) {
        const kode = cleanStr(r.kode, 60).toUpperCase();
        if (!kode) continue;
        presentRekapCodes.add(kode);
        if (kode === 'SALDO_AWAL') rekapSaldoAwalRow = r;
      }

      const rekapIsCompletelyEmpty = rekapRows.length === 0;
      const baseHadSaldoAwal = localDiff.baseKeys.Rekap_Keuangan.has('SALDO_AWAL');
      const saldoAwalRemovedInRekap =
        !presentRekapCodes.has('SALDO_AWAL') &&
        (baseHadSaldoAwal || (!pendingLocal && rekapIsCompletelyEmpty));

      const openingLocallyProtected =
        locallyEdited.Pengaturan_Profil.has('finance_opening_balance') ||
        localDiff.added.Pengaturan_Profil.has('finance_opening_balance');

      if (!openingLocallyProtected && !sheetEditedOpeningBalanceInProfile) {
        const curBalRow = db
          .prepare("SELECT value FROM library_settings WHERE key = 'finance_opening_balance'")
          .get() as { value: string } | undefined;
        const curBalNum = parseSheetMoneyInt(curBalRow?.value, 0);

        if (saldoAwalRemovedInRekap && curBalNum !== 0) {
          setSettingValue(db, 'finance_opening_balance', '0', `${actorUsername} (Sheets Rekap)`);
          deletedCount++;
          needPushBackFromRekap = true;
        } else if (rekapSaldoAwalRow) {
          const editedBal = parseSheetMoneyInt(rekapSaldoAwalRow.pemasukan || rekapSaldoAwalRow.saldo, curBalNum);
          const baseSaldoAwalRow = options?.baseSnapshot?.Rekap_Keuangan?.find(
            (r) => String(r[0] ?? '').trim().toUpperCase() === 'SALDO_AWAL'
          );
          const baseBalNum = baseSaldoAwalRow ? parseSheetMoneyInt(baseSaldoAwalRow[6], curBalNum) : curBalNum;
          if (editedBal !== baseBalNum && editedBal !== curBalNum) {
            setSettingValue(db, 'finance_opening_balance', String(editedBal), `${actorUsername} (Sheets Rekap)`);
            updatedCount++;
            needPushBackFromRekap = true;
          }
        }
      }

      for (const f of db.prepare('SELECT id FROM library_finance_entries').all() as Array<{ id: number }>) {
        const rekapKey = `MANUAL-${f.id}`;
        if (
          !presentRekapCodes.has(rekapKey) &&
          !sheetModifiedFinanceIds.has(f.id) &&
          !locallyEdited.Keuangan_Perpustakaan.has(String(f.id)) &&
          !localDiff.added.Keuangan_Perpustakaan.has(String(f.id)) &&
          (localDiff.baseKeys.Rekap_Keuangan.has(rekapKey) || (!pendingLocal && rekapIsCompletelyEmpty))
        ) {
          db.prepare('DELETE FROM library_finance_entries WHERE id = ?').run(f.id);
          deletedCount++;
          needPushBackFromRekap = true;
        }
      }

      for (const l of db.prepare('SELECT id, fine_amount FROM loans WHERE fine_amount > 0').all() as Array<{
        id: number;
        fine_amount: number;
      }>) {
        const rekapKey = `DENDA-${l.id}`;
        if (
          !presentRekapCodes.has(rekapKey) &&
          !sheetModifiedLoanIds.has(l.id) &&
          !locallyEdited.Sirkulasi.has(String(l.id)) &&
          !localDiff.added.Sirkulasi.has(String(l.id)) &&
          (localDiff.baseKeys.Rekap_Keuangan.has(rekapKey) || (!pendingLocal && rekapIsCompletelyEmpty))
        ) {
          db.prepare("UPDATE loans SET fine_amount = 0, updated_at = datetime('now') WHERE id = ?").run(l.id);
          deletedCount++;
          needPushBackFromRekap = true;
        }
      }
    }

    const reconciledCopiesCount = reconcileOrphanedBorrowedCopies(db);
    if (reconciledCopiesCount > 0) {
      updatedCount += reconciledCopiesCount;
    }

    setSettingValue(db, 'google_sheets_last_pull_hash', rawHash);
    setSettingValue(db, 'google_sheets_last_error', '');

    if (updatedCount > 0 || insertedCount > 0 || deletedCount > 0) {
      setSettingValue(db, 'google_sheets_last_sync_at', new Date().toISOString());
      const prevSeq = Number(getSettingValue(db, 'google_sheets_pull_seq') || 0);
      setSettingValue(db, 'google_sheets_pull_seq', String(prevSeq + 1), 'sheets-sync');
      writeAuditLog(db, {
        username: actorUsername,
        action: 'SHEETS_SYNC_PULLED',
        entityType: 'GOOGLE_SHEETS',
        entityId: getSettingValue(db, 'google_spreadsheet_id') || target.lockKey,
        detail: { updatedCount, insertedCount, deletedCount, mode: target.mode },
      });
    }
  });

  if (!options?.skipPushBack) {
    const postPullPayloads = buildExportPayloads(db);
    const expectedRekap = postPullPayloads.Rekap_Keuangan.map((row) =>
      row.map((cell) => String(cell ?? '').trim())
    );
    const sheetRekapRaw = rangeLookup.get('rekap_keuangan') || [];
    const rekapNeedsPush =
      sheetRekapRaw.length !== expectedRekap.length ||
      expectedRekap.some((expRow, rIdx) => {
        const shRow = sheetRekapRaw[rIdx] || [];
        return expRow.some((expCell, cIdx) => String(shRow[cIdx] ?? '').trim() !== expCell);
      });

    const expectedRekapSo = postPullPayloads.Rekap_Stock_Opname.map((row) =>
      row.map((cell) => String(cell ?? '').trim())
    );
    const sheetRekapSoRaw = rangeLookup.get('rekap_stock_opname') || [];
    const rekapSoNeedsPush =
      sheetRekapSoRaw.length !== expectedRekapSo.length ||
      expectedRekapSo.some((expRow, rIdx) => {
        const shRow = sheetRekapSoRaw[rIdx] || [];
        return expRow.some((expCell, cIdx) => String(shRow[cIdx] ?? '').trim() !== expCell);
      });

    const sheetCopyStatusByAcc = new Map<string, string>();
    for (const r of sheetMap.Eksemplar || []) {
      const acc = cleanStr(r.accession_number, 60);
      if (acc) sheetCopyStatusByAcc.set(acc, String(r.status || '').trim().toUpperCase());
    }
    const eksemplarNeedsPush = postPullPayloads.Eksemplar.slice(1).some((expRow) => {
      const acc = String(expRow[2] ?? '').trim();
      const expStatus = String(expRow[9] ?? '').trim().toUpperCase();
      return Boolean(acc && sheetCopyStatusByAcc.has(acc) && sheetCopyStatusByAcc.get(acc) !== expStatus);
    });

    if (
      insertedCount > 0 ||
      rekapNeedsPush ||
      rekapSoNeedsPush ||
      needPushBackFromRekap ||
      needPushBackFromStockOpname ||
      needPushBackFromAcademicYears ||
      needPushBackFromMaster ||
      eksemplarNeedsPush
    ) {
      await pushTargetUnlocked(db, target, {
        prebuiltPayloads: postPullPayloads,
        currentSheetValueRanges: valueRanges,
      }).catch(() => {});
    } else if (updatedCount > 0 || deletedCount > 0) {
      withImmediateTransaction(db, () => {
        setSettingValue(db, 'google_sheets_last_hash', computeSnapshotHash(postPullPayloads));
        setSettingValue(db, 'google_sheets_dirty', '0');
        saveSyncedSnapshot(db, postPullPayloads);
      });
    }
  }

  return {
    changed: updatedCount > 0 || insertedCount > 0 || deletedCount > 0,
    updatedCount,
    insertedCount,
    deletedCount,
    syncedAt: new Date().toISOString(),
  };
}

export function pullSheetsToDatabase(
  db: DatabaseSync,
  accessToken: string,
  spreadsheetId: string,
  actorUsername: string
): Promise<{ changed: boolean; updatedCount: number; insertedCount: number; deletedCount: number; syncedAt: string }> {
  return runWithSheetLock(spreadsheetId, () => {
    const localChanged = hasPendingLocalChanges(db);
    const baseSnapshot = loadSyncedSnapshot(db);
    const currentLocalPayloads = localChanged ? buildExportPayloads(db) : null;
    return pullTargetUnlocked(
      db,
      {
        mode: 'oauth',
        accessToken,
        spreadsheetId,
        lockKey: spreadsheetId,
      },
      actorUsername,
      { baseSnapshot, currentLocalPayloads, hasPendingLocal: localChanged }
    );
  });
}

export async function pullSheetsToDatabaseAuto(
  db: DatabaseSync,
  oauthAccessToken: string | undefined,
  actorUsername: string
): Promise<{ changed: boolean; updatedCount: number; insertedCount: number; deletedCount: number; syncedAt: string }> {
  const target = await resolveSyncTarget(db, oauthAccessToken);
  if (!target) {
    throw new Error('Sinkronisasi Spreadsheet belum terkonfigurasi atau sesi Google belum aktif.');
  }
  return runWithSheetLock(target.lockKey, () => {
    const localChanged = hasPendingLocalChanges(db);
    const baseSnapshot = loadSyncedSnapshot(db);
    const currentLocalPayloads = localChanged ? buildExportPayloads(db) : null;
    return pullTargetUnlocked(db, target, actorUsername, {
      baseSnapshot,
      currentLocalPayloads,
      hasPendingLocal: localChanged,
    });
  });
}

function mergeOmittedCachedValueRanges(
  valueRanges: Array<{ range?: string; values?: unknown[][] }>,
  rawCache: RawTabCache
): Array<{ range?: string; values?: unknown[][] }> {
  const presentLower = new Set<string>();
  for (const vr of valueRanges) {
    const tabKey = String(vr?.range || '').split('!')[0].replace(/^'|'$/g, '').trim();
    if (tabKey) presentLower.add(tabKey.toLowerCase());
  }
  const merged = [...valueRanges];
  for (const tab of SIPUS_SHEET_TABS) {
    if (!presentLower.has(tab.toLowerCase()) && Array.isArray(rawCache.values[tab])) {
      merged.push({ range: `${tab}!A:ZZ`, values: rawCache.values[tab] });
    }
  }
  return merged;
}

async function runConflictSafeAutoSyncUnlocked(
  db: DatabaseSync,
  target: SyncTarget,
  actorUsername: string,
  options?: { enableAutoSyncOnChange?: boolean; changedTabsOnly?: boolean }
): Promise<{
  mode: 'push' | 'pull';
  pushed: boolean;
  changed: boolean;
  updatedCount: number;
  insertedCount: number;
  deletedCount: number;
  syncedAt: string;
  inlineEnabledAutoSync?: boolean;
}> {
  const changedTabsOnly = Boolean(options?.changedTabsOnly);
  const localChangedPre = hasPendingLocalChanges(db);
  const baseSnapshotPre = loadSyncedSnapshot(db);
  const hasUpgradeNewTabsPre = Boolean(
    baseSnapshotPre && SIPUS_SHEET_TABS.some((t) => !Object.prototype.hasOwnProperty.call(baseSnapshotPre, t))
  );

  let smartPullFallbackBatch: any = null;
  let partialPullBatch: any = null;

  if (target.mode === 'apps_script' && localChangedPre && baseSnapshotPre && !hasUpgradeNewTabsPre) {
    const metaVals = getSettingValues(db, [
      'google_apps_script_schema_version',
      'google_spreadsheet_id',
      'google_spreadsheet_url',
    ]);
    const remoteSchemaVersion = metaVals.google_apps_script_schema_version || '';
    const remoteGasNum = parseGasSchemaVersion(remoteSchemaVersion);
    const supportsSmartPush = remoteGasNum >= 3;
    const supportsPatchesAndSkipMeta = remoteGasNum >= 4;
    const rawCache = loadRawTabCache(db);
    const allValuesCached = SIPUS_SHEET_TABS.every((tab) => Array.isArray(rawCache.values[tab]));

    if ((supportsSmartPush && allValuesCached) || changedTabsOnly) {
      const currentLocalPayloads = buildExportPayloads(db);
      const changedOrUncachedTabs: SipusTabName[] = [];
      for (const tab of SIPUS_SHEET_TABS) {
        if (!Array.isArray(rawCache.values[tab]) || !areSheetMatricesEqual(rawCache.values[tab], currentLocalPayloads[tab])) {
          changedOrUncachedTabs.push(tab);
        }
      }

      if (supportsSmartPush && allValuesCached && changedOrUncachedTabs.length > 0) {
        const checkTabs: SipusTabName[] = changedTabsOnly ? changedOrUncachedTabs : [...SIPUS_SHEET_TABS];
        const knownRawHashes: Record<string, string> = {};
        let allCheckTabsHashed = true;
        for (const tab of checkTabs) {
          if (rawCache.hashes[tab] && Array.isArray(rawCache.values[tab])) {
            knownRawHashes[tab] = rawCache.hashes[tab];
          } else {
            allCheckTabsHashed = false;
            break;
          }
        }

        if (allCheckTabsHashed) {
          const appUrl = getNonLoopbackPublicAppUrl(db);
          const fullChangedData: Partial<Record<SipusTabName, Array<Array<string | number>>>> = {};
          const partialData: Partial<Record<SipusTabName, Array<Array<string | number>>>> = {};
          const patches: Partial<Record<SipusTabName, TabRowPatch>> = {};

          for (const tab of changedOrUncachedTabs) {
            fullChangedData[tab] = currentLocalPayloads[tab];
            const patch = supportsPatchesAndSkipMeta
              ? buildTabRowPatch(rawCache.values[tab], currentLocalPayloads[tab])
              : null;
            if (patch) {
              patches[tab] = patch;
            } else {
              partialData[tab] = currentLocalPayloads[tab];
            }
          }

          const skipMeta =
            supportsPatchesAndSkipMeta &&
            Boolean(metaVals.google_spreadsheet_id && metaVals.google_spreadsheet_url);

          const smartRes = await appsScriptFetch(target.url, {
            action: 'smart_push',
            schemaVersion: remoteSchemaVersion,
            token: target.token,
            ...(appUrl ? { appUrl } : {}),
            ...(options?.enableAutoSyncOnChange ? { enableAutoSyncOnChange: true } : {}),
            ...(skipMeta ? { skipMeta: true } : {}),
            tabs: checkTabs,
            knownRawHashes,
            ...(Object.keys(partialData).length > 0 ? { data: partialData } : {}),
            ...(Object.keys(patches).length > 0 ? { patches } : {}),
          });

          applyAppsScriptMetadata(db, smartRes);

          if (smartRes.mode === 'pushed') {
            const syncedAt = String(smartRes.syncedAt || new Date().toISOString());
            const snapshotHash = computeSnapshotHash(currentLocalPayloads);
            const pushedValuesHash = computeNormalizedSheetHashFromPayloads(currentLocalPayloads);
            withImmediateTransaction(db, () => {
              updateRawTabCacheAfterPush(db, changedOrUncachedTabs, fullChangedData, smartRes.newRawHashes);
              setSettingValue(db, 'google_sheets_last_sync_at', syncedAt);
              setSettingValue(db, 'google_sheets_last_hash', snapshotHash);
              setSettingValue(db, 'google_sheets_last_pull_hash', pushedValuesHash);
              setSettingValue(db, 'google_sheets_dirty', '0');
              setSettingValue(db, 'google_sheets_last_error', '');
              saveSyncedSnapshot(db, currentLocalPayloads);
            });

            return {
              mode: 'push',
              pushed: true,
              changed: false,
              updatedCount: 0,
              insertedCount: 0,
              deletedCount: 0,
              syncedAt,
              inlineEnabledAutoSync: Boolean(options?.enableAutoSyncOnChange && smartRes.autoSyncOnChange === true),
            };
          }

          if (smartRes.mode === 'conflict_pull' && Array.isArray(smartRes.valueRanges)) {
            const { missingCachedEntry } = hydrateAppsScriptValueRanges(db, smartRes, rawCache);
            if (!missingCachedEntry) {
              if (checkTabs.length < SIPUS_SHEET_TABS.length) {
                smartRes.valueRanges = mergeOmittedCachedValueRanges(smartRes.valueRanges, rawCache);
              }
              smartPullFallbackBatch = smartRes;
            }
          }
        }
      }

      if (
        !smartPullFallbackBatch &&
        changedTabsOnly &&
        changedOrUncachedTabs.length > 0 &&
        changedOrUncachedTabs.length < SIPUS_SHEET_TABS.length
      ) {
        const fetchedPartial = await fetchSheetBatchValues(db, target, { tabs: changedOrUncachedTabs });
        fetchedPartial.valueRanges = mergeOmittedCachedValueRanges(
          Array.isArray(fetchedPartial?.valueRanges) ? fetchedPartial.valueRanges : [],
          loadRawTabCache(db)
        );
        partialPullBatch = fetchedPartial;
      }
    }
  }

  const batchRes = smartPullFallbackBatch ?? partialPullBatch ?? (await fetchSheetBatchValues(db, target));
  const valueRanges: Array<{ range: string; values?: unknown[][] }> = batchRes.valueRanges || [];
  const rawHash = computeNormalizedSheetHashFromValueRanges(valueRanges);
  const lastPullHash = getSettingValue(db, 'google_sheets_last_pull_hash');
  const sheetChanged = rawHash !== lastPullHash;
  // Re-evaluate local pending mutations AFTER remote fetch completes so mutations committed
  // during the network request are never overwritten or treated as sheet deletions.
  const localChanged = hasPendingLocalChanges(db);
  const dirtyFlag = getSettingValue(db, 'google_sheets_dirty') === '1';
  const baseSnapshot = loadSyncedSnapshot(db);
  const hasUpgradeNewTabs = Boolean(
    baseSnapshot && SIPUS_SHEET_TABS.some((t) => !Object.prototype.hasOwnProperty.call(baseSnapshot, t))
  );

  if (hasUpgradeNewTabs && !dirtyFlag) {
    const currentLocalPayloads = buildExportPayloads(db);
    const pullRes = await pullTargetUnlocked(db, target, actorUsername, {
      preFetchedBatch: batchRes,
      baseSnapshot,
      currentLocalPayloads,
      hasPendingLocal: localChanged,
    });
    if (hasPendingLocalChanges(db)) {
      const pushRes = await pushTargetUnlocked(db, target, {
        ...(pullRes.changed ? {} : { prebuiltPayloads: currentLocalPayloads }),
        currentSheetValueRanges: valueRanges,
        enableAutoSyncOnChange: options?.enableAutoSyncOnChange,
      });
      return {
        mode: 'push',
        pushed: true,
        changed: pullRes.changed,
        updatedCount: pullRes.updatedCount,
        insertedCount: pullRes.insertedCount,
        deletedCount: pullRes.deletedCount,
        syncedAt: pushRes.syncedAt,
        inlineEnabledAutoSync: pushRes.inlineEnabledAutoSync,
      };
    }
    return {
      mode: 'pull',
      pushed: false,
      changed: pullRes.changed,
      updatedCount: pullRes.updatedCount,
      insertedCount: pullRes.insertedCount,
      deletedCount: pullRes.deletedCount,
      syncedAt: pullRes.syncedAt,
    };
  }

  if (localChanged && !sheetChanged) {
    const pushRes = await pushTargetUnlocked(db, target, {
      currentSheetValueRanges: valueRanges,
      enableAutoSyncOnChange: options?.enableAutoSyncOnChange,
    });
    return {
      mode: 'push',
      pushed: true,
      changed: false,
      updatedCount: 0,
      insertedCount: 0,
      deletedCount: 0,
      syncedAt: pushRes.syncedAt,
      inlineEnabledAutoSync: pushRes.inlineEnabledAutoSync,
    };
  }

  if (localChanged && sheetChanged) {
    const currentLocalPayloads = buildExportPayloads(db);
    const pullRes = await pullTargetUnlocked(db, target, actorUsername, {
      preFetchedBatch: batchRes,
      baseSnapshot,
      currentLocalPayloads,
      hasPendingLocal: true,
      skipPushBack: true,
    });
    const pushRes = await pushTargetUnlocked(db, target, {
      ...(pullRes.changed ? {} : { prebuiltPayloads: currentLocalPayloads }),
      currentSheetValueRanges: valueRanges,
      enableAutoSyncOnChange: options?.enableAutoSyncOnChange,
    });
    return {
      mode: 'push',
      pushed: true,
      changed: pullRes.changed,
      updatedCount: pullRes.updatedCount,
      insertedCount: pullRes.insertedCount,
      deletedCount: pullRes.deletedCount,
      syncedAt: pushRes.syncedAt,
      inlineEnabledAutoSync: pushRes.inlineEnabledAutoSync,
    };
  }

  if (!sheetChanged) {
    setSettingValue(db, 'google_sheets_last_error', '');
    return {
      mode: 'pull',
      pushed: false,
      changed: false,
      updatedCount: 0,
      insertedCount: 0,
      deletedCount: 0,
      syncedAt: new Date().toISOString(),
    };
  }

  const pullRes = await pullTargetUnlocked(db, target, actorUsername, {
    preFetchedBatch: batchRes,
    baseSnapshot,
    hasPendingLocal: false,
  });
  return {
    mode: 'pull',
    pushed: false,
    changed: pullRes.changed,
    updatedCount: pullRes.updatedCount,
    insertedCount: pullRes.insertedCount,
    deletedCount: pullRes.deletedCount,
    syncedAt: pullRes.syncedAt,
  };
}

export function syncAutoWithSheets(
  db: DatabaseSync,
  accessToken: string,
  spreadsheetId: string,
  actorUsername: string
): Promise<{
  mode: 'push' | 'pull';
  pushed: boolean;
  changed: boolean;
  updatedCount: number;
  insertedCount: number;
  deletedCount: number;
  syncedAt: string;
}> {
  return runWithSheetLock(spreadsheetId, () =>
    runConflictSafeAutoSyncUnlocked(
      db,
      {
        mode: 'oauth',
        accessToken,
        spreadsheetId,
        lockKey: spreadsheetId,
      },
      actorUsername
    )
  );
}

type AutoSyncOutcome = {
  mode: 'push' | 'pull';
  pushed: boolean;
  changed: boolean;
  updatedCount: number;
  insertedCount: number;
  deletedCount: number;
  syncedAt: string;
  inlineEnabledAutoSync?: boolean;
};

type InFlightAutoSync = {
  promise: Promise<AutoSyncOutcome>;
  isFull: boolean;
};
type FollowUpAutoSync = {
  full: boolean;
  enableAutoSyncOnChange: boolean;
};

const autoSyncInFlightByDb = new WeakMap<DatabaseSync, Map<string, InFlightAutoSync>>();
const autoSyncFollowUpByDb = new WeakMap<DatabaseSync, Map<string, FollowUpAutoSync>>();

export async function syncAutoWithSheetsAuto(
  db: DatabaseSync,
  actorUsername: string,
  oauthAccessToken?: string,
  options?: { enableAutoSyncOnChange?: boolean; changedTabsOnly?: boolean }
): Promise<AutoSyncOutcome> {
  const target = await resolveSyncTarget(db, oauthAccessToken);
  if (!target) {
    throw new Error('Sinkronisasi Spreadsheet belum terkonfigurasi atau sesi Google belum aktif.');
  }

  let dbInFlight = autoSyncInFlightByDb.get(db);
  if (!dbInFlight) {
    dbInFlight = new Map<string, InFlightAutoSync>();
    autoSyncInFlightByDb.set(db, dbInFlight);
  }
  let dbFollowUp = autoSyncFollowUpByDb.get(db);
  if (!dbFollowUp) {
    dbFollowUp = new Map<string, FollowUpAutoSync>();
    autoSyncFollowUpByDb.set(db, dbFollowUp);
  }

  const coalesceKey = `${target.mode}:${target.lockKey}`;
  const callerWantsFull = !options?.changedTabsOnly;
  const callerNeedsEnable = Boolean(options?.enableAutoSyncOnChange);
  const existing = dbInFlight.get(coalesceKey);
  if (existing) {
    if (hasPendingLocalChanges(db) || (callerWantsFull && !existing.isFull) || callerNeedsEnable) {
      const prev = dbFollowUp.get(coalesceKey) || { full: false, enableAutoSyncOnChange: false };
      dbFollowUp.set(coalesceKey, {
        full: prev.full || callerWantsFull,
        enableAutoSyncOnChange: prev.enableAutoSyncOnChange || callerNeedsEnable,
      });
    }
    return existing.promise;
  }

  const runLoop = (async (): Promise<AutoSyncOutcome> => {
    let outcome = await runWithSheetLock(target.lockKey, () =>
      runConflictSafeAutoSyncUnlocked(db, target, actorUsername, options)
    );
    while (dbFollowUp.has(coalesceKey)) {
      const follow = dbFollowUp.get(coalesceKey)!;
      dbFollowUp.delete(coalesceKey);
      if (!follow.full && !follow.enableAutoSyncOnChange && !hasPendingLocalChanges(db)) break;
      const latestSt = getSheetsDispatchState(db);
      if (!latestSt.connected || !latestSt.autoSync) break;
      const nextEntry = dbInFlight.get(coalesceKey);
      if (nextEntry && follow.full) nextEntry.isFull = true;
      outcome = await runWithSheetLock(target.lockKey, () =>
        runConflictSafeAutoSyncUnlocked(db, target, actorUsername, {
          enableAutoSyncOnChange: follow.enableAutoSyncOnChange,
          changedTabsOnly: !follow.full,
        })
      );
    }
    return outcome;
  })().finally(() => {
    dbInFlight.delete(coalesceKey);
    dbFollowUp.delete(coalesceKey);
  });

  dbInFlight.set(coalesceKey, { promise: runLoop, isFull: callerWantsFull });
  return runLoop;
}

export async function syncMutationToSheetsNow(
  db: DatabaseSync,
  actorUsername: string,
  oauthAccessToken?: string,
  options?: {
    enableAutoSyncOnChange?: boolean;
    changedTabsOnly?: boolean;
    dispatchState?: SheetsDispatchState;
  }
): Promise<{
  connected: boolean;
  synced: boolean;
  queued: boolean;
  mode?: 'push' | 'pull' | 'none';
  reason?: string;
  syncedAt?: string;
  inlineEnabledAutoSync?: boolean;
}> {
  const st = options?.dispatchState ?? getSheetsDispatchState(db);
  if (!st.connected) {
    return { connected: false, synced: false, queued: false };
  }

  if (getSettingValue(db, 'google_sheets_dirty') !== '1') {
    setSettingValue(db, 'google_sheets_dirty', '1', actorUsername || 'auto-mutation');
  }

  if (!st.autoSync) {
    return {
      connected: true,
      synced: false,
      queued: true,
      mode: 'none',
      reason: 'Mode Auto-Sync sedang dijeda.',
    };
  }

  if (st.requiresGoogleLogin && !oauthAccessToken) {
    return {
      connected: true,
      synced: false,
      queued: true,
      mode: 'none',
      reason: 'Sesi Google OAuth belum aktif di browser ini.',
    };
  }

  try {
    const syncRes = await syncAutoWithSheetsAuto(
      db,
      actorUsername || 'auto-mutation',
      oauthAccessToken || undefined,
      {
        enableAutoSyncOnChange: options?.enableAutoSyncOnChange,
        changedTabsOnly: options?.changedTabsOnly ?? true,
      }
    );
    return {
      connected: true,
      synced: true,
      queued: false,
      mode: syncRes.mode,
      syncedAt: syncRes.syncedAt,
      inlineEnabledAutoSync: Boolean(syncRes.inlineEnabledAutoSync),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal menyinkronkan perubahan ke Google Spreadsheet.';
    setSettingValuesBatch(
      db,
      [
        ['google_sheets_last_error', msg.slice(0, 300)],
        ['google_sheets_dirty', '1'],
      ],
      'auto-mutation'
    );
    return {
      connected: true,
      synced: false,
      queued: true,
      mode: 'none',
      reason: msg,
    };
  }
}

export async function connectAppsScriptBridge(
  db: DatabaseSync,
  rawUrl: string,
  initialMode: 'push' | 'pull',
  actorUsername: string,
  customToken?: string,
  appUrl?: string
): Promise<{
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  syncedAt: string;
  triggersInstalled: boolean;
  syncResult: Record<string, unknown>;
}> {
  const url = parseAppsScriptUrl(rawUrl);
  const token = customToken?.trim() || getOrCreateAppsScriptSyncToken(db);
  if (customToken?.trim()) {
    setSettingValue(db, 'google_apps_script_token', token, actorUsername);
  }
  const cleanAppUrl = String(appUrl || '').trim().replace(/\/+$/, '');
  if (cleanAppUrl && /^https?:\/\//i.test(cleanAppUrl)) {
    const nonLoopbackCheck = (() => {
      try {
        const h = new URL(cleanAppUrl).hostname.toLowerCase();
        return h !== 'localhost' && h !== '127.0.0.1' && h !== '0.0.0.0' && h !== '::1' && h !== '[::1]';
      } catch {
        return false;
      }
    })();
    if (nonLoopbackCheck || !getSettingValue(db, 'sipus_public_app_url')) {
      setSettingValue(db, 'sipus_public_app_url', cleanAppUrl, actorUsername);
    }
  }
  const resolvedAppUrl = getNonLoopbackPublicAppUrl(db) || (cleanAppUrl && /^https?:\/\//i.test(cleanAppUrl) ? cleanAppUrl : '');

  // Test connection, read spreadsheet metadata, and auto-install/verify triggers on change
  const probe = await appsScriptFetch(url, {
    action: 'pull',
    token,
    ensureTriggers: true,
    ...(resolvedAppUrl ? { appUrl: resolvedAppUrl } : {}),
    tabs: [...SIPUS_SHEET_TABS],
  });

  const spreadsheetId = String(probe.spreadsheetId || '');
  const spreadsheetUrl = String(probe.spreadsheetUrl || (spreadsheetId ? `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit` : ''));
  const title = String(probe.title || 'Spreadsheet SIPUS');
  const triggersInstalled = Boolean(probe.triggersInstalled);

  const initialSettings: Array<[string, string]> = [
    ['sheets_sync_mode', 'apps_script'],
    ['google_apps_script_url', url],
    ['google_spreadsheet_id', spreadsheetId],
    ['google_spreadsheet_url', spreadsheetUrl],
    ['google_spreadsheet_title', title],
    ['google_sheets_auto_sync', '1'],
    ['google_sheets_auto_sync_paused_until', ''],
    ['google_sheets_auto_sync_pause_reason', ''],
    ['google_sheets_auto_sync_pause_minutes', ''],
    ['google_apps_script_triggers_ok', triggersInstalled ? '1' : '0'],
    ['google_sheets_last_error', ''],
  ];
  if (probe.schemaVersion) {
    initialSettings.push(['google_apps_script_schema_version', String(probe.schemaVersion)]);
  }
  setSettingValuesBatch(db, initialSettings, actorUsername);

  const target: SyncTarget = {
    mode: 'apps_script',
    url,
    token,
    spreadsheetId,
    lockKey: spreadsheetId || url,
  };

  let syncResult: Record<string, unknown>;
  const syncedAt = await runWithSheetLock(target.lockKey, async () => {
    if (initialMode === 'pull') {
      const pullRes = await pullTargetUnlocked(db, target, actorUsername, {
        preFetchedBatch: probe,
        skipPushBack: true,
        isInitialConnectPull: true,
      });
      const pushRes = await pushTargetUnlocked(db, target, { forceFull: true });
      syncResult = { ...pullRes, rowCounts: pushRes.rowCounts, syncedAt: pushRes.syncedAt };
      return pushRes.syncedAt;
    }
    const pushRes = await pushTargetUnlocked(db, target, { forceFull: true });
    syncResult = pushRes;
    return pushRes.syncedAt;
  });

  return {
    spreadsheetId,
    spreadsheetUrl,
    title,
    syncedAt,
    triggersInstalled,
    syncResult: syncResult!,
  };
}

export async function installAppsScriptAutoTriggersRemote(
  db: DatabaseSync,
  actorUsername: string
): Promise<{ triggersInstalled: boolean; autoSyncOnChange: boolean; triggerError: string }> {
  const target = await resolveSyncTarget(db);
  if (!target || target.mode !== 'apps_script') {
    throw new Error('Koneksi Google Apps Script belum aktif.');
  }
  const appUrl = getNonLoopbackPublicAppUrl(db);
  const res = await appsScriptFetch(target.url, {
    action: 'install_triggers',
    token: target.token,
    ...(appUrl ? { appUrl } : {}),
  });
  const triggersInstalled = Boolean(res.triggersInstalled);
  setSettingValue(db, 'google_apps_script_triggers_ok', triggersInstalled ? '1' : '0', actorUsername);
  if (res.schemaVersion) {
    setSettingValue(db, 'google_apps_script_schema_version', String(res.schemaVersion), actorUsername);
  }
  return {
    triggersInstalled,
    autoSyncOnChange: res.autoSyncOnChange !== false,
    triggerError: String(res.triggerError || ''),
  };
}

export async function setAppsScriptAutoSyncRemote(
  db: DatabaseSync,
  enabled: boolean,
  actorUsername: string
): Promise<void> {
  const target = await resolveSyncTarget(db);
  if (!target || target.mode !== 'apps_script') return;
  const appUrl = getNonLoopbackPublicAppUrl(db);
  try {
    const res = await appsScriptFetch(target.url, {
      action: 'set_auto_sync',
      enabled,
      token: target.token,
      ...(appUrl ? { appUrl } : {}),
    });
    if (typeof res.triggersInstalled === 'boolean') {
      setSettingValue(db, 'google_apps_script_triggers_ok', res.triggersInstalled ? '1' : '0', actorUsername);
    }
  } catch {
    // Best-effort sync of flag to GAS; database setting already updated
  }
}

export async function resumeAndSyncAfterStockOpname(
  db: DatabaseSync,
  actorUsername: string,
  oauthAccessToken?: string
) {
  const preStatus = setAutoSyncPauseState(db, {
    enabled: true,
    actorUsername,
  });

  if (!preStatus.connected) {
    return {
      status: preStatus,
      sheetsSync: { connected: false, synced: false, queued: false },
    };
  }

  // Ensure Stock Opname changes (sessions, items, damage/missing sheets, and catalog copy updates)
  // are pushed cleanly and, when GAS confirms inline enableAutoSyncOnChange, avoid a redundant second RPC call.
  const sheetsSync = await syncMutationToSheetsNow(db, actorUsername, oauthAccessToken, {
    enableAutoSyncOnChange: true,
    changedTabsOnly: true,
  });

  if (preStatus.mode === 'apps_script' && !sheetsSync.inlineEnabledAutoSync) {
    await Promise.race([
      setAppsScriptAutoSyncRemote(db, true, actorUsername),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
  }

  return {
    status: getSheetsIntegrationStatus(db),
    sheetsSync,
  };
}

const publicSyncLastAttempt = new Map<string, number>();
const publicSyncInFlight = new Map<string, Promise<boolean>>();

export async function syncSheetsForPublicViewIfNeeded(
  db: DatabaseSync,
  minIntervalMs = 800
): Promise<boolean> {
  const status = getSheetsIntegrationStatus(db);
  if (!status.connected || !status.autoSync || status.requiresGoogleLogin) {
    return false;
  }
  if (status.mode !== 'apps_script' && status.mode !== 'service_account') {
    return false;
  }
  const hasUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt > 0;
  if (!hasUsers) return false;

  const key = status.spreadsheetId || status.appsScriptUrl || 'default';
  const existing = publicSyncInFlight.get(key);
  if (existing) {
    return existing;
  }

  const now = Date.now();
  const lastAt = publicSyncLastAttempt.get(key) || 0;
  if (minIntervalMs > 0 && now - lastAt < minIntervalMs) {
    return false;
  }
  publicSyncLastAttempt.set(key, now);

  const task = syncAutoWithSheetsAuto(db, 'opac-auto-sync')
    .then((res) => Boolean(res.changed || res.pushed))
    .catch((err) => {
      const msg = err instanceof Error ? err.message : 'Sinkronisasi OPAC gagal.';
      try {
        setSettingValue(db, 'google_sheets_last_error', msg.slice(0, 300), 'opac-auto-sync');
      } catch {
        // Ignore if db is closed
      }
      return false;
    })
    .finally(() => {
      publicSyncInFlight.delete(key);
    });

  publicSyncInFlight.set(key, task);
  return task;
}

export function startBackgroundSheetsSync(db: DatabaseSync, intervalMs = 15_000) {
  let inFlight = false;
  let stopped = false;
  let consecutiveErrors = 0;
  let nextTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleNext = (delayMs: number) => {
    if (stopped) return;
    if (nextTimer) clearTimeout(nextTimer);
    nextTimer = setTimeout(() => {
      void runTick();
    }, delayMs);
    if (typeof nextTimer.unref === 'function') {
      nextTimer.unref();
    }
  };

  const runTick = async () => {
    if (stopped || inFlight) return;
    inFlight = true;
    let nextDelay = Math.max(4_000, intervalMs);
    try {
      const status = getSheetsIntegrationStatus(db);
      if (!status.connected || !status.autoSync) {
        consecutiveErrors = 0;
        return;
      }
      if (status.mode !== 'apps_script' && status.mode !== 'service_account') {
        consecutiveErrors = 0;
        return;
      }
      const hasUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt > 0;
      if (!hasUsers) return;

      await syncAutoWithSheetsAuto(db, 'auto-sync');
      consecutiveErrors = 0;
      nextDelay =
        status.mode === 'service_account'
          ? Math.max(2_000, Math.min(intervalMs, 5_000))
          : status.mode === 'apps_script' && status.triggersInstalled
            ? Math.max(30_000, intervalMs)
            : Math.max(4_000, intervalMs);
    } catch (err) {
      consecutiveErrors += 1;
      const msg = err instanceof Error ? err.message : 'Sinkronisasi latar gagal.';
      try {
        setSettingValue(db, 'google_sheets_last_error', msg.slice(0, 300), 'auto-sync');
      } catch {
        // Ignore if db is closed
      }
      nextDelay = Math.min(60_000, 5_000 * 2 ** Math.min(consecutiveErrors - 1, 4));
    } finally {
      inFlight = false;
      if (!stopped) {
        try {
          if (consecutiveErrors === 0 && hasPendingLocalChanges(db)) {
            nextDelay = 3_000;
          }
        } catch {
          // Ignore if db is closed
        }
        scheduleNext(nextDelay);
      }
    }
  };

  scheduleNext(1500);

  return {
    stop: () => {
      stopped = true;
      if (nextTimer) {
        clearTimeout(nextTimer);
        nextTimer = null;
      }
    },
  };
}
