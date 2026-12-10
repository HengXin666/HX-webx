// /notifications/:tab — the in-panel center plus where alerts go (channels, routing rules, quiet hours)
import { Badge } from '@hx/ui/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@hx/ui/ui/tabs';
import { useNotifySummary } from '../../data/hooks';
import { href, NOTIFY_TABS, type NotifyTab } from '../../route';
import { navigate } from '../../router';
import { PageHeader } from '../../ui/kit';
import { CenterTab } from './CenterTab';
import { ChannelsTab } from './ChannelsTab';
import { QuietTab } from './QuietTab';
import { RulesTab } from './RulesTab';

const LABEL: Record<NotifyTab, string> = { center: '通知中心', channels: '渠道', rules: '路由规则', quiet: '免打扰' };

export function NotificationsPage({ tab }: { tab: NotifyTab }) {
  const summary = useNotifySummary();
  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            通知
            {summary?.quietNow && (
              <Badge variant="outline" dot="info">
                免打扰中
              </Badge>
            )}
          </span>
        }
        description="看护, 部署与自启的告警先按路由规则选渠道, 再经免打扰过滤后发出; 每条都记在通知中心"
      />
      <Tabs value={tab} onValueChange={(v) => navigate(href({ page: 'notifications', tab: v as NotifyTab }))}>
        <TabsList variant="line">
          {NOTIFY_TABS.map((t) => (
            <TabsTrigger key={t} value={t}>
              {LABEL[t]}
              {t === 'center' && summary && summary.unread > 0 && (
                <Badge variant="secondary" className="ml-1 h-4 px-1 text-[10px]">
                  {summary.unread}
                </Badge>
              )}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === 'center' && <CenterTab />}
      {tab === 'channels' && <ChannelsTab />}
      {tab === 'rules' && <RulesTab />}
      {tab === 'quiet' && <QuietTab />}
    </>
  );
}
