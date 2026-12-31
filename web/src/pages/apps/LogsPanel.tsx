// Logs docked beside the grid, not over it: the tiles stay usable while it is open. Follows the tail unless scrolled up
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@hx/ui/ui/button';
import { cn } from '@hx/ui/utils';
import { ArrowDownToLine, X } from 'lucide-react';
import type { AppLogs, AppView } from '../../appTypes';
import { useResource } from '../../data/store';
import { appStateView } from '../../domain/appState';
import { StatusBadge } from '../../ui/kit';
import { AppIcon } from './AppTile';

const LINES = 400;

/** short-iso journal line: 2027-01-01T00:12:00+0800 host ident[pid]: message; the panel header already names the unit */
function splitLine(line: string): [string, string] {
  const m = /^(\S+)\s+\S+\s+(?:[^\s:]+(?:\[\d+\])?:\s)?(.*)$/.exec(line);
  if (!m) return ['', line];
  const t = m[1]!.replace(/^\d{4}-\d{2}-\d{2}T/, '').replace(/[+-]\d{2}:?\d{2}$/, '');
  return [t, m[2]!];
}

export function LogsPanel({ app, onClose }: { app: AppView; onClose: () => void }) {
  const logs = useResource<AppLogs>(`appLogs/${app.id}?lines=${LINES}`, 2000);
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const lines = logs.data?.lines ?? [];

  useLayoutEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines.length, follow, app.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !(e.target instanceof HTMLInputElement) && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const onScroll = () => {
    const el = box.current;
    if (el) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24);
  };

  return (
    <aside
      aria-label={`${app.title} 的日志`}
      className="flex h-[calc(100svh-12rem)] min-h-80 flex-col overflow-hidden rounded-xl border bg-card motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-4 motion-safe:duration-200 lg:sticky lg:top-20"
    >
      <header className="flex items-center gap-3 border-b px-3 py-2.5">
        <AppIcon app={app} size="sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{app.title}</div>
          <div className="truncate font-mono text-[11px] text-muted-foreground">{(logs.data?.units ?? app.units).join(' ') || '—'}</div>
        </div>
        <StatusBadge view={appStateView(app)} live={app.state === 'running'} />
        <Button variant="ghost" size="icon-sm" aria-label="关闭日志 (Esc)" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div ref={box} onScroll={onScroll} className="relative flex-1 overflow-auto bg-muted/30 px-3 py-2 font-mono text-xs leading-5">
        {logs.loading ? (
          <div className="text-muted-foreground">读取 journald…</div>
        ) : logs.error && lines.length === 0 ? (
          <div className="text-destructive">{logs.error}</div>
        ) : lines.length === 0 ? (
          <div className="text-muted-foreground">journald 里还没有这个程序的输出</div>
        ) : (
          lines.map((l, i) => {
            const [t, msg] = splitLine(l);
            return (
              <div key={i} className="flex gap-2 whitespace-pre-wrap break-all">
                <span className="shrink-0 text-muted-foreground/70 tabular-nums">{t}</span>
                <span className={cn(/\b(error|fatal|panic|failed)\b/i.test(msg) && 'text-destructive')}>{msg}</span>
              </div>
            );
          })
        )}
      </div>
      {!follow && (
        <div className="border-t px-3 py-1.5">
          <Button variant="ghost" size="xs" onClick={() => setFollow(true)}>
            <ArrowDownToLine /> 回到最新
          </Button>
        </div>
      )}
    </aside>
  );
}
