// One-shot data migrations run before any store loads; see .agents/notes/implemented/feature/2026-12-10-pinned-one-owner.md
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Services that were hard-coded as never-give-up infrastructure before pinned existed */
const LEGACY_CRITICAL = ['hx-pxy', 'hxcp', 'hx-browser'];

type Json = Record<string, unknown>;

interface Step {
  id: string;
  run(dir: string): string[];
}

function readJson(file: string): Json | null {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf-8')) as Json;
  } catch {
    return null;
  }
}

/** The first backup a step makes wins, so a rerun never overwrites the original copy */
function backup(file: string, step: string): void {
  const bak = `${file}.${step}.bak`;
  if (existsSync(file) && !existsSync(bak)) copyFileSync(file, bak);
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 2), 'utf-8');
  renameSync(`${file}.tmp`, file);
}

function archive(file: string): boolean {
  if (!existsSync(file)) return false;
  const to = `${file}.migrated`;
  if (existsSync(to)) return false;
  renameSync(file, to);
  return true;
}

const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** pinned = members of autostart groups, autostart plan items, and critical services; ports are never touched */
const pinnedV1: Step = {
  id: 'pinned-v1',
  run(dir) {
    const regFile = join(dir, 'registry.json');
    const reg = readJson(regFile);
    const services = Array.isArray(reg?.services) ? (reg.services as Json[]) : [];
    const groups = Array.isArray(readJson(join(dir, 'groups.json'))?.groups) ? (readJson(join(dir, 'groups.json'))!.groups as Json[]) : [];
    const plan = Array.isArray(readJson(join(dir, 'autostart-plan.json'))?.items) ? (readJson(join(dir, 'autostart-plan.json'))!.items as Json[]) : [];
    const byGroup = new Map(groups.map((g) => [String(g.name), names(g.members)]));

    const pin = new Set<string>();
    for (const g of groups) if (g.autostart === true) names(g.members).forEach((n) => pin.add(n));
    for (const item of plan) {
      if (item.kind === 'group') (byGroup.get(String(item.name)) ?? []).forEach((n) => pin.add(n));
      if (item.kind === 'service') pin.add(String(item.name));
    }
    for (const s of services) {
      if (s.critical === true || (LEGACY_CRITICAL.includes(String(s.name)) && s.critical !== false)) pin.add(String(s.name));
    }

    const log: string[] = [];
    backup(join(dir, 'groups.json'), 'pinned-v1');
    if (reg && services.length > 0) {
      backup(regFile, 'pinned-v1');
      for (const s of services) {
        if (pin.has(String(s.name))) s.pinned = true;
        delete s.critical;
      }
      writeJson(regFile, reg);
      log.push(`pinned: ${services.filter((s) => s.pinned === true).map((s) => s.name).join(', ') || '(none)'}`);
    }
    if (archive(join(dir, 'autostart-plan.json'))) log.push('autostart-plan.json archived');
    if (archive(join(dir, 'autostart.json'))) log.push('autostart.json archived');
    return log;
  },
};

export const STEPS: Step[] = [pinnedV1];

interface Ledger {
  applied: string[];
}

/** Idempotent: each step runs once per data dir and records itself in migrations.json */
export function migrateDataDir(dir: string, steps: Step[] = STEPS): string[] {
  const ledgerFile = join(dir, 'migrations.json');
  const ledger = (readJson(ledgerFile) as Ledger | null) ?? { applied: [] };
  const out: string[] = [];
  for (const step of steps) {
    if (ledger.applied.includes(step.id)) continue;
    for (const line of step.run(dir)) out.push(`${step.id}: ${line}`);
    ledger.applied.push(step.id);
    writeJson(ledgerFile, ledger);
  }
  return out;
}
