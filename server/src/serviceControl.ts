/**
 * 服务生命周期控制 —— 面板「启动 / 停止 / 看日志」背后的业务逻辑。
 *
 * 分层：routes/api.ts 只做 HTTP 语义（参数校验、状态码），真正的动作在这里，
 * 真正和操作系统打交道的是 launcher.ts。换执行通道（宿主直跑 / nsenter / 未来别的）
 * 不影响这一层，而这一层换调用方（HTTP / CLI / AI）也不影响执行层。
 *
 * 三条不可让步的规则（都是踩过或想过才知道为什么的）：
 *  1. **不假装成功**：启动后必须在宽限期内真把端口探通才算 ready；进程退出就报失败并把日志尾巴带出来。
 *  2. **不做没配命令的猜测**：没有 `startCommand` / `workdir` 就明确拒绝，不去猜 `npm run dev`。
 *  3. **只托管自己拉起的进程**：停止只针对 `runtime.json` 里记的进程组，
 *     绝不因为"端口上有进程"就去杀 —— 那可能是用户自己在终端跑的。
 *
 * 决策与取舍见 .agents/notes/implemented/feature/2026-09-14-panel-launch-services.md
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Registry } from './registry.js';
import type { RuntimeStore } from './runtime.js';
import {
  detectHostContext,
  hostPath,
  readLogTail,
  spawnService,
  terminateGroup,
  type HostContext,
} from './launcher.js';
import { findProcessOnPort, isProcessAlive, killProcess, waitForPortReady } from './processUtils.js';
import { DEFAULT_KILL_CHECK_MS, DEFAULT_READY_TIMEOUT_MS, DEFAULT_STOP_GRACE_MS, serviceEnv } from './deployFields.js';
import { runHostCommand, waitForExit } from './hostExec.js';
import { adoptedRespawn, defaultRespawn, respawnOfRun } from './supervisor.js';
import type {
  KillByPortResult,
  KillResult,
  LaunchResult,
  LogResult,
  ManagedRun,
  RegisteredService,
  RunView,
  StopResult,
} from './types.js';

/** preStart is a build step, so it gets minutes rather than the start window */
export const PRESTART_TIMEOUT_MS = 10 * 60_000;
/** 卡片上直接显示的日志行数 */
const CARD_LOG_LINES = 10;
/** 卡片日志最多读这么多字节（每 3 秒轮询一次，别读整份大日志） */
const CARD_LOG_BYTES = 16 * 1024;

/**
 * 谁把服务拉起来的。只有三个来源，且**必须**区分：
 * 看护拉起的要续接崩溃计数，用户/自启拉起的要清空计数 —— 判错就会
 * 出现"用户手动拉起后第一次崩溃直接熔断"（在惩罚用户）或"连崩永远数不到 3"。
 */
export type LaunchVia = 'panel' | 'autostart' | 'watchdog';

/**
 * 生命周期埋点钩子 —— 由 watchdog.ts 实现，写事件流 + 驱动通知。
 *
 * 接口声明在**这里**（serviceControl 是被埋点的一方），实现在 watchdog：
 * 这样依赖是单向的（watchdog → serviceControl），不会形成循环。
 * 钩子是可选参数：没有它时启动/停止照常工作，只是不留事件。
 */
export interface OpsHooks {
  /**
   * 一次启动**即将发生**（前置校验已通过、spawn 之前）。
   *
   * 存在的理由：用户按「启动」这个动作**本身就是意图**，与它成功还是失败无关。
   * 早先只在"启动成功"的钩子里重置看护状态，于是被自动停用的服务如果启动失败
   * （实测：`./run.sh` 秒退 → 502），看护仍然是死的 —— 用户点了启动却什么也没改变。
   */
  onLaunchAttempt(name: string, via: LaunchVia): void;
  onLaunched(name: string, via: LaunchVia): void;
  onStartFailed(name: string, via: LaunchVia, reason: string): void;
  onStopped(name: string, signal: string, message: string): void;
  /** 面板「杀死」：按端口清进程（2026-10-05 新增，见 onKilled 的说明） */
  onKilled(name: string, signal: string, pids: number[], unregistered: boolean): void;
}

export interface StartOptions {
  via?: LaunchVia;
  /** Redeploy already ran preStart before stopping the old instance */
  skipPreStart?: boolean;
}

