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

// GET with If-None-Match; null on 304 so the caller keeps what it has
export async function getIfChanged<T>(url: string, etag: string | null): Promise<{ data: T; etag: string | null } | null> {
  const res = await fetch(url, { headers: etag ? { 'If-None-Match': etag } : {} });
  if (res.status === 304) return null;
  if (res.status === 401) for (const l of unauthListeners) l();
  const body = (await res.json().catch(() => null)) as ApiResponse<T> | null;
  if (!res.ok || !body?.ok) throw new Error(body?.error ?? `请求失败 (HTTP ${res.status})`);
  return { data: body.data as T, etag: res.headers.get('ETag') };
}

// Keeps data on a failed status: some endpoints (redeploy, channel test) answer 502 with the step results in data
export async function sendKeepingData<T>(method: 'POST' | 'PUT', url: string, body?: unknown): Promise<{ ok: boolean; data?: T; error?: string }> {
  const res = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.status === 401) for (const l of unauthListeners) l();
  const parsed = (await res.json().catch(() => null)) as ApiResponse<T> | null;
  const ok = res.ok && Boolean(parsed?.ok);
  return { ok, data: parsed?.data, error: ok ? undefined : (parsed?.error ?? `请求失败 (HTTP ${res.status})`) };
}

export const send = <T>(method: 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
  request<T>(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });

export const enc = encodeURIComponent;
