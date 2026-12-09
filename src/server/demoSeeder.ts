import type { DatabaseSync } from 'node:sqlite';
import { withImmediateTransaction } from './db.ts';
import { writeAuditLog } from './audit.ts';

export function seedDemoData(db: DatabaseSync, actorUsername: string): { inserted: Record<string, number> } {
  const existing = (db.prepare('SELECT COUNT(*) as cnt FROM book_titles WHERE is_demo = 1').get() as { cnt: number }).cnt;
  if (existing > 0) {
    throw new Error('Data DEMO sudah dimuat. Hapus data DEMO terlebih dahulu jika ingin memuat ulang.');
  }

  return withImmediateTransaction(db, () => {
    const cats = db.prepare('SELECT id, code FROM categories').all() as Array<{ id: number; code: string }>;
    const catByCode = Object.fromEntries(cats.map((c) => [c.code, c.id]));

    const racks = db.prepare('SELECT id, code FROM racks').all() as Array<{ id: number; code: string }>;
    const rackByCode = Object.fromEntries(racks.map((r) => [r.code, r.id]));

    const sources = db.prepare('SELECT id, name FROM acquisition_sources').all() as Array<{ id: number; name: string }>;
    const defaultSourceId = sources[0]?.id ?? null;

    const classes = db.prepare('SELECT id, name FROM classes').all() as Array<{ id: number; name: string }>;
    const classByName = Object.fromEntries(classes.map((c) => [c.name, c.id]));

    const memberTypes = db.prepare('SELECT id, code FROM member_types').all() as Array<{ id: number; code: string }>;
    const mtByCode = Object.fromEntries(memberTypes.map((m) => [m.code, m.id]));

    // 1. [DEMO] Bibliographic Titles + Copies
    const demoBooks = [
      {
        isbn: '978-602-244-101-1',
        title: '[DEMO] Pendidikan Agama Islam dan Budi Pekerti Kelas VII',
        author: 'Rudi Ahmad Suryadi',
        publisher: 'Kemendikbudristek',
        publish_year: '2024',
        subject: 'Pendidikan Agama Islam',
        ddc_class: '297.07',
        cat_code: '200',
        rack_code: 'R-01',
        is_ref: 0,
        copies: [
          { acc: 'DEMO-ABT-2026-0001', status: 'TERSEDIA', cond: 'BAIK', price: 45000 },
          { acc: 'DEMO-ABT-2026-0002', status: 'TERSEDIA', cond: 'BAIK', price: 45000 },
          { acc: 'DEMO-ABT-2026-0003', status: 'TERSEDIA', cond: 'BAIK', price: 45000 },
        ],
      },
      {
        isbn: '978-602-427-202-2',
        title: '[DEMO] Ilmu Pengetahuan Alam SMP/MTs Kelas VIII',
        author: 'Okky Fajar Tri Maryana',
        publisher: 'Pusat Kurikulum dan Perbukuan',
        publish_year: '2024',
        subject: 'Sains & Biologi',
        ddc_class: '507',
        cat_code: '500',
        rack_code: 'R-02',
        is_ref: 0,
        copies: [
          { acc: 'DEMO-ABT-2026-0004', status: 'TERSEDIA', cond: 'BAIK', price: 52000 },
          { acc: 'DEMO-ABT-2026-0005', status: 'TERSEDIA', cond: 'RUSAK_RINGAN', price: 52000 },
        ],
      },
      {
        isbn: '978-602-291-303-3',
        title: '[DEMO] Laskar Pelangi (Edisi Pelajar)',
        author: 'Andrea Hirata',
        publisher: 'Bentang Pustaka',
        publish_year: '2022',
        subject: 'Fiksi Inspiratif',
        ddc_class: '899.221',
        cat_code: '800',
        rack_code: 'R-04',
        is_ref: 0,
        copies: [
          { acc: 'DEMO-ABT-2026-0006', status: 'TERSEDIA', cond: 'BAIK', price: 68000 },
          { acc: 'DEMO-ABT-2026-0007', status: 'TERSEDIA', cond: 'BAIK', price: 68000 },
        ],
      },
      {
        isbn: '978-979-461-404-4',
        title: '[DEMO] Kamus Besar Bahasa Indonesia Edisi V',
        author: 'Badan Pengembangan dan Pembinaan Bahasa',
        publisher: 'Balai Pustaka',
        publish_year: '2021',
        subject: 'Kamus Bahasa Indonesia',
        ddc_class: '499.2213',
        cat_code: 'REF',
        rack_code: 'R-REF',
        is_ref: 1,
        copies: [{ acc: 'DEMO-ABT-2026-0008', status: 'TERSEDIA', cond: 'BAIK', price: 185000 }],
      },
      {
        isbn: '978-602-038-505-5',
        title: '[DEMO] Sirah Nabawiyah untuk Remaja',
        author: 'Syaikh Shafiyyurrahman Al-Mubarakfuri',
        publisher: 'Pustaka Al-Kautsar',
        publish_year: '2023',
        subject: 'Sejarah Islam',
        ddc_class: '297.9',
        cat_code: '200',
        rack_code: 'R-01',
        is_ref: 0,
        copies: [
          { acc: 'DEMO-ABT-2026-0009', status: 'TERSEDIA', cond: 'BAIK', price: 85000 },
          { acc: 'DEMO-ABT-2026-0010', status: 'RUSAK', cond: 'RUSAK_BERAT', price: 85000 },
        ],
      },
    ];

    const insertTitle = db.prepare(
      `INSERT INTO book_titles (isbn, title, author, publisher, publish_place, publish_year, edition, language, description, subject, ddc_class, category_id, is_reference_only, is_demo)
       VALUES (?, ?, ?, ?, 'Jakarta', ?, 'Cet. 1', 'Indonesia', 'Koleksi contoh [DEMO] untuk pengujian layanan perpustakaan.', ?, ?, ?, ?, 1)`
    );
    const insertCopy = db.prepare(
      `INSERT INTO book_copies (title_id, accession_number, barcode, rack_id, source_id, received_date, price, condition, status, notes, is_demo)
       VALUES (?, ?, ?, ?, ?, '2026-07-15', ?, ?, ?, 'Data contoh [DEMO]', 1)`
    );

    const copyIds: Record<string, number> = {};
    let titleCount = 0;
    let copyCount = 0;

    for (const b of demoBooks) {
      const res = insertTitle.run(
        b.isbn,
        b.title,
        b.author,
        b.publisher,
        b.publish_year,
        b.subject,
        b.ddc_class,
        catByCode[b.cat_code] ?? null,
        b.is_ref
      );
      const titleId = Number(res.lastInsertRowid);
      titleCount++;
      for (const c of b.copies) {
        const cRes = insertCopy.run(
          titleId,
          c.acc,
          c.acc,
          rackByCode[b.rack_code] ?? null,
          defaultSourceId,
          c.price,
          c.cond,
          c.status
        );
        copyIds[c.acc] = Number(cRes.lastInsertRowid);
        copyCount++;
      }
    }

    // 2. [DEMO] Members (minimized PII)
    const demoMembers = [
      { num: 'DEMO-ANG-2026-0001', name: 'Ahmad Fauzan [DEMO]', gender: 'L', nis: '2026001', type: 'SISWA', cls: 'VII-A', yr: '2026', st: 'AKTIF' },
      { num: 'DEMO-ANG-2026-0002', name: 'Siti Aisyah Putri [DEMO]', gender: 'P', nis: '2026002', type: 'SISWA', cls: 'VII-B', yr: '2026', st: 'AKTIF' },
      { num: 'DEMO-ANG-2026-0003', name: 'Muhammad Rizky [DEMO]', gender: 'L', nis: '2025014', type: 'SISWA', cls: 'VIII-A', yr: '2025', st: 'AKTIF' },
      { num: 'DEMO-ANG-2026-0004', name: 'Naila Zahra [DEMO]', gender: 'P', nis: '2024022', type: 'SISWA', cls: 'IX-A', yr: '2024', st: 'NONAKTIF' },
      { num: 'DEMO-ANG-2026-0005', name: 'Ust. Hendra Wijaya, S.Pd. [DEMO]', gender: 'L', nis: 'G-011', type: 'GURU', cls: 'Guru & Staf', yr: '2022', st: 'AKTIF' },
    ];

    const insertMember = db.prepare(
      `INSERT INTO members (member_number, full_name, gender, student_emp_id, member_type_id, class_id, entry_year, status, registered_at, notes, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, date('now', '-30 days'), 'Anggota contoh [DEMO]', 1)`
    );

    const memberIds: Record<string, number> = {};
    for (const m of demoMembers) {
      const mRes = insertMember.run(
        m.num,
        m.name,
        m.gender,
        m.nis,
        mtByCode[m.type],
        classByName[m.cls] ?? null,
        m.yr,
        m.st
      );
      memberIds[m.num] = Number(mRes.lastInsertRowid);
    }

    // 3. [DEMO] Loans (1 active, 1 overdue, 1 returned)
    const today = new Date();
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    const addDays = (d: Date, days: number) => new Date(d.getTime() + days * 86400_000);

    // Loan 1: Active loan
    db.prepare(
      `INSERT INTO loans (loan_code, copy_id, member_id, member_number_snapshot, member_name_snapshot, accession_number_snapshot, title_snapshot, loan_date, due_date, status, processed_by_name, notes, is_demo)
       VALUES ('DEMO-TRX-0001', ?, ?, 'DEMO-ANG-2026-0001', 'Ahmad Fauzan [DEMO]', 'DEMO-ABT-2026-0001', '[DEMO] Pendidikan Agama Islam dan Budi Pekerti Kelas VII', ?, ?, 'DIPINJAM', ?, 'Transaksi contoh [DEMO]', 1)`
    ).run(copyIds['DEMO-ABT-2026-0001'], memberIds['DEMO-ANG-2026-0001'], fmt(addDays(today, -2)), fmt(addDays(today, 5)), actorUsername);
    db.prepare("UPDATE book_copies SET status = 'DIPINJAM' WHERE id = ?").run(copyIds['DEMO-ABT-2026-0001']);

    // Loan 2: Overdue loan
    db.prepare(
      `INSERT INTO loans (loan_code, copy_id, member_id, member_number_snapshot, member_name_snapshot, accession_number_snapshot, title_snapshot, loan_date, due_date, status, processed_by_name, notes, is_demo)
       VALUES ('DEMO-TRX-0002', ?, ?, 'DEMO-ANG-2026-0002', 'Siti Aisyah Putri [DEMO]', 'DEMO-ABT-2026-0006', '[DEMO] Laskar Pelangi (Edisi Pelajar)', ?, ?, 'DIPINJAM', ?, 'Contoh keterlambatan [DEMO]', 1)`
    ).run(copyIds['DEMO-ABT-2026-0006'], memberIds['DEMO-ANG-2026-0002'], fmt(addDays(today, -12)), fmt(addDays(today, -5)), actorUsername);
    db.prepare("UPDATE book_copies SET status = 'DIPINJAM' WHERE id = ?").run(copyIds['DEMO-ABT-2026-0006']);

    // Loan 3: Returned loan
    db.prepare(
      `INSERT INTO loans (loan_code, copy_id, member_id, member_number_snapshot, member_name_snapshot, accession_number_snapshot, title_snapshot, loan_date, due_date, return_date, status, processed_by_name, returned_by_name, notes, is_demo)
       VALUES ('DEMO-TRX-0003', ?, ?, 'DEMO-ANG-2026-0003', 'Muhammad Rizky [DEMO]', 'DEMO-ABT-2026-0009', '[DEMO] Sirah Nabawiyah untuk Remaja', ?, ?, ?, 'KEMBALI', ?, ?, 'Sudah dikembalikan [DEMO]', 1)`
    ).run(
      copyIds['DEMO-ABT-2026-0009'],
      memberIds['DEMO-ANG-2026-0003'],
      fmt(addDays(today, -15)),
      fmt(addDays(today, -8)),
      fmt(addDays(today, -9)),
      actorUsername,
      actorUsername
    );

    // 4. [DEMO] Visits
    db.prepare(
      `INSERT INTO visits (visit_date, visit_time, visit_type, member_id, member_number_snapshot, visitor_name, class_id, class_name_snapshot, group_count, purpose, recorded_by, is_demo)
       VALUES (?, '08:15', 'INDIVIDU', ?, 'DEMO-ANG-2026-0001', 'Ahmad Fauzan [DEMO]', ?, 'VII-A', 1, 'Membaca & Meminjam Buku', ?, 1)`
    ).run(fmt(today), memberIds['DEMO-ANG-2026-0001'], classByName['VII-A'] ?? null, actorUsername);

    db.prepare(
      `INSERT INTO visits (visit_date, visit_time, visit_type, visitor_name, class_id, class_name_snapshot, group_count, purpose, recorded_by, is_demo)
       VALUES (?, '09:30', 'ROMBONGAN', 'Rombongan Kelas VIII-A [DEMO]', ?, 'VIII-A', 22, 'Jam Literasi Bahasa Indonesia', ?, 1)`
    ).run(fmt(addDays(today, -1)), classByName['VIII-A'] ?? null, actorUsername);

    // 5. [DEMO] Inventory Assets
    db.prepare(
      `INSERT INTO inventory_assets (asset_code, name, category, location, acquired_date, condition, funding_source, notes, is_demo)
       VALUES ('DEMO-INV-001', 'Rak Buku Besi Dua Muka [DEMO]', 'Perabot', 'Ruang Baca Utama', '2025-08-01', 'BAIK', 'Dana BOS', 'Sarana contoh [DEMO]', 1)`
    ).run();
    db.prepare(
      `INSERT INTO inventory_assets (asset_code, name, category, location, acquired_date, condition, funding_source, notes, is_demo)
       VALUES ('DEMO-INV-002', 'Komputer Layanan Sirkulasi [DEMO]', 'Elektronik / TIK', 'Meja Petugas', '2025-09-10', 'BAIK', 'Dana Sekolah', 'Sarana contoh [DEMO]', 1)`
    ).run();

    // 6. [DEMO] Literacy Program & Journal & Survey
    const progRes = db.prepare(
      `INSERT INTO literacy_programs (title, schedule_date, facilitator, target_participants, participants_count, status, documentation_notes, evaluation_summary, is_demo)
       VALUES ('[DEMO] Pekan Membaca & Resensi Pagi', ?, 'Tim Literasi Sekolah', 'Kelas VII & VIII', 45, 'BERJALAN', 'Dilaksanakan setiap Selasa & Kamis pagi.', 'Antusiasme siswa baik.', 1)`
    ).run(fmt(today));

    db.prepare(
      `INSERT INTO reading_journals (program_id, student_name, class_name, journal_date, book_title, book_author, summary, key_lesson, recommendation, is_demo)
       VALUES (?, 'Ahmad Fauzan [DEMO]', 'VII-A', ?, '[DEMO] Laskar Pelangi', 'Andrea Hirata', 'Kisah perjuangan anak-anak Belitong menempuh pendidikan.', 'Pantang menyerah dalam belajar.', 'Sangat direkomendasikan untuk teman sebaya.', 1)`
    ).run(Number(progRes.lastInsertRowid), fmt(today));

    db.prepare(
      `INSERT INTO satisfaction_surveys (survey_date, respondent_role, ease_finding_books, staff_friendliness, room_comfort, collection_availability, suggestion, is_demo)
       VALUES (?, 'Siswa [DEMO]', 4, 4, 3, 3, 'Mohon tambah koleksi novel sains remaja.', 1)`
    ).run(fmt(today));

    writeAuditLog(db, {
      username: actorUsername,
      action: 'DEMO_DATA_SEEDED',
      entityType: 'SYSTEM',
      detail: { titles: titleCount, copies: copyCount, members: demoMembers.length },
    });

    return {
      inserted: {
        titles: titleCount,
        copies: copyCount,
        members: demoMembers.length,
        loans: 3,
        visits: 2,
        assets: 2,
      },
    };
  });
}

