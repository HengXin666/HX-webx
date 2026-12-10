// Event rows, newest first (events arrive oldest first); the expanded row is ?open=<id>. Rows after unreadAfter are marked unread
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { CopyField } from '@hx/ui/ui/copy-field';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMeta, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { cn } from '@hx/ui/utils';
import { fmtTime } from '../../domain/format';
import { serviceHref } from '../../route';
import { Link, useQuery } from '../../router';
import type { OpsEvent, OpsEventLevel } from '../../types';
import { EmptyState, Loading } from '../../ui/kit';

export const LEVEL_LABEL: Record<OpsEventLevel, string> = { info: '信息', warn: '警告', error: '错误' };
const LEVEL_DOT: Record<OpsEventLevel, 'info' | 'warning' | 'destructive'> = { info: 'info', warn: 'warning', error: 'destructive' };

export const CATEGORIES = [
  { key: 'service', label: '服务' },
  { key: 'watchdog', label: '看护' },
  { key: 'notify', label: '通知' },
  { key: 'resource', label: '资源' },
  { key: 'autostart', label: '自启' },
  { key: 'deploy', label: '部署' },
  { key: 'server', label: '服务端' },
] as const;

export function categoryOf(type: string): string {
  return type.split('.')[0] ?? type;
}

const LABEL = Object.fromEntries(CATEGORIES.map((c) => [c.key, c.label])) as Record<string, string>;

export function EventList({ events, loading, error, empty, unreadAfter }: { events: OpsEvent[]; loading?: boolean; error?: string; empty: string; unreadAfter?: number }) {
  const [query, setQuery] = useQuery();
  const open = query.get('open');
  if (loading) return <Loading rows={4} />;
  return (
    <div className="flex flex-col gap-2">
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {events.length === 0 ? (
        <EmptyState compact title={empty} />
      ) : (
        <ItemGroup size="sm" className="rounded-lg border bg-card p-1">
          {[...events].reverse().map((e) => {
            const id = String(e.id);
            const expanded = open === id;
            const unread = unreadAfter !== undefined && e.at > unreadAfter;
            return (
              <Item key={`${e.at}-${e.id}`} active={expanded} className={cn('flex-wrap', e.level === 'error' && 'bg-destructive/5')}>
                <ItemMeta className="w-36 shrink-0 font-mono text-xs tabular-nums">{fmtTime(e.at)}</ItemMeta>
                <Badge variant="outline" dot={LEVEL_DOT[e.level]} className="w-14 justify-start">
                  {LEVEL_LABEL[e.level]}
                </Badge>
                <Badge variant="secondary" className="w-14 justify-center">
                  {LABEL[categoryOf(e.type)] ?? categoryOf(e.type)}
                </Badge>
                <ItemContent className="min-w-0 flex-1">
                  <ItemTitle className={unread ? 'font-semibold' : 'font-normal'}>
                    {unread && <span className="mr-1.5 inline-block size-1.5 rounded-full bg-brand align-middle" aria-label="未读" />}
                    <ItemTrigger onClick={() => setQuery({ open: expanded ? '' : id }, { replace: true })}>{e.message}</ItemTrigger>
                  </ItemTitle>
                  {expanded && <ItemDescription className="font-mono text-xs">{e.type}</ItemDescription>}
                </ItemContent>
                {e.service && (
                  <Link to={serviceHref(e.service)} className="relative z-10 shrink-0 font-mono text-xs text-brand hover:underline">
                    {e.service}
                  </Link>
                )}
                {expanded && e.detail && (
                  <CopyField className="relative z-10 basis-full" value={JSON.stringify(e.detail, null, 2)} multiline maxHeight={240} size="sm" variant="muted" />
                )}
              </Item>
            );
          })}
        </ItemGroup>
      )}
    </div>
  );
}
