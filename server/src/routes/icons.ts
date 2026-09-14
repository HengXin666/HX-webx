/**
 * 图标路由 —— 面板卡片的服务图标，以及面板自己的 favicon。
 *
 * 决策见 .agents/notes/implemented/feature/2026-09-14-service-icons.md
 *
 * 这里只做 HTTP 语义（缓存头、304、内容协商），"去哪找图标"的逻辑在 favicon.ts。
 * 分开的原因：发现逻辑要能单独测（给一段 HTML 就能验），不该和 Express 缠在一起。
 */
import { existsSync } from 'node:fs';
import { Router, type Request, type Response } from 'express';
import type { Registry } from '../registry.js';
import type { IconCache } from '../favicon.js';

/** 面板自己的图标：没有它浏览器会对 /favicon.ico 记一笔 404 */
const PANEL_FAVICON_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function createIconRouter(
  registry: Registry,
  icons: IconCache,
  opts: { panelFavicon: string | null },
): Router {
  const router = Router();

  /** 某个服务的图标（前端 <img> 直接指向它） */
  router.get('/api/services/:name/icon', async (req: Request, res: Response) => {
    const name = req.params.name as string;
    const svc = registry.get(name);
    if (!svc) {
      res.status(404).json({ ok: false, error: `服务不存在: ${name}` });
      return;
    }

    const icon = await icons.get(svc);
    if (!icon) {
      // 没有图标不是错误：前端就地回退到默认图标
      res.status(404).json({ ok: false, error: `未发现服务 ${name} 的图标` });
      return;
    }

    if (req.headers['if-none-match'] === `"${icon.etag}"`) {
      res.status(304).end();
      return;
    }
    res.setHeader('Content-Type', icon.contentType);
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('ETag', `"${icon.etag}"`);
    res.setHeader('X-HX-Webx-Icon-Source', icon.srcUrl);
    res.end(icon.body);
  });

  /** 面板自己的 favicon：把 build 出来的 icon 直接回给 /favicon.ico 请求 */
  router.get('/favicon.ico', (_req: Request, res: Response) => {
    const file = opts.panelFavicon;
    if (file && existsSync(file)) {
      const ext = file.slice(file.lastIndexOf('.'));
      res.setHeader('Content-Type', PANEL_FAVICON_TYPES[ext] ?? 'image/svg+xml');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.sendFile(file);
      return;
    }
    res.status(204).end();
  });

  return router;
}
