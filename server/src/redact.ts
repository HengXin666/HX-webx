// Masks secret values in commands, argv and env before they leave /api or reach a webx-written log; see .agents/notes/implemented/bug-fix/2027-01-01-api-redacts-command-secrets.md
import type { NextFunction, Request, Response } from 'express';

export const REDACTED = '[REDACTED]';

const SECRET_WORDS = new Set([
  'key', 'apikey', 'token', 'secret', 'password', 'passwd', 'pass', 'pwd',
  'auth', 'authorization', 'credential', 'credentials', 'cookie', 'bearer',
]);

/** --api-key, AQB_API_KEY, apiKey, client_secret, X-Auth-Token; the last word decides, so --key-file and TOKEN_PATH stay readable */
export function isSecretName(name: string): boolean {
  const words = name
    .replace(/^-+/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0 || words[0] === 'no') return false;
  return SECRET_WORDS.has(words[words.length - 1]!);
}

const KNOWN_SHAPES = [
  /^(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}$/,
  /^(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}$/,
  /^xox[abposr]-[A-Za-z0-9-]{10,}$/,
  /^AKIA[0-9A-Z]{16}$/,
  /^AIza[0-9A-Za-z_-]{30,}$/,
  /^hxw_[0-9a-f]{16,}$/,
  /^eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}$/,
];

/** Long opaque token: 32+ chars with digits and either mixed case or many digits; slugs and paths do not qualify */
function looksOpaque(v: string): boolean {
  if (!/^[A-Za-z0-9_\-+=]{32,}$/.test(v)) return false;
  const digits = v.replace(/[^0-9]/g, '').length;
  return /[A-Za-z]/.test(v) && digits > 0 && (digits >= 6 || (/[a-z]/.test(v) && /[A-Z]/.test(v)));
}

export function looksSecret(v: string, opaque = true): boolean {
  return KNOWN_SHAPES.some((r) => r.test(v)) || (opaque && looksOpaque(v));
}

const mask = (v: string): string => (v === '' || v === REDACTED ? v : REDACTED);

