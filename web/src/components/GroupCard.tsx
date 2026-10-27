import { useState } from 'react';
import { Badge, Button, Card, CardContent, CardFooter, cn, type BadgeProps } from '@hx/ui';
import type { GroupMemberView, ServiceGroupView } from '../types';

type GroupState = 'ok' | 'partial' | 'idle';

const STATE_BADGE: Record<GroupState, BadgeProps['variant']> = {
  ok: 'success',
  partial: 'warning',
  idle: 'secondary',
};

const STATE_EDGE: Record<GroupState, string> = {
  ok: 'border-l-success',
  partial: 'border-l-warning',
  idle: 'border-l-muted-foreground/60',
};

/**
 * 成员行的底色与退化样式, 已注销成员降透明度并加删除线.
 */
function memberCls(m: GroupMemberView): string {
  if (m.missing) return 'bg-muted/40 opacity-55 line-through';
  if (m.runState === 'running') return 'bg-success/10';
  return 'bg-muted/40';
}

/**
 * 成员的运行态文案.
 */
function memberState(m: GroupMemberView): string {
  if (m.missing) return '已注销';
  if (m.runState === 'running') return '运行中';
  if (m.runState === 'failed') return '启动失败';
  if (m.online) return '在线(非托管)';
  return '未运行';
}

/**
 * 服务组卡片, 渲染组名, 组健康态, 按启动顺序编号的成员行与整组启停动作.
 */
export function GroupCard({
  group,
  busy,
  onStartAll,
  onStopAll,
  onEdit,
  onDelete,
  onOpenService,
  onLocateService,
}: {
  group: ServiceGroupView;
  busy: boolean;
  onStartAll: () => void;
  onStopAll: () => void;
  onEdit: () => void;
  onDelete: () => void;
  /** 打开该成员自己的网页, 参数为直连地址 */
  onOpenService: (url: string) => void;
  /** 在全部服务列表里定位该成员 */
  onLocateService: (name: string) => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  const stateCls: GroupState = group.healthy ? 'ok' : group.runningCount > 0 ? 'partial' : 'idle';
  const stateText = group.empty
    ? '空组'
    : group.healthy
      ? '运行中 ' + group.runningCount + '/' + group.total
      : group.runningCount > 0
        ? '部分运行 ' + group.runningCount + '/' + group.total
        : '未运行';

  return (
    <Card
      variant="solid"
      className={cn(
        'flex flex-col gap-3 border-l-[3px] p-4 transition-all',
        'hover:-translate-y-0.5 hover:border-border/80',
        STATE_EDGE[stateCls],
      )}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <h3
            className="max-w-full truncate text-[15.5px] font-bold tracking-[0.2px] text-foreground"
            title={group.name}
          >
            {group.title || group.name}
          </h3>
          <Badge variant="default" className="font-mono">{group.name}</Badge>
          <Badge variant={STATE_BADGE[stateCls]}>{stateText}</Badge>
          {group.autostart && (
            <Badge variant="outline" title="服务端(容器)被拉起时会把这一组服务一并带起来">
              开机自启
            </Badge>
          )}
        </div>
        <span
          className="shrink-0 pt-0.5 text-[11.5px] whitespace-nowrap text-muted-foreground tabular-nums"
          title="在线成员 / 已注册成员"
        >
          {group.onlineCount}/{group.total} 在线
        </span>
      </div>

      {group.description && <p className="m-0 text-[12.5px] text-muted-foreground">{group.description}</p>}

      <CardContent className="p-0">
        <ul className="m-0 flex list-none flex-col gap-[3px] p-0">
          {group.members.length === 0 && (
            <li className="rounded-[7px] border border-dashed border-border px-2 py-2 text-center text-[12.5px] text-muted-foreground">
              这个组还没有成员，点「编辑」加入服务
            </li>
          )}
          {group.membersView.map((m, i) => (
            <li
              key={m.name}
              className={cn(
                'flex min-w-0 items-center gap-2 rounded-[7px] px-2 py-[5px] text-[12.5px]',
                memberCls(m),
              )}
              title={m.reason ?? ''}
            >
              <span className="grid size-4 flex-none place-items-center rounded bg-accent text-[10px] font-bold text-muted-foreground tabular-nums">
                {i + 1}
              </span>
              <span
                aria-hidden
                className={cn(
                  'size-2.5 flex-none rounded-full ring-[3px]',
                  m.online ? 'bg-success ring-success/20' : 'bg-muted-foreground/60 ring-muted-foreground/20',
                )}
              />
              {m.url ? (
                <a
                  className="min-w-0 truncate font-mono text-xs text-foreground hover:text-link hover:underline"
                  href={m.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => {
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    onOpenService(m.url as string);
                  }}
                  title={`打开 ${m.name} 自己的网页 ${m.url}`}
                >
                  {m.name}
                </a>
              ) : (
                <span
                  className="min-w-0 cursor-default truncate font-mono text-xs text-muted-foreground hover:line-through"
                  title={m.reason ?? '该成员没有可用地址'}
                >
                  {m.name}
                </span>
              )}
              {m.port !== undefined && (
                <span className="flex-none font-mono text-[11px] text-muted-foreground">:{m.port}</span>
              )}
              <Button
                variant="ghost"
                size="icon-xs"
                className="flex-none opacity-45 hover:bg-accent hover:text-link hover:opacity-100"
                title="在「全部服务」里定位它（看启停 / 日志 / 看护）"
                aria-label={`在全部服务里定位 ${m.name}`}
                onClick={() => onLocateService(m.name)}
              >
                <span className="icon-[solar--eye-linear] size-3" aria-hidden />
              </Button>
              <span
                className={cn(
                  'ml-auto flex-none text-[11px]',
                  m.runState === 'running' ? 'text-success' : 'text-muted-foreground',
                )}
              >
                {memberState(m)}
              </span>
            </li>
          ))}
        </ul>
      </CardContent>

      <CardFooter className="mt-auto flex-wrap justify-between gap-2 border-t border-border px-0 pt-2.5 pb-0">
        {confirmDelete ? (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-xs text-warning">删除这个组？（只删编排，不动任何进程）</span>
            <Button size="sm" variant="destructive" onClick={onDelete}>
              确认删除
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
              取消
            </Button>
          </div>
        ) : (
          <>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="primary"
                disabled={busy || !group.canStartAll}
                title={
                  group.canStartAll
                    ? '按成员顺序逐个启动，每个都等端口就绪后再起下一个'
                    : '组内没有可启动的成员（没配启动命令 / 都已在运行）'
                }
                onClick={onStartAll}
              >
                {busy ? '处理中…' : '▶ 一键启动'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !group.canStopAll}
                title={
                  group.canStopAll
                    ? '按启动顺序反序停止（先停前端，再停后端）'
                    : '组内没有可由面板停止的成员（都不是面板启动的）'
                }
                onClick={onStopAll}
              >
                ■ 一键关闭
              </Button>
            </div>
            <div className="flex gap-0.5">
              <Button size="sm" variant="ghost" onClick={onEdit}>
                编辑
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
                删除
              </Button>
            </div>
          </>
        )}
      </CardFooter>
    </Card>
  );
}
