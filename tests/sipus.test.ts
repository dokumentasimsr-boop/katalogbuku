import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../src/server/db.ts';
import { createSipusApp } from '../src/server/app.ts';
import {
  connectAppsScriptBridge,
  getSheetsIntegrationStatus,
  installAppsScriptAutoTriggersRemote,
  parseAppsScriptUrl,
  scheduleTimedAutoSyncResume,
} from '../src/server/sheetsSync.ts';
import { restoreApiRequestUrl } from '../api/index.ts';
import { buildStockOpnamePdfDoc, type PdfStockOpnamePayload } from '../src/client/utils/stockOpnamePdf.ts';
import {
  BOOK_CARD_COL_WIDTHS_MM,
  BOOK_CARD_HEIGHT_MM,
  BOOK_CARD_MARGIN_X_MM,
  BOOK_CARD_WIDTH_MM,
  buildBookCardModel,
  buildBookCardsPdfDoc,
  buildCatalogCardModel,
  buildCatalogCardsPdfDoc,
  buildSpineLabelsPdfDoc,
  formatSpineLabelParts,
} from '../src/client/utils/catalogPrintPdf.ts';
import {
  buildInventoryLabelsPdfDoc,
  encodeCode39Bars,
  formatInventorySourceYear,
  generateInventoryAssetCode,
  getInventoryLabelGrid,
  INVENTORY_LABEL_HEIGHT_MM,
  INVENTORY_LABEL_WIDTH_MM,
  type InventoryLabelAsset,
  type InventoryLabelOptions,
} from '../src/client/utils/inventoryLabelPdf.ts';

async function startTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sipus-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const backupDir = path.join(tmpDir, 'backups');
  const db = createDatabase(dbPath);
  const app = createSipusApp(db, { backupDir });

  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api`;

  async function req(
    route: string,
    opts: { method?: string; token?: string; googleToken?: string; body?: unknown } = {}
  ): Promise<{ status: number; data: any }> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Requested-With': 'SIPUS-Client',
    };
    if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
    if (opts.googleToken) headers['X-Google-Access-Token'] = opts.googleToken;
    const res = await fetch(`${baseUrl}${route}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }

  return {
    db,
    tmpDir,
    backupDir,
    req,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          db.close();
          fs.rmSync(tmpDir, { recursive: true, force: true });
          resolve();
        });
      }),
  };
}

test('SIPUS End-to-End Security, Circulation, Concurrency, RBAC & Backup/Restore Suite', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  // 1. Setup awal Super Admin aman (tanpa hardcoded password)
  const status1 = await ctx.req('/auth/status');
  assert.equal(status1.data.needsSetup, true);

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'superadmin',
      full_name: 'Admin Perpustakaan',
      email: 'admin@albashiroh.sch.id',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;
  assert.ok(adminToken);

  // Setup ulang harus ditolak
  const setupAgain = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'hacker', full_name: 'H', password: 'Password123' },
  });
  assert.equal(setupAgain.status, 409);

  // Buat akun Petugas & Kepala Sekolah
  const createPetugas = await ctx.req('/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'petugas1',
      full_name: 'Petugas Sirkulasi',
      role: 'PETUGAS',
      password: 'Petugas1234',
    },
  });
  assert.equal(createPetugas.status, 201);

  const createKepsek = await ctx.req('/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'kepsek',
      full_name: 'Kepala Sekolah',
      role: 'KEPALA_SEKOLAH',
      password: 'Kepsek1234',
    },
  });
  assert.equal(createKepsek.status, 201);

  const petugasLogin = await ctx.req('/auth/login', {
    method: 'POST',
    body: { username: 'petugas1', password: 'Petugas1234' },
  });
  assert.equal(petugasLogin.status, 200);
  const petugasToken = petugasLogin.data.token as string;

  const kepsekLogin = await ctx.req('/auth/login', {
    method: 'POST',
    body: { username: 'kepsek', password: 'Kepsek1234' },
  });
  assert.equal(kepsekLogin.status, 200);
  const kepsekToken = kepsekLogin.data.token as string;

  // 2. Hak akses (RBAC) verification
  const opacPrivCheck = await ctx.req('/members');
  assert.equal(opacPrivCheck.status, 401);

  const kepsekReadReport = await ctx.req('/reports/summary', { token: kepsekToken });
  assert.equal(kepsekReadReport.status, 200);

  const kepsekWriteCatalog = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: kepsekToken,
    body: { title: 'Tidak Boleh' },
  });
  assert.equal(kepsekWriteCatalog.status, 403);

  const petugasBackupDenied = await ctx.req('/backups', {
    method: 'POST',
    token: petugasToken,
  });
  assert.equal(petugasBackupDenied.status, 403);

  // 3. Katalog & Nomor Induk Duplikat
  const t1 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: petugasToken,
    body: {
      title: 'Matematika SMP Kelas VII',
      author: 'Tim Kemendikbud',
      isbn: '978-602-001-001-1',
      ddc_class: '510',
      copies: [{ accession_number: 'ABT-2026-0001' }],
    },
  });
  assert.equal(t1.status, 201);

  const dupCopy = await ctx.req('/catalog/copies', {
    method: 'POST',
    token: petugasToken,
    body: { title_id: t1.data.id, accession_number: 'ABT-2026-0001' },
  });
  assert.equal(dupCopy.status, 409);

  // Tambah salinan ke-2, ke-3, dan buku referensi
  const c2 = await ctx.req('/catalog/copies', {
    method: 'POST',
    token: petugasToken,
    body: { title_id: t1.data.id, accession_number: 'ABT-2026-0002' },
  });
  assert.equal(c2.status, 201);

  const c3 = await ctx.req('/catalog/copies', {
    method: 'POST',
    token: petugasToken,
    body: { title_id: t1.data.id, accession_number: 'ABT-2026-0003' },
  });
  assert.equal(c3.status, 201);

  const refTitle = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: petugasToken,
    body: {
      title: 'Kamus Besar Bahasa Indonesia',
      is_reference_only: true,
      copies: [{ accession_number: 'ABT-REF-0001' }],
    },
  });
  assert.equal(refTitle.status, 201);

  // 4. Anggota aktif & nonaktif
  const master = await ctx.req('/master/all', { token: petugasToken });
  const siswaType = master.data.member_types.find((m: any) => m.code === 'SISWA');
  const kelas7a = master.data.classes[0];

  const mAktif1 = await ctx.req('/members', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-2026-001',
      full_name: 'Zaidan Alfarizi',
      member_type_id: siswaType.id,
      class_id: kelas7a.id,
      status: 'AKTIF',
    },
  });
  assert.equal(mAktif1.status, 201);

  const mAktif2 = await ctx.req('/members', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-2026-002',
      full_name: 'Fatimah Azzahra',
      member_type_id: siswaType.id,
      class_id: kelas7a.id,
      status: 'AKTIF',
    },
  });
  assert.equal(mAktif2.status, 201);

  const mNonaktif = await ctx.req('/members', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-2026-003',
      full_name: 'Siswa Nonaktif',
      member_type_id: siswaType.id,
      status: 'NONAKTIF',
    },
  });
  assert.equal(mNonaktif.status, 201);

  // Anggota nonaktif tidak boleh meminjam
  const borrowInactive = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: { member_number: 'ANG-2026-003', accession_number: 'ABT-2026-0001' },
  });
  assert.equal(borrowInactive.status, 400);

  // Siswa tidak boleh meminjam koleksi referensi
  const borrowRef = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: { member_number: 'ANG-2026-001', accession_number: 'ABT-REF-0001' },
  });
  assert.equal(borrowRef.status, 400);

  // 5. Transaksi bersamaan (Concurrent loan race condition) pada 1 eksemplar
  const [raceA, raceB] = await Promise.all([
    ctx.req('/circulation/borrow', {
      method: 'POST',
      token: petugasToken,
      body: { member_number: 'ANG-2026-001', accession_number: 'ABT-2026-0001' },
    }),
    ctx.req('/circulation/borrow', {
      method: 'POST',
      token: petugasToken,
      body: { member_number: 'ANG-2026-002', accession_number: 'ABT-2026-0001' },
    }),
  ]);
  const raceStatuses = [raceA.status, raceB.status].sort();
  assert.deepEqual(raceStatuses, [201, 409]);

  const firstLoanId = raceA.status === 201 ? raceA.data.loan.id : raceB.data.loan.id;
  const firstBorrower = raceA.status === 201 ? 'ANG-2026-001' : 'ANG-2026-002';

  // Buku tidak tersedia tidak bisa dipinjam ulang
  const borrowUnavailable = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: { member_number: 'ANG-2026-002', accession_number: 'ABT-2026-0001' },
  });
  assert.equal(borrowUnavailable.status, 409);

  // 6. Batas pinjam tercapai (kuota siswa = 2)
  const borrowSecond = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: { member_number: firstBorrower, accession_number: 'ABT-2026-0002' },
  });
  assert.equal(borrowSecond.status, 201);

  const borrowThirdOverQuota = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: { member_number: firstBorrower, accession_number: 'ABT-2026-0003' },
  });
  assert.equal(borrowThirdOverQuota.status, 400);

  // 7. Perpanjangan (1x berhasil, ke-2 ditolak sesuai batas max_extensions = 1)
  const ext1 = await ctx.req(`/circulation/extend/${firstLoanId}`, {
    method: 'POST',
    token: petugasToken,
  });
  assert.equal(ext1.status, 200);
  assert.equal(ext1.data.loan.extended_count, 1);

  const ext2 = await ctx.req(`/circulation/extend/${firstLoanId}`, {
    method: 'POST',
    token: petugasToken,
  });
  assert.equal(ext2.status, 400);

  // 8. Pengembalian & Keterlambatan
  const ret1 = await ctx.req(`/circulation/return/${firstLoanId}`, {
    method: 'POST',
    token: petugasToken,
    body: { condition: 'BAIK' },
  });
  assert.equal(ret1.status, 200);
  assert.equal(ret1.data.loan.status, 'KEMBALI');

  // Pinjam dengan tanggal lampau untuk menguji deteksi keterlambatan
  const pastBorrow = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-2026-002',
      accession_number: 'ABT-2026-0001',
      loan_date: '2025-01-01',
      due_date: '2025-01-08',
    },
  });
  assert.equal(pastBorrow.status, 201);

  const overdueQuery = await ctx.req('/circulation/loans?status=OVERDUE', { token: petugasToken });
  assert.equal(overdueQuery.status, 200);
  assert.ok(overdueQuery.data.items.some((l: any) => l.id === pastBorrow.data.loan.id && l.is_overdue === true));

  // 9. OPAC tidak pernah membocorkan identitas peminjam ke publik
  const opacSearch = await ctx.req('/opac/search?q=Matematika');
  assert.equal(opacSearch.status, 200);
  const serializedOpac = JSON.stringify(opacSearch.data);
  assert.equal(serializedOpac.includes('Zaidan'), false);
  assert.equal(serializedOpac.includes('Fatimah'), false);
  assert.equal(serializedOpac.includes('ANG-2026'), false);

  // Endpoint pencarian peminjam & eksemplar untuk Pinjam dari Detail OPAC wajib autentikasi petugas
  const unauthLookup = await ctx.req('/circulation/borrower-lookup?q=Zai');
  assert.equal(unauthLookup.status, 401);
  const unauthCopies = await ctx.req(`/circulation/title-copies/${t1.data.id}`);
  assert.equal(unauthCopies.status, 401);

  // Pencarian peminjam membutuhkan minimal 3 huruf
  const shortLookup = await ctx.req('/circulation/borrower-lookup?q=Za', { token: petugasToken });
  assert.equal(shortLookup.status, 400);

  const validLookup = await ctx.req('/circulation/borrower-lookup?q=Zai', { token: petugasToken });
  assert.equal(validLookup.status, 200);
  assert.ok(validLookup.data.items.some((m: any) => m.full_name === 'Zaidan Alfarizi'));

  const availCopiesRes = await ctx.req(`/circulation/title-copies/${t1.data.id}`, { token: petugasToken });
  assert.equal(availCopiesRes.status, 200);
  assert.ok(availCopiesRes.data.items.length >= 1);

  // 10. Konsistensi Dashboard dengan Database
  const dashBefore = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dashBefore.status, 200);
  assert.equal(dashBefore.data.kpis.total_titles, 2);
  assert.equal(dashBefore.data.kpis.total_copies, 4);
  assert.equal(dashBefore.data.kpis.borrowed_copies, 2);
  assert.equal(dashBefore.data.kpis.available_copies, 2);
  assert.equal(dashBefore.data.kpis.overdue_loans, 1);

  // 11. Backup & Restore Test
  const backupRes = await ctx.req('/backups', { method: 'POST', token: adminToken });
  assert.equal(backupRes.status, 201);
  const backupFilename = backupRes.data.backup.filename as string;

  // Tambah data baru setelah backup lalu pulihkan
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: petugasToken,
    body: { title: 'Buku Setelah Backup', copies: [{ accession_number: 'ABT-AFTER-01' }] },
  });
  const dashMutated = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dashMutated.data.kpis.total_titles, 3);

  const restoreRes = await ctx.req(`/backups/${encodeURIComponent(backupFilename)}/restore`, {
    method: 'POST',
    token: adminToken,
    body: { confirm: 'PULIHKAN' },
  });
  assert.equal(restoreRes.status, 200);

  const dashRestored = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dashRestored.data.kpis.total_titles, 2);
  assert.equal(dashRestored.data.kpis.total_copies, 4);

  // 12. Bulk import + Reservation blocks extension + F-04 damaged return + Stock Opname
  const importCat = await ctx.req('/catalog/import', {
    method: 'POST',
    token: petugasToken,
    body: {
      rows: [
        { nomor_induk: 'ABT-IMP-01', judul: 'IPA Terpadu VII', pengarang: 'Tim IPA', kategori: '500', lokasi_rak: 'R-02' },
        { nomor_induk: 'ABT-2026-0001', judul: 'Duplikat Harus Ditolak' },
      ],
    },
  });
  assert.equal(importCat.status, 200);
  assert.equal(importCat.data.importedCopies, 1);
  assert.equal(importCat.data.errors.length, 1);

  const importMem = await ctx.req('/members/import', {
    method: 'POST',
    token: petugasToken,
    body: {
      rows: [
        { nomor_anggota: 'ANG-IMP-01', nama: 'Siswa Impor 1', jenis_anggota: 'SISWA', kelas: 'VII-A', status: 'AKTIF' },
        { nomor_anggota: 'ANG-2026-001', nama: 'Duplikat Anggota' },
      ],
    },
  });
  assert.equal(importMem.status, 200);
  assert.equal(importMem.data.imported, 1);
  assert.equal(importMem.data.errors.length, 1);

  // Pinjam ABT-IMP-01 lalu buat reservasi pada judulnya -> perpanjangan harus ditolak
  const borrowImp = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: { member_number: 'ANG-IMP-01', accession_number: 'ABT-IMP-01' },
  });
  assert.equal(borrowImp.status, 201);

  const copiesRes = await ctx.req('/catalog/copies?q=ABT-IMP-01', { token: petugasToken });
  const impTitleId = copiesRes.data.items[0].title_id;

  const resQueue = await ctx.req('/circulation/reservations', {
    method: 'POST',
    token: petugasToken,
    body: { title_id: impTitleId, member_number: 'ANG-2026-001' },
  });
  assert.equal(resQueue.status, 201);

  const extBlocked = await ctx.req(`/circulation/extend/${borrowImp.data.loan.id}`, {
    method: 'POST',
    token: petugasToken,
  });
  assert.equal(extBlocked.status, 409);

  // Pengembalian rusak berat -> otomatis membuat insiden F-04 -> selesaikan
  const retDamaged = await ctx.req(`/circulation/return/${borrowImp.data.loan.id}`, {
    method: 'POST',
    token: petugasToken,
    body: { condition: 'RUSAK_BERAT', notes: 'Sampul robek' },
  });
  assert.equal(retDamaged.status, 200);
  assert.equal(retDamaged.data.loan.status, 'RUSAK');

  const incidentsRes = await ctx.req('/circulation/incidents', { token: petugasToken });
  assert.equal(incidentsRes.data.items.length, 1);

  const resolveInc = await ctx.req(`/circulation/incidents/${incidentsRes.data.items[0].id}/resolve`, {
    method: 'POST',
    token: petugasToken,
    body: { resolution_type: 'PERBAIKAN', resolution_notes: 'Dijilid ulang', restore_copy_available: true },
  });
  assert.equal(resolveInc.status, 200);

  // Stock opname & approval
  const soStart = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: petugasToken,
    body: { team_members: 'Petugas & Kepala Perpustakaan' },
  });
  assert.equal(soStart.status, 201);

  const soFinalize = await ctx.req(`/stock-opnames/${soStart.data.id}/finalize`, {
    method: 'POST',
    token: adminToken,
    body: { discrepancy_notes: 'Nihil', recommendations: 'Pertahankan penataan rak' },
  });
  assert.equal(soFinalize.status, 200);
});

