// GET /api/snapshot with a strong content ETag; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { redactPayload } from '../redact.js';
import type { ApiResponse, Snapshot } from '../types.js';

export function etagOf(body: string): string {
  return `"${createHash('sha1').update(body).digest('base64url')}"`;
}

function matches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(',').some((t) => t.trim() === etag || t.trim() === '*');
}

export function createSnapshotRouter(build: () => Promise<Snapshot>): Router {
  const router = Router();
  router.get('/snapshot', async (req: Request, res: Response) => {
    try {
      const body = JSON.stringify({ ok: true, data: redactPayload(await build()) } satisfies ApiResponse<Snapshot>);
      const etag = etagOf(body);
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'no-cache');
      if (matches(req.headers['if-none-match'], etag)) return void res.status(304).end();
      res.type('application/json').send(body);
    } catch (err) {
      res.status(500).json({ ok: false, error: (err as Error).message } satisfies ApiResponse<never>);
    }
  });
  return router;
}
