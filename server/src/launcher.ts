/**
 * 宿主启动适配器 —— 在面板上按下「启动」时，真正把服务拉起来的唯一入口。
 *
 * 背景（为什么需要适配器）：
 * HX-Webx 的价值是管理【宿主】上的本地服务，而它自己通常跑在容器里
 * （docker-compose.yml：network_mode: host + pid: host + privileged）。
 * 用户的项目全是宿主路径（`/home/hx/Loli/...`）配宿主工具链（uv / node / python），
 * 容器里既没有 `uv` 也没有那些项目 —— 直接在容器内 fork 必然全炸。
 *
 * 三条执行通道，按可用性自动选择：
 *   1. host            —— 服务端本来就在宿主上跑，直接 fork
 *   2. container-nsenter —— 在容器里，通过 `nsenter -t <宿主PID> -m -p -i -u -n`
 *                          进入宿主命名空间执行；再用 `setpriv` 降权回宿主用户
 *   3. unavailable     —— 两条都不行，返回明确错误（绝不静默变成"启动成功"）
 *
 * 决策与取舍见 .agents/notes/implemented/feature/2026-09-14-panel-launch-services.md
 *
 * 只走 nsenter 这条通道时有个必须记住的坑：`setpriv` 只换 uid/gid，
 * **不会**改 `HOME`（仍继承容器的 /root），于是 uv / npm / cargo 全都会往
 * `/root/.cache` 写而权限不足 —— 所以 env 必须显式覆盖 HOME。
 */
import { spawn } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';

export type ExecMode = 'host' | 'container-nsenter' | 'unavailable';

export interface HostContext {
  mode: ExecMode;
  /** 宿主侧 uid（nsenter 通道需要降权到它） */
  uid: number;
  /** 宿主侧 gid */
  gid: number;
  /** 宿主侧 HOME（显式注入，见文件头注释） */
  home: string;
  /** 宿主 PID 命名空间的 init 进程 PID（容器 + pid:host 下恒为 1） */
  hostPid: number;
  /**
   * 从容器里看宿主根文件系统的路径前缀（容器形态为 `/proc/1/root`，宿主直跑为空串）。
   *
   * ★ 这是本项目最容易搞混的一处：同一个进程里同时存在【容器路径】和【宿主路径】。
   *   - workdir / 项目文件  → 宿主路径，校验时必须套这个前缀（容器自己的 /home 是空的）
   *   - 日志文件            → 容器路径，服务端自己读写，不能套前缀
   */
  hostRoot: string;
  /** 人话说明，用于 /api/info 与错误提示 */
  detail: string;
  /** 启动/停止不可用时的原因 */
  reason?: string;
}

export interface SpawnOptions {
  /** 项目根目录（宿主绝对路径），作为 cwd */
  workdir: string;
  /** 启动命令（在 workdir 下用 `bash -lc` 执行，拥有完整登录环境） */
  command: string;
  /** 日志文件绝对路径 */
  logFile: string;
  /** 追加给子进程的额外环境变量 */
  env?: Record<string, string>;
}

export interface SpawnOutcome {
  pid: number;
  pgid: number | null;
  mode: ExecMode;
  logFile: string;
}

const DEFAULT_HOST_HOME = '/home/hx';

function num(v: string | undefined): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

function inContainer(): boolean {
  return existsSync('/.dockerenv') || existsSync('/run/.containerenv');
}

