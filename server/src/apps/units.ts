/**
 * The only place the launcher talks to systemd --user. Every call is a short command through the host
 * channel (nsenter + setpriv in the container, direct on the host); no service is ever a child of webx.
 * See .agents/notes/implemented/architecture/2027-01-01-launcher-units-own-processes.md
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { HostContext } from '../launcher.js';
import type { ActiveState, UnitStatus } from './types.js';

const HOST_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const SHOW_PROPS = [
  'Id',
  'LoadState',
  'ActiveState',
  'SubState',
  'MainPID',
  'NRestarts',
  'MemoryCurrent',
  'CPUUsageNSec',
  'ActiveEnterTimestamp',
  'Result',
  'Environment',
  'ControlGroup',
];
/** systemd prints this for an unset uint64 */
const UINT64_MAX = '18446744073709551615';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type HostExec = (argv: string[], timeoutMs: number) => Promise<ExecResult>;

export interface TransientSpec {
  unit: string;
  description: string;
  exec: string[];
  workdir?: string;
  env?: Record<string, string>;
  restart: 'no' | 'on-failure' | 'always';
  restartSec: number;
  syslogId: string;
  specHash: string;
  /** Keep the unit active after the main process exits, so a command that forks into the background keeps its cgroup */
  remainAfterExit?: boolean;
}

export interface UnitDriver {
  probe(): Promise<{ available: boolean; reason?: string }>;
  /** Unit names or glob patterns; patterns only match loaded units */
  show(patterns: string[]): Promise<UnitStatus[]>;
  startTransient(spec: TransientSpec): Promise<void>;
  start(unit: string): Promise<void>;
  stop(units: string[]): Promise<void>;
  restart(unit: string): Promise<void>;
  resetFailed(unit: string): Promise<void>;
  journal(units: string[], lines: number): Promise<string[]>;
  bootId(): string;
}