test('Google Sheets Two-Way Real-Time Sync, Auto-Push, Pull Edits & RBAC', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const sheetStore: {
    spreadsheetId: string;
    title: string;
    tabs: string[];
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_test_123456789012345',
    title: 'Database SIPUS Test',
    tabs: [],
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://sheets.googleapis.com/')) {
      return origFetch(input, init);
    }

    const bodyJson = init?.body ? JSON.parse(String(init.body)) : null;

    if (urlStr === 'https://sheets.googleapis.com/v4/spreadsheets' && init?.method === 'POST') {
      sheetStore.title = bodyJson.properties?.title || 'Spreadsheet';
      sheetStore.tabs = (bodyJson.sheets || []).map((s: any) => s.properties.title);
      return new Response(
        JSON.stringify({
          spreadsheetId: sheetStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${sheetStore.spreadsheetId}/edit`,
          properties: { title: sheetStore.title },
          sheets: sheetStore.tabs.map((title, idx) => ({ properties: { sheetId: idx + 1, title } })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.includes(`/v4/spreadsheets/${sheetStore.spreadsheetId}?fields=`)) {
      return new Response(
        JSON.stringify({
          properties: { title: sheetStore.title },
          sheets: sheetStore.tabs.map((title, idx) => ({ properties: { sheetId: idx + 1, title } })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.endsWith('/values:batchClear') && init?.method === 'POST') {
      for (const range of bodyJson?.ranges || []) {
        const tab = String(range).split('!')[0];
        sheetStore.values[tab] = [];
      }
      return new Response(JSON.stringify({ clearedRanges: bodyJson?.ranges || [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.endsWith('/values:batchUpdate') && init?.method === 'POST') {
      for (const item of bodyJson?.data || []) {
        const tab = String(item.range).split('!')[0];
        sheetStore.values[tab] = item.values || [];
      }
      return new Response(JSON.stringify({ totalUpdatedCells: 100 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes(`${sheetStore.spreadsheetId}:batchUpdate`) && init?.method === 'POST') {
      for (const r of bodyJson?.requests || []) {
        if (r.addSheet?.properties?.title && !sheetStore.tabs.includes(r.addSheet.properties.title)) {
          sheetStore.tabs.push(r.addSheet.properties.title);
        }
      }
      return new Response(JSON.stringify({ replies: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (urlStr.includes('/values:batchGet?')) {
      const parsed = new URL(urlStr);
      const ranges = parsed.searchParams.getAll('ranges');
      const valueRanges = ranges.map((r) => {
        const tab = r.split('!')[0];
        return { range: r, values: sheetStore.values[tab] || [] };
      });
      return new Response(JSON.stringify({ spreadsheetId: sheetStore.spreadsheetId, valueRanges }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: { message: 'Unexpected Sheets call' } }), { status: 404 });
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  // Setup admin & petugas
  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'adminsheet',
      full_name: 'Admin Sheets',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  await ctx.req('/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'petugas_sheet',
      full_name: 'Petugas Sheet',
      role: 'PETUGAS',
      password: 'Petugas1234',
    },
  });
  const petugasLogin = await ctx.req('/auth/login', {
    method: 'POST',
    body: { username: 'petugas_sheet', password: 'Petugas1234' },
  });
  const petugasToken = petugasLogin.data.token as string;

  // Petugas tidak boleh membuat/menautkan spreadsheet baru (RBAC)
  const deniedCreate = await ctx.req('/sheets/create', {
    method: 'POST',
    token: petugasToken,
    googleToken: 'fake-google-oauth-token',
    body: { title: 'Tidak Boleh' },
  });
  assert.equal(deniedCreate.status, 403);

  // Admin membuat Spreadsheet baru -> otomatis menyiapkan 18 tab (termasuk Survei_Kepuasan, Stock_Opname, Rekap_Stock_Opname, Daftar_Buku_Rusak, Daftar_Buku_Hilang, Keuangan_Perpustakaan & Rekap_Keuangan)
  const created = await ctx.req('/sheets/create', {
    method: 'POST',
    token: adminToken,
    googleToken: 'fake-google-oauth-token',
    body: { title: 'SIPUS SMP IT Al Bashiroh Live DB' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.connected, true);
  assert.equal(created.data.autoSync, true);
  assert.equal(sheetStore.tabs.length, 18);

  // Input data via website (dengan X-Google-Access-Token) otomatis ter-push ke Spreadsheet
  const addTitle = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: petugasToken,
    googleToken: 'fake-google-oauth-token',
    body: {
      title: 'Sejarah Kebudayaan Islam VII',
      author: 'Dr. Ahmad',
      copies: [{ accession_number: 'ABT-SH-001' }],
    },
  });
  assert.equal(addTitle.status, 201);

  // Tunggu sebentar agar callback res.on('finish') pushDatabaseToSheets selesai
  await new Promise((r) => setTimeout(r, 120));
  const judulRows = sheetStore.values.Judul_Koleksi || [];
  assert.ok(judulRows.some((r) => r[2] === 'Sejarah Kebudayaan Islam VII'));

  // Simulasikan edit langsung di Google Spreadsheet: ubah judul buku & tambah anggota baru tanpa ID
  const targetRow = judulRows.find((r) => r[2] === 'Sejarah Kebudayaan Islam VII');
  assert.ok(targetRow);
  targetRow[2] = 'Sejarah Kebudayaan Islam VII (Revisi Sheet)';

  sheetStore.values.Anggota = [
    ...(sheetStore.values.Anggota || []),
    ['', 'ANG-SHEET-99', 'Aisyah Dari Spreadsheet', '', 'SISWA', 'VII-A', '2026', 'AKTIF', '2026-08-01', 'Ditambah dari sheet'],
  ];

  // Pull ke SIPUS -> perubahan langsung masuk ke SQLite dan mengembalikan changed: true
  const pullRes = await ctx.req('/sheets/pull', {
    method: 'POST',
    token: petugasToken,
    googleToken: 'fake-google-oauth-token',
  });
  assert.equal(pullRes.status, 200);
  assert.equal(pullRes.data.changed, true);
  assert.ok(pullRes.data.updatedCount >= 1);
  assert.ok(pullRes.data.insertedCount >= 1);

  // Verifikasi halaman Katalog & Anggota SIPUS langsung menampilkan hasil edit terbaru dari Spreadsheet
  const catList = await ctx.req('/catalog/titles?q=Revisi%20Sheet', { token: petugasToken });
  assert.equal(catList.status, 200);
  assert.equal(catList.data.items.length, 1);

  const memList = await ctx.req('/members?q=ANG-SHEET-99', { token: petugasToken });
  assert.equal(memList.status, 200);
  assert.equal(memList.data.items.length, 1);
  assert.equal(memList.data.items[0].full_name, 'Aisyah Dari Spreadsheet');

  // Pull kedua kali saat tidak ada perubahan -> skip DB writes (changed: false)
  const pullNoChange = await ctx.req('/sheets/pull', {
    method: 'POST',
    token: petugasToken,
    googleToken: 'fake-google-oauth-token',
  });
  assert.equal(pullNoChange.status, 200);
  assert.equal(pullNoChange.data.changed, false);

  // Input data di website SAAT token Google belum aktif -> dirty harus true
  const addOfflineBook = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: petugasToken,
    body: {
      title: 'Bahasa Arab Kelas VIII',
      author: 'Ustadz Hasan',
      copies: [{ accession_number: 'ABT-OFF-01' }],
    },
  });
  assert.equal(addOfflineBook.status, 201);

  const statusDirty = await ctx.req('/sheets/status', { token: petugasToken });
  assert.equal(statusDirty.status, 200);
  assert.equal(statusDirty.data.dirty, true);

  // Begitu sesi Google aktif, sync-auto otomatis push data website yang tertunda ke Spreadsheet
  const autoPush = await ctx.req('/sheets/sync-auto', {
    method: 'POST',
    token: petugasToken,
    googleToken: 'fake-google-oauth-token',
  });
  assert.equal(autoPush.status, 200);
  assert.equal(autoPush.data.mode, 'push');
  assert.equal(autoPush.data.pushed, true);
  assert.ok((sheetStore.values.Judul_Koleksi || []).some((r) => r[2] === 'Bahasa Arab Kelas VIII'));

  const statusClean = await ctx.req('/sheets/status', { token: petugasToken });
  assert.equal(statusClean.data.dirty, false);

  // Edit kolom editor & penerbit di Spreadsheet -> sync-auto otomatis pull tanpa bounce-back
  const latestJudul = (sheetStore.values.Judul_Koleksi || []).find((r) => r[2] === 'Bahasa Arab Kelas VIII');
  assert.ok(latestJudul);
  latestJudul[4] = 'Editor Revisi Sheet';

  const autoPull = await ctx.req('/sheets/sync-auto', {
    method: 'POST',
    token: petugasToken,
    googleToken: 'fake-google-oauth-token',
  });
  assert.equal(autoPull.status, 200);
  assert.equal(autoPull.data.mode, 'pull');
  assert.equal(autoPull.data.changed, true);

  const autoIdle = await ctx.req('/sheets/sync-auto', {
    method: 'POST',
    token: petugasToken,
    googleToken: 'fake-google-oauth-token',
  });
  assert.equal(autoIdle.status, 200);
  assert.equal(autoIdle.data.mode, 'pull');
  assert.equal(autoIdle.data.changed, false);
});

test('Loginless Apps Script Two-Way Real-Time Sync Without Gmail Login', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-test-deploy-001/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_gas_9876543210',
    title: 'Spreadsheet Sekolah Tanpa Login',
    values: {},
  };

  let expectedSyncToken = '';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }

    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (expectedSyncToken && payload.token !== expectedSyncToken) {
      return new Response(JSON.stringify({ ok: false, error: 'Token sinkronisasi SIPUS tidak cocok.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      const valueRanges = tabs.map((tab) => ({
        range: `${tab}!A:Z`,
        values: gasStore.values[tab] || [],
      }));
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Push payload
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  // Setup Admin & Petugas
  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'admingas',
      full_name: 'Admin Tanpa Login Gmail',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  await ctx.req('/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'petugas_gas',
      full_name: 'Petugas Tanpa Login Gmail',
      role: 'PETUGAS',
      password: 'Petugas1234',
    },
  });
  const petugasLogin = await ctx.req('/auth/login', {
    method: 'POST',
    body: { username: 'petugas_gas', password: 'Petugas1234' },
  });
  const petugasToken = petugasLogin.data.token as string;

  // Petugas tidak boleh mengambil template/konfigurasi admin, Admin boleh
  const deniedTpl = await ctx.req('/sheets/apps-script-template', { token: petugasToken });
  assert.equal(deniedTpl.status, 403);

  let lastAppUrlSent = '';

  const origFetchWrapped = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('https://script.google.com/') && init?.body) {
      const parsed = JSON.parse(String(init.body));
      if (parsed.appUrl) lastAppUrlSent = String(parsed.appUrl);
    }
    return origFetchWrapped(input, init);
  }) as typeof fetch;

  const tplRes = await ctx.req('/sheets/apps-script-template?appUrl=https://sipus-sekolah.example.com', { token: adminToken });
  assert.equal(tplRes.status, 200);
  assert.ok(tplRes.data.syncToken);
  assert.equal(tplRes.data.appUrl, 'https://sipus-sekolah.example.com');
  const scriptCode = String(tplRes.data.scriptCode);
  assert.ok(scriptCode.includes(tplRes.data.syncToken));
  assert.ok(scriptCode.includes("var SIPUS_APP_URL = 'https://sipus-sekolah.example.com'"));
  assert.ok(scriptCode.includes('function onOpen()'));
  assert.ok(scriptCode.includes('function onSipusSheetEdit(e)'));
  assert.ok(scriptCode.includes('function installSipusAutoTriggers()'));
  assert.ok(scriptCode.includes('.getDisplayValues()'));
  expectedSyncToken = tplRes.data.syncToken as string;

  // Tolak URL selain https://script.google.com/macros/.../exec
  const badUrl = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: 'https://example.com/hook', mode: 'push' },
  });
  assert.equal(badUrl.status, 400);

  // Hubungkan Apps Script TANPA header X-Google-Access-Token sama sekali
  const connRes = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push', appUrl: 'https://sipus-sekolah.example.com' },
  });
  assert.equal(connRes.status, 200);
  assert.equal(connRes.data.connected, true);
  assert.equal(connRes.data.mode, 'apps_script');
  assert.equal(connRes.data.requiresGoogleLogin, false);
  assert.equal(connRes.data.autoSync, true);
  assert.equal(lastAppUrlSent, 'https://sipus-sekolah.example.com');

  // Petugas menambah buku melalui website TANPA Google OAuth token -> otomatis terkirim ke Spreadsheet
  const addBook = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: petugasToken,
    body: {
      title: 'Fikih Ibadah SMP IT',
      author: 'Ustadz Fauzan',
      copies: [{ accession_number: 'ABT-GAS-001' }],
    },
  });
  assert.equal(addBook.status, 201);

  await new Promise((r) => setTimeout(r, 150));
  const gasJudul = gasStore.values.Judul_Koleksi || [];
  assert.ok(gasJudul.some((r) => r[2] === 'Fikih Ibadah SMP IT'));

  // Edit langsung di Google Spreadsheet (ubah pengarang buku & tambah kunjungan baru tanpa ID)
  const bookRow = gasJudul.find((r) => r[2] === 'Fikih Ibadah SMP IT');
  assert.ok(bookRow);
  bookRow[3] = 'Ustadz Fauzan, Lc.';

  gasStore.values.Kunjungan = [
    ...(gasStore.values.Kunjungan || []),
    ['', '2026-08-10', '09:15', 'INDIVIDU', '', 'Zaid Dari Spreadsheet', 'VIII-A', '1', 'Baca Buku Fikih', 'Spreadsheet', 'L'],
  ];

  // Sync otomatis 2 arah TANPA Google OAuth token -> menarik perubahan dari Spreadsheet & menaikkan pullSeq
  const syncPull = await ctx.req('/sheets/sync-auto', {
    method: 'POST',
    token: petugasToken,
  });
  assert.equal(syncPull.status, 200);
  assert.equal(syncPull.data.mode, 'pull');
  assert.equal(syncPull.data.changed, true);
  assert.ok(syncPull.data.pullSeq >= 1);

  const catCheck = await ctx.req('/catalog/titles?q=Fikih%20Ibadah', { token: petugasToken });
  assert.equal(catCheck.status, 200);
  assert.equal(catCheck.data.items[0].author, 'Ustadz Fauzan, Lc.');

  const visitCheck = await ctx.req('/visits', { token: petugasToken });
  assert.equal(visitCheck.status, 200);
  assert.ok(visitCheck.data.items.some((v: any) => v.visitor_name === 'Zaid Dari Spreadsheet' && v.gender === 'L'));

  // Webhook real-time dari Apps Script (onEdit / onChange / trigger berkala) tanpa login Gmail/Admin
  const badWebhook = await ctx.req('/sheets/webhook', {
    method: 'POST',
    body: { token: 'token-salah', action: 'pull' },
  });
  assert.equal(badWebhook.status, 401);

  gasStore.values.Kunjungan = [
    ...(gasStore.values.Kunjungan || []),
    ['', '2026-08-11', '10:30', 'INDIVIDU', '', 'Maryam Dari Trigger Sheet', 'XI-A', '1', 'Membaca', 'Spreadsheet', 'P'],
  ];
  gasStore.values.Master_Kelas_Rak_Kategori = [
    ...(gasStore.values.Master_Kelas_Rak_Kategori || []),
    ['JENIS_ANGGOTA', 'ALUMNI', 'Alumni Sekolah', '2|14|1|7|0'],
  ];

  const webhookPull = await ctx.req('/sheets/webhook', {
    method: 'POST',
    body: {
      token: expectedSyncToken,
      action: 'pull',
      changedSheet: 'Kunjungan',
    },
  });
  assert.equal(webhookPull.status, 200);
  assert.equal(webhookPull.data.ok, true);
  assert.equal(webhookPull.data.changed, true);

  const visitWebhookCheck = await ctx.req('/visits', { token: petugasToken });
  assert.ok(visitWebhookCheck.data.items.some((v: any) => v.visitor_name === 'Maryam Dari Trigger Sheet' && v.gender === 'P'));

  const mtCheck = await ctx.req('/master/all', { token: petugasToken });
  assert.equal(mtCheck.status, 200);
  assert.ok(mtCheck.data.member_types.some((mt: any) => mt.code === 'ALUMNI' && mt.loan_days === 14 && mt.extension_days === 7));

  const webhookPush = await ctx.req('/sheets/webhook', {
    method: 'POST',
    body: { token: expectedSyncToken, action: 'push' },
  });
  assert.equal(webhookPush.status, 200);
  assert.equal(webhookPush.data.ok, true);
});

test('Public OPAC Reading Journals (F-07) & Satisfaction Surveys (F-06)', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  // Setup akun Super Admin & Petugas agar bisa memverifikasi tampilan internal Literacy
  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'adminopac',
      full_name: 'Admin OPAC',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // 1. Pemustaka publik (tanpa token login) mengirim Jurnal Membaca / Resensi F-07
  const invalidJournal = await ctx.req('/opac/journals', {
    method: 'POST',
    body: { student_name: '', book_title: 'Buku Tanpa Nama' },
  });
  assert.equal(invalidJournal.status, 400);

  const pubJournal = await ctx.req('/opac/journals', {
    method: 'POST',
    body: {
      student_name: 'Alya Nabila',
      class_name: 'VIII-A',
      journal_date: '2026-08-12',
      book_title: 'Laskar Pelangi',
      book_author: 'Andrea Hirata',
      summary: 'Kisah perjuangan anak-anak Belitung mengejar pendidikan.',
      key_lesson: 'Pantang menyerah dalam menuntut ilmu.',
      recommendation: 'Sangat direkomendasikan untuk seluruh siswa SMP.',
    },
  });
  assert.equal(pubJournal.status, 201);
  assert.ok(pubJournal.data.id > 0);
  assert.equal(pubJournal.data.item.book_title, 'Laskar Pelangi');

  // Galeri F-07 publik dapat diakses tanpa login dan mendukung pencarian
  const pubJournalsList = await ctx.req('/opac/journals?q=Laskar');
  assert.equal(pubJournalsList.status, 200);
  assert.equal(pubJournalsList.data.total, 1);
  assert.equal(pubJournalsList.data.items[0].student_name, 'Alya Nabila');

  // 2. Pemustaka publik (tanpa token login) mengirim Survei Kepuasan Pemustaka F-06
  const invalidSurvey = await ctx.req('/opac/surveys', {
    method: 'POST',
    body: {
      respondent_role: 'Siswa',
      ease_finding_books: 5,
      staff_friendliness: 4,
      room_comfort: 4,
      collection_availability: 4,
    },
  });
  assert.equal(invalidSurvey.status, 400);

  const pubSurvey = await ctx.req('/opac/surveys', {
    method: 'POST',
    body: {
      respondent_role: 'Siswa',
      survey_date: '2026-08-12',
      ease_finding_books: 4,
      staff_friendliness: 4,
      room_comfort: 3,
      collection_availability: 3,
      suggestion: 'Tambahkan koleksi novel sains fiksi islami rahasia internal.',
    },
  });
  assert.equal(pubSurvey.status, 201);
  assert.equal(pubSurvey.data.summary.total_responses, 1);
  assert.equal(pubSurvey.data.summary.overall_avg, 3.5);

  // Ringkasan F-06 publik menampilkan rata-rata agregat tanpa membocorkan teks saran mentah ke publik
  const pubSurveySummary = await ctx.req('/opac/surveys/summary');
  assert.equal(pubSurveySummary.status, 200);
  assert.equal(pubSurveySummary.data.total_responses, 1);
  assert.equal(pubSurveySummary.data.avg_ease_finding_books, 4);
  assert.equal(pubSurveySummary.data.avg_room_comfort, 3);
  assert.equal(JSON.stringify(pubSurveySummary.data).includes('rahasia internal'), false);

  // Profil publik OPAC juga menyediakan daftar kelas dan jumlah F-07/F-06 tanpa login
  const opacProfile = await ctx.req('/opac/profile');
  assert.equal(opacProfile.status, 200);
  assert.ok(Array.isArray(opacProfile.data.classes));
  assert.equal(opacProfile.data.stats.total_journals, 1);
  assert.equal(opacProfile.data.stats.total_surveys, 1);

  // Petugas / Kepala Perpustakaan melihat seluruh data F-07 dan F-06 (termasuk saran) pada modul internal
  const internalLiteracy = await ctx.req('/literacy/all', { token: adminToken });
  assert.equal(internalLiteracy.status, 200);
  assert.ok(internalLiteracy.data.journals.some((j: any) => j.book_title === 'Laskar Pelangi'));
  const savedSurvey = internalLiteracy.data.surveys.find(
    (s: any) => s.suggestion === 'Tambahkan koleksi novel sains fiksi islami rahasia internal.'
  );
  assert.ok(savedSurvey);

  // Hapus responden survei tanpa login ditolak (401), dengan token admin/petugas berhasil dan ringkasan OPAC terbarui
  const unauthDelSurvey = await ctx.req(`/literacy/surveys/${savedSurvey.id}`, { method: 'DELETE' });
  assert.equal(unauthDelSurvey.status, 401);

  const delSurveyRes = await ctx.req(`/literacy/surveys/${savedSurvey.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delSurveyRes.status, 200);
  assert.equal(delSurveyRes.data.ok, true);

  const delSurveyAgain = await ctx.req(`/literacy/surveys/${savedSurvey.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delSurveyAgain.status, 404);

  const afterDelLiteracy = await ctx.req('/literacy/all', { token: adminToken });
  assert.equal(afterDelLiteracy.data.surveys.length, 0);

  const afterDelSummary = await ctx.req('/opac/surveys/summary');
  assert.equal(afterDelSummary.status, 200);
  assert.equal(afterDelSummary.data.total_responses, 0);
});

test('Public OPAC Direct Borrowing Without Admin Login (>=3-char Borrower Lookup & Atomic Checkout)', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'adminborrow',
      full_name: 'Admin Perpustakaan',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Siapkan buku reguler, buku referensi, dan 2 anggota (aktif & nonaktif)
  const bookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Sirah Nabawiyah SMP',
      author: 'Syaikh Shafiyyurrahman',
      copies: [{ accession_number: 'ABT-PUB-001' }, { accession_number: 'ABT-PUB-002' }],
    },
  });
  assert.equal(bookRes.status, 201);

  const refBookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Ensiklopedia Islam',
      is_reference_only: true,
      copies: [{ accession_number: 'ABT-PUB-REF' }],
    },
  });
  assert.equal(refBookRes.status, 201);

  const master = await ctx.req('/master/all', { token: adminToken });
  const siswaType = master.data.member_types.find((m: any) => m.code === 'SISWA');
  const kelas7a = master.data.classes[0];

  await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-PUB-001',
      full_name: 'Rayhan Pratama',
      member_type_id: siswaType.id,
      class_id: kelas7a.id,
      status: 'AKTIF',
    },
  });

  await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-PUB-002',
      full_name: 'Rayyan Nonaktif',
      member_type_id: siswaType.id,
      class_id: kelas7a.id,
      status: 'NONAKTIF',
    },
  });

  // 1. Tanpa token login: ambil daftar eksemplar tersedia pada Detail OPAC
  const copiesRes = await ctx.req(`/opac/titles/${bookRes.data.id}/copies`);
  assert.equal(copiesRes.status, 200);
  assert.equal(copiesRes.data.items.length, 2);
  assert.equal(copiesRes.data.items[0].accession_number, 'ABT-PUB-001');

  // 2. Tanpa token login: pencarian peminjam < 3 huruf ditolak (400), >= 3 huruf muncul
  const shortLookup = await ctx.req('/opac/borrower-lookup?q=Ra');
  assert.equal(shortLookup.status, 400);

  const validLookup = await ctx.req('/opac/borrower-lookup?q=Ray');
  assert.equal(validLookup.status, 200);
  const rayhan = validLookup.data.items.find((m: any) => m.member_number === 'ANG-PUB-001');
  const rayyan = validLookup.data.items.find((m: any) => m.member_number === 'ANG-PUB-002');
  assert.ok(rayhan && rayhan.eligible === true);
  assert.ok(rayyan && rayyan.eligible === false);

  // 3. Tanpa token login: proses peminjaman langsung via OPAC berhasil (201)
  const borrowRes = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: {
      member_number: 'ANG-PUB-001',
      accession_number: 'ABT-PUB-001',
      notes: 'Pinjam mandiri dari katalog',
    },
  });
  assert.equal(borrowRes.status, 201);
  assert.equal(borrowRes.data.loan.member_name_snapshot, 'Rayhan Pratama');
  assert.equal(borrowRes.data.loan.processed_by_name, 'Layanan Mandiri OPAC');
  assert.equal(borrowRes.data.loan.status, 'DIPINJAM');

  // 4. Eksemplar yang sama tidak bisa dipinjam dua kali (409) & daftar eksemplar tersisa 1
  const dupBorrow = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: {
      member_number: 'ANG-PUB-001',
      accession_number: 'ABT-PUB-001',
    },
  });
  assert.equal(dupBorrow.status, 409);

  const copiesAfter = await ctx.req(`/opac/titles/${bookRes.data.id}/copies`);
  assert.equal(copiesAfter.status, 200);
  assert.equal(copiesAfter.data.items.length, 1);
  assert.equal(copiesAfter.data.items[0].accession_number, 'ABT-PUB-002');

  // 5. Anggota nonaktif dan buku referensi tetap dicegah oleh aturan sirkulasi (400)
  const inactiveBorrow = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: {
      member_number: 'ANG-PUB-002',
      accession_number: 'ABT-PUB-002',
    },
  });
  assert.equal(inactiveBorrow.status, 400);

  const refBorrow = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: {
      member_number: 'ANG-PUB-001',
      accession_number: 'ABT-PUB-REF',
    },
  });
  assert.equal(refBorrow.status, 400);
});

test('Anggota: dukungan jenis kelamin (L/P) & Sirkulasi: denda keterlambatan per hari yang dapat dikustom', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'petugas1',
      full_name: 'Petugas Perpustakaan',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const petugasToken = setupRes.data.token as string;

  const master = await ctx.req('/master/all', { token: petugasToken });
  const siswaType = master.data.member_types.find((m: any) => m.code === 'SISWA');
  const kelas7a = master.data.classes[0];

  // 1. Tambah anggota L dan P, serta tolak nilai selain L/P
  const invalidGenderRes = await ctx.req('/members', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-JK-ERR',
      full_name: 'Anggota Invalid JK',
      gender: 'X',
      member_type_id: siswaType.id,
    },
  });
  assert.equal(invalidGenderRes.status, 400);

  const maleRes = await ctx.req('/members', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-JK-001',
      full_name: 'Fikri Ramadhan',
      gender: 'L',
      member_type_id: siswaType.id,
      class_id: kelas7a.id,
      status: 'AKTIF',
    },
  });
  assert.equal(maleRes.status, 201);

  const femaleRes = await ctx.req('/members', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-JK-002',
      full_name: 'Aulia Rahmawati',
      gender: 'P',
      member_type_id: siswaType.id,
      class_id: kelas7a.id,
      status: 'AKTIF',
    },
  });
  assert.equal(femaleRes.status, 201);

  // Filter berdasarkan gender=L & gender=P
  const filterMale = await ctx.req('/members?gender=L', { token: petugasToken });
  assert.equal(filterMale.status, 200);
  assert.equal(filterMale.data.items.length, 1);
  assert.equal(filterMale.data.items[0].gender, 'L');

  const filterFemale = await ctx.req('/members?gender=P', { token: petugasToken });
  assert.equal(filterFemale.status, 200);
  assert.equal(filterFemale.data.items.length, 1);
  assert.equal(filterFemale.data.items[0].gender, 'P');

  // Bulk import anggota dengan jenis_kelamin L/P & deteksi error baris tidak valid
  const importRes = await ctx.req('/members/import', {
    method: 'POST',
    token: petugasToken,
    body: {
      rows: [
        { nomor_anggota: 'ANG-IMP-L', nama: 'Hasan Basri', jenis_kelamin: 'L', jenis_anggota: 'SISWA' },
        { nomor_anggota: 'ANG-IMP-P', nama: 'Khadijah Nur', jenis_kelamin: 'Perempuan', jenis_anggota: 'SISWA' },
        { nomor_anggota: 'ANG-IMP-BAD', nama: 'Invalid Row', jenis_kelamin: 'ZZ', jenis_anggota: 'SISWA' },
      ],
    },
  });
  assert.equal(importRes.status, 200);
  assert.equal(importRes.data.imported, 2);
  assert.equal(importRes.data.errors.length, 1);

  const impFemale = await ctx.req('/members?q=ANG-IMP-P', { token: petugasToken });
  assert.equal(impFemale.data.items[0].gender, 'P');

  // 2. Kustom tarif denda harian di Sirkulasi & hitung denda keterlambatan otomatis saat pengembalian
  const customPolicyRes = await ctx.req('/circulation/fine-policy', {
    method: 'PUT',
    token: petugasToken,
    body: { enabled: true, per_day: 2500 },
  });
  assert.equal(customPolicyRes.status, 200);
  assert.equal(customPolicyRes.data.enabled, true);
  assert.equal(customPolicyRes.data.per_day, 2500);

  const bookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: petugasToken,
    body: {
      title: 'IPA Terpadu SMP VII',
      copies: [{ accession_number: 'ABT-FIN-001' }, { accession_number: 'ABT-FIN-002' }],
    },
  });
  assert.equal(bookRes.status, 201);

  // Pinjam buku 1 jatuh tempo 2025-05-01, kembalikan pada 2025-05-06 (terlambat 5 hari)
  const loan1Res = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-JK-001',
      accession_number: 'ABT-FIN-001',
      loan_date: '2025-04-24',
      due_date: '2025-05-01',
    },
  });
  assert.equal(loan1Res.status, 201);

  // Cek daftar pinjaman menampilkan fine_policy dan estimated_fine_amount > 0
  const loansCheck = await ctx.req('/circulation/loans?status=OVERDUE&as_of_date=2025-05-06', { token: petugasToken });
  assert.equal(loansCheck.status, 200);
  assert.equal(loansCheck.data.fine_policy.per_day, 2500);
  const targetLoan = loansCheck.data.items.find((l: any) => l.id === loan1Res.data.loan.id);
  assert.ok(targetLoan);
  assert.equal(targetLoan.computed_overdue_days, 5);
  assert.equal(targetLoan.estimated_fine_amount, 12500);

  // Kembalikan buku 1 pada 2025-05-06 -> denda otomatis 5 * 2500 = 12500
  const ret1 = await ctx.req(`/circulation/return/${loan1Res.data.loan.id}`, {
    method: 'POST',
    token: petugasToken,
    body: { return_date: '2025-05-06', condition: 'BAIK' },
  });
  assert.equal(ret1.status, 200);
  assert.equal(ret1.data.loan.overdue_days, 5);
  assert.equal(ret1.data.loan.fine_amount, 12500);

  // Pinjam buku 2 dengan tarif kustom per pengembalian (Rp 1.500/hari × 4 hari = Rp 6.000)
  const loan2Res = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: petugasToken,
    body: {
      member_number: 'ANG-JK-002',
      accession_number: 'ABT-FIN-002',
      loan_date: '2025-05-01',
      due_date: '2025-05-08',
    },
  });
  assert.equal(loan2Res.status, 201);

  const ret2 = await ctx.req(`/circulation/return/${loan2Res.data.loan.id}`, {
    method: 'POST',
    token: petugasToken,
    body: {
      return_date: '2025-05-12',
      condition: 'BAIK',
      custom_fine_per_day: 1500,
    },
  });
  assert.equal(ret2.status, 200);
  assert.equal(ret2.data.loan.overdue_days, 4);
  assert.equal(ret2.data.loan.fine_amount, 6000);
});

test('Master Data: jenis anggota Siswa SMA & Umum serta otomatis catat kunjungan Peminjaman Buku', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'adminmt',
      full_name: 'Admin Master Data',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // 1. Verifikasi master data member_types memiliki SISWA, SISWA_SMA, GURU, STAF, UMUM
  const master = await ctx.req('/master/all', { token: adminToken });
  assert.equal(master.status, 200);
  const codes = master.data.member_types.map((m: any) => m.code);
  assert.ok(codes.includes('SISWA'));
  assert.ok(codes.includes('SISWA_SMA'));
  assert.ok(codes.includes('GURU'));
  assert.ok(codes.includes('STAF'));
  assert.ok(codes.includes('UMUM'));

  const smaType = master.data.member_types.find((m: any) => m.code === 'SISWA_SMA');
  const umumType = master.data.member_types.find((m: any) => m.code === 'UMUM');

  // Tambah anggota Siswa SMA & Umum + filter member_type_id
  const mSma = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-SMA-01',
      full_name: 'Naufal Hakim',
      gender: 'L',
      member_type_id: smaType.id,
      status: 'AKTIF',
    },
  });
  assert.equal(mSma.status, 201);

  const mUmum = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-UMUM-01',
      full_name: 'Bapak Sutrisno',
      gender: 'L',
      member_type_id: umumType.id,
      status: 'AKTIF',
    },
  });
  assert.equal(mUmum.status, 201);

  const filterUmum = await ctx.req(`/members?member_type_id=${umumType.id}`, { token: adminToken });
  assert.equal(filterUmum.status, 200);
  assert.equal(filterUmum.data.items.length, 1);
  assert.equal(filterUmum.data.items[0].member_type_code, 'UMUM');

  // Tambah jenis anggota kustom dari Master Data
  const addTypeRes = await ctx.req('/master/member-types', {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'ALUMNI',
      name: 'Alumni Sekolah',
      max_loans: 1,
      loan_days: 7,
      max_extensions: 0,
      can_borrow_reference: false,
    },
  });
  assert.equal(addTypeRes.status, 201);

  // 2. Pinjam melalui Sirkulasi staf & OPAC publik -> otomatis tercatat di Kunjungan dengan tujuan "Peminjaman Buku"
  const bookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Sejarah Islam Nusantara',
      copies: [
        { accession_number: 'ABT-VIS-001' },
        { accession_number: 'ABT-VIS-002' },
        { accession_number: 'ABT-VIS-003' },
      ],
    },
  });
  assert.equal(bookRes.status, 201);

  // Pinjam #1 via staf (Naufal Hakim)
  const borrow1 = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_number: 'ANG-SMA-01', accession_number: 'ABT-VIS-001' },
  });
  assert.equal(borrow1.status, 201);

  // Pinjam #2 via OPAC mandiri tanpa login (Bapak Sutrisno)
  const borrow2 = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: { member_number: 'ANG-UMUM-01', accession_number: 'ABT-VIS-002' },
  });
  assert.equal(borrow2.status, 201);

  // Pinjam ke-2 di hari yang sama oleh anggota yang sama (Naufal Hakim) tidak menggandakan headcount kunjungan
  const borrow3 = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_number: 'ANG-SMA-01', accession_number: 'ABT-VIS-003' },
  });
  assert.equal(borrow3.status, 201);

  const visitsRes = await ctx.req('/visits', { token: adminToken });
  assert.equal(visitsRes.status, 200);
  const smaVisits = visitsRes.data.items.filter(
    (v: any) => v.member_number_snapshot === 'ANG-SMA-01' && v.purpose === 'Peminjaman Buku'
  );
  const umumVisits = visitsRes.data.items.filter(
    (v: any) => v.member_number_snapshot === 'ANG-UMUM-01' && v.purpose === 'Peminjaman Buku'
  );
  assert.equal(smaVisits.length, 1);
  assert.equal(umumVisits.length, 1);
  assert.equal(umumVisits[0].recorded_by, 'Layanan Mandiri OPAC');
});

test('Publik: Catat Kunjungan tanpa login & Anggota: pilihan kelas XA, XB, XIA, XIB, XIIA, XIIB, UMUM', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'adminkunjungan',
      full_name: 'Admin Perpustakaan',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // 1. Verifikasi pilihan kelas XA, XB, XIA, XIB, XIIA, XIIB, UMUM tersedia di master & OPAC publik
  const master = await ctx.req('/master/all', { token: adminToken });
  assert.equal(master.status, 200);
  const expectedClasses = ['XA', 'XB', 'XIA', 'XIB', 'XIIA', 'XIIB', 'UMUM'];
  for (const clsName of expectedClasses) {
    assert.ok(
      master.data.classes.some((c: any) => c.name === clsName),
      `Kelas ${clsName} harus tersedia di master data`
    );
  }

  const opacProfile = await ctx.req('/opac/profile');
  assert.equal(opacProfile.status, 200);
  for (const clsName of expectedClasses) {
    assert.ok(
      opacProfile.data.classes.some((c: any) => c.name === clsName),
      `Kelas ${clsName} harus tersedia di OPAC publik`
    );
  }

  const classXA = master.data.classes.find((c: any) => c.name === 'XA');
  const classUMUM = master.data.classes.find((c: any) => c.name === 'UMUM');
  const smaType = master.data.member_types.find((m: any) => m.code === 'SISWA_SMA');
  const umumType = master.data.member_types.find((m: any) => m.code === 'UMUM');

  // Tambah anggota kelas XA & UMUM lalu filter anggota berdasarkan class_id
  const addSmaMember = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-XA-001',
      full_name: 'Zahra Humaira',
      gender: 'P',
      member_type_id: smaType.id,
      class_id: classXA.id,
      status: 'AKTIF',
    },
  });
  assert.equal(addSmaMember.status, 201);

  const addUmumMember = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-UMUM-002',
      full_name: 'Pak Ridwan',
      gender: 'L',
      member_type_id: umumType.id,
      class_id: classUMUM.id,
      status: 'AKTIF',
    },
  });
  assert.equal(addUmumMember.status, 201);

  const filterXA = await ctx.req(`/members?class_id=${classXA.id}`, { token: adminToken });
  assert.equal(filterXA.status, 200);
  assert.equal(filterXA.data.items.length, 1);
  assert.equal(filterXA.data.items[0].class_name, 'XA');

  const filterUMUM = await ctx.req(`/members?class_id=${classUMUM.id}`, { token: adminToken });
  assert.equal(filterUMUM.status, 200);
  assert.equal(filterUMUM.data.items.length, 1);
  assert.equal(filterUMUM.data.items[0].class_name, 'UMUM');

  // 2. Publik (tanpa login): Catat kunjungan tidak valid ditolak (400 / 404)
  const emptyVisit = await ctx.req('/opac/visits', {
    method: 'POST',
    body: { visit_type: 'INDIVIDU', visitor_name: '' },
  });
  assert.equal(emptyVisit.status, 400);

  const unknownMemberVisit = await ctx.req('/opac/visits', {
    method: 'POST',
    body: { visit_type: 'INDIVIDU', member_number: 'ANG-TIDAK-ADA' },
  });
  assert.equal(unknownMemberVisit.status, 404);

  // 3. Publik (tanpa login): Catat kunjungan anggota (memilih dari nomor anggota)
  const pubMemberVisit = await ctx.req('/opac/visits', {
    method: 'POST',
    body: {
      visit_type: 'INDIVIDU',
      member_number: 'ANG-XA-001',
      purpose: 'Membaca & Mencari Referensi',
    },
  });
  assert.equal(pubMemberVisit.status, 201);
  assert.equal(pubMemberVisit.data.visit.visitor_name, 'Zahra Humaira');
  assert.equal(pubMemberVisit.data.visit.class_name_snapshot, 'XA');

  // 4. Publik (tanpa login): Catat kunjungan tamu umum manual + rombongan kelas XA
  const pubGuestVisit = await ctx.req('/opac/visits', {
    method: 'POST',
    body: {
      visit_type: 'INDIVIDU',
      visitor_name: 'Tamu Rahasia Privat',
      class_id: classUMUM.id,
      purpose: 'Tugas / Diskusi',
    },
  });
  assert.equal(pubGuestVisit.status, 201);
  assert.equal(pubGuestVisit.data.visit.class_name_snapshot, 'UMUM');

  const pubGroupVisit = await ctx.req('/opac/visits', {
    method: 'POST',
    body: {
      visit_type: 'ROMBONGAN',
      class_id: classXA.id,
      group_count: 24,
      purpose: 'Literasi Kelas',
    },
  });
  assert.equal(pubGroupVisit.status, 201);
  assert.equal(pubGroupVisit.data.visit.group_count, 24);
  assert.equal(pubGroupVisit.data.visit.class_name_snapshot, 'XA');

  // 5. Rekap kunjungan publik mengembalikan angka agregat tanpa membocorkan nama pengunjung (PII)
  const pubSummary = await ctx.req('/opac/visits/summary');
  assert.equal(pubSummary.status, 200);
  assert.equal(pubSummary.data.today_visitors, 26);
  assert.equal(pubSummary.data.today_entries, 3);
  assert.equal(JSON.stringify(pubSummary.data).includes('Tamu Rahasia Privat'), false);
  assert.equal(JSON.stringify(pubSummary.data).includes('Zahra Humaira'), false);

  // 6. Petugas di dashboard internal melihat seluruh detail kunjungan yang masuk dari halaman publik
  const staffVisits = await ctx.req('/visits', { token: adminToken });
  assert.equal(staffVisits.status, 200);
  assert.ok(staffVisits.data.items.some((v: any) => v.visitor_name === 'Zahra Humaira' && v.class_name_snapshot === 'XA'));
  assert.ok(staffVisits.data.items.some((v: any) => v.visitor_name === 'Tamu Rahasia Privat' && v.class_name_snapshot === 'UMUM'));
});

test('Laporan: Pengunjung Putra & Putri, Teraktif beserta pinjaman, Rekap Buku Dibaca, & Keuangan Perpustakaan', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'adminlaporan',
      full_name: 'Admin Laporan',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Buat akun Kepala Sekolah untuk verifikasi RBAC read-only keuangan
  const createKepsek = await ctx.req('/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'kepseklaporan',
      full_name: 'Kepala Sekolah',
      role: 'KEPALA_SEKOLAH',
      password: 'Kepsek1234',
    },
  });
  assert.equal(createKepsek.status, 201);
  const kepsekLogin = await ctx.req('/auth/login', {
    method: 'POST',
    body: { username: 'kepseklaporan', password: 'Kepsek1234' },
  });
  const kepsekToken = kepsekLogin.data.token as string;

  const master = await ctx.req('/master/all', { token: adminToken });
  assert.equal(master.status, 200);
  const siswaType = master.data.member_types.find((m: any) => m.code === 'SISWA');
  const class7A = master.data.classes.find((c: any) => c.name === 'VII-A') || master.data.classes[0];
  const classXA = master.data.classes.find((c: any) => c.name === 'XA') || master.data.classes[0];

  // Anggota Putra (L) & Putri (P)
  const addPutra = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-LAP-01',
      full_name: 'Ahmad Zaki',
      gender: 'L',
      member_type_id: siswaType.id,
      class_id: class7A.id,
      status: 'AKTIF',
    },
  });
  assert.equal(addPutra.status, 201);

  const addPutri = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-LAP-02',
      full_name: 'Siti Aisyah',
      gender: 'P',
      member_type_id: siswaType.id,
      class_id: classXA.id,
      status: 'AKTIF',
    },
  });
  assert.equal(addPutri.status, 201);

  // Katalog buku
  const bookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Matematika Ceria',
      author: 'Dr. Budi',
      copies: [{ accession_number: 'ABT-LAP-001' }, { accession_number: 'ABT-LAP-002' }],
    },
  });
  assert.equal(bookRes.status, 201);

  const book2Res = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Sirah Nabawiyah Anak',
      author: 'Ustadz Hasan',
      copies: [{ accession_number: 'ABT-LAP-003' }],
    },
  });
  assert.equal(book2Res.status, 201);

  // Kunjungan dalam periode 2026-03-01..2026-03-31:
  // Ahmad Zaki (L) berkunjung 3x, Siti Aisyah (P) 1x, Tamu Putra (L) 1x, Rombongan 10 org
  for (const dt of ['2026-03-02', '2026-03-05', '2026-03-10']) {
    const r = await ctx.req('/visits', {
      method: 'POST',
      token: adminToken,
      body: { visit_type: 'INDIVIDU', member_number: 'ANG-LAP-01', visit_date: dt, purpose: 'Membaca' },
    });
    assert.equal(r.status, 201);
  }
  const vPutri = await ctx.req('/visits', {
    method: 'POST',
    token: adminToken,
    body: { visit_type: 'INDIVIDU', member_number: 'ANG-LAP-02', visit_date: '2026-03-06', purpose: 'Membaca' },
  });
  assert.equal(vPutri.status, 201);

  const vGuestPutra = await ctx.req('/opac/visits', {
    method: 'POST',
    body: {
      visit_type: 'INDIVIDU',
      visitor_name: 'Tamu Putra Eksternal',
      gender: 'L',
      class_id: classXA.id,
      visit_date: '2026-03-08',
      purpose: 'Observasi',
    },
  });
  assert.equal(vGuestPutra.status, 201);

  const vRombongan = await ctx.req('/visits', {
    method: 'POST',
    token: adminToken,
    body: {
      visit_type: 'ROMBONGAN',
      class_id: class7A.id,
      group_count: 10,
      visit_date: '2026-03-09',
      purpose: 'Literasi Kelas',
    },
  });
  assert.equal(vRombongan.status, 201);

  // Sirkulasi:
  // 1) Pinjaman periode sebelumnya (kembali 2026-02-20 terlambat 2 hari -> denda 2 * 1000 = 2000 masuk Saldo Awal periode Maret)
  const priorLoan = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-LAP-02',
      accession_number: 'ABT-LAP-003',
      loan_date: '2026-02-10',
      due_date: '2026-02-18',
    },
  });
  assert.equal(priorLoan.status, 201);
  const priorReturn = await ctx.req(`/circulation/return/${priorLoan.data.loan.id}`, {
    method: 'POST',
    token: adminToken,
    body: { return_date: '2026-02-20', condition: 'BAIK', custom_fine_per_day: 1000 },
  });
  assert.equal(priorReturn.status, 200);
  assert.equal(priorReturn.data.loan.fine_amount, 2000);

  // 2) Pinjaman Ahmad Zaki di bulan Maret (2 buku: ABT-LAP-001 tepat waktu + ABT-LAP-002 telat 3 hari * 2000 = 6000)
  const l1 = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-LAP-01',
      accession_number: 'ABT-LAP-001',
      loan_date: '2026-03-03',
      due_date: '2026-03-10',
    },
  });
  assert.equal(l1.status, 201);

  const l2 = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-LAP-01',
      accession_number: 'ABT-LAP-002',
      loan_date: '2026-03-04',
      due_date: '2026-03-11',
    },
  });
  assert.equal(l2.status, 201);

  const retL2 = await ctx.req(`/circulation/return/${l2.data.loan.id}`, {
    method: 'POST',
    token: adminToken,
    body: { return_date: '2026-03-14', condition: 'BAIK', custom_fine_per_day: 2000 },
  });
  assert.equal(retL2.status, 200);
  assert.equal(retL2.data.loan.fine_amount, 6000);

  // 3) Jurnal Membaca F-07 oleh Ahmad Zaki di Maret -> tergabung di rekap buku dibaca pemustaka
  const j1 = await ctx.req('/opac/journals', {
    method: 'POST',
    body: {
      student_name: 'Ahmad Zaki',
      class_name: class7A.name,
      journal_date: '2026-03-15',
      book_title: 'Laskar Pelangi',
      book_author: 'Andrea Hirata',
      summary: 'Kisah perjuangan belajar siswa di Belitung.',
    },
  });
  assert.equal(j1.status, 201);

  // 4) Keuangan: Atur saldo awal dasar 100.000, transaksi sebelum periode (+25.000 - 5.000), & transaksi Maret (+50.000 - 15.000)
  const setOpening = await ctx.req('/reports/finance/opening-balance', {
    method: 'PUT',
    token: adminToken,
    body: { base_opening_balance: 100000 },
  });
  assert.equal(setOpening.status, 200);

  await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: '2026-02-15',
      entry_type: 'PEMASUKAN',
      category: 'Hibah Awal',
      description: 'Dana kas lama',
      amount: 25000,
    },
  });
  await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: '2026-02-22',
      entry_type: 'PENGELUARAN',
      category: 'ATK',
      description: 'Beli pulpen Februari',
      amount: 5000,
    },
  });

  const marIncome = await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: '2026-03-12',
      entry_type: 'PEMASUKAN',
      category: 'Sumbangan Komite',
      description: 'Bantuan operasional Maret',
      amount: 50000,
    },
  });
  assert.equal(marIncome.status, 201);

  const marExpense = await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: '2026-03-16',
      entry_type: 'PENGELUARAN',
      category: 'Sampul & Label',
      description: 'Pembelian plastik sampul',
      amount: 15000,
    },
  });
  assert.equal(marExpense.status, 201);

  const marTempDelete = await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: '2026-03-17',
      entry_type: 'PENGELUARAN',
      category: 'Koreksi',
      description: 'Salah catat sementara',
      amount: 9999,
    },
  });
  assert.equal(marTempDelete.status, 201);
  const delRes = await ctx.req(`/reports/finance/entries/${marTempDelete.data.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delRes.status, 200);

  // RBAC: Kepala Sekolah dapat melihat laporan (200) tetapi ditolak mengubah keuangan (403)
  const kepsekSummary = await ctx.req('/reports/summary?start_date=2026-03-01&end_date=2026-03-31', { token: kepsekToken });
  assert.equal(kepsekSummary.status, 200);
  const kepsekBlockedPut = await ctx.req('/reports/finance/opening-balance', {
    method: 'PUT',
    token: kepsekToken,
    body: { base_opening_balance: 0 },
  });
  assert.equal(kepsekBlockedPut.status, 403);
  const kepsekBlockedPost = await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: kepsekToken,
    body: { entry_date: '2026-03-18', entry_type: 'PEMASUKAN', description: 'Test', amount: 1000 },
  });
  assert.equal(kepsekBlockedPost.status, 403);

  // Verifikasi hasil GET /reports/summary periode 2026-03-01 s.d. 2026-03-31
  const rep = await ctx.req('/reports/summary?start_date=2026-03-01&end_date=2026-03-31', { token: adminToken });
  assert.equal(rep.status, 200);

  // 1) Putra & Putri
  assert.ok(rep.data.visitsByGender.putra_visitors >= 4);
  assert.equal(rep.data.visitsByGender.putri_visitors, 1);
  assert.equal(rep.data.visitsByGender.rombongan_visitors, 10);
  assert.ok(rep.data.visitsGenderByClass.some((c: any) => c.class_name === class7A.name && c.putra >= 3));
  assert.ok(rep.data.visitsGenderByClass.some((c: any) => c.class_name === classXA.name && c.putri === 1 && c.putra === 1));

  // 2) Pengunjung Teraktif beserta jumlah buku yang dipinjam
  assert.ok(rep.data.topVisitorsWithLoans.length >= 2);
  const top1 = rep.data.topVisitorsWithLoans[0];
  assert.equal(top1.visitor_name, 'Ahmad Zaki');
  assert.ok(top1.visit_count >= 3);
  assert.equal(top1.books_borrowed_period, 2);

  // 3) Rekap buku-buku yang telah dibaca oleh setiap pemustaka (Ahmad Zaki: 2 pinjam + 1 jurnal = 2 judul unik)
  const zakiRecap = rep.data.readerBooksRecap.find((r: any) => r.reader_name === 'Ahmad Zaki');
  assert.ok(zakiRecap);
  assert.equal(zakiRecap.borrowed_count, 2);
  assert.equal(zakiRecap.journal_count, 1);
  assert.equal(zakiRecap.unique_titles_count, 2);
  assert.ok(zakiRecap.books.some((b: any) => b.title === 'Matematika Ceria' && b.source === 'PEMINJAMAN'));
  assert.ok(zakiRecap.books.some((b: any) => b.title === 'Laskar Pelangi' && b.source === 'JURNAL_MEMBACA'));

  // 4) Rekap Keuangan:
  // Saldo Awal Maret = 100.000 (dasar) + 2.000 (denda Feb) + 25.000 (masuk Feb) - 5.000 (keluar Feb) = 122.000
  // Pemasukan Maret = 6.000 (denda Maret) + 50.000 (manual Maret) = 56.000
  // Pengeluaran Maret = 15.000 (manual Maret)
  // Saldo Akhir Maret = 122.000 + 56.000 - 15.000 = 163.000
  const fin = rep.data.financeSummary;
  assert.equal(fin.base_opening_balance, 100000);
  assert.equal(fin.prior_fines_income, 2000);
  assert.equal(fin.opening_balance, 122000);
  assert.equal(fin.period_fines_income, 6000);
  assert.equal(fin.period_manual_income, 50000);
  assert.equal(fin.period_manual_expense, 15000);
  assert.equal(fin.ending_balance, 163000);
});

test('3-Way Conflict-Free Two-Way Sync: Simultaneous Sheet & App Edits, New Sirkulasi Row & Public pullSeq', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-merge-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_merge_001',
    title: 'SIPUS Merge Live',
    values: {},
  };

  let pushBlocked = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges: tabs.map((tab) => ({ range: `${tab}!A:ZZ`, values: gasStore.values[tab] || [] })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (pushBlocked) {
      return new Response(JSON.stringify({ ok: false, error: 'Simulated network timeout during push' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminmerge', full_name: 'Admin Merge', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Seed 2 books & 1 member before connecting
  const b1 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Buku Satu Awal', author: 'Pengarang Satu', copies: [{ accession_number: 'MRG-001' }] },
  });
  const b2 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Buku Dua Awal', author: 'Pengarang Dua', copies: [{ accession_number: 'MRG-002' }] },
  });
  assert.equal(b1.status, 201);
  assert.equal(b2.status, 201);

  const masterRes = await ctx.req('/master/all', { token: adminToken });
  const siswaType = masterRes.data.member_types.find((mt: any) => mt.code === 'SISWA');
  assert.ok(siswaType);

  const mem = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'MRG-ANG-01',
      full_name: 'Fatimah Merge',
      gender: 'P',
      member_type_id: siswaType.id,
      status: 'AKTIF',
    },
  });
  assert.equal(mem.status, 201);

  // Connect Apps Script -> initial push saves lastSnapshot & syncs Sheet
  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // Simulate push failure during an App edit on Buku Satu (sets dirty='1' locally)
  pushBlocked = true;
  const updB1 = await ctx.req(`/catalog/titles/${b1.data.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { title: 'Buku Satu (Edit Dari Aplikasi)' },
  });
  assert.equal(updB1.status, 200);
  await new Promise((r) => setTimeout(r, 80));

  // Meanwhile in Google Spreadsheet:
  // 1) Edit Pengarang Buku Dua
  // 2) Tambah Anggota baru pakai nama tipe human-friendly 'Siswa SMA'
  // 3) Tambah Transaksi Peminjaman baru di Sirkulasi tanpa ID
  // 4) Tambah Kunjungan pakai format 'Putri', tanggal '2026/9/5', jam '9.05'
  // 5) Set finance_opening_balance di Pengaturan_Profil
  const rowB2 = (gasStore.values.Judul_Koleksi || []).find((r) => Number(r[0]) === b2.data.id);
  assert.ok(rowB2);
  rowB2[3] = 'Pengarang Dua (Edit Dari Sheet)';

  gasStore.values.Anggota = [
    ...(gasStore.values.Anggota || []),
    ['', 'MRG-ANG-02', 'Salma Dari Sheet', '', 'Siswa SMA', 'X-A', '2026', 'AKTIF', '2026-09-01', '', 'Putri'],
  ];
  gasStore.values.Sirkulasi = [
    ...(gasStore.values.Sirkulasi || []),
    ['', '', 'MRG-002', 'MRG-ANG-01', 'Fatimah Merge', 'Buku Dua Awal', '2026-09-05', '2026-09-12', '', '0', 'DIPINJAM', '0', '0', '', '', 'Pinjam langsung dari Sheet'],
  ];
  gasStore.values.Kunjungan = [
    ...(gasStore.values.Kunjungan || []),
    ['', '2026/9/5', '9.05', 'INDIVIDU', 'MRG-ANG-01', 'Fatimah Merge', 'VII-A', '1', 'Membaca', 'Sheet', 'Putri'],
  ];
  gasStore.values.Pengaturan_Profil = [
    ...(gasStore.values.Pengaturan_Profil || []).filter((r) => r[0] !== 'finance_opening_balance'),
    ['finance_opening_balance', '250000'],
  ];

  // Network recovers -> sync-auto MUST MERGE BOTH without overwriting either side!
  pushBlocked = false;
  const mergeSync = await ctx.req('/sheets/sync-auto', {
    method: 'POST',
    token: adminToken,
  });
  assert.equal(mergeSync.status, 200);
  assert.equal(mergeSync.data.pushed, true);
  assert.equal(mergeSync.data.changed, true);

  // Verify Book 1 kept App's title AND Book 2 got Sheet's author
  const catRes = await ctx.req('/catalog/titles', { token: adminToken });
  const dbB1 = catRes.data.items.find((x: any) => x.id === b1.data.id);
  const dbB2 = catRes.data.items.find((x: any) => x.id === b2.data.id);
  assert.equal(dbB1.title, 'Buku Satu (Edit Dari Aplikasi)');
  assert.equal(dbB2.author, 'Pengarang Dua (Edit Dari Sheet)');

  // Verify Sheet ALSO now contains App's edited Buku Satu title and assigned IDs for inserted rows!
  const sheetB1 = (gasStore.values.Judul_Koleksi || []).find((r) => Number(r[0]) === b1.data.id);
  assert.ok(sheetB1);
  assert.equal(sheetB1[2], 'Buku Satu (Edit Dari Aplikasi)');

  // Verify new Member from Sheet with human type name 'Siswa SMA' and normalized gender 'P'
  const memRes = await ctx.req('/members?q=MRG-ANG-02', { token: adminToken });
  assert.equal(memRes.data.items.length, 1);
  assert.equal(memRes.data.items[0].gender, 'P');
  assert.equal(memRes.data.items[0].member_type_code, 'SISWA_SMA');

  // Verify new Sirkulasi loan from Sheet marked MRG-002 DIPINJAM & created loan record
  const circRes = await ctx.req('/circulation/loans', { token: adminToken });
  assert.ok(circRes.data.items.some((l: any) => l.accession_number_snapshot === 'MRG-002' && l.status === 'DIPINJAM'));

  // Verify Kunjungan date/time/gender normalization + auto visit from loan
  const visitRes = await ctx.req('/visits', { token: adminToken });
  assert.ok(
    visitRes.data.items.some(
      (v: any) => v.visitor_name === 'Fatimah Merge' && v.visit_date === '2026-09-05' && v.visit_time === '09:05' && v.gender === 'P'
    )
  );

  // Verify Pengaturan_Profil finance_opening_balance synced into reports AND public OPAC exposes pullSeq >= 1
  const repRes = await ctx.req('/reports/summary?start_date=2026-09-01&end_date=2026-09-30', { token: adminToken });
  assert.equal(repRes.data.financeSummary.base_opening_balance, 250000);

  const opacProf = await ctx.req('/opac/profile');
  assert.equal(opacProf.status, 200);
  assert.ok(Number(opacProf.data.pullSeq) >= 1);
});

test('Real-Time Row Deletion Sync, Case-Insensitive Tabs (ANGGOTA/EKSEMPLAR) & Empty-Tab Guard', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-delete-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
    uppercaseLookupTabs: boolean;
  } = {
    spreadsheetId: 'sheet_delete_001',
    title: 'SIPUS Delete Test',
    values: {},
    uppercaseLookupTabs: false,
  };

  let pushBlocked = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges: tabs.map((tab) => {
            const returnedName =
              gasStore.uppercaseLookupTabs && (tab === 'Eksemplar' || tab === 'Anggota') ? tab.toUpperCase() : tab;
            return { range: `${returnedName}!A:ZZ`, values: gasStore.values[tab] || [] };
          }),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (pushBlocked) {
      return new Response(JSON.stringify({ ok: false, error: 'Push blocked for simultaneous merge test' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admindelete', full_name: 'Admin Delete', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Seed 2 books, 2 members, 1 loan, 1 visit, 1 reading journal, 1 asset
  const b1 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Buku Hapus Satu', author: 'Pengarang A', copies: [{ accession_number: 'DEL-001' }] },
  });
  const b2 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Buku Tetap Ada', author: 'Pengarang B', copies: [{ accession_number: 'DEL-002' }] },
  });
  assert.equal(b1.status, 201);
  assert.equal(b2.status, 201);

  const masterRes = await ctx.req('/master/all', { token: adminToken });
  const siswaType = masterRes.data.member_types.find((mt: any) => mt.code === 'SISWA');

  const m1 = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: { member_number: 'DEL-ANG-01', full_name: 'Anggota Akan Dihapus', gender: 'L', member_type_id: siswaType.id, status: 'AKTIF' },
  });
  const m2 = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: { member_number: 'DEL-ANG-02', full_name: 'Anggota Tetap', gender: 'P', member_type_id: siswaType.id, status: 'AKTIF' },
  });
  assert.equal(m1.status, 201);
  assert.equal(m2.status, 201);

  const loanRes = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_number: 'DEL-ANG-02', accession_number: 'DEL-002' },
  });
  assert.equal(loanRes.status, 201);

  const j1 = await ctx.req('/opac/journals', {
    method: 'POST',
    body: { student_name: 'Siswa Jurnal', class_name: 'VII-A', book_title: 'Buku Hapus Satu', summary: 'Ringkasan' },
  });
  assert.equal(j1.status, 201);

  const v1 = await ctx.req('/opac/visits', {
    method: 'POST',
    body: { visit_type: 'INDIVIDU', visitor_name: 'Pengunjung Tamu Hapus', gender: 'L', purpose: 'Membaca' },
  });
  assert.equal(v1.status, 201);

  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // 1) Delete loan in Sirkulasi, journal in Jurnal_Membaca, visit in Kunjungan, book b1 + copy DEL-001 in Sheet, and member m1 in Sheet
  // Also simulate uppercase tab names returned by GAS (EKSEMPLAR / ANGGOTA)
  gasStore.uppercaseLookupTabs = true;
  const deletedB1Row = (gasStore.values.Judul_Koleksi || []).find((r) => Number(r[0]) === b1.data.id)!;
  assert.ok(deletedB1Row);

  gasStore.values.Sirkulasi = [gasStore.values.Sirkulasi[0]];
  gasStore.values.Jurnal_Membaca = [gasStore.values.Jurnal_Membaca[0]];
  gasStore.values.Kunjungan = [gasStore.values.Kunjungan[0]];
  gasStore.values.Eksemplar = (gasStore.values.Eksemplar || []).filter((r, idx) => idx === 0 || String(r[2]) !== 'DEL-001');
  gasStore.values.Judul_Koleksi = (gasStore.values.Judul_Koleksi || []).filter((r, idx) => idx === 0 || Number(r[0]) !== b1.data.id);
  gasStore.values.Anggota = (gasStore.values.Anggota || []).filter((r, idx) => idx === 0 || Number(r[0]) !== m1.data.id);

  // Edit m2 full_name inside uppercase ANGGOTA tab at the same time
  const m2Row = (gasStore.values.Anggota || []).find((r) => Number(r[0]) === m2.data.id)!;
  m2Row[2] = 'Anggota Tetap (Diubah Dari ANGGOTA)';

  const syncAfterDelete = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(syncAfterDelete.status, 200);
  assert.equal(syncAfterDelete.data.changed, true);
  assert.ok(syncAfterDelete.data.deletedCount >= 5);
  assert.equal(syncAfterDelete.data.updatedCount, 1);

  // Verify deleted rows disappeared from SQLite/API and loan deletion restored DEL-002 to TERSEDIA
  const catAfter = await ctx.req('/catalog/titles', { token: adminToken });
  assert.equal(catAfter.data.items.some((t: any) => t.id === b1.data.id), false);
  assert.equal(catAfter.data.items.some((t: any) => t.id === b2.data.id), true);

  const copiesAfter = await ctx.req('/catalog/copies?q=DEL-002', { token: adminToken });
  assert.equal(copiesAfter.data.items[0].status, 'TERSEDIA');

  const loansAfter = await ctx.req('/circulation/loans', { token: adminToken });
  assert.equal(loansAfter.data.items.length, 0);

  const journalsAfter = await ctx.req('/opac/journals');
  assert.equal(journalsAfter.data.items.length, 0);

  const visitsAfter = await ctx.req('/visits', { token: adminToken });
  assert.equal(visitsAfter.data.items.length, 0);

  const membersAfter = await ctx.req('/members', { token: adminToken });
  assert.equal(membersAfter.data.items.some((m: any) => m.id === m1.data.id), false);
  assert.equal(membersAfter.data.items.find((m: any) => m.id === m2.data.id)?.full_name, 'Anggota Tetap (Diubah Dari ANGGOTA)');

  // 2) Verify Ctrl+Z / undo deletion in Sheet (re-inserting row with same ID restores archived title)
  gasStore.values.Judul_Koleksi.push(deletedB1Row);
  const undoSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(undoSync.status, 200);
  assert.equal(undoSync.data.changed, true);
  const catRestored = await ctx.req('/catalog/titles', { token: adminToken });
  assert.equal(catRestored.data.items.some((t: any) => t.id === b1.data.id), true);

  // 3) Simultaneous App Addition + Sheet Deletion (3-way merge)
  pushBlocked = true;
  const b3Local = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Buku Baru Dari Aplikasi', author: 'Lokal', copies: [{ accession_number: 'DEL-003' }] },
  });
  assert.equal(b3Local.status, 201);
  await new Promise((r) => setTimeout(r, 80));

  // Delete b1 again from Sheet while b3Local is pending locally
  gasStore.values.Judul_Koleksi = (gasStore.values.Judul_Koleksi || []).filter((r, idx) => idx === 0 || Number(r[0]) !== b1.data.id);
  pushBlocked = false;

  const mergeDelSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(mergeDelSync.status, 200);
  assert.equal(mergeDelSync.data.pushed, true);
  assert.ok(mergeDelSync.data.deletedCount >= 1);

  const catFinal = await ctx.req('/catalog/titles', { token: adminToken });
  assert.equal(catFinal.data.items.some((t: any) => t.id === b1.data.id), false);
  assert.equal(catFinal.data.items.some((t: any) => t.id === b3Local.data.id), true);
  assert.ok((gasStore.values.Judul_Koleksi || []).some((r) => Number(r[0]) === b3Local.data.id));

  // 4) Empty-tab safety guard: if Sheet returns [] (no header row), existing SQLite data must NOT be wiped
  gasStore.values.Judul_Koleksi = [];
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  const catProtected = await ctx.req('/catalog/titles', { token: adminToken });
  assert.equal(catProtected.data.items.some((t: any) => t.id === b2.data.id), true);
  assert.equal(catProtected.data.items.some((t: any) => t.id === b3Local.data.id), true);
});

test('Real-Time 2-Way Library Finance Sync (Keuangan_Perpustakaan, Rekap_Keuangan & Saldo Awal)', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-finance-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_finance_001',
    title: 'SIPUS Finance Test',
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminfin', full_name: 'Admin Keuangan', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify Code.gs template includes Keuangan_Perpustakaan & Rekap_Keuangan
  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  assert.equal(tplRes.status, 200);
  assert.ok(String(tplRes.data.scriptCode).includes("'Keuangan_Perpustakaan'"));
  assert.ok(String(tplRes.data.scriptCode).includes("'Rekap_Keuangan'"));

  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // 1) App -> Sheet: update opening balance, add income & expense entries
  const today = new Date().toISOString().slice(0, 10);
  const balRes = await ctx.req('/reports/finance/opening-balance', {
    method: 'PUT',
    token: adminToken,
    body: { base_opening_balance: 200000 },
  });
  assert.equal(balRes.status, 200);

  const incRes = await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: today,
      entry_type: 'PEMASUKAN',
      category: 'Sumbangan / Hibah',
      description: 'Infaq Literasi Wali Murid',
      amount: 100000,
      reference_note: 'KW-001',
    },
  });
  assert.equal(incRes.status, 201);

  const expRes = await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: today,
      entry_type: 'PENGELUARAN',
      category: 'Pembelian ATK & Sampul',
      description: 'Beli Sampul Buku & Lakban',
      amount: 35000,
      reference_note: 'NT-002',
    },
  });
  assert.equal(expRes.status, 201);

  // Wait briefly for server auto-mutation push, then assert sync-auto keeps Sheet & App aligned
  await new Promise((r) => setTimeout(r, 80));
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });

  const finSheetRows = gasStore.values.Keuangan_Perpustakaan || [];
  assert.equal(finSheetRows.length, 3); // header + 2 entries
  assert.equal(finSheetRows[1][4], 'Infaq Literasi Wali Murid');
  assert.equal(Number(finSheetRows[1][5]), 100000);
  assert.equal(finSheetRows[2][2], 'PENGELUARAN');
  assert.equal(Number(finSheetRows[2][5]), 35000);

  const rekapRows = gasStore.values.Rekap_Keuangan || [];
  assert.ok(rekapRows.length >= 4);
  const totalKasRow = rekapRows[rekapRows.length - 1];
  assert.equal(totalKasRow[0], 'TOTAL_KAS');
  assert.equal(Number(totalKasRow[8]), 265000); // 200000 + 100000 - 35000

  // 2) Sheet -> App: edit opening balance with Rp format, edit row 1, delete row 2, add blank-ID row 3
  const profRows = gasStore.values.Pengaturan_Profil || [];
  const balRow = profRows.find((r) => r[0] === 'finance_opening_balance')!;
  balRow[1] = 'Rp 300.000';

  const deletedExpRow = [...finSheetRows[2]];
  finSheetRows[1][5] = 'Rp 120.000'; // edit income amount from 100k to 120k
  gasStore.values.Keuangan_Perpustakaan = [
    finSheetRows[0],
    finSheetRows[1],
    ['', today, 'PEMASUKAN', 'Anggaran Sekolah', 'Dana Tambahan Rak', 'Rp 80.000', 'KW-SHEET', 'Bendahara'],
  ];

  const pullSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(pullSync.status, 200);
  assert.equal(pullSync.data.changed, true);
  assert.equal(pullSync.data.deletedCount, 1);

  const startOfMonth = `${today.slice(0, 7)}-01`;
  const repRes = await ctx.req(`/reports/summary?start_date=${startOfMonth}&end_date=${today}`, {
    token: adminToken,
  });
  assert.equal(repRes.status, 200);
  assert.equal(repRes.data.financeSummary.base_opening_balance, 300000);
  assert.equal(repRes.data.financeSummary.period_manual_income, 200000); // 120k + 80k
  assert.equal(repRes.data.financeSummary.period_manual_expense, 0);
  assert.equal(repRes.data.financeSummary.ending_balance, 500000);

  // Verify Sheet got assigned ID for the new blank-ID row and Rekap_Keuangan updated automatically
  const updatedFinSheet = gasStore.values.Keuangan_Perpustakaan || [];
  assert.equal(updatedFinSheet.length, 3);
  assert.ok(Number(updatedFinSheet[2][0]) > 0);
  const updatedRekap = gasStore.values.Rekap_Keuangan || [];
  assert.equal(Number(updatedRekap[updatedRekap.length - 1][8]), 500000);

  // 3) Ctrl+Z undo deleted expense row in Sheet restores it in App & Rekap_Keuangan
  gasStore.values.Keuangan_Perpustakaan.push(deletedExpRow);
  const restoreSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(restoreSync.status, 200);
  assert.equal(restoreSync.data.changed, true);

  const repAfterRestore = await ctx.req(`/reports/summary?start_date=${startOfMonth}&end_date=${today}`, {
    token: adminToken,
  });
  assert.equal(repAfterRestore.data.financeSummary.period_manual_expense, 35000);
  assert.equal(repAfterRestore.data.financeSummary.ending_balance, 465000);

  // 4) Emptying Rekap_Keuangan (header-only) in Sheet clears opening balance & finance entries in App and keeps Rekap_Keuangan empty
  gasStore.values.Rekap_Keuangan = [gasStore.values.Rekap_Keuangan[0]];
  const emptyRekapSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(emptyRekapSync.status, 200);
  assert.equal(emptyRekapSync.data.changed, true);

  const repAfterEmptyRekap = await ctx.req(`/reports/summary?start_date=${startOfMonth}&end_date=${today}`, {
    token: adminToken,
  });
  assert.equal(repAfterEmptyRekap.data.financeSummary.base_opening_balance, 0);
  assert.equal(repAfterEmptyRekap.data.financeSummary.ending_balance, 0);
  assert.equal((gasStore.values.Rekap_Keuangan || []).length, 1); // header only, not re-populated!
  assert.equal((gasStore.values.Keuangan_Perpustakaan || []).length, 1); // header only
});

test('App-Side Loan & Finance Deletion Syncs to Sheets and Does Not Resurrect on Conflict', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-delete-sync-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_del_sync_001',
    title: 'SIPUS Delete Sync Test',
    values: {},
  };

  let blockPush = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (blockPush) {
      return new Response(JSON.stringify({ ok: false, error: 'Simulated temporary push failure' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admindelapp', full_name: 'Admin Delete App', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  const masterRes = await ctx.req('/master/all', { token: adminToken });
  const siswaType = masterRes.data.member_types.find((mt: any) => mt.code === 'SISWA');

  const today = new Date().toISOString().slice(0, 10);
  const m1 = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'HAPUS-ANG-01',
      full_name: 'Siswa Hapus App',
      gender: 'L',
      member_type_id: siswaType.id,
      status: 'AKTIF',
    },
  });
  assert.equal(m1.status, 201);

  const b1 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Buku Uji Hapus', author: 'Pengarang', copies: [{ accession_number: 'HAPUS-APP-001' }] },
  });
  assert.equal(b1.status, 201);

  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // Borrow a book and add a manual finance entry
  const loanRes = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_id: m1.data.id, accession_number: 'HAPUS-APP-001' },
  });
  assert.equal(loanRes.status, 201);
  const loanId = loanRes.data.loan.id as number;

  const finRes = await ctx.req('/reports/finance/entries', {
    method: 'POST',
    token: adminToken,
    body: {
      entry_date: today,
      entry_type: 'PEMASUKAN',
      category: 'Denda / Kas',
      description: 'Kas Akan Dihapus Dari App',
      amount: 50000,
    },
  });
  assert.equal(finRes.status, 201);
  const finId = finRes.data.id as number;

  await new Promise((r) => setTimeout(r, 80));
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal((gasStore.values.Sirkulasi || []).length, 2);
  assert.equal((gasStore.values.Keuangan_Perpustakaan || []).length, 2);
  assert.ok((gasStore.values.Rekap_Keuangan || []).length >= 3);

  // Simulate concurrent Sheet edit on Kunjungan while user clicks Delete in App (block initial background push)
  blockPush = true;
  const delLoanRes = await ctx.req(`/circulation/loans/${loanId}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delLoanRes.status, 200);

  const delFinRes = await ctx.req(`/reports/finance/entries/${finId}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delFinRes.status, 200);
  await new Promise((r) => setTimeout(r, 80));

  gasStore.values.Kunjungan = [
    ...(gasStore.values.Kunjungan || []),
    ['', today, '11:00', 'INDIVIDU', '', 'Tamu Bersamaan Hapus', 'VII-A', '1', 'Membaca', 'Spreadsheet', 'P'],
  ];
  blockPush = false;

  const mergeSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(mergeSync.status, 200);
  assert.equal(mergeSync.data.pushed, true);

  // Loan and finance entry MUST remain deleted in both App & Sheet, and copy restored to TERSEDIA
  const loansCheck = await ctx.req('/circulation/loans', { token: adminToken });
  assert.equal(loansCheck.data.items.length, 0);

  const copiesCheck = await ctx.req('/catalog/copies?q=HAPUS-APP-001', { token: adminToken });
  assert.equal(copiesCheck.data.items[0].status, 'TERSEDIA');

  const repCheck = await ctx.req(`/reports/summary?start_date=${today}&end_date=${today}`, { token: adminToken });
  assert.equal(repCheck.data.financeSummary.ledger.length, 0);
  assert.equal(repCheck.data.financeSummary.ending_balance, 0);

  assert.equal((gasStore.values.Sirkulasi || []).length, 1); // header only
  assert.equal((gasStore.values.Keuangan_Perpustakaan || []).length, 1); // header only
  assert.equal((gasStore.values.Rekap_Keuangan || []).length, 1); // header only
});

test('Dashboard Sedang Dipinjam Always Matches Sirkulasi and Reconciles Orphaned Eksemplar DIPINJAM', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-orphan-copy-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_orphan_copy_001',
    title: 'SIPUS Orphan Copy Test',
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminorphan', full_name: 'Admin Dashboard', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  const masterRes = await ctx.req('/master/all', { token: adminToken });
  const siswaType = masterRes.data.member_types.find((mt: any) => mt.code === 'SISWA');

  const m1 = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ORPHAN-ANG-01',
      full_name: 'Siswa Uji Dashboard',
      gender: 'P',
      member_type_id: siswaType.id,
      status: 'AKTIF',
    },
  });
  assert.equal(m1.status, 201);

  const b1 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Buku Uji Dashboard', author: 'Pengarang', copies: [{ accession_number: 'ABT-ORPHAN-01' }] },
  });
  assert.equal(b1.status, 201);

  await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });

  // 1) Borrow book -> Dashboard shows borrowed_copies = 1
  const borrowRes = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_id: m1.data.id, accession_number: 'ABT-ORPHAN-01' },
  });
  assert.equal(borrowRes.status, 201);
  await new Promise((r) => setTimeout(r, 80));
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });

  const dashDuringLoan = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dashDuringLoan.data.kpis.borrowed_copies, 1);
  assert.equal(dashDuringLoan.data.kpis.available_copies, 0);
  assert.equal(dashDuringLoan.data.collectionByCategory[0].available_count, 0);
  assert.equal(dashDuringLoan.data.collectionByCategory[0].borrowed_count, 1);
  assert.equal(gasStore.values.Eksemplar[1][9], 'DIPINJAM');

  // 2) User clears Sirkulasi directly in Sheet while forgetting Eksemplar still set to 'DIPINJAM'
  gasStore.values.Sirkulasi = [gasStore.values.Sirkulasi[0]];
  const syncAfterSheetDelete = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(syncAfterSheetDelete.status, 200);
  assert.equal(syncAfterSheetDelete.data.deletedCount, 1);

  const dashAfterSheetDelete = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dashAfterSheetDelete.data.kpis.borrowed_copies, 0);
  assert.equal(dashAfterSheetDelete.data.kpis.available_copies, 1);
  assert.equal(dashAfterSheetDelete.data.collectionByCategory[0].available_count, 1);
  assert.equal(dashAfterSheetDelete.data.collectionByCategory[0].borrowed_count, 0);
  assert.equal(gasStore.values.Eksemplar[1][9], 'TERSEDIA');

  // 3) User manually changes Eksemplar status in Sheet to 'DIPINJAM' while Sirkulasi is empty
  gasStore.values.Eksemplar[1][9] = 'DIPINJAM';
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });

  const dashAfterManualEksemplar = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dashAfterManualEksemplar.data.kpis.borrowed_copies, 0);
  assert.equal(dashAfterManualEksemplar.data.kpis.available_copies, 1);
  assert.equal(dashAfterManualEksemplar.data.collectionByCategory[0].available_count, 1);
  assert.equal(dashAfterManualEksemplar.data.collectionByCategory[0].borrowed_count, 0);
  assert.equal(gasStore.values.Eksemplar[1][9], 'TERSEDIA');

  // 4) Catalog manual patch cannot force DIPINJAM when no active loan exists
  const copyRow = ctx.db.prepare("SELECT id FROM book_copies WHERE accession_number = 'ABT-ORPHAN-01'").get() as { id: number };
  const badPatch = await ctx.req(`/catalog/copies/${copyRow.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { status: 'DIPINJAM' },
  });
  assert.equal(badPatch.status, 400);

  // 5) Catalog import automatically skips untouched template sample row
  const impRes = await ctx.req('/catalog/import', {
    method: 'POST',
    token: adminToken,
    body: {
      rows: [
        {
          nomor_induk: 'ABT-2026-0101',
          judul: 'Bahasa Indonesia SMP Kelas VII',
          kategori: '400',
          catatan: 'Contoh format pengisian — hapus atau ganti sebelum impor',
        },
        {
          nomor_induk: 'ABT-REAL-001',
          judul: 'Buku Nyata Tanpa Kategori',
          pengarang: 'Penulis',
        },
      ],
    },
  });
  assert.equal(impRes.status, 200);
  assert.equal(impRes.data.importedTitles, 1);
  assert.equal(impRes.data.importedCopies, 1);

  const dashAfterImport = await ctx.req('/dashboard', { token: adminToken });
  assert.ok(
    dashAfterImport.data.collectionByCategory.every((c: any) => c.category === 'Tanpa Kategori'),
    'Only Tanpa Kategori should appear when sample template row is skipped'
  );
});

