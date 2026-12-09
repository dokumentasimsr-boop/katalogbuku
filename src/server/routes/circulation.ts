import crypto from 'node:crypto';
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

export function addDaysIso(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function diffDays(laterDate: string, earlierDate: string): number {
  const a = new Date(`${laterDate}T00:00:00Z`).getTime();
  const b = new Date(`${earlierDate}T00:00:00Z`).getTime();
  return Math.floor((a - b) / 86400_000);
}

export interface BorrowActor {
  userId: number | null;
  username: string;
  userRole: string;
  fullName: string;
  ipAddress: string;
}

export interface BorrowInput {
  memberIdentifier: string;
  copyIdentifier: string;
  loanDate?: string;
  customDueDate?: string;
  notes?: string;
  actor: BorrowActor;
  source?: string;
}

export function executeBorrowTransaction(db: DatabaseSync, input: BorrowInput) {
  const loanDate =
    input.loanDate && /^\d{4}-\d{2}-\d{2}$/.test(input.loanDate)
      ? input.loanDate
      : new Date().toISOString().slice(0, 10);
  const notes = cleanStr(input.notes, 250);

  return withImmediateTransaction(db, () => {
    // Lookup member
    const member = db
      .prepare(
        `SELECT m.*, COALESCE(c.name, '') as class_name, mt.max_loans, mt.loan_days, mt.can_borrow_reference, mt.name as member_type_name
         FROM members m
         JOIN member_types mt ON mt.id = m.member_type_id
         LEFT JOIN classes c ON c.id = m.class_id
         WHERE (m.member_number = ? OR CAST(m.id AS TEXT) = ?) AND m.archived_at IS NULL`
      )
      .get(input.memberIdentifier, input.memberIdentifier) as
      | {
          id: number;
          member_number: string;
          full_name: string;
          gender: string;
          class_id: number | null;
          class_name: string;
          status: string;
          max_loans: number;
          loan_days: number;
          can_borrow_reference: number;
        }
      | undefined;

    if (!member) {
      throw Object.assign(new Error('Anggota tidak ditemukan.'), { statusCode: 404 });
    }
    if (member.status !== 'AKTIF') {
      throw Object.assign(new Error(`Anggota berstatus ${member.status} dan tidak dapat meminjam buku.`), {
        statusCode: 400,
      });
    }

    // Lookup copy + title
    const copy = db
      .prepare(
        `SELECT bc.*, t.title, t.is_reference_only
         FROM book_copies bc
         JOIN book_titles t ON t.id = bc.title_id
         WHERE (bc.accession_number = ? OR bc.barcode = ? OR CAST(bc.id AS TEXT) = ?)
           AND bc.archived_at IS NULL AND t.archived_at IS NULL`
      )
      .get(input.copyIdentifier, input.copyIdentifier, input.copyIdentifier) as
      | {
          id: number;
          title_id: number;
          accession_number: string;
          status: string;
          condition: string;
          title: string;
          is_reference_only: number;
        }
      | undefined;

    if (!copy) {
      throw Object.assign(new Error('Eksemplar buku tidak ditemukan.'), { statusCode: 404 });
    }
    if (copy.status !== 'TERSEDIA') {
      throw Object.assign(
        new Error(`Eksemplar "${copy.accession_number}" tidak tersedia (status saat ini: ${copy.status}).`),
        { statusCode: 409 }
      );
    }
    if (copy.is_reference_only === 1 && member.can_borrow_reference !== 1) {
      throw Object.assign(new Error('Koleksi referensi hanya dapat dibaca di tempat sesuai kebijakan sekolah.'), {
        statusCode: 400,
      });
    }

    // Check active loan count vs quota
    const activeCountRow = db
      .prepare("SELECT COUNT(*) as cnt FROM loans WHERE member_id = ? AND status IN ('DIPINJAM','TERLAMBAT')")
      .get(member.id) as { cnt: number };
    if (activeCountRow.cnt >= member.max_loans) {
      throw Object.assign(
        new Error(`Batas pinjam anggota tercapai (${activeCountRow.cnt}/${member.max_loans} buku).`),
        { statusCode: 400 }
      );
    }

    // Check overdue active loans block
    const overdueCount = (
      db
        .prepare("SELECT COUNT(*) as cnt FROM loans WHERE member_id = ? AND status IN ('DIPINJAM','TERLAMBAT') AND due_date < ?")
        .get(member.id, loanDate) as { cnt: number }
    ).cnt;
    if (overdueCount > 0) {
      throw Object.assign(
        new Error('Anggota masih memiliki pinjaman yang melewati tanggal jatuh tempo. Selesaikan pengembalian terlebih dahulu.'),
        { statusCode: 400 }
      );
    }

    // Check reservation queue if enabled
    const resSetting = db.prepare("SELECT value FROM library_settings WHERE key = 'reservasi_aktif'").get() as
      | { value: string }
      | undefined;
    if (resSetting?.value === '1') {
      const topWaiting = db
        .prepare(
          `SELECT id, member_id FROM reservations
           WHERE title_id = ? AND status IN ('MENUNGGU','TERSEDIA_DIAMBIL')
           ORDER BY id ASC LIMIT 1`
        )
        .get(copy.title_id) as { id: number; member_id: number } | undefined;
      if (topWaiting && topWaiting.member_id !== member.id) {
        throw Object.assign(
          new Error('Judul ini sedang direservasi oleh anggota lain dalam antrean.'),
          { statusCode: 409 }
        );
      }
      if (topWaiting && topWaiting.member_id === member.id) {
        db.prepare("UPDATE reservations SET status = 'SELESAI' WHERE id = ?").run(topWaiting.id);
      }
    }

    const customDue =
      input.customDueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.customDueDate) ? input.customDueDate : '';
    const dueDate = customDue || addDaysIso(loanDate, member.loan_days);
    const loanCode = `TRX-${loanDate.replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    // Atomically update copy status only if still TERSEDIA
    const updateCopy = db
      .prepare("UPDATE book_copies SET status = 'DIPINJAM', updated_at = datetime('now') WHERE id = ? AND status = 'TERSEDIA'")
      .run(copy.id);
    if (updateCopy.changes !== 1) {
      throw Object.assign(new Error('Konflik transaksi: eksemplar baru saja dipinjam oleh transaksi lain.'), {
        statusCode: 409,
      });
    }

    const info = db
      .prepare(
        `INSERT INTO loans (
           loan_code, copy_id, member_id, member_number_snapshot, member_name_snapshot,
           accession_number_snapshot, title_snapshot, loan_date, due_date, status,
           processed_by_id, processed_by_name, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DIPINJAM', ?, ?, ?)`
      )
      .run(
        loanCode,
        copy.id,
        member.id,
        member.member_number,
        member.full_name,
        copy.accession_number,
        copy.title,
        loanDate,
        dueDate,
        input.actor.userId,
        input.actor.fullName,
        notes
      );

    const loanId = Number(info.lastInsertRowid);

    // Automatically record borrower in Catat Kunjungan Perpustakaan with purpose 'Peminjaman Buku'
    const visitTime = new Date().toTimeString().slice(0, 5);
    const existingVisitToday = db
      .prepare(
        `SELECT id FROM visits
         WHERE member_id = ? AND visit_date = ? AND purpose = 'Peminjaman Buku'
         LIMIT 1`
      )
      .get(member.id, loanDate) as { id: number } | undefined;

    if (existingVisitToday) {
      db.prepare(
        `UPDATE visits
         SET visit_time = ?, visitor_name = ?, gender = ?, class_id = ?, class_name_snapshot = ?, recorded_by = ?
         WHERE id = ?`
      ).run(
        visitTime,
        member.full_name,
        member.gender || '',
        member.class_id ?? null,
        member.class_name || '',
        input.actor.fullName,
        existingVisitToday.id
      );
    } else {
      const visitInfo = db
        .prepare(
          `INSERT INTO visits (
             visit_date, visit_time, visit_type, member_id, member_number_snapshot,
             visitor_name, gender, class_id, class_name_snapshot, group_count, purpose, recorded_by
           ) VALUES (?, ?, 'INDIVIDU', ?, ?, ?, ?, ?, ?, 1, 'Peminjaman Buku', ?)`
        )
        .run(
          loanDate,
          visitTime,
          member.id,
          member.member_number,
          member.full_name,
          member.gender || '',
          member.class_id ?? null,
          member.class_name || '',
          input.actor.fullName
        );

      writeAuditLog(db, {
        userId: input.actor.userId,
        username: input.actor.username,
        userRole: input.actor.userRole,
        action: 'VISIT_RECORDED',
        entityType: 'VISIT',
        entityId: Number(visitInfo.lastInsertRowid),
        detail: {
          visitType: 'INDIVIDU',
          purpose: 'Peminjaman Buku',
          memberNumber: member.member_number,
          loanCode,
          source: input.source || 'staff',
        },
        ipAddress: input.actor.ipAddress,
      });
    }

    writeAuditLog(db, {
      userId: input.actor.userId,
      username: input.actor.username,
      userRole: input.actor.userRole,
      action: input.source === 'opac_public' ? 'PUBLIC_LOAN_BORROWED' : 'LOAN_BORROWED',
      entityType: 'LOAN',
      entityId: loanId,
      detail: {
        loanCode,
        memberNumber: member.member_number,
        accessionNumber: copy.accession_number,
        dueDate,
        source: input.source || 'staff',
      },
      ipAddress: input.actor.ipAddress,
    });

    return db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
  });
}

