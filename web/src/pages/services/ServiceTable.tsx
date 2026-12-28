import { useMemo } from 'react';
import { DataTable, type ColumnDef } from '@hx/ui/data';
import { useNow } from '../../data/hooks';
import { uptimeSec } from '../../data/snapshot';
import { fmtDuration } from '../../domain/format';
import { respawnView, runStateView } from '../../domain/runState';
import { serviceHref } from '../../route';
import { Link, navigate } from '../../router';
import type { ServiceView } from '../../types';
import { StatusBadge } from '../../ui/kit';
import { ServiceIcon } from '../../ui/ServiceIcon';
import { serviceDirectUrl } from '../../directUrl';
import { PinSwitch, PrimaryAction, ServiceMenu } from './ServiceActions';

export function ServiceTable({ rows }: { rows: ServiceView[] }) {
  const now = useNow(10_000);
  const columns = useMemo<ColumnDef<ServiceView>[]>(
    () => [
      {
        id: 'name',
        header: '服务',
        enableSorting: false,
        cell: ({ row: { original: s } }) => (
          <div className="flex min-w-0 items-center gap-2">
            <ServiceIcon svc={s} size="sm" />
            <Link to={serviceHref(s.name)} className="truncate font-mono font-medium hover:text-brand hover:underline" onClick={(e) => e.stopPropagation()}>
              {s.name}
            </Link>
          </div>
        ),
      },
      {
        id: 'port',
        header: '端口',
        enableSorting: false,
        cell: ({ row: { original: s } }) => (
          <a href={serviceDirectUrl(s)} target="_blank" rel="noopener noreferrer" className="font-mono tabular-nums hover:text-brand hover:underline" onClick={(e) => e.stopPropagation()}>
            :{s.port}
          </a>
        ),
      },
      {
        id: 'state',
        header: '状态',
        enableSorting: false,
        cell: ({ row: { original: s } }) => {
          const rs = respawnView(s.run.respawn);
          return (
            <div className="flex flex-wrap gap-1">
              <StatusBadge view={runStateView(s)} />
              {rs && <StatusBadge view={rs} />}
            </div>
          );
        },
      },
      {
        id: 'pinned',
        header: '常驻',
        enableSorting: false,
        cell: ({ row }) => (
          <div onClick={(e) => e.stopPropagation()}>
            <PinSwitch svc={row.original} />
          </div>
        ),
      },
      { id: 'uptime', header: '已运行', enableSorting: false, cell: ({ row }) => <span className="tabular-nums text-muted-foreground">{row.original.run.state === 'running' ? fmtDuration(uptimeSec(row.original.run.startedAt, now)) : '—'}</span> },
      {
        id: 'actions',
        header: '',
        enableSorting: false,
        cell: ({ row: { original: s } }) => (
          <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <PrimaryAction svc={s} size="xs" />
            <ServiceMenu svc={s} size="icon-xs" />
          </div>
        ),
      },
    ],
    [now],
  );
  return (
    <DataTable
      data={rows}
      columns={columns}
      getRowId={(s) => s.name}
      density="compact"
      pageSize={200}
      onRowClick={(s) => navigate(serviceHref(s.name))}
      aria-label="服务列表"
    />
  );
}
