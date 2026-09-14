import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogResult, ServiceView } from '../types';

const POLL_MS = 3000;

/**
 * 日志弹窗 —— 面板托管服务的 stdout/stderr（落盘 data/logs/<name>.log）。
 *
 * 为什么不做「在线实时流」：日志进程在宿主侧（nsenter 起的），
 * 用轮询读 tail 已经够用，且不需要在服务端维护长连接与文件 watcher。
 * 服务端重启/进程停止不影响它：文件还在，就能看历史。
 */
export function LogModal({
  svc,
  onClose,
  onFetch,
}: {
  svc: ServiceView;
  onClose: () => void;
  onFetch: (name: string, tail?: number) => Promise<LogResult>;
}) {
  const [data, setData] = useState<LogResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const bodyRef = useRef<HTMLPreElement | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await onFetch(svc.name, 400));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [onFetch, svc.name]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(t);
  }, [load]);

  // 新内容进来时贴底（用户手动往上翻就自动停掉跟随）
  useEffect(() => {
    if (!autoScroll || !bodyRef.current) return;
    bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [data, autoScroll]);

  const lines = data?.content ? data.content.split('\n').length : 0;

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal log-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>
            日志 · <span className="log-svc">{svc.name}</span>
          </h2>
          <button className="btn btn-ghost" onClick={onClose} aria-label="关闭">✕</button>
        </div>

        <div className="log-meta">
          <span className={`badge badge-${svc.run.state === 'running' ? 'running' : 'stopped'}`}>
            {svc.run.state === 'running' ? '运行中' : '已停止'}
          </span>
          {svc.run.pid !== null && <span className="meta-item">PID {svc.run.pid}</span>}
          <span className="meta-item">来源: {data?.logFile ?? svc.run.logFile ?? '—'}</span>
          {data && <span className="meta-item">{(data.size / 1024).toFixed(1)} KB · {lines} 行</span>}
          {data?.truncated && <span className="meta-item log-truncated">仅显示末尾部分</span>}
          <label className="log-follow">
            <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
            跟随最新
          </label>
          <button className="btn btn-xs btn-outline" onClick={() => void load()}>刷新</button>
        </div>

        {error && <div className="form-error">{error}</div>}

        <pre className="log-view" ref={bodyRef}>
          {data?.content?.trim()
            ? data.content
            : data?.exists
              ? '（日志为空）'
              : '（还没有日志 — 该服务可能从未被面板启动过）'}
        </pre>

        <div className="modal-foot">
          <span className="log-hint">每 {POLL_MS / 1000}s 自动刷新 · 显示末尾 400 行</span>
          <button className="btn btn-primary" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
