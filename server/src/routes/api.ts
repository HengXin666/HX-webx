import { Router, type Request, type Response } from 'express';
import { homedir } from 'node:os';
// 起别名: 本文件里 `path` 已被用作服务的"根路径前缀"变量, 不能占用该名字
import { resolve as resolvePath } from 'node:path';
import { Registry } from '../registry.js';
import { GroupStore } from '../groups.js';
import { HealthMonitor } from '../health.js';
import { ServiceControl, ServiceError } from '../serviceControl.js';
import { findProcessOnPort } from '../processUtils.js';
import { DeployFieldError, parseDeployFields } from '../deployFields.js';
import { RedactedValueError, redactMessage, restoreRedacted } from '../redact.js';
import type {
  ApiResponse,
  PortQueryResult,
  ProcessInfo,
  RegisterRequest,
  RegisteredService,
  ServerInfo,
  ServiceView,
  UpdateServiceRequest,
} from '../types.js';

function ok<T>(res: Response, data: T): void {
  const body: ApiResponse<T> = { ok: true, data };
  res.json(body);
}

function fail(res: Response, status: number, error: string): void {
  const body: ApiResponse<never> = { ok: false, error };
  res.status(status).json(body);
}

/** 业务层抛出的带状态码错误统一转成响应；其余按 500 处理 */
function failFromError(res: Response, err: unknown): void {
  if (err instanceof ServiceError) return fail(res, err.status, err.message);
  if (err instanceof RedactedValueError) return fail(res, 400, err.message);
  fail(res, 500, (err as Error).message);
}

/**
 * 请求体 → 一条注册项。**「注册」(POST) 与「编辑」(PUT) 唯一的判据**。
 *
 * 决策见 .agents/notes/implemented/feature/2026-10-11-services-must-be-editable.md
 *
 * 为什么必须共用（2026-10-11 修「服务无法编辑」时抽出）：
 * 端口范围、host 缺省、path/healthPath 的补斜杠与派生规则、workdir 的 `~` 展开、
 * 注册名合法性 —— 这些判据原先全写在 POST 处理函数里。如果给 PUT 抄一份，
 * 两处迟早不同步（改一处忘一处 → "注册时能过、编辑时被拒"这种最难查的不一致）。
 * 本仓在"同一事实两处判据"上栽过（cached() 与 verdict_of() 的 stale 判据不一致），
 * 所以这里把判据收敛成一个纯函数：两条路由都只是它的调用方。
 *
 * 语义是**整项替换**（与 PUT 一致）：体里没给的字段就是"清空/回默认"，
 * 而不是"保持原值"。前端编辑弹窗本来就把全部字段一起提交，所以这条规则不会
 * 造成"编辑后某个字段莫名消失"。
 *
 * 两个例外，缺省时**沿用原值**而不是回默认（`prev` 存在时）：
 *   · `source` —— 它是"谁注册的"这个历史事实，编辑配置不该把它改成 ai；
 *   · `pinned` —— 常驻开关只由用户显式改，编辑别的字段不能把它关掉。
 * 这两条都是"缺省 = 保留"，与其余字段的"缺省 = 清空"不同，属于有意为之。
 *
 * 校验失败抛 ServiceError(400)，由路由层统一转成响应 —— 不在两个路由里各写一遍
 * `return fail(...)`。
 */
