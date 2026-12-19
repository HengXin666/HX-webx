// Boundary parsing for the optional deploy fields of a registry entry; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import type { DeployFields, DeployFieldsInput, RegisteredService } from './types.js';

/** Built-in defaults, applied where a field is absent */
export const DEFAULT_READY_TIMEOUT_MS = 8000;
export const DEFAULT_STOP_GRACE_MS = 5000;
export const DEFAULT_KILL_CHECK_MS = 400;

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const ENV_MAX_KEYS = 64;
const ENV_MAX_VALUE = 4096;
const PRESTART_MAX = 4000;
const PORTS_MAX = 16;
const TIMEOUT_MAX_MS = 600_000;
/** Names the launcher owns; a service env must not override them */
const RESERVED_ENV = new Set(['HX_WEBX_SERVICE', 'HX_WEBX_LAUNCHED_FROM']);

export class DeployFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeployFieldError';
  }
}

export function parseEnv(raw: unknown): Record<string, string> | undefined {
  if (raw === null) return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new DeployFieldError('env 必须是 { 变量名: 字符串 } 对象');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > ENV_MAX_KEYS) throw new DeployFieldError(`env 最多 ${ENV_MAX_KEYS} 项`);
  const out: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!ENV_KEY.test(key)) throw new DeployFieldError(`env 变量名不合法: ${key}`);
    if (RESERVED_ENV.has(key)) throw new DeployFieldError(`env 变量 ${key} 由面板设置, 不能覆盖`);
    if (typeof value !== 'string') throw new DeployFieldError(`env.${key} 必须是字符串`);
    if (value.length > ENV_MAX_VALUE) throw new DeployFieldError(`env.${key} 超过 ${ENV_MAX_VALUE} 字符`);
    out[key] = value;
  }
  return entries.length > 0 ? out : undefined;
}

export function parseCommand(field: string, raw: unknown): string | undefined {
  if (raw === null) return undefined;
  if (typeof raw !== 'string') throw new DeployFieldError(`${field} 必须是字符串命令`);
  const cmd = raw.trim();
  if (cmd.length > PRESTART_MAX) throw new DeployFieldError(`${field} 超过 ${PRESTART_MAX} 字符`);
  return cmd || undefined;
}

export function parsePorts(raw: unknown): number[] | undefined {
  if (raw === null) return undefined;
  if (!Array.isArray(raw)) throw new DeployFieldError('ports 必须是端口数组');
  if (raw.length > PORTS_MAX) throw new DeployFieldError(`ports 最多 ${PORTS_MAX} 个`);
  const out = raw.map((v) => Number(v));
  if (out.some((n) => !Number.isInteger(n) || n < 1 || n > 65535)) throw new DeployFieldError('ports 里每项必须是 1-65535 的整数');
  return out.length > 0 ? [...new Set(out)] : undefined;
}

export function parseTimeout(field: string, raw: unknown, min: number): number | undefined {
  if (raw === null) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > TIMEOUT_MAX_MS) {
    throw new DeployFieldError(`${field} 必须是 ${min}-${TIMEOUT_MAX_MS} 的整数毫秒`);
  }
  return n;
}

/**
 * Request body to stored deploy fields. Omitted keeps prev, null clears, a value replaces.
 * Keeping on omission is deliberate: clients that predate these fields send whole-entry
 * updates without them, and dropping a service's env on such an edit would be silent data loss.
 */
export function parseDeployFields(body: DeployFieldsInput, prev: RegisteredService | undefined): DeployFields {
  const pick = <K extends keyof DeployFields>(key: K, parse: (raw: unknown) => DeployFields[K]): DeployFields[K] =>
    body[key] === undefined ? prev?.[key] : parse(body[key]);
  // Keys stay present when undefined: Registry.register spreads over the previous entry, so a missing key would resurrect it
  return {
    env: pick('env', parseEnv),
    preStart: pick('preStart', (raw) => parseCommand('preStart', raw)),
    stopTimeoutMs: pick('stopTimeoutMs', (raw) => parseTimeout('stopTimeoutMs', raw, 0)),
    readyTimeoutMs: pick('readyTimeoutMs', (raw) => parseTimeout('readyTimeoutMs', raw, 500)),
    ports: pick('ports', parsePorts),
    rollbackCommand: pick('rollbackCommand', (raw) => parseCommand('rollbackCommand', raw)),
  };
}

/** The environment a managed process gets: registry env, then the names the panel owns */
export function serviceEnv(svc: RegisteredService): Record<string, string> {
  return { PORT: String(svc.port), ...(svc.env ?? {}), HX_WEBX_SERVICE: svc.name };
}