/** 带 HTTP 语义的业务错误 */
export class ServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export interface ServiceControlOptions {
  killEnabled: boolean;
  dataDir: string;
  /** 生命周期埋点（事件流 + 通知）；不传时启动/停止照常工作, 只是不留事件 */
  hooks?: OpsHooks;
}

export class ServiceControl {
  /** 宿主执行通道（进程启动后不变） */
  readonly host: HostContext;

  /**
   * 正在启动中的服务名 —— start() 的单实例闸门（2026-10-11）。
   * 存在的理由见 start() 顶部注释：面板启动与看护重启抢跑会起两个实例，
   * 第二个必然 EADDRINUSE，被看护记成连崩后一路走到「看护自动停用」。
   */
  private starting = new Set<string>();

  constructor(
    private registry: Registry,
    private runtime: RuntimeStore,
    private opts: ServiceControlOptions,
  ) {
    this.host = detectHostContext();
  }

  /**
   * 装上生命周期埋点。
   *
   * 为什么要 setter 而不是构造参数：`Watchdog` 需要 `ServiceControl`（去重启服务），
   * 而 `ServiceControl` 需要 `Watchdog` 的 hooks —— 构造参数会形成循环依赖。
   * 装配顺序（见 index.ts）：先把 control 建出来，再建 watchdog，最后 setHooks。
   * 不拆成两个类是因为"埋点"与"判定/动作"本就是不同层的职责。
   */
  setHooks(hooks: OpsHooks): void {
    this.opts.hooks = hooks;
  }

  /** 某服务的日志文件路径（无论是否被托管都在同一个位置） */
  logFileFor(name: string): string {
    return join(this.opts.dataDir, 'logs', `${name}.log`);
  }

  /** 托管记录是否还活着 */
  private isAlive(run: ManagedRun): boolean {
    if (run.state !== 'running') return false;
    // 守护化（命令 fork 后自己退出）没有可查的 PID，以端口健康为准
    if (run.daemonized) return true;
    if (run.pid === null) return false;
    return isProcessAlive(run.pid);
  }

  /** 组装运行态视图（每次请求现算：进程随时会死，不能缓存） */
  buildRunView(svc: RegisteredService, probedOnline: boolean, opts: { withLog?: boolean } = {}): RunView {
    const run = this.runtime.get(svc.name);
    const configured = Boolean(svc.startCommand?.trim()) && Boolean(svc.workdir?.trim());
    const envOk = this.host.mode !== 'unavailable';

    let state: RunView['state'] = 'unmanaged';
    let note: string | undefined;
    let pid: number | null = null;
    let daemonized = false;

    if (run) {
      pid = run.pid;
      daemonized = Boolean(run.daemonized);
      if (run.daemonized) {
        state = probedOnline ? 'running' : 'stopped';
        note = '命令自行守护化（fork 后退出），进程由服务自己管理';
      } else if (run.state === 'running' && run.pid !== null && !isProcessAlive(run.pid)) {
        // 声称在跑但进程没了（服务端重启后 pid 失效 / 进程静默退出）→ 就地改判
        this.runtime.patch(svc.name, { state: 'failed', exitAt: Date.now() });
        state = 'failed';
        note = '进程已不存在（服务端重启或进程自行退出）';
      } else {
        state = run.state;
        // 外层进程活着不等于服务活着: nsenter 之类的包装进程会一直挂着,
        // 里面真正干活的子进程死了却查不到。健康探针失败时不许再说「运行中」。
        if (state === 'running' && !probedOnline) {
          state = 'degraded';
          note = '外层进程在，但健康检查未通过：里层服务可能已退出，端口不再响应';
        }
      }
    }

    const running = state === 'running';
    let startBlockedReason: string | undefined;
    if (!this.opts.killEnabled) startBlockedReason = '服务端已禁用启动（KILL_ENABLED=false）';
    else if (!envOk) startBlockedReason = this.host.reason;
    else if (!configured) {
      startBlockedReason = !svc.startCommand?.trim()
        ? '未配置启动命令：编辑注册项补上 startCommand'
        : '未配置项目路径：编辑注册项补上 workdir';
    } else if (running) startBlockedReason = `已在运行（PID ${pid ?? '未知'}）`;

    let stopBlockedReason: string | undefined;
    if (!run) stopBlockedReason = '不是面板启动的，无法从面板停止';
    else if (!this.opts.killEnabled) stopBlockedReason = '服务端已禁用停止（KILL_ENABLED=false）';
    else if (state === 'stopped') stopBlockedReason = '已停止';
    else if (daemonized) stopBlockedReason = '命令自行守护化，没有可终止的 PID';

    const recentLog =
      opts.withLog !== false && run && existsSync(run.logFile) ? readLogTail(run.logFile, CARD_LOG_LINES, CARD_LOG_BYTES).content : '';
    // 看护状态（未托管时 undefined；旧记录按"已纳入、待观测"呈现）
    const respawn = respawnOfRun(run);

    return {
      managed: Boolean(run),
      state,
      pid: running ? pid : pid,
      startedAt: run?.startedAt ?? null,
      uptimeSec: running && run ? Math.max(0, Math.round((Date.now() - run.startedAt) / 1000)) : null,
      logFile: run?.logFile ?? this.logFileFor(svc.name),
      mode: run?.mode ?? null,
      command: run?.command ?? svc.startCommand ?? null,
      daemonized,
      canStart: Boolean(startBlockedReason === undefined),
      canStop: Boolean(run) && this.opts.killEnabled && state !== 'stopped' && !daemonized,
      startBlockedReason,
      stopBlockedReason,
      note,
      recentLog,
      // 看护状态跟随托管记录：没有记录（手起的服务）时 undefined —— 面板据此
      // 显示"未纳管"，而不是假装"看护已关闭"。
      // 旧记录（没有 respawn 字段）在这里**只读地**按"已纳入、待观测"呈现，
      // 判据取自 supervisor.ts 的唯一入口 respawnOfRun（不在展示层另立一份默认值）。
      ...(respawn ? { respawn } : {}),
    };
  }

