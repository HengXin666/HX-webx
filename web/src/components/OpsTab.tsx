import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

  return (
    <div className="ops-tab">
      {/* ---- 概要 + 通知通道 ---- */}
      <section className="panel ops-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">运维总览</h2>
            <p className="panel-sub">
              看护每 {Math.round((ops?.intervalMs ?? 5000) / 1000)}s 巡检一次：服务异常退出会**自动重启**；
              1 分钟内连崩 3 次则**熔断**并暂停重启（冷却后允许一次干净重试），
              短时间内接连熔断则**自动停用看护**并落盘警告。
            </p>
          </div>
          <div className="ops-head-actions">
            <button className="btn btn-sm btn-outline" onClick={() => void doTestNotify()} disabled={notifying}>
              {notifying ? '发送中…' : '发一条测试通知'}
            </button>
            <button className="btn btn-sm btn-outline" onClick={() => void doTick()} disabled={ticking}>
              {ticking ? '巡检中…' : '立即巡检一轮'}
            </button>
          </div>
        </div>

        <div className="ops-stats">
          <div className="ops-stat">
            <div className="ops-stat-value">{stats?.watched ?? 0}</div>
            <div className="ops-stat-label">纳入看护</div>
          </div>
          <div className="ops-stat">
            <div className="ops-stat-value">{stats?.armed ?? 0}</div>
            <div className="ops-stat-label">看护已开</div>
          </div>
          <div className="ops-stat">
            <div className="ops-stat-value">{stats?.restarting ?? 0}</div>
            <div className="ops-stat-label">窗口内有崩溃</div>
          </div>
          <div className="ops-stat ops-stat-warn">
            <div className="ops-stat-value">{stats?.circuitOpen ?? 0}</div>
            <div className="ops-stat-label">熔断冷却中</div>
          </div>
          <div className="ops-stat ops-stat-danger">
            <div className="ops-stat-value">{stats?.disabled ?? 0}</div>
            <div className="ops-stat-label">看护已停用</div>
          </div>
          <div className="ops-stat">
            <div className="ops-stat-value">{stats?.totalAutoRestarts ?? 0}</div>
            <div className="ops-stat-label">累计自动重启</div>
          </div>
        </div>

        {ops && !ops.enabled && (
          <div className="ops-banner ops-banner-warn">
            崩溃看护已被环境变量关闭（HX_WEBX_WATCHDOG=false）——此页只读，不会自动重启任何服务。
          </div>
        )}
        {notify && !notify.available && (
          <div className="ops-banner ops-banner-danger">
            桌面通知不可用：{notify.reason}
            <span className="ops-banner-hint">
              看护仍会照常重启服务，但你不会收到提醒；事件流里会如实记下每次通知失败。
            </span>
          </div>
        )}
        {notify?.available && (
          <div className="ops-banner ops-banner-ok">
            桌面通知通道可用（来源进程 <code>{notify.source}</code>）。崩溃与熔断会直接弹系统通知。
          </div>
        )}
        {feedback && <div className="ops-banner">{feedback}</div>}
      </section>

      {/* ---- 看护逐服务明细 ---- */}
      <section className="panel ops-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">崩溃看护</h2>
            <p className="panel-sub">
              只有**面板启动过**的服务会被看护（手起的服务面板不碰）。
              用户手动「停止」的服务永不回拉 —— 停就是停。
            </p>
          </div>
        </div>
        {items.length === 0 ? (
          <div className="ops-empty">还没有注册任何服务。</div>
        ) : (
          <table className="ops-table">
            <thead>
              <tr>
                <th>服务</th>
                <th>看护</th>
                <th>窗口内崩溃</th>
                <th>累计重启</th>
                <th>状态</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => {
                const rs = respawnOf.get(i.name);
                const cooling = i.circuitOpenUntil !== null && i.circuitOpenUntil > Date.now();
                return (
                  <tr key={i.name} className={i.disabledAt ? 'ops-row-danger' : cooling ? 'ops-row-warn' : ''}>
                    <td>
                      <button className="ops-svc-link" onClick={() => onOpenServiceLogs(i.name)} title="打开该服务的日志">
                        {i.name}
                      </button>
                      {!i.managed && <span className="ops-tag">未托管</span>}
                      {i.managed && !i.configurable && <span className="ops-tag ops-tag-warn">未配启动命令</span>}
                    </td>
                    <td>
                      <label className="as-switch" title={i.managed ? '开关该服务的崩溃看护' : '未托管，无法看护'}>
                        <input
                          type="checkbox"
                          checked={i.enabled}
                          disabled={!i.managed || !i.configurable || busyWatch === i.name}
                          onChange={(e) => void doToggle(i, e.target.checked)}
                        />
                        <span className="as-slider" />
                      </label>
                    </td>
                    <td className={i.crashCountInWindow > 0 ? 'ops-num-warn' : ''}>{i.crashCountInWindow}</td>
                    <td>
                      {i.autoRestarts}
                      {i.lastRestartAt && <span className="ops-sub"> · {fmtClock(i.lastRestartAt)}</span>}
                    </td>
                    <td className="ops-state-cell">
                      {i.disabledAt ? (
                        <span className="ops-state ops-state-danger" title={i.disabledReason}>
                          已停用 · {fmt(i.disabledAt)}
                        </span>
                      ) : cooling ? (
                        <span className="ops-state ops-state-warn">
                          熔断中 · {Math.ceil(((i.circuitOpenUntil ?? 0) - Date.now()) / 1000)}s 后重试
                        </span>
                      ) : rs?.note ? (
                        <span className="ops-state" title={rs.note}>{rs.note}</span>
                      ) : (
                        <span className="ops-state ops-state-idle">正常</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      {/* ---- 事件流 ---- */}
      <section className="panel ops-panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">事件流</h2>
            <p className="panel-sub">
              编排层的动作记录（启动 / 停止 / 崩溃 / 重启 / 熔断 / 通知结果），
              每条都带服务端时间戳，写盘 <code>data/ops/events-YYYY-MM-DD.jsonl</code>。
              服务自己的 stdout 在卡片上的「日志」里。
            </p>
          </div>
          <div className="ops-head-actions">
            <span className="ops-count">{events.length} 条 · {((data?.bytes ?? 0) / 1024).toFixed(1)} KB</span>
          </div>
        </div>

        <div className="ops-filters">
          <select value={level} onChange={(e) => setLevel(e.target.value as '' | OpsEventLevel)}>
            <option value="">全部级别</option>
            <option value="error">错误</option>
            <option value="warn">警告</option>
            <option value="info">信息</option>
          </select>
          <select value={service} onChange={(e) => setService(e.target.value)}>
            <option value="">全部服务</option>
            {eventServices.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
          <select value={day} onChange={(e) => setDay(e.target.value)} title="按天翻历史（从磁盘读）">
            <option value="">内存缓冲（本次运行）</option>
            {(data?.days ?? []).map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <button className="btn btn-xs btn-outline" onClick={() => void load()}>刷新</button>
        </div>

        {err && <div className="form-error">{err}</div>}

        {events.length === 0 ? (
          <div className="ops-empty">没有匹配的事件。服务运行平稳时这里就只有启动记录。</div>
        ) : (
          <ul className="ops-events">
            {[...events].reverse().map((e) => (
              <li
                key={`${e.at}-${e.id}`}
                className={`ops-ev ops-ev-${e.level}`}
                onClick={() => setOpenDetail(openDetail === e.id ? null : e.id)}
              >
                <span className="ops-ev-time">{fmtClock(e.at)}</span>
                <span className={`ops-ev-level ops-ev-level-${e.level}`}>{LEVEL_LABEL[e.level]}</span>
                <span className="ops-ev-cat">{categoryOf(e.type)}</span>
                <span className="ops-ev-msg">{e.message}</span>
                {e.detail && openDetail === e.id && (
                  <pre className="ops-ev-detail">{JSON.stringify(e.detail, null, 2)}</pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
