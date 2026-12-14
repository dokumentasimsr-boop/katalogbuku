import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createDatabase } from './src/server/db.ts';
import { createSipusApp } from './src/server/app.ts';
import { createBackupSnapshot } from './src/server/backup.ts';
import { startBackgroundSheetsSync } from './src/server/sheetsSync.ts';

async function startServer() {
  const db = createDatabase();
  const app = createSipusApp(db);
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  // Serve static public assets (like uploaded PDF packet)
  const publicDir = path.resolve(process.cwd(), 'public');
  if (fs.existsSync(publicDir)) {
    app.use('/assets', express.static(path.join(publicDir, 'assets')));
  }

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Scheduled automated backup timer (reads interval from library_settings, default 24h)
  const scheduleBackupCheck = () => {
    try {
      const intervalRow = db.prepare("SELECT value FROM library_settings WHERE key = 'backup_interval_hours'").get() as
        | { value: string }
        | undefined;
      const hours = Math.max(1, Number(intervalRow?.value || 24));
      const lastBackup = db
        .prepare("SELECT created_at FROM backups WHERE backup_type = 'OTOMATIS' ORDER BY id DESC LIMIT 1")
        .get() as { created_at: string } | undefined;
      const shouldRun =
        !lastBackup || Date.now() - new Date(lastBackup.created_at + 'Z').getTime() >= hours * 3600_000;
      const hasUsers = (db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number }).cnt > 0;
      if (shouldRun && hasUsers) {
        createBackupSnapshot(db, 'scheduler', 'OTOMATIS');
      }
    } catch (err) {
      console.error('Scheduled backup error:', err);
    }
  };

  setInterval(scheduleBackupCheck, 60 * 60_000).unref();
  startBackgroundSheetsSync(db, 15_000);

  const httpServer = app.listen(port, '0.0.0.0', () => {
    console.log(`SIPUS Server berjalan pada http://0.0.0.0:${port}`);
  });

  const gracefulShutdown = () => {
    httpServer.close(() => {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        db.close();
      } catch {
        // ignore close errors during shutdown
      }
      process.exit(0);
    });
    setTimeout(() => {
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        db.close();
      } catch {
        // ignore
      }
      process.exit(0);
    }, 1500).unref();
  };

  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
}

startServer().catch((err) => {
  console.error('Gagal menjalankan server SIPUS:', err);
  process.exit(1);
});
