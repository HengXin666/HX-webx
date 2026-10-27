import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  EmptyState,
  HxAreaChart,
  HxLineChart,
  MotionSelect,
  ProgressMeter,
  StatCard,
  StatGrid,
  cn,
  type DataTableColumn,
} from '@hx/ui';
import type { ResourceRow, ResourceServiceHistory, ResourcesResponse } from '../types';

/**
 * 资源监控页 —— 定时采样的内存与 CPU.
 *
 * 三屏六件: 当前值 (统计格) / 系统曲线 / 逐服务当前值 (表) / 选中服务曲线 / 告警流水.
 *
 * 为什么独立一页而不是塞进运维页:
 * 运维页回答的是 "过去出过什么事, 坏了有人管吗", 那是**离散动作**;
 * 这一页回答的是 "现在谁在吃资源, 什么时候开始的", 那是**连续数值**.
 * 时间序列塞进事件列表里, 一次采样就把事件流刷屏, 而事件是审计记录, 不该被传感器占用.
 *
 * 三条取舍:
 *  - **不画固定窗口**: 服务端只保留最近一小时, 面板按返回的点数画全量, 不自己截断.
 *    截断会让 "曲线突然从中间开始" 变成无法解释的视觉现象.
 *  - **阈值只显示不可改**: 阈值是服务端常量 (见 server/src/resources.ts),
 *    前端给个输入框会让 "同一份判据" 变成两份.
 *  - **第一个样本没有 CPU**: 服务端 CPU 靠相邻样本差分, 面板必须显示为 "等一个样本"
 *    而不是 0 —— 0 会被读成 "它很闲".
 */
function fmtClock(at: number): string {
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
}

/**
 * 速率格式化: 字节/秒 -> 人话. 流量与内存的量级差两个数量级, 不能共用一个函数
 * (内存永远在 MB 以上, 而一个空闲服务的流量是个位数的 KB).
 */
function fmtRate(bytesPerSec: number | null): string {
  if (bytesPerSec === null) return '—';
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`;
  if (bytesPerSec < 1024 ** 2) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSec / 1024 ** 2).toFixed(2)} MB/s`;
}

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** 曲线点的横轴标签: 时分秒, 一小时内足够区分 */
interface ChartPoint extends Record<string, unknown> {
  label: string;
  cpu: number | null;
  mem: number | null;
  rx: number | null;
  tx: number | null;
}

