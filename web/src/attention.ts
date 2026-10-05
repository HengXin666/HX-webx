import type {
  AutostartStatus,
  OpsWatchdogResponse,
  ServerInfo,
  ServiceGroupView,
  ServiceView,
} from './types';

/**
 * 「需要人处理的事项」—— 面板上**唯一一处**回答"我现在该动什么"的判据。
 *
 * 为什么单独一个模块：三个地方要显示同一件事（总览页的清单、两个 Tab 上的徽章、
 * 卡片上的告警描边）。判据散着写必然不同步 —— 总览说"3 件要处理"、
 * 运维页徽章说"1 件"，用户就再也不会信这个面板。本仓在别处栽过同一个坑
 * （`cached()` 与 `verdict_of()` 的 stale 判据不一致），所以这里只留一个出口。
 *
 * ## 核心取舍：只列**真的**需要人的事
 *
 * 最容易犯的错是把"服务不在线"一股脑列出来。本机实测：16 个服务里常年只有 5~6 个在线，
 * 剩下的是用户有意停掉的。如果把它们全列进"需要处理"，清单就永远有十条，
 * 用户会学会无视它 —— 那这个总览就等于不存在。
 *
 * 所以每条判据都要能回答"**为什么看护救不了它**"：
 *   · 看护已停用（连崩被熔断）        → 看护已经放弃了，只能靠人
 *   · 熔断冷却中                      → 暂时在自愈，但需要有人知道
 *   · 看护开着却永远不会恢复（未经观测）→ 升级/重启留下的死记录，看着"纳管了"其实没人管
 *   · 托管失败但看护是关的/不可用      → 自动恢复这条路断了
 *   · 注册了、离线、且根本没托管过     → 面板从来没管过它，没有恢复能力
 *   其余（在线、正在自愈、用户主动停的）**一律不列**。
 *
 * ## 不列进清单、但仍要在总览上可见的
 *
 * 「配了启动命令但从没被面板启动过」是**机会**不是**问题**（纳管之后它才受看护保护）。
 * 它归 overview 的"可纳管"计数，不进待办清单 —— 否则清单会被建议性的东西淹没。
 */

export type AttentionLevel = 'error' | 'warn' | 'info';

/** 点一下去哪儿（总览页据此跳转，不做"点了没反应"的行） */
export interface AttentionTarget {
  tab: 'services' | 'groups' | 'ops';
  /** 平铺视图下要定位的服务名（配合现有搜索框） */
  filter?: string;
  /** 组视图下要定位的组名 */
  group?: string;
}

export interface AttentionItem {
  /** 稳定 id，用于 React key 与去重 */
  id: string;
  level: AttentionLevel;
  /** 一句话：发生了什么 */
  title: string;
  /** 为什么需要人、该做什么 */
  detail: string;
  /**
   * 涉及的服务（**合并同类问题**后可能不止一个）。
   * 环境级条目（看护被关 / 执行通道不可用…）不针对具体服务，故可省略。
   */
  services?: string[];
  /** 涉及的服务组 */
  groups?: string[];
  target: AttentionTarget;
}

export interface AttentionInput {
  services: ServiceView[];
  groups: ServiceGroupView[];
  info: ServerInfo | null;
  autostart: AutostartStatus | null;
  ops: OpsWatchdogResponse | null;
}

/**
 * 把"同一原因"的服务攒进一个桶 —— 清单可读性的关键（见上面"按原因合并"的说明）。
 * 桶里的第一项决定标题措辞与跳转目标，所以保持插入顺序（不排序）。
 */
function pushReason(
  buckets: Map<string, { reason: string; reasonLabel: string; hint: string; services: ServiceView[] }>,
  reason: string,
  reasonLabel: string,
  hint: string,
  svc: ServiceView,
): void {
  const b = buckets.get(reason) ?? { reason, reasonLabel, hint, services: [] };
  b.services.push(svc);
  buckets.set(reason, b);
}

