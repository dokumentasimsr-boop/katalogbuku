import crypto from 'node:crypto';
import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { writeAuditLog } from '../audit.ts';
import {
  cancelTimedAutoSyncResume,
  connectAppsScriptBridge,
  createSipusSpreadsheet,
  ensureSipusTabs,
  generateAppsScriptCode,
  getOrCreateAppsScriptSyncToken,
  getSheetsIntegrationStatus,
  hasActiveStockOpnameSession,
  installAppsScriptAutoTriggersRemote,
  parseSpreadsheetId,
  pullSheetsToDatabase,
  pullSheetsToDatabaseAuto,
  pushDatabaseToSheets,
  pushDatabaseToSheetsAuto,
  resolveSyncTarget,
  resumeAndSyncAfterStockOpname,
  setAppsScriptAutoSyncRemote,
  setAutoSyncPauseState,
  syncAutoWithSheetsAuto,
} from '../sheetsSync.ts';
import {
  type AuthenticatedRequest,
  cleanStr,
  getClientIp,
  requireAuth,
  requireRoles,
} from '../security.ts';

function sanitizeAppOrigin(raw: string | undefined): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    return parsed.origin.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

function resolvePublicAppUrl(req: express.Request, preferredUrl?: string): string {
  const candidates: string[] = [];
  const pref = sanitizeAppOrigin(preferredUrl);
  if (pref) candidates.push(pref);

  const envUrl = sanitizeAppOrigin(process.env.APP_URL);
  if (envUrl) candidates.push(envUrl);

  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    const prodUrl = sanitizeAppOrigin(`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`);
    if (prodUrl) candidates.push(prodUrl);
  }
  if (process.env.VERCEL_URL) {
    const vercelUrl = sanitizeAppOrigin(`https://${process.env.VERCEL_URL}`);
    if (vercelUrl) candidates.push(vercelUrl);
  }

  const host = req.get('x-forwarded-host') || req.get('host') || '';
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  if (host) {
    const reqOrigin = sanitizeAppOrigin(`${proto}://${host}`);
    if (reqOrigin) candidates.push(reqOrigin);
  }

  const nonLoopback = candidates.find((c) => !isLoopbackOrigin(c));
  return nonLoopback || candidates[0] || '';
}

function tokensMatchTimingSafe(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const a = crypto.createHash('sha256').update(expected).digest();
  const b = crypto.createHash('sha256').update(provided).digest();
  return crypto.timingSafeEqual(a, b);
}

