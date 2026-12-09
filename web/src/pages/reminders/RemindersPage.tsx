// Timed desktop reminders: /reminders/new(?preset) and /reminders/:id/edit open the form, ?confirm=delete&target=<id> the delete dialog
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Card } from '@hx/ui/ui/card';
import { ConfirmDialog } from '@hx/ui/ui/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@hx/ui/ui/dropdown-menu';
import { Switch } from '@hx/ui/ui/switch';
import { cn } from '@hx/ui/utils';
import { AlarmClock, BellRing, Ellipsis, Pencil, Plus, Trash2, VolumeX } from 'lucide-react';
import { deleteReminder, quiet, setReminderEnabled, silenceReminder, triggerReminder } from '../../data/actions';
import { useReminders } from '../../data/hooks';
import { fmtCountdown } from '../../domain/format';
import { href, type Route } from '../../route';
import { navigate, setQuery, useQuery } from '../../router';
import type { Reminder } from '../../types';
import { EmptyState, LinkButton, Loading, PageHeader } from '../../ui/kit';
import { PRESETS } from './presets';
import { ReminderForm } from './ReminderForm';

const LIST = href({ page: 'reminders' });

function ReminderCard({ r }: { r: Reminder }) {
  return (
    <Card className={cn('gap-3 p-3.5', !r.enabled && 'opacity-60')}>
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
          <AlarmClock className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{r.name}</div>
          <div className="text-xs text-muted-foreground">每 {r.intervalMinutes} 分钟</div>
        </div>
        <Switch checked={r.enabled} onCheckedChange={(v) => quiet(setReminderEnabled(r.id, v))} aria-label={r.enabled ? '暂停' : '启用'} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={`${r.name} 的更多操作`}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => navigate(href({ page: 'reminder-edit', id: r.id }))}>
              <Pencil /> 编辑
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => quiet(silenceReminder(r.id, r.name))}>
              <VolumeX /> 停止正在播放的音效
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => setQuery({ confirm: 'delete', target: r.id })}>
              <Trash2 /> 删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div>
        <div className="text-sm">{r.title}</div>
        {r.body && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{r.body}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" dot={r.enabled ? 'success' : 'muted'}>
          {r.enabled ? fmtCountdown(r.nextInMs) : '已暂停'}
        </Badge>
        <Badge variant="outline" dot={r.sticky ? 'warning' : 'muted'}>
          {r.sticky ? '手动关闭' : '自动消失'}
        </Badge>
        <Badge variant="outline" dot={r.sound.kind === 'none' ? 'muted' : r.soundAvailable ? 'success' : 'destructive'}>
          {r.sound.kind === 'none' ? '静音' : r.soundAvailable ? '音效就绪' : '音效文件缺失'}
        </Badge>
        <span className="text-xs text-muted-foreground">已提醒 {r.fireCount} 次</span>
      </div>
      <div className="mt-auto border-t pt-2.5">
        <Button size="xs" onClick={() => triggerReminder(r.id, r.name)}>
          <BellRing /> 立即提醒
        </Button>
      </div>
    </Card>
  );
}

export function RemindersPage({ route }: { route: Extract<Route, { page: 'reminders' | 'reminder-new' | 'reminder-edit' }> }) {
  const list = useReminders(10_000);
  const [query] = useQuery();
  const items = list.data?.items ?? [];
  const active = items.filter((i) => i.enabled).length;
  const editing = route.page === 'reminder-edit' ? items.find((i) => i.id === route.id) : undefined;
  const preset = PRESETS[query.get('preset') ?? ''];
  const del = query.get('confirm') === 'delete' ? items.find((i) => i.id === query.get('target')) : undefined;
  return (
    <>
      <PageHeader
        title="提醒"
        description={items.length === 0 ? '还没有提醒; 选一个预设, 或者自己写一条' : `共 ${items.length} 条, ${active} 条在跑`}
        actions={
          <LinkButton to={href({ page: 'reminder-new' })} size="sm">
            <Plus /> 新建提醒
          </LinkButton>
        }
      />
      {list.loading ? (
        <Loading rows={2} />
      ) : items.length === 0 ? (
        <EmptyState
          title="快速开始"
          description="选一个预设, 改改再保存"
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {Object.entries(PRESETS).map(([key, p]) => (
                <LinkButton key={key} to={href({ page: 'reminder-new' }, { preset: key })} size="sm" variant="outline">
                  {p.label} <span className="text-xs text-muted-foreground">{p.hint}</span>
                </LinkButton>
              ))}
            </div>
          }
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-3">
          {items.map((r) => (
            <ReminderCard key={r.id} r={r} />
          ))}
        </div>
      )}
      {route.page === 'reminder-new' && list.data && (
        <ReminderForm key={query.get('preset') ?? 'blank'} initial={preset?.input ?? null} sounds={list.data?.sounds ?? []} onClose={() => navigate(LIST)} />
      )}
      {route.page === 'reminder-edit' && editing && <ReminderForm key={editing.id} id={editing.id} initial={editing} sounds={list.data?.sounds ?? []} onClose={() => navigate(LIST)} />}
      {del && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setQuery({ confirm: undefined, target: undefined }, { replace: true })}
          title={`删除提醒「${del.name}」`}
          confirmLabel="删除"
          tone="destructive"
          onConfirm={() => deleteReminder(del.id, del.name)}
        />
      )}
    </>
  );
}