  /**
   * 启动服务。
   *
   * `via` 决定看护状态怎么记（见 LaunchVia 的说明），默认 `panel` ——
   * 面板按钮与 API 直调是同一语义（都是人/脚本明确要求的启动）。
   */
  async start(svc: RegisteredService, opts: StartOptions = {}): Promise<LaunchResult> {
    // 单实例闸门（2026-10-11）—— 修 gh-pool-api 那种「连崩」的自伤循环。
    //
    // 症状：面板「启动」与看护「自动重启」在 1s 内抢跑，各起一个实例；第二个
    // bind 同一端口拿到 EADDRINUSE 立刻退出 -> 被看护记成一次崩溃 -> 60s 内 3 次
    // -> 熔断 -> 冷却后重试 -> 再撞 -> **看护自动停用**。整个循环里服务其实一直是好的。
    //
    // 为什么下面那道「端口闸门」挡不住：它查的是**此刻谁占着端口**，而抢跑时
    // 第一个实例还没 bind 完，端口是空的 —— 两个调用方都能通过。
    // 进程内的 starting 集合才是真正的互斥：同一服务同一时刻只允许一次启动在飞。
    //
    // 注意这是**进程内**互斥，只覆盖「面板 + 看护」这对调用方（它们同进程）。
    // 跨进程（用户自己在终端又跑一份 run-api.sh）挡不住，那属于服务自己的单实例守卫。
    if (this.starting.has(svc.name)) {
      throw new ServiceError(409, `服务 ${svc.name} 正在启动中（另一次启动尚未结束），请稍候`);
    }
    this.starting.add(svc.name);
    try {
      return await this.startImpl(svc, opts);
    } finally {
      this.starting.delete(svc.name);
    }
  }

