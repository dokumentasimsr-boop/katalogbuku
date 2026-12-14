import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.VERCEL ||
      process.env.VERCEL_ENV ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.LAMBDA_TASK_ROOT
  );
}

function isDirectoryWritable(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveDbPath(customPath?: string): string {
  if (customPath) return customPath;
  const envPath = process.env.SIPUS_DB_PATH?.trim();
  if (envPath) return path.resolve(process.cwd(), envPath);
  const localDataDir = path.resolve(process.cwd(), 'data');
  if (isServerlessRuntime() || !isDirectoryWritable(localDataDir)) {
    return path.join(os.tmpdir(), 'sipus-data', 'sipus.sqlite');
  }
  return path.join(localDataDir, 'sipus.sqlite');
}

function isSqliteIntegrityOk(db: DatabaseSync): boolean {
  try {
    const rows = db.prepare('PRAGMA integrity_check').all() as Array<Record<string, unknown>>;
    return rows.length === 1 && String(Object.values(rows[0])[0] || '').toLowerCase() === 'ok';
  } catch {
    return false;
  }
}

function rebuildMalformedDatabase(dbPath: string, corruptDb: DatabaseSync): DatabaseSync {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tmpPath = `${dbPath}.rebuilt-${stamp}.tmp`;
  const corruptBackupPath = `${dbPath}.corrupt-${stamp}.bak`;

  const tables = corruptDb
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY rowid ASC"
    )
    .all() as Array<{ name: string; sql: string }>;

  const indexes = corruptDb
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY rowid ASC"
    )
    .all() as Array<{ name: string; sql: string }>;

  let seqRows: Array<{ name: string; seq: number }> = [];
  try {
    seqRows = corruptDb.prepare('SELECT name, seq FROM sqlite_sequence').all() as Array<{ name: string; seq: number }>;
  } catch {
    seqRows = [];
  }

  const tableSnapshots: Array<{ name: string; sql: string; columns: string[]; rows: Array<Record<string, unknown>> }> = [];
  for (const tbl of tables) {
    const safeName = tbl.name.replace(/"/g, '""');
    const colInfos = corruptDb.prepare(`PRAGMA table_info("${safeName}")`).all() as Array<{ name: string }>;
    const columns = colInfos.map((c) => c.name);
    const hasUpdatedAt = columns.includes('updated_at');
    let rows: Array<Record<string, unknown>> = [];
    try {
      const orderSql = hasUpdatedAt ? "ORDER BY COALESCE(updated_at, '') ASC, rowid ASC" : 'ORDER BY rowid ASC';
      rows = corruptDb.prepare(`SELECT * FROM "${safeName}" ${orderSql}`).all() as Array<Record<string, unknown>>;
    } catch {
      try {
        rows = corruptDb.prepare(`SELECT * FROM "${safeName}"`).all() as Array<Record<string, unknown>>;
      } catch {
        rows = [];
      }
    }
    tableSnapshots.push({ name: tbl.name, sql: tbl.sql, columns, rows });
  }

  if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  const freshDb = new DatabaseSync(tmpPath);
  freshDb.exec('PRAGMA journal_mode = DELETE;');
  freshDb.exec('PRAGMA synchronous = FULL;');
  freshDb.exec('PRAGMA foreign_keys = OFF;');

  try {
    freshDb.exec('BEGIN IMMEDIATE;');
    for (const tbl of tableSnapshots) {
      freshDb.exec(tbl.sql);
      if (tbl.rows.length === 0 || tbl.columns.length === 0) continue;
      const safeName = tbl.name.replace(/"/g, '""');
      const colList = tbl.columns.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');
      const placeholders = tbl.columns.map(() => '?').join(', ');
      const replaceStmt = freshDb.prepare(`INSERT OR REPLACE INTO "${safeName}" (${colList}) VALUES (${placeholders})`);
      const ignoreStmt = freshDb.prepare(`INSERT OR IGNORE INTO "${safeName}" (${colList}) VALUES (${placeholders})`);
      for (const row of tbl.rows) {
        const vals = tbl.columns.map((c) => {
          const v = row[c];
          return v === undefined ? null : (v as string | number | Uint8Array | null);
        });
        try {
          replaceStmt.run(...vals);
        } catch {
          try {
            ignoreStmt.run(...vals);
          } catch {
            // Skip unreadable/unrecoverable single row rather than aborting full DB recovery
          }
        }
      }
    }

    if (seqRows.length > 0) {
      for (const seq of seqRows) {
        try {
          freshDb.prepare('DELETE FROM sqlite_sequence WHERE name = ?').run(seq.name);
          freshDb.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(seq.name, seq.seq);
        } catch {
          // Ignore if sqlite_sequence not initialized for this table
        }
      }
    }

    for (const idx of indexes) {
      try {
        freshDb.exec(idx.sql);
      } catch {
        // Skip duplicate/obsolete index errors
      }
    }

    // Clear stale corruption error banner if present
    try {
      freshDb
        .prepare("UPDATE library_settings SET value = '', updated_at = datetime('now') WHERE key = 'google_sheets_last_error' AND value LIKE '%malformed%'")
        .run();
    } catch {
      // Ignore if library_settings doesn't exist yet
    }

    freshDb.exec('COMMIT;');
  } catch (err) {
    try {
      freshDb.exec('ROLLBACK;');
    } catch {
      // Ignore rollback error
    }
    try {
      freshDb.close();
    } catch {
      // Ignore
    }
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    throw err;
  }

  freshDb.exec('PRAGMA foreign_keys = ON;');
  if (!isSqliteIntegrityOk(freshDb)) {
    freshDb.close();
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    throw new Error('Hasil pemulihan database belum lolos PRAGMA integrity_check.');
  }
  freshDb.close();

  try {
    corruptDb.close();
  } catch {
    // Ignore close error on malformed handle
  }

  if (fs.existsSync(dbPath)) {
    fs.renameSync(dbPath, corruptBackupPath);
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(dbPath + suffix)) {
      fs.unlinkSync(dbPath + suffix);
    }
  }
  fs.renameSync(tmpPath, dbPath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(tmpPath + suffix)) {
      fs.unlinkSync(tmpPath + suffix);
    }
  }

  console.warn(`[SIPUS DB Recovery] Database malformed berhasil dipulihkan otomatis. Arsip lama disimpan di: ${corruptBackupPath}`);
  return new DatabaseSync(dbPath);
}

