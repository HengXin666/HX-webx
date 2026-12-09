// Start-all / stop-all plus the edit and delete menu of one group; delete confirms through ?confirm=delete-group&target=<name>
import { Button } from '@hx/ui/ui/button';
import { ConfirmDialog } from '@hx/ui/ui/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@hx/ui/ui/dropdown-menu';
import { StatefulButton } from '@hx/ui/interactions';
import { Ellipsis, Pencil, Play, Square, Trash2 } from 'lucide-react';
import { deleteGroup, startGroup, stopGroup } from '../../data/actions';
import { href } from '../../route';
import { navigate, setQuery, useQuery } from '../../router';
import type { ServiceGroupView } from '../../types';
import { Hint } from '../../ui/kit';

export function GroupActions({ group, size = 'sm' }: { group: ServiceGroupView; size?: 'sm' | 'xs' }) {
  return (
    <div className="flex items-center gap-1.5">
      <Hint text={group.canStartAll ? '按成员顺序逐个启动, 每个都等端口就绪后再起下一个' : '组内没有可启动的成员 (没配启动命令 / 都已在运行)'}>
        <span>
          <StatefulButton size={size} disabled={!group.canStartAll} action={() => startGroup(group.name)} pendingLabel="启动中" successLabel="已启动">
            <Play /> 一键启动
          </StatefulButton>
        </span>
      </Hint>
      <Hint text={group.canStopAll ? '按启动顺序反序停止' : '组内没有可由面板停止的成员'}>
        <span>
          <StatefulButton size={size} variant="outline" disabled={!group.canStopAll} action={() => stopGroup(group.name)} pendingLabel="停止中" successLabel="已关闭">
            <Square /> 一键关闭
          </StatefulButton>
        </span>
      </Hint>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size={size === 'xs' ? 'icon-xs' : 'icon-sm'} aria-label={`${group.name} 的更多操作`}>
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => navigate(href({ page: 'group-edit', name: group.name }))}>
            <Pencil /> 编辑
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setQuery({ confirm: 'delete-group', target: group.name })}>
            <Trash2 /> 删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export function GroupConfirm() {
  const [query] = useQuery();
  const target = query.get('target');
  if (query.get('confirm') !== 'delete-group' || !target) return null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && setQuery({ confirm: undefined, target: undefined }, { replace: true })}
      title={`删除服务组 · ${target}`}
      description="只删编排, 不动任何进程; 成员服务的注册项也保留"
      confirmLabel="删除"
      tone="destructive"
      onConfirm={async () => {
        await deleteGroup(target);
        navigate(href({ page: 'groups' }), { replace: true });
      }}
    />
  );
}
