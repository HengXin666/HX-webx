import { useMemo, useState, type ReactNode } from 'react';
import type { ServiceView } from '../types';
import { ServiceIconWithStatus } from './ServiceIcon';
import { RespawnBadge, respawnNeedsAttention } from './RespawnBadge';

interface StatusDotProps {
  online: boolean;
  failCount: number;
}

export function StatusDot({ online, failCount }: StatusDotProps) {
  const cls = online ? 'dot dot-online' : failCount > 0 ? 'dot dot-flaky' : 'dot dot-offline';
  return (
    <span className={cls} title={online ? '在线' : failCount > 0 ? '最近检查失败' : '离线/未知'}>
      <span className="dot-pulse" />
    </span>
  );
}

function fmtTime(ms: number): string {
  if (!ms) return '—';
  const d = new Date(ms);
  return d.toLocaleString('zh-CN', { hour12: false });
}

function fmtUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${secs}s`;
  return `${secs}s`;
}

interface StatProps {
  label: string;
  value: ReactNode;
}

function Stat({ label, value }: StatProps) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

export function Header({
  count,
  onlineCount,
  groupCount,
  autostartCount,
  infoUptime,
}: {
  count: number;
  onlineCount: number;
  /** 已配置的服务组数量（0 时不显示，避免多一个恒为 0 的指标） */
  groupCount?: number;
  /** 已开启开机自启的组数（0 时不显示） */
  autostartCount?: number;
  infoUptime?: number;
}) {
  return (
    <header className="app-header">
      <div className="brand">
        <div className="brand-logo" aria-hidden="true"></div>
        <div>
          <h1 className="brand-name">HX-Webx</h1>
          <p className="brand-sub">本地服务发现中心 · 一键注册 / 启动 / 代理 / 终止</p>
        </div>
      </div>
      <div className="stats">
        <Stat label="已注册服务" value={count} />
        <Stat label="在线" value={onlineCount} />
        {groupCount !== undefined && groupCount > 0 && <Stat label="服务组" value={groupCount} />}
        {autostartCount !== undefined && autostartCount > 0 && <Stat label="开机自启" value={autostartCount} />}
        <Stat label="运行时长" value={infoUptime !== undefined ? fmtUptime(infoUptime) : '—'} />
      </div>
    </header>
  );
}

const SOURCE_LABEL: Record<ServiceView['source'], string> = {
  ai: 'AI',
  manual: '手动',
  cli: 'CLI',
};

/** 面板托管运行态的徽章文案（用户 2026-09-14 新增「启动」时一并引入） */
function runBadge(run: ServiceView['run']): { cls: string; text: string } | null {
  switch (run.state) {
    case 'running':
      return {
        cls: 'badge-running',
        text: run.daemonized ? '运行中(守护)' : `运行中${run.pid ? ` #${run.pid}` : ''}`,
      };
    case 'failed':
      return { cls: 'badge-failed', text: '已退出' };
    case 'stopped':
      return { cls: 'badge-stopped', text: '已停止' };
    default:
      return null; // unmanaged：没托管过就不贴徽章，避免误导
  }
}

export function ServiceCard({
  svc,
  proxyUrl,
  onOpen,
  onCopy,
  onUnregister,
  onTerminate,
  onKill,
  onStart,
  onStop,
  onOpenLogs,
  onCopyText,
  starting,
  onToggleWatchdog,
}: {
  svc: ServiceView;
  proxyUrl: string;
  onOpen: () => void;
  onCopy: () => void;
  onUnregister: () => void;
  onTerminate: () => void;
  onKill: () => void;
  /** 面板启动（★ 用户 2026-09-14） */
  onStart: () => void;
  /** 面板停止（只停面板启动的进程组） */
  onStop: () => void;
  onOpenLogs: () => void;
  /** 复制任意文本 (路径 / 启动命令) */
  onCopyText: (text: string, label: string) => void;
  starting: boolean;
  /**
   * 开关崩溃看护。为 undefined 表示这个服务没有托管记录（手起的）——
   * 那种情况下**不渲染开关**，而不是渲染一个点了没用的按钮：
   * 看护的边界是"只碰面板启动过的服务"，界面上必须能看出这条边界。
   */
  onToggleWatchdog?: (enabled: boolean) => void;
}) {
  const [confirm, setConfirm] = useState<'none' | 'terminate' | 'kill' | 'unregister' | 'stop'>('none');
  const [showLog, setShowLog] = useState(false);

  const origin = `${svc.protocol}://${svc.host}:${svc.port}`;
  const basePath = svc.path && svc.path !== '/' ? svc.path : '';
  const direct = `${origin}${basePath}/`;
  const run = svc.run;
  const badge = runBadge(run);

  const meta = useMemo(() => {
    const m = [
      `健康: ${svc.online ? '在线' : svc.failCount > 0 ? `失败×${svc.failCount}` : '未知'}`,
      `来源: ${SOURCE_LABEL[svc.source]}`,
      `TTL: ${svc.ttlMs > 0 ? fmtTime(svc.updatedAt + svc.ttlMs) : '长期'}`,
      `注册于: ${fmtTime(svc.createdAt)}`,
    ];
    if (run.state === 'running' && run.uptimeSec !== null) m.push(`已运行: ${fmtUptime(run.uptimeSec)}`);
    if (run.note) m.push(run.note);
    if (svc.healthPath) m.push(`健康检查: ${svc.healthPath}`);
    return m;
  }, [svc, run]);

  const confirmBtn = (
    <div className="confirm-row">
      {confirm === 'terminate' && (
        <>
          <span className="confirm-hint">优雅终止 (SIGTERM)？</span>
          <button className="btn btn-sm btn-warn" onClick={onTerminate}>确认终止</button>
        </>
      )}
      {confirm === 'stop' && (
        <>
          <span className="confirm-hint">停止面板启动的进程组？</span>
          <button className="btn btn-sm btn-warn" onClick={onStop}>确认停止</button>
        </>
      )}
      {confirm === 'kill' && (
        <>
          {/* ★ 2026-10-05：把"注册项也没了"写进确认行 —— 这是不可撤销的那一步，
              而"进程被杀"用户本来就预期到了。 */}
          <span className="confirm-hint">强制杀死 (SIGKILL) 并移除注册？</span>
          <button className="btn btn-sm btn-danger" onClick={onKill}>确认杀死</button>
        </>
      )}
      {confirm === 'unregister' && (
        <>
          <span className="confirm-hint">仅从列表移除（不杀进程）？</span>
          <button className="btn btn-sm btn-warn" onClick={onUnregister}>确认移除</button>
        </>
      )}
      <button className="btn btn-sm btn-ghost" onClick={() => setConfirm('none')}>取消</button>
    </div>
  );

  return (
    <article
      className={`card ${svc.online ? '' : 'card-offline'} ${
        respawnNeedsAttention(run.respawn) ? 'card-alert' : ''
      }`}
    >
      <div className="card-head">
        <div className="card-title-row">
          {/* 图标 + 右下角状态点：一眼看清"这是谁、在不在"（用户 2026-09-14） */}
          <ServiceIconWithStatus svc={svc} />
          <h3 className="card-title" title={svc.name}>{svc.name}</h3>
          <span className={`badge badge-${svc.source}`}>{SOURCE_LABEL[svc.source]}</span>
          {badge && <span className={`badge ${badge.cls}`} title={run.note ?? ''}>{badge.text}</span>}
          {/* 崩溃看护：崩了会不会被自动拉起来（用户 2026-10-04） */}
          <RespawnBadge state={run.respawn} />
          {/* 基建级：这台的看护永不放弃 —— 让人一眼看出"它躺着我也会一直拉"（★ 2026-10-05） */}
          {svc.critical && (
            <span className="badge badge-critical" title="基建级服务：连崩也不会自动停用看护，改为退避重试直到回来">
              基建
            </span>
          )}
          {svc.ttlMs > 0 && <span className="badge badge-ttl">TTL</span>}
          {/* 所属服务组（派生字段）：一眼看出这个服务是哪个项目的一部分 */}
          {(svc.groups ?? []).map((g) => (
            <span key={g} className="badge badge-group" title={`属于服务组 ${g}`}>
              {g}
            </span>
          ))}
        </div>
        <div className="card-actions">
          <button className="btn btn-sm btn-ghost" title="打开直连地址" onClick={onOpen}>打开</button>
          <button className="btn btn-sm btn-ghost" title="复制代理地址" onClick={onCopy}>复制</button>
        </div>
      </div>

      <div className="card-body">
        {svc.description && <p className="card-desc">{svc.description}</p>}
        <div className="endpoints">
          <div className="endpoint">
            <span className="endpoint-label">直连</span>
            <code className="endpoint-url" title={direct}>{direct}</code>
          </div>
          <div className="endpoint">
            <span className="endpoint-label">代理</span>
            <code className="endpoint-url" title={proxyUrl}>{proxyUrl}</code>
          </div>
        </div>
        {/* ★ 项目路径 + 启动命令 (用户 2026-09-13): 一键 VSCode 打开 / 复制
            ★ 用户 2026-09-14: 现在还能直接在面板「启动」，不用切终端 */}
        {(svc.workdir || svc.startCommand) && (
          <div className="devinfo">
            {svc.workdir && (
              <div className="devinfo-row">
                <span className="endpoint-label">路径</span>
                <code className="devinfo-path" title={svc.workdir}>{svc.workdir}</code>
                <button
                  className="btn btn-xs btn-primary"
                  title="用 VSCode 打开该目录"
                  onClick={() => window.open(`vscode://file${svc.workdir}`, '_blank')}
                >VSCode</button>
                <button className="btn btn-xs btn-ghost" title="复制绝对路径"
                  onClick={() => onCopyText(svc.workdir as string, '路径')}>复制</button>
              </div>
            )}
            {svc.startCommand && (
              <div className="devinfo-row">
                <span className="endpoint-label">启动</span>
                <code className="devinfo-path" title={svc.startCommand}>{svc.startCommand}</code>
                <button className="btn btn-xs btn-ghost" title="复制启动命令"
                  onClick={() => onCopyText(svc.startCommand as string, '启动命令')}>复制</button>
                {(svc.workdir || svc.startCommand) && (
                  <button className="btn btn-xs btn-ghost" title="复制「cd 到目录并启动」的完整命令"
                    onClick={() => onCopyText(
                      `cd ${svc.workdir ?? '.'} && ${svc.startCommand}`, '完整命令')}>复制完整</button>
                )}
              </div>
            )}
          </div>
        )}

        <div className="meta-list">
          {meta.map((m, i) => (
            <span key={i} className="meta-item">{m}</span>
          ))}
        </div>

        {/* 启动失败/已退出时，直接把日志尾巴摊开，省得再点一次日志按钮 */}
        {run.state === 'failed' && run.recentLog.trim() && (
          <div className="log-inline-wrap">
            <button className="btn btn-xs btn-ghost" onClick={() => setShowLog((v) => !v)}>
              {showLog ? '收起日志' : '查看退出日志'}
            </button>
            {showLog && <pre className="log-inline">{run.recentLog.trim()}</pre>}
          </div>
        )}
      </div>

      <div className="card-foot">
        {confirm !== 'none' ? (
          confirmBtn
        ) : (
          <>
            <div className="card-foot-run">
              <button
                className="btn btn-sm btn-primary"
                title={run.canStart ? '在项目路径下执行启动命令' : run.startBlockedReason}
                disabled={!run.canStart || starting}
                onClick={onStart}
              >
                {starting ? '启动中…' : '启动'}
              </button>
              <button
                className="btn btn-sm btn-outline"
                title={run.canStop ? '停止面板启动的进程组' : run.stopBlockedReason}
                disabled={!run.canStop}
                onClick={() => setConfirm('stop')}
              >停止</button>
              <button className="btn btn-sm btn-outline" onClick={onOpenLogs} title="查看该服务的日志">日志</button>
              {/* 看护开关：只对面板托管过的服务出现（没托管就没有"自动拉起"可言） */}
              {onToggleWatchdog && run.respawn && (
                <button
                  className={`btn btn-sm ${run.respawn.enabled ? 'btn-outline' : 'btn-ghost'}`}
                  title={
                    run.respawn.enabled
                      ? '看护已开：异常退出会自动重启，1 分钟内连崩 3 次则熔断'
                      : '看护已关：崩溃不会被自动拉起'
                  }
                  onClick={() => onToggleWatchdog(!run.respawn!.enabled)}
                >
                  {run.respawn.enabled ? '看护开' : '看护关'}
                </button>
              )}
            </div>
            <div className="card-foot-manage">
              <button className="btn btn-sm btn-outline" onClick={() => setConfirm('unregister')}>移除</button>
              <button className="btn btn-sm btn-outline" onClick={() => setConfirm('terminate')}>终止</button>
              <button className="btn btn-sm btn-danger-outline" onClick={() => setConfirm('kill')}>杀死</button>
            </div>
          </>
        )}
      </div>
    </article>
  );
}
