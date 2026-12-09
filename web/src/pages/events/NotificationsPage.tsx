// Notification channel health, a test send, and the history of every notification attempt
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { StatefulButton } from '@hx/ui/interactions';
import { Send } from 'lucide-react';
import { testNotify } from '../../data/actions';
import { useCore } from '../../data/hooks';
import { eventsKey } from '../../data/sources';
import { useResource } from '../../data/store';
import { href } from '../../route';
import type { OpsEventsResponse } from '../../types';
import { LinkButton, MetaList, PageHeader, Section } from '../../ui/kit';
import { EventList } from './EventList';

export function NotificationsPage() {
  const { watchdog } = useCore();
  const ev = useResource<OpsEventsResponse>(eventsKey({ limit: 200 }), 10_000);
  const notify = watchdog?.notify;
  const history = (ev.data?.events ?? []).filter((e) => e.type.startsWith('notify.'));
  return (
    <>
      <PageHeader
        title="通知"
        description="崩溃, 熔断, 看护停用与资源告警会弹桌面通知 (notify-send)"
        actions={
          <StatefulButton size="sm" variant="outline" action={testNotify} pendingLabel="发送中" successLabel="已发送">
            <Send /> 发一条测试通知
          </StatefulButton>
        }
      />
      {notify &&
        (notify.available ? (
          <Alert variant="success">
            <AlertTitle>桌面通知通道可用</AlertTitle>
            <AlertDescription>来源进程 {notify.source ?? '未知'}; 崩溃与熔断会直接弹系统通知</AlertDescription>
          </Alert>
        ) : (
          <Alert variant="destructive">
            <AlertTitle>桌面通知不可用</AlertTitle>
            <AlertDescription>{notify.reason ?? '未探测到桌面会话'}; 看护仍会照常重启服务, 但不会提醒你; 事件流如实记下每次失败</AlertDescription>
          </Alert>
        ))}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Section title="通知记录" description="每次发送, 跳过与失败都在这里">
          <EventList events={history} loading={ev.loading} error={ev.error} empty="本次运行还没有发过通知" />
        </Section>
        <Section title="规则">
          <MetaList
            rows={[
              ['崩溃看护', watchdog ? (watchdog.enabled ? `开启, 每 ${Math.round(watchdog.intervalMs / 1000)}s 巡检` : '已关闭 (HX_WEBX_WATCHDOG=false)') : '—'],
              ['会通知', '异常退出, 熔断, 看护自动停用, 内存/CPU 超阈值'],
              ['同类告警', '资源告警 10 分钟内只发一次'],
            ]}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <LinkButton to={href({ page: 'monitor', tab: 'watchdog' })} size="xs" variant="outline">
              看护设置
            </LinkButton>
            <LinkButton to={href({ page: 'reminders' })} size="xs" variant="outline">
              定时提醒
            </LinkButton>
          </div>
        </Section>
      </div>
    </>
  );
}