/**
 * 探测可用的执行通道。结果在进程生命周期内不变，调用方自行缓存。
 */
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

  // 容器形态：必须有 nsenter（容器内即可，busybox 的实现也够用）+ 宿主侧 setpriv。
  //
  // 注意这里查 setpriv 查的是【宿主根】：nsenter 会先切到宿主的 mount namespace，
  // 切换之后 `setpriv` 才被解析 —— 所以它必须存在于宿主，而不是容器里。
  // （实测 Alpine 基础镜像里没有 setpriv，但 nsenter 之后照样能调到宿主的那个。）
  const hasNsenter = existsSync('/usr/bin/nsenter') || existsSync('/bin/nsenter');
  const hostProcRoot = `/proc/${hostPid}/root`;
  const hostSetpriv = `${hostProcRoot}/usr/bin/setpriv`;
  const hasSetpriv =
    existsSync(hostSetpriv) ||
    existsSync(`${hostProcRoot}/bin/setpriv`) ||
    existsSync('/usr/bin/setpriv') ||
    existsSync('/bin/setpriv');
  if (!hasNsenter || !hasSetpriv) {
    return {
      mode: 'unavailable',
      uid,
      gid,
      home,
      hostPid,
      hostRoot: hostProcRoot,
      detail: '缺少 nsenter 或宿主侧 setpriv（需容器内 util-linux / 宿主 util-linux）',
      reason: '缺少 nsenter 或宿主侧 setpriv，无法进入宿主命名空间执行命令',
    };
  }
  if (!existsSync(hostProcRoot)) {
    return {
      mode: 'unavailable',
      uid,
      gid,
      home,
      hostPid,
      hostRoot: hostProcRoot,
      detail: `容器内看不到宿主 PID 命名空间（${hostProcRoot} 不存在），需 pid: host`,
      reason: `容器内看不到宿主 PID 命名空间（${hostProcRoot} 不存在）`,
    };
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

/**
 * 宿主路径 → 本进程可访问的路径。
 * 容器里是 `/proc/1/root/home/hx/...`，宿主直跑就是原路径（见 HostContext.hostRoot）。
 */
export function hostPath(ctx: HostContext, p: string): string {
  if (!ctx.hostRoot) return p;
  return `${ctx.hostRoot}${p.startsWith('/') ? '' : '/'}${p}`;
}

/** 把命令拼成 nsenter 参数（单独抽出来便于单测/日志核对） */
export function buildNsenterArgs(ctx: HostContext, workdir: string, command: string): string[] {
  return [
    '-t',
    String(ctx.hostPid),
    '-m',
    '-p',
    '-i',
    '-u',
    '-n',
    '--',
    'setpriv',
    `--reuid=${ctx.uid}`,
    `--regid=${ctx.gid}`,
    '--init-groups',
    '--',
    // 用 env 显式覆盖环境变量。
    // 注意 `--` 只能写在赋值【之前】—— 一旦出现 NAME=VALUE，POSIX env 就把后面的
    // 全部当成 COMMAND 起，再写 `--` 会被当成命令名去执行（踩过：env: '--': No such file）。
    '/usr/bin/env',
    `HOME=${ctx.home}`,
    'PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    `HX_WEBX_LAUNCHED_FROM=${process.env.HOSTNAME ?? 'hx-webx'}`,
    '/bin/bash',
    '-lc',
    shellWrapper(workdir, command),
  ];
}

/** 单引号安全包裹（命令里带引号也不能被穿透） */
function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * 把「项目路径 + 启动命令」拼成一条 bash 脚本。
 *
 * 为什么是 `exec /bin/bash -c '<cmd>'` 而不是直接 `exec <cmd>`：
 * `exec` 只作用于它后面那【一条】命令，而用户填的启动命令经常是命令列表
 * （`id; touch x; sleep 20`）。直接 exec 的话，第一条跑完这条启动命令就结束了，
 * 后面的 `; sleep 20` 根本不会执行 —— 实测踩过。
 * 交给内层 bash 执行整串，再让 exec 替换外层 shell，就既保留"跟踪到的就是服务本体"，
 * 又保证整条命令都被执行。
 */
export function shellWrapper(workdir: string, command: string): string {
  return `cd ${sq(workdir)} && exec /bin/bash -c ${sq(command)}`;
}

/**
 * 启动一个服务进程。
 *
 * 关键设计：
 * - `detached: true` 让子进程自成【进程组/会话】，服务端重启不会连锁杀掉它，
 *   停止时也能整组一起收（避免只杀 shell 留下真正的服务进程成孤儿）。
 * - stdout/stderr 直接重定向到日志文件：nsenter 起的进程不属于容器日志命名空间，
 *   `docker logs` 抓不到它，只有落盘才看得到。
 */
export function spawnService(ctx: HostContext, opts: SpawnOptions): SpawnOutcome {
  if (ctx.mode === 'unavailable') {
    throw new Error(ctx.reason ?? '当前环境不支持从面板启动服务');
  }
  // workdir 是【宿主路径】：容器形态下必须先翻译成 `/proc/1/root/...` 再校验，
  // 否则容器自己那个空的 /home 会让"路径不存在"变成一个假错误。
  const hostWorkdir = hostPath(ctx, opts.workdir);
  if (!existsSync(hostWorkdir)) {
    throw new Error(`项目路径不存在: ${opts.workdir}${ctx.hostRoot ? `（容器内探视路径 ${hostWorkdir}）` : ''}`);
  }
  if (!statSync(hostWorkdir).isDirectory()) {
    throw new Error(`项目路径不是目录: ${opts.workdir}`);
  }

  mkdirSync(join(opts.logFile, '..'), { recursive: true });
  rotateLog(opts.logFile);

  const out = openSync(opts.logFile, 'a');
  let file: string;
  let args: string[];
  if (ctx.mode === 'container-nsenter') {
    file = 'nsenter';
    args = buildNsenterArgs(ctx, opts.workdir, opts.command);
  } else {
    file = '/bin/bash';
    // 宿主直跑：也要 `cd`，因为 detached 的子进程 cwd 虽可传，但 bash -lc 会更稳
    args = ['-lc', shellWrapper(opts.workdir, opts.command)];
  }

  const child = spawn(file, args, {
    cwd: ctx.mode === 'host' ? opts.workdir : undefined,
    detached: true,
    stdio: ['ignore', out, out],
    env:
      ctx.mode === 'host'
        ? { ...process.env, ...(opts.env ?? {}) }
        : { PATH: process.env.PATH, ...(opts.env ?? {}) },
  });
  child.unref();

  const pid = child.pid;
  if (!pid) throw new Error('进程创建失败（未拿到 PID）');

  return { pid, pgid: pid, mode: ctx.mode, logFile: opts.logFile };
}

/**
 * 停止一个由面板启动的进程：先杀【整组】，再确认真的死了。
 *
 * 为什么要杀进程组而不是单个 PID：`bash -lc "npm run dev"` 这种命令下，
 * 真正的服务是 bash 的子进程；只杀 bash 会让服务变成孤儿继续占着端口。
 */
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
      // 负数 PID = 向整个进程组发信号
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

  let sent = signalGroup('SIGTERM', pid);
  if (sent) {
    const deadline = Date.now() + (opts.graceMs ?? 5000);
    while (Date.now() < deadline) {
      if (!groupAlive(pid)) {
        return { ok: true, message: `已优雅终止进程组 ${pid}` };
      }
      await settle(200);
    }
  }

  // 还在（或一开始就发不出去）→ 强杀
  const killed = signalGroup('SIGKILL', pid);
  await settle(300);
  const alive = groupAlive(pid);
  if (!alive) {
    return {
      ok: true,
      message: sent ? `SIGTERM 未生效，已用 SIGKILL 终止进程组 ${pid}` : `已用 SIGKILL 终止进程组 ${pid}`,
    };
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
    // EPERM 说明还活着但没有权限
    return code === 'EPERM';
  }
}

