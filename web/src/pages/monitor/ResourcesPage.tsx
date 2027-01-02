// Per-unit resources as systemd accounts them (memory, CPU time, tasks of each service's and app's cgroup); ?sort orders the
// table, a row opens that service's resources tab or the app's logs. CPU share is derived from two readings in the panel
import { useMemo } from 'react';
import { DataTable, type ColumnDef } from '@hx/ui/data';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Activity, Cpu, ListTree, MemoryStick } from 'lucide-react';
import type { AppsSnapshot } from '../../appTypes';
import { CORE_PERIOD, useCore } from '../../data/hooks';
import { useResource } from '../../data/store';
import { fmtCpu } from '../../domain/appState';
import { fmtBytes, fmtDuration } from '../../domain/format';
import { href, serviceHref } from '../../route';
import { Link, navigate, useQuery } from '../../router';
import { EmptyState, Loading, PageHeader, Section } from '../../ui/kit';
import { Stat } from '../../ui/Stat';

const SORTS = { mem: '按内存', cpu: '按 CPU', name: '按名字' } as const;
type Sort = keyof typeof SORTS;

interface Row {
  id: string;
  kind: 'service' | 'app';
  name: string;
  to: string;
  unit: string | null;
  pid: number | null;
  memoryBytes: number | null;
  cpuPercent: number | null;
  cpuNanos: number | null;
  tasks: number | null;
}

const orNull = (v: number | null | undefined) => (v === undefined ? null : v);

export default function ResourcesPage() {
  const { services, info, loading } = useCore();
  const apps = useResource<AppsSnapshot>('apps', CORE_PERIOD);
  const [query, setQuery] = useQuery();
  const sort: Sort = (query.get('sort') as Sort) in SORTS ? (query.get('sort') as Sort) : 'mem';

  const rows = useMemo(() => {
    const list: Row[] = [];
    for (const s of services) {
      if (!s.run.unit) continue;
      list.push({
        id: `svc:${s.name}`,
        kind: 'service',
        name: s.name,
        to: serviceHref(s.name, 'resources'),
        unit: s.run.unit,
        pid: s.run.pid,
        memoryBytes: orNull(s.run.memoryBytes),
        cpuPercent: s.run.pid !== null ? orNull(s.run.cpuPercent) : null,
        cpuNanos: orNull(s.run.cpuNanos),
        tasks: orNull(s.run.tasks),
      });
    }
    for (const a of apps.data?.apps ?? []) {
      if (a.units.length === 0) continue;
      list.push({
        id: `app:${a.id}`,
        kind: 'app',
        name: a.title,
        to: href({ page: 'apps' }, { log: a.id }),
        unit: a.units[0] ?? null,
        pid: a.mainPid,
        memoryBytes: a.memoryBytes,
        cpuPercent: a.cpuPercent,
        cpuNanos: null,
        tasks: null,
      });
    }
    if (sort === 'name') return list.sort((a, b) => a.name.localeCompare(b.name));
    if (sort === 'cpu') return list.sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1));
    return list.sort((a, b) => (b.memoryBytes ?? -1) - (a.memoryBytes ?? -1));
  }, [services, apps.data, sort]);

  const live = rows.filter((r) => r.pid !== null);
  const totalMem = live.reduce((n, r) => n + (r.memoryBytes ?? 0), 0);
  const totalCpu = live.some((r) => r.cpuPercent !== null) ? live.reduce((n, r) => n + (r.cpuPercent ?? 0), 0) : null;
  const totalTasks = live.reduce((n, r) => n + (r.tasks ?? 0), 0);

  const columns = useMemo<ColumnDef<Row>[]>(
    () => [
      {
        id: 'name',
        header: '名称',
        enableSorting: false,
        cell: ({ row: { original: r } }) => (
          <span className="flex items-center gap-1.5">
            <Link to={r.to} className="font-mono font-medium hover:text-brand hover:underline" onClick={(e) => e.stopPropagation()}>
              {r.name}
            </Link>
            <Badge variant="secondary">{r.kind === 'service' ? '服务' : '应用'}</Badge>
          </span>
        ),
      },
      { id: 'unit', header: 'unit', enableSorting: false, cell: ({ row: { original: r } }) => <span className="font-mono text-xs text-muted-foreground">{r.unit ?? '—'}</span> },
      { id: 'pid', header: '主进程', enableSorting: false, cell: ({ row: { original: r } }) => <span className="font-mono text-muted-foreground tabular-nums">{r.pid ?? '—'}</span> },
      { id: 'mem', header: '内存', enableSorting: false, cell: ({ row: { original: r } }) => <span className="tabular-nums">{r.memoryBytes === null ? '—' : fmtBytes(r.memoryBytes)}</span> },
      { id: 'cpu', header: 'CPU', enableSorting: false, cell: ({ row: { original: r } }) => <span className="tabular-nums">{fmtCpu(r.cpuPercent) ?? '—'}</span> },
      { id: 'cputime', header: 'CPU 时间', enableSorting: false, cell: ({ row: { original: r } }) => <span className="text-muted-foreground tabular-nums">{r.cpuNanos === null ? '—' : fmtDuration(r.cpuNanos / 1e9)}</span> },
      { id: 'tasks', header: '任务数', enableSorting: false, cell: ({ row: { original: r } }) => <span className="text-muted-foreground tabular-nums">{r.tasks ?? '—'}</span> },
    ],
    [],
  );

  if (loading) return <Loading rows={4} />;
  return (
    <>
      <PageHeader title="资源" description="每个服务和应用各是一个 systemd --user unit, 数字是它整个 cgroup 的记账; 只在这一页打开时读取, 不存历史" />
      {info?.execMode !== 'systemd-unit' && (
        <Alert variant="warning">
          <AlertDescription>守护进程不管理 unit ({info?.execDetail || '原因未知'}), 没有可读的记账</AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="在运行的 unit" icon={<Activity />} value={live.length} extra={`共 ${rows.length} 个`} />
        <Stat label="内存合计" icon={<MemoryStick />} value={live.length ? fmtBytes(totalMem) : '—'} color="var(--chart-2)" />
        <Stat label="CPU 合计" icon={<Cpu />} value={fmtCpu(totalCpu) ?? '—'} extra="两次读数之差" color="var(--chart-3)" />
        <Stat label="任务数合计" icon={<ListTree />} value={live.length ? totalTasks : '—'} extra="仅服务" color="var(--chart-4)" />
      </div>
      <Section
        title="逐个 unit"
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
        {rows.length === 0 ? (
          <div className="px-4">
            <EmptyState compact title="守护进程还没有运行过任何 unit" description="从服务或启动器启动一个, 这里就有它的记账" />
          </div>
        ) : (
          <DataTable data={rows} columns={columns} getRowId={(r) => r.id} density="compact" pageSize={200} onRowClick={(r) => navigate(r.to)} aria-label="逐个 unit 的资源" />
        )}
      </Section>
    </>
  );
}