export function ResourcesTab({
  data,
  loading,
  error,
  onRefresh,
  onRetry,
  onSample,
  onReset,
  onSelectService,
  history,
  onOpenServiceLogs,
}: {
  data: ResourcesResponse | null;
  loading: boolean;
  error: string | null;
  /** 轮询用: 只取数, 不动 loading (每轮 setLoading 会成为渲染循环的燃料) */
  onRefresh: () => Promise<void>;
  /** 手动触发用: 会置 loading, 供"重试"这类显式动作 */
  onRetry: () => Promise<void>;
  onSample: () => Promise<void>;
  onReset: () => Promise<void>;
  onSelectService: (name: string) => Promise<ResourceServiceHistory>;
  history: ResourceServiceHistory | null;
  onOpenServiceLogs: (name: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>('');
  const [sortBy, setSortBy] = useState<'mem' | 'cpu' | 'name'>('mem');

  const intervalMs = data?.intervalMs ?? 3000;

  /**
   * 轮询. 三个约束缺一不可 (2026-10-28 实测: 少了任一条都会把主线程打到 99%):
   *
   *  1. `onRefresh` 必须是稳定引用 (由 ResourcesPage 用 useCallback 保证).
   *     内联箭头函数会让本 effect 每次都重新订阅.
   *  2. `onRefresh` 只取数, **不碰 loading**. 早先它在 effect 里同步 setLoading(true),
   *     而 setLoading 触发渲染 -> 渲染产生新的 onRefresh -> effect 重跑 -> 无限自激.
   *  3. 只在**页面可见**时轮询. 切走之后继续每 3s 拉一次几百点的曲线是纯浪费,
   *     而用户看不到的那些请求在 DevTools 里还会把 Network 面板刷满.
   */
  useEffect(() => {
    let alive = true;
    const pull = () => {
      if (!alive || document.visibilityState !== 'visible') return;
      void onRefresh();
    };
    pull();
    const t = setInterval(pull, Math.max(intervalMs, 1000));
    document.addEventListener('visibilitychange', pull);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', pull);
    };
  }, [onRefresh, intervalMs]);

  const doAction = async (key: string, fn: () => Promise<void>, ok: string) => {
    setBusy(key);
    setFeedback(null);
    try {
      await fn();
      setFeedback(ok);
    } catch (e) {
      setFeedback((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const pickService = useCallback(
    async (name: string) => {
      setSelected(name);
      setFeedback(null);
      try {
        await onSelectService(name);
      } catch (e) {
        setFeedback((e as Error).message);
      }
    },
    [onSelectService],
  );

  const systemPoints = useMemo<ChartPoint[]>(
    () =>
      (data?.systemHistory ?? []).map((p) => ({
        label: fmtClock(p.at),
        cpu: p.cpuPercent,
        mem: p.memPercent,
        rx: p.rxKBs,
        tx: p.txKBs,
      })),
    [data],
  );

  const servicePoints = useMemo<ChartPoint[]>(
    () =>
      (history?.points ?? []).map((p) => ({
        label: fmtClock(p.at),
        cpu: p.cpuPercent,
        mem: p.memMB,
        rx: p.rxKBs,
        tx: p.txKBs,
      })),
    [history],
  );

  /** 系统级流量曲线只在流量可用且有值时才画 (否则是一排 null 的空图) */
  const hasTraffic = data?.trafficAvailable !== false;

  const rows = useMemo(() => {
    const list = [...(data?.services ?? [])];
    if (sortBy === 'name') return list.sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === 'cpu') return list.sort((a, b) => (b.cpuPercent ?? -1) - (a.cpuPercent ?? -1));
    return list.sort((a, b) => (b.memMB ?? -1) - (a.memMB ?? -1));
  }, [data, sortBy]);

  const sys = data?.system ?? null;
  const sysMemPercent = sys && sys.sysMemTotal > 0 ? Math.round((sys.sysMemUsed / sys.sysMemTotal) * 1000) / 10 : 0;

  const columns = useMemo<DataTableColumn<ResourceRow>[]>(
    () => [
      {
        key: 'name',
        header: '服务',
        render: (r) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="font-semibold text-primary underline decoration-dotted underline-offset-2 transition-colors hover:text-primary/80"
              onClick={() => void pickService(r.name)}
              title="查看该服务的资源曲线"
            >
              {r.name}
            </button>
            {!r.monitored && <Badge variant="secondary">未托管</Badge>}
            {selected === r.name && <Badge variant="outline">已选中</Badge>}
          </div>
        ),
      },
      {
        key: 'pid',
        header: '进程',
        numeric: true,
        render: (r) => (
          <span
            className="text-muted-foreground"
            title={
              r.pid === null
                ? '没有托管 PID'
                : `根 PID ${r.pid} (面板拉起的 nsenter 包装进程), 连同其全部后代共 ${r.processes ?? '?'} 个`
            }
          >
            {r.pid ?? '—'}
            {r.processes !== null && r.processes > 1 && (
              <span className="ml-1 text-[11px] text-muted-foreground/70">×{r.processes}</span>
            )}
          </span>
        ),
      },
      {
        key: 'memMB',
        header: '内存',
        numeric: true,
        render: (r) =>
          r.memMB === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className={cn(r.memRatio !== null && r.memRatio >= 1 && 'font-bold text-destructive')}>
              {r.memMB} MB
            </span>
          ),
      },
      {
        key: 'cpuPercent',
        header: 'CPU',
        numeric: true,
        render: (r) =>
          r.cpuPercent === null ? (
            <span className="text-muted-foreground" title="首个样本需要一次差分, 下一个采样点才有值">
              等一个样本
            </span>
          ) : (
            <span
              className={cn(
                r.cpuPercent >= (data?.thresholds.cpuPercent ?? 90) && 'font-bold text-destructive',
              )}
            >
              {r.cpuPercent}%
            </span>
          ),
      },
      {
        key: 'rxBps',
        header: '下行',
        numeric: true,
        render: (r) =>
          r.rxBps === null ? (
            <span className="text-muted-foreground" title="首个样本需要一次差分, 下一个采样点才有值">
              —
            </span>
          ) : (
            <span className={cn(r.rxBps > 1024 * 1024 && 'font-semibold text-link')}>{fmtRate(r.rxBps)}</span>
          ),
      },
      {
        key: 'txBps',
        header: '上行',
        numeric: true,
        render: (r) =>
          r.txBps === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <span className={cn(r.txBps > 1024 * 1024 && 'font-semibold text-link')}>{fmtRate(r.txBps)}</span>
          ),
      },
      {
        key: 'memRatio',
        header: '内存水位',
        width: '160px',
        render: (r) =>
          r.memRatio === null ? (
            <span className="text-muted-foreground">—</span>
          ) : (
            <ProgressMeter
              label=""
              value={Math.min(100, Math.round(r.memRatio * 100))}
              max={100}
              showValue={false}
              tone={r.memRatio >= 1 ? 'destructive' : r.memRatio >= 0.75 ? 'warning' : 'primary'}
            />
          ),
      },
      {
        key: 'sockets',
        header: '连接',
        numeric: true,
        render: (r) => (
          <span className="text-muted-foreground" title="参与流量统计的 TCP 连接数">
            {r.sockets ?? '—'}
          </span>
        ),
      },
      {
        key: 'logs',
        header: '',
        render: (r) => (
          <Button size="xs" variant="outline" onClick={() => onOpenServiceLogs(r.name)}>
            日志
          </Button>
        ),
      },
    ],
    [data?.thresholds.cpuPercent, onOpenServiceLogs, pickService, selected],
  );

  if (error) {
    return (
      <div className="p-4">
        <EmptyState
          kind="error"
          text="读不到资源数据"
          hint={error}
          action={
            <Button size="sm" variant="outline" onClick={() => void onRetry()}>
              重试
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-4">
      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>资源总览</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              每 {Math.round(intervalMs / 1000)}s 采一次宿主的内存与 CPU, 只采面板托管且正在跑的服务。
              最近一小时常驻内存 {fmtBytes(data?.thresholds.memBytes ?? 0)} 或 CPU {data?.thresholds.cpuPercent ?? 90}%
              会往事件流写一条告警, 同类告警 10 分钟内只写一次。
            </CardDescription>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void doAction('sample', onSample, '已采集一轮')} disabled={busy !== null}>
              {busy === 'sample' ? '采集中…' : '立即采样'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void doAction('reset', onReset, '历史已清空')} disabled={busy !== null}>
              清空历史
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <StatGrid columns={4}>
            <StatCard
              label="系统 CPU"
              value={sys?.sysCpuPercent === null || sys?.sysCpuPercent === undefined ? '等样本' : `${sys.sysCpuPercent}%`}
              tone={
                sys?.sysCpuPercent !== null && sys?.sysCpuPercent !== undefined && sys.sysCpuPercent >= 85
                  ? 'bad'
                  : 'default'
              }
              icon="icon-[solar--cpu-bolt-linear]"
            />
            <StatCard
              label="系统内存"
              value={`${sysMemPercent}%`}
              hint={sys ? `${fmtBytes(sys.sysMemUsed)} / ${fmtBytes(sys.sysMemTotal)}` : undefined}
              tone={sysMemPercent >= 90 ? 'bad' : sysMemPercent >= 75 ? 'accent' : 'default'}
              icon="icon-[solar--database-linear]"
            />
            <StatCard
              label="被监控服务"
              value={sys?.monitored ?? 0}
              hint="面板托管且在运行"
              icon="icon-[solar--widget-2-linear]"
            />
            <StatCard
              label="已积累样本"
              value={data?.samples ?? 0}
              hint={data?.latestAt ? `最近一次 ${fmtClock(data.latestAt)}` : '还没有样本'}
              icon="icon-[solar--graph-up-linear]"
            />
          </StatGrid>

          {data && !data.enabled && (
            <div className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px] text-warning-fg">
              资源监控已被环境变量关闭 (HX_WEBX_RESOURCES=false), 此页只显示已落盘的历史样本。
            </div>
          )}
          {data && !data.trafficAvailable && (
            <div className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-[12.5px] text-warning-fg">
              流量统计不可用: {data.trafficReason ?? '未知原因'}。内存与 CPU 不受影响;
              容器缺 iproute2 时补上 `ss` 即可 (见 Dockerfile)。
            </div>
          )}
          {feedback && (
            <div className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12.5px] text-foreground">
              {feedback}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>系统曲线</CardTitle>
          <CardDescription className="mt-1 leading-relaxed">
            内存按 "总量减可用" 算, 不把页缓存当成已用; CPU 是全部核心的平均值。
            曲线按 CPU 与内存 (% 轴) 和流量 (KB/s 轴) 分开画 —— 量纲不同的两条线
            挤在一根轴上, 其中一条必然被压成贴底的直线, 那不是 "它很稳", 只是 "它数量级小"。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {systemPoints.length < 2 ? (
            <EmptyState
              compact
              kind="loading"
              text="还在攒样本"
              hint={`曲线需要至少两个采样点, 每 ${Math.round(intervalMs / 1000)}s 一个。`}
            />
          ) : (
            <div className="flex flex-col gap-4">
              <HxAreaChart
                data={systemPoints}
                xKey="label"
                height={200}
                animation={{ disabled: true }}
                series={[
                  { dataKey: 'cpu', name: 'CPU %' },
                  { dataKey: 'mem', name: '内存 %' },
                ]}
              />
              {hasTraffic && (
                <div>
                  <div className="mb-1 text-[11.5px] text-muted-foreground">
                    流量 (KB/s, 所有被监控服务之和; 仅 TCP)
                  </div>
                  <HxAreaChart
                    data={systemPoints}
                    xKey="label"
                    height={160}
                    animation={{ disabled: true }}
                    series={[
                      { dataKey: 'rx', name: '下行 KB/s' },
                      { dataKey: 'tx', name: '上行 KB/s' },
                    ]}
                  />
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>逐服务当前值</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              采的是整棵进程树 (面板拉起的根是 nsenter 包装进程, 真正的服务在它的子孙里),
              所以「进程」列显示 根 PID x 总进程数。「未托管」是没有面板托管记录的服务,
              拿不到可信 PID, 所以不采。
            </CardDescription>
          </div>
          <MotionSelect
            value={sortBy}
            onValueChange={(v) => setSortBy(v as 'mem' | 'cpu' | 'name')}
            options={[
              { value: 'mem', label: '按内存排序' },
              { value: 'cpu', label: '按 CPU 排序' },
              { value: 'name', label: '按名字排序' },
            ]}
            triggerClassName="w-40"
            aria-label="排序方式"
          />
        </CardHeader>
        <CardContent className="px-0 pb-0">
          <DataTable
            bare
            columns={columns}
            rows={rows}
            rowKey={(r) => r.name}
            loading={loading && rows.length === 0}
            empty={<EmptyState compact text="还没有被监控的服务。" icon="icon-[solar--cpu-linear]" />}
          />
        </CardContent>
      </Card>

      {selected && (
        <Card>
          <CardHeader className="flex flex-row items-start gap-3">
            <div className="min-w-0 flex-1">
              <CardTitle>{selected} 的曲线</CardTitle>
              <CardDescription className="mt-1 leading-relaxed">
                峰值内存 {history?.peakMemMB ?? '—'} MB, 峰值 CPU {history?.peakCpuPercent ?? '—'}%,
                峰值下行 {fmtRate(history?.peakRxKBs == null ? null : history.peakRxKBs * 1024)},
                峰值上行 {fmtRate(history?.peakTxKBs == null ? null : history.peakTxKBs * 1024)}。
              </CardDescription>
            </div>
            <Button size="xs" variant="outline" onClick={() => setSelected('')}>
              收起
            </Button>
          </CardHeader>
          <CardContent>
            {servicePoints.length < 2 ? (
              <EmptyState compact kind="loading" text="这个服务还没有足够的样本。" />
            ) : (
              // 内存与 CPU 的量纲不同 (MB 与 %), 画在同一根 Y 轴上会让其中一个
              // 被压成贴着底边的直线 —— 那不是"它很稳", 只是"它的数量级小".
              // 所以拆成两张图, 各自有独立的 Y 轴.
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                <div>
                  <div className="mb-1 text-[11.5px] text-muted-foreground">常驻内存 (MB)</div>
                  <HxLineChart
                    data={servicePoints}
                    xKey="label"
                    height={180}
                    animation={{ disabled: true }}
                    series={[{ dataKey: 'mem', name: '内存 MB' }]}
                  />
                </div>
                <div>
                  <div className="mb-1 text-[11.5px] text-muted-foreground">CPU (%)</div>
                  <HxLineChart
                    data={servicePoints}
                    xKey="label"
                    height={180}
                    animation={{ disabled: true }}
                    series={[{ dataKey: 'cpu', name: 'CPU %' }]}
                  />
                </div>
                {hasTraffic && (
                  <div className="xl:col-span-2">
                    <div className="mb-1 text-[11.5px] text-muted-foreground">
                      流量 (KB/s, 仅 TCP; 该服务整棵进程树的连接之和)
                    </div>
                    <HxLineChart
                      data={servicePoints}
                      xKey="label"
                      height={180}
                      animation={{ disabled: true }}
                      series={[
                        { dataKey: 'rx', name: '下行 KB/s' },
                        { dataKey: 'tx', name: '上行 KB/s' },
                      ]}
                    />
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>告警流水</CardTitle>
          <CardDescription className="mt-1 leading-relaxed">
            超阈值会在这里留一条, 同时写进运维页的事件流 (resource.mem_high / resource.cpu_high)。
          </CardDescription>
        </CardHeader>
        <CardContent>
          {(data?.alerts ?? []).length === 0 ? (
            <EmptyState compact text="还没有触发过资源告警。" icon="icon-[solar--target-linear]" />
          ) : (
            <ul className="list-none divide-y divide-border/60 rounded-lg border border-border bg-muted/20 p-0">
              {[...(data?.alerts ?? [])].reverse().map((a) => (
                <li
                  key={`${a.at}-${a.name}-${a.kind}`}
                  className="flex flex-wrap items-baseline gap-2 px-3 py-2 text-[12.5px]"
                >
                  <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">{fmtClock(a.at)}</span>
                  <Badge variant={a.kind === 'mem' ? 'warning' : 'destructive'}>
                    {a.kind === 'mem' ? '内存' : 'CPU'}
                  </Badge>
                  <button
                    type="button"
                    className="font-semibold text-primary underline decoration-dotted underline-offset-2"
                    onClick={() => void pickService(a.name)}
                  >
                    {a.name}
                  </button>
                  <span className="text-foreground">
                    {a.kind === 'mem'
                      ? `${Math.round(a.value / 1024 / 1024)} MB (阈值 ${Math.round(a.threshold / 1024 / 1024)} MB)`
                      : `${a.value}% (阈值 ${a.threshold}%)`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
