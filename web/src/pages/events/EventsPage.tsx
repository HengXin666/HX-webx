// /events is the unified stream filtered by query string; /events/inbox is the notification center
import { useMemo } from 'react';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@hx/ui/ui/tabs';
import { Search } from 'lucide-react';
import { useCore, useNotifySummary } from '../../data/hooks';
import { eventsKey } from '../../data/sources';
import { useResource } from '../../data/store';
import { href, type EventTab } from '../../route';
import { navigate, useQuery } from '../../router';
import type { OpsEventsResponse } from '../../types';
import { PageHeader } from '../../ui/kit';
import { CenterTab } from '../notifications/CenterTab';
import { CATEGORIES, categoryOf, EventList, LEVEL_LABEL } from './EventList';

const ALL = '__all__';

function EventTabs({ tab }: { tab: EventTab }) {
  const notify = useNotifySummary();
  return (
    <Tabs value={tab} onValueChange={(v) => navigate(href({ page: 'events', tab: v as EventTab }))}>
      <TabsList variant="line">
        <TabsTrigger value="all">全部事件</TabsTrigger>
        <TabsTrigger value="inbox">通知中心{notify && notify.unread > 0 ? ` (${notify.unread})` : ''}</TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export function EventsPage({ tab }: { tab: EventTab }) {
  if (tab === 'inbox') {
    return (
      <>
        <PageHeader title="事件" description="要你处理的事, 以及警告与错误级通知" />
        <EventTabs tab={tab} />
        <CenterTab />
      </>
    );
  }
  return <AllEvents />;
}

function AllEvents() {
  const [query, setQuery] = useQuery();
  const level = query.get('level') ?? '';
  const service = query.get('service') ?? '';
  const day = query.get('day') ?? '';
  const type = query.get('type') ?? '';
  const q = (query.get('q') ?? '').trim().toLowerCase();
  const { services } = useCore();
  const ev = useResource<OpsEventsResponse>(eventsKey({ limit: 200, level, service, day }), 5000);
  const shown = useMemo(
    () =>
      (ev.data?.events ?? [])
        .filter((e) => !type || categoryOf(e.type) === type)
        .filter((e) => !q || e.message.toLowerCase().includes(q) || (e.service ?? '').toLowerCase().includes(q) || e.type.includes(q)),
    [ev.data, type, q],
  );
  return (
    <>
      <PageHeader
        title="事件"
        description={`编排层动作记录, 每条带服务端时间戳, 按天落盘 · ${shown.length} 条 · ${((ev.data?.bytes ?? 0) / 1024).toFixed(1)} KB`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input size="sm" className="w-56" leading={<Search />} value={query.get('q') ?? ''} placeholder="搜索消息 / 服务 / 类型" onChange={(e) => setQuery({ q: e.target.value }, { replace: true })} />
          <ChipGroup size="sm" value={level || null} all="全部级别" onValueChange={(v) => setQuery({ level: v })}>
            {(['error', 'warn', 'info'] as const).map((l) => (
              <Chip key={l} value={l}>
                {LEVEL_LABEL[l]}
              </Chip>
            ))}
          </ChipGroup>
          <ChipGroup size="sm" value={type || null} all="全部类别" onValueChange={(v) => setQuery({ type: v })}>
            {CATEGORIES.map((c) => (
              <Chip key={c.key} value={c.key}>
                {c.label}
              </Chip>
            ))}
          </ChipGroup>
          <Select value={service || ALL} onValueChange={(v) => setQuery({ service: v === ALL ? '' : v })}>
            <SelectTrigger size="sm" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>全部服务</SelectItem>
              {services.map((s) => (
                <SelectItem key={s.name} value={s.name}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={day || ALL} onValueChange={(v) => setQuery({ day: v === ALL ? '' : v })}>
            <SelectTrigger size="sm" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>内存缓冲 (本次运行)</SelectItem>
              {(ev.data?.days ?? []).map((d) => (
                <SelectItem key={d} value={d}>
                  {d}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </PageHeader>
      <EventTabs tab="all" />
      <EventList events={shown} loading={ev.loading} error={ev.error} empty="没有匹配的事件" />
    </>
  );
}
