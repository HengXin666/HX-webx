import { useCallback, useEffect, useState } from 'react';

/**
 * 认证状态。本地统一认证中心 (用户 2026-10-05) 的前端一侧。
 *
 * ## 为什么在**任何**请求 401 时都要切到登录页, 而不是只在初次探测
 *
 * 会话会中途失效 (过期 / 服务端重建容器后密钥轮换 / 用户点了登出)。
 * 只在挂载时探一次的话, 表现是"面板还开着, 但点什么都报错" ——
 * 用户会以为服务坏了。所以 401 是**信号**: 无论来自哪个请求, 都切登录页。
 *
 * 识别方式是模块级的: `request()` 在 401 时调用 `markUnauthenticated()`,
 * 由本 hook 订阅。比"每个调用点各自处理 401"可靠 —— 后者只要漏一处,
 * 那一处就会把 401 显示成普通错误。
 */

type Listener = () => void;
const listeners = new Set<Listener>();

/** 供 fetch 层调用: 观察到"服务端说我未登录" */
export function markUnauthenticated(): void {
  for (const l of listeners) l();
}

export interface AuthState {
  /** null = 还在探测中 (此时先不渲染面板, 避免闪一下空数据) */
  authenticated: boolean | null;
  username: string | null;
  /** 是否"本机免登录"状态 —— 此时不显示"退出登录"(退出对回环无效) */
  local: boolean;
}

export interface UseAuthResult extends AuthState {
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

export function useAuth(): UseAuthResult {
  const [state, setState] = useState<AuthState>({ authenticated: null, username: null, local: false });

  const probe = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status');
      const body = (await res.json()) as {
        ok: boolean;
        data?: { authenticated: boolean; username: string | null; local?: boolean };
      };
      if (body.ok && body.data) {
        setState({
          authenticated: body.data.authenticated,
          username: body.data.username,
          local: Boolean(body.data.local),
        });
      } else {
        setState({ authenticated: false, username: null, local: false });
      }
    } catch {
      // 服务端不可达: 不武断判"未登录" —— 交给上层显示连接错误
      setState({ authenticated: null, username: null, local: false });
    }
  }, []);

  useEffect(() => {
    void probe();
    const l: Listener = () => {
      // 收到 401 信号: 只要当前认为是已登录, 就翻成未登录。
      // 本机免登录状态下不会收到 401(服务端放行), 所以这里不必特别处理 local。
      setState((prev) =>
        prev.authenticated === true ? { authenticated: false, username: null, local: false } : prev,
      );
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, [probe]);

  const login = useCallback(async (username: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const body = (await res.json().catch(() => null)) as
      | { ok: boolean; error?: string; data?: { username: string } }
      | null;
    if (!res.ok || !body?.ok) {
      throw new Error(body?.error ?? `登录失败 (HTTP ${res.status})`);
    }
    setState({ authenticated: true, username: body.data?.username ?? username, local: false });
  }, []);

  const logout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setState({ authenticated: false, username: null, local: false });
  }, []);

  return { ...state, login, logout };
}
