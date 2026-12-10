/**
 * Host exec adapter: the only place a service process is spawned.
 * host: the server runs on the host and forks directly. container-nsenter: the server runs in a
 * privileged pid:host container and enters the host mount, ipc, uts and net namespaces, then drops to
 * the host user with setpriv. See .agents/notes/implemented/feature/2026-09-14-panel-launch-services.md
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { rotateLog } from './logRetention.js';

export type ExecMode = 'host' | 'container-nsenter' | 'unavailable';

export interface HostContext {
  mode: ExecMode;
  uid: number;
  gid: number;
  /** setpriv keeps the container HOME, so the host HOME is passed explicitly */
  home: string;
  hostPid: number;
  /** Prefix to see host files from this process: /proc/1/root in a container, empty on the host */
  hostRoot: string;
  detail: string;
  reason?: string;
}

export interface SpawnOptions {
  /** Host path used as cwd */
  workdir: string;
  command: string;
  logFile: string;
  env?: Record<string, string>;
  /** systemd unit name for the scope that takes the process out of the panel's cgroup */
  unit?: string;
}

export interface SpawnOutcome {
  pid: number;
  pgid: number | null;
  mode: ExecMode;
  logFile: string;
}

const DEFAULT_HOST_HOME = '/home/hx';
const HOST_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

