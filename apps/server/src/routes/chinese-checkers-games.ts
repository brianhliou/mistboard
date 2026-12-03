import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersSide,
  getChineseCheckersPlayerView,
} from '@mistboard/game';
import type { currentAccountUser } from '../account-session.js';
import {
  type ChineseCheckersAnalysisInputs,
  resolveChineseCheckersAnalysis,
} from '../chinese-checkers-analysis.js';
import { chineseCheckersAdmits, chineseCheckersRooms } from '../chinese-checkers-registration.js';
import {
  type ChineseCheckersEvent,
  type ChineseCheckersRuntimeRoom,
  chineseCheckersTenant,
  isChineseCheckersEngineClientId,
} from '../chinese-checkers-tenant.js';
import * as persistence from '../persistence.js';
import { buildTenantGameSummary } from '../variant-tenant/events.js';
import { guardTenantReplay, UnreplayableTenantGameError } from '../variant-tenant/replay-guard.js';
import {
  applyTenantEvent,
  isTenantEventLog,
  replayTenantEvents,
  tenantEventWasAccepted,
} from '../variant-tenant/runtime.js';
import type { TenantClockState } from '../variant-tenant/tenant.js';
import { registerLiveWatchPayloadBuilder } from '../watch-live.js';
import { createGameAnalysisRoutes } from './game-analysis-route.js';
import {
  type HttpApiContext,
  type PostgameGameSummary,
  postgameGameSummary,
  postgamePlayers,
  requireMethod,
  writeJson,
} from './lib.js';

// The finished-game record behind /chinese-checkers/game/:id (#1232). Gomoku's
// outline (a timeline of moves, one history entry per ply, the final view),
// but the per-ply entries carry no view: a Chinese checkers view holds the
// whole move list so far, so one view per ply made the record grow with the
// square of the game (481 KB for 133 moves). The game is perfect information
// and the review replays the moves through the kernel, so per ply the record
// keeps only what a replay cannot rebuild: the time and the clocks. The flag
// alone admits (no admin bypass), exactly as the create and socket doors do,
// and a refused caller learns nothing about the room. The stored whole-game
// analysis (/analysis, and its job polls) sits behind the same flag, as does
// the live TV frame below (the same record, built from a playing room).
export type ChineseCheckersPostgamePersistence = {
  getGameSummary(roomId: string): ReturnType<typeof persistence.getGameSummary>;
  loadRoomEvents(roomId: string): Promise<readonly unknown[] | null>;
  isPersistenceEnabled?(): boolean;
  getLiveRoom?(roomId: string): ChineseCheckersRuntimeRoom | null;
};

const defaultPersistence: ChineseCheckersPostgamePersistence = {
  getGameSummary: persistence.getGameSummary,
  loadRoomEvents: (roomId) => persistence.loadRoomEvents<ChineseCheckersEvent>(roomId),
  isPersistenceEnabled: persistence.isInitialized,
  getLiveRoom: (roomId) => chineseCheckersRooms.get(roomId) ?? null,
};

type ChineseCheckersRouteDeps = ChineseCheckersPostgamePersistence & {
  currentAccountUser?: typeof currentAccountUser;
  resolveAnalysis?: typeof resolveChineseCheckersAnalysis;
};

