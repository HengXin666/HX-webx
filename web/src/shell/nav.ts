// Sidebar: four pages; the label of the active page also feeds the breadcrumb
import type { LucideIcon } from 'lucide-react';
import { BookUser, ScrollText, Server, Settings } from 'lucide-react';
import { href, type Route } from '../route';

export type BadgeKey = 'services' | 'ports' | 'unread';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
  match: (r: Route) => boolean;
  badge?: BadgeKey;
}

export const NAV: NavItem[] = [
  { label: '服务', to: href({ page: 'services' }), icon: Server, match: (r) => r.page.startsWith('service'), badge: 'services' },
  { label: '地址簿', to: href({ page: 'ports' }), icon: BookUser, match: (r) => r.page === 'ports', badge: 'ports' },
  { label: '事件', to: href({ page: 'events', tab: 'all' }), icon: ScrollText, match: (r) => r.page === 'events', badge: 'unread' },
  {
    label: '设置',
    to: href({ page: 'settings', section: 'general' }),
    icon: Settings,
    match: (r) => r.page === 'settings' || r.page === 'notify-channel',
  },
];

export function navItemOf(route: Route): NavItem | undefined {
  return NAV.find((i) => i.match(route));
}