  /** 真正的启动逻辑；只允许经由 start() 调用（那里有单实例闸门） */
  private async startImpl(svc: RegisteredService, opts: StartOptions): Promise<LaunchResult> {
    const via = opts.via ?? 'panel';
    if (!this.opts.killEnabled) {
      throw new ServiceError(403, '服务端已禁用启动功能（KILL_ENABLED=false）');
    }
    if (this.host.mode === 'unavailable') {
      throw new ServiceError(503, this.host.reason ?? '当前环境无法从面板启动服务');
    }
    if (!svc.startCommand?.trim()) {
      throw new ServiceError(400, `服务 ${svc.name} 未配置启动命令（startCommand），无法启动`);
    }
    if (!svc.workdir?.trim()) {
      throw new ServiceError(400, `服务 ${svc.name} 未配置项目路径（workdir），无法确定在哪启动`);
    }
    // workdir 是宿主路径，校验要走 hostPath 翻译（spawnService 里还会再校验一次）
    if (!existsSync(hostPath(this.host, svc.workdir))) {
      throw new ServiceError(400, `项目路径不存在: ${svc.workdir}`);
    }

    const prev = this.runtime.get(svc.name);
    // 2026-10-05：守护化记录**不能**用 `isAlive` 判活。
    //
    // `isAlive` 对 `daemonized` 直接返回 true（它没有可查的 PID，只能信端口），
    // 于是"命令 fork 后自己退出"这类服务会被永久判成"已在运行" ——
    // 实测 hx-pxy 就卡在这里：runtime.json 是 `state:running / pid:null / daemonized:true`,
    // 点启动永远回 409「已在运行（PID 未知）」，而端口 28340 根本没人监听。
    //
    // 这类记录交给下面的**端口闸门**：端口上有人 = 真的在跑（409 并说明不是面板起的）；
    // 端口空 = 可以重新启动。判据因此收敛到"端口"这一处事实，
    // 与 `buildRunView` 对守护化记录的判定（probedOnline）同源。
    if (prev && !prev.daemonized && this.isAlive(prev)) {
      throw new ServiceError(409, `服务已在运行（PID ${prev.pid ?? '未知'}），无需重复启动`);
    }

    // 端口闸门：复用已有的端口探测，别让用户按完按钮才发现 EADDRINUSE
    const holders = await findProcessOnPort(svc.port);
    if (holders.length > 0) {
      const desc = holders.map((p) => `PID ${p.pid}${p.command ? ` (${p.command})` : ''}`).join(', ');
      throw new ServiceError(409, `端口 ${svc.port} 已被占用：${desc}；请先释放端口或改用其它端口`);
    }

    // 用户/自启的启动意图在这里登记（看护自己的重启不重置计数，见 onLaunchAttempt）
    this.opts.hooks?.onLaunchAttempt(svc.name, via);

    const logFile = this.logFileFor(svc.name);
    // Crash restarts skip preStart: the code did not change, and a long build here would hold the watchdog tick for every service
    if (svc.preStart && !opts.skipPreStart && via !== 'watchdog') await this.runPreStart(svc, via, logFile);
    const readyTimeoutMs = svc.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    let outcome;
    try {
      outcome = spawnService(this.host, {
        workdir: svc.workdir,
        command: svc.startCommand,
        logFile,
        env: serviceEnv(svc),
      });
    } catch (err) {
      throw new ServiceError(500, `启动失败: ${(err as Error).message}`);
    }

    const run: ManagedRun = {
      pid: outcome.pid,
      pgid: outcome.pgid,
      startedAt: Date.now(),
      logFile,
      command: svc.startCommand,
      mode: outcome.mode,
      state: 'running',
      // 看护状态必须**现读**，不能用函数开头那个 `prev`：
      // 中间那句 `hooks.onLaunchAttempt()` 可能已经把看护重新纳入（处理"被自动停用后
      // 用户手动启动"），用陈旧的 `prev.respawn` 会把那次重置原样覆盖回去 ——
      // 实测就是这个原因让"手动启动后看护仍显示已停用"。
      //
      // `seenRunning: true` 也必须在这里立：进程是我们自己 spawn 的，哪怕它在 5s 巡检
      // 间隔之内就崩掉（从未被观测到 running），也算"我见过它跑"，
      // 否则秒崩型的崩溃循环会被看护永久忽略。
      respawn: {
        ...(respawnOfRun(this.runtime.get(svc.name)) ?? defaultRespawn()),
        // 首次被面板拉起 -> 纳入看护（`respawnOfRun` 对旧记录已给 enabled: true）
        enabled: true,
        seenRunning: true,
        note: '面板启动，已纳入崩溃看护',
      },
    };
    this.runtime.set(svc.name, run);

    const readyMs = await waitForPortReady(
      svc.host,
      svc.port,
      svc.protocol,
      svc.healthPath ?? '/',
      readyTimeoutMs,
    );
    const logTail = readLogTail(logFile, 40, 64 * 1024).content;

    if (readyMs === null) {
      if (!isProcessAlive(outcome.pid)) {
        // 命令自己退了：诚实地报失败，并把日志尾巴带出去让用户看到真正原因
        this.runtime.patch(svc.name, { state: 'failed', pid: null, exitAt: Date.now() });
        const tail = logTail.trim().split('\n').slice(-15).join('\n');
        const reason = `启动失败：进程已退出（命令: ${svc.startCommand}）`;
        this.opts.hooks?.onStartFailed(svc.name, via, reason);
        throw new ServiceError(502, `${reason}${tail ? `\n--- 日志 ---\n${tail}` : ''}`);
      }
      // 进程还在，只是还没监听端口（慢启动 / 端口写死与注册不一致）
      this.opts.hooks?.onLaunched(svc.name, via);
      return {
        name: svc.name,
        pid: outcome.pid,
        mode: outcome.mode,
        logFile,
        startedAt: run.startedAt,
        online: false,
        readyMs: null,
        warning: `进程已启动（PID ${outcome.pid}），但 ${readyTimeoutMs / 1000}s 内端口 ${svc.port} 未就绪；请检查启动命令或注册端口`,
        logTail,
      };
    }

    // 端口通了：命令可能在 fork 后自己退出（`./run.sh start` 常见的写法）
    let daemonized = false;
    if (!isProcessAlive(outcome.pid)) {
      daemonized = true;
      this.runtime.patch(svc.name, { daemonized: true, pid: null, pgid: null });
    }
    this.opts.hooks?.onLaunched(svc.name, via);

    return {
      name: svc.name,
      pid: outcome.pid,
      mode: outcome.mode,
      logFile,
      startedAt: run.startedAt,
      online: true,
      readyMs,
      warning: daemonized
        ? '启动命令已 fork 守护化（自身退出但端口在监听）；停止请用「杀死」按端口清理'
        : undefined,
      logTail,
    };
  }