function redactWith(s: string, opaque: boolean): string {
  return s
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:)([^\s@/'"]+)@/gi, (_m, pre: string, v: string) => `${pre}${mask(v)}@`)
    .replace(/\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/=-]{6,})/gi, (_m, kind: string, sp: string, v: string) => `${kind}${sp}${mask(v)}`)
    .replace(/("([A-Za-z_][\w.-]*)"\s*:\s*")([^"]*)(")/g, (m, pre: string, name: string, v: string, post: string) =>
      isSecretName(name) ? `${pre}${mask(v)}${post}` : m,
    )
    .replace(
      /(^|[\s'"(;&?])(-{0,2}[A-Za-z_][\w.-]*)=(?:"([^"]*)"|'([^']*)'|([^\s'"&;]*))/g,
      (m, lead: string, name: string, dq?: string, sq?: string, bare?: string) => {
        if (!isSecretName(name)) return m;
        if (dq !== undefined) return `${lead}${name}="${mask(dq)}"`;
        if (sq !== undefined) return `${lead}${name}='${mask(sq)}'`;
        return `${lead}${name}=${mask(bare ?? '')}`;
      },
    )
    .replace(
      /(^|\s)(--?[A-Za-z][\w.-]*)(\s+)(?:"([^"]*)"|'([^']*)'|([^\s'"-][^\s'"]*))/g,
      (m, lead: string, flag: string, sp: string, dq?: string, sq?: string, bare?: string) => {
        if (!isSecretName(flag)) return m;
        if (dq !== undefined) return `${lead}${flag}${sp}"${mask(dq)}"`;
        if (sq !== undefined) return `${lead}${flag}${sp}'${mask(sq)}'`;
        return `${lead}${flag}${sp}${mask(bare ?? '')}`;
      },
    )
    .replace(/[^\s'"=:,;&?()<>`]+/g, (tok) => (looksSecret(tok, opaque) ? REDACTED : tok));
}

/** A shell command line: secret-named assignments and flags, URL passwords, Bearer values and token-shaped words */
export function redactCommand(s: string): string {
  return redactWith(s, true);
}

/** Free text such as an event message or a log: the same, minus the long-token guess that would also hide commit hashes */
export function redactMessage(s: string): string {
  return redactWith(s, false);
}

export function redactArgv(argv: string[]): string[] {
  return argv.map((a, i) => {
    const prev = argv[i - 1];
    if (prev && /^--?[A-Za-z]/.test(prev) && !prev.includes('=') && isSecretName(prev) && !a.startsWith('-')) return mask(a);
    return redactCommand(a);
  });
}

function redactEnvValue(name: string, v: string): string {
  return isSecretName(name) || looksSecret(v) ? mask(v) : redactCommand(v);
}

export function redactEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, redactEnvValue(k, v)]));
}

const COMMAND_KEYS = new Set(['startCommand', 'preStart', 'command', 'cmdline']);
const TEXT_KEYS = new Set(['recentLog']);
const ARGV_KEYS = new Set(['args', 'exec']);
const ENV_KEYS = new Set(['env']);

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isStringMap = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');

function walk(value: unknown, key?: string): unknown {
  if (typeof value === 'string') {
    if (key && COMMAND_KEYS.has(key)) return redactCommand(value);
    if (key && TEXT_KEYS.has(key)) return redactMessage(value);
    return value;
  }
  if (Array.isArray(value)) return key && ARGV_KEYS.has(key) && isStringArray(value) ? redactArgv(value) : value.map((v) => walk(v));
  if (value && typeof value === 'object') {
    if (key && ENV_KEYS.has(key) && isStringMap(value)) return redactEnv(value);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
  }
  return value;
}

/** Any JSON body: command, argv and env fields are redacted wherever they sit */
export function redactPayload<T>(body: T): T {
  if (body === undefined || body === null || typeof body !== 'object') return body;
  return walk(JSON.parse(JSON.stringify(body))) as T;
}

/** Mounted on /api after the guard, so every route, including ones added later, answers through it */
export function redactResponses(_req: Request, res: Response, next: NextFunction): void {
  const json = res.json.bind(res);
  res.json = (body?: unknown) => json(redactPayload(body));
  next();
}

export class RedactedValueError extends Error {
  constructor(readonly field: string) {
    super(`${field} 含 ${REDACTED} 占位符但不是原样读回的值; 改这一项就整段重填真实内容`);
  }
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function restoreWalk(incoming: unknown, stored: unknown, key: string | undefined, path: string): unknown {
  if (typeof incoming === 'string') {
    if (!incoming.includes(REDACTED) || !key || !(COMMAND_KEYS.has(key) || TEXT_KEYS.has(key))) return incoming;
    const view = typeof stored === 'string' ? (COMMAND_KEYS.has(key) ? redactCommand(stored) : redactMessage(stored)) : undefined;
    if (view === incoming) return stored;
    throw new RedactedValueError(path);
  }
  if (Array.isArray(incoming)) {
    if (key && ARGV_KEYS.has(key) && isStringArray(incoming)) {
      if (!incoming.some((a) => a.includes(REDACTED))) return incoming;
      if (isStringArray(stored) && sameJson(redactArgv(stored), incoming)) return stored;
      throw new RedactedValueError(path);
    }
    return incoming.map((v, i) => restoreWalk(v, Array.isArray(stored) ? stored[i] : undefined, undefined, `${path}[${i}]`));
  }
  if (incoming && typeof incoming === 'object') {
    const prev = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
    if (key && ENV_KEYS.has(key) && isStringMap(incoming)) {
      return Object.fromEntries(
        Object.entries(incoming).map(([k, v]) => {
          if (!v.includes(REDACTED)) return [k, v];
          const old = prev[k];
          if (typeof old === 'string' && redactEnvValue(k, old) === v) return [k, old];
          throw new RedactedValueError(`${path}.${k}`);
        }),
      );
    }
    return Object.fromEntries(Object.entries(incoming).map(([k, v]) => [k, restoreWalk(v, prev[k], k, path ? `${path}.${k}` : k)]));
  }
  return incoming;
}

/**
 * A write body that carries a value exactly as the redacted read showed it gets the stored value back,
 * so the panel's edit form can put back what it read; a placeholder in anything else is refused
 */
export function restoreRedacted<T>(incoming: T, stored: unknown): T {
  return restoreWalk(incoming, stored, undefined, '') as T;
}
