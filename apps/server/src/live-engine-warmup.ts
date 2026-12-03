import {
  DARK_XIANGQI_DEFAULT_ENGINE_ID,
  loadEngine,
  playableLiveEngines,
} from './engine-registry.js';
import { getPythonPool } from './python-pool.js';

export type WarmupLog = (kind: string, data: Record<string, unknown>) => void;

/**
 * R1-prevent boot check, shared by engine-worker (worker.ts) and the fog-only
 * engine service (fog-engine-service.ts). Eagerly spawns each
 * production-routable Python engine's pool, which forces the worker self-test
 * (one real move: rust + Stockfish/search/variant adapter) so a process that
 * can't serve fails at startup, not on a live game.
 *
 * getPythonPool() throws only when ALL workers in a pool fail to start (the
 * global-misconfig case we want to catch); a partial failure serves degraded
 * and is logged by the pool. Set MISTBOARD_ENGINE_WARMUP_DISABLED=1 to skip.
 */
export async function warmupLiveEnginePools(
  log: WarmupLog,
  options: {
    /** Pool size when MISTBOARD_PYTHON_POOL_SIZE is unset; without it, unset env skips warmup. */
    defaultSize?: number;
    /** Test seam: replaces getPythonPool (the real one spawns the engine repo's workers). */
    getPool?: (engineId: string, options: { defaultSize?: number }) => Promise<unknown>;
  } = {},
): Promise<void> {
  const getPool = options.getPool ?? getPythonPool;
  const poolOptions = options.defaultSize === undefined ? {} : { defaultSize: options.defaultSize };
  if (process.env.MISTBOARD_ENGINE_WARMUP_DISABLED === '1') {
    log('engine_warmup_disabled', {});
    return;
  }
  const warmupEngines = Array.from(
    new Map(
      [...playableLiveEngines(), loadEngine(DARK_XIANGQI_DEFAULT_ENGINE_ID)].map((engine) => [
        engine.id,
        engine,
      ]),
    ).values(),
  );
  const pythonEngines = warmupEngines.filter(
    (engine) => engine.config.kind === 'python-subprocess',
  );
  for (const engine of pythonEngines) {
    try {
      const pool = await getPool(engine.id, poolOptions);
      if (!pool) {
        // Pooling is off entirely (MISTBOARD_PYTHON_POOL_SIZE unset) — nothing
        // to warm; live moves would spawn per-request. Don't block boot.
        log('engine_warmup_skipped', { engineId: engine.id, reason: 'pooling-disabled' });
        return;
      }
      log('engine_warmup_ok', { engineId: engine.id });
    } catch (err) {
      const error = (err as Error).message;
      // Loud, distinct alert event (R3 picks this up); the non-zero exit via the
      // caller is what actually fails the deploy.
      log('engine_alert', {
        severity: 'critical',
        kind_detail: 'boot_warmup_failed',
        engineId: engine.id,
        error,
      });
      throw new Error(`engine warmup failed for ${engine.id}: ${error}`);
    }
  }
  log('engine_warmup_complete', {
    engineIds: pythonEngines.map((engine) => engine.id),
  });
}