function num(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

function inContainer(): boolean {
  return existsSync('/.dockerenv') || existsSync('/run/.containerenv');
}

/** Probed once per process; callers cache the result */
export function detectHostContext(): HostContext {
  const hostPid = num(process.env.HX_WEBX_HOST_PID) ?? 1;
  const uid = num(process.env.HX_WEBX_HOST_UID) ?? 1000;
  const gid = num(process.env.HX_WEBX_HOST_GID) ?? 1000;
  const home = process.env.HX_WEBX_HOST_HOME?.trim() || DEFAULT_HOST_HOME;

  if (!inContainer()) {
    return {
      mode: 'host',
      uid: process.getuid?.() ?? uid,
      gid: process.getgid?.() ?? gid,
      home: process.env.HOME?.trim() || home,
      hostPid,
      hostRoot: '',
      detail: '服务端直接运行在宿主上，直接 fork',
    };
  }

  // setpriv is resolved after nsenter switched to the host mount namespace, so it must exist on the host
  const hasNsenter = existsSync('/usr/bin/nsenter') || existsSync('/bin/nsenter');
  const hostProcRoot = `/proc/${hostPid}/root`;
  const hasSetpriv = [`${hostProcRoot}/usr/bin/setpriv`, `${hostProcRoot}/bin/setpriv`, '/usr/bin/setpriv', '/bin/setpriv'].some(existsSync);
  if (!hasNsenter || !hasSetpriv) {
    const reason = '缺少 nsenter 或宿主侧 setpriv，无法进入宿主命名空间执行命令';
    return { mode: 'unavailable', uid, gid, home, hostPid, hostRoot: hostProcRoot, detail: reason, reason };
  }
  if (!existsSync(hostProcRoot)) {
    const reason = `容器内看不到宿主 PID 命名空间（${hostProcRoot} 不存在），需 pid: host`;
    return { mode: 'unavailable', uid, gid, home, hostPid, hostRoot: hostProcRoot, detail: reason, reason };
  }
  return {
    mode: 'container-nsenter',
    uid,
    gid,
    home,
    hostPid,
    hostRoot: hostProcRoot,
    detail: `容器内通过 nsenter(pid ${hostPid}) 落到宿主，降权 uid=${uid} gid=${gid} HOME=${home}`,
  };
}

/** Host path as seen from this process */
export function hostPath(ctx: HostContext, p: string): string {
  if (!ctx.hostRoot) return p;
  return `${ctx.hostRoot}${p.startsWith('/') ? '' : '/'}${p}`;
}

function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Outer bash execs an inner bash with the whole command, so a command list such as `a; b` runs
 * entirely while the tracked pid is still the service itself
 */
export function shellWrapper(workdir: string, command: string): string {
  return `cd ${sq(workdir)} && exec /bin/bash -c ${sq(command)}`;
}

/**
 * Prefix that moves the process into its own transient systemd user scope when a user bus is there,
 * and runs it in place otherwise. A process left in the container cgroup dies with every container
 * restart; a scope outlives it, and the next server adopts the still-live pid on reconcile
 */
export function escapeArgs(ctx: HostContext, unit: string | undefined): string[] {
  if (!unit || (process.env.HX_WEBX_ESCAPE_CGROUP ?? '1') === '0') return [];
  const script =
    '[ -S "$XDG_RUNTIME_DIR/bus" ] && command -v systemd-run >/dev/null 2>&1 && ' +
    'exec systemd-run --user --scope --collect --quiet --unit "$0" -- "$@"; exec "$@"';
  return [
    '/usr/bin/env',
    `XDG_RUNTIME_DIR=/run/user/${ctx.uid}`,
    `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${ctx.uid}/bus`,
    '/bin/sh',
    '-c',
    script,
    unit,
  ];
}

/**
 * nsenter without -p: the container already shares the host pid namespace, and entering a pid
 * namespace makes nsenter fork, leaving a parent behind in the container cgroup
 */
export function buildNsenterArgs(ctx: HostContext, workdir: string, command: string, unit?: string): string[] {
  return [
    '-t',
    String(ctx.hostPid),
    '-m',
    '-i',
    '-u',
    '-n',
    '--',
    'setpriv',
    `--reuid=${ctx.uid}`,
    `--regid=${ctx.gid}`,
    '--init-groups',
    '--',
    // env takes no `--` after an assignment: everything from the first NAME=VALUE on is the command
    '/usr/bin/env',
    `HOME=${ctx.home}`,
    `PATH=${HOST_PATH}`,
    `HX_WEBX_LAUNCHED_FROM=${process.env.HOSTNAME ?? 'hx-webx'}`,
    ...escapeArgs(ctx, unit),
    '/bin/bash',
    '-lc',
    shellWrapper(workdir, command),
  ];
}

/** Systemd unit names allow a narrow alphabet; the timestamp keeps a lingering scope from blocking the next start */
export function scopeUnit(name: string, at = Date.now()): string {
  return `hxwebx-${name.replace(/[^a-zA-Z0-9_.-]/g, '-')}-${at.toString(36)}`;
}

/**
 * Detached, so the child leads its own process group and stop can kill the whole tree.
 * Output goes to the log file because nsenter children are invisible to docker logs
 */
export function spawnService(ctx: HostContext, opts: SpawnOptions): SpawnOutcome {
  if (ctx.mode === 'unavailable') {
    throw new Error(ctx.reason ?? '当前环境不支持从面板启动服务');
  }
  const hostWorkdir = hostPath(ctx, opts.workdir);
  if (!existsSync(hostWorkdir)) {
    throw new Error(`项目路径不存在: ${opts.workdir}${ctx.hostRoot ? `（容器内探视路径 ${hostWorkdir}）` : ''}`);
  }
  if (!statSync(hostWorkdir).isDirectory()) {
    throw new Error(`项目路径不是目录: ${opts.workdir}`);
  }

  mkdirSync(join(opts.logFile, '..'), { recursive: true });
  rotateLog(opts.logFile, 'rename');

  const out = openSync(opts.logFile, 'a');
  const [file, args] =
    ctx.mode === 'container-nsenter'
      ? ['nsenter', buildNsenterArgs(ctx, opts.workdir, opts.command, opts.unit)]
      : (() => {
          const escape = escapeArgs(ctx, opts.unit);
          const inner = ['/bin/bash', '-lc', shellWrapper(opts.workdir, opts.command)];
          return escape.length > 0 ? [escape[0]!, [...escape.slice(1), ...inner]] : [inner[0]!, inner.slice(1)];
        })();

  const child = spawn(file, args, {
    cwd: ctx.mode === 'host' ? opts.workdir : undefined,
    detached: true,
    stdio: ['ignore', out, out],
    env: ctx.mode === 'host' ? { ...process.env, ...(opts.env ?? {}) } : { PATH: process.env.PATH, ...(opts.env ?? {}) },
  });
  child.unref();
  closeSync(out);

  const pid = child.pid;
  if (!pid) throw new Error('进程创建失败（未拿到 PID）');
  return { pid, pgid: pid, mode: ctx.mode, logFile: opts.logFile };
}

/** SIGTERM the whole group, wait up to graceMs, then SIGKILL; force skips straight to SIGKILL */
export async function terminateGroup(
  pid: number,
  opts: { graceMs?: number; selfPid?: number; force?: boolean } = {},
): Promise<{ ok: boolean; message: string }> {
  const selfPid = opts.selfPid ?? process.pid;
  if (pid === selfPid || pid <= 1) {
    return { ok: false, message: `拒绝终止 PID ${pid}（自身或宿主 init）` };
  }

  const signalGroup = (sig: NodeJS.Signals, target: number): boolean => {
    try {
      process.kill(-target, sig);
      return true;
    } catch {
      try {
        process.kill(target, sig);
        return true;
      } catch {
        return false;
      }
    }
  };
  const settle = async (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  if (opts.force) {
    const killedNow = signalGroup('SIGKILL', pid);
    await settle(300);
    return groupAlive(pid)
      ? { ok: false, message: killedNow ? `已发送 SIGKILL，但进程组 ${pid} 仍存活` : `无法向进程组 ${pid} 发送 SIGKILL` }
      : { ok: true, message: `已用 SIGKILL 终止进程组 ${pid}` };
  }

  const sent = signalGroup('SIGTERM', pid);
  if (sent) {
    const deadline = Date.now() + (opts.graceMs ?? 5000);
    while (Date.now() < deadline) {
      if (!groupAlive(pid)) return { ok: true, message: `已优雅终止进程组 ${pid}` };
      await settle(200);
    }
  }

  const killed = signalGroup('SIGKILL', pid);
  await settle(300);
  if (!groupAlive(pid)) {
    return { ok: true, message: sent ? `SIGTERM 未生效，已用 SIGKILL 终止进程组 ${pid}` : `已用 SIGKILL 终止进程组 ${pid}` };
  }
  return { ok: false, message: killed ? `进程组 ${pid} 仍在运行（权限不足或状态异常）` : `无法向进程组 ${pid} 发送信号（可能已不存在）` };
}

function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ESRCH') return false;
    return code === 'EPERM';
  }
}

export function readLogTail(
  logFile: string,
  tail: number,
  maxBytes = 256 * 1024,
): { content: string; size: number; truncated: boolean; exists: boolean } {
  if (!existsSync(logFile)) return { content: '', size: 0, truncated: false, exists: false };
  const size = statSync(logFile).size;
  const readBytes = Math.min(size, Math.max(maxBytes, 1));
  const truncated = size > readBytes;
  const fd = openSync(logFile, 'r');
  try {
    const buf = Buffer.alloc(readBytes);
    readSync(fd, buf, 0, readBytes, size - readBytes);
    const lines = buf.toString('utf-8').split(/\r?\n/);
    return { content: lines.slice(-Math.max(1, tail)).join('\n'), size, truncated, exists: true };
  } catch {
    return { content: '', size, truncated, exists: true };
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* already closed */
    }
  }
}
