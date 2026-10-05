import { useMemo } from 'react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  StatCard,
  StatGrid,
  cn,
} from '@hx/ui';
import type { ServiceView, OpsWatchdogResponse, ServerInfo, ServiceGroupView, AutostartStatus } from '../types';
import {
  adoptable,
  breakdown,
  computeAttention,
  countByLevel,
  type AttentionItem,
  type AttentionTarget,
} from '../attention';

/**
 * 总览页 —— 面板打开时的第一屏，回答一个问题：**现在整体怎么样、我该动什么**。
 *
 * ## 为什么需要它（用户的指正：2026-10-04「你没有总览仕图吗」）
 *
 * 之前四个 Tab（分组 / 全部服务 / 自启动 / 运维）都是**分项视图**：分组视图按项目看、
 * 全部服务按单个进程看、运维页按事件与看护看。每一个都要"先知道去哪看"才有用，
 * 而打开面板时最需要的信息 —— 整体健不健康、有没有事情等着我 —— 反而没有任何一屏回答。
 * 实测本机 16 个服务里 10 个不在线，用户在分组视图里要逐个组去数才知道全貌。
 *
 * ## 这一屏的三条取舍
 *
 * 1. **待办只列"看护救不了"的事**（见 attention.ts 的核心说明）。
 *    把"离线"一股脑列出来会让清单永远有十条 —— 本机常年只有 5~6 个在线，
 *    而剩下的是用户有意停的。清单一旦可被无视，就等于不存在。
 * 2. **健康分层必须互斥且穷尽**（`breakdown()`），五个数字加起来等于注册总数。
 *    对不上号的数字带会让用户怀疑整页数据。
 * 3. **每行都能点进去处理**。待办不给"点了没反应"的行 —— 一个不能行动的问题列表
 *    只是焦虑制造机。
 *
 * 视觉层 2026-10-05 迁到 HX-UI：健康分层走 `StatGrid`+`StatCard` 的 tone，
 * 计数走 `Badge` 的三条语义色。原 `ov-*` 自定义 class 全部删除。
 */
