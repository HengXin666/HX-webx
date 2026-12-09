// Channel list: desktop plus webhooks, each with an on/off switch and a test send; the editor is /notifications/channels/:id
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { Switch } from '@hx/ui/ui/switch';
import { StatefulButton } from '@hx/ui/interactions';
import { Monitor, Plus, Send, Webhook } from 'lucide-react';
import { quiet } from '../../data/actions';
import { saveNotifyConfig, testChannel, toChannelInput } from '../../data/platformActions';
import { eventsKey } from '../../data/sources';
import { useResource } from '../../data/store';
import type { MaskedChannel, NotifyConfigView } from '../../platformTypes';
import { href, NEW_CHANNEL } from '../../route';
import { Link } from '../../router';
import type { OpsEventsResponse } from '../../types';
import { LinkButton, Loading, Section } from '../../ui/kit';
import { EventList } from '../events/EventList';
import { PRESETS } from './presets';

export const NOTIFY_CONFIG_PERIOD = 15_000;

const channelHref = (id: string, preset?: string) => href({ page: 'notify-channel', id }, { preset });

function setEnabled(cfg: NotifyConfigView, c: MaskedChannel, enabled: boolean) {
  const channels = cfg.channels.map((x) => toChannelInput(x.id === c.id ? { ...x, enabled } : x));
  return saveNotifyConfig({ channels }, `${c.name}: 已${enabled ? '启用' : '停用'}`);
}

export function ChannelsTab() {
  const cfg = useResource<NotifyConfigView>('notifyConfig', NOTIFY_CONFIG_PERIOD);
  const ev = useResource<OpsEventsResponse>(eventsKey({ limit: 200 }), 10_000);
  const history = (ev.data?.events ?? []).filter((e) => e.type.startsWith('notify.'));
  const data = cfg.data;
  if (cfg.loading) return <Loading rows={3} />;
  if (!data)
    return (
      <Alert variant="destructive">
        <AlertDescription>{cfg.error ?? '读不到通知配置'}</AlertDescription>
      </Alert>
    );
  const routed = new Set(data.rules.flatMap((r) => r.channels));

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {data.desktop.available ? (
          <Alert variant="success">
            <AlertTitle>桌面通知通道可用</AlertTitle>
            <AlertDescription>来源进程 {data.desktop.source ?? '未知'}; 崩溃与熔断会直接弹系统通知</AlertDescription>
          </Alert>
        ) : (
          <Alert variant="warning">
            <AlertTitle>桌面通知不可用</AlertTitle>
            <AlertDescription>
              {data.desktop.reason ?? '未探测到桌面会话'}; 离开桌面也想收到告警, 加一个 webhook 渠道 (ntfy, Telegram, Gotify…)
            </AlertDescription>
          </Alert>
        )}
        <Section
          title="渠道"
          description="停用的渠道不会被任何规则发送; 测试发送不受规则, 免打扰和限流影响"
          action={
            <LinkButton to={channelHref(NEW_CHANNEL)} size="xs">
              <Plus /> 新建 webhook
            </LinkButton>
          }
        >
          <ItemGroup>
            {data.channels.map((c) => (
              <Item key={c.id} variant="outline" className="mb-1.5">
                <ItemMedia className="relative z-10">
                  <Switch checked={c.enabled} onCheckedChange={(v) => quiet(setEnabled(data, c, v))} aria-label={`${c.name} 启用`} />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle>
                    {c.type === 'desktop' ? <Monitor className="size-3.5 text-muted-foreground" /> : <Webhook className="size-3.5 text-muted-foreground" />}
                    <ItemTrigger asChild>
                      <Link to={channelHref(c.id)}>{c.name}</Link>
                    </ItemTrigger>
                    <Badge variant="secondary" className="font-mono">
                      {c.id}
                    </Badge>
                    {!routed.has(c.id) && (
                      <Badge variant="outline" dot="warning">
                        没有规则发往它
                      </Badge>
                    )}
                  </ItemTitle>
                  <ItemDescription className="truncate font-mono text-xs">
                    {c.type === 'desktop' ? 'notify-send, 发到宿主的桌面会话' : `${c.method} ${c.urlMasked}`}
                  </ItemDescription>
                </ItemContent>
                <ItemActions reveal="always" className="relative z-10">
                  <StatefulButton
                    size="xs"
                    variant="outline"
                    action={() => testChannel(c.id, c.name)}
                    pendingLabel="发送中"
                    successLabel="已发送"
                    errorLabel="失败"
                  >
                    <Send /> 测试
                  </StatefulButton>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            从模板新建:
            {PRESETS.map((p) => (
              <Link key={p.key} to={channelHref(NEW_CHANNEL, p.key)}>
                <Badge variant="outline" className="hover:bg-accent">
                  {p.label}
                </Badge>
              </Link>
            ))}
          </div>
        </Section>
      </div>
      <Section title="发送记录" description="每次发送, 跳过 (免打扰, 限流) 与失败都在这里">
        <EventList events={history} loading={ev.loading} error={ev.error} empty="还没有发过通知" />
      </Section>
    </div>
  );
}