  /**
   * preStart runs before spawn, in workdir, with the service env, output into the service log.
   * A failure is recorded as a start failure and nothing is spawned.
   */
  async runPreStart(svc: RegisteredService, via: LaunchVia, logFile: string): Promise<void> {
    const r = await runHostCommand(this.host, {
      workdir: svc.workdir!,
      command: svc.preStart!,
      env: serviceEnv(svc),
      logFile,
      label: 'preStart',
      timeoutMs: PRESTART_TIMEOUT_MS,
    });
    if (r.ok) return;
    const why = r.error ?? (r.timedOut ? `超时 ${PRESTART_TIMEOUT_MS / 1000}s` : `退出码 ${r.code}`);
    const reason = `preStart 失败（${why}），未启动服务`;
    this.opts.hooks?.onStartFailed(svc.name, via, reason);
    const tail = r.tail.trim().split('\n').slice(-15).join('\n');
    throw new ServiceError(502, `${reason}${tail ? `\n--- 日志 ---\n${tail}` : ''}`);
  }

  /** 停止服务（只针对面板托管启动的那些） */
  async stop(svc: RegisteredService, signal: 'SIGTERM' | 'SIGKILL'): Promise<StopResult> {
    if (!this.opts.killEnabled) {
      throw new ServiceError(403, '服务端已禁用停止功能（KILL_ENABLED=false）');
    }
    const run = this.runtime.get(svc.name);
    if (!run) {
      throw new ServiceError(
        409,
        `${svc.name} 不是面板启动的（无托管记录），面板不会去杀别人起的进程；如需按端口清理请用「杀死」`,
      );
    }
    const target = run.pgid ?? run.pid;
    if (target === null) {
      throw new ServiceError(409, `${svc.name} 的命令已自行守护化，没有可终止的 PID`);
    }

    const result = await terminateGroup(target, {
      graceMs: signal === 'SIGKILL' ? 0 : (svc.stopTimeoutMs ?? DEFAULT_STOP_GRACE_MS),
      force: signal === 'SIGKILL',
    });
    // ⚠️ 只有**确认进程组真的没了**才写 stopped（2026-10-11 修）。
    //
    // 早先这里不看 result.ok 就无条件写 stopped，而 terminateGroup 在
    // 「权限不足 / 进程僵死」时会明确返回 ok:false（见 launcher.ts）。于是面板
    // 显示「已停止」、进程却仍在占端口 —— 而 start() 的 isAlive 闸门因为
    // state 已不是 running 会放行，下一次启动必然 EADDRINUSE。
    // 这正是用户报的「服务显示停止了，但那个东西还在」这一类现象的成因之一。
    //
    // 失败时如实写 failed（而不是 stopped），让面板显示红色、用户知道要人工介入。
    if (!result.ok) {
      this.runtime.patch(svc.name, { state: 'failed', exitAt: Date.now() });
      this.opts.hooks?.onStopped(svc.name, signal, result.message);
      return {
        name: svc.name,
        signal,
        ok: false,
        message: result.message,
        killedPids: [target],
      };
    }
    this.runtime.patch(svc.name, {
      state: 'stopped',
      stopRequested: true,
      exitAt: Date.now(),
      daemonized: false,
    });
    this.opts.hooks?.onStopped(svc.name, signal, result.message);
    return {
      name: svc.name,
      signal,
      ok: result.ok,
      message: result.message,
      killedPids: [target],
    };
  }

