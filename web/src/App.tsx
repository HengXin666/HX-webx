import { useMemo, useState } from 'react';
import { useServices } from './hooks/useServices';
import { Header } from './components/ServiceCard';
import { RegisterModal } from './components/RegisterModal';
import { PortCheckPanel } from './components/PortCheckPanel';
import { LogModal } from './components/LogModal';
import { GroupCard } from './components/GroupCard';
import { GroupModal } from './components/GroupModal';
import { AutostartTab } from './components/AutostartTab';
import { OpsTab } from './components/OpsTab';
import { PanelTabs } from './components/PanelTabs';
import { OverviewTab } from './components/OverviewTab';
import { computeAttention, countByLevel, type AttentionTarget } from './attention';
import { ServicesTab } from './components/ServicesTab';
import { useServiceActions } from './hooks/useServiceActions';
import type { ServiceGroupView } from './types';
import { AI_PROMPT } from './aiPrompt';

export default function App() {
  const {
    services,
    groups,
    info,
    autostart,
    ops,
    loading,
    error,
    refresh,
    register,
    unregister,
    kill,
    start,
    stop,
    logs,
    queryPort,
    saveGroup,
    deleteGroup,
    startGroup,
    stopGroup,
    runAutostart,
    fetchEvents,
    toggleWatchdog,
    runWatchdog,
    testNotify,
  } = useServices();
  // 全部「点了会做事」的动作收在一个 hook 里（见 useServiceActions 的文件头说明）
  const {
    startingName,
    groupBusy,
    autoBusy,
    autostartRunning,
    copyText,
    doRegister,
    doUnregister,
    doTerminate,
    doKill,
    doStart,
    doStop,
    doStartGroup,
    doStopGroup,
    doSaveGroup,
    doDeleteGroup,
    doRunAutostart,
    doToggleAutostart,
    doToggleWatchdog,
    checkPort,
  } = useServiceActions({ services, groups, info, autostart, ops, loading, error, refresh,
    register, unregister, kill, start, stop, logs, queryPort, saveGroup, deleteGroup,
    startGroup, stopGroup, runAutostart, fetchEvents, toggleWatchdog, runWatchdog, testNotify });

  const [showRegister, setShowRegister] = useState(false);
  const [filter, setFilter] = useState('');
  /**
   * 四个 Tab（用户 2026-09-15 要求"分不同的 tab"；2026-10-04 加运维）：
   *  - `groups`   分组视图：一个项目的前端后端放一起，整组一键启停 —— **默认页**；
   *  - `all`      全部服务：平铺所有已注册服务，管单个进程（VSCode / 日志 / 杀死…）；
   *  - `autostart` 自启动：把"哪些组开机自启"收敛成一个可配置的清单；
   *  - `ops`      运维：事件流 + 崩溃看护 + 通知通道（"过去发生了什么、坏了有人管吗"）。
   *
   * 为什么是四个而不是三个：前三个回答的是「现在跑得怎么样」，运维回答的是
   * 「出过什么事、会不会被自动救回来」—— 时间维度不同，混在一屏会让真正的故障
   * 被"当前状态"的视觉噪声淹没。
   *
   * 默认页是分组视图：面板管的是一个项目的**整体**，前端后端的在线状态必须同时可见。
   * 只有在真的没配任何组时才退回平铺 —— 硬要给没编组的服务造一个"未分组"假组，
   * 反而是把展示层的概念塞进了数据模型。
   */
  const [tab, setTab] = useState<'overview' | 'groups' | 'all' | 'autostart' | 'ops'>('overview');
  /** 编辑中的服务组（null = 新建） */
  const [groupEdit, setGroupEdit] = useState<{ open: boolean; group: ServiceGroupView | null }>({
    open: false,
    group: null,
  });
  const [showPortPanel, setShowPortPanel] = useState(false);
  /** 日志弹窗打开的服务名（存名字而不是对象，避免 3 秒轮询把弹窗数据打回旧值） */
  const [logName, setLogName] = useState<string | null>(null);

  const onlineCount = useMemo(() => services.filter((s) => s.online).length, [services]);
  const managedRunning = useMemo(() => services.filter((s) => s.run.state === 'running').length, [services]);
  const logSvc = useMemo(() => services.find((s) => s.name === logName) ?? null, [services, logName]);
  /** 没配任何组时，分组视图没有意义 —— 自动退回平铺 */
  const hasGroups = groups.length > 0;
  const activeTab: 'overview' | 'groups' | 'all' | 'autostart' | 'ops' =
    tab === 'groups' && !hasGroups ? 'all' : tab;
  /** 已开启自启的组（badge 与自启页共用） */
  const autostartCount = useMemo(() => groups.filter((g) => g.autostart).length, [groups]);
  /**
   * 运维告警数（Tab 徽章）：**熔断中的 + 看护被停用的**服务数。
   *
   * 刻意不算"累计自动重启过几次"这类指标 —— 徽章只在真的需要人看一眼的时候亮，
   * 否则一个常年显示"3"的徽章会被用户学会无视，那它就等于不存在。
   */
  /**
   * 待办清单 —— 总览页与 Tab 徽章的**同一份**判据（见 attention.ts）。
   * 页面级算一次，避免总览与徽章各算一套而出现"总览说 3、徽章说 1"。
   */
  const attention = useMemo(
    () => computeAttention({ services, groups, info, autostart, ops }),
    [services, groups, info, autostart, ops],
  );
  const attentionCounts = useMemo(() => countByLevel(attention), [attention]);

  const opsAlertCount = useMemo(() => {
    const now = Date.now();
    return services.filter((s) => {
      const rs = s.run.respawn;
      if (!rs) return false;
      if (rs.disabledAt) return true;
      return Boolean(rs.circuitOpenUntil && rs.circuitOpenUntil > now);
    }).length;
  }, [services]);
  /**
   * 搜索框只在「看列表」的 Tab 里有意义（分组 / 全部服务）。
   * 总览是汇总页、自启是按组配置的清单 —— 过滤它们只会让人以为"有些东西消失了"。
   * 但「新建服务组」这类动作按钮在总览下仍应可见（它是全局动作，不属于某一屏）。
   */
  const searchable = activeTab === 'groups' || activeTab === 'all';
  /** 组视图下按名字过滤：命中的组保留，组内成员也按关键词高亮过滤 */
  const filteredGroups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        (g.title ?? '').toLowerCase().includes(q) ||
        (g.description ?? '').toLowerCase().includes(q) ||
        g.members.some((m) => m.toLowerCase().includes(q)),
    );
  }, [groups, filter]);

  /**
   * 待办条目 → 跳转。三条路径都做了"定位"而不是只切 Tab：
   * 切过去却停在几十个卡片中间，等于让用户自己再找一遍。
   */
  const goTo = (target: AttentionTarget) => {
    setTab(target.tab === 'services' ? 'all' : target.tab);
    if (target.filter) setFilter(target.filter);
    else if (target.tab === 'groups') setFilter(target.group ?? '');
  };

  return (
    <div className="app">
      <Header
        count={services.length}
        onlineCount={onlineCount}
        groupCount={info?.groupCount}
        autostartCount={autostartCount}
        infoUptime={info?.uptimeSec}
      />

      <main className="main">
        <PanelTabs
          tab={activeTab}
          onTab={setTab}
          groupCount={groups.length}
          serviceCount={services.length}
          autostartCount={autostartCount}
          opsAlertCount={opsAlertCount}
          opsArmed={ops?.stats.armed ?? 0}
          hasGroups={hasGroups}
          attentionErrors={attentionCounts.error}
          attentionWarns={attentionCounts.warn}
        />

        <div className="toolbar">
          <div className="toolbar-left">
            {searchable && (
              <div className="search-box">
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="按名称 / 端口 / 描述搜索…"
                  spellCheck={false}
                />
              </div>
            )}
            <button
              className={`btn btn-outline ${showPortPanel ? 'btn-active' : ''}`}
              onClick={() => setShowPortPanel((v) => !v)}
            >
              端口查询
            </button>
            {/* 入口永远可见（只要有服务可编）：只在 hasGroups 时显示会形成一个死角 ——
                一个组都没有的时候，分组视图和「新建服务组」占位卡都还没出现，
                用户就没有任何地方能创建第一个组了。 */}
            {services.length > 0 && (
              <button
                className="btn btn-outline"
                onClick={() => setGroupEdit({ open: true, group: null })}
                title="把几个服务编成一组，一键一起起停"
              >
                新建服务组
              </button>
            )}
            <button
              className="btn btn-outline"
              title="复制一段给 AI 的接入提示词"
              onClick={() => void copyText(AI_PROMPT)}
            >
              AI 提示词
            </button>
            {managedRunning > 0 && (
              <span className="toolbar-hint" title="由面板启动且当前在运行的服务数">
                面板托管运行中: {managedRunning}
              </span>
            )}
            {info && info.launchEnabled === false && (
              <span className="toolbar-hint toolbar-hint-warn" title="KILL_ENABLED=false 时启动/停止一并禁用">
                启动/停止已禁用（KILL_ENABLED=false）
              </span>
            )}
            {info && info.execMode === 'unavailable' && (
              <span className="toolbar-hint toolbar-hint-warn" title={info.execReason}>
                无法启动(环境不支持)
              </span>
            )}
          </div>
          <button className="btn btn-primary btn-lg" onClick={() => setShowRegister(true)}>
            注册服务
          </button>
        </div>

        {showPortPanel && (
          <PortCheckPanel
            onQuery={async (port) => {
              const r = await queryPort(port);
              return r;
            }}
          />
        )}

        {loading && services.length === 0 && (
          <div className="empty-state">加载中…</div>
        )}

        {!loading && error && services.length === 0 && (
          <div className="empty-state">
            <div className="empty-title">无法连接 HX-Webx 服务端</div>
            <div className="empty-sub">{error}</div>
            <button className="btn btn-primary" onClick={() => void refresh()}>重试</button>
          </div>
        )}

        {activeTab === 'overview' && (
          <OverviewTab
            services={services}
            groups={groups}
            info={info}
            autostart={autostart}
            ops={ops}
            onNavigate={goTo}
            onOpenLogs={(name) => {
              // 与组卡片/运维页一致：切到平铺视图定位到它，再开日志弹窗
              setTab('all');
              setFilter(name);
              setLogName(name);
            }}
            onRetry={() => void refresh()}
          />
        )}

        {activeTab === 'autostart' && (
          <AutostartTab
            status={autostart}
            groups={groups}
            busyGroup={autoBusy}
            running={autostartRunning}
            onToggle={(g, next) => void doToggleAutostart(g, next)}
            onRun={() => void doRunAutostart()}
          />
        )}

        {activeTab === 'ops' && (
          <OpsTab
            ops={ops}
            services={services}
            fetchEvents={fetchEvents}
            onToggleWatchdog={(name, enabled) => toggleWatchdog(name, enabled)}
            onRunWatchdog={runWatchdog}
            onTestNotify={testNotify}
            onOpenServiceLogs={(name) => {
              // 「打开日志」= 切到平铺视图定位到这个服务，再开日志弹窗（与组卡片的行为一致）
              setTab('all');
              setFilter(name);
              setLogName(name);
            }}
          />
        )}

        {!loading && !error && activeTab === 'groups' && filteredGroups.length === 0 && (
          <div className="empty-state">
            <div className="empty-title">没有匹配的服务组</div>
            <div className="empty-sub">换个关键词，或切到「全部服务」看单个服务</div>
          </div>
        )}

        {activeTab === 'groups' && (
          <div className="group-grid">
            {filteredGroups.map((g) => (
              <GroupCard
                key={g.name}
                group={g}
                busy={groupBusy === g.name}
                onStartAll={() => void doStartGroup(g.name)}
                onStopAll={() => void doStopGroup(g.name)}
                onEdit={() => setGroupEdit({ open: true, group: g })}
                onDelete={() => void doDeleteGroup(g.name)}
                onOpenService={(name) => {
                  // 「在服务列表里定位它」：切到平铺视图并把搜索词设成服务名
                  setTab('all');
                  setFilter(name);
                }}
              />
            ))}
            <button
              className="group-card group-add-card"
              onClick={() => setGroupEdit({ open: true, group: null })}
              title="新建一个服务组"
            >
              <span className="group-add-plus">＋</span>
              <span className="group-add-text">新建服务组</span>
              <span className="group-add-hint">把要一起起停的服务（比如前端 + 后端）编成一组</span>
            </button>
          </div>
        )}

        {activeTab === 'all' && (
          <ServicesTab
            services={services}
            loading={loading}
            error={error}
            filter={filter}
            origin={window.location.origin}
            startingName={startingName}
            onOpen={(url) => window.open(url, '_blank', 'noopener')}
            onCopyText={(text, label) => void copyText(text, label)}
            onStart={(n) => void doStart(n)}
            onStop={(n) => void doStop(n)}
            onOpenLogs={(n) => setLogName(n)}
            onUnregister={(n) => void doUnregister(n)}
            onTerminate={(n) => void doTerminate(n)}
            onKill={(n) => void doKill(n)}
            onToggleWatchdog={doToggleWatchdog}
            onRegisterFirst={() => setShowRegister(true)}
            onRetry={() => void refresh()}
          />
        )}
      </main>

      <footer className="app-footer">
        <span>HX-Webx v{info?.version ?? '0.3.0'} · 数据目录见服务端日志</span>
        <span title={info?.execDetail}>启动通道: {info?.execMode ?? '—'}</span>
        <span title={info?.autostartDetail}>自启: {info?.autostartMode ?? '—'}</span>
        <a href="/api/info" target="_blank" rel="noreferrer">API 状态</a>
        <a href={`${window.location.origin}/api/services`} target="_blank" rel="noreferrer">服务列表 JSON</a>
      </footer>

      <RegisterModal
        open={showRegister}
        onClose={() => setShowRegister(false)}
        onSubmit={doRegister}
        onCheckPort={checkPort}
      />

      {logSvc && <LogModal svc={logSvc} onClose={() => setLogName(null)} onFetch={logs} />}

      {/* key 用来重置表单：换一个组编辑时组件重新挂载，不必在内部同步 props */}
      {groupEdit.open && (
        <GroupModal
          key={groupEdit.group?.name ?? '__new__'}
          open={groupEdit.open}
          group={groupEdit.group}
          services={services}
          onClose={() => setGroupEdit({ open: false, group: null })}
          onSubmit={doSaveGroup}
        />
      )}
    </div>
  );
}