function getSetting(db: DatabaseSync, key: string): string {
  const row = db.prepare('SELECT value FROM library_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value || '';
}

function upsertSetting(db: DatabaseSync, key: string, value: string, updatedBy: string) {
  db.prepare(
    `INSERT INTO library_settings (key, value, updated_at, updated_by)
     VALUES (?, ?, datetime('now'), ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by`
  ).run(key, value, updatedBy);
}

function extractGoogleToken(req: express.Request): string {
  const token = req.headers['x-google-access-token'];
  return typeof token === 'string' ? token.trim() : '';
}

function handleSyncError(res: express.Response, err: unknown, fallback: string) {
  const statusCode =
    err && typeof err === 'object' && 'statusCode' in err && typeof (err as any).statusCode === 'number'
      ? (err as any).statusCode
      : 400;
  const msg = err instanceof Error ? err.message : fallback;
  if (statusCode === 401 || statusCode === 403) {
    return res.status(statusCode).json({
      error: `Akses Google Sheets ditolak atau token berakhir (${msg}). Periksa izin Spreadsheet atau masuk ulang dengan Google.`,
    });
  }
  return res.status(statusCode >= 400 && statusCode < 600 ? statusCode : 400).json({ error: msg || fallback });
}

export function createSheetsRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/sheets/status', requireAuth, (_req, res) => {
    res.json(getSheetsIntegrationStatus(db));
  });

  router.get(
    '/sheets/apps-script-template',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const syncToken = getOrCreateAppsScriptSyncToken(db);
      const preferred = typeof req.query.appUrl === 'string' ? req.query.appUrl : '';
      const appUrl = resolvePublicAppUrl(req, preferred);
      if (appUrl && (!isLoopbackOrigin(appUrl) || !getSetting(db, 'sipus_public_app_url'))) {
        upsertSetting(db, 'sipus_public_app_url', appUrl, req.user!.username);
      }
      res.json({
        syncToken,
        appUrl,
        scriptCode: generateAppsScriptCode(syncToken, appUrl),
      });
    }
  );

  router.post(
    '/sheets/connect-apps-script',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    async (req: AuthenticatedRequest, res) => {
      const rawUrl = cleanStr(req.body?.url, 600);
      const initialMode = req.body?.mode === 'pull' ? 'pull' : 'push';
      const customToken = cleanStr(req.body?.syncToken, 120);
      const appUrl = resolvePublicAppUrl(req, cleanStr(req.body?.appUrl, 300));
      if (!rawUrl) {
        return res.status(400).json({ error: 'Masukkan URL Web App Google Apps Script (berakhiran /exec).' });
      }

      try {
        const result = await connectAppsScriptBridge(
          db,
          rawUrl,
          initialMode,
          req.user!.username,
          customToken || undefined,
          appUrl || undefined
        );
        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'SHEETS_CONNECTED',
          entityType: 'GOOGLE_SHEETS',
          entityId: result.spreadsheetId || rawUrl,
          detail: { mode: 'apps_script', title: result.title, initialMode },
          ipAddress: getClientIp(req),
        });

        res.json({
          ...getSheetsIntegrationStatus(db),
          lastSyncAt: result.syncedAt,
          syncResult: result.syncResult,
        });
      } catch (err) {
        handleSyncError(res, err, 'Gagal menghubungkan ke Web App Apps Script.');
      }
    }
  );

  router.post('/sheets/webhook', async (req, res) => {
    const expectedToken = getSetting(db, 'google_apps_script_token');
    const bodyToken = cleanStr(req.body?.token, 200);
    const headerToken = typeof req.headers['x-sipus-sync-token'] === 'string'
      ? req.headers['x-sipus-sync-token'].trim()
      : '';
    const providedToken = bodyToken || headerToken;

    if (!tokensMatchTimingSafe(expectedToken, providedToken)) {
      return res.status(401).json({ ok: false, error: 'Token sinkronisasi Apps Script tidak valid.' });
    }

    const status = getSheetsIntegrationStatus(db);
    if (!status.connected || status.mode !== 'apps_script') {
      return res.status(400).json({
        ok: false,
        error: 'Koneksi Apps Script pada server SIPUS belum aktif atau sudah diputus.',
      });
    }

    const rawAction = String(req.body?.action || 'sync').trim().toLowerCase();
    if (rawAction === 'ping' || rawAction === 'status') {
      return res.json({
        ok: true,
        action: 'ping',
        spreadsheetId: status.spreadsheetId,
        autoSync: status.autoSync,
        pullSeq: status.pullSeq,
      });
    }
    const action: 'push' | 'pull' | 'sync' =
      rawAction === 'push' ? 'push' : rawAction === 'pull' ? 'pull' : 'sync';
    const changedSheet = cleanStr(req.body?.changedSheet, 80);

    const isManualMenuFromSheet = changedSheet.toUpperCase() === 'MANUAL_MENU';
    if (!status.autoSync && !isManualMenuFromSheet) {
      return res.json({
        ok: true,
        action,
        changedSheet,
        skipped: true,
        paused: true,
        autoSync: false,
        autoSyncPaused: true,
        autoSyncPausedUntil: status.autoSyncPausedUntil,
        autoSyncPauseRemainingSeconds: status.autoSyncPauseRemainingSeconds,
        pullSeq: status.pullSeq,
        reason: 'Auto-Sync Google Spreadsheet sedang dijeda.',
      });
    }

    try {
      if (action === 'push') {
        const pushRes = await pushDatabaseToSheetsAuto(db);
        return res.json({
          ok: true,
          action,
          changedSheet,
          ...pushRes,
          pullSeq: getSheetsIntegrationStatus(db).pullSeq,
        });
      }
      if (action === 'pull') {
        const pullRes = await pullSheetsToDatabaseAuto(db, undefined, 'apps-script-trigger');
        return res.json({
          ok: true,
          action,
          changedSheet,
          ...pullRes,
          pullSeq: getSheetsIntegrationStatus(db).pullSeq,
        });
      }
      const syncRes = await syncAutoWithSheetsAuto(db, 'apps-script-trigger');
      return res.json({
        ok: true,
        action,
        changedSheet,
        ...syncRes,
        pullSeq: getSheetsIntegrationStatus(db).pullSeq,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Webhook sinkronisasi gagal.';
      upsertSetting(db, 'google_sheets_last_error', msg.slice(0, 300), 'apps-script-webhook');
      return handleSyncError(res, err, 'Webhook sinkronisasi Google Apps Script gagal.');
    }
  });

  router.post(
    '/sheets/install-triggers',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    async (req: AuthenticatedRequest, res) => {
      try {
        const result = await installAppsScriptAutoTriggersRemote(db, req.user!.username);
        res.json(result);
      } catch (err) {
        handleSyncError(res, err, 'Gagal memasang trigger auto-sync di Apps Script.');
      }
    }
  );

  router.post(
    '/sheets/create',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    async (req: AuthenticatedRequest, res) => {
      const accessToken = extractGoogleToken(req);
      if (!accessToken) {
        return res.status(401).json({
          error: 'Membuat file Spreadsheet baru membutuhkan login akun Google, atau gunakan tab Mode Tanpa Login (Apps Script) untuk menghubungkan Spreadsheet yang sudah ada.',
        });
      }

      try {
        const libName = getSetting(db, 'nama_perpustakaan') || 'Perpustakaan SMP IT Al Bashiroh Turen';
        const customTitle = cleanStr(req.body?.title, 120) || `Database SIPUS — ${libName}`;
        const created = await createSipusSpreadsheet(accessToken, customTitle);

        upsertSetting(db, 'sheets_sync_mode', 'oauth', req.user!.username);
        upsertSetting(db, 'google_spreadsheet_id', created.spreadsheetId, req.user!.username);
        upsertSetting(db, 'google_spreadsheet_url', created.spreadsheetUrl, req.user!.username);
        upsertSetting(db, 'google_spreadsheet_title', created.title, req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync', '1', req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync_paused_until', '', req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync_pause_reason', '', req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync_pause_minutes', '', req.user!.username);

        const pushRes = await pushDatabaseToSheets(db, accessToken, created.spreadsheetId);

        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'SHEETS_CREATED',
          entityType: 'GOOGLE_SHEETS',
          entityId: created.spreadsheetId,
          detail: { title: created.title, rowCounts: pushRes.rowCounts },
          ipAddress: getClientIp(req),
        });

        res.status(201).json({
          ...getSheetsIntegrationStatus(db),
          lastSyncAt: pushRes.syncedAt,
          rowCounts: pushRes.rowCounts,
        });
      } catch (err) {
        handleSyncError(res, err, 'Gagal membuat Google Spreadsheet baru.');
      }
    }
  );

  router.post(
    '/sheets/connect',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    async (req: AuthenticatedRequest, res) => {
      const oauthToken = extractGoogleToken(req);
      const rawInput = cleanStr(req.body?.spreadsheetInput, 500);
      const initialMode = req.body?.mode === 'pull' ? 'pull' : 'push';
      if (!rawInput) {
        return res.status(400).json({ error: 'Masukkan URL atau ID Google Spreadsheet.' });
      }

      if (!oauthToken) {
        return res.status(401).json({
          error: 'Menghubungkan via ID membutuhkan login akun Google. Untuk sinkronisasi tanpa login Gmail, gunakan tab Mode Tanpa Login (Apps Script).',
        });
      }

      try {
        const spreadsheetId = parseSpreadsheetId(rawInput);
        const meta = await ensureSipusTabs(oauthToken, spreadsheetId);
        const spreadsheetUrl = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

        upsertSetting(db, 'sheets_sync_mode', 'oauth', req.user!.username);
        upsertSetting(db, 'google_spreadsheet_id', spreadsheetId, req.user!.username);
        upsertSetting(db, 'google_spreadsheet_url', spreadsheetUrl, req.user!.username);
        upsertSetting(db, 'google_spreadsheet_title', meta.title, req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync', '1', req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync_paused_until', '', req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync_pause_reason', '', req.user!.username);
        upsertSetting(db, 'google_sheets_auto_sync_pause_minutes', '', req.user!.username);

        let syncResult: Record<string, unknown>;
        if (initialMode === 'pull') {
          syncResult = await pullSheetsToDatabase(db, oauthToken, spreadsheetId, req.user!.username);
          const pushed = await pushDatabaseToSheets(db, oauthToken, spreadsheetId);
          syncResult = { ...syncResult, rowCounts: pushed.rowCounts, syncedAt: pushed.syncedAt };
        } else {
          syncResult = await pushDatabaseToSheets(db, oauthToken, spreadsheetId);
        }

        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'SHEETS_CONNECTED',
          entityType: 'GOOGLE_SHEETS',
          entityId: spreadsheetId,
          detail: { mode: 'oauth', title: meta.title, initialMode },
          ipAddress: getClientIp(req),
        });

        res.json({
          ...getSheetsIntegrationStatus(db),
          lastSyncAt: (syncResult.syncedAt as string) || new Date().toISOString(),
          syncResult,
        });
      } catch (err) {
        handleSyncError(res, err, 'Gagal menghubungkan ke Google Spreadsheet.');
      }
    }
  );

  router.post(
    '/sheets/auto-sync',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const enabled = Boolean(req.body?.enabled);
      const rawMinutes = req.body?.durationMinutes;
      const durationMinutes =
        !enabled && rawMinutes !== undefined && rawMinutes !== null && rawMinutes !== ''
          ? Number(rawMinutes)
          : undefined;
      if (durationMinutes !== undefined && (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 240)) {
        return res.status(400).json({ error: 'Durasi jeda Auto-Sync harus antara 1 sampai 240 menit.' });
      }
      if (!enabled && durationMinutes !== undefined && !hasActiveStockOpnameSession(db)) {
        return res.status(400).json({
          error: 'Jeda Auto-Sync berdurasi (5–60 menit) hanya berlaku saat melakukan proses Stock Opname.',
        });
      }
      const reason = durationMinutes !== undefined ? 'stock_opname' : cleanStr(req.body?.reason, 50) || 'manual';
      const syncNow = Boolean(req.body?.syncNow);
      const googleToken = extractGoogleToken(req);

      let status;
      let sheetsSync: Record<string, unknown> | undefined;

      if (enabled && syncNow) {
        const resumed = await resumeAndSyncAfterStockOpname(db, req.user!.username, googleToken || undefined);
        status = resumed.status;
        sheetsSync = resumed.sheetsSync;
      } else {
        status = setAutoSyncPauseState(db, {
          enabled,
          durationMinutes,
          reason,
          actorUsername: req.user!.username,
        });
        await Promise.race([
          setAppsScriptAutoSyncRemote(db, enabled, req.user!.username),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
        status = getSheetsIntegrationStatus(db);
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'SHEETS_AUTO_SYNC_UPDATED',
        entityType: 'GOOGLE_SHEETS',
        detail: { enabled, durationMinutes: durationMinutes ?? null, reason, syncNow },
        ipAddress: getClientIp(req),
      });
      res.json({
        ...status,
        ...(sheetsSync ? { sheetsSync } : {}),
      });
    }
  );

  router.post(
    '/sheets/disconnect',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN'),
    (req: AuthenticatedRequest, res) => {
      const prevId = getSetting(db, 'google_spreadsheet_id') || getSetting(db, 'google_apps_script_url');
      upsertSetting(db, 'sheets_sync_mode', '', req.user!.username);
      upsertSetting(db, 'google_apps_script_url', '', req.user!.username);
      upsertSetting(db, 'google_spreadsheet_id', '', req.user!.username);
      upsertSetting(db, 'google_spreadsheet_url', '', req.user!.username);
      upsertSetting(db, 'google_spreadsheet_title', '', req.user!.username);
      upsertSetting(db, 'google_sheets_auto_sync', '0', req.user!.username);
      cancelTimedAutoSyncResume(db);
      upsertSetting(db, 'google_sheets_auto_sync_paused_until', '', req.user!.username);
      upsertSetting(db, 'google_sheets_auto_sync_pause_reason', '', req.user!.username);
      upsertSetting(db, 'google_sheets_auto_sync_pause_minutes', '', req.user!.username);
      upsertSetting(db, 'google_apps_script_triggers_ok', '0', req.user!.username);
      upsertSetting(db, 'google_sheets_last_hash', '', req.user!.username);
      upsertSetting(db, 'google_sheets_last_pull_hash', '', req.user!.username);
      upsertSetting(db, 'google_sheets_dirty', '0', req.user!.username);
      upsertSetting(db, 'google_sheets_last_error', '', req.user!.username);

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'SHEETS_DISCONNECTED',
        entityType: 'GOOGLE_SHEETS',
        entityId: prevId,
        ipAddress: getClientIp(req),
      });

      res.json(getSheetsIntegrationStatus(db));
    }
  );

  router.post(
    '/sheets/push',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const accessToken = extractGoogleToken(req);
      const status = getSheetsIntegrationStatus(db);
      if (!status.connected) {
        return res.status(400).json({ error: 'Belum ada Google Spreadsheet yang terhubung.' });
      }
      const target = await resolveSyncTarget(db, accessToken);
      if (!target) {
        return res.status(401).json({
          error: 'Sesi Google belum aktif di browser ini. Gunakan Mode Tanpa Login (Apps Script) atau klik Sign in with Google.',
        });
      }

      try {
        const pushRes = await pushDatabaseToSheetsAuto(db, accessToken);
        writeAuditLog(db, {
          userId: req.user!.id,
          username: req.user!.username,
          userRole: req.user!.role,
          action: 'SHEETS_SYNC_PUSHED',
          entityType: 'GOOGLE_SHEETS',
          entityId: status.spreadsheetId || status.appsScriptUrl,
          detail: { rowCounts: pushRes.rowCounts, mode: target.mode },
          ipAddress: getClientIp(req),
        });
        res.json(pushRes);
      } catch (err) {
        handleSyncError(res, err, 'Gagal mengirim data ke Google Spreadsheet.');
      }
    }
  );

  router.post(
    '/sheets/pull',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const accessToken = extractGoogleToken(req);
      const status = getSheetsIntegrationStatus(db);
      if (!status.connected) {
        return res.status(400).json({ error: 'Belum ada Google Spreadsheet yang terhubung.' });
      }
      const target = await resolveSyncTarget(db, accessToken);
      if (!target) {
        return res.status(401).json({
          error: 'Sesi Google belum aktif di browser ini. Gunakan Mode Tanpa Login (Apps Script) atau klik Sign in with Google.',
        });
      }

      try {
        const pullRes = await pullSheetsToDatabaseAuto(db, accessToken, req.user!.username);
        res.json({ ...pullRes, pullSeq: getSheetsIntegrationStatus(db).pullSeq });
      } catch (err) {
        handleSyncError(res, err, 'Gagal mengambil pembaruan dari Google Spreadsheet.');
      }
    }
  );

  router.post(
    '/sheets/sync-auto',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    async (req: AuthenticatedRequest, res) => {
      const accessToken = extractGoogleToken(req);
      const status = getSheetsIntegrationStatus(db);
      if (!status.connected) {
        return res.status(400).json({ error: 'Belum ada Google Spreadsheet yang terhubung.' });
      }
      const isManual = Boolean(req.body?.manual);
      if (!isManual && !status.autoSync) {
        return res.json({
          mode: 'none',
          pushed: false,
          changed: false,
          skipped: true,
          paused: true,
          updatedCount: 0,
          insertedCount: 0,
          deletedCount: 0,
          syncedAt: status.lastSyncAt || '',
          pullSeq: status.pullSeq,
          autoSync: false,
          autoSyncPaused: true,
          autoSyncPausedUntil: status.autoSyncPausedUntil,
          autoSyncPauseRemainingSeconds: status.autoSyncPauseRemainingSeconds,
        });
      }
      const target = await resolveSyncTarget(db, accessToken);
      if (!target) {
        return res.status(401).json({
          error: 'Sesi Google belum aktif di browser ini. Hubungkan melalui Apps Script agar tidak perlu login Gmail.',
        });
      }

      try {
        const syncRes = await syncAutoWithSheetsAuto(db, req.user!.username, accessToken);
        res.json({ ...syncRes, pullSeq: getSheetsIntegrationStatus(db).pullSeq });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Sinkronisasi otomatis gagal.';
        upsertSetting(db, 'google_sheets_last_error', msg.slice(0, 300), 'sheets-sync');
        handleSyncError(res, err, 'Sinkronisasi otomatis Google Sheets gagal.');
      }
    }
  );

  return router;
}

