import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { writeAuditLog } from '../audit.ts';
import {
  createBackupSnapshot,
  resolveBackupDir,
  restoreFromBackupSnapshot,
  verifyAndReadBackupFile,
} from '../backup.ts';
import { purgeDemoData, seedDemoData } from '../demoSeeder.ts';
import {
  type AuthenticatedRequest,
  cleanStr,
  getClientIp,
  requireAuth,
  requireRoles,
  sanitizeUrl,
} from '../security.ts';
import { syncMutationToSheetsNow } from '../sheetsSync.ts';

export function createMasterRouter(db: DatabaseSync, customBackupDir?: string) {
  const router = express.Router();

  // Library settings (Module B & L)
  router.get('/settings', requireAuth, (_req, res) => {
    const rows = db.prepare('SELECT key, value, updated_at, updated_by FROM library_settings').all() as Array<{
      key: string;
      value: string;
      updated_at: string;
      updated_by: string;
    }>;
    const map: Record<string, string> = {};
    for (const r of rows) map[r.key] = r.value;
    res.json({ settings: map, rows });
  });

  router.put(
    '/settings',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const updates = req.body?.settings;
      if (!updates || typeof updates !== 'object') {
        return res.status(400).json({ error: 'Payload pengaturan tidak valid.' });
      }
      const stmt = db.prepare(
        `INSERT INTO library_settings (key, value, updated_at, updated_by)
         VALUES (?, ?, datetime('now'), ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`
      );
      const changedKeys: string[] = [];
      for (const [k, v] of Object.entries(updates)) {
        const key = cleanStr(k, 80);
        if (!/^[a-z0-9_]+$/.test(key)) continue;
        const val = key === 'logo_data_url' ? sanitizeUrl(v) : cleanStr(v, 5000);
        stmt.run(key, val, req.user!.username);
        changedKeys.push(key);
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'SETTINGS_UPDATED',
        entityType: 'SETTINGS',
        detail: { changedKeys },
        ipAddress: getClientIp(req),
      });

      const rows = db.prepare('SELECT key, value FROM library_settings').all() as Array<{ key: string; value: string }>;
      const map: Record<string, string> = {};
      for (const r of rows) map[r.key] = r.value;
      res.json({ settings: map });
    }
  );

  // Master data bundle
  router.get('/master/all', requireAuth, (_req, res) => {
    res.json({
      academic_years: db.prepare('SELECT * FROM academic_years ORDER BY is_active DESC, name DESC').all(),
      classes: db
        .prepare(
          `SELECT c.*, ay.name as academic_year_name
           FROM classes c LEFT JOIN academic_years ay ON ay.id = c.academic_year_id
           ORDER BY c.name ASC`
        )
        .all(),
      categories: db.prepare('SELECT * FROM categories ORDER BY code ASC').all(),
      racks: db.prepare('SELECT * FROM racks WHERE is_active = 1 ORDER BY code ASC').all(),
      acquisition_sources: db.prepare('SELECT * FROM acquisition_sources ORDER BY name ASC').all(),
      member_types: db.prepare('SELECT * FROM member_types ORDER BY code ASC').all(),
    });
  });

  // Academic Years
  router.post(
    '/master/academic-years',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    async (req: AuthenticatedRequest, res) => {
      const name = cleanStr(req.body?.name, 30);
      const startDate = cleanStr(req.body?.start_date, 20);
      const endDate = cleanStr(req.body?.end_date, 20);
      const isActive = req.body?.is_active ? 1 : 0;
      if (!name || !startDate || !endDate) {
        return res.status(400).json({ error: 'Nama dan rentang tanggal wajib diisi.' });
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate) {
        return res.status(400).json({ error: 'Rentang tanggal tahun pelajaran tidak valid (tanggal mulai harus <= tanggal selesai).' });
      }
      try {
        if (isActive) db.prepare('UPDATE academic_years SET is_active = 0').run();
        const info = db
          .prepare('INSERT INTO academic_years (name, start_date, end_date, is_active) VALUES (?, ?, ?, ?)')
          .run(name, startDate, endDate, isActive);
        const newId = Number(info.lastInsertRowid);
        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'ACADEMIC_YEAR_CREATED',
          entityType: 'ACADEMIC_YEAR',
          entityId: newId,
          detail: { name, startDate, endDate, isActive },
          ipAddress: getClientIp(req),
        });
        const googleToken =
          typeof req.headers['x-google-access-token'] === 'string'
            ? req.headers['x-google-access-token'].trim()
            : '';
        const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
        res.locals.sheetsAutoSyncHandled = true;
        res.status(201).json({
          id: newId,
          academicYear: { id: newId, name, start_date: startDate, end_date: endDate, is_active: isActive },
          sheetsSync,
        });
      } catch {
        res.status(409).json({ error: 'Tahun pelajaran sudah terdaftar.' });
      }
    }
  );

  router.patch(
    '/master/academic-years/:id/activate',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID tahun pelajaran tidak valid.' });
      }
      const existing = db
        .prepare('SELECT id, name, start_date, end_date FROM academic_years WHERE id = ?')
        .get(id) as { id: number; name: string; start_date: string; end_date: string } | undefined;
      if (!existing) {
        return res.status(404).json({ error: 'Tahun pelajaran tidak ditemukan.' });
      }
      db.prepare('UPDATE academic_years SET is_active = 0 WHERE id != ?').run(id);
      db.prepare('UPDATE academic_years SET is_active = 1 WHERE id = ?').run(id);
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'ACADEMIC_YEAR_ACTIVATED',
        entityType: 'ACADEMIC_YEAR',
        entityId: id,
        detail: { name: existing.name },
        ipAddress: getClientIp(req),
      });
      const googleToken =
        typeof req.headers['x-google-access-token'] === 'string'
          ? req.headers['x-google-access-token'].trim()
          : '';
      const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
      res.locals.sheetsAutoSyncHandled = true;
      res.json({ ok: true, activeAcademicYear: { ...existing, is_active: 1 }, sheetsSync });
    }
  );

  // Classes
  router.post(
    '/master/classes',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const name = cleanStr(req.body?.name, 50);
      const level = cleanStr(req.body?.level, 50);
      const academicYearId = req.body?.academic_year_id ? Number(req.body.academic_year_id) : null;
      if (!name) return res.status(400).json({ error: 'Nama kelas wajib diisi.' });
      try {
        const info = db
          .prepare('INSERT INTO classes (name, level, academic_year_id, is_active) VALUES (?, ?, ?, 1)')
          .run(name, level, academicYearId);
        const newId = Number(info.lastInsertRowid);
        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'CLASS_CREATED',
          entityType: 'CLASS',
          entityId: newId,
          detail: { name },
        });
        const googleToken =
          typeof req.headers['x-google-access-token'] === 'string'
            ? req.headers['x-google-access-token'].trim()
            : '';
        const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
        res.locals.sheetsAutoSyncHandled = true;
        res.status(201).json({ id: newId, sheetsSync });
      } catch {
        res.status(409).json({ error: 'Nama kelas sudah ada.' });
      }
    }
  );

  router.patch(
    '/master/classes/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const isActive = req.body?.is_active ? 1 : 0;
      const name = req.body?.name !== undefined ? cleanStr(req.body.name, 50) : undefined;
      if (name) db.prepare('UPDATE classes SET name = ? WHERE id = ?').run(name, id);
      db.prepare('UPDATE classes SET is_active = ? WHERE id = ?').run(isActive, id);
      res.json({ ok: true });
    }
  );

  router.delete(
    '/master/classes/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID kelas tidak valid.' });
      }
      const existing = db.prepare('SELECT id, name FROM classes WHERE id = ?').get(id) as
        | { id: number; name: string }
        | undefined;
      if (!existing) {
        return res.status(404).json({ error: 'Kelas tidak ditemukan.' });
      }
      const memberCount = (
        db.prepare('SELECT COUNT(*) as cnt FROM members WHERE class_id = ?').get(id) as { cnt: number }
      ).cnt;
      if (memberCount > 0) {
        return res.status(409).json({
          error: `Kelas "${existing.name}" masih digunakan oleh ${memberCount} anggota. Pindahkan anggota ke kelas lain terlebih dahulu sebelum menghapus.`,
        });
      }
      db.prepare('DELETE FROM classes WHERE id = ?').run(id);
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'CLASS_DELETED',
        entityType: 'CLASS',
        entityId: id,
        detail: { name: existing.name },
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true, deletedId: id, name: existing.name });
    }
  );

  // Categories
  router.post(
    '/master/categories',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const code = cleanStr(req.body?.code, 20).toUpperCase();
      const name = cleanStr(req.body?.name, 100);
      const ddcPrefix = cleanStr(req.body?.ddc_prefix, 20);
      const description = cleanStr(req.body?.description, 250);
      if (!code || !name) return res.status(400).json({ error: 'Kode dan nama kategori wajib diisi.' });
      try {
        const info = db
          .prepare('INSERT INTO categories (code, name, ddc_prefix, description, is_active) VALUES (?, ?, ?, ?, 1)')
          .run(code, name, ddcPrefix, description);
        const newId = Number(info.lastInsertRowid);
        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'CATEGORY_CREATED',
          entityType: 'CATEGORY',
          entityId: newId,
          detail: { code, name },
        });
        const googleToken =
          typeof req.headers['x-google-access-token'] === 'string'
            ? req.headers['x-google-access-token'].trim()
            : '';
        const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
        res.locals.sheetsAutoSyncHandled = true;
        res.status(201).json({ id: newId, sheetsSync });
      } catch {
        res.status(409).json({ error: 'Kode kategori sudah ada.' });
      }
    }
  );

  // Racks
  router.post(
    '/master/racks',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const code = cleanStr(req.body?.code, 20).toUpperCase();
      const name = cleanStr(req.body?.name, 100);
      const locationDetail = cleanStr(req.body?.location_detail, 150);
      if (!code || !name) return res.status(400).json({ error: 'Kode dan nama rak wajib diisi.' });

      const existing = db
        .prepare('SELECT id, code, is_active FROM racks WHERE UPPER(code) = UPPER(?)')
        .get(code) as { id: number; code: string; is_active: number } | undefined;

      if (existing && Number(existing.is_active) === 1) {
        return res.status(409).json({ error: `Kode rak "${code}" sudah ada.` });
      }

      let rackId: number;
      try {
        if (existing) {
          db.prepare('UPDATE racks SET code = ?, name = ?, location_detail = ?, is_active = 1 WHERE id = ?').run(
            code,
            name,
            locationDetail,
            existing.id
          );
          rackId = existing.id;
        } else {
          const info = db
            .prepare('INSERT INTO racks (code, name, location_detail, is_active) VALUES (?, ?, ?, 1)')
            .run(code, name, locationDetail);
          rackId = Number(info.lastInsertRowid);
        }

        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: existing ? 'RACK_REACTIVATED' : 'RACK_CREATED',
          entityType: 'RACK',
          entityId: rackId,
          detail: { code, name, locationDetail },
          ipAddress: getClientIp(req),
        });

        const googleToken =
          typeof req.headers['x-google-access-token'] === 'string'
            ? req.headers['x-google-access-token'].trim()
            : '';
        const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
        res.locals.sheetsAutoSyncHandled = true;

        res.status(201).json({
          id: rackId,
          rack: {
            id: rackId,
            code,
            name,
            location_detail: locationDetail,
            is_active: 1,
          },
          sheetsSync,
        });
      } catch {
        res.status(409).json({ error: 'Kode rak sudah ada.' });
      }
    }
  );

  // Acquisition Sources
  router.post(
    '/master/sources',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const name = cleanStr(req.body?.name, 100);
      const description = cleanStr(req.body?.description, 250);
      if (!name) return res.status(400).json({ error: 'Nama sumber perolehan wajib diisi.' });
      try {
        const info = db
          .prepare('INSERT INTO acquisition_sources (name, description, is_active) VALUES (?, ?, 1)')
          .run(name, description);
        res.status(201).json({ id: Number(info.lastInsertRowid) });
      } catch {
        res.status(409).json({ error: 'Sumber perolehan sudah ada.' });
      }
    }
  );

  // Member types & circulation rules
  router.post(
    '/master/member-types',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const code = cleanStr(req.body?.code, 30)
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      const name = cleanStr(req.body?.name, 100);
      const maxLoans = Math.max(1, Math.min(50, Number(req.body?.max_loans || 2)));
      const loanDays = Math.max(1, Math.min(365, Number(req.body?.loan_days || 7)));
      const maxExtensions = Math.max(0, Math.min(10, Number(req.body?.max_extensions ?? 1)));
      const extensionDays = Math.max(1, Math.min(90, Number(req.body?.extension_days || 7)));
      const canBorrowRef = req.body?.can_borrow_reference ? 1 : 0;

      if (!code || !name) {
        return res.status(400).json({ error: 'Kode dan nama jenis anggota wajib diisi.' });
      }

      try {
        const info = db
          .prepare(
            `INSERT INTO member_types (code, name, max_loans, loan_days, max_extensions, extension_days, can_borrow_reference, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1)`
          )
          .run(code, name, maxLoans, loanDays, maxExtensions, extensionDays, canBorrowRef);

        const id = Number(info.lastInsertRowid);
        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'MEMBER_TYPE_CREATED',
          entityType: 'MEMBER_TYPE',
          entityId: id,
          detail: { code, name, maxLoans, loanDays, maxExtensions, extensionDays, canBorrowRef },
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ id, code });
      } catch {
        res.status(409).json({ error: `Kode jenis anggota "${code}" sudah terdaftar.` });
      }
    }
  );

  router.put(
    '/master/member-types/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const name = cleanStr(req.body?.name, 100);
      const maxLoans = Math.max(1, Math.min(50, Number(req.body?.max_loans || 2)));
      const loanDays = Math.max(1, Math.min(365, Number(req.body?.loan_days || 7)));
      const maxExtensions = Math.max(0, Math.min(10, Number(req.body?.max_extensions ?? 1)));
      const extensionDays = Math.max(1, Math.min(90, Number(req.body?.extension_days || 7)));
      const canBorrowRef = req.body?.can_borrow_reference ? 1 : 0;

      const info = db
        .prepare(
          `UPDATE member_types
           SET name = ?, max_loans = ?, loan_days = ?, max_extensions = ?, extension_days = ?, can_borrow_reference = ?
           WHERE id = ?`
        )
        .run(name, maxLoans, loanDays, maxExtensions, extensionDays, canBorrowRef, id);
      if (info.changes === 0) return res.status(404).json({ error: 'Jenis anggota tidak ditemukan.' });

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'CIRCULATION_POLICY_UPDATED',
        entityType: 'MEMBER_TYPE',
        entityId: id,
        detail: { maxLoans, loanDays, maxExtensions, extensionDays, canBorrowRef },
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true });
    }
  );

  // Audit Logs
  router.get(
    '/audit-logs',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'KEPALA_SEKOLAH'),
    (req, res) => {
      const actionFilter = cleanStr(req.query.action, 60);
      const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 50));
      let rows;
      if (actionFilter) {
        rows = db
          .prepare('SELECT * FROM audit_logs WHERE action LIKE ? ORDER BY id DESC LIMIT ?')
          .all(`%${actionFilter}%`, limit);
      } else {
        rows = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?').all(limit);
      }
      res.json({ logs: rows });
    }
  );

  // Backups & Restore
  router.get('/backups', requireAuth, requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'), (_req, res) => {
    const rows = db.prepare('SELECT * FROM backups ORDER BY id DESC LIMIT 50').all();
    res.json({ backups: rows });
  });

  router.post('/backups', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    const backup = createBackupSnapshot(db, req.user!.username, 'MANUAL', customBackupDir);
    res.status(201).json({ backup });
  });

  router.get('/backups/:filename/download', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    try {
      const dir = resolveBackupDir(customBackupDir);
      const safeName = path.basename(req.params.filename);
      const filePath = path.resolve(dir, safeName);
      if (!filePath.startsWith(dir + path.sep) || !fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'File backup tidak ditemukan.' });
      }
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'BACKUP_DOWNLOADED',
        entityType: 'BACKUP',
        entityId: safeName,
        ipAddress: getClientIp(req),
      });
      res.download(filePath, safeName);
    } catch {
      res.status(400).json({ error: 'Gagal mengunduh file backup.' });
    }
  });

  router.post('/backups/:filename/restore', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    if (req.body?.confirm !== 'PULIHKAN') {
      return res.status(400).json({ error: 'Konfirmasi pemulihan diperlukan (confirm: "PULIHKAN").' });
    }
    try {
      const { snapshot, checksum } = verifyAndReadBackupFile(req.params.filename, customBackupDir);
      const meta = db.prepare('SELECT checksum_sha256 FROM backups WHERE filename = ?').get(path.basename(req.params.filename)) as
        | { checksum_sha256: string }
        | undefined;
      if (meta && meta.checksum_sha256 !== checksum) {
        return res.status(400).json({ error: 'Checksum SHA-256 file backup tidak cocok. File mungkin korup.' });
      }
      const restoredCounts = restoreFromBackupSnapshot(db, snapshot, req.user!.username, customBackupDir);
      res.json({ ok: true, restoredCounts });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memulihkan backup.' });
    }
  });

  // Restore from uploaded JSON backup payload
  router.post('/backups/upload-restore', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    if (req.body?.confirm !== 'PULIHKAN') {
      return res.status(400).json({ error: 'Konfirmasi pemulihan diperlukan.' });
    }
    const snapshot = req.body?.snapshot;
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.tables) {
      return res.status(400).json({ error: 'Format file backup JSON tidak valid.' });
    }
    try {
      const restoredCounts = restoreFromBackupSnapshot(db, snapshot, req.user!.username, customBackupDir);
      res.json({ ok: true, restoredCounts });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memulihkan backup.' });
    }
  });

  // DEMO Data management
  router.get('/system/demo-status', requireAuth, (_req, res) => {
    const titles = (db.prepare('SELECT COUNT(*) as cnt FROM book_titles WHERE is_demo = 1').get() as { cnt: number }).cnt;
    const members = (db.prepare('SELECT COUNT(*) as cnt FROM members WHERE is_demo = 1').get() as { cnt: number }).cnt;
    const loans = (db.prepare('SELECT COUNT(*) as cnt FROM loans WHERE is_demo = 1').get() as { cnt: number }).cnt;
    res.json({ hasDemo: titles > 0 || members > 0 || loans > 0, counts: { titles, members, loans } });
  });

  router.post('/system/demo-seed', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    try {
      const result = seedDemoData(db, req.user!.username);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memuat data DEMO.' });
    }
  });

  router.delete('/system/demo-purge', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    if (req.body?.confirm !== 'HAPUS_DEMO') {
      return res.status(400).json({ error: 'Konfirmasi penghapusan data DEMO diperlukan.' });
    }
    const deleted = purgeDemoData(db, req.user!.username);
    res.json({ ok: true, deleted });
  });

  return router;
}