test('Stock Opname by Rak, DDC, All Collections + Rekap + Rusak/Hilang Sheets 2-Way Sync & Code.gs', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-stock-opname-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_stock_opname_001',
    title: 'SIPUS Stock Opname Test',
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminso', full_name: 'Ainul Yaqin, S.S.', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify Code.gs contains all 4 Stock Opname sheet names and color styling
  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  assert.equal(tplRes.status, 200);
  const scriptCode = String(tplRes.data.scriptCode);
  assert.ok(scriptCode.includes("'Stock_Opname'"));
  assert.ok(scriptCode.includes("'Rekap_Stock_Opname'"));
  assert.ok(scriptCode.includes("'Daftar_Buku_Rusak'"));
  assert.ok(scriptCode.includes("'Daftar_Buku_Hilang'"));
  assert.ok(scriptCode.includes('#1E3A8A'));
  assert.ok(scriptCode.includes('#991B1B'));

  const master = await ctx.req('/master/all', { token: adminToken });
  const rack1 = master.data.racks[0];
  const rack2 = master.data.racks[1];
  const siswaType = master.data.member_types.find((mt: any) => mt.code === 'SISWA');

  const memberRes = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-SO-01',
      full_name: 'Budi Santoso',
      gender: 'L',
      member_type_id: siswaType.id,
      status: 'AKTIF',
    },
  });
  assert.equal(memberRes.status, 201);

  // Create titles on distinct racks & DDC classes
  const b1 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Tafsir Al-Misbah',
      author: 'Quraish Shihab',
      ddc_class: '297.1',
      publisher: 'Lentera Hati',
      publish_year: '2020',
      copies: [
        { accession_number: 'SO-R1-01', rack_id: rack1.id },
        { accession_number: 'SO-R1-02', rack_id: rack1.id },
        { accession_number: 'SO-R1-03', rack_id: rack1.id },
      ],
    },
  });
  assert.equal(b1.status, 201);

  const b2 = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Matematika Diskrit SMP',
      author: 'Dr. Rinaldi',
      ddc_class: '511',
      publisher: 'Erlangga',
      publish_year: '2024',
      copies: [{ accession_number: 'SO-R2-01', rack_id: rack2.id }],
    },
  });
  assert.equal(b2.status, 201);

  // Borrow SO-R1-03 so it automatically detects SEDANG_DIPINJAM
  const loanRes = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_id: memberRes.data.id, accession_number: 'SO-R1-03' },
  });
  assert.equal(loanRes.status, 201);

  // Connect Sheets Apps Script
  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // 1) Check scope-options
  const optRes = await ctx.req('/stock-opnames/scope-options', { token: adminToken });
  assert.equal(optRes.status, 200);
  assert.equal(optRes.data.totalCopies, 4);
  assert.ok(optRes.data.racks.some((r: any) => r.code === rack1.code && r.copy_count === 3));
  assert.ok(optRes.data.ddcOptions.some((d: any) => d.value === '200' && d.copy_count === 3));
  assert.ok(optRes.data.ddcOptions.some((d: any) => d.value === '500' && d.copy_count === 1));

  // 2) Scoped by DDC 500 -> only 1 copy
  const soDdcRes = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: { scope_type: 'DDC', scope_value: '500', team_members: 'Tim Opname DDC' },
  });
  assert.equal(soDdcRes.status, 201);
  assert.equal(soDdcRes.data.totals.total_expected, 1);

  // 3) Scoped by RAK rack1 -> 3 copies (1 automatically SEDANG_DIPINJAM)
  const soRackRes = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: {
      scope_type: 'RAK',
      scope_value: rack1.code,
      ba_number: '015/PERPUS-BA/2026',
      academic_year: '2026/2027',
      team_members: 'Tim Opname Rak',
    },
  });
  assert.equal(soRackRes.status, 201);
  assert.equal(soRackRes.data.totals.total_expected, 3);
  assert.equal(soRackRes.data.totals.total_borrowed, 1);
  assert.equal(soRackRes.data.totals.total_found, 2);

  // 4) Scoped by ALL -> 4 copies
  const soAllRes = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: {
      scope_type: 'ALL',
      ba_number: '016/PERPUS-BA/2026',
      academic_year: '2026/2027',
      team_members: 'Ainul Yaqin, S.S.',
    },
  });
  assert.equal(soAllRes.status, 201);
  const allId = soAllRes.data.id as number;
  assert.equal(soAllRes.data.totals.total_expected, 4);
  assert.equal(soAllRes.data.totals.total_borrowed, 1);

  // Mark SO-R1-01 as RUSAK_RINGAN via scan & mark SO-R1-02 as TIDAK_DITEMUKAN + SO-R2-01 as RUSAK_BERAT
  const scanRes = await ctx.req(`/stock-opnames/${allId}/scan`, {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'SO-R1-01',
      finding: 'RUSAK_RINGAN',
      physical_damage_detail: 'Sampul depan sobek ringan',
      follow_up_plan: 'Lakban bening & label ulang',
    },
  });
  assert.equal(scanRes.status, 200);

  const detailBeforeEdit = await ctx.req(`/stock-opnames/${allId}`, { token: adminToken });
  const itemR102 = detailBeforeEdit.data.items.find((i: any) => i.accession_number_snapshot === 'SO-R1-02');
  const itemR201 = detailBeforeEdit.data.items.find((i: any) => i.accession_number_snapshot === 'SO-R2-01');

  await ctx.req(`/stock-opnames/${allId}/items/${itemR102.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: {
      finding: 'TIDAK_DITEMUKAN',
      last_borrower_snapshot: 'Budi Santoso (ANG-SO-01)',
      follow_up_plan: 'Penagihan peminjam terakhir',
    },
  });
  await ctx.req(`/stock-opnames/${allId}/items/${itemR201.id}`, {
    method: 'PATCH',
    token: adminToken,
    body: {
      finding: 'RUSAK_BERAT',
      physical_damage_detail: 'Halaman lepas & terkena air',
      follow_up_plan: 'Usul penyiangan',
    },
  });

  const detailRes = await ctx.req(`/stock-opnames/${allId}`, { token: adminToken });
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.data.recap.rows.length, 6);
  assert.equal(detailRes.data.recap.rows[0].count, 4); // Total Koleksi Awal
  assert.equal(detailRes.data.recap.rows[1].count, 0); // Kondisi Baik
  assert.equal(detailRes.data.recap.rows[2].count, 1); // Rusak Ringan
  assert.equal(detailRes.data.recap.rows[3].count, 1); // Sedang Dipinjam
  assert.equal(detailRes.data.recap.rows[4].count, 1); // Rusak Berat
  assert.equal(detailRes.data.recap.rows[5].count, 1); // Hilang
  assert.equal(detailRes.data.recap.total_verified, 4);
  assert.equal(detailRes.data.damaged_items.length, 2);
  assert.equal(detailRes.data.missing_items.length, 1);

  // Sync to Sheets -> check Stock_Opname, Rekap_Stock_Opname, Daftar_Buku_Rusak, Daftar_Buku_Hilang
  await ctx.req('/sheets/push', { method: 'POST', token: adminToken });
  assert.equal((gasStore.values.Stock_Opname || []).length, 4); // header + 3 sessions
  assert.equal((gasStore.values.Rekap_Stock_Opname || []).length, 8); // header + 6 rows + total
  assert.equal((gasStore.values.Daftar_Buku_Rusak || []).length, 3); // header + 2 damaged
  assert.equal((gasStore.values.Daftar_Buku_Hilang || []).length, 2); // header + 1 missing

  // Edit Daftar_Buku_Rusak directly in Sheet (change detail_kerusakan_fisik) and sync back
  gasStore.values.Daftar_Buku_Rusak[1][9] = 'Jilid punggung terlepas (Edit Sheet)';
  const pullFromSheet = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(pullFromSheet.status, 200);
  assert.equal(pullFromSheet.data.changed, true);

  const detailAfterPull = await ctx.req(`/stock-opnames/${allId}`, { token: adminToken });
  assert.ok(
    detailAfterPull.data.damaged_items.some(
      (it: any) => it.physical_damage_detail === 'Jilid punggung terlepas (Edit Sheet)'
    )
  );

  // Finalize with sync_to_catalog -> updates copy statuses
  const finRes = await ctx.req(`/stock-opnames/${allId}/finalize`, {
    method: 'POST',
    token: adminToken,
    body: {
      discrepancy_notes: 'Ditemukan 2 buku rusak dan 1 buku hilang.',
      recommendations: 'Perbaikan fisik dan penagihan peminjam terakhir.',
      sync_to_catalog: true,
    },
  });
  assert.equal(finRes.status, 200);

  const copiesCheck = await ctx.req('/catalog/copies', { token: adminToken });
  const c1 = copiesCheck.data.items.find((c: any) => c.accession_number === 'SO-R1-01');
  const c2 = copiesCheck.data.items.find((c: any) => c.accession_number === 'SO-R1-02');
  const c3 = copiesCheck.data.items.find((c: any) => c.accession_number === 'SO-R1-03');
  const c4 = copiesCheck.data.items.find((c: any) => c.accession_number === 'SO-R2-01');
  assert.equal(c1.status, 'PERBAIKAN');
  assert.equal(c2.status, 'HILANG');
  assert.equal(c3.status, 'DIPINJAM');
  assert.equal(c4.status, 'RUSAK');
});

test('Stock Opname PDF Generator: Produces Valid A4 Portrait & Landscape PDFs for All 5 Print Modes', () => {
  const basePayload: PdfStockOpnamePayload = {
    opnameCode: 'SO-2026-TEST01',
    opnameDate: '2026-12-03',
    academicYear: '2026/2027',
    baNumber: '016/PERPUS-BA/2026',
    scopeType: 'ALL',
    scopeLabel: 'Seluruh Koleksi (643 eksemplar)',
    schoolAddress: 'Jl. Tendean Ds. Tanggung Kec. Turen Kab. Malang',
    headmasterName: 'Lismaini, S.Pd., M.Pd.',
    headmasterNiy: '123456',
    headLibraryName: 'Ainul Yaqin, S.S.',
    headLibraryNiy: '654321',
    executorName: 'Tim Perpustakaan',
    executorNiy: '112233',
    discrepancyNotes: 'Terdapat 1 buku rusak ringan dan 1 buku hilang.',
    recommendations: 'Perbaikan jilid serta penelusuran ke peminjam terakhir.',
    recap: {
      rows: [
        { no: 1, label: 'Total Koleksi Awal (Tercatat di Aplikasi)', count: 643, percentage: '100.0%' },
        { no: 2, label: 'Koleksi Tersedia di Rak (Kondisi Baik)', count: 640, percentage: '99.5%' },
        { no: 3, label: 'Koleksi Tersedia di Rak (Rusak Ringan / Perlu Perbaikan)', count: 1, percentage: '0.2%' },
        { no: 4, label: 'Koleksi Sedang Dipinjam (Belum Kembali)', count: 1, percentage: '0.2%' },
        { no: 5, label: 'Koleksi Rusak Berat / Usang (Usul Penyiangan)', count: 0, percentage: '0.0%' },
        { no: 6, label: 'Koleksi Tidak Ditemukan / Hilang (Missing)', count: 1, percentage: '0.2%' },
      ],
      total_verified: 643,
      verified_percentage: '100.0%',
    },
    damagedItems: [
      {
        accession_number_snapshot: 'ABT-2026-0001',
        barcode: 'BC-0001',
        ddc_class: '297',
        title_snapshot: 'Tafsir Al-Misbah Jilid 1',
        author: 'Quraish Shihab',
        publisher_year: 'Lentera Hati / 2020',
        damage_category: 'Rusak Ringan',
        finding: 'RUSAK_RINGAN',
        physical_damage_detail: 'Sampul depan sobek ringan',
        follow_up_plan: 'Lakban bening & label ulang',
      },
    ],
    missingItems: [
      {
        accession_number_snapshot: 'ABT-2026-0002',
        ddc_class: '510',
        title_snapshot: 'Matematika SMP Kelas VIII',
        author: 'Tim Matematika',
        publisher_year: 'Erlangga / 2023',
        last_system_status: 'DIPINJAM',
        last_borrower_snapshot: 'Ahmad Zaki (ANG-001)',
        follow_up_plan: 'Penagihan ke peminjam terakhir',
      },
    ],
  };

  for (const mode of ['BA', 'REKAP', 'RUSAK', 'HILANG', 'PACKAGE'] as const) {
    const doc = buildStockOpnamePdfDoc(mode, basePayload);
    const bytes = new Uint8Array(doc.output('arraybuffer'));
    const header = Buffer.from(bytes.slice(0, 5)).toString('ascii');
    assert.equal(header, '%PDF-', `PDF header valid for mode ${mode}`);
    assert.ok(bytes.length > 1500, `PDF non-empty for mode ${mode}`);

    const getBox = (pageNum: number) => doc.getPageInfo(pageNum).pageContext.mediaBox;
    const pageCount = doc.getNumberOfPages();
    if (mode === 'PACKAGE') {
      assert.ok(pageCount >= 4, 'PACKAGE should contain at least 4 pages');
      assert.ok(getBox(1).topRightX < getBox(1).topRightY, 'BA page should be portrait');
      assert.ok(getBox(2).topRightX < getBox(2).topRightY, 'Rekap page should be portrait');
      assert.ok(getBox(3).topRightX > getBox(3).topRightY, 'Lampiran I page should be landscape');
      assert.ok(getBox(pageCount).topRightX > getBox(pageCount).topRightY, 'Lampiran II page should be landscape');
    } else if (mode === 'RUSAK' || mode === 'HILANG') {
      assert.ok(getBox(1).topRightX > getBox(1).topRightY, `${mode} page should be landscape`);
    } else {
      assert.ok(getBox(1).topRightX < getBox(1).topRightY, `${mode} page should be portrait`);
    }
  }

  // Also test empty damaged & missing lists (0 Eksemplar)
  const emptyDoc = buildStockOpnamePdfDoc('PACKAGE', {
    ...basePayload,
    damagedItems: [],
    missingItems: [],
  });
  assert.ok(emptyDoc.getNumberOfPages() >= 4);
});

test('Catalog: Ubah Data Bibliografis Judul exposes & updates Lokasi Rak across active copies', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminrak', full_name: 'Admin Rak', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  const masterRes = await ctx.req('/master/all', { token: adminToken });
  const rack1 = masterRes.data.racks[0];
  const rack2 = masterRes.data.racks[1];
  assert.ok(rack1 && rack2);

  // Create title with 2 copies initially on rack1
  const created = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Fiqih Sunnah Lengkap',
      author: 'Sayyid Sabiq',
      copies: [
        { accession_number: 'RAK-EDIT-001', rack_id: rack1.id },
        { accession_number: 'RAK-EDIT-002', rack_id: rack1.id },
      ],
    },
  });
  assert.equal(created.status, 201);
  const titleId = created.data.id as number;

  // GET /catalog/titles should expose uniform rack_id & rack_locations
  const list1 = await ctx.req('/catalog/titles?q=RAK-EDIT-001', { token: adminToken });
  assert.equal(list1.status, 200);
  const row1 = list1.data.items.find((x: any) => x.id === titleId);
  assert.equal(row1.rack_id, rack1.id);
  assert.equal(row1.distinct_rack_count, 1);
  assert.ok(String(row1.rack_locations).includes(rack1.code));

  // Invalid rack_id is rejected with 400
  const invalidPut = await ctx.req(`/catalog/titles/${titleId}`, {
    method: 'PUT',
    token: adminToken,
    body: { title: 'Fiqih Sunnah Lengkap', rack_id: 999999 },
  });
  assert.equal(invalidPut.status, 400);

  // Update title & move all copies to rack2 via Ubah Data Bibliografis Judul
  const movePut = await ctx.req(`/catalog/titles/${titleId}`, {
    method: 'PUT',
    token: adminToken,
    body: { title: 'Fiqih Sunnah Revisi', rack_id: rack2.id },
  });
  assert.equal(movePut.status, 200);
  assert.equal(movePut.data.rack_updated_copies, 2);

  const list2 = await ctx.req('/catalog/titles?q=RAK-EDIT-001', { token: adminToken });
  const row2 = list2.data.items.find((x: any) => x.id === titleId);
  assert.equal(row2.title, 'Fiqih Sunnah Revisi');
  assert.equal(row2.rack_id, rack2.id);
  assert.equal(row2.distinct_rack_count, 1);

  // Move only one copy back to rack1 -> mixed racks (distinct_rack_count = 2)
  const copiesRes = await ctx.req(`/catalog/copies?title_id=${titleId}`, { token: adminToken });
  assert.equal(copiesRes.data.items.length, 2);
  await ctx.req(`/catalog/copies/${copiesRes.data.items[0].id}`, {
    method: 'PATCH',
    token: adminToken,
    body: { rack_id: rack1.id },
  });

  const listMixed = await ctx.req('/catalog/titles?q=RAK-EDIT-001', { token: adminToken });
  const rowMixed = listMixed.data.items.find((x: any) => x.id === titleId);
  assert.equal(rowMixed.distinct_rack_count, 2);
  assert.equal(rowMixed.rack_id, null);

  // Saving with __KEEP_MIXED__ preserves mixed racks on copies
  const keepMixedPut = await ctx.req(`/catalog/titles/${titleId}`, {
    method: 'PUT',
    token: adminToken,
    body: { title: 'Fiqih Sunnah Final', rack_id: '__KEEP_MIXED__' },
  });
  assert.equal(keepMixedPut.status, 200);
  assert.equal(keepMixedPut.data.rack_updated_copies, 0);

  const copiesAfterKeep = await ctx.req(`/catalog/copies?title_id=${titleId}`, { token: adminToken });
  assert.equal(copiesAfterKeep.data.items.filter((c: any) => c.rack_id === rack1.id).length, 1);
  assert.equal(copiesAfterKeep.data.items.filter((c: any) => c.rack_id === rack2.id).length, 1);

  // Quick-add a brand new rack via POST /master/racks and assign it immediately to the title
  const newRackRes = await ctx.req('/master/racks', {
    method: 'POST',
    token: adminToken,
    body: { code: 'r-99', name: 'Rak Khusus Baru', location_detail: 'Sudut Timur' },
  });
  assert.equal(newRackRes.status, 201);
  assert.ok(newRackRes.data.id > 0);
  assert.equal(newRackRes.data.rack.code, 'R-99');
  assert.equal(newRackRes.data.rack.name, 'Rak Khusus Baru');

  const assignNewRack = await ctx.req(`/catalog/titles/${titleId}`, {
    method: 'PUT',
    token: adminToken,
    body: { title: 'Fiqih Sunnah Final', rack_id: newRackRes.data.id },
  });
  assert.equal(assignNewRack.status, 200);
  assert.equal(assignNewRack.data.rack_updated_copies, 2);

  const listNewRack = await ctx.req('/catalog/titles?q=RAK-EDIT-001', { token: adminToken });
  const rowNewRack = listNewRack.data.items.find((x: any) => x.id === titleId);
  assert.equal(rowNewRack.rack_id, newRackRes.data.id);
  assert.ok(String(rowNewRack.rack_locations).includes('R-99'));
});

test('Quick-Add Rack (+ Tambahkan Rak) & Title Rack Assignment Auto-Save to Google Spreadsheet Immediately', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
    pullDelayMs: number;
  } = {
    spreadsheetId: 'sheet-rack-sync-id',
    title: 'Spreadsheet Uji Rak SIPUS',
    values: {},
    pullDelayMs: 0,
  };

  let expectedSyncToken = '';
  const gasServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', async () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const payload = raw ? JSON.parse(raw) : {};
      if (expectedSyncToken && payload.token !== expectedSyncToken) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Token salah' }));
        return;
      }

      if (payload.action === 'pull') {
        if (gasStore.pullDelayMs > 0) {
          await new Promise((r) => setTimeout(r, gasStore.pullDelayMs));
        }
        const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            spreadsheetId: gasStore.spreadsheetId,
            spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
            title: gasStore.title,
            // Simulate Apps Script getDisplayValues() returning strings for every cell
            valueRanges: tabs.map((tab) => ({
              range: `${tab}!A:ZZ`,
              values: (gasStore.values[tab] || []).map((row) =>
                row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))
              ),
            })),
          })
        );
        return;
      }

      const data = (payload.data || {}) as Record<string, unknown[][]>;
      for (const [tab, rows] of Object.entries(data)) {
        gasStore.values[tab] = rows;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          syncedAt: new Date().toISOString(),
        })
      );
    });
  });

  await new Promise<void>((resolve) => gasServer.listen(0, '127.0.0.1', resolve));
  const gasPort = (gasServer.address() as AddressInfo).port;
  t.after(() => gasServer.close());

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (rawUrl.startsWith('https://script.google.com/macros/s/MOCK-RACK-SYNC/exec')) {
      return originalFetch(`http://127.0.0.1:${gasPort}/exec`, init);
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminrack', full_name: 'Admin Rak', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  const masterBefore = await ctx.req('/master/all', { token: adminToken });
  const initialRackId = masterBefore.data.racks[0].id as number;

  const bookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Atlas Sejarah Nusantara',
      author: 'Tim Penulis',
      copies: [{ accession_number: 'RK-AUTO-001', rack_id: initialRackId }],
    },
  });
  assert.equal(bookRes.status, 201);

  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  expectedSyncToken = tplRes.data.syncToken;

  const connRes = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: {
      url: 'https://script.google.com/macros/s/MOCK-RACK-SYNC/exec',
      mode: 'push',
      syncToken: expectedSyncToken,
    },
  });
  assert.equal(connRes.status, 200);

  // 1) Normalized string/number hash check: immediate sync-auto sees no spurious sheet change
  const noOpSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(noOpSync.status, 200);
  assert.equal(noOpSync.data.changed, false);
  assert.equal(noOpSync.data.pushed, false);

  // 2) "+ Tambahkan Rak" -> POST /master/racks must immediately save RAK into Master_Kelas_Rak_Kategori
  const newRackRes = await ctx.req('/master/racks', {
    method: 'POST',
    token: adminToken,
    body: { code: 'r-09', name: 'Rak IPS', location_detail: 'Ruang Baca Timur' },
  });
  assert.equal(newRackRes.status, 201);
  assert.equal(newRackRes.data.sheetsSync.connected, true);
  assert.equal(newRackRes.data.sheetsSync.synced, true);
  assert.ok(
    (gasStore.values.Master_Kelas_Rak_Kategori || []).some(
      (r) => r[0] === 'RAK' && r[1] === 'R-09' && r[2] === 'Rak IPS' && r[3] === 'Ruang Baca Timur'
    )
  );

  // 3) Follow-up sync-auto must NOT delete or deactivate the newly added rack
  const postRackSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(postRackSync.status, 200);
  assert.equal(postRackSync.data.deletedCount, 0);

  // 4) Assign the new rack in Ubah Data Bibliografis Judul -> Eksemplar.rack_code updates immediately in Sheets
  const updateTitleRes = await ctx.req(`/catalog/titles/${bookRes.data.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { title: 'Atlas Sejarah Nusantara', rack_id: newRackRes.data.id },
  });
  assert.equal(updateTitleRes.status, 200);
  assert.equal(updateTitleRes.data.rack_updated_copies, 1);
  assert.equal(updateTitleRes.data.sheetsSync.synced, true);
  const copyRowInSheet = (gasStore.values.Eksemplar || []).find((r) => r[2] === 'RK-AUTO-001');
  assert.ok(copyRowInSheet);
  assert.equal(copyRowInSheet[4], 'R-09');

  // 5) Race-condition safety: concurrent delayed pull in flight while user adds another rack R-98
  gasStore.pullDelayMs = 120;
  const inflightSyncPromise = ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  await new Promise((r) => setTimeout(r, 30));
  const concurrentRackPromise = ctx.req('/master/racks', {
    method: 'POST',
    token: adminToken,
    body: { code: 'R-98', name: 'Rak Arsip Langka', location_detail: 'Lantai 2' },
  });
  const [syncRes, concurrentRackRes] = await Promise.all([inflightSyncPromise, concurrentRackPromise]);
  gasStore.pullDelayMs = 0;
  assert.equal(syncRes.status, 200);
  assert.equal(concurrentRackRes.status, 201);
  assert.ok(
    (gasStore.values.Master_Kelas_Rak_Kategori || []).some(
      (r) => r[0] === 'RAK' && r[1] === 'R-98' && r[2] === 'Rak Arsip Langka'
    )
  );

  // 6) Deactivate R-98 in Sheet -> pull -> re-add R-98 via POST /master/racks reactivates cleanly & pushes back
  gasStore.values.Master_Kelas_Rak_Kategori = (gasStore.values.Master_Kelas_Rak_Kategori || []).filter(
    (r) => !(r[0] === 'RAK' && r[1] === 'R-98')
  );
  const pullDeleteRes = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(pullDeleteRes.status, 200);
  assert.ok(pullDeleteRes.data.deletedCount >= 1);

  const reactivateRes = await ctx.req('/master/racks', {
    method: 'POST',
    token: adminToken,
    body: { code: 'R-98', name: 'Rak Arsip Aktif Lagi', location_detail: 'Lantai 1' },
  });
  assert.equal(reactivateRes.status, 201);
  assert.equal(reactivateRes.data.sheetsSync.synced, true);
  assert.ok(
    (gasStore.values.Master_Kelas_Rak_Kategori || []).some(
      (r) => r[0] === 'RAK' && r[1] === 'R-98' && r[2] === 'Rak Arsip Aktif Lagi'
    )
  );
});

test('SQLite Startup Recovers Safely from Corrupt WAL/SHM Sidecar and Enforces DELETE Journal Mode', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sipus-wal-recover-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const dbPath = path.join(tmpDir, 'sipus.sqlite');

  // Initialize a healthy DB and seed a title
  const initialDb = createDatabase(dbPath);
  const modeRow = initialDb.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
  assert.equal(modeRow.journal_mode.toLowerCase(), 'delete');
  initialDb
    .prepare("INSERT INTO book_titles (isbn, title, author, language) VALUES ('978-TEST-WAL', 'Buku Selamat Dari WAL', 'Penulis', 'Indonesia')")
    .run();
  initialDb.close();

  // Inject corrupt -wal and -shm sidecar files as happens on unsynchronized container snapshots
  fs.writeFileSync(`${dbPath}-wal`, Buffer.from('377f0682002dc0680000100000000001' + 'ff'.repeat(4096), 'hex'));
  fs.writeFileSync(`${dbPath}-shm`, Buffer.alloc(32768, 0xaa));

  const recoveredDb = createDatabase(dbPath);
  try {
    const check = recoveredDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    assert.equal(check.integrity_check.toLowerCase(), 'ok');
    const title = recoveredDb.prepare("SELECT title FROM book_titles WHERE isbn = '978-TEST-WAL'").get() as
      | { title: string }
      | undefined;
    assert.equal(title?.title, 'Buku Selamat Dari WAL');
  } finally {
    recoveredDb.close();
  }
});

test('Tahun Pelajaran Syncs Two-Way with Google Sheets and Scopes Dashboard & Reports to Active Year', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-academic-year-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    url: string;
    values: Record<string, string[][]>;
  } = {
    spreadsheetId: 'sheet-ay-sync-1',
    title: 'SIPUS Tahun Pelajaran DB',
    url: 'https://docs.google.com/spreadsheets/d/sheet-ay-sync-1/edit',
    values: {},
  };

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (rawUrl.startsWith(gasUrl)) {
      if (rawUrl.includes('action=pull')) {
        const valueRanges = Object.entries(gasStore.values).map(([tab, rows]) => ({
          range: `${tab}!A:ZZ`,
          values: rows,
        }));
        return new Response(
          JSON.stringify({
            ok: true,
            spreadsheetId: gasStore.spreadsheetId,
            spreadsheetUrl: gasStore.url,
            title: gasStore.title,
            valueRanges,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.action === 'pull') {
        const valueRanges = Object.entries(gasStore.values).map(([tab, rows]) => ({
          range: `${tab}!A:ZZ`,
          values: rows,
        }));
        return new Response(
          JSON.stringify({
            ok: true,
            spreadsheetId: gasStore.spreadsheetId,
            spreadsheetUrl: gasStore.url,
            title: gasStore.title,
            valueRanges,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (body.data && typeof body.data === 'object') {
        for (const [tab, rows] of Object.entries(body.data)) {
          gasStore.values[tab] = (rows as unknown[][]).map((r) => r.map((c) => String(c ?? '')));
        }
      }
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: gasStore.url,
          title: gasStore.title,
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return origFetch(input as any, init);
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminay', full_name: 'Admin Tahun Pelajaran', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify Code.gs template includes TAHUN_PELAJARAN in Master_Kelas_Rak_Kategori
  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  assert.equal(tplRes.status, 200);
  assert.ok(String(tplRes.data.scriptCode).includes("'TAHUN_PELAJARAN'"));
  const syncToken = tplRes.data.syncToken as string;

  // Connect Apps Script (initial push) -> Master_Kelas_Rak_Kategori must include TAHUN_PELAJARAN 2026/2027 AKTIF
  const connRes = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push', syncToken },
  });
  assert.equal(connRes.status, 200);
  assert.ok(
    (gasStore.values.Master_Kelas_Rak_Kategori || []).some(
      (r) => r[0] === 'TAHUN_PELAJARAN' && r[1] === '2026/2027' && r[3] === '2026-07-01|2027-06-30|AKTIF'
    ),
    'Initial push must include active TAHUN_PELAJARAN in Master_Kelas_Rak_Kategori'
  );

  // Create a book, member, and transactions in 2025/2026 AND in 2026/2027
  const titleRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Buku Matematika Lintas Tahun',
      author: 'Tim Guru',
      ddc_class: '510',
      copies: [{ accession_number: 'ABT-AY-01' }],
    },
  });
  assert.equal(titleRes.status, 201);

  const masterRes = await ctx.req('/master/all', { token: adminToken });
  const siswaType = masterRes.data.member_types.find((m: any) => m.code === 'SISWA');
  const kelas7a = masterRes.data.classes[0];

  const memberRes = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: '2026-AY-01',
      full_name: 'Siswa Tahun Pelajaran',
      gender: 'L',
      member_type_id: siswaType.id,
      class_id: kelas7a.id,
    },
  });
  assert.equal(memberRes.status, 201);

  const copyId = (ctx.db.prepare("SELECT id FROM book_copies WHERE accession_number = 'ABT-AY-01'").get() as { id: number }).id;
  // Seed historical 2025/2026 activity (1 loan, 2 visitors, 1 manual income 75,000) and 2026/2027 activity (3 visitors, 1 manual income 150,000)
  ctx.db
    .prepare(
      `INSERT INTO loans (loan_code, copy_id, member_id, member_number_snapshot, member_name_snapshot, accession_number_snapshot, title_snapshot, loan_date, due_date, return_date, status, processed_by_name)
       VALUES ('PJ-2025-OLD', ?, ?, '2026-AY-01', 'Siswa Tahun Pelajaran', 'ABT-AY-01', 'Buku Matematika Lintas Tahun', '2025-10-10', '2025-10-17', '2025-10-15', 'KEMBALI', 'admin')`
    )
    .run(copyId, memberRes.data.id);
  ctx.db
    .prepare(
      `INSERT INTO visits (visit_date, visit_time, visit_type, member_id, member_number_snapshot, visitor_name, gender, class_name_snapshot, group_count, purpose, recorded_by)
       VALUES ('2025-10-10', '09:00', 'INDIVIDU', ?, '2026-AY-01', 'Siswa Tahun Pelajaran', 'L', 'VII-A', 2, 'Membaca', 'admin')`
    )
    .run(memberRes.data.id);
  ctx.db
    .prepare(
      `INSERT INTO library_finance_entries (entry_date, entry_type, category, description, amount, reference_note, recorded_by)
       VALUES ('2025-11-05', 'PEMASUKAN', 'Anggaran', 'Dana TA 2025/2026', 75000, 'KW-25', 'admin')`
    )
    .run();

  ctx.db
    .prepare(
      `INSERT INTO visits (visit_date, visit_time, visit_type, member_id, member_number_snapshot, visitor_name, gender, class_name_snapshot, group_count, purpose, recorded_by)
       VALUES ('2026-09-12', '10:00', 'INDIVIDU', ?, '2026-AY-01', 'Siswa Tahun Pelajaran', 'L', 'VII-A', 3, 'Pinjam', 'admin')`
    )
    .run(memberRes.data.id);
  ctx.db
    .prepare(
      `INSERT INTO library_finance_entries (entry_date, entry_type, category, description, amount, reference_note, recorded_by)
       VALUES ('2026-09-20', 'PEMASUKAN', 'Hibah', 'Dana TA 2026/2027', 150000, 'KW-26', 'admin')`
    )
    .run();

  // Default /reports/summary and /dashboard follow active year 2026/2027
  const rep26 = await ctx.req('/reports/summary', { token: adminToken });
  assert.equal(rep26.status, 200);
  assert.equal(rep26.data.activeAcademicYear.name, '2026/2027');
  assert.equal(rep26.data.period.startDate, '2026-07-01');
  assert.equal(rep26.data.period.endDate, '2027-06-30');
  assert.equal(rep26.data.circulationSummary.total_loans, 0);
  assert.equal(rep26.data.visitsByGender.total_visitors, 3);
  assert.equal(rep26.data.financeSummary.period_manual_income, 150000);

  const dash26 = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dash26.status, 200);
  assert.equal(dash26.data.activeAcademicYear.name, '2026/2027');
  assert.equal(dash26.data.kpis.visits_period, 3);
  assert.equal(dash26.data.kpis.loans_period, 0);

  // Add & activate 2025/2026 via API -> must immediately push to Master_Kelas_Rak_Kategori + shift reports/dashboard
  const addOldYearRes = await ctx.req('/master/academic-years', {
    method: 'POST',
    token: adminToken,
    body: { name: '2025/2026', start_date: '2025-07-01', end_date: '2026-06-30', is_active: true },
  });
  assert.equal(addOldYearRes.status, 201);
  assert.equal(addOldYearRes.data.sheetsSync.synced, true);
  assert.ok(
    (gasStore.values.Master_Kelas_Rak_Kategori || []).some(
      (r) => r[0] === 'TAHUN_PELAJARAN' && r[1] === '2025/2026' && r[3] === '2025-07-01|2026-06-30|AKTIF'
    )
  );
  assert.ok(
    (gasStore.values.Master_Kelas_Rak_Kategori || []).some(
      (r) => r[0] === 'TAHUN_PELAJARAN' && r[1] === '2026/2027' && r[3] === '2026-07-01|2027-06-30|NONAKTIF'
    )
  );
  assert.ok(
    (gasStore.values.Rekap_Stock_Opname || []).some((r) => r[0] === 'LIVE_KATALOG' && r[6] === '2025/2026'),
    'Live Rekap_Stock_Opname fallback must use newly activated academic year'
  );

  // Reports & Dashboard now automatically refer to 2025/2026!
  const rep25 = await ctx.req('/reports/summary', { token: adminToken });
  assert.equal(rep25.status, 200);
  assert.equal(rep25.data.activeAcademicYear.name, '2025/2026');
  assert.equal(rep25.data.period.startDate, '2025-07-01');
  assert.equal(rep25.data.period.endDate, '2026-06-30');
  assert.equal(rep25.data.circulationSummary.total_loans, 1);
  assert.equal(rep25.data.visitsByGender.total_visitors, 2);
  assert.equal(rep25.data.financeSummary.period_manual_income, 75000);

  const dash25 = await ctx.req('/dashboard', { token: adminToken });
  assert.equal(dash25.status, 200);
  assert.equal(dash25.data.activeAcademicYear.name, '2025/2026');
  assert.equal(dash25.data.kpis.visits_period, 2);
  assert.equal(dash25.data.kpis.loans_period, 1);

  // Switch active year directly inside Google Spreadsheet (activate 2026/2027 and add 2027/2028) -> pull via sync-auto
  gasStore.values.Master_Kelas_Rak_Kategori = (gasStore.values.Master_Kelas_Rak_Kategori || []).map((r) => {
    if (r[0] === 'TAHUN_PELAJARAN' && r[1] === '2025/2026') {
      return ['TAHUN_PELAJARAN', '2025/2026', '2025/2026', '2025-07-01|2026-06-30|NONAKTIF'];
    }
    if (r[0] === 'TAHUN_PELAJARAN' && r[1] === '2026/2027') {
      return ['TAHUN_PELAJARAN', '2026/2027', '2026/2027', '2026-07-01|2027-06-30|AKTIF'];
    }
    return r;
  });
  gasStore.values.Master_Kelas_Rak_Kategori.push([
    'TAHUN_PELAJARAN',
    '2027/2028',
    '2027/2028',
    '2027-07-01|2028-06-30|NONAKTIF',
  ]);

  const syncFromSheetRes = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(syncFromSheetRes.status, 200);
  assert.equal(syncFromSheetRes.data.mode, 'pull');

  const repRestored26 = await ctx.req('/reports/summary', { token: adminToken });
  assert.equal(repRestored26.status, 200);
  assert.equal(repRestored26.data.activeAcademicYear.name, '2026/2027');
  assert.equal(repRestored26.data.academicYears.length, 3);
  assert.equal(repRestored26.data.financeSummary.period_manual_income, 150000);
});

test('Spine Labels (3x5 & 3x4 cm) & AACR2 Catalog Cards (7.5x12.5 cm) Format and API', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: {
      username: 'adminlabel',
      full_name: 'Admin Cetak Katalog',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // 401 without auth
  const unauthRes = await ctx.req('/catalog/print-data');
  assert.equal(unauthRes.status, 401);

  // Seed all 4 book types from the SMP IT Albashiroh Turen guide PDFs
  const masterRes = await ctx.req('/master/all', { token: adminToken });
  const rackId = masterRes.data.racks[0]?.id ?? null;

  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Matematika Kelas VIII',
      author: 'Kemendikbud',
      ddc_class: '510',
      copies: [{ accession_number: 'MTK-001', rack_id: rackId }],
    },
  });

  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Kamus Besar Bahasa Indonesia',
      author: 'Tim Penyusun',
      ddc_class: '499.213',
      is_reference_only: true,
      copies: [{ accession_number: 'REF-001', rack_id: rackId }],
    },
  });

  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Negeri 5 Menara',
      author: 'Ahmad Fuadi',
      ddc_class: '813',
      copies: [{ accession_number: 'FIK-001', rack_id: rackId }],
    },
  });

  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      isbn: '978-979-433-123-4',
      title: "Membumikan Al-Qur'an : fungsi dan peran wahyu dalam kehidupan masyarakat",
      author: 'M. Quraish Shihab',
      editor: 'Ihsan Ali-Fauzi',
      edition: 'Cet. 2',
      publish_place: 'Bandung',
      publisher: 'Mizan',
      publish_year: '2013',
      description: '420 hlm. : ilus. ; 23 cm.\nBibliografi : hlm. 405-412.\nIndeks.',
      subject: "Al-Qur'an - Kajian",
      ddc_class: '297.1',
      copies: [
        { accession_number: 'B00142', rack_id: rackId },
        { accession_number: 'B00143', rack_id: rackId },
      ],
    },
  });

  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'The Science Atlas',
      author: 'Andi, Budi, Citra, Dewi',
      ddc_class: '500',
      copies: [{ accession_number: 'SCI-001', rack_id: rackId }],
    },
  });

  const printRes = await ctx.req('/catalog/print-data', { token: adminToken });
  assert.equal(printRes.status, 200);
  assert.equal(printRes.data.titles.length, 5);
  assert.equal(printRes.data.copies.length, 6);

  const labelOpts = {
    size: '3x5' as const,
    libraryHeader: 'PERPUSTAKAAN SMP IT ALBASHIROH',
    collectionCodeMode: 'AUTO' as const,
    copyLabelMode: 'MULTI_ONLY' as const,
    showBarcode: true,
    showCutGuides: true,
  };

  const mtkCopy = printRes.data.copies.find((c: any) => c.accession_number === 'MTK-001');
  const kbbiCopy = printRes.data.copies.find((c: any) => c.accession_number === 'REF-001');
  const fikCopy = printRes.data.copies.find((c: any) => c.accession_number === 'FIK-001');
  const shihabCopy1 = printRes.data.copies.find((c: any) => c.accession_number === 'B00142');
  const shihabCopy2 = printRes.data.copies.find((c: any) => c.accession_number === 'B00143');
  const atlasCopy = printRes.data.copies.find((c: any) => c.accession_number === 'SCI-001');

  const pMtk = formatSpineLabelParts(mtkCopy, labelOpts);
  assert.equal(pMtk.collectionCode, '');
  assert.equal(pMtk.ddc, '510');
  assert.equal(pMtk.authorCode, 'KEM');
  assert.equal(pMtk.titleCode, 'm');
  assert.equal(pMtk.copyCode, '');

  const pKbbi = formatSpineLabelParts(kbbiCopy, labelOpts);
  assert.equal(pKbbi.collectionCode, 'R');
  assert.equal(pKbbi.ddc, '499.213');
  assert.equal(pKbbi.authorCode, 'TIM');
  assert.equal(pKbbi.titleCode, 'k');

  const pFik = formatSpineLabelParts(fikCopy, labelOpts);
  assert.equal(pFik.collectionCode, 'F');
  assert.equal(pFik.ddc, '813');
  assert.equal(pFik.authorCode, 'FUA');
  assert.equal(pFik.titleCode, 'n');

  const pShihab1 = formatSpineLabelParts(shihabCopy1, labelOpts);
  const pShihab2 = formatSpineLabelParts(shihabCopy2, labelOpts);
  assert.equal(pShihab1.ddc, '297.1');
  assert.equal(pShihab1.authorCode, 'SHI');
  assert.equal(pShihab1.titleCode, 'm');
  assert.equal(pShihab1.copyCode, 'c.1');
  assert.equal(pShihab2.copyCode, 'c.2');

  const pAtlas = formatSpineLabelParts(atlasCopy, labelOpts);
  assert.equal(pAtlas.titleCode, 's'); // ignores leading "The "

  // Check AACR2 / ISBD Catalog Card models
  const shihabTitle = printRes.data.titles.find((x: any) => x.ddc_class === '297.1');
  const cardAuth = buildCatalogCardModel(shihabTitle, 'PENGARANG', {
    collectionCodeMode: 'AUTO',
    showAccessionNumber: true,
  });
  assert.deepEqual(cardAuth.callLines, ['297.1', 'SHI', 'm']);
  assert.equal(cardAuth.mainHeadingLine, 'SHIHAB, M. Quraish');
  assert.equal(cardAuth.accessionNumber, 'B00142');
  assert.ok(
    cardAuth.titleImprintPara.includes(
      "Membumikan Al-Qur'an : fungsi dan peran wahyu dalam kehidupan masyarakat / M. Quraish Shihab ; penyunting, Ihsan Ali-Fauzi. -- Cet. 2. -- Bandung : Mizan, 2013."
    )
  );
  assert.equal(cardAuth.collationPara, '420 hlm. : ilus. ; 23 cm.');
  assert.deepEqual(cardAuth.noteLines, ['Bibliografi : hlm. 405-412.', 'Indeks.']);
  assert.equal(cardAuth.isbnLine, 'ISBN 978-979-433-123-4');
  assert.equal(cardAuth.tracingPara, "1. AL-QUR'AN - KAJIAN. I. Judul. II. ALI-FAUZI, Ihsan.");

  const cardSubj = buildCatalogCardModel(shihabTitle, 'SUBJEK', {
    collectionCodeMode: 'AUTO',
    showAccessionNumber: true,
  });
  assert.equal(cardSubj.addedHeadingLine, "AL-QUR'AN - KAJIAN");

  const cardJudul = buildCatalogCardModel(shihabTitle, 'JUDUL', {
    collectionCodeMode: 'AUTO',
    showAccessionNumber: true,
  });
  assert.equal(cardJudul.addedHeadingLine, "Membumikan Al-Qur'an");

  const atlasTitle = printRes.data.titles.find((x: any) => x.ddc_class === '500');
  const cardEtAl = buildCatalogCardModel(atlasTitle, 'PENGARANG', {
    collectionCodeMode: 'AUTO',
    showAccessionNumber: true,
  });
  assert.ok(cardEtAl.titleImprintPara.includes('/ Andi [et al.]'));

  // Build PDFs (checklist + print-all modes)
  const pdfLabels = buildSpineLabelsPdfDoc(printRes.data.copies, labelOpts);
  const pdfLabelsOut = pdfLabels.output('arraybuffer');
  assert.ok(pdfLabelsOut.byteLength > 1000);
  assert.equal(Buffer.from(pdfLabelsOut).subarray(0, 5).toString('utf8'), '%PDF-');

  const pdfLabels3x4 = buildSpineLabelsPdfDoc([mtkCopy, fikCopy], { ...labelOpts, size: '3x4' });
  assert.equal(Buffer.from(pdfLabels3x4.output('arraybuffer')).subarray(0, 5).toString('utf8'), '%PDF-');

  const pdfCards = buildCatalogCardsPdfDoc(printRes.data.titles, {
    cardType: 'ALL_3',
    paperOrientation: 'landscape',
    collectionCodeMode: 'AUTO',
    showRodHole: true,
    showCutBorder: true,
    showGuideLines: true,
    showAccessionNumber: true,
  });
  const pdfCardsOut = pdfCards.output('arraybuffer');
  assert.ok(pdfCardsOut.byteLength > 1000);
  assert.equal(Buffer.from(pdfCardsOut).subarray(0, 5).toString('utf8'), '%PDF-');

  // Verify Kartu Buku (7.5 x 12.5 cm Portrait, margin 0.2 cm -> 7.1 cm clean table width)
  assert.equal(BOOK_CARD_WIDTH_MM, 75);
  assert.equal(BOOK_CARD_HEIGHT_MM, 125);
  assert.equal(BOOK_CARD_MARGIN_X_MM, 2);
  assert.deepEqual([...BOOK_CARD_COL_WIDTHS_MM], [13, 29, 8, 13, 8]);
  assert.equal(
    BOOK_CARD_COL_WIDTHS_MM.reduce((acc, w) => acc + w, 0),
    BOOK_CARD_WIDTH_MM - BOOK_CARD_MARGIN_X_MM * 2
  );

  const bookCardOpts = {
    libraryHeader: 'SMP IT ALBASHIROH TUREN',
    collectionCodeMode: 'AUTO' as const,
    copyLabelMode: 'MULTI_ONLY' as const,
    rowCount: 11,
    showCutGuides: true,
  };
  const bcModel = buildBookCardModel(shihabCopy1, bookCardOpts);
  assert.equal(bcModel.headerTitle, 'KARTU BUKU');
  assert.equal(bcModel.headerSubtitle, 'PERPUSTAKAAN SMP IT ALBASHIROH TUREN');
  assert.equal(bcModel.callNumber, '297.1 SHI m c.1');
  assert.equal(bcModel.accessionNumber, 'B00142');
  assert.equal(bcModel.author, 'M. Quraish Shihab');

  // Selected subset & All copies Book Card PDFs (Portrait A4, 210x297)
  const pdfBookCardsSelected = buildBookCardsPdfDoc([shihabCopy1], bookCardOpts);
  assert.ok(pdfBookCardsSelected.internal.pageSize.getWidth() < pdfBookCardsSelected.internal.pageSize.getHeight());
  assert.equal(Buffer.from(pdfBookCardsSelected.output('arraybuffer')).subarray(0, 5).toString('utf8'), '%PDF-');

  const pdfBookCardsAll = buildBookCardsPdfDoc(printRes.data.copies, bookCardOpts);
  assert.equal(pdfBookCardsAll.getNumberOfPages(), 2); // 6 copies -> 4 + 2 across 2 portrait pages
  assert.equal(Buffer.from(pdfBookCardsAll.output('arraybuffer')).subarray(0, 5).toString('utf8'), '%PDF-');
});

test('Auto-sync on change default, GAS hardening, trigger install, and webhook ping', async () => {
  const ctx = await startTestServer();
  try {
    await ctx.req('/auth/setup', {
      method: 'POST',
      body: {
        username: 'admin.gas',
        full_name: 'Admin GAS',
        password: 'Password123',
      },
    });
    const login = await ctx.req('/auth/login', {
      method: 'POST',
      body: { username: 'admin.gas', password: 'Password123' },
    });
    assert.equal(login.status, 200);
    const token = login.data.token as string;

    // Fresh DB seeds google_sheets_auto_sync = '1'
    const autoSeed = ctx.db
      .prepare("SELECT value FROM library_settings WHERE key = 'google_sheets_auto_sync'")
      .get() as { value: string } | undefined;
    assert.equal(autoSeed?.value, '1');

    // URL validation & normalization
    assert.throws(
      () => parseAppsScriptUrl('https://docs.google.com/spreadsheets/d/abc123/edit'),
      /Google Spreadsheet/i
    );
    assert.throws(
      () => parseAppsScriptUrl('https://script.google.com/macros/s/AKfycbTest/dev'),
      /\/exec/i
    );
    assert.equal(
      parseAppsScriptUrl('https://script.google.com/macros/s/AKfycbValidId12345/exec?foo=bar'),
      'https://script.google.com/macros/s/AKfycbValidId12345/exec'
    );

    // Even if google_sheets_auto_sync row was removed, connected Apps Script defaults autoSync to true
    ctx.db
      .prepare("INSERT OR REPLACE INTO library_settings (key, value) VALUES ('google_apps_script_url', 'https://script.google.com/macros/s/AKfycbValidId12345/exec')")
      .run();
    ctx.db
      .prepare("INSERT OR REPLACE INTO library_settings (key, value) VALUES ('google_apps_script_token', 'tok-test-123456')")
      .run();
    ctx.db.prepare("DELETE FROM library_settings WHERE key = 'google_sheets_auto_sync'").run();

    const stDefault = getSheetsIntegrationStatus(ctx.db);
    assert.equal(stDefault.connected, true);
    assert.equal(stDefault.mode, 'apps_script');
    assert.equal(stDefault.autoSync, true);

    // Webhook ping action returns status without mutating data
    const pingRes = await ctx.req('/sheets/webhook', {
      method: 'POST',
      body: {
        token: 'tok-test-123456',
        action: 'ping',
      },
    });
    assert.equal(pingRes.status, 200);
    assert.equal(pingRes.data.ok, true);
    assert.equal(pingRes.data.action, 'ping');
    assert.equal(pingRes.data.autoSync, true);

    // Test retry on transient 503 + remote trigger installation & HTML error classification
    const originalFetch = globalThis.fetch;
    let attemptCount = 0;
    try {
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!urlStr.includes('script.google.com')) {
          return originalFetch(input, init);
        }
        attemptCount += 1;
        if (attemptCount === 1) {
          return new Response('Service Unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({ ok: true, triggersInstalled: true, autoSyncOnChange: true, triggerError: '' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const trigRes = await ctx.req('/sheets/install-triggers', {
        method: 'POST',
        token,
      });
      assert.equal(trigRes.status, 200);
      assert.equal(trigRes.data.triggersInstalled, true);
      assert.equal(attemptCount, 2);

      const stAfterTrig = await ctx.req('/sheets/status', { token });
      assert.equal(stAfterTrig.data.triggersInstalled, true);

      // HTML ServiceLogin classification
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!urlStr.includes('script.google.com')) {
          return originalFetch(input, init);
        }
        return new Response('<html><title>Sign in</title>accounts.google.com/ServiceLogin</html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }) as typeof fetch;

      await assert.rejects(
        () => installAppsScriptAutoTriggersRemote(ctx.db, 'admin.gas'),
        /Anyone|Siapa saja|login Google/i
      );

      // Also verify connectAppsScriptBridge sends ensureTriggers and preserves non-loopback appUrl
      let capturedBodies: any[] = [];
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (!urlStr.includes('script.google.com')) {
          return originalFetch(input, init);
        }
        const parsedBody = JSON.parse(String(init?.body || '{}'));
        capturedBodies.push(parsedBody);
        return new Response(
          JSON.stringify({
            ok: true,
            spreadsheetId: 'sheet-id-999',
            spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-id-999/edit',
            title: 'DB Test Vercel',
            triggersInstalled: true,
            autoSyncOnChange: true,
            valueRanges: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const bridgeRes = await connectAppsScriptBridge(
        ctx.db,
        'https://script.google.com/macros/s/AKfycbValidId12345/exec',
        'push',
        'admin.gas',
        undefined,
        'https://katalogbuku.vercel.app'
      );
      assert.equal(bridgeRes.triggersInstalled, true);
      assert.equal(capturedBodies[0]?.ensureTriggers, true);
      assert.equal(capturedBodies[0]?.appUrl, 'https://katalogbuku.vercel.app');
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await ctx.close();
  }
});

test('Vercel API URL restoration and cross-instance staff session authentication', async () => {
  // Verify Vercel rewrite path restoration
  assert.equal(restoreApiRequestUrl('/api/index?__sipus_path=auth/login'), '/api/auth/login');
  assert.equal(
    restoreApiRequestUrl('/api/index?__sipus_path=books&q=matematika&page=2'),
    '/api/books?q=matematika&page=2'
  );
  assert.equal(restoreApiRequestUrl('/api/health'), '/api/health');

  // Verify cross-lambda stateless v1 token works when bundled SQLite is copied to two serverless instances
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sipus-vercel-sess-'));
  const dbPathA = path.join(tmpDir, 'lambda-a.sqlite');
  const dbPathB = path.join(tmpDir, 'lambda-b.sqlite');
  const dbA = createDatabase(dbPathA);
  try {
    const appA = createSipusApp(dbA, { backupDir: path.join(tmpDir, 'bkpA') });
    const srvA = await new Promise<import('node:http').Server>((resolve) => {
      const s = appA.listen(0, '127.0.0.1', () => resolve(s));
    });
    const portA = (srvA.address() as AddressInfo).port;
    const baseA = `http://127.0.0.1:${portA}/api`;

    await fetch(`${baseA}/auth/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'SIPUS-Client' },
      body: JSON.stringify({
        username: 'petugas.vercel',
        full_name: 'Petugas Vercel',
        password: 'Password123',
      }),
    });

    const loginRes = await fetch(`${baseA}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'SIPUS-Client' },
      body: JSON.stringify({ username: 'petugas.vercel', password: 'Password123' }),
    });
    const loginJson = (await loginRes.json()) as { token: string; user: { username: string } };
    assert.equal(loginRes.status, 200);
    assert.ok(loginJson.token.startsWith('v1.'));
    assert.equal(loginJson.user.username, 'petugas.vercel');

    await new Promise<void>((resolve) => srvA.close(() => resolve()));
    // Copy DB before session was created OR clear sessions table in instance B to simulate another cold lambda
    dbA.close();
    fs.copyFileSync(dbPathA, dbPathB);

    const dbB = createDatabase(dbPathB);
    try {
      dbB.prepare('DELETE FROM sessions').run();
      const appB = createSipusApp(dbB, { backupDir: path.join(tmpDir, 'bkpB') });
      const srvB = await new Promise<import('node:http').Server>((resolve) => {
        const s = appB.listen(0, '127.0.0.1', () => resolve(s));
      });
      const portB = (srvB.address() as AddressInfo).port;
      const baseB = `http://127.0.0.1:${portB}/api`;

      // Token minted on lambda A is accepted on lambda B even without row in sessions table
      const statusB = await fetch(`${baseB}/auth/status`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      const statusJson = (await statusB.json()) as { user: { username: string } | null };
      assert.equal(statusB.status, 200);
      assert.equal(statusJson.user?.username, 'petugas.vercel');

      // Logout on lambda B tombstones the token hash so subsequent requests fail
      const logoutB = await fetch(`${baseB}/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${loginJson.token}`,
          'X-Requested-With': 'SIPUS-Client',
        },
      });
      assert.equal(logoutB.status, 200);

      const statusAfterLogout = await fetch(`${baseB}/auth/status`, {
        headers: { Authorization: `Bearer ${loginJson.token}` },
      });
      const afterJson = (await statusAfterLogout.json()) as { user: { username: string } | null };
      assert.equal(afterJson.user, null);

      await new Promise<void>((resolve) => srvB.close(() => resolve()));
    } finally {
      dbB.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Survei_Kepuasan Sheet: Two-Way Auto-Sync (Public OPAC, Admin Entry, Sheet Edit/Add/Delete)', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-survey-sync-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_survey_001',
    title: 'SIPUS Survey Sync DB',
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        triggersInstalled: true,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminsurvey', full_name: 'Admin Survey', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify Code.gs template includes Survei_Kepuasan tab & validations
  const tplRes = await ctx.req('/sheets/apps-script-template?appUrl=https://katalogbuku.vercel.app', {
    token: adminToken,
  });
  assert.equal(tplRes.status, 200);
  assert.ok(String(tplRes.data.scriptCode).includes("'Survei_Kepuasan'"));
  assert.ok(String(tplRes.data.scriptCode).includes("t === 'survei_kepuasan'"));

  // Connect Apps Script bridge
  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push', appUrl: 'https://katalogbuku.vercel.app' },
  });
  assert.equal(conn.status, 200);

  // Survei_Kepuasan header exported immediately
  assert.deepEqual(gasStore.values.Survei_Kepuasan?.[0], [
    'id',
    'survey_date',
    'respondent_role',
    'ease_finding_books',
    'staff_friendliness',
    'room_comfort',
    'collection_availability',
    'suggestion',
  ]);

  // 1) Public OPAC F-06 survey submission -> auto-pushes to Survei_Kepuasan sheet
  const today = new Date().toISOString().slice(0, 10);
  const pubSurvey = await ctx.req('/opac/surveys', {
    method: 'POST',
    body: {
      survey_date: today,
      respondent_role: 'Siswa',
      ease_finding_books: 4,
      staff_friendliness: 4,
      room_comfort: 3,
      collection_availability: 4,
      suggestion: 'Tambahkan buku sains terbaru.',
    },
  });
  assert.equal(pubSurvey.status, 201);
  const pubId = pubSurvey.data.id as number;
  await new Promise((r) => setTimeout(r, 120));

  const sheetAfterPub = gasStore.values.Survei_Kepuasan || [];
  assert.equal(sheetAfterPub.length, 2);
  assert.equal(Number(sheetAfterPub[1][0]), pubId);
  assert.equal(sheetAfterPub[1][2], 'Siswa');
  assert.equal(sheetAfterPub[1][7], 'Tambahkan buku sains terbaru.');

  // 2) Admin survey entry -> auto-pushes to Survei_Kepuasan sheet
  const adminSurvey = await ctx.req('/literacy/surveys', {
    method: 'POST',
    token: adminToken,
    body: {
      survey_date: today,
      respondent_role: 'Guru',
      ease_finding_books: 4,
      staff_friendliness: 4,
      room_comfort: 4,
      collection_availability: 4,
      suggestion: 'Sudah sangat baik.',
    },
  });
  assert.equal(adminSurvey.status, 201);
  const admId = adminSurvey.data.id as number;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal((gasStore.values.Survei_Kepuasan || []).length, 3);

  // 3) Edit existing survey row + add new row (without ID) directly in Google Sheet -> pull into SIPUS
  const curSheet = gasStore.values.Survei_Kepuasan || [];
  const rowPub = curSheet.find((r) => Number(r[0]) === pubId);
  assert.ok(rowPub);
  rowPub[5] = '4'; // room_comfort updated from 3 -> 4
  rowPub[7] = 'Tambahkan buku sains & biografi.';
  curSheet.push(['', today, 'Umum', 4, 3, 4, 3, 'Ruang baca nyaman dan tenang.']);

  const pullSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(pullSync.status, 200);
  assert.equal(pullSync.data.changed, true);

  const litAfterPull = await ctx.req('/literacy/all', { token: adminToken });
  assert.equal(litAfterPull.data.surveys.length, 3);
  const updatedPub = litAfterPull.data.surveys.find((s: any) => s.id === pubId);
  assert.equal(updatedPub.room_comfort, 4);
  assert.equal(updatedPub.suggestion, 'Tambahkan buku sains & biografi.');
  const insertedUmum = litAfterPull.data.surveys.find((s: any) => s.respondent_role === 'Umum');
  assert.ok(insertedUmum);
  assert.equal(insertedUmum.suggestion, 'Ruang baca nyaman dan tenang.');
  // Newly inserted row should now have its ID written back to Sheet
  assert.ok((gasStore.values.Survei_Kepuasan || []).some((r) => Number(r[0]) === insertedUmum.id));

  // Public OPAC summary reflects the pulled changes
  const summaryRes = await ctx.req('/opac/surveys/summary');
  assert.equal(summaryRes.data.total_responses, 3);
  assert.ok(summaryRes.data.role_breakdown.some((rb: any) => rb.respondent_role === 'Umum' && rb.total === 1));

  // 4) Delete survey row directly in Google Sheet -> deleted in SIPUS on pull
  gasStore.values.Survei_Kepuasan = (gasStore.values.Survei_Kepuasan || []).filter(
    (r, idx) => idx === 0 || Number(r[0]) !== admId
  );
  const pullDelete = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(pullDelete.status, 200);
  assert.equal(pullDelete.data.changed, true);

  const litAfterSheetDel = await ctx.req('/literacy/all', { token: adminToken });
  assert.equal(litAfterSheetDel.data.surveys.some((s: any) => s.id === admId), false);
  assert.equal(litAfterSheetDel.data.surveys.length, 2);

  // 5) Delete survey in SIPUS Admin -> deleted in Survei_Kepuasan Sheet
  const delApi = await ctx.req(`/literacy/surveys/${pubId}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delApi.status, 200);
  await new Promise((r) => setTimeout(r, 120));

  assert.equal((gasStore.values.Survei_Kepuasan || []).some((r) => Number(r[0]) === pubId), false);
  assert.equal((gasStore.values.Survei_Kepuasan || []).length, 2); // header + insertedUmum
});

test('Survei_Kepuasan Empty Sheet Syncs to 0 on Public OPAC & Handles 17->18 Tab Snapshot Upgrade Without Resurrecting Stale Rows', async (t) => {
  const zlib = await import('node:zlib');
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-survey-zero-sync-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_survey_zero_001',
    title: 'SIPUS Survey Zero Test',
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        triggersInstalled: true,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminzero', full_name: 'Admin Zero Survey', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify Code.gs uses 1-minute fallback trigger and tightened 1500ms cooldown for immediate sync
  const tplRes = await ctx.req('/sheets/apps-script-template?appUrl=https://katalogbuku.vercel.app', {
    token: adminToken,
  });
  assert.equal(tplRes.status, 200);
  assert.ok(String(tplRes.data.scriptCode).includes('.everyMinutes(1)'));
  assert.ok(String(tplRes.data.scriptCode).includes('< 1500'));

  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push', appUrl: 'https://katalogbuku.vercel.app' },
  });
  assert.equal(conn.status, 200);

  // Simulate legacy 17-tab snapshot where Survei_Kepuasan was not yet tracked in baseSnapshot
  // while SQLite contains stale survey rows, yet Google Sheets Survei_Kepuasan tab is empty (header only).
  const today = new Date().toISOString().slice(0, 10);
  ctx.db
    .prepare(
      `INSERT INTO satisfaction_surveys (id, survey_date, respondent_role, ease_finding_books, staff_friendliness, room_comfort, collection_availability, suggestion)
       VALUES (1, ?, 'Siswa', 4, 4, 4, 4, 'Stale row 1'),
              (2, ?, 'Guru', 3, 3, 3, 3, 'Stale row 2')`
    )
    .run(today, today);

  const curSnapRaw = (
    ctx.db.prepare("SELECT value FROM library_settings WHERE key = 'google_sheets_last_snapshot'").get() as {
      value: string;
    }
  ).value;
  const legacySnap = JSON.parse(zlib.gunzipSync(Buffer.from(curSnapRaw, 'base64')).toString('utf8'));
  delete legacySnap.Survei_Kepuasan;
  const legacySnapB64 = zlib.gzipSync(Buffer.from(JSON.stringify(legacySnap))).toString('base64');
  ctx.db
    .prepare("UPDATE library_settings SET value = ? WHERE key = 'google_sheets_last_snapshot'")
    .run(legacySnapB64);
  ctx.db.prepare("UPDATE library_settings SET value = 'legacy_hash_17_tabs' WHERE key = 'google_sheets_last_hash'").run();
  ctx.db.prepare("UPDATE library_settings SET value = '0' WHERE key = 'google_sheets_dirty'").run();

  // Keep Survei_Kepuasan header-only (0 filled rows) in the spreadsheet
  gasStore.values.Survei_Kepuasan = [gasStore.values.Survei_Kepuasan[0]];

  // Unauthenticated Public OPAC request with ?sync=force must sync immediately and yield 0
  const profileZero = await ctx.req('/opac/profile?sync=force');
  assert.equal(profileZero.status, 200);
  assert.equal(profileZero.data.stats.total_surveys, 0);

  const summaryZero = await ctx.req('/opac/surveys/summary?sync=force');
  assert.equal(summaryZero.status, 200);
  assert.equal(summaryZero.data.total_responses, 0);
  assert.equal(summaryZero.data.overall_avg, 0);
  assert.equal(summaryZero.data.avg_ease_finding_books, 0);
  assert.equal(summaryZero.data.avg_staff_friendliness, 0);
  assert.equal(summaryZero.data.avg_room_comfort, 0);
  assert.equal(summaryZero.data.avg_collection_availability, 0);
  assert.deepEqual(summaryZero.data.role_breakdown, []);
  assert.equal((gasStore.values.Survei_Kepuasan || []).length, 1); // header only, stale rows NOT pushed back!

  // Adding a row directly in the Sheet -> Public OPAC sees 1 immediately without admin login
  gasStore.values.Survei_Kepuasan.push(['', today, 'Siswa', 4, 4, 4, 4, 'Mantap']);
  const summaryOne = await ctx.req('/opac/surveys/summary?sync=force');
  assert.equal(summaryOne.status, 200);
  assert.equal(summaryOne.data.total_responses, 1);
  assert.equal(summaryOne.data.overall_avg, 4);

  // Clearing all data rows (plus leaving a blank whitespace row) -> Public OPAC returns 0 again
  gasStore.values.Survei_Kepuasan = [
    gasStore.values.Survei_Kepuasan[0],
    ['', '', '', '', '', '', '', '   '],
  ];
  const profileCleared = await ctx.req('/opac/profile?sync=force');
  assert.equal(profileCleared.status, 200);
  assert.equal(profileCleared.data.stats.total_surveys, 0);

  const summaryCleared = await ctx.req('/opac/surveys/summary?sync=force');
  assert.equal(summaryCleared.status, 200);
  assert.equal(summaryCleared.data.total_responses, 0);
  assert.equal(summaryCleared.data.overall_avg, 0);
});

test('Stock Opname Timed Auto-Sync Pause (5-60 min), Auto-Resume on Timer Expiry & Auto-Sync on Completion/Finalize', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-so-pause-sync-test/exec';
  let pushCallCount = 0;
  let pullCallCount = 0;
  let lastAutoSyncFlagFromGas: boolean | null = null;
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_so_pause_001',
    title: 'SIPUS Stock Opname Pause Test',
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'set_auto_sync') {
      lastAutoSyncFlagFromGas = Boolean(payload.enabled);
      return new Response(
        JSON.stringify({ ok: true, autoSyncOnChange: lastAutoSyncFlagFromGas }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'pull') {
      pullCallCount += 1;
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    pushCallCount += 1;
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        triggersInstalled: true,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  // 1) Setup Super Admin + Petugas user
  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminsop', full_name: 'Kepala Perpus', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  const petugasCreate = await ctx.req('/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'petugas_so',
      full_name: 'Petugas Pelaksana',
      role: 'PETUGAS',
      password: 'PasswordKuat123',
    },
  });
  assert.equal(petugasCreate.status, 201);

  const petugasLogin = await ctx.req('/auth/login', {
    method: 'POST',
    body: { username: 'petugas_so', password: 'PasswordKuat123' },
  });
  assert.equal(petugasLogin.status, 200);
  const petugasToken = petugasLogin.data.token as string;

  // Seed catalog items
  const master = await ctx.req('/master/all', { token: adminToken });
  const rackId = master.data.racks[0].id as number;
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Sejarah Kebudayaan Islam',
      author: 'Dr. Badri Yatim',
      ddc_class: '297.9',
      copies: [
        { accession_number: 'PAUSE-SO-01', rack_id: rackId },
        { accession_number: 'PAUSE-SO-02', rack_id: rackId },
      ],
    },
  });

  // Connect Apps Script
  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);
  assert.equal(conn.data.autoSync, true);

  // 2) Timed pause (5..60 min) MUST be rejected when NO Stock Opname session is currently active
  const rejectNoOpnamePause = await ctx.req('/sheets/auto-sync', {
    method: 'POST',
    token: petugasToken,
    body: { enabled: false, durationMinutes: 15, reason: 'stock_opname' },
  });
  assert.equal(rejectNoOpnamePause.status, 400);

  // 3) Start Stock Opname with auto_sync_pause_minutes: 20 -> automatically pauses Auto-Sync
  const pushCountBeforePause = pushCallCount;
  const soStartRes = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: petugasToken,
    body: {
      scope_type: 'ALL',
      ba_number: '020/PERPUS-BA/2026',
      academic_year: '2026/2027',
      team_members: 'Petugas Pelaksana',
      auto_sync_pause_minutes: 20,
    },
  });
  assert.equal(soStartRes.status, 201);
  const opnameId = soStartRes.data.id as number;
  assert.equal(soStartRes.data.sheetsStatus.autoSync, false);
  assert.equal(soStartRes.data.sheetsStatus.autoSyncPaused, true);
  assert.equal(soStartRes.data.sheetsStatus.autoSyncPauseDurationMinutes, 20);

  // While Stock Opname is BERJALAN, all preset pause durations (5, 10, 15, 20, 30, 60 min) work including for PETUGAS role
  for (const mins of [5, 10, 15, 20, 30, 60]) {
    const pauseRes = await ctx.req('/sheets/auto-sync', {
      method: 'POST',
      token: petugasToken,
      body: { enabled: false, durationMinutes: mins, reason: 'stock_opname' },
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.autoSync, false);
    assert.equal(pauseRes.data.autoSyncPaused, true);
    assert.equal(pauseRes.data.autoSyncPauseDurationMinutes, mins);
    assert.ok(pauseRes.data.autoSyncPauseRemainingSeconds > (mins - 1) * 60);
    assert.equal(lastAutoSyncFlagFromGas, false);
  }

  // Invalid pause duration (> 240) rejected
  const badPause = await ctx.req('/sheets/auto-sync', {
    method: 'POST',
    token: petugasToken,
    body: { enabled: false, durationMinutes: 300 },
  });
  assert.equal(badPause.status, 400);

  // While paused, scanning books saves locally in SQLite and marks dirty='1', WITHOUT pushing to Spreadsheet!
  const scanPausedRes = await ctx.req(`/stock-opnames/${opnameId}/scan`, {
    method: 'POST',
    token: petugasToken,
    body: {
      code: 'PAUSE-SO-01',
      finding: 'RUSAK_RINGAN',
      physical_damage_detail: 'Sampul lepas saat opname',
      follow_up_plan: 'Lem & lakban ulang',
    },
  });
  assert.equal(scanPausedRes.status, 200);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(pushCallCount, pushCountBeforePause, 'Spreadsheet must NOT be pushed while Auto-Sync is paused');

  const statusWhilePaused = await ctx.req('/sheets/status', { token: petugasToken });
  assert.equal(statusWhilePaused.data.autoSync, false);
  assert.equal(statusWhilePaused.data.dirty, true);

  // While paused, GAS webhooks (1-min scheduled / onEdit) and automatic client sync-auto MUST be blocked!
  const pullCountBeforePauseChecks = pullCallCount;
  const webhookToken = (
    ctx.db.prepare("SELECT value FROM library_settings WHERE key = 'google_apps_script_token'").get() as {
      value: string;
    }
  ).value;

  const webhookScheduledRes = await ctx.req('/sheets/webhook', {
    method: 'POST',
    body: { token: webhookToken, action: 'sync', changedSheet: 'SCHEDULED' },
  });
  assert.equal(webhookScheduledRes.status, 200);
  assert.equal(webhookScheduledRes.data.ok, true);
  assert.equal(webhookScheduledRes.data.skipped, true);
  assert.equal(webhookScheduledRes.data.paused, true);

  const webhookEditRes = await ctx.req('/sheets/webhook', {
    method: 'POST',
    body: { token: webhookToken, action: 'sync', changedSheet: 'Eksemplar' },
  });
  assert.equal(webhookEditRes.status, 200);
  assert.equal(webhookEditRes.data.skipped, true);
  assert.equal(webhookEditRes.data.paused, true);

  const autoSyncWhilePausedRes = await ctx.req('/sheets/sync-auto', {
    method: 'POST',
    token: petugasToken,
    body: { manual: false },
  });
  assert.equal(autoSyncWhilePausedRes.status, 200);
  assert.equal(autoSyncWhilePausedRes.data.mode, 'none');
  assert.equal(autoSyncWhilePausedRes.data.skipped, true);
  assert.equal(autoSyncWhilePausedRes.data.paused, true);

  assert.equal(pullCallCount, pullCountBeforePauseChecks, 'No GAS pull may run while paused');
  assert.equal(pushCallCount, pushCountBeforePause, 'No GAS push may run while paused');

  // 4) Autonomous timer expiration WITHOUT pressing any button -> server timer auto-resumes & pushes to Google Sheets!
  const soonIso = new Date(Date.now() + 80).toISOString();
  ctx.db.prepare("UPDATE library_settings SET value = ? WHERE key = 'google_sheets_auto_sync_paused_until'").run(soonIso);
  scheduleTimedAutoSyncResume(ctx.db, Date.now() + 80, 'auto-resume');
  await new Promise((r) => setTimeout(r, 260));

  assert.ok(pushCallCount > pushCountBeforePause, 'Server timer must autonomously push to Sheets upon duration end');
  assert.equal(lastAutoSyncFlagFromGas, true);
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => String(r[1]).startsWith('SO-')));
  assert.ok((gasStore.values.Daftar_Buku_Rusak || []).some((r) => String(r[3]).includes('PAUSE-SO-01')));

  const statusAfterAutoExpiry = getSheetsIntegrationStatus(ctx.db);
  assert.equal(statusAfterAutoExpiry.autoSync, true);
  assert.equal(statusAfterAutoExpiry.autoSyncPaused, false);

  // 5) Pause again during active Stock Opname, record missing item, then Finalize (Sahkan Berita Acara F-09) ->
  //    automatically resumes Auto-Sync AND syncs Stock Opname + Daftar_Buku_Hilang + Eksemplar immediately!
  await ctx.req('/sheets/auto-sync', {
    method: 'POST',
    token: petugasToken,
    body: { enabled: false, durationMinutes: 30, reason: 'stock_opname' },
  });
  const detail = await ctx.req(`/stock-opnames/${opnameId}`, { token: petugasToken });
  const item2 = detail.data.items.find((i: any) => i.accession_number_snapshot === 'PAUSE-SO-02');
  await ctx.req(`/stock-opnames/${opnameId}/items/${item2.id}`, {
    method: 'PATCH',
    token: petugasToken,
    body: { finding: 'TIDAK_DITEMUKAN', follow_up_plan: 'Cek ulang rak sejarah' },
  });

  const finalizeRes = await ctx.req(`/stock-opnames/${opnameId}/finalize`, {
    method: 'POST',
    token: adminToken,
    body: {
      discrepancy_notes: '1 rusak ringan dan 1 tidak ditemukan.',
      recommendations: 'Perbaikan dan pelacakan koleksi.',
      sync_to_catalog: true,
    },
  });
  assert.equal(finalizeRes.status, 200);
  assert.equal(finalizeRes.data.ok, true);
  assert.equal(finalizeRes.data.sheetsStatus.autoSync, true);
  assert.equal(finalizeRes.data.sheetsStatus.autoSyncPaused, false);
  assert.equal(finalizeRes.data.sheetsSync.synced, true);
  assert.equal(lastAutoSyncFlagFromGas, true);
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => String(r[1]).startsWith('SO-') && String(r[14]) === 'DISAHKAN'));
  assert.ok((gasStore.values.Rekap_Stock_Opname || []).some((r) => String(r[0]).startsWith('SO-')));
  assert.ok((gasStore.values.Daftar_Buku_Rusak || []).some((r) => String(r[3]).includes('PAUSE-SO-01')));
  assert.ok((gasStore.values.Daftar_Buku_Hilang || []).some((r) => String(r[3]).includes('PAUSE-SO-02')));

  const copy1Row = (gasStore.values.Eksemplar || []).find((r) => r[2] === 'PAUSE-SO-01');
  const copy2Row = (gasStore.values.Eksemplar || []).find((r) => r[2] === 'PAUSE-SO-02');
  assert.ok(copy1Row && copy2Row);
  assert.equal(copy1Row[8], 'RUSAK_RINGAN');
  assert.equal(copy1Row[9], 'PERBAIKAN');
  assert.equal(copy2Row[8], 'HILANG');
  assert.equal(copy2Row[9], 'HILANG');

  // 6) Once Stock Opname is finalized (no BERJALAN session), timed pause is rejected (400) again
  const rejectAfterFinish = await ctx.req('/sheets/auto-sync', {
    method: 'POST',
    token: petugasToken,
    body: { enabled: false, durationMinutes: 10, reason: 'stock_opname' },
  });
  assert.equal(rejectAfterFinish.status, 400);

  // 7) Deleting the active Stock Opname session while paused also autonomously re-enables Auto-Sync & syncs
  const soTempRes = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: { scope_type: 'ALL', team_members: 'Sesi Batal', auto_sync_pause_minutes: 10 },
  });
  assert.equal(soTempRes.status, 201);
  assert.equal(soTempRes.data.sheetsStatus.autoSync, false);

  const delTempRes = await ctx.req(`/stock-opnames/${soTempRes.data.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delTempRes.status, 200);
  assert.equal(delTempRes.data.sheetsStatus.autoSync, true);
  assert.equal(delTempRes.data.sheetsStatus.autoSyncPaused, false);
});

