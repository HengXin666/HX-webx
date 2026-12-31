/**
 * data/apps.json: the launcher's declarations, with a versioned schema. An older file is backed up to
 * apps.json.bak-v<N> before it is migrated; a newer one is read but never written, so a rollback to an
 * older webx cannot destroy what a newer one wrote. Entries that fail to parse are kept verbatim, and keys
 * this version does not know stay on their entry, so a downgrade followed by an upgrade loses nothing.
 * See .agents/notes/implemented/architecture/2027-01-01-launcher-units-own-processes.md
 */
import { copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { parseAppSpec } from './spec.js';
import type { AppId, AppSpec } from './types.js';

export const APPS_SCHEMA_VERSION = 1;

/** Keys parseAppSpec reads; anything else on an entry is carried through untouched */
const SPEC_KEYS: ReadonlySet<string> = new Set([
  'id', 'title', 'kind', 'runner', 'desktopId', 'icon', 'url', 'health', 'pinned', 'autostart', 'createdAt', 'updatedAt',
]);

type RawFile = { schemaVersion?: number; apps?: unknown[]; rejected?: unknown[]; [k: string]: unknown };

/** MIGRATIONS[n] turns a version n file into version n + 1; pure, so a crash mid-way just reruns it */
export const MIGRATIONS: Record<number, (raw: RawFile) => RawFile> = {
  // Version 0 is a bare array of apps, the shape before the schema had a version
  0: (raw) => ({ schemaVersion: 1, apps: Array.isArray(raw) ? raw : (raw.apps ?? []) }),
};

export function migrate(raw: RawFile, target = APPS_SCHEMA_VERSION): { file: RawFile; from: number } {
  const from = Array.isArray(raw) ? 0 : (raw.schemaVersion ?? 0);
  let file = raw;
  for (let v = from; v < target; v++) {
    const step = MIGRATIONS[v];
    if (!step) throw new Error(`apps.json 缺少 v${v} → v${v + 1} 的迁移`);
    file = { ...step(file), schemaVersion: v + 1 };
  }
  return { file, from };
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

export interface RegistryLoad {
  migratedFrom: number | null;
  backup: string | null;
  readOnly: boolean;
  rejected: number;
}

export class AppRegistry {
  readonly file: string;
  private apps = new Map<AppId, AppSpec>();
  /** Raw entries this version could not parse; written back untouched */
  private rejected: unknown[] = [];
  private extra: Record<string, unknown> = {};
  /** Per app, the keys of its stored entry that AppSpec does not have */
  private unknownKeys = new Map<AppId, Record<string, unknown>>();
  private readOnlyReason: string | null = null;
  readonly loadInfo: RegistryLoad;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'apps.json');
    this.loadInfo = this.load();
  }

  private load(): RegistryLoad {
    const info: RegistryLoad = { migratedFrom: null, backup: null, readOnly: false, rejected: 0 };
    if (!existsSync(this.file)) return info;
    let raw: RawFile;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf-8')) as RawFile;
    } catch (err) {
      this.readOnlyReason = `apps.json 读不懂 (${(err as Error).message}); 只读运行, 不覆盖它`;
      info.readOnly = true;
      return info;
    }
    const version = Array.isArray(raw) ? 0 : (raw.schemaVersion ?? 0);
    let file = raw;
    if (version > APPS_SCHEMA_VERSION) {
      this.readOnlyReason = `apps.json 是 v${version}, 本版只认到 v${APPS_SCHEMA_VERSION}; 只读运行, 不写回`;
      info.readOnly = true;
    } else if (version < APPS_SCHEMA_VERSION) {
      const backup = `${this.file}.bak-v${version}`;
      if (!existsSync(backup)) copyFileSync(this.file, backup);
      file = migrate(raw).file;
      info.migratedFrom = version;
      info.backup = backup;
    }
    const { apps, rejected, schemaVersion: _v, ...extra } = file;
    this.extra = extra;
    this.rejected = Array.isArray(rejected) ? [...rejected] : [];
    for (const entry of apps ?? []) {
      const parsed = parseAppSpec(entry, Date.now());
      if (!parsed.ok) {
        this.rejected.push(entry);
        continue;
      }
      const updatedAt = (entry as { updatedAt?: unknown }).updatedAt;
      const unknown = Object.fromEntries(Object.entries(entry as Record<string, unknown>).filter(([k]) => !SPEC_KEYS.has(k)));
      if (Object.keys(unknown).length) this.unknownKeys.set(parsed.value.id, unknown);
      this.apps.set(parsed.value.id, { ...parsed.value, updatedAt: Number.isFinite(updatedAt) ? (updatedAt as number) : parsed.value.updatedAt });
    }
    info.rejected = this.rejected.length;
    if (info.migratedFrom !== null) this.persist();
    return info;
  }

  get readOnly(): string | null {
    return this.readOnlyReason;
  }

  private persist(): void {
    if (this.readOnlyReason) throw new Error(this.readOnlyReason);
    const body = {
      ...this.extra,
      schemaVersion: APPS_SCHEMA_VERSION,
      apps: [...this.apps.values()].sort((a, b) => a.createdAt - b.createdAt).map((a) => ({ ...this.unknownKeys.get(a.id), ...a })),
      ...(this.rejected.length ? { rejected: this.rejected } : {}),
    };
    writeAtomic(this.file, `${JSON.stringify(body, null, 2)}\n`);
  }

  list(): AppSpec[] {
    return [...this.apps.values()];
  }

  get(id: AppId): AppSpec | undefined {
    return this.apps.get(id);
  }

  upsert(spec: AppSpec): AppSpec {
    const prev = this.apps.get(spec.id);
    this.apps.set(spec.id, spec);
    try {
      this.persist();
    } catch (err) {
      if (prev) this.apps.set(spec.id, prev);
      else this.apps.delete(spec.id);
      throw err;
    }
    return spec;
  }

  remove(id: AppId): boolean {
    const prev = this.apps.get(id);
    if (!prev) return false;
    this.apps.delete(id);
    const unknown = this.unknownKeys.get(id);
    this.unknownKeys.delete(id);
    try {
      this.persist();
    } catch (err) {
      this.apps.set(id, prev);
      if (unknown) this.unknownKeys.set(id, unknown);
      throw err;
    }
    return true;
  }
}
