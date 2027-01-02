// The live stream: GET /api/stream says when the snapshot's ETag moved and when an event was recorded, so the store
// refetches on change instead of every 3s. Polling stays on as a slow fallback while the stream is open and takes over
// at its normal pace whenever the stream drops (.agents/notes/implemented/architecture/2027-01-02-console-served-by-daemon.md)
import { CORE_KEYS, snapshotEtag } from './sources';
import { invalidate, setPeriodFloor } from './store';

export const STREAM_FALLBACK_PERIOD = 30_000;

// Keys that mirror events: the event log, the notification center and the per-unit watchdog rows
const EVENT_KEYS = ['events*', 'notifyCenter', 'watchdogFull'];

export function startStream(): () => void {
  if (typeof EventSource === 'undefined') return () => undefined;
  const src = new EventSource('/api/stream');
  src.onopen = () => {
    setPeriodFloor(CORE_KEYS, STREAM_FALLBACK_PERIOD);
    invalidate(...CORE_KEYS);
  };
  // The browser reconnects by itself after the server's retry delay; until then the store polls as before
  src.onerror = () => setPeriodFloor(CORE_KEYS, 0);
  src.addEventListener('snapshot', (e) => {
    let next: string | undefined;
    try {
      next = (JSON.parse((e as MessageEvent<string>).data) as { etag?: string }).etag;
    } catch {
      next = undefined;
    }
    if (next !== snapshotEtag()) invalidate(...CORE_KEYS);
  });
  src.addEventListener('ops', () => invalidate(...EVENT_KEYS));
  return () => {
    src.close();
    setPeriodFloor(CORE_KEYS, 0);
  };
}
