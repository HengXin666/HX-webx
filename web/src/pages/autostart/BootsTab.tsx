// Boot reports, newest first; /autostart/boots/:at shows one report item by item with each member's outcome
import { Alert, AlertDescription } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMeta, ItemTitle, ItemTrigger } from '@hx/ui/ui/item';
import { useResource } from '../../data/store';
import { fmtTime } from '../../domain/format';
import type { BootItemResult, BootReport } from '../../platformTypes';
import { groupHref, href, serviceHref } from '../../route';
import { Link } from '../../router';
import { EmptyState, LinkButton, Loading, MetaList, PageHeader, Section } from '../../ui/kit';

const RESULT: Record<BootItemResult, { text: string; dot: 'success' | 'muted' | 'destructive' | 'warning' }> = {
  started: { text: '已启动', dot: 'success' },
  skipped: { text: '跳过', dot: 'muted' },
  failed: { text: '失败', dot: 'destructive' },
  partial: { text: '部分成功', dot: 'warning' },
  not_ready: { text: '未就绪', dot: 'warning' },
  missing: { text: '已不存在', dot: 'warning' },
};

const ACTION_DOT = { started: 'success', stopped: 'muted', skipped: 'muted', failed: 'destructive' } as const;
const ACTION_TEXT = { started: '已启动', stopped: '已停止', skipped: '跳过', failed: '失败' } as const;

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

function useBoots() {
  return useResource<BootReport[]>('autostartBoots', 30_000);
}

function tally(r: BootReport): string {
  const c = new Map<BootItemResult, number>();
  for (const i of r.items) c.set(i.result, (c.get(i.result) ?? 0) + 1);
  return [...c].map(([k, n]) => `${RESULT[k].text} ${n}`).join(' · ') || '没有任何项';
}

export function BootsList() {
  const boots = useBoots();
  if (boots.loading) return <Loading rows={3} />;
  const list = boots.data ?? [];
  return (
    <Section title="每次编排一份报告" description="面板启动时与手动触发都会记; 保留最新 100 份">
      {boots.error && (
        <Alert variant="destructive" className="mb-2">
          <AlertDescription>{boots.error}</AlertDescription>
        </Alert>
      )}
      {list.length === 0 ? (
        <EmptyState compact title="还没有开机记录" description="面板下次启动, 或点「现在跑一轮计划」后出现在这里" />
      ) : (
        <ItemGroup>
          {list.map((r) => (
            <Item key={r.at} variant="outline" className="mb-1.5">
              <Badge variant="outline" dot={r.ok ? 'success' : 'destructive'} className="w-20 justify-start">
                {r.ok ? '成功' : '有失败'}
              </Badge>
              <ItemContent>
                <ItemTitle>
                  <ItemTrigger asChild>
                    <Link to={href({ page: 'autostart-boot', at: r.at })}>{fmtTime(r.at)}</Link>
                  </ItemTrigger>
                  <Badge variant="secondary">{r.trigger === 'boot' ? '开机' : '手动'}</Badge>
                </ItemTitle>
                <ItemDescription>
                  {tally(r)}
                  {r.note ? ` · ${r.note}` : ''}
                </ItemDescription>
              </ItemContent>
              <ItemMeta className="tabular-nums">{secs(r.durationMs)}</ItemMeta>
            </Item>
          ))}
        </ItemGroup>
      )}
    </Section>
  );
}

export function BootDetail({ at }: { at: number }) {
  const boots = useBoots();
  const back = (
    <LinkButton to={href({ page: 'autostart', tab: 'boots' })} size="sm" variant="outline">
      返回开机记录
    </LinkButton>
  );
  if (boots.loading) return <Loading rows={3} />;
  const r = boots.data?.find((x) => x.at === at);
  if (!r) return <EmptyState title="没有这次编排的记录" description="它可能已超出保留的 100 份" action={back} />;
  return (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {r.trigger === 'boot' ? '开机编排' : '手动编排'} · {fmtTime(r.at)}
            <Badge variant="outline" dot={r.ok ? 'success' : 'destructive'}>
              {r.ok ? '全部成功' : '有失败'}
            </Badge>
          </span>
        }
        description={`${tally(r)} · 用时 ${secs(r.durationMs)}${r.note ? ` · ${r.note}` : ''}`}
        actions={back}
      />
      {r.items.length === 0 && <EmptyState compact title="这一轮计划是空的" />}
      {r.items.map((i, n) => (
        <Section
          key={`${i.kind}:${i.name}`}
          title={
            <span className="flex items-center gap-2">
              <Badge variant="secondary" className="size-5 justify-center p-0 tabular-nums">
                {n + 1}
              </Badge>
              <Link to={i.kind === 'group' ? groupHref(i.name) : serviceHref(i.name)} className="font-mono hover:text-brand hover:underline">
                {i.name}
              </Link>
              <Badge variant="outline">{i.kind === 'group' ? '服务组' : '服务'}</Badge>
              <Badge variant="outline" dot={RESULT[i.result].dot}>
                {RESULT[i.result].text}
              </Badge>
            </span>
          }
          description={i.message}
        >
          <MetaList
            rows={[
              ['开始', fmtTime(i.startedAt)],
              ['延时', secs(i.delayMs)],
              ['用时', secs(i.durationMs)],
              ['就绪', i.ready === null ? '没有等待' : i.ready ? '已通过健康检查' : '等待超时'],
            ]}
          />
          {i.members.length > 0 && (
            <ItemGroup size="sm" className="mt-2">
              {i.members.map((m) => (
                <Item key={m.name}>
                  <ItemMeta className="w-40 shrink-0 truncate font-mono">
                    <Link to={serviceHref(m.name)} className="hover:text-brand hover:underline">
                      {m.name}
                    </Link>
                  </ItemMeta>
                  <Badge variant="outline" dot={ACTION_DOT[m.action]}>
                    {ACTION_TEXT[m.action]}
                  </Badge>
                  <ItemContent>
                    <ItemDescription lines={2}>{m.message}</ItemDescription>
                  </ItemContent>
                  {m.readyMs != null && <ItemMeta className="tabular-nums">{m.readyMs}ms</ItemMeta>}
                </Item>
              ))}
            </ItemGroup>
          )}
        </Section>
      ))}
    </>
  );
}
