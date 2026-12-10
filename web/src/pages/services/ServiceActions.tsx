// Per-service actions: one primary (start or stop), open, and an overflow menu. Destructive ones go through a ConfirmDialog
// whose open state is ?confirm=<action>&target=<name>, so a pending confirmation survives refresh and back/forward
import { Button } from '@hx/ui/ui/button';
import { ConfirmDialog } from '@hx/ui/ui/confirm-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@hx/ui/ui/dropdown-menu';
import { StatefulButton } from '@hx/ui/interactions';
import { Switch } from '@hx/ui/ui/switch';
import { Copy, Ellipsis, ExternalLink, FileText, Pencil, Play, Rocket, Route as RouteIcon, Square, Trash2, Unplug, Zap } from 'lucide-react';
import { copyText, killService, quiet, setPinned, startService, stopService, terminateService, unregisterService } from '../../data/actions';
import { useCore } from '../../data/hooks';
import { redeployService } from '../../data/platformActions';
import { proxyUrl, serviceDirectUrl } from '../../directUrl';
import { serviceHref } from '../../route';
import { navigate, setQuery, useQuery } from '../../router';
import type { ServiceView } from '../../types';
import { Hint } from '../../ui/kit';

export type ConfirmAction = 'stop' | 'terminate' | 'kill' | 'remove' | 'redeploy';

const CONFIRM: Record<ConfirmAction, { title: string; description: string; label: string; destructive: boolean; run: (n: string) => Promise<unknown> }> = {
  stop: { title: '停止服务', description: '停止面板启动的进程组 (SIGTERM). 用户手动停止的服务看护不会回拉', label: '停止', destructive: false, run: stopService },
  terminate: { title: '优雅终止进程', description: '按端口反查进程并发送 SIGTERM; 不论是不是面板启动的. 注册项保留', label: '终止', destructive: true, run: terminateService },
  kill: { title: '强制杀死进程', description: '按端口反查进程并发送 SIGKILL, 进程没有机会清理. 注册项保留, 之后可再启动', label: '杀死', destructive: true, run: killService },
  redeploy: {
    title: '重新部署',
    description: '先跑启动前构建 (preStart), 成功后再停止旧进程并启动新的; 构建失败时旧实例保持运行. 构建较长时这里会一直等到它结束',
    label: '重新部署',
    destructive: false,
    run: (n) => redeployService(n, new URLSearchParams(window.location.search).get('pull') === '1'),
  },
  remove: { title: '移除注册', description: '只从注册表删除, 不杀进程; 它也会从所有服务组里消失', label: '移除', destructive: true, run: unregisterService },
};

export function useConfirm() {
  const [query, setQuery] = useQuery();
  const ask = (action: ConfirmAction, name: string) => setQuery({ confirm: action, target: name });
  const close = () => setQuery({ confirm: undefined, target: undefined, pull: undefined }, { replace: true });
  return { ask, action: query.get('confirm') as ConfirmAction | null, target: query.get('target'), pull: query.get('pull') === '1', close };
}

// One dialog per page, driven by the query string
export function ServiceConfirm() {
  const { action, target, pull, close } = useConfirm();
  const spec = action ? CONFIRM[action] : undefined;
  if (!spec || !target) return null;
  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => !o && close()}
      title={`${spec.title} · ${target}`}
      description={
        action === 'redeploy' ? (
          <span className="flex flex-col gap-3">
            <span>{spec.description}</span>
            <label className="flex items-start gap-2.5 text-foreground">
              <Switch className="mt-0.5" checked={pull} onCheckedChange={(v) => setQuery({ pull: v ? 1 : undefined }, { replace: true })} />
              <span className="flex flex-col">
                <span className="font-medium">先 git pull --ff-only</span>
                <span className="text-xs text-muted-foreground">拉取项目路径的最新提交; 有本地改动或已分叉时这一步失败, 不会改动任何东西</span>
              </span>
            </label>
          </span>
        ) : (
          spec.description
        )
      }
      confirmLabel={spec.label}
      tone={spec.destructive ? 'destructive' : 'default'}
      confirmText={action === 'remove' ? target : undefined}
      onConfirm={async () => {
        await spec.run(target);
        if (action === 'remove') navigate('/services', { replace: true });
      }}
    />
  );
}

