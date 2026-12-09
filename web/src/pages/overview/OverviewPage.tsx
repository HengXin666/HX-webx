// What needs me now, how healthy everything is, and the groups at a glance
import { useMemo } from 'react';
import { Stat } from '../../ui/Stat';
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemMeta, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { Progress } from '@hx/ui/ui/progress';
import { CircleAlert, CircleCheck, Plus, RefreshCw, TriangleAlert } from 'lucide-react';
import { countByLevel } from '../../domain/attention';
import { adoptable, breakdown, BUCKETS } from '../../domain/health';
import { useAttention } from '../../data/hooks';
import { groupHref, href, serviceHref } from '../../route';
import { Link } from '../../router';
import { EmptyState, LinkButton, Loading, PageHeader, Section } from '../../ui/kit';

const TONE_COLOR = { success: 'var(--success)', info: 'var(--info)', destructive: 'var(--destructive)', muted: 'var(--muted-foreground)' } as const;
const PROGRESS_TONE = { success: 'success', info: 'default', destructive: 'destructive', muted: 'default' } as const;

export function OverviewPage() {
  const { attention, services, groups, watchdog, loading, error, refresh } = useAttention();
  const counts = countByLevel(attention);
  const health = useMemo(() => breakdown(services), [services]);
  const canAdopt = useMemo(() => adoptable(services), [services]);
  const autostartGroups = groups.filter((g) => g.autostart).length;

  if (loading) return <Loading rows={4} />;
  if (error) return <EmptyState tone="destructive" title="无法连接 HX-Webx 服务端" description={error} action={<Button size="sm" variant="outline" onClick={refresh}>重试</Button>} />;

  const tone = counts.error > 0 ? 'destructive' : counts.warn > 0 ? 'warning' : 'success';
  const headline =
    counts.error > 0
      ? `${counts.error} 项需要处理`
      : counts.warn > 0
        ? `没有故障, ${counts.warn} 项值得看一眼`
        : `${health.online} 个服务在运行, 一切正常`;

  return (
    <>
      <PageHeader title="总览" actions={<Button size="sm" variant="ghost" onClick={refresh}><RefreshCw /> 刷新</Button>} />
      <Alert variant={tone}>
        {tone === 'success' ? <CircleCheck /> : tone === 'warning' ? <TriangleAlert /> : <CircleAlert />}
        <AlertTitle className="text-base">{headline}</AlertTitle>
        <AlertDescription>
          {health.total} 个注册服务 · 看护纳管 {watchdog?.stats.watched ?? 0} 个 · 已自动重启 {watchdog?.stats.totalAutoRestarts ?? 0} 次 · {autostartGroups} 组开机自启
        </AlertDescription>
      </Alert>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {BUCKETS.map((b) => (
          <Link key={b.key} to={href({ page: 'services' }, { state: b.key })} title={b.hint} className="rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Stat
              label={b.label}
              value={health[b.key]}
              color={TONE_COLOR[b.tone]}
              extra={`/ ${health.total}`}
              className="h-full transition-colors hover:border-ring/40"
            />
            <Progress size="sm" tone={PROGRESS_TONE[b.tone]} value={health.total ? (health[b.key] / health.total) * 100 : 0} className="-mt-1.5 px-3" aria-label={`${b.label}占比`} />
          </Link>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Section
          title="需要处理"
          description="只列看护救不了的事; 主动停掉的和正在自愈的不在这里"
          action={
            <div className="flex gap-1.5">
              {counts.error > 0 && <Badge variant="destructive">{counts.error} 错误</Badge>}
              {counts.warn > 0 && <Badge variant="outline" dot="warning">{counts.warn} 警告</Badge>}
            </div>
          }
        >
          {attention.length === 0 ? (
            <EmptyState compact tone="success" icon={<CircleCheck />} title="没有需要你处理的事" description="异常退出会被看护自动重启; 历史见事件页" />
          ) : (
            <ItemGroup>
              {attention.map((item) => (
                <Item key={item.id} variant="outline" className="mb-1.5 items-start">
                  <ItemMedia className="pt-0.5">
                    {item.level === 'error' ? <CircleAlert className="size-4 text-destructive" /> : <TriangleAlert className="size-4 text-warning" />}
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      <ItemTrigger asChild>
                        <Link to={item.to}>{item.title}</Link>
                      </ItemTrigger>
                    </ItemTitle>
                    <ItemDescription lines={2}>{item.detail}</ItemDescription>
                  </ItemContent>
                  <ItemActions reveal="always" className="relative z-10">
                    {item.services?.length === 1 && (
                      <LinkButton to={serviceHref(item.services[0]!, 'logs')} size="xs" variant="ghost">
                        日志
                      </LinkButton>
                    )}
                    <LinkButton to={item.to} size="xs" variant="outline">
                      去处理
                    </LinkButton>
                  </ItemActions>
                </Item>
              ))}
            </ItemGroup>
          )}
          {canAdopt.length > 0 && (
            <Alert variant="info" className="mt-3">
              <Plus />
              <AlertTitle>{canAdopt.length} 个服务配了启动命令但从未被面板启动过</AlertTitle>
              <AlertDescription>
                {canAdopt.slice(0, 4).map((s) => s.name).join(' / ')}
                {canAdopt.length > 4 ? ` 等 ${canAdopt.length} 个` : ''}; 用面板启动纳管后, 崩溃才会被自动恢复
              </AlertDescription>
              <AlertAction>
                <LinkButton to={href({ page: 'services' }, { state: 'adoptable' })} size="xs" variant="outline">
                  去看看
                </LinkButton>
              </AlertAction>
            </Alert>
          )}
        </Section>

        <Section title="服务组" action={<LinkButton to={href({ page: 'groups' })} size="xs" variant="ghost">全部</LinkButton>}>
          {groups.length === 0 ? (
            <EmptyState compact title="还没有服务组" description="把要一起起停的服务编成一组" action={<LinkButton to={href({ page: 'group-new' })} size="xs">新建服务组</LinkButton>} />
          ) : (
            <ItemGroup size="sm">
              {groups.map((g) => {
                const failed = g.membersView.filter((m) => m.runState === 'failed').length;
                const dot = g.empty ? 'muted' : failed > 0 ? 'destructive' : g.healthy ? 'success' : g.runningCount > 0 ? 'warning' : 'muted';
                return (
                  <Item key={g.name} asChild>
                    <Link to={groupHref(g.name)}>
                      <ItemContent>
                        <ItemTitle>{g.title || g.name}</ItemTitle>
                      </ItemContent>
                      {g.autostart && <Badge variant="secondary">自启</Badge>}
                      {failed > 0 && <Badge variant="destructive">{failed} 退出</Badge>}
                      <ItemMeta>
                        <Badge variant="outline" dot={dot}>
                          {g.empty ? '空组' : `${g.onlineCount}/${g.total}`}
                        </Badge>
                      </ItemMeta>
                    </Link>
                  </Item>
                );
              })}
            </ItemGroup>
          )}
        </Section>
      </div>
    </>
  );
}
