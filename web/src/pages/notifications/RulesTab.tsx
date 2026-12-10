// Routing rules: which alert kinds at which minimum level go to which channels. An alert matching several rules is sent once per channel
import { useState } from 'react';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { Chip, ChipGroup } from '@hx/ui/ui/chip-group';
import { Field } from '@hx/ui/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { StatefulButton } from '@hx/ui/interactions';
import { Plus, Trash2, Undo2 } from 'lucide-react';
import { saveNotifyConfig } from '../../data/platformActions';
import { useResource } from '../../data/store';
import type { NotifyConfigView, NotifyLevel, RouteRule } from '../../platformTypes';
import { EmptyState, Loading, Section } from '../../ui/kit';
import { NOTIFY_CONFIG_PERIOD } from './ChannelsTab';

// The kinds the server routes today; '*' and prefixes match more
export const KINDS: { value: string; label: string }[] = [
  { value: '*', label: '全部' },
  { value: 'service.*', label: '服务类全部' },
  { value: 'service.restarted', label: '崩溃后自动重启' },
  { value: 'service.circuit_open', label: '连崩熔断' },
  { value: 'service.auto_disabled', label: '看护自动停用' },
  { value: 'deploy.failed', label: '重新部署失败' },
  { value: 'autostart.failed', label: '开机自启有失败' },
];

const LEVELS: { value: NotifyLevel; label: string }[] = [
  { value: 'info', label: '信息及以上' },
  { value: 'warn', label: '警告及以上' },
  { value: 'error', label: '只有错误' },
];

export function RulesTab() {
  const cfg = useResource<NotifyConfigView>('notifyConfig', NOTIFY_CONFIG_PERIOD);
  if (cfg.loading) return <Loading rows={3} />;
  if (!cfg.data) return <EmptyState tone="destructive" title="读不到通知配置" description={cfg.error} />;
  return <RulesEditor key={JSON.stringify(cfg.data.rules)} cfg={cfg.data} />;
}

function RulesEditor({ cfg }: { cfg: NotifyConfigView }) {
  const [rules, setRules] = useState<RouteRule[]>(cfg.rules);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(rules) !== JSON.stringify(cfg.rules);
  const kinds = [
    ...KINDS,
    ...[...new Set(cfg.rules.flatMap((r) => r.kinds))].filter((k) => !KINDS.some((x) => x.value === k)).map((k) => ({ value: k, label: k })),
  ];
  const set = (i: number, patch: Partial<RouteRule>) => setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  const save = async () => {
    const bad = rules.findIndex((r) => r.kinds.length === 0 || r.channels.length === 0);
    if (bad >= 0) {
      const m = `第 ${bad + 1} 条规则至少要选一种告警和一个渠道`;
      setError(m);
      throw new Error(m);
    }
    setError(null);
    await saveNotifyConfig({ rules }, '路由规则已保存');
  };

  return (
    <Section
      title="路由规则"
      description="命中任一规则就发往它的渠道; 没有规则命中的告警只记进通知中心. 资源告警只进事件流, 不会推送"
      action={
        <>
          {dirty && (
            <Button size="xs" variant="ghost" onClick={() => setRules(cfg.rules)}>
              <Undo2 /> 还原
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => setRules((rs) => [...rs, { kinds: ['*'], minLevel: 'warn', channels: [] }])}>
            <Plus /> 加一条
          </Button>
          <StatefulButton size="xs" disabled={!dirty} action={save} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
            保存
          </StatefulButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {rules.length === 0 && <EmptyState compact title="没有规则" description="所有告警都只记进通知中心, 不会推送到任何地方" />}
        {rules.map((r, i) => (
          <div key={i} className="flex flex-col gap-3 rounded-lg border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <Badge variant="secondary">规则 {i + 1}</Badge>
              <Button size="icon-xs" variant="ghost" aria-label={`删除规则 ${i + 1}`} onClick={() => setRules((rs) => rs.filter((_, j) => j !== i))}>
                <Trash2 />
              </Button>
            </div>
            <Field label="哪些告警">
              <ChipGroup type="multiple" size="sm" value={r.kinds} onValueChange={(v) => set(i, { kinds: v })}>
                {kinds.map((k) => (
                  <Chip key={k.value} value={k.value}>
                    {k.label}
                  </Chip>
                ))}
              </ChipGroup>
            </Field>
            <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
              <Field label="最低级别">
                <Select value={r.minLevel} onValueChange={(v) => set(i, { minLevel: v as NotifyLevel })}>
                  <SelectTrigger size="sm" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LEVELS.map((l) => (
                      <SelectItem key={l.value} value={l.value}>
                        {l.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="发往">
                <ChipGroup type="multiple" size="sm" value={r.channels} onValueChange={(v) => set(i, { channels: v })}>
                  {cfg.channels.map((c) => (
                    <Chip key={c.id} value={c.id}>
                      {c.name}
                      {!c.enabled && ' (已停用)'}
                    </Chip>
                  ))}
                </ChipGroup>
              </Field>
            </div>
          </div>
        ))}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
    </Section>
  );
}
