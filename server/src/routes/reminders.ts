import { Router, type Request, type Response } from 'express';
import { MIN_INTERVAL_MINUTES, REMINDER_DELIVERS, ReminderEngine, SOUND_CHOICES } from '../reminders.js';
import { ReadOnlyStoreError } from '../versionedJson.js';

/**
 * 定时提醒端点。
 *
 * ## 为什么 `:id/trigger` 与调度器走同一个引擎入口
 *
 * 面板的「立即提醒」按钮如果另写一条发送路径, 就会出现两套行为:
 * 手动那条可能忘了设 `sticky`(于是自动消失)、忘了播声音、忘了记 `fireCount` ——
 * 而用户看不出差别, 只知道"手动点的和自动的不一样"。
 * 所以两条路都只是 `engine.fire(id, via)`, 差别仅在 `via` 用于事件措辞。
 *
 * ## 校验放在路由层, 判据放在引擎层
 *
 * 路由只挡**形状**错误(缺 name、间隔不是数字); "间隔不得低于 1 分钟"这种**业务判据**
 * 由引擎的 `clamp` 兜住 —— 否则从别的入口(将来若加 CLI)创建就绕过去了。
 */
export function createReminderRouter(engine: ReminderEngine): Router {
 const router = Router();

 const ok = <T>(res: Response, data: T): void => {
 res.json({ ok: true, data });
 };
 const fail = (res: Response, code: number, error: string): void => {
 res.status(code).json({ ok: false, error });
 };
 /** Edits against a read-only reminders.json answer 409 with the reason */
 const edit = (res: Response, run: () => void): void => {
 try {
 run();
 } catch (err) {
 if (!(err instanceof ReadOnlyStoreError)) throw err;
 fail(res, err.status, err.message);
 }
 };
 const badDeliver = (body: Record<string, unknown>): boolean =>
 body.deliver !== undefined && !REMINDER_DELIVERS.includes(body.deliver as never);

 /** 列表（附"还有多久响"与音效是否真的存在） */
 router.get('/', (_req: Request, res: Response) => {
 ok(res, {
 items: engine.view(),
 sounds: [
 ...SOUND_CHOICES.filter((s) => engine.availableSounds().some((a) => a.file === s.file)),
 ],
 minIntervalMinutes: MIN_INTERVAL_MINUTES,
 readOnly: engine.readOnly,
 });
 });

 router.post('/', (req: Request, res: Response) => {
 const body = (req.body ?? {}) as Record<string, unknown>;
 if (typeof body.name !== 'string' || !body.name.trim()) {
 return fail(res, 400, '缺少提醒名称');
 }
 if (body.intervalMinutes !== undefined && typeof body.intervalMinutes !== 'number') {
 return fail(res, 400, 'intervalMinutes 必须是数字');
 }
 if (badDeliver(body)) return fail(res, 400, "deliver 只能是 'webx' 或 'island'");
 edit(res, () => ok(res, engine.create(body as never)));
 });

 router.put('/:id', (req: Request, res: Response) => {
 if (badDeliver((req.body ?? {}) as Record<string, unknown>)) {
 return fail(res, 400, "deliver 只能是 'webx' 或 'island'");
 }
 edit(res, () => {
 const updated = engine.update(req.params.id as string, (req.body ?? {}) as never);
 if (!updated) return fail(res, 404, `提醒不存在: ${req.params.id}`);
 ok(res, updated);
 });
 });

 router.delete('/:id', (req: Request, res: Response) => {
 edit(res, () => {
 const removed = engine.remove(req.params.id as string);
 if (!removed) return fail(res, 404, `提醒不存在: ${req.params.id}`);
 ok(res, { id: req.params.id, removed: true });
 });
 });

 /**
 * 立即提醒一次。
 *
 * 这条会**等到用户关掉通知**才返回（最长 24h）。这是刻意的 ——
 * 关掉通知正是我们要观测的事实。但调用方若在等 HTTP 响应, 会一直挂着,
 * 所以面板那边**不该 await 它**（见前端 RemindersTab: fire-and-forget + toast）。
 */
 router.post('/:id/trigger', async (req: Request, res: Response) => {
 const r = engine.get(req.params.id as string);
 if (!r) return fail(res, 404, `提醒不存在: ${req.params.id}`);
 const result = await engine.fire(r.id, 'manual');
 ok(res, result);
 });

 /** 停止正在播放的音效（通知气泡交给桌面自己关） */
 router.post('/:id/silence', (req: Request, res: Response) => {
 const r = engine.get(req.params.id as string);
 if (!r) return fail(res, 404, `提醒不存在: ${req.params.id}`);
 engine.stopSound(r.id);
 ok(res, { id: r.id, silenced: true });
 });

 /** 灵动岛响过一次后写回 (deliver = island 时 webx 自己不响, 计时靠这条); body.at 可选, 毫秒时间戳 */
 router.post('/:id/fired', (req: Request, res: Response) => {
 const at = ((req.body ?? {}) as Record<string, unknown>).at;
 if (at !== undefined && (typeof at !== 'number' || !Number.isFinite(at) || at <= 0)) {
 return fail(res, 400, 'at 必须是毫秒时间戳');
 }
 const r = engine.markFired(req.params.id as string, at as number | undefined);
 if (!r) return fail(res, 404, `提醒不存在: ${req.params.id}`);
 ok(res, r);
 });

 return router;
}
