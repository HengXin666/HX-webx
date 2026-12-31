/**
 * One JSON state file with a version number. An older file is copied to <file>.bak-v<N> once, then migrated
 * by pure steps; a newer or unparsable file is loaded read-only and never written, so a rollback to an older
 * webx cannot destroy what a newer one wrote. Callers keep keys they do not know when they write back.
 * See .agents/notes/implemented/architecture/2027-01-01-versioned-state-files.md
 */
import { closeSync, copyFileSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { basename } from 'node:path';

export type RawFile = Record<string, unknown>;

export interface VersionedSpec {
  current: number;
  /** MIGRATIONS[n] turns a version n body into version n + 1; the version key is set afterwards */
  migrations: Record<number, (raw: RawFile) => RawFile>;
  /** The version of a parsed body; null when the body is not a shape this file ever had */
  versionOf: (raw: unknown) => number | null;
}

export type VersionedLoad =
  | { state: 'absent' }
  | { state: 'ok'; body: RawFile; migratedFrom: number | null; backup: string | null }
  | { state: 'readOnly'; body: RawFile | null; reason: string };

/** The usual shape: an object whose `key` is a non-negative integer, or no key at all for version 0 */
export function versionKey(key: string): (raw: unknown) => number | null {
  return (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const v = (raw as RawFile)[key];
    if (v === undefined) return 0;
    return Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null;
  };
}

export function migrate(raw: RawFile, from: number, spec: VersionedSpec, key: string): RawFile {
  let body = raw;
  for (let v = from; v < spec.current; v++) {
    const step = spec.migrations[v];
    if (!step) throw new Error(`缺少 v${v} → v${v + 1} 的迁移`);
    body = { ...step(body), [key]: v + 1 };
  }
  return body;
}

/** Reads and, when older, migrates the file; the caller writes the migrated body back */
export function loadVersioned(file: string, spec: VersionedSpec, key: string): VersionedLoad {
  if (!existsSync(file)) return { state: 'absent' };
  const name = basename(file);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (err) {
    return { state: 'readOnly', body: null, reason: `${name} 读不懂 (${(err as Error).message}); 只读运行, 不覆盖它` };
  }
  const version = spec.versionOf(raw);
  if (version === null) return { state: 'readOnly', body: null, reason: `${name} 不是认识的格式; 只读运行, 不覆盖它` };
  if (version > spec.current) {
    return { state: 'readOnly', body: raw as RawFile, reason: `${name} 是 v${version}, 本版只认到 v${spec.current}; 只读运行, 不写回` };
  }
  if (version === spec.current) return { state: 'ok', body: raw as RawFile, migratedFrom: null, backup: null };
  const backup = `${file}.bak-v${version}`;
  if (!existsSync(backup)) copyFileSync(file, backup);
  try {
    return { state: 'ok', body: migrate(raw as RawFile, version, spec, key), migratedFrom: version, backup };
  } catch (err) {
    return { state: 'readOnly', body: raw as RawFile, reason: `${name} 从 v${version} 迁移失败 (${(err as Error).message}); 只读运行, 不覆盖它` };
  }
}

export function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

/** Thrown by a write against a read-only store; routes answer it with 409 */
export class ReadOnlyStoreError extends Error {
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = 'ReadOnlyStoreError';
  }
}
