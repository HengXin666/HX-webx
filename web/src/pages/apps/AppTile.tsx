// One launcher tile: icon with a live status dot, the first action as one click, the rest on hover or focus
import { useState, type KeyboardEvent } from 'react';
import { Avatar, AvatarBadge, AvatarFallback } from '@hx/ui/ui/avatar';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { cn } from '@hx/ui/utils';
import { AppWindow, ExternalLink, Loader2, Pin, Play, RotateCw, ScrollText, Server, Square, Timer } from 'lucide-react';
import type { AppView } from '../../appTypes';
import { appAction, setPinned, type AppAction } from '../../data/appActions';
import { quiet } from '../../data/actions';
import { appStateView, fmtCpu, isBusy, isLive, primaryOf } from '../../domain/appState';
import { fmtBytes, fmtDuration } from '../../domain/format';
import { useNow } from '../../data/hooks';
import { Hint, StatusBadge } from '../../ui/kit';

const DOT: Record<string, string> = {
  success: 'bg-success',
  warning: 'bg-warning motion-safe:animate-pulse',
  destructive: 'bg-destructive',
  muted: 'bg-muted-foreground/40',
  info: 'bg-info',
};

const PENDING: Record<AppAction, AppView['state']> = { start: 'starting', stop: 'stopping', restart: 'restarting' };

// hx-webxd serves no app icons, so every tile draws its kind's glyph
export function AppIcon({ app, size = 'default', dot = true }: { app: Pick<AppView, 'id' | 'title' | 'kind' | 'state'>; size?: 'sm' | 'default' | 'lg'; dot?: boolean }) {
  const Fallback = app.kind === 'service' ? Server : AppWindow;
  const tone = appStateView(app as AppView).tone;
  return (
    <Avatar size={size} className="overflow-visible rounded-lg">
      <AvatarFallback className="rounded-lg bg-brand-soft text-brand">
        <Fallback className="size-1/2" />
      </AvatarFallback>
      {dot && <AvatarBadge aria-hidden className={cn('transition-colors duration-300', DOT[tone])} />}
    </Avatar>
  );
}

export function AppTile({ app, selected, onLogs }: { app: AppView; selected: boolean; onLogs: () => void }) {
  const [pending, setPending] = useState<AppAction | null>(null);
  const shown: AppView = pending && !isBusy(app.state) ? { ...app, state: PENDING[pending] } : app;
  const primary = primaryOf(shown);
  const live = isLive(shown.state);
  const now = useNow(30_000, primary.kind === 'running');

  const act = (a: AppAction) => {
    setPending(a);
    quiet(appAction(app.id, a).finally(() => setPending(null)));
  };
  const runPrimary = () => {
    if (primary.kind === 'start') act('start');
    else if (primary.kind === 'open') window.open(primary.url, '_blank', 'noopener');
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') runPrimary();
    if (e.key.toLowerCase() === 'l') onLogs();
  };

  const usage = [shown.memoryBytes !== null && live ? fmtBytes(shown.memoryBytes) : null, live ? fmtCpu(shown.cpuPercent) : null].filter(Boolean).join(' · ');

  return (
    <div
      tabIndex={0}
      onKeyDown={onKey}
      aria-label={`${app.title}, ${appStateView(shown).text}`}
      className={cn(
        'group relative flex flex-col gap-3 rounded-xl border bg-card p-3 outline-none',
        'transition-[border-color,box-shadow,transform] duration-200 ease-out motion-safe:hover:-translate-y-0.5 hover:shadow-md',
        'focus-visible:border-brand/60 focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'border-brand/60 shadow-md' : 'hover:border-brand/30',
      )}
    >
      <div className="flex items-start gap-3">
        <AppIcon app={shown} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium" title={app.title}>
            {app.title}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <StatusBadge view={appStateView(shown)} live={shown.state === 'running'} />
            {usage && <span className="font-mono tabular-nums">{usage}</span>}
          </div>
        </div>
        <Hint text={app.pinned ? '取消置顶' : '置顶'}>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={app.pinned ? '取消置顶' : '置顶'}
            className={cn('text-muted-foreground transition-opacity', app.pinned ? 'text-brand' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100')}
            onClick={() => quiet(setPinned(app.id, !app.pinned))}
          >
            <Pin className={cn(app.pinned && 'fill-current')} />
          </Button>
        </Hint>
      </div>

      {(app.managed?.version || app.stale || app.runnerType === 'unit' || app.nRestarts > 0 || app.health === 'bad') && (
        <div className="flex flex-wrap gap-1">
          {app.managed?.version && <Badge variant="secondary">v{app.managed.version}</Badge>}
          {app.managed?.latest && app.managed.latest !== app.managed.version && (
            <Hint text="在启动器的「整理与更新」里安装">
              <Badge variant="outline" dot="info">
                有新版 {app.managed.latest}
              </Badge>
            </Hint>
          )}
          {app.runnerType === 'unit' && <Badge variant="outline">systemd 单元</Badge>}
          {app.stale && (
            <Hint text="配置改过, 重启后按新配置运行">
              <Badge variant="outline" dot="warning">
                待重启
              </Badge>
            </Hint>
          )}
          {app.health === 'bad' && (
            <Badge variant="outline" dot="destructive">
              健康检查失败
            </Badge>
          )}
          {app.nRestarts > 0 && (
            <Hint text="systemd 自动重启的次数">
              <Badge variant="outline">重启 {app.nRestarts} 次</Badge>
            </Hint>
          )}
        </div>
      )}

      <div className="mt-auto flex items-center gap-1">
        {primary.kind === 'start' && (
          <Button size="sm" className="flex-1" onClick={runPrimary}>
            <Play /> {primary.label}
          </Button>
        )}
        {primary.kind === 'open' && (
          <Button size="sm" className="flex-1" onClick={runPrimary}>
            <ExternalLink /> 打开
          </Button>
        )}
        {primary.kind === 'busy' && (
          <Button size="sm" variant="secondary" className="flex-1" disabled>
            <Loader2 className="motion-safe:animate-spin" /> {primary.label}
          </Button>
        )}
        {primary.kind === 'running' && (
          <div className="flex h-8 flex-1 items-center gap-1.5 px-1 text-xs text-muted-foreground">
            <Timer className="size-3.5" /> {shown.since ? `已运行 ${fmtDuration((now - shown.since) / 1000)}` : '运行中'}
          </div>
        )}
        {live && (
          <>
            <Hint text="重启">
              <Button variant="ghost" size="icon-sm" aria-label="重启" disabled={isBusy(shown.state)} onClick={() => act('restart')}>
                <RotateCw />
              </Button>
            </Hint>
            <Hint text="停止">
              <Button variant="ghost" size="icon-sm" aria-label="停止" disabled={isBusy(shown.state)} onClick={() => act('stop')}>
                <Square />
              </Button>
            </Hint>
          </>
        )}
        <Hint text="日志 (L)">
          <Button variant={selected ? 'secondary' : 'ghost'} size="icon-sm" aria-label="日志" aria-pressed={selected} onClick={onLogs}>
            <ScrollText />
          </Button>
        </Hint>
      </div>
    </div>
  );
}
