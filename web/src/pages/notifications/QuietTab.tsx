// Quiet hours: inside the window nothing is pushed (errors optionally still are), but every alert still lands in the center
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Button } from '@hx/ui/ui/button';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Switch } from '@hx/ui/ui/switch';
import { StatefulButton } from '@hx/ui/interactions';
import { BellOff, BellRing } from 'lucide-react';
import { saveNotifyConfig } from '../../data/platformActions';
import { useResource } from '../../data/store';
import type { NotifyConfigView, QuietHours } from '../../platformTypes';
import { EmptyState, Loading, Section } from '../../ui/kit';
import { NOTIFY_CONFIG_PERIOD } from './ChannelsTab';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function QuietTab() {
  const cfg = useResource<NotifyConfigView>('notifyConfig', NOTIFY_CONFIG_PERIOD);
  if (cfg.loading) return <Loading rows={2} />;
  if (!cfg.data) return <EmptyState tone="destructive" title="读不到通知配置" description={cfg.error} />;
  return <QuietEditor key={JSON.stringify(cfg.data.quietHours)} cfg={cfg.data} />;
}

function QuietEditor({ cfg }: { cfg: NotifyConfigView }) {
  const [q, setQ] = useState<QuietHours>(cfg.quietHours);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof QuietHours>(k: K, v: QuietHours[K]) => setQ((x) => ({ ...x, [k]: v }));
  const dirty = JSON.stringify(q) !== JSON.stringify(cfg.quietHours);
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const overnight = q.start > q.end;

  const save = async () => {
    const bad =
      !HHMM.test(q.start) || !HHMM.test(q.end)
        ? '起止时间必须是 HH:MM'
        : q.start === q.end
          ? '起止时间不能相同'
          : !validZone(q.timezone)
            ? `不是有效的 IANA 时区: ${q.timezone}`
            : null;
    if (bad) {
      setError(bad);
      throw new Error(bad);
    }
    setError(null);
    await saveNotifyConfig({ quietHours: q }, q.enabled ? `免打扰: 每天 ${q.start} - ${q.end}` : '免打扰已关闭');
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Section title="免打扰时段" description="按下面的时区计算; 时段内的告警写成 notify.skipped 事件, 照样出现在通知中心">
        <div className="flex flex-col gap-4">
          <Field orientation="horizontal" label="开启免打扰">
            <Switch checked={q.enabled} onCheckedChange={(v) => set('enabled', v)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="开始">
              <Input type="time" value={q.start} disabled={!q.enabled} onChange={(e) => set('start', e.target.value)} />
            </Field>
            <Field label="结束" description={overnight ? '跨过午夜, 到第二天结束' : undefined}>
              <Input type="time" value={q.end} disabled={!q.enabled} onChange={(e) => set('end', e.target.value)} />
            </Field>
          </div>
          <Field label="时区" description="面板跑在容器里, 默认可能是 UTC; 填你所在地的 IANA 时区">
            <div className="flex gap-2">
              <Input
                className="font-mono"
                value={q.timezone}
                disabled={!q.enabled}
                spellCheck={false}
                onChange={(e) => set('timezone', e.target.value.trim())}
                placeholder="Asia/Shanghai"
              />
              {browserZone && browserZone !== q.timezone && (
                <Button type="button" size="sm" variant="outline" disabled={!q.enabled} onClick={() => set('timezone', browserZone)}>
                  用 {browserZone}
                </Button>
              )}
            </div>
          </Field>
          <Field orientation="horizontal" label="错误级告警照常推送" description="例如熔断, 看护停用, 部署失败">
            <Switch checked={q.allowErrors} disabled={!q.enabled} onCheckedChange={(v) => set('allowErrors', v)} />
          </Field>
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            {dirty && (
              <Button variant="ghost" onClick={() => setQ(cfg.quietHours)}>
                还原
              </Button>
            )}
            <StatefulButton disabled={!dirty} action={save} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
              保存
            </StatefulButton>
          </div>
        </div>
      </Section>
      {cfg.quietNow ? (
        <Alert variant="info">
          <BellOff />
          <AlertTitle>免打扰中</AlertTitle>
          <AlertDescription>
            现在处于 {cfg.quietHours.start} - {cfg.quietHours.end} ({cfg.quietHours.timezone}); 外部通知暂不发送
            {cfg.quietHours.allowErrors ? ', 错误级仍会推送' : ''}. 告警照样记进通知中心
          </AlertDescription>
        </Alert>
      ) : (
        <Alert variant="default">
          <BellRing />
          <AlertTitle>{cfg.quietHours.enabled ? '现在不在免打扰时段' : '免打扰未开启'}</AlertTitle>
          <AlertDescription>告警按路由规则即时推送</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
