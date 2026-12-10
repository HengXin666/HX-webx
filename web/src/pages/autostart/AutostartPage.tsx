// /autostart/:tab — will the panel come back after a reboot (host layer), what it starts then (plan), and what happened (boots)
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { CopyField } from '@hx/ui/ui/copy-field';
import { Tabs, TabsList, TabsTrigger } from '@hx/ui/ui/tabs';
import { StatefulButton } from '@hx/ui/interactions';
import { CircleAlert, CircleCheck, Play, RefreshCw } from 'lucide-react';
import { runAutostart } from '../../data/actions';
import { useAutostartSummary, useCore } from '../../data/hooks';
import { get } from '../../data/api';
import { invalidate, useResource } from '../../data/store';
import { fmtAgo, fmtTime } from '../../domain/format';
import type { HostAutostartStatus } from '../../platformTypes';
import { AUTOSTART_TABS, href, type AutostartTab } from '../../route';
import { Link, navigate } from '../../router';
import { MetaList, PageHeader, Section } from '../../ui/kit';
import { BootsList } from './BootsTab';
import { PlanEditor } from './PlanTab';

const LABEL: Record<AutostartTab, string> = { overview: '概览', plan: '启动计划', boots: '开机记录' };
const INSTALL = 'cd <HX-webx 仓库目录> && ./scripts/install-autostart.sh';

export function AutostartPage({ tab }: { tab: AutostartTab }) {
  return (
    <>
      <PageHeader
        title="自启动"
        description="三层: 宿主开机拉起 Docker, Docker 拉起面板容器, 面板按计划拉起你的服务"
        actions={
          <StatefulButton size="sm" variant="outline" action={runAutostart} pendingLabel="编排中" successLabel="已执行">
            <Play /> 现在跑一轮计划
          </StatefulButton>
        }
      />
      <Tabs value={tab} onValueChange={(v) => navigate(href({ page: 'autostart', tab: v as AutostartTab }))}>
        <TabsList variant="line">
          {AUTOSTART_TABS.map((t) => (
            <TabsTrigger key={t} value={t}>
              {LABEL[t]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === 'overview' && <Overview />}
      {tab === 'plan' && <PlanEditor />}
      {tab === 'boots' && <BootsList />}
    </>
  );
}

function Check({ ok, children }: { ok: boolean | null; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      {ok === null ? (
        <Badge variant="outline">未知</Badge>
      ) : ok ? (
        <CircleCheck className="size-4 text-success" />
      ) : (
        <CircleAlert className="size-4 text-destructive" />
      )}
      {children}
    </span>
  );
}

// Forces a fresh probe (the server caches it for 60s), then lets the store refetch the cached answer
async function recheck() {
  await get('/api/autostart/host?refresh=1');
  invalidate('autostartHost');
}

function Overview() {
  // The host probe runs two host commands, so it is read once per visit and on demand, not polled
  const host = useResource<HostAutostartStatus>('autostartHost', 300_000);
  const summary = useAutostartSummary();
  const { info } = useCore();
  const h = host.data;
  const policyOk = h?.container.restartPolicy ? ['always', 'unless-stopped'].includes(h.container.restartPolicy) : null;
  const last = summary?.lastBoot;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {summary && !summary.enabled && (
          <Alert variant="warning">
            <AlertTitle>计划不会执行 (HX_WEBX_AUTOSTART=false)</AlertTitle>
            <AlertDescription>面板起来后不跑自启计划; 要改需改 docker-compose.yml 里的环境变量并重建容器</AlertDescription>
          </Alert>
        )}
        <Section
          title="重启后面板会回来吗"
          description={h ? `检查于 ${fmtAgo(h.checkedAt)}` : '经宿主通道读 systemctl 与 docker inspect'}
          action={
            <>
              {h && (
                <Badge variant="outline" dot={h.ready ? 'success' : 'warning'}>
                  {h.ready ? '已就绪' : '还没就绪'}
                </Badge>
              )}
              <StatefulButton size="xs" variant="ghost" action={recheck} pendingLabel="检查中">
                <RefreshCw /> 重新检查
              </StatefulButton>
            </>
          }
        >
          {host.error && !h ? (
            <Alert variant="destructive">
              <AlertDescription>{host.error}</AlertDescription>
            </Alert>
          ) : (
            <MetaList
              rows={[
                ['运行方式', h ? (h.inContainer ? '容器内 (推荐)' : '宿主直跑') : '—'],
                ['Docker 开机自启', h ? <Check ok={h.docker.enabled === 'unknown' ? null : h.docker.enabled === 'enabled'}>{h.docker.detail}</Check> : '—'],
                ['容器 restart policy', h ? <Check ok={policyOk}>{h.container.detail}</Check> : '—'],
                ['面板执行计划', h ? <Check ok={h.panelAutostart}>{h.panelAutostart ? 'HX_WEBX_AUTOSTART 开启' : 'HX_WEBX_AUTOSTART=false'}</Check> : '—'],
                ['面板自身', info ? `${info.autostartMode} · ${info.autostartDetail}` : '—'],
              ]}
            />
          )}
          {h && h.hints.length > 0 && (
            <ul className="mt-3 flex list-none flex-col gap-1 text-sm text-warning">
              {h.hints.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="一次性补齐宿主这两层" description="在宿主上跑一次仓库自带的脚本; 它不会重启容器, 重复跑也安全">
          <ol className="mb-3 list-decimal pl-5 text-sm leading-relaxed text-muted-foreground">
            <li>Docker 没开机自启时执行 systemctl enable docker (需要 sudo)</li>
            <li>容器 restart policy 不是 always / unless-stopped 时执行 docker update --restart unless-stopped hx-webx</li>
            <li>提示 HX_WEBX_AUTOSTART 的状态; 不改容器的环境变量</li>
          </ol>
          <CopyField size="sm" variant="muted" value={INSTALL} />
          <p className="mt-2 text-xs text-muted-foreground">跑完回来点「重新检查」. 面板没法替你执行它: 这些操作需要宿主的 root 权限</p>
        </Section>
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <Section
          title="启动计划"
          action={
            <Button size="xs" variant="outline" asChild>
              <Link to={href({ page: 'autostart', tab: 'plan' })}>编辑</Link>
            </Button>
          }
        >
          <p className="text-sm text-muted-foreground">
            {summary ? (summary.planItems === 0 ? '计划是空的, 开机时不会拉起任何服务' : `开机后按顺序拉起 ${summary.planItems} 项 (服务组或单个服务)`) : '—'}
          </p>
        </Section>
        <Section
          title="上次编排"
          action={
            <Button size="xs" variant="ghost" asChild>
              <Link to={href({ page: 'autostart', tab: 'boots' })}>全部记录</Link>
            </Button>
          }
        >
          {!last ? (
            <p className="text-sm text-muted-foreground">还没有记录</p>
          ) : (
            <Link to={href({ page: 'autostart-boot', at: last.at })} className="flex flex-col gap-1 rounded-md p-1 hover:bg-accent/50">
              <span className="flex items-center gap-2 text-sm font-medium">
                <Badge variant="outline" dot={last.ok ? 'success' : 'destructive'}>
                  {last.ok ? '全部成功' : '有失败'}
                </Badge>
                {last.trigger === 'boot' ? '面板启动时' : '手动触发'}
              </span>
              <span className="text-xs text-muted-foreground">
                {fmtTime(last.at)} · 用时 {(last.durationMs / 1000).toFixed(1)}s{last.note ? ` · ${last.note}` : ''}
              </span>
            </Link>
          )}
        </Section>
      </div>
    </div>
  );
}