test('27. Transient "Service Spreadsheets failed" Auto-Retry Recovery & Concurrent Sync Coalescing', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const gasUrl = 'https://script.google.com/macros/s/AKfycbRetrySheetsService123/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
    pullCalls: number;
    pushCalls: number;
    failNextPullWithSpreadsheetsError: boolean;
    failNextPushWithSpreadsheetsError: boolean;
    pullDelayMs: number;
  } = {
    spreadsheetId: '11dlJldi9dA74ULCr8JA1paZXx5VA0qG8xUQql8EePso',
    title: 'SIPUS ALBASHIROH',
    values: {},
    pullCalls: 0,
    pushCalls: 0,
    failNextPullWithSpreadsheetsError: false,
    failNextPushWithSpreadsheetsError: false,
    pullDelayMs: 0,
  };

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith(gasUrl)) {
      return origFetch(input, init);
    }
    const payload = JSON.parse(String(init?.body || '{}'));
    if (payload.action === 'pull') {
      gasStore.pullCalls += 1;
      if (gasStore.pullDelayMs > 0) {
        await new Promise((r) => setTimeout(r, gasStore.pullDelayMs));
      }
      if (gasStore.failNextPullWithSpreadsheetsError) {
        gasStore.failNextPullWithSpreadsheetsError = false;
        return new Response(
          JSON.stringify({
            ok: false,
            error: `Service Spreadsheets failed while accessing document with ID ${gasStore.spreadsheetId}.`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const tabs: string[] = payload.tabs || Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'push') {
      gasStore.pushCalls += 1;
      if (gasStore.failNextPushWithSpreadsheetsError) {
        gasStore.failNextPushWithSpreadsheetsError = false;
        return new Response(
          JSON.stringify({
            ok: false,
            error: `Service Spreadsheets failed while accessing document with ID ${gasStore.spreadsheetId}.`,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const data = payload.data || {};
      for (const [tab, rows] of Object.entries(data)) {
        gasStore.values[tab] = rows as unknown[][];
      }
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true, triggersInstalled: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminretry', full_name: 'Admin Retry', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify Code.gs template includes Spreadsheet retry wrapper
  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  assert.equal(tplRes.status, 200);
  assert.ok(String(tplRes.data.scriptCode).includes('withSpreadsheetRetry_'));

  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // 1) Simulate transient "Service Spreadsheets failed" on BOTH pull and push during a mutation
  gasStore.failNextPullWithSpreadsheetsError = true;
  gasStore.failNextPushWithSpreadsheetsError = true;

  const rackRes = await ctx.req('/master/racks', {
    method: 'POST',
    token: adminToken,
    body: { code: 'R-RETRY', name: 'Rak Uji Retry', location_detail: 'Lantai 1' },
  });
  assert.equal(rackRes.status, 201);
  assert.equal(rackRes.data.sheetsSync.synced, true);
  assert.ok((gasStore.values.Master_Kelas_Rak_Kategori || []).some((r) => r[0] === 'RAK' && r[1] === 'R-RETRY'));

  const stAfterRetry = await ctx.req('/sheets/status', { token: adminToken });
  assert.equal(stAfterRetry.status, 200);
  assert.equal(stAfterRetry.data.lastError, '');
  assert.equal(stAfterRetry.data.dirty, false);

  // 2) Concurrent idle sync-auto calls coalesce into a single GAS pull instead of stacking duplicate pulls
  const pullsBeforeCoalesce = gasStore.pullCalls;
  gasStore.pullDelayMs = 100;
  const [c1, c2, c3] = await Promise.all([
    ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken }),
    ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken }),
    ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken }),
  ]);
  gasStore.pullDelayMs = 0;
  assert.equal(c1.status, 200);
  assert.equal(c2.status, 200);
  assert.equal(c3.status, 200);
  assert.equal(gasStore.pullCalls - pullsBeforeCoalesce, 1, '3 concurrent idle syncs must coalesce to 1 GAS pull');
});

test('28. Permanent Stock Opname History, Sheets Restoration, Sesi Terupdate Promotion & Manual Delete Only', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const gasUrl = 'https://script.google.com/macros/s/AKfycbPermHistoryStockOpname28/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_so_perm_028',
    title: 'SIPUS Permanent SO History',
    values: {},
  };

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith(gasUrl)) {
      return origFetch(input, init);
    }
    const payload = JSON.parse(String(init?.body || '{}'));
    if (payload.action === 'pull') {
      const tabs: string[] = payload.tabs || Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'push') {
      const data = payload.data || {};
      for (const [tab, rows] of Object.entries(data)) {
        gasStore.values[tab] = rows as unknown[][];
      }
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true, triggersInstalled: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  // 1) Setup Admin & Petugas + Catalog
  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminperm', full_name: 'Kepala Perpus', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  await ctx.req('/users', {
    method: 'POST',
    token: adminToken,
    body: { username: 'petugas_perm', full_name: 'Petugas Perpus', role: 'PETUGAS', password: 'PasswordKuat123' },
  });
  const petugasLogin = await ctx.req('/auth/login', {
    method: 'POST',
    body: { username: 'petugas_perm', password: 'PasswordKuat123' },
  });
  assert.equal(petugasLogin.status, 200);
  const petugasToken = petugasLogin.data.token as string;

  const master = await ctx.req('/master/all', { token: adminToken });
  const rackId = master.data.racks[0].id as number;
  const titleRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Fiqih Sunnah Lengkap',
      author: 'Sayyid Sabiq',
      ddc_class: '297.3',
      copies: [
        { accession_number: 'PERM-SO-01', rack_id: rackId },
        { accession_number: 'PERM-SO-02', rack_id: rackId },
      ],
    },
  });
  assert.equal(titleRes.status, 201);
  const titleId = titleRes.data.id as number;

  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // 2) Create Session 1, mark PERM-SO-01 RUSAK_RINGAN and finalize it
  const so1 = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: petugasToken,
    body: { opname_date: '2026-09-10', scope_type: 'ALL', ba_number: 'BA-01/2026', team_members: 'Tim Satu' },
  });
  assert.equal(so1.status, 201);
  const so1Id = so1.data.id as number;
  const so1Code = so1.data.opnameCode as string;

  await ctx.req(`/stock-opnames/${so1Id}/scan`, {
    method: 'POST',
    token: petugasToken,
    body: { code: 'PERM-SO-01', finding: 'RUSAK_RINGAN', physical_damage_detail: 'Jilid renggang' },
  });
  const fin1 = await ctx.req(`/stock-opnames/${so1Id}/finalize`, {
    method: 'POST',
    token: adminToken,
    body: { discrepancy_notes: 'Arsip Sesi 1', recommendations: 'Perbaiki jilid', sync_to_catalog: false },
  });
  assert.equal(fin1.status, 200);

  // Wait a tiny bit so Session 2 has a strictly newer updated_at
  await new Promise((r) => setTimeout(r, 25));

  // 3) Create Session 2 later -> Session 1 MUST stay in history while Session 2 becomes latest (Terupdate)
  const so2 = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: petugasToken,
    body: { opname_date: '2026-10-15', scope_type: 'ALL', ba_number: 'BA-02/2026', team_members: 'Tim Dua' },
  });
  assert.equal(so2.status, 201);
  const so2Id = so2.data.id as number;
  const so2Code = so2.data.opnameCode as string;

  await ctx.req(`/stock-opnames/${so2Id}/scan`, {
    method: 'POST',
    token: petugasToken,
    body: { code: 'PERM-SO-02', finding: 'TIDAK_DITEMUKAN', follow_up_plan: 'Cek rak agama' },
  });
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });

  const listBoth = await ctx.req('/stock-opnames', { token: petugasToken });
  assert.equal(listBoth.status, 200);
  assert.equal(listBoth.data.stock_opnames.length, 2);
  assert.equal(listBoth.data.stock_opnames[0].id, so2Id);
  assert.equal(listBoth.data.stock_opnames[0].is_latest, true);
  assert.equal(listBoth.data.stock_opnames[1].id, so1Id);
  assert.equal(listBoth.data.stock_opnames[1].is_latest, false);

  // Verify Session 1 remains printable anytime (detail + items intact)
  const detailSo1 = await ctx.req(`/stock-opnames/${so1Id}`, { token: petugasToken });
  assert.equal(detailSo1.status, 200);
  assert.equal(detailSo1.data.damaged_items.length, 1);
  assert.equal(detailSo1.data.stock_opname.status, 'DISAHKAN');
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => r[1] === so1Code));
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => r[1] === so2Code));
  assert.ok((gasStore.values.Rekap_Stock_Opname || []).some((r) => r[0] === so2Code));

  // 4) Even if Stock_Opname rows are cleared in Google Sheets, pulling MUST NOT auto-delete local Stock Opname sessions!
  gasStore.values.Stock_Opname = [gasStore.values.Stock_Opname[0]];
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });

  const listAfterSheetWipe = await ctx.req('/stock-opnames', { token: adminToken });
  assert.equal(listAfterSheetWipe.data.stock_opnames.length, 2, 'Stock Opname history must NEVER auto-delete on sync');
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => r[1] === so1Code), 'Sync pushes preserved history back');
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => r[1] === so2Code));

  // 5) Promote Session 1 as Sesi Terupdate via POST /stock-opnames/:id/set-latest -> switches active latest in UI & Sheets
  await new Promise((r) => setTimeout(r, 25));
  const promoteSo1 = await ctx.req(`/stock-opnames/${so1Id}/set-latest`, {
    method: 'POST',
    token: petugasToken,
    body: { refresh_from_catalog: false },
  });
  assert.equal(promoteSo1.status, 200);
  assert.equal(promoteSo1.data.stock_opname.is_latest, true);
  assert.ok((gasStore.values.Rekap_Stock_Opname || []).some((r) => r[0] === so1Code));
  assert.ok((gasStore.values.Daftar_Buku_Rusak || []).some((r) => String(r[1]) === so1Code && String(r[3]) === 'PERM-SO-01'));

  // 6) Add a 3rd copy to catalog, then refresh Session 2 from catalog & make it Terupdate again
  await new Promise((r) => setTimeout(r, 25));
  const addCopyRes = await ctx.req('/catalog/copies', {
    method: 'POST',
    token: adminToken,
    body: { title_id: titleId, accession_number: 'PERM-SO-03', rack_id: rackId },
  });
  assert.equal(addCopyRes.status, 201);

  const refreshSo2 = await ctx.req(`/stock-opnames/${so2Id}/set-latest`, {
    method: 'POST',
    token: petugasToken,
    body: { refresh_from_catalog: true },
  });
  assert.equal(refreshSo2.status, 200);
  assert.equal(refreshSo2.data.addedCount, 1);
  assert.equal(refreshSo2.data.stock_opname.total_expected, 3);
  assert.equal(refreshSo2.data.stock_opname.is_latest, true);
  assert.ok((gasStore.values.Rekap_Stock_Opname || []).some((r) => r[0] === so2Code));
  assert.ok((gasStore.values.Daftar_Buku_Hilang || []).some((r) => String(r[1]) === so2Code && String(r[3]) === 'PERM-SO-02'));

  // 7) Cold-start / fresh DB pull from Sheets restores saved Stock_Opname history & Daftar_Buku_Hilang items
  ctx.db.prepare('DELETE FROM stock_opnames').run();
  ctx.db.prepare("DELETE FROM library_settings WHERE key IN ('google_sheets_last_baseline', 'google_sheets_row_hashes')").run();
  const coldPull = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'pull' },
  });
  assert.equal(coldPull.status, 200, JSON.stringify(coldPull.data));
  const restoredList = await ctx.req('/stock-opnames', { token: adminToken });
  assert.equal(restoredList.data.stock_opnames.length, 2);
  const restoredSo2 = restoredList.data.stock_opnames.find((s: any) => s.opname_code === so2Code);
  assert.ok(restoredSo2);
  const restoredSo2Detail = await ctx.req(`/stock-opnames/${restoredSo2.id}`, { token: adminToken });
  assert.equal(restoredSo2Detail.data.missing_items.length, 1);
  assert.equal(restoredSo2Detail.data.missing_items[0].accession_number_snapshot, 'PERM-SO-02');

  // 8) Manual deletion via Hapus Sesi works for Petugas & removes only the chosen session
  const restoredSo1 = restoredList.data.stock_opnames.find((s: any) => s.opname_code === so1Code);
  const delSo1 = await ctx.req(`/stock-opnames/${restoredSo1.id}`, {
    method: 'DELETE',
    token: petugasToken,
  });
  assert.equal(delSo1.status, 200);
  const afterManualDelete = await ctx.req('/stock-opnames', { token: adminToken });
  assert.equal(afterManualDelete.data.stock_opnames.length, 1);
  assert.equal(afterManualDelete.data.stock_opnames[0].opname_code, so2Code);
  assert.ok(!(gasStore.values.Stock_Opname || []).some((r) => r[1] === so1Code));
});

