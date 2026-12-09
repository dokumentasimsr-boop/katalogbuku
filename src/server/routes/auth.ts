import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { withImmediateTransaction } from '../db.ts';
import { writeAuditLog } from '../audit.ts';
import {
  type AuthenticatedRequest,
  cleanStr,
  clearSessionCookie,
  createSession,
  getClientIp,
  hashPassword,
  requireAuth,
  requireRoles,
  revokeSession,
  setSessionCookie,
  validatePasswordStrength,
  verifyPassword,
} from '../security.ts';
import type { StaffRole } from '../../shared/types.ts';

const VALID_ROLES: StaffRole[] = ['SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS', 'KEPALA_SEKOLAH'];

export function createAuthRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/auth/status', (req: AuthenticatedRequest, res) => {
    const cntRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
    res.json({
      needsSetup: cntRow.cnt === 0,
      user: req.user ?? null,
    });
  });

  router.post('/auth/setup', (req: AuthenticatedRequest, res) => {
    const username = cleanStr(req.body?.username, 50).toLowerCase();
    const fullName = cleanStr(req.body?.full_name, 120);
    const email = cleanStr(req.body?.email, 120);
    const password = String(req.body?.password ?? '');

    if (!username || !/^[a-z0-9._-]{3,50}$/.test(username)) {
      return res.status(400).json({ error: 'Username harus 3–50 karakter (huruf kecil, angka, titik, garis bawah, strip).' });
    }
    if (!fullName) {
      return res.status(400).json({ error: 'Nama lengkap wajib diisi.' });
    }
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) {
      return res.status(400).json({ error: pwdErr });
    }

    try {
      const result = withImmediateTransaction(db, () => {
        const cntRow = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
        if (cntRow.cnt > 0) {
          throw new Error('ALREADY_INITIALIZED');
        }
        const { hash, salt } = hashPassword(password);
        const info = db
          .prepare(
            `INSERT INTO users (username, full_name, email, role, password_hash, password_salt, is_active, last_login_at)
             VALUES (?, ?, ?, 'SUPER_ADMIN', ?, ?, 1, datetime('now'))`
          )
          .run(username, fullName, email, hash, salt);

        const userId = Number(info.lastInsertRowid);
        const session = createSession(db, userId, 480);

        writeAuditLog(db, {
          userId,
          username,
          userRole: 'SUPER_ADMIN',
          action: 'INITIAL_SUPER_ADMIN_SETUP',
          entityType: 'USER',
          entityId: userId,
          ipAddress: getClientIp(req),
        });

        const user = db
          .prepare('SELECT id, username, full_name, email, role, is_active, last_login_at FROM users WHERE id = ?')
          .get(userId);
        return { user, token: session.token, expiresAt: session.expiresAt };
      });

      setSessionCookie(req, res, result.token, 480 * 60);
      return res.status(201).json(result);
    } catch (err) {
      if (err instanceof Error && err.message === 'ALREADY_INITIALIZED') {
        return res.status(409).json({ error: 'Akun awal sistem sudah dibuat. Silakan masuk menggunakan form login.' });
      }
      throw err;
    }
  });

  router.post('/auth/login', (req: AuthenticatedRequest, res) => {
    const username = cleanStr(req.body?.username, 50).toLowerCase();
    const password = String(req.body?.password ?? '');
    const ip = getClientIp(req);

    if (!username || !password) {
      return res.status(400).json({ error: 'Username dan kata sandi wajib diisi.' });
    }

    const row = db
      .prepare('SELECT * FROM users WHERE lower(username) = ?')
      .get(username) as
      | {
          id: number;
          username: string;
          full_name: string;
          email: string;
          role: StaffRole;
          password_hash: string;
          password_salt: string;
          is_active: number;
        }
      | undefined;

    if (!row || !verifyPassword(password, row.password_hash, row.password_salt)) {
      writeAuditLog(db, {
        username,
        userRole: 'ANON',
        action: 'LOGIN_FAILED',
        entityType: 'AUTH',
        ipAddress: ip,
      });
      return res.status(401).json({ error: 'Username atau kata sandi salah.' });
    }

    if (row.is_active !== 1) {
      writeAuditLog(db, {
        userId: row.id,
        username: row.username,
        userRole: row.role,
        action: 'LOGIN_BLOCKED_INACTIVE',
        entityType: 'AUTH',
        ipAddress: ip,
      });
      return res.status(403).json({ error: 'Akun Anda dinonaktifkan. Hubungi Super Admin.' });
    }

    const timeoutSetting = db
      .prepare("SELECT value FROM library_settings WHERE key = 'session_timeout_minutes'")
      .get() as { value: string } | undefined;
    const timeoutMinutes = Math.max(15, Math.min(1440, Number(timeoutSetting?.value || 480)));

    db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(row.id);
    const session = createSession(db, row.id, timeoutMinutes);

    writeAuditLog(db, {
      userId: row.id,
      username: row.username,
      userRole: row.role,
      action: 'LOGIN_SUCCESS',
      entityType: 'AUTH',
      entityId: row.id,
      ipAddress: ip,
    });

    setSessionCookie(req, res, session.token, timeoutMinutes * 60);
    return res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: row.id,
        username: row.username,
        full_name: row.full_name,
        email: row.email,
        role: row.role,
        is_active: row.is_active,
        last_login_at: new Date().toISOString(),
      },
    });
  });

  router.post('/auth/logout', (req: AuthenticatedRequest, res) => {
    if (req.sessionTokenHash) {
      revokeSession(db, req.sessionTokenHash, req.user?.id);
    }
    if (req.user) {
      writeAuditLog(db, {
        userId: req.user.id,
        username: req.user.username,
        userRole: req.user.role,
        action: 'LOGOUT',
        entityType: 'AUTH',
        ipAddress: getClientIp(req),
      });
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.post('/auth/change-password', requireAuth, (req: AuthenticatedRequest, res) => {
    const currentPassword = String(req.body?.currentPassword ?? '');
    const newPassword = String(req.body?.newPassword ?? '');
    const pwdErr = validatePasswordStrength(newPassword);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    const row = db
      .prepare('SELECT password_hash, password_salt FROM users WHERE id = ?')
      .get(req.user!.id) as { password_hash: string; password_salt: string } | undefined;
    if (!row || !verifyPassword(currentPassword, row.password_hash, row.password_salt)) {
      return res.status(400).json({ error: 'Kata sandi saat ini tidak sesuai.' });
    }

    const { hash, salt } = hashPassword(newPassword);
    db.prepare("UPDATE users SET password_hash = ?, password_salt = ?, updated_at = datetime('now') WHERE id = ?").run(
      hash,
      salt,
      req.user!.id
    );
    writeAuditLog(db, {
      userId: req.user!.id,
      username: req.user!.username,
      userRole: req.user!.role,
      action: 'PASSWORD_CHANGED',
      entityType: 'USER',
      entityId: req.user!.id,
      ipAddress: getClientIp(req),
    });
    res.json({ ok: true });
  });

  router.get('/users', requireAuth, requireRoles('SUPER_ADMIN'), (_req, res) => {
    const users = db
      .prepare(
        'SELECT id, username, full_name, email, role, is_active, created_at, updated_at, last_login_at FROM users ORDER BY id ASC'
      )
      .all();
    res.json({ users });
  });

  router.post('/users', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    const username = cleanStr(req.body?.username, 50).toLowerCase();
    const fullName = cleanStr(req.body?.full_name, 120);
    const email = cleanStr(req.body?.email, 120);
    const role = cleanStr(req.body?.role, 30) as StaffRole;
    const password = String(req.body?.password ?? '');

    if (!username || !/^[a-z0-9._-]{3,50}$/.test(username)) {
      return res.status(400).json({ error: 'Username harus 3–50 karakter (huruf kecil, angka, titik, garis bawah, strip).' });
    }
    if (!fullName) return res.status(400).json({ error: 'Nama lengkap wajib diisi.' });
    if (!VALID_ROLES.includes(role)) return res.status(400).json({ error: 'Peran pengguna tidak valid.' });
    const pwdErr = validatePasswordStrength(password);
    if (pwdErr) return res.status(400).json({ error: pwdErr });

    const exists = db.prepare('SELECT id FROM users WHERE lower(username) = ?').get(username);
    if (exists) return res.status(409).json({ error: 'Username sudah digunakan.' });

    const { hash, salt } = hashPassword(password);
    const info = db
      .prepare(
        `INSERT INTO users (username, full_name, email, role, password_hash, password_salt, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`
      )
      .run(username, fullName, email, role, hash, salt);

    const userId = Number(info.lastInsertRowid);
    writeAuditLog(db, {
      userId: req.user!.id,
      username: req.user!.username,
      userRole: req.user!.role,
      action: 'USER_CREATED',
      entityType: 'USER',
      entityId: userId,
      detail: { createdUsername: username, role },
      ipAddress: getClientIp(req),
    });

    const user = db
      .prepare('SELECT id, username, full_name, email, role, is_active, created_at, last_login_at FROM users WHERE id = ?')
      .get(userId);
    res.status(201).json({ user });
  });

  router.patch('/users/:id', requireAuth, requireRoles('SUPER_ADMIN'), (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT id, username, role, is_active FROM users WHERE id = ?').get(id) as
      | { id: number; username: string; role: StaffRole; is_active: number }
      | undefined;
    if (!existing) return res.status(404).json({ error: 'Pengguna tidak ditemukan.' });

    const fullName = req.body?.full_name !== undefined ? cleanStr(req.body.full_name, 120) : undefined;
    const email = req.body?.email !== undefined ? cleanStr(req.body.email, 120) : undefined;
    const role = req.body?.role !== undefined ? (cleanStr(req.body.role, 30) as StaffRole) : undefined;
    const isActive = req.body?.is_active !== undefined ? (req.body.is_active ? 1 : 0) : undefined;
    const newPassword = req.body?.password ? String(req.body.password) : undefined;

    if (role !== undefined && !VALID_ROLES.includes(role)) {
      return res.status(400).json({ error: 'Peran pengguna tidak valid.' });
    }
    if (id === req.user!.id && isActive === 0) {
      return res.status(400).json({ error: 'Tidak dapat menonaktifkan akun Anda sendiri yang sedang aktif.' });
    }
    if (newPassword !== undefined) {
      const pwdErr = validatePasswordStrength(newPassword);
      if (pwdErr) return res.status(400).json({ error: pwdErr });
    }

    if (fullName !== undefined) db.prepare('UPDATE users SET full_name = ? WHERE id = ?').run(fullName, id);
    if (email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, id);
    if (role !== undefined) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    if (isActive !== undefined) {
      db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(isActive, id);
      if (isActive === 0) {
        db.prepare("UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ?").run(id);
      }
    }
    if (newPassword !== undefined) {
      const { hash, salt } = hashPassword(newPassword);
      db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, id);
      db.prepare("UPDATE sessions SET revoked_at = datetime('now') WHERE user_id = ?").run(id);
    }
    db.prepare("UPDATE users SET updated_at = datetime('now') WHERE id = ?").run(id);

    writeAuditLog(db, {
      userId: req.user!.id,
      username: req.user!.username,
      userRole: req.user!.role,
      action: 'USER_UPDATED',
      entityType: 'USER',
      entityId: id,
      detail: { role, isActive, passwordReset: Boolean(newPassword) },
      ipAddress: getClientIp(req),
    });

    const user = db
      .prepare('SELECT id, username, full_name, email, role, is_active, created_at, updated_at, last_login_at FROM users WHERE id = ?')
      .get(id);
    res.json({ user });
  });

  return router;
}
