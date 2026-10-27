/**
 * 面板内页面 ↔ 浏览器地址的唯一映射（用户 2026-10-09: 每个页面都应该有一个 url,
 * 不然我无法直接跳转）。
 *
 * 为什么必须有这一层: 页面此前只活在 React 的 state 里。地址栏永远是 /,
 * 于是刷新回总览、收藏不到某一屏、也没法把「去看运维页」这件事粘给别人。
 * 页面本身没变, 缺的只是**把当前页面暴露成地址**这一步。
 *
 * 三个刻意的取舍:
 * - 路径式而不是哈希式 (/ops 而非 /#/ops): 服务端 server/src/index.ts 已有
 *   SPA fallback (非 /api、/proxy 的 GET 一律回 index.html), 路径式刷新即直达,
 *   不用改服务端; 哈希式虽然不依赖服务端, 但地址里多一个 #, 而且服务端日志
 *   看不到访问了哪一屏。
 * - 路径名与内部 tab id 解耦: 内部 id 沿用历史叫法 (all = 全部服务), 直接拿它
 *   当路径就会出现 /all 这种对外看不懂的地址。映射表放在这里一处, 以后改对外
 *   名字不必碰渲染逻辑。
 * - 未知路径落回总览, 不报错: 手改地址打成 /nope 时给一个能用的页面, 比给一堆
 *   红色报错更符合「这是我自己手打的」这一事实。
 *
 * 为什么查询串只放 q: 搜索态进地址是同一个诉求的另一半 —— 某个服务加搜索态
 * 要能整条 URL 直达。但只把 q 写进地址, 弹窗开没开、端口面板展没展开这类瞬时
 * UI 状态不进地址, 否则前进后退会变成「关一个弹窗」这种无意义的步骤。
 */
import { useCallback, useEffect, useState } from 'react';
import type { PanelTab } from './types';

/** 对外路径名。这份表是唯一真源, 侧栏与地址都从它派生。 */
const PATH_OF: Record<PanelTab, string> = {
  overview: 'overview',
  all: 'services',
  groups: 'groups',
  autostart: 'autostart',
  reminders: 'reminders',
  resources: 'resources',
  ops: 'ops',
};

const TAB_OF: Record<string, PanelTab> = Object.fromEntries(
  (Object.entries(PATH_OF) as Array<[PanelTab, string]>).map(([tab, seg]) => [seg, tab]),
) as Record<string, PanelTab>;

export interface RouteState {
  tab: PanelTab;
  /** 列表筛选词（只在看列表的页面有意义） */
  q: string;
  /**
   * 地址本身是不是一个已知页面（false = 未知路径被兜底成了总览）。
   * 有这个标记才能把 /nope 的地址栏**改写**成 /overview —— 否则地址栏写着
   * /nope 而页面显示总览, 用户按刷新会得到同一个地址、误以为 /nope 是个真页面。
   */
  canonical: boolean;
}

/**
 * 从地址解析出页面与筛选词。参数可注入, 好处是解析逻辑能被单独断言
 * —— 不必真的改 window.location 才能测。
 *
 * 未知路径（手打错、或旧书签）时返回 canonical=true 的调用方会把它改写成总览。
 * 不直接 throw: 地址是用户手打的, 打错了给一个能用的页面比给一堆红色报错合适。
 */
export function parseLocation(pathname: string, search: string): RouteState {
  const seg = pathname.split('/').filter(Boolean)[0] ?? '';
  return {
    tab: TAB_OF[seg] ?? 'overview',
    q: new URLSearchParams(search).get('q') ?? '',
    canonical: seg === '' || seg in TAB_OF,
  };
}

/** 页面 + 筛选词 → 地址。q 为空时不留空 ?q=。 */
export function buildHref(tab: PanelTab, q?: string): string {
  const base = '/' + PATH_OF[tab];
  const query = (q ?? '').trim();
  return query ? base + '?q=' + encodeURIComponent(query) : base;
}

/**
 * 当前页面状态, 与地址保持同步。
 *
 * navigate 默认 push（切页面是要能用后退键回去的）, 搜索框这类高频输入要显式
 * 传 replace —— 否则打 10 个字就往历史里塞 10 条, 后退键会变成一个字一个字往回删。
 *
 * 换页面会丢掉搜索词（实测: 从 /services?q=gh-pool 点侧栏去 /ops, 地址变成
 * /ops?q=gh-pool, 而运维页根本没有列表 —— 这个 q 是纯噪声, 还会污染复制出去的地址）。
 */
export function useRoute(): {
  tab: RouteState['tab'];
  q: string;
  navigate: (next: Partial<RouteState>, opts?: { replace?: boolean }) => void;
} {
  const [state, setState] = useState<RouteState>(() =>
    parseLocation(window.location.pathname, window.location.search),
  );

  // 未知路径 (/nope): 页面已经兜底成总览了, 但地址栏还写着 /nope。
  // 不改写的话, 用户看到的是一个「地址叫 /nope 的总览页」, 复制出去、刷新、
  // 再打开都还是它 —— 于是 /nope 看起来像个真页面。用 replace 改写, 不新增历史,
  // 否则后退键会先退回 /nope 再又被改写回来, 卡在同一个地方出不去。
  useEffect(() => {
    if (state.canonical) return;
    window.history.replaceState(null, '', buildHref(state.tab, state.q));
    setState((prev) => ({ ...prev, canonical: true }));
  }, [state.canonical, state.tab, state.q]);

  // 前进/后退: 浏览器已经把地址改了, 这里只负责把 state 追平。
  // 不监听 hashchange —— 本面板不用哈希路由。
  useEffect(() => {
    const onPop = () => setState(parseLocation(window.location.pathname, window.location.search));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: Partial<RouteState>, opts?: { replace?: boolean }) => {
    setState((prev) => {
      // 换页面时丢掉搜索词: 搜索词是「在某一屏的列表里找东西」, 带到另一屏要么
      // 无效（总览/运维没有列表）, 要么变成莫名其妙的过滤（分组页只显示一个组）。
      // 同一页面内改搜索词当然要保留。
      const switching = next.tab !== undefined && next.tab !== prev.tab;
      const merged: RouteState = {
        tab: next.tab ?? prev.tab,
        q: switching ? (next.q ?? '') : (next.q ?? prev.q),
        canonical: true,
      };
      const href = buildHref(merged.tab, merged.q);
      // 地址没变就别写历史: 重复点同一个侧栏项不该产生一堆后退步骤。
      if (href !== window.location.pathname + window.location.search) {
        const fn = opts?.replace ? 'replaceState' : 'pushState';
        window.history[fn](null, '', href);
      }
      return merged;
    });
  }, []);

  return { tab: state.tab, q: state.q, navigate };
}
