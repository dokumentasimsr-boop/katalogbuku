import crypto from 'node:crypto';
import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { withImmediateTransaction } from '../db.ts';
import { writeAuditLog } from '../audit.ts';
import { type AuthenticatedRequest, cleanStr, getClientIp, requireAuth, requireRoles } from '../security.ts';
import {
  buildOpnameRecap,
  DDC_HUNDRED_LABELS,
  getSchoolPrintDefaults,
  isDamagedFinding,
  lookupLastBorrowerSnapshot,
  normalizeDamageCategory,
  recomputeOpnameTotals,
  VALID_OPNAME_FINDINGS,
} from '../stockOpnameService.ts';
import {
  clearDeletedOpnameCode,
  getSheetsIntegrationStatus,
  hasActiveStockOpnameSession,
  recordDeletedOpnameCode,
  resumeAndSyncAfterStockOpname,
  setAppsScriptAutoSyncRemote,
  setAutoSyncPauseState,
  syncMutationToSheetsNow,
} from '../sheetsSync.ts';

function formatUtcTimestampSql(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 23);
}

function buildScopeFilter(
  db: DatabaseSync,
  scopeType: 'ALL' | 'RAK' | 'DDC',
  scopeValue: string
): { ok: true; scopeLabel: string; whereClause: string; params: Array<string | number> } | { ok: false; error: string } {
  let scopeLabel = 'Seluruh Koleksi (Semua Rak & DDC)';
  let whereClause = "bc.archived_at IS NULL AND bc.status != 'DIHAPUS' AND t.archived_at IS NULL";
  const params: Array<string | number> = [];

  if (scopeType === 'RAK') {
    if (!scopeValue) {
      return { ok: false, error: 'Pilih lokasi rak terlebih dahulu untuk stock opname berdasarkan Rak.' };
    }
    if (scopeValue.toUpperCase() === 'TANPA_RAK') {
      whereClause += ' AND bc.rack_id IS NULL';
      scopeLabel = 'Rak: Belum Ditempatkan di Rak';
    } else {
      const rackRow = db
        .prepare('SELECT id, code, name FROM racks WHERE id = ? OR UPPER(code) = UPPER(?) LIMIT 1')
        .get(Number(scopeValue) || -1, scopeValue) as { id: number; code: string; name: string } | undefined;
      if (!rackRow) {
        return { ok: false, error: 'Lokasi rak yang dipilih tidak ditemukan.' };
      }
      whereClause += ' AND bc.rack_id = ?';
      params.push(rackRow.id);
      scopeLabel = `Rak ${rackRow.code} — ${rackRow.name}`;
    }
  } else if (scopeType === 'DDC') {
    if (!scopeValue) {
      return { ok: false, error: 'Pilih klasifikasi DDC terlebih dahulu untuk stock opname berdasarkan DDC.' };
    }
    if (scopeValue.toUpperCase() === 'TANPA_DDC') {
      whereClause += " AND TRIM(COALESCE(t.ddc_class, '')) = ''";
      scopeLabel = 'Klasifikasi DDC: Belum Diklasifikasi';
    } else if (/^[0-9]00$/.test(scopeValue)) {
      whereClause += " AND substr(TRIM(COALESCE(t.ddc_class, '')), 1, 1) = ?";
      params.push(scopeValue[0]);
      scopeLabel = `Klasifikasi DDC ${DDC_HUNDRED_LABELS[scopeValue] || scopeValue}`;
    } else {
      whereClause += " AND UPPER(TRIM(COALESCE(t.ddc_class, ''))) LIKE UPPER(?) || '%'";
      params.push(scopeValue);
      scopeLabel = `Klasifikasi DDC ${scopeValue}`;
    }
  }

  return { ok: true, scopeLabel, whereClause, params };
}

const VALID_DOC_TYPES = [
  'SURAT_MASUK',
  'SURAT_KELUAR',
  'NOTULEN',
  'PROGRAM_KERJA',
  'SOP',
  'USULAN_PENGADAAN',
  'PENERIMAAN_KOLEKSI',
  'HIBAH',
  'PENGHAPUSAN',
  'PEMELIHARAAN',
  'CHECKLIST_RUANG',
  'CHECKLIST_PENGELOLAAN',
];