test('29. Deleted Stock Opname Sessions Never Resurrect Across Pull, Paused Sync, Missing Baseline, or Second Container', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const gasUrl = 'https://script.google.com/macros/s/AKfycbNoResurrectSO29/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_so_no_resurrect_029',
    title: 'SIPUS SO Tombstone Test',
    values: {},
  };

  let blockPush = false;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith(gasUrl)) {
      return origFetch(input, init);
    }
    const payload = JSON.parse(String(init?.body || '{}'));
    if (payload.action === 'pull') {
      const tabs: string[] = payload.tabs || Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'push') {
      if (blockPush) {
        return new Response(
          JSON.stringify({ ok: false, error: 'Simulated temporary push failure' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const data = payload.data || {};
      for (const [tab, rows] of Object.entries(data)) {
        gasStore.values[tab] = rows as unknown[][];
      }
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          triggersInstalled: true,
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true, triggersInstalled: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admindel29', full_name: 'Admin Tombstone', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  const master = await ctx.req('/master/all', { token: adminToken });
  const rackId = master.data.racks[0].id as number;
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Tafsir Al-Misbah',
      author: 'Quraish Shihab',
      ddc_class: '297.1',
      copies: [{ accession_number: 'NR-001', rack_id: rackId }],
    },
  });

  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // 1) Create Session A, sync to Sheets, wipe baseline + mutate Sheet externally, then DELETE Session A
  const soA = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: { opname_date: '2026-10-01', scope_type: 'ALL', ba_number: 'BA-A/2026' },
  });
  assert.equal(soA.status, 201);
  const soAId = soA.data.id as number;
  const soACode = soA.data.opnameCode as string;

  await ctx.req(`/stock-opnames/${soAId}/scan`, {
    method: 'POST',
    token: adminToken,
    body: { code: 'NR-001', finding: 'TIDAK_DITEMUKAN', follow_up_plan: 'Cari lagi' },
  });
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => r[1] === soACode));

  // Simulate missing baseSnapshot AND external Sheet change right before clicking Delete
  ctx.db.prepare("DELETE FROM library_settings WHERE key IN ('google_sheets_last_baseline', 'google_sheets_last_pull_hash')").run();
  const prof = gasStore.values.Pengaturan_Profil || [];
  const jamRow = prof.find((r) => r[0] === 'jam_layanan');
  if (jamRow) jamRow[1] = 'Senin-Jumat 07.00-15.00';

  const delA = await ctx.req(`/stock-opnames/${soAId}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delA.status, 200);
  const afterDelA = await ctx.req('/stock-opnames', { token: adminToken });
  assert.equal(afterDelA.data.stock_opnames.length, 0, 'Session A must stay deleted even without baseline + sheetChanged');
  assert.ok(!(gasStore.values.Stock_Opname || []).some((r) => r[1] === soACode));

  // 2) Create Session B & Session C (pausing auto-sync), delete Session B while push is blocked, then pull while Sheet still holds B
  const soB = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: { opname_date: '2026-10-02', scope_type: 'ALL', ba_number: 'BA-B/2026' },
  });
  assert.equal(soB.status, 201);
  const soBId = soB.data.id as number;
  const soBCode = soB.data.opnameCode as string;

  const soC = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: { opname_date: '2026-10-03', scope_type: 'ALL', ba_number: 'BA-C/2026', auto_sync_pause_minutes: 15 },
  });
  assert.equal(soC.status, 201);
  const soCCode = soC.data.opnameCode as string;

  // Manually force a push while paused so Sheet has both B and C
  const manualPush = await ctx.req('/sheets/push', { method: 'POST', token: adminToken });
  assert.equal(manualPush.status, 200);
  assert.ok((gasStore.values.Stock_Opname || []).some((r) => r[1] === soBCode));

  // Block push temporarily and delete B while C is still BERJALAN (paused)
  blockPush = true;
  const delB = await ctx.req(`/stock-opnames/${soBId}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delB.status, 200);

  // Even while Sheet STILL contains B and we pull, B MUST NOT resurrect!
  ctx.db.prepare("DELETE FROM library_settings WHERE key = 'google_sheets_last_pull_hash'").run();
  const pullWhileBlocked = await ctx.req('/sheets/pull', { method: 'POST', token: adminToken });
  assert.equal(pullWhileBlocked.status, 200);
  const listAfterPull = await ctx.req('/stock-opnames', { token: adminToken });
  assert.equal(listAfterPull.data.stock_opnames.length, 1);
  assert.equal(listAfterPull.data.stock_opnames[0].opname_code, soCCode);

  // Unblock push & run sync-auto (manual): Sheet is cleaned of B and tombstone persists in Pengaturan_Profil
  blockPush = false;
  const syncClean = await ctx.req('/sheets/sync-auto', {
    method: 'POST',
    token: adminToken,
    body: { manual: true },
  });
  assert.equal(syncClean.status, 200);
  assert.ok(!(gasStore.values.Stock_Opname || []).some((r) => r[1] === soBCode));
  const tombstoneRow = (gasStore.values.Pengaturan_Profil || []).find((r) => r[0] === 'stock_opname_deleted_codes');
  assert.ok(tombstoneRow && String(tombstoneRow[1]).includes(soBCode));

  // 3) Simulate a stale warm container DB that still had Session B locally & pulls from Sheet -> tombstone removes B locally instead of pushing it back
  ctx.db
    .prepare(
      `INSERT INTO stock_opnames (
         opname_code, opname_date, scope_type, scope_value, scope_label, ba_number, academic_year,
         headmaster_name, head_library_name, executor_name, team_members, status, created_by
       ) VALUES (?, '2026-10-02', 'ALL', '', 'Seluruh Koleksi', 'BA-B/2026', '2026/2027', '-', '-', '-', '-', 'BERJALAN', 'stale')`
    )
    .run(soBCode);
  // Stale container clears last_pull_hash & dirty flag and also receives stale Stock_Opname row
  ctx.db.prepare("UPDATE library_settings SET value = '' WHERE key IN ('google_sheets_last_pull_hash', 'stock_opname_deleted_codes')").run();
  ctx.db.prepare("UPDATE library_settings SET value = '0' WHERE key = 'google_sheets_dirty'").run();

  const warmContainerSync = await ctx.req('/sheets/pull', { method: 'POST', token: adminToken });
  assert.equal(warmContainerSync.status, 200);
  const afterWarmSync = await ctx.req('/stock-opnames', { token: adminToken });
  assert.equal(afterWarmSync.data.stock_opnames.length, 1);
  assert.equal(afterWarmSync.data.stock_opnames[0].opname_code, soCCode);
  assert.ok(!(gasStore.values.Stock_Opname || []).some((r) => r[1] === soBCode));
});

