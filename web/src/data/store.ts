// The one polling loop: a single timer, paused while the tab is hidden, slowed to IDLE_PERIOD after IDLE_AFTER without input,
// refetched on focus, with in-flight requests deduplicated. An unchanged answer (304) only moves the fetch time, so subscribers
// do not re-render. Views subscribe to keys with a period; unsubscribed keys are not fetched (.agents/notes/implemented/architecture/2026-12-10-web-platform-ia-and-data-layer.md)
import { useCallback, useId, useSyncExternalStore } from 'react';
import { planFetch } from './sources';

export const IDLE_AFTER = 60_000;
export const IDLE_PERIOD = 15_000;

export interface Snapshot<T = unknown> {
  data?: T;
  error?: string;
  at: number;
}

interface Entry {
  snap: Snapshot;
  stale: boolean;
  fetchedAt: number;
  // Set by invalidate; an answer to a request sent before it does not clear stale, so a mutation is never lost to a poll in flight
  invalidatedAt: number;
  periods: Map<string, number>;
  // Lower bound on the period, set while the live stream covers the key; 0 when it does not
  floor: number;
  listeners: Set<() => void>;
}

const entries = new Map<string, Entry>();
const inflight = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let lastInput = Date.now();

function entry(key: string): Entry {
  let e = entries.get(key);
  if (!e) {
    e = { snap: { at: 0 }, stale: true, fetchedAt: 0, invalidatedAt: 0, periods: new Map(), floor: 0, listeners: new Set() };
    entries.set(key, e);
  }
  return e;
}

function periodOf(e: Entry, now: number): number {
  const base = Math.max(Math.min(...e.periods.values()), e.floor);
  return now - lastInput > IDLE_AFTER ? Math.max(base, IDLE_PERIOD) : base;
}

function dueIn(e: Entry, now: number): number {
  if (e.periods.size === 0) return Infinity;
  if (e.stale) return 0;
  return e.fetchedAt + periodOf(e, now) - now;
}

function schedule(): void {
  clearTimeout(timer);
  if (document.hidden) return;
  const now = Date.now();
  let next = Infinity;
  for (const e of entries.values()) next = Math.min(next, dueIn(e, now));
  if (next !== Infinity) timer = setTimeout(tick, Math.max(0, next));
}

function publish(key: string, snap: Snapshot, sentAt = snap.at): void {
  const e = entry(key);
  e.snap = snap;
  settle(e, snap.at, sentAt);
  for (const l of e.listeners) l();
}

function settle(e: Entry, at: number, sentAt: number): void {
  e.fetchedAt = at;
  e.stale = e.invalidatedAt > sentAt;
}

function tick(): void {
  const now = Date.now();
  const due = [...entries].filter(([, e]) => dueIn(e, now) <= 0).map(([k]) => k);
  for (const plan of planFetch(due)) {
    if (inflight.has(plan.id)) continue;
    inflight.add(plan.id);
    const sentAt = Date.now();
    plan
      .run()
      .then(
        (values) => {
          const at = Date.now();
          for (const k of plan.keys) {
            const e = entry(k);
            if (values) publish(k, { data: values[k], at }, sentAt);
            else if (e.snap.error) publish(k, { data: e.snap.data, at }, sentAt);
            else settle(e, at, sentAt);
          }
        },
        (err: Error) => {
          for (const k of plan.keys) publish(k, { ...entry(k).snap, error: err.message, at: Date.now() }, sentAt);
        },
      )
      .finally(() => {
        inflight.delete(plan.id);
        schedule();
      });
  }
  schedule();
}

// Slows polling of keys something else keeps fresh (the live stream); 0 restores each view's own period
export function setPeriodFloor(keys: readonly string[], ms: number): void {
  for (const k of keys) entry(k).floor = ms;
  schedule();
}

// Marks keys (exact, or prefix when ending with *) stale and fetches the subscribed ones now
export function invalidate(...keys: string[]): void {
  for (const [k, e] of entries) {
    if (keys.some((p) => (p.endsWith('*') ? k.startsWith(p.slice(0, -1)) : k === p))) {
      e.stale = true;
      e.invalidatedAt = Date.now();
    }
  }
  schedule();
}

function onWake(): void {
  for (const e of entries.values()) if (e.periods.size > 0 && Date.now() - e.fetchedAt > 1000) e.stale = true;
  schedule();
}

function onInput(): void {
  const wasIdle = Date.now() - lastInput > IDLE_AFTER;
  lastInput = Date.now();
  if (wasIdle) onWake();
}

document.addEventListener('visibilitychange', () => (document.hidden ? clearTimeout(timer) : onWake()));
window.addEventListener('focus', onWake);
for (const ev of ['pointerdown', 'keydown', 'wheel', 'pointermove'] as const) {
  window.addEventListener(ev, onInput, { passive: true });
}

const EMPTY: Snapshot = { at: 0 };

// Subscribes this component to key while mounted; key null subscribes to nothing
export function useResource<T>(key: string | null, periodMs = 3000): Snapshot<T> & { loading: boolean; refresh: () => void } {
  const id = useId();
  const subscribe = useCallback(
    (l: () => void) => {
      if (!key) return () => undefined;
      const e = entry(key);
      e.listeners.add(l);
      e.periods.set(id, periodMs);
      schedule();
      return () => {
        e.listeners.delete(l);
        e.periods.delete(id);
      };
    },
    [key, id, periodMs],
  );
  const snap = useSyncExternalStore(subscribe, () => (key ? entry(key).snap : EMPTY)) as Snapshot<T>;
  const refresh = useCallback(() => {
    if (key) invalidate(key);
  }, [key]);
  return { ...snap, loading: Boolean(key) && snap.at === 0, refresh };
}

// Reads a key once without polling it, for values only an action needs
export function peek<T>(key: string): T | undefined {
  return entries.get(key)?.snap.data as T | undefined;
}
