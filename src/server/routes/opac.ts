import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_LIBRARY_LOGO_URL } from '../../shared/branding.ts';
import { writeAuditLog } from '../audit.ts';
import { type AuthenticatedRequest, cleanStr, getClientIp } from '../security.ts';
import { executeBorrowTransaction } from './circulation.ts';
import { syncSheetsForPublicViewIfNeeded } from '../sheetsSync.ts';

async function maybeSyncPublicOpac(db: DatabaseSync, req: express.Request): Promise<void> {
  const syncParam = String(req.query.sync || '').trim().toLowerCase();
  if (syncParam !== '1' && syncParam !== 'true' && syncParam !== 'force') return;
  const minIntervalMs = syncParam === 'force' ? 0 : 800;
  const syncPromise = syncSheetsForPublicViewIfNeeded(db, minIntervalMs);
  const requestContext = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>)[
    Symbol.for('@vercel/request-context')
  ]?.get?.();
  if (typeof requestContext?.waitUntil === 'function') {
    requestContext.waitUntil(syncPromise);
  }
  await Promise.race([
    syncPromise,
    new Promise<void>((resolve) => setTimeout(resolve, 2500)),
  ]);
}

const PUBLIC_WINDOW_MS = 10 * 60 * 1000;
const PUBLIC_MAX_SUBMISSIONS = 60;
const PUBLIC_MAX_LOOKUPS = 150;
const publicSubmissionsByIp = new Map<string, number[]>();
const publicLookupsByIp = new Map<string, number[]>();

function checkPublicRateLimit(store: Map<string, number[]>, ip: string, maxRequests: number): boolean {
  const now = Date.now();
  const recent = (store.get(ip) || []).filter((ts) => now - ts < PUBLIC_WINDOW_MS);
  if (recent.length >= maxRequests) {
    store.set(ip, recent);
    return false;
  }
  recent.push(now);
  store.set(ip, recent);
  return true;
}

function checkPublicSubmissionRateLimit(ip: string): boolean {
  return checkPublicRateLimit(publicSubmissionsByIp, ip, PUBLIC_MAX_SUBMISSIONS);
}

function checkPublicLookupRateLimit(ip: string): boolean {
  return checkPublicRateLimit(publicLookupsByIp, ip, PUBLIC_MAX_LOOKUPS);
}

function parseSurveyScore(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > 4) return null;
  return num;
}

function normalizeDateInput(value: unknown): string {
  const cleaned = cleanStr(value, 20);
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
  return new Date().toISOString().slice(0, 10);
}

function getPublicSurveySummary(db: DatabaseSync) {
  const agg = db
    .prepare(
      `SELECT
         COUNT(*) as total_responses,
         ROUND(COALESCE(AVG(ease_finding_books), 0), 2) as avg_ease_finding_books,
         ROUND(COALESCE(AVG(staff_friendliness), 0), 2) as avg_staff_friendliness,
         ROUND(COALESCE(AVG(room_comfort), 0), 2) as avg_room_comfort,
         ROUND(COALESCE(AVG(collection_availability), 0), 2) as avg_collection_availability,
         ROUND(COALESCE(AVG((ease_finding_books + staff_friendliness + room_comfort + collection_availability) / 4.0), 0), 2) as overall_avg
       FROM satisfaction_surveys`
    )
    .get() as {
    total_responses: number;
    avg_ease_finding_books: number;
    avg_staff_friendliness: number;
    avg_room_comfort: number;
    avg_collection_availability: number;
    overall_avg: number;
  };

  const roleBreakdown = db
    .prepare(
      `SELECT respondent_role, COUNT(*) as total
       FROM satisfaction_surveys
       GROUP BY respondent_role
       ORDER BY total DESC, respondent_role ASC`
    )
    .all() as Array<{ respondent_role: string; total: number }>;

  return {
    ...agg,
    role_breakdown: roleBreakdown,
  };
}

