/**
 * Duck Xiangqi postgame route — `GET /api/duck-xiangqi/games/:id`, plus the
 * computer-analysis endpoints (`createGameAnalysisRoutes`).
 *
 * Shape-for-shape the Fortress Xiangqi route. The finished-game gate, the
 * live-room fallback, the per-ply truth history and the TV live-watch payload
 * are the same because the postgame client expects the same envelope. The one
 * addition is the analysis rewrite step: the sweep runs on Fairy-Stockfish's
 * own turn tokens, and every stored `best`/`pv` is converted to the review
 * tree's turn key before it is cached (duck-xiangqi-analysis-pv.ts).
 *
 * Duck Xiangqi is OPEN INFORMATION: there is nothing to redact per seat, so the
 * payload carries one view (`truth`) built from Red's perspective and both seats
 * plus spectators get it. That is NOT a looser rule than the perfect-information
 * reference — fortress does exactly this — and it is deliberately not a fog
 * route: no per-seat `views.red` / `views.black` split exists to get wrong.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  DUCK_XIANGQI_SPEC_ID,
  type DuckXiangqiColor,
  type DuckXiangqiGameState,
  type DuckXiangqiPlayerView,
  type DuckXiangqiTurn,
  getDuckXiangqiPlayerView,
  oppositeDuckXiangqiColor,
} from '@mistboard/game';
import {
  duckXiangqiAnalysisFsfMoves,
  duckXiangqiAnalysisPliesToKeys,
} from './../duck-xiangqi-analysis-pv.js';
import {
  DUCK_XIANGQI_ANALYSIS_DEPTH,
  DUCK_XIANGQI_ANALYSIS_ENGINE_ID,
  withDuckXiangqiAnalysisSession,
} from './../duck-xiangqi-fsf-engine.js';
import { duckXiangqiRooms } from './../duck-xiangqi-registration.js';
import { type DuckXiangqiEvent, duckXiangqiTenant } from './../duck-xiangqi-tenant.js';
import { duckXiangqiEnabled } from './../feature-flags.js';
import {
  type AnalysisProgressStore,
  liveAnalysisProgressStore,
  resolveCachedComputation,
} from './../game-analysis-kernel.js';
import {
  isVacuousAnalysis,
  type SweepPlyEval,
  sweepPlyEvals,
  VacuousAnalysisError,
} from './../game-analysis-sweep.js';
import * as persistence from './../persistence.js';
import { buildTenantGameSummary } from './../variant-tenant/events.js';
import {
  applyTenantEvent,
  isTenantEventLog,
  replayTenantEvents,
  tenantPveEngineId,
} from './../variant-tenant/runtime.js';
import type { TenantRuntimeRoom } from './../variant-tenant/tenant.js';
import { registerLiveWatchPayloadBuilder } from './../watch-live.js';
import { createGameAnalysisRoutes } from './game-analysis-route.js';
import { type HttpApiContext, postgamePlayers, requireMethod, writeJson } from './lib.js';

type DuckXiangqiPostgameSnapshot = {
  ply: number;
  view: DuckXiangqiPlayerView;
};

type DuckXiangqiPostgameMove = {
  type: 'move-played';
  at: number;
  color: DuckXiangqiColor;
  move: DuckXiangqiTurn;
  ply: number;
};

type DuckXiangqiPostgameTerminal =
  | { type: 'clock-expired'; at: number; color: DuckXiangqiColor; winner: DuckXiangqiColor }
  | { type: 'seat-resigned'; at: number; color: DuckXiangqiColor; winner: DuckXiangqiColor }
  | { type: 'seat-forfeited'; at: number; color: DuckXiangqiColor; winner: DuckXiangqiColor }
  | { type: 'game-aborted'; at: number; reason: string };

export type DuckXiangqiPostgamePersistence = {
  getLiveRoom?(roomId: string): DuckXiangqiRuntimeRoom | null;
  getGameSummary(roomId: string): ReturnType<typeof persistence.getGameSummary>;
  isPersistenceEnabled?(): boolean;
  loadRoomEvents(roomId: string): Promise<DuckXiangqiEvent[] | null>;
};

type DuckXiangqiRuntimeRoom = TenantRuntimeRoom<
  'duck-xiangqi',
  DuckXiangqiColor,
  DuckXiangqiTurn,
  DuckXiangqiGameState,
  typeof DUCK_XIANGQI_SPEC_ID
>;

const defaultPersistence: DuckXiangqiPostgamePersistence = {
  getLiveRoom: (roomId) => duckXiangqiRooms.get(roomId) ?? null,
  getGameSummary: (roomId) => persistence.getGameSummary(roomId),
  isPersistenceEnabled: () => persistence.isInitialized(),
  loadRoomEvents: (roomId) => persistence.loadRoomEvents<DuckXiangqiEvent>(roomId),
};

// Computer analysis: full-strength fixed-depth FSF eval of every ply, cached and
// coalesced, through the shared factory (gates, envelopes, jobs). No
// engineBinary gate: FSF resolution happens lazily inside the session, and a
// missing binary surfaces as the factory's engine-unavailable error.
const handleAnalysisRoutes = createGameAnalysisRoutes({
  routeId: 'duck-xiangqi',
  logPrefix: 'duck_xiangqi',
  variantLabel: 'Duck Xiangqi',
  enabled: duckXiangqiEnabled,
  requiresPersistence: false,
  loadInputs: (roomId) => duckXiangqiPostgameForApi(roomId),
  countPlies: (payload) => payload.timeline.filter((entry) => entry.type === 'move-played').length,
  resolveAnalysis: (roomId, payload, computeIfMissing) =>
    resolveDuckXiangqiAnalysis(roomId, payload, liveAnalysisCache, undefined, computeIfMissing),
});

export async function tryHandle(
  _ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  _parsedUrl: URL,
): Promise<boolean> {
  if (await handleAnalysisRoutes(request, response, pathname)) return true;

  const postgameMatch = pathname.match(/^\/api\/duck-xiangqi\/games\/([^/]+)$/);
  if (!postgameMatch) return false;

  if (!requireMethod(request, response, 'GET')) return true;
  if (!duckXiangqiEnabled()) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }

  const roomId = decodeURIComponent(postgameMatch[1]!);
  const payload = await duckXiangqiPostgameForApi(roomId);
  if (!payload) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  writeJson(response, 200, payload);
  return true;
}

export type DuckXiangqiGameAnalysis = {
  engineId: string;
  depth: number;
  plies: SweepPlyEval[];
};

type DuckXiangqiAnalysisPayload = {
  timeline: ReadonlyArray<{ type: string; move?: DuckXiangqiTurn }>;
};

// The real whole-game sweep: the shared prefix walker bound to ONE persistent FSF
// session. With a `progress` store it checkpoints after every evaluated ply and
// resumes from the last checkpoint; checkpoints hold FSF tokens, and the key
// rewrite runs over the finished series, so a resumed sweep converts the same way.
function duckXiangqiAnalysisSweep(
  movesFsf: string[],
  progress?: AnalysisProgressStore<SweepPlyEval>,
): Promise<SweepPlyEval[]> {
  return withDuckXiangqiAnalysisSession((evaluate) =>
    // The session evaluator carries the fixed analysis depth internally; the
    // sweep's depth argument is the nominal cache dimension, not a search limit.
    sweepPlyEvals(movesFsf, (moves) => evaluate(moves), DUCK_XIANGQI_ANALYSIS_DEPTH, progress),
  );
}

/**
 * Build the Red-POV eval series for a finished duck game from its postgame
 * payload. `analyze` is injectable for tests and receives FSF tokens (a general
 * capture spelled the way FSF accepts it); its `best`/`pv` come back in FSF
 * tokens too and are rewritten here to review keys (`b3e3@h9`), read in the
 * position each ply was searched in.
 */
