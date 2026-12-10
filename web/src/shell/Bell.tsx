// Bell in the top bar: unread notifications from the snapshot, one click to the notification center, which also carries the
// "needs attention" list. A moon next to it says quiet hours are on right now
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { BellIcon, BellOff } from 'lucide-react';
import type { AttentionItem } from '../domain/attention';
import type { NotifySummary } from '../platformTypes';
import { href } from '../route';
import { Link } from '../router';
import { Hint } from '../ui/kit';

export function Bell({ attention, notify }: { attention: AttentionItem[]; notify: NotifySummary | null }) {
  const unread = notify?.unread ?? 0;
  const errors = attention.filter((i) => i.level === 'error').length;
  const label = `${unread} 条未读通知${errors > 0 ? `, ${errors} 项需要处理` : ''}`;
  return (
    <>
      {notify?.quietNow && (
        <Hint text="免打扰时段内, 外部通知暂不发送 (仍记入通知中心)">
          <Link to={href({ page: 'notifications', tab: 'quiet' })}>
            <Badge variant="outline" dot="info" className="hidden sm:inline-flex">
              <BellOff className="size-3" /> 免打扰中
            </Badge>
          </Link>
        </Hint>
      )}
      <Hint text={label}>
        <Button variant="ghost" size="icon-sm" className="relative" aria-label={label} asChild>
          <Link to={href({ page: 'notifications', tab: 'center' })}>
            <BellIcon />
            {unread > 0 && (
              <Badge variant={errors > 0 ? 'destructive' : 'default'} className="absolute -top-0.5 -right-0.5 h-4 min-w-4 px-1 text-[10px]">
                {unread > 99 ? '99+' : unread}
              </Badge>
            )}
            {unread === 0 && errors > 0 && <span className="absolute top-1 right-1 size-2 rounded-full bg-destructive" aria-hidden />}
          </Link>
        </Button>
      </Hint>
    </>
  );
}