export async function tryHandle(
  _ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  _parsedUrl: URL,
  deps: ChineseCheckersRouteDeps = defaultPersistence,
): Promise<boolean> {
  if (/^\/api\/chinese-checkers\/games\/[^/]+\/analysis(?:\/jobs\/[^/]+)?$/.test(pathname)) {
    // The flag covers cached reads, requests AND job polls, with the replay's
    // own refusal; the generic route's enabled() repeats it.
    if (!chineseCheckersAdmits()) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    try {
      // Refuse malformed escapes before the shared route decodes the segments.
      decodeURIComponent(pathname);
    } catch {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    const handleAnalysis = createGameAnalysisRoutes(
      {
        routeId: 'chinese-checkers',
        logPrefix: 'chinese_checkers',
        variantLabel: 'Chinese checkers',
        enabled: chineseCheckersAdmits,
        requiresPersistence: false, // Finished memory-only rooms use the same log.
        loadInputs: (roomId: string) => chineseCheckersAnalysisInputs(roomId, deps),
        countPlies: (inputs) => inputs.moves.length,
        resolveAnalysis: (roomId, inputs, compute) =>
          (deps.resolveAnalysis ?? resolveChineseCheckersAnalysis)(
            roomId,
            inputs,
            undefined,
            undefined,
            compute,
          ),
      },
      deps.currentAccountUser ? { currentUser: deps.currentAccountUser } : {},
    );
    return handleAnalysis(request, response, pathname);
  }
  const match = pathname.match(/^\/api\/chinese-checkers\/games\/([^/]+)$/);
  if (!match) return false;
  if (!requireMethod(request, response, 'GET')) return true;
  let roomId: string;
  try {
    roomId = decodeURIComponent(match[1]!);
  } catch {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  const payload = await chineseCheckersPostgameForApi(roomId, deps);
  if (!payload) writeJson(response, 404, { error: 'not_found' });
  else writeJson(response, 200, payload);
  return true;
}

export async function chineseCheckersPostgameForApi(
  roomId: string,
  deps: ChineseCheckersPostgamePersistence = defaultPersistence,
) {
  if (!chineseCheckersAdmits()) return null;
  const persistent = deps.isPersistenceEnabled?.() ?? true;
  const [record, events] = await Promise.all([
    persistent ? deps.getGameSummary(roomId) : null,
    persistent ? deps.loadRoomEvents(roomId) : null,
  ]);
  if (record && (record.roomId !== roomId || record.variant !== CHINESE_CHECKERS_SPEC_ID))
    return null;
  // Invalid persisted data must not be rescued by a different in-memory log.
  let replay = events ? chineseCheckersReplayForApi(roomId, events) : null;
  if (events && !replay) return null;
  let game: PostgameGameSummary;
  if (record && replay) {
    if (record.rated !== (replay.projection.rated === true)) return null;
    game = postgameGameSummary(record);
  } else {
    // Memory-only development and the interval before a finished room's game
    // record is durable read the room's own log, after pending writes settle.
    const room = deps.getLiveRoom?.(roomId);
    if (!room || room.id !== roomId) return null;
    await room.pendingWrites.catch(() => undefined);
    replay = chineseCheckersReplayForApi(roomId, room.events);
    if (replay?.projection.state.status.type !== 'finished') return null;
    const summary = buildTenantGameSummary(chineseCheckersTenant, {
      ...room,
      projection: replay.projection,
    });
    game = {
      roomId,
      variant: CHINESE_CHECKERS_SPEC_ID,
      mode: summary.mode ?? 'pve',
      result: summary.result,
      termination: summary.termination,
      plyCount: summary.plyCount,
      startedAt: summary.startedAt.toISOString(),
      endedAt: summary.endedAt.toISOString(),
      rated: replay.projection.rated === true,
      visibility: summary.visibility ?? 'public',
      initialMs: summary.initialMs ?? null,
      incrementMs: summary.incrementMs ?? null,
      players: postgamePlayers(summary.participants ?? []),
    };
  }
  // A finished record cannot turn an unfinished or aborted log into a replay.
  if (replay.projection.state.status.type !== 'finished') return null;
  return {
    game: { ...game, ...(replay.pveEngineId ? { pveEngineId: replay.pveEngineId } : {}) },
    ...replay.payload,
  };
}

/** The TV frame for a playing room (/api/watch/live, the homepage featured
 *  game, the /games live cards): the finished record's shape, built from the
 *  room's own log, with an in-progress game summary as Gomoku's. The flag alone
 *  admits, as on every other Chinese checkers door; while the spec is hidden
 *  the watch listing offers none of these rooms to a visitor
 *  (watch-channels.ts). The board is public and the view is a spectator's. */
export async function chineseCheckersLiveWatchPayload(roomId: string) {
  if (!chineseCheckersAdmits()) return null;
  const room = chineseCheckersRooms.get(roomId);
  if (!room || room.id !== roomId) return null;
  await room.pendingWrites.catch(() => undefined);
  const replay = chineseCheckersReplayForApi(roomId, room.events);
  if (replay?.projection.state.status.type !== 'playing') return null;
  const { projection, payload, pveEngineId } = replay;
  return {
    game: {
      roomId,
      variant: CHINESE_CHECKERS_SPEC_ID,
      mode: pveEngineId ? 'pve' : 'pvp',
      result: 'in-progress',
      termination: 'in-progress',
      plyCount: payload.history.truth.length - 1,
      startedAt: new Date(room.events[0]!.at).toISOString(),
      endedAt: null,
      rated: projection.rated === true,
      visibility: 'public',
      initialMs: projection.timeControl?.initialMs ?? null,
      incrementMs: projection.timeControl?.incrementMs ?? null,
      ...(pveEngineId ? { pveEngineId } : {}),
    },
    ...payload,
  };
}

registerLiveWatchPayloadBuilder(CHINESE_CHECKERS_SPEC_ID, chineseCheckersLiveWatchPayload);

/** What the stored analysis replays: the game's rules and its moves, from the
 *  same admitted, finished record the replay serves. Null where the replay is. */
export async function chineseCheckersAnalysisInputs(
  roomId: string,
  deps: ChineseCheckersPostgamePersistence = defaultPersistence,
): Promise<ChineseCheckersAnalysisInputs | null> {
  const replay = await chineseCheckersPostgameForApi(roomId, deps);
  if (!replay) return null;
  return {
    rules: replay.view.rules,
    moves: replay.timeline.flatMap((entry) => (entry.type === 'move-played' ? [entry.move] : [])),
  };
}

/** One per ply (0 is the start): when it began or last changed, and the clocks
 *  then. The position is the kernel's replay of the timeline's moves. */
type ChineseCheckersSnapshot = {
  ply: number;
  at: number;
  clock?: TenantClockState<ChineseCheckersSide>;
};
type ChineseCheckersTimelineEntry =
  | {
      type: 'move-played';
      at: number;
      color: ChineseCheckersSide;
      move: ChineseCheckersMove;
      ply: number;
    }
  | {
      type: 'clock-expired' | 'seat-resigned' | 'seat-forfeited';
      at: number;
      color: ChineseCheckersSide;
      winner: ChineseCheckersSide;
    }
  | { type: 'draw-agreed'; at: number; color: ChineseCheckersSide; winner: null };

// The final position as a spectator sees it from Red's side: the board is
// public, and a spectator view carries no legal-move list. Served once.
const viewOf = (state: Parameters<typeof getChineseCheckersPlayerView>[0]) =>
  getChineseCheckersPlayerView(state, 'red', true);

export function chineseCheckersReplayForApi(roomId: string, events: readonly unknown[]) {
  if (!isTenantEventLog(chineseCheckersTenant, events, roomId)) return null;
  try {
    return guardTenantReplay(chineseCheckersTenant.kind, roomId, () => {
      const created = events[0]!;
      let projection = replayTenantEvents(chineseCheckersTenant, [created]);
      let ply = 0;
      const snapshot = (at: number): ChineseCheckersSnapshot => ({
        ply,
        at,
        ...(projection.clock ? { clock: projection.clock } : {}),
      });
      const truth = [snapshot(created.at)];
      const timeline: ChineseCheckersTimelineEntry[] = [];
      for (const event of events.slice(1)) {
        if (event.type === 'room-created') throw new Error('duplicate room-created');
        const next = applyTenantEvent(chineseCheckersTenant, projection, event);
        if (!tenantEventWasAccepted(projection, next, event))
          throw new Error(`rejected ${event.type}`);
        projection = next;
        if (event.type === 'move-played') {
          ply += 1;
          timeline.push({
            type: event.type,
            at: event.at,
            color: event.color,
            move: { from: event.move.from, to: event.move.to },
            ply,
          });
          truth.push(snapshot(event.at));
        } else {
          // Clock start/pause/resume and every terminal event land on the
          // current ply; no fictitious move is added.
          truth[truth.length - 1] = snapshot(event.at);
          if (
            event.type === 'clock-expired' ||
            event.type === 'seat-resigned' ||
            event.type === 'seat-forfeited'
          )
            timeline.push({
              type: event.type,
              at: event.at,
              color: event.color,
              winner: chineseCheckersTenant.oppositeColor(event.color),
            });
          else if (event.type === 'draw-agreed')
            timeline.push({ type: event.type, at: event.at, color: event.color, winner: null });
        }
      }
      const view = viewOf(projection.state);
      const pveEngineId = chineseCheckersTenant.colors
        .map((color) => projection.seats[color])
        .find((clientId) => isChineseCheckersEngineClientId(clientId));
      return {
        projection,
        pveEngineId,
        payload: {
          state: {
            status: projection.state.status,
            moveNumber: projection.state.moveNumber,
            ...(projection.clock ? { clock: projection.clock } : {}),
            ...(projection.timeControl ? { timeControl: projection.timeControl } : {}),
          },
          view,
          history: { truth },
          timeline,
        },
      };
    });
  } catch (err) {
    if (err instanceof UnreplayableTenantGameError) return null;
    throw err;
  }
}
