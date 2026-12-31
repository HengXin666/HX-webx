// Parse untrusted app input (API bodies, apps.json entries) into AppSpec at the boundary
import { createHash } from 'node:crypto';
import { parseAppId, type AppKind, type AppSpec, type RestartPolicy, type Runner } from './types.js';

const RESTART: readonly RestartPolicy[] = ['no', 'on-failure', 'always'];
const KINDS: readonly AppKind[] = ['service', 'desktop'];
const UNIT_RE = /^[A-Za-z0-9:_.@\\-]+\.(service|scope)$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

function parseRunner(raw: unknown, kind: AppKind): Parsed<Runner> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'runner 缺失' };
  const r = raw as Record<string, unknown>;
  if (r.type === 'unit') {
    const unit = str(r.unit);
    if (!unit || !UNIT_RE.test(unit)) return { ok: false, error: `unit 名不合法: ${String(r.unit)}` };
    return { ok: true, value: { type: 'unit', unit } };
  }
  if (r.type !== 'transient') return { ok: false, error: 'runner.type 只能是 transient 或 unit' };
  const exec = Array.isArray(r.exec) ? r.exec.filter((a): a is string => typeof a === 'string') : [];
  if (exec.length === 0 || !exec[0]!.startsWith('/')) return { ok: false, error: 'exec 第一项必须是绝对路径' };
  const workdir = str(r.workdir);
  if (workdir && !workdir.startsWith('/')) return { ok: false, error: 'workdir 必须是绝对路径' };
  const env: Record<string, string> = {};
  if (r.env && typeof r.env === 'object') {
    for (const [k, v] of Object.entries(r.env as Record<string, unknown>)) {
      if (!ENV_KEY_RE.test(k) || typeof v !== 'string') return { ok: false, error: `环境变量不合法: ${k}` };
      env[k] = v;
    }
  }
  // A desktop app closed by its user exits 0; restarting it would fight the user
  const restart = RESTART.includes(r.restart as RestartPolicy) ? (r.restart as RestartPolicy) : kind === 'desktop' ? 'no' : 'on-failure';
  const restartSec = Number.isFinite(r.restartSec) ? Math.min(600, Math.max(1, Math.round(r.restartSec as number))) : 2;
  return {
    ok: true,
    value: { type: 'transient', exec, ...(workdir ? { workdir } : {}), ...(Object.keys(env).length ? { env } : {}), restart, restartSec },
  };
}

/** prev keeps createdAt and the flags an edit did not send */
export function parseAppSpec(raw: unknown, now: number, prev?: AppSpec): Parsed<AppSpec> {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '请求体必须是对象' };
  const r = raw as Record<string, unknown>;
  const id = parseAppId(r.id ?? prev?.id);
  if (!id) return { ok: false, error: 'id 只能是小写字母, 数字, 点和横线, 以字母或数字开头' };
  // hx-app-svc-* belongs to panel services (serviceUnit in types.ts)
  if (id.startsWith('svc-')) return { ok: false, error: 'id 不能以 svc- 开头, 那是面板服务的 unit 前缀' };
  const kind = KINDS.includes(r.kind as AppKind) ? (r.kind as AppKind) : (prev?.kind ?? 'service');
  const runner = parseRunner(r.runner ?? prev?.runner, kind);
  if (!runner.ok) return runner;
  const url = str(r.url);
  if (url && !/^https?:\/\//.test(url)) return { ok: false, error: 'url 必须是 http(s) 地址' };
  const healthUrl = str((r.health as Record<string, unknown> | undefined)?.url);
  if (healthUrl && !/^https?:\/\//.test(healthUrl)) return { ok: false, error: 'health.url 必须是 http(s) 地址' };
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const desktopId = str(r.desktopId);
  const icon = str(r.icon);
  return {
    ok: true,
    value: {
      id,
      title: str(r.title) ?? prev?.title ?? id,
      kind,
      runner: runner.value,
      ...(desktopId ? { desktopId } : {}),
      ...(icon ? { icon } : {}),
      ...(url ? { url } : {}),
      ...(healthUrl ? { health: { url: healthUrl } } : {}),
      pinned: bool(r.pinned, prev?.pinned ?? false),
      autostart: bool(r.autostart, prev?.autostart ?? false),
      createdAt: prev?.createdAt ?? (Number.isFinite(r.createdAt) ? (r.createdAt as number) : now),
      updatedAt: now,
    },
  };
}

/** What a transient unit was created from; a different hash means the running unit is stale */
export function specHash(spec: AppSpec): string {
  if (spec.runner.type !== 'transient') return '';
  const { exec, workdir, env, restart, restartSec } = spec.runner;
  return createHash('sha256')
    .update(JSON.stringify({ exec, workdir, env, restart, restartSec, title: spec.title }))
    .digest('hex')
    .slice(0, 16);
}