  /**
   * 面板「杀死」：按端口反查进程、逐个发信号，然后同步托管记录并埋点。
   *
   * 2026-10-05 修「杀死之后再也起不来」。
   * 早先这段逻辑在路由层，**只发信号、不动托管记录**，于是 `runtime.json` 里
   * 仍写着 `state:'running' / pid:<已死>`。而 `start()` 的重复启动闸门是
   * `isAlive(prev)`（state==='running' 且 pid 存活），两条分支都是死局：
   *   · pid 还在但端口没人占 —— isProcessAlive 为真 -> 409「已在运行」
   *   · pid 已被系统回收给别人 —— 同样 409，甚至可能误伤无关进程
   * 用户看到的就是「杀死之后再也起不来」，而进程其实早就没了、端口也是空的。
   *
   * 为什么放在业务层而不是留在路由层：埋点钩子是私有的（只在 start/stop 里被调），
   * 把动作下沉进来，事件流才能和「停止」一样记下这条动作 ——
   * 「面板说杀掉了但进程还在」这类问题没有事件就无从查起。
   *
   * 与 `stop()` 的分工：stop 走**进程组**语义（只碰面板 spawn 的那一组）；
   * kill 走**端口**语义，可能杀到用户在终端起的进程，所以顺手把托管记录放下，
   * 让下一次「启动」不再被陈旧状态挡住。
   */
  async killByPort(
    svc: RegisteredService,
    signal: 'SIGTERM' | 'SIGKILL',
  ): Promise<KillByPortResult> {
    // 与 stop() 对称的守卫（2026-10-11）。早先只有路由层查 KILL_ENABLED，
    // 业务层不查 —— 任何绕过路由的新调用方（CLI / AI / 内部）都能在禁用状态下杀进程，
    // 与文件头「真正的动作在这里」的分层声明相矛盾。
    if (!this.opts.killEnabled) {
      throw new ServiceError(403, '服务端已禁用 kill 功能（KILL_ENABLED=false）');
    }
    const procs = await findProcessOnPort(svc.port);
    const results: KillResult[] = [];
    for (const p of procs) {
      try {
        killProcess(p.pid, signal);
        results.push({
          name: svc.name,
          pid: p.pid,
          command: p.command,
          signal,
          ok: true,
          message: `已发送 ${signal} 至进程 ${p.pid}`,
        });
      } catch (err) {
        results.push({
          name: svc.name,
          pid: p.pid,
          command: p.command,
          signal,
          ok: false,
          message: (err as Error).message,
        });
      }
    }

    // 端口上没有进程也要往下走：托管记录可能仍声称在跑（服务早死了但没人对账），
    // 而"点杀死"这个动作本身就是用户的明确意图 —— 无论如何都该把状态放开。
    //
    // ⚠️ 但这里**不设 stopRequested**（2026-10-11 修）：端口上什么都没杀到，
    // 不等于"用户要这个服务停着"。早先走 releaseRun() 会无条件写 stopRequested:true，
    // 而它是 supervisor 的硬闸门 —— 用户点一次「杀死」（一个进程都没找到），
    // 该服务的看护就**永久失效**，直到他再点一次「启动」。
    // 这里只需要把陈旧的 running 记录对账成 stopped，用户意图那一位不动。
    if (procs.length === 0) {
      const run = this.runtime.get(svc.name);
      if (run) {
        this.runtime.patch(svc.name, {
          state: 'stopped',
          pid: null,
          pgid: null,
          daemonized: false,
          exitAt: Date.now(),
        });
      }
      return {
        ok: false,
        name: svc.name,
        signal,
        results,
        released: Boolean(run),
        message: `未找到占用端口 ${svc.port} 的进程（服务可能已停止）`,
      };
    }

    // 验尸（2026-10-11 修）：信号发出去了 ≠ 进程死了。
    //
    // `killProcess` 发完信号即返回，且把 ESRCH（进程已不存在）也当成功 ——
    // 它只证明「信号被递送」，不证明「进程已退出」。对僵死进程或权限不足的情况，
    // 早先代码会立刻 releaseRun() 写 state:stopped + stopRequested:true，
    // 于是进程还在占端口，而 stopRequested 让看护**永久不再看护它**（打地鼠的反面：
    // 用户以为杀掉了、看护也以为用户不想它活，两边都不管，端口被一个幽灵占着）。
    //
    // 给一小段宽限再复核：SIGTERM 需要时间走完清理，SIGKILL 几乎是立即的。
    const signalled = results.filter((r) => r.ok).map((r) => r.pid);
    const survivors = await waitForExit(signalled, signal === 'SIGKILL' ? 150 : (svc.stopTimeoutMs ?? DEFAULT_KILL_CHECK_MS));
    if (survivors.length > 0) {
      // 没杀干净：如实回报，**不动托管记录**（保持 running，看护仍在看护它，
      // 用户可以在面板上再试一次或改用「停止」）。谎报 stopped 会制造幽灵占用。
      return {
        ok: false,
        name: svc.name,
        signal,
        results,
        released: false,
        message: `已发送 ${signal}，但进程 ${survivors.join(', ')} 仍存活（权限不足或进程僵死），端口 ${svc.port} 可能仍被占用`,
      };
    }

    const released = this.releaseRun(svc.name);
    // 第 4 参固定为 false（2026-10-11）：「杀死」只杀进程，**不再摘注册项**。
    // 早先路由层在 SIGKILL 分支顺手 registry.unregister()，用户看到的是
    // 「点杀死 -> 卡片直接从面板上消失」，而他要的是「进程被杀掉、卡片还在（显示已停止）」。
    // 「从注册表移除」有它自己的动作：卡片上的「移除」-> DELETE /services/:name。
    this.opts.hooks?.onKilled(svc.name, signal, results.map((r) => r.pid), false);
    return { ok: true, name: svc.name, signal, results, released };
  }

