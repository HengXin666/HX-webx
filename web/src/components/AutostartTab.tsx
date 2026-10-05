import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Switch,
  cn,
} from '@hx/ui';
import type { AutostartStatus, ServiceGroupView } from '../types';

/**
 * 自启动页 —— 一个独立的 Tab，专门用来**配置哪些服务组开机自启**。
 *
 * 为什么从「状态面板」改成「管理页」（用户 2026-09-15 要求「分不同的 tab，
 * 让我可以配置哪些服务组开启自启动」）：
 * 上一版把自启做成了 toolbar 上的一个折叠面板，里面只有只读状态 + 一个「现在跑一轮」按钮。
 * 想开自启还得回到组卡片的「编辑」弹窗里勾 —— 也就是说「自启」这件事被拆在了两个地方：
 * 状态在这里看，配置在那边改。这一版把它收进一个 Tab：**状态 + 配置在同一屏**。
 *
 * 两件事在页面上刻意分开呈现（它们真的是两回事，见决策记录）：
 * ① 界面这里配的：**哪些服务组被本面板编排**（写 groups.json）；
 * ② 界面配不了的：**Docker 会不会在开机时把本面板拉起来**（compose restart policy），
 *    只能显示探测结果 + 排查命令，不能假装它已经被界面管住了。
 *
 * 视觉层 2026-10-05 迁到 HX-UI：开关从手写 `as-switch/as-slider` 换成本库 `Switch`，
 * 「开机自启」用 emerald 文字/徽章表达，空态走 `EmptyState`。原 `as-*`/`ar-*` class 全删。
 */
