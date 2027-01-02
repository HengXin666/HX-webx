// App manager inline on the launcher: installed builds with check / update / rollback, unregistered programs to register,
// and the tidy report with a move-to-trash for what it lists. The scan only reads; nothing changes until a button is pressed
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@hx/ui/ui/alert';
import { Badge } from '@hx/ui/ui/badge';
import { Button } from '@hx/ui/ui/button';
import { ConfirmDialog } from '@hx/ui/ui/confirm-dialog';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@hx/ui/ui/item';
import { Switch } from '@hx/ui/ui/switch';
import { StatefulButton } from '@hx/ui/interactions';
import { Download, History, Plus, RefreshCw, Trash2, TriangleAlert, X } from 'lucide-react';
import type { AppsSnapshot, Finding, FindingKind, ScanReport } from '../../appTypes';
import { checkApp, registerCandidate, rollbackApp, trashPaths, updateApp } from '../../data/appActions';
import { useResource } from '../../data/store';
import { fmtBytes } from '../../domain/format';
import { useQuery } from '../../router';
import { EmptyState, Loading, Section } from '../../ui/kit';

const KIND: Record<FindingKind, { label: string; dot: 'warning' | 'destructive' | 'info' }> = {
  unregistered: { label: '未登记', dot: 'info' },
  duplicate: { label: '重复', dot: 'warning' },
  stale: { label: '旧版本', dot: 'warning' },
  'orphan-menu': { label: '孤立菜单项', dot: 'warning' },
  'orphan-unit': { label: '孤立单元', dot: 'warning' },
  'broken-link': { label: '断链', dot: 'destructive' },
};

const findingId = (f: Finding) => `${f.kind}:${f.app}`;

function Installed({ snap, restart }: { snap: AppsSnapshot; restart: boolean }) {
  const managed = snap.apps.filter((a) => a.managed);
  if (managed.length === 0) return <p className="px-4 text-sm text-muted-foreground">还没有登记过清单的应用; 从下面的未登记程序里登记</p>;
  return (
    <ItemGroup size="sm" className="px-2">
      {managed.map((a) => {
        const m = a.managed!;
        const newer = Boolean(m.latest && m.latest !== m.version);
        return (
          <Item key={a.id}>
            <ItemContent>
              <ItemTitle>
                {a.title}
                {m.version && <Badge variant="secondary">v{m.version}</Badge>}
                {newer && (
                  <Badge variant="outline" dot="info">
                    新版 {m.latest}
                  </Badge>
                )}
              </ItemTitle>
              <ItemDescription className="font-mono text-xs">
                {a.id}
                {m.source ? ` · ${m.source === 'manifest' ? '清单' : '扫描登记'}` : ''}
                {m.updatable ? '' : ' · 清单没有声明更新来源'}
              </ItemDescription>
            </ItemContent>
            <ItemActions reveal="always">
              <StatefulButton size="sm" variant="ghost" disabled={!m.updatable} action={() => checkApp(a.id)} pendingLabel="检查中" successLabel="已检查">
                <RefreshCw /> 检查
              </StatefulButton>
              <StatefulButton size="sm" variant={newer ? 'default' : 'outline'} disabled={!m.updatable} action={() => updateApp(a.id, restart)} pendingLabel="更新中" successLabel="已更新">
                <Download /> 更新
              </StatefulButton>
              <StatefulButton size="sm" variant="ghost" disabled={!m.previous} action={() => rollbackApp(a.id, restart)} pendingLabel="回滚中" successLabel="已回滚">
                <History /> 回滚
              </StatefulButton>
            </ItemActions>
          </Item>
        );
      })}
    </ItemGroup>
  );
}

function Candidates({ report }: { report: ScanReport }) {
  const fresh = report.candidates.filter((c) => !c.registered);
  if (fresh.length === 0) return <p className="px-4 text-sm text-muted-foreground">本机找到的程序都已登记</p>;
  return (
    <ItemGroup size="sm" className="px-2">
      {fresh.map((c) => (
        <Item key={c.key}>
          <ItemContent>
            <ItemTitle>
              {c.title}
              {c.version && <Badge variant="secondary">v{c.version}</Badge>}
              {c.running && (
                <Badge variant="outline" dot="success">
                  运行中
                </Badge>
              )}
            </ItemTitle>
            <ItemDescription className="truncate font-mono text-xs" title={c.appImage ?? c.unit ?? c.key}>
              {c.appImage ?? c.unit ?? c.desktopId ?? c.key}
            </ItemDescription>
          </ItemContent>
          <ItemActions reveal="always">
            <StatefulButton size="sm" variant="outline" action={() => registerCandidate(c.key)} pendingLabel="登记中" successLabel="已登记">
              <Plus /> 登记为 {c.suggestedId}
            </StatefulButton>
          </ItemActions>
        </Item>
      ))}
    </ItemGroup>
  );
}

