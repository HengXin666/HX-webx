import { useState } from 'react';
import { ResourcesTab } from './ResourcesTab';
import type { ResourceServiceHistory, ResourcesResponse } from '../types';

/**
 * 资源页的容器 —— 承载"选中服务"与"加载/错误"这两组**页面级**状态.
 *
 * 为什么不在 ResourcesTab 里: 那个组件负责渲染四块数据, 已经 475 行;
 * 而 App.tsx 负责的是"当前在哪一屏". 这两组状态既不属于纯渲染,
 * 也不属于路由, 单独一层最省事 —— 切走再切回来时它会重新挂载,
 * 曲线重新拉一次是符合预期的 (数据本来就是每 3s 变的).
 *
 * 与运维页的分工: 那边是事件流水 (离散动作), 这边是时间序列 (连续数值).
 */
export function ResourcesPage({
  data,
  fetchResources,
  fetchServiceResources,
  sampleResources,
  resetResources,
  onOpenServiceLogs,
}: {
  data: ResourcesResponse | null;
  fetchResources: () => Promise<ResourcesResponse>;
  fetchServiceResources: (name: string) => Promise<ResourceServiceHistory>;
  sampleResources: () => Promise<void>;
  resetResources: () => Promise<void>;
  onOpenServiceLogs: (name: string) => void;
}) {
  const [history, setHistory] = useState<ResourceServiceHistory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <ResourcesTab
      data={data}
      loading={loading}
      error={error}
      onRefresh={async () => {
        setLoading(true);
        try {
          await fetchResources();
          setError(null);
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setLoading(false);
        }
      }}
      onSample={sampleResources}
      onReset={async () => {
        await resetResources();
        setHistory(null);
      }}
      onSelectService={async (name) => {
        const next = await fetchServiceResources(name);
        setHistory(next);
        return next;
      }}
      history={history}
      onOpenServiceLogs={onOpenServiceLogs}
    />
  );
}
