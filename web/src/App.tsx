import { useEffect, useMemo, useState } from 'react';
import { Button, Input } from '@hx/ui';
import { useServices } from './hooks/useServices';
import { useAuth } from './hooks/useAuth';
import { useToast } from './hooks/useToast';
import { LoginPage } from './components/LoginPage';
import { Shell } from './components/Shell';
import { RemindersTab } from './components/RemindersTab';
import { RegisterModal, toFormValues } from './components/RegisterModal';
import { PortCheckPanel } from './components/PortCheckPanel';
import { LogModal } from './components/LogModal';
import { GroupCard } from './components/GroupCard';
import { GroupModal } from './components/GroupModal';
import { AutostartTab } from './components/AutostartTab';
import { OpsTab } from './components/OpsTab';
import type { PanelTab } from './types';
import { OverviewTab } from './components/OverviewTab';
import { computeAttention, countByLevel, type AttentionTarget } from './attention';
import { ServicesTab } from './components/ServicesTab';
import { useServiceActions } from './hooks/useServiceActions';
import type { ServiceGroupView } from './types';
import { AI_PROMPT } from './aiPrompt';
import { useRoute } from './route';

export default function App() {
  const { authenticated, username, local, login, logout } = useAuth();
  const toast = useToast();
  // 提醒条数只用于 Tab 徽章 —— 拉一次、30s 刷一次足够（提醒本身由服务端调度，不靠前端）。
  const [reminderCount, setReminderCount] = useState(0);
  useEffect(() => {
    if (authenticated !== true) return;
    let alive = true;
    const pull = async () => {
      try {
        const res = await fetch('/api/reminders');
        const body = (await res.json()) as { ok: boolean; data?: { items: unknown[] } };
        if (alive && body.ok && body.data) setReminderCount(body.data.items.length);
      } catch {
        /* 徽章拉不到不影响面板 */
      }
    };
    void pull();
    const t = setInterval(() => void pull(), 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [authenticated]);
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
    update,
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
    doUpdate,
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
    register, update, unregister, kill, start, stop, logs, queryPort, saveGroup, deleteGroup,
    startGroup, stopGroup, runAutostart, fetchEvents, toggleWatchdog, runWatchdog, testNotify });

  const [showRegister, setShowRegister] = useState(false);
  /**
   * 正在编辑的服务名（null = 弹窗关着）。用户 2026-10-11 报「服务页面无法编辑服务」。
   *
   * 存**名字**而不是服务对象：面板每 3s 轮询刷新 services，存对象的话弹窗里的
   * 输入会被轮询回来的旧值覆盖（LogModal 的 onOpenLogs 踩过同一个坑，见 logName 的注释）。
   * 打开时从当前 services 里查一次即可 —— 编辑期间服务端不会自己改这一项。
   */
  const [editName, setEditName] = useState<string | null>(null);
  /**
   * 当前页面 + 搜索词 —— 唯一真源是**浏览器地址**（用户 2026-10-09: 每个页面都要有
   * 自己的 URL）。这两个 state 不再独立存在: 它们由地址派生, 改它们即改地址。
   *
   * 为什么连搜索词也进地址: 只做页面级 URL 的话, 「帮我看 gh-pool 那一项」这种
   * 诉求仍然发不出去 —— 对方打开页面还得自己在几十张卡里找一遍。
   */
  const { tab, q: filter, navigate } = useRoute();
  /** 改搜索词: 走 replace, 否则打 10 个字就在历史里塞 10 条 */
  const setFilter = (next: string) => navigate({ q: next }, { replace: true });
  const setTab = (next: PanelTab) => navigate({ tab: next });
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
  /** 编辑目标（名字 -> 当前注册项）。名字已不在列表里（被移除/过期）时弹窗自动关闭 */
  const editSvc = useMemo(() => services.find((s) => s.name === editName) ?? null, [services, editName]);
  /** 没配任何组时，分组视图没有意义 —— 自动退回平铺 */
  const hasGroups = groups.length > 0;
  // 注解用 PanelTab（**不要再抄一遍字面量联合**）: 抄的话每次加 Tab 都要改三处,
  // 漏一处就是"新 Tab 打不开"或"比较无重叠"的编译错, 而三处名字还各不相同。
  const activeTab: PanelTab = tab === 'groups' && !hasGroups ? 'all' : tab;
  /** 已开启自启的组（侧栏底部显示 + 自启页共用） */
  const autostartCount = useMemo(() => groups.filter((g) => g.autostart).length, [groups]);
  /** 服务端运行时长（原来在顶部 Header 上，2026-10-05 重构移到侧栏底部） */
  const uptimeLabel = useMemo(() => {
    const s = info?.uptimeSec;
    if (!s || s <= 0) return undefined;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    if (h > 0) return `已运行 ${h}h ${m}m`;
    if (m > 0) return `已运行 ${m}m ${sec}s`;
    return `已运行 ${sec}s`;
  }, [info?.uptimeSec]);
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

  // 只在**从别的机器**访问且未登录时才渲染登录页。
  // 本机回环时服务端直接放行(见 server/src/guard.ts), authenticated 恒为 true ——
  // 所以坐在本机的人根本看不到这一页。理由见 LoginPage.tsx 文件头。
  if (authenticated === false) {
    return <LoginPage onLogin={login} />;
  }
  // 还在探测 -> 占位。不显示面板(会闪一下空数据), 也不显示登录页(会闪一下又跳走)。
  if (authenticated === null) {
    return (
      <div className="grid h-screen w-screen place-items-center bg-background">
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          <span className="icon-[solar--refresh-linear] size-4 animate-spin" />
          正在检查登录状态…
        </div>
      </div>
    );
  }

  return (
    <>
      <Shell
        page={activeTab}
        onNav={setTab}
        stats={{ services: services.length, online: onlineCount, groups: groups.length }}
        badges={{
          ops: opsAlertCount,
          attention: attentionCounts.error,
          reminders: reminderCount,
        }}
        autostartGroups={autostartCount}
        uptimeLabel={uptimeLabel}
        footer={
          <div className="mt-1.5 flex items-center gap-2 text-[10px] text-muted-foreground/70">
            <span title="本地统一认证中心的当前会话">
              {local ? '本机（免登录）' : `已登录: ${username ?? '—'}`}
            </span>
            {/* 本机免登录时**不显示**退出登录: 退出对回环无效(下次请求又被放行),
                留着这个按钮会让人以为"我退出了却又进去了"= 看起来像 bug。 */}
            {!local && (
              <button className="underline hover:text-foreground" onClick={() => void logout()}>
                退出
              </button>
            )}
          </div>
        }
      >
        {/* 服务语境工具栏。**只在看服务的 Tab 出现**:
            「端口查询 / 新建服务组 / AI 提示词 / 注册服务」都是动作式入口,
            摆在「提醒」页上会让那一屏看起来像"服务管理页多了一块" ——
            而提醒跟服务管理没有关系 (截图实证, 2026-10-05)。 */}
        {(activeTab === 'overview' || activeTab === 'groups' || activeTab === 'all') && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-4 py-2.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {searchable && (
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="按名称 / 端口 / 描述搜索…"
                spellCheck={false}
                className="h-8 w-56"
              />
            )}
            <Button
              variant={showPortPanel ? 'secondary' : 'outline'}
              size="sm"
              onClick={() => setShowPortPanel((v) => !v)}
            >
              端口查询
            </Button>
            {/* 入口永远可见（只要有服务可编）：只在 hasGroups 时显示会形成一个死角 ——
                一个组都没有的时候，分组视图和「新建服务组」占位卡都还没出现，
                用户就没有任何地方能创建第一个组了。 */}
            {services.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setGroupEdit({ open: true, group: null })}
                title="把几个服务编成一组，一键一起起停"
              >
                新建服务组
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              title="复制一段给 AI 的接入提示词"
              onClick={() => void copyText(AI_PROMPT)}
            >
              AI 提示词
            </Button>
            {managedRunning > 0 && (
              <span className="text-xs text-muted-foreground" title="由面板启动且当前在运行的服务数">
                面板托管运行中: {managedRunning}
              </span>
            )}
            {info && info.launchEnabled === false && (
              <span className="text-xs text-amber-400" title="KILL_ENABLED=false 时启动/停止一并禁用">
                启动/停止已禁用（KILL_ENABLED=false）
              </span>
            )}
            {info && info.execMode === 'unavailable' && (
              <span className="text-xs text-amber-400" title={info.execReason}>
                无法启动(环境不支持)
              </span>
            )}
          </div>
          <Button variant="primary" onClick={() => setShowRegister(true)}>
            注册服务
          </Button>
        </div>
        )}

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

        {activeTab === 'reminders' && (
          <RemindersTab onToast={(text, kind) => toast.push(kind ?? 'info', text)} />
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
                onOpenService={(url) => window.open(url, '_blank', 'noopener')}
                onLocateService={(name) => {
                  // 次要动作：切到平铺视图并把搜索词设成服务名（要看它的启停 / 日志 / 看护）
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
            onEdit={(n) => setEditName(n)}
            onToggleWatchdog={doToggleWatchdog}
            onRegisterFirst={() => setShowRegister(true)}
            onRetry={() => void refresh()}
          />
        )}
      </Shell>

      <RegisterModal
        open={showRegister}
        onClose={() => setShowRegister(false)}
        onSubmit={doRegister}
        onCheckPort={checkPort}
      />

      {logSvc && <LogModal svc={logSvc} onClose={() => setLogName(null)} onFetch={logs} />}

      {/* 编辑弹窗：复用注册弹窗（同一套字段与校验），差别只有 initial 预填 + 注册名只读。
          key 用服务名 —— 换一项编辑时强制重挂载，避免上一项的输入残留
          （与下面 GroupModal 用 key 重置表单是同一手法）。
          onCheckPort 传了 editSvc.name 作为排除项：编辑一个正在运行的服务时，
          端口占用者就是它自己，不排除的话弹窗会把它报成"端口已被占用"。 */}
      {editSvc && (
        <RegisterModal
          key={`edit-${editSvc.name}`}
          open
          initial={toFormValues(editSvc)}
          onClose={() => setEditName(null)}
          onSubmit={doRegister}
          onEdit={(req) => doUpdate(editSvc.name, req)}
          onCheckPort={(port) => checkPort(port, editSvc.name)}
        />
      )}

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
    </>
  );
}
