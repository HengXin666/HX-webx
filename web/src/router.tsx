import { useEffect, useMemo, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react';
import { parsePath, pathOf, type Query, type Route } from './route';

const listeners = new Set<() => void>();
let current = window.location.pathname + window.location.search;

function emit(): void {
  current = window.location.pathname + window.location.search;
  for (const l of listeners) l();
}

window.addEventListener('popstate', emit);

export function navigate(to: string, opts?: { replace?: boolean }): void {
  if (to === window.location.pathname + window.location.search) return;
  window.history[opts?.replace ? 'replaceState' : 'pushState'](null, '', to);
  emit();
  if (!opts?.replace) window.scrollTo({ top: 0 });
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useLocation(): { route: Route; query: URLSearchParams; path: string } {
  const loc = useSyncExternalStore(subscribe, () => current);
  const [path, search = ''] = loc.split('?');
  const parsed = useMemo(() => parsePath(path ?? '/'), [path]);
  const query = useMemo(() => new URLSearchParams(search), [search]);

  // Unknown, legacy or incomplete paths are rewritten in place so the bar never shows an address that is not a page
  useEffect(() => {
    if (!parsed.canonical) navigate(pathOf(parsed.route) + (search ? `?${search}` : ''), { replace: true });
  }, [parsed, search]);

  return { route: parsed.route, query, path: path ?? '/' };
}

// Merges a patch into the current query string, read at call time; typing passes replace so each keystroke is not a history entry
export function setQuery(patch: Query, opts?: { replace?: boolean }): void {
  const q = new URLSearchParams(window.location.search);
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null || v === '') q.delete(k);
    else q.set(k, String(v));
  }
  const s = q.toString();
  navigate(window.location.pathname + (s ? `?${s}` : ''), opts);
}

export function useQuery(): [URLSearchParams, typeof setQuery] {
  return [useLocation().query, setQuery];
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; replace?: boolean };

export function Link({ to, replace, onClick, ...rest }: LinkProps) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(to, { replace });
  };
  return <a href={to} onClick={handle} {...rest} />;
}