export async function analyzeDuckXiangqiPostgame(
  payload: DuckXiangqiAnalysisPayload,
  analyze: (movesFsf: string[]) => Promise<SweepPlyEval[]> = (movesFsf) =>
    duckXiangqiAnalysisSweep(movesFsf),
): Promise<DuckXiangqiGameAnalysis> {
  const turns = payload.timeline
    .filter((entry): entry is { type: 'move-played'; move: DuckXiangqiTurn } =>
      Boolean(entry.type === 'move-played' && entry.move),
    )
    .map((entry) => entry.move);
  const plies = await analyze(duckXiangqiAnalysisFsfMoves(turns));
  return {
    engineId: DUCK_XIANGQI_ANALYSIS_ENGINE_ID,
    depth: DUCK_XIANGQI_ANALYSIS_DEPTH,
    plies: duckXiangqiAnalysisPliesToKeys(turns, plies),
  };
}

// Cache read/write, injectable for tests. Live impl reads/writes the variant-agnostic
// game_analysis table (no-ops when persistence is disabled).
export type DuckXiangqiAnalysisCache = {
  get(roomId: string, engineId: string, depth: number): Promise<SweepPlyEval[] | null>;
  save(roomId: string, engineId: string, depth: number, plies: SweepPlyEval[]): Promise<void>;
};

