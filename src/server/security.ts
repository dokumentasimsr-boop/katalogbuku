import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Request, Response, NextFunction } from 'express';
import type { AuthUser, StaffRole } from '../shared/types.ts';

const RUNTIME_SESSION_SECRET = process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');
export const SESSION_COOKIE_NAME = 'sipus_session';

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
  sessionTokenHash?: string;
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, storedHash: string, storedSalt: string): boolean {
  if (!password || !storedHash || !storedSalt) return false;
  const derived = crypto.scryptSync(password, storedSalt, 64);
  const storedBuf = Buffer.from(storedHash, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function validatePasswordStrength(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Kata sandi minimal 8 karakter.';
  }
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Kata sandi harus mengandung kombinasi huruf dan angka.';
  }
  return null;
}

export function hashSessionToken(token: string): string {
  return crypto.createHmac('sha256', RUNTIME_SESSION_SECRET).update(token).digest('hex');
}

export function createSession(db: DatabaseSync, userId: number, timeoutMinutes = 480): { token: string; expiresAt: string } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(token);
  const expiresDate = new Date(Date.now() + timeoutMinutes * 60_000);
  const expiresAt = expiresDate.toISOString();
  db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
    userId,
    tokenHash,
    expiresAt
  );
  return { token, expiresAt };
}

export function revokeSession(db: DatabaseSync, tokenHash: string): void {
  db.prepare("UPDATE sessions SET revoked_at = datetime('now') WHERE token_hash = ?").run(tokenHash);
}

export function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      result[k] = decodeURIComponent(v);
    } catch {
      result[k] = v;
    }
  }
  return result;
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string' && proto.split(',')[0].trim() === 'https') return true;
  return false;
}

export function setSessionCookie(req: Request, res: Response, token: string, maxAgeSeconds: number): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function extractTokenFromRequest(req: Request): { token: string | null; viaCookie: boolean } {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const t = authHeader.slice(7).trim();
    if (t) return { token: t, viaCookie: false };
  }
  const cookies = parseCookies(req);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

export function attachAuthMiddleware(db: DatabaseSync) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
    const { token } = extractTokenFromRequest(req);
    if (!token) return next();

    const tokenHash = hashSessionToken(token);
    const row = db
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.role, u.is_active, u.last_login_at, s.expires_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.revoked_at IS NULL`
      )
      .get(tokenHash) as (AuthUser & { expires_at: string }) | undefined;

    if (row && row.is_active === 1 && new Date(row.expires_at).getTime() > Date.now()) {
      req.user = {
        id: row.id,
        username: row.username,
        full_name: row.full_name,
        email: row.email,
        role: row.role,
        is_active: row.is_active,
        last_login_at: row.last_login_at,
      };
      req.sessionTokenHash = tokenHash;
    }
    next();
  };
}

export function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction) {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return next();
  }
  const { viaCookie } = extractTokenFromRequest(req);
  // If authenticated via cookie (not Bearer), verify CSRF custom header or matching Origin
  if (viaCookie) {
    const xRequestedWith = req.headers['x-requested-with'];
    if (xRequestedWith === 'SIPUS-Client') {
      return next();
    }
    const origin = req.headers.origin;
    const host = (req.headers['x-forwarded-host'] || req.headers.host) as string | undefined;
    if (origin && host) {
      try {
        const parsedOrigin = new URL(origin);
        if (parsedOrigin.host === host) {
          return next();
        }
      } catch {
        // invalid origin
      }
    }
    return res.status(403).json({ error: 'Validasi keamanan CSRF gagal. Muat ulang halaman.' });
  }
  next();
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ error: 'Sesi tidak valid atau telah berakhir. Silakan masuk kembali.' });
  }
  next();
}

export function requireRoles(...allowedRoles: StaffRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Autentikasi diperlukan.' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Akses ditolak: peran Anda tidak memiliki izin untuk tindakan ini.' });
    }
    next();
  };
}

export function cleanStr(val: unknown, maxLen = 500): string {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function sanitizeUrl(url: unknown): string {
  const str = cleanStr(url, 2000);
  if (!str) return '';
  if (str.startsWith('/')) return str;
  if (str.startsWith('data:image/png;base64,') || str.startsWith('data:image/jpeg;base64,') || str.startsWith('data:image/webp;base64,')) {
    return str;
  }
  try {
    const parsed = new URL(str);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return '';
}

export function sanitizeCsvCell(val: unknown): string {
  const str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || '';
}
