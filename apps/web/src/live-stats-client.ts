// One reader for /api/live-stats, shared by every homepage widget that shows a
// piece of it. The homepage had three pollers on their own timers (the activity
// block every 15s, the play panel every 30s, the showcase pacing every 45s), so
// a visitor fired about three requests per 15s for one 30-second server cache.
// Each widget keeps its own cadence; a read younger than LIVE_STATS_MAX_AGE_MS
// (or still in flight) is handed back instead of hitting the network again, so
// the page makes at most about one request per window. A failed read is not
// kept, so the next caller retries.

export const LIVE_STATS_MAX_AGE_MS = 15_000;

export type LiveStatsPayload = {
  playing?: number;
  online?: number;
  playersOnline?: number;
  playingBySpec?: Record<string, number>;
  totalCompletedGames?: number;
  last30dCompletedGames?: number;
  [key: string]: unknown;
};

declare global {
  interface Window {
    __mistboardLiveStats?: Promise<unknown>;
  }
}

let cached: { at: number; promise: Promise<LiveStatsPayload | null> } | null = null;

// Widgets that only display a number from a read some other widget paces (the
// lobby chat's "N online") subscribe instead of polling: each successful read
// is handed to every listener once, so they add no requests of their own.
const listeners = new Set<(data: LiveStatsPayload) => void>();

export function onLiveStats(listener: (data: LiveStatsPayload) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// index.html starts the homepage's first read in the page head, ahead of this
// bundle. The first caller takes it instead of fetching again; it is used once.
function takeEarlyRead(): Promise<LiveStatsPayload | null> | null {
  if (typeof window === 'undefined') return null;
  const early = window.__mistboardLiveStats;
  if (!early) return null;
  window.__mistboardLiveStats = undefined;
  return Promise.resolve(early)
    .then((data) => (data && typeof data === 'object' ? (data as LiveStatsPayload) : null))
    .catch(() => null);
}

// `maxAgeMs` is how stale a shared read the caller accepts. The activity block
// passes its own poll interval, so its ticks always fetch and it paces the
// page; the slower widgets take the default and ride on its reads.
export function fetchLiveStats(
  options: { maxAgeMs?: number; now?: () => number } = {},
): Promise<LiveStatsPayload | null> {
  const at = (options.now ?? Date.now)();
  const maxAgeMs = options.maxAgeMs ?? LIVE_STATS_MAX_AGE_MS;
  if (cached && at - cached.at < maxAgeMs) return cached.promise;
  const promise =
    takeEarlyRead() ??
    fetch('/api/live-stats', { headers: { accept: 'application/json' } })
      .then((resp) => (resp.ok ? (resp.json() as Promise<LiveStatsPayload>) : null))
      .then((data) => (data && typeof data === 'object' ? data : null))
      .catch(() => null);
  const entry = { at, promise };
  cached = entry;
  void promise.then((data) => {
    if (data === null) {
      if (cached === entry) cached = null;
      return;
    }
    for (const listener of [...listeners]) listener(data);
  });
  return promise;
}

export function resetLiveStatsCacheForTests(): void {
  cached = null;
  listeners.clear();
}
