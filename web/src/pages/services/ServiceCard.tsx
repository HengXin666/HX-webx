import { Card } from '@hx/ui/ui/card';
import { cn } from '@hx/ui/utils';
import { respawnView, runStateView } from '../../domain/runState';
import { serviceDirectUrl } from '../../directUrl';
import { serviceHref } from '../../route';
import { Link } from '../../router';
import type { ServiceView } from '../../types';
import { StatusBadge } from '../../ui/kit';
import { ServiceIcon } from '../../ui/ServiceIcon';
import { OpenButton, PinSwitch, PrimaryAction, ServiceMenu } from './ServiceActions';

export function ServiceCard({ svc }: { svc: ServiceView }) {
  const rs = respawnView(svc.run.respawn);
  const alert = rs?.tone === 'destructive' || (rs?.tone === 'warning' && rs.text.startsWith('熔断'));
  return (
    <Card className={cn('gap-3 p-3.5 transition-colors hover:border-ring/40', alert && 'border-destructive/50')}>
      <div className="flex min-w-0 items-start gap-3">
        <ServiceIcon svc={svc} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <Link to={serviceHref(svc.name)} className="truncate font-mono text-sm font-semibold hover:text-brand hover:underline">
              {svc.name}
            </Link>
            <a href={serviceDirectUrl(svc)} target="_blank" rel="noopener noreferrer" className="shrink-0 font-mono text-xs text-muted-foreground hover:text-brand hover:underline">
              :{svc.port}
            </a>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{svc.description || svc.startCommand || '—'}</p>
        </div>
        <ServiceMenu svc={svc} />
      </div>
      <div className="flex min-h-5 flex-wrap items-center gap-1.5">
        <StatusBadge view={runStateView(svc)} live={svc.run.state === 'running'} />
        {rs && <StatusBadge view={rs} />}
      </div>
      <div className="mt-auto flex items-center gap-1.5 border-t pt-2.5">
        <PrimaryAction svc={svc} size="xs" />
        <OpenButton svc={svc} size="xs" />
        <span className="ml-auto">
          <PinSwitch svc={svc} />
        </span>
      </div>
    </Card>
  );
}
