// One answer and one log line for a live engine seat that could not be
// reserved at room create (#1431). Both Fog routes (Fog Chess in
// routes/rooms.ts, Fog Xiangqi in routes/dark-xiangqi-rooms.ts) go through it,
// so a full worker reads the same on either: 503 engine_busy, which the web
// setup retries, and a `live_engine_busy` line, distinct from an unreachable
// worker's `live_engine_reservation_failed`. The 503 itself is counted by the
// HTTP metrics (api route group, 5xx class) and feeds the http_5xx_rate alert.
import { InternalEngineClientError } from './internal-engine-client.js';
import { engineCounters, logger } from './obs.js';

export type EngineReservationRefusal = 'engine_busy' | 'engine_unavailable';

/** True when the worker refused the seat because every seat is held. */
export function isEngineCapacityFull(err: unknown): boolean {
  return (
    err instanceof InternalEngineClientError && err.reason === 'http_error' && err.status === 429
  );
}

/**
 * Counts and logs one refused reservation and returns the error code the route
 * answers 503 with. Any error that is not an InternalEngineClientError (a
 * reservation that came back empty, say) is reported as unavailable.
 */
export function reportEngineReservationFailure(
  err: unknown,
  context: { gameSpecId: string; engineId: string; color: 'white' | 'black' },
): EngineReservationRefusal {
  const busy = isEngineCapacityFull(err);
  engineCounters.recordReservationFailure({ busy });
  const engineError = err instanceof InternalEngineClientError ? err : null;
  logger.warn(
    {
      kind: busy ? 'live_engine_busy' : 'live_engine_reservation_failed',
      game_spec_id: context.gameSpecId,
      engine_id: context.engineId,
      color: context.color,
      engine_error_reason: engineError?.reason ?? null,
      status: engineError?.status ?? null,
      timeout_ms: engineError?.timeoutMs ?? null,
      message: err instanceof Error ? err.message : 'no reservation returned',
    },
    busy ? 'live engine seats are full' : 'live engine reservation failed',
  );
  return busy ? 'engine_busy' : 'engine_unavailable';
}
