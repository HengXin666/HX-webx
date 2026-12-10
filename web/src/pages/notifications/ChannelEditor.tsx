// /notifications/channels/:id — edit the desktop channel or a webhook; /notifications/channels/new?preset= starts a webhook.
// Saved secrets never come back from the server: an empty URL or header value means "keep what is stored" (sent as omitted / ***)
import { useState } from 'react';
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { ConfirmDialog } from '@hx/ui/ui/confirm-dialog';
import { Field } from '@hx/ui/ui/field';
import { Input } from '@hx/ui/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@hx/ui/ui/select';
import { Switch } from '@hx/ui/ui/switch';
import { Textarea } from '@hx/ui/ui/textarea';
import { StatefulButton } from '@hx/ui/interactions';
import { Send, Trash2 } from 'lucide-react';
import { saveNotifyConfig, testChannel, toChannelInput } from '../../data/platformActions';
import { useResource } from '../../data/store';
import type { ChannelInput, MaskedWebhookChannel, NotifyConfigView, WebhookMethod } from '../../platformTypes';
import { href, NEW_CHANNEL } from '../../route';
import { navigate, setQuery, useQuery } from '../../router';
import { duplicateKeys, KeyValueList, toRecord, type KvRow } from '../../ui/KeyValueList';
import { EmptyState, LinkButton, Loading, PageHeader, Section } from '../../ui/kit';
import { NOTIFY_CONFIG_PERIOD } from './ChannelsTab';
import { PRESETS, TEMPLATE_KEYS, templateError } from './presets';

const MASK = '***';
const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const CHANNELS = href({ page: 'notifications', tab: 'channels' });

interface Draft {
  id: string;
  name: string;
  enabled: boolean;
  url: string;
  method: WebhookMethod;
  headers: KvRow[];
  bodyTemplate: string;
  addRule: boolean;
}

function draftOf(c: MaskedWebhookChannel | undefined, presetKey: string | null): Draft {
  if (c) {
    // Stored header values are hidden; an empty field keeps the stored one
    const headers = Object.keys(c.headers).map((key) => ({ key, value: '' }));
    return { id: c.id, name: c.name, enabled: c.enabled, url: '', method: c.method, headers, bodyTemplate: c.bodyTemplate ?? '', addRule: false };
  }
  const p = PRESETS.find((x) => x.key === presetKey) ?? PRESETS[PRESETS.length - 1]!;
  const headers = Object.entries(p.headers).map(([key, value]) => ({ key, value }));
  return { id: p.id, name: p.name, enabled: true, url: p.url, method: p.method, headers, bodyTemplate: p.bodyTemplate, addRule: true };
}

export function ChannelEditorPage({ id }: { id: string }) {
  const cfg = useResource<NotifyConfigView>('notifyConfig', NOTIFY_CONFIG_PERIOD);
  if (cfg.loading) return <Loading rows={3} />;
  if (!cfg.data) return <EmptyState tone="destructive" title="读不到通知配置" description={cfg.error} />;
  const existing = cfg.data.channels.find((c) => c.id === id);
  if (id !== NEW_CHANNEL && !existing) {
    return (
      <EmptyState
        title={`没有名为 ${id} 的渠道`}
        action={
          <LinkButton to={CHANNELS} size="sm" variant="outline">
            返回渠道
          </LinkButton>
        }
      />
    );
  }
  if (existing?.type === 'desktop') return <DesktopEditor cfg={cfg.data} />;
  return <WebhookEditor key={id} cfg={cfg.data} channel={existing as MaskedWebhookChannel | undefined} />;
}