export function PrimaryAction({ svc, size = 'sm' }: { svc: ServiceView; size?: 'sm' | 'xs' }) {
  const { info } = useCore();
  const { ask } = useConfirm();
  const run = svc.run;
  if (run.canStop) {
    return (
      <Button size={size} variant="outline" onClick={() => ask('stop', svc.name)}>
        <Square /> 停止
      </Button>
    );
  }
  const blocked = !run.canStart || info?.launchEnabled === false;
  const reason = run.startBlockedReason ?? (info?.launchEnabled === false ? '启动/停止已被 KILL_ENABLED=false 禁用' : undefined);
  const button = (
    <StatefulButton size={size} disabled={blocked} action={() => startService(svc.name)} pendingLabel="启动中" successLabel="已启动" errorLabel="失败">
      <Play /> 启动
    </StatefulButton>
  );
  return blocked && reason ? <Hint text={reason}><span>{button}</span></Hint> : button;
}

export function ServiceMenu({ svc, size = 'icon-sm' }: { svc: ServiceView; size?: 'icon-sm' | 'icon-xs' }) {
  const { ask } = useConfirm();
  const direct = serviceDirectUrl(svc);
  const proxied = proxyUrl(svc.name);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size={size} aria-label={`${svc.name} 的更多操作`}>
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="font-mono">{svc.name}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => window.open(direct, '_blank', 'noopener')}>
          <ExternalLink /> 打开直连地址
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => window.open(proxied, '_blank', 'noopener')}>
          <RouteIcon /> 经面板代理打开
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate(serviceHref(svc.name, 'logs'))}>
          <FileText /> 日志
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigate(serviceHref(svc.name, 'config'))}>
          <Pencil /> 编辑注册项
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!canRedeploy(svc)} onSelect={() => ask('redeploy', svc.name)}>
          <Rocket /> 重新部署…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copyText(direct, '直连地址')}>
          <Copy /> 复制直连地址
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void copyText(proxied, '代理地址')}>
          <Copy /> 复制代理地址
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => ask('terminate', svc.name)}>
          <Unplug /> 终止 (SIGTERM)
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={() => ask('kill', svc.name)}>
          <Zap /> 杀死 (SIGKILL)
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={() => ask('remove', svc.name)}>
          <Trash2 /> 移除注册
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function OpenButton({ svc, size = 'sm' }: { svc: ServiceView; size?: 'sm' | 'xs' }) {
  return (
    <Button size={size} variant="ghost" asChild>
      <a href={serviceDirectUrl(svc)} target="_blank" rel="noopener noreferrer">
        <ExternalLink /> 打开
      </a>
    </Button>
  );
}

// The server refuses a redeploy without both a workdir and a start command
export const canRedeploy = (svc: ServiceView) => Boolean(svc.workdir?.trim() && svc.startCommand?.trim());

export function RedeployButton({ svc }: { svc: ServiceView }) {
  const { ask } = useConfirm();
  if (!canRedeploy(svc)) return null;
  return (
    <Hint text="构建 (preStart) 成功后再重启; 可选先 git pull">
      <Button size="sm" variant="outline" onClick={() => ask('redeploy', svc.name)}>
        <Rocket /> 重新部署
      </Button>
    </Hint>
  );
}

// Pinned: brought up when the panel boots and never given up after crashes
export function PinSwitch({ svc }: { svc: ServiceView }) {
  return (
    <Hint text="常驻: 面板开机时拉起, 崩溃后一直退避重试, 永不放弃">
      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Switch size="sm" checked={svc.pinned === true} onCheckedChange={(v) => quiet(setPinned(svc.name, v))} aria-label={`${svc.name} 常驻`} />
        常驻
      </label>
    </Hint>
  );
}
