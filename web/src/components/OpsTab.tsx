import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  MotionSelect,
  StatCard,
  StatGrid,
  Switch,
  cn,
  type DataTableColumn,
} from '@hx/ui';
import type {
  OpsEventLevel,
  OpsEventsResponse,
  OpsWatchdogItem,
  OpsWatchdogResponse,
  ServiceView,
} from '../types';

/**
 * 运维页 —— 「出过什么事、会不会有人管、通知发得出去吗」三件事收在一屏。
 *
 * 为什么是独立 Tab 而不是塞进现有三个 Tab 里（用户 2026-09-15 定的"一屏只回答一个问题"）：
 * 前三屏回答的是"现在跑得怎么样"；这一屏回答的是"过去发生了什么、坏了有人管吗"。
 * 时间维度不同 —— 混在一起时，一次崩溃会把"当前状态"那一屏的视觉噪声拉满，
 * 而真正要盯的"它有没有被自动救回来"反而看不出来。
 *
 * 三条刻意的取舍：
 * - **事件与日志分开**：这一页看的是**编排层动作**（谁在什么时候停/崩/重启），
 *   服务自己的 stdout 仍在卡片上的「日志」弹窗里。两个数据源、两个入口，不混。
 * - **看护阈值不在这里改**：窗口 60s / 阈值 3 次 / 冷却 30s 是服务端常量。
 *   做成前端可调会让"同一份判据只有一处"这条规矩失效（见 supervisor.ts）。
 * - **通知失败要说出来**：通道不可用时头部直接挂红条 + 给出原因，
 *   而不是静默降级成"看护照常但没人知道"。
 *
 * 视觉层 2026-10-05 迁到 HX-UI：统计格走 `StatGrid`+`StatCard`，看护明细走 `DataTable`，
 * 级别/服务/日期筛选走 `MotionSelect`，开关走 `Switch`。原来的 `ops-*` 自定义 class 全部删除。
 */
const EVENT_POLL_MS = 5000;

const LEVEL_LABEL: Record<OpsEventLevel, string> = { info: '信息', warn: '警告', error: '错误' };

/** 事件按前缀归类，只用于**展示分组**（判据仍在服务端） */
function categoryOf(type: string): string {
  if (type.startsWith('notify.')) return '通知';
  if (type.startsWith('watchdog.')) return '看护';
  if (type.startsWith('autostart.')) return '自启';
  if (type === 'server.boot') return '服务端';
  return '服务';
}

function fmt(ms: number | null | undefined): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

function fmtClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
}

/** 事件级别 → 文字色（原来靠 class 选色，改成显式映射，判据不变） */
function levelTone(level: OpsEventLevel): string {
  if (level === 'error') return 'font-bold text-destructive';
  if (level === 'warn') return 'text-amber-400';
  return 'text-muted-foreground';
}

