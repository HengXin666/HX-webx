// Run state as the panel shows it, computed per request because a process can die at any moment
import { existsSync } from 'node:fs';
import { readLogTail, type HostContext } from './launcher.js';
import { isProcessAlive } from './processUtils.js';
import type { RuntimeStore } from './runtime.js';
import { respawnOfRun } from './supervisor.js';
import type { RegisteredService, RunView } from './types.js';

const CARD_LOG_LINES = 10;
/** The list is polled, so only the tail of a large log is read */
const CARD_LOG_BYTES = 16 * 1024;

export interface RunViewContext {
  runtime: RuntimeStore;
  host: HostContext;
  killEnabled: boolean;
  logFileFor(name: string): string;
  operation?(name: string): { kind: string; startedAt: number } | undefined;
}

export function buildRunView(
  ctx: RunViewContext,
  svc: RegisteredService,
  probedOnline: boolean,
  opts: { withLog?: boolean } = {},
): RunView {
  const run = ctx.runtime.get(svc.name);
  const configured = Boolean(svc.startCommand?.trim()) && Boolean(svc.workdir?.trim());

  let state: RunView['state'] = 'unmanaged';
  let note: string | undefined;
  let pid: number | null = null;
  let daemonized = false;

  if (run) {
    pid = run.pid;
    daemonized = Boolean(run.daemonized);
    if (run.daemonized && run.state !== 'failed') {
      state = probedOnline ? 'running' : 'stopped';
      note = '命令自行守护化（fork 后退出），进程由服务自己管理';
    } else if (run.state === 'running' && run.pid !== null && !isProcessAlive(run.pid)) {
      ctx.runtime.patch(svc.name, { state: 'failed', exitAt: Date.now() });
      state = 'failed';
      note = '进程已不存在（进程自行退出）';
    } else {
      state = run.state;
      // A live wrapper does not prove a live service; a failing probe must not read as running
      if (state === 'running' && !probedOnline) {
        state = 'degraded';
        note = '外层进程在，但健康检查未通过：里层服务可能已退出，端口不再响应';
      }
    }
  }

  const running = state === 'running';
  const operation = ctx.operation?.(svc.name);
  let startBlockedReason: string | undefined;
  if (operation) startBlockedReason = `正在进行计划操作 ${operation.kind}`;
  else if (!ctx.killEnabled) startBlockedReason = '服务端已禁用启动（KILL_ENABLED=false）';
  else if (ctx.host.mode === 'unavailable') startBlockedReason = ctx.host.reason;
  else if (!configured) {
    startBlockedReason = !svc.startCommand?.trim() ? '未配置启动命令：编辑注册项补上 startCommand' : '未配置项目路径：编辑注册项补上 workdir';
  } else if (running) startBlockedReason = `已在运行（PID ${pid ?? '未知'}）`;

  let stopBlockedReason: string | undefined;
  if (!run) stopBlockedReason = '不是面板启动的，无法从面板停止';
  else if (!ctx.killEnabled) stopBlockedReason = '服务端已禁用停止（KILL_ENABLED=false）';
  else if (state === 'stopped') stopBlockedReason = '已停止';
  else if (daemonized) stopBlockedReason = '命令自行守护化，没有可终止的 PID';

  const recentLog =
    opts.withLog !== false && run && existsSync(run.logFile) ? readLogTail(run.logFile, CARD_LOG_LINES, CARD_LOG_BYTES).content : '';
  const respawn = respawnOfRun(run);

  return {
    managed: Boolean(run),
    state,
    pid,
    startedAt: run?.startedAt ?? null,
    uptimeSec: running && run ? Math.max(0, Math.round((Date.now() - run.startedAt) / 1000)) : null,
    logFile: run?.logFile ?? ctx.logFileFor(svc.name),
    mode: run?.mode ?? null,
    command: run?.command ?? svc.startCommand ?? null,
    daemonized,
    canStart: startBlockedReason === undefined,
    canStop: Boolean(run) && ctx.killEnabled && state !== 'stopped' && !daemonized,
    startBlockedReason,
    stopBlockedReason,
    note,
    recentLog,
    ...(respawn ? { respawn } : {}),
    ...(operation ? { operation: { kind: operation.kind, startedAt: operation.startedAt } } : {}),
  };
}
