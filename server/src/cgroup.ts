/**
 * Whether a managed process left the panel's cgroup. A process still inside it is killed with the
 * panel whenever its container stops or is recreated; escapeArgs in launcher.ts falls back to running
 * in place without a user bus, so this is the only place that failure becomes visible.
 * See .agents/notes/implemented/architecture/2026-12-10-managed-services-outside-container-cgroup.md
 */
import { existsSync, readFileSync } from 'node:fs';
import { hostPath, type HostContext } from './launcher.js';
import type { CgroupPlacement } from './types.js';

export type CgroupVerdict = { status: 'escaped' | 'trapped'; path: string } | { status: 'unknown'; reason: string };

/** The cgroup v2 path from a /proc/<pid>/cgroup body; null on v1-only or unreadable content */
function v2Path(text: string | null): string | null {
  const line = text?.split('\n').find((l) => l.startsWith('0::'));
  const p = line?.slice(3).trim();
  return p ? p : null;
}

/**
 * Both bodies must be read by the same process: paths are relative to the reader's cgroup namespace,
 * so in a container the panel reads `/` for itself and a `/../..`-prefixed path for an escaped scope
 */
export function classifyCgroup(serviceText: string | null, selfText: string | null): CgroupVerdict {
  const svc = v2Path(serviceText);
  const self = v2Path(selfText);
  if (svc === null) return { status: 'unknown', reason: '读不到服务进程的 cgroup v2 路径' };
  if (self === null) return { status: 'unknown', reason: '读不到面板自身的 cgroup v2 路径' };
  const outsideNamespace = svc.split('/').includes('..');
  const inside = !outsideNamespace && (svc === self || svc.startsWith(self === '/' ? '/' : `${self}/`));
  return { status: inside ? 'trapped' : 'escaped', path: svc };
}

function readOrNull(file: string): string | null {
  try {
    return readFileSync(file, 'utf-8');
  } catch {
    return null;
  }
}

export function probeCgroup(pid: number, at = Date.now()): CgroupPlacement {
  const v = classifyCgroup(readOrNull(`/proc/${pid}/cgroup`), readOrNull('/proc/self/cgroup'));
  return { ...v, checkedAt: at };
}

export function escapeEnabled(): boolean {
  return (process.env.HX_WEBX_ESCAPE_CGROUP ?? '1') !== '0';
}

export function userBusPath(ctx: HostContext): string {
  return hostPath(ctx, `/run/user/${ctx.uid}/bus`);
}

/** Best guess at why a start stayed in place, read now rather than at launch */
export function trapReason(ctx: HostContext): string {
  if (!escapeEnabled()) return '已关闭 cgroup 脱离（HX_WEBX_ESCAPE_CGROUP=0）';
  if (!existsSync(userBusPath(ctx))) return `宿主没有 user bus（/run/user/${ctx.uid}/bus 不存在）`;
  return 'systemd-run 未能建立 scope（宿主缺 systemd-run 或调用失败）';
}

/** Boot can run before the host user session is up; the wait ends early once the bus socket appears */
export async function waitForUserBus(ctx: HostContext, timeoutMs: number, stepMs = 1000): Promise<{ ready: boolean; waitedMs: number }> {
  const start = Date.now();
  while (!existsSync(userBusPath(ctx))) {
    const waited = Date.now() - start;
    if (waited >= timeoutMs) return { ready: false, waitedMs: waited };
    await new Promise<void>((r) => setTimeout(r, Math.min(stepMs, timeoutMs - waited)));
  }
  return { ready: true, waitedMs: Date.now() - start };
}