/** 名字列表的短预览：超过 6 个就折叠，避免一行里塞 16 个名字 */
function preview(names: string[], max = 6): string {
  if (names.length <= max) return names.join(' / ');
  return `${names.slice(0, max).join(' / ')} 等 ${names.length} 个`;
}

/**
 * 服务此刻是不是"正在被自动恢复"（看护马上会拉起它，不需要人）。
 *
 * 三个条件缺一不可，每一个都对应实测踩过的坑：
 *   · `enabled`          看护开关是关的，自然不会动它；
 *   · `!disabledAt`      已自动停用 = 看护放弃了（连崩被熔断），必须人管；
 *   · `seenRunning`      未经观测的记录看护**永远不会**追认重启（面板重启留下的死记录），
 *                        在运维页看着"已纳入看护"其实没人管 —— 最容易被误当成"没事"的一类；
 *   · 冷却中（`circuitOpenUntil` 未到期）不算自愈：它会自动重试，但**此刻**确实没在恢复，
 *     所以归到 warn 提示而不是静默放过。
 */
function isSelfHealing(svc: ServiceView): boolean {
  const rs = svc.run.respawn;
  if (!rs || !rs.enabled || rs.disabledAt) return false;
  if (rs.circuitOpenUntil && rs.circuitOpenUntil > Date.now()) return false;
  if (!rs.seenRunning) return false;
  return true;
}