function openAndRecoverDatabase(dbPath: string): DatabaseSync {
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;
  const hasWalSidecar =
    dbPath !== ':memory:' &&
    fs.existsSync(dbPath) &&
    (fs.existsSync(walPath) || fs.existsSync(shmPath));

  // Snapshot the main file before opening when a WAL sidecar exists, because SQLite
  // can checkpoint a corrupted/mismatched WAL into the main file on close().
  const preCheckpointCopy = hasWalSidecar ? `${dbPath}.pre-ckpt-${Date.now()}.tmp` : '';
  if (hasWalSidecar) {
    fs.copyFileSync(dbPath, preCheckpointCopy);
  }

  let db: DatabaseSync | null = null;
  let recoveryNeeded = false;
  try {
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA busy_timeout = 5000;');
    if (hasWalSidecar) {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    }
    db.exec('PRAGMA journal_mode = DELETE;');
    db.exec('PRAGMA synchronous = FULL;');
    if (dbPath !== ':memory:' && !isSqliteIntegrityOk(db)) {
      recoveryNeeded = true;
    }
  } catch {
    recoveryNeeded = true;
  }

  if (!recoveryNeeded && db) {
    if (preCheckpointCopy && fs.existsSync(preCheckpointCopy)) {
      fs.unlinkSync(preCheckpointCopy);
    }
    return db;
  }

  if (db) {
    try {
      db.close();
    } catch {
      // Ignore close errors on malformed handle
    }
    db = null;
  }

  if (hasWalSidecar) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = dbPath + suffix;
      if (fs.existsSync(sidecar)) {
        try {
          fs.renameSync(sidecar, `${sidecar}.corrupt-${stamp}.bak`);
        } catch {
          try {
            fs.unlinkSync(sidecar);
          } catch {
            // ignore
          }
        }
      }
    }
    if (preCheckpointCopy && fs.existsSync(preCheckpointCopy)) {
      fs.renameSync(preCheckpointCopy, dbPath);
    }
    console.warn(`[SIPUS DB Recovery] Sidecar WAL/SHM tidak sinkron diisolasi agar database utama tetap utuh.`);
  }

  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  try {
    db.exec('PRAGMA journal_mode = DELETE;');
    db.exec('PRAGMA synchronous = FULL;');
  } catch {
    // Handled by integrity check / rebuild below
  }

  if (dbPath !== ':memory:' && !isSqliteIntegrityOk(db)) {
    let reindexFixed = false;
    try {
      db.exec('REINDEX;');
      reindexFixed = isSqliteIntegrityOk(db);
    } catch {
      reindexFixed = false;
    }
    if (!reindexFixed) {
      db = rebuildMalformedDatabase(dbPath, db);
      db.exec('PRAGMA busy_timeout = 5000;');
      db.exec('PRAGMA journal_mode = DELETE;');
      db.exec('PRAGMA synchronous = FULL;');
    }
  }

  try {
    db.prepare(
      "UPDATE library_settings SET value = '', updated_at = datetime('now') WHERE key = 'google_sheets_last_error' AND value LIKE '%malformed%'"
    ).run();
  } catch {
    // Ignore on brand new database before schema initialization
  }

  return db;
}

export function createDatabase(customPath?: string): DatabaseSync {
  const dbPath = resolveDbPath(customPath);
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const bundledDbPath = path.resolve(process.cwd(), 'data', 'sipus.sqlite');
    if (
      !customPath &&
      !process.env.SIPUS_DB_PATH?.trim() &&
      path.resolve(dbPath) !== path.resolve(bundledDbPath) &&
      !fs.existsSync(dbPath) &&
      fs.existsSync(bundledDbPath)
    ) {
      fs.copyFileSync(bundledDbPath, dbPath);
    }
  }
  const db = openAndRecoverDatabase(dbPath);

  db.exec('PRAGMA foreign_keys = ON;');
  initializeSchema(db);
  seedDefaultConfiguration(db);
  reconcileOrphanedBorrowedCopies(db);
  return db;
}

export function reconcileOrphanedBorrowedCopies(db: DatabaseSync): number {
  const res = db
    .prepare(
      `UPDATE book_copies
       SET status = 'TERSEDIA', updated_at = datetime('now')
       WHERE status = 'DIPINJAM'
         AND NOT EXISTS (
           SELECT 1 FROM loans l
           WHERE l.copy_id = book_copies.id
             AND l.status IN ('DIPINJAM', 'TERLAMBAT')
         )`
    )
    .run();
  return Number(res.changes || 0);
}

export function withImmediateTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback errors if transaction already closed
    }
    throw err;
  }
}

