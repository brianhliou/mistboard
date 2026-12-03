// Waking a sleeping fog engine service before web sends it work.
//
// A host that sleeps an idle service (Railway Serverless, a VM host that stops
// on idle) wakes it on the first request, but the fog service only binds its
// port after the Python pools pass their self-test (about 5 s for 8 workers),
// so the first requests after idle see a refused connection, a proxy 502/503,
// or a stall. Web probes the unauthenticated GET /health with short timeouts
// and backoff until it answers 200, inside the time the caller can spare, and
// only then sends the reservation, turn or analysis. The probe is idempotent,
// so a slow wake never creates a duplicate seat and never re-sends a move
// request; the request body itself is never touched here.
//
// The probe runs only when the service may be asleep: no successful contact
// for longer than the idle threshold (default 4 min, under the host's sleep
// window), tracked per base URL in this process.

export const FOG_ENGINE_WAKE_BACKOFF_MS = [250, 500, 1_000, 2_000] as const;
const DEFAULT_PROBE_TIMEOUT_MS = 3_000;
export const DEFAULT_FOG_ENGINE_IDLE_MS = 4 * 60 * 1_000;
// A wake measured on prod (2026-12-02) refused connections for 10.7 s; the
// boot now also starts 8 Python workers before binding (about 5 s), so 45 s
// leaves the wake twice its expected length.
export const DEFAULT_FOG_ENGINE_WAKE_BUDGET_MS = 45_000;

export type EngineWakeProbe = (timeoutMs: number) => Promise<boolean>;

export type EngineWakeResult = {
  awake: boolean;
  attempts: number;
  elapsedMs: number;
  /** Why the last failed probe failed (status, refused, timeout); null when the first answered. */
  lastFailure: string | null;
};

export type WaitForEngineAwakeOptions = {
  probe: EngineWakeProbe;
  /** Absolute time (same clock as `now`) by which the service must answer. */
  deadlineAt: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  probeTimeoutMs?: number;
};

/**
 * Probe until the service answers healthy or the deadline passes. Never throws:
 * a service that stays down is reported as `awake: false`, and the caller sends
 * its request anyway so the failure surfaces through the normal error path.
 */
export async function waitForEngineAwake(
  options: WaitForEngineAwakeOptions,
): Promise<EngineWakeResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const startedAt = now();
  let attempts = 0;
  let lastFailure: string | null = null;
  for (;;) {
    const remainingMs = options.deadlineAt - now();
    if (remainingMs <= 0) {
      return { awake: false, attempts, elapsedMs: now() - startedAt, lastFailure };
    }
    attempts += 1;
    try {
      if (await options.probe(Math.max(1, Math.min(probeTimeoutMs, remainingMs)))) {
        return { awake: true, attempts, elapsedMs: now() - startedAt, lastFailure };
      }
      lastFailure = 'not_ready';
    } catch (err) {
      lastFailure = err instanceof Error ? err.message : String(err);
    }
    const waitMs =
      FOG_ENGINE_WAKE_BACKOFF_MS[Math.min(attempts - 1, FOG_ENGINE_WAKE_BACKOFF_MS.length - 1)]!;
    const left = options.deadlineAt - now();
    if (left <= 0) continue;
    await sleep(Math.min(waitMs, left));
  }
}

const lastContactAt = new Map<string, number>();

/** Record a successful answer from an engine endpoint (any route). */
export function markEngineContact(baseUrl: string, at: number = Date.now()): void {
  lastContactAt.set(baseUrl, at);
}

/** True when nothing has answered from this endpoint within the idle window. */
export function engineMayBeAsleep(
  baseUrl: string,
  at: number = Date.now(),
  idleMs: number = DEFAULT_FOG_ENGINE_IDLE_MS,
): boolean {
  const last = lastContactAt.get(baseUrl);
  return last === undefined || at - last >= idleMs;
}

/** Test seam: forget every recorded contact. */
export function resetEngineContactForTests(): void {
  lastContactAt.clear();
}

/** GET <baseUrl>/health; true on 200. Sends no token (the route is public). */
export function httpHealthProbe(baseUrl: string): EngineWakeProbe {
  // Keep any path prefix on the base URL, as internalEngineUrl does.
  const base = new URL(baseUrl);
  if (!base.pathname.endsWith('/')) base.pathname = `${base.pathname}/`;
  const url = new URL('health', base).toString();
  return async (timeoutMs) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { method: 'GET', signal: controller.signal });
      // Drain the body so the socket can be reused for the real request.
      await response.arrayBuffer().catch(() => undefined);
      if (response.status === 200) return true;
      throw new Error(`health HTTP ${response.status}`);
    } catch (err) {
      if ((err as Error).name === 'AbortError')
        throw new Error(`health timed out after ${timeoutMs}ms`);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
}

export function positiveMsFromEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
