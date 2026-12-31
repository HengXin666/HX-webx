// Path routes and query filters of the panel; pure so the route test can assert them. See .agents/notes/implemented/architecture/2026-12-10-web-platform-ia-and-data-layer.md

export const SERVICE_TABS = ['overview', 'logs', 'config', 'resources', 'events'] as const;
export const MONITOR_TABS = ['resources', 'watchdog', 'ports'] as const;
export const SETTINGS_SECTIONS = ['general', 'credentials', 'ai', 'about'] as const;
export const NOTIFY_TABS = ['center', 'channels', 'rules', 'quiet'] as const;

export type ServiceTab = (typeof SERVICE_TABS)[number];
export type MonitorTab = (typeof MONITOR_TABS)[number];
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export type NotifyTab = (typeof NOTIFY_TABS)[number];

// /notifications/channels/new opens the editor for a channel that does not exist yet
export const NEW_CHANNEL = 'new';

export type Route =
  | { page: 'overview' }
  | { page: 'apps' }
  | { page: 'services' }
  | { page: 'service-new' }
  | { page: 'service'; name: string; tab: ServiceTab }
  | { page: 'groups' }
  | { page: 'group-new' }
  | { page: 'group'; name: string }
  | { page: 'group-edit'; name: string }
  | { page: 'monitor'; tab: MonitorTab }
  | { page: 'events' }
  | { page: 'notifications'; tab: NotifyTab }
  | { page: 'notify-channel'; id: string }
  | { page: 'reminders' }
  | { page: 'reminder-new' }
  | { page: 'reminder-edit'; id: string }
  | { page: 'settings'; section: SettingsSection };

export type Page = Route['page'];

export interface Parsed {
  route: Route;
  // false when the address was unknown, legacy or incomplete and the bar should be rewritten to href(route)
  canonical: boolean;
}

const OVERVIEW: Route = { page: 'overview' };

function oneOf<T extends string>(list: readonly T[], v: string | undefined): T | undefined {
  return list.find((x) => x === v);
}

function dec(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export function parsePath(pathname: string): Parsed {
  const segs = pathname.split('/').filter(Boolean).map(dec);
  const [a, b, c] = segs;
  const exact = (route: Route, len: number): Parsed => ({ route, canonical: segs.length === len });
  switch (a) {
    case undefined:
      return { route: OVERVIEW, canonical: false };
    case 'overview':
      return exact(OVERVIEW, 1);
    case 'apps':
      return exact({ page: 'apps' }, 1);
    case 'services': {
      if (b === undefined) return exact({ page: 'services' }, 1);
      if (b === 'new' && c === undefined) return exact({ page: 'service-new' }, 2);
      const tab = oneOf(SERVICE_TABS, c);
      return { route: { page: 'service', name: b, tab: tab ?? 'overview' }, canonical: tab !== undefined && segs.length === 3 };
    }
    case 'groups':
      if (b === undefined) return exact({ page: 'groups' }, 1);
      if (b === 'new' && c === undefined) return exact({ page: 'group-new' }, 2);
      if (c === 'edit') return exact({ page: 'group-edit', name: b }, 3);
      return { route: { page: 'group', name: b }, canonical: segs.length === 2 };
    case 'monitor': {
      const tab = oneOf(MONITOR_TABS, b);
      return { route: { page: 'monitor', tab: tab ?? 'resources' }, canonical: tab !== undefined && segs.length === 2 };
    }
    case 'resources':
      return { route: { page: 'monitor', tab: 'resources' }, canonical: false };
    case 'ops':
      return { route: { page: 'monitor', tab: 'watchdog' }, canonical: false };
    case 'events':
      return exact({ page: 'events' }, 1);
    case 'notifications': {
      if (b === 'channels' && c !== undefined) return exact({ page: 'notify-channel', id: c }, 3);
      const tab = oneOf(NOTIFY_TABS, b);
      return { route: { page: 'notifications', tab: tab ?? 'center' }, canonical: tab !== undefined && segs.length === 2 };
    }
    case 'autostart':
      return { route: { page: 'services' }, canonical: false };
    case 'reminders':
      if (b === undefined) return exact({ page: 'reminders' }, 1);
      if (b === 'new') return exact({ page: 'reminder-new' }, 2);
      if (c === 'edit') return exact({ page: 'reminder-edit', id: b }, 3);
      return { route: { page: 'reminders' }, canonical: false };
    case 'settings': {
      const section = oneOf(SETTINGS_SECTIONS, b);
      return { route: { page: 'settings', section: section ?? 'general' }, canonical: section !== undefined && segs.length === 2 };
    }
    default:
      return { route: OVERVIEW, canonical: false };
  }
}

const enc = encodeURIComponent;

export function pathOf(route: Route): string {
  switch (route.page) {
    case 'overview':
      return '/overview';
    case 'apps':
      return '/apps';
    case 'services':
      return '/services';
    case 'service-new':
      return '/services/new';
    case 'service':
      return `/services/${enc(route.name)}/${route.tab}`;
    case 'groups':
      return '/groups';
    case 'group-new':
      return '/groups/new';
    case 'group':
      return `/groups/${enc(route.name)}`;
    case 'group-edit':
      return `/groups/${enc(route.name)}/edit`;
    case 'monitor':
      return `/monitor/${route.tab}`;
    case 'events':
      return '/events';
    case 'notifications':
      return `/notifications/${route.tab}`;
    case 'notify-channel':
      return `/notifications/channels/${enc(route.id)}`;
    case 'reminders':
      return '/reminders';
    case 'reminder-new':
      return '/reminders/new';
    case 'reminder-edit':
      return `/reminders/${enc(route.id)}/edit`;
    case 'settings':
      return `/settings/${route.section}`;
  }
}

export type Query = Record<string, string | number | undefined | null>;

// Empty values are dropped so a cleared filter leaves a clean address
export function href(route: Route, query?: Query): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const s = qs.toString();
  return pathOf(route) + (s ? `?${s}` : '');
}

export const serviceHref = (name: string, tab: ServiceTab = 'overview', query?: Query) =>
  href({ page: 'service', name, tab }, query);
export const groupHref = (name: string) => href({ page: 'group', name });