function DesktopEditor({ cfg }: { cfg: NotifyConfigView }) {
  const desktop = cfg.channels.find((c) => c.type === 'desktop')!;
  const [name, setName] = useState(desktop.name);
  const [enabled, setEnabled] = useState(desktop.enabled);
  const save = () =>
    saveNotifyConfig(
      { channels: cfg.channels.map((c) => toChannelInput(c.id === 'desktop' ? { ...desktop, name: name.trim() || '桌面通知', enabled } : c)) },
      '桌面通知已保存',
    );
  return (
    <>
      <PageHeader
        title="桌面通知"
        description="经 notify-send 发到宿主当前的桌面会话; 离开桌面就收不到, 需要时另加 webhook"
        actions={<TestButton id="desktop" name={desktop.name} />}
      />
      <Section className="max-w-2xl">
        <div className="flex flex-col gap-4">
          {!cfg.desktop.available && (
            <Alert variant="warning">
              <AlertDescription>{cfg.desktop.reason ?? '未探测到桌面会话'}</AlertDescription>
            </Alert>
          )}
          <Field label="显示名">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field orientation="horizontal" label="启用" description="停用后任何规则都不会发到桌面">
            <Switch checked={enabled} onCheckedChange={setEnabled} />
          </Field>
          <div className="flex justify-end gap-2">
            <LinkButton to={CHANNELS} variant="ghost">
              返回
            </LinkButton>
            <StatefulButton action={save} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
              保存
            </StatefulButton>
          </div>
        </div>
      </Section>
    </>
  );
}

function TestButton({ id, name, disabled }: { id: string; name: string; disabled?: boolean }) {
  return (
    <StatefulButton
      size="sm"
      variant="outline"
      disabled={disabled}
      action={() => testChannel(id, name)}
      pendingLabel="发送中"
      successLabel="已发送"
      errorLabel="失败"
    >
      <Send /> 发一条测试
    </StatefulButton>
  );
}

