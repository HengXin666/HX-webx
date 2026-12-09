// Service log rotation and retention of rotated logs; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { copyFileSync, existsSync, readdirSync, renameSync, statSync, truncateSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export const MAX_LOG_BYTES = 5 * 1024 * 1024;
/** Rotated generations kept per service: name.log.1 (newest) to name.log.N */
export const LOG_GENERATIONS = 3;
export const DEFAULT_RETENTION_DAYS = 30;

/** HX_WEBX_RETENTION_DAYS, at least 1 */
export function retentionDays(): number {
  const n = Number(process.env.HX_WEBX_RETENTION_DAYS ?? DEFAULT_RETENTION_DAYS);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_RETENTION_DAYS;
}

function shiftGenerations(logFile: string): void {
  try {
    unlinkSync(`${logFile}.${LOG_GENERATIONS}`);
  } catch {
    /* absent */
  }
  for (let i = LOG_GENERATIONS - 1; i >= 1; i--) {
    try {
      renameSync(`${logFile}.${i}`, `${logFile}.${i + 1}`);
    } catch {
      /* absent */
    }
  }
}

/**
 * Rotate when over the cap. `rename` is for a log nobody holds open (before launch).
 * `copytruncate` is for a running service: it keeps writing through its O_APPEND fd,
 * which a rename would leave pointing at the rotated file; lines written between the
 * copy and the truncate are lost, which is the accepted cost.
 */
export function rotateLog(logFile: string, mode: 'rename' | 'copytruncate'): boolean {
  try {
    if (!existsSync(logFile) || statSync(logFile).size < MAX_LOG_BYTES) return false;
    shiftGenerations(logFile);
    if (mode === 'rename') {
      renameSync(logFile, `${logFile}.1`);
    } else {
      copyFileSync(logFile, `${logFile}.1`);
      truncateSync(logFile, 0);
    }
    return true;
  } catch {
    return false;
  }
}

/** Delete rotated logs (name.log.N) not touched for retentionDays; current logs are never removed */
export function pruneRotatedLogs(logsDir: string, days: number, now = Date.now()): string[] {
  const cutoff = now - days * 86_400_000;
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(logsDir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!/\.log\.\d+$/.test(name)) continue;
    const file = join(logsDir, name);
    try {
      if (statSync(file).mtimeMs >= cutoff) continue;
      unlinkSync(file);
      removed.push(name);
    } catch {
      /* next sweep retries */
    }
  }
  return removed;
}
