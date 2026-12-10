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
 * 版本身份与 registry/runtime 一致：结构变了就 +1，旧文件整份丢弃重建，
 * 绝不拿旧结构硬读（否则升级后会出现字段半新半旧的幽灵组）。
 *
 * 决策见 .agents/notes/implemented/feature/2026-09-15-service-groups-and-autostart.md
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ServiceGroup } from './types.js';

/** 存储结构版本：结构变了就 +1，旧文件会被直接丢弃重建 */
export const GROUPS_VERSION = 1;

/** 组名与注册名同一套规范（组名会出现在 URL 与日志里） */
const GROUP_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

interface FileShape {
  version: number;
  updatedAt: number;
  groups: ServiceGroup[];
}

export class GroupStore {
  private file: string;
  private tmpFile: string;
  private groups = new Map<string, ServiceGroup>();

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'groups.json');
    this.tmpFile = `${this.file}.tmp`;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as FileShape;
      if (raw.version !== GROUPS_VERSION) {
        console.warn(`[groups] 版本不符 (${raw.version} != ${GROUPS_VERSION})，丢弃重建服务组`);
        return;
      }
      for (const g of raw.groups ?? []) {
        if (g && typeof g.name === 'string') this.groups.set(g.name, normalizeGroup(g));
      }
    } catch (err) {
      console.warn('[groups] 读取失败（将重建）:', (err as Error).message);
    }
  }

  private persist(): void {
    try {
      const payload: FileShape = {
        version: GROUPS_VERSION,
        updatedAt: Date.now(),
        groups: [...this.groups.values()],
      };
      writeFileSync(this.tmpFile, JSON.stringify(payload, null, 2), 'utf-8');
      renameSync(this.tmpFile, this.file);
    } catch (err) {
      console.error('[groups] 落盘失败:', (err as Error).message);
    }
  }

  static isValidName(name: string): boolean {
    return GROUP_NAME_RE.test(name);
  }

  static normalizeName(name: string): string {
    return name.trim().toLowerCase().replace(/[^a-zA-Z0-9._-]+/g, '-');
  }

  /** 注册 / 更新一个组 */
  upsert(group: ServiceGroup): ServiceGroup {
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
