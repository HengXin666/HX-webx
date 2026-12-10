import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { CopyField } from '@hx/ui/ui/copy-field';
import { Code } from 'lucide-react';
import { useNow } from '../../data/hooks';
import { uptimeSec } from '../../data/snapshot';
import { useResource } from '../../data/store';
import { fmtDuration, fmtTime } from '../../domain/format';
import { healthView, respawnView, SOURCE_LABEL } from '../../domain/runState';
import { proxyUrl, serviceDirectUrl } from '../../directUrl';
import { groupHref, href } from '../../route';
import { Link } from '../../router';
import type { LogResult, ServiceView } from '../../types';
import { MetaList, Section, StatusBadge } from '../../ui/kit';

export function ServiceOverviewTab({ svc }: { svc: ServiceView }) {
  const run = svc.run;
  const rs = respawnView(run.respawn);
  const full = svc.startCommand ? `cd ${svc.workdir ?? '.'} && ${svc.startCommand}` : '';
  const now = useNow(5000, run.state === 'running');
  // The exit log is read only while a failed service is on screen; the snapshot does not carry log tails
  const exitLog = useResource<LogResult>(run.state === 'failed' ? `logs/${svc.name}?tail=40` : null, 10_000);
  const recentLog = (exitLog.data?.content ?? '').trim();
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-4">
        {run.state === 'failed' && recentLog && (
          <Alert variant="destructive">
            <AlertTitle>进程已退出, 日志末尾</AlertTitle>
            <AlertDescription>
              <CopyField value={recentLog} multiline maxHeight={220} variant="ghost" size="sm" className="mt-2 w-full" />
            </AlertDescription>
          </Alert>
        )}
        <Section title="访问">
          <div className="flex flex-col gap-3">
            <CopyField label="直连地址" value={serviceDirectUrl(svc)} size="sm" />
            <CopyField label="代理地址" value={proxyUrl(svc.name)} size="sm" description="经面板代理访问; 统一认证会在这里代填下游凭据" />
          </div>
        </Section>
        <Section title="部署">
          <div className="flex flex-col gap-3">
            {svc.workdir ? (
              <CopyField
                label="项目路径"
                value={svc.workdir}
                size="sm"
                actions={
                  <Button size="xs" variant="ghost" onClick={() => window.open(`vscode://file${svc.workdir}`, '_blank')}>
                    <Code /> VSCode
                  </Button>
                }
              />
            ) : (
              <p className="text-sm text-muted-foreground">没有配置项目路径; 在「配置」里填上就能用 VSCode 打开并作为启动目录</p>
            )}
            {svc.startCommand && <CopyField label="启动命令" value={svc.startCommand} size="sm" />}
            {full && <CopyField label="完整命令" value={full} size="sm" description="cd 到项目路径再启动, 可直接粘进终端" />}
            {svc.preStart && <CopyField label="启动前构建 (preStart)" value={svc.preStart} size="sm" description="每次从面板或自启启动前在项目路径下执行; 看护的崩溃重启不跑它" />}
            <MetaList
              rows={[
                ['环境变量', svc.env && Object.keys(svc.env).length > 0 ? <span className="font-mono">{Object.keys(svc.env).join(' · ')}</span> : '无'],
                ['就绪等待', svc.readyTimeoutMs ? `${svc.readyTimeoutMs / 1000}s` : '默认 8s'],
                ['停止宽限', svc.stopTimeoutMs !== undefined ? `${svc.stopTimeoutMs / 1000}s` : '默认 5s'],
              ]}
            />
          </div>
        </Section>
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <Section title="状态">
          <MetaList
            rows={[
              ['健康', <StatusBadge view={healthView(svc)} />],
              ['运行', run.state === 'running' ? `PID ${run.pid ?? '—'} · 已运行 ${fmtDuration(uptimeSec(run.startedAt, now))}` : run.state === 'unmanaged' ? '未托管' : run.state],
              run.note ? ['说明', run.note] : null,
              [
                '看护',
                <span className="flex items-center gap-2">
                  {rs ? <StatusBadge view={rs} /> : '未托管, 看护不碰它'}
                  <Link to={href({ page: 'monitor', tab: 'watchdog' }, { q: svc.name })} className="text-xs text-brand hover:underline">
                    管理
                  </Link>
                </span>,
              ],
              svc.healthPath ? ['健康检查', <span className="font-mono">{svc.healthPath}</span>] : null,
            ]}
          />
        </Section>
        <Section title="注册">
          <MetaList
            rows={[
              ['来源', SOURCE_LABEL[svc.source]],
              ['注册于', fmtTime(svc.createdAt)],
              ['更新于', fmtTime(svc.updatedAt)],
              ['TTL', svc.ttlMs > 0 ? `到 ${fmtTime(svc.updatedAt + svc.ttlMs)}` : '长期'],
              [
                '服务组',
                (svc.groups ?? []).length === 0 ? (
                  '—'
                ) : (
                  <span className="flex flex-wrap gap-1">
                    {svc.groups.map((g) => (
                      <Link key={g} to={groupHref(g)}>
                        <Badge variant="outline" className="hover:bg-accent">{g}</Badge>
                      </Link>
                    ))}
                  </span>
                ),
              ],
            ]}
          />
        </Section>
      </div>
    </div>
  );
}
