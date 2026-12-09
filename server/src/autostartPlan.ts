// Ordered autostart plan and boot reports; see .agents/notes/implemented/feature/2026-12-10-server-platform.md
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AutostartPlan, AutostartPlanItem, BootReport, ServiceGroup } from './types.js';

export const DEFAULT_ITEM_READY_TIMEOUT_MS = 30_000;
const MAX_ITEMS = 64;
const MAX_DELAY_MS = 600_000;
const BOOTS_KEEP = 100;

export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlanError';
  }
}

const groupItem = (name: string): AutostartPlanItem => ({
  kind: 'group',
  name,
  delayMs: 0,
  waitReady: true,
  readyTimeoutMs: DEFAULT_ITEM_READY_TIMEOUT_MS,
});

/**
 * The group flag in groups.json stays the single fact of whether a group autostarts.
 * The plan keeps order, delays and service items: group items whose flag is off are
 * dropped, flagged groups missing from the plan are appended in group order. Running
 * it again on its own output changes nothing.
 */
export function reconcilePlan(plan: AutostartPlan, groups: ServiceGroup[]): AutostartPlan {
  const flagged = new Set(groups.filter((g) => g.autostart).map((g) => g.name));
  const seen = new Set<string>();
  const items: AutostartPlanItem[] = [];
  for (const item of plan.items) {
    const key = `${item.kind}:${item.name}`;
    if (seen.has(key)) continue;
    if (item.kind === 'group' && !flagged.has(item.name)) continue;
    seen.add(key);
    items.push(item);
  }
  for (const g of groups) {
    if (g.autostart && !seen.has(`group:${g.name}`)) items.push(groupItem(g.name));
  }
  return { version: 1, items };
}

/** Validate PUT items against what exists right now */
export function parsePlanItems(raw: unknown, known: { group: (n: string) => boolean; service: (n: string) => boolean }): AutostartPlanItem[] {
  if (!Array.isArray(raw)) throw new PlanError('items 必须是数组');
  if (raw.length > MAX_ITEMS) throw new PlanError(`items 最多 ${MAX_ITEMS} 项`);
  const seen = new Set<string>();
  return (raw as Array<Record<string, unknown>>).map((r, i) => {
    if (typeof r !== 'object' || r === null) throw new PlanError(`items[${i}] 必须是对象`);
    const kind = r.kind;
    if (kind !== 'group' && kind !== 'service') throw new PlanError(`items[${i}].kind 必须是 group 或 service`);
    const name = String(r.name ?? '').trim().toLowerCase();
    if (!known[kind](name)) throw new PlanError(`items[${i}]: ${kind === 'group' ? '服务组' : '服务'} ${name || '(空)'} 不存在`);
    const key = `${kind}:${name}`;
    if (seen.has(key)) throw new PlanError(`items[${i}]: ${key} 重复`);
    seen.add(key);
    const int = (v: unknown, field: string, def: number, min: number): number => {
      if (v === undefined || v === null) return def;
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > MAX_DELAY_MS) throw new PlanError(`items[${i}].${field} 必须是 ${min}-${MAX_DELAY_MS} 的整数毫秒`);
      return n;
    };
    return {
      kind,
      name,
      delayMs: int(r.delayMs, 'delayMs', 0, 0),
      waitReady: r.waitReady !== false,
      readyTimeoutMs: int(r.readyTimeoutMs, 'readyTimeoutMs', DEFAULT_ITEM_READY_TIMEOUT_MS, 1000),
    };
  });
}

/** data/autostart-plan.json; data/autostart.json keeps the last run result as before */
export class AutostartPlanStore {
  private readonly file: string;
  private plan: AutostartPlan = { version: 1, items: [] };

  constructor(private dataDir: string) {
    this.file = join(dataDir, 'autostart-plan.json');
    if (!existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as AutostartPlan;
      if (raw.version === 1 && Array.isArray(raw.items)) this.plan = { version: 1, items: raw.items };
    } catch (err) {
      console.warn('[autostart] autostart-plan.json 读取失败, 从服务组重建:', (err as Error).message);
    }
  }

  /** Reconciled against the current group flags; written back only when that changed it */
  get(groups: ServiceGroup[]): AutostartPlan {
    const next = reconcilePlan(this.plan, groups);
    if (JSON.stringify(next) !== JSON.stringify(this.plan) || !existsSync(this.file)) this.save(next);
    return this.plan;
  }

  save(plan: AutostartPlan): void {
    this.plan = plan;
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(plan, null, 2), 'utf-8');
      renameSync(tmp, this.file);
    } catch (err) {
      console.error('[autostart] autostart-plan.json 落盘失败:', (err as Error).message);
    }
  }
}

/** data/ops/boots.jsonl, one report per non-deferred run, trimmed to the newest BOOTS_KEEP */
export class BootLog {
  private readonly file: string;
  private latest: BootReport | null;

  constructor(dataDir: string) {
    this.file = join(dataDir, 'ops', 'boots.jsonl');
    this.latest = this.list(1)[0] ?? null;
  }

  /** Newest report, kept in memory for the snapshot */
  last(): BootReport | null {
    return this.latest;
  }

  append(report: BootReport): void {
    this.latest = report;
    try {
      mkdirSync(join(this.file, '..'), { recursive: true });
      appendFileSync(this.file, `${JSON.stringify(report)}\n`, 'utf-8');
      const lines = readFileSync(this.file, 'utf-8').split('\n').filter(Boolean);
      if (lines.length > BOOTS_KEEP * 2) {
        const tmp = `${this.file}.tmp`;
        writeFileSync(tmp, `${lines.slice(-BOOTS_KEEP).join('\n')}\n`, 'utf-8');
        renameSync(tmp, this.file);
      }
    } catch (err) {
      console.error('[autostart] boots.jsonl 写入失败:', (err as Error).message);
    }
  }

  /** Newest first; broken lines are skipped */
  list(limit = 20): BootReport[] {
    if (!existsSync(this.file)) return [];
    try {
      const lines = readFileSync(this.file, 'utf-8').split('\n').filter(Boolean);
      const out: BootReport[] = [];
      for (const line of lines.slice(-Math.min(Math.max(limit, 1), BOOTS_KEEP)).reverse()) {
        try {
          out.push(JSON.parse(line) as BootReport);
        } catch {
          /* half-written line */
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}
