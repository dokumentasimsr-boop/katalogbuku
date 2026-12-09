import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { writeAuditLog } from '../audit.ts';
import { type AuthenticatedRequest, cleanStr, getClientIp, requireAuth, requireRoles } from '../security.ts';

interface AcademicYearRow {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
  is_active: number;
}

function resolveAcademicYearScope(db: DatabaseSync, requestedId?: number): {
  activeAcademicYear: AcademicYearRow;
  selectedAcademicYear: AcademicYearRow;
  academicYears: AcademicYearRow[];
} {
  const academicYears = db
    .prepare('SELECT id, name, start_date, end_date, is_active FROM academic_years ORDER BY is_active DESC, start_date DESC, id DESC')
    .all() as unknown as AcademicYearRow[];
  const activeAcademicYear =
    academicYears.find((y) => Number(y.is_active) === 1) ||
    academicYears[0] || {
      id: 0,
      name: '2026/2027',
      start_date: '2026-07-01',
      end_date: '2027-06-30',
      is_active: 1,
    };
  const selectedAcademicYear =
    (requestedId ? academicYears.find((y) => y.id === requestedId) : undefined) || activeAcademicYear;
  return { activeAcademicYear, selectedAcademicYear, academicYears };
}

export function createReportsRouter(db: DatabaseSync) {
  const router = express.Router();

  // Module A: Live Dashboard KPIs & Charts — 100% consistent with SQLite database & active academic year
  router.get('/dashboard', requireAuth, (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const requestedYearId = Number(req.query.academic_year_id || 0) || undefined;
    const { activeAcademicYear, selectedAcademicYear, academicYears } = resolveAcademicYearScope(db, requestedYearId);
    const startDate = cleanStr(req.query.start_date, 20) || selectedAcademicYear.start_date;
    const endDate = cleanStr(req.query.end_date, 20) || selectedAcademicYear.end_date;

    const kpis = {
      total_titles: (db.prepare('SELECT COUNT(*) as cnt FROM book_titles WHERE archived_at IS NULL').get() as { cnt: number }).cnt,
      total_copies: (
        db.prepare("SELECT COUNT(*) as cnt FROM book_copies WHERE archived_at IS NULL AND status != 'DIHAPUS'").get() as { cnt: number }
      ).cnt,
      available_copies: (
        db.prepare("SELECT COUNT(*) as cnt FROM book_copies WHERE archived_at IS NULL AND status = 'TERSEDIA'").get() as { cnt: number }
      ).cnt,
      borrowed_copies: (
        db.prepare("SELECT COUNT(*) as cnt FROM loans WHERE status IN ('DIPINJAM','TERLAMBAT')").get() as { cnt: number }
      ).cnt,
      damaged_or_lost_copies: (
        db
          .prepare("SELECT COUNT(*) as cnt FROM book_copies WHERE archived_at IS NULL AND status IN ('RUSAK','HILANG','PERBAIKAN')")
          .get() as { cnt: number }
      ).cnt,
      active_members: (
        db.prepare("SELECT COUNT(*) as cnt FROM members WHERE archived_at IS NULL AND status = 'AKTIF'").get() as { cnt: number }
      ).cnt,
      visits_period: (
        db
          .prepare('SELECT COALESCE(SUM(group_count), 0) as cnt FROM visits WHERE visit_date BETWEEN ? AND ?')
          .get(startDate, endDate) as { cnt: number }
      ).cnt,
      loans_period: (
        db.prepare('SELECT COUNT(*) as cnt FROM loans WHERE loan_date BETWEEN ? AND ?').get(startDate, endDate) as { cnt: number }
      ).cnt,
      overdue_loans: (
        db
          .prepare("SELECT COUNT(*) as cnt FROM loans WHERE status IN ('DIPINJAM','TERLAMBAT') AND due_date < ?")
          .get(today) as { cnt: number }
      ).cnt,
    };

    const collectionByCategory = db
      .prepare(
        `SELECT COALESCE(c.name, 'Tanpa Kategori') as category,
           COUNT(DISTINCT t.id) as title_count,
           COUNT(bc.id) as copy_count,
           COALESCE(SUM(CASE WHEN bc.status = 'TERSEDIA' THEN 1 ELSE 0 END), 0) as available_count,
           COALESCE((
             SELECT COUNT(*)
             FROM loans l
             JOIN book_copies bc2 ON bc2.id = l.copy_id
             JOIN book_titles t2 ON t2.id = bc2.title_id
             WHERE l.status IN ('DIPINJAM', 'TERLAMBAT')
               AND bc2.archived_at IS NULL
               AND t2.archived_at IS NULL
               AND COALESCE(t2.category_id, -1) = COALESCE(c.id, -1)
           ), 0) as borrowed_count
         FROM book_titles t
         LEFT JOIN categories c ON c.id = t.category_id
         LEFT JOIN book_copies bc ON bc.title_id = t.id AND bc.archived_at IS NULL AND bc.status != 'DIHAPUS'
         WHERE t.archived_at IS NULL
         GROUP BY c.id, c.name
         ORDER BY copy_count DESC`
      )
      .all();

    const circulationTrend = db
      .prepare(
        `SELECT date, loans_count FROM (
           SELECT loan_date as date, COUNT(*) as loans_count
           FROM loans
           WHERE loan_date BETWEEN ? AND ?
           GROUP BY loan_date
           ORDER BY loan_date DESC
           LIMIT 31
         ) ORDER BY date ASC`
      )
      .all(startDate, endDate);

    const visitTrend = db
      .prepare(
        `SELECT date, visitors_count FROM (
           SELECT visit_date as date, COALESCE(SUM(group_count), 0) as visitors_count
           FROM visits
           WHERE visit_date BETWEEN ? AND ?
           GROUP BY visit_date
           ORDER BY visit_date DESC
           LIMIT 31
         ) ORDER BY date ASC`
      )
      .all(startDate, endDate);

    const recentOverdue = db
      .prepare(
        `SELECT id, loan_code, member_number_snapshot, member_name_snapshot, accession_number_snapshot, title_snapshot, loan_date, due_date
         FROM loans
         WHERE status IN ('DIPINJAM','TERLAMBAT') AND due_date < ?
         ORDER BY due_date ASC
         LIMIT 10`
      )
      .all(today);

    res.json({
      period: { startDate, endDate },
      activeAcademicYear,
      selectedAcademicYear,
      academicYears,
      kpis,
      collectionByCategory,
      circulationTrend,
      visitTrend,
      recentOverdue,
    });
  });

  // Module J: Full Aggregated Reports (mengacu pada Tahun Pelajaran aktif atau periode terpilih)
  router.get('/reports/summary', requireAuth, (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const requestedYearId = Number(req.query.academic_year_id || 0) || undefined;
    const { activeAcademicYear, selectedAcademicYear, academicYears } = resolveAcademicYearScope(db, requestedYearId);
    const startDate = cleanStr(req.query.start_date, 20) || selectedAcademicYear.start_date;
    const endDate = cleanStr(req.query.end_date, 20) || selectedAcademicYear.end_date;

    const collectionByCategoryAndCondition = db
      .prepare(
        `SELECT COALESCE(c.name, 'Lainnya') as category,
           COUNT(bc.id) as total_copies,
           SUM(CASE WHEN bc.condition = 'BAIK' THEN 1 ELSE 0 END) as baik,
           SUM(CASE WHEN bc.condition = 'RUSAK_RINGAN' THEN 1 ELSE 0 END) as rusak_ringan,
           SUM(CASE WHEN bc.condition = 'RUSAK_BERAT' THEN 1 ELSE 0 END) as rusak_berat,
           SUM(CASE WHEN bc.condition = 'HILANG' THEN 1 ELSE 0 END) as hilang
         FROM book_copies bc
         JOIN book_titles t ON t.id = bc.title_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE bc.archived_at IS NULL AND bc.status != 'DIHAPUS' AND t.archived_at IS NULL
         GROUP BY c.id, c.name
         ORDER BY total_copies DESC`
      )
      .all();

    const circulationSummary = db
      .prepare(
        `SELECT
           COUNT(*) as total_loans,
           SUM(CASE WHEN status = 'KEMBALI' THEN 1 ELSE 0 END) as returned,
           SUM(CASE WHEN status IN ('DIPINJAM','TERLAMBAT') THEN 1 ELSE 0 END) as active,
           SUM(CASE WHEN status IN ('DIPINJAM','TERLAMBAT') AND due_date < ? THEN 1 ELSE 0 END) as currently_overdue,
           SUM(CASE WHEN status IN ('KEMBALI','SELESAI_GANTI') AND overdue_days = 0 THEN 1 ELSE 0 END) as returned_on_time,
           SUM(CASE WHEN status IN ('HILANG','RUSAK') THEN 1 ELSE 0 END) as incident_cases
         FROM loans
         WHERE loan_date BETWEEN ? AND ?`
      )
      .get(today, startDate, endDate);

    const popularBooks = db
      .prepare(
        `SELECT t.id, t.title, t.author, t.ddc_class, COUNT(l.id) as borrow_count
         FROM loans l
         JOIN book_copies bc ON bc.id = l.copy_id
         JOIN book_titles t ON t.id = bc.title_id
         WHERE l.loan_date BETWEEN ? AND ?
         GROUP BY t.id, t.title, t.author, t.ddc_class
         ORDER BY borrow_count DESC
         LIMIT 15`
      )
      .all(startDate, endDate);

    const overdueList = db
      .prepare(
        `SELECT l.loan_code, l.member_number_snapshot, l.member_name_snapshot, l.accession_number_snapshot,
           l.title_snapshot, l.loan_date, l.due_date,
           CAST(julianday(?) - julianday(l.due_date) AS INTEGER) as late_days
         FROM loans l
         WHERE l.status IN ('DIPINJAM','TERLAMBAT') AND l.due_date < ? AND l.loan_date <= ?
         ORDER BY late_days DESC`
      )
      .all(today, today, endDate);

    const membersByClass = db
      .prepare(
        `SELECT COALESCE(c.name, 'Tanpa Kelas') as class_name, mt.name as member_type,
           COUNT(m.id) as total_members,
           SUM(CASE WHEN m.status = 'AKTIF' THEN 1 ELSE 0 END) as active_members,
           SUM(CASE WHEN m.gender = 'L' THEN 1 ELSE 0 END) as male_count,
           SUM(CASE WHEN m.gender = 'P' THEN 1 ELSE 0 END) as female_count
         FROM members m
         JOIN member_types mt ON mt.id = m.member_type_id
         LEFT JOIN classes c ON c.id = m.class_id
         WHERE m.archived_at IS NULL
         GROUP BY c.name, mt.name
         ORDER BY c.name ASC`
      )
      .all();

    const visitsByClass = db
      .prepare(
        `SELECT COALESCE(NULLIF(class_name_snapshot, ''), 'Umum / Lainnya') as class_name,
           COUNT(*) as visit_entries,
           COALESCE(SUM(group_count), 0) as total_visitors
         FROM visits
         WHERE visit_date BETWEEN ? AND ?
         GROUP BY class_name
         ORDER BY total_visitors DESC`
      )
      .all(startDate, endDate);

    // 1. Laporan Pengunjung Putra & Putri
    const visitsByGenderRaw = db
      .prepare(
        `SELECT
           COUNT(*) as total_entries,
           COALESCE(SUM(v.group_count), 0) as total_visitors,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') = 'L' THEN v.group_count ELSE 0 END), 0) as putra_visitors,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') = 'L' THEN 1 ELSE 0 END), 0) as putra_entries,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') = 'P' THEN v.group_count ELSE 0 END), 0) as putri_visitors,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') = 'P' THEN 1 ELSE 0 END), 0) as putri_entries,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') NOT IN ('L','P') THEN v.group_count ELSE 0 END), 0) as unclassified_visitors,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') NOT IN ('L','P') THEN 1 ELSE 0 END), 0) as unclassified_entries,
           COALESCE(SUM(CASE WHEN v.visit_type = 'INDIVIDU' THEN v.group_count ELSE 0 END), 0) as individu_visitors,
           COALESCE(SUM(CASE WHEN v.visit_type = 'ROMBONGAN' THEN v.group_count ELSE 0 END), 0) as rombongan_visitors
         FROM visits v
         LEFT JOIN members m ON m.id = v.member_id
         LEFT JOIN members m_snap ON m_snap.member_number = v.member_number_snapshot AND v.member_number_snapshot != ''
         WHERE v.visit_date BETWEEN ? AND ?`
      )
      .get(startDate, endDate) as {
      total_entries: number;
      total_visitors: number;
      putra_visitors: number;
      putra_entries: number;
      putri_visitors: number;
      putri_entries: number;
      unclassified_visitors: number;
      unclassified_entries: number;
      individu_visitors: number;
      rombongan_visitors: number;
    };

    const visitsGenderByClass = db
      .prepare(
        `SELECT
           COALESCE(NULLIF(v.class_name_snapshot, ''), NULLIF(c.name, ''), 'Umum / Lainnya') as class_name,
           COUNT(*) as visit_entries,
           COALESCE(SUM(v.group_count), 0) as total_visitors,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') = 'L' THEN v.group_count ELSE 0 END), 0) as putra,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') = 'P' THEN v.group_count ELSE 0 END), 0) as putri,
           COALESCE(SUM(CASE WHEN COALESCE(NULLIF(v.gender, ''), NULLIF(m.gender, ''), NULLIF(m_snap.gender, ''), '') NOT IN ('L','P') THEN v.group_count ELSE 0 END), 0) as belum_tercatat
         FROM visits v
         LEFT JOIN members m ON m.id = v.member_id
         LEFT JOIN members m_snap ON m_snap.member_number = v.member_number_snapshot AND v.member_number_snapshot != ''
         LEFT JOIN classes c ON c.id = COALESCE(v.class_id, m.class_id, m_snap.class_id)
         WHERE v.visit_date BETWEEN ? AND ?
         GROUP BY class_name
         ORDER BY total_visitors DESC, class_name ASC`
      )
      .all(startDate, endDate);

    const membersByGender = db
      .prepare(
        `SELECT
           COUNT(*) as total,
           COALESCE(SUM(CASE WHEN gender = 'L' THEN 1 ELSE 0 END), 0) as putra,
           COALESCE(SUM(CASE WHEN gender = 'P' THEN 1 ELSE 0 END), 0) as putri,
           COALESCE(SUM(CASE WHEN gender NOT IN ('L','P') THEN 1 ELSE 0 END), 0) as belum_tercatat
         FROM members
         WHERE archived_at IS NULL`
      )
      .get() as { total: number; putra: number; putri: number; belum_tercatat: number };

    // 2. Pengunjung Teraktif beserta jumlah buku yang telah dipinjam
    const visitorStatsRows = db
      .prepare(
        `SELECT
           CASE
             WHEN COALESCE(v.member_id, m_snap.id) IS NOT NULL THEN 'M:' || COALESCE(v.member_id, m_snap.id)
             ELSE 'G:' || LOWER(TRIM(v.visitor_name)) || '|' || COALESCE(NULLIF(v.class_name_snapshot, ''), '')
           END as visitor_key,
           MAX(COALESCE(v.member_id, m_snap.id)) as member_id,
           COALESCE(MAX(NULLIF(m.full_name, '')), MAX(NULLIF(m_snap.full_name, '')), MAX(v.visitor_name)) as visitor_name,
           COALESCE(MAX(NULLIF(m.member_number, '')), MAX(NULLIF(m_snap.member_number, '')), MAX(v.member_number_snapshot), '') as member_number,
           COALESCE(MAX(NULLIF(v.gender, '')), MAX(NULLIF(m.gender, '')), MAX(NULLIF(m_snap.gender, '')), '') as gender,
           COALESCE(MAX(NULLIF(v.class_name_snapshot, '')), MAX(NULLIF(c.name, '')), 'Umum / Non-Anggota') as class_name,
           COUNT(*) as visit_count,
           MAX(v.visit_date) as last_visit_date
         FROM visits v
         LEFT JOIN members m ON m.id = v.member_id
         LEFT JOIN members m_snap ON m_snap.member_number = v.member_number_snapshot AND v.member_number_snapshot != ''
         LEFT JOIN classes c ON c.id = COALESCE(v.class_id, m.class_id, m_snap.class_id)
         WHERE v.visit_date BETWEEN ? AND ? AND v.visit_type = 'INDIVIDU'
         GROUP BY visitor_key`
      )
      .all(startDate, endDate) as Array<{
      visitor_key: string;
      member_id: number | null;
      visitor_name: string;
      member_number: string;
      gender: string;
      class_name: string;
      visit_count: number;
      last_visit_date: string;
    }>;

    const loanCountsByMemberPeriod = new Map<number, { periodCount: number; returnedPeriod: number }>();
    for (const row of db
      .prepare(
        `SELECT member_id,
           COUNT(*) as period_count,
           SUM(CASE WHEN status = 'KEMBALI' THEN 1 ELSE 0 END) as returned_period
         FROM loans
         WHERE loan_date BETWEEN ? AND ?
         GROUP BY member_id`
      )
      .all(startDate, endDate) as Array<{ member_id: number; period_count: number; returned_period: number }>) {
      loanCountsByMemberPeriod.set(row.member_id, {
        periodCount: Number(row.period_count || 0),
        returnedPeriod: Number(row.returned_period || 0),
      });
    }

    const loanCountsByMemberTotal = new Map<number, number>();
    for (const row of db
      .prepare('SELECT member_id, COUNT(*) as total_count FROM loans GROUP BY member_id')
      .all() as Array<{ member_id: number; total_count: number }>) {
      loanCountsByMemberTotal.set(row.member_id, Number(row.total_count || 0));
    }

    const topVisitorsWithLoans = visitorStatsRows
      .map((v) => {
        const periodLoans = v.member_id ? loanCountsByMemberPeriod.get(v.member_id) : undefined;
        const totalLoans = v.member_id ? loanCountsByMemberTotal.get(v.member_id) || 0 : 0;
        return {
          visitor_key: v.visitor_key,
          member_id: v.member_id,
          visitor_name: v.visitor_name,
          member_number: v.member_number,
          gender: v.gender,
          class_name: v.class_name,
          visit_count: Number(v.visit_count || 0),
          last_visit_date: v.last_visit_date,
          books_borrowed_period: periodLoans?.periodCount || 0,
          books_returned_period: periodLoans?.returnedPeriod || 0,
          books_borrowed_total: totalLoans,
        };
      })
      .sort((a, b) => {
        if (b.visit_count !== a.visit_count) return b.visit_count - a.visit_count;
        if (b.books_borrowed_period !== a.books_borrowed_period) return b.books_borrowed_period - a.books_borrowed_period;
        if (b.books_borrowed_total !== a.books_borrowed_total) return b.books_borrowed_total - a.books_borrowed_total;
        return a.visitor_name.localeCompare(b.visitor_name, 'id');
      })
      .slice(0, 50);

    // 3. Rekap buku-buku yang telah dibaca oleh setiap pemustaka (gabungan Sirkulasi + Jurnal Membaca F-07)
    type ReaderBookItem = {
      title: string;
      author: string;
      date: string;
      source: 'PEMINJAMAN' | 'JURNAL_MEMBACA';
      status: string;
    };
    type ReaderRecapAcc = {
      key: string;
      reader_name: string;
      member_number: string;
      gender: string;
      class_name: string;
      borrowed_count: number;
      journal_count: number;
      books: ReaderBookItem[];
      uniqueTitles: Set<string>;
    };

    const readerMap = new Map<string, ReaderRecapAcc>();
    const memberNameIndex = new Map<
      string,
      { id: number; member_number: string; full_name: string; gender: string; class_name: string }
    >();
    const allActiveMembers = db
      .prepare(
        `SELECT m.id, m.member_number, m.full_name, m.gender, COALESCE(c.name, mt.name, '') as class_name
         FROM members m
         JOIN member_types mt ON mt.id = m.member_type_id
         LEFT JOIN classes c ON c.id = m.class_id
         WHERE m.archived_at IS NULL`
      )
      .all() as Array<{ id: number; member_number: string; full_name: string; gender: string; class_name: string }>;

    for (const m of allActiveMembers) {
      const normalized = m.full_name.trim().toLowerCase();
      if (normalized && !memberNameIndex.has(normalized)) {
        memberNameIndex.set(normalized, m);
      }
    }

    const ensureReaderEntry = (
      key: string,
      info: { reader_name: string; member_number: string; gender: string; class_name: string }
    ): ReaderRecapAcc => {
      let existing = readerMap.get(key);
      if (!existing) {
        existing = {
          key,
          reader_name: info.reader_name,
          member_number: info.member_number,
          gender: info.gender,
          class_name: info.class_name || 'Umum',
          borrowed_count: 0,
          journal_count: 0,
          books: [],
          uniqueTitles: new Set<string>(),
        };
        readerMap.set(key, existing);
      } else {
        if (!existing.gender && info.gender) existing.gender = info.gender;
        if ((!existing.class_name || existing.class_name === 'Umum') && info.class_name) existing.class_name = info.class_name;
        if (!existing.member_number && info.member_number) existing.member_number = info.member_number;
      }
      return existing;
    };

    const periodLoans = db
      .prepare(
        `SELECT l.member_id, l.loan_date, l.status,
           COALESCE(NULLIF(l.title_snapshot, ''), bt.title, 'Judul Tidak Tercatat') as book_title,
           COALESCE(bt.author, '') as book_author,
           COALESCE(NULLIF(m.full_name, ''), l.member_name_snapshot) as reader_name,
           COALESCE(NULLIF(m.member_number, ''), l.member_number_snapshot) as member_number,
           COALESCE(m.gender, '') as gender,
           COALESCE(c.name, mt.name, 'Umum') as class_name
         FROM loans l
         LEFT JOIN members m ON m.id = l.member_id
         LEFT JOIN member_types mt ON mt.id = m.member_type_id
         LEFT JOIN classes c ON c.id = m.class_id
         LEFT JOIN book_copies bc ON bc.id = l.copy_id
         LEFT JOIN book_titles bt ON bt.id = bc.title_id
         WHERE l.loan_date BETWEEN ? AND ?
         ORDER BY l.loan_date DESC, l.id DESC`
      )
      .all(startDate, endDate) as Array<{
      member_id: number;
      loan_date: string;
      status: string;
      book_title: string;
      book_author: string;
      reader_name: string;
      member_number: string;
      gender: string;
      class_name: string;
    }>;

    for (const loan of periodLoans) {
      const key = `M:${loan.member_id}`;
      const acc = ensureReaderEntry(key, {
        reader_name: loan.reader_name,
        member_number: loan.member_number,
        gender: loan.gender,
        class_name: loan.class_name,
      });
      acc.borrowed_count += 1;
      acc.books.push({
        title: loan.book_title,
        author: loan.book_author,
        date: loan.loan_date,
        source: 'PEMINJAMAN',
        status: loan.status,
      });
      const normTitle = loan.book_title.trim().toLowerCase();
      if (normTitle) acc.uniqueTitles.add(normTitle);
    }

    const periodJournals = db
      .prepare(
        `SELECT student_name, class_name, journal_date, book_title, book_author
         FROM reading_journals
         WHERE journal_date BETWEEN ? AND ?
         ORDER BY journal_date DESC, id DESC`
      )
      .all(startDate, endDate) as Array<{
      student_name: string;
      class_name: string;
      journal_date: string;
      book_title: string;
      book_author: string;
    }>;

    for (const journal of periodJournals) {
      const matchedMember = memberNameIndex.get(journal.student_name.trim().toLowerCase());
      const key = matchedMember
        ? `M:${matchedMember.id}`
        : `G:${journal.student_name.trim().toLowerCase()}|${journal.class_name.trim().toLowerCase()}`;
      const acc = ensureReaderEntry(key, {
        reader_name: matchedMember ? matchedMember.full_name : journal.student_name,
        member_number: matchedMember ? matchedMember.member_number : '',
        gender: matchedMember ? matchedMember.gender : '',
        class_name: matchedMember?.class_name || journal.class_name || 'Umum',
      });
      acc.journal_count += 1;
      acc.books.push({
        title: journal.book_title,
        author: journal.book_author || '',
        date: journal.journal_date,
        source: 'JURNAL_MEMBACA',
        status: 'RESENSI',
      });
      const normTitle = journal.book_title.trim().toLowerCase();
      if (normTitle) acc.uniqueTitles.add(normTitle);
    }

    const readerBooksRecap = Array.from(readerMap.values())
      .map((item) => ({
        key: item.key,
        reader_name: item.reader_name,
        member_number: item.member_number,
        gender: item.gender,
        class_name: item.class_name,
        borrowed_count: item.borrowed_count,
        journal_count: item.journal_count,
        unique_titles_count: item.uniqueTitles.size,
        books: item.books.sort((a, b) => b.date.localeCompare(a.date)),
      }))
      .sort((a, b) => {
        const totalA = a.borrowed_count + a.journal_count;
        const totalB = b.borrowed_count + b.journal_count;
        if (totalB !== totalA) return totalB - totalA;
        if (b.unique_titles_count !== a.unique_titles_count) return b.unique_titles_count - a.unique_titles_count;
        return a.reader_name.localeCompare(b.reader_name, 'id');
      });

    // 4. Rekap Keuangan Perpustakaan (Denda + Saldo Periode Sebelumnya + Pemasukan/Pengeluaran Manual)
    const openingSetting = db
      .prepare("SELECT value FROM library_settings WHERE key = 'finance_opening_balance'")
      .get() as { value: string } | undefined;
    const baseOpeningBalance = Number.isFinite(Number(openingSetting?.value))
      ? Math.trunc(Number(openingSetting?.value))
      : 0;

    const priorFinesIncome = (
      db
        .prepare(
          `SELECT COALESCE(SUM(fine_amount), 0) as total
           FROM loans
           WHERE fine_amount > 0 AND COALESCE(NULLIF(return_date, ''), loan_date) < ?`
        )
        .get(startDate) as { total: number }
    ).total;

    const priorManualIncome = (
      db
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as total
           FROM library_finance_entries
           WHERE entry_type = 'PEMASUKAN' AND entry_date < ?`
        )
        .get(startDate) as { total: number }
    ).total;

    const priorManualExpense = (
      db
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) as total
           FROM library_finance_entries
           WHERE entry_type = 'PENGELUARAN' AND entry_date < ?`
        )
        .get(startDate) as { total: number }
    ).total;

    const openingBalance = baseOpeningBalance + Number(priorFinesIncome) + Number(priorManualIncome) - Number(priorManualExpense);

    const fineTransactions = db
      .prepare(
        `SELECT id, loan_code,
           COALESCE(NULLIF(return_date, ''), loan_date) as tx_date,
           member_number_snapshot, member_name_snapshot, title_snapshot, overdue_days, fine_amount
         FROM loans
         WHERE fine_amount > 0 AND COALESCE(NULLIF(return_date, ''), loan_date) BETWEEN ? AND ?
         ORDER BY tx_date DESC, id DESC`
      )
      .all(startDate, endDate) as Array<{
      id: number;
      loan_code: string;
      tx_date: string;
      member_number_snapshot: string;
      member_name_snapshot: string;
      title_snapshot: string;
      overdue_days: number;
      fine_amount: number;
    }>;

    const manualEntries = db
      .prepare(
        `SELECT id, entry_date, entry_type, category, description, amount, reference_note, recorded_by, created_at
         FROM library_finance_entries
         WHERE entry_date BETWEEN ? AND ?
         ORDER BY entry_date DESC, id DESC`
      )
      .all(startDate, endDate) as Array<{
      id: number;
      entry_date: string;
      entry_type: 'PEMASUKAN' | 'PENGELUARAN';
      category: string;
      description: string;
      amount: number;
      reference_note: string;
      recorded_by: string;
      created_at: string;
    }>;

    const periodFinesIncome = fineTransactions.reduce((sum, f) => sum + Number(f.fine_amount || 0), 0);
    const periodManualIncome = manualEntries
      .filter((e) => e.entry_type === 'PEMASUKAN')
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const periodManualExpense = manualEntries
      .filter((e) => e.entry_type === 'PENGELUARAN')
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);

    const totalIncomePeriod = periodFinesIncome + periodManualIncome;
    const totalExpensePeriod = periodManualExpense;
    const endingBalance = openingBalance + totalIncomePeriod - totalExpensePeriod;

    const financeLedger = [
      ...fineTransactions.map((f) => ({
        id: `fine-${f.id}`,
        source: 'DENDA' as const,
        date: f.tx_date,
        entry_type: 'PEMASUKAN' as const,
        category: 'Denda Keterlambatan',
        description: `${f.member_name_snapshot} · ${f.title_snapshot} (Telat ${f.overdue_days} hari)`,
        amount: Number(f.fine_amount || 0),
        reference_note: f.loan_code,
        recorded_by: 'Sistem Sirkulasi',
        manual_entry_id: null as number | null,
      })),
      ...manualEntries.map((m) => ({
        id: `manual-${m.id}`,
        source: 'MANUAL' as const,
        date: m.entry_date,
        entry_type: m.entry_type,
        category: m.category,
        description: m.description,
        amount: Number(m.amount || 0),
        reference_note: m.reference_note || '-',
        recorded_by: m.recorded_by,
        manual_entry_id: m.id,
      })),
    ].sort((a, b) => b.date.localeCompare(a.date));

    const financeSummary = {
      base_opening_balance: baseOpeningBalance,
      prior_fines_income: Number(priorFinesIncome),
      prior_manual_income: Number(priorManualIncome),
      prior_manual_expense: Number(priorManualExpense),
      opening_balance: openingBalance,
      period_fines_income: periodFinesIncome,
      period_manual_income: periodManualIncome,
      period_manual_expense: periodManualExpense,
      total_income_period: totalIncomePeriod,
      total_expense_period: totalExpensePeriod,
      ending_balance: endingBalance,
      fine_transactions: fineTransactions,
      manual_entries: manualEntries,
      ledger: financeLedger,
    };

    const acquisitionsBySource = db
      .prepare(
        `SELECT COALESCE(s.name, 'Tidak Tercatat') as source_name,
           COUNT(bc.id) as copy_count,
           COALESCE(SUM(bc.price), 0) as total_value
         FROM book_copies bc
         LEFT JOIN acquisition_sources s ON s.id = bc.source_id
         WHERE bc.archived_at IS NULL AND (bc.received_date = '' OR bc.received_date BETWEEN ? AND ?)
         GROUP BY s.name
         ORDER BY copy_count DESC`
      )
      .all(startDate, endDate);

    const literacySummary = {
      programs: db
        .prepare('SELECT * FROM literacy_programs WHERE schedule_date BETWEEN ? AND ? ORDER BY schedule_date DESC LIMIT 20')
        .all(startDate, endDate),
      journal_count: (
        db.prepare('SELECT COUNT(*) as cnt FROM reading_journals WHERE journal_date BETWEEN ? AND ?').get(startDate, endDate) as {
          cnt: number;
        }
      ).cnt,
      survey_avg: db
        .prepare(
          `SELECT COUNT(*) as total_responses,
             ROUND(AVG(ease_finding_books), 2) as avg_finding,
             ROUND(AVG(staff_friendliness), 2) as avg_friendliness,
             ROUND(AVG(room_comfort), 2) as avg_comfort,
             ROUND(AVG(collection_availability), 2) as avg_availability
           FROM satisfaction_surveys
           WHERE survey_date BETWEEN ? AND ?`
        )
        .get(startDate, endDate),
    };

    const inventorySummary = db
      .prepare(
        `SELECT category, condition, COUNT(*) as asset_count
         FROM inventory_assets WHERE archived_at IS NULL
         GROUP BY category, condition ORDER BY category ASC`
      )
      .all();

    const stockOpnames = db
      .prepare('SELECT * FROM stock_opnames WHERE academic_year = ? OR opname_date BETWEEN ? AND ? ORDER BY id DESC LIMIT 10')
      .all(selectedAcademicYear.name, startDate, endDate);
    const validations = db.prepare('SELECT * FROM report_validations ORDER BY id DESC LIMIT 20').all();

    // Performance Indicators from Paket Administrasi Section 7
    const activeCollections = (
      db.prepare("SELECT COUNT(*) as cnt FROM book_copies WHERE archived_at IS NULL AND status IN ('TERSEDIA','DIPINJAM')").get() as {
        cnt: number;
      }
    ).cnt;
    const totalBorrowedPeriod = Number((circulationSummary as { total_loans?: number })?.total_loans || 0);
    const dueInPeriod = (
      db.prepare('SELECT COUNT(*) as cnt FROM loans WHERE due_date BETWEEN ? AND ?').get(startDate, endDate) as { cnt: number }
    ).cnt;
    const returnedOnTime = Number((circulationSummary as { returned_on_time?: number })?.returned_on_time || 0);
    const programsTotal = (
      db
        .prepare("SELECT COUNT(*) as cnt FROM admin_documents WHERE doc_type = 'PROGRAM_KERJA' AND doc_date BETWEEN ? AND ?")
        .get(startDate, endDate) as { cnt: number }
    ).cnt;
    const programsDone = (
      db
        .prepare("SELECT COUNT(*) as cnt FROM literacy_programs WHERE status = 'SELESAI' AND schedule_date BETWEEN ? AND ?")
        .get(startDate, endDate) as { cnt: number }
    ).cnt;

    const kpiIndicators = {
      koleksi_aktif: activeCollections,
      tingkat_keterpakaian_persen: activeCollections > 0 ? Number(((totalBorrowedPeriod / activeCollections) * 100).toFixed(1)) : 0,
      kepatuhan_pengembalian_persen: dueInPeriod > 0 ? Number(((returnedOnTime / dueInPeriod) * 100).toFixed(1)) : 100,
      program_kerja_tercatat: programsTotal,
      program_literasi_selesai: programsDone,
    };

    res.json({
      period: { startDate, endDate },
      activeAcademicYear,
      selectedAcademicYear,
      academicYears,
      collectionByCategoryAndCondition,
      circulationSummary,
      popularBooks,
      overdueList,
      membersByClass,
      membersByGender,
      visitsByClass,
      visitsByGender: visitsByGenderRaw,
      visitsGenderByClass,
      topVisitorsWithLoans,
      readerBooksRecap,
      financeSummary,
      acquisitionsBySource,
      literacySummary,
      inventorySummary,
      stockOpnames,
      validations,
      kpiIndicators,
    });
  });

  // Update Base Opening Balance for Library Finance
  router.put(
    '/reports/finance/opening-balance',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const rawAmount = Number(req.body?.base_opening_balance);
      if (!Number.isFinite(rawAmount) || !Number.isInteger(rawAmount) || rawAmount < 0 || rawAmount > 1_000_000_000_000) {
        return res.status(400).json({ error: 'Saldo awal harus berupa bilangan bulat non-negatif.' });
      }

      db.prepare(
        `INSERT INTO library_settings (key, value, updated_by, updated_at)
         VALUES ('finance_opening_balance', ?, ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by = excluded.updated_by,
           updated_at = datetime('now')`
      ).run(String(rawAmount), req.user!.username);

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'FINANCE_OPENING_BALANCE_UPDATED',
        entityType: 'FINANCE',
        detail: { base_opening_balance: rawAmount },
        ipAddress: getClientIp(req),
      });

      res.json({ base_opening_balance: rawAmount });
    }
  );

  // Add manual income/expense entry
  router.post(
    '/reports/finance/entries',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const today = new Date().toISOString().slice(0, 10);
      const rawDate = cleanStr(req.body?.entry_date, 20);
      const entryDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;
      const entryType = cleanStr(req.body?.entry_type, 20).toUpperCase();
      if (entryType !== 'PEMASUKAN' && entryType !== 'PENGELUARAN') {
        return res.status(400).json({ error: 'Jenis transaksi keuangan harus PEMASUKAN atau PENGELUARAN.' });
      }

      const category =
        cleanStr(req.body?.category, 80) ||
        (entryType === 'PEMASUKAN' ? 'Pemasukan Lainnya' : 'Pengeluaran Operasional');
      const description = cleanStr(req.body?.description, 300);
      if (!description) {
        return res.status(400).json({ error: 'Uraian transaksi keuangan wajib diisi.' });
      }

      const amount = Number(req.body?.amount);
      if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0 || amount > 1_000_000_000_000) {
        return res.status(400).json({ error: 'Nominal transaksi harus berupa angka bulat lebih dari 0.' });
      }

      const referenceNote = cleanStr(req.body?.reference_note, 150);

      const info = db
        .prepare(
          `INSERT INTO library_finance_entries (
             entry_date, entry_type, category, description, amount, reference_note, recorded_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(entryDate, entryType, category, description, amount, referenceNote, req.user!.full_name);

      const newId = Number(info.lastInsertRowid);
      const entry = db.prepare('SELECT * FROM library_finance_entries WHERE id = ?').get(newId);

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'FINANCE_ENTRY_CREATED',
        entityType: 'FINANCE',
        entityId: newId,
        detail: { entryDate, entryType, category, amount },
        ipAddress: getClientIp(req),
      });

      res.status(201).json({ id: newId, entry });
    }
  );

  // Delete manual income/expense entry
  router.delete(
    '/reports/finance/entries/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'ID transaksi tidak valid.' });
      }

      const existing = db.prepare('SELECT id, entry_type, amount, description FROM library_finance_entries WHERE id = ?').get(id);
      if (!existing) {
        return res.status(404).json({ error: 'Data transaksi keuangan tidak ditemukan.' });
      }

      db.prepare('DELETE FROM library_finance_entries WHERE id = ?').run(id);

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'FINANCE_ENTRY_DELETED',
        entityType: 'FINANCE',
        entityId: id,
        detail: existing as Record<string, unknown>,
        ipAddress: getClientIp(req),
      });

      res.json({ ok: true });
    }
  );

  // Submit & Validate Period Report (Kepala Perpustakaan / Super Admin)
  router.post(
    '/reports/validations',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const periodLabel = cleanStr(req.body?.period_label, 80);
      const periodStart = cleanStr(req.body?.period_start, 20);
      const periodEnd = cleanStr(req.body?.period_end, 20);
      const reportType = cleanStr(req.body?.report_type, 40) || 'BULANAN';
      if (!periodLabel || !periodStart || !periodEnd) {
        return res.status(400).json({ error: 'Label dan rentang tanggal periode laporan wajib diisi.' });
      }
      const info = db
        .prepare(
          `INSERT INTO report_validations (period_label, period_start, period_end, report_type, summary_json, submitted_by, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, 'MENUNGGU', ?)`
        )
        .run(
          periodLabel,
          periodStart,
          periodEnd,
          reportType,
          JSON.stringify(req.body?.summary || {}),
          req.user!.full_name,
          cleanStr(req.body?.notes, 500)
        );
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'REPORT_SUBMITTED',
        entityType: 'REPORT',
        entityId: Number(info.lastInsertRowid),
        detail: { periodLabel, reportType },
        ipAddress: getClientIp(req),
      });
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  router.patch(
    '/reports/validations/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const status = cleanStr(req.body?.status, 20);
      if (!['VALID', 'PERLU_REVISI'].includes(status)) {
        return res.status(400).json({ error: 'Status validasi laporan harus VALID atau PERLU_REVISI.' });
      }
      db.prepare(
        "UPDATE report_validations SET status = ?, validated_by = ?, validated_at = datetime('now'), notes = COALESCE(NULLIF(?, ''), notes) WHERE id = ?"
      ).run(status, req.user!.full_name, cleanStr(req.body?.notes, 500), id);
      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'REPORT_VALIDATED',
        entityType: 'REPORT',
        entityId: id,
        detail: { status },
        ipAddress: getClientIp(req),
      });
      res.json({ ok: true });
    }
  );

  // Record export audit event
  router.post('/reports/audit-export', requireAuth, (req: AuthenticatedRequest, res) => {
    const reportName = cleanStr(req.body?.report_name, 100);
    const format = cleanStr(req.body?.format, 20);
    writeAuditLog(db, {
      userId: req.user!.id,
      username: req.user!.username,
      userRole: req.user!.role,
      action: 'DATA_EXPORTED',
      entityType: 'EXPORT',
      detail: { reportName, format },
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true });
  });

  return router;
}
