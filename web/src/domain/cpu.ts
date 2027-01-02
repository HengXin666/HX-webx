// CPU share from two readings of a unit's cumulative CPU time; the daemon reports nanoseconds, not a rate
const last = new Map<string, { nanos: number; at: number; pct: number | null }>();

// Same-key readings closer than this are one sample delivered twice, such as by the snapshot and /api/apps
const MIN_GAP_MS = 500;

export function cpuPercent(key: string, nanos: number | undefined, at = Date.now()): number | null {
  if (nanos === undefined) {
    last.delete(key);
    return null;
  }
  const prev = last.get(key);
  if (!prev || nanos < prev.nanos) {
    last.set(key, { nanos, at, pct: null });
    return null;
  }
  if (at - prev.at < MIN_GAP_MS) return prev.pct;
  const pct = ((nanos - prev.nanos) / 1e6 / (at - prev.at)) * 100;
  last.set(key, { nanos, at, pct });
  return pct;
}
