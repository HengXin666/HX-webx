// Which request feeds which store key. Swapping the core keys to one /api/snapshot call is a change to planFetch only
import { enc, get } from './api';

export const CORE_KEYS = ['services', 'groups', 'info', 'watchdog', 'autostart'] as const;

const URLS: Record<string, string> = {
  services: '/api/services',
  groups: '/api/groups',
  info: '/api/info',
  watchdog: '/api/ops/watchdog',
  autostart: '/api/autostart',
  reminders: '/api/reminders',
  resources: '/api/ops/resources',
  credentials: '/api/credentials',
  coverage: '/api/credentials/coverage',
};

// Parametric keys: events?<qs>, logs/<name>?tail=N, resources/<name>, port/<n>
function urlOf(key: string): string {
  if (key in URLS) return URLS[key]!;
  if (key.startsWith('events')) return `/api/ops/events${key.slice('events'.length)}`;
  const [kind, rest = ''] = key.split(/\/(.*)/s);
  const [name = '', qs] = rest.split('?');
  if (kind === 'logs') return `/api/services/${enc(name)}/logs${qs ? `?${qs}` : ''}`;
  if (kind === 'resources') return `/api/ops/resources/${enc(name)}`;
  if (kind === 'port') return `/api/ports/${enc(name)}`;
  throw new Error(`未知数据键: ${key}`);
}

export interface FetchPlan {
  id: string;
  keys: string[];
  run: () => Promise<Record<string, unknown>>;
}

export function planFetch(keys: string[]): FetchPlan[] {
  return keys.map((key) => ({ id: key, keys: [key], run: async () => ({ [key]: await get(urlOf(key)) }) }));
}

export const eventsKey = (q: { limit?: number; level?: string; service?: string; day?: string }) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return s ? `events?${s}` : 'events';
};
