import { useMemo } from 'react';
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

  /**
   * 一句话总结（页面最顶上的那行，扫一眼就知道要不要细看）。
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

  return (
    <div className="ov-tab">
      {/* ---- 一句话总结 ---- */}
      <section className={`ov-headline ${errors.length > 0 ? 'ov-headline-error' : warns.length > 0 ? 'ov-headline-warn' : 'ov-headline-ok'}`}>
        <div className="ov-headline-main">{headline}</div>
        <div className="ov-headline-sub">
          {health.total} 个注册服务 · 看护纳管 {ops?.stats.watched ?? 0} 个
          {attention.length > 0 ? ` · ${attention.length} 条待办` : ''}
          {infoCount > 0 ? ` · ${infoCount} 条建议` : ''}
          {affected.size > 0 && affected.size !== health.dead ? ` · 涉及 ${affected.size} 个服务` : ''}
          {ops ? ` · 已自动重启 ${ops.stats.totalAutoRestarts} 次` : ''}
          {autostart ? ` · ${groups.filter((g) => g.autostart).length} 组开机自启` : ''}
        </div>
        {errors.length === 0 && warns.length === 0 && (
          <button className="btn btn-sm btn-outline ov-refresh" onClick={onRetry}>刷新</button>
        )}
      </section>

      {/* ---- 健康分层 ---- */}
      <section className="panel ov-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">服务总况</h2>
            <p className="panel-sub">
              互斥分层（五个数相加 = 注册总数）。「正在自愈」= 崩了但看护马上会拉起，**不需要你动手**；
              「已退出」= 没有任何机制会救它。
            </p>
          </div>
        </div>
        <div className="ov-health">
          <HealthCell label="运行中" value={health.online} tone="ok" hint="在线且由面板托管（或未托管但在监听）" />
          <HealthCell label="正在自愈" value={health.healing} tone="heal" hint="已退出，看护会在数秒内自动拉起" />
          <HealthCell label="已退出" value={health.dead} tone="dead" hint="已退出且没有任何机制会恢复它 —— 需要处理" />
          <HealthCell label="已停止" value={health.idle} tone="idle" hint="面板托管、当前处于停止状态" />
          <HealthCell label="未托管" value={health.unmanaged} tone="idle" hint="注册了但面板从没启动过（手起或已挂）" />
        </div>
        <div className="ov-bar" role="img" aria-label="服务健康分布">
          <span className="ov-bar-seg ov-bar-ok" style={{ flexGrow: health.online || 0.001 }} title={`运行中 ${health.online}`} />
          <span className="ov-bar-seg ov-bar-heal" style={{ flexGrow: health.healing || 0.001 }} title={`正在自愈 ${health.healing}`} />
          <span className="ov-bar-seg ov-bar-dead" style={{ flexGrow: health.dead || 0.001 }} title={`已退出 ${health.dead}`} />
          <span className="ov-bar-seg ov-bar-idle" style={{ flexGrow: health.idle || 0.001 }} title={`已停止 ${health.idle}`} />
          <span className="ov-bar-seg ov-bar-unmanaged" style={{ flexGrow: health.unmanaged || 0.001 }} title={`未托管 ${health.unmanaged}`} />
        </div>
      </section>

      {/* ---- 待办清单（这一屏的核心） ---- */}
      <section className="panel ov-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">需要处理</h2>
            <p className="panel-sub">
              只列**看护救不了**的事。用户主动停掉的服务、以及看护正在自愈的服务都不在这里 ——
              否则这份清单会永远有十条，然后被无视。
            </p>
          </div>
          <div className="ov-counts">
            {counts.error > 0 && <span className="ov-count ov-count-error">{counts.error} 错误</span>}
            {counts.warn > 0 && <span className="ov-count ov-count-warn">{counts.warn} 警告</span>}
            {counts.info > 0 && <span className="ov-count ov-count-info">{counts.info} 提示</span>}
          </div>
        </div>

        {attention.length === 0 ? (
          <div className="ov-allgood">
            <div className="ov-allgood-title">没有需要你处理的事</div>
            <div className="ov-allgood-sub">
              看护纳管 {ops?.stats.watched ?? 0} 个服务，异常退出会自动重启；
              详细历史见「运维」页的事件流。
            </div>
          </div>
        ) : (
          <ul className="ov-list">
            {attention.map((item) => (
              <li key={item.id} className={`ov-item ov-item-${item.level}`}>
                <span className={`ov-dot ov-dot-${item.level}`} aria-hidden="true" />
                <div className="ov-item-body">
                  <div className="ov-item-title">{item.title}</div>
                  <div className="ov-item-detail">{item.detail}</div>
                </div>
                <div className="ov-item-actions">
                  {/* 只涉及一个服务时给「日志」入口；合并了多个时不逐个开日志
                      （那会变成一排按钮），改为跳过去逐个看 */}
                  {item.services?.length === 1 && (
                    <button
                      className="btn btn-xs btn-ghost"
                      title="打开该服务的日志"
                      onClick={() => onOpenLogs((item.services as string[])[0] as string)}
                    >
                      日志
                    </button>
                  )}
                  <button className="btn btn-xs btn-outline" onClick={() => onNavigate(item.target)}>
                    去处理
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {/* 可纳管是"机会"不是"问题"，所以放在清单**外面**：列进去只是提示，不是待办 */}
        {canAdopt.length > 0 && (
          <div className="ov-adopt">
            <span className="ov-adopt-icon" aria-hidden="true">＋</span>
            <span>
              还有 <strong>{canAdopt.length}</strong> 个服务配了启动命令但从未被面板启动过
              （{canAdopt.slice(0, 4).map((s) => s.name).join(' / ')}
              {canAdopt.length > 4 ? ` 等 ${canAdopt.length} 个` : ''}）。
              用面板「启动」纳管后，它们崩溃才会被自动恢复。
            </span>
            <button className="btn btn-xs btn-outline" onClick={() => onNavigate({ tab: 'services' })}>
              去看看
            </button>
          </div>
        )}
      </section>

      {/* ---- 服务组一览（项目视角） ---- */}
      {groups.length > 0 && (
        <section className="panel ov-panel">
          <div className="panel-head">
            <div>
              <h2 className="panel-title">服务组</h2>
              <p className="panel-sub">按项目看整体：一个组里前端后端的在线状态一起呈现。</p>
            </div>
            <button className="btn btn-sm btn-outline" onClick={() => onNavigate({ tab: 'groups' })}>
              分组视图
            </button>
          </div>
          <div className="ov-groups">
            {groups.map((g) => {
              const failed = g.membersView.filter((m) => m.runState === 'failed').length;
              const tone = g.empty ? 'idle' : failed > 0 ? 'dead' : g.healthy ? 'ok' : g.runningCount > 0 ? 'heal' : 'idle';
              return (
                <button
                  key={g.name}
                  className={`ov-group ov-group-${tone}`}
                  onClick={() => onNavigate({ tab: 'groups', group: g.name })}
                  title={`${g.name}：${g.onlineCount}/${g.total} 在线${g.autostart ? ' · 开机自启' : ''}`}
                >
                  <span className="ov-group-name">{g.title || g.name}</span>
                  <span className="ov-group-stat">
                    {g.empty ? '空组' : `${g.onlineCount}/${g.total} 在线`}
                  </span>
                  {failed > 0 && <span className="ov-group-bad">{failed} 个已退出</span>}
                  {g.autostart && <span className="ov-group-auto">自启</span>}
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

function HealthCell({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: number;
  tone: 'ok' | 'heal' | 'dead' | 'idle';
  hint: string;
}) {
  return (
    <div className={`ov-cell ov-cell-${tone}`} title={hint}>
      <div className="ov-cell-value">{value}</div>
      <div className="ov-cell-label">{label}</div>
    </div>
  );
}

/** 待办条目的等级 → CSS 类（导出让 PanelTabs 复用同一套命名） */
export function levelClass(level: AttentionItem['level']): string {
  return `ov-item-${level}`;
}
