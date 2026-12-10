// The "needs attention" rows, shared by the overview and the notification center
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import type { AttentionItem } from '../domain/attention';
import { serviceHref } from '../route';
import { Link } from '../router';
import { EmptyState, LinkButton } from './kit';

export function AttentionList({ items }: { items: AttentionItem[] }) {
  if (items.length === 0) {
    return <EmptyState compact tone="success" icon={<CircleCheck />} title="没有需要你处理的事" description="异常退出会被看护自动重启; 历史见事件页" />;
  }
  return (
    <ItemGroup>
      {items.map((item) => (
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
  );
}
