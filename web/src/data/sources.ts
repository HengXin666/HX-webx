// Which request feeds which store key. Every core key comes from one GET /api/snapshot with If-None-Match; a 304 leaves the
// store untouched so nothing re-renders. Other keys are page extras fetched only while a view subscribes to them
import type { Snapshot } from '../platformTypes';
import { enc, get, getIfChanged } from './api';
import { CORE_KEYS, coreValues } from './snapshot';

export { CORE_KEYS };

const URLS: Record<string, string> = {
  infoFull: '/api/info',
  apps: '/api/apps',
  appsDiscover: '/api/apps/discover',
  watchdogFull: '/api/ops/watchdog',
  groupDecls: '/api/groups',
  reminders: '/api/reminders',
  resources: '/api/ops/resources',
  credentials: '/api/credentials',
  coverage: '/api/credentials/coverage',
  notifyConfig: '/api/notify/config',
  notifyCenter: '/api/notify/center?limit=200',
};

// Parametric keys: events?<qs>, logs/<name>?tail=N, appLogs/<id>?lines=N, resources/<name>, port/<n>
function urlOf(key: string): string {
  if (key in URLS) return URLS[key]!;
  if (key.startsWith('events')) return `/api/ops/events${key.slice('events'.length)}`;
  const [kind, rest = ''] = key.split(/\/(.*)/s);
  const [name = '', qs] = rest.split('?');
  if (kind === 'appLogs') return `/api/apps/${enc(name)}/logs${qs ? `?${qs}` : ''}`;
  if (kind === 'logs') return `/api/services/${enc(name)}/logs${qs ? `?${qs}` : ''}`;
  if (kind === 'resources') return `/api/ops/resources/${enc(name)}`;
  if (kind === 'port') return `/api/ports/${enc(name)}`;
  throw new Error(`未知数据键: ${key}`);
}

export interface FetchPlan {
  id: string;
  keys: readonly string[];
  // null means unchanged since the last answer
  run: () => Promise<Record<string, unknown> | null>;
}

let etag: string | null = null;

async function fetchSnapshot(): Promise<Record<string, unknown> | null> {
  const r = await getIfChanged<Snapshot>('/api/snapshot', etag);
  if (r === null) return null;
  etag = r.etag;
  return coreValues(r.data);
}

const CORE = new Set<string>(CORE_KEYS);

export function planFetch(keys: string[]): FetchPlan[] {
  const plans: FetchPlan[] = keys.filter((k) => !CORE.has(k)).map((key) => ({ id: key, keys: [key], run: async () => ({ [key]: await get(urlOf(key)) }) }));
  if (keys.some((k) => CORE.has(k))) plans.unshift({ id: 'snapshot', keys: CORE_KEYS, run: fetchSnapshot });
  return plans;
}

export const eventsKey = (q: { limit?: number; level?: string; service?: string; day?: string }) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return s ? `events?${s}` : 'events';
};
