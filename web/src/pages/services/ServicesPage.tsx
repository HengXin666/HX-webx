// Services grouped by project: filters live in the query string (?q, ?state, ?project, ?view), new is the /services/new sheet
import { lazy, Suspense, useMemo } from 'react';
import { Button } from '@hx/ui/ui/button';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@hx/ui/ui/sheet';
import { ToggleGroup, ToggleGroupItem } from '@hx/ui/ui/toggle-group';
import { FolderGit2, LayoutGrid, List, Plus, Search, Sparkles } from 'lucide-react';
import { copyText } from '../../data/actions';
import { useAttention } from '../../data/hooks';
import { AI_PROMPT } from '../../domain/aiPrompt';
import { BUCKETS, bucketOf, breakdown } from '../../domain/health';
import { href } from '../../route';
import { navigate, useQuery } from '../../router';
import type { ServiceView } from '../../types';
import { AttentionList } from '../../ui/AttentionList';
import { EmptyState, LinkButton, Loading, PageHeader, Section } from '../../ui/kit';
import { RegisterForm } from './RegisterForm';
import { ServiceCard } from './ServiceCard';
import { ServiceConfirm } from './ServiceActions';

const ServiceTable = lazy(() => import('./ServiceTable').then((m) => ({ default: m.ServiceTable })));

const ALL = '__all__';

function matches(s: ServiceView, q: string): boolean {
  if (!q) return true;
  return (
    s.name.toLowerCase().includes(q) ||
    s.project.toLowerCase().includes(q) ||
    (s.description ?? '').toLowerCase().includes(q) ||
    String(s.port).includes(q)
  );
}

export function ServicesPage({ registering }: { registering: boolean }) {
  const { services, projects, attention, loading, error, refresh } = useAttention();
  const [query, setQuery] = useQuery();
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const state = query.get('state') ?? '';
  const project = query.get('project') ?? '';
  const view = query.get('view') === 'table' ? 'table' : 'grid';

  const counts = useMemo(() => breakdown(services.filter((s) => matches(s, q))), [services, q]);
  const grouped = useMemo(() => {
    const shown = services
      .filter((s) => matches(s, q))
      .filter((s) => !project || s.project === project)
      .filter((s) => !state || bucketOf(s) === state)
      .sort((a, b) => a.name.localeCompare(b.name));
    const by = new Map<string, ServiceView[]>();
    for (const s of shown) by.set(s.project, [...(by.get(s.project) ?? []), s]);
    return [...by].sort(([a], [b]) => a.localeCompare(b));
  }, [services, q, project, state]);
  const urgent = attention.filter((i) => i.level !== 'info');

  return (
    <>
      <PageHeader
        title="服务"
        description={`${services.length} 个服务 · ${projects.length} 个项目 · ${counts.online} 个在运行`}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void copyText(AI_PROMPT, 'AI 接入提示词')}>
              <Sparkles /> AI 提示词
            </Button>
            <LinkButton to={href({ page: 'service-new' })} size="sm">
              <Plus /> 新建服务
            </LinkButton>
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            className="w-60"
            leading={<Search />}
            value={query.get('q') ?? ''}
            onChange={(e) => setQuery({ q: e.target.value }, { replace: true })}
            placeholder="名字 / 项目 / 端口"
            spellCheck={false}
          />
          <ChipGroup size="sm" value={state || null} all="全部" allCount={counts.total} zeroCount="dim" onValueChange={(v) => setQuery({ state: v })}>
            {BUCKETS.map((b) => (
              <Chip key={b.key} value={b.key} count={counts[b.key]}>
                {b.label}
              </Chip>
            ))}
          </ChipGroup>
          {projects.length > 1 && (
            <Select value={project || ALL} onValueChange={(v) => setQuery({ project: v === ALL ? '' : v })}>
              <SelectTrigger size="sm" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>全部项目</SelectItem>
                {projects.map((p) => (
                  <SelectItem key={p.name} value={p.name}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <ToggleGroup type="single" size="sm" variant="outline" className="ml-auto" value={view} onValueChange={(v) => v && setQuery({ view: v === 'grid' ? '' : v })}>
            <ToggleGroupItem value="grid" aria-label="卡片">
              <LayoutGrid />
            </ToggleGroupItem>
            <ToggleGroupItem value="table" aria-label="表格">
              <List />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </PageHeader>

      {urgent.length > 0 && (
        <Section title="需要处理" description="看护救不了, 要你动手的事">
          <AttentionList items={urgent} />
        </Section>
      )}

      {loading ? (
        <Loading />
      ) : error ? (
        <EmptyState tone="destructive" title="无法连接 HX-Webx 服务端" description={error} action={<Button variant="outline" size="sm" onClick={refresh}>重试</Button>} />
      ) : grouped.length === 0 ? (
        services.length === 0 ? (
          <EmptyState
            title="还没有服务"
            description="让 Agent 用 webx run 起服务, 或点「新建服务」; 端口由面板分配"
            action={<LinkButton to={href({ page: 'service-new' })} size="sm">新建第一个服务</LinkButton>}
          />
        ) : (
          <EmptyState
            title="没有匹配的服务"
            description="换个关键词或筛选条件"
            action={<Button variant="outline" size="sm" onClick={() => navigate(href({ page: 'services' }))}>清除筛选</Button>}
          />
        )
      ) : (
        grouped.map(([name, rows]) => (
          <Section
            key={name}
            title={
              <span className="flex items-center gap-2">
                <FolderGit2 className="size-4 text-muted-foreground" />
                {name}
              </span>
            }
            description={`${rows.filter((s) => s.online).length}/${rows.length} 在线`}
            flush={view === 'table'}
          >
            {view === 'table' ? (
              <Suspense fallback={<Loading rows={1} />}>
                <ServiceTable rows={rows} />
              </Suspense>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
                {rows.map((s) => (
                  <ServiceCard key={s.name} svc={s} />
                ))}
              </div>
            )}
          </Section>
        ))
      )}

      <ServiceConfirm />
      <Sheet open={registering} onOpenChange={(o) => !o && navigate(href({ page: 'services' }))}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>新建服务</SheetTitle>
            <SheetDescription>填名字, 命令和项目路径; 端口由面板从高位段分配, 命令里用 $PORT 取</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-4">
            <RegisterForm onDone={(name) => navigate(name ? `/services/${encodeURIComponent(name)}/overview` : href({ page: 'services' }))} />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
