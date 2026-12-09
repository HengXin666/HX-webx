// Services list: filters live in the query string (?q, ?state, ?group, ?view), register is the /services/new sheet
import { lazy, Suspense, useMemo } from 'react';
import { Button } from '@hx/ui/ui/button';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@hx/ui/ui/sheet';
import { ToggleGroup, ToggleGroupItem } from '@hx/ui/ui/toggle-group';
import { LayoutGrid, List, Plus, Search, Sparkles } from 'lucide-react';
import { copyText } from '../../data/actions';
import { useCore } from '../../data/hooks';
import { AI_PROMPT } from '../../domain/aiPrompt';
import { adoptable, BUCKETS, bucketOf, breakdown } from '../../domain/health';
import { href } from '../../route';
import { navigate, useQuery } from '../../router';
import type { ServiceView } from '../../types';
import { EmptyState, LinkButton, Loading, PageHeader } from '../../ui/kit';
import { RegisterForm } from './RegisterForm';
import { ServiceCard } from './ServiceCard';
import { ServiceConfirm } from './ServiceActions';

const ServiceTable = lazy(() => import('./ServiceTable').then((m) => ({ default: m.ServiceTable })));

function matches(s: ServiceView, q: string): boolean {
  if (!q) return true;
  return s.name.toLowerCase().includes(q) || (s.description ?? '').toLowerCase().includes(q) || String(s.port).includes(q);
}

export function ServicesPage({ registering }: { registering: boolean }) {
  const { services, groups, loading, error, refresh } = useCore();
  const [query, setQuery] = useQuery();
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const state = query.get('state') ?? '';
  const group = query.get('group') ?? '';
  const view = query.get('view') === 'table' ? 'table' : 'grid';

  const counts = useMemo(() => breakdown(services.filter((s) => matches(s, q))), [services, q]);
  const adopt = useMemo(() => new Set(adoptable(services).map((s) => s.name)), [services]);
  const shown = useMemo(
    () =>
      services
        .filter((s) => matches(s, q))
        .filter((s) => !group || (s.groups ?? []).includes(group))
        .filter((s) => !state || (state === 'adoptable' ? adopt.has(s.name) : bucketOf(s) === state))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [services, q, group, state, adopt],
  );

  return (
    <>
      <PageHeader
        title="服务"
        description={`${services.length} 个注册服务 · ${counts.online} 个在运行`}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => void copyText(AI_PROMPT, 'AI 接入提示词')}>
              <Sparkles /> AI 提示词
            </Button>
            <LinkButton to={href({ page: 'group-new' })} variant="outline" size="sm">
              新建服务组
            </LinkButton>
            <LinkButton to={href({ page: 'service-new' })} size="sm">
              <Plus /> 注册服务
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
            placeholder="名称 / 端口 / 描述"
            spellCheck={false}
          />
          <ChipGroup
            size="sm"
            value={state || null}
            all="全部"
            allCount={counts.total}
            zeroCount="dim"
            onValueChange={(v) => setQuery({ state: v })}
          >
            {BUCKETS.map((b) => (
              <Chip key={b.key} value={b.key} count={counts[b.key]}>
                {b.label}
              </Chip>
            ))}
            <Chip value="adoptable" count={adopt.size}>
              可纳管
            </Chip>
          </ChipGroup>
          {groups.length > 0 && (
            <Select value={group || '__all__'} onValueChange={(v) => setQuery({ group: v === '__all__' ? '' : v })}>
              <SelectTrigger size="sm" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">全部服务组</SelectItem>
                {groups.map((g) => (
                  <SelectItem key={g.name} value={g.name}>
                    {g.title || g.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            className="ml-auto"
            value={view}
            onValueChange={(v) => v && setQuery({ view: v === 'grid' ? '' : v })}
          >
            <ToggleGroupItem value="grid" aria-label="卡片">
              <LayoutGrid />
            </ToggleGroupItem>
            <ToggleGroupItem value="table" aria-label="表格">
              <List />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </PageHeader>

      {loading ? (
        <Loading />
      ) : error ? (
        <EmptyState tone="destructive" title="无法连接 HX-Webx 服务端" description={error} action={<Button variant="outline" size="sm" onClick={refresh}>重试</Button>} />
      ) : shown.length === 0 ? (
        services.length === 0 ? (
          <EmptyState
            title="还没有注册任何服务"
            description="点「注册服务」, 或让 AI 通过 API 注册后自动出现在这里"
            action={<LinkButton to={href({ page: 'service-new' })} size="sm">注册第一个服务</LinkButton>}
          />
        ) : (
          <EmptyState
            title="没有匹配的服务"
            description="换个关键词或筛选条件"
            action={<Button variant="outline" size="sm" onClick={() => navigate(href({ page: 'services' }))}>清除筛选</Button>}
          />
        )
      ) : view === 'table' ? (
        <Suspense fallback={<Loading />}>
          <ServiceTable rows={shown} />
        </Suspense>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
          {shown.map((s) => (
            <ServiceCard key={s.name} svc={s} />
          ))}
        </div>
      )}

      <ServiceConfirm />
      <Sheet open={registering} onOpenChange={(o) => !o && navigate(href({ page: 'services' }))}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>注册新服务</SheetTitle>
            <SheetDescription>注册后面板会定时探活; 配了项目路径与启动命令就能在面板上一键启动</SheetDescription>
          </SheetHeader>
          <div className="px-4 pb-4">
            <RegisterForm onDone={(name) => navigate(name ? `/services/${encodeURIComponent(name)}/overview` : href({ page: 'services' }))} />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
