import { Router, type Request, type Response } from 'express';
import { CredentialStore, type Credential } from '../credentials.js';
import type { SessionBroker } from '../broker.js';
import type { Registry } from '../registry.js';

/**
 * 凭据管理端点 —— 统一认证的**配置面**。
 *
 * ## 一条硬约束: 永不回显密钥
 *
 * `GET /` 只回 `{service, type, hint(掩码), note}`。理由不是洁癖: 这个面板在浏览器里,
 * 任何一次 XSS 或一次"顺手复制分享"都会把**全部下游凭据**一次带走 ——
 * 而这里存的是 gh-pool 账号池、hx-pxy 出口、qBittorrent 的凭据。
 * 需要看明文时去读服务端的 `credentials.json`(0600), 那条路不经过浏览器。
 *
 * ## 覆盖状态是**派生**的, 不是让人自己登记
 *
 * `GET /coverage` 把注册表里的服务与凭据库做一次对账, 直接告出"哪些还没接统一认证"。
 * 这个缺口必须可见 —— 否则用户以为"统一认证已开", 实际点进去还要单独登录,
 * 而那会被归因为"统一认证坏了"。缺口的判据: 注册在册 (有面板可点) 但库里没有条目。
 */
export function createCredentialRouter(
  credentials: CredentialStore,
  registry: Registry,
  broker: SessionBroker,
): Router {
  const router = Router();

  const ok = <T>(res: Response, data: T): void => {
    res.json({ ok: true, data });
  };

  router.get('/', (_req: Request, res: Response) => {
    ok(res, credentials.listForPanel());
  });

  /**
   * 覆盖情况: 每个已注册服务有没有代填条目。
   * `configured=false` 的那些, 用户点进去仍会被下游要求登录 —— 面板应据此提示。
   */
  router.get('/coverage', (_req: Request, res: Response) => {
    const list = credentials.listForPanel();
    const byService = new Map(list.map((c) => [c.service, c]));
    const items = registry.list().map((s) => {
      const c = byService.get(s.name);
      return {
        name: s.name,
        hasPanel: true,
        configured: Boolean(c),
        type: c?.type ?? null,
        hint: c?.hint ?? null,
        note: c?.note ?? null,
      };
    });
    ok(res, {
      items,
      total: items.length,
      configuredCount: items.filter((i) => i.configured).length,
      /** form-login 类当前持有的票 (诊断"看起来登录了却还 401"这类问题) */
      tickets: broker.stats(),
    });
  });

  /**
   * 写入/更新一条凭据。
   *
   * 刻意**不提供** `GET /:service/secret` 这类回读端点: 需要回读的合法场景是
   * "脚本要去调下游", 那种场景应直接读 credentials.json, 不该经由 HTTP。
   */
  router.put('/:service', (req: Request, res: Response) => {
    const service = req.params.service as string;
    const body = req.body as Credential | undefined;
    if (!body || typeof body !== 'object' || !('type' in body)) {
      res.status(400).json({ ok: false, error: '缺少 type' });
      return;
    }
    const t = (body as Credential).type;
    if (!['bearer', 'basic', 'header', 'form-login'].includes(t)) {
      res.status(400).json({ ok: false, error: `未知 type: ${String(t)}` });
      return;
    }
    credentials.set(service, body as Credential);
    // 换过凭据就把旧票作废, 否则要等它自然过期才生效
    broker.invalidate(service);
    ok(res, { service, saved: true });
  });

  router.delete('/:service', (req: Request, res: Response) => {
    const service = req.params.service as string;
    const removed = credentials.remove(service);
    broker.invalidate(service);
    ok(res, { service, removed });
  });

  return router;
}