test('Fast Sync Optimization: Partial-Tab Push, Raw-Hash Delta Pull, & Inline Auto-Sync Resume', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const cryptoMod = await import('node:crypto');

  const gasUrl = 'https://script.google.com/macros/s/sipus-fast-sync-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
    autoSyncOnChange: boolean;
  } = {
    spreadsheetId: 'sheet_fast_001',
    title: 'SIPUS Fast Sync Test',
    values: {},
    autoSyncOnChange: true,
  };

  const pushedTabBatches: string[][] = [];
  const pullKnownHashCounts: number[] = [];
  const pullUnchangedReturnedCounts: number[] = [];
  const actionLog: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith(gasUrl)) {
      return origFetch(input, init);
    }
    const payload = JSON.parse(String(init?.body || '{}'));
    actionLog.push(String(payload.action || 'push'));

    if (payload.action === 'set_auto_sync') {
      gasStore.autoSyncOnChange = payload.enabled !== false;
      return new Response(
        JSON.stringify({
          ok: true,
          autoSyncOnChange: gasStore.autoSyncOnChange,
          triggersInstalled: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      const knownRawHashes: Record<string, string> =
        payload.knownRawHashes && typeof payload.knownRawHashes === 'object' ? payload.knownRawHashes : {};
      pullKnownHashCounts.push(Object.keys(knownRawHashes).length);

      let unchangedCount = 0;
      const valueRanges = tabs.map((tab) => {
        const rows = gasStore.values[tab] || [];
        const rawHash = cryptoMod.createHash('sha256').update(JSON.stringify(rows), 'utf8').digest('hex');
        if (knownRawHashes[tab] && knownRawHashes[tab] === rawHash) {
          unchangedCount++;
          return { range: `${tab}!A1`, unchanged: true, rawHash };
        }
        return { range: `${tab}!A:ZZ`, values: rows, rawHash };
      });
      pullUnchangedReturnedCounts.push(unchangedCount);

      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          autoSyncOnChange: gasStore.autoSyncOnChange,
          triggersInstalled: true,
          valueRanges,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const data = payload.data || {};
    const pushedKeys = Object.keys(data);
    pushedTabBatches.push(pushedKeys);
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    if (payload.enableAutoSyncOnChange === true) {
      gasStore.autoSyncOnChange = true;
    }

    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        autoSyncOnChange: gasStore.autoSyncOnChange,
        triggersInstalled: true,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminfast30', full_name: 'Admin Fast Sync', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify generated Apps Script template contains delta & batch optimizations
  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  assert.equal(tplRes.status, 200);
  const codeGs = String(tplRes.data.scriptCode || '');
  assert.ok(codeGs.includes('knownRawHashes'), 'Code.gs should support knownRawHashes delta pull');
  assert.ok(codeGs.includes('SIPUS_TRIG_OK'), 'Code.gs should cache trigger verification');
  assert.ok(codeGs.includes('setProperties(propUpdates'), 'Code.gs should batch script property updates');
  assert.ok(codeGs.includes('enableAutoSyncOnChange'), 'Code.gs should support inline auto-sync re-enable');

  const master = await ctx.req('/master/all', { token: adminToken });
  const rackId = master.data.racks[0].id as number;
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Matematika Cepat',
      author: 'Budi Santoso',
      ddc_class: '510',
      copies: [{ accession_number: 'FST-001', rack_id: rackId }],
    },
  });

  // Connect pushes all 18 tabs initially
  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);
  assert.equal(pushedTabBatches[0].length, 18);

  // Warm raw hash cache via an initial sync-auto check (1 pull, 0 unchanged cached yet -> caches all 18 raw hashes)
  pushedTabBatches.length = 0;
  pullKnownHashCounts.length = 0;
  pullUnchangedReturnedCounts.length = 0;

  const warmPull = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(warmPull.status, 200);
  assert.equal(pullKnownHashCounts[0], 0);
  assert.equal(pushedTabBatches.length, 0);

  // Subsequent sync-auto pull with no changes uses knownRawHashes for all 18 tabs -> 18 unchanged returned!
  const cachedPull = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(cachedPull.status, 200);
  assert.equal(pullKnownHashCounts[1], 18);
  assert.equal(pullUnchangedReturnedCounts[1], 18);
  assert.equal(cachedPull.data.changed, false);

  // 1) Mutate ONLY Kunjungan locally -> push must send ONLY ['Kunjungan'], not all 18 tabs!
  pushedTabBatches.length = 0;
  const visitRes = await ctx.req('/opac/visits', {
    method: 'POST',
    body: {
      visit_type: 'INDIVIDU',
      visitor_name: 'Siti Delta Push',
      gender: 'P',
      purpose: 'Membaca',
    },
  });
  assert.equal(visitRes.status, 201);
  assert.equal(pushedTabBatches.length, 1);
  assert.deepEqual(pushedTabBatches[0], ['Kunjungan'], 'Only Kunjungan tab should be pushed');

  // 2) Mutate ONLY Pengaturan_Profil in Sheet -> pull receives 17 unchanged + 1 full tab & preserves all SQLite data
  const jamRow = (gasStore.values.Pengaturan_Profil || []).find((r) => r[0] === 'jam_layanan');
  assert.ok(jamRow);
  jamRow[1] = 'Senin-Sabtu 07.00-14.00';

  pullKnownHashCounts.length = 0;
  pullUnchangedReturnedCounts.length = 0;
  const deltaPull = await ctx.req('/sheets/pull', { method: 'POST', token: adminToken });
  assert.equal(deltaPull.status, 200);
  assert.equal(deltaPull.data.changed, true);
  assert.equal(pullKnownHashCounts[0], 17, 'Kunjungan was invalidated on push, other 17 tabs still cached');
  assert.equal(pullUnchangedReturnedCounts[0], 16, '16 unmodified cached tabs returned as unchanged: true');

  const visitsCheck = await ctx.req('/visits', { token: adminToken });
  assert.equal(visitsCheck.data.items.some((v: any) => v.visitor_name === 'Siti Delta Push'), true);
  const catCheck = await ctx.req('/catalog/titles', { token: adminToken });
  assert.equal(catCheck.data.items.some((b: any) => b.title === 'Matematika Cepat'), true);
  const settingRow = ctx.db.prepare("SELECT value FROM library_settings WHERE key = 'jam_layanan'").get() as { value: string };
  assert.equal(settingRow.value, 'Senin-Sabtu 07.00-14.00');

  // 3) Start Stock Opname with timed pause, scan copy, then finish -> inline enableAutoSyncOnChange avoids extra set_auto_sync call
  const soRes = await ctx.req('/stock-opnames', {
    method: 'POST',
    token: adminToken,
    body: { opname_date: '2026-10-15', scope_type: 'ALL', auto_sync_pause_minutes: 15 },
  });
  assert.equal(soRes.status, 201);
  const soId = soRes.data.id as number;
  assert.equal(gasStore.autoSyncOnChange, false);

  await ctx.req(`/stock-opnames/${soId}/scan`, {
    method: 'POST',
    token: adminToken,
    body: { code: 'FST-001', finding: 'SESUAI' },
  });

  actionLog.length = 0;
  pushedTabBatches.length = 0;
  const finishRes = await ctx.req(`/stock-opnames/${soId}/finalize`, {
    method: 'POST',
    token: adminToken,
    body: { discrepancy_notes: 'Selesai', recommendations: 'OK', sync_to_catalog: true },
  });
  assert.equal(finishRes.status, 200);
  assert.equal(gasStore.autoSyncOnChange, true, 'GAS autoSyncOnChange must be re-enabled inline during finish push');
  assert.equal(
    actionLog.includes('set_auto_sync'),
    false,
    'No separate set_auto_sync HTTP round-trip needed when push returns autoSyncOnChange: true'
  );
  assert.equal(pushedTabBatches.length, 1);
  assert.ok(pushedTabBatches[0].length < 18, `Expected partial tab push, got ${pushedTabBatches[0].length} tabs`);
  assert.ok(pushedTabBatches[0].includes('Stock_Opname'));
  assert.ok(pushedTabBatches[0].includes('Rekap_Stock_Opname'));
});

test('Full Catalog Export (/catalog/export): Exports ALL >205 Book Titles (including 0-copy titles) & All Copies', async (t) => {
  const ctx = await startTestServer();
  t.after(() => ctx.close());

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminexport', full_name: 'Admin Export', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Unauthenticated request must be rejected
  const unauthExport = await ctx.req('/catalog/export');
  assert.equal(unauthExport.status, 401);

  const master = await ctx.req('/master/all', { token: adminToken });
  const catId = master.data.categories[0].id as number;
  const rackId = master.data.racks[0].id as number;
  const sourceId = master.data.acquisition_sources[0].id as number;

  // Seed 212 titles (208 with 1 copy each + 4 titles with 0 copies) to exceed the old limit=200 bug
  ctx.db.exec('BEGIN IMMEDIATE');
  try {
    const insTitle = ctx.db.prepare(
      `INSERT INTO book_titles (isbn, title, author, publisher, publish_year, language, ddc_class, category_id, is_reference_only)
       VALUES (?, ?, ?, ?, ?, 'Indonesia', '000', ?, 0)`
    );
    const insCopy = ctx.db.prepare(
      `INSERT INTO book_copies (title_id, accession_number, barcode, rack_id, source_id, received_date, price, condition, status)
       VALUES (?, ?, ?, ?, ?, '2026-01-10', 25000, 'BAIK', 'TERSEDIA')`
    );
    for (let i = 1; i <= 212; i++) {
      const pad = String(i).padStart(4, '0');
      const r = insTitle.run(`978-602-00-${pad}`, `Buku Uji Ekspor ${pad}`, `Pengarang ${pad}`, 'Pustaka Uji', '2025', catId);
      const titleId = Number(r.lastInsertRowid);
      if (i <= 208) {
        insCopy.run(titleId, `EXP-${pad}`, `BC-${pad}`, rackId, sourceId);
      }
    }
    ctx.db.exec('COMMIT');
  } catch (err) {
    ctx.db.exec('ROLLBACK');
    throw err;
  }

  // Old paginated endpoint caps copies at 200 and omits 0-copy titles
  const pagedRes = await ctx.req('/catalog/copies?limit=500&page=1', { token: adminToken });
  assert.equal(pagedRes.status, 200);
  assert.equal(pagedRes.data.items.length, 200);

  // New /catalog/export returns ALL 212 titles (including the 4 with 0 copies) and ALL 208 copies
  const exportRes = await ctx.req('/catalog/export', { token: adminToken });
  assert.equal(exportRes.status, 200);
  assert.ok(exportRes.data.titles.length >= 212, `Expected >=212 titles, got ${exportRes.data.titles.length}`);
  assert.ok(exportRes.data.copies.length >= 208, `Expected >=208 copies, got ${exportRes.data.copies.length}`);

  const zeroCopyTitle = exportRes.data.titles.find((x: any) => x.title === 'Buku Uji Ekspor 0212');
  assert.ok(zeroCopyTitle, 'Title without copies must still be included in /catalog/export');
  assert.equal(zeroCopyTitle.total_copies, 0);
  assert.equal(zeroCopyTitle.available_copies, 0);

  const firstTitle = exportRes.data.titles.find((x: any) => x.title === 'Buku Uji Ekspor 0001');
  assert.ok(firstTitle);
  assert.equal(firstTitle.total_copies, 1);
  assert.equal(firstTitle.accession_numbers, 'EXP-0001');
});