const liveAnalysisCache: DuckXiangqiAnalysisCache = {
  get: (roomId, engineId, depth) => persistence.getGameAnalysis(roomId, engineId, depth),
  save: (roomId, engineId, depth, plies) =>
    persistence.saveGameAnalysis(roomId, engineId, depth, plies),
};

/**
 * Cache-first, coalesced whole-game analysis (shared skeleton: game-analysis-kernel).
 * Serve a stored result immediately, else compute once (sharing one in-flight
 * promise), persist it, and return. A scoreless (all-null) sweep throws
 * VacuousAnalysisError and is never cached; the route maps it to 503.
 */
export async function resolveDuckXiangqiAnalysis(
  roomId: string,
  payload: DuckXiangqiAnalysisPayload,
  cache: DuckXiangqiAnalysisCache = liveAnalysisCache,
  analyze?: (movesFsf: string[]) => Promise<SweepPlyEval[]>,
  computeIfMissing = true,
): Promise<DuckXiangqiGameAnalysis | null> {
  const engineId = DUCK_XIANGQI_ANALYSIS_ENGINE_ID;
  const depth = DUCK_XIANGQI_ANALYSIS_DEPTH;
  // Incremental checkpoints only on the real (default-analyzer) path; injected
  // analyzers (tests) keep the plain contract.
  const progress = analyze
    ? null
    : liveAnalysisProgressStore<SweepPlyEval>(roomId, engineId, depth);
  const plies = await resolveCachedComputation<SweepPlyEval[]>({
    roomId,
    engineId,
    depth,
    cache,
    computeIfMissing,
    compute: async () =>
      (
        await analyzeDuckXiangqiPostgame(
          payload,
          analyze ?? ((movesFsf) => duckXiangqiAnalysisSweep(movesFsf, progress ?? undefined)),
        )
      ).plies,
    validate: (series) => {
      if (isVacuousAnalysis(series)) throw new VacuousAnalysisError('duck-xiangqi');
    },
    afterSave: progress ? () => progress.clear() : undefined,
  });
  return plies ? { engineId, depth, plies } : null;
}