/** Runs argv as the host user with the user bus in reach; never through a login shell, so a call costs one exec */
export function hostExec(ctx: HostContext): HostExec {
  const busEnv = {
    XDG_RUNTIME_DIR: `/run/user/${ctx.uid}`,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${ctx.uid}/bus`,
  };
  return (argv, timeoutMs) => {
    const [file, args, env] =
      ctx.mode === 'container-nsenter'
        ? [
            'nsenter',
            [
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
              '/usr/bin/env',
              `HOME=${ctx.home}`,
              `PATH=${HOST_PATH}`,
              `XDG_RUNTIME_DIR=${busEnv.XDG_RUNTIME_DIR}`,
              `DBUS_SESSION_BUS_ADDRESS=${busEnv.DBUS_SESSION_BUS_ADDRESS}`,
              ...argv,
            ],
            { PATH: process.env.PATH ?? HOST_PATH },
          ]
        : [argv[0]!, argv.slice(1), { ...busEnv, ...process.env }];
    return runCapture(file, args, env as NodeJS.ProcessEnv, timeoutMs);
  };
}

function runCapture(file: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: (err as Error).message });
      return;
    }
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString('utf-8')));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf-8')));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr || err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function num(v: string | undefined): number | null {
  if (!v || v === '[not set]' || v === UINT64_MAX || v === 'infinity') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** `--timestamp=unix` gives @<seconds>; older systemd prints a date, empty or n/a when never active */
function timestamp(v: string | undefined): number | null {
  if (!v || v === 'n/a') return null;
  if (v.startsWith('@')) return num(v.slice(1)) === null ? null : Number(v.slice(1)) * 1000;
  const t = Date.parse(v.replace(/^\w{3} /, ''));
  return Number.isFinite(t) ? t : null;
}

export function parseShow(text: string): UnitStatus[] {
  const out: UnitStatus[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const kv = new Map<string, string>();
    for (const line of block.split('\n')) {
      const i = line.indexOf('=');
      if (i > 0) kv.set(line.slice(0, i), line.slice(i + 1));
    }
    const unit = kv.get('Id');
    if (!unit) continue;
    const pid = num(kv.get('MainPID'));
    const spec = /(?:^|\s)"?HX_APP_SPEC=([0-9a-f]+)/.exec(kv.get('Environment') ?? '');
    out.push({
      unit,
      loaded: kv.get('LoadState') === 'loaded',
      active: (kv.get('ActiveState') ?? 'inactive') as ActiveState,
      sub: kv.get('SubState') ?? '',
      mainPid: pid && pid > 0 ? pid : null,
      nRestarts: num(kv.get('NRestarts')) ?? 0,
      memoryBytes: num(kv.get('MemoryCurrent')),
      cpuNs: num(kv.get('CPUUsageNSec')),
      since: timestamp(kv.get('ActiveEnterTimestamp')),
      result: kv.get('Result') ?? '',
      specHash: spec?.[1] ?? null,
      controlGroup: kv.get('ControlGroup') || null,
    });
  }
  return out;
}

export function transientArgs(s: TransientSpec): string[] {
  const env = Object.entries(s.env ?? {}).map(([k, v]) => `--setenv=${k}=${v}`);
  return [
    'systemd-run',
    '--user',
    '--quiet',
    `--unit=${s.unit}`,
    '--slice=app-hx.slice',
    `--description=${s.description}`,
    '--property=Type=exec',
    `--property=Restart=${s.restart}`,
    `--property=RestartSec=${s.restartSec}s`,
    '--property=StartLimitIntervalSec=60',
    '--property=StartLimitBurst=5',
    '--property=TimeoutStopSec=15',
    `--property=SyslogIdentifier=${s.syslogId}`,
    ...(s.remainAfterExit ? ['--property=RemainAfterExit=yes'] : []),
    `--setenv=HX_APP_SPEC=${s.specHash}`,
    ...env,
    ...(s.workdir ? [`--working-directory=${s.workdir}`] : []),
    '--',
    ...s.exec,
  ];
}

export class SystemdUserDriver implements UnitDriver {
  constructor(private exec: HostExec) {}

  private async run(argv: string[], timeoutMs = 15_000): Promise<string> {
    const r = await this.exec(argv, timeoutMs);
    if (r.code !== 0) {
      const msg = (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ');
      throw new Error(msg || `${argv[0]} exited ${r.code ?? 'by timeout'}`);
    }
    return r.stdout;
  }

  async probe(): Promise<{ available: boolean; reason?: string }> {
    const r = await this.exec(['systemctl', '--user', 'is-system-running'], 5_000);
    const state = r.stdout.trim();
    // degraded still runs units; offline or a bus error means no user manager
    if (['running', 'degraded', 'starting', 'initializing'].includes(state)) return { available: true };
    return { available: false, reason: (r.stderr || state || 'systemd --user 不可达').trim() };
  }

  async show(patterns: string[]): Promise<UnitStatus[]> {
    if (patterns.length === 0) return [];
    const base = ['systemctl', '--user', 'show', '--no-pager', `--property=${SHOW_PROPS.join(',')}`];
    let r = await this.exec([...base, '--timestamp=unix', '--', ...patterns], 10_000);
    if (r.code !== 0 && /timestamp/.test(r.stderr)) r = await this.exec([...base, '--', ...patterns], 10_000);
    if (r.code !== 0 && !r.stdout) throw new Error(r.stderr.trim() || 'systemctl show failed');
    return parseShow(r.stdout);
  }

  async startTransient(spec: TransientSpec): Promise<void> {
    await this.run(transientArgs(spec), 30_000);
  }

  async start(unit: string): Promise<void> {
    await this.run(['systemctl', '--user', 'start', '--', unit], 30_000);
  }

  async stop(units: string[]): Promise<void> {
    if (units.length > 0) await this.run(['systemctl', '--user', 'stop', '--', ...units], 30_000);
  }

  async restart(unit: string): Promise<void> {
    await this.run(['systemctl', '--user', 'restart', '--', unit], 30_000);
  }

  async resetFailed(unit: string): Promise<void> {
    await this.exec(['systemctl', '--user', 'reset-failed', '--', unit], 5_000);
  }

  async journal(units: string[], lines: number): Promise<string[]> {
    if (units.length === 0) return [];
    const base = ['journalctl', '--no-pager', '-o', 'short-iso', '-n', String(lines)];
    const clean = (out: string) => out.split('\n').filter((l) => l.length > 0 && !l.startsWith('-- '));
    // Without a per-user journal file the lines sit in the system journal under _SYSTEMD_USER_UNIT
    const own = clean((await this.exec([...base, '--user', ...units.flatMap((u) => ['-u', u])], 10_000)).stdout);
    if (own.length > 0) return own;
    return clean((await this.exec([...base, ...units.map((u) => `--user-unit=${u}`)], 10_000)).stdout);
  }

  bootId(): string {
    try {
      return readFileSync('/proc/sys/kernel/random/boot_id', 'utf-8').trim();
    } catch {
      return 'unknown';
    }
  }
}
