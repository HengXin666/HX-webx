import { useCallback, useEffect, useRef, useState } from 'react';
import { markUnauthenticated } from './useAuth';
import type {
  ApiResponse,
  AutostartRunResult,
  AutostartStatus,
  GroupActionResult,
  GroupRequest,
  LaunchResult,
  LogResult,
  OpsEventsResponse,
  OpsWatchdogItem,
  OpsWatchdogResponse,
  PortQueryResult,
  ResourceServiceHistory,
  ResourcesResponse,
  RegisterRequest,
  ServiceGroupView,
  ServiceView,
  ServerInfo,
  StopResult,
  UpdateServiceRequest,
} from '../types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  let body: ApiResponse<T> | null = null;
  try {
    body = (await res.json()) as ApiResponse<T>;
  } catch {
    /* 非 JSON 响应 */
  }
  // 401 = "服务端说我未登录"。这是一个**信号**, 不只是错误:
  // 会话会中途失效(过期/容器重建), 若只在挂载时探一次, 表现就是
  // "面板还开着但点什么都报错"。所以这里广播出去, 由 useAuth 切登录页。
  // 见 hooks/useAuth.ts 文件头。
  if (res.status === 401) {
    markUnauthenticated();
  }
  if (!res.ok || !body?.ok) {
    throw new Error(body?.error ?? `请求失败 (HTTP ${res.status})`);
  }
  return body.data as T;
}

export interface UseServicesResult {
  services: ServiceView[];
  /** 服务组（成组视图用；未配置任何组时是空数组） */
  groups: ServiceGroupView[];
  info: ServerInfo | null;
  /** 自启动状态（实现方式 + 上次编排结果） */
  autostart: AutostartStatus | null;
  /** 运维：看护总览（含通知通道体检），轮询刷新 */
  ops: OpsWatchdogResponse | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  register: (req: RegisterRequest) => Promise<ServiceView>;
  /** 编辑已注册服务（PUT /api/services/:name）；改的是声明，不动进程 */
  update: (name: string, req: UpdateServiceRequest) => Promise<ServiceView>;
  unregister: (name: string) => Promise<void>;
  kill: (name: string, signal: 'SIGTERM' | 'SIGKILL') => Promise<unknown>;
  /** 面板启动（在 workdir 下跑 startCommand） */
  start: (name: string) => Promise<LaunchResult>;
  /** 面板停止（只停面板自己启动的进程组） */
  stop: (name: string, signal?: 'SIGTERM' | 'SIGKILL') => Promise<StopResult>;
  /** 读日志尾巴 */
  logs: (name: string, tail?: number) => Promise<LogResult>;
  queryPort: (port: number) => Promise<PortQueryResult>;
  /** 服务组：注册/更新（同名覆盖） */
  saveGroup: (req: GroupRequest) => Promise<ServiceGroupView>;
  deleteGroup: (name: string) => Promise<void>;
  /** 一键启动整组（按成员顺序串行，逐个等端口就绪） */
  startGroup: (name: string) => Promise<GroupActionResult>;
  /** 一键停止整组（按启动顺序反序停） */
  stopGroup: (name: string) => Promise<GroupActionResult>;
  /** 手动跑一轮自启编排 */
  runAutostart: () => Promise<AutostartRunResult>;
  /** 运维：读事件流（day 给了就从磁盘读那一天） */
  fetchEvents: (opts?: { limit?: number; level?: string; service?: string; day?: string }) => Promise<OpsEventsResponse>;
  /** 运维：开关某个服务的崩溃看护 */
  toggleWatchdog: (name: string, enabled: boolean) => Promise<{ item: OpsWatchdogItem }>;
  /** 运维：手动巡检一轮（立即检查有没有崩的） */
  runWatchdog: () => Promise<{ acted: number }>;
  /** 运维：发一条测试通知 */
  testNotify: () => Promise<{ ok: boolean; source?: string }>;
  /** 资源：当前值 + 系统曲线 + 逐服务表 (资源页自己按采样间隔轮询) */
  resources: ResourcesResponse | null;
  fetchResources: () => Promise<ResourcesResponse>;
  /** 资源：某个服务的时间序列 */
  fetchServiceResources: (name: string) => Promise<ResourceServiceHistory>;
  /** 资源：立即采一轮 */
  sampleResources: () => Promise<void>;
  /** 资源：清空历史 */
  resetResources: () => Promise<void>;
}

