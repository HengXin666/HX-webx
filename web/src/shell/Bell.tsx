// Bell in the top bar: unread notifications from the snapshot, one click to the inbox, which also carries the "needs attention" list
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { BellIcon } from 'lucide-react';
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
    <Hint text={label}>
      <Button variant="ghost" size="icon-sm" className="relative" aria-label={label} asChild>
        <Link to={href({ page: 'events', tab: 'inbox' })}>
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
  );
}
