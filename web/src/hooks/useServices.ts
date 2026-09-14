import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiResponse,
  LaunchResult,
  LogResult,
  PortQueryResult,
  RegisterRequest,
  ServiceView,
  ServerInfo,
  StopResult,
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
  if (!res.ok || !body?.ok) {
    throw new Error(body?.error ?? `请求失败 (HTTP ${res.status})`);
  }
  return body.data as T;
}

export interface UseServicesResult {
  services: ServiceView[];
  info: ServerInfo | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  register: (req: RegisterRequest) => Promise<ServiceView>;
  unregister: (name: string) => Promise<void>;
  kill: (name: string, signal: 'SIGTERM' | 'SIGKILL') => Promise<unknown>;
  /** 面板启动（在 workdir 下跑 startCommand） */
  start: (name: string) => Promise<LaunchResult>;
  /** 面板停止（只停面板自己启动的进程组） */
  stop: (name: string, signal?: 'SIGTERM' | 'SIGKILL') => Promise<StopResult>;
  /** 读日志尾巴 */
  logs: (name: string, tail?: number) => Promise<LogResult>;
  queryPort: (port: number) => Promise<PortQueryResult>;
}

export function useServices(): UseServicesResult {
  const [services, setServices] = useState<ServiceView[]>([]);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [svc, infoData] = await Promise.all([
        request<ServiceView[]>('/api/services'),
        request<ServerInfo>('/api/info'),
      ]);
      setServices(svc);
      setInfo(infoData);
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

  return { services, info, loading, error, refresh, register, unregister, kill, start, stop, logs, queryPort };
}
