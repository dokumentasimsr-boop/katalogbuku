import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { writeAuditLog } from '../audit.ts';
import { type AuthenticatedRequest, cleanStr, getClientIp, requireAuth, requireRoles } from '../security.ts';

export function createLiteracyRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/literacy/all', requireAuth, (_req, res) => {
    const programs = db.prepare('SELECT * FROM literacy_programs ORDER BY schedule_date DESC, id DESC').all();
    const journals = db
      .prepare(
        `SELECT rj.*, lp.title as program_title
         FROM reading_journals rj
         LEFT JOIN literacy_programs lp ON lp.id = rj.program_id
         ORDER BY rj.journal_date DESC, rj.id DESC LIMIT 100`
      )
      .all();
    const surveys = db.prepare('SELECT * FROM satisfaction_surveys ORDER BY survey_date DESC, id DESC LIMIT 100').all();
    res.json({ programs, journals, surveys });
  });

  router.post(
    '/literacy/programs',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const title = cleanStr(req.body?.title, 180);
      const scheduleDate = cleanStr(req.body?.schedule_date, 20) || new Date().toISOString().slice(0, 10);
      if (!title) return res.status(400).json({ error: 'Nama program literasi wajib diisi.' });

      const info = db
        .prepare(
          `INSERT INTO literacy_programs (title, schedule_date, facilitator, target_participants, participants_count, status, documentation_notes, evaluation_summary)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          title,
          scheduleDate,
          cleanStr(req.body?.facilitator, 120),
          cleanStr(req.body?.target_participants, 120),
          Math.max(0, Number(req.body?.participants_count) || 0),
          cleanStr(req.body?.status, 20) || 'DIRENCANAKAN',
          cleanStr(req.body?.documentation_notes, 1000),
          cleanStr(req.body?.evaluation_summary, 1000)
        );
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'LITERACY_PROGRAM_CREATED',
        entityType: 'LITERACY',
        entityId: Number(info.lastInsertRowid),
        ipAddress: getClientIp(req),
      });
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  router.patch(
    '/literacy/programs/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req, res) => {
      const id = Number(req.params.id);
      db.prepare(
        `UPDATE literacy_programs SET
           status = COALESCE(NULLIF(?, ''), status),
           participants_count = COALESCE(?, participants_count),
           documentation_notes = COALESCE(?, documentation_notes),
           evaluation_summary = COALESCE(?, evaluation_summary)
         WHERE id = ?`
      ).run(
        cleanStr(req.body?.status, 20),
        req.body?.participants_count !== undefined ? Math.max(0, Number(req.body.participants_count)) : null,
        req.body?.documentation_notes !== undefined ? cleanStr(req.body.documentation_notes, 1000) : null,
        req.body?.evaluation_summary !== undefined ? cleanStr(req.body.evaluation_summary, 1000) : null,
        id
      );
      res.json({ ok: true });
    }
  );

  // Jurnal Membaca / Resensi (F-07)
  router.post(
    '/literacy/journals',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const studentName = cleanStr(req.body?.student_name, 140);
      const bookTitle = cleanStr(req.body?.book_title, 200);
      if (!studentName || !bookTitle) {
        return res.status(400).json({ error: 'Nama siswa dan judul buku wajib diisi.' });
      }
      const info = db
        .prepare(
          `INSERT INTO reading_journals (program_id, student_name, class_name, journal_date, book_title, book_author, summary, key_lesson, recommendation)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          req.body?.program_id ? Number(req.body.program_id) : null,
          studentName,
          cleanStr(req.body?.class_name, 50),
          cleanStr(req.body?.journal_date, 20) || new Date().toISOString().slice(0, 10),
          bookTitle,
          cleanStr(req.body?.book_author, 150),
          cleanStr(req.body?.summary, 1000),
          cleanStr(req.body?.key_lesson, 600),
          cleanStr(req.body?.recommendation, 500)
        );
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'READING_JOURNAL_CREATED',
        entityType: 'LITERACY_JOURNAL',
        entityId: Number(info.lastInsertRowid),
        ipAddress: getClientIp(req),
      });
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  // Survei Kepuasan Pemustaka (F-06)
  router.post(
    '/literacy/surveys',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req, res) => {
      const clampScore = (v: unknown) => Math.max(1, Math.min(4, Number(v) || 3));
      const info = db
        .prepare(
          `INSERT INTO satisfaction_surveys (survey_date, respondent_role, ease_finding_books, staff_friendliness, room_comfort, collection_availability, suggestion)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          cleanStr(req.body?.survey_date, 20) || new Date().toISOString().slice(0, 10),
          cleanStr(req.body?.respondent_role, 50) || 'Siswa',
          clampScore(req.body?.ease_finding_books),
          clampScore(req.body?.staff_friendliness),
          clampScore(req.body?.room_comfort),
          clampScore(req.body?.collection_availability),
          cleanStr(req.body?.suggestion, 600)
        );
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  router.delete(
    '/literacy/surveys/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID survei tidak valid.' });
      }

      const existing = db
        .prepare('SELECT id, survey_date, respondent_role FROM satisfaction_surveys WHERE id = ?')
        .get(id) as { id: number; survey_date: string; respondent_role: string } | undefined;
      if (!existing) {
        return res.status(404).json({ error: 'Data survei tidak ditemukan.' });
      }

      db.prepare('DELETE FROM satisfaction_surveys WHERE id = ?').run(id);

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'SATISFACTION_SURVEY_DELETED',
        entityType: 'SATISFACTION_SURVEY',
        entityId: id,
        detail: { survey_date: existing.survey_date, respondent_role: existing.respondent_role },
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true, id });
    }
  );

  return router;
}
