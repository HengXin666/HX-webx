// Launcher: search (?q), kind filter (?kind), logs docked beside the grid (?log), discovery inline (?discover)
import { useEffect, useMemo, useRef } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Button } from '@hx/ui/ui/button';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { Input } from '@hx/ui/ui/input';
import { Kbd } from '@hx/ui/ui/kbd';
import { cn } from '@hx/ui/utils';
import { Rocket, Search, Sparkles, TriangleAlert } from 'lucide-react';
import type { AppsSnapshot, AppView } from '../../appTypes';
import { appAction } from '../../data/appActions';
import { quiet } from '../../data/actions';
import { useResource } from '../../data/store';
import { isLive, matchesApp, primaryOf } from '../../domain/appState';
import { useQuery } from '../../router';
import { EmptyState, Loading, PageHeader, Section } from '../../ui/kit';
import { AppTile } from './AppTile';
import { DiscoverPanel } from './DiscoverPanel';
import { LogsPanel } from './LogsPanel';

const KINDS = [
  { key: 'desktop', label: '桌面程序', test: (a: AppView) => a.kind === 'desktop' },
  { key: 'service', label: '服务', test: (a: AppView) => a.kind === 'service' },
  { key: 'running', label: '运行中', test: (a: AppView) => isLive(a.state) },
] as const;

const byTitle = (a: AppView, b: AppView) => a.title.localeCompare(b.title, 'zh-Hans-CN');

function Grid({ apps, log, onLogs }: { apps: AppView[]; log: string; onLogs: (id: string) => void }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
      {apps.map((a) => (
        <AppTile key={a.id} app={a} selected={a.id === log} onLogs={() => onLogs(a.id === log ? '' : a.id)} />
      ))}
    </div>
  );
}

export function LauncherPage() {
  const snap = useResource<AppsSnapshot>('apps', 2000);
  const [query, setQuery] = useQuery();
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const kind = query.get('kind') ?? '';
  const log = query.get('log') ?? '';
  const discover = query.get('discover') === '1';
  const search = useRef<HTMLInputElement>(null);

  const apps = snap.data?.apps ?? [];
  const matched = useMemo(() => apps.filter((a) => matchesApp(a, q)), [apps, q]);
  const shown = useMemo(() => {
    const k = KINDS.find((x) => x.key === kind);
    return (k ? matched.filter(k.test) : matched).slice().sort(byTitle);
  }, [matched, kind]);
  const pinned = shown.filter((a) => a.pinned);
  const rest = shown.filter((a) => !a.pinned);
  const logApp = apps.find((a) => a.id === log) ?? null;
  const running = apps.filter((a) => isLive(a.state)).length;

  // "/" focuses search from anywhere on the page, like a launcher
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Enter in the search box runs the first match: type a few letters, press Enter, the app starts or opens
  const runFirst = () => {
    const first = [...pinned, ...rest][0];
    if (!first) return;
    const p = primaryOf(first);
    if (p.kind === 'start') quiet(appAction(first.id, 'start'));
    else if (p.kind === 'open') window.open(p.url, '_blank', 'noopener');
    else setQuery({ log: first.id });
  };

  const setLog = (id: string) => setQuery({ log: id }, { replace: true });
  const systemd = snap.data?.systemd;

  return (
    <>
      <PageHeader
        title="启动器"
        description={snap.data ? `${apps.length} 个程序 · ${running} 个在运行 · 进程归 systemd 托管, 面板重启不影响它们` : '读取中'}
        actions={
          <Button variant={discover ? 'secondary' : 'outline'} size="sm" onClick={() => setQuery({ discover: discover ? '' : '1' })}>
            <Sparkles /> 发现本机程序
          </Button>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            ref={search}
            size="sm"
            className="w-64"
            leading={<Search />}
            trailing={<Kbd>/</Kbd>}
            value={query.get('q') ?? ''}
            onChange={(e) => setQuery({ q: e.target.value }, { replace: true })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') runFirst();
              if (e.key === 'Escape') setQuery({ q: '' }, { replace: true });
            }}
            placeholder="搜索程序, 回车启动第一个"
            spellCheck={false}
            autoFocus
          />
          <ChipGroup size="sm" value={kind || null} all="全部" allCount={matched.length} zeroCount="dim" onValueChange={(v) => setQuery({ kind: v })}>
            {KINDS.map((k) => (
              <Chip key={k.key} value={k.key} count={matched.filter(k.test).length}>
                {k.label}
              </Chip>
            ))}
          </ChipGroup>
        </div>
      </PageHeader>

      {systemd && !systemd.available && (
        <Alert variant="destructive">
          <TriangleAlert />
          <AlertTitle>systemd --user 不可用, 启动器只读</AlertTitle>
          <AlertDescription>{systemd.reason}</AlertDescription>
        </Alert>
      )}

      {(discover || (snap.data && apps.length === 0)) && <DiscoverPanel onClose={apps.length > 0 ? () => setQuery({ discover: '' }) : undefined} />}

      <div className={cn('grid items-start gap-4', logApp && 'lg:grid-cols-[minmax(0,1fr)_minmax(360px,40%)]')}>
        <div className="flex min-w-0 flex-col gap-5">
          {snap.loading ? (
            <Loading rows={3} />
          ) : snap.error && !snap.data ? (
            <EmptyState tone="destructive" title="读不到启动器状态" description={snap.error} action={<Button variant="outline" size="sm" onClick={snap.refresh}>重试</Button>} />
          ) : apps.length === 0 ? null : shown.length === 0 ? (
            <EmptyState
              icon={<Rocket />}
              title="没有匹配的程序"
              description="换个关键词或筛选"
              action={<Button variant="outline" size="sm" onClick={() => setQuery({ q: '', kind: '' })}>清除筛选</Button>}
            />
          ) : (
            <>
              {pinned.length > 0 && (
                <section className="flex flex-col gap-2">
                  <h2 className="text-xs font-medium text-muted-foreground">置顶</h2>
                  <Grid apps={pinned} log={log} onLogs={setLog} />
                </section>
              )}
              {rest.length > 0 && (
                <section className="flex flex-col gap-2">
                  {pinned.length > 0 && <h2 className="text-xs font-medium text-muted-foreground">其他</h2>}
                  <Grid apps={rest} log={log} onLogs={setLog} />
                </section>
              )}
            </>
          )}
          {(snap.data?.orphans.length ?? 0) > 0 && (
            <Section title="未登记的单元" description="hx-app-* 单元在跑但启动器里没有它的记录 (多半来自恢复前的备份); 启动器不会停掉它">
              <ul className="flex flex-col gap-1 font-mono text-xs">
                {snap.data!.orphans.map((o) => (
                  <li key={o.unit}>
                    {o.unit} {o.mainPid ? `pid ${o.mainPid}` : ''}
                  </li>
                ))}
              </ul>
            </Section>
          )}
        </div>
        {logApp && <LogsPanel key={logApp.id} app={logApp} onClose={() => setLog('')} />}
      </div>
    </>
  );
}