  /**
   * 把托管记录从"声称在跑"放开（2026-10-05）。
   *
   * `stopRequested: true` 是必需的：看护 5s 一轮巡检，看到"声称在跑但进程没了"
   * 会当成崩溃去拉起 —— 用户刚亲手杀死的服务被立刻拉回来就是打地鼠
   * （supervisor.ts 第 2 条边界：用户停的绝不重启）。
   */
  private releaseRun(name: string): boolean {
    const run = this.runtime.get(name);
    if (!run) return false;
    this.runtime.patch(name, {
      state: 'stopped',
      pid: null,
      pgid: null,
      daemonized: false,
      exitAt: Date.now(),
      stopRequested: true,
    });
    return true;
  }

  /**
   * 服务被注销后清托管记录。
   *
   * 只在【进程已经不在了】的时候清：如果进程还在跑，保留记录，
   * 否则用户就彻底失去了从面板停掉它的手段（注册项都没了，按端口杀也找不到目标）。
   * 返回值告诉调用方"进程还活着"，好让接口如实地提醒用户。
   */
  onUnregistered(name: string): { orphanRunning: boolean } {
    const run = this.runtime.get(name);
    if (!run) return { orphanRunning: false };
    const alive = this.isAlive(run);
    if (!alive) this.runtime.remove(name);
    return { orphanRunning: alive };
  }

  /** 兜底清扫：注册项已不存在、且进程也早已不在的托管记录，别让 runtime.json 堆僵尸 */
  pruneOrphans(knownNames: Set<string>): string[] {
    const removed: string[] = [];
    for (const [name, run] of this.runtime.list()) {
      if (knownNames.has(name)) continue;
      if (this.isAlive(run)) continue;
      this.runtime.remove(name);
      removed.push(name);
    }
    return removed;
  }

  logs(name: string, tail: number): LogResult {
    const run = this.runtime.get(name);
    const logFile = run?.logFile ?? this.logFileFor(name);
    const r = readLogTail(logFile, Math.min(Math.max(tail, 1), 2000), 512 * 1024);
    return {
      name,
      logFile,
      exists: r.exists,
      size: r.size,
      truncated: r.truncated,
      content: r.content,
    };
  }
}

