import { useMemo, useState, type ReactNode } from 'react';
import type { ServiceView } from '../types';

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
  infoUptime,
}: {
  count: number;
  onlineCount: number;
  infoUptime?: number;
}) {
  return (
    <header className="app-header">
      <div className="brand">
        <div className="brand-logo" aria-hidden="true"></div>
        <div>
          <h1 className="brand-name">HX-Webx</h1>
          <p className="brand-sub">本地服务发现中心 · 一键注册 / 代理 / 终止</p>
        </div>
      </div>
      <div className="stats">
        <Stat label="已注册服务" value={count} />
        <Stat label="在线" value={onlineCount} />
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

export function ServiceCard({
  svc,
  proxyUrl,
  onOpen,
  onCopy,
  onUnregister,
  onTerminate,
  onKill,
  onCopyText,
}: {
  svc: ServiceView;
  proxyUrl: string;
  onOpen: () => void;
  onCopy: () => void;
  onUnregister: () => void;
  onTerminate: () => void;
  onKill: () => void;
  /** 复制任意文本 (路径 / 启动命令) */
  onCopyText: (text: string, label: string) => void;
}) {
  const [confirm, setConfirm] = useState<'none' | 'terminate' | 'kill' | 'unregister'>('none');

  const origin = `${svc.protocol}://${svc.host}:${svc.port}`;
  const basePath = svc.path && svc.path !== '/' ? svc.path : '';
  const direct = `${origin}${basePath}/`;

  const meta = useMemo(() => {
    const m = [
      `PID 状态: ${svc.online ? '在线' : svc.failCount > 0 ? `失败×${svc.failCount}` : '未知'}`,
      `来源: ${SOURCE_LABEL[svc.source]}`,
      `TTL: ${svc.ttlMs > 0 ? fmtTime(svc.updatedAt + svc.ttlMs) : '长期'}`,
      `注册于: ${fmtTime(svc.createdAt)}`,
    ];
    if (svc.healthPath) m.push(`健康检查: ${svc.healthPath}`);
    return m;
  }, [svc]);

  const confirmBtn = (
    <div className="confirm-row">
      {confirm === 'terminate' && (
        <>
          <span className="confirm-hint">优雅终止 (SIGTERM)？</span>
          <button className="btn btn-sm btn-warn" onClick={onTerminate}>确认终止</button>
        </>
      )}
      {confirm === 'kill' && (
        <>
          <span className="confirm-hint">强制杀死 (SIGKILL) 并移除？</span>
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
    <article className={`card ${svc.online ? '' : 'card-offline'}`}>
      <div className="card-head">
        <div className="card-title-row">
          <StatusDot online={svc.online} failCount={svc.failCount} />
          <h3 className="card-title" title={svc.name}>{svc.name}</h3>
          <span className={`badge badge-${svc.source}`}>{SOURCE_LABEL[svc.source]}</span>
          {svc.ttlMs > 0 && <span className="badge badge-ttl">TTL</span>}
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
        {/* ★ 项目路径 + 启动命令 (用户 2026-09-13): 一键 VSCode 打开 / 复制 */}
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
      </div>

      <div className="card-foot">
        {confirm !== 'none' ? (
          confirmBtn
        ) : (
          <>
            <button className="btn btn-sm btn-outline" onClick={() => setConfirm('unregister')}>移除</button>
            <button className="btn btn-sm btn-outline" onClick={() => setConfirm('terminate')}>终止</button>
            <button className="btn btn-sm btn-danger-outline" onClick={() => setConfirm('kill')}>杀死</button>
          </>
        )}
      </div>
    </article>
  );
}
