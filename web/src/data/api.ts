// HTTP transport: unwraps the {ok, data, error} envelope and reports 401 to the auth gate
import type { ApiResponse } from '../types';

const unauthListeners = new Set<() => void>();

export function onUnauthenticated(l: () => void): () => void {
  unauthListeners.add(l);
  return () => unauthListeners.delete(l);
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...init });
  let body: ApiResponse<T> | null = null;
  try {
    body = (await res.json()) as ApiResponse<T>;
  } catch {
    body = null;
  }
  if (res.status === 401) for (const l of unauthListeners) l();
  if (!res.ok || !body?.ok) throw new Error(body?.error ?? `请求失败 (HTTP ${res.status})`);
  return body.data as T;
}

export const get = <T>(url: string) => request<T>(url);

export const send = <T>(method: 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
  request<T>(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export const enc = encodeURIComponent;
