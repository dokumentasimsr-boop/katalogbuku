import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { writeAuditLog } from '../audit.ts';
import {
  type AuthenticatedRequest,
  cleanStr,
  getClientIp,
  requireAuth,
  requireRoles,
} from '../security.ts';

export function createVisitsRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/visits', requireAuth, (req, res) => {
    const startDate = cleanStr(req.query.start_date, 20);
    const endDate = cleanStr(req.query.end_date, 20);
    const visitType = cleanStr(req.query.visit_type, 20);
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (startDate) {
      where.push('visit_date >= ?');
      params.push(startDate);
    }
    if (endDate) {
      where.push('visit_date <= ?');
      params.push(endDate);
    }
    if (visitType) {
      where.push('visit_type = ?');
      params.push(visitType);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const items = db
      .prepare(`SELECT * FROM visits ${whereSql} ORDER BY visit_date DESC, visit_time DESC, id DESC LIMIT 200`)
      .all(...params);

    const dailyRecap = db
      .prepare(
        `SELECT visit_date, COUNT(*) as entries, COALESCE(SUM(group_count), 0) as total_visitors
         FROM visits ${whereSql}
         GROUP BY visit_date ORDER BY visit_date DESC LIMIT 31`
      )
      .all(...params);

    res.json({ items, dailyRecap });
  });

  router.post(
    '/visits',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const visitType = cleanStr(req.body?.visit_type, 20) || 'INDIVIDU';
      const memberNumber = cleanStr(req.body?.member_number, 60);
      const now = new Date();
      const visitDate = cleanStr(req.body?.visit_date, 20) || now.toISOString().slice(0, 10);
      const visitTime = cleanStr(req.body?.visit_time, 10) || now.toTimeString().slice(0, 5);
      const purpose = cleanStr(req.body?.purpose, 200);
      let visitorName = cleanStr(req.body?.visitor_name, 140);
      const rawGender = cleanStr(req.body?.gender, 10).toUpperCase();
      let gender: '' | 'L' | 'P' = rawGender === 'L' || rawGender === 'P' ? rawGender : '';
      let classId = req.body?.class_id ? Number(req.body.class_id) : null;
      let classNameSnapshot = cleanStr(req.body?.class_name, 50);
      let memberId: number | null = null;

      if (memberNumber) {
        const m = db
          .prepare(
            `SELECT m.id, m.full_name, m.gender, m.class_id, c.name as class_name
             FROM members m LEFT JOIN classes c ON c.id = m.class_id
             WHERE m.member_number = ? AND m.archived_at IS NULL`
          )
          .get(memberNumber) as
          | { id: number; full_name: string; gender: string; class_id: number | null; class_name: string | null }
          | undefined;
        if (!m) {
          return res.status(404).json({ error: `Nomor anggota "${memberNumber}" tidak ditemukan.` });
        }
        memberId = m.id;
        visitorName = m.full_name;
        gender = m.gender === 'L' || m.gender === 'P' ? m.gender : gender;
        classId = m.class_id;
        classNameSnapshot = m.class_name || '';
      } else if (classId && !classNameSnapshot) {
        const c = db.prepare('SELECT name FROM classes WHERE id = ?').get(classId) as { name: string } | undefined;
        if (c) classNameSnapshot = c.name;
      }

      if (!visitorName) {
        visitorName = visitType === 'ROMBONGAN' ? `Rombongan ${classNameSnapshot || 'Kelas'}` : '';
      }
      if (!visitorName) {
        return res.status(400).json({ error: 'Nama pengunjung atau nomor anggota wajib diisi.' });
      }

      const groupCount = visitType === 'ROMBONGAN' ? Math.max(1, Number(req.body?.group_count) || 1) : 1;

      const info = db
        .prepare(
          `INSERT INTO visits (
             visit_date, visit_time, visit_type, member_id, member_number_snapshot,
             visitor_name, gender, class_id, class_name_snapshot, group_count, purpose, recorded_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          visitDate,
          visitTime,
          visitType,
          memberId,
          memberNumber,
          visitorName,
          visitType === 'INDIVIDU' ? gender : '',
          classId,
          classNameSnapshot,
          groupCount,
          purpose,
          req.user!.full_name
        );

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'VISIT_RECORDED',
        entityType: 'VISIT',
        entityId: Number(info.lastInsertRowid),
        detail: { visitType, groupCount, classNameSnapshot },
        ipAddress: getClientIp(req),
      });

      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  return router;
}
