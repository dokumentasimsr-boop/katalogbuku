import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { withImmediateTransaction } from '../db.ts';
import { writeAuditLog } from '../audit.ts';
import {
  type AuthenticatedRequest,
  cleanStr,
  getClientIp,
  requireAuth,
  requireRoles,
  sanitizeUrl,
} from '../security.ts';
import { syncMutationToSheetsNow } from '../sheetsSync.ts';

function recordCatalogHistory(
  db: DatabaseSync,
  entityType: 'TITLE' | 'COPY',
  entityId: number,
  action: string,
  changes: Record<string, unknown>,
  changedBy: string
) {
  db.prepare(
    'INSERT INTO catalog_history (entity_type, entity_id, action, changes_json, changed_by) VALUES (?, ?, ?, ?, ?)'
  ).run(entityType, entityId, action, JSON.stringify(changes), changedBy);
}

export function createCatalogRouter(db: DatabaseSync) {
  const router = express.Router();

  // List bibliographic titles with aggregate copy counts
  router.get('/catalog/titles', requireAuth, (req, res) => {
    const q = cleanStr(req.query.q, 150);
    const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
    const includeArchived = req.query.archived === '1';
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const offset = (page - 1) * limit;

    const where: string[] = [];
    const params: Array<string | number> = [];
    if (!includeArchived) where.push('t.archived_at IS NULL');
    if (q) {
      const like = `%${q}%`;
      where.push(
        '(t.title LIKE ? OR t.author LIKE ? OR t.isbn LIKE ? OR t.subject LIKE ? OR t.ddc_class LIKE ? OR EXISTS (SELECT 1 FROM book_copies bc WHERE bc.title_id = t.id AND bc.accession_number LIKE ?))'
      );
      params.push(like, like, like, like, like, like);
    }
    if (categoryId) {
      where.push('t.category_id = ?');
      params.push(categoryId);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = (db.prepare(`SELECT COUNT(*) as cnt FROM book_titles t ${whereSql}`).get(...params) as { cnt: number }).cnt;

    const items = db
      .prepare(
        `SELECT t.*, c.name as category_name,
           (SELECT COUNT(*) FROM book_copies bc WHERE bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status != 'DIHAPUS') as total_copies,
           (SELECT COUNT(*) FROM book_copies bc WHERE bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status = 'TERSEDIA') as available_copies,
           (SELECT CASE
              WHEN COUNT(DISTINCT CASE WHEN bc.rack_id IS NOT NULL THEN bc.rack_id ELSE -1 END) = 1
                THEN MAX(bc.rack_id)
              ELSE NULL
            END
            FROM book_copies bc
            WHERE bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status != 'DIHAPUS') as rack_id,
           (SELECT COUNT(DISTINCT CASE WHEN bc.rack_id IS NOT NULL THEN bc.rack_id ELSE -1 END)
            FROM book_copies bc
            WHERE bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status != 'DIHAPUS') as distinct_rack_count,
           (SELECT REPLACE(GROUP_CONCAT(DISTINCT r.code || ' · ' || r.name), ',', ', ')
            FROM book_copies bc
            JOIN racks r ON r.id = bc.rack_id
            WHERE bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status != 'DIHAPUS') as rack_locations
         FROM book_titles t
         LEFT JOIN categories c ON c.id = t.category_id
         ${whereSql}
         ORDER BY t.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    res.json({ items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  });

  // Create bibliographic title + optional initial copies
  router.post(
    '/catalog/titles',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const title = cleanStr(req.body?.title, 250);
      if (!title) return res.status(400).json({ error: 'Judul buku wajib diisi.' });

      const isbn = cleanStr(req.body?.isbn, 40);
      const author = cleanStr(req.body?.author, 180);
      const editor = cleanStr(req.body?.editor, 120);
      const publisher = cleanStr(req.body?.publisher, 150);
      const publishPlace = cleanStr(req.body?.publish_place, 100);
      const publishYear = cleanStr(req.body?.publish_year, 10);
      const edition = cleanStr(req.body?.edition, 50);
      const language = cleanStr(req.body?.language, 50) || 'Indonesia';
      const description = cleanStr(req.body?.description, 2000);
      const subject = cleanStr(req.body?.subject, 150);
      const ddcClass = cleanStr(req.body?.ddc_class, 30);
      const categoryId = req.body?.category_id ? Number(req.body.category_id) : null;
      const coverUrl = sanitizeUrl(req.body?.cover_url);
      const isReferenceOnly = req.body?.is_reference_only ? 1 : 0;

      const initialCopies = Array.isArray(req.body?.copies) ? req.body.copies : [];

      try {
        const created = withImmediateTransaction(db, () => {
          const info = db
            .prepare(
              `INSERT INTO book_titles (
                 isbn, title, author, editor, publisher, publish_place, publish_year, edition,
                 language, description, subject, ddc_class, category_id, cover_url, is_reference_only
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              isbn,
              title,
              author,
              editor,
              publisher,
              publishPlace,
              publishYear,
              edition,
              language,
              description,
              subject,
              ddcClass,
              categoryId,
              coverUrl,
              isReferenceOnly
            );
          const titleId = Number(info.lastInsertRowid);
          recordCatalogHistory(db, 'TITLE', titleId, 'CREATED', { title, isbn, author }, req.user!.username);

          for (const cp of initialCopies) {
            const acc = cleanStr(cp.accession_number, 60);
            if (!acc) throw new Error('Nomor induk eksemplar wajib diisi.');
            const exists = db.prepare('SELECT id FROM book_copies WHERE accession_number = ?').get(acc);
            if (exists) throw new Error(`Nomor induk "${acc}" sudah terdaftar.`);
            const cInfo = db
              .prepare(
                `INSERT INTO book_copies (title_id, accession_number, barcode, rack_id, source_id, received_date, price, condition, status, notes)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'TERSEDIA', ?)`
              )
              .run(
                titleId,
                acc,
                cleanStr(cp.barcode, 60) || acc,
                cp.rack_id ? Number(cp.rack_id) : null,
                cp.source_id ? Number(cp.source_id) : null,
                cleanStr(cp.received_date, 20) || new Date().toISOString().slice(0, 10),
                Math.max(0, Number(cp.price) || 0),
                cleanStr(cp.condition, 20) || 'BAIK',
                cleanStr(cp.notes, 300)
              );
            recordCatalogHistory(db, 'COPY', Number(cInfo.lastInsertRowid), 'CREATED', { accession_number: acc }, req.user!.username);
          }

          writeAuditLog(db, {
            userId: req.user!.id,
            username: req.user!.username,
            userRole: req.user!.role,
            action: 'TITLE_CREATED',
            entityType: 'BOOK_TITLE',
            entityId: titleId,
            detail: { title, initialCopiesCount: initialCopies.length },
            ipAddress: getClientIp(req),
          });
          return { id: titleId };
        });
        res.status(201).json(created);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menambah judul koleksi.' });
      }
    }
  );

  router.put(
    '/catalog/titles/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM book_titles WHERE id = ?').get(id);
      if (!existing) return res.status(404).json({ error: 'Judul tidak ditemukan.' });

      const title = cleanStr(req.body?.title, 250);
      if (!title) return res.status(400).json({ error: 'Judul buku wajib diisi.' });

      const rawRackId = req.body?.rack_id;
      const shouldUpdateRack = rawRackId !== undefined && rawRackId !== '__KEEP_MIXED__';
      const nextRackId = rawRackId === null || rawRackId === '' ? null : Number(rawRackId);

      if (shouldUpdateRack && nextRackId !== null) {
        if (!Number.isInteger(nextRackId) || nextRackId <= 0 || !db.prepare('SELECT id FROM racks WHERE id = ?').get(nextRackId)) {
          return res.status(400).json({ error: 'Lokasi rak tidak valid.' });
        }
      }

      let rackUpdatedCopies = 0;
      withImmediateTransaction(db, () => {
        db.prepare(
          `UPDATE book_titles SET
             isbn = ?, title = ?, author = ?, editor = ?, publisher = ?, publish_place = ?,
             publish_year = ?, edition = ?, language = ?, description = ?, subject = ?,
             ddc_class = ?, category_id = ?, cover_url = ?, is_reference_only = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          cleanStr(req.body?.isbn, 40),
          title,
          cleanStr(req.body?.author, 180),
          cleanStr(req.body?.editor, 120),
          cleanStr(req.body?.publisher, 150),
          cleanStr(req.body?.publish_place, 100),
          cleanStr(req.body?.publish_year, 10),
          cleanStr(req.body?.edition, 50),
          cleanStr(req.body?.language, 50) || 'Indonesia',
          cleanStr(req.body?.description, 2000),
          cleanStr(req.body?.subject, 150),
          cleanStr(req.body?.ddc_class, 30),
          req.body?.category_id ? Number(req.body.category_id) : null,
          sanitizeUrl(req.body?.cover_url),
          req.body?.is_reference_only ? 1 : 0,
          id
        );

        if (shouldUpdateRack) {
          const info = db
            .prepare(
              `UPDATE book_copies
               SET rack_id = ?, updated_at = datetime('now')
               WHERE title_id = ? AND archived_at IS NULL AND status != 'DIHAPUS'`
            )
            .run(nextRackId, id);
          rackUpdatedCopies = Number(info.changes);
        }

        recordCatalogHistory(
          db,
          'TITLE',
          id,
          'UPDATED',
          shouldUpdateRack ? { title, rack_id: nextRackId, rack_updated_copies: rackUpdatedCopies } : { title },
          req.user!.username
        );
        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'TITLE_UPDATED',
          entityType: 'BOOK_TITLE',
          entityId: id,
          detail: shouldUpdateRack ? { title, rack_id: nextRackId, rack_updated_copies: rackUpdatedCopies } : { title },
          ipAddress: getClientIp(req),
        });
      });
      const googleToken =
        typeof req.headers['x-google-access-token'] === 'string'
          ? req.headers['x-google-access-token'].trim()
          : '';
      const sheetsSync = await syncMutationToSheetsNow(db, req.user!.username, googleToken || undefined);
      res.locals.sheetsAutoSyncHandled = true;
      res.json({ ok: true, rack_updated_copies: rackUpdatedCopies, sheetsSync });
    }
  );

  // Soft archive title (restricted to Kepala Perpustakaan / Super Admin)
  router.post(
    '/catalog/titles/:id/archive',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const activeLoan = db
        .prepare(
          `SELECT COUNT(*) as cnt FROM loans l JOIN book_copies bc ON bc.id = l.copy_id
           WHERE bc.title_id = ? AND l.status IN ('DIPINJAM','TERLAMBAT')`
        )
        .get(id) as { cnt: number };
      if (activeLoan.cnt > 0) {
        return res.status(400).json({ error: 'Tidak dapat mengarsipkan judul yang masih memiliki eksemplar dipinjam.' });
      }
      db.prepare("UPDATE book_titles SET archived_at = datetime('now') WHERE id = ?").run(id);
      recordCatalogHistory(db, 'TITLE', id, 'ARCHIVED', {}, req.user!.username);
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'TITLE_ARCHIVED',
        entityType: 'BOOK_TITLE',
        entityId: id,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true });
    }
  );

  // List copies (eksemplar)
  router.get('/catalog/copies', requireAuth, (req, res) => {
    const q = cleanStr(req.query.q, 150);
    const titleId = req.query.title_id ? Number(req.query.title_id) : null;
    const status = cleanStr(req.query.status, 30);
    const rackId = req.query.rack_id ? Number(req.query.rack_id) : null;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const where: string[] = ['bc.archived_at IS NULL', 't.archived_at IS NULL'];
    const params: Array<string | number> = [];
    if (titleId) {
      where.push('bc.title_id = ?');
      params.push(titleId);
    }
    if (status) {
      where.push('bc.status = ?');
      params.push(status);
    }
    if (rackId) {
      where.push('bc.rack_id = ?');
      params.push(rackId);
    }
    if (q) {
      const like = `%${q}%`;
      where.push('(bc.accession_number LIKE ? OR bc.barcode LIKE ? OR t.title LIKE ? OR t.author LIKE ? OR t.isbn LIKE ?)');
      params.push(like, like, like, like, like);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = (
      db
        .prepare(`SELECT COUNT(*) as cnt FROM book_copies bc JOIN book_titles t ON t.id = bc.title_id ${whereSql}`)
        .get(...params) as { cnt: number }
    ).cnt;

    const items = db
      .prepare(
        `SELECT bc.*, t.title, t.author, t.isbn, t.ddc_class, t.is_reference_only,
           r.code as rack_code, r.name as rack_name, s.name as source_name
         FROM book_copies bc
         JOIN book_titles t ON t.id = bc.title_id
         LEFT JOIN racks r ON r.id = bc.rack_id
         LEFT JOIN acquisition_sources s ON s.id = bc.source_id
         ${whereSql}
         ORDER BY bc.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    res.json({ items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  });

  // Full catalog export without pagination truncation (all titles + all copies)
  router.get('/catalog/export', requireAuth, (req, res) => {
    const q = cleanStr(req.query.q, 150);
    const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
    const status = cleanStr(req.query.status, 30);

    const titleWhere: string[] = ['t.archived_at IS NULL'];
    const titleParams: Array<string | number> = [];
    if (q) {
      const like = `%${q}%`;
      titleWhere.push(
        '(t.title LIKE ? OR t.author LIKE ? OR t.isbn LIKE ? OR t.subject LIKE ? OR t.ddc_class LIKE ? OR EXISTS (SELECT 1 FROM book_copies bc WHERE bc.title_id = t.id AND bc.accession_number LIKE ?))'
      );
      titleParams.push(like, like, like, like, like, like);
    }
    if (categoryId) {
      titleWhere.push('t.category_id = ?');
      titleParams.push(categoryId);
    }

    const titles = db
      .prepare(
        `WITH copy_agg AS (
           SELECT
             bc.title_id,
             COUNT(*) as total_copies,
             SUM(CASE WHEN bc.status = 'TERSEDIA' THEN 1 ELSE 0 END) as available_copies,
             REPLACE(GROUP_CONCAT(DISTINCT CASE WHEN r.id IS NOT NULL THEN r.code || ' · ' || r.name END), ',', ', ') as rack_locations,
             GROUP_CONCAT(bc.accession_number, ', ') as accession_numbers
           FROM book_copies bc
           LEFT JOIN racks r ON r.id = bc.rack_id
           WHERE bc.archived_at IS NULL AND bc.status != 'DIHAPUS'
           GROUP BY bc.title_id
         )
         SELECT
           t.*,
           c.code as category_code,
           c.name as category_name,
           COALESCE(ca.total_copies, 0) as total_copies,
           COALESCE(ca.available_copies, 0) as available_copies,
           COALESCE(ca.rack_locations, '') as rack_locations,
           COALESCE(ca.accession_numbers, '') as accession_numbers
         FROM book_titles t
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN copy_agg ca ON ca.title_id = t.id
         WHERE ${titleWhere.join(' AND ')}
         ORDER BY t.id DESC`
      )
      .all(...titleParams);

    const copyWhere: string[] = ['bc.archived_at IS NULL', 't.archived_at IS NULL', "bc.status != 'DIHAPUS'"];
    const copyParams: Array<string | number> = [];
    if (status) {
      copyWhere.push('bc.status = ?');
      copyParams.push(status);
    }
    if (categoryId) {
      copyWhere.push('t.category_id = ?');
      copyParams.push(categoryId);
    }
    if (q) {
      const like = `%${q}%`;
      copyWhere.push('(bc.accession_number LIKE ? OR bc.barcode LIKE ? OR t.title LIKE ? OR t.author LIKE ? OR t.isbn LIKE ?)');
      copyParams.push(like, like, like, like, like);
    }

    const copies = db
      .prepare(
        `SELECT bc.*, t.title, t.author, t.isbn, t.publisher, t.publish_year, t.ddc_class, t.is_reference_only,
           c.name as category_name, r.code as rack_code, r.name as rack_name, s.name as source_name
         FROM book_copies bc
         JOIN book_titles t ON t.id = bc.title_id
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN racks r ON r.id = bc.rack_id
         LEFT JOIN acquisition_sources s ON s.id = bc.source_id
         WHERE ${copyWhere.join(' AND ')}
         ORDER BY bc.id DESC`
      )
      .all(...copyParams);

    res.json({ titles, copies });
  });

  // Full catalog dataset for Spine Label & Catalog Card printing (supports checklist & print-all without pagination truncation)
  router.get('/catalog/print-data', requireAuth, (_req, res) => {
    const rawCopies = db
      .prepare(
        `SELECT bc.id, bc.title_id, bc.accession_number, bc.barcode, bc.rack_id, bc.condition, bc.status, bc.notes,
           t.isbn, t.title, t.author, t.editor, t.publisher, t.publish_place, t.publish_year,
           t.edition, t.language, t.description, t.subject, t.ddc_class, t.category_id, t.is_reference_only,
           r.code as rack_code, r.name as rack_name,
           c.code as category_code, c.name as category_name
         FROM book_copies bc
         JOIN book_titles t ON t.id = bc.title_id
         LEFT JOIN racks r ON r.id = bc.rack_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE bc.archived_at IS NULL AND t.archived_at IS NULL AND bc.status != 'DIHAPUS'
         ORDER BY bc.title_id ASC, bc.id ASC`
      )
      .all() as Array<{
      id: number;
      title_id: number;
      accession_number: string;
      barcode: string;
      rack_id: number | null;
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
      is_reference_only: number;
      rack_code: string | null;
      rack_name: string | null;
      category_code: string | null;
      category_name: string | null;
    }>;

    const totalByTitle = new Map<number, number>();
    const firstAccByTitle = new Map<number, string>();
    const rackCodesByTitle = new Map<number, Set<string>>();
    for (const cp of rawCopies) {
      totalByTitle.set(cp.title_id, (totalByTitle.get(cp.title_id) || 0) + 1);
      if (!firstAccByTitle.has(cp.title_id)) {
        firstAccByTitle.set(cp.title_id, cp.accession_number);
      }
      if (cp.rack_code) {
        if (!rackCodesByTitle.has(cp.title_id)) rackCodesByTitle.set(cp.title_id, new Set());
        rackCodesByTitle.get(cp.title_id)!.add(cp.rack_code);
      }
    }

    const indexCounter = new Map<number, number>();
    const copies = rawCopies
      .map((cp) => {
        const nextIdx = (indexCounter.get(cp.title_id) || 0) + 1;
        indexCounter.set(cp.title_id, nextIdx);
        return {
          ...cp,
          copy_index: nextIdx,
          total_title_copies: totalByTitle.get(cp.title_id) || 1,
        };
      })
      .sort((a, b) => {
        const titleCmp = (a.title || '').localeCompare(b.title || '', 'id', { sensitivity: 'base' });
        if (titleCmp !== 0) return titleCmp;
        return a.copy_index - b.copy_index;
      });

    const rawTitles = db
      .prepare(
        `SELECT t.id, t.isbn, t.title, t.author, t.editor, t.publisher, t.publish_place, t.publish_year,
           t.edition, t.language, t.description, t.subject, t.ddc_class, t.category_id, t.is_reference_only,
           c.code as category_code, c.name as category_name
         FROM book_titles t
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.archived_at IS NULL
         ORDER BY t.title COLLATE NOCASE ASC, t.id ASC`
      )
      .all() as Array<{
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
      is_reference_only: number;
      category_code: string | null;
      category_name: string | null;
    }>;

    const titles = rawTitles.map((t) => {
      const rackSet = rackCodesByTitle.get(t.id);
      return {
        ...t,
        total_copies: totalByTitle.get(t.id) || 0,
        first_accession_number: firstAccByTitle.get(t.id) || '',
        rack_codes: rackSet ? Array.from(rackSet) : [],
      };
    });

    const racks = db.prepare('SELECT id, code, name FROM racks WHERE is_active = 1 ORDER BY code ASC').all();
    const categories = db.prepare('SELECT id, code, name, ddc_prefix FROM categories WHERE is_active = 1 ORDER BY code ASC').all();
    const libNameRow = db.prepare("SELECT value FROM library_settings WHERE key = 'nama_perpustakaan'").get() as
      | { value: string }
      | undefined;

    res.json({
      libraryName: libNameRow?.value || 'Perpustakaan SMP IT Al Bashiroh Turen',
      titles,
      copies,
      racks,
      categories,
    });
  });

  // Create copy (eksemplar) for an existing title
  router.post(
    '/catalog/copies',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const titleId = Number(req.body?.title_id);
      const accessionNumber = cleanStr(req.body?.accession_number, 60);
      if (!titleId || !accessionNumber) {
        return res.status(400).json({ error: 'Judul buku dan nomor induk unik wajib diisi.' });
      }
      const titleRow = db.prepare('SELECT id FROM book_titles WHERE id = ? AND archived_at IS NULL').get(titleId);
      if (!titleRow) return res.status(404).json({ error: 'Judul buku tidak ditemukan.' });

      const dup = db.prepare('SELECT id FROM book_copies WHERE accession_number = ?').get(accessionNumber);
      if (dup) {
        return res.status(409).json({ error: `Nomor induk "${accessionNumber}" sudah terdaftar (duplikat ditolak).` });
      }

      const condition = cleanStr(req.body?.condition, 20) || 'BAIK';
      const status = cleanStr(req.body?.status, 20) || 'TERSEDIA';
      if (status === 'DIPINJAM') {
        return res.status(400).json({ error: 'Status DIPINJAM hanya dapat dibuat melalui transaksi peminjaman di modul Sirkulasi.' });
      }
      const info = db
        .prepare(
          `INSERT INTO book_copies (title_id, accession_number, barcode, rack_id, source_id, received_date, price, condition, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          titleId,
          accessionNumber,
          cleanStr(req.body?.barcode, 60) || accessionNumber,
          req.body?.rack_id ? Number(req.body.rack_id) : null,
          req.body?.source_id ? Number(req.body.source_id) : null,
          cleanStr(req.body?.received_date, 20) || new Date().toISOString().slice(0, 10),
          Math.max(0, Number(req.body?.price) || 0),
          condition,
          status,
          cleanStr(req.body?.notes, 300)
        );

      const copyId = Number(info.lastInsertRowid);
      recordCatalogHistory(db, 'COPY', copyId, 'CREATED', { accession_number: accessionNumber, status, condition }, req.user!.username);
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'COPY_CREATED',
        entityType: 'BOOK_COPY',
        entityId: copyId,
        detail: { titleId, accessionNumber },
        ipAddress: getClientIp(req),
      });
      res.status(201).json({ id: copyId });
    }
  );

  // Update copy status/condition/rack
  router.patch(
    '/catalog/copies/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const existing = db.prepare('SELECT * FROM book_copies WHERE id = ?').get(id) as
        | { id: number; status: string; condition: string; rack_id: number | null }
        | undefined;
      if (!existing) return res.status(404).json({ error: 'Eksemplar tidak ditemukan.' });

      const rackId = req.body?.rack_id !== undefined ? (req.body.rack_id ? Number(req.body.rack_id) : null) : existing.rack_id;
      const condition = req.body?.condition ? cleanStr(req.body.condition, 20) : existing.condition;
      const status = req.body?.status ? cleanStr(req.body.status, 20) : existing.status;
      const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 300) : undefined;

      const hasActiveLoan = Boolean(
        db.prepare("SELECT id FROM loans WHERE copy_id = ? AND status IN ('DIPINJAM','TERLAMBAT') LIMIT 1").get(id)
      );
      if (hasActiveLoan && status !== 'DIPINJAM') {
        return res.status(400).json({ error: 'Status eksemplar yang sedang dipinjam harus diubah melalui modul Sirkulasi.' });
      }
      if (!hasActiveLoan && status === 'DIPINJAM') {
        return res.status(400).json({ error: 'Status DIPINJAM hanya dapat dibuat melalui transaksi peminjaman di modul Sirkulasi.' });
      }

      db.prepare(
        `UPDATE book_copies SET rack_id = ?, condition = ?, status = ?, notes = COALESCE(?, notes), updated_at = datetime('now') WHERE id = ?`
      ).run(rackId, condition, status, notes ?? null, id);

      recordCatalogHistory(db, 'COPY', id, 'UPDATED', { rackId, condition, status }, req.user!.username);
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'COPY_UPDATED',
        entityType: 'BOOK_COPY',
        entityId: id,
        detail: { rackId, condition, status },
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true });
    }
  );

  // Change history for a title or copy
  router.get('/catalog/history/:entityType/:entityId', requireAuth, (req, res) => {
    const entityType = req.params.entityType.toUpperCase();
    const entityId = Number(req.params.entityId);
    const rows = db
      .prepare('SELECT * FROM catalog_history WHERE entity_type = ? AND entity_id = ? ORDER BY id DESC LIMIT 50')
      .all(entityType, entityId);
    res.json({ history: rows });
  });

  // Bulk import catalog (from parsed CSV/XLSX rows)
  router.post(
    '/catalog/import',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      if (rows.length === 0) return res.status(400).json({ error: 'Tidak ada baris data untuk diimpor.' });
      if (rows.length > 2000) return res.status(400).json({ error: 'Maksimal 2000 baris per impor.' });

      const categories = db.prepare('SELECT id, code, name FROM categories').all() as Array<{
        id: number;
        code: string;
        name: string;
      }>;
      const racks = db.prepare('SELECT id, code, name FROM racks').all() as Array<{
        id: number;
        code: string;
        name: string;
      }>;
      const sources = db.prepare('SELECT id, name FROM acquisition_sources').all() as Array<{ id: number; name: string }>;

      const errors: Array<{ row: number; message: string }> = [];
      let importedTitles = 0;
      let importedCopies = 0;

      withImmediateTransaction(db, () => {
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i] as Record<string, unknown>;
          const rowNum = i + 2; // 1-indexed + header
          const accessionNumber = cleanStr(r.nomor_induk || r.accession_number, 60);
          const title = cleanStr(r.judul || r.title, 250);
          const rawNotes = cleanStr(r.catatan || r.notes, 250);
          if (!accessionNumber || !title) {
            errors.push({ row: rowNum, message: 'Nomor induk dan judul wajib diisi.' });
            continue;
          }
          if (rawNotes.toLowerCase().includes('contoh format pengisian')) {
            continue;
          }

          const dupCopy = db.prepare('SELECT id FROM book_copies WHERE accession_number = ?').get(accessionNumber);
          if (dupCopy) {
            errors.push({ row: rowNum, message: `Nomor induk duplikat: ${accessionNumber}` });
            continue;
          }

          const isbn = cleanStr(r.isbn, 40);
          const author = cleanStr(r.pengarang || r.author, 180);
          const catStr = cleanStr(r.kategori || r.category, 80).toLowerCase();
          const catMatch = categories.find(
            (c) => c.code.toLowerCase() === catStr || c.name.toLowerCase() === catStr
          );
          const rackStr = cleanStr(r.lokasi_rak || r.rak || r.rack, 80).toLowerCase();
          const rackMatch = racks.find(
            (rk) => rk.code.toLowerCase() === rackStr || rk.name.toLowerCase() === rackStr
          );
          const srcStr = cleanStr(r.sumber_perolehan || r.source, 100).toLowerCase();
          const srcMatch = sources.find((s) => s.name.toLowerCase() === srcStr);

          // Reuse existing title if same ISBN (non-empty) or exact title + author
          let titleRow: { id: number } | undefined;
          if (isbn) {
            titleRow = db.prepare('SELECT id FROM book_titles WHERE isbn = ? AND archived_at IS NULL LIMIT 1').get(isbn) as
              | { id: number }
              | undefined;
          }
          if (!titleRow) {
            titleRow = db
              .prepare('SELECT id FROM book_titles WHERE lower(title) = lower(?) AND lower(author) = lower(?) AND archived_at IS NULL LIMIT 1')
              .get(title, author) as { id: number } | undefined;
          }

          let titleId: number;
          if (titleRow) {
            titleId = titleRow.id;
          } else {
            const tInfo = db
              .prepare(
                `INSERT INTO book_titles (isbn, title, author, editor, publisher, publish_place, publish_year, edition, language, description, subject, ddc_class, category_id, is_reference_only)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                isbn,
                title,
                author,
                cleanStr(r.editor, 120),
                cleanStr(r.penerbit || r.publisher, 150),
                cleanStr(r.tempat_terbit || r.publish_place, 100),
                cleanStr(r.tahun_terbit || r.publish_year, 10),
                cleanStr(r.edisi || r.edition, 50),
                cleanStr(r.bahasa || r.language, 50) || 'Indonesia',
                cleanStr(r.deskripsi || r.description, 1000),
                cleanStr(r.subjek || r.subject, 150),
                cleanStr(r.ddc || r.klasifikasi_ddc, 30),
                catMatch?.id ?? null,
                String(r.referensi || '').toLowerCase() === 'ya' || catMatch?.code === 'REF' ? 1 : 0
              );
            titleId = Number(tInfo.lastInsertRowid);
            importedTitles++;
          }

          const rawCond = cleanStr(r.kondisi || r.condition, 20).toUpperCase();
          const condition = ['BAIK', 'RUSAK_RINGAN', 'RUSAK_BERAT', 'HILANG'].includes(rawCond) ? rawCond : 'BAIK';

          db.prepare(
            `INSERT INTO book_copies (title_id, accession_number, barcode, rack_id, source_id, received_date, price, condition, status, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'TERSEDIA', ?)`
          ).run(
            titleId,
            accessionNumber,
            accessionNumber,
            rackMatch?.id ?? null,
            srcMatch?.id ?? null,
            cleanStr(r.tanggal_terima || r.received_date, 20) || new Date().toISOString().slice(0, 10),
            Math.max(0, Number(r.harga || r.price) || 0),
            condition,
            cleanStr(r.catatan || r.notes, 250)
          );
          importedCopies++;
        }
      });

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'CATALOG_IMPORTED',
        entityType: 'BOOK_COPY',
        detail: { importedTitles, importedCopies, errorCount: errors.length },
        ipAddress: getClientIp(req),
      });

      res.json({ importedTitles, importedCopies, errors });
    }
  );

  return router;
}
