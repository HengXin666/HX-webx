import { Fragment } from 'react';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@hx/ui/ui/breadcrumb';
import { groupHref, href, type Route } from '../route';
import { Link } from '../router';
import { navItemOf } from './nav';

const TAB_LABEL: Record<string, string> = { overview: '概览', logs: '日志', config: '配置', resources: '资源', events: '事件' };
const NOTIFY_LABEL: Record<string, string> = { center: '通知中心', channels: '渠道', rules: '路由规则', quiet: '免打扰' };
const AUTOSTART_LABEL: Record<string, string> = { plan: '启动计划', boots: '开机记录' };
const SETTINGS_LABEL: Record<string, string> = { general: '通用', credentials: '凭据', ai: 'AI 接入', about: '关于' };

function trail(route: Route): Array<{ label: string; to?: string }> {
  const nav = navItemOf(route);
  const root = nav ? [{ label: nav.label, to: nav.to }] : [];
  switch (route.page) {
    case 'service':
      return [...root, { label: route.name, to: href(route) }, { label: TAB_LABEL[route.tab]! }];
    case 'service-new':
      return [...root, { label: '注册服务' }];
    case 'group':
      return [...root, { label: route.name }];
    case 'group-edit':
      return [...root, { label: route.name, to: groupHref(route.name) }, { label: '编辑' }];
    case 'group-new':
      return [...root, { label: '新建服务组' }];
    case 'reminder-new':
      return [...root, { label: '新建' }];
    case 'reminder-edit':
      return [...root, { label: '编辑' }];
    case 'notifications':
      return [...root, { label: NOTIFY_LABEL[route.tab]! }];
    case 'notify-channel':
      return [...root, { label: '渠道', to: href({ page: 'notifications', tab: 'channels' }) }, { label: route.id === 'new' ? '新建' : route.id }];
    case 'autostart':
      return route.tab === 'overview' ? root : [...root, { label: AUTOSTART_LABEL[route.tab]! }];
    case 'autostart-boot':
      return [...root, { label: '开机记录', to: href({ page: 'autostart', tab: 'boots' }) }, { label: new Date(route.at).toLocaleString('zh-CN', { hour12: false }) }];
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
