/**
 * Who listens on a service's declared ports, and whether that process belongs to the service
 * Reads /proc first (no lsof needed, cmdline is complete) and merges lsof or fuser results
 * See .agents/notes/implemented/feature/2026-12-19-graceful-release.md
 */
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { findProcessOnPort } from './processUtils.js';
import type { RegisteredService } from './types.js';

export interface PortHolder {
  port: number;
  pid: number;
  /** Short process name */
  command: string;
  /** Full command line, empty when unreadable */
  cmdline: string;
}

/** The process tree a service owns: its managed pid, process group and systemd scope */
export interface PortOwner {
  pid: number | null;
  pgid: number | null;
  unit?: string;
}

interface ProcInfo {
  ppid: number;
  pgid: number;
  comm: string;
}

const LISTEN = '0A';

export function declaredPorts(svc: Pick<RegisteredService, 'port' | 'ports'>): number[] {
  return [...new Set([svc.port, ...(svc.ports ?? [])])];
}

function read(path: string): string {
  try {
    return readFileSync(path, 'utf-8');
  } catch {
    return '';
  }
}

function listenInodes(port: number): Set<string> {
  const inodes = new Set<string>();
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    for (const line of read(table).split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 10 || f[3] !== LISTEN) continue;
      const hexPort = f[1]!.split(':').pop() ?? '';
      if (parseInt(hexPort, 16) === port && f[9] !== '0') inodes.add(f[9]!);
    }
  }
  return inodes;
}

function pidsForInodes(inodes: Set<string>): number[] {
  if (inodes.size === 0) return [];
  const wanted = new Set([...inodes].map((i) => `socket:[${i}]`));
  const pids: number[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync('/proc');
  } catch {
    return [];
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let fds: string[] = [];
    try {
      fds = readdirSync(`/proc/${entry}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        if (wanted.has(readlinkSync(`/proc/${entry}/fd/${fd}`))) {
          pids.push(Number(entry));
          break;
        }
      } catch {
        /* fd closed meanwhile */
      }
    }
  }
  return pids;
}

export function procInfo(pid: number): ProcInfo | null {
  const stat = read(`/proc/${pid}/stat`);
  const close = stat.lastIndexOf(')');
  if (close < 0) return null;
  const rest = stat.slice(close + 2).split(' ');
  return { comm: stat.slice(stat.indexOf('(') + 1, close), ppid: Number(rest[1]), pgid: Number(rest[2]) };
}

export function cmdlineOf(pid: number): string {
  return read(`/proc/${pid}/cmdline`).split('\0').filter(Boolean).join(' ');
}

/** Every process listening on the port */
export async function listenersOnPort(port: number): Promise<PortHolder[]> {
  const byPid = new Map<number, PortHolder>();
  for (const pid of pidsForInodes(listenInodes(port))) {
    byPid.set(pid, { port, pid, command: procInfo(pid)?.comm ?? '', cmdline: cmdlineOf(pid) });
  }
  for (const p of await findProcessOnPort(port)) {
    if (!byPid.has(p.pid)) byPid.set(p.pid, { port, pid: p.pid, command: p.command, cmdline: cmdlineOf(p.pid) });
  }
  return [...byPid.values()];
}

/** Same process group, same systemd scope, or a descendant of the managed pid */
export function ownedBy(pid: number, owner: PortOwner | undefined): boolean {
  if (!owner) return false;
  if (owner.pid !== null && pid === owner.pid) return true;
  const info = procInfo(pid);
  if (owner.pgid !== null && info?.pgid === owner.pgid) return true;
  if (owner.unit && read(`/proc/${pid}/cgroup`).includes(`${owner.unit}.scope`)) return true;
  if (owner.pid === null) return false;
  let cur = info?.ppid ?? 0;
  for (let depth = 0; cur > 1 && depth < 64; depth++) {
    if (cur === owner.pid) return true;
    cur = procInfo(cur)?.ppid ?? 0;
  }
  return false;
}

export async function holdersOf(ports: number[]): Promise<PortHolder[]> {
  return (await Promise.all(ports.map(listenersOnPort))).flat();
}

/** Holders the owner does not account for; with no owner every holder is foreign */
export async function foreignHolders(ports: number[], owner?: PortOwner): Promise<PortHolder[]> {
  return (await holdersOf(ports)).filter((h) => !ownedBy(h.pid, owner));
}

/** Polls until nothing listens on the ports or the budget runs out; returns what still listens */
export async function waitPortsFree(ports: number[], budgetMs: number): Promise<PortHolder[]> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const left = await holdersOf(ports);
    if (left.length === 0 || Date.now() >= deadline) return left;
    await new Promise((r) => setTimeout(r, 200));
  }
}
