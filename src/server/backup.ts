import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { isServerlessRuntime, withImmediateTransaction } from './db.ts';
import { writeAuditLog } from './audit.ts';

const BACKUP_TABLES = [
  'library_settings',
  'academic_years',
  'classes',
  'categories',
  'racks',
  'acquisition_sources',
  'member_types',
  'book_titles',
  'book_copies',
  'catalog_history',
  'members',
  'loans',
  'reservations',
  'circulation_incidents',
  'visits',
  'inventory_assets',
  'inventory_maintenance',
  'literacy_programs',
  'reading_journals',
  'satisfaction_surveys',
  'admin_documents',
  'stock_opnames',
  'stock_opname_items',
  'report_validations',
] as const;

export interface BackupSnapshot {
  version: string;
  created_at: string;
  created_by: string;
  backup_type: 'OTOMATIS' | 'MANUAL' | 'PRA_RESTORE';
  tables: Record<string, Array<Record<string, unknown>>>;
}

export function resolveBackupDir(customDir?: string): string {
  if (customDir) return customDir;
  const envDir = process.env.SIPUS_BACKUP_DIR?.trim();
  if (envDir) return path.resolve(process.cwd(), envDir);
  if (isServerlessRuntime()) {
    return path.join(os.tmpdir(), 'sipus-data', 'backups');
  }
  const localDir = path.resolve(process.cwd(), 'data', 'backups');
  try {
    if (!fs.existsSync(localDir)) fs.mkdirSync(localDir, { recursive: true });
    fs.accessSync(localDir, fs.constants.W_OK);
    return localDir;
  } catch {
    return path.join(os.tmpdir(), 'sipus-data', 'backups');
  }
}

export function createBackupSnapshot(
  db: DatabaseSync,
  createdBy: string,
  backupType: 'OTOMATIS' | 'MANUAL' | 'PRA_RESTORE' = 'MANUAL',
  customDir?: string
): { id: number; filename: string; size_bytes: number; checksum_sha256: string; record_counts: Record<string, number> } {
  const dir = resolveBackupDir(customDir);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const counts: Record<string, number> = {};

  for (const table of BACKUP_TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
    tables[table] = rows;
    counts[table] = rows.length;
  }

  const snapshot: BackupSnapshot = {
    version: '1.0',
    created_at: new Date().toISOString(),
    created_by: createdBy,
    backup_type: backupType,
    tables,
  };

  const jsonPayload = JSON.stringify(snapshot, null, 2);
  const checksum = crypto.createHash('sha256').update(jsonPayload).digest('hex');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const suffix = crypto.randomBytes(3).toString('hex');
  const filename = `sipus-backup-${backupType.toLowerCase()}-${stamp}-${suffix}.json`;
  const filePath = path.resolve(dir, filename);
  if (!filePath.startsWith(dir + path.sep)) {
    throw new Error('Invalid backup target path');
  }

  fs.writeFileSync(filePath, jsonPayload, 'utf8');
  const sizeBytes = Buffer.byteLength(jsonPayload, 'utf8');

  const info = db
    .prepare(
      `INSERT INTO backups (filename, backup_type, size_bytes, checksum_sha256, record_counts_json, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(filename, backupType, sizeBytes, checksum, JSON.stringify(counts), createdBy);

  writeAuditLog(db, {
    username: createdBy,
    action: 'BACKUP_CREATED',
    entityType: 'BACKUP',
    entityId: Number(info.lastInsertRowid),
    detail: { filename, backupType, sizeBytes, counts },
  });

  return {
    id: Number(info.lastInsertRowid),
    filename,
    size_bytes: sizeBytes,
    checksum_sha256: checksum,
    record_counts: counts,
  };
}

export function verifyAndReadBackupFile(filename: string, customDir?: string): { snapshot: BackupSnapshot; checksum: string } {
  const dir = resolveBackupDir(customDir);
  const safeName = path.basename(filename);
  const filePath = path.resolve(dir, safeName);
  if (!filePath.startsWith(dir + path.sep)) {
    throw new Error('Nama file backup tidak valid.');
  }
  if (!fs.existsSync(filePath)) {
    throw new Error('File backup tidak ditemukan.');
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const checksum = crypto.createHash('sha256').update(raw).digest('hex');
  const parsed = JSON.parse(raw) as BackupSnapshot;
  if (!parsed || typeof parsed !== 'object' || !parsed.tables) {
    throw new Error('Struktur file backup rusak atau tidak valid.');
  }
  return { snapshot: parsed, checksum };
}

export function restoreFromBackupSnapshot(
  db: DatabaseSync,
  snapshot: BackupSnapshot,
  restoredBy: string,
  customDir?: string
): Record<string, number> {
  // Always create a safety pre-restore snapshot first
  createBackupSnapshot(db, restoredBy, 'PRA_RESTORE', customDir);

  const restoredCounts: Record<string, number> = {};

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    withImmediateTransaction(db, () => {
      // Clear tables in reverse dependency order
      for (const table of [...BACKUP_TABLES].reverse()) {
        db.exec(`DELETE FROM ${table}`);
      }

      for (const table of BACKUP_TABLES) {
        const rows = snapshot.tables[table];
        if (!Array.isArray(rows) || rows.length === 0) {
          restoredCounts[table] = 0;
          continue;
        }
        const columns = Object.keys(rows[0]).filter((col) => /^[a-zA-Z0-9_]+$/.test(col));
        if (columns.length === 0) {
          restoredCounts[table] = 0;
          continue;
        }
        const placeholders = columns.map(() => '?').join(', ');
        const stmt = db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`);
        for (const row of rows) {
          const vals = columns.map((c) => {
            const v = row[c];
            return v === undefined ? null : (v as string | number | null);
          });
          stmt.run(...vals);
        }
        restoredCounts[table] = rows.length;
      }
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  writeAuditLog(db, {
    username: restoredBy,
    action: 'BACKUP_RESTORED',
    entityType: 'BACKUP',
    entityId: snapshot.created_at,
    detail: { restoredCounts },
  });

  return restoredCounts;
}