test('Apps Script GAS3 Single-Round-Trip smart_push & Concurrent Conflict-Pull 3-Way Merge', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const cryptoMod = await import('node:crypto');

  const gasUrl = 'https://script.google.com/macros/s/sipus-gas3-smartpush/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_gas3_001',
    title: 'SIPUS GAS3 Smart Push',
    values: {},
  };

  const hashMatrix = (rows: unknown[][] | undefined) => {
    const clean = (rows || []).map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
    return cryptoMod.createHash('sha256').update(JSON.stringify(clean), 'utf8').digest('hex');
  };

  const actionCalls: string[] = [];
  const pushedTabBatches: string[][] = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    const action = String(payload.action || 'push');
    actionCalls.push(action);

    const buildRanges = (tabs: string[], known: Record<string, string> | null) =>
      tabs.map((tab) => {
        const rows = gasStore.values[tab] || [];
        const rawHash = hashMatrix(rows);
        if (known && known[tab] && known[tab] === rawHash) {
          return { range: `${tab}!A:ZZ`, unchanged: true, rawHash };
        }
        return { range: `${tab}!A:ZZ`, values: rows, rawHash };
      });

    if (action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: '2026.12-GAS3',
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          autoSyncOnChange: true,
          triggersInstalled: true,
          valueRanges: buildRanges(tabs, payload.knownRawHashes || null),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (action === 'smart_push') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      const known = payload.knownRawHashes && typeof payload.knownRawHashes === 'object' ? payload.knownRawHashes : {};
      const ranges = buildRanges(tabs, known);
      const allUnchanged = ranges.length > 0 && ranges.every((vr: any) => vr.unchanged === true);
      if (!allUnchanged) {
        return new Response(
          JSON.stringify({
            ok: true,
            mode: 'conflict_pull',
            schemaVersion: '2026.12-GAS3',
            spreadsheetId: gasStore.spreadsheetId,
            spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
            title: gasStore.title,
            autoSyncOnChange: true,
            triggersInstalled: true,
            valueRanges: ranges,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const data = payload.data || {};
      const keys = Object.keys(data);
      pushedTabBatches.push(keys);
      const newRawHashes: Record<string, string> = {};
      for (const [tab, rows] of Object.entries(data)) {
        const stringified = (rows as unknown[][]).map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
        gasStore.values[tab] = stringified;
        newRawHashes[tab] = hashMatrix(stringified);
      }
      return new Response(
        JSON.stringify({
          ok: true,
          mode: 'pushed',
          schemaVersion: '2026.12-GAS3',
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          autoSyncOnChange: true,
          triggersInstalled: true,
          newRawHashes,
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const data = payload.data || {};
    pushedTabBatches.push(Object.keys(data));
    const newRawHashes: Record<string, string> = {};
    for (const [tab, rows] of Object.entries(data)) {
      const stringified = (rows as unknown[][]).map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
      gasStore.values[tab] = stringified;
      newRawHashes[tab] = hashMatrix(stringified);
    }
    return new Response(
      JSON.stringify({
        ok: true,
        schemaVersion: '2026.12-GAS3',
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        autoSyncOnChange: true,
        triggersInstalled: true,
        newRawHashes,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admingas3', full_name: 'Admin GAS3', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Connect -> stores GAS3 schemaVersion + warm newRawHashes for all 18 tabs
  const conn = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(conn.status, 200);

  // Verify Code.gs template includes GAS3 smart_push & trailing blank row trimmer
  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  assert.ok(String(tplRes.data.scriptCode).includes('smart_push'));
  assert.ok(String(tplRes.data.scriptCode).includes('trimTrailingEmptyRows_'));

  // 1) Local mutation #1: create a visit -> MUST execute in ONE single smart_push HTTP call!
  actionCalls.length = 0;
  pushedTabBatches.length = 0;
  const visit1 = await ctx.req('/opac/visits', {
    method: 'POST',
    body: { visit_type: 'INDIVIDU', visitor_name: 'Andi SmartPush 1', gender: 'L', purpose: 'Membaca' },
  });
  assert.equal(visit1.status, 201);
  assert.deepEqual(actionCalls, ['smart_push'], 'Expected single smart_push call without separate pull + push');
  assert.deepEqual(pushedTabBatches[0], ['Kunjungan']);

  // 2) Local mutation #2 immediately after: newRawHashes kept rawCache warm -> STILL ONE single smart_push call!
  actionCalls.length = 0;
  pushedTabBatches.length = 0;
  const master = await ctx.req('/master/all', { token: adminToken });
  const rackId = master.data.racks[0].id as number;
  const bookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Fisika Kuantum GAS3',
      author: 'Dr. Rini',
      ddc_class: '530',
      copies: [{ accession_number: 'GAS3-001', rack_id: rackId }],
    },
  });
  assert.equal(bookRes.status, 201);
  assert.deepEqual(actionCalls, ['smart_push'], 'Second consecutive edit must also finish in 1 smart_push call');
  assert.ok(pushedTabBatches[0].includes('Judul_Koleksi'));
  assert.ok(pushedTabBatches[0].includes('Eksemplar'));

  // 3) Untouched-tab Sheet edit is preserved during fast mutation push (checks only ['Kunjungan']) and pulled on full sync-auto
  const jamRow = (gasStore.values.Pengaturan_Profil || []).find((r) => r[0] === 'jam_layanan');
  assert.ok(jamRow);
  jamRow[1] = 'Senin-Jumat 07.30-15.30';

  actionCalls.length = 0;
  pushedTabBatches.length = 0;
  const visit2 = await ctx.req('/opac/visits', {
    method: 'POST',
    body: { visit_type: 'INDIVIDU', visitor_name: 'Budi FastPush 2', gender: 'L', purpose: 'Tugas' },
  });
  assert.equal(visit2.status, 201);
  assert.equal(visit2.data.sheetsSync?.synced, true);
  assert.deepEqual(actionCalls, ['smart_push'], 'Mutation push checks only changed tabs so untouched Sheet edit does not block save');
  assert.deepEqual(pushedTabBatches[0], ['Kunjungan']);
  // Sheet's untouched Pengaturan_Profil edit MUST NOT be overwritten
  assert.equal(jamRow[1], 'Senin-Jumat 07.30-15.30');

  // Full sync-auto picks up the untouched Pengaturan_Profil Sheet edit
  const fullSync = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(fullSync.status, 200);
  const jamSetting = ctx.db.prepare("SELECT value FROM library_settings WHERE key = 'jam_layanan'").get() as { value: string };
  assert.equal(jamSetting.value, 'Senin-Jumat 07.30-15.30');

  // 4) Same-tab concurrent edit (Kunjungan edited in Sheet while App adds a new visit) -> conflict_pull -> 3-way merge!
  const andiRow = (gasStore.values.Kunjungan || []).find((r) => String(r[5]) === 'Andi SmartPush 1');
  assert.ok(andiRow);
  andiRow[8] = 'Riset Sheet';

  actionCalls.length = 0;
  pushedTabBatches.length = 0;
  const visit3 = await ctx.req('/opac/visits', {
    method: 'POST',
    body: { visit_type: 'INDIVIDU', visitor_name: 'Deni ConflictMerge 3', gender: 'L', purpose: 'Diskusi' },
  });
  assert.equal(visit3.status, 201);
  assert.deepEqual(actionCalls, ['smart_push', 'push'], 'Same-tab conflict triggers conflict_pull then pushes merged Kunjungan');

  const visitsCheck = await ctx.req('/visits', { token: adminToken });
  const andiAfter = visitsCheck.data.items.find((v: any) => v.visitor_name === 'Andi SmartPush 1');
  assert.ok(andiAfter);
  assert.equal(andiAfter.purpose, 'Riset Sheet');
  assert.equal(visitsCheck.data.items.some((v: any) => v.visitor_name === 'Deni ConflictMerge 3'), true);
  assert.ok(
    (gasStore.values.Kunjungan || []).some((r) => String(r[5]) === 'Deni ConflictMerge 3'),
    'Merged Sheet must contain App visit after conflict_pull push-back'
  );
  // Untouched Pengaturan_Profil remained preserved
  assert.equal(jamRow[1], 'Senin-Jumat 07.30-15.30');
});

test('GAS4 Row-Level Patch smart_push, Inline Borrow Sync, GAS2 Partial Pull & OAuth Selective batchClear', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const cryptoMod = await import('node:crypto');

  const gas4Url = 'https://script.google.com/macros/s/sipus-gas4-patch/exec';
  const gas2Url = 'https://script.google.com/macros/s/sipus-gas2-legacy/exec';
  const gasStore: {
    schemaVersion: string;
    spreadsheetId: string;
    title: string;
    values: Record<string, string[][]>;
  } = {
    schemaVersion: '2026.12-GAS4',
    spreadsheetId: 'sheet_gas4_001',
    title: 'SIPUS GAS4 Fast Patch',
    values: {},
  };

  const hashMatrix = (rows: unknown[][] | undefined) => {
    const clean = (rows || []).map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c))));
    return cryptoMod.createHash('sha256').update(JSON.stringify(clean), 'utf8').digest('hex');
  };

  const gasRequests: Array<Record<string, any>> = [];
  const oauthBatchClearCalls: string[][] = [];
  const oauthBatchUpdateCalls: string[][] = [];
  const oauthStore: Record<string, unknown[][]> = {};
  const oauthSheetId = 'oauth_skip_clear_001';

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('https://script.google.com/')) {
      const payload = init?.body ? JSON.parse(String(init.body)) : {};
      gasRequests.push(payload);
      const action = String(payload.action || 'push');
      const isGas4 = gasStore.schemaVersion === '2026.12-GAS4';

      const buildRanges = (tabs: string[], known: Record<string, string> | null) =>
        tabs.map((tab) => {
          const rows = gasStore.values[tab] || [];
          const rawHash = hashMatrix(rows);
          if (known && known[tab] && known[tab] === rawHash) {
            return { range: `${tab}!A:ZZ`, unchanged: true, rawHash };
          }
          return { range: `${tab}!A:ZZ`, values: rows, rawHash };
        });

      if (action === 'pull') {
        const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
        return new Response(
          JSON.stringify({
            ok: true,
            schemaVersion: gasStore.schemaVersion,
            spreadsheetId: gasStore.spreadsheetId,
            spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
            title: gasStore.title,
            autoSyncOnChange: true,
            triggersInstalled: true,
            valueRanges: buildRanges(tabs, payload.knownRawHashes || null),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (action === 'smart_push') {
        assert.ok(isGas4, 'smart_push should only be sent to GAS3/GAS4');
        const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : [];
        const known = payload.knownRawHashes || {};
        const ranges = buildRanges(tabs, known);
        const allUnchanged = ranges.length > 0 && ranges.every((vr: any) => vr.unchanged === true);
        if (!allUnchanged) {
          return new Response(
            JSON.stringify({
              ok: true,
              mode: 'conflict_pull',
              schemaVersion: gasStore.schemaVersion,
              autoSyncOnChange: true,
              triggersInstalled: true,
              valueRanges: ranges,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const newRawHashes: Record<string, string> = {};
        const patches = payload.patches || {};
        for (const [tab, patch] of Object.entries<any>(patches)) {
          const cur = (gasStore.values[tab] || []).slice(0);
          assert.equal(cur.length, patch.prevRows);
          for (const chunk of patch.ranges) {
            for (let i = 0; i < chunk.rows.length; i++) {
              cur[chunk.startRow - 1 + i] = chunk.rows[i].map((c: unknown) => (c == null ? '' : String(c)));
            }
          }
          const next = cur.slice(0, patch.totalRows);
          gasStore.values[tab] = next;
          newRawHashes[tab] = hashMatrix(next);
        }
        const data = payload.data || {};
        for (const [tab, rows] of Object.entries<any>(data)) {
          const stringified = (rows as unknown[][]).map((r) => r.map((c) => (c == null ? '' : String(c))));
          gasStore.values[tab] = stringified;
          newRawHashes[tab] = hashMatrix(stringified);
        }
        return new Response(
          JSON.stringify({
            ok: true,
            mode: 'pushed',
            schemaVersion: gasStore.schemaVersion,
            ...(payload.skipMeta
              ? {}
              : {
                  spreadsheetId: gasStore.spreadsheetId,
                  spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
                  title: gasStore.title,
                }),
            autoSyncOnChange: true,
            triggersInstalled: true,
            newRawHashes,
            syncedAt: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const data = payload.data || {};
      const newRawHashes: Record<string, string> = {};
      for (const [tab, rows] of Object.entries<any>(data)) {
        const stringified = (rows as unknown[][]).map((r) => r.map((c) => (c == null ? '' : String(c))));
        gasStore.values[tab] = stringified;
        if (isGas4) newRawHashes[tab] = hashMatrix(stringified);
      }
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: gasStore.schemaVersion,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          autoSyncOnChange: true,
          triggersInstalled: true,
          ...(isGas4 ? { newRawHashes } : {}),
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (urlStr.startsWith('https://sheets.googleapis.com/')) {
      if (urlStr.includes(`/v4/spreadsheets/${oauthSheetId}?fields=`)) {
        return new Response(
          JSON.stringify({
            properties: { title: 'OAuth Sheet' },
            sheets: Object.keys(oauthStore).map((title, idx) => ({ properties: { sheetId: idx + 1, title } })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.includes(`${oauthSheetId}:batchUpdate`) && init?.method === 'POST') {
        const bodyJson = JSON.parse(String(init.body || '{}'));
        for (const r of bodyJson?.requests || []) {
          const title = r?.addSheet?.properties?.title;
          if (title && !oauthStore[title]) oauthStore[title] = [];
        }
        return new Response(JSON.stringify({ replies: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.includes('/values:batchGet?')) {
        const parsed = new URL(urlStr);
        const ranges = parsed.searchParams.getAll('ranges');
        return new Response(
          JSON.stringify({
            spreadsheetId: oauthSheetId,
            valueRanges: ranges.map((r) => ({ range: r, values: oauthStore[r.split('!')[0]] || [] })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.endsWith('/values:batchClear') && init?.method === 'POST') {
        const bodyJson = JSON.parse(String(init.body));
        oauthBatchClearCalls.push(bodyJson.ranges || []);
        for (const r of bodyJson.ranges || []) {
          oauthStore[String(r).split('!')[0]] = [];
        }
        return new Response(JSON.stringify({ spreadsheetId: oauthSheetId, clearedRanges: bodyJson.ranges || [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.endsWith('/values:batchUpdate') && init?.method === 'POST') {
        const bodyJson = JSON.parse(String(init.body));
        oauthBatchUpdateCalls.push((bodyJson.data || []).map((d: any) => String(d.range).split('!')[0]));
        for (const d of bodyJson.data || []) {
          oauthStore[String(d.range).split('!')[0]] = d.values || [];
        }
        return new Response(JSON.stringify({ spreadsheetId: oauthSheetId, totalUpdatedRows: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: { message: `Unexpected Sheets URL: ${urlStr}` } }), { status: 404 });
    }

    return origFetch(input, init);
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admingas4', full_name: 'Admin GAS4', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  // Verify generated GAS5 Code.gs parses as valid JavaScript and includes GAS4/GAS5 optimizations
  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  const scriptCode = String(tplRes.data.scriptCode || '');
  assert.ok(scriptCode.includes("SIPUS_SCHEMA_VERSION = '2026.12-GAS5'"));
  assert.ok(scriptCode.includes('findSheetCaseInsensitive_'));
  assert.ok(scriptCode.includes('payload.patches'));
  assert.ok(scriptCode.includes('payload.skipMeta'));
  assert.ok(scriptCode.includes('SIPUS_WEBHOOK_INFLIGHT'));
  assert.doesNotThrow(() => new Function(scriptCode), 'Generated Code.gs must be syntactically valid JS');

  // Seed 1 member + 40 book copies before connecting
  const master = await ctx.req('/master/all', { token: adminToken });
  const rackId = master.data.racks[0].id as number;
  const siswaType = master.data.member_types.find((mt: any) => mt.code === 'SISWA');
  const kelas = master.data.classes[0];
  const memberRes = await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-G4-001',
      full_name: 'Nadia PatchTest',
      member_type_id: siswaType.id,
      class_id: kelas.id,
      status: 'AKTIF',
    },
  });
  assert.equal(memberRes.status, 201);

  const copies = Array.from({ length: 40 }, (_, i) => ({
    accession_number: `G4-${String(i + 1).padStart(3, '0')}`,
    rack_id: rackId,
  }));
  const bookRes = await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Algoritma Cepat', author: 'Prof. Budi', ddc_class: '005', copies },
  });
  assert.equal(bookRes.status, 201);

  // Connect GAS4
  const conn4 = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gas4Url, mode: 'push' },
  });
  assert.equal(conn4.status, 200);
  const st4 = await ctx.req('/sheets/status', { token: adminToken });
  assert.equal(st4.data.appsScriptSchemaVersion, '2026.12-GAS4');
  assert.equal(st4.data.scriptUpdateAvailable, true, 'GAS4 should prompt upgrade to GAS5 deadlock/speed fix while remaining patch-compatible');

  // 1) Borrow 1 copy -> MUST complete in 1 smart_push with row-level patch for Eksemplar (1 row, not 41!), skipMeta: true, and return sheetsSync.synced === true inline!
  gasRequests.length = 0;
  const borrowRes = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_number: 'ANG-G4-001', accession_number: 'G4-017' },
  });
  assert.equal(borrowRes.status, 201);
  assert.equal(borrowRes.data.sheetsSync?.synced, true, 'Borrow response must confirm immediate sync inline');
  assert.equal(gasRequests.length, 1, 'Expected exactly 1 HTTP request to GAS4');
  const reqPayload = gasRequests[0];
  assert.equal(reqPayload.action, 'smart_push');
  assert.equal(reqPayload.skipMeta, true);
  assert.ok(Array.isArray(reqPayload.tabs) && reqPayload.tabs.length < 18, `Expected only changed tabs checked, got ${reqPayload.tabs?.length}`);
  assert.ok(reqPayload.patches?.Eksemplar, 'Expected row-level patch for Eksemplar');
  assert.equal(reqPayload.data?.Eksemplar, undefined, 'Full Eksemplar matrix must be omitted when patched');
  assert.equal(reqPayload.patches.Eksemplar.ranges.length, 1);
  assert.equal(reqPayload.patches.Eksemplar.ranges[0].rows.length, 1, 'Only the 1 borrowed copy row should be sent');
  assert.equal(gasStore.values.Eksemplar.length, 41);
  assert.ok(gasStore.values.Eksemplar.some((r) => r.includes('G4-017') && r.includes('DIPINJAM')));
  assert.ok(gasStore.values.Sirkulasi.length >= 2);
  assert.ok(gasStore.values.Kunjungan.some((r) => String(r[5]) === 'Nadia PatchTest'));

  // 2) GAS2 legacy script -> scriptUpdateAvailable === true, and mutation pull requests ONLY changed tabs!
  gasStore.schemaVersion = '2026.12-GAS2';
  const conn2 = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gas2Url, mode: 'push' },
  });
  assert.equal(conn2.status, 200);
  const st2 = await ctx.req('/sheets/status', { token: adminToken });
  assert.equal(st2.data.appsScriptSchemaVersion, '2026.12-GAS2');
  assert.equal(st2.data.scriptUpdateAvailable, true);

  // Warm cache with 1 full sync-auto, then mutate only Kunjungan
  await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  gasRequests.length = 0;
  const gas2Visit = await ctx.req('/opac/visits', {
    method: 'POST',
    body: { visit_type: 'INDIVIDU', visitor_name: 'Rina GAS2Fast', gender: 'P', purpose: 'Membaca' },
  });
  assert.equal(gas2Visit.status, 201);
  assert.equal(gas2Visit.data.sheetsSync?.synced, true);
  assert.equal(gasRequests.length, 2);
  assert.equal(gasRequests[0].action, 'pull');
  assert.deepEqual(gasRequests[0].tabs, ['Kunjungan'], 'GAS2 mutation pull must check only changed tab(s)');
  assert.equal(gasRequests[1].action, 'push');
  assert.deepEqual(Object.keys(gasRequests[1].data || {}), ['Kunjungan']);

  // 3) OAuth mode -> skips values:batchClear when adding a row (no tab shrinks)
  ctx.db.prepare("INSERT OR REPLACE INTO library_settings (key, value, updated_at, updated_by) VALUES ('sheets_sync_mode', 'oauth', datetime('now'), 'test')").run();
  ctx.db.prepare("INSERT OR REPLACE INTO library_settings (key, value, updated_at, updated_by) VALUES ('google_spreadsheet_id', ?, datetime('now'), 'test')").run(oauthSheetId);
  ctx.db.prepare("INSERT OR REPLACE INTO library_settings (key, value, updated_at, updated_by) VALUES ('google_sheets_auto_sync', '1', datetime('now'), 'test')").run();

  const initialPush = await ctx.req('/sheets/push', {
    method: 'POST',
    token: adminToken,
    googleToken: 'mock-oauth-token',
  });
  assert.equal(initialPush.status, 200);

  oauthBatchClearCalls.length = 0;
  oauthBatchUpdateCalls.length = 0;
  const oauthVisit = await ctx.req('/opac/visits', {
    method: 'POST',
    googleToken: 'mock-oauth-token',
    body: { visit_type: 'INDIVIDU', visitor_name: 'Tari OAuthFast', gender: 'P', purpose: 'Belajar' },
  });
  assert.equal(oauthVisit.status, 201);
  assert.equal(oauthVisit.data.sheetsSync?.synced, true);
  assert.equal(oauthBatchClearCalls.length, 0, 'OAuth push must skip values:batchClear when no tab shrank');
  assert.deepEqual(oauthBatchUpdateCalls, [['Kunjungan']]);
});

test('GAS5 Code.gs Runtime: No Webhook Deadlock, Lock-Free Ping/Pull, Auto-Expand Borrow Patch & No Patch Restyling', async (t) => {
  const vm = await import('node:vm');
  const cryptoMod = await import('node:crypto');
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setupRes = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admingas5', full_name: 'Admin GAS5', password: 'PasswordKuat123' },
  });
  assert.equal(setupRes.status, 201);
  const adminToken = setupRes.data.token as string;

  const tplRes = await ctx.req('/sheets/apps-script-template', { token: adminToken });
  const scriptCode = String(tplRes.data.scriptCode || '');
  const syncToken = String(tplRes.data.syncToken || '');

  const master = await ctx.req('/master/all', { token: adminToken });
  const rackId = master.data.racks[0].id as number;
  const siswaType = master.data.member_types.find((mt: any) => mt.code === 'SISWA');
  const kelas = master.data.classes[0];

  await ctx.req('/members', {
    method: 'POST',
    token: adminToken,
    body: {
      member_number: 'ANG-G5-001',
      full_name: 'Zaki GAS5Test',
      member_type_id: siswaType.id,
      class_id: kelas.id,
      status: 'AKTIF',
    },
  });
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'Struktur Data Cepat',
      author: 'Dr. Andi',
      ddc_class: '005',
      copies: [{ accession_number: 'G5-001', rack_id: rackId }],
    },
  });

  const sheetData: Record<string, string[][]> = {};
  const maxRowsByTab: Record<string, number> = {};
  const maxColsByTab: Record<string, number> = {};
  const propsStore: Record<string, string> = {
    SIPUS_SYNC_TOKEN: syncToken,
    SIPUS_APP_URL: 'https://sipus.example.org',
    SIPUS_TRIGGERS_INSTALLED: '1',
    SIPUS_TRIGGERS_VERIFIED_MS: String(Date.now()),
  };
  const cacheStore: Record<string, string> = {};
  let lockCount = 0;
  let lockHeld = false;
  const opsLog: string[] = [];
  let webhookSawLockHeld: boolean | null = null;
  let webhookCalls = 0;

  const ensureTab = (name: string) => {
    if (!sheetData[name]) {
      sheetData[name] = [];
      maxRowsByTab[name] = 1;
      maxColsByTab[name] = 1;
    }
  };
  const makeSheet = (name: string) => ({
    getName: () => name,
    getLastRow: () => (sheetData[name] || []).length,
    getLastColumn: () => (sheetData[name] || []).reduce((m, r) => Math.max(m, r.length), 0),
    getMaxRows: () => maxRowsByTab[name] ?? 1,
    getMaxColumns: () => maxColsByTab[name] ?? 1,
    insertRowsAfter: (_after: number, count: number) => {
      opsLog.push(`${name}.insertRowsAfter(${count})`);
      maxRowsByTab[name] = (maxRowsByTab[name] ?? 1) + count;
    },
    insertColumnsAfter: (_after: number, count: number) => {
      opsLog.push(`${name}.insertColumnsAfter(${count})`);
      maxColsByTab[name] = (maxColsByTab[name] ?? 1) + count;
    },
    getDataRange: () => ({
      getDisplayValues: () => {
        const d = sheetData[name] || [];
        if (d.length === 0) return [['']];
        const maxC = d.reduce((m, r) => Math.max(m, r.length), 0);
        return d.map((r) => {
          const out = r.slice();
          while (out.length < maxC) out.push('');
          return out;
        });
      },
    }),
    getRange: (r: number, c: number, nr: number, nc: number) => {
      const rng = {
        setNumberFormat: () => rng,
        setValues: (vals: any[][]) => {
          ensureTab(name);
          const endR = r - 1 + nr;
          const endC = c - 1 + nc;
          if (endR > (maxRowsByTab[name] ?? 1)) {
            throw new Error(`Out of bounds rows on ${name}: ${endR} > ${maxRowsByTab[name]}`);
          }
          if (endC > (maxColsByTab[name] ?? 1)) {
            throw new Error(`Out of bounds cols on ${name}: ${endC} > ${maxColsByTab[name]}`);
          }
          const d = sheetData[name];
          while (d.length < endR) d.push([]);
          for (let i = 0; i < nr; i++) {
            while (d[r - 1 + i].length < endC) d[r - 1 + i].push('');
            for (let j = 0; j < nc; j++) {
              d[r - 1 + i][c - 1 + j] = vals[i][j] == null ? '' : String(vals[i][j]);
            }
          }
          return rng;
        },
        clearContent: () => rng,
        clearDataValidations: () => {
          opsLog.push(`${name}.clearDataValidations`);
          return rng;
        },
        setDataValidation: () => {
          opsLog.push(`${name}.setDataValidation`);
          return rng;
        },
        setBackground: () => rng,
        setFontColor: () => rng,
        setFontWeight: () => rng,
        setVerticalAlignment: () => rng,
      };
      return rng;
    },
    clearContents: () => {
      sheetData[name] = [];
    },
    setFrozenRows: () => {
      opsLog.push(`${name}.setFrozenRows`);
    },
    autoResizeColumns: () => {
      opsLog.push(`${name}.autoResizeColumns`);
    },
  });

  const ss = {
    getId: () => 'gas5_sheet_001',
    getUrl: () => 'https://docs.google.com/spreadsheets/d/gas5_sheet_001/edit',
    getName: () => 'SIPUS GAS5',
    getSheets: () => Object.keys(sheetData).map(makeSheet),
    getSheetByName: (n: string) => (sheetData[n] ? makeSheet(n) : null),
    insertSheet: (n: string) => {
      ensureTab(n);
      maxRowsByTab[n] = 100;
      maxColsByTab[n] = 26;
      return makeSheet(n);
    },
  };

  const sandbox: any = {
    console, JSON, Date, Object, Array, String, Number, Boolean, Math, RegExp, Error,
    Logger: { log: () => {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      flush: () => {},
      newDataValidation: () => {
        const b = { requireValueInList: () => b, setAllowInvalid: () => b, build: () => ({}) };
        return b;
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperties: () => ({ ...propsStore }),
        getProperty: (k: string) => propsStore[k] ?? null,
        setProperty: (k: string, v: string) => {
          propsStore[k] = String(v);
        },
        setProperties: (obj: Record<string, string>) => {
          Object.assign(propsStore, obj);
        },
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k: string) => cacheStore[k] ?? null,
        put: (k: string, v: string) => {
          cacheStore[k] = String(v);
        },
        remove: (k: string) => {
          delete cacheStore[k];
        },
      }),
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {
          lockCount++;
          lockHeld = true;
        },
        tryLock: () => {
          lockCount++;
          lockHeld = true;
          return true;
        },
        releaseLock: () => {
          lockHeld = false;
        },
      }),
    },
    UrlFetchApp: {
      fetch: () => {
        webhookCalls++;
        webhookSawLockHeld = lockHeld;
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ ok: true }),
        };
      },
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
      computeDigest: (_alg: string, str: string) => {
        const buf = cryptoMod.createHash('sha256').update(str, 'utf8').digest();
        return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
      },
      sleep: () => {},
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (txt: string) => ({ _txt: txt, setMimeType: () => ({ _txt: txt }) }),
    },
    ScriptApp: { getProjectTriggers: () => [] },
  };
  vm.createContext(sandbox);
  vm.runInContext(scriptCode, sandbox);

  const gas5Url = 'https://script.google.com/macros/s/sipus-gas5-vm/exec';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr === gas5Url) {
      const out = sandbox.doPost({ postData: { contents: String(init?.body || '{}') } });
      return new Response(out._txt, { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return origFetch(input as any, init);
  }) as typeof fetch;

  // 1) Read-only ping & pull must NOT acquire ScriptLock
  lockCount = 0;
  const pingOut = JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify({ action: 'ping', token: syncToken }) } })._txt);
  assert.equal(pingOut.ok, true);
  assert.equal(pingOut.schemaVersion, '2026.12-GAS5');
  assert.equal(lockCount, 0, 'ping must not acquire ScriptLock');

  const pullOut = JSON.parse(
    sandbox.doPost({ postData: { contents: JSON.stringify({ action: 'pull', token: syncToken, tabs: ['Sirkulasi'] }) } })._txt
  );
  assert.equal(pullOut.ok, true);
  assert.equal(lockCount, 0, 'pull must not acquire ScriptLock');

  // 2) Connect & push initial data
  const connRes = await ctx.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: adminToken,
    body: { url: gas5Url, mode: 'push' },
  });
  assert.equal(connRes.status, 200);
  const stRes = await ctx.req('/sheets/status', { token: adminToken });
  assert.equal(stRes.data.appsScriptSchemaVersion, '2026.12-GAS5');
  assert.equal(stRes.data.scriptUpdateAvailable, false);

  // Simulate user having trimmed Sirkulasi & Kunjungan to literally 1 header row + cleared SIPUS_HDR_* props
  maxRowsByTab.Sirkulasi = 1;
  maxColsByTab.Sirkulasi = sheetData.Sirkulasi[0].length;
  maxRowsByTab.Kunjungan = 1;
  maxColsByTab.Kunjungan = sheetData.Kunjungan[0].length;
  for (const k of Object.keys(propsStore)) {
    if (k.startsWith('SIPUS_HDR_') || k.startsWith('SIPUS_VROWS_')) delete propsStore[k];
  }

  // 3) Borrow must succeed inline, auto-expand header-only sheets, skip patch restyling, and persist loan + copy + visit
  opsLog.length = 0;
  const borrowRes = await ctx.req('/circulation/borrow', {
    method: 'POST',
    token: adminToken,
    body: { member_number: 'ANG-G5-001', accession_number: 'G5-001', notes: 'Uji GAS5' },
  });
  assert.equal(borrowRes.status, 201);
  assert.equal(borrowRes.data.sheetsSync?.synced, true, 'Borrow must sync inline');
  assert.equal(sheetData.Sirkulasi.length, 2, 'Sirkulasi must contain header + borrowed loan');
  assert.equal(sheetData.Sirkulasi[1][1], borrowRes.data.loan.loan_code);
  assert.equal(sheetData.Sirkulasi[1][10], 'DIPINJAM');
  assert.equal(sheetData.Kunjungan.length, 2, 'Kunjungan must record auto visit');
  assert.equal(sheetData.Eksemplar[1][9], 'DIPINJAM');
  assert.ok(opsLog.some((o) => o.startsWith('Sirkulasi.insertRowsAfter')), 'Must auto-expand header-only Sirkulasi');
  assert.ok(!opsLog.some((o) => o.includes('autoResizeColumns')), 'Patch push must not call autoResizeColumns');
  assert.ok(!opsLog.some((o) => o.includes('clearDataValidations')), 'Patch push must not clearDataValidations');
  assert.ok(!opsLog.some((o) => o.includes('setDataValidation')), 'Patch push must not call setDataValidation');
  assert.ok(!opsLog.some((o) => o.includes('setFrozenRows')), 'Patch push must not call setFrozenRows');

  // 4) Subsequent full auto-sync pull must keep loan & DIPINJAM intact
  const syncRes = await ctx.req('/sheets/sync-auto', { method: 'POST', token: adminToken });
  assert.equal(syncRes.status, 200);
  const loansAfter = await ctx.req('/circulation/loans', { token: adminToken });
  assert.ok((loansAfter.data.items || []).some((l: any) => l.loan_code === borrowRes.data.loan.loan_code && l.status === 'DIPINJAM'));

  // 5) onSipusSheetEdit skips internal writes; notifySipusServer_ never holds ScriptLock across UrlFetchApp.fetch
  cacheStore.SIPUS_INTERNAL_WRITE = '1';
  webhookCalls = 0;
  sandbox.onSipusSheetEdit({ range: { getSheet: () => ({ getName: () => 'Sirkulasi' }) } });
  assert.equal(webhookCalls, 0, 'onSipusSheetEdit must ignore internal write echo');
  delete cacheStore.SIPUS_INTERNAL_WRITE;
  propsStore.SIPUS_LAST_INTERNAL_WRITE_MS = '0';
  sandbox.onSipusSheetEdit({ range: { getSheet: () => ({ getName: () => 'Sirkulasi' }) } });
  assert.equal(webhookCalls, 1);
  assert.equal(webhookSawLockHeld, false, 'notifySipusServer_ must never hold ScriptLock across UrlFetchApp.fetch');

  // 6) Public unauthenticated /opac/borrow (exact #opac flow) persists directly even with future GAS6 schema version
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token: adminToken,
    body: {
      title: 'OPAC Direct Borrow Test',
      author: 'Bu Sari',
      ddc_class: '005',
      copies: [{ accession_number: 'G5-OPAC-001', rack_id: rackId }],
    },
  });
  ctx.db
    .prepare("UPDATE library_settings SET value = '2026.12-GAS6' WHERE key = 'google_apps_script_schema_version'")
    .run();
  const opacBorrowRes = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: { member_number: 'ANG-G5-001', accession_number: 'G5-OPAC-001', notes: 'Pinjam dari OPAC' },
  });
  assert.equal(opacBorrowRes.status, 201);
  assert.equal(opacBorrowRes.data.sheetsSync?.synced, true, 'Public OPAC borrow must sync inline via smart_push');
  assert.ok(
    sheetData.Sirkulasi.some((r) => r[1] === opacBorrowRes.data.loan.loan_code && r[10] === 'DIPINJAM'),
    'OPAC borrow loan must be persisted in Sirkulasi sheet'
  );
  assert.ok(
    sheetData.Eksemplar.some((r) => r[2] === 'G5-OPAC-001' && r[9] === 'DIPINJAM'),
    'OPAC borrow copy must be marked DIPINJAM in Eksemplar sheet'
  );
});

