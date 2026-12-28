// Notification center: what needs a human now, then warn/error events with the unread ones marked; ?show=all keeps read ones
import { useMemo } from 'react';
import { Badge } from '@hx/ui/ui/badge';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { StatefulButton } from '@hx/ui/interactions';
import { CheckCheck } from 'lucide-react';
import { countByLevel } from '../../domain/attention';
import { useAttention } from '../../data/hooks';
import { markAllRead } from '../../data/platformActions';
import { useResource } from '../../data/store';
import type { NotifyCenterView } from '../../platformTypes';
import { href } from '../../route';
import { useQuery } from '../../router';
import { AttentionList } from '../../ui/AttentionList';
import { LinkButton, Section } from '../../ui/kit';
import { EventList } from '../events/EventList';

export function CenterTab() {
  const { attention } = useAttention();
  const center = useResource<NotifyCenterView>('notifyCenter', 10_000);
  const [query, setQuery] = useQuery();
  const showAll = query.get('show') === 'all';
  const c = countByLevel(attention);
  const data = center.data;
  const shown = useMemo(() => {
    const items = data?.items ?? [];
    const list = showAll ? items : items.filter((e) => e.at > data!.lastReadAt);
    return [...list].reverse();
  }, [data, showAll]);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Section
        title="需要处理"
        description="看护救不了, 要你动手的事"
        action={
          <div className="flex gap-1.5">
            {c.error > 0 && <Badge variant="destructive">{c.error} 错误</Badge>}
            {c.warn > 0 && (
              <Badge variant="outline" dot="warning">
                {c.warn} 警告
              </Badge>
            )}
          </div>
        }
      >
        <AttentionList items={attention} />
      </Section>
      <Section
        title="通知"
        description="警告与错误级事件, 不论是否真的推送出去 (被限流的也在这里补看)"
        action={
          <>
            <ChipGroup size="sm" value={showAll ? 'all' : 'unread'} onValueChange={(v) => setQuery({ show: v === 'all' ? 'all' : '' }, { replace: true })}>
              <Chip value="unread" count={data?.unread}>
                未读
              </Chip>
              <Chip value="all" count={data?.items.length}>
                全部
              </Chip>
            </ChipGroup>
            <StatefulButton size="xs" variant="outline" disabled={!data || data.unread === 0} action={markAllRead} pendingLabel="标记中" successLabel="已读">
              <CheckCheck /> 全部标为已读
            </StatefulButton>
          </>
        }
      >
        <EventList
          events={shown}
          loading={center.loading}
          error={center.error}
          unreadAfter={data?.lastReadAt}
          empty={showAll ? '最近 7 天没有警告或错误' : '没有未读通知'}
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <LinkButton to={href({ page: 'events', tab: 'all' })} size="xs" variant="ghost">
            完整事件流
          </LinkButton>
          <LinkButton to={href({ page: 'settings', section: 'notifications' })} size="xs" variant="ghost">
            通知发到哪里
          </LinkButton>
        </div>
      </Section>
    </div>
  );
}
