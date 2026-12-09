// Bell in the top bar: the same attention list the overview shows, one click from any page
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { Popover, PopoverContent, PopoverTrigger } from '@hx/ui/ui/popover';
import { Separator } from '@hx/ui/ui/separator';
import { useState } from 'react';
import { BellIcon, CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import type { AttentionItem } from '../domain/attention';
import { href } from '../route';
import { Link } from '../router';
import { LinkButton } from '../ui/kit';

export function Bell({ items }: { items: AttentionItem[] }) {
  const [open, setOpen] = useState(false);
  const urgent = items.filter((i) => i.level !== 'info').length;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="relative" aria-label={`需要处理 ${urgent} 项`}>
          <BellIcon />
          {urgent > 0 && (
            <Badge variant="destructive" className="absolute -top-0.5 -right-0.5 h-4 min-w-4 px-1 text-[10px]">
              {urgent}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-2">
        <div className="px-2 pt-1 pb-2 text-sm font-medium">需要处理</div>
        {items.length === 0 ? (
          <div className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground">
            <CircleCheck className="size-4 text-success" /> 没有需要你处理的事
          </div>
        ) : (
          <ItemGroup size="sm" className="max-h-80 overflow-y-auto">
            {items.map((i) => (
              <Item key={i.id}>
                <ItemMedia>
                  {i.level === 'error' ? <CircleAlert className="size-4 text-destructive" /> : <TriangleAlert className="size-4 text-warning" />}
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    <ItemTrigger asChild>
                      <Link to={i.to} onClick={() => setOpen(false)}>
                        {i.title}
                      </Link>
                    </ItemTrigger>
                  </ItemTitle>
                  <ItemDescription lines={2}>{i.detail}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
          </ItemGroup>
        )}
        <Separator className="my-2" />
        <div className="flex justify-end gap-1">
          <LinkButton to={href({ page: 'events' })} size="xs" variant="ghost" onClick={() => setOpen(false)}>
            事件流
          </LinkButton>
          <LinkButton to={href({ page: 'overview' })} size="xs" variant="ghost" onClick={() => setOpen(false)}>
            总览
          </LinkButton>
        </div>
      </PopoverContent>
    </Popover>
  );
}
