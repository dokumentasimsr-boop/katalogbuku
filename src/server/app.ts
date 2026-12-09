import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { attachAuthMiddleware, csrfProtectionMiddleware } from './security.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createOpacRouter } from './routes/opac.ts';
import { createMasterRouter } from './routes/master.ts';
import { createCatalogRouter } from './routes/catalog.ts';
import { createMembersRouter } from './routes/members.ts';
import { createCirculationRouter } from './routes/circulation.ts';
import { createVisitsRouter } from './routes/visits.ts';
import { createInventoryRouter } from './routes/inventory.ts';
import { createLiteracyRouter } from './routes/literacy.ts';
import { createAdminDocsRouter } from './routes/adminDocs.ts';
import { createReportsRouter } from './routes/reports.ts';
import { createSheetsRouter } from './routes/sheets.ts';
import { getSheetsIntegrationStatus, syncAutoWithSheetsAuto } from './sheetsSync.ts';

function shouldAutoPushMutation(method: string, reqPath: string): boolean {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) return false;
  if (reqPath.startsWith('/auth')) return false;
  if (reqPath.startsWith('/sheets')) return false;
  if (reqPath.startsWith('/users')) return false;
  if (reqPath === '/backups') return false;
  if (reqPath === '/reports/audit-export') return false;
  return true;
}

export function createSipusApp(db: DatabaseSync, options?: { backupDir?: string }) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: false }));

  // Baseline security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/api', attachAuthMiddleware(db));
  app.use('/api', csrfProtectionMiddleware);

  // Real-time auto-push to connected Google Spreadsheet after successful SIPUS mutations
  let lastRecordedPublicAppUrl = '';
  app.use('/api', (req, res, next) => {
    const envUrl = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
    const vercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`
      : '';
    const vercelUrl = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL.trim()}` : '';
    const fwdHost = req.get('x-forwarded-host') || req.get('host') || '';
    const fwdProto = String(req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
    const reqOrigin = fwdHost ? `${fwdProto}://${fwdHost}` : '';

    const isHostLoopback = (candidate: string): boolean => {
      try {
        const h = new URL(candidate).hostname.toLowerCase();
        return h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '::1' || h === '[::1]';
      } catch {
        return true;
      }
    };

    const reqOriginValid = Boolean(reqOrigin && /^https?:\/\//i.test(reqOrigin) && !isHostLoopback(reqOrigin));
    const candidateOrigin = reqOriginValid ? reqOrigin : vercelProd || vercelUrl || envUrl;
    if (candidateOrigin && /^https?:\/\//i.test(candidateOrigin) && !isHostLoopback(candidateOrigin)) {
      try {
        const parsed = new URL(candidateOrigin);
        if (parsed.origin !== lastRecordedPublicAppUrl) {
          lastRecordedPublicAppUrl = parsed.origin;
          if (reqOriginValid) {
            db.prepare(
              `INSERT INTO library_settings (key, value, updated_at, updated_by)
               VALUES ('sipus_public_app_url', ?, datetime('now'), 'auto-origin')
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by
               WHERE library_settings.value != excluded.value`
            ).run(parsed.origin);
          } else {
            db.prepare(
              `INSERT INTO library_settings (key, value, updated_at, updated_by)
               VALUES ('sipus_public_app_url', ?, datetime('now'), 'auto-origin')
               ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now'), updated_by = excluded.updated_by
               WHERE trim(COALESCE(library_settings.value, '')) = ''
                  OR library_settings.value LIKE 'http://localhost%'
                  OR library_settings.value LIKE 'http://127.0.0.1%'`
            ).run(parsed.origin);
          }
        }
      } catch {
        // Ignore invalid origin
      }
    }

    const googleToken =
      typeof req.headers['x-google-access-token'] === 'string'
        ? req.headers['x-google-access-token'].trim()
        : '';
    const reqPath = req.path;
    const method = req.method;

    if (shouldAutoPushMutation(method, reqPath)) {
      res.on('finish', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return;
        if (res.locals?.sheetsAutoSyncHandled) return;
        try {
          const st = getSheetsIntegrationStatus(db);
          if (!st.connected) return;

          // Record pending local mutation so offline or queued changes push automatically
          db.prepare(
            `INSERT INTO library_settings (key, value, updated_at, updated_by)
             VALUES ('google_sheets_dirty', '1', datetime('now'), 'auto-mutation')
             ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now'), updated_by = 'auto-mutation'`
          ).run();

          if (!st.autoSync) return;
          if (st.requiresGoogleLogin && !googleToken) return;

          const syncPromise = syncAutoWithSheetsAuto(db, 'auto-mutation', googleToken || undefined).catch((err) => {
            console.error('Auto-sync Google Sheets gagal:', err instanceof Error ? err.message : err);
          });
          const requestContext = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } }>)[
            Symbol.for('@vercel/request-context')
          ]?.get?.();
          if (typeof requestContext?.waitUntil === 'function') {
            requestContext.waitUntil(syncPromise);
          }
        } catch (err) {
          console.error('Auto-push check gagal:', err);
        }
      });
    }
    next();
  });

  app.use('/api', createAuthRouter(db));
  app.use('/api', createOpacRouter(db));
  app.use('/api', createMasterRouter(db, options?.backupDir));
  app.use('/api', createCatalogRouter(db));
  app.use('/api', createMembersRouter(db));
  app.use('/api', createCirculationRouter(db));
  app.use('/api', createVisitsRouter(db));
  app.use('/api', createInventoryRouter(db));
  app.use('/api', createLiteracyRouter(db));
  app.use('/api', createAdminDocsRouter(db));
  app.use('/api', createReportsRouter(db));
  app.use('/api', createSheetsRouter(db));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
  });

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Terjadi kesalahan internal pada server.' });
  });

  return app;
}
