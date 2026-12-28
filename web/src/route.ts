// Path routes and query filters of the panel; pure so the route test can assert them. See .agents/notes/implemented/architecture/2026-12-10-web-platform-ia-and-data-layer.md

export const SERVICE_TABS = ['overview', 'logs', 'config', 'resources', 'events'] as const;
export const SETTINGS_SECTIONS = ['general', 'notifications', 'credentials', 'ai', 'about'] as const;
export const EVENT_TABS = ['all', 'inbox'] as const;

export type ServiceTab = (typeof SERVICE_TABS)[number];
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
export type EventTab = (typeof EVENT_TABS)[number];

// /settings/notifications/new opens the editor for a channel that does not exist yet
export const NEW_CHANNEL = 'new';

export type Route =
  | { page: 'services' }
  | { page: 'service-new' }
  | { page: 'service'; name: string; tab: ServiceTab }
  | { page: 'ports' }
  | { page: 'events'; tab: EventTab }
  | { page: 'settings'; section: SettingsSection }
  | { page: 'notify-channel'; id: string };

export type Page = Route['page'];

export interface Parsed {
  route: Route;
  // false when the address was unknown, legacy or incomplete and the bar should be rewritten to href(route)
  canonical: boolean;
}

const SERVICES: Route = { page: 'services' };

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
  const legacy = (route: Route): Parsed => ({ route, canonical: false });
  switch (a) {
    case 'services': {
      if (b === undefined) return exact(SERVICES, 1);
      if (b === 'new' && c === undefined) return exact({ page: 'service-new' }, 2);
      const tab = oneOf(SERVICE_TABS, c);
      return { route: { page: 'service', name: b, tab: tab ?? 'overview' }, canonical: tab !== undefined && segs.length === 3 };
    }
    case 'ports':
      return exact({ page: 'ports' }, 1);
    case 'events': {
      if (b === undefined) return exact({ page: 'events', tab: 'all' }, 1);
      const tab = oneOf(EVENT_TABS, b);
      if (tab === undefined || tab === 'all') return legacy({ page: 'events', tab: 'all' });
      return exact({ page: 'events', tab }, 2);
    }
    case 'settings': {
      if (b === 'notifications' && c !== undefined) return exact({ page: 'notify-channel', id: c }, 3);
      const section = oneOf(SETTINGS_SECTIONS, b);
      return { route: { page: 'settings', section: section ?? 'general' }, canonical: section !== undefined && segs.length === 2 };
    }
    // Pages folded into the four above
    case 'monitor':
      return legacy(b === 'ports' ? { page: 'ports' } : SERVICES);
    case 'notifications':
      if (b === 'channels' && c !== undefined) return legacy({ page: 'notify-channel', id: c });
      return legacy(b === 'channels' || b === 'rules' || b === 'quiet' ? { page: 'settings', section: 'notifications' } : { page: 'events', tab: 'inbox' });
    case 'ops':
      return legacy({ page: 'events', tab: 'all' });
    default:
      return legacy(SERVICES);
  }
}

const enc = encodeURIComponent;

export function pathOf(route: Route): string {
  switch (route.page) {
    case 'services':
      return '/services';
    case 'service-new':
      return '/services/new';
    case 'service':
      return `/services/${enc(route.name)}/${route.tab}`;
    case 'ports':
      return '/ports';
    case 'events':
      return route.tab === 'all' ? '/events' : `/events/${route.tab}`;
    case 'settings':
      return `/settings/${route.section}`;
    case 'notify-channel':
      return `/settings/notifications/${enc(route.id)}`;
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

export const serviceHref = (name: string, tab: ServiceTab = 'overview', query?: Query) => href({ page: 'service', name, tab }, query);
