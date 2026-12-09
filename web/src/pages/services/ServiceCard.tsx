import { Badge } from '@hx/ui/ui/badge';
import { Card } from '@hx/ui/ui/card';
import { cn } from '@hx/ui/utils';
import { respawnView, runStateView } from '../../domain/runState';
import { groupHref, serviceHref } from '../../route';
import { Link } from '../../router';
import type { ServiceView } from '../../types';
import { Hint, StatusBadge } from '../../ui/kit';
import { ServiceIcon } from '../../ui/ServiceIcon';
import { OpenButton, PrimaryAction, ServiceMenu } from './ServiceActions';

export function ServiceCard({ svc }: { svc: ServiceView }) {
  const rs = respawnView(svc.run.respawn);
  const alert = rs?.tone === 'destructive' || (rs?.tone === 'warning' && rs.text.startsWith('熔断'));
  const groups = svc.groups ?? [];
  return (
    <Card className={cn('gap-3 p-3.5 transition-colors hover:border-ring/40', alert && 'border-destructive/50')}>
      <div className="flex min-w-0 items-start gap-3">
        <ServiceIcon svc={svc} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <Link to={serviceHref(svc.name)} className="truncate font-mono text-sm font-semibold hover:text-brand hover:underline">
              {svc.name}
            </Link>
            <span className="shrink-0 font-mono text-xs text-muted-foreground">:{svc.port}</span>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{svc.description || svc.startCommand || '—'}</p>
        </div>
        <ServiceMenu svc={svc} />
      </div>
      <div className="flex min-h-5 flex-wrap items-center gap-1.5">
        <StatusBadge view={runStateView(svc)} live={svc.run.state === 'running'} />
        {rs && <StatusBadge view={rs} />}
        {svc.critical && (
          <Hint text="基建级服务: 连崩也不会自动停用看护, 改为退避重试直到回来">
            <Badge variant="secondary">基建</Badge>
          </Hint>
        )}
        {svc.ttlMs > 0 && <Badge variant="secondary">TTL</Badge>}
        {groups.slice(0, 2).map((g) => (
          <Link key={g} to={groupHref(g)}>
            <Badge variant="outline" className="hover:bg-accent">{g}</Badge>
          </Link>
        ))}
        {groups.length > 2 && <Badge variant="outline">+{groups.length - 2}</Badge>}
      </div>
      <div className="mt-auto flex items-center gap-1.5 border-t pt-2.5">
        <PrimaryAction svc={svc} size="xs" />
        <OpenButton svc={svc} size="xs" />
      </div>
    </Card>
  );
}
