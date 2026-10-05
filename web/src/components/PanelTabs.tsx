
/**
 * 主 Tab 栏 —— 面板四个视图的切换与计数徽章。
 *
 * 抽成组件的理由：Tab 是「我在看哪一块」的唯一定义处，而 `App.tsx` 已经承载了
 * 全部业务动作；把 Tab 的形状与徽章判据留在页面里，会让"改一个"要跨几百行读。
 *
 * 徽章的两条取舍：
 * - **只在有事的时候亮**。运维 Tab 上挂一个常年显示某个数字的徽章，用户会学会无视它，
 *   那这个徽章就等于不存在。所以运维徽章的优先级是：**需处理的（熔断/停用）> 看护中数量**。
 * - **五个 Tab = 五个问题**：总览（整体怎么样、我该动什么）· 分组视图（项目整体跑没跑）·
 *   全部服务（某个进程怎么样）· 自启动（重启后谁会自动回来）· 运维（出过什么事、坏了有人管吗）。
 *   混在一屏时每一屏都背着另外四屏的控件。
 *
 *   总览是**默认页**（2026-10-04 加）：其余四屏都是"先知道去哪看"才有用的分项视图，
 *   而打开面板时最需要的信息 —— 整体健不健康、有没有事等我 —— 之前没有任何一屏回答。
 */
export type PanelTab = 'overview' | 'groups' | 'all' | 'autostart' | 'ops';

export function PanelTabs({
  tab,
  onTab,
  groupCount,
  serviceCount,
  autostartCount,
  opsAlertCount,
  opsArmed,
  hasGroups,
  attentionErrors,
  attentionWarns,
}: {
  tab: PanelTab;
  onTab: (t: PanelTab) => void;
  groupCount: number;
  serviceCount: number;
  autostartCount: number;
  /** 需要人处理的服务数（熔断中 / 看护已停用） */
  opsAlertCount: number;
  /** 已开启看护的服务数 */
  opsArmed: number;
  /** 有没有配过服务组（没配时分组视图会被自动跳过） */
  hasGroups: boolean;
  /** 待办清单里的错误数（总览 Tab 的徽章；0 时不显示刺眼的红） */
  attentionErrors: number;
  /** 待办警告数 */
  attentionWarns: number;
}) {
  return (
    <div className="tab-bar" role="tablist" aria-label="面板视图">
      <button
        role="tab"
        aria-selected={tab === 'overview'}
        className={`tab ${tab === 'overview' ? 'tab-active' : ''}`}
        onClick={() => onTab('overview')}
        title="整体总况与待办：现在怎么样、我该动什么"
      >
        总览
        {attentionErrors > 0 ? (
          <span className="tab-count tab-count-alert">{attentionErrors} 需处理</span>
        ) : attentionWarns > 0 ? (
          <span className="tab-count tab-count-warn">{attentionWarns} 留意</span>
        ) : (
          <span className="tab-count">正常</span>
        )}
      </button>
      <button
        role="tab"
        aria-selected={tab === 'groups'}
        className={`tab ${tab === 'groups' ? 'tab-active' : ''}`}
        onClick={() => onTab('groups')}
        title="按服务组看：一个项目的前端后端放一起，整组一键启停"
      >
        分组视图
        {hasGroups && <span className="tab-count">{groupCount}</span>}
      </button>
      <button
        role="tab"
        aria-selected={tab === 'all'}
        className={`tab ${tab === 'all' ? 'tab-active' : ''}`}
        onClick={() => onTab('all')}
        title="平铺所有已注册服务"
      >
        全部服务
        <span className="tab-count">{serviceCount}</span>
      </button>
      <button
        role="tab"
        aria-selected={tab === 'autostart'}
        className={`tab ${tab === 'autostart' ? 'tab-active' : ''}`}
        onClick={() => onTab('autostart')}
        title="配置哪些服务组在面板启动时自动拉起"
      >
        自启动
        {autostartCount > 0 ? (
          <span className="tab-count tab-count-on">{autostartCount} 组</span>
        ) : (
          <span className="tab-count">未开</span>
        )}
      </button>
      <button
        role="tab"
        aria-selected={tab === 'ops'}
        className={`tab ${tab === 'ops' ? 'tab-active' : ''}`}
        onClick={() => onTab('ops')}
        title="事件流 · 崩溃看护 · 桌面通知通道"
      >
        运维
        {opsAlertCount > 0 ? (
          <span className="tab-count tab-count-alert">{opsAlertCount} 需处理</span>
        ) : opsArmed > 0 ? (
          <span className="tab-count tab-count-on">{opsArmed} 看护</span>
        ) : (
          <span className="tab-count">日志</span>
        )}
      </button>
    </div>
  );
}
