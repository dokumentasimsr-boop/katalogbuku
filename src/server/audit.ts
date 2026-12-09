import type { DatabaseSync } from 'node:sqlite';

export interface AuditInput {
  userId?: number | null;
  username?: string;
  userRole?: string;
  action: string;
  entityType: string;
  entityId?: string | number;
  detail?: Record<string, unknown>;
  ipAddress?: string;
}

export function writeAuditLog(db: DatabaseSync, entry: AuditInput): void {
  try {
    db.prepare(
      `INSERT INTO audit_logs (user_id, username, user_role, action, entity_type, entity_id, detail_json, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      entry.userId ?? null,
      entry.username ?? 'system',
      entry.userRole ?? 'SYSTEM',
      entry.action,
      entry.entityType,
      String(entry.entityId ?? ''),
      JSON.stringify(entry.detail ?? {}),
      entry.ipAddress ?? ''
    );
  } catch (err) {
    console.error('Failed to write audit log:', err);
  }
}
