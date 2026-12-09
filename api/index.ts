import 'dotenv/config';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type express from 'express';
import { createDatabase } from '../src/server/db.ts';
import { createSipusApp } from '../src/server/app.ts';

let cachedApp: express.Express | null = null;

function getSipusApp(): express.Express {
  if (!cachedApp) {
    const db = createDatabase();
    cachedApp = createSipusApp(db);
  }
  return cachedApp;
}

export function restoreApiRequestUrl(rawUrl: string | undefined): string {
  const urlStr = rawUrl || '/api';
  try {
    const parsed = new URL(urlStr, 'http://localhost');
    const subPath = parsed.searchParams.get('__sipus_path');
    if (subPath !== null) {
      parsed.searchParams.delete('__sipus_path');
      const cleanedSub = subPath.replace(/^\/+/, '');
      const qs = parsed.searchParams.toString();
      return `/api/${cleanedSub}${qs ? `?${qs}` : ''}`;
    }
  } catch {
    // Fallback to rawUrl if URL parsing fails
  }
  return urlStr;
}

export default function handler(req: IncomingMessage & { url?: string }, res: ServerResponse) {
  req.url = restoreApiRequestUrl(req.url);
  const app = getSipusApp();
  return app(req as unknown as express.Request, res as unknown as express.Response);
}
