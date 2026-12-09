// Ordered member rows: the name opens the member's own page, the eye goes to its service detail
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia, ItemMeta, ItemTitle } from '@hx/ui/ui/item';
import { Eye } from 'lucide-react';
import { serviceHref } from '../../route';
import { Link } from '../../router';
import type { GroupMemberView } from '../../types';
import { Hint } from '../../ui/kit';

function memberState(m: GroupMemberView): { text: string; dot: 'success' | 'destructive' | 'muted' | 'warning' } {
  if (m.missing) return { text: '已注销', dot: 'warning' };
  if (m.runState === 'running') return { text: '运行中', dot: 'success' };
  if (m.runState === 'failed') return { text: '启动失败', dot: 'destructive' };
  if (m.online) return { text: '在线 (非托管)', dot: 'success' };
  return { text: '未运行', dot: 'muted' };
}

export function GroupMembers({ members }: { members: GroupMemberView[] }) {
  if (members.length === 0) return <p className="py-2 text-center text-sm text-muted-foreground">这个组还没有成员, 编辑组来加入服务</p>;
  return (
    <ItemGroup size="sm">
      {members.map((m, i) => {
        const st = memberState(m);
        return (
          <Item key={m.name} className={m.missing ? 'opacity-60' : undefined}>
            <ItemMedia>
              <Badge variant="secondary" className="size-5 justify-center p-0 tabular-nums">
                {i + 1}
              </Badge>
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="font-mono font-normal">
                {m.url ? (
                  <Hint text={`打开 ${m.name} 自己的网页 ${m.url}`}>
                    <a href={m.url} target="_blank" rel="noopener noreferrer" className="hover:text-brand hover:underline">
                      {m.name}
                    </a>
                  </Hint>
                ) : (
                  <Hint text={m.reason ?? '该成员没有可用地址'}>
                    <span className="text-muted-foreground">{m.name}</span>
                  </Hint>
                )}
                {m.port !== undefined && <span className="ml-1.5 text-xs text-muted-foreground">:{m.port}</span>}
              </ItemTitle>
            </ItemContent>
            <ItemMeta>
              <Badge variant="outline" dot={st.dot}>
                {st.text}
              </Badge>
            </ItemMeta>
            {!m.missing && (
              <ItemActions reveal="always">
                <Button size="icon-xs" variant="ghost" asChild aria-label={`查看 ${m.name}`}>
                  <Link to={serviceHref(m.name)}>
                    <Eye />
                  </Link>
                </Button>
              </ItemActions>
            )}
          </Item>
        );
      })}
    </ItemGroup>
  );
}
