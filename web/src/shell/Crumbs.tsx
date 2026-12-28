import { Fragment } from 'react';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@hx/ui/ui/breadcrumb';
import { href, type Route } from '../route';
import { Link } from '../router';
import { navItemOf } from './nav';

const TAB_LABEL: Record<string, string> = { overview: '概览', logs: '日志', config: '配置', resources: '资源', events: '事件' };
const EVENT_LABEL: Record<string, string> = { all: '全部', inbox: '通知中心' };
const SETTINGS_LABEL: Record<string, string> = { general: '通用', notifications: '通知', credentials: '凭据', ai: 'AI 接入', about: '关于' };

function trail(route: Route): Array<{ label: string; to?: string }> {
  const nav = navItemOf(route);
  const root = nav ? [{ label: nav.label, to: nav.to }] : [];
  switch (route.page) {
    case 'service':
      return [...root, { label: route.name, to: href(route) }, { label: TAB_LABEL[route.tab]! }];
    case 'service-new':
      return [...root, { label: '新建服务' }];
    case 'events':
      return route.tab === 'all' ? root : [...root, { label: EVENT_LABEL[route.tab]! }];
    case 'notify-channel':
      return [...root, { label: '通知', to: href({ page: 'settings', section: 'notifications' }) }, { label: route.id === 'new' ? '新建' : route.id }];
    case 'settings':
      return [...root, { label: SETTINGS_LABEL[route.section]! }];
    default:
      return root;
  }
}

export function Crumbs({ route }: { route: Route }) {
  const items = trail(route);
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        {items.map((c, i) => (
          <Fragment key={i}>
            {i > 0 && <BreadcrumbSeparator />}
            <BreadcrumbItem className="min-w-0">
              {i === items.length - 1 || !c.to ? (
                <BreadcrumbPage className="truncate">{c.label}</BreadcrumbPage>
              ) : (
                <BreadcrumbLink asChild>
                  <Link to={c.to} className="truncate">
                    {c.label}
                  </Link>
                </BreadcrumbLink>
              )}
            </BreadcrumbItem>
          </Fragment>
        ))}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