export function AutostartTab({
  status,
  groups,
  busyGroup,
  running,
  onToggle,
  onRun,
}: {
  status: AutostartStatus | null;
  /** 全部服务组（顺序已按 order 排好，直接渲染即可） */
  groups: ServiceGroupView[];
  /** 正在保存自启开关的组名 */
  busyGroup: string | null;
  /** 正在跑手动编排 */
  running: boolean;
  onToggle: (group: ServiceGroupView, next: boolean) => void;
  onRun: () => void;
}) {
  const modeText: Record<string, string> = {
    'container-restart-policy': '容器 restart policy（Docker 开机自启时拉起面板）',
    none: '未探测到自启机制（面板在宿主直跑，需自行交给 systemd 等）',
  };

  const autoGroups = groups.filter((g) => g.autostart);
  const last = status?.last ?? null;
  const started = last ? last.items.reduce((n, g) => n + g.items.filter((i) => i.action === 'started').length, 0) : 0;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>自启动</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              面板被系统拉起后，会把下面勾选的每组服务按顺序一并带起来。
              已经在跑的成员会被跳过，不会重复拉起。
            </CardDescription>
          </div>
          <Button size="sm" variant="outline" className="shrink-0" onClick={onRun} disabled={running}>
            {running ? '编排中…' : '现在跑一轮编排'}
          </Button>
        </CardHeader>

        <CardContent>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
              <div className="mb-1 text-[11px] tracking-wider text-muted-foreground uppercase">
                面板自身怎么被拉起来
              </div>
              <div className="text-[13px] font-semibold text-foreground">
                {modeText[status?.mode ?? 'none'] ?? status?.mode ?? '—'}
              </div>
              <div className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                {status?.detail ?? '（未取到，服务端可能太旧）'}
                <br />
                这一层由 Docker/compose 决定，<strong>不是</strong>下面能改的开关；
                它没配好，下面勾了也不会发生。
              </div>
              <code className="mt-2 block overflow-x-auto rounded-md border border-border bg-background/60 px-2.5 py-1.5 font-mono text-[11px] whitespace-nowrap text-muted-foreground">
                {"docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' hx-webx"}
              </code>
            </div>
            <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
              <div className="mb-1 text-[11px] tracking-wider text-muted-foreground uppercase">
                编排开关（服务端实例）
              </div>
              <div className="text-[13px] font-semibold text-foreground">
                {status?.enabled ? (
                  <Badge variant="success">已启用</Badge>
                ) : (
                  <span className="text-muted-foreground">已关闭（HX_WEBX_AUTOSTART=false）</span>
                )}
              </div>
              <div className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                这里关掉 = 整个实例都不再编排；某一组要不要自启，用右边的开关单独设。
                改这个开关需要改环境变量并重启容器。
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>开机自启的服务组</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              打开开关立即生效并落盘（下次面板启动就按这个清单拉服务）；
              关掉只是不再自动拉，不会去停已经在跑的服务。
            </CardDescription>
          </div>
          <Badge variant="outline" className="shrink-0 tabular-nums">
            {autoGroups.length} / {groups.length} 组已开启
          </Badge>
        </CardHeader>

        <CardContent>
          {groups.length === 0 ? (
            <EmptyState
              text="还没有服务组。先去「分组视图」把要一起起停的服务编成一组，再回来开自启。"
              icon="icon-[solar--layers-linear]"
            />
          ) : (
            <ul className="flex list-none flex-col gap-1.5 p-0">
              {groups.map((g) => (
                <li
                  key={g.name}
                  className={cn(
                    'flex items-center gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2.5 transition-colors',
                    g.autostart && 'border-primary/35 bg-primary/[0.05]',
                  )}
                >
                  <Switch
                    size="sm"
                    checked={g.autostart}
                    disabled={busyGroup === g.name}
                    onCheckedChange={(next) => onToggle(g, next)}
                    title={g.autostart ? '点击关闭自启' : '点击开启自启'}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[13px] font-semibold text-foreground">{g.title || g.name}</span>
                      <Badge variant="default">{g.name}</Badge>
                      {g.empty ? (
                        <Badge variant="secondary">空组</Badge>
                      ) : (
                        <span className="tabular-nums text-[12px] text-muted-foreground">
                          {g.onlineCount}/{g.total} 在线
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-muted-foreground" title="按此顺序启动">
                      {g.members.length === 0 ? '（没有成员）' : g.members.join(' → ')}
                    </div>
                  </div>
                  <span
                    className={cn(
                      'shrink-0 text-[11.5px]',
                      busyGroup === g.name
                        ? 'text-muted-foreground'
                        : g.autostart
                          ? 'font-semibold text-emerald-400'
                          : 'text-muted-foreground',
                    )}
                  >
                    {busyGroup === g.name ? '保存中…' : g.autostart ? '开机自启' : '不自动'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle>上次编排</CardTitle>
            <CardDescription className="mt-1 leading-relaxed">
              面板每次启动都会跑一轮，结果落盘；这里显示最近一次。
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {!last ? (
            <div className="text-[11.5px] leading-relaxed text-muted-foreground">
              本进程启动以来还没有跑过编排。
            </div>
          ) : (
            <>
              <div className="text-[11.5px] leading-relaxed text-muted-foreground">
                {new Date(last.at).toLocaleString('zh-CN', { hour12: false })}
                {' · '}
                {last.trigger === 'boot' ? '面板启动时' : '手动触发'}
                {last.note ? ' · ' + last.note : ''}
                {last.deferred ? '（宽限期内延后，不算一次编排）' : ''}
              </div>
              {last.items.map((g) => (
                <div key={g.name} className="mt-2 border-t border-dashed border-border pt-2">
                  <div className="mb-1 text-[12.5px] text-foreground/90">{g.summary}</div>
                  {g.items.map((i) => (
                    <div key={i.name} className="flex gap-2 py-0.5 text-[11.5px] text-muted-foreground">
                      <span className="min-w-[130px] shrink-0 font-mono text-foreground/90">{i.name}</span>
                      <span
                        className={cn(
                          'min-w-0 break-words',
                          i.action === 'started' && 'text-emerald-400',
                          i.action === 'failed' && 'text-destructive',
                        )}
                      >
                        {i.message}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
              {started === 0 && last.items.length === 0 && (
                <div className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
                  这一轮没有任何组需要拉起（都已在跑或没配启动命令）。
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
