/**
 * A stale-while-revalidate wrapper for a slow, public read. A value younger
 * than `freshMs` is served as is; an older one up to `staleMs` is served at
 * once while one refresh runs behind it; past that the caller waits. A failed
 * load never sticks, and a failed refresh keeps the last good value. Pass
 * `staleMs: Number.POSITIVE_INFINITY` so that only the very first read ever
 * waits on a load.
 *
 * No timers: a refresh starts only when a read finds the value stale, so a
 * cache nobody reads costs nothing and keeps no process alive.
 */
export function staleWhileRevalidate<T>(
  load: () => Promise<T>,
  opts: { freshMs: number; staleMs: number; now?: () => number },
): () => Promise<T> {
  const now = opts.now ?? Date.now;
  let settled: { at: number; value: T } | null = null;
  let pending: Promise<T> | null = null;
  const refresh = (): Promise<T> => {
    if (pending) return pending;
    const started = now();
    const run = load().then(
      (value) => {
        settled = { at: started, value };
        pending = null;
        return value;
      },
      (error: unknown) => {
        pending = null;
        throw error;
      },
    );
    pending = run;
    return run;
  };
  return () => {
    const age = settled ? now() - settled.at : Number.POSITIVE_INFINITY;
    if (settled && age <= opts.freshMs) return Promise.resolve(settled.value);
    if (settled && age <= opts.staleMs) {
      refresh().catch(() => {});
      return Promise.resolve(settled.value);
    }
    return refresh();
  };
}