test('Cross-Instance OPAC Borrow Sync Preserves Sirkulasi, Kunjungan, and Eksemplar Without Wiping', async (t) => {
  const ctxA = await startTestServer();
  const ctxB = await startTestServer();
  const origFetch = globalThis.fetch;

  const gasUrl = 'https://script.google.com/macros/s/sipus-cross-instance-test/exec';
  const gasStore: {
    spreadsheetId: string;
    title: string;
    values: Record<string, unknown[][]>;
  } = {
    spreadsheetId: 'sheet_cross_inst_001',
    title: 'SIPUS Cross Instance Test',
    values: {},
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'ping') {
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          schemaVersion: '2026.12-GAS5',
          autoSyncOnChange: true,
          triggersInstalled: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(gasStore.values);
      return new Response(
        JSON.stringify({
          ok: true,
          spreadsheetId: gasStore.spreadsheetId,
          spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
          title: gasStore.title,
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: gasStore.values[tab] || [],
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const data = payload.data || {};
    for (const [tab, rows] of Object.entries(data)) {
      gasStore.values[tab] = rows as unknown[][];
    }
    return new Response(
      JSON.stringify({
        ok: true,
        spreadsheetId: gasStore.spreadsheetId,
        spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${gasStore.spreadsheetId}/edit`,
        title: gasStore.title,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctxA.close();
    await ctxB.close();
  });

  // Setup Instance A (production/OPAC) and seed catalog + member
  const setupA = await ctxA.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admina', full_name: 'Admin Instance A', password: 'PasswordKuat123' },
  });
  assert.equal(setupA.status, 201);
  const tokenA = setupA.data.token as string;

  const masterA = await ctxA.req('/master/all', { token: tokenA });
  const siswaTypeA = masterA.data.member_types.find((mt: any) => mt.code === 'SISWA');

  const memRes = await ctxA.req('/members', {
    method: 'POST',
    token: tokenA,
    body: {
      member_number: 'CROSS-ANG-001',
      full_name: 'Siswa Lintas Instance',
      gender: 'L',
      member_type_id: siswaTypeA.id,
      status: 'AKTIF',
    },
  });
  assert.equal(memRes.status, 201);

  const bookRes = await ctxA.req('/catalog/titles', {
    method: 'POST',
    token: tokenA,
    body: {
      title: 'Buku Lintas Instance',
      author: 'Pengarang',
      copies: [
        { accession_number: 'CROSS-CPY-001' },
        { accession_number: 'CROSS-CPY-002' },
      ],
    },
  });
  assert.equal(bookRes.status, 201);

  const connA = await ctxA.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: tokenA,
    body: { url: gasUrl, mode: 'push' },
  });
  assert.equal(connA.status, 200);
  await ctxA.req('/sheets/sync-auto', { method: 'POST', token: tokenA });

  // Setup Instance B (secondary/dev server with empty loans & visits) and pull base catalog/member
  const setupB = await ctxB.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminb', full_name: 'Admin Instance B', password: 'PasswordKuat123' },
  });
  assert.equal(setupB.status, 201);
  const tokenB = setupB.data.token as string;

  const connB = await ctxB.req('/sheets/connect-apps-script', {
    method: 'POST',
    token: tokenB,
    body: { url: gasUrl, mode: 'pull' },
  });
  assert.equal(connB.status, 200);
  assert.equal((await ctxB.req('/circulation/loans', { token: tokenB })).data.items.length, 0);

  // Instance A performs public /opac/borrow -> writes Sirkulasi (id > 0), Kunjungan (id > 0), Eksemplar (DIPINJAM)
  const opacRes = await ctxA.req('/opac/borrow', {
    method: 'POST',
    body: { member_number: 'CROSS-ANG-001', accession_number: 'CROSS-CPY-001', notes: 'Pinjam via Vercel OPAC' },
  });
  assert.equal(opacRes.status, 201);
  const loanA = opacRes.data.loan;
  assert.equal((gasStore.values.Sirkulasi || []).length, 2, 'Instance A borrow must write Sirkulasi row');
  assert.equal((gasStore.values.Kunjungan || []).length, 2, 'Instance A borrow must write Kunjungan row');
  assert.ok(
    gasStore.values.Eksemplar.some((r) => r[2] === 'CROSS-CPY-001' && r[9] === 'DIPINJAM'),
    'Instance A borrow must mark Eksemplar DIPINJAM'
  );

  // Instance B runs auto-sync (this previously dropped Sirkulasi row while inserting Kunjungan and wiped Sirkulasi!)
  const syncB = await ctxB.req('/sheets/sync-auto', { method: 'POST', token: tokenB });
  assert.equal(syncB.status, 200);

  // Verify Google Sheet Sirkulasi, Kunjungan, and Eksemplar all remain intact
  assert.equal((gasStore.values.Sirkulasi || []).length, 2, 'Sirkulasi row must NOT be wiped by Instance B push-back');
  assert.equal(gasStore.values.Sirkulasi[1][0], loanA.id, 'Sheet Sirkulasi row must preserve original id');
  assert.equal(gasStore.values.Sirkulasi[1][1], loanA.loan_code, 'Sheet Sirkulasi row must preserve loan_code');
  assert.equal(gasStore.values.Sirkulasi[1][10], 'DIPINJAM');
  assert.equal((gasStore.values.Kunjungan || []).length, 2, 'Kunjungan must NOT get a duplicate auto-visit row');
  assert.ok(
    gasStore.values.Eksemplar.some((r) => r[2] === 'CROSS-CPY-001' && r[9] === 'DIPINJAM'),
    'Eksemplar must stay DIPINJAM after Instance B sync'
  );

  // Verify Instance B database imported the loan, single visit, and DIPINJAM copy status
  const loansB = await ctxB.req('/circulation/loans', { token: tokenB });
  assert.equal(loansB.data.items.length, 1);
  assert.equal(loansB.data.items[0].id, loanA.id);
  assert.equal(loansB.data.items[0].loan_code, loanA.loan_code);
  assert.equal(loansB.data.items[0].status, 'DIPINJAM');

  const visitsB = ctxB.db.prepare('SELECT COUNT(*) as c FROM visits').get() as { c: number };
  assert.equal(visitsB.c, 1, 'Instance B must have exactly 1 visit row');

  const copiesB = await ctxB.req('/catalog/copies?q=CROSS-CPY-001', { token: tokenB });
  assert.equal(copiesB.data.items[0].status, 'DIPINJAM');

  // Historical returned loan from another instance (with positive id) also imports cleanly without flipping copy to DIPINJAM
  const today = new Date().toISOString().slice(0, 10);
  gasStore.values.Sirkulasi = [
    ...gasStore.values.Sirkulasi,
    [99, 'PJ-HIST-0099', 'CROSS-CPY-002', 'CROSS-ANG-001', 'Siswa Lintas Instance', 'Buku Lintas Instance', today, today, today, 0, 'KEMBALI', 0, 0, 'Admin A', 'Admin A', 'Riwayat selesai'],
  ];
  await ctxB.req('/sheets/sync-auto', { method: 'POST', token: tokenB });
  const histLoanB = ctxB.db.prepare('SELECT id, status, returned_by_name FROM loans WHERE id = 99').get() as
    | { id: number; status: string; returned_by_name: string | null }
    | undefined;
  assert.ok(histLoanB, 'Historical returned loan with positive id must be imported');
  assert.equal(histLoanB.status, 'KEMBALI');
  assert.equal(histLoanB.returned_by_name, 'Admin A');
  const copy2B = await ctxB.req('/catalog/copies?q=CROSS-CPY-002', { token: tokenB });
  assert.equal(copy2B.data.items[0].status, 'TERSEDIA');

  // Subsequent sync on Instance A stays completely consistent
  await ctxA.req('/sheets/sync-auto', { method: 'POST', token: tokenA });
  assert.equal((gasStore.values.Sirkulasi || []).length, 3);
  assert.equal((gasStore.values.Kunjungan || []).length, 2);
  assert.ok(
    gasStore.values.Eksemplar.some((r) => r[2] === 'CROSS-CPY-001' && r[9] === 'DIPINJAM'),
    'CROSS-CPY-001 must remain DIPINJAM after round-trip'
  );
});

test('GAS5 Conflict Recovery on Borrow, Return & Extend Uses Row-Level smart_push Patches Instead of Full push', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const gasUrl = 'https://script.google.com/macros/s/sipus-gas5-patch-conflict/exec';

  const sheetData: Record<string, unknown[][]> = {};
  const actionLog: Array<{ action: string; hasPatches: boolean; hasData: boolean; skipMeta: boolean; tabs: string[] }> = [];
  const hashMatrix = (rows: unknown[][] | undefined) => {
    const trimmed = (rows || []).slice();
    while (trimmed.length > 0 && trimmed[trimmed.length - 1].every((c) => String(c ?? '') === '')) trimmed.pop();
    return crypto.createHash('sha256').update(JSON.stringify(trimmed), 'utf8').digest('hex');
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    const action = String(payload.action || '');

    if (action === 'ping') {
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: '2026.12-GAS5',
          spreadsheetId: 'sheet_gas5_conflict_001',
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_gas5_conflict_001/edit',
          title: 'SIPUS GAS5 Conflict Test',
          autoSyncOnChange: true,
          triggersInstalled: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(sheetData);
      const known = payload.knownRawHashes || {};
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: '2026.12-GAS5',
          spreadsheetId: 'sheet_gas5_conflict_001',
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_gas5_conflict_001/edit',
          title: 'SIPUS GAS5 Conflict Test',
          valueRanges: tabs.map((tab) => {
            const vals = sheetData[tab] || [];
            const h = hashMatrix(vals);
            if (known[tab] && known[tab] === h) {
              return { range: `${tab}!A:ZZ`, unchanged: true, rawHash: h };
            }
            return { range: `${tab}!A:ZZ`, values: vals, rawHash: h };
          }),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (action === 'smart_push') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : [];
      const known = payload.knownRawHashes || {};
      const patches = payload.patches || {};
      const data = payload.data || {};
      actionLog.push({
        action,
        hasPatches: Object.keys(patches).length > 0,
        hasData: Object.keys(data).length > 0,
        skipMeta: payload.skipMeta === true,
        tabs,
      });

      let allMatch = true;
      const valueRanges = tabs.map((tab) => {
        const vals = sheetData[tab] || [];
        const h = hashMatrix(vals);
        if (known[tab] && known[tab] === h) {
          return { range: `${tab}!A:ZZ`, unchanged: true, rawHash: h };
        }
        allMatch = false;
        return { range: `${tab}!A:ZZ`, values: vals, rawHash: h };
      });
      if (!allMatch) {
        return new Response(
          JSON.stringify({
            ok: true,
            mode: 'conflict_pull',
            schemaVersion: '2026.12-GAS5',
            valueRanges,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      const newRawHashes: Record<string, string> = {};
      for (const [tab, patch] of Object.entries<any>(patches)) {
        const base = (sheetData[tab] || []).map((r) => r.slice());
        for (const chunk of patch.ranges || []) {
          for (let i = 0; i < (chunk.rows || []).length; i++) {
            base[Number(chunk.startRow) - 1 + i] = chunk.rows[i].slice();
          }
        }
        sheetData[tab] = base.slice(0, patch.totalRows);
        newRawHashes[tab] = hashMatrix(sheetData[tab]);
      }
      for (const [tab, rows] of Object.entries<any>(data)) {
        sheetData[tab] = rows.map((r: unknown[]) => r.map((c) => (c == null ? '' : String(c))));
        newRawHashes[tab] = hashMatrix(sheetData[tab]);
      }
      return new Response(
        JSON.stringify({
          ok: true,
          mode: 'pushed',
          schemaVersion: '2026.12-GAS5',
          newRawHashes,
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    actionLog.push({
      action,
      hasPatches: false,
      hasData: Object.keys(payload.data || {}).length > 0,
      skipMeta: payload.skipMeta === true,
      tabs: Object.keys(payload.data || {}),
    });
    const data = payload.data || {};
    const newRawHashes: Record<string, string> = {};
    for (const [tab, rows] of Object.entries<any>(data)) {
      sheetData[tab] = rows.map((r: unknown[]) => r.map((c) => (c == null ? '' : String(c))));
      newRawHashes[tab] = hashMatrix(sheetData[tab]);
    }
    return new Response(
      JSON.stringify({
        ok: true,
        schemaVersion: '2026.12-GAS5',
        spreadsheetId: 'sheet_gas5_conflict_001',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_gas5_conflict_001/edit',
        title: 'SIPUS GAS5 Conflict Test',
        newRawHashes,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setup = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adming5c', full_name: 'Admin GAS5 Conflict', password: 'PasswordKuat123' },
  });
  const token = setup.data.token as string;
  const master = await ctx.req('/master/all', { token });
  const siswaType = master.data.member_types.find((mt: any) => mt.code === 'SISWA');

  await ctx.req('/members', {
    method: 'POST',
    token,
    body: { member_number: 'ANG-PC-001', full_name: 'Siswa Patch', gender: 'P', member_type_id: siswaType.id, status: 'AKTIF' },
  });
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token,
    body: {
      title: 'Buku Patch Konflik',
      author: 'Pengarang',
      copies: Array.from({ length: 15 }, (_, i) => ({ accession_number: `PC-${String(i + 1).padStart(3, '0')}` })),
    },
  });

  await ctx.req('/sheets/connect-apps-script', { method: 'POST', token, body: { url: gasUrl, mode: 'push' } });
  await ctx.req('/sheets/sync-auto', { method: 'POST', token });

  // Simulate another Vercel container writing a visit row into Kunjungan BEFORE this container borrows
  const today = new Date().toISOString().slice(0, 10);
  sheetData.Kunjungan = [
    ...sheetData.Kunjungan,
    ['1', today, '09:00', 'INDIVIDU', 'ANG-PC-001', 'Siswa Lain', '', '1', 'Membaca', 'Vercel Lain', 'P'],
  ];

  actionLog.length = 0;
  const borrowRes = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: { member_number: 'ANG-PC-001', accession_number: 'PC-001', notes: 'Pinjam saat konflik' },
  });
  assert.equal(borrowRes.status, 201);
  assert.equal(borrowRes.data.sheetsSync?.synced, true);
  assert.deepEqual(
    actionLog.map((a) => a.action),
    ['smart_push', 'smart_push'],
    'GAS5 conflict recovery must retry via patched smart_push, NEVER full action: push'
  );
  assert.equal(actionLog[1].hasPatches, true, 'Conflict recovery smart_push must send row-level patches');
  assert.equal(actionLog[1].skipMeta, true, 'Conflict recovery smart_push must set skipMeta: true');

  const loanId = borrowRes.data.loan.id as number;

  // Extend loan -> single patched smart_push on Sirkulasi only
  actionLog.length = 0;
  const extendRes = await ctx.req(`/circulation/extend/${loanId}`, { method: 'POST', token });
  assert.equal(extendRes.status, 200);
  assert.equal(extendRes.data.sheetsSync?.synced, true);
  assert.deepEqual(actionLog.map((a) => a.action), ['smart_push']);
  assert.deepEqual(actionLog[0].tabs, ['Sirkulasi']);
  assert.equal(actionLog[0].hasPatches, true);

  // Return loan -> single patched smart_push on Eksemplar + Sirkulasi only
  actionLog.length = 0;
  const returnRes = await ctx.req(`/circulation/return/${loanId}`, {
    method: 'POST',
    token,
    body: { return_date: today, condition: 'BAIK' },
  });
  assert.equal(returnRes.status, 200);
  assert.equal(returnRes.data.sheetsSync?.synced, true);
  assert.deepEqual(actionLog.map((a) => a.action), ['smart_push']);
  assert.equal(actionLog[0].hasPatches, true);
  assert.ok(actionLog[0].tabs.includes('Eksemplar') && actionLog[0].tabs.includes('Sirkulasi'));
});

test('37. Sarpras Label Inventaris 7 × 3,5 cm: Geometry, Code Generator, Code-39, and Single/A4 PDF Output', async () => {
  // Exact physical label size (7 x 3.5 cm landscape)
  assert.equal(INVENTORY_LABEL_WIDTH_MM, 70);
  assert.equal(INVENTORY_LABEL_HEIGHT_MM, 35);

  const landscapeGrid = getInventoryLabelGrid('landscape');
  assert.equal(landscapeGrid.cols, 4);
  assert.equal(landscapeGrid.rows, 5);
  assert.equal(landscapeGrid.perPage, 20);
  assert.ok(landscapeGrid.marginX >= 0 && landscapeGrid.marginY >= 0);

  const portraitGrid = getInventoryLabelGrid('portrait');
  assert.equal(portraitGrid.cols, 2);
  assert.equal(portraitGrid.rows, 7);
  assert.equal(portraitGrid.perPage, 14);
  assert.ok(portraitGrid.marginX >= 0 && portraitGrid.marginY >= 0);

  // Funding source & year formatting without duplicate year
  assert.equal(formatInventorySourceYear('Dana BOS', '2026-02-10'), 'Dana BOS - Th. 2026');
  assert.equal(formatInventorySourceYear('Hibah Yayasan 2025', '2025-05-01'), 'Hibah Yayasan 2025');
  assert.equal(formatInventorySourceYear('', '2026-01-01'), 'Th. 2026');

  // Structured asset code auto-increment
  const nextCode = generateInventoryAssetCode({
    unitCode: 'PERPUS',
    roomCode: 'R-01',
    typeCode: 'RAK',
    year: '2026',
    existingCodes: ['PERPUS/R-01/RAK/001/2026'],
  });
  assert.equal(nextCode, 'PERPUS/R-01/RAK/002/2026');

  // Code-39 encoder supports slash-delimited asset codes
  const encoded = encodeCode39Bars('PERPUS/R-01/RAK/001/2026');
  assert.equal(encoded.text, 'PERPUS/R-01/RAK/001/2026');
  assert.ok(encoded.bars.length > 20 && encoded.totalUnits > 50);

  const mkAsset = (i: number): InventoryLabelAsset => ({
    id: i,
    asset_code: `PERPUS/R-01/RAK/${String(i).padStart(3, '0')}/2026`,
    name: i === 1 ? 'Rak Buku Besi 5 Susun' : `Meja Baca Kayu #${i}`,
    category: 'Perabot',
    location: 'Ruang Baca Utama',
    acquired_date: '2026-01-15',
    condition: 'BAIK',
    funding_source: 'Dana BOS',
    notes: '120x40x200 cm',
  });

  const baseOpts: InventoryLabelOptions = {
    paperMode: 'single',
    a4Orientation: 'landscape',
    headerLine1: 'INVENTARIS SARPRAS PERPUSTAKAAN',
    headerLine2: 'SMP IT ALBASHIROH TUREN',
    logoDataUrl: '',
    showLogo: true,
    codeType: 'qr',
    codePosition: 'right',
    showLocation: true,
    showNotes: true,
    showCutGuides: true,
    theme: 'emerald',
    copiesPerAsset: 1,
  };

  // Single sticker mode (70 x 35 mm exact page size)
  const twoAssets = [mkAsset(1), mkAsset(2)];
  const singleDoc = await buildInventoryLabelsPdfDoc(twoAssets, { ...baseOpts, paperMode: 'single' });
  assert.equal(singleDoc.getNumberOfPages(), 2);
  assert.ok(Math.abs(singleDoc.internal.pageSize.getWidth() - 70) < 0.2);
  assert.ok(Math.abs(singleDoc.internal.pageSize.getHeight() - 35) < 0.2);

  // A4 landscape mode: 21 stickers -> 2 pages (20 + 1)
  const twentyOneAssets = Array.from({ length: 21 }, (_, idx) => mkAsset(idx + 1));
  const a4LandscapeDoc = await buildInventoryLabelsPdfDoc(twentyOneAssets, {
    ...baseOpts,
    paperMode: 'a4',
    a4Orientation: 'landscape',
    codeType: 'qr',
  });
  assert.equal(a4LandscapeDoc.getNumberOfPages(), 2);
  assert.ok(Math.abs(a4LandscapeDoc.internal.pageSize.getWidth() - 297) < 0.5);
  assert.ok(Math.abs(a4LandscapeDoc.internal.pageSize.getHeight() - 210) < 0.5);

  // A4 portrait mode with barcode on the left: 15 stickers -> 2 pages (14 + 1)
  const fifteenAssets = Array.from({ length: 15 }, (_, idx) => mkAsset(idx + 1));
  const a4PortraitDoc = await buildInventoryLabelsPdfDoc(fifteenAssets, {
    ...baseOpts,
    paperMode: 'a4',
    a4Orientation: 'portrait',
    codeType: 'barcode',
    codePosition: 'left',
    theme: 'mono',
  });
  assert.equal(a4PortraitDoc.getNumberOfPages(), 2);
  assert.ok(Math.abs(a4PortraitDoc.internal.pageSize.getWidth() - 210) < 0.5);
  assert.ok(Math.abs(a4PortraitDoc.internal.pageSize.getHeight() - 297) < 0.5);

  // Official emblem logo file exists and embeds cleanly into single sticker PDF
  const emblemPath = path.join(process.cwd(), 'public/assets/aistudio/Islamic_School_Library_Emblem_2a8a8fb3.png');
  assert.equal(fs.existsSync(emblemPath), true);
  const emblemDataUrl = `data:image/png;base64,${fs.readFileSync(emblemPath).toString('base64')}`;
  const withLogoDoc = await buildInventoryLabelsPdfDoc([mkAsset(1)], {
    ...baseOpts,
    paperMode: 'single',
    showLogo: true,
    logoDataUrl: emblemDataUrl,
  });
  assert.equal(withLogoDoc.getNumberOfPages(), 1);
  assert.ok(withLogoDoc.output('arraybuffer').byteLength > 10_000);
});

test('38. Fast Non-Blocking Save: Slow Apps Script Responds Quickly While Background Sync Persists Safely', async (t) => {
  const ctx = await startTestServer();
  const origFetch = globalThis.fetch;
  const gasUrl = 'https://script.google.com/macros/s/sipus-fast-save-test/exec';
  const sheetData: Record<string, string[][]> = {};
  let smartPushDelayMs = 0;

  const hashMatrix = (rows: unknown[][] | undefined) => {
    const trimmed = (rows || []).slice();
    while (trimmed.length > 0 && trimmed[trimmed.length - 1].every((c) => String(c ?? '') === '')) trimmed.pop();
    return crypto.createHash('sha256').update(JSON.stringify(trimmed), 'utf8').digest('hex');
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) {
      return origFetch(input, init);
    }
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'ping') {
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: '2026.12-GAS5',
          spreadsheetId: 'sheet_fast_save_001',
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_fast_save_001/edit',
          title: 'SIPUS Fast Save',
          autoSyncOnChange: true,
          triggersInstalled: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(sheetData);
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: '2026.12-GAS5',
          spreadsheetId: 'sheet_fast_save_001',
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_fast_save_001/edit',
          title: 'SIPUS Fast Save',
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: sheetData[tab] || [],
            rawHash: hashMatrix(sheetData[tab]),
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'smart_push') {
      if (smartPushDelayMs > 0) {
        await new Promise((r) => setTimeout(r, smartPushDelayMs));
      }
      const newRawHashes: Record<string, string> = {};
      for (const [tab, patch] of Object.entries<any>(payload.patches || {})) {
        const next = (sheetData[tab] || []).map((r) => r.slice());
        for (const chunk of patch.ranges || []) {
          for (let i = 0; i < chunk.rows.length; i++) {
            next[chunk.startRow - 1 + i] = chunk.rows[i].map((c: unknown) => (c == null ? '' : String(c)));
          }
        }
        sheetData[tab] = next;
        newRawHashes[tab] = hashMatrix(next);
      }
      for (const [tab, rows] of Object.entries<any>(payload.data || {})) {
        sheetData[tab] = rows.map((r: unknown[]) => r.map((c) => (c == null ? '' : String(c))));
        newRawHashes[tab] = hashMatrix(sheetData[tab]);
      }
      return new Response(
        JSON.stringify({
          ok: true,
          mode: 'pushed',
          schemaVersion: '2026.12-GAS5',
          newRawHashes,
          syncedAt: new Date().toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const newRawHashes: Record<string, string> = {};
    for (const [tab, rows] of Object.entries<any>(payload.data || {})) {
      sheetData[tab] = rows.map((r: unknown[]) => r.map((c) => (c == null ? '' : String(c))));
      newRawHashes[tab] = hashMatrix(sheetData[tab]);
    }
    return new Response(
      JSON.stringify({
        ok: true,
        schemaVersion: '2026.12-GAS5',
        spreadsheetId: 'sheet_fast_save_001',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_fast_save_001/edit',
        title: 'SIPUS Fast Save',
        newRawHashes,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setup = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'adminfast', full_name: 'Admin Fast', password: 'PasswordKuat123' },
  });
  const token = setup.data.token as string;
  const master = await ctx.req('/master/all', { token });
  const siswaType = master.data.member_types.find((mt: any) => mt.code === 'SISWA');

  await ctx.req('/members', {
    method: 'POST',
    token,
    body: { member_number: 'ANG-FS-001', full_name: 'Siswa Cepat', gender: 'L', member_type_id: siswaType.id, status: 'AKTIF' },
  });
  await ctx.req('/catalog/titles', {
    method: 'POST',
    token,
    body: { title: 'Buku Cepat', author: 'Pengarang', copies: [{ accession_number: 'FS-001' }] },
  });
  await ctx.req('/sheets/connect-apps-script', { method: 'POST', token, body: { url: gasUrl, mode: 'push' } });
  await ctx.req('/sheets/sync-auto', { method: 'POST', token });

  // Simulate real slow Google Apps Script latency (1.2s)
  smartPushDelayMs = 1200;
  const t0 = performance.now();
  const borrowRes = await ctx.req('/opac/borrow', {
    method: 'POST',
    body: { member_number: 'ANG-FS-001', accession_number: 'FS-001', notes: 'Uji cepat' },
  });
  const elapsedMs = performance.now() - t0;

  assert.equal(borrowRes.status, 201);
  assert.ok(elapsedMs < 700, `Expected fast response (<700ms), got ${Math.round(elapsedMs)}ms`);
  assert.equal(borrowRes.data.sheetsSync?.connected, true);
  assert.equal(borrowRes.data.sheetsSync?.synced, false);
  assert.equal(borrowRes.data.sheetsSync?.queued, true);
  assert.equal(borrowRes.data.sheetsSync?.background, true);

  // Wait for background push to finish and verify Spreadsheet received both Sirkulasi & Eksemplar updates
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(
    sheetData.Sirkulasi.some((r) => r[1] === borrowRes.data.loan.loan_code && r[10] === 'DIPINJAM'),
    'Background sync must persist loan row in Sirkulasi'
  );
  assert.ok(
    sheetData.Eksemplar.some((r) => r[2] === 'FS-001' && r[9] === 'DIPINJAM'),
    'Background sync must mark copy DIPINJAM in Eksemplar'
  );
});

test('39. Delete Master Class: removes unused class, logs audit, rejects invalid/missing/in-use class, and syncs deletion to Google Sheets without resurrection', async (t) => {
  const ctx = await startTestServer();
  const gasUrl = 'https://script.google.com/macros/s/sipus-del-class-test/exec';
  const origFetch = globalThis.fetch;
  const sheetData: Record<string, string[][]> = {};
  const hashMatrix = (rows: unknown[][] | undefined) => {
    const trimmed = (rows || []).slice();
    while (trimmed.length > 0 && trimmed[trimmed.length - 1].every((c) => String(c ?? '') === '')) trimmed.pop();
    return crypto.createHash('sha256').update(JSON.stringify(trimmed), 'utf8').digest('hex');
  };

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.startsWith('https://script.google.com/')) return origFetch(input, init);
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    if (payload.action === 'ping') {
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: '2026.12-GAS5',
          spreadsheetId: 'sheet_del_class_001',
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_del_class_001/edit',
          title: 'SIPUS Del Class',
          autoSyncOnChange: true,
          triggersInstalled: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'pull') {
      const tabs: string[] = Array.isArray(payload.tabs) ? payload.tabs : Object.keys(sheetData);
      return new Response(
        JSON.stringify({
          ok: true,
          schemaVersion: '2026.12-GAS5',
          spreadsheetId: 'sheet_del_class_001',
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_del_class_001/edit',
          title: 'SIPUS Del Class',
          valueRanges: tabs.map((tab) => ({
            range: `${tab}!A:ZZ`,
            values: sheetData[tab] || [],
            rawHash: hashMatrix(sheetData[tab]),
          })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (payload.action === 'smart_push') {
      const newRawHashes: Record<string, string> = {};
      for (const [tab, patch] of Object.entries<any>(payload.patches || {})) {
        const next = (sheetData[tab] || []).map((r) => r.slice());
        for (const chunk of patch.ranges || []) {
          for (let i = 0; i < chunk.rows.length; i++) {
            next[chunk.startRow - 1 + i] = chunk.rows[i].map((c: unknown) => (c == null ? '' : String(c)));
          }
        }
        sheetData[tab] = next;
        newRawHashes[tab] = hashMatrix(next);
      }
      for (const [tab, rows] of Object.entries<any>(payload.data || {})) {
        sheetData[tab] = rows.map((r: unknown[]) => r.map((c) => (c == null ? '' : String(c))));
        newRawHashes[tab] = hashMatrix(sheetData[tab]);
      }
      return new Response(
        JSON.stringify({ ok: true, mode: 'pushed', schemaVersion: '2026.12-GAS5', newRawHashes, syncedAt: new Date().toISOString() }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const newRawHashes: Record<string, string> = {};
    for (const [tab, rows] of Object.entries<any>(payload.data || {})) {
      sheetData[tab] = rows.map((r: unknown[]) => r.map((c) => (c == null ? '' : String(c))));
      newRawHashes[tab] = hashMatrix(sheetData[tab]);
    }
    return new Response(
      JSON.stringify({
        ok: true,
        schemaVersion: '2026.12-GAS5',
        spreadsheetId: 'sheet_del_class_001',
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet_del_class_001/edit',
        title: 'SIPUS Del Class',
        newRawHashes,
        syncedAt: new Date().toISOString(),
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  t.after(async () => {
    globalThis.fetch = origFetch;
    await ctx.close();
  });

  const setup = await ctx.req('/auth/setup', {
    method: 'POST',
    body: { username: 'admindel', full_name: 'Admin Del', password: 'PasswordKuat123' },
  });
  const token = setup.data.token as string;

  // Create an unused class (X-A) and an in-use class (X-B)
  const createUnused = await ctx.req('/master/classes', {
    method: 'POST',
    token,
    body: { name: 'X-A', level: 'Kelas X' },
  });
  assert.equal(createUnused.status, 201);
  const unusedId = createUnused.data.id as number;

  const createInUse = await ctx.req('/master/classes', {
    method: 'POST',
    token,
    body: { name: 'X-B', level: 'Kelas X' },
  });
  assert.equal(createInUse.status, 201);
  const inUseId = createInUse.data.id as number;

  const masterBefore = await ctx.req('/master/all', { token });
  const siswaType = masterBefore.data.member_types.find((mt: any) => mt.code === 'SISWA');
  assert.ok(masterBefore.data.classes.some((c: any) => c.id === unusedId && c.name === 'X-A'));

  const addMember = await ctx.req('/members', {
    method: 'POST',
    token,
    body: {
      member_number: 'ANG-CL-001',
      full_name: 'Siswa Kelas XB',
      gender: 'P',
      member_type_id: siswaType.id,
      class_id: inUseId,
      status: 'AKTIF',
    },
  });
  assert.equal(addMember.status, 201);

  // Connect Sheets & perform initial sync so X-A exists in sheetData.Master_Kelas_Rak_Kategori
  await ctx.req('/sheets/connect-apps-script', { method: 'POST', token, body: { url: gasUrl, mode: 'push' } });
  await ctx.req('/sheets/sync-auto', { method: 'POST', token });
  assert.ok(
    sheetData.Master_Kelas_Rak_Kategori.some((r) => r[0] === 'KELAS' && r[1] === 'X-A'),
    'Class X-A must initially be pushed to Master_Kelas_Rak_Kategori'
  );

  // Invalid ID -> 400
  const invalidRes = await ctx.req('/master/classes/abc', { method: 'DELETE', token });
  assert.equal(invalidRes.status, 400);

  // Missing ID -> 404
  const missingRes = await ctx.req('/master/classes/999999', { method: 'DELETE', token });
  assert.equal(missingRes.status, 404);

  // In-use class -> 409
  const inUseRes = await ctx.req(`/master/classes/${inUseId}`, { method: 'DELETE', token });
  assert.equal(inUseRes.status, 409);
  assert.match(String(inUseRes.data.error || ''), /masih digunakan oleh 1 anggota/i);

  // Also test race condition: block smart_push/push while DELETE runs so stale X-A stays in Sheet,
  // then verify sync-auto does NOT resurrect X-A and pushes the deletion back to Sheet
  let blockPushes = true;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(gasUrl) && init?.body && blockPushes) {
      const p = JSON.parse(String(init.body));
      if (p.action === 'smart_push' || p.action === 'push') {
        return new Response(JSON.stringify({ ok: false, error: 'transient outage' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    return prevFetch(input, init);
  }) as typeof fetch;

  // Delete unused class -> 200
  const delRes = await ctx.req(`/master/classes/${unusedId}`, { method: 'DELETE', token });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.ok, true);
  assert.equal(delRes.data.deletedId, unusedId);
  assert.equal(delRes.data.name, 'X-A');

  // Removed from /master/all
  const masterAfter = await ctx.req('/master/all', { token });
  assert.ok(!masterAfter.data.classes.some((c: any) => c.id === unusedId));
  assert.ok(masterAfter.data.classes.some((c: any) => c.id === inUseId));

  // Audit log recorded
  const auditRes = await ctx.req('/audit-logs?action=CLASS_DELETED', { token });
  assert.ok(auditRes.data.logs.some((l: any) => l.action === 'CLASS_DELETED' && String(l.entity_id) === String(unusedId)));

  // Wait for failed initial auto-push attempt; X-A is still in sheetData!
  await new Promise((r) => setTimeout(r, 350));
  assert.ok(
    sheetData.Master_Kelas_Rak_Kategori.some((r) => r[0] === 'KELAS' && r[1] === 'X-A'),
    'Precondition: stale X-A still in Sheet after transient push failure'
  );

  // Restore push availability; sync-auto pulls stale X-A first, must NOT resurrect it, and must push deletion back
  blockPushes = false;
  await ctx.req('/sheets/sync-auto', { method: 'POST', token });
  const finalMaster = await ctx.req('/master/all', { token });
  assert.ok(!finalMaster.data.classes.some((c: any) => c.name === 'X-A'), 'Locally deleted class X-A must NOT resurrect on pull');
  assert.ok(
    !sheetData.Master_Kelas_Rak_Kategori.some((r) => r[0] === 'KELAS' && r[1] === 'X-A'),
    'Deleted class X-A must be removed from Master_Kelas_Rak_Kategori after sync-auto pushes back'
  );
});

























