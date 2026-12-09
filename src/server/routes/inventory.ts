import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { writeAuditLog } from '../audit.ts';
import {
  type AuthenticatedRequest,
  cleanStr,
  getClientIp,
  requireAuth,
  requireRoles,
  sanitizeUrl,
} from '../security.ts';

export function createInventoryRouter(db: DatabaseSync) {
  const router = express.Router();

  router.get('/inventory/assets', requireAuth, (_req, res) => {
    const assets = db
      .prepare('SELECT * FROM inventory_assets WHERE archived_at IS NULL ORDER BY id DESC')
      .all();
    const maintenance = db
      .prepare(
        `SELECT im.*, ia.asset_code, ia.name as asset_name
         FROM inventory_maintenance im
         JOIN inventory_assets ia ON ia.id = im.asset_id
         ORDER BY im.log_date DESC, im.id DESC LIMIT 100`
      )
      .all();
    res.json({ assets, maintenance });
  });

  router.post(
    '/inventory/assets',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const assetCode = cleanStr(req.body?.asset_code, 50);
      const name = cleanStr(req.body?.name, 140);
      const category = cleanStr(req.body?.category, 80);
      if (!assetCode || !name || !category) {
        return res.status(400).json({ error: 'Kode aset, nama barang, dan kategori wajib diisi.' });
      }
      const dup = db.prepare('SELECT id FROM inventory_assets WHERE asset_code = ?').get(assetCode);
      if (dup) return res.status(409).json({ error: `Kode aset "${assetCode}" sudah digunakan.` });

      const condition = cleanStr(req.body?.condition, 30) || 'BAIK';
      const info = db
        .prepare(
          `INSERT INTO inventory_assets (asset_code, name, category, location, acquired_date, condition, funding_source, photo_url, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          assetCode,
          name,
          category,
          cleanStr(req.body?.location, 120),
          cleanStr(req.body?.acquired_date, 20) || new Date().toISOString().slice(0, 10),
          condition,
          cleanStr(req.body?.funding_source, 100),
          sanitizeUrl(req.body?.photo_url),
          cleanStr(req.body?.notes, 300)
        );

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'ASSET_CREATED',
        entityType: 'ASSET',
        entityId: Number(info.lastInsertRowid),
        detail: { assetCode, name },
        ipAddress: getClientIp(req),
      });
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  router.patch(
    '/inventory/assets/:id',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const id = Number(req.params.id);
      const condition = cleanStr(req.body?.condition, 30);
      const location = req.body?.location !== undefined ? cleanStr(req.body.location, 120) : undefined;
      const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 300) : undefined;
      if (condition && !['BAIK', 'PERLU_PERBAIKAN', 'RUSAK'].includes(condition)) {
        return res.status(400).json({ error: 'Kondisi aset tidak valid.' });
      }
      db.prepare(
        `UPDATE inventory_assets SET
           condition = COALESCE(NULLIF(?, ''), condition),
           location = COALESCE(?, location),
           notes = COALESCE(?, notes),
           updated_at = datetime('now')
         WHERE id = ?`
      ).run(condition, location ?? null, notes ?? null, id);
      res.json({ ok: true });
    }
  );

  router.post(
    '/inventory/maintenance',
    requireAuth,
    requireRoles('SUPER_ADMIN', 'KEPALA_PERPUSTAKAAN', 'PETUGAS'),
    (req: AuthenticatedRequest, res) => {
      const assetId = Number(req.body?.asset_id);
      const logType = cleanStr(req.body?.log_type, 20) || 'PEMELIHARAAN';
      const description = cleanStr(req.body?.description, 500);
      if (!assetId || !description) {
        return res.status(400).json({ error: 'Aset dan uraian pemeliharaan/kerusakan wajib diisi.' });
      }
      const logDate = cleanStr(req.body?.log_date, 20) || new Date().toISOString().slice(0, 10);
      const status = cleanStr(req.body?.status, 20) || 'SELESAI';

      const info = db
        .prepare(
          `INSERT INTO inventory_maintenance (asset_id, log_date, log_type, description, impact_risk, temp_action, cost, reported_by, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          assetId,
          logDate,
          logType,
          description,
          cleanStr(req.body?.impact_risk, 300),
          cleanStr(req.body?.temp_action, 300),
          Math.max(0, Number(req.body?.cost) || 0),
          req.user!.full_name,
          status
        );

      if (logType === 'KERUSAKAN' && status !== 'SELESAI') {
        db.prepare("UPDATE inventory_assets SET condition = 'PERLU_PERBAIKAN', updated_at = datetime('now') WHERE id = ?").run(
          assetId
        );
      } else if (logType === 'PERBAIKAN' && status === 'SELESAI') {
        db.prepare("UPDATE inventory_assets SET condition = 'BAIK', updated_at = datetime('now') WHERE id = ?").run(assetId);
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        username: req.user!.username,
        userRole: req.user!.role,
        action: 'ASSET_MAINTENANCE_LOGGED',
        entityType: 'ASSET',
        entityId: assetId,
        detail: { logType, status },
        ipAddress: getClientIp(req),
      });

      res.status(201).json({ id: Number(info.lastInsertRowid) });
    }
  );

  return router;
}
