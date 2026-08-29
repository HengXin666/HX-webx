import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiResponse, PortQueryResult, RegisterRequest, ServiceView, ServerInfo } from '../types';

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

  const queryPort = useCallback(async (port: number) => {
    return request<PortQueryResult>(`/api/ports/${port}`);
  }, []);

  return { services, info, loading, error, refresh, register, unregister, kill, queryPort };
}