function WebhookEditor({ cfg, channel }: { cfg: NotifyConfigView; channel: MaskedWebhookChannel | undefined }) {
  const [query] = useQuery();
  const preset = PRESETS.find((p) => p.key === query.get('preset'));
  const [d, setD] = useState<Draft>(() => draftOf(channel, query.get('preset')));
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const isNew = !channel;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setD((x) => ({ ...x, [k]: v }));
    setDirty(true);
  };
  const tplError = templateError(d.bodyTemplate);
  const stored = new Set(Object.keys(channel?.headers ?? {}));

  const save = async () => {
    const id = d.id.trim();
    const bad =
      (isNew && !ID_RE.test(id) && 'id 只能是小写字母, 数字和中划线, 最长 32') ||
      (isNew && id === NEW_CHANNEL && 'id 不能是 new') ||
      (isNew && cfg.channels.some((c) => c.id === id) && `已有 id 为 ${id} 的渠道`) ||
      (isNew && !d.url.trim() && '请填写地址') ||
      (duplicateKeys(d.headers).length > 0 && `请求头重复: ${duplicateKeys(d.headers).join(', ')}`) ||
      tplError;
    if (bad) {
      setError(bad);
      throw new Error(bad);
    }
    setError(null);
    const headers = toRecord(d.headers.map((r) => (r.value === '' && stored.has(r.key.trim()) ? { ...r, value: MASK } : r)));
    const next: ChannelInput = {
      id,
      type: 'webhook',
      name: d.name.trim() || id,
      enabled: d.enabled,
      ...(d.url.trim() ? { url: d.url.trim() } : {}),
      method: d.method,
      headers,
      bodyTemplate: d.bodyTemplate,
    };
    const channels = isNew ? [...cfg.channels.map(toChannelInput), next] : cfg.channels.map((c) => (c.id === id ? next : toChannelInput(c)));
    const rules = isNew && d.addRule ? [...cfg.rules, { kinds: ['*'], minLevel: 'warn' as const, channels: [id] }] : undefined;
    try {
      await saveNotifyConfig({ channels, ...(rules ? { rules } : {}) }, `已保存渠道 ${next.name}`);
    } catch (e) {
      setError((e as Error).message);
      throw e;
    }
    setDirty(false);
    if (isNew) navigate(href({ page: 'notify-channel', id }), { replace: true });
  };

  const remove = () =>
    saveNotifyConfig({ channels: cfg.channels.filter((c) => c.id !== channel?.id).map(toChannelInput) }, `已删除渠道 ${channel?.name}`).then(() =>
      navigate(CHANNELS, { replace: true }),
    );

  return (
    <>
      <PageHeader
        title={isNew ? '新建 webhook 渠道' : `编辑渠道 · ${channel.name}`}
        description={isNew ? (preset?.hint ?? '任何能接收 HTTP 请求的推送服务都可以用') : '地址与请求头的值不回显; 留空表示沿用已保存的'}
        actions={
          !isNew && (
            <>
              <TestButton id={channel.id} name={channel.name} disabled={dirty} />
              <Button size="sm" variant="ghost" onClick={() => setQuery({ confirm: 'delete-channel' })}>
                <Trash2 /> 删除
              </Button>
            </>
          )
        }
      />
      <Section className="max-w-3xl">
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="id" required={isNew} description={isNew ? '小写字母, 数字, 中划线; 路由规则用它引用' : 'id 不可改'}>
              <Input className="font-mono" value={d.id} disabled={!isNew} spellCheck={false} onChange={(e) => set('id', e.target.value.toLowerCase())} />
            </Field>
            <Field label="显示名">
              <Input value={d.name} onChange={(e) => set('name', e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
            <Field label="方法">
              <Select value={d.method} onValueChange={(v) => set('method', v as WebhookMethod)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['POST', 'PUT', 'GET'] as const).map((m) => (
                    <SelectItem key={m} value={m}>
                      {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="地址" required={isNew} description="可以用占位符, 发送时按 URL 编码代入">
              <Input
                className="font-mono"
                value={d.url}
                spellCheck={false}
                placeholder={channel ? `已保存: ${channel.urlMasked} (留空沿用)` : 'https://…'}
                onChange={(e) => set('url', e.target.value)}
              />
            </Field>
          </div>
          <Field label="请求头" description={stored.size > 0 ? '已保存的值不显示, 留空沿用; 改了名字的请求头要重新填值' : '例如 Authorization: Bearer …'}>
            <KeyValueList
              rows={d.headers}
              onChange={(rows) => set('headers', rows)}
              keyPlaceholder="Authorization"
              valuePlaceholder="Bearer …"
              addLabel="添加请求头"
              valueHint={(r) => (stored.has(r.key.trim()) ? '已保存 (不显示), 留空沿用' : undefined)}
            />
          </Field>
          <Field
            label="请求体模板 (JSON)"
            error={tplError ?? undefined}
            description={
              <span>
                占位符按 JSON 字符串转义代入:{' '}
                {TEMPLATE_KEYS.map((k) => (
                  <Badge key={k} variant="secondary" className="mr-1 font-mono">{`{{${k}}}`}</Badge>
                ))}
                留空发送默认 JSON
              </span>
            }
          >
            <Textarea className="min-h-28 font-mono text-xs" value={d.bodyTemplate} spellCheck={false} onChange={(e) => set('bodyTemplate', e.target.value)} />
          </Field>
          <Field orientation="horizontal" label="启用">
            <Switch checked={d.enabled} onCheckedChange={(v) => set('enabled', v)} />
          </Field>
          {isNew && (
            <Field orientation="horizontal" label="同时加一条规则: 所有警告与错误都发到这里" description="不勾也能之后在「路由规则」里配">
              <Switch checked={d.addRule} onCheckedChange={(v) => set('addRule', v)} />
            </Field>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <LinkButton to={CHANNELS} variant="ghost">
              返回
            </LinkButton>
            <StatefulButton action={save} pendingLabel="保存中" successLabel="已保存" errorLabel="未保存">
              {isNew ? '创建渠道' : '保存'}
            </StatefulButton>
          </div>
        </div>
      </Section>
      {channel && query.get('confirm') === 'delete-channel' && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setQuery({ confirm: undefined }, { replace: true })}
          title={`删除渠道 · ${channel.name}`}
          description="已保存的地址和请求头一并删除; 只发往它的规则会被清掉"
          confirmLabel="删除"
          tone="destructive"
          onConfirm={remove}
        />
      )}
    </>
  );
}
