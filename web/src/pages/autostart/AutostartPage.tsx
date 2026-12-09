// Autostart: how the panel itself boots, the per-group switch (its only home), a manual run and the last run's result
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { CopyField } from '@hx/ui/ui/copy-field';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemMeta, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { Switch } from '@hx/ui/ui/switch';
import { StatefulButton } from '@hx/ui/interactions';
import { Play } from 'lucide-react';
import { quiet, runAutostart, setGroupAutostart } from '../../data/actions';
import { useAutostart, useCore } from '../../data/hooks';
import { fmtTime } from '../../domain/format';
import { groupHref, href } from '../../route';
import { Link } from '../../router';
import { EmptyState, LinkButton, MetaList, PageHeader, Section } from '../../ui/kit';

const MODE_TEXT: Record<string, string> = {
  'container-restart-policy': '容器 restart policy (Docker 开机自启时拉起面板)',
  none: '未探测到自启机制 (面板在宿主直跑, 需自行交给 systemd 等)',
};

const ACTION_DOT = { started: 'success', stopped: 'muted', skipped: 'muted', failed: 'destructive' } as const;

export function AutostartPage() {
  const status = useAutostart();
  const { groups } = useCore();
  const st = status.data;
  const last = st?.last ?? null;
  const on = groups.filter((g) => g.autostart).length;
  return (
    <>
      <PageHeader
        title="自启动"
        description="面板被系统拉起后, 按顺序把开启了自启的服务组一并带起来; 已经在跑的成员会被跳过"
        actions={
          <StatefulButton size="sm" variant="outline" action={runAutostart} pendingLabel="编排中" successLabel="已执行">
            <Play /> 现在跑一轮编排
          </StatefulButton>
        }
      />
      {st && !st.enabled && (
        <Alert variant="warning">
          <AlertTitle>编排已关闭 (HX_WEBX_AUTOSTART=false)</AlertTitle>
          <AlertDescription>整个实例都不再编排; 改这个开关需要改环境变量并重启容器</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Section
          title="开机自启的服务组"
          description="开关立即生效并落盘; 关掉只是不再自动拉起, 不会停已经在跑的服务"
          action={<Badge variant="outline">{on} / {groups.length} 组已开启</Badge>}
        >
          {groups.length === 0 ? (
            <EmptyState compact title="还没有服务组" description="先在「部署」里把要一起起停的服务编成一组" action={<LinkButton to={href({ page: 'group-new' })} size="xs">新建服务组</LinkButton>} />
          ) : (
            <ItemGroup>
              {groups.map((g) => (
                <Item key={g.name} variant="outline" className="mb-1.5">
                  <ItemMedia className="relative z-10">
                    <Switch checked={g.autostart} onCheckedChange={(v) => quiet(setGroupAutostart(g, v))} aria-label={`${g.name} 开机自启`} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      <ItemTrigger asChild>
                        <Link to={groupHref(g.name)}>{g.title || g.name}</Link>
                      </ItemTrigger>
                    </ItemTitle>
                    <ItemDescription className="font-mono">{g.members.length === 0 ? '没有成员' : g.members.join(' → ')}</ItemDescription>
                  </ItemContent>
                  <ItemMeta>
                    <Badge variant="outline" dot={g.empty ? 'muted' : g.healthy ? 'success' : g.runningCount > 0 ? 'warning' : 'muted'}>
                      {g.empty ? '空组' : `${g.onlineCount}/${g.total} 在线`}
                    </Badge>
                  </ItemMeta>
                </Item>
              ))}
            </ItemGroup>
          )}
        </Section>
        <div className="flex min-w-0 flex-col gap-4">
          <Section title="面板自身怎么被拉起">
            <MetaList
              rows={[
                ['方式', MODE_TEXT[st?.mode ?? 'none'] ?? st?.mode ?? '—'],
                ['详情', st?.detail ?? '—'],
                ['编排开关', st?.enabled ? '已启用' : '已关闭'],
              ]}
            />
            <p className="mt-2 text-xs text-muted-foreground">这一层由 Docker/compose 决定; 它没配好, 上面开了也不会发生. 核对命令:</p>
            <CopyField className="mt-1.5" size="sm" variant="muted" value={"docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' hx-webx"} />
          </Section>
          <Section title="上次编排">
            {!last ? (
              <p className="text-sm text-muted-foreground">本进程启动以来还没有跑过编排</p>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="text-xs text-muted-foreground">
                  {fmtTime(last.at)} · {last.trigger === 'boot' ? '面板启动时' : '手动触发'}
                  {last.note ? ` · ${last.note}` : ''}
                  {last.deferred ? ' (宽限期内延后)' : ''}
                </p>
                {last.items.length === 0 && <p className="text-sm text-muted-foreground">这一轮没有任何组需要拉起</p>}
                {last.items.map((g) => (
                  <div key={g.name}>
                    <div className="mb-1 text-sm font-medium">{g.summary}</div>
                    <ItemGroup size="sm">
                      {g.items.map((i) => (
                        <Item key={i.name}>
                          <ItemMeta className="w-36 shrink-0 truncate font-mono">{i.name}</ItemMeta>
                          <Badge variant="outline" dot={ACTION_DOT[i.action]}>
                            {i.action}
                          </Badge>
                          <ItemContent>
                            <ItemDescription lines={2}>{i.message}</ItemDescription>
                          </ItemContent>
                        </Item>
                      ))}
                    </ItemGroup>
                  </div>
                ))}
              </div>
            )}
          </Section>
        </div>
      </div>
    </>
  );
}
