import { useState } from 'react';
import type { PortQueryResult } from '../types';
import { ServiceIcon } from './ServiceIcon';

export function PortCheckPanel({
  onQuery,
}: {
  onQuery: (port: number) => Promise<PortQueryResult>;
}) {
  const [port, setPort] = useState('');
  const [result, setResult] = useState<PortQueryResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const query = async () => {
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setError('请输入 1-65535 的端口');
      setResult(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setResult(await onQuery(p));
    } catch (e) {
      setError((e as Error).message);
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="panel port-panel">
      <div className="panel-head">
        <h2 className="panel-title">端口占用查询</h2>
        <p className="panel-sub">AI 注册前先来这里查一下，避免端口冲突；也可以排查某个端口被谁占了</p>
      </div>
      <div className="port-query-row">
        <input
          className="port-input"
          value={port}
          onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
          placeholder="输入端口号，例如 8080"
          inputMode="numeric"
          onKeyDown={(e) => {
            if (e.key === 'Enter') void query();
          }}
        />
        <button className="btn btn-primary" onClick={query} disabled={busy || !port}>
          {busy ? '查询中…' : '查询'}
        </button>
      </div>
      {error && <div className="form-error">{error}</div>}
      {result && (
        <div className={`port-result ${result.used ? 'port-used' : 'port-free'}`}>
          <div className="port-result-title">
            {result.used ? `⚠ 端口 ${result.port} 已被占用` : `✓ 端口 ${result.port} 空闲`}
          </div>
          {result.services.length > 0 && (
            <ul className="port-occupants">
              {result.services.map((s) => (
                <li key={s.name}>
                  <ServiceIcon svc={s} size={20} />
                  <span className="occ-name">{s.name}</span>
                  <code>{s.protocol}://{s.host}:{s.port}{s.path ?? ''}</code>
                  <span className={`occ-state ${s.online ? 'occ-online' : 'occ-offline'}`}>
                    {s.online ? '在线' : '离线'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {result.processes.length > 0 && (
            <ul className="port-occupants">
              {result.processes.map((p, i) => (
                <li key={i}>
                  <span className="occ-pid">PID {p.pid}</span>
                  <code className="occ-cmd">{p.command}</code>
                </li>
              ))}
            </ul>
          )}
          {result.used && result.services.length === 0 && result.processes.length === 0 && (
            <p className="port-free-hint">端口被占用但未在注册表/进程列表中找到详情</p>
          )}
        </div>
      )}
    </section>
  );
}
