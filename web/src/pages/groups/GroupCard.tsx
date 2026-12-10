import { Badge } from '@hx/ui/ui/badge';
import { Card } from '@hx/ui/ui/card';
import { cn } from '@hx/ui/utils';
import { groupHref, href } from '../../route';
import { Link } from '../../router';
import type { ServiceGroupView } from '../../types';
import { GroupActions } from './GroupActions';
import { GroupMembers } from './GroupMembers';

export function groupState(g: ServiceGroupView): { text: string; dot: 'success' | 'warning' | 'muted' } {
  if (g.empty) return { text: '空组', dot: 'muted' };
  if (g.healthy) return { text: `运行中 ${g.runningCount}/${g.total}`, dot: 'success' };
  if (g.runningCount > 0) return { text: `部分运行 ${g.runningCount}/${g.total}`, dot: 'warning' };
  return { text: '未运行', dot: 'muted' };
}

export function GroupCard({ group }: { group: ServiceGroupView }) {
  const st = groupState(group);
  return (
    <Card className={cn('gap-3 p-3.5', st.dot === 'success' && 'border-success/40')}>
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={groupHref(group.name)} className="block truncate font-semibold hover:text-brand hover:underline">
            {group.title || group.name}
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" className="font-mono">
              {group.name}
            </Badge>
            <Badge variant="outline" dot={st.dot}>
              {st.text}
            </Badge>
            {group.autostart && (
              <Link to={href({ page: 'autostart', tab: 'plan' })}>
                <Badge variant="outline">开机自启</Badge>
              </Link>
            )}
          </div>
        </div>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {group.onlineCount}/{group.total} 在线
        </span>
      </div>
      {group.description && <p className="line-clamp-2 text-xs text-muted-foreground">{group.description}</p>}
      <GroupMembers members={group.membersView} />
      <div className="mt-auto border-t pt-2.5">
        <GroupActions group={group} size="xs" />
      </div>
    </Card>
  );
}
