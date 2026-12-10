// Ordered autostart plan: groups and single services, each with a delay and an optional wait-for-ready. A group's presence in
// the plan is the same fact as its autostart flag, so removing a group here turns its autostart off
import { useState } from 'react';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Switch } from '@hx/ui/ui/switch';
import { StatefulButton } from '@hx/ui/interactions';
import { ArrowDown, ArrowUp, Undo2, X } from 'lucide-react';
import { useCore } from '../../data/hooks';
import { savePlan } from '../../data/platformActions';
import { useResource } from '../../data/store';
import type { AutostartPlan, AutostartPlanItem } from '../../platformTypes';
import { groupHref, serviceHref } from '../../route';
import { Link } from '../../router';
import { EmptyState, Hint, Loading, Section } from '../../ui/kit';

interface Row {
  kind: AutostartPlanItem['kind'];
  name: string;
  delay: string;
  waitReady: boolean;
  ready: string;
}

const toRow = (i: AutostartPlanItem): Row => ({
  kind: i.kind,
  name: i.name,
  delay: String(i.delayMs / 1000),
  waitReady: i.waitReady,
  ready: String(i.readyTimeoutMs / 1000),
});
const fresh = (kind: Row['kind'], name: string): Row => ({ kind, name, delay: '0', waitReady: true, ready: '30' });

function toItems(rows: Row[]): AutostartPlanItem[] {
  return rows.map((r, i) => {
    const delay = Number(r.delay || 0);
    const ready = Number(r.ready || 30);
    if (!(Number.isFinite(delay) && delay >= 0 && delay <= 600)) throw new Error(`第 ${i + 1} 项: 延时必须是 0-600 秒`);
    if (!(Number.isFinite(ready) && ready >= 1 && ready <= 600)) throw new Error(`第 ${i + 1} 项: 就绪上限必须是 1-600 秒`);
    return { kind: r.kind, name: r.name, delayMs: Math.round(delay * 1000), waitReady: r.waitReady, readyTimeoutMs: Math.round(ready * 1000) };
  });
}

export function PlanEditor() {
  const plan = useResource<AutostartPlan>('autostartPlan', 30_000);
  if (plan.loading) return <Loading rows={3} />;
  if (!plan.data) return <EmptyState tone="destructive" title="读不到自启计划" description={plan.error} />;
  return <Editor key={JSON.stringify(plan.data.items)} saved={plan.data.items} />;
}

function Editor({ saved }: { saved: AutostartPlanItem[] }) {
  const { groups, services } = useCore();
  const [rows, setRows] = useState<Row[]>(() => saved.map(toRow));
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(rows) !== JSON.stringify(saved.map(toRow));
  const has = (kind: Row['kind'], name: string) => rows.some((r) => r.kind === kind && r.name === name);
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: number) =>
    setRows((rs) => {
      const to = i + d;
      if (to < 0 || to >= rs.length) return rs;
      const next = [...rs];
      [next[i], next[to]] = [next[to]!, next[i]!];
      return next;
    });
  const groupOf = new Map(groups.map((g) => [g.name, g]));

  const save = async () => {
    try {
      const items = toItems(rows);
      setError(null);
      await savePlan(items);
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
  };

  return (
    <Section
      title="开机后按这个顺序拉起"
      description="已经在跑的成员会被跳过; 一项失败不影响后面的项. 移出计划的服务组同时关闭它的开机自启"
      action={
        <>
          {dirty && (
            <Button size="xs" variant="ghost" onClick={() => setRows(saved.map(toRow))}>
              <Undo2 /> 还原
            </Button>
          )}
          <StatefulButton size="xs" disabled={!dirty} action={save} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
            保存计划
          </StatefulButton>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {rows.length === 0 && <EmptyState compact title="计划是空的" description="从下面加入服务组或单个服务" />}
        {rows.map((r, i) => {
          const g = r.kind === 'group' ? groupOf.get(r.name) : undefined;
          const gone = r.kind === 'group' ? !g : !services.some((s) => s.name === r.name);
          return (
            <div key={`${r.kind}:${r.name}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card p-2.5">
              <Badge variant="secondary" className="size-6 justify-center p-0 tabular-nums">
                {i + 1}
              </Badge>
              <Badge variant="outline">{r.kind === 'group' ? '服务组' : '服务'}</Badge>
              <div className="min-w-40 flex-1">
                <Link
                  to={r.kind === 'group' ? groupHref(r.name) : serviceHref(r.name)}
                  className="font-mono text-sm font-medium hover:text-brand hover:underline"
                >
                  {g?.title || r.name}
                </Link>
                {gone && (
                  <Badge variant="outline" dot="warning" className="ml-2">
                    已不存在
                  </Badge>
                )}
                {g && <div className="truncate font-mono text-xs text-muted-foreground">{g.members.length === 0 ? '没有成员' : g.members.join(' → ')}</div>}
              </div>
              <Hint text="这一项开始前先等多久">
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  延时
                  <Input
                    size="sm"
                    className="w-16 tabular-nums"
                    inputMode="decimal"
                    value={r.delay}
                    aria-label={`${r.name} 延时秒数`}
                    onChange={(e) => set(i, { delay: e.target.value.replace(/[^\d.]/g, '') })}
                  />
                  秒
                </span>
              </Hint>
              <Hint text="等这一项的成员通过健康检查再开始下一项; 超时记为未就绪, 后面照常继续">
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Switch size="sm" checked={r.waitReady} onCheckedChange={(v) => set(i, { waitReady: v })} aria-label={`${r.name} 等就绪`} />
                  等就绪, 最多
                  <Input
                    size="sm"
                    className="w-16 tabular-nums"
                    inputMode="decimal"
                    disabled={!r.waitReady}
                    value={r.ready}
                    aria-label={`${r.name} 就绪上限秒数`}
                    onChange={(e) => set(i, { ready: e.target.value.replace(/[^\d.]/g, '') })}
                  />
                  秒
                </span>
              </Hint>
              <div className="ml-auto flex items-center">
                <Button size="icon-xs" variant="ghost" aria-label="上移" disabled={i === 0} onClick={() => move(i, -1)}>
                  <ArrowUp />
                </Button>
                <Button size="icon-xs" variant="ghost" aria-label="下移" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                  <ArrowDown />
                </Button>
                <Button size="icon-xs" variant="ghost" aria-label="移出计划" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  <X />
                </Button>
              </div>
            </div>
          );
        })}
        <div className="mt-1 flex flex-wrap gap-2">
          <Select value="" onValueChange={(v) => setRows((rs) => [...rs, fresh('group', v)])}>
            <SelectTrigger size="sm" className="w-48">
              <SelectValue placeholder="加入服务组…" />
            </SelectTrigger>
            <SelectContent>
              {groups
                .filter((g) => !has('group', g.name))
                .map((g) => (
                  <SelectItem key={g.name} value={g.name}>
                    {g.title || g.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <Select value="" onValueChange={(v) => setRows((rs) => [...rs, fresh('service', v)])}>
            <SelectTrigger size="sm" className="w-48">
              <SelectValue placeholder="加入单个服务…" />
            </SelectTrigger>
            <SelectContent>
              {services
                .filter((s) => !has('service', s.name) && s.startCommand?.trim())
                .map((s) => (
                  <SelectItem key={s.name} value={s.name}>
                    {s.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </Section>
  );
}