export function OverviewTab({
  services,
  groups,
  info,
  autostart,
  ops,
  onNavigate,
  onOpenLogs,
  onRetry,
}: {
  services: ServiceView[];
  groups: ServiceGroupView[];
  info: ServerInfo | null;
  autostart: AutostartStatus | null;
  ops: OpsWatchdogResponse | null;
  /** 点待办跳转（切 Tab + 定位） */
  onNavigate: (t: AttentionTarget) => void;
  onOpenLogs: (name: string) => void;
  onRetry: () => void;
}) {
  const attention = useMemo(
    () => computeAttention({ services, groups, info, autostart, ops }),
    [services, groups, info, autostart, ops],
  );
  const counts = useMemo(() => countByLevel(attention), [attention]);
  const health = useMemo(() => breakdown(services), [services]);
  const canAdopt = useMemo(() => adoptable(services), [services]);

  const errors = attention.filter((i) => i.level === 'error');
  const warns = attention.filter((i) => i.level === 'warn');
  // info 级（如"有组没开自启"）不参与 headline 的分级判定 —— 它是建议不是问题，
  // 混进去会让"一切正常"这个结论永远不会出现，headline 就失去意义了。
  const infoCount = attention.filter((i) => i.level === 'info').length;

  /** 一句话总结（页面最顶上的那行，扫一眼就知道要不要细看）。
   *
   * 数字用**受影响的服务数**而不是条目数：条目已经按原因合并过了
   * （实测：8 个服务同一原因 → 1 条），若这里说"2 件事"而下面列着 3 行、涉及 14 个服务，
   * 用户第一反应是"这数字不对"。所以这里与 `health.dead` 对齐：都回答"有多少个服务需要人管"。
   */
  const affected = new Set(attention.filter((i) => i.level !== 'info').flatMap((i) => i.services ?? []));
  const headline =
    errors.length > 0
      ? `${health.dead} 个服务需要处理`
      : warns.length > 0
        ? `没有故障，${warns.length} 项值得看一眼`
        : `${health.online} 个服务在运行，一切正常`;
  const headlineTone: 'error' | 'warn' | 'ok' = errors.length > 0 ? 'error' : warns.length > 0 ? 'warn' : 'ok';
  const headlineColor: Record<'error' | 'warn' | 'ok', string> = {
    error: 'text-destructive',
    warn: 'text-amber-400',
    ok: 'text-emerald-400',
  };

  return (
    <div className="flex flex-col gap-4">
      {/* ---- 一句话总结 ---- */}
      <section
        className={cn(
          'flex items-baseline gap-3.5 rounded-xl border px-4 py-3.5',
          headlineTone === 'error' && 'border-destructive/45 bg-gradient-to-b from-destructive/10 to-card/40',
          headlineTone === 'warn' && 'border-amber-500/40 bg-gradient-to-b from-amber-500/10 to-card/40',
          headlineTone === 'ok' && 'border-emerald-500/35 bg-gradient-to-b from-emerald-500/10 to-card/40',
        )}
      >
        <div className={cn('text-xl font-bold tracking-wide', headlineColor[headlineTone])}>{headline}</div>
        <div className="flex-1 text-[12.5px] leading-relaxed text-muted-foreground">
          {health.total} 个注册服务 · 看护纳管 {ops?.stats.watched ?? 0} 个
          {attention.length > 0 ? ` · ${attention.length} 条待办` : ''}
          {infoCount > 0 ? ` · ${infoCount} 条建议` : ''}
          {affected.size > 0 && affected.size !== health.dead ? ` · 涉及 ${affected.size} 个服务` : ''}
          {ops ? ` · 已自动重启 ${ops.stats.totalAutoRestarts} 次` : ''}
          {autostart ? ` · ${groups.filter((g) => g.autostart).length} 组开机自启` : ''}
        </div>
        {errors.length === 0 && warns.length === 0 && (
          <Button size="sm" variant="outline" className="ml-auto" onClick={onRetry}>
            刷新
          </Button>
        )}
      </section>

      {/* ---- 健康分层 ---- */}
      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>服务总况</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              互斥分层（五个数相加 = 注册总数）。「正在自愈」= 崩了但看护马上会拉起，**不需要你动手**；
              「已退出」= 没有任何机制会救它。
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <StatGrid columns={5}>
            <StatCard label="运行中" value={health.online} tone="good" hint="在线且由面板托管（或未托管但在监听）" />
            <StatCard label="正在自愈" value={health.healing} tone="accent" hint="已退出，看护会在数秒内自动拉起" />
            <StatCard label="已退出" value={health.dead} tone="bad" hint="已退出且没有任何机制会恢复它 —— 需要处理" />
            <StatCard label="已停止" value={health.idle} tone="muted" hint="面板托管、当前处于停止状态" />
            <StatCard label="未托管" value={health.unmanaged} tone="muted" hint="注册了但面板从没启动过（手起或已挂）" />
          </StatGrid>
          <div
            className="mt-3 flex h-2 gap-px overflow-hidden rounded-full bg-accent/60"
            role="img"
            aria-label="服务健康分布"
          >
            <span className="block bg-emerald-500" style={{ flexGrow: health.online || 0.001 }} title={`运行中 ${health.online}`} />
            <span className="block bg-primary" style={{ flexGrow: health.healing || 0.001 }} title={`正在自愈 ${health.healing}`} />
            <span className="block bg-destructive" style={{ flexGrow: health.dead || 0.001 }} title={`已退出 ${health.dead}`} />
            <span className="block bg-muted-foreground/35" style={{ flexGrow: health.idle || 0.001 }} title={`已停止 ${health.idle}`} />
            <span className="block bg-muted-foreground/20" style={{ flexGrow: health.unmanaged || 0.001 }} title={`未托管 ${health.unmanaged}`} />
          </div>
        </CardContent>
      </Card>

      {/* ---- 待办清单（这一屏的核心） ---- */}
      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>需要处理</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              只列**看护救不了**的事。用户主动停掉的服务、以及看护正在自愈的服务都不在这里 ——
              否则这份清单会永远有十条，然后被无视。
            </CardDescription>
          </div>
          <div className="flex shrink-0 gap-2 pt-0.5">
            {counts.error > 0 && <Badge variant="destructive">{counts.error} 错误</Badge>}
            {counts.warn > 0 && <Badge variant="warning">{counts.warn} 警告</Badge>}
            {counts.info > 0 && <Badge variant="secondary">{counts.info} 提示</Badge>}
          </div>
        </CardHeader>
        <CardContent>
          {attention.length === 0 ? (
            <div className="py-5 text-center">
              <div className="text-[15px] font-semibold text-emerald-400">没有需要你处理的事</div>
              <div className="mt-1.5 text-[12.5px] text-muted-foreground">
                看护纳管 {ops?.stats.watched ?? 0} 个服务，异常退出会自动重启；
                详细历史见「运维」页的事件流。
              </div>
            </div>
          ) : (
            <ul className="flex list-none flex-col gap-2 p-0">
              {attention.map((item) => (
                <li
                  key={item.id}
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2.5',
                    item.level === 'error' && 'border-destructive/40 bg-destructive/[0.06]',
                    item.level === 'warn' && 'border-amber-500/35 bg-amber-500/[0.05]',
                  )}
                >
                  <span
                    className={cn(
                      'mt-1.5 size-2 shrink-0 rounded-full',
                      item.level === 'error' && 'bg-destructive',
                      item.level === 'warn' && 'bg-amber-500',
                      item.level === 'info' && 'bg-muted-foreground',
                    )}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] font-semibold text-foreground">{item.title}</div>
                    <div className="mt-1 text-[12px] leading-relaxed text-muted-foreground">{item.detail}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {/* 只涉及一个服务时给「日志」入口；合并了多个时不逐个开日志
                        （那会变成一排按钮），改为跳过去逐个看 */}
                    {item.services?.length === 1 && (
                      <Button
                        size="xs"
                        variant="ghost"
                        title="打开该服务的日志"
                        onClick={() => onOpenLogs((item.services as string[])[0] as string)}
                      >
                        日志
                      </Button>
                    )}
                    <Button size="xs" variant="outline" onClick={() => onNavigate(item.target)}>
                      去处理
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {/* 可纳管是"机会"不是"问题"，所以放在清单**外面**：列进去只是提示，不是待办 */}
          {canAdopt.length > 0 && (
            <div className="mt-3.5 flex items-center gap-2.5 rounded-lg border border-dashed border-primary/40 bg-primary/[0.04] px-3 py-2.5 text-[12.5px] text-foreground/90">
              <span className="text-base font-bold text-primary" aria-hidden="true">＋</span>
              <span className="min-w-0 flex-1">
                还有 <strong>{canAdopt.length}</strong> 个服务配了启动命令但从未被面板启动过
                （{canAdopt.slice(0, 4).map((s) => s.name).join(' / ')}
                {canAdopt.length > 4 ? ` 等 ${canAdopt.length} 个` : ''}）。
                用面板「启动」纳管后，它们崩溃才会被自动恢复。
              </span>
              <Button size="xs" variant="outline" className="shrink-0" onClick={() => onNavigate({ tab: 'services' })}>
                去看看
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* ---- 服务组一览（项目视角） ---- */}
      {groups.length > 0 && (
        <Card>
          <CardHeader className="flex flex-row items-start gap-3">
            <div className="min-w-0 flex-1">
              <CardTitle>服务组</CardTitle>
              <CardDescription className="mt-1">按项目看整体：一个组里前端后端的在线状态一起呈现。</CardDescription>
            </div>
            <Button size="sm" variant="outline" className="shrink-0" onClick={() => onNavigate({ tab: 'groups' })}>
              分组视图
            </Button>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
              {groups.map((g) => {
                const failed = g.membersView.filter((m) => m.runState === 'failed').length;
                const tone = g.empty ? 'idle' : failed > 0 ? 'dead' : g.healthy ? 'ok' : g.runningCount > 0 ? 'heal' : 'idle';
                return (
                  <button
                    key={g.name}
                    type="button"
                    className={cn(
                      'flex items-center gap-1.5 rounded-lg border border-border bg-muted/30 px-3 py-2 text-left text-[12.5px] transition-colors hover:border-border/80 hover:bg-accent/40',
                      tone === 'ok' && 'border-l-[3px] border-l-emerald-500',
                      tone === 'heal' && 'border-l-[3px] border-l-primary',
                      tone === 'dead' && 'border-l-[3px] border-l-destructive bg-destructive/[0.05]',
                      tone === 'idle' && 'border-l-[3px] border-l-muted-foreground/30',
                    )}
                    onClick={() => onNavigate({ tab: 'groups', group: g.name })}
                    title={`${g.name}：${g.onlineCount}/${g.total} 在线${g.autostart ? ' · 开机自启' : ''}`}
                  >
                    <span className="min-w-0 flex-1 truncate font-semibold text-foreground">{g.title || g.name}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {g.empty ? '空组' : `${g.onlineCount}/${g.total} 在线`}
                    </span>
                    {failed > 0 && <span className="font-semibold text-destructive">{failed} 个已退出</span>}
                    {g.autostart && <span className="text-[11px] text-primary">自启</span>}
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/** 待办条目的等级 → CSS 类（导出让 PanelTabs 复用同一套命名） */
export function levelClass(level: AttentionItem['level']): string {
  return `ov-item-${level}`;
}