export function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK(role IN ('SUPER_ADMIN','KEPALA_PERPUSTAKAAN','PETUGAS','KEPALA_SEKOLAH')),
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS library_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_by TEXT NOT NULL DEFAULT 'system'
    );

    CREATE TABLE IF NOT EXISTS academic_years (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      level TEXT NOT NULL DEFAULT '',
      academic_year_id INTEGER REFERENCES academic_years(id) ON DELETE SET NULL,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      ddc_prefix TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS racks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      location_detail TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS acquisition_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS member_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      max_loans INTEGER NOT NULL DEFAULT 2,
      loan_days INTEGER NOT NULL DEFAULT 7,
      max_extensions INTEGER NOT NULL DEFAULT 1,
      extension_days INTEGER NOT NULL DEFAULT 7,
      can_borrow_reference INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS book_titles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      isbn TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      editor TEXT NOT NULL DEFAULT '',
      publisher TEXT NOT NULL DEFAULT '',
      publish_place TEXT NOT NULL DEFAULT '',
      publish_year TEXT NOT NULL DEFAULT '',
      edition TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'Indonesia',
      description TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      ddc_class TEXT NOT NULL DEFAULT '',
      category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
      cover_url TEXT NOT NULL DEFAULT '',
      is_reference_only INTEGER NOT NULL DEFAULT 0,
      is_demo INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS book_copies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title_id INTEGER NOT NULL REFERENCES book_titles(id) ON DELETE RESTRICT,
      accession_number TEXT NOT NULL UNIQUE,
      barcode TEXT NOT NULL DEFAULT '',
      rack_id INTEGER REFERENCES racks(id) ON DELETE SET NULL,
      source_id INTEGER REFERENCES acquisition_sources(id) ON DELETE SET NULL,
      received_date TEXT NOT NULL DEFAULT '',
      price INTEGER NOT NULL DEFAULT 0,
      condition TEXT NOT NULL DEFAULT 'BAIK' CHECK(condition IN ('BAIK','RUSAK_RINGAN','RUSAK_BERAT','HILANG')),
      status TEXT NOT NULL DEFAULT 'TERSEDIA' CHECK(status IN ('TERSEDIA','DIPINJAM','RUSAK','HILANG','DIHAPUS','PERBAIKAN')),
      notes TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS catalog_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL CHECK(entity_type IN ('TITLE','COPY')),
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      changes_json TEXT NOT NULL DEFAULT '{}',
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      member_number TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','L','P')),
      student_emp_id TEXT NOT NULL DEFAULT '',
      member_type_id INTEGER NOT NULL REFERENCES member_types(id) ON DELETE RESTRICT,
      class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
      entry_year TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'AKTIF' CHECK(status IN ('AKTIF','NONAKTIF','LULUS_PINDAH')),
      registered_at TEXT NOT NULL DEFAULT (date('now')),
      notes TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_code TEXT NOT NULL UNIQUE,
      copy_id INTEGER NOT NULL REFERENCES book_copies(id) ON DELETE RESTRICT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE RESTRICT,
      member_number_snapshot TEXT NOT NULL,
      member_name_snapshot TEXT NOT NULL,
      accession_number_snapshot TEXT NOT NULL,
      title_snapshot TEXT NOT NULL,
      loan_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      return_date TEXT,
      extended_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DIPINJAM' CHECK(status IN ('DIPINJAM','KEMBALI','TERLAMBAT','HILANG','RUSAK','SELESAI_GANTI')),
      overdue_days INTEGER NOT NULL DEFAULT 0,
      fine_amount INTEGER NOT NULL DEFAULT 0,
      processed_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      processed_by_name TEXT NOT NULL DEFAULT '',
      returned_by_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      returned_by_name TEXT,
      notes TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title_id INTEGER NOT NULL REFERENCES book_titles(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      reserved_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'MENUNGGU' CHECK(status IN ('MENUNGGU','TERSEDIA_DIAMBIL','SELESAI','DIBATALKAN','KEDALUWARSA')),
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system'
    );

    CREATE TABLE IF NOT EXISTS circulation_incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE RESTRICT,
      copy_id INTEGER NOT NULL REFERENCES book_copies(id) ON DELETE RESTRICT,
      member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE RESTRICT,
      incident_date TEXT NOT NULL,
      incident_type TEXT NOT NULL CHECK(incident_type IN ('HILANG','RUSAK_RINGAN','RUSAK_BERAT','TERLAMBAT_BERAT')),
      chronology TEXT NOT NULL DEFAULT '',
      resolution_type TEXT NOT NULL DEFAULT 'BELUM_SELESAI' CHECK(resolution_type IN ('GANTI_BUKU_SETARA','GANTI_NILAI','PERBAIKAN','PEMBINAAN','BELUM_SELESAI')),
      resolution_notes TEXT NOT NULL DEFAULT '',
      proof_note TEXT NOT NULL DEFAULT '',
      resolved_at TEXT,
      recorded_by TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PROSES' CHECK(status IN ('PROSES','SELESAI'))
    );

    CREATE TABLE IF NOT EXISTS visits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      visit_date TEXT NOT NULL,
      visit_time TEXT NOT NULL,
      visit_type TEXT NOT NULL DEFAULT 'INDIVIDU' CHECK(visit_type IN ('INDIVIDU','ROMBONGAN')),
      member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      member_number_snapshot TEXT NOT NULL DEFAULT '',
      visitor_name TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','L','P')),
      class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
      class_name_snapshot TEXT NOT NULL DEFAULT '',
      group_count INTEGER NOT NULL DEFAULT 1,
      purpose TEXT NOT NULL DEFAULT '',
      recorded_by TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inventory_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      location TEXT NOT NULL DEFAULT '',
      acquired_date TEXT NOT NULL DEFAULT '',
      condition TEXT NOT NULL DEFAULT 'BAIK' CHECK(condition IN ('BAIK','PERLU_PERBAIKAN','RUSAK')),
      funding_source TEXT NOT NULL DEFAULT '',
      photo_url TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inventory_maintenance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      asset_id INTEGER NOT NULL REFERENCES inventory_assets(id) ON DELETE CASCADE,
      log_date TEXT NOT NULL,
      log_type TEXT NOT NULL CHECK(log_type IN ('PEMELIHARAAN','KERUSAKAN','PERBAIKAN')),
      description TEXT NOT NULL,
      impact_risk TEXT NOT NULL DEFAULT '',
      temp_action TEXT NOT NULL DEFAULT '',
      cost INTEGER NOT NULL DEFAULT 0,
      reported_by TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'SELESAI' CHECK(status IN ('TERJADWAL','PROSES','SELESAI')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS literacy_programs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      schedule_date TEXT NOT NULL,
      facilitator TEXT NOT NULL DEFAULT '',
      target_participants TEXT NOT NULL DEFAULT '',
      participants_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'DIRENCANAKAN' CHECK(status IN ('DIRENCANAKAN','BERJALAN','SELESAI')),
      documentation_notes TEXT NOT NULL DEFAULT '',
      evaluation_summary TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS reading_journals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      program_id INTEGER REFERENCES literacy_programs(id) ON DELETE SET NULL,
      student_name TEXT NOT NULL,
      class_name TEXT NOT NULL DEFAULT '',
      journal_date TEXT NOT NULL,
      book_title TEXT NOT NULL,
      book_author TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      key_lesson TEXT NOT NULL DEFAULT '',
      recommendation TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS satisfaction_surveys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      survey_date TEXT NOT NULL,
      respondent_role TEXT NOT NULL DEFAULT 'Siswa',
      ease_finding_books INTEGER NOT NULL CHECK(ease_finding_books BETWEEN 1 AND 4),
      staff_friendliness INTEGER NOT NULL CHECK(staff_friendliness BETWEEN 1 AND 4),
      room_comfort INTEGER NOT NULL CHECK(room_comfort BETWEEN 1 AND 4),
      collection_availability INTEGER NOT NULL CHECK(collection_availability BETWEEN 1 AND 4),
      suggestion TEXT NOT NULL DEFAULT '',
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_type TEXT NOT NULL CHECK(doc_type IN (
        'SURAT_MASUK','SURAT_KELUAR','NOTULEN','PROGRAM_KERJA','SOP',
        'USULAN_PENGADAAN','PENERIMAAN_KOLEKSI','HIBAH','PENGHAPUSAN',
        'PEMELIHARAAN','CHECKLIST_RUANG','CHECKLIST_PENGELOLAAN'
      )),
      doc_number TEXT NOT NULL DEFAULT '',
      doc_date TEXT NOT NULL,
      title TEXT NOT NULL,
      party_unit TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      metadata_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','DIAJUKAN','DISETUJUI','ARSIP')),
      created_by TEXT NOT NULL,
      approved_by TEXT,
      approved_at TEXT,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stock_opnames (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      opname_code TEXT NOT NULL UNIQUE,
      opname_date TEXT NOT NULL,
      scope_type TEXT NOT NULL DEFAULT 'ALL' CHECK(scope_type IN ('ALL','RAK','DDC')),
      scope_value TEXT NOT NULL DEFAULT '',
      scope_label TEXT NOT NULL DEFAULT 'Seluruh Koleksi',
      ba_number TEXT NOT NULL DEFAULT '',
      academic_year TEXT NOT NULL DEFAULT '2026/2027',
      headmaster_name TEXT NOT NULL DEFAULT 'Lismaini, S.Pd., M.Pd.',
      headmaster_niy TEXT NOT NULL DEFAULT '-',
      head_library_name TEXT NOT NULL DEFAULT 'Ainul Yaqin, S.S.',
      head_library_niy TEXT NOT NULL DEFAULT '-',
      executor_name TEXT NOT NULL DEFAULT '',
      executor_niy TEXT NOT NULL DEFAULT '-',
      team_members TEXT NOT NULL DEFAULT '',
      total_expected INTEGER NOT NULL DEFAULT 0,
      total_found INTEGER NOT NULL DEFAULT 0,
      total_minor_damage INTEGER NOT NULL DEFAULT 0,
      total_borrowed INTEGER NOT NULL DEFAULT 0,
      total_heavy_damage INTEGER NOT NULL DEFAULT 0,
      total_missing INTEGER NOT NULL DEFAULT 0,
      total_damaged INTEGER NOT NULL DEFAULT 0,
      discrepancy_notes TEXT NOT NULL DEFAULT '',
      recommendations TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'BERJALAN' CHECK(status IN ('BERJALAN','MENUNGGU_PENGESAHAN','DISAHKAN')),
      approved_by TEXT,
      approved_at TEXT,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS stock_opname_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      opname_id INTEGER NOT NULL REFERENCES stock_opnames(id) ON DELETE CASCADE,
      copy_id INTEGER NOT NULL REFERENCES book_copies(id) ON DELETE RESTRICT,
      accession_number_snapshot TEXT NOT NULL,
      barcode_snapshot TEXT NOT NULL DEFAULT '',
      ddc_class_snapshot TEXT NOT NULL DEFAULT '',
      title_snapshot TEXT NOT NULL,
      author_snapshot TEXT NOT NULL DEFAULT '',
      publisher_year_snapshot TEXT NOT NULL DEFAULT '',
      rack_code_snapshot TEXT NOT NULL DEFAULT '',
      finding TEXT NOT NULL DEFAULT 'SESUAI' CHECK(finding IN ('SESUAI','RUSAK_RINGAN','SEDANG_DIPINJAM','RUSAK_BERAT','TIDAK_DITEMUKAN','RUSAK','PERLU_KOREKSI')),
      damage_category TEXT NOT NULL DEFAULT '',
      physical_damage_detail TEXT NOT NULL DEFAULT '',
      follow_up_plan TEXT NOT NULL DEFAULT '',
      last_system_status TEXT NOT NULL DEFAULT '',
      last_borrower_snapshot TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      checked_by TEXT NOT NULL DEFAULT '',
      checked_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS report_validations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      period_label TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      report_type TEXT NOT NULL,
      summary_json TEXT NOT NULL DEFAULT '{}',
      submitted_by TEXT NOT NULL,
      validated_by TEXT,
      validated_at TEXT,
      status TEXT NOT NULL DEFAULT 'MENUNGGU' CHECK(status IN ('MENUNGGU','VALID','PERLU_REVISI')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      user_id INTEGER,
      username TEXT NOT NULL DEFAULT 'system',
      user_role TEXT NOT NULL DEFAULT 'SYSTEM',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      detail_json TEXT NOT NULL DEFAULT '{}',
      ip_address TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL UNIQUE,
      backup_type TEXT NOT NULL CHECK(backup_type IN ('OTOMATIS','MANUAL','PRA_RESTORE')),
      size_bytes INTEGER NOT NULL DEFAULT 0,
      checksum_sha256 TEXT NOT NULL,
      record_counts_json TEXT NOT NULL DEFAULT '{}',
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS library_finance_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_date TEXT NOT NULL,
      entry_type TEXT NOT NULL CHECK(entry_type IN ('PEMASUKAN','PENGELUARAN')),
      category TEXT NOT NULL DEFAULT 'Operasional',
      description TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0),
      reference_note TEXT NOT NULL DEFAULT '',
      recorded_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_copies_title ON book_copies(title_id);
    CREATE INDEX IF NOT EXISTS idx_copies_status ON book_copies(status);
    CREATE INDEX IF NOT EXISTS idx_loans_copy ON loans(copy_id);
    CREATE INDEX IF NOT EXISTS idx_loans_member ON loans(member_id);
    CREATE INDEX IF NOT EXISTS idx_loans_status ON loans(status);
    CREATE INDEX IF NOT EXISTS idx_visits_date ON visits(visit_date);
    CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_finance_date ON library_finance_entries(entry_date);
    CREATE INDEX IF NOT EXISTS idx_soi_opname ON stock_opname_items(opname_id);
  `);

  // Safe idempotent column migrations for existing databases
  const memberCols = db.prepare('PRAGMA table_info(members)').all() as Array<{ name: string }>;
  if (!memberCols.some((c) => c.name === 'gender')) {
    db.exec("ALTER TABLE members ADD COLUMN gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','L','P'));");
  }
  const visitCols = db.prepare('PRAGMA table_info(visits)').all() as Array<{ name: string }>;
  if (!visitCols.some((c) => c.name === 'gender')) {
    db.exec("ALTER TABLE visits ADD COLUMN gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','L','P'));");
  }

  const soCols = db.prepare('PRAGMA table_info(stock_opnames)').all() as Array<{ name: string }>;
  const addSoCol = (col: string, ddl: string) => {
    if (!soCols.some((c) => c.name === col)) {
      db.exec(`ALTER TABLE stock_opnames ADD COLUMN ${col} ${ddl};`);
    }
  };
  addSoCol('scope_type', "TEXT NOT NULL DEFAULT 'ALL'");
  addSoCol('scope_value', "TEXT NOT NULL DEFAULT ''");
  addSoCol('scope_label', "TEXT NOT NULL DEFAULT 'Seluruh Koleksi'");
  addSoCol('ba_number', "TEXT NOT NULL DEFAULT ''");
  addSoCol('academic_year', "TEXT NOT NULL DEFAULT '2026/2027'");
  addSoCol('headmaster_name', "TEXT NOT NULL DEFAULT 'Lismaini, S.Pd., M.Pd.'");
  addSoCol('headmaster_niy', "TEXT NOT NULL DEFAULT '-'");
  addSoCol('head_library_name', "TEXT NOT NULL DEFAULT 'Ainul Yaqin, S.S.'");
  addSoCol('head_library_niy', "TEXT NOT NULL DEFAULT '-'");
  addSoCol('executor_name', "TEXT NOT NULL DEFAULT ''");
  addSoCol('executor_niy', "TEXT NOT NULL DEFAULT '-'");
  addSoCol('total_minor_damage', 'INTEGER NOT NULL DEFAULT 0');
  addSoCol('total_borrowed', 'INTEGER NOT NULL DEFAULT 0');
  addSoCol('total_heavy_damage', 'INTEGER NOT NULL DEFAULT 0');
  addSoCol('updated_at', "TEXT NOT NULL DEFAULT ''");

  const soiDdlRow = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'stock_opname_items'")
    .get() as { sql?: string } | undefined;
  if (soiDdlRow?.sql && !soiDdlRow.sql.includes('RUSAK_RINGAN')) {
    const existingSoiCols = (db.prepare('PRAGMA table_info(stock_opname_items)').all() as Array<{ name: string }>).map(
      (c) => c.name
    );
    const hasCol = (name: string) => existingSoiCols.includes(name);
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      withImmediateTransaction(db, () => {
        db.exec(`
          CREATE TABLE stock_opname_items_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            opname_id INTEGER NOT NULL REFERENCES stock_opnames(id) ON DELETE CASCADE,
            copy_id INTEGER NOT NULL REFERENCES book_copies(id) ON DELETE RESTRICT,
            accession_number_snapshot TEXT NOT NULL,
            barcode_snapshot TEXT NOT NULL DEFAULT '',
            ddc_class_snapshot TEXT NOT NULL DEFAULT '',
            title_snapshot TEXT NOT NULL,
            author_snapshot TEXT NOT NULL DEFAULT '',
            publisher_year_snapshot TEXT NOT NULL DEFAULT '',
            rack_code_snapshot TEXT NOT NULL DEFAULT '',
            finding TEXT NOT NULL DEFAULT 'SESUAI' CHECK(finding IN ('SESUAI','RUSAK_RINGAN','SEDANG_DIPINJAM','RUSAK_BERAT','TIDAK_DITEMUKAN','RUSAK','PERLU_KOREKSI')),
            damage_category TEXT NOT NULL DEFAULT '',
            physical_damage_detail TEXT NOT NULL DEFAULT '',
            follow_up_plan TEXT NOT NULL DEFAULT '',
            last_system_status TEXT NOT NULL DEFAULT '',
            last_borrower_snapshot TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            checked_by TEXT NOT NULL DEFAULT '',
            checked_at TEXT NOT NULL DEFAULT (datetime('now'))
          );
          INSERT INTO stock_opname_items_migrated (
            id, opname_id, copy_id, accession_number_snapshot, barcode_snapshot,
            ddc_class_snapshot, title_snapshot, author_snapshot, publisher_year_snapshot, rack_code_snapshot,
            finding, damage_category, physical_damage_detail, follow_up_plan,
            last_system_status, last_borrower_snapshot, notes, checked_by, checked_at
          )
          SELECT
            id,
            opname_id,
            copy_id,
            accession_number_snapshot,
            ${hasCol('barcode_snapshot') ? 'barcode_snapshot' : 'accession_number_snapshot'},
            ${hasCol('ddc_class_snapshot') ? 'ddc_class_snapshot' : "''"},
            title_snapshot,
            ${hasCol('author_snapshot') ? 'author_snapshot' : "''"},
            ${hasCol('publisher_year_snapshot') ? 'publisher_year_snapshot' : "''"},
            ${hasCol('rack_code_snapshot') ? 'rack_code_snapshot' : "''"},
            finding,
            ${hasCol('damage_category') ? 'damage_category' : "CASE WHEN finding = 'RUSAK' THEN 'Rusak Berat' ELSE '' END"},
            ${hasCol('physical_damage_detail') ? 'physical_damage_detail' : "''"},
            ${hasCol('follow_up_plan') ? 'follow_up_plan' : "''"},
            ${hasCol('last_system_status') ? 'last_system_status' : "''"},
            ${hasCol('last_borrower_snapshot') ? 'last_borrower_snapshot' : "''"},
            notes,
            ${hasCol('checked_by') ? 'checked_by' : "''"},
            checked_at
          FROM stock_opname_items;
          DROP TABLE stock_opname_items;
          ALTER TABLE stock_opname_items_migrated RENAME TO stock_opname_items;
          CREATE INDEX IF NOT EXISTS idx_soi_opname ON stock_opname_items(opname_id);
        `);
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }
}

function seedDefaultConfiguration(db: DatabaseSync): void {
  const settingsCount = (db.prepare('SELECT COUNT(*) as cnt FROM library_settings').get() as { cnt: number }).cnt;
  if (settingsCount === 0) {
    const defaults: Array<[string, string]> = [
      ['nama_perpustakaan', 'Perpustakaan SMP IT Al Bashiroh Turen'],
      ['nama_sekolah', 'SMP IT Al Bashiroh Turen'],
      ['alamat', 'Turen, Kab. Malang, Jawa Timur (Lengkapi melalui Pengaturan)'],
      ['kepala_sekolah', '(Isi Nama Kepala Sekolah di Pengaturan)'],
      ['kepala_perpustakaan', '(Isi Nama Kepala Perpustakaan di Pengaturan)'],
      ['jumlah_sasaran', '± 90 siswa (dapat bertambah sesuai tahun berjalan)'],
      ['luas_ruang', '(Isi luas/kondisi ruang layanan aktual)'],
      ['jam_layanan', 'Senin–Jumat, 07.30–14.00 WIB (Asumsi awal — sesuaikan kebijakan sekolah)'],
      [
        'visi',
        'Terwujudnya perpustakaan sekolah sebagai pusat sumber belajar, budaya baca, literasi, dan pengembangan karakter warga sekolah.',
      ],
      [
        'misi',
        '1. Menyediakan koleksi yang relevan dengan kurikulum dan kebutuhan pemustaka.\n2. Memberikan layanan yang tertib, ramah, inklusif, dan mudah diakses.\n3. Mendorong kebiasaan membaca, literasi informasi, dan pemanfaatan sumber digital secara bertanggung jawab.\n4. Mengelola koleksi, sarana, dan data perpustakaan secara akuntabel.\n5. Mengembangkan kolaborasi dengan guru, siswa, orang tua, dan komunitas.',
      ],
      [
        'tujuan',
        'Mendukung proses pembelajaran, meningkatkan akses sumber informasi berkualitas, menumbuhkan minat baca, menjamin koleksi terdata dan terawat, serta menyediakan data layanan yang akuntabel.',
      ],
      ['logo_data_url', ''],
      ['format_nomor_induk', 'ABT-{TAHUN}-{URUT4}'],
      ['format_nomor_anggota', 'ANG-{TAHUN}-{URUT4}'],
      ['format_nomor_transaksi', 'TRX-{TAHUN}{BULAN}-{URUT4}'],
      ['periode_laporan_default', 'BULANAN'],
      ['backup_interval_hours', '24'],
      ['reservasi_aktif', '1'],
      ['denda_aktif', '1'],
      ['denda_per_hari', '1000'],
      ['session_timeout_minutes', '480'],
      [
        'tata_tertib',
        '1. Mengisi daftar kunjungan ketika memasuki perpustakaan.\n2. Menjaga ketenangan, kebersihan, dan ketertiban ruang.\n3. Menempatkan tas/barang sesuai ketentuan sekolah.\n4. Menggunakan koleksi dan fasilitas dengan bertanggung jawab.\n5. Tidak mencoret, melipat, merobek, atau merusak bahan pustaka.\n6. Mengembalikan buku sesuai tanggal yang ditetapkan.\n7. Meminta bantuan petugas apabila mengalami kesulitan menemukan koleksi.\n8. Tidak meminjamkan kartu anggota kepada orang lain.\n9. Penggunaan komputer/internet mengikuti kebijakan keamanan digital sekolah.\n10. Ketentuan penggantian buku hilang/rusak ditetapkan tertulis oleh sekolah dan diterapkan secara adil.',
      ],
      [
        'catatan_asumsi',
        'Kebijakan jam layanan, batas pinjam default (2 buku/7 hari untuk siswa; 5 buku/14 hari untuk guru/staf), serta denda keterlambatan default Rp1.000/hari merupakan nilai awal yang dapat disesuaikan setiap saat melalui menu Sirkulasi atau Pengaturan.',
      ],
    ];
    const stmt = db.prepare('INSERT INTO library_settings (key, value, updated_by) VALUES (?, ?, ?)');
    for (const [k, v] of defaults) {
      stmt.run(k, v, 'system-init');
    }
  } else {
    // Upgrade untouched initial system-init zero-fine defaults so overdue fines work out-of-the-box and remain customizable
    const curActive = db.prepare("SELECT value, updated_by FROM library_settings WHERE key = 'denda_aktif'").get() as
      | { value: string; updated_by: string }
      | undefined;
    const curRate = db.prepare("SELECT value, updated_by FROM library_settings WHERE key = 'denda_per_hari'").get() as
      | { value: string; updated_by: string }
      | undefined;
    if (
      curActive?.updated_by === 'system-init' &&
      curActive.value === '0' &&
      curRate?.updated_by === 'system-init' &&
      curRate.value === '0'
    ) {
      db.prepare("UPDATE library_settings SET value = '1', updated_by = 'system-init-v2' WHERE key = 'denda_aktif'").run();
      db.prepare("UPDATE library_settings SET value = '1000', updated_by = 'system-init-v2' WHERE key = 'denda_per_hari'").run();
    }
  }
  db.prepare(
    "INSERT OR IGNORE INTO library_settings (key, value, updated_by) VALUES ('finance_opening_balance', '0', 'system-init')"
  ).run();
  db.prepare(
    "INSERT OR IGNORE INTO library_settings (key, value, updated_by) VALUES ('google_sheets_auto_sync', '1', 'system-init')"
  ).run();

  const existingSessionSecret = db
    .prepare("SELECT value FROM library_settings WHERE key = 'sipus_session_secret'")
    .get() as { value: string } | undefined;
  if (!existingSessionSecret?.value) {
    const secretVal = crypto.randomBytes(32).toString('hex');
    db.prepare(
      `INSERT INTO library_settings (key, value, updated_by)
       VALUES ('sipus_session_secret', ?, 'system-init')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = 'system-init'
       WHERE library_settings.value = ''`
    ).run(secretVal);
  }

  const envGasUrl = process.env.SIPUS_GAS_URL?.trim();
  if (envGasUrl && /^https:\/\/script\.google\.com\/.*\/exec$/i.test(envGasUrl)) {
    const curGas = db.prepare("SELECT value FROM library_settings WHERE key = 'google_apps_script_url'").get() as
      | { value: string }
      | undefined;
    if (!curGas?.value) {
      db.prepare(
        `INSERT INTO library_settings (key, value, updated_by) VALUES ('google_apps_script_url', ?, 'env-config')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = 'env-config'`
      ).run(envGasUrl);
      db.prepare(
        `INSERT INTO library_settings (key, value, updated_by) VALUES ('sheets_sync_mode', 'apps_script', 'env-config')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = 'env-config'`
      ).run();
      db.prepare(
        `INSERT INTO library_settings (key, value, updated_by) VALUES ('google_sheets_auto_sync', '1', 'env-config')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = 'env-config'`
      ).run();
    }
  }
  const envGasToken = process.env.SIPUS_GAS_TOKEN?.trim();
  if (envGasToken) {
    const curGasToken = db.prepare("SELECT value FROM library_settings WHERE key = 'google_apps_script_token'").get() as
      | { value: string }
      | undefined;
    if (!curGasToken?.value) {
      db.prepare(
        `INSERT INTO library_settings (key, value, updated_by) VALUES ('google_apps_script_token', ?, 'env-config')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = 'env-config'`
      ).run(envGasToken);
    }
  }

  const ayCount = (db.prepare('SELECT COUNT(*) as cnt FROM academic_years').get() as { cnt: number }).cnt;
  if (ayCount === 0) {
    db.prepare('INSERT INTO academic_years (name, start_date, end_date, is_active) VALUES (?, ?, ?, ?)').run(
      '2026/2027',
      '2026-07-01',
      '2027-06-30',
      1
    );
  }

  const activeAy = db.prepare('SELECT id FROM academic_years WHERE is_active = 1 LIMIT 1').get() as
    | { id: number }
    | undefined;
  const ayId = activeAy?.id ?? null;
  const defaultClasses = [
    ['VII-A', 'Kelas VII'],
    ['VII-B', 'Kelas VII'],
    ['VIII-A', 'Kelas VIII'],
    ['VIII-B', 'Kelas VIII'],
    ['IX-A', 'Kelas IX'],
    ['IX-B', 'Kelas IX'],
    ['XA', 'Kelas X'],
    ['XB', 'Kelas X'],
    ['XIA', 'Kelas XI'],
    ['XIB', 'Kelas XI'],
    ['XIIA', 'Kelas XII'],
    ['XIIB', 'Kelas XII'],
    ['Guru & Staf', 'Pendidik/Tenaga Kependidikan'],
    ['UMUM', 'Umum / Masyarakat'],
  ];
  const classStmt = db.prepare(
    'INSERT OR IGNORE INTO classes (name, level, academic_year_id, is_active) VALUES (?, ?, ?, 1)'
  );
  for (const [name, level] of defaultClasses) {
    classStmt.run(name, level, ayId);
  }

  const catCount = (db.prepare('SELECT COUNT(*) as cnt FROM categories').get() as { cnt: number }).cnt;
  if (catCount === 0) {
    const defaultCats = [
      ['000', 'Karya Umum & Komputer', '000', 'Ensiklopedia, ilmu komputer, informasi umum'],
      ['200', 'Agama Islam & Karakter', '200', 'Al-Quran, Hadits, Fiqih, Akidah Akhlak, SKI'],
      ['300', 'Ilmu Sosial & PPKn', '300', 'Ilmu sosial, kewarganegaraan, ekonomi'],
      ['400', 'Bahasa (Indonesia, Arab, Inggris)', '400', 'Kamus, tata bahasa, linguistik'],
      ['500', 'Matematika & IPA', '500', 'Matematika, fisika, biologi, kimia'],
      ['600', 'Teknologi & Keterampilan', '600', 'Prakarya, informatika terapan, kesehatan'],
      ['800', 'Sastra & Fiksi Remaja', '800', 'Novel edukatif, cerpen, puisi, antologi'],
      ['900', 'Sejarah & Geografi', '900', 'Sejarah nasional, dunia, biografi, peta'],
      ['REF', 'Koleksi Referensi (Tidak Dipinjamkan)', '030', 'Kamus besar, ensiklopedia, atlas'],
    ];
    const stmt = db.prepare(
      'INSERT INTO categories (code, name, ddc_prefix, description, is_active) VALUES (?, ?, ?, ?, 1)'
    );
    for (const c of defaultCats) stmt.run(...c);
  }

  const rackCount = (db.prepare('SELECT COUNT(*) as cnt FROM racks').get() as { cnt: number }).cnt;
  if (rackCount === 0) {
    const defaultRacks = [
      ['R-01', 'Rak Utama Agama & Karakter', 'Sisi Timur Ruang Layanan'],
      ['R-02', 'Rak Sains, Matematika & Teknologi', 'Sisi Tengah Baris 1'],
      ['R-03', 'Rak Bahasa, Sosial & Sejarah', 'Sisi Tengah Baris 2'],
      ['R-04', 'Rak Fiksi, Sastra & Literasi', 'Sudut Baca Siswa'],
      ['R-REF', 'Rak Referensi & Majalah', 'Dekat Meja Petugas (Baca di Tempat)'],
    ];
    const stmt = db.prepare('INSERT INTO racks (code, name, location_detail, is_active) VALUES (?, ?, ?, 1)');
    for (const r of defaultRacks) stmt.run(...r);
  }

  const srcCount = (db.prepare('SELECT COUNT(*) as cnt FROM acquisition_sources').get() as { cnt: number }).cnt;
  if (srcCount === 0) {
    const sources = [
      ['Pembelian Dana BOS', 'Pengadaan resmi menggunakan anggaran sekolah / BOS'],
      ['Hibah Pemerintah / Dinas', 'Bantuan buku dari Kemendikdasmen / Dinas Pendidikan'],
      ['Wakaf / Sumbangan Wali Murid', 'Hibah buku layak baca dari komite/orang tua/alumni'],
      ['Hadiah / Penghargaan', 'Koleksi dari lomba atau instansi mitra'],
    ];
    const stmt = db.prepare('INSERT INTO acquisition_sources (name, description, is_active) VALUES (?, ?, 1)');
    for (const s of sources) stmt.run(...s);
  }

  const defaultMemberTypes = [
    ['SISWA', 'Siswa SMP (Asumsi: maks 2 buku / 7 hari)', 2, 7, 1, 7, 0],
    ['SISWA_SMA', 'Siswa SMA / MA (Asumsi: maks 2 buku / 7 hari)', 2, 7, 1, 7, 0],
    ['GURU', 'Guru & Pendidik (Asumsi: maks 5 buku / 14 hari)', 5, 14, 2, 7, 1],
    ['STAF', 'Tenaga Kependidikan / Staf', 3, 14, 1, 7, 0],
    ['UMUM', 'Umum / Masyarakat', 2, 7, 1, 7, 0],
  ];
  const mtStmt = db.prepare(
    'INSERT OR IGNORE INTO member_types (code, name, max_loans, loan_days, max_extensions, extension_days, can_borrow_reference, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)'
  );
  for (const t of defaultMemberTypes) mtStmt.run(...t);

  // Seed official SOP-01..SOP-09 & Checklist Pengelolaan baseline from Paket Administrasi v1.0 if admin_documents empty
  const docCount = (db.prepare('SELECT COUNT(*) as cnt FROM admin_documents').get() as { cnt: number }).cnt;
  if (docCount === 0) {
    const sops = [
      ['SOP-01', 'SOP-01 Pendaftaran Anggota', 'Menerima data siswa/guru resmi, memeriksa kelengkapan identitas minimal, menerbitkan nomor anggota unik, status aktif, dan menyampaikan tata tertib.'],
      ['SOP-02', 'SOP-02 Pengolahan Koleksi Baru', 'Memeriksa kesesuaian judul/eksemplar/kondisi, mencatat sumber perolehan, menentukan subjek & DDC, memberi nomor induk unik, dan menata di rak.'],
      ['SOP-03', 'SOP-03 Peminjaman Buku', 'Memeriksa kartu anggota, status aktif, batas pinjam, dan status buku; mencatat transaksi dengan penguncian stok menjadi DIPINJAM.'],
      ['SOP-04', 'SOP-04 Pengembalian dan Perpanjangan', 'Mencocokkan transaksi aktif, memeriksa kondisi fisik buku, mencatat tanggal kembali, memulihkan status TERSEDIA atau proses perpanjangan sesuai antrean.'],
      ['SOP-05', 'SOP-05 Penanganan Buku Hilang/Rusak/Terlambat', 'Mencatat pada register F-04, menghubungi anggota secara sopan, merujuk kebijakan tertulis sekolah, serta mendokumentasikan penyelesaian tanpa mempermalukan siswa.'],
      ['SOP-06', 'SOP-06 Kunjungan dan Penggunaan Ruang', 'Pengunjung mengisi daftar kunjungan individu/rombongan, mencatat tujuan ringkas, menggunakan ruang tertib, dan petugas merekap harian.'],
      ['SOP-07', 'SOP-07 Stock Opname', 'Menetapkan jadwal dan tim, memeriksa keberadaan & kondisi per nomor induk, mencatat temuan (sesuai/tidak ditemukan/rusak), dan membuat berita acara F-09.'],
      ['SOP-08', 'SOP-08 Pemeliharaan Ruang dan Koleksi', 'Memeriksa kebersihan, debu, kebocoran, hama, pencahayaan, ventilasi, dan kelembapan melalui checklist F-08 secara berkala.'],
      ['SOP-09', 'SOP-09 Pelaporan dan Pencadangan Data', 'Memvalidasi kelengkapan transaksi akhir periode, menyusun laporan agregat tanpa PII siswa berlebih, dan menyimpan backup terverifikasi.'],
    ];
    const insertDoc = db.prepare(
      `INSERT INTO admin_documents (doc_type, doc_number, doc_date, title, party_unit, summary, metadata_json, status, created_by, approved_by, approved_at)
       VALUES (?, ?, '2026-07-01', ?, 'Perpustakaan SMP IT Al Bashiroh Turen', ?, '{}', 'DISETUJUI', 'system-init', 'Paket Administrasi v1.0', datetime('now'))`
    );
    for (const [num, title, summary] of sops) {
      insertDoc.run('SOP', num, title, summary);
    }

    const workPrograms = [
      ['PK-01', 'Validasi data anggota', 'Awal tahun pelajaran', 'Data anggota aktif diperbarui', 'Petugas Layanan', 'Daftar anggota aktif'],
      ['PK-02', 'Inventarisasi dan katalogisasi koleksi', 'Berkala', 'Koleksi memiliki nomor induk dan lokasi rak', 'Petugas / Kepala Perpustakaan', 'Database koleksi'],
      ['PK-03', 'Layanan sirkulasi dan kunjungan', 'Harian', 'Transaksi dan kunjungan tercatat lengkap', 'Petugas Layanan', 'Register sirkulasi & kunjungan'],
      ['PK-04', 'Gerakan membaca / literasi', 'Bulanan', 'Kegiatan terlaksana dan terdokumentasi', 'Tim Literasi', 'Jurnal membaca / dokumentasi'],
      ['PK-05', 'Promosi koleksi dan rekomendasi bacaan', 'Bulanan', 'Ada publikasi / display koleksi baru', 'Tim Literasi & Petugas', 'Dokumentasi display/OPAC'],
      ['PK-06', 'Pemeliharaan ruang dan koleksi', 'Mingguan/Bulanan', 'Checklist F-08 terisi & tindak lanjut dilakukan', 'Petugas Layanan', 'Checklist F-08'],
      ['PK-07', 'Stock opname koleksi', 'Semester/Tahunan', 'Selisih koleksi teridentifikasi', 'Tim Pemeriksa', 'Berita acara F-09'],
      ['PK-08', 'Evaluasi layanan dan survei pemustaka', 'Semester', 'Ada hasil survei F-06 dan tindak lanjut', 'Kepala Perpustakaan', 'Rekap survei F-06'],
      ['PK-09', 'Penyusunan laporan berkala', 'Bulanan/Semester/Tahunan', 'Laporan diserahkan dan divalidasi tepat waktu', 'Kepala Perpustakaan', 'Laporan tervalidasi'],
      ['PK-10', 'Perencanaan pengadaan koleksi', 'Tahunan', 'Daftar prioritas usulan F-01 dan anggaran tersedia', 'Kepala Perpustakaan & Kepsek', 'Rencana kebutuhan & F-01'],
    ];
    for (const [num, title, waktu, indikator, pj, bukti] of workPrograms) {
      db.prepare(
        `INSERT INTO admin_documents (doc_type, doc_number, doc_date, title, party_unit, summary, metadata_json, status, created_by)
         VALUES ('PROGRAM_KERJA', ?, '2026-07-01', ?, ?, ?, ?, 'DISETUJUI', 'system-init')`
      ).run(
        num,
        title,
        pj,
        `Waktu: ${waktu} | Indikator: ${indikator} | Bukti: ${bukti}`,
        JSON.stringify({ waktu, indikator, penanggung_jawab: pj, bukti, realisasi: 'TERJADWAL' })
      );
    }

    const checklistItems = [
      'SK pendirian/penetapan perpustakaan tersedia',
      'SK kepala perpustakaan dan struktur organisasi tersedia',
      'Program kerja dan anggaran disahkan',
      'Tata tertib dan SOP dipublikasikan',
      'Semua koleksi yang dimiliki tercatat dalam buku induk',
      'Setiap eksemplar memiliki kode/nomor inventaris yang unik',
      'Data anggota diperbarui dan aksesnya dibatasi',
      'Transaksi peminjaman dan pengembalian tercatat',
      'Kunjungan harian direkap',
      'Jadwal kebersihan dan pemeriksaan ruang berjalan',
      'Stock opname dilaksanakan sesuai jadwal',
      'Laporan bulanan/semester/tahunan tersedia',
      'Data digital dicadangkan dan dapat dipulihkan',
      'Program literasi terlaksana dan dievaluasi',
    ];
    db.prepare(
      `INSERT INTO admin_documents (doc_type, doc_number, doc_date, title, party_unit, summary, metadata_json, status, created_by)
       VALUES ('CHECKLIST_PENGELOLAAN', 'CHK-2026', '2026-07-01', 'Checklist Pengelolaan Perpustakaan Sekolah', 'Kepala Perpustakaan', '14 Butir Evaluasi Kesiapan Pengelolaan Perpustakaan', ?, 'DIAJUKAN', 'system-init')`
    ).run(
      JSON.stringify({
        items: checklistItems.map((label, idx) => ({
          id: idx + 1,
          label,
          checked: idx >= 3 && idx <= 8, // technical modules already supported in SIPUS
        })),
      })
    );
  }
}
