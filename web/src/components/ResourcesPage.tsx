import { useCallback, useState } from 'react';
import { ResourcesTab } from './ResourcesTab';
import type { ResourceServiceHistory, ResourcesResponse } from '../types';

/**
 * 资源页的容器 —— 承载"选中服务"与"加载/错误"这两组页面级状态.
 *
 * ## 为什么这里必须用 useCallback (2026-10-28 实测修)
 *
 * 上一版把 onRefresh 写成内联箭头函数, 于是每次渲染都是**新的函数标识**;
 * ResourcesTab 里的 `useEffect(..., [onRefresh, intervalMs])` 因此每次都重新订阅,
 * 而它在 effect 里又同步调用了 `setLoading(true)` —— 渲染 -> effect -> setState ->
 * 渲染, 无限自激. 实测数据: 打开页面 6 秒内发出 **508 次** `/api/ops/resources`,
 * 主线程占用 **99.3%** (其中 script 86%), 也就是用户看到的"一进页面 CPU 就 80%".
 *
 * 两个修法缺一不可:
 *  1. 回调用 useCallback 稳定引用 (本文件);
 *  2. 轮询的 loading 只反映**首屏**, 不再每轮 setLoading (setLoading 是 loop 的燃料).
 *
 * 判据: 打开页面稳定后每秒请求数应约为 1/3, 而不是几十次.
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

  const refresh = useCallback(async () => {
    try {
      await fetchResources();
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [fetchResources]);

  const handleRefresh = useCallback(async () => {
    setLoading(true);
    try {
      await refresh();
    } finally {
      setLoading(false);
    }
  }, [refresh]);

  const handleReset = useCallback(async () => {
    await resetResources();
    setHistory(null);
  }, [resetResources]);

  const handleSelect = useCallback(
    async (name: string) => {
      const next = await fetchServiceResources(name);
      setHistory(next);
      return next;
    },
    [fetchServiceResources],
  );

  return (
    <ResourcesTab
      data={data}
      loading={loading}
      error={error}
      onRefresh={refresh}
      onRetry={handleRefresh}
      onSample={sampleResources}
      onReset={handleReset}
      onSelectService={handleSelect}
      history={history}
      onOpenServiceLogs={onOpenServiceLogs}
    />
  );
}
