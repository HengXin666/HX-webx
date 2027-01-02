// Which request feeds which store key. Every core key comes from one GET /api/snapshot with If-None-Match; a 304 leaves the
// store untouched so nothing re-renders. Other keys are page extras fetched only while a view subscribes to them
import type { AppsWire } from '../appTypes';
import type { Snapshot } from '../platformTypes';
import { enc, get, getIfChanged } from './api';
import { appsSnapshot } from './appsWire';
import { CORE_KEYS, coreValues } from './snapshot';

export { CORE_KEYS };

const URLS: Record<string, string> = {
  infoFull: '/api/info',
  apps: '/api/apps',
  appsScan: '/api/apps/scan',
  watchdogFull: '/api/ops/watchdog',
  groupDecls: '/api/groups',
  credentials: '/api/credentials',
  coverage: '/api/credentials/coverage',
  notifyConfig: '/api/notify/config',
  notifyCenter: '/api/notify/center?limit=200',
};

// Wire shapes the views do not draw as is
const SHAPE: Record<string, (v: unknown) => unknown> = {
  apps: (v) => appsSnapshot(v as AppsWire),
};

// Parametric keys: events?<qs>, logs/<name>?tail=N, appLogs/<id>?lines=N, port/<n>
function urlOf(key: string): string {
  if (key in URLS) return URLS[key]!;
  if (key.startsWith('events')) return `/api/ops/events${key.slice('events'.length)}`;
  const [kind, rest = ''] = key.split(/\/(.*)/s);
  const [name = '', qs] = rest.split('?');
  if (kind === 'appLogs') return `/api/apps/${enc(name)}/logs${qs ? `?${qs}` : ''}`;
  if (kind === 'logs') return `/api/services/${enc(name)}/logs${qs ? `?${qs}` : ''}`;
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

// The ETag of the snapshot the store holds; the stream compares against it before asking again
export const snapshotEtag = () => etag;

async function fetchSnapshot(): Promise<Record<string, unknown> | null> {
  const r = await getIfChanged<Snapshot>('/api/snapshot', etag);
  if (r === null) return null;
  etag = r.etag;
  return coreValues(r.data);
}

const CORE = new Set<string>(CORE_KEYS);

export function planFetch(keys: string[]): FetchPlan[] {
  const plans: FetchPlan[] = keys
    .filter((k) => !CORE.has(k))
    .map((key) => ({
      id: key,
      keys: [key],
      run: async () => {
        const v = await get(urlOf(key));
        return { [key]: SHAPE[key] ? SHAPE[key](v) : v };
      },
    }));
  if (keys.some((k) => CORE.has(k))) plans.unshift({ id: 'snapshot', keys: CORE_KEYS, run: fetchSnapshot });
  return plans;
}

export const eventsKey = (q: { limit?: number; level?: string; service?: string; day?: string }) => {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') qs.set(k, String(v));
  const s = qs.toString();
  return s ? `events?${s}` : 'events';
};
