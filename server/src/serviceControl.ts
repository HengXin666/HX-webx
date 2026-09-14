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
import { findProcessOnPort, isProcessAlive, waitForPortReady } from './processUtils.js';
import type {
  LaunchResult,
  LogResult,
  ManagedRun,
  RegisteredService,
  RunView,
  StopResult,
} from './types.js';

/** 启动后等待端口就绪的宽限期 */
const READY_TIMEOUT_MS = 8000;
/** 卡片上直接显示的日志行数 */
const CARD_LOG_LINES = 10;
/** 卡片日志最多读这么多字节（每 3 秒轮询一次，别读整份大日志） */
const CARD_LOG_BYTES = 16 * 1024;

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
}

export class ServiceControl {
  /** 宿主执行通道（进程启动后不变） */
  readonly host: HostContext;

  constructor(
    private registry: Registry,
    private runtime: RuntimeStore,
    private opts: ServiceControlOptions,
  ) {
    this.host = detectHostContext();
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
  buildRunView(svc: RegisteredService, probedOnline: boolean): RunView {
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
        if (state === 'running' && !probedOnline) note = '进程在，但健康检查尚未通过';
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
      run && existsSync(run.logFile) ? readLogTail(run.logFile, CARD_LOG_LINES, CARD_LOG_BYTES).content : '';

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
    };
  }

  /** 启动服务（面板「启动」按钮） */
  async start(svc: RegisteredService): Promise<LaunchResult> {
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
    if (prev && this.isAlive(prev)) {
      throw new ServiceError(409, `服务已在运行（PID ${prev.pid ?? '未知'}），无需重复启动`);
    }

    // 端口闸门：复用已有的端口探测，别让用户按完按钮才发现 EADDRINUSE
    const holders = await findProcessOnPort(svc.port);
    if (holders.length > 0) {
      const desc = holders.map((p) => `PID ${p.pid}${p.command ? ` (${p.command})` : ''}`).join(', ');
      throw new ServiceError(409, `端口 ${svc.port} 已被占用：${desc}；请先释放端口或改用其它端口`);
    }

    const logFile = this.logFileFor(svc.name);
    let outcome;
    try {
      outcome = spawnService(this.host, {
        workdir: svc.workdir,
        command: svc.startCommand,
        logFile,
        // 把注册端口透给子进程，便于服务自己用（可选，不强制）
        env: { PORT: String(svc.port), HX_WEBX_SERVICE: svc.name },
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
    };
    this.runtime.set(svc.name, run);

    const readyMs = await waitForPortReady(
      svc.host,
      svc.port,
      svc.protocol,
      svc.healthPath ?? '/',
      READY_TIMEOUT_MS,
    );
    const logTail = readLogTail(logFile, 40, 64 * 1024).content;

    if (readyMs === null) {
      if (!isProcessAlive(outcome.pid)) {
        // 命令自己退了：诚实地报失败，并把日志尾巴带出去让用户看到真正原因
        this.runtime.patch(svc.name, { state: 'failed', pid: null, exitAt: Date.now() });
        const tail = logTail.trim().split('\n').slice(-15).join('\n');
        throw new ServiceError(
          502,
          `启动失败：进程已退出（命令: ${svc.startCommand}）${tail ? `\n--- 日志 ---\n${tail}` : ''}`,
        );
      }
      // 进程还在，只是还没监听端口（慢启动 / 端口写死与注册不一致）
      return {
        name: svc.name,
        pid: outcome.pid,
        mode: outcome.mode,
        logFile,
        startedAt: run.startedAt,
        online: false,
        readyMs: null,
        warning: `进程已启动（PID ${outcome.pid}），但 ${READY_TIMEOUT_MS / 1000}s 内端口 ${svc.port} 未就绪；请检查启动命令或注册端口`,
        logTail,
      };
    }

    // 端口通了：命令可能在 fork 后自己退出（`./run.sh start` 常见的写法）
    let daemonized = false;
    if (!isProcessAlive(outcome.pid)) {
      daemonized = true;
      this.runtime.patch(svc.name, { daemonized: true, pid: null, pgid: null });
    }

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
      graceMs: signal === 'SIGKILL' ? 0 : 5000,
      force: signal === 'SIGKILL',
    });
    this.runtime.patch(svc.name, {
      state: 'stopped',
      stopRequested: true,
      exitAt: Date.now(),
      daemonized: false,
    });
    return {
      name: svc.name,
      signal,
      ok: result.ok,
      message: result.message,
      killedPids: [target],
    };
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

  /** 读日志尾巴（前端「日志」弹窗） */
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
