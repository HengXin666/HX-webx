// Per-service curves and peaks; loaded lazily with the chart code
import { useMemo } from 'react';
import { AreaTrend } from '@hx/ui/data';
import { Stat } from '../../ui/Stat';
import { useResource } from '../../data/store';
import { fmtClock, fmtRate } from '../../domain/format';
import type { ResourceServiceHistory } from '../../types';
import { EmptyState, Loading, Section } from '../../ui/kit';

const CHART = { disabled: true } as const;
const rate = (kbs: number | null | undefined) => fmtRate(kbs == null ? null : kbs * 1024);

export default function ServiceResourcesTab({ name }: { name: string }) {
  const h = useResource<ResourceServiceHistory>(`resources/${name}`, 3000);
  const points = useMemo(() => (h.data?.points ?? []).map((p) => ({ t: fmtClock(p.at), mem: p.memMB, cpu: p.cpuPercent, rx: p.rxKBs, tx: p.txKBs })), [h.data]);
  if (h.loading) return <Loading rows={2} />;
  if (!h.data) return <EmptyState compact tone="destructive" title="读不到资源数据" description={h.error} />;
  const d = h.data;
  if (points.length < 2) return <EmptyState compact title="这个服务还没有足够的样本" description="只采面板托管且正在运行的服务; 每个采样周期一个点" />;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="当前内存" value={d.latest?.memMB == null ? '—' : `${d.latest.memMB} MB`} extra={`峰值 ${d.peakMemMB ?? '—'} MB`} />
        <Stat label="当前 CPU" value={d.latest?.cpuPercent == null ? '—' : `${d.latest.cpuPercent}%`} extra={`峰值 ${d.peakCpuPercent ?? '—'}%`} color="var(--chart-2)" />
        <Stat label="下行" value={rate(d.latest?.rxKBs)} extra={`峰值 ${rate(d.peakRxKBs)}`} color="var(--chart-3)" />
        <Stat label="上行" value={rate(d.latest?.txKBs)} extra={`峰值 ${rate(d.peakTxKBs)}`} color="var(--chart-4)" />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Section title="常驻内存 (MB)">
          <AreaTrend data={points} x="t" height={200} animation={CHART} series={[{ key: 'mem', label: '内存 MB' }]} />
        </Section>
        <Section title="CPU (%)">
          <AreaTrend data={points} x="t" height={200} animation={CHART} series={[{ key: 'cpu', label: 'CPU %', color: 'var(--chart-2)' }]} />
        </Section>
      </div>
      <Section title="流量 (KB/s, 仅 TCP)">
        <AreaTrend data={points} x="t" height={180} animation={CHART} series={[{ key: 'rx', label: '下行' }, { key: 'tx', label: '上行' }]} />
      </Section>
    </div>
  );
}
