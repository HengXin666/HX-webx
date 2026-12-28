// Project of a service: the override when set, otherwise the name of the git root above workdir
import { existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { hostPath, type HostContext } from './launcher.js';
import type { RegisteredService } from './types.js';

export const NO_PROJECT = '其它';

const cache = new Map<string, string | null>();

/** Nearest directory at or above dir that holds .git, as a host path; cached per workdir */
export function gitRoot(ctx: HostContext, dir: string): string | null {
  if (cache.has(dir)) return cache.get(dir)!;
  let cur = dir;
  let found: string | null = null;
  for (let i = 0; i < 32 && cur && cur !== '/'; i++) {
    if (existsSync(hostPath(ctx, `${cur}/.git`))) {
      found = cur;
      break;
    }
    cur = dirname(cur);
  }
  cache.set(dir, found);
  return found;
}

export function projectOf(ctx: HostContext, svc: Pick<RegisteredService, 'project' | 'workdir'>): string {
  if (svc.project?.trim()) return svc.project.trim();
  if (!svc.workdir) return NO_PROJECT;
  const root = gitRoot(ctx, svc.workdir);
  return root ? basename(root) : basename(svc.workdir) || NO_PROJECT;
}
