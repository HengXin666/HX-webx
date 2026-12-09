// Sidebar sections; the label of the active page also feeds the breadcrumb
import type { LucideIcon } from 'lucide-react';
import { AlarmClock, Bell, Cpu, LayoutDashboard, Layers, Plug, Power, ScrollText, Server, Settings, ShieldCheck } from 'lucide-react';
import { href, type Route } from '../route';

export type BadgeKey = 'attention' | 'services' | 'watchdog' | 'unread' | 'autostart' | 'reminders';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  match: (r: Route) => boolean;
  badge?: BadgeKey;
}

export const NAV: { label?: string; items: NavItem[] }[] = [
  {
    items: [
      { label: '总览', to: href({ page: 'overview' }), icon: LayoutDashboard, match: (r) => r.page === 'overview', badge: 'attention' },
      { label: '服务', to: href({ page: 'services' }), icon: Server, match: (r) => r.page.startsWith('service'), badge: 'services' },
      { label: '部署', to: href({ page: 'groups' }), icon: Layers, match: (r) => r.page.startsWith('group') },
    ],
  },
  {
    label: '监控',
    items: [
      { label: '资源', to: href({ page: 'monitor', tab: 'resources' }), icon: Cpu, match: (r) => r.page === 'monitor' && r.tab === 'resources' },
      { label: '看护', to: href({ page: 'monitor', tab: 'watchdog' }), icon: ShieldCheck, match: (r) => r.page === 'monitor' && r.tab === 'watchdog', badge: 'watchdog' },
      { label: '端口', to: href({ page: 'monitor', tab: 'ports' }), icon: Plug, match: (r) => r.page === 'monitor' && r.tab === 'ports' },
    ],
  },
  {
    label: '事件与通知',
    items: [
      { label: '事件', to: href({ page: 'events' }), icon: ScrollText, match: (r) => r.page === 'events' },
      { label: '通知', to: href({ page: 'notifications', tab: 'center' }), icon: Bell, match: (r) => r.page === 'notifications' || r.page === 'notify-channel', badge: 'unread' },
    ],
  },
  {
    label: '本机',
    items: [
      { label: '自启动', to: href({ page: 'autostart', tab: 'overview' }), icon: Power, match: (r) => r.page.startsWith('autostart'), badge: 'autostart' },
      { label: '提醒', to: href({ page: 'reminders' }), icon: AlarmClock, match: (r) => r.page.startsWith('reminder'), badge: 'reminders' },
      { label: '设置', to: href({ page: 'settings', section: 'general' }), icon: Settings, match: (r) => r.page === 'settings' },
    ],
  },
];

export function navItemOf(route: Route): NavItem | undefined {
  for (const s of NAV) for (const i of s.items) if (i.match(route)) return i;
  return undefined;
}