export function purgeDemoData(db: DatabaseSync, actorUsername: string): Record<string, number> {
  return withImmediateTransaction(db, () => {
    const deleted: Record<string, number> = {};
    // Delete in foreign-key-safe order
    deleted.loans = Number(db.prepare('DELETE FROM loans WHERE is_demo = 1').run().changes);
    deleted.visits = Number(db.prepare('DELETE FROM visits WHERE is_demo = 1').run().changes);
    deleted.reading_journals = Number(db.prepare('DELETE FROM reading_journals WHERE is_demo = 1').run().changes);
    deleted.literacy_programs = Number(db.prepare('DELETE FROM literacy_programs WHERE is_demo = 1').run().changes);
    deleted.satisfaction_surveys = Number(db.prepare('DELETE FROM satisfaction_surveys WHERE is_demo = 1').run().changes);
    deleted.inventory_assets = Number(db.prepare('DELETE FROM inventory_assets WHERE is_demo = 1').run().changes);
    deleted.admin_documents = Number(db.prepare('DELETE FROM admin_documents WHERE is_demo = 1').run().changes);
    deleted.book_copies = Number(db.prepare('DELETE FROM book_copies WHERE is_demo = 1').run().changes);
    deleted.book_titles = Number(db.prepare('DELETE FROM book_titles WHERE is_demo = 1').run().changes);
    deleted.members = Number(db.prepare('DELETE FROM members WHERE is_demo = 1').run().changes);

    writeAuditLog(db, {
      username: actorUsername,
      action: 'DEMO_DATA_PURGED',
      entityType: 'SYSTEM',
      detail: deleted,
    });

    return deleted;
  });
}