export async function duckXiangqiPostgameForApi(
  roomId: string,
  deps: DuckXiangqiPostgamePersistence = defaultPersistence,
) {
  const persistenceEnabled = deps.isPersistenceEnabled?.() ?? true;
  const [game, events] = await Promise.all([
    persistenceEnabled ? deps.getGameSummary(roomId) : null,
    persistenceEnabled ? deps.loadRoomEvents(roomId) : null,
  ]);
  if (game && game.variant !== DUCK_XIANGQI_SPEC_ID) return null;
  if (events && !isTenantEventLog(duckXiangqiTenant, events, roomId)) return null;

  let source: {
    game: persistence.RecentEveGameRecord;
    events: readonly DuckXiangqiEvent[];
  } | null = game && events ? { game, events } : null;
  if (!source) {
    const room = deps.getLiveRoom?.(roomId) ?? null;
    await room?.pendingWrites.catch(() => undefined);
    source = duckXiangqiPostgameFromLiveRoom(roomId, room);
  }
  if (!source) return null;

  const projection = replayTenantEvents(duckXiangqiTenant, source.events);
  if (projection.state.status.type !== 'finished') return null;
  const pveEngineId = tenantPveEngineId(duckXiangqiTenant, { projection } as never);

  return {
    game: {
      roomId: source.game.roomId,
      variant: source.game.variant,
      mode: source.game.mode,
      redName: postgameSeatDisplayName(source.game, 'red'),
      blackName: postgameSeatDisplayName(source.game, 'black'),
      result: source.game.result,
      termination: source.game.termination,
      plyCount: source.game.plyCount,
      startedAt: source.game.startedAt.toISOString(),
      endedAt: source.game.endedAt.toISOString(),
      rated: source.game.rated,
      visibility: source.game.visibility,
      initialMs: source.game.initialMs,
      incrementMs: source.game.incrementMs,
      ...(pveEngineId === null ? {} : { pveEngineId }),
      players: postgamePlayers(source.game.participants ?? []),
    },
    state: {
      status: projection.state.status,
      moveNumber: projection.state.moveNumber,
      ...(projection.clock ? { clock: projection.clock } : {}),
      ...(projection.timeControl ? { timeControl: projection.timeControl } : {}),
    },
    timeline: duckXiangqiPostgameTimeline(source.events),
    view: getDuckXiangqiPlayerView(projection.state, 'red'),
    views: {
      truth: getDuckXiangqiPlayerView(projection.state, 'red'),
    },
    history: duckXiangqiPostgameHistory(source.events),
  };
}

// Mistboard TV live payload: the postgame shape built from an IN-PROGRESS room's
// events so far, so the watch renderer can draw and follow the live board. Duck
// Xiangqi is OPEN INFORMATION - every field here is already public to both
// players. Mirrors fortressXiangqiLiveWatchPayload.
async function duckXiangqiLiveWatchPayload(
  roomId: string,
): Promise<Record<string, unknown> | null> {
  if (!duckXiangqiTenant.enabled()) return null;
  const room = duckXiangqiRooms.get(roomId) ?? null;
  if (!room || room.id !== roomId) return null;
  await room.pendingWrites.catch(() => undefined);
  const projection = room.projection;
  if (projection.state.status.type !== 'playing') return null;
  if (!isTenantEventLog(duckXiangqiTenant, room.events, roomId)) return null;
  const timeline = duckXiangqiPostgameTimeline(room.events);
  const isEngine = duckXiangqiTenant.engine?.isEngineClientId ?? (() => false);
  const hasEngineSeat = Object.values(projection.seats).some((clientId) => isEngine(clientId));
  const view = getDuckXiangqiPlayerView(projection.state, 'red');
  return {
    game: {
      roomId,
      variant: DUCK_XIANGQI_SPEC_ID,
      mode: hasEngineSeat ? 'pve' : 'pvp',
      result: 'in-progress',
      termination: 'in-progress',
      plyCount: timeline.filter((entry) => entry.type === 'move-played').length,
      startedAt: new Date(room.events[0]?.at ?? Date.now()).toISOString(),
      endedAt: null,
      rated: projection.rated,
      visibility: 'public',
      initialMs: projection.timeControl?.initialMs ?? null,
      incrementMs: projection.timeControl?.incrementMs ?? null,
    },
    state: {
      status: projection.state.status,
      moveNumber: projection.state.moveNumber,
      ...(projection.clock ? { clock: projection.clock } : {}),
      ...(projection.timeControl ? { timeControl: projection.timeControl } : {}),
    },
    timeline,
    view,
    views: { truth: view },
    history: duckXiangqiPostgameHistory(room.events),
  };
}

// Module scope on purpose (fortress does the same): importing the route module
// is what registers the TV builder, and http-api.ts's dispatch array is the only
// import site. Channel id 'duck-xiangqi' must match the `watch.channelId` the
// tenant registration declares, or the builder is never reached.
registerLiveWatchPayloadBuilder('duck-xiangqi', duckXiangqiLiveWatchPayload);

function duckXiangqiPostgameFromLiveRoom(
  roomId: string,
  room: DuckXiangqiRuntimeRoom | null,
): { game: persistence.RecentEveGameRecord; events: readonly DuckXiangqiEvent[] } | null {
  if (!room || room.id !== roomId) return null;
  if (room.projection.state.status.type !== 'finished') return null;
  if (!isTenantEventLog(duckXiangqiTenant, room.events, roomId)) return null;
  const summary = buildTenantGameSummary(duckXiangqiTenant, room);
  return {
    game: recentGameRecordFromSummary(room.id, summary),
    events: room.events,
  };
}

