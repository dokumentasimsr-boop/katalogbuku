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
} from '../security.ts';

function normalizeGender(raw: unknown): { ok: boolean; value: '' | 'L' | 'P' } {
  const s = cleanStr(raw, 30).toUpperCase();
  if (!s || s === '-') return { ok: true, value: '' };
  if (s === 'L' || s === 'LAKI-LAKI' || s === 'LAKI LAKI' || s === 'LAKI') {
    return { ok: true, value: 'L' };
  }
  if (s === 'P' || s === 'PEREMPUAN' || s === 'WANITA') {
    return { ok: true, value: 'P' };
  }
  return { ok: false, value: '' };
}

export function createMembersRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/members', requireAuth, requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'), (req, res) => {
    const q = cleanStr(req.query.q, 120);
    const status = cleanStr(req.query.status, 20);
    const genderRaw = cleanStr(req.query.gender, 10).toUpperCase();
    const memberTypeId = req.query.member_type_id ? Number(req.query.member_type_id) : null;
    const classId = req.query.class_id ? Number(req.query.class_id) : null;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 25));
    const offset = (page - 1) * limit;

    const where: string[] = ['m.archived_at IS NULL'];
    const params: Array<string | number> = [];

    if (q) {
      const like = `%${q}%`;
      where.push('(m.member_number LIKE ? OR m.full_name LIKE ? OR m.student_emp_id LIKE ?)');
      params.push(like, like, like);
    }
    if (status) {
      where.push('m.status = ?');
      params.push(status);
    }
    if (genderRaw === 'L' || genderRaw === 'P') {
      where.push('m.gender = ?');
      params.push(genderRaw);
    }
    if (memberTypeId) {
      where.push('m.member_type_id = ?');
      params.push(memberTypeId);
    }
    if (classId) {
      where.push('m.class_id = ?');
      params.push(classId);
    }

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = (db.prepare(`SELECT COUNT(*) as cnt FROM members m ${whereSql}`).get(...params) as { cnt: number }).cnt;

    const items = db
      .prepare(
        `SELECT m.*, mt.name as member_type_name, mt.code as member_type_code, c.name as class_name,
           (SELECT COUNT(*) FROM loans l WHERE l.member_id = m.id AND l.status IN ('DIPINJAM','TERLAMBAT')) as active_loans_count
         FROM members m
         JOIN member_types mt ON mt.id = m.member_type_id
         LEFT JOIN classes c ON c.id = m.class_id
         ${whereSql}
         ORDER BY m.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    res.json({ items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) });
  });

  router.post('/members', requireAuth, requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'), (req: AuthenticatedRequest, res) => {
    const memberNumber = cleanStr(req.body?.member_number, 60);
    const fullName = cleanStr(req.body?.full_name, 140);
    const parsedGender = normalizeGender(req.body?.gender);
    const studentEmpId = cleanStr(req.body?.student_emp_id, 50);
    const memberTypeId = Number(req.body?.member_type_id);
    const classId = req.body?.class_id ? Number(req.body.class_id) : null;
    const entryYear = cleanStr(req.body?.entry_year, 10);
    const status = cleanStr(req.body?.status, 20) || 'AKTIF';
    const registeredAt = cleanStr(req.body?.registered_at, 20) || new Date().toISOString().slice(0, 10);
    const notes = cleanStr(req.body?.notes, 300);

    if (!memberNumber || !fullName || !memberTypeId) {
      return res.status(400).json({ error: 'Nomor anggota, nama lengkap, dan jenis anggota wajib diisi.' });
    }
    if (!parsedGender.ok) {
      return res.status(400).json({ error: 'Jenis kelamin tidak valid. Gunakan L (Laki-laki) atau P (Perempuan).' });
    }
    if (!['AKTIF', 'NONAKTIF', 'LULUS_PINDAH'].includes(status)) {
      return res.status(400).json({ error: 'Status anggota tidak valid.' });
    }

    const dup = db.prepare('SELECT id FROM members WHERE member_number = ?').get(memberNumber);
    if (dup) return res.status(409).json({ error: `Nomor anggota "${memberNumber}" sudah terdaftar.` });

    const info = db
      .prepare(
        `INSERT INTO members (member_number, full_name, gender, student_emp_id, member_type_id, class_id, entry_year, status, registered_at, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(memberNumber, fullName, parsedGender.value, studentEmpId, memberTypeId, classId, entryYear, status, registeredAt, notes);

    const memberId = Number(info.lastInsertRowid);
    writeAuditLog(db, {
      userId: req.user!.id,
      username: req.user!.username,
      userRole: req.user!.role,
      action: 'MEMBER_CREATED',
      entityType: 'MEMBER',
      entityId: memberId,
      detail: { memberNumber, gender: parsedGender.value, status },
      ipAddress: getClientIp(req),
    });
    res.status(201).json({ id: memberId });
  });

  router.put('/members/:id', requireAuth, requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'), (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id, gender FROM members WHERE id = ? AND archived_at IS NULL').get(id) as
      | { id: number; gender: string }
      | undefined;
    if (!existing) return res.status(404).json({ error: 'Anggota tidak ditemukan.' });

    const fullName = cleanStr(req.body?.full_name, 140);
    const status = cleanStr(req.body?.status, 20);
    if (!fullName) return res.status(400).json({ error: 'Nama lengkap wajib diisi.' });
    if (!['AKTIF', 'NONAKTIF', 'LULUS_PINDAH'].includes(status)) {
      return res.status(400).json({ error: 'Status anggota tidak valid.' });
    }

    let genderVal = existing.gender || '';
    if (req.body?.gender !== undefined) {
      const parsedGender = normalizeGender(req.body.gender);
      if (!parsedGender.ok) {
        return res.status(400).json({ error: 'Jenis kelamin tidak valid. Gunakan L (Laki-laki) atau P (Perempuan).' });
      }
      genderVal = parsedGender.value;
    }

    db.prepare(
      `UPDATE members SET
         full_name = ?, gender = ?, student_emp_id = ?, member_type_id = ?, class_id = ?,
         entry_year = ?, status = ?, notes = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      fullName,
      genderVal,
      cleanStr(req.body?.student_emp_id, 50),
      Number(req.body?.member_type_id),
      req.body?.class_id ? Number(req.body.class_id) : null,
      cleanStr(req.body?.entry_year, 10),
      status,
      cleanStr(req.body?.notes, 300),
      id
    );

    writeAuditLog(db, {
      userId: req.user!.id,
      username: req.user!.username,
      userRole: req.user!.role,
      action: 'MEMBER_UPDATED',
      entityType: 'MEMBER',
      entityId: id,
      detail: { gender: genderVal, status },
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true });
  });

  router.post(
    '/members/:id/archive',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const activeLoan = db
        .prepare("SELECT COUNT(*) as cnt FROM loans WHERE member_id = ? AND status IN ('DIPINJAM','TERLAMBAT')")
        .get(id) as { cnt: number };
      if (activeLoan.cnt > 0) {
        return res.status(400).json({ error: 'Anggota masih memiliki pinjaman aktif dan tidak dapat diarsipkan.' });
      }
      db.prepare("UPDATE members SET archived_at = datetime('now'), status = 'NONAKTIF' WHERE id = ?").run(id);
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'MEMBER_ARCHIVED',
        entityType: 'MEMBER',
        entityId: id,
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true });
    }
  );

  // Bulk import members
  router.post('/members/import', requireAuth, requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'), (req: AuthenticatedRequest, res) => {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (rows.length === 0) return res.status(400).json({ error: 'Tidak ada data anggota untuk diimpor.' });
    if (rows.length > 2000) return res.status(400).json({ error: 'Maksimal 2000 baris per impor.' });

    const types = db.prepare('SELECT id, code, name FROM member_types').all() as Array<{ id: number; code: string; name: string }>;
    const classes = db.prepare('SELECT id, name FROM classes').all() as Array<{ id: number; name: string }>;

    const errors: Array<{ row: number; message: string }> = [];
    let imported = 0;

    withImmediateTransaction(db, () => {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i] as Record<string, unknown>;
        const rowNum = i + 2;
        const memberNumber = cleanStr(r.nomor_anggota || r.member_number, 60);
        const fullName = cleanStr(r.nama || r.full_name, 140);
        if (!memberNumber || !fullName) {
          errors.push({ row: rowNum, message: 'Nomor anggota dan nama wajib diisi.' });
          continue;
        }
        const dup = db.prepare('SELECT id FROM members WHERE member_number = ?').get(memberNumber);
        if (dup) {
          errors.push({ row: rowNum, message: `Nomor anggota duplikat: ${memberNumber}` });
          continue;
        }

        const parsedGender = normalizeGender(r.jenis_kelamin ?? r.jenis_kelamin_l_p ?? r.jk ?? r.gender);
        if (!parsedGender.ok) {
          errors.push({ row: rowNum, message: `Jenis kelamin tidak valid pada ${memberNumber} (gunakan L atau P).` });
          continue;
        }

        const typeStr = cleanStr(r.jenis_anggota || r.member_type || 'SISWA', 40).toUpperCase();
        const typeCodeNorm = typeStr.replace(/\s+/g, '_');
        const typeMatch =
          types.find((t) => t.code.toUpperCase() === typeStr || t.code.toUpperCase() === typeCodeNorm) ??
          (typeCodeNorm === 'SISWA_SMP' ? types.find((t) => t.code.toUpperCase() === 'SISWA') : undefined) ??
          types.find((t) => t.name.toUpperCase().includes(typeStr)) ??
          types[0];
        const classStr = cleanStr(r.kelas || r.class, 50).toLowerCase();
        const classNorm = classStr.replace(/[\s-]+/g, '');
        const classMatch =
          classes.find((c) => c.name.toLowerCase() === classStr) ??
          (classNorm ? classes.find((c) => c.name.toLowerCase().replace(/[\s-]+/g, '') === classNorm) : undefined);
        const rawStatus = cleanStr(r.status || 'AKTIF', 20).toUpperCase();
        const status = ['AKTIF', 'NONAKTIF', 'LULUS_PINDAH'].includes(rawStatus) ? rawStatus : 'AKTIF';

        db.prepare(
          `INSERT INTO members (member_number, full_name, gender, student_emp_id, member_type_id, class_id, entry_year, status, registered_at, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          memberNumber,
          fullName,
          parsedGender.value,
          cleanStr(r.nis_nisn_nip || r.student_emp_id, 50),
          typeMatch.id,
          classMatch?.id ?? null,
          cleanStr(r.tahun_masuk || r.entry_year, 10),
          status,
          cleanStr(r.tanggal_daftar || r.registered_at, 20) || new Date().toISOString().slice(0, 10),
          cleanStr(r.catatan || r.notes, 200)
        );
        imported++;
      }
    });

    writeAuditLog(db, {
      userId: req.user!.id,
      username: req.user!.username,
      userRole: req.user!.role,
      action: 'MEMBERS_IMPORTED',
      entityType: 'MEMBER',
      detail: { imported, errorCount: errors.length },
      ipAddress: getClientIp(req),
    });

    res.json({ imported, errors });
  });

  return router;
}