export function computeAttention(input: AttentionInput): AttentionItem[] {
  const { services, groups, info, ops } = input;
  const items: AttentionItem[] = [];
  const now = Date.now();

  // ── 环境级：面板自己坏了，所有服务都受影响，排最前 ──
  if (info && info.execMode === 'unavailable') {
    items.push({
      id: 'env:exec',
      level: 'error',
      title: '面板无法启动/停止任何服务（执行通道不可用）',
      detail: info.execReason ?? '缺少 nsenter 或宿主侧 setpriv，面板的启动/停止与看护的自愈都会失效',
      target: { tab: 'ops' },
    });
  }
  if (info && info.launchEnabled === false) {
    items.push({
      id: 'env:kill-disabled',
      level: 'error',
      title: '启动/停止被环境变量禁用（KILL_ENABLED=false）',
      detail: '注册与代理照常，但无法从面板启停；崩溃看护同样无法重启服务',
      target: { tab: 'ops' },
    });
  }
  if (ops && !ops.enabled) {
    items.push({
      id: 'env:watchdog-off',
      level: 'warn',
      title: '崩溃看护已关闭（HX_WEBX_WATCHDOG=false）',
      detail: '服务异常退出后不会自动重启，也不会发桌面通知；事件流仍照常记录',
      target: { tab: 'ops' },
    });
  }
  if (ops && !ops.notify.available) {
    items.push({
      id: 'env:notify',
      level: 'warn',
      title: '桌面通知不可用',
      detail: `${ops.notify.reason ?? '未探测到桌面会话'}；崩溃与熔断不会被推送，但看护仍照常自愈`,
      target: { tab: 'ops' },
    });
  }

  // ── 端口冲突：两个注册项抢同一个端口，至少一个永远起不来 ──
  const byPort = new Map<number, ServiceView[]>();
  for (const s of services) {
    const list = byPort.get(s.port) ?? [];
    list.push(s);
    byPort.set(s.port, list);
  }
  for (const [port, list] of byPort) {
    if (list.length < 2) continue;
    items.push({
      id: `port:${port}`,
      level: 'error',
      title: `端口 ${port} 被 ${list.length} 个注册项同时占用`,
      detail: `${list.map((s) => s.name).join(' / ')} —— 同一时刻只有一个能起来，另一个会以端口占用失败`,
      target: { tab: 'services', filter: list[0]!.name },
    });
  }

  // ── 逐服务：**按原因合并**，这是这份清单能不能被读下去的关键 ──
  //
  // 实测（2026-10-04 首次上线）：16 个服务里 8 个处于同一状态（看护未观测过它），
  // 逐条列出来就是 8 行**一模一样**的文案 —— 加上组级条目一共 15 条，
  // 用户扫一眼就知道"这里面大部分是废话"，然后整份清单被无视。
  // 所以同一个原因影响 N 个服务时，必须是**一条**，把名字并排在 detail 里。
  const buckets = new Map<
    string,
    { reason: string; reasonLabel: string; hint: string; services: ServiceView[] }
  >();
  const unmanagedOffline: ServiceView[] = [];

  for (const svc of services) {
    const rs = svc.run.respawn;
    const cooling = Boolean(rs?.circuitOpenUntil && rs.circuitOpenUntil > now);

    if (rs?.disabledAt) {
      pushReason(buckets, 'disabled', '连崩被熔断、看护已自动停用', '修复原因后手动「启动」即会重新纳入看护', svc);
      continue; // 已停用是最重的一类，不再叠加其它描述
    }

    if (cooling) {
      pushReason(
        buckets,
        'circuit',
        '连崩被熔断，看护正在冷却',
        '冷却结束会自动重试一次；若反复熔断会自动停用看护（详情见运维页）',
        svc,
      );
      continue;
    }

    if (svc.run.state === 'failed') {
      if (isSelfHealing(svc)) continue; // 看护马上会拉起它，不需要人
      if (!rs) {
        pushReason(buckets, 'nomgmt', '已退出，且不是面板启动的', '面板不会去动别人起的进程；用「启动」纳管后才受看护保护', svc);
      } else if (!rs.enabled) {
        pushReason(buckets, 'off', '已退出，但看护是关闭的', '到「运维」页打开该服务的看护，之后崩溃会被自动拉起', svc);
      } else if (!rs.seenRunning) {
        pushReason(
          buckets,
          'unseen',
          '已退出，且看护从未见它运行过（面板重启后留下的记录）',
          '这类记录看护**不会**追认重启（避免把用户有意停掉的服务擅自开机）；点「启动」即可恢复',
          svc,
        );
      } else {
        pushReason(buckets, 'stuck', '已退出，看护未能拉起', '看护已尝试但启动失败，原因见该服务日志', svc);
      }
      continue;
    }

    // 注册了、离线、但压根没托管过 —— 面板从来没有它的恢复能力
    if (!svc.online && svc.run.state === 'unmanaged' && svc.startCommand?.trim()) {
      unmanagedOffline.push(svc);
    }
  }

  for (const bucket of buckets.values()) {
    const names = bucket.services.map((s) => s.name);
    items.push({
      id: `svc:${bucket.reason}`,
      level: bucket.reason === 'circuit' ? 'warn' : 'error',
      title:
        names.length === 1
          ? `${names[0]} ${bucket.reasonLabel}`
          : `${names.length} 个服务${bucket.reasonLabel}`,
      detail: `${bucket.hint}。涉及：${preview(names)}`,
      services: names,
      target: { tab: 'services', filter: names[0] },
    });
  }

  if (unmanagedOffline.length > 0) {
    const names = unmanagedOffline.map((s) => s.name);
    items.push({
      id: 'svc:unmanaged-offline',
      level: 'warn',
      title:
        names.length === 1
          ? `${names[0]} 离线，且不是面板启动的（看护管不到它）`
          : `${names.length} 个服务离线，且不是面板启动的（看护管不到它们）`,
      detail: `它们可能是终端手起后挂掉的；用面板「启动」纳管后，崩溃才会被自动恢复。涉及：${preview(names)}`,
      services: names,
      target: { tab: 'services', filter: names[0] },
    });
  }

  // ── 组：只报"整组完全不可用" ──
  // 不逐组报"有几个成员退出"：那个信息已经被上面的服务级清单覆盖，
  // 再按组说一遍就是同一件事的第二个说法（实测第一版就是这样，清单里 6 条是重复的）。
  // 组视角真正独有的信息只有一个：**这个项目现在整个是死的**（没有任何成员在跑）。
  // 判据收紧（实测第一版太宽）：组里"有成员 failed"这件事**已经被上面的服务级条目说过**，
  // 再按组说一遍就是同一件事的第二种说法（清单被重复项撑大，用户就会整份无视）。
  // 组视角真正独有的信息是：**这个项目整体是死的**（没有任何成员在跑）——
  // 而它是否已经被服务级条目覆盖，取决于那些成员各自的原因是否已被列出。
  const covered = new Set<string>();
  for (const b of buckets.values()) for (const s of b.services) covered.add(s.name);
  for (const s of unmanagedOffline) covered.add(s.name);
  const deadGroups = groups.filter(
    (g) =>
      !g.empty &&
      g.runningCount === 0 &&
      g.membersView.some((m) => m.runState === 'failed') &&
      // 只在该组**至少有一个** failed 成员没被服务级条目覆盖时才列（否则纯重复）
      g.membersView.some((m) => m.runState === 'failed' && !covered.has(m.name)),
  );
  if (deadGroups.length > 0) {
    const names = deadGroups.map((g) => g.title || g.name);
    items.push({
      id: 'grp:all-dead',
      level: 'error',
      title:
        names.length === 1
          ? `服务组「${names[0]}」整组不可用（没有任何成员在运行）`
          : `${names.length} 个服务组整组不可用（没有任何成员在运行）`,
      detail: `整组功能现在完全不可用，点进组卡片可一键重起。涉及：${preview(names)}`,
      services: deadGroups.flatMap((g) => g.membersView.filter((m) => m.runState === 'failed').map((m) => m.name)),
      groups: names,
      target: { tab: 'groups', group: deadGroups[0]!.name },
    });
  }

  // 排序：先按级别，再按名字，保证同一份数据每次渲染顺序一致（用户能形成肌肉记忆）
  const rank: Record<AttentionLevel, number> = { error: 0, warn: 1, info: 2 };
  return items.sort((a, b) => rank[a.level] - rank[b.level] || a.title.localeCompare(b.title));
}

