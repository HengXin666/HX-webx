// Session gate: loopback callers are always signed in (local=true), remote callers log in once for every proxied service
import { useCallback, useEffect, useState } from 'react';
import { onUnauthenticated } from './api';

export interface AuthState {
  authenticated: boolean | null;
  username: string | null;
  local: boolean;
}

export function useAuth() {
  const [state, setState] = useState<AuthState>({ authenticated: null, username: null, local: false });

  useEffect(() => {
    let alive = true;
    fetch('/api/auth/status')
      .then((r) => r.json() as Promise<{ ok: boolean; data?: { authenticated: boolean; username: string | null; local?: boolean } }>)
      .then((b) => {
        if (!alive) return;
        setState(
          b.ok && b.data
            ? { authenticated: b.data.authenticated, username: b.data.username, local: Boolean(b.data.local) }
            : { authenticated: false, username: null, local: false },
        );
      })
      .catch(() => alive && setState({ authenticated: null, username: null, local: false }));
    const off = onUnauthenticated(() =>
      setState((prev) => (prev.authenticated ? { authenticated: false, username: null, local: false } : prev)),
    );
    return () => {
      alive = false;
      off();
    };
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const body = (await res.json().catch(() => null)) as { ok: boolean; error?: string; data?: { username: string } } | null;
    if (!res.ok || !body?.ok) throw new Error(body?.error ?? `登录失败 (HTTP ${res.status})`);
    setState({ authenticated: true, username: body.data?.username ?? username, local: false });
  }, []);

  const logout = useCallback(async () => {
    await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setState({ authenticated: false, username: null, local: false });
  }, []);

  return { ...state, login, logout };
}