function recentGameRecordFromSummary(
  roomId: string,
  summary: persistence.GameSummary,
): persistence.RecentEveGameRecord {
  return {
    roomId,
    variant: summary.variant,
    mode: summary.mode ?? (summary.corpusId ? 'imported' : 'pvp'),
    result: summary.result,
    termination: summary.termination,
    plyCount: summary.plyCount,
    startedAt: summary.startedAt,
    endedAt: summary.endedAt,
    whiteName: summary.whiteName,
    blackName: summary.blackName,
    corpusId: summary.corpusId,
    rated: summary.rated ?? false,
    jobId: null,
    gameIndex: null,
    whiteEngineId: null,
    blackEngineId: null,
    timeControl: null,
    initialMs: summary.initialMs ?? null,
    incrementMs: summary.incrementMs ?? null,
    visibility: summary.visibility ?? 'public',
    participants: summary.participants ?? [],
  };
}

function postgameSeatDisplayName(
  game: Awaited<ReturnType<DuckXiangqiPostgamePersistence['getGameSummary']>>,
  color: DuckXiangqiColor,
): string {
  const legacyColor = color === 'red' ? 'white' : 'black';
  const persistedName =
    game?.participants?.find((participant) => participant.color === color)?.displayName ??
    game?.participants?.find((participant) => participant.color === legacyColor)?.displayName ??
    (color === 'red' ? game?.whiteName : game?.blackName);
  if (!persistedName) return 'Guest';
  if (persistedName === (color === 'red' ? 'Red' : 'Black')) return 'Guest';
  return persistedName;
}

/**
 * Per-ply truth snapshots, ply 0 first.
 *
 * Ply 0 is the start position, where the duck is NOT yet on the board:
 * `getDuckXiangqiPlayerView` leaves `duck` undefined there, and every later
 * snapshot carries the duck square as it stood after that turn. The replay
 * client reads the duck off these snapshots rather than recomputing it, which is
 * what makes the duck correct on every ply including the first.
 */
function duckXiangqiPostgameHistory(events: readonly DuckXiangqiEvent[]): {
  truth: DuckXiangqiPostgameSnapshot[];
} {
  const created = events[0];
  if (created?.type !== 'room-created') return { truth: [] };
  let projection = replayTenantEvents(duckXiangqiTenant, [created]);
  let ply = 0;
  const truth: DuckXiangqiPostgameSnapshot[] = [
    { ply, view: getDuckXiangqiPlayerView(projection.state, 'red') },
  ];

  for (const event of events.slice(1)) {
    projection = applyTenantEvent(duckXiangqiTenant, projection, event);
    if (event.type !== 'move-played') continue;
    ply += 1;
    truth.push({ ply, view: getDuckXiangqiPlayerView(projection.state, 'red') });
  }
  return { truth };
}

function duckXiangqiPostgameTimeline(
  events: readonly DuckXiangqiEvent[],
): Array<DuckXiangqiPostgameMove | DuckXiangqiPostgameTerminal> {
  const timeline: Array<DuckXiangqiPostgameMove | DuckXiangqiPostgameTerminal> = [];
  let ply = 0;
  for (const event of events) {
    if (event.type === 'move-played') {
      ply += 1;
      timeline.push({
        type: event.type,
        at: event.at,
        color: event.color,
        move: event.move,
        ply,
      });
      continue;
    }
    if (event.type === 'clock-expired') {
      timeline.push({
        type: event.type,
        at: event.at,
        color: event.color,
        winner: oppositeDuckXiangqiColor(event.color),
      });
      continue;
    }
    if (event.type === 'seat-resigned' || event.type === 'seat-forfeited') {
      timeline.push({
        type: event.type,
        at: event.at,
        color: event.color,
        winner: oppositeDuckXiangqiColor(event.color),
      });
      continue;
    }
    if (event.type === 'game-aborted') {
      timeline.push({ type: event.type, at: event.at, reason: event.reason });
    }
  }
  return timeline;
}