export function createAdminDocsRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/admin-docs', requireAuth, (req, res) => {
    const docType = cleanStr(req.query.doc_type, 40);
    let docs;
    if (docType) {
      docs = db
        .prepare('SELECT * FROM admin_documents WHERE doc_type = ? ORDER BY doc_date DESC, id DESC LIMIT 200')
        .all(docType);
    } else {
      docs = db.prepare('SELECT * FROM admin_documents ORDER BY doc_date DESC, id DESC LIMIT 200').all();
    }
    res.json({ docs });
  });

  router.post(
    '/admin-docs',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const docType = cleanStr(req.body?.doc_type, 40);
      const title = cleanStr(req.body?.title, 200);
      if (!VALID_DOC_TYPES.includes(docType)) {
        return res.status(400).json({ error: 'Jenis dokumen administrasi tidak valid.' });
      }
      if (!title) return res.status(400).json({ error: 'Judul/perihal dokumen wajib diisi.' });

      const docNumber = cleanStr(req.body?.doc_number, 60);
      const docDate = cleanStr(req.body?.doc_date, 20) || new Date().toISOString().slice(0, 10);
      const partyUnit = cleanStr(req.body?.party_unit, 150);
      const summary = cleanStr(req.body?.summary, 2000);
      const metadataJson = JSON.stringify(req.body?.metadata && typeof req.body.metadata === 'object' ? req.body.metadata : {});
      const status = cleanStr(req.body?.status, 20) || 'DIAJUKAN';

      const info = db
        .prepare(
          `INSERT INTO admin_documents (doc_type, doc_number, doc_date, title, party_unit, summary, metadata_json, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(docType, docNumber, docDate, title, partyUnit, summary, metadataJson, status, req.user!.full_name);

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'ADMIN_DOC_CREATED',
        entityType: 'ADMIN_DOC',
        entityId: Number(info.lastInsertRowid),
        detail: { docType, docNumber, title },
        ipAddress: getClientIp(req),
      });

      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  router.patch(
    '/admin-docs/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM admin_documents WHERE id = ?').get(id) as
        | { id: number; status: string }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Dokumen tidak ditemukan.' });

      const status = req.body?.status ? cleanStr(req.body.status, 20) : undefined;
      if (status === 'DISETUJUI' && req.user!.role === 'PETUGAS') {
        return res.status(403).json({ error: 'Pengesahan dokumen hanya dapat dilakukan oleh Kepala Perpustakaan atau Super Admin.' });
      }

      if (req.body?.metadata && typeof req.body.metadata === 'object') {
        db.prepare('UPDATE admin_documents SET metadata_json = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
          JSON.stringify(req.body.metadata),
          id
        );
      }
      if (req.body?.summary !== undefined) {
        db.prepare('UPDATE admin_documents SET summary = ?, updated_at = datetime(\'now\') WHERE id = ?').run(
          cleanStr(req.body.summary, 2000),
          id
        );
      }
      if (status) {
        if (status === 'DISETUJUI') {
          db.prepare(
            "UPDATE admin_documents SET status = ?, approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
          ).run(status, req.user!.full_name, id);
        } else {
          db.prepare("UPDATE admin_documents SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, id);
        }
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'ADMIN_DOC_UPDATED',
        entityType: 'ADMIN_DOC',
        entityId: id,
        detail: { status },
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true });
    }
  );

  // Stock Opname (SOP-07 & F-09)
  router.get('/stock-opnames/scope-options', requireAuth, (req, res) => {
    void req;
    const racks = db
      .prepare(
        `SELECT r.id, r.code, r.name, r.location_detail, COUNT(bc.id) as copy_count
         FROM racks r
         LEFT JOIN book_copies bc ON bc.rack_id = r.id AND bc.archived_at IS NULL AND bc.status != 'DIHAPUS'
         WHERE r.is_active = 1
         GROUP BY r.id
         ORDER BY r.code ASC`
      )
      .all() as Array<{ id: number; code: string; name: string; location_detail: string; copy_count: number }>;

    const noRackCount = (
      db
        .prepare("SELECT COUNT(*) as cnt FROM book_copies WHERE rack_id IS NULL AND archived_at IS NULL AND status != 'DIHAPUS'")
        .get() as { cnt: number }
    ).cnt;

    const totalCopies = (
      db
        .prepare("SELECT COUNT(*) as cnt FROM book_copies WHERE archived_at IS NULL AND status != 'DIHAPUS'")
        .get() as { cnt: number }
    ).cnt;

    const ddcRawRows = db
      .prepare(
        `SELECT TRIM(COALESCE(t.ddc_class, '')) as ddc_class, COUNT(bc.id) as copy_count
         FROM book_copies bc
         JOIN book_titles t ON t.id = bc.title_id
         WHERE bc.archived_at IS NULL AND bc.status != 'DIHAPUS' AND t.archived_at IS NULL
         GROUP BY TRIM(COALESCE(t.ddc_class, ''))`
      )
      .all() as Array<{ ddc_class: string; copy_count: number }>;

    const hundredBuckets = new Map<string, number>();
    let noDdcCount = 0;
    const exactDdcMap = new Map<string, number>();

    for (const row of ddcRawRows) {
      const code = row.ddc_class.trim();
      const cnt = Number(row.copy_count || 0);
      if (!code) {
        noDdcCount += cnt;
        continue;
      }
      exactDdcMap.set(code, (exactDdcMap.get(code) || 0) + cnt);
      const firstDigit = code[0];
      if (/^[0-9]$/.test(firstDigit)) {
        const key = `${firstDigit}00`;
        hundredBuckets.set(key, (hundredBuckets.get(key) || 0) + cnt);
      }
    }

    const ddcOptions: Array<{ value: string; label: string; copy_count: number; kind: 'DIVISION' | 'EXACT' | 'EMPTY' }> = [];
    for (const [divCode, divLabel] of Object.entries(DDC_HUNDRED_LABELS)) {
      const cnt = hundredBuckets.get(divCode) || 0;
      if (cnt > 0) {
        ddcOptions.push({ value: divCode, label: divLabel, copy_count: cnt, kind: 'DIVISION' });
      }
    }
    for (const [exactCode, cnt] of Array.from(exactDdcMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
      if (!/^[0-9]00$/.test(exactCode)) {
        ddcOptions.push({
          value: exactCode,
          label: `DDC Spesifik: ${exactCode}`,
          copy_count: cnt,
          kind: 'EXACT',
        });
      }
    }
    ddcOptions.push({
      value: 'TANPA_DDC',
      label: 'Belum Memiliki Nomor Klasifikasi DDC',
      copy_count: noDdcCount,
      kind: 'EMPTY',
    });

    res.json({
      totalCopies,
      racks: [
        ...racks.map((r) => ({
          value: r.code,
          id: r.id,
          code: r.code,
          name: r.name,
          label: `${r.code} — ${r.name}`,
          copy_count: Number(r.copy_count || 0),
        })),
        {
          value: 'TANPA_RAK',
          id: null,
          code: 'TANPA_RAK',
          name: 'Belum Ditempatkan di Rak',
          label: 'Tanpa Rak (Belum Ditempatkan)',
          copy_count: noRackCount,
        },
      ],
      ddcOptions,
      defaults: getSchoolPrintDefaults(db),
    });
  });

  router.get('/stock-opnames', requireAuth, (_req, res) => {
    const list = db
      .prepare(
        "SELECT * FROM stock_opnames ORDER BY replace(replace(COALESCE(NULLIF(updated_at, ''), created_at), 'T', ' '), 'Z', '') DESC, id DESC LIMIT 200"
      )
      .all() as Array<Record<string, any>>;
    res.json({
      stock_opnames: list.map((row, idx) => ({
        ...row,
        is_latest: idx === 0,
        recap: buildOpnameRecap(row),
      })),
    });
  });

  router.get('/stock-opnames/:id', requireAuth, (req, res) => {
    const id = Number(req.params.id);
    const header = db.prepare('SELECT * FROM stock_opnames WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!header) return res.status(404).json({ error: 'Data stock opname tidak ditemukan.' });

    const latestRow = db
      .prepare(
        "SELECT id FROM stock_opnames ORDER BY replace(replace(COALESCE(NULLIF(updated_at, ''), created_at), 'T', ' '), 'Z', '') DESC, id DESC LIMIT 1"
      )
      .get() as { id: number } | undefined;

    const items = db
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
                ) as publisher_year,
                COALESCE(bc.status, soi.last_system_status, 'TERSEDIA') as copy_status,
                COALESCE(bc.condition, 'BAIK') as copy_condition,
                COALESCE(r.code, NULLIF(soi.rack_code_snapshot, ''), '') as rack_code,
                COALESCE(r.name, '') as rack_name
         FROM stock_opname_items soi
         LEFT JOIN book_copies bc ON bc.id = soi.copy_id
         LEFT JOIN book_titles t ON t.id = bc.title_id
         LEFT JOIN racks r ON r.id = bc.rack_id
         WHERE soi.opname_id = ?
         ORDER BY soi.accession_number_snapshot ASC`
      )
      .all(id) as Array<Record<string, any>>;

    const recap = buildOpnameRecap(header);
    const damaged_items = items.filter((it) => isDamagedFinding(it.finding));
    const missing_items = items.filter((it) => String(it.finding || '').toUpperCase() === 'TIDAK_DITEMUKAN');

    res.json({
      stock_opname: {
        ...header,
        is_latest: Boolean(latestRow && Number(latestRow.id) === Number(header.id)),
      },
      recap,
      items,
      damaged_items,
      missing_items,
      defaults: getSchoolPrintDefaults(db),
    });
  });

  router.post(
    '/stock-opnames',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const opnameDate = cleanStr(req.body?.opname_date, 20) || new Date().toISOString().slice(0, 10);
      const rawScopeType = cleanStr(req.body?.scope_type, 20).toUpperCase();
      const scopeType: 'ALL' | 'RAK' | 'DDC' =
        rawScopeType === 'RAK' || rawScopeType === 'DDC' ? rawScopeType : 'ALL';
      const scopeValue = cleanStr(req.body?.scope_value, 60);
      const defaults = getSchoolPrintDefaults(db);

      const teamMembers = cleanStr(req.body?.team_members, 250) || req.user!.full_name;
      const baNumber = cleanStr(req.body?.ba_number, 100);
      const academicYear = cleanStr(req.body?.academic_year, 30) || defaults.academicYear;
      const headmasterName = cleanStr(req.body?.headmaster_name, 140) || defaults.headmasterName;
      const headmasterNiy = cleanStr(req.body?.headmaster_niy, 60) || '-';
      const headLibraryName = cleanStr(req.body?.head_library_name, 140) || defaults.headLibraryName;
      const headLibraryNiy = cleanStr(req.body?.head_library_niy, 60) || '-';
      const executorName = cleanStr(req.body?.executor_name, 140) || teamMembers;
      const executorNiy = cleanStr(req.body?.executor_niy, 60) || '-';

      const scopeCheck = buildScopeFilter(db, scopeType, scopeValue);
      if (!scopeCheck.ok) {
        return res.status(400).json({ error: scopeCheck.error });
      }
      const { scopeLabel, whereClause, params } = scopeCheck;

      const opnameCode = `SO-${opnameDate.replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

      const copies = db
        .prepare(
          `SELECT bc.id, bc.accession_number, bc.barcode, bc.status as copy_status, bc.condition as copy_condition,
                  t.title, t.author, t.publisher, t.publish_year, t.ddc_class,
                  COALESCE(r.code, '') as rack_code,
                  EXISTS (
                    SELECT 1 FROM loans l WHERE l.copy_id = bc.id AND l.status IN ('DIPINJAM','TERLAMBAT')
                  ) as has_active_loan
           FROM book_copies bc
           JOIN book_titles t ON t.id = bc.title_id
           LEFT JOIN racks r ON r.id = bc.rack_id
           WHERE ${whereClause}
           ORDER BY bc.accession_number ASC`
        )
        .all(...params) as Array<{
        id: number;
        accession_number: string;
        barcode: string;
        copy_status: string;
        copy_condition: string;
        title: string;
        author: string;
        publisher: string;
        publish_year: string;
        ddc_class: string;
        rack_code: string;
        has_active_loan: number;
      }>;

      if (copies.length === 0) {
        return res.status(400).json({ error: `Tidak ada eksemplar koleksi pada cakupan "${scopeLabel}".` });
      }

      const nowStamp = formatUtcTimestampSql();
      const result = withImmediateTransaction(db, () => {
        const info = db
          .prepare(
            `INSERT INTO stock_opnames (
               opname_code, opname_date, scope_type, scope_value, scope_label,
               ba_number, academic_year, headmaster_name, headmaster_niy,
               head_library_name, head_library_niy, executor_name, executor_niy,
               team_members, total_expected, status, created_by, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BERJALAN', ?, ?)`
          )
          .run(
            opnameCode,
            opnameDate,
            scopeType,
            scopeValue,
            scopeLabel,
            baNumber,
            academicYear,
            headmasterName,
            headmasterNiy,
            headLibraryName,
            headLibraryNiy,
            executorName,
            executorNiy,
            teamMembers,
            copies.length,
            req.user!.full_name,
            nowStamp
          );

        const opnameId = Number(info.lastInsertRowid);
        const insItem = db.prepare(
          `INSERT INTO stock_opname_items (
             opname_id, copy_id, accession_number_snapshot, barcode_snapshot, ddc_class_snapshot,
             title_snapshot, author_snapshot, publisher_year_snapshot, rack_code_snapshot,
             finding, damage_category, physical_damage_detail, follow_up_plan,
             last_system_status, last_borrower_snapshot, checked_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        for (const c of copies) {
          let initialFinding: string = 'SESUAI';
          let damageCategory = '';
          let physicalDetail = '';
          let followUp = '';

          if (c.has_active_loan || c.copy_status === 'DIPINJAM') {
            initialFinding = 'SEDANG_DIPINJAM';
          } else if (c.copy_status === 'HILANG' || c.copy_condition === 'HILANG') {
            initialFinding = 'TIDAK_DITEMUKAN';
            followUp = 'Penelusuran lanjutan & konfirmasi peminjam terakhir';
          } else if (c.copy_condition === 'RUSAK_BERAT' || c.copy_status === 'RUSAK') {
            initialFinding = 'RUSAK_BERAT';
            damageCategory = 'Rusak Berat';
            physicalDetail = 'Kerusakan berat / usang';
            followUp = 'Usul penyiangan / penghapusan koleksi';
          } else if (c.copy_condition === 'RUSAK_RINGAN' || c.copy_status === 'PERBAIKAN') {
            initialFinding = 'RUSAK_RINGAN';
            damageCategory = 'Rusak Ringan';
            physicalDetail = 'Perlu perbaikan fisik / penjilidan ulang';
            followUp = 'Perbaikan fisik & cetak ulang label';
          }

          const pubYear = [c.publisher, c.publish_year].filter(Boolean).join(' / ') || '-';
          const lastBorrower = lookupLastBorrowerSnapshot(db, c.id);

          insItem.run(
            opnameId,
            c.id,
            c.accession_number,
            c.barcode || c.accession_number,
            c.ddc_class || '',
            c.title,
            c.author || '-',
            pubYear,
            c.rack_code || '',
            initialFinding,
            damageCategory,
            physicalDetail,
            followUp,
            c.copy_status,
            lastBorrower,
            req.user!.full_name
          );
        }

        const totals = recomputeOpnameTotals(db, opnameId);

        clearDeletedOpnameCode(db, opnameCode, req.user!.username);

        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'STOCK_OPNAME_STARTED',
          entityType: 'STOCK_OPNAME',
          entityId: opnameId,
          detail: { opnameCode, scopeType, scopeValue, scopeLabel, ...totals },
          ipAddress: getClientIp(req),
        });

        return { id: opnameId, opnameCode, scopeLabel, totals };
      });

      const pauseMinutesRaw = Number(req.body?.auto_sync_pause_minutes || 0);
      let sheetsStatus = getSheetsIntegrationStatus(db);
      if (sheetsStatus.connected && Number.isFinite(pauseMinutesRaw) && pauseMinutesRaw > 0) {
        const clampedMins = Math.min(240, Math.max(1, Math.round(pauseMinutesRaw)));
        sheetsStatus = setAutoSyncPauseState(db, {
          enabled: false,
          durationMinutes: clampedMins,
          reason: 'stock_opname',
          actorUsername: req.user!.username,
        });
        db.prepare(
          `INSERT INTO library_settings (key, value, updated_at, updated_by)
           VALUES ('google_sheets_dirty', '1', datetime('now'), ?)
           ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now'), updated_by = excluded.updated_by`
        ).run(req.user!.username);
        res.locals.sheetsAutoSyncHandled = true;
        await Promise.race([
          setAppsScriptAutoSyncRemote(db, false, req.user!.username),
          new Promise<void>((resolve) => setTimeout(resolve, 1200)),
        ]);
      }

      res.status(201).json({ ...result, sheetsStatus });
    }
  );

  router.patch(
    '/stock-opnames/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const opnameId = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM stock_opnames WHERE id = ?').get(opnameId) as
        | Record<string, any>
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Sesi stock opname tidak ditemukan.' });

      const opnameDate = req.body?.opname_date !== undefined ? cleanStr(req.body.opname_date, 20) || existing.opname_date : existing.opname_date;
      const baNumber = req.body?.ba_number !== undefined ? cleanStr(req.body.ba_number, 100) : existing.ba_number;
      const academicYear = req.body?.academic_year !== undefined ? cleanStr(req.body.academic_year, 30) : existing.academic_year;
      const headmasterName = req.body?.headmaster_name !== undefined ? cleanStr(req.body.headmaster_name, 140) : existing.headmaster_name;
      const headmasterNiy = req.body?.headmaster_niy !== undefined ? cleanStr(req.body.headmaster_niy, 60) : existing.headmaster_niy;
      const headLibraryName = req.body?.head_library_name !== undefined ? cleanStr(req.body.head_library_name, 140) : existing.head_library_name;
      const headLibraryNiy = req.body?.head_library_niy !== undefined ? cleanStr(req.body.head_library_niy, 60) : existing.head_library_niy;
      const executorName = req.body?.executor_name !== undefined ? cleanStr(req.body.executor_name, 140) : existing.executor_name;
      const executorNiy = req.body?.executor_niy !== undefined ? cleanStr(req.body.executor_niy, 60) : existing.executor_niy;
      const teamMembers = req.body?.team_members !== undefined ? cleanStr(req.body.team_members, 250) : existing.team_members;
      const discrepancyNotes = req.body?.discrepancy_notes !== undefined ? cleanStr(req.body.discrepancy_notes, 1000) : existing.discrepancy_notes;
      const recommendations = req.body?.recommendations !== undefined ? cleanStr(req.body.recommendations, 1000) : existing.recommendations;

      db.prepare(
        `UPDATE stock_opnames
         SET opname_date = ?, ba_number = ?, academic_year = ?, headmaster_name = ?, headmaster_niy = ?,
             head_library_name = ?, head_library_niy = ?, executor_name = ?, executor_niy = ?,
             team_members = ?, discrepancy_notes = ?, recommendations = ?
         WHERE id = ?`
      ).run(
        opnameDate,
        baNumber,
        academicYear,
        headmasterName,
        headmasterNiy,
        headLibraryName,
        headLibraryNiy,
        executorName,
        executorNiy,
        teamMembers,
        discrepancyNotes,
        recommendations,
        opnameId
      );

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'STOCK_OPNAME_METADATA_UPDATED',
        entityType: 'STOCK_OPNAME',
        entityId: opnameId,
        ipAddress: getClientIp(req),
      });

      const updated = db.prepare('SELECT * FROM stock_opnames WHERE id = ?').get(opnameId);
      res.json({ ok: true, stock_opname: updated });
    }
  );

  router.patch(
    '/stock-opnames/:id/items/:itemId',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const opnameId = Number(req.params.id);
      const itemId = Number(req.params.itemId);
      const opname = db.prepare('SELECT id, status FROM stock_opnames WHERE id = ?').get(opnameId) as
        | { id: number; status: string }
        | undefined;
      if (!opname) return res.status(404).json({ error: 'Sesi stock opname tidak ditemukan.' });
      if (opname.status === 'DISAHKAN') {
        return res.status(409).json({ error: 'Stock opname sudah disahkan dan dikunci.' });
      }

      const existingItem = db
        .prepare('SELECT * FROM stock_opname_items WHERE id = ? AND opname_id = ?')
        .get(itemId, opnameId) as Record<string, any> | undefined;
      if (!existingItem) return res.status(404).json({ error: 'Item stock opname tidak ditemukan.' });

      const finding = (cleanStr(req.body?.finding, 30) || existingItem.finding).toUpperCase();
      if (!VALID_OPNAME_FINDINGS.includes(finding as any)) {
        return res.status(400).json({ error: 'Status temuan stock opname tidak valid.' });
      }

      const damageCategory =
        req.body?.damage_category !== undefined
          ? normalizeDamageCategory(finding, cleanStr(req.body.damage_category, 40))
          : normalizeDamageCategory(finding, existingItem.damage_category);

      const physicalDamageDetail =
        req.body?.physical_damage_detail !== undefined
          ? cleanStr(req.body.physical_damage_detail, 300)
          : existingItem.physical_damage_detail || '';

      const followUpPlan =
        req.body?.follow_up_plan !== undefined
          ? cleanStr(req.body.follow_up_plan, 300)
          : existingItem.follow_up_plan || '';

      const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 300) : existingItem.notes || '';

      let lastBorrowerSnapshot =
        req.body?.last_borrower_snapshot !== undefined
          ? cleanStr(req.body.last_borrower_snapshot, 200)
          : existingItem.last_borrower_snapshot || '';
      if (finding === 'TIDAK_DITEMUKAN' && (!lastBorrowerSnapshot || lastBorrowerSnapshot === '-')) {
        lastBorrowerSnapshot = lookupLastBorrowerSnapshot(db, Number(existingItem.copy_id));
      }

      const totals = withImmediateTransaction(db, () => {
        db.prepare(
          `UPDATE stock_opname_items
           SET finding = ?, damage_category = ?, physical_damage_detail = ?, follow_up_plan = ?,
               last_borrower_snapshot = ?, notes = ?, checked_by = ?, checked_at = datetime('now')
           WHERE id = ? AND opname_id = ?`
        ).run(
          finding,
          damageCategory,
          physicalDamageDetail,
          followUpPlan,
          lastBorrowerSnapshot,
          notes,
          req.user!.full_name,
          itemId,
          opnameId
        );
        db.prepare('UPDATE stock_opnames SET updated_at = ? WHERE id = ?').run(formatUtcTimestampSql(), opnameId);
        return recomputeOpnameTotals(db, opnameId);
      });

      res.json({ ok: true, totals });
    }
  );

  router.post(
    '/stock-opnames/:id/scan',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const opnameId = Number(req.params.id);
      const code = cleanStr(req.body?.code, 80);
      const finding = (cleanStr(req.body?.finding, 30) || 'SESUAI').toUpperCase();
      if (!code) return res.status(400).json({ error: 'Masukkan nomor induk atau barcode eksemplar.' });
      if (!VALID_OPNAME_FINDINGS.includes(finding as any)) {
        return res.status(400).json({ error: 'Status temuan tidak valid.' });
      }

      const opname = db.prepare('SELECT id, status FROM stock_opnames WHERE id = ?').get(opnameId) as
        | { id: number; status: string }
        | undefined;
      if (!opname) return res.status(404).json({ error: 'Sesi stock opname tidak ditemukan.' });
      if (opname.status === 'DISAHKAN') {
        return res.status(409).json({ error: 'Stock opname sudah disahkan dan dikunci.' });
      }

      const item = db
        .prepare(
          `SELECT * FROM stock_opname_items
           WHERE opname_id = ?
             AND (UPPER(accession_number_snapshot) = UPPER(?) OR UPPER(barcode_snapshot) = UPPER(?))
           LIMIT 1`
        )
        .get(opnameId, code, code) as Record<string, any> | undefined;

      if (!item) {
        return res.status(404).json({
          error: `Nomor induk/barcode "${code}" tidak termasuk dalam daftar cakupan sesi stock opname ini.`,
        });
      }

      const damageCategory = normalizeDamageCategory(finding, cleanStr(req.body?.damage_category, 40));
      const physicalDetail = cleanStr(req.body?.physical_damage_detail, 300) || item.physical_damage_detail || '';
      const followUp = cleanStr(req.body?.follow_up_plan, 300) || item.follow_up_plan || '';
      const notes = cleanStr(req.body?.notes, 300) || item.notes || '';
      const lastBorrower =
        finding === 'TIDAK_DITEMUKAN'
          ? lookupLastBorrowerSnapshot(db, Number(item.copy_id))
          : item.last_borrower_snapshot || '';

      const totals = withImmediateTransaction(db, () => {
        db.prepare(
          `UPDATE stock_opname_items
           SET finding = ?, damage_category = ?, physical_damage_detail = ?, follow_up_plan = ?,
               last_borrower_snapshot = ?, notes = ?, checked_by = ?, checked_at = datetime('now')
           WHERE id = ?`
        ).run(
          finding,
          damageCategory,
          physicalDetail,
          followUp,
          lastBorrower,
          notes,
          req.user!.full_name,
          item.id
        );
        db.prepare('UPDATE stock_opnames SET updated_at = ? WHERE id = ?').run(formatUtcTimestampSql(), opnameId);
        return recomputeOpnameTotals(db, opnameId);
      });

      const updatedItem = db.prepare('SELECT * FROM stock_opname_items WHERE id = ?').get(item.id);
      res.json({ ok: true, item: updatedItem, totals });
    }
  );

  router.post(
    '/stock-opnames/:id/finalize',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    async (req: AuthenticatedRequest, res) => {
      const opnameId = Number(req.params.id);
      const discrepancyNotes = cleanStr(req.body?.discrepancy_notes, 1000);
      const recommendations = cleanStr(req.body?.recommendations, 1000);
      const syncToCatalog = Boolean(req.body?.sync_to_catalog);

      const existing = db.prepare('SELECT id FROM stock_opnames WHERE id = ?').get(opnameId);
      if (!existing) return res.status(404).json({ error: 'Sesi stock opname tidak ditemukan.' });

      const nowStamp = formatUtcTimestampSql();
      withImmediateTransaction(db, () => {
        recomputeOpnameTotals(db, opnameId);
        db.prepare(
          `UPDATE stock_opnames
           SET discrepancy_notes = ?, recommendations = ?, status = 'DISAHKAN', approved_by = ?, approved_at = datetime('now'), updated_at = ?
           WHERE id = ?`
        ).run(discrepancyNotes, recommendations, req.user!.full_name, nowStamp, opnameId);

        if (syncToCatalog) {
          const items = db
            .prepare('SELECT copy_id, finding, notes, physical_damage_detail FROM stock_opname_items WHERE opname_id = ?')
            .all(opnameId) as Array<{ copy_id: number; finding: string; notes: string; physical_damage_detail: string }>;

          for (const it of items) {
            const copy = db.prepare('SELECT id, status FROM book_copies WHERE id = ?').get(it.copy_id) as
              | { id: number; status: string }
              | undefined;
            if (!copy || copy.status === 'DIPINJAM') continue;
            if (it.finding === 'SESUAI') {
              db.prepare("UPDATE book_copies SET condition = 'BAIK', status = 'TERSEDIA', updated_at = datetime('now') WHERE id = ?").run(
                it.copy_id
              );
            } else if (it.finding === 'RUSAK_RINGAN' || it.finding === 'PERLU_KOREKSI') {
              db.prepare(
                "UPDATE book_copies SET condition = 'RUSAK_RINGAN', status = 'PERBAIKAN', updated_at = datetime('now') WHERE id = ?"
              ).run(it.copy_id);
            } else if (it.finding === 'RUSAK_BERAT' || it.finding === 'RUSAK') {
              db.prepare(
                "UPDATE book_copies SET condition = 'RUSAK_BERAT', status = 'RUSAK', updated_at = datetime('now') WHERE id = ?"
              ).run(it.copy_id);
            } else if (it.finding === 'TIDAK_DITEMUKAN') {
              db.prepare("UPDATE book_copies SET condition = 'HILANG', status = 'HILANG', updated_at = datetime('now') WHERE id = ?").run(
                it.copy_id
              );
            }
          }
        }
      });

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'STOCK_OPNAME_APPROVED',
        entityType: 'STOCK_OPNAME',
        entityId: opnameId,
        detail: { syncToCatalog },
        ipAddress: getClientIp(req),
      });

      const googleToken =
        typeof req.headers['x-google-access-token'] === 'string'
          ? req.headers['x-google-access-token'].trim()
          : '';
      const syncOutcome = await resumeAndSyncAfterStockOpname(db, req.user!.username, googleToken || undefined);
      res.locals.sheetsAutoSyncHandled = true;

      res.json({
        ok: true,
        sheetsSync: syncOutcome.sheetsSync,
        sheetsStatus: syncOutcome.status,
      });
    }
  );

  router.post(
    '/stock-opnames/:id/set-latest',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const opnameId = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM stock_opnames WHERE id = ?').get(opnameId) as
        | Record<string, any>
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Sesi stock opname tidak ditemukan.' });

      const refreshFromCatalog = Boolean(req.body?.refresh_from_catalog);
      const nowStamp = formatUtcTimestampSql();
      let addedCount = 0;
      let syncedLoanCount = 0;

      withImmediateTransaction(db, () => {
        if (refreshFromCatalog && existing.status !== 'DISAHKAN') {
          const scopeType = (
            String(existing.scope_type || 'ALL').toUpperCase() === 'RAK'
              ? 'RAK'
              : String(existing.scope_type || 'ALL').toUpperCase() === 'DDC'
              ? 'DDC'
              : 'ALL'
          ) as 'ALL' | 'RAK' | 'DDC';
          const scopeCheck = buildScopeFilter(db, scopeType, String(existing.scope_value || ''));
          if (scopeCheck.ok) {
            const copies = db
              .prepare(
                `SELECT bc.id, bc.accession_number, bc.barcode, bc.status as copy_status, bc.condition as copy_condition,
                        t.title, t.author, t.publisher, t.publish_year, t.ddc_class,
                        COALESCE(r.code, '') as rack_code,
                        EXISTS (
                          SELECT 1 FROM loans l WHERE l.copy_id = bc.id AND l.status IN ('DIPINJAM','TERLAMBAT')
                        ) as has_active_loan
                 FROM book_copies bc
                 JOIN book_titles t ON t.id = bc.title_id
                 LEFT JOIN racks r ON r.id = bc.rack_id
                 WHERE ${scopeCheck.whereClause}
                 ORDER BY bc.accession_number ASC`
              )
              .all(...scopeCheck.params) as Array<{
              id: number;
              accession_number: string;
              barcode: string;
              copy_status: string;
              copy_condition: string;
              title: string;
              author: string;
              publisher: string;
              publish_year: string;
              ddc_class: string;
              rack_code: string;
              has_active_loan: number;
            }>;

            const existingItems = db
              .prepare('SELECT id, copy_id, finding FROM stock_opname_items WHERE opname_id = ?')
              .all(opnameId) as Array<{ id: number; copy_id: number; finding: string }>;
            const byCopyId = new Map(existingItems.map((it) => [Number(it.copy_id), it]));

            const insItem = db.prepare(
              `INSERT INTO stock_opname_items (
                 opname_id, copy_id, accession_number_snapshot, barcode_snapshot, ddc_class_snapshot,
                 title_snapshot, author_snapshot, publisher_year_snapshot, rack_code_snapshot,
                 finding, damage_category, physical_damage_detail, follow_up_plan,
                 last_system_status, last_borrower_snapshot, checked_by
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            );

            for (const c of copies) {
              const pubYear = [c.publisher, c.publish_year].filter(Boolean).join(' / ') || '-';
              const cur = byCopyId.get(Number(c.id));
              if (!cur) {
                let initialFinding: string = 'SESUAI';
                let damageCategory = '';
                let physicalDetail = '';
                let followUp = '';
                if (c.has_active_loan || c.copy_status === 'DIPINJAM') {
                  initialFinding = 'SEDANG_DIPINJAM';
                } else if (c.copy_status === 'HILANG' || c.copy_condition === 'HILANG') {
                  initialFinding = 'TIDAK_DITEMUKAN';
                  followUp = 'Penelusuran lanjutan & konfirmasi peminjam terakhir';
                } else if (c.copy_condition === 'RUSAK_BERAT' || c.copy_status === 'RUSAK') {
                  initialFinding = 'RUSAK_BERAT';
                  damageCategory = 'Rusak Berat';
                  physicalDetail = 'Kerusakan berat / usang';
                  followUp = 'Usul penyiangan / penghapusan koleksi';
                } else if (c.copy_condition === 'RUSAK_RINGAN' || c.copy_status === 'PERBAIKAN') {
                  initialFinding = 'RUSAK_RINGAN';
                  damageCategory = 'Rusak Ringan';
                  physicalDetail = 'Perlu perbaikan fisik / penjilidan ulang';
                  followUp = 'Perbaikan fisik & cetak ulang label';
                }
                const lastBorrower = lookupLastBorrowerSnapshot(db, c.id);
                insItem.run(
                  opnameId,
                  c.id,
                  c.accession_number,
                  c.barcode || c.accession_number,
                  c.ddc_class || '',
                  c.title,
                  c.author || '-',
                  pubYear,
                  c.rack_code || '',
                  initialFinding,
                  damageCategory,
                  physicalDetail,
                  followUp,
                  c.copy_status,
                  lastBorrower,
                  req.user!.full_name
                );
                addedCount++;
              } else {
                db.prepare(
                  `UPDATE stock_opname_items
                   SET barcode_snapshot = ?, ddc_class_snapshot = ?, title_snapshot = ?, author_snapshot = ?,
                       publisher_year_snapshot = ?, rack_code_snapshot = ?
                   WHERE id = ?`
                ).run(
                  c.barcode || c.accession_number,
                  c.ddc_class || '',
                  c.title,
                  c.author || '-',
                  pubYear,
                  c.rack_code || '',
                  cur.id
                );
                if (cur.finding === 'SESUAI' && (c.has_active_loan || c.copy_status === 'DIPINJAM')) {
                  db.prepare(
                    `UPDATE stock_opname_items
                     SET finding = 'SEDANG_DIPINJAM', last_system_status = ?, last_borrower_snapshot = ?
                     WHERE id = ?`
                  ).run(c.copy_status, lookupLastBorrowerSnapshot(db, c.id), cur.id);
                  syncedLoanCount++;
                } else if (cur.finding === 'SEDANG_DIPINJAM' && !c.has_active_loan && c.copy_status === 'TERSEDIA') {
                  db.prepare(
                    `UPDATE stock_opname_items
                     SET finding = 'SESUAI', last_system_status = 'TERSEDIA'
                     WHERE id = ?`
                  ).run(cur.id);
                  syncedLoanCount++;
                }
              }
            }

            if (existingItems.length > 0 || copies.length > 0) {
              recomputeOpnameTotals(db, opnameId);
            }
          }
        }

        db.prepare('UPDATE stock_opnames SET updated_at = ? WHERE id = ?').run(nowStamp, opnameId);
      });

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'STOCK_OPNAME_SET_LATEST',
        entityType: 'STOCK_OPNAME',
        entityId: opnameId,
        detail: {
          opnameCode: existing.opname_code,
          refreshFromCatalog,
          addedCount,
          syncedLoanCount,
        },
        ipAddress: getClientIp(req),
      });

      const googleToken =
        typeof req.headers['x-google-access-token'] === 'string'
          ? req.headers['x-google-access-token'].trim()
          : '';
      const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
      res.locals.sheetsAutoSyncHandled = true;

      const updated = db.prepare('SELECT * FROM stock_opnames WHERE id = ?').get(opnameId) as Record<string, any>;
      res.json({
        ok: true,
        addedCount,
        syncedLoanCount,
        stock_opname: {
          ...updated,
          is_latest: true,
          recap: buildOpnameRecap(updated),
        },
        sheetsSync,
        sheetsStatus: getSheetsIntegrationStatus(db),
      });
    }
  );

  router.delete(
    '/stock-opnames/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const opnameId = Number(req.params.id);
      const deleted = withImmediateTransaction(db, () => {
        const existing = db.prepare('SELECT id, opname_code FROM stock_opnames WHERE id = ?').get(opnameId) as
          | { id: number; opname_code: string }
          | undefined;
        if (!existing) return null;

        db.prepare('DELETE FROM stock_opnames WHERE id = ?').run(opnameId);
        recordDeletedOpnameCode(db, existing.opname_code, req.user!.username);
        db.prepare(
          `INSERT INTO library_settings (key, value, updated_at, updated_by)
           VALUES ('google_sheets_dirty', '1', datetime('now'), ?)
           ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now'), updated_by = excluded.updated_by`
        ).run(req.user!.username);

        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'STOCK_OPNAME_DELETED',
          entityType: 'STOCK_OPNAME',
          entityId: opnameId,
          detail: { opnameCode: existing.opname_code },
          ipAddress: getClientIp(req),
        });
        return existing;
      });
      if (!deleted) return res.status(404).json({ error: 'Sesi stock opname tidak ditemukan.' });

      const pauseReasonRow = db
        .prepare("SELECT value FROM library_settings WHERE key = 'google_sheets_auto_sync_pause_reason'")
        .get() as { value?: string } | undefined;
      const pausedUntilRow = db
        .prepare("SELECT value FROM library_settings WHERE key = 'google_sheets_auto_sync_paused_until'")
        .get() as { value?: string } | undefined;
      const wasStockOpnamePaused =
        Boolean(pausedUntilRow?.value) && (!pauseReasonRow?.value || pauseReasonRow.value === 'stock_opname');

      const googleToken =
        typeof req.headers['x-google-access-token'] === 'string'
          ? req.headers['x-google-access-token'].trim()
          : '';

      if (wasStockOpnamePaused && !hasActiveStockOpnameSession(db)) {
        const syncOutcome = await resumeAndSyncAfterStockOpname(db, req.user!.username, googleToken || undefined);
        res.locals.sheetsAutoSyncHandled = true;
        return res.json({ ok: true, sheetsSync: syncOutcome.sheetsSync, sheetsStatus: syncOutcome.status });
      }

      const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
      res.locals.sheetsAutoSyncHandled = true;
      res.json({ ok: true, sheetsSync, sheetsStatus: getSheetsIntegrationStatus(db) });
    }
  );

  return router;
}