function buildServiceEntry(
  name: string,
  body: RegisterRequest | UpdateServiceRequest,
  prev: RegisteredService | undefined,
): RegisteredService {
  if (!name || !Registry.isValidName(name)) {
    throw new ServiceError(400, '注册名不合法：仅支持字母/数字/中划线/点，长度 1-64');
  }
  const port = Number(body.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ServiceError(400, '端口必须是 1-65535 的整数');
  }
  const host = (body.host ?? '127.0.0.1').trim();
  const protocol = body.protocol === 'https' ? 'https' : 'http';
  const path = body.path && body.path !== '/' ? `/${body.path.replace(/^\/+|\/+$/g, '')}` : undefined;
  const healthPath =
    body.healthPath && body.healthPath.trim()
      ? body.healthPath.trim().startsWith('/')
        ? body.healthPath.trim()
        : `/${body.healthPath.trim()}`
      : path && path !== '/' && path !== '/api'
        ? `${path}/health`
        : '/';
  const ttlMs =
    Number.isFinite(Number(body.ttlMs)) && Number(body.ttlMs) > 0 ? Math.floor(Number(body.ttlMs)) : 0;
  const source =
    body.source === 'manual' || body.source === 'cli'
      ? body.source
      : body.source === 'ai'
        ? 'ai'
        : (prev?.source ?? 'ai');

  let deploy;
  try {
    deploy = parseDeployFields(body, prev);
  } catch (err) {
    if (err instanceof DeployFieldError) throw new ServiceError(400, err.message);
    throw err;
  }

  return {
    name,
    host,
    port,
    protocol,
    path,
    healthPath,
    description: body.description?.trim() || undefined,
    // 用户 2026-09-13: 注册时带上项目绝对路径与启动命令,
    //   面板上就能「VSCode 打开 / 复制路径 / 复制启动命令」, 不用再记端口和目录。
    // 用户 2026-09-14: 这两个字段现在【会被真的执行】—— 面板「启动」按钮
    //   就在 workdir 下跑 startCommand（见 serviceControl.ts）。
    workdir: body.workdir?.trim()
      ? resolvePath(body.workdir.trim().replace(/^~(?=\/|$)/, homedir()))
      : undefined,
    startCommand: body.startCommand?.trim() || undefined,
    // 用户 2026-09-14: 卡片上要显示服务自己的图标。
    //   这里存的是【可选覆盖值】, 不填时由 favicon.ts 自动发现。
    icon: body.icon?.trim() || undefined,
    // 机主 2027-01-01 (hx-pxy#245): "难道它不会在 HX-WebX 上显示属于哪个服务吗? ... 我就想可视化地知道啊"
    //   服务自己声明走哪个 hx-pxy 出口组, 卡片显示; 只是声明, 不核对, 见
    //   .agents/notes/implemented/feature/2027-01-01-service-egress-group.md
    egressGroup: body.egressGroup === undefined ? prev?.egressGroup : body.egressGroup?.trim().slice(0, 64) || undefined,
    pinned: typeof body.pinned === 'boolean' ? body.pinned : prev?.pinned,
    source,
    ttlMs,
    ...deploy,
    createdAt: prev?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
  };
}

export interface ApiOptions {
  killEnabled: boolean;
  dataDir: string;
  bootedAt: number;
}