export function useServices(): UseServicesResult {
  const [services, setServices] = useState<ServiceView[]>([]);
  const [groups, setGroups] = useState<ServiceGroupView[]>([]);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [autostart, setAutostart] = useState<AutostartStatus | null>(null);
  const [ops, setOps] = useState<OpsWatchdogResponse | null>(null);
  const [resources, setResources] = useState<ResourcesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [svc, groupData, infoData, autoData, opsData] = await Promise.all([
        request<ServiceView[]>('/api/services'),
        request<ServiceGroupView[]>('/api/groups'),
        request<ServerInfo>('/api/info'),
        // 自启动是可选能力：老服务端 / 未启用时不该把整个面板打成错误态
        request<AutostartStatus>('/api/autostart').catch(() => null),
        // 运维同理（老服务端没有 /api/ops/*）
        request<OpsWatchdogResponse>('/api/ops/watchdog').catch(() => null),
      ]);
      setServices(svc);
      setGroups(groupData);
      setInfo(infoData);
      setAutostart(autoData);
      setOps(opsData);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  // 自动轮询：3 秒刷新在线状态
  useEffect(() => {
    void refresh();
    timerRef.current = setInterval(() => void refresh(), 3000);
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [refresh]);

  const register = useCallback(async (req: RegisterRequest) => {
    const created = await request<ServiceView>('/api/services', {
      method: 'POST',
      body: JSON.stringify(req),
    });
    await refresh();
    return created;
  }, [refresh]);

  /**
   * 编辑注册项。
   *
   * 为什么走 PUT 而不是复用 POST /services：POST 的名字在请求体里，
   * 前端一旦拼错名字就会**新建一个服务**而不是报错 —— 编辑场景下这是最坏的失败方式
   * （用户以为改好了，其实多出一项、旧的还在）。PUT 把名字钉在 URL 上，
   * 改不存在的服务直接 404，不会静默造新项。
   */
  const update = useCallback(
    async (name: string, req: UpdateServiceRequest) => {
      const saved = await request<ServiceView>(`/api/services/${encodeURIComponent(name)}`, {
        method: 'PUT',
        body: JSON.stringify(req),
      });
      await refresh();
      return saved;
    },
    [refresh],
  );

  const unregister = useCallback(async (name: string) => {
    await request<{ removed: boolean }>(`/api/services/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
    await refresh();
  }, [refresh]);

  const kill = useCallback(
    async (name: string, signal: 'SIGTERM' | 'SIGKILL') => {
      const result = await request<unknown>(`/api/services/${encodeURIComponent(name)}/kill`, {
        method: 'POST',
        body: JSON.stringify({ signal }),
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  /** 启动：失败信息里常带多行日志尾巴，原样抛出交给调用方展示 */
  const start = useCallback(
    async (name: string) => {
      const result = await request<LaunchResult>(`/api/services/${encodeURIComponent(name)}/start`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  const stop = useCallback(
    async (name: string, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') => {
      const result = await request<StopResult>(`/api/services/${encodeURIComponent(name)}/stop`, {
        method: 'POST',
        body: JSON.stringify({ signal }),
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  const logs = useCallback(async (name: string, tail = 200) => {
    return request<LogResult>(
      `/api/services/${encodeURIComponent(name)}/logs?tail=${encodeURIComponent(String(tail))}`,
    );
  }, []);

  const queryPort = useCallback(async (port: number) => {
    return request<PortQueryResult>(`/api/ports/${port}`);
  }, []);

  const saveGroup = useCallback(
    async (req: GroupRequest) => {
      const saved = await request<ServiceGroupView>('/api/groups', {
        method: 'POST',
        body: JSON.stringify(req),
      });
      await refresh();
      return saved;
    },
    [refresh],
  );

  const deleteGroup = useCallback(
    async (name: string) => {
      await request<{ removed: boolean }>(`/api/groups/${encodeURIComponent(name)}`, { method: 'DELETE' });
      await refresh();
    },
    [refresh],
  );

  /** 组启动可能串行等好几个成员的端口就绪，这里不设超时，交给服务端自己收尾 */
  const startGroup = useCallback(
    async (name: string) => {
      const result = await request<GroupActionResult>(`/api/groups/${encodeURIComponent(name)}/start`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  const stopGroup = useCallback(
    async (name: string) => {
      const result = await request<GroupActionResult>(`/api/groups/${encodeURIComponent(name)}/stop`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refresh();
      return result;
    },
    [refresh],
  );

  const runAutostart = useCallback(async () => {
    const result = await request<AutostartRunResult>('/api/autostart/run', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await refresh();
    return result;
  }, [refresh]);

  /**
   * 事件流不走 refresh 那套轮询：它会按当前筛选条件单独拉，且刷新频率由运维页自己定
   * （事件页每 5s、而面板其余部分 3s —— 两件事的实时性要求不同）。
   */
  const fetchEvents = useCallback(
    async (opts: { limit?: number; level?: string; service?: string; day?: string } = {}) => {
      const qs = new URLSearchParams();
      if (opts.limit) qs.set('limit', String(opts.limit));
      if (opts.level) qs.set('level', opts.level);
      if (opts.service) qs.set('service', opts.service);
      if (opts.day) qs.set('day', opts.day);
      const q = qs.toString();
      return request<OpsEventsResponse>(`/api/ops/events${q ? `?${q}` : ''}`);
    },
    [],
  );

  const toggleWatchdog = useCallback(
    async (name: string, enabled: boolean) => {
      const result = await request<{ item: OpsWatchdogItem }>(
        `/api/ops/watchdog/${encodeURIComponent(name)}`,
        { method: 'POST', body: JSON.stringify({ enabled }) },
      );
      await refresh();
      return result;
    },
    [refresh],
  );

  const runWatchdog = useCallback(async () => {
    const result = await request<{ acted: number }>('/api/ops/watchdog/tick', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    await refresh();
    return result;
  }, [refresh]);

  const testNotify = useCallback(async () => {
    return request<{ ok: boolean; source?: string }>('/api/ops/notify/test', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }, []);

  /**
   * 资源数据走**自己的节奏**, 不进 refresh 的 3s 全家桶.
   *
   * 资源页只在打开时轮询; 折进 refresh 会让每一屏都每 3s 拉一份几百点的曲线
   * (1200 个样本 x 两条线), 而那些屏根本不画图.
   */
  const fetchResources = useCallback(async () => {
    const data = await request<ResourcesResponse>('/api/ops/resources');
    setResources(data);
    return data;
  }, []);

  const fetchServiceResources = useCallback(async (name: string) => {
    return request<ResourceServiceHistory>(`/api/ops/resources/${encodeURIComponent(name)}`);
  }, []);

  const sampleResources = useCallback(async () => {
    await request<unknown>('/api/ops/resources/tick', { method: 'POST', body: JSON.stringify({}) });
    await fetchResources();
  }, [fetchResources]);

  const resetResources = useCallback(async () => {
    await request<unknown>('/api/ops/resources/reset', { method: 'POST', body: JSON.stringify({}) });
    await fetchResources();
  }, [fetchResources]);

  return {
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
    resources,
    fetchResources,
    fetchServiceResources,
    sampleResources,
    resetResources,
  };
}
