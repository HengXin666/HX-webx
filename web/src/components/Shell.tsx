import { AppFrame, Badge, SidebarNavItemButton, type SidebarNavBadge, type SidebarNavItem } from '@hx/ui';
import type { ReactNode } from 'react';
import type { PanelTab } from '../types';
import { buildHref } from '../route';

/**
 * 应用外壳 —— 侧栏导航 + 主区（2026-10-05 迁移到 HX-UI）。
 *
 * 设计语言与 gh-pool / ps-pool 同源（`AppFrame` + 手写面板容器 +
 * `SidebarNavItemButton`），三处面板因此看起来是一套东西，而不是三个项目。
 *
 * ## 为什么从"横向 Tab"改成"侧栏"
 *
 * 原来的 Tab 栏在宽度不足时会把标签挤成两行，而 HX-WebX 的 Tab 数已到 6 个
 * （总览/分组/全部/自启动/提醒/运维）。侧栏在窄屏下天然可滚动，且能给分组留位置
 * —— 6 个平铺标签已经看不出"哪些是看服务、哪些是看运维"。
 *
 * ## 侧栏项是 `<a>` 而不是 `<button>`（用户 2026-10-09）
 *
 * 每个页面都有自己的 URL 之后，导航就必须是个真链接：中键新标签打开、右键
 * 复制链接地址、Ctrl+点击 —— 这些是浏览器给链接的既有能力，用 button 全都没有。
 * `SidebarNavItemButton` 渲染出来是 `<button>`，所以这里把它包进 `<a href>`;
 * 点击时不走默认跳转, 而是拦截后交给 `useRoute` 做同页切换（不整页重载）。
 */

const NAV: Array<{ id: PanelTab; label: string; icon: string; group: string }> = [
  { id: 'overview', label: '总览', icon: 'icon-[solar--chart-2-linear]', group: '服务' },
  { id: 'all', label: '全部服务', icon: 'icon-[solar--server-linear]', group: '服务' },
  { id: 'groups', label: '分组视图', icon: 'icon-[solar--layers-linear]', group: '服务' },
  { id: 'autostart', label: '自启动', icon: 'icon-[solar--refresh-linear]', group: '服务' },
  { id: 'reminders', label: '定时提醒', icon: 'icon-[solar--bell-ring-linear]', group: '本机' },
  { id: 'resources', label: '资源监控', icon: 'icon-[solar--cpu-bolt-linear]', group: '本机' },
  { id: 'ops', label: '运维', icon: 'icon-[solar--heart-pulse-linear]', group: '本机' },
];

export function Shell({
  page,
  onNav,
  stats,
  badges,
  autostartGroups,
  uptimeLabel,
  footer,
  children,
}: {
  page: PanelTab;
  onNav: (p: PanelTab) => void;
  stats: { services: number; online: number; groups: number };
  /** 需要处理的数目（红点）；0 则不显示 */
  badges: { ops: number; attention: number; reminders: number };
  /** 开机自启的服务组数（原来在顶部 Header 上） */
  autostartGroups: number;
  /** 服务端运行时长（原来在顶部 Header 上） */
  uptimeLabel?: string;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const groups = Array.from(new Set(NAV.map((n) => n.group)));

  /**
   * 某个 tab 上的徽章（只在"有事"时亮 —— 常年为 0 的徽章会教人无视徽章）。
   *
   * `SidebarNavBadge.variant` 只有 `count`(数字角标) 与 `text`(窄长条文本) 两档,
   * 没有"错误色"那一档 —— **不能臆造不存在的语义**。所以"需处理"的红色靠
   * 文本里的数字来表达（`3 需处理` 本身就是醒目的）, 颜色交给组件自己的默认样式。
   * 这个约束是从库的类型定义读出来的, 不是猜的。
   */
  const badgeFor = (id: PanelTab): SidebarNavBadge | undefined => {
    if (id === 'ops' && badges.ops > 0) return { text: `${badges.ops} 需处理` };
    if (id === 'overview' && badges.attention > 0) return { text: `${badges.attention}` };
    if (id === 'reminders' && badges.reminders > 0) return { text: `${badges.reminders}` };
    return undefined;
  };

  return (
    <AppFrame contentClassName="p-2">
      <div className="relative z-10 flex min-h-0 flex-1 gap-2">
        {/* 侧栏 */}
        <aside className="flex w-56 shrink-0 flex-col overflow-hidden rounded-xl border border-border/40 bg-card/25">
          <div className="flex h-11 shrink-0 items-center gap-2 px-3">
            <span className="grid size-6 shrink-0 place-items-center rounded-md bg-primary/15">
              <span className="icon-[solar--server-square-linear] size-3.5 text-primary" />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">HX-Webx</span>
            {stats.online > 0 ? (
              <Badge variant="outline">{stats.online} 在线</Badge>
            ) : (
              <Badge variant="secondary">全离线</Badge>
            )}
          </div>

          <nav className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2.5 pb-2.5">
            {groups.map((g) => (
              <div key={g}>
                <div className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground/80">{g}</div>
                <div className="flex flex-col gap-px">
                  {NAV.filter((n) => n.group === g).map((n) => {
                    const item: SidebarNavItem = {
                      id: n.id,
                      label: n.label,
                      icon: n.icon,
                      active: n.id === page,
                      badge: badgeFor(n.id),
                    };
                    return (
                      <a
                        key={n.id}
                        href={buildHref(n.id)}
                        // 拦截默认跳转: 同页切换就够了, 整页重载会把服务列表重新拉一遍。
                        // 修饰键（中键 / Ctrl / Cmd）不拦 —— 那种点击就是要开新标签。
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          onNav(n.id);
                        }}
                        className="block rounded-md"
                      >
                        <SidebarNavItemButton
                          item={item}
                          className={
                            n.id === page
                              ? 'bg-primary/10 ring-1 ring-inset ring-primary/25'
                              : undefined
                          }
                        />
                      </a>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <div className="shrink-0 border-t border-border/40 px-3 py-2">
            {/* 面板底部的运行时信息。原来的顶部 Header 有 4 个数字
                (服务/在线/分组/自启) + 运行时长; 侧栏已经承载了前三个,
                这里补回运行时长与开机自启组数 —— 重构时容易把这类
                "只是搬个位置"的信息整块弄丢, 所以显式保留。 */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground/70">
              <span title="服务端已运行时长">{uptimeLabel ?? '—'}</span>
              <span aria-hidden>·</span>
              <span title="开机自启的服务组数">{autostartGroups} 组自启</span>
            </div>
            {footer}
          </div>
        </aside>

        {/* 主区 */}
        <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border/40">
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </main>
      </div>
    </AppFrame>
  );
}