function getPublicVisitSummary(db: DatabaseSync) {
  const today = new Date().toISOString().slice(0, 10);
  const todayRow = db
    .prepare(
      `SELECT COUNT(*) as entries, COALESCE(SUM(group_count), 0) as visitors
       FROM visits WHERE visit_date = ?`
    )
    .get(today) as { entries: number; visitors: number };

  const totalRow = db
    .prepare(`SELECT COUNT(*) as entries, COALESCE(SUM(group_count), 0) as visitors FROM visits`)
    .get() as { entries: number; visitors: number };

  const purposeBreakdown = db
    .prepare(
      `SELECT purpose, COUNT(*) as entries, COALESCE(SUM(group_count), 0) as total_visitors
       FROM visits
       WHERE purpose != ''
       GROUP BY purpose
       ORDER BY total_visitors DESC, entries DESC
       LIMIT 6`
    )
    .all() as Array<{ purpose: string; entries: number; total_visitors: number }>;

  const dailyRecap = db
    .prepare(
      `SELECT visit_date, COUNT(*) as entries, COALESCE(SUM(group_count), 0) as total_visitors
       FROM visits
       GROUP BY visit_date
       ORDER BY visit_date DESC
       LIMIT 14`
    )
    .all() as Array<{ visit_date: string; entries: number; total_visitors: number }>;

  return {
    today_date: today,
    today_visitors: todayRow.visitors,
    today_entries: todayRow.entries,
    total_visitors: totalRow.visitors,
    total_entries: totalRow.entries,
    purpose_breakdown: purposeBreakdown,
    daily_recap: dailyRecap,
  };
}