export function OpsTab({
  ops,
  services,
  fetchEvents,
  onToggleWatchdog,
  onRunWatchdog,
  onTestNotify,
  onOpenServiceLogs,
}: {
  ops: OpsWatchdogResponse | null;
  services: ServiceView[];
  fetchEvents: (opts?: {
    limit?: number;
    level?: string;
    service?: string;
    day?: string;
  }) => Promise<OpsEventsResponse>;
  onToggleWatchdog: (name: string, enabled: boolean) => Promise<unknown>;
  onRunWatchdog: () => Promise<{ acted: number }>;
  onTestNotify: () => Promise<{ ok: boolean; source?: string }>;
  onOpenServiceLogs: (name: string) => void;
}) {
  const [data, setData] = useState<OpsEventsResponse | null>(null);
  const [level, setLevel] = useState<'' | OpsEventLevel>('');
  const [service, setService] = useState('');
  const [day, setDay] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busyWatch, setBusyWatch] = useState<string | null>(null);
  const [ticking, setTicking] = useState(false);
  const [notifying, setNotifying] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [openDetail, setOpenDetail] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await fetchEvents({ limit: 200, level, service, day }));
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [fetchEvents, level, service, day]);

  useEffect(() => {
    void load();
    timerRef.current = setInterval(() => void load(), EVENT_POLL_MS);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [load]);

  const events = data?.events ?? [];
  const stats = ops?.stats;
  const notify = ops?.notify;

  /** 事件涉及的注册名（筛选下拉用；比从 services 拿更贴近"实际发生过事的服务"） */
  const eventServices = useMemo(
    () => [...new Set(events.map((e) => e.service).filter((s): s is string => Boolean(s)))].sort(),
    [events],
  );

  /** 各服务最近的看护状态（服务卡同源；这里按名字查） */
  const respawnOf = useMemo(() => {
    const m = new Map<string, NonNullable<ServiceView['run']['respawn']>>();
    for (const s of services) if (s.run.respawn) m.set(s.name, s.run.respawn);
    return m;
  }, [services]);

  const doToggle = async (item: OpsWatchdogItem, next: boolean) => {
    setBusyWatch(item.name);
    setFeedback(null);
    try {
      await onToggleWatchdog(item.name, next);
      setFeedback(`${item.name}: 看护已${next ? '开启' : '关闭'}`);
      await load();
    } catch (e) {
      setFeedback(`${item.name}: ${(e as Error).message}`);
    } finally {
      setBusyWatch(null);
    }
  };

  const doTick = async () => {
    setTicking(true);
    setFeedback(null);
    try {
      const r = await onRunWatchdog();
      setFeedback(r.acted > 0 ? `本轮巡检处理了 ${r.acted} 个服务` : '本轮巡检没有需要处理的服务');
      await load();
    } catch (e) {
      setFeedback((e as Error).message);
    } finally {
      setTicking(false);
    }
  };

  const doTestNotify = async () => {
    setNotifying(true);
    setFeedback(null);
    try {
      const r = await onTestNotify();
      setFeedback(`测试通知已发送（通道来源进程 ${r.source ?? '未知'}）`);
    } catch (e) {
      setFeedback(`测试通知失败: ${(e as Error).message}`);
    } finally {
      setNotifying(false);
    }
  };

  /** 看护表格排序：需要人管的排最前（熔断 / 停用），然后是在重启中的，最后是普通的 */
  const items = useMemo(() => {
    const list = [...(ops?.items ?? [])];
    const rank = (i: OpsWatchdogItem) =>
      i.disabledAt ? 0 : i.circuitOpenUntil && i.circuitOpenUntil > Date.now() ? 1 : i.crashCountInWindow > 0 ? 2 : 3;
    return list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [ops]);

  /** 看护明细表：一行一个服务。状态用徽章表达"需要人管"的三档（熔断 / 停用 / 正常）。 */
  const columns = useMemo<DataTableColumn<OpsWatchdogItem>[]>(
    () => [
      {
        key: 'name',
        header: '服务',
        render: (i) => (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="font-semibold text-primary underline decoration-dotted underline-offset-2 transition-colors hover:text-primary/80"
              onClick={() => onOpenServiceLogs(i.name)}
              title="打开该服务的日志"
            >
              {i.name}
            </button>
            {!i.managed && <Badge variant="secondary">未托管</Badge>}
            {i.managed && !i.configurable && <Badge variant="warning">未配启动命令</Badge>}
          </div>
        ),
      },
      {
        key: 'enabled',
        header: '看护',
        render: (i) => (
          <Switch
            size="sm"
            checked={i.enabled}
            disabled={!i.managed || !i.configurable || busyWatch === i.name}
            onCheckedChange={(next) => void doToggle(i, next)}
            title={i.managed ? '开关该服务的崩溃看护' : '未托管，无法看护'}
          />
        ),
      },
      {
        key: 'crashCountInWindow',
        header: '窗口内崩溃',
        numeric: true,
        render: (i) => (
          <span className={i.crashCountInWindow > 0 ? 'font-bold text-amber-400' : undefined}>
            {i.crashCountInWindow}
          </span>
        ),
      },
      {
        key: 'autoRestarts',
        header: '累计重启',
        numeric: true,
        render: (i) => (
          <>
            {i.autoRestarts}
            {i.lastRestartAt && (
              <span className="text-[11px] font-normal text-muted-foreground"> · {fmtClock(i.lastRestartAt)}</span>
            )}
          </>
        ),
      },
      {
        key: 'state',
        header: '状态',
        cellClassName: 'max-w-[320px]',
        render: (i) => {
          const cooling = i.circuitOpenUntil !== null && i.circuitOpenUntil > Date.now();
          const rs = respawnOf.get(i.name);
          if (i.disabledAt) {
            return (
              <Badge variant="destructive" title={i.disabledReason}>
                已停用 · {fmt(i.disabledAt)}
              </Badge>
            );
          }
          if (cooling) {
            return (
              <Badge variant="warning">
                熔断中 · {Math.ceil(((i.circuitOpenUntil ?? 0) - Date.now()) / 1000)}s 后重试
              </Badge>
            );
          }
          if (rs?.note) {
            return (
              <Badge variant="secondary" title={rs.note}>
                {rs.note}
              </Badge>
            );
          }
          return <Badge variant="success">正常</Badge>;
        },
      },
    ],
    [busyWatch, onOpenServiceLogs, respawnOf],
  );

  const levelOptions = [
    { value: '', label: '全部级别' },
    { value: 'error', label: '错误' },
    { value: 'warn', label: '警告' },
    { value: 'info', label: '信息' },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* ---- 概要 + 通知通道 ---- */}
      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>运维总览</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              看护每 {Math.round((ops?.intervalMs ?? 5000) / 1000)}s 巡检一次：服务异常退出会**自动重启**；
              1 分钟内连崩 3 次则**熔断**并暂停重启（冷却后允许一次干净重试），
              短时间内接连熔断则**自动停用看护**并落盘警告。
            </CardDescription>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => void doTestNotify()} disabled={notifying}>
              {notifying ? '发送中…' : '发一条测试通知'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void doTick()} disabled={ticking}>
              {ticking ? '巡检中…' : '立即巡检一轮'}
            </Button>
          </div>
        </CardHeader>

        <CardContent>
          <StatGrid columns={3}>
            <StatCard label="纳入看护" value={stats?.watched ?? 0} />
            <StatCard label="看护已开" value={stats?.armed ?? 0} />
            <StatCard label="窗口内有崩溃" value={stats?.restarting ?? 0} />
            <StatCard label="熔断冷却中" value={stats?.circuitOpen ?? 0} tone="accent" />
            <StatCard label="看护已停用" value={stats?.disabled ?? 0} tone="bad" />
            <StatCard label="累计自动重启" value={stats?.totalAutoRestarts ?? 0} />
          </StatGrid>

          {ops && !ops.enabled && (
            <div className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
              崩溃看护已被环境变量关闭（HX_WEBX_WATCHDOG=false）——此页只读，不会自动重启任何服务。
            </div>
          )}
          {notify && !notify.available && (
            <div className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
              桌面通知不可用：{notify.reason}
              <span className="mt-1 block text-[11.5px] text-muted-foreground">
                看护仍会照常重启服务，但你不会收到提醒；事件流里会如实记下每次通知失败。
              </span>
            </div>
          )}
          {notify?.available && (
            <div className="mt-3 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-[12.5px] text-emerald-200">
              桌面通知通道可用（来源进程 <code className="text-foreground/90">{notify.source}</code>）。崩溃与熔断会直接弹系统通知。
            </div>
          )}
          {feedback && (
            <div className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-[12.5px] text-foreground">
              {feedback}
            </div>
          )}
        </CardContent>
      </Card>

      {/* ---- 看护逐服务明细 ---- */}
      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>崩溃看护</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              只有**面板启动过**的服务会被看护（手起的服务面板不碰）。
              用户手动「停止」的服务永不回拉 —— 停就是停。
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          <DataTable
            bare
            columns={columns}
            rows={items}
            rowKey={(i) => i.name}
            empty={
              // 显式给图标: EmptyState 默认那个收件箱图标没在本项目 index.css 的
              // @source inline 里登记, 直接用会渲染成"空位且不报错"。换一个已登记的同义图标。
              <EmptyState text="还没有注册任何服务。" icon="icon-[solar--server-linear]" />
            }
          />
        </CardContent>
      </Card>

      {/* ---- 事件流 ---- */}
      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>事件流</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              编排层的动作记录（启动 / 停止 / 崩溃 / 重启 / 熔断 / 通知结果），
              每条都带服务端时间戳，写盘 <code className="text-foreground/90">data/ops/events-YYYY-MM-DD.jsonl</code>。
              服务自己的 stdout 在卡片上的「日志」里。
            </CardDescription>
          </div>
          <span className="shrink-0 pt-0.5 text-[11.5px] tabular-nums text-muted-foreground">
            {events.length} 条 · {((data?.bytes ?? 0) / 1024).toFixed(1)} KB
          </span>
        </CardHeader>

        <CardContent>
          <div className="flex flex-wrap items-center gap-2">
            <MotionSelect
              value={level}
              onValueChange={(v) => setLevel(v as '' | OpsEventLevel)}
              options={levelOptions}
              triggerClassName="w-32"
              aria-label="按级别筛选"
            />
            <MotionSelect
              value={service}
              onValueChange={setService}
              options={[{ value: '', label: '全部服务' }, ...eventServices.map((s) => ({ value: s, label: s }))]}
              triggerClassName="w-44"
              aria-label="按服务筛选"
            />
            {/* title 挂在包裹层: MotionSelect 的 trigger 不接 title, 而这条提示要保留 */}
            <span title="按天翻历史（从磁盘读）">
              <MotionSelect
                value={day}
                onValueChange={setDay}
                options={[
                  { value: '', label: '内存缓冲（本次运行）' },
                  ...(data?.days ?? []).map((d) => ({ value: d, label: d })),
                ]}
                triggerClassName="w-52"
                aria-label="按天筛选"
              />
            </span>
            <Button size="xs" variant="outline" onClick={() => void load()}>
              刷新
            </Button>
          </div>

          {err && (
            <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
              {err}
            </div>
          )}

          {events.length === 0 ? (
            <EmptyState
              text="没有匹配的事件。服务运行平稳时这里就只有启动记录。"
              icon="icon-[solar--document-text-linear]"
            />
          ) : (
            <ul className="mt-3 max-h-[460px] list-none overflow-y-auto rounded-lg border border-border bg-muted/20 p-0">
              {[...events].reverse().map((e) => (
                <li
                  key={`${e.at}-${e.id}`}
                  className={cn(
                    'grid cursor-pointer grid-cols-[72px_44px_52px_1fr] items-baseline gap-2 border-b border-border/60 px-2.5 py-1.5 text-[12.5px] transition-colors last:border-b-0 hover:bg-accent/40',
                    e.level === 'error' && 'border-l-2 border-l-destructive bg-destructive/[0.045]',
                    e.level === 'warn' && 'border-l-2 border-l-amber-500/70',
                  )}
                  onClick={() => setOpenDetail(openDetail === e.id ? null : e.id)}
                >
                  <span className="font-mono text-[11.5px] tabular-nums text-muted-foreground">
                    {fmtClock(e.at)}
                  </span>
                  <span className={cn('text-[11px]', levelTone(e.level))}>{LEVEL_LABEL[e.level]}</span>
                  <Badge variant="outline">{categoryOf(e.type)}</Badge>
                  <span className="break-words text-foreground">{e.message}</span>
                  {e.detail && openDetail === e.id && (
                    <pre className="col-span-full mt-1 mb-0.5 overflow-x-auto rounded-md border border-border bg-muted/40 px-2.5 py-2 font-mono text-[11.5px] text-muted-foreground">
                      {JSON.stringify(e.detail, null, 2)}
                    </pre>
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