export function createApiRouter(
  registry: Registry,
  health: HealthMonitor,
  control: ServiceControl,
  groups: GroupStore,
  opts: ApiOptions,
): Router {
  const router = Router();

  /**
   * 组装一个服务的完整视图（运行态 + 健康检查）。
   *
   * `groups` 是**派生**出来的（服务出现在哪些组里），不是注册项字段：
   * 注册项不该知道组的存在，否则删组/改组就要回写每个服务。
   */
  const viewOf = (s: RegisteredService, online: boolean): ServiceView => ({
    ...s,
    ...health.get(s.name),
    groups: groups.groupsOf(s.name).map((g) => g.name),
    run: control.buildRunView(s, online),
  });

  /** 服务列表（含实时在线状态与面板托管运行态） */
  router.get('/services', async (_req: Request, res: Response) => {
    const services = registry.list();
    await health.checkMany(services);
    const views: ServiceView[] = services.map((s) => viewOf(s, health.get(s.name).online));
    ok(res, views);
  });

  /** 单个服务详情 */
  router.get('/services/:name', async (req: Request, res: Response) => {
    const s = registry.get(req.params.name as string);
    if (!s) return fail(res, 404, `服务不存在: ${req.params.name}`);
    const rt = await health.check(s);
    ok(res, viewOf(s, rt.online));
  });

  /**
   * 注册服务（同名 = 覆盖更新）。
   *
   * 判据与「编辑」共用 buildServiceEntry —— 这里只负责"取名字、跑判据、落盘、回视图"。
   */
  router.post('/services', (req: Request, res: Response) => {
    const raw = (req.body ?? {}) as RegisterRequest;
    const name = Registry.normalizeName(String(raw.name ?? '').trim());
    try {
      const prev = registry.get(name);
      const entry = buildServiceEntry(name, restoreRedacted(raw, prev), prev);
      const merged = registry.register(entry);
      // 注册后立刻做一次健康检查，让状态尽快可见
      health.check(merged).catch(() => undefined);
      ok(res, viewOf(merged, health.get(merged.name).online));
    } catch (err) {
      failFromError(res, err);
    }
  });

  /**
   * 编辑服务（用户 2026-10-11：「服务页面无法编辑服务」）。
   *
   * 为什么此前编辑不了：面板只有 POST /services（注册）与 DELETE /services/:name（移除），
   * 没有任何"改这一项"的端点，前端也没有编辑入口 —— 用户只能先删再注册，
   * 而 DELETE 会把服务从所有服务组里摘掉，等于顺手毁掉编组配置。
   *
   * 为什么 PUT 而不复用 POST：POST 的语义是"注册"（名字在体内、不存在则新建），
   * 用它来编辑需要前端假装"我在注册"，且名字写错就会**新建一个服务**而不是报错。
   * PUT 把名字固定在路径上，"改一个不存在的服务"必须 404，不会静默造出一个新项。
   *
   * 校验/归一/合并全部走 buildServiceEntry，与 POST 是同一处判据。
   * 改名（改 name）不在支持范围：name 是注册表主键，也是日志文件名与服务组引用键，
   * 改它等于"删旧的 + 建新的"，那是两个动作，不该藏在一次编辑里。
   */
  router.put('/services/:name', (req: Request, res: Response) => {
    const name = req.params.name as string;
    const prev = registry.get(name);
    if (!prev) return fail(res, 404, `服务不存在: ${name}`);
    try {
      const entry = buildServiceEntry(name, restoreRedacted((req.body ?? {}) as UpdateServiceRequest, prev), prev);
      const merged = registry.register(entry);
      health.check(merged).catch(() => undefined);
      ok(res, viewOf(merged, health.get(merged.name).online));
    } catch (err) {
      failFromError(res, err);
    }
  });

  /** 注销服务（仅从注册表移除，不杀进程） */
  router.delete('/services/:name', (req: Request, res: Response) => {
    const name = req.params.name as string;
    const existed = registry.unregister(name);
    if (!existed) return fail(res, 404, `服务不存在: ${name}`);
    // 进程已死的托管记录一并清掉；还活着的保留，用户仍能从面板停掉它
    const { orphanRunning } = control.onUnregistered(name);
    // 同时把它从所有服务组里摘掉（**不删组**，只摘成员）：
    // 否则组视图里会永远挂着一个 missing 成员，自启每轮都白跑一次。
    const touchedGroups = groups.removeMemberEverywhere(name);
    ok(res, {
      removed: true,
      orphanRunning,
      removedFromGroups: touchedGroups,
      hint: orphanRunning
        ? '注册项已移除，但进程仍在运行；托管记录已保留，重新注册同名服务即可继续「停止」'
        : undefined,
    });
  });

  /**
   * 启动服务（用户 2026-09-14 新增）
   * 在服务注册的 workdir 下执行 startCommand；端口占用 / 未配命令 / 已在运行都明确拒绝。
   */
  router.post('/services/:name/start', async (req: Request, res: Response) => {
    const name = req.params.name as string;
    const s = registry.get(name);
    if (!s) return fail(res, 404, `服务不存在: ${name}`);
    try {
      const result = await control.start(s);
      health.check(s).catch(() => undefined);
      ok(res, result);
    } catch (err) {
      failFromError(res, err);
    }
  });

  /**
   * 停止服务（用户 2026-09-14 新增）
   * 只终止【面板自己启动的】进程组；手工起的服务不在托管记录里，会明确拒绝。
   * SIGTERM 优雅（默认），SIGKILL 直接强杀。保留注册（要彻底清掉用 /kill）。
   */
  router.post('/services/:name/stop', async (req: Request, res: Response) => {
    const name = req.params.name as string;
    const s = registry.get(name);
    if (!s) return fail(res, 404, `服务不存在: ${name}`);
    const signal = req.body?.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM';
    try {
      const result = await control.stop(s, signal);
      health.check(s).catch(() => undefined);
      ok(res, result);
    } catch (err) {
      failFromError(res, err);
    }
  });

  /** Turns pinned on or off without resending the whole entry */
  router.post('/services/:name/pin', (req: Request, res: Response) => {
    const name = req.params.name as string;
    const prev = registry.get(name);
    if (!prev) return fail(res, 404, `服务不存在: ${name}`);
    if (typeof req.body?.pinned !== 'boolean') return fail(res, 400, 'pinned 必须是布尔值');
    const merged = registry.register({ ...prev, pinned: req.body.pinned });
    ok(res, viewOf(merged, health.get(merged.name).online));
  });

  /** 查看服务日志（用户 2026-09-14 新增）：落盘在 data/logs/<name>.log; 跑在 hx-app-svc-* unit 里的读 journald */
  router.get('/services/:name/logs', async (req: Request, res: Response) => {
    const name = req.params.name as string;
    if (!registry.get(name)) return fail(res, 404, `服务不存在: ${name}`);
    const tail = Number(req.query.tail ?? 200);
    const log = await control.logs(name, Number.isFinite(tail) ? tail : 200);
    ok(res, { ...log, content: redactMessage(log.content) });
  });

  /**
   * 终止/杀死服务：SIGTERM 优雅退出，SIGKILL 强制杀死。
   *
   * 语义边界（用户 2026-10-11 明确纠正，此前 SIGKILL 是错的）：
   *   · kill = **只杀进程**。注册项保留，卡片继续在列表里，显示为"已停止"。
   *   · 「从注册表移除」是**另一个动作**：DELETE /api/services/:name（面板上的「移除」按钮）。
   *
   * 此前 SIGKILL 会顺手 registry.unregister() + groups.removeMemberEverywhere()，
   * 于是用户点「杀死」看到的是"这个元素从前端列表里消失了"——像是被删了，
   * 而用户的本意只是"把这个进程杀掉"。两件事被绑在一起，且绑在了**更危险的那一侧**：
   * 想杀进程的人顺手丢了注册项与编组配置（且不可撤销）。
   *
   * 为什么不能靠"在确认文案里写清楚"来弥补：那要求用户每次点之前都读完一段说明，
   * 而语义错误不会因为被写进提示就变对。正确的修法是让动作只做它名字说的事。
   *
   * 决策见 .agents/notes/implemented/bug-fix/2026-10-11-kill-must-not-unregister.md
   *
   * 注意托管记录仍由业务层 killByPort 放开（state=stopped / stopRequested=true），
   * 所以杀掉之后**可以直接再点「启动」**，不会被陈旧记录挡成 409 —— 这条没变。
   */
  router.post('/services/:name/kill', async (req: Request, res: Response) => {
    if (!opts.killEnabled) {
      return fail(res, 403, '服务端已禁用 kill 功能（KILL_ENABLED=false）');
    }
    const name = req.params.name as string;
    const s = registry.get(name);
    if (!s) return fail(res, 404, `服务不存在: ${name}`);

    const signal = req.body?.signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM';
    // 整段「按端口杀 + 同步托管记录 + 埋点」都在业务层（见 ServiceControl.killByPort）。
    const killed = await control.killByPort(s, signal);
    // 端口上没进程也要如实报 404，但**托管记录已经在业务层放开了** ——
    // 否则"服务早死了、注册项还声称在跑"的状态会永远卡住下一次启动。
    if (!killed.ok) {
      return fail(res, 404, killed.message ?? `未找到占用端口 ${s.port} 的进程`);
    }

    // 两种信号都不动注册表 —— 注册项保留，前端元素不消失，只是 run.state 变成 stopped。
    ok(res, { ...killed, unregistered: false });
  });

  /** 查询端口占用情况（供 AI 注册前避让，或排查冲突） */
  router.get('/ports/:port', async (req: Request, res: Response) => {
    const port = Number(req.params.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return fail(res, 400, '端口必须是 1-65535 的整数');
    }
    const registered = registry.servicesOnPort(port);
    await health.checkMany(registered);
    const views: ServiceView[] = registered.map((s) => viewOf(s, health.get(s.name).online));
    const processes: ProcessInfo[] = await findProcessOnPort(port);
    const result: PortQueryResult = {
      port,
      used: views.length > 0 || processes.length > 0,
      services: views,
      processes,
    };
    ok(res, result);
  });

  /** 服务端运行信息 */
  router.get('/info', (_req: Request, res: Response) => {
    const services = registry.list();
    const host = control.host;
    ok(res, {
      version: '0.4.0',
      name: 'HX-Webx Registry',
      serviceCount: services.length,
      groupCount: groups.list().length,
      killEnabled: opts.killEnabled,
      // 启动/停止与 kill 共用同一个开关（见 docs/DECISIONS.md）
      launchEnabled: opts.killEnabled,
      execMode: host.mode,
      execDetail: host.detail,
      execReason: host.reason,
      hostPid: host.hostPid,
      hostUid: host.uid,
      hostGid: host.gid,
      hostHome: host.home,
      dataDir: opts.dataDir,
      uptimeSec: Math.round(process.uptime()),
      startedAt: processStartTime,
      proxyPrefix: '/proxy',
      apiPrefix: '/api',
      pid: process.pid,
      bootedAt: opts.bootedAt,
      cgroupTrapped: control.cgroupTrapped(),
      build: { commit: process.env.HX_WEBX_GIT_SHA?.trim() || null },
    } satisfies ServerInfo);
  });

  return router;
}

let processStartTime = Date.now();
export function markStartedAt(t: number): void {
  processStartTime = t;
}
