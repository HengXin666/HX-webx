// One service's unit accounting from its run view: memory, CPU share and time, tasks. No history is kept
import { Stat } from '../../ui/Stat';
import { useService } from '../../data/hooks';
import { fmtCpu } from '../../domain/appState';
import { fmtBytes, fmtDuration } from '../../domain/format';
import { EmptyState, MetaList, Section } from '../../ui/kit';

export default function ServiceResourcesTab({ name }: { name: string }) {
  const { svc } = useService(name);
  const run = svc?.run;
  if (!run?.unit) return <EmptyState compact title="守护进程还没有运行过这个服务" description="从面板启动一次, 这里就有它的 unit 记账" />;
  const live = run.pid !== null;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="内存" value={live && run.memoryBytes !== undefined ? fmtBytes(run.memoryBytes) : '—'} extra="整个 cgroup" />
        <Stat label="CPU" value={(live && fmtCpu(run.cpuPercent ?? null)) || '—'} extra="两次读数之差" color="var(--chart-2)" />
        <Stat label="CPU 时间" value={run.cpuNanos !== undefined ? fmtDuration(run.cpuNanos / 1e9) : '—'} extra="本次运行累计" color="var(--chart-3)" />
        <Stat label="任务数" value={run.tasks ?? '—'} color="var(--chart-4)" />
      </div>
      <Section title="unit">
        <MetaList
          rows={[
            ['名字', <span className="font-mono">{run.unit}</span>],
            ['主进程', run.pid ?? '未运行'],
            run.stale ? ['配置', '声明改过, 下次重启按新配置运行'] : null,
          ]}
        />
      </Section>
    </div>
  );
}
