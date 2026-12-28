// /services/:name/:tab, one place for everything about a single service
import { lazy, Suspense } from 'react';
import { Badge } from '@hx/ui/ui/badge';
import { Tabs, TabsList, TabsTrigger } from '@hx/ui/ui/tabs';
import { useService } from '../../data/hooks';
import { respawnView, runStateView } from '../../domain/runState';
import { href, SERVICE_TABS, serviceHref, type ServiceTab } from '../../route';
import { Link, navigate } from '../../router';
import { EmptyState, LinkButton, Loading, StatusBadge } from '../../ui/kit';
import { ServiceIcon } from '../../ui/ServiceIcon';
import { ServiceEventsTab } from './ServiceEventsTab';
import { ServiceLogsTab } from './ServiceLogsTab';
import { ServiceOverviewTab } from './ServiceOverviewTab';
import { DeployResult } from './DeployResult';
import { OpenButton, PinSwitch, PrimaryAction, RedeployButton, ServiceConfirm, ServiceMenu } from './ServiceActions';
import { RegisterForm } from './RegisterForm';

const ServiceResourcesTab = lazy(() => import('./ServiceResourcesTab'));

const LABEL: Record<ServiceTab, string> = { overview: '概览', logs: '日志', config: '配置', resources: '资源', events: '事件' };

export function ServiceDetail({ name, tab }: { name: string; tab: ServiceTab }) {
  const { svc, loading } = useService(name);
  if (loading) return <Loading rows={2} />;
  if (!svc) {
    return (
      <EmptyState
        title={`没有名为 ${name} 的服务`}
        description="它可能已被移除或改名"
        action={<LinkButton to={href({ page: 'services' })} size="sm" variant="outline">返回服务列表</LinkButton>}
      />
    );
  }
  const rs = respawnView(svc.run.respawn);
  return (
    <>
      <div className="flex flex-wrap items-start gap-3">
        <ServiceIcon svc={svc} size="lg" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate font-mono text-lg font-semibold">{svc.name}</h1>
            <span className="font-mono text-sm text-muted-foreground">:{svc.port}</span>
            <StatusBadge view={runStateView(svc)} live={svc.run.state === 'running'} />
            {rs && <StatusBadge view={rs} />}
            <Link to={href({ page: 'services' }, { project: svc.project })}>
              <Badge variant="outline" className="hover:bg-accent">
                {svc.project}
              </Badge>
            </Link>
          </div>
          <p className="mt-0.5 truncate text-sm text-muted-foreground">{svc.description || '没有描述'}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <PinSwitch svc={svc} />
          <PrimaryAction svc={svc} />
          <RedeployButton svc={svc} />
          <OpenButton svc={svc} />
          <ServiceMenu svc={svc} />
        </div>
      </div>
      <DeployResult name={svc.name} />
      <Tabs value={tab} onValueChange={(v) => navigate(serviceHref(svc.name, v as ServiceTab))}>
        <TabsList variant="line">
          {SERVICE_TABS.map((t) => (
            <TabsTrigger key={t} value={t}>
              {LABEL[t]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === 'overview' && <ServiceOverviewTab svc={svc} />}
      {tab === 'logs' && <ServiceLogsTab svc={svc} />}
      {tab === 'config' && (
        <div className="max-w-2xl">
          <RegisterForm key={svc.name} editing={svc} onDone={() => navigate(serviceHref(svc.name))} />
        </div>
      )}
      {tab === 'resources' && (
        <Suspense fallback={<Loading rows={2} />}>
          <ServiceResourcesTab name={svc.name} />
        </Suspense>
      )}
      {tab === 'events' && <ServiceEventsTab name={svc.name} />}
      <ServiceConfirm />
    </>
  );
}
