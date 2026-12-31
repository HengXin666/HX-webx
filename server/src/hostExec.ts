// Run a host command to completion through the launcher's channel, with output teed to a log
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { buildNsenterArgs, hostPath, shellWrapper, type HostContext } from './launcher.js';
import { isProcessAlive } from './processUtils.js';
import { redactCommand } from './redact.js';

export interface HostRunOptions {
  /** Host path used as cwd */
  workdir: string;
  command: string;
  env?: Record<string, string>;
  /** Output is appended here when set */
  logFile?: string;
  /** Label for the log header lines */
  label?: string;
  timeoutMs: number;
}

export interface HostRunResult {
  ok: boolean;
  code: number | null;
  timedOut: boolean;
  durationMs: number;
  /** Last part of stdout and stderr together */
  tail: string;
  error?: string;
}

const TAIL_BYTES = 16 * 1024;

function logLine(file: string | undefined, text: string): void {
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, text, 'utf-8');
  } catch {
    /* the run result still carries the output tail */
  }
}

/**
 * Detached so a timeout can kill the whole process group; the result never throws.
 */
export function runHostCommand(ctx: HostContext, opts: HostRunOptions): Promise<HostRunResult> {
  const startedAt = Date.now();
  const label = opts.label ?? 'command';
  const done = (r: Omit<HostRunResult, 'durationMs'>): HostRunResult => {
    const durationMs = Date.now() - startedAt;
    logLine(opts.logFile, `[hx-webx] ${label} ${r.ok ? 'ok' : 'failed'} (exit ${r.code ?? '-'}${r.timedOut ? ', timeout' : ''}, ${durationMs}ms)\n`);
    return { ...r, durationMs };
  };
  if (ctx.mode === 'unavailable') {
    return Promise.resolve(done({ ok: false, code: null, timedOut: false, tail: '', error: ctx.reason ?? '宿主执行通道不可用' }));
  }
  if (!existsSync(hostPath(ctx, opts.workdir))) {
    return Promise.resolve(done({ ok: false, code: null, timedOut: false, tail: '', error: `项目路径不存在: ${opts.workdir}` }));
  }
  logLine(opts.logFile, `[hx-webx] ${new Date(startedAt).toISOString()} ${label}: ${redactCommand(opts.command)}\n`);

  const env = opts.env ?? {};
  const [file, args, spawnEnv] =
    ctx.mode === 'container-nsenter'
      ? ['nsenter', buildNsenterArgs(ctx, opts.workdir, opts.command), { PATH: process.env.PATH, ...env }]
      : ['/bin/bash', ['-lc', shellWrapper(opts.workdir, opts.command)], { ...process.env, ...env }];

  return new Promise<HostRunResult>((resolve) => {
    let tail = '';
    let timedOut = false;
    const keep = (chunk: Buffer): void => {
      const text = chunk.toString('utf-8');
      logLine(opts.logFile, text);
      tail = (tail + text).slice(-TAIL_BYTES);
    };
    let child;
    try {
      child = spawn(file, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: spawnEnv });
    } catch (err) {
      resolve(done({ ok: false, code: null, timedOut: false, tail: '', error: (err as Error).message }));
      return;
    }
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }, opts.timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve(done({ ok: false, code: null, timedOut, tail, error: err.message }));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(done({ ok: code === 0 && !timedOut, code, timedOut, tail }));
    });
  });
}

/** Poll until every pid is gone or the budget runs out; returns the survivors */
export async function waitForExit(pids: number[], budgetMs: number): Promise<number[]> {
  const deadline = Date.now() + budgetMs;
  let alive = pids.filter(isProcessAlive);
  while (alive.length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, Math.min(100, Math.max(1, deadline - Date.now()))));
    alive = alive.filter(isProcessAlive);
  }
  return alive;
}
