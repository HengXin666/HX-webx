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
import { quiet, runWatchdog, setWatchdog } from '../../data/actions';
import { CORE_PERIOD, useCore } from '../../data/hooks';
import { useResource } from '../../data/store';
import { fmtClock, fmtTime } from '../../domain/format';
import { href, serviceHref } from '../../route';
import { Link, navigate, useQuery } from '../../router';
import type { OpsWatchdogItem, OpsWatchdogResponse, ServiceView } from '../../types';
import { EmptyState, Hint, LinkButton, Loading, PageHeader, Section } from '../../ui/kit';

function rank(i: OpsWatchdogItem): number {
  if (i.disabledAt) return 0;
  if (i.circuitOpenUntil && i.circuitOpenUntil > Date.now()) return 1;
  return i.crashCountInWindow > 0 ? 2 : 3;
}

function StateCell({ item, svc }: { item: OpsWatchdogItem; svc?: ServiceView }) {
  if (item.disabledAt) {
    return (
      <Hint text={item.disabledReason ?? '连续熔断后被自动停用'}>
        <Badge variant="outline" dot="destructive">已停用 · {fmtTime(item.disabledAt)}</Badge>
      </Hint>
    );
  }
  if (item.circuitOpenUntil && item.circuitOpenUntil > Date.now()) {
    return <Badge variant="outline" dot="warning">熔断中 · {Math.ceil((item.circuitOpenUntil - Date.now()) / 1000)}s 后重试</Badge>;
  }
  const note = svc?.run.respawn?.note;
  if (note) return <span className="block max-w-72 truncate text-xs text-muted-foreground" title={note}>{note}</span>;
  return <Badge variant="outline" dot="success">正常</Badge>;
}

export function WatchdogPage() {
  const { services } = useCore();
  // Per-service watchdog rows are not in the snapshot; they are read only while this page is open
  const full = useResource<OpsWatchdogResponse>('watchdogFull', CORE_PERIOD);
  const ops = full.data;
  const loading = full.loading;
  const [query, setQuery] = useQuery();
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const byName = useMemo(() => new Map(services.map((s) => [s.name, s])), [services]);
  const rows = useMemo(
    () => [...(ops?.items ?? [])].filter((i) => !q || i.name.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)),
    [ops, q],
  );
  const columns = useMemo<ColumnDef<OpsWatchdogItem>[]>(
    () => [
      {
        id: 'name',
        header: '服务',
        enableSorting: false,
        cell: ({ row: { original: i } }) => (
          <span className="flex flex-wrap items-center gap-1.5">
            <Link to={serviceHref(i.name)} className="font-mono font-medium hover:text-brand hover:underline" onClick={(e) => e.stopPropagation()}>
              {i.name}
            </Link>
            {!i.managed && <Badge variant="secondary">未托管</Badge>}
            {i.managed && !i.configurable && <Badge variant="outline" dot="warning">未配启动命令</Badge>}
          </span>
        ),
      },
      {
        id: 'enabled',
        header: '看护',
        enableSorting: false,
        cell: ({ row: { original: i } }) => (
          <span onClick={(e) => e.stopPropagation()}>
            <Switch size="sm" checked={i.enabled} disabled={!i.managed || !i.configurable} onCheckedChange={(v) => quiet(setWatchdog(i.name, v))} aria-label={`${i.name} 的崩溃看护`} />
          </span>
        ),
      },
      { id: 'crash', header: '窗口内崩溃', enableSorting: false, cell: ({ row: { original: i } }) => <span className={i.crashCountInWindow > 0 ? 'font-semibold text-warning tabular-nums' : 'tabular-nums'}>{i.crashCountInWindow}</span> },
      {
        id: 'restarts',
        header: '累计重启',
        enableSorting: false,
        cell: ({ row: { original: i } }) => (
          <span className="tabular-nums">
            {i.autoRestarts}
            {i.lastRestartAt && <span className="text-xs text-muted-foreground"> · {fmtClock(i.lastRestartAt)}</span>}
          </span>
        ),
      },
      { id: 'state', header: '状态', enableSorting: false, cell: ({ row: { original: i } }) => <StateCell item={i} svc={byName.get(i.name)} /> },
    ],
    [byName],
  );

  if (loading) return <Loading rows={4} />;
  const s = ops?.stats;
  return (
    <>
      <PageHeader
        title="看护"
        description={`每 ${Math.round((ops?.intervalMs ?? 5000) / 1000)}s 巡检: 异常退出自动重启; 1 分钟连崩 3 次熔断, 接连熔断则停用看护. 手动停止的服务不会被回拉`}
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
          <AlertDescription>崩溃看护已被环境变量关闭 (HX_WEBX_WATCHDOG=false), 此页只读, 不会自动重启任何服务</AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-3 gap-3 lg:grid-cols-6">
        <Stat label="纳入看护" value={s?.watched ?? 0} />
        <Stat label="看护已开" value={s?.armed ?? 0} color="var(--success)" />
        <Stat label="窗口内有崩溃" value={s?.restarting ?? 0} color="var(--warning)" />
        <Stat label="熔断冷却中" value={s?.circuitOpen ?? 0} color="var(--warning)" />
        <Stat label="看护已停用" value={s?.disabled ?? 0} color="var(--destructive)" />
        <Stat label="累计自动重启" value={s?.totalAutoRestarts ?? 0} color="var(--chart-2)" />
      </div>
      <Section
        title="逐服务"
        description="只有面板启动过的服务会被看护"
        flush
        action={<Input size="sm" className="w-48" leading={<Search />} value={query.get('q') ?? ''} onChange={(e) => setQuery({ q: e.target.value }, { replace: true })} placeholder="服务名" />}
      >
        {rows.length === 0 ? (
          <div className="px-4">
            <EmptyState compact title={q ? '没有匹配的服务' : '还没有注册任何服务'} />
          </div>
        ) : (
          <DataTable data={rows} columns={columns} getRowId={(i) => i.name} density="compact" pageSize={200} onRowClick={(i) => navigate(serviceHref(i.name))} aria-label="崩溃看护" />
        )}
      </Section>
    </>
  );
}
