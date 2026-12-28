// Port alienation: new services get a sticky port from a high range instead of a framework default
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Registry } from './registry.js';

const execFileP = promisify(execFile);

/** Framework defaults that collide across parallel projects; a service on one is flagged */
export const DEFAULT_PORTS = new Set([
  80, 443, 3000, 3001, 3002, 3003, 3333, 4000, 4173, 4200, 4321, 5000, 5001, 5173, 5174, 5175, 5500, 8000, 8001, 8008, 8080,
  8081, 8088, 8888, 9000, 9090,
]);

export function portRange(): [number, number] {
  const m = /^(\d+)-(\d+)$/.exec(process.env.HX_WEBX_PORT_RANGE ?? '');
  const lo = m ? Number(m[1]) : 20000;
  const hi = m ? Number(m[2]) : 39999;
  return lo >= 1024 && hi <= 65535 && lo < hi ? [lo, hi] : [20000, 39999];
}

export interface Listener {
  port: number;
  /** 127.0.0.1, 0.0.0.0, [::] ... */
  address: string;
  pid: number | null;
  process: string | null;
}

/** One `ss -ltnpH` call; process columns are only filled for sockets this user may inspect */
export async function listListeners(): Promise<Listener[]> {
  try {
    const { stdout } = await execFileP('ss', ['-ltnpH'], { timeout: 5000 });
    const seen = new Map<number, Listener>();
    for (const line of stdout.split('\n')) {
      const cols = line.trim().split(/\s+/);
      const local = cols[3];
      if (!local) continue;
      const idx = local.lastIndexOf(':');
      const port = Number(local.slice(idx + 1));
      if (!Number.isInteger(port)) continue;
      const proc = /users:\(\("([^"]+)",pid=(\d+)/.exec(line);
      const prev = seen.get(port);
      if (prev && prev.pid !== null) continue;
      seen.set(port, { port, address: local.slice(0, idx), pid: proc ? Number(proc[2]) : null, process: proc ? proc[1]! : null });
    }
    return [...seen.values()].sort((a, b) => a.port - b.port);
  } catch {
    return [];
  }
}

/** First port in the range that no service claims and nothing listens on */
export async function allocatePort(registry: Registry, taken: Set<number> = new Set()): Promise<number> {
  const [lo, hi] = portRange();
  const busy = new Set([...taken, ...registry.list().map((s) => s.port), ...(await listListeners()).map((l) => l.port)]);
  for (let p = lo; p <= hi; p++) if (!busy.has(p)) return p;
  throw new Error(`端口段 ${lo}-${hi} 已用尽`);
}