/** 读日志尾部（前端「日志」弹窗用），顺带给出文件大小 */
export function readLogTail(
  logFile: string,
  tail: number,
  maxBytes = 256 * 1024,
): { content: string; size: number; truncated: boolean; exists: boolean } {
  if (!existsSync(logFile)) {
    return { content: '', size: 0, truncated: false, exists: false };
  }
  const size = statSync(logFile).size;
  const readBytes = Math.min(size, Math.max(maxBytes, 1));
  const truncated = size > readBytes;
  const fd = openSync(logFile, 'r');
  try {
    const buf = Buffer.alloc(readBytes);
    readSync(fd, buf, 0, readBytes, size - readBytes);
    const lines = buf.toString('utf-8').split(/\r?\n/);
    const content = lines.slice(-Math.max(1, tail)).join('\n');
    return { content, size, truncated, exists: true };
  } catch {
    return { content: '', size, truncated, exists: true };
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* 已关闭 */
    }
  }
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** 简单轮转：超过 5MB 就把旧日志留一份 .1，重新开始 */
function rotateLog(logFile: string): void {
  try {
    if (!existsSync(logFile)) return;
    if (statSync(logFile).size < MAX_LOG_BYTES) return;
    const prev = `${logFile}.1`;
    try {
      unlinkSync(prev);
    } catch {
      /* 不存在就算了 */
    }
    renameSync(logFile, prev);
  } catch {
    /* 轮转失败不影响启动 */
  }
}