function Findings({ report, onTrash }: { report: ScanReport; onTrash: (f: Finding) => void }) {
  const list = report.findings.filter((f) => f.kind !== 'unregistered');
  if (list.length === 0) return <p className="px-4 text-sm text-muted-foreground">没有要整理的: 没有重复, 旧版本, 孤立的菜单项或单元</p>;
  return (
    <ItemGroup size="sm" className="px-2">
      {list.map((f) => (
        <Item key={findingId(f)}>
          <ItemContent>
            <ItemTitle>
              <Badge variant="outline" dot={KIND[f.kind].dot}>
                {KIND[f.kind].label}
              </Badge>
              {f.app}
              {f.bytes ? <span className="ml-1 text-xs font-normal text-muted-foreground tabular-nums">{fmtBytes(f.bytes)}</span> : null}
            </ItemTitle>
            <ItemDescription className="text-xs">{f.reason}</ItemDescription>
            <ul className="mt-1 flex flex-col gap-0.5 font-mono text-[11px] text-muted-foreground">
              {f.paths.map((p) => (
                <li key={p} className="truncate" title={p}>
                  {p}
                </li>
              ))}
            </ul>
          </ItemContent>
          {(f.trash?.length ?? 0) > 0 && (
            <ItemActions reveal="always">
              <Button size="sm" variant="outline" onClick={() => onTrash(f)}>
                <Trash2 /> 移到回收站
              </Button>
            </ItemActions>
          )}
        </Item>
      ))}
    </ItemGroup>
  );
}

export function ManagePanel({ snap, onClose }: { snap: AppsSnapshot; onClose?: () => void }) {
  const report = useResource<ScanReport>(snap.manager.available ? 'appsScan' : null, 30_000);
  const [restart, setRestart] = useState(true);
  const [query, setQuery] = useQuery();
  const confirming = query.get('confirm') === 'trash' ? report.data?.findings.find((f) => findingId(f) === query.get('target')) : undefined;

  return (
    <Section
      className="motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-2 motion-safe:duration-200"
      title="整理与更新"
      description="扫描 ~/Apps, 开始菜单, hx-* 用户单元和进程, 只读; 更新先校验再切换符号链接, 旧版本留在 ~/Apps/.old 供回滚, 删除只进回收站"
      action={
        <>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <Switch size="sm" checked={restart} onCheckedChange={setRestart} aria-label="更新后重启运行中的应用" />
            更新后重启运行中的
          </label>
          <Button variant="ghost" size="icon-sm" aria-label="重新扫描" disabled={!snap.manager.available} onClick={report.refresh}>
            <RefreshCw />
          </Button>
          {onClose && (
            <Button variant="ghost" size="icon-sm" aria-label="收起" onClick={onClose}>
              <X />
            </Button>
          )}
        </>
      }
      flush
    >
      {!snap.manager.available ? (
        <div className="px-4">
          <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>应用管理不可用</AlertTitle>
            <AlertDescription>{snap.manager.reason ?? '守护进程没有启用它'}</AlertDescription>
          </Alert>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h3 className="px-4 text-xs font-medium text-muted-foreground">已登记</h3>
            <Installed snap={snap} restart={restart} />
          </div>
          {report.loading ? (
            <div className="px-4">
              <Loading rows={2} />
            </div>
          ) : !report.data ? (
            <div className="px-4">
              <EmptyState compact tone="destructive" title="扫描失败" description={report.error} />
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1">
                <h3 className="px-4 text-xs font-medium text-muted-foreground">未登记的程序</h3>
                <Candidates report={report.data} />
              </div>
              <div className="flex flex-col gap-1">
                <h3 className="px-4 text-xs font-medium text-muted-foreground">整理建议</h3>
                <Findings report={report.data} onTrash={(f) => setQuery({ confirm: 'trash', target: findingId(f) })} />
              </div>
              {(report.data.warnings?.length ?? 0) > 0 && (
                <ul className="px-4 text-xs text-muted-foreground">
                  {report.data.warnings!.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
      {confirming && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setQuery({ confirm: undefined, target: undefined }, { replace: true })}
          title={`移到回收站 · ${confirming.app}`}
          description={`${confirming.trash!.join('\n')}\n\n在文件管理器的回收站里可以还原`}
          confirmLabel="移到回收站"
          tone="destructive"
          onConfirm={async () => {
            await trashPaths(confirming.trash!);
            setQuery({ confirm: undefined, target: undefined }, { replace: true });
          }}
        />
      )}
    </Section>
  );
}
