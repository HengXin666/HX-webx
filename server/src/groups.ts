/**
 * 服务组存储 —— 「哪几个服务算一组」。
 *
 * 为什么又是【独立一个文件 + 独立一份三态存储】（与 registry/runtime 并列）：
 * - `registry.json` 是服务【声明】，`runtime.json` 是运行态【派生】，
 *   而组是一层**视图/编排**——它引用注册名，却不持有进程。
 *   把组塞进 registry.json 会让"服务"这个概念同时承载两种粒度；
 *   把组塞进 runtime.json 又会让"可重建的派生状态"混进"必须保留的配置"。
 * - 组没有运行态：组的跑没跑完全由成员的运行态聚合出来（见 groupControl.buildGroupView），
 *   所以它永远不会和 runtime.json 失配 —— 这也是「不落运行态」这条规则的回报。
 *
 * 版本: 旧版本按迁移链升上来并留 .bak-v<N>, 更新的版本或读不懂就只读, 不覆盖;
 * 见 .agents/notes/implemented/architecture/2027-01-01-versioned-state-files.md
 *
 * 决策见 .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ServiceGroup } from './types.js';
import { loadVersioned, ReadOnlyStoreError, versionKey, writeAtomic, type RawFile, type VersionedLoad } from './versionedJson.js';

export const GROUPS_VERSION = 1;

/** A file without a version key has the v1 shape: the key was there from the first release */
const SPEC = { current: GROUPS_VERSION, migrations: { 0: (raw: RawFile) => raw }, versionOf: versionKey('version') };

/** 组名与注册名同一套规范（组名会出现在 URL 与日志里） */
const GROUP_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export class GroupStore {
  private file: string;
  private groups = new Map<string, ServiceGroup>();
  /** Top-level keys this version does not know, and entries it cannot read; both written back untouched */
  private extra: RawFile = {};
  private rejected: unknown[] = [];
  readonly loadInfo: VersionedLoad;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'groups.json');
    this.loadInfo = loadVersioned(this.file, SPEC, 'version');
    this.load();
  }

  /** Why writes are refused, or null */
  get readOnly(): string | null {
    return this.loadInfo.state === 'readOnly' ? this.loadInfo.reason : null;
  }

  private load(): void {
    const l = this.loadInfo;
    if (l.state === 'absent' || !l.body) return;
    const { version: _v, updatedAt: _u, groups, ...extra } = l.body;
    this.extra = extra;
    for (const g of Array.isArray(groups) ? groups : []) {
      if (g && typeof g === 'object' && typeof (g as ServiceGroup).name === 'string') {
        this.groups.set((g as ServiceGroup).name, normalizeGroup(g as ServiceGroup));
      } else {
        this.rejected.push(g);
      }
    }
    if (l.state === 'ok' && l.migratedFrom !== null) this.persist();
  }

  private assertWritable(): void {
    if (this.readOnly) throw new ReadOnlyStoreError(this.readOnly);
  }

  private persist(): void {
    this.assertWritable();
    const payload = {
      ...this.extra,
      version: GROUPS_VERSION,
      updatedAt: Date.now(),
      groups: [...this.groups.values(), ...this.rejected],
    };
    writeAtomic(this.file, JSON.stringify(payload, null, 2));
  }

  static isValidName(name: string): boolean {
    return GROUP_NAME_RE.test(name);
  }

  static normalizeName(name: string): string {
    return name.trim().toLowerCase().replace(/[^a-zA-Z0-9._-]+/g, '-');
  }

  /** 注册 / 更新一个组 */
  upsert(group: ServiceGroup): ServiceGroup {
    this.assertWritable();
    const prev = this.groups.get(group.name);
    const merged = normalizeGroup({
      ...(prev ?? {}),
      ...group,
      name: group.name,
      createdAt: prev?.createdAt ?? group.createdAt,
      updatedAt: Date.now(),
    });
    this.groups.set(merged.name, merged);
    this.persist();
    return merged;
  }

  delete(name: string): boolean {
    this.assertWritable();
    const existed = this.groups.delete(name);
    if (existed) this.persist();
    return existed;
  }

  get(name: string): ServiceGroup | undefined {
    return this.groups.get(name);
  }

  has(name: string): boolean {
    return this.groups.has(name);
  }

  /** 按 order 再按名字排序（面板的成组展示顺序） */
  list(): ServiceGroup[] {
    return [...this.groups.values()].sort(
      (a, b) => a.order - b.order || a.name.localeCompare(b.name),
    );
  }

  /**
   * 服务被注销 / TTL 到期后，把它从所有组的成员里摘掉。
   *
   * 为什么不直接删掉留空成员：组是用户配的编排，成员没了只说明"这个服务暂时不在"，
   * 顺手删成员等于替用户改了配置。这里返回被改动的组名，让调用方打日志。
   * （成员为空数组的组会被保留 —— 面板显示"空组"，用户自己决定删不删。）
   */
  removeMemberEverywhere(serviceName: string): string[] {
    // Read-only: leave the members; the view already marks a missing one as missing
    if (this.readOnly) return [];
    const touched: string[] = [];
    for (const [name, g] of this.groups) {
      if (!g.members.includes(serviceName)) continue;
      this.groups.set(name, { ...g, members: g.members.filter((m) => m !== serviceName), updatedAt: Date.now() });
      touched.push(name);
    }
    if (touched.length > 0) this.persist();
    return touched;
  }

  /** 该服务出现在哪些组里（服务详情/卡片用） */
  groupsOf(serviceName: string): ServiceGroup[] {
    return this.list().filter((g) => g.members.includes(serviceName));
  }
}

/** 归一化：去重成员、夹紧 order、补默认值 —— 手写/API 写入都要过这一关 */
export function normalizeGroup(g: ServiceGroup): ServiceGroup {
  const members: string[] = [];
  for (const m of g.members ?? []) {
    const n = typeof m === 'string' ? m.trim().toLowerCase() : '';
    if (n && !members.includes(n)) members.push(n);
  }
  const { autostart: _legacy, ...rest } = g as ServiceGroup & { autostart?: unknown };
  return {
    ...rest,
    title: g.title?.trim() || undefined,
    description: g.description?.trim() || undefined,
    order: Number.isFinite(g.order) ? g.order : 0,
    members,
    source: g.source ?? 'manual',
  };
}
