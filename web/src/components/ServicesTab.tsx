import { useMemo } from 'react';
import type { GroupActionItem, ServiceView } from '../types';
import { ServiceCard } from './ServiceCard';

/**
 * 「全部服务」Tab —— 平铺所有已注册服务的卡片网格。
 *
 * 抽出来的判据是**这一屏自成一体**：它只依赖「服务列表 + 一批回调」，
 * 不需要页面级的任何状态。留在 `App.tsx` 里时，读这段要先跳过上面两百行的动作定义，
 * 而它在页面上本来就只是一个 Tab 的内容。
 *
 * 为什么把 `onToggleWatchdog` 的**回调判据**放在这里而不是卡片里：
 * 卡片只负责"有没有看护可切"（`respawn` 存在与否），切了之后怎么提示由本层决定 ——
 * 这样服务卡在任何使用场景下都只做展示，不自己弹 toast。
 */
export function ServicesTab({
  services,
  loading,
  error,
  filter,
  origin,
  startingName,
  onOpen,
  onCopyText,
  onStart,
  onStop,
  onOpenLogs,
  onUnregister,
  onTerminate,
  onKill,
  onToggleWatchdog,
  onRegisterFirst,
  onRetry,
}: {
  services: ServiceView[];
  loading: boolean;
  error: string | null;
  filter: string;
  origin: string;
  startingName: string | null;
  onOpen: (url: string) => void;
  onCopyText: (text: string, label?: string) => void;
  onStart: (name: string) => void;
  onStop: (name: string) => void;
  onOpenLogs: (name: string) => void;
  onUnregister: (name: string) => void;
  onTerminate: (name: string) => void;
  onKill: (name: string) => void;
  /** 开关看护；undefined 表示没有托管记录（卡片此时不渲染开关） */
  onToggleWatchdog: (name: string, enabled: boolean) => void;
  onRegisterFirst: () => void;
  onRetry: () => void;
}) {
  /** 关键词过滤（名称 / 描述 / 端口）——判据与分组视图保持同一套字段 */
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.description ?? '').toLowerCase().includes(q) ||
        String(s.port).includes(q),
    );
  }, [services, filter]);

  const empty = !loading && !error && filtered.length === 0;

  return (
    <>
      {empty && (
        <div className="empty-state">
          <div className="empty-title">{services.length === 0 ? '还没有注册任何服务' : '没有匹配的服务'}</div>
          <div className="empty-sub">
            {services.length === 0
              ? '点击右上角「注册服务」，或让 AI 通过 API 注册后自动出现在这里'
              : '换个关键词试试'}
          </div>
          {services.length === 0 ? (
            <button className="btn btn-primary" onClick={onRegisterFirst}>注册第一个服务</button>
          ) : (
            <button className="btn btn-outline" onClick={onRetry}>刷新</button>
          )}
        </div>
      )}

      <div className="card-grid">
        {filtered.map((svc) => {
          const proxyUrl = `${origin}/proxy/${encodeURIComponent(svc.name)}/`;
          return (
            <ServiceCard
              key={svc.name}
              svc={svc}
              proxyUrl={proxyUrl}
              starting={startingName === svc.name}
              onOpen={() => onOpen(proxyUrl)}
              onCopy={() => onCopyText(proxyUrl, '代理地址')}
              onCopyText={(text, label) => onCopyText(text, label)}
              onUnregister={() => onUnregister(svc.name)}
              onTerminate={() => onTerminate(svc.name)}
              onKill={() => onKill(svc.name)}
              onStart={() => onStart(svc.name)}
              onStop={() => onStop(svc.name)}
              onOpenLogs={() => onOpenLogs(svc.name)}
              onToggleWatchdog={
                svc.run.respawn ? (next) => onToggleWatchdog(svc.name, next) : undefined
              }
            />
          );
        })}
      </div>
    </>
  );
}

/** 组的批量动作结果 → 一句给 toast 的话（逐条细节仍摊在详情里） */
export function summarizeGroupAction(action: '启动' | '停止', name: string, items: GroupActionItem[]): {
  kind: 'success' | 'warn';
  title: string;
  detail: string;
} {
  const failed = items.filter((i) => !i.ok);
  return {
    kind: failed.length === 0 ? 'success' : 'warn',
    title:
      failed.length === 0
        ? `${action === '启动' ? '已启动' : '已关闭'} ${name}`
        : `${name} 有 ${failed.length} 个成员${action === '启动' ? '没起来' : '未能停止'}`,
    detail: items.map((i) => `${i.name}: ${i.message}`).join(' | '),
  };
}