export function createOpacRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/opac/profile', async (req, res) => {
    await maybeSyncPublicOpac(db, req);
    const rows = db.prepare('SELECT key, value FROM library_settings').all() as Array<{ key: string; value: string }>;
    const settings: Record<string, string> = {};
    for (const r of rows) settings[r.key] = r.value;

    const categories = db
      .prepare('SELECT id, code, name, ddc_prefix FROM categories WHERE is_active = 1 ORDER BY code ASC')
      .all();
    const racks = db
      .prepare('SELECT id, code, name, location_detail FROM racks WHERE is_active = 1 ORDER BY code ASC')
      .all();
    const classes = db
      .prepare('SELECT id, name, level FROM classes WHERE is_active = 1 ORDER BY name ASC')
      .all();
    const literacyPrograms = db
      .prepare('SELECT id, title, schedule_date FROM literacy_programs ORDER BY schedule_date DESC, id DESC LIMIT 30')
      .all();

    const today = new Date().toISOString().slice(0, 10);
    const stats = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM book_titles WHERE archived_at IS NULL) as total_titles,
           (SELECT COUNT(*) FROM book_copies WHERE archived_at IS NULL AND status != 'DIHAPUS') as total_copies,
           (SELECT COUNT(*) FROM book_copies WHERE archived_at IS NULL AND status = 'TERSEDIA') as available_copies,
           (SELECT COUNT(*) FROM reading_journals) as total_journals,
           (SELECT COUNT(*) FROM satisfaction_surveys) as total_surveys,
           (SELECT COALESCE(SUM(group_count), 0) FROM visits WHERE visit_date = ?) as today_visits,
           (SELECT COALESCE(SUM(group_count), 0) FROM visits) as total_visits`
      )
      .get(today);

    // Only expose public non-sensitive library profile & rules
    res.json({
      profile: {
        nama_perpustakaan: settings.nama_perpustakaan,
        nama_sekolah: settings.nama_sekolah,
        alamat: settings.alamat,
        kepala_sekolah: settings.kepala_sekolah,
        kepala_perpustakaan: settings.kepala_perpustakaan,
        jam_layanan: settings.jam_layanan,
        visi: settings.visi,
        misi: settings.misi,
        tujuan: settings.tujuan,
        logo_data_url: settings.logo_data_url || DEFAULT_LIBRARY_LOGO_URL,
        tata_tertib: settings.tata_tertib,
      },
      categories,
      racks,
      classes,
      literacy_programs: literacyPrograms,
      stats,
      pullSeq: Number(settings.google_sheets_pull_seq || 0),
    });
  });

  router.get('/opac/search', (req, res) => {
    const q = cleanStr(req.query.q, 150);
    const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
    const rackId = req.query.rack_id ? Number(req.query.rack_id) : null;
    const availability = cleanStr(req.query.availability, 20) || 'ALL';
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));
    const offset = (page - 1) * limit;

    const where: string[] = ['t.archived_at IS NULL'];
    const params: Array<string | number> = [];

    if (q) {
      const like = `%${q}%`;
      where.push('(t.title LIKE ? OR t.author LIKE ? OR t.subject LIKE ? OR t.isbn LIKE ? OR t.ddc_class LIKE ?)');
      params.push(like, like, like, like, like);
    }
    if (categoryId) {
      where.push('t.category_id = ?');
      params.push(categoryId);
    }
    if (rackId) {
      where.push('EXISTS (SELECT 1 FROM book_copies bc2 WHERE bc2.title_id = t.id AND bc2.rack_id = ? AND bc2.archived_at IS NULL)');
      params.push(rackId);
    }
    if (availability === 'AVAILABLE') {
      where.push(
        "EXISTS (SELECT 1 FROM book_copies bc3 WHERE bc3.title_id = t.id AND bc3.status = 'TERSEDIA' AND bc3.archived_at IS NULL)"
      );
    }

    const whereSql = where.join(' AND ');

    const totalRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM book_titles t WHERE ${whereSql}`)
      .get(...params) as { cnt: number };

    // Explicitly select ONLY public bibliographic & availability data — zero borrower PII
    const items = db
      .prepare(
        `SELECT
           t.id, t.isbn, t.title, t.author, t.publisher, t.publish_year, t.edition, t.language,
           t.description, t.subject, t.ddc_class, t.cover_url, t.is_reference_only, t.is_demo,
           c.name as category_name,
           (SELECT COUNT(*) FROM book_copies bc WHERE bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status != 'DIHAPUS') as total_copies,
           (SELECT COUNT(*) FROM book_copies bc WHERE bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status = 'TERSEDIA') as available_copies,
           (SELECT GROUP_CONCAT(DISTINCT r.code || ' - ' || r.name)
            FROM book_copies bc
            LEFT JOIN racks r ON r.id = bc.rack_id
            WHERE bc.title_id = t.id AND bc.archived_at IS NULL) as rack_locations
         FROM book_titles t
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE ${whereSql}
         ORDER BY t.title ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    res.json({
      items,
      total: totalRow.cnt,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalRow.cnt / limit)),
    });
  });

  // Publik: Jurnal Membaca / Resensi Buku (Formulir F-07)
  router.get('/opac/journals', (req, res) => {
    const q = cleanStr(req.query.q, 150);
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 12));
    const offset = (page - 1) * limit;

    const where: string[] = ['1=1'];
    const params: Array<string | number> = [];

    if (q) {
      const like = `%${q}%`;
      where.push(
        '(rj.book_title LIKE ? OR rj.book_author LIKE ? OR rj.student_name LIKE ? OR rj.class_name LIKE ? OR rj.summary LIKE ?)'
      );
      params.push(like, like, like, like, like);
    }

    const whereSql = where.join(' AND ');
    const totalRow = db
      .prepare(`SELECT COUNT(*) as cnt FROM reading_journals rj WHERE ${whereSql}`)
      .get(...params) as { cnt: number };

    const items = db
      .prepare(
        `SELECT
           rj.id, rj.program_id, rj.student_name, rj.class_name, rj.journal_date,
           rj.book_title, rj.book_author, rj.summary, rj.key_lesson, rj.recommendation,
           rj.is_demo, rj.created_at, lp.title as program_title
         FROM reading_journals rj
         LEFT JOIN literacy_programs lp ON lp.id = rj.program_id
         WHERE ${whereSql}
         ORDER BY rj.journal_date DESC, rj.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    res.json({
      items,
      total: totalRow.cnt,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalRow.cnt / limit)),
    });
  });

  router.post('/opac/journals', (req, res) => {
    const ip = getClientIp(req);
    if (!checkPublicSubmissionRateLimit(ip)) {
      return res.status(429).json({ error: 'Terlalu banyak kiriman dalam waktu singkat. Coba lagi beberapa menit lagi.' });
    }

    const studentName = cleanStr(req.body?.student_name, 140);
    const bookTitle = cleanStr(req.body?.book_title, 200);
    if (!studentName || !bookTitle) {
      return res.status(400).json({ error: 'Nama pembaca/siswa dan judul buku wajib diisi.' });
    }

    const className = cleanStr(req.body?.class_name, 50);
    const journalDate = normalizeDateInput(req.body?.journal_date);
    const bookAuthor = cleanStr(req.body?.book_author, 150);
    const summary = cleanStr(req.body?.summary, 1000);
    const keyLesson = cleanStr(req.body?.key_lesson, 600);
    const recommendation = cleanStr(req.body?.recommendation, 500);

    let programId: number | null = null;
    if (req.body?.program_id !== undefined && req.body?.program_id !== null && req.body?.program_id !== '') {
      const candidateId = Number(req.body.program_id);
      if (Number.isInteger(candidateId) && candidateId > 0) {
        const prog = db.prepare('SELECT id FROM literacy_programs WHERE id = ?').get(candidateId) as { id: number } | undefined;
        if (prog) programId = prog.id;
      }
    }

    const info = db
      .prepare(
        `INSERT INTO reading_journals (program_id, student_name, class_name, journal_date, book_title, book_author, summary, key_lesson, recommendation)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(programId, studentName, className, journalDate, bookTitle, bookAuthor, summary, keyLesson, recommendation);

    const newId = Number(info.lastInsertRowid);
    writeAuditLog(db, {
      userId: null,
      username: 'pemustaka_publik',
      userRole: 'PENGUNJUNG',
      action: 'PUBLIC_READING_JOURNAL_CREATED',
      entityType: 'LITERACY_JOURNAL',
      entityId: newId,
      detail: { book_title: bookTitle, class_name: className },
      ipAddress: ip,
    });

    const item = db
      .prepare(
        `SELECT
           rj.id, rj.program_id, rj.student_name, rj.class_name, rj.journal_date,
           rj.book_title, rj.book_author, rj.summary, rj.key_lesson, rj.recommendation,
           rj.is_demo, rj.created_at, lp.title as program_title
         FROM reading_journals rj
         LEFT JOIN literacy_programs lp ON lp.id = rj.program_id
         WHERE rj.id = ?`
      )
      .get(newId);

    res.status(201).json({ id: newId, item });
  });

  // Publik: Survei Kepuasan Pemustaka (Formulir F-06)
  router.get('/opac/surveys/summary', async (req, res) => {
    await maybeSyncPublicOpac(db, req);
    res.json(getPublicSurveySummary(db));
  });

  router.post('/opac/surveys', (req, res) => {
    const ip = getClientIp(req);
    if (!checkPublicSubmissionRateLimit(ip)) {
      return res.status(429).json({ error: 'Terlalu banyak kiriman dalam waktu singkat. Coba lagi beberapa menit lagi.' });
    }

    const ease = parseSurveyScore(req.body?.ease_finding_books);
    const friendliness = parseSurveyScore(req.body?.staff_friendliness);
    const comfort = parseSurveyScore(req.body?.room_comfort);
    const availability = parseSurveyScore(req.body?.collection_availability);

    if (ease === null || friendliness === null || comfort === null || availability === null) {
      return res.status(400).json({ error: 'Semua 4 aspek penilaian wajib diisi dengan skala 1 sampai 4.' });
    }

    const respondentRole = cleanStr(req.body?.respondent_role, 50) || 'Siswa';
    const surveyDate = normalizeDateInput(req.body?.survey_date);
    const suggestion = cleanStr(req.body?.suggestion, 600);

    const info = db
      .prepare(
        `INSERT INTO satisfaction_surveys (survey_date, respondent_role, ease_finding_books, staff_friendliness, room_comfort, collection_availability, suggestion)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(surveyDate, respondentRole, ease, friendliness, comfort, availability, suggestion);

    const newId = Number(info.lastInsertRowid);
    writeAuditLog(db, {
      userId: null,
      username: 'pemustaka_publik',
      userRole: 'PENGUNJUNG',
      action: 'PUBLIC_SURVEY_CREATED',
      entityType: 'SURVEY',
      entityId: newId,
      detail: { respondent_role: respondentRole },
      ipAddress: ip,
    });

    res.status(201).json({
      id: newId,
      summary: getPublicSurveySummary(db),
    });
  });

  // Publik: Catat Kunjungan Perpustakaan (SOP-06) tanpa wajib login admin
  router.get('/opac/visits/summary', (_req, res) => {
    res.json(getPublicVisitSummary(db));
  });

  router.post('/opac/visits', (req: AuthenticatedRequest, res) => {
    const ip = getClientIp(req);
    if (!checkPublicSubmissionRateLimit(ip)) {
      return res.status(429).json({ error: 'Terlalu banyak kiriman dalam waktu singkat. Coba lagi beberapa menit lagi.' });
    }

    const rawVisitType = cleanStr(req.body?.visit_type, 20).toUpperCase();
    const visitType: 'INDIVIDU' | 'ROMBONGAN' = rawVisitType === 'ROMBONGAN' ? 'ROMBONGAN' : 'INDIVIDU';
    const memberNumber = cleanStr(req.body?.member_number, 60);
    const now = new Date();
    const visitDate = normalizeDateInput(req.body?.visit_date);
    const rawTime = cleanStr(req.body?.visit_time, 10);
    const visitTime = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : now.toTimeString().slice(0, 5);
    const purpose = cleanStr(req.body?.purpose, 200) || 'Membaca & Mencari Referensi';
    let visitorName = cleanStr(req.body?.visitor_name, 140);
    const rawGender = cleanStr(req.body?.gender, 10).toUpperCase();
    let gender: '' | 'L' | 'P' = rawGender === 'L' || rawGender === 'P' ? rawGender : '';
    let classId: number | null =
      req.body?.class_id !== undefined && req.body?.class_id !== null && req.body?.class_id !== ''
        ? Number(req.body.class_id)
        : null;
    if (classId !== null && (!Number.isInteger(classId) || classId <= 0)) {
      classId = null;
    }
    let classNameSnapshot = cleanStr(req.body?.class_name, 50);
    let memberId: number | null = null;

    if (visitType === 'INDIVIDU' && memberNumber) {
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
    } else if (classId) {
      const c = db.prepare('SELECT id, name FROM classes WHERE id = ? AND is_active = 1').get(classId) as
        | { id: number; name: string }
        | undefined;
      if (c) {
        classNameSnapshot = c.name;
      } else {
        classId = null;
      }
    }

    if (!visitorName && visitType === 'ROMBONGAN') {
      visitorName = `Rombongan ${classNameSnapshot || 'Kelas'}`;
    }
    if (!visitorName) {
      return res.status(400).json({ error: 'Nama pengunjung atau nomor anggota wajib diisi.' });
    }

    const groupCount =
      visitType === 'ROMBONGAN'
        ? Math.min(500, Math.max(1, Math.trunc(Number(req.body?.group_count) || 1)))
        : 1;
    const recordedBy = req.user ? req.user.full_name : 'Layanan Mandiri Publik';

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
        visitType === 'INDIVIDU' ? memberNumber : '',
        visitorName,
        visitType === 'INDIVIDU' ? gender : '',
        classId,
        classNameSnapshot,
        groupCount,
        purpose,
        recordedBy
      );

    const newId = Number(info.lastInsertRowid);
    writeAuditLog(db, {
      userId: req.user ? req.user.id : null,
      username: req.user ? req.user.username : 'pemustaka_publik',
      userRole: req.user ? req.user.role : 'PENGUNJUNG',
      action: 'PUBLIC_VISIT_RECORDED',
      entityType: 'VISIT',
      entityId: newId,
      detail: { visitType, groupCount, classNameSnapshot, purpose },
      ipAddress: ip,
    });

    res.status(201).json({
      id: newId,
      visit: {
        id: newId,
        visit_date: visitDate,
        visit_time: visitTime,
        visit_type: visitType,
        visitor_name: visitorName,
        class_name_snapshot: classNameSnapshot,
        group_count: groupCount,
        purpose,
      },
      summary: getPublicVisitSummary(db),
    });
  });

  // Publik: Daftar eksemplar tersedia untuk judul tertentu (Detail OPAC -> Pinjam)
  router.get('/opac/titles/:titleId/copies', (req, res) => {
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
  });

  // Publik: Pencarian peminjam minimal 3 huruf untuk peminjaman langsung dari Katalog Publik
  router.get('/opac/borrower-lookup', (req, res) => {
    const ip = getClientIp(req);
    if (!checkPublicLookupRateLimit(ip)) {
      return res.status(429).json({ error: 'Terlalu banyak pencarian dalam waktu singkat. Coba lagi sebentar lagi.' });
    }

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
         LIMIT 12`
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
  });

  // Publik: Peminjaman langsung dari Katalog Publik tanpa wajib login admin/petugas
  router.post('/opac/borrow', (req: AuthenticatedRequest, res) => {
    const ip = getClientIp(req);
    if (!checkPublicSubmissionRateLimit(ip)) {
      return res.status(429).json({ error: 'Terlalu banyak transaksi dalam waktu singkat. Coba lagi beberapa menit lagi.' });
    }

    const memberIdentifier = cleanStr(req.body?.member_number || req.body?.member_id, 60);
    const copyIdentifier = cleanStr(req.body?.accession_number || req.body?.copy_id, 60);
    const notes = cleanStr(req.body?.notes, 250);

    if (!memberIdentifier || !copyIdentifier) {
      return res.status(400).json({ error: 'Nomor anggota dan nomor induk eksemplar wajib diisi.' });
    }

    const today = new Date().toISOString().slice(0, 10);

    try {
      const created = executeBorrowTransaction(db, {
        memberIdentifier,
        copyIdentifier,
        loanDate: today,
        notes: notes || 'Dipinjam melalui Katalog Publik (OPAC)',
        actor: req.user
          ? {
              userId: req.user.id,
              username: req.user.username,
              userRole: req.user.role,
              fullName: req.user.full_name,
              ipAddress: ip,
            }
          : {
              userId: null,
              username: 'pemustaka_opac',
              userRole: 'PENGUNJUNG',
              fullName: 'Layanan Mandiri OPAC',
              ipAddress: ip,
            },
        source: 'opac_public',
      });

      res.status(201).json({ loan: created });
    } catch (err) {
      const code = (err as { statusCode?: number }).statusCode || 400;
      res.status(code).json({ error: err instanceof Error ? err.message : 'Gagal memproses peminjaman.' });
    }
  });

  return router;
}