function getFinePolicy(db: DatabaseSync): { enabled: boolean; per_day: number } {
  const fineActiveRow = db.prepare("SELECT value FROM library_settings WHERE key = 'denda_aktif'").get() as
    | { value: string }
    | undefined;
  const finePerDayRow = db.prepare("SELECT value FROM library_settings WHERE key = 'denda_per_hari'").get() as
    | { value: string }
    | undefined;
  const perDayRaw = Number(finePerDayRow?.value ?? 0);
  const per_day = Number.isFinite(perDayRaw) && perDayRaw > 0 ? Math.round(perDayRaw) : 0;
  return {
    enabled: fineActiveRow?.value === '1',
    per_day,
  };
}

export function createCirculationRouter(db: DatabaseSync) {
  const router = express.Router();

  // Read & customize daily overdue fine policy directly from Sirkulasi
  router.get('/circulation/fine-policy', requireAuth, (_req, res) => {
    res.json(getFinePolicy(db));
  });

  router.put(
    '/circulation/fine-policy',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const rawPerDay = Number(req.body?.per_day);
      if (!Number.isFinite(rawPerDay) || rawPerDay < 0 || rawPerDay > 1_000_000) {
        return res.status(400).json({ error: 'Nominal denda per hari harus berupa angka antara Rp0 hingga Rp1.000.000.' });
      }
      const perDay = Math.round(rawPerDay);
      const enabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : perDay > 0;

      const stmt = db.prepare(
        `INSERT INTO library_settings (key, value, updated_at, updated_by)
         VALUES (?, ?, datetime('now'), ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`
      );
      stmt.run('denda_aktif', enabled ? '1' : '0', req.user!.username);
      stmt.run('denda_per_hari', String(perDay), req.user!.username);

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'FINE_POLICY_UPDATED',
        entityType: 'SETTINGS',
        detail: { enabled, per_day: perDay },
        ipAddress: getClientIp(req),
      });

      res.json({ enabled, per_day: perDay });
    }
  );

  // List loans with dynamic overdue & fine calculation
  router.get('/circulation/loans', requireAuth, requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'), (req, res) => {
    const q = cleanStr(req.query.q, 120);
    const status = cleanStr(req.query.status, 30);
    const today = cleanStr(req.query.as_of_date, 20) || new Date().toISOString().slice(0, 10);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 30));
    const offset = (page - 1) * limit;

    const where: string[] = [];
    const params: Array<string | number> = [];

    if (status === 'AKTIF') {
      where.push("l.status IN ('DIPINJAM','TERLAMBAT')");
    } else if (status === 'OVERDUE') {
      where.push("l.status IN ('DIPINJAM','TERLAMBAT') AND l.due_date < ?");
      params.push(today);
    } else if (status) {
      where.push('l.status = ?');
      params.push(status);
    }
    if (q) {
      const like = `%${q}%`;
      where.push(
        '(l.loan_code LIKE ? OR l.member_number_snapshot LIKE ? OR l.member_name_snapshot LIKE ? OR l.accession_number_snapshot LIKE ? OR l.title_snapshot LIKE ?)'
      );
      params.push(like, like, like, like, like);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const total = (db.prepare(`SELECT COUNT(*) as cnt FROM loans l ${whereSql}`).get(...params) as { cnt: number }).cnt;

    const rows = db
      .prepare(
        `SELECT l.*, c.name as member_class_name
         FROM loans l
         LEFT JOIN members m ON m.id = l.member_id
         LEFT JOIN classes c ON c.id = m.class_id
         ${whereSql}
         ORDER BY l.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as Array<Record<string, unknown>>;

    const finePolicy = getFinePolicy(db);
    const activeFineRate = finePolicy.enabled ? finePolicy.per_day : 0;

    const items = rows.map((r) => {
      const st = String(r.status);
      const due = String(r.due_date);
      const isActive = st === 'DIPINJAM' || st === 'TERLAMBAT';
      const isLate = isActive && due < today;
      const computedOverdue = isLate ? Math.max(0, diffDays(today, due)) : Number(r.overdue_days || 0);
      const estimatedFine = isActive ? computedOverdue * activeFineRate : Number(r.fine_amount || 0);
      return {
        ...r,
        is_overdue: isLate,
        computed_overdue_days: computedOverdue,
        estimated_fine_amount: estimatedFine,
      };
    });

    res.json({ items, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)), fine_policy: finePolicy });
  });

  // Quick borrower lookup for direct borrowing (requires >= 3 characters, staff-authenticated)
  router.get(
    '/circulation/borrower-lookup',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req, res) => {
      const q = cleanStr(req.query.q, 120);
      if (q.length < 3) {
        return res.status(400).json({ error: 'Masukkan minimal 3 huruf nama atau nomor anggota.' });
      }

      const today = new Date().toISOString().slice(0, 10);
      const like = `%${q}%`;
      const rows = db
        .prepare(
          `SELECT
             m.id, m.member_number, m.full_name, m.status,
             c.name as class_name,
             mt.code as member_type_code, mt.name as member_type_name,
             mt.max_loans, mt.loan_days, mt.can_borrow_reference,
             (SELECT COUNT(*) FROM loans l WHERE l.member_id = m.id AND l.status IN ('DIPINJAM','TERLAMBAT')) as active_loans_count,
             (SELECT COUNT(*) FROM loans l WHERE l.member_id = m.id AND l.status IN ('DIPINJAM','TERLAMBAT') AND l.due_date < ?) as overdue_loans_count
           FROM members m
           JOIN member_types mt ON mt.id = m.member_type_id
           LEFT JOIN classes c ON c.id = m.class_id
           WHERE m.archived_at IS NULL
             AND (m.full_name LIKE ? OR m.member_number LIKE ?)
           ORDER BY CASE WHEN m.status = 'AKTIF' THEN 0 ELSE 1 END, m.full_name ASC
           LIMIT 15`
        )
        .all(today, like, like) as Array<{
        id: number;
        member_number: string;
        full_name: string;
        status: string;
        class_name: string | null;
        member_type_code: string;
        member_type_name: string;
        max_loans: number;
        loan_days: number;
        can_borrow_reference: number;
        active_loans_count: number;
        overdue_loans_count: number;
      }>;

      const items = rows.map((r) => {
        let ineligibleReason = '';
        if (r.status !== 'AKTIF') {
          ineligibleReason = `Status anggota ${r.status}`;
        } else if (r.overdue_loans_count > 0) {
          ineligibleReason = `Memiliki ${r.overdue_loans_count} pinjaman terlambat`;
        } else if (r.active_loans_count >= r.max_loans) {
          ineligibleReason = `Kuota penuh (${r.active_loans_count}/${r.max_loans})`;
        }
        return {
          ...r,
          eligible: ineligibleReason === '',
          ineligible_reason: ineligibleReason,
        };
      });

      res.json({ items });
    }
  );

  // List available copies for a book title (for direct checkout from OPAC detail)
  router.get(
    '/circulation/title-copies/:titleId',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req, res) => {
      const titleId = Number(req.params.titleId);
      if (!Number.isInteger(titleId) || titleId <= 0) {
        return res.status(400).json({ error: 'ID judul buku tidak valid.' });
      }
      const items = db
        .prepare(
          `SELECT bc.id, bc.title_id, bc.accession_number, bc.barcode, bc.condition, bc.status,
                  r.code as rack_code, r.name as rack_name
           FROM book_copies bc
           LEFT JOIN racks r ON r.id = bc.rack_id
           WHERE bc.title_id = ? AND bc.archived_at IS NULL AND bc.status = 'TERSEDIA'
           ORDER BY bc.accession_number ASC`
        )
        .all(titleId);
      res.json({ items });
    }
  );

  // Borrow book (SOP-03) — atomic BEGIN IMMEDIATE lock prevents concurrent double-checkout
  router.post(
    '/circulation/borrow',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const memberIdentifier = cleanStr(req.body?.member_number || req.body?.member_id, 60);
      const copyIdentifier = cleanStr(req.body?.accession_number || req.body?.copy_id, 60);
      const loanDate = cleanStr(req.body?.loan_date, 20) || new Date().toISOString().slice(0, 10);
      const customDueDate = cleanStr(req.body?.due_date, 20);
      const notes = cleanStr(req.body?.notes, 250);

      if (!memberIdentifier || !copyIdentifier) {
        return res.status(400).json({ error: 'Nomor anggota dan nomor induk eksemplar wajib diisi.' });
      }

      try {
        const created = executeBorrowTransaction(db, {
          memberIdentifier,
          copyIdentifier,
          loanDate,
          customDueDate,
          notes,
          actor: {
            userId: req.user!.id,
            username: req.user!.username,
            userRole: req.user!.role,
            fullName: req.user!.full_name,
            ipAddress: getClientIp(req),
          },
          source: 'staff',
        });

        res.status(201).json({ loan: created });
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode || 400;
        res.status(code).json({ error: err instanceof Error ? err.message : 'Gagal memproses peminjaman.' });
      }
    }
  );

  // Return book (SOP-04 + SOP-05)
  router.post(
    '/circulation/return/:loanId',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const loanId = Number(req.params.loanId);
      const returnDateRaw = cleanStr(req.body?.return_date, 20);
      const returnDate = returnDateRaw || new Date().toISOString().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(returnDate)) {
        return res.status(400).json({ error: 'Format tanggal pengembalian tidak valid (YYYY-MM-DD).' });
      }
      const conditionAfter = cleanStr(req.body?.condition, 20) || 'BAIK';
      const notes = cleanStr(req.body?.notes, 300);

      let customFinePerDay: number | null = null;
      if (req.body?.custom_fine_per_day !== undefined && req.body?.custom_fine_per_day !== '' && req.body?.custom_fine_per_day !== null) {
        const parsedRate = Number(req.body.custom_fine_per_day);
        if (!Number.isFinite(parsedRate) || parsedRate < 0 || parsedRate > 1_000_000) {
          return res.status(400).json({ error: 'Tarif denda kustom per hari tidak valid.' });
        }
        customFinePerDay = Math.round(parsedRate);
      }

      let customFineAmount: number | null = null;
      if (req.body?.custom_fine_amount !== undefined && req.body?.custom_fine_amount !== '' && req.body?.custom_fine_amount !== null) {
        const parsedAmount = Number(req.body.custom_fine_amount);
        if (!Number.isFinite(parsedAmount) || parsedAmount < 0 || parsedAmount > 50_000_000) {
          return res.status(400).json({ error: 'Nominal denda kustom tidak valid.' });
        }
        customFineAmount = Math.round(parsedAmount);
      }

      if (!['BAIK', 'RUSAK_RINGAN', 'RUSAK_BERAT', 'HILANG'].includes(conditionAfter)) {
        return res.status(400).json({ error: 'Kondisi pengembalian tidak valid.' });
      }

      try {
        const updated = withImmediateTransaction(db, () => {
          const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as
            | {
                id: number;
                copy_id: number;
                member_id: number;
                due_date: string;
                status: string;
                accession_number_snapshot: string;
                title_snapshot: string;
              }
            | undefined;
          if (!loan) throw Object.assign(new Error('Transaksi tidak ditemukan.'), { statusCode: 404 });
          if (!['DIPINJAM', 'TERLAMBAT'].includes(loan.status)) {
            throw Object.assign(new Error('Transaksi ini sudah diselesaikan sebelumnya.'), { statusCode: 400 });
          }

          const overdueDays = Math.max(0, diffDays(returnDate, loan.due_date));
          const policy = getFinePolicy(db);
          const effectiveFinePerDay = customFinePerDay !== null ? customFinePerDay : policy.enabled ? policy.per_day : 0;
          const fineAmount = customFineAmount !== null ? customFineAmount : overdueDays * effectiveFinePerDay;

          let loanStatus = 'KEMBALI';
          let copyStatus = 'TERSEDIA';

          if (conditionAfter === 'HILANG') {
            loanStatus = 'HILANG';
            copyStatus = 'HILANG';
          } else if (conditionAfter === 'RUSAK_BERAT') {
            loanStatus = 'RUSAK';
            copyStatus = 'RUSAK';
          } else if (conditionAfter === 'RUSAK_RINGAN') {
            loanStatus = 'KEMBALI';
            copyStatus = 'PERBAIKAN';
          }

          db.prepare(
            `UPDATE loans SET
               return_date = ?, status = ?, overdue_days = ?, fine_amount = ?,
               returned_by_id = ?, returned_by_name = ?, notes = COALESCE(NULLIF(?, ''), notes),
               updated_at = datetime('now')
             WHERE id = ?`
          ).run(returnDate, loanStatus, overdueDays, fineAmount, req.user!.id, req.user!.full_name, notes, loanId);

          db.prepare(
            `UPDATE book_copies SET condition = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
          ).run(conditionAfter, copyStatus, loan.copy_id);

          // Automatically create F-04 incident if lost or damaged
          if (conditionAfter === 'HILANG' || conditionAfter === 'RUSAK_BERAT' || conditionAfter === 'RUSAK_RINGAN') {
            db.prepare(
              `INSERT INTO circulation_incidents (loan_id, copy_id, member_id, incident_date, incident_type, chronology, recorded_by, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'PROSES')`
            ).run(
              loanId,
              loan.copy_id,
              loan.member_id,
              returnDate,
              conditionAfter,
              notes || `Dilaporkan saat pengembalian dengan kondisi ${conditionAfter}.`,
              req.user!.full_name
            );
          } else {
            // Check reservation queue for this title
            const copyRow = db.prepare('SELECT title_id FROM book_copies WHERE id = ?').get(loan.copy_id) as {
              title_id: number;
            };
            const nextRes = db
              .prepare(
                "SELECT id FROM reservations WHERE title_id = ? AND status = 'MENUNGGU' ORDER BY id ASC LIMIT 1"
              )
              .get(copyRow.title_id) as { id: number } | undefined;
            if (nextRes) {
              db.prepare("UPDATE reservations SET status = 'TERSEDIA_DIAMBIL' WHERE id = ?").run(nextRes.id);
            }
          }

          writeAuditLog(db, {
            userId: req.user!.id,
            username: req.user!.username,
            userRole: req.user!.role,
            action: 'LOAN_RETURNED',
            entityType: 'LOAN',
            entityId: loanId,
            detail: { returnDate, conditionAfter, overdueDays, fineAmount, copyStatus },
            ipAddress: getClientIp(req),
          });

          return db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
        });

        res.json({ loan: updated });
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode || 400;
        res.status(code).json({ error: err instanceof Error ? err.message : 'Gagal memproses pengembalian.' });
      }
    }
  );

  // Extend loan (SOP-04)
  router.post(
    '/circulation/extend/:loanId',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const loanId = Number(req.params.loanId);
      const actionDate = cleanStr(req.body?.date, 20) || new Date().toISOString().slice(0, 10);

      try {
        const updated = withImmediateTransaction(db, () => {
          const loan = db
            .prepare(
              `SELECT l.*, mt.max_extensions, mt.extension_days, bc.title_id
               FROM loans l
               JOIN members m ON m.id = l.member_id
               JOIN member_types mt ON mt.id = m.member_type_id
               JOIN book_copies bc ON bc.id = l.copy_id
               WHERE l.id = ?`
            )
            .get(loanId) as
            | {
                id: number;
                title_id: number;
                due_date: string;
                status: string;
                extended_count: number;
                max_extensions: number;
                extension_days: number;
              }
            | undefined;

          if (!loan) throw Object.assign(new Error('Transaksi tidak ditemukan.'), { statusCode: 404 });
          if (!['DIPINJAM', 'TERLAMBAT'].includes(loan.status)) {
            throw Object.assign(new Error('Hanya pinjaman aktif yang dapat diperpanjang.'), { statusCode: 400 });
          }
          if (loan.extended_count >= loan.max_extensions) {
            throw Object.assign(
              new Error(`Batas maksimal perpanjangan tercapai (${loan.extended_count}/${loan.max_extensions} kali).`),
              { statusCode: 400 }
            );
          }

          // Check if someone else is waiting in reservation queue
          const waitingRes = (
            db
              .prepare(
                "SELECT COUNT(*) as cnt FROM reservations WHERE title_id = ? AND status IN ('MENUNGGU','TERSEDIA_DIAMBIL')"
              )
              .get(loan.title_id) as { cnt: number }
          ).cnt;
          if (waitingRes > 0) {
            throw Object.assign(new Error('Perpanjangan ditolak karena ada anggota lain dalam antrean reservasi.'), {
              statusCode: 409,
            });
          }

          const baseDate = loan.due_date > actionDate ? loan.due_date : actionDate;
          const newDueDate = addDaysIso(baseDate, loan.extension_days);

          db.prepare(
            `UPDATE loans SET due_date = ?, extended_count = extended_count + 1, status = 'DIPINJAM', updated_at = datetime('now')
             WHERE id = ?`
          ).run(newDueDate, loanId);

          writeAuditLog(db, {
            userId: req.user!.id,
            username: req.user!.username,
            userRole: req.user!.role,
            action: 'LOAN_EXTENDED',
            entityType: 'LOAN',
            entityId: loanId,
            detail: { previousDue: loan.due_date, newDueDate, extendedCount: loan.extended_count + 1 },
            ipAddress: getClientIp(req),
          });

          return db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId);
        });

        res.json({ loan: updated });
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode || 400;
        res.status(code).json({ error: err instanceof Error ? err.message : 'Gagal memperpanjang peminjaman.' });
      }
    }
  );

  // Delete loan transaction permanently (and restore active copy to TERSEDIA)
  router.delete(
    '/circulation/loans/:loanId',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const loanId = Number(req.params.loanId);
      if (!Number.isInteger(loanId) || loanId <= 0) {
        return res.status(400).json({ error: 'ID transaksi sirkulasi tidak valid.' });
      }

      try {
        const deletedLoan = withImmediateTransaction(db, () => {
          const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(loanId) as
            | {
                id: number;
                loan_code: string;
                copy_id: number;
                member_number_snapshot: string;
                accession_number_snapshot: string;
                status: string;
              }
            | undefined;
          if (!loan) {
            throw Object.assign(new Error('Transaksi peminjaman tidak ditemukan.'), { statusCode: 404 });
          }

          if (loan.status === 'DIPINJAM' || loan.status === 'TERLAMBAT') {
            db.prepare(
              "UPDATE book_copies SET status = 'TERSEDIA', updated_at = datetime('now') WHERE id = ? AND status = 'DIPINJAM'"
            ).run(loan.copy_id);
          }

          db.prepare('DELETE FROM circulation_incidents WHERE loan_id = ?').run(loanId);
          db.prepare('DELETE FROM loans WHERE id = ?').run(loanId);

          writeAuditLog(db, {
            userId: req.user!.id,
            username: req.user!.username,
            userRole: req.user!.role,
            action: 'LOAN_DELETED',
            entityType: 'LOAN',
            entityId: loanId,
            detail: {
              loanCode: loan.loan_code,
              memberNumber: loan.member_number_snapshot,
              accessionNumber: loan.accession_number_snapshot,
              previousStatus: loan.status,
            },
            ipAddress: getClientIp(req),
          });

          return loan;
        });

        res.json({ ok: true, id: deletedLoan.id, loan_code: deletedLoan.loan_code });
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode || 400;
        res.status(code).json({ error: err instanceof Error ? err.message : 'Gagal menghapus transaksi peminjaman.' });
      }
    }
  );

  // Reservations / Queue
  router.get('/circulation/reservations', requireAuth, (_req, res) => {
    const items = db
      .prepare(
        `SELECT r.*, t.title, m.member_number, m.full_name as member_name
         FROM reservations r
         JOIN book_titles t ON t.id = r.title_id
         JOIN members m ON m.id = r.member_id
         ORDER BY r.id DESC LIMIT 100`
      )
      .all();
    res.json({ items });
  });

  router.post(
    '/circulation/reservations',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const titleId = Number(req.body?.title_id);
      const memberIdentifier = cleanStr(req.body?.member_number || req.body?.member_id, 60);
      if (!titleId || !memberIdentifier) {
        return res.status(400).json({ error: 'Judul buku dan anggota wajib dipilih.' });
      }
      const member = db
        .prepare("SELECT id, status FROM members WHERE (member_number = ? OR CAST(id AS TEXT) = ?) AND archived_at IS NULL")
        .get(memberIdentifier, memberIdentifier) as { id: number; status: string } | undefined;
      if (!member || member.status !== 'AKTIF') {
        return res.status(400).json({ error: 'Anggota tidak ditemukan atau tidak berstatus AKTIF.' });
      }
      const expiresAt = addDaysIso(new Date().toISOString().slice(0, 10), 7);
      const info = db
        .prepare(
          'INSERT INTO reservations (title_id, member_id, expires_at, notes, created_by) VALUES (?, ?, ?, ?, ?)'
        )
        .run(titleId, member.id, expiresAt, cleanStr(req.body?.notes, 200), req.user!.username);
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  router.patch(
    '/circulation/reservations/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req, res) => {
      const id = Number(req.params.id);
      const status = cleanStr(req.body?.status, 30);
      if (!['MENUNGGU', 'TERSEDIA_DIAMBIL', 'SELESAI', 'DIBATALKAN', 'KEDALUWARSA'].includes(status)) {
        return res.status(400).json({ error: 'Status reservasi tidak valid.' });
      }
      db.prepare('UPDATE reservations SET status = ? WHERE id = ?').run(status, id);
      res.json({ ok: true });
    }
  );

  // Incidents (F-04 Buku Hilang/Rusak)
  router.get('/circulation/incidents', requireAuth, (_req, res) => {
    const items = db
      .prepare(
        `SELECT ci.*, l.loan_code, l.accession_number_snapshot, l.title_snapshot,
           m.member_number, m.full_name as member_name
         FROM circulation_incidents ci
         JOIN loans l ON l.id = ci.loan_id
         JOIN members m ON m.id = ci.member_id
         ORDER BY ci.id DESC`
      )
      .all();
    res.json({ items });
  });

  router.post(
    '/circulation/incidents/:id/resolve',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const resolutionType = cleanStr(req.body?.resolution_type, 30);
      const resolutionNotes = cleanStr(req.body?.resolution_notes, 500);
      const proofNote = cleanStr(req.body?.proof_note, 250);
      const restoreCopyAvailable = Boolean(req.body?.restore_copy_available);

      if (!['GANTI_BUKU_SETARA', 'GANTI_NILAI', 'PERBAIKAN', 'PEMBINAAN'].includes(resolutionType)) {
        return res.status(400).json({ error: 'Jenis penyelesaian tidak valid.' });
      }

      withImmediateTransaction(db, () => {
        const inc = db.prepare('SELECT * FROM circulation_incidents WHERE id = ?').get(id) as
          | { id: number; loan_id: number; copy_id: number }
          | undefined;
        if (!inc) throw new Error('Data kejadian tidak ditemukan.');

        db.prepare(
          `UPDATE circulation_incidents
           SET resolution_type = ?, resolution_notes = ?, proof_note = ?, resolved_at = datetime('now'), status = 'SELESAI'
           WHERE id = ?`
        ).run(resolutionType, resolutionNotes, proofNote, id);

        db.prepare("UPDATE loans SET status = 'SELESAI_GANTI', updated_at = datetime('now') WHERE id = ?").run(inc.loan_id);
        if (restoreCopyAvailable) {
          db.prepare("UPDATE book_copies SET condition = 'BAIK', status = 'TERSEDIA', updated_at = datetime('now') WHERE id = ?").run(
            inc.copy_id
          );
        }

        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'INCIDENT_RESOLVED',
          entityType: 'INCIDENT',
          entityId: id,
          detail: { resolutionType, restoreCopyAvailable },
          ipAddress: getClientIp(req),
        });
      });

      res.json({ ok: true });
    }
  );

  return router;
}
