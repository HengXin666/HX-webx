// Crash watchdog: the one place its per-service switch lives. ?q filters the table
import { useMemo } from 'react';
import { DataTable, type ColumnDef } from '@hx/ui/data';
import { Stat } from '../../ui/Stat';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Input } from '@hx/ui/ui/input';
import { Switch } from '@hx/ui/ui/switch';
import { StatefulButton } from '@hx/ui/interactions';
import { Search } from 'lucide-react';
import { quiet, runWatchdog, setPinned } from '../../data/actions';
import { CORE_PERIOD, useCore } from '../../data/hooks';
import { useResource } from '../../data/store';
import { fmtClock } from '../../domain/format';
import { href, serviceHref } from '../../route';
import { Link, navigate, useQuery } from '../../router';
import type { OpsWatchdogResponse, ServiceView, UnitStatus } from '../../types';
import { EmptyState, Hint, LinkButton, Loading, PageHeader, Section } from '../../ui/kit';

const rowId = (i: UnitStatus) => `${i.kind}:${i.key}`;
const untilMs = (i: UnitStatus) => (i.breaker.until ? Date.parse(i.breaker.until) : 0);
const rowHref = (i: UnitStatus) => (i.kind === 'service' ? serviceHref(i.key) : href({ page: 'apps' }, { log: i.key }));

function rank(i: UnitStatus): number {
  if (i.breaker.phase === 'disabled') return 0;
  if (i.breaker.phase === 'cooling') return 1;
  if (i.active === 'failed') return 2;
  return (i.breaker.crashes?.length ?? 0) > 0 ? 3 : 4;
}

function StateCell({ item, svc }: { item: UnitStatus; svc?: ServiceView }) {
  if (item.breaker.phase === 'disabled') {
    return (
      <Hint text="连续熔断后被自动停用; 手动启动一次会重新打开看护">
        <Badge variant="outline" dot="destructive">已停用</Badge>
      </Hint>
    );
  }
  if (item.breaker.phase === 'cooling') {
    const left = Math.max(0, Math.ceil((untilMs(item) - Date.now()) / 1000));
    return <Badge variant="outline" dot="warning">熔断中 · {left}s 后重试</Badge>;
  }
  const note = svc?.run.respawn?.note;
  if (note) return <span className="block max-w-72 truncate text-xs text-muted-foreground" title={note}>{note}</span>;
  if (item.active === 'failed') return <Badge variant="outline" dot="destructive">unit 失败 · 退出码 {item.exitStatus}</Badge>;
  return <Badge variant="outline" dot="success">正常</Badge>;
}

export function WatchdogPage() {
  const { services } = useCore();
  // Per-unit rows are not in the snapshot; they are read only while this page is open
  const full = useResource<OpsWatchdogResponse>('watchdogFull', CORE_PERIOD);
  const ops = full.data;
  const loading = full.loading;
  const [query, setQuery] = useQuery();
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const byName = useMemo(() => new Map(services.map((s) => [s.name, s])), [services]);
  const rows = useMemo(
    () => [...(ops?.items ?? [])].filter((i) => !q || i.key.toLowerCase().includes(q) || i.unit.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key)),
    [ops, q],
  );
  const columns = useMemo<ColumnDef<UnitStatus>[]>(
    () => [
      {
        id: 'name',
        header: '名称',
        enableSorting: false,
        cell: ({ row: { original: i } }) => (
          <span className="flex flex-wrap items-center gap-1.5">
            <Link to={rowHref(i)} className="font-mono font-medium hover:text-brand hover:underline" onClick={(e) => e.stopPropagation()}>
              {i.key}
            </Link>
            <Badge variant="secondary">{i.kind === 'service' ? '服务' : '应用'}</Badge>
            {i.stale && <Badge variant="outline" dot="warning">待重启</Badge>}
          </span>
        ),
      },
      { id: 'unit', header: 'unit', enableSorting: false, cell: ({ row: { original: i } }) => <span className="font-mono text-xs text-muted-foreground">{i.unit} · {i.active}/{i.sub}</span> },
      {
        id: 'pinned',
        header: '常驻',
        enableSorting: false,
        cell: ({ row: { original: i } }) =>
          i.kind === 'service' ? (
            <span onClick={(e) => e.stopPropagation()}>
              <Switch size="sm" checked={byName.get(i.key)?.pinned === true} onCheckedChange={(v) => quiet(setPinned(i.key, v))} aria-label={`${i.key} 常驻`} />
            </span>
          ) : (
            <span className="text-muted-foreground">—</span>
          ),
      },
      {
        id: 'crash',
        header: '窗口内崩溃',
        enableSorting: false,
        cell: ({ row: { original: i } }) => {
          const n = i.breaker.crashes?.length ?? 0;
          return <span className={n > 0 ? 'font-semibold text-warning tabular-nums' : 'tabular-nums'}>{n}</span>;
        },
      },
      {
        id: 'restarts',
        header: 'systemd 重启',
        enableSorting: false,
        cell: ({ row: { original: i } }) => (
          <span className="tabular-nums">
            {i.nRestarts}
            {i.since && i.active === 'active' && <span className="text-xs text-muted-foreground"> · 自 {fmtClock(Date.parse(i.since))}</span>}
          </span>
        ),
      },
      { id: 'state', header: '状态', enableSorting: false, cell: ({ row: { original: i } }) => <StateCell item={i} svc={i.kind === 'service' ? byName.get(i.key) : undefined} /> },
    ],
    [byName],
  );

  if (loading) return <Loading rows={4} />;
  return (
    <>
      <PageHeader
        title="看护"
        description={`systemd 负责崩溃重启, 守护进程每 ${Math.round((ops?.intervalMs ?? 2000) / 1000)}s 数一次崩溃: 1 分钟连崩 3 次熔断, 接连熔断则停用看护 (常驻的一直退避重试). 手动停止的不会被回拉`}
        actions={
          <>
            <LinkButton to={href({ page: 'notifications', tab: 'channels' })} size="sm" variant="ghost">
              通知
            </LinkButton>
            <StatefulButton size="sm" variant="outline" action={runWatchdog} pendingLabel="巡检中">
              立即巡检一轮
            </StatefulButton>
          </>
        }
      />
      {ops && !ops.enabled && (
        <Alert variant="warning">
          <AlertDescription>systemd --user 不可用, 守护进程不管理任何 unit; 此页只读</AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="纳入看护的服务" value={ops?.watched ?? 0} />
        <Stat label="熔断冷却中" value={ops?.circuitOpen ?? 0} color="var(--warning)" />
        <Stat label="看护已停用" value={ops?.disabled ?? 0} color="var(--destructive)" />
        <Stat label="systemd 累计重启" value={ops?.autoRestarts ?? 0} color="var(--chart-2)" />
      </div>
      <Section
        title="逐个 unit"
        description="守护进程启动过或接管的服务和应用, 每个一个 systemd --user unit"
        flush
        action={<Input size="sm" className="w-48" leading={<Search />} value={query.get('q') ?? ''} onChange={(e) => setQuery({ q: e.target.value }, { replace: true })} placeholder="名称或 unit" />}
      >
        {rows.length === 0 ? (
          <div className="px-4">
            <EmptyState compact title={q ? '没有匹配的 unit' : '守护进程还没有管理任何 unit'} />
          </div>
        ) : (
          <DataTable data={rows} columns={columns} getRowId={rowId} density="compact" pageSize={200} onRowClick={(i) => navigate(rowHref(i))} aria-label="崩溃看护" />
        )}
      </Section>
    </>
  );
}