/** 各等级计数（总览状态带与 Tab 徽章共用） */
export function countByLevel(items: AttentionItem[]): Record<AttentionLevel, number> {
  return {
    error: items.filter((i) => i.level === 'error').length,
    warn: items.filter((i) => i.level === 'warn').length,
    info: items.filter((i) => i.level === 'info').length,
  };
}

/**
 * 服务的整体健康分层 —— 总览页那条"一眼看清 16 个服务都怎么样"的状态带。
 *
 * 五个桶**互斥且穷尽**（每个服务恰好落一个），这样加起来必然等于注册总数；
 * 否则状态带的数字对不上，用户会怀疑数据。
 */
export interface HealthBreakdown {
  online: number;
  healing: number;
  dead: number;
  idle: number;
  unmanaged: number;
  total: number;
}

export function breakdown(services: ServiceView[]): HealthBreakdown {
  const b: HealthBreakdown = { online: 0, healing: 0, dead: 0, idle: 0, unmanaged: 0, total: services.length };
  for (const s of services) {
    if (s.run.state === 'failed') {
      if (isSelfHealing(s)) b.healing += 1;
      else b.dead += 1;
      continue;
    }
    if (s.run.state === 'unmanaged') {
      // 未托管里再分一层：在线的仍算"在跑"，离线的才是"闲着的"
      if (s.online) b.online += 1;
      else b.unmanaged += 1;
      continue;
    }
    if (s.online && s.run.state === 'running') b.online += 1;
    else b.idle += 1;
  }
  return b;
}

/**
 * 可纳管（配了 workdir + startCommand、但还没被面板启动过）的服务 —— "机会"计数。
 *
 * 与待办清单刻意分开：这不是问题，是"纳管之后它会受看护保护"。
 * 混进清单会让真正需要处理的事被建议淹没。
 */
export function adoptable(services: ServiceView[]): ServiceView[] {
  return services.filter(
    (s) => !s.run.managed && Boolean(s.startCommand?.trim()) && Boolean(s.workdir?.trim()),
  );
}
