// The fog-only engine HTTP service: Fog Chess Misty and Fog Xiangqi PvE moves
// and post-game fog analysis, with nothing else in the process.
//
// It exists so the fog engine can run on a host that sleeps when idle (Railway
// Serverless, or a VM host such as Shako). A host puts a service to sleep only
// when it sends no outbound traffic for a few minutes, so this process must
// stay silent when no game runs:
//
// - no Postgres: no pool, no migrations, no task loop (DATABASE_URL is ignored);
// - no startObservability(): its 5 s metrics line and work pulse are exactly
//   the periodic traffic that kept engine-worker awake;
// - no interval timers. What remains is request-driven: the engine service
//   handles requests, the Python pools answer them, and the pool-wait digest
//   arms an unref'd 24 h timer only after a slow wait (obs.ts).
//
// It reuses engine-worker's boot check (warmupLiveEnginePools) so a deploy that
// cannot serve a move never binds its port, and adds process memory to /health
// so the hosting probe (scripts/fog-engine-probe.mjs) can read peak RSS.
//
// Web reaches it through MISTBOARD_FOG_ENGINE_URL (internal-engine-client.ts);
// the bearer token is the same MISTBOARD_INTERNAL_ENGINE_TOKEN contract, or
// MISTBOARD_FOG_ENGINE_TOKEN when the fog host has its own.
import {
  type EngineHttpService,
  engineServicePoolSize,
  startEngineHttpService,
} from './engine-service.js';
import { type WarmupLog, warmupLiveEnginePools } from './live-engine-warmup.js';
import { processMemoryReport } from './process-memory.js';
import { disposeAllPythonPools } from './python-pool.js';

export const FOG_ENGINE_SERVICE_NAME = 'fog-engine';
const DEFAULT_FOG_ENGINE_PORT = 3001;

export type FogEngineServiceOptions = {
  env?: NodeJS.ProcessEnv;
  log?: WarmupLog;
  /**
   * Test seam: replaces the Python pool warmup (the real one needs the engine
   * repo). `defaultSize` is the pool size turns will use, so the warmup starts
   * the same pools a turn would otherwise spawn on the first move.
   */
  warmup?: (log: WarmupLog, options: { defaultSize: number }) => Promise<void>;
  /** Test seam: passed through to startEngineHttpService. */
  handler?: Parameters<typeof startEngineHttpService>[0]['handler'];
};

export type FogEngineService = EngineHttpService & { host: string };

export function fogEngineToken(env: NodeJS.ProcessEnv): string | null {
  return (
    (env.MISTBOARD_FOG_ENGINE_TOKEN ?? env.MISTBOARD_INTERNAL_ENGINE_TOKEN ?? '').trim() || null
  );
}

/** A port from env; 0 asks the OS for a free one (tests). */
function portFromEnv(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const value = Number.parseInt(raw, 10);
  return Number.isInteger(value) && value >= 0 && value < 65_536 ? value : null;
}

export async function startFogEngineService(
  options: FogEngineServiceOptions = {},
): Promise<FogEngineService> {
  const env = options.env ?? process.env;
  const log = options.log ?? defaultLog;
  const token = fogEngineToken(env);
  if (!token) {
    // Refuse to come up open: the fog host may be on the public internet
    // (a VM URL), where the bearer token is the only lock.
    throw new Error(
      'fog engine service needs MISTBOARD_FOG_ENGINE_TOKEN or MISTBOARD_INTERNAL_ENGINE_TOKEN',
    );
  }
  // One port: the host routes PORT, and /health answers on the same listener
  // (unlike engine-worker, which binds a second health-only listener).
  const port =
    portFromEnv(env.MISTBOARD_ENGINE_SERVICE_PORT) ??
    portFromEnv(env.PORT) ??
    DEFAULT_FOG_ENGINE_PORT;
  const host = env.MISTBOARD_ENGINE_SERVICE_HOST ?? '::';
  const warmup = options.warmup ?? warmupLiveEnginePools;
  const bootStartedAt = Date.now();
  // Start the pools turns will use (MISTBOARD_PYTHON_POOL_SIZE, else the engine
  // service default) before binding, so a wake pays the worker load inside the
  // boot, while web's wake probe is still waiting, not on the first move. Without
  // the size, an unset env skipped warmup and the first turn spawned the pool
  // (prod, 2026-12-02: about 9 s for the first turn after a wake, 5-6.5 s later).
  await warmup(log, { defaultSize: engineServicePoolSize() });
  const service = await startEngineHttpService({
    host,
    port,
    token,
    healthDetails: () => ({
      service: FOG_ENGINE_SERVICE_NAME,
      memory: processMemoryReport(),
    }),
    ...(options.handler ? { handler: options.handler } : {}),
  });
  log('fog_engine_service_ready', {
    host,
    port: service.port,
    boot_ms: Date.now() - bootStartedAt,
    database: 'none',
  });
  return { ...service, host };
}

export async function stopFogEngineService(service: FogEngineService): Promise<void> {
  try {
    await service.close();
  } finally {
    disposeAllPythonPools();
  }
}

function defaultLog(kind: string, data: Record<string, unknown>): void {
  console.log(JSON.stringify({ level: 'info', kind, at: new Date().toISOString(), ...data }));
}
