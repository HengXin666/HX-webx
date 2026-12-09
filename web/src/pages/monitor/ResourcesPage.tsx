// Host and per-service resources; ?sort orders the table, a row opens that service's resources tab. Loaded lazily with the chart code
import { useMemo } from 'react';
import { AreaTrend, DataTable, type ColumnDef } from '@hx/ui/data';
import { Stat } from '../../ui/Stat';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Item, ItemContent, ItemGroup, ItemMeta, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { Progress } from '@hx/ui/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { StatefulButton } from '@hx/ui/interactions';
import { cn } from '@hx/ui/utils';
import { Activity, Cpu, Gauge, MemoryStick } from 'lucide-react';
import { resetResources, sampleResources } from '../../data/actions';
import { useResource } from '../../data/store';
import { fmtBytes, fmtClock, fmtRate } from '../../domain/format';
import { serviceHref } from '../../route';
import { Link, navigate, useQuery } from '../../router';
import type { ResourceRow, ResourcesResponse } from '../../types';
import { EmptyState, Loading, PageHeader, Section } from '../../ui/kit';

const SORTS = { mem: '按内存', cpu: '按 CPU', name: '按名字' } as const;
type Sort = keyof typeof SORTS;
const CHART = { disabled: true } as const;

export default function ResourcesPage() {
  const res = useResource<ResourcesResponse>('resources', 3000);
  const [query, setQuery] = useQuery();
  const sort: Sort = (query.get('sort') as Sort) in SORTS ? (query.get('sort') as Sort) : 'mem';
  const d = res.data;
  const sys = d?.system ?? null;
  const memPct = sys && sys.sysMemTotal > 0 ? Math.round((sys.sysMemUsed / sys.sysMemTotal) * 1000) / 10 : 0;
  const points = useMemo(
    () => (d?.systemHistory ?? []).map((p) => ({ t: fmtClock(p.at), cpu: p.cpuPercent, mem: p.memPercent, rx: p.rxKBs, tx: p.txKBs })),
    [d],
  );
  const rows = useMemo(() => {
    const list = [...(d?.services ?? [])];
    if (sort === 'name') return list.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'cpu') return list.sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1));
    return list.sort((a, b) => (b.memMB ?? -1) - (a.memMB ?? -1));
  }, [d, sort]);
  const cpuHot = d?.thresholds.cpuPercent ?? 90;

  const columns = useMemo<ColumnDef<ResourceRow>[]>(
    () => [
      {
        id: 'name',
        header: '服务',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <span className="flex items-center gap-1.5">
            <Link to={serviceHref(r.name, 'resources')} className="font-mono font-medium hover:text-brand hover:underline" onClick={(e) => e.stopPropagation()}>
              {r.name}
            </Link>
            {!r.monitored && <Badge variant="secondary">未托管</Badge>}
          </span>
        ),
      },
      { id: 'pid', header: '进程', enableSorting: false, cell: ({ row: { original: r } }) => <span className="font-mono text-muted-foreground tabular-nums">{r.pid ?? '—'}{r.processes && r.processes > 1 ? ` ×${r.processes}` : ''}</span> },
      { id: 'mem', header: '内存', enableSorting: false, cell: ({ row: { original: r } }) => <span className={cn('tabular-nums', r.memRatio !== null && r.memRatio >= 1 && 'font-semibold text-destructive')}>{r.memMB === null ? '—' : `${r.memMB} MB`}</span> },
      { id: 'cpu', header: 'CPU', enableSorting: false, cell: ({ row: { original: r } }) => <span className={cn('tabular-nums', r.cpuPercent !== null && r.cpuPercent >= cpuHot && 'font-semibold text-destructive')}>{r.cpuPercent === null ? '—' : `${r.cpuPercent}%`}</span> },
      { id: 'rx', header: '下行', enableSorting: false, cell: ({ row }) => <span className="tabular-nums">{fmtRate(row.original.rxBps)}</span> },
      { id: 'tx', header: '上行', enableSorting: false, cell: ({ row }) => <span className="tabular-nums">{fmtRate(row.original.txBps)}</span> },
      {
        id: 'ratio',
        header: '内存水位',
        enableSorting: false,
        cell: ({ row: { original: r } }) =>
          r.memRatio === null ? '—' : <Progress className="w-28" size="sm" value={Math.min(100, Math.round(r.memRatio * 100))} tone={r.memRatio >= 1 ? 'destructive' : r.memRatio >= 0.75 ? 'warning' : 'default'} />,
      },
      { id: 'sockets', header: '连接', enableSorting: false, cell: ({ row }) => <span className="text-muted-foreground tabular-nums">{row.original.sockets ?? '—'}</span> },
    ],
    [cpuHot],
  );

  if (res.loading) return <Loading rows={4} />;
  if (!d) return <EmptyState tone="destructive" title="读不到资源数据" description={res.error} />;

  return (
    <>
      <PageHeader
        title="资源"
        description={`每 ${Math.round(d.intervalMs / 1000)}s 采一次宿主与面板托管服务的整棵进程树; 超过 ${fmtBytes(d.thresholds.memBytes)} 或 CPU ${cpuHot}% 写告警`}
        actions={
          <>
            <StatefulButton size="sm" variant="outline" action={sampleResources} pendingLabel="采集中">
              立即采样
            </StatefulButton>
            <StatefulButton size="sm" variant="ghost" action={resetResources} pendingLabel="清空中">
              清空历史
            </StatefulButton>
          </>
        }
      />
      {!d.enabled && (
        <Alert variant="warning">
          <AlertDescription>资源监控已被环境变量关闭 (HX_WEBX_RESOURCES=false), 只显示已落盘的历史样本</AlertDescription>
        </Alert>
      )}
      {!d.trafficAvailable && (
        <Alert variant="warning">
          <AlertDescription>流量统计不可用: {d.trafficReason ?? '未知原因'}; 内存与 CPU 不受影响</AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="系统 CPU" icon={<Cpu />} value={sys?.sysCpuPercent == null ? '—' : `${sys.sysCpuPercent}%`} />
        <Stat label="系统内存" icon={<MemoryStick />} value={`${memPct}%`} extra={sys ? `${fmtBytes(sys.sysMemUsed)} / ${fmtBytes(sys.sysMemTotal)}` : undefined} color="var(--chart-2)" />
        <Stat label="被监控服务" icon={<Activity />} value={sys?.monitored ?? 0} extra="面板托管且在运行" color="var(--chart-3)" />
        <Stat label="已积累样本" icon={<Gauge />} value={d.samples} extra={d.latestAt ? `最近 ${fmtClock(d.latestAt)}` : '还没有样本'} color="var(--chart-4)" />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Section title="CPU 与内存 (%)">
          {points.length < 2 ? <EmptyState compact title="还在攒样本" /> : <AreaTrend data={points} x="t" height={200} animation={CHART} series={[{ key: 'cpu', label: 'CPU %' }, { key: 'mem', label: '内存 %' }]} />}
        </Section>
        <Section title="流量 (KB/s, 被监控服务之和, 仅 TCP)">
          {points.length < 2 || !d.trafficAvailable ? <EmptyState compact title={d.trafficAvailable ? '还在攒样本' : '流量统计不可用'} /> : <AreaTrend data={points} x="t" height={200} animation={CHART} series={[{ key: 'rx', label: '下行' }, { key: 'tx', label: '上行' }]} />}
        </Section>
      </div>
      <Section
        title="逐服务当前值"
        description="整棵进程树之和; 未托管的服务没有可信 PID, 不采"
        flush
        action={
          <Select value={sort} onValueChange={(v) => setQuery({ sort: v === 'mem' ? '' : v })}>
            <SelectTrigger size="sm" className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(SORTS) as Sort[]).map((k) => (
                <SelectItem key={k} value={k}>
                  {SORTS[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        <DataTable data={rows} columns={columns} getRowId={(r) => r.name} density="compact" pageSize={200} onRowClick={(r) => navigate(serviceHref(r.name, 'resources'))} empty="还没有被监控的服务" aria-label="逐服务资源" />
      </Section>
      <Section title="告警流水" description="同时写进事件流 (resource.mem_high / resource.cpu_high)">
        {d.alerts.length === 0 ? (
          <EmptyState compact title="还没有触发过资源告警" />
        ) : (
          <ItemGroup size="sm">
            {[...d.alerts].reverse().map((a) => (
              <Item key={`${a.at}-${a.name}-${a.kind}`}>
                <ItemMeta className="w-20 font-mono tabular-nums">{fmtClock(a.at)}</ItemMeta>
                <Badge variant="outline" dot={a.kind === 'mem' ? 'warning' : 'destructive'}>
                  {a.kind === 'mem' ? '内存' : 'CPU'}
                </Badge>
                <ItemContent>
                  <ItemTitle className="font-normal">
                    <ItemTrigger asChild>
                      <Link to={serviceHref(a.name, 'resources')} className="font-mono">
                        {a.name}
                      </Link>
                    </ItemTrigger>
                  </ItemTitle>
                </ItemContent>
                <ItemMeta>{a.kind === 'mem' ? `${Math.round(a.value / 1024 / 1024)} MB (阈值 ${Math.round(a.threshold / 1024 / 1024)} MB)` : `${a.value}% (阈值 ${a.threshold}%)`}</ItemMeta>
              </Item>
            ))}
          </ItemGroup>
        )}
      </Section>
    </>
  );
}
