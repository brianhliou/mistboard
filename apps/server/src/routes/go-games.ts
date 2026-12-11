// The finished Go game behind /go/game/:id (#1231). Both paths repeat
// go-http.ts's admission (it runs first), so with the kill switch off a refused
// caller gets exactly what an unknown id gets: 404 not_found.
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  GO_SPEC_ID,
  type GoColor,
  type GoMoveRecord,
  type GoRoomEndReason,
  type GoScore,
} from '@mistboard/game';
import { currentAccountUser } from '../account-session.js';
import { goAdmits } from '../go-access.js';
import {
  currentGoAnalysisEngineId,
  type GoAnalysisInputs,
  resolveGoAnalysis,
} from '../go-analysis.js';
import { goRooms } from '../go-registration.js';
import { type GoEvent, type GoRuntimeRoom, goTenant, isGoEngineClientId } from '../go-tenant.js';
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

export type GoPostgamePersistence = {
  getGameSummary(roomId: string): ReturnType<typeof persistence.getGameSummary>;
  loadRoomEvents(roomId: string): Promise<readonly unknown[] | null>;
  isPersistenceEnabled?(): boolean;
  getLiveRoom?(roomId: string): GoRuntimeRoom | null;
};

const defaultPersistence: GoPostgamePersistence = {
  getGameSummary: persistence.getGameSummary,
  loadRoomEvents: (roomId) => persistence.loadRoomEvents<GoEvent>(roomId),
  isPersistenceEnabled: persistence.isInitialized,
  getLiveRoom: (roomId) => goRooms.get(roomId) ?? null,
};

type GoPostgameRouteDeps = GoPostgamePersistence & {
  currentAccountUser: typeof currentAccountUser;
  resolveAnalysis?: typeof resolveGoAnalysis;
  analysisEngineId?: () => string | null;
};

const defaultRouteDeps: GoPostgameRouteDeps = { ...defaultPersistence, currentAccountUser };

export async function tryHandle(
  _ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  _parsedUrl: URL,
  deps: GoPostgameRouteDeps = defaultRouteDeps,
): Promise<boolean> {
  if (/^\/api\/go\/games\/[^/]+\/analysis(?:\/jobs\/[^/]+)?$/.test(pathname)) {
    const user = await deps.currentAccountUser(request);
    // Cached reads, requests and job polls all need the admission replay has.
    if (!goAdmits(user)) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    try {
      decodeURIComponent(pathname);
    } catch {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    const engineId = deps.analysisEngineId ?? (() => currentGoAnalysisEngineId());
    const handleAnalysis = createGameAnalysisRoutes(
      {
        routeId: 'go',
        logPrefix: 'go',
        variantLabel: 'Go',
        enabled: () => true, // Admission was checked above, including every poll.
        requiresPersistence: false, // Finished memory-only rooms use the same log.
        // Without KataGo a request is refused up front; the page still replays.
        engineBinary: { available: () => engineId() !== null, label: 'KataGo' },
        loadInputs: async (roomId: string): Promise<GoAnalysisInputs | null> => {
          const replay = await goPostgameForApi(roomId, deps, user);
          if (!replay) return null;
          return { size: replay.go.size, komi: replay.go.komi, moves: replay.go.moves };
        },
        countPlies: (inputs) => inputs.moves.length,
        resolveAnalysis: (roomId, inputs, compute) =>
          (deps.resolveAnalysis ?? resolveGoAnalysis)(
            roomId,
            inputs,
            undefined,
            undefined,
            compute,
          ),
      },
      { currentUser: async () => user },
    );
    return handleAnalysis(request, response, pathname);
  }
  const match = pathname.match(/^\/api\/go\/games\/([^/]+)$/);
  if (!match) return false;
  if (!requireMethod(request, response, 'GET')) return true;
  let roomId: string;
  try {
    roomId = decodeURIComponent(match[1]!);
  } catch {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  const payload = await goPostgameForApi(roomId, deps, await deps.currentAccountUser(request));
  if (!payload) writeJson(response, 404, { error: 'not_found' });
  else writeJson(response, 200, payload);
  return true;
}

export async function goPostgameForApi(
  roomId: string,
  deps: GoPostgamePersistence = defaultPersistence,
  accountUser: Pick<persistence.UserAccount, 'accountRole'> | null = null,
) {
  // A refused caller learns nothing about the room or the database.
  if (!goAdmits(accountUser)) return null;
  const persistent = deps.isPersistenceEnabled?.() ?? true;
  const [record, events] = await Promise.all([
    persistent ? deps.getGameSummary(roomId) : null,
    persistent ? deps.loadRoomEvents(roomId) : null,
  ]);
  if (record && (record.roomId !== roomId || record.variant !== GO_SPEC_ID)) return null;
  // Invalid persisted data is never rescued by a different in-memory log.
  let replay = events ? goReplayForApi(roomId, events) : null;
  if (events && !replay) return null;
  let game: PostgameGameSummary;
  if (record && replay) {
    if (record.rated !== (replay.projection.rated === true)) return null;
    game = postgameGameSummary(record);
  } else {
    // Memory-only development, and the moment before a finished room's record
    // is durable, read the same event log once its pending writes settle.
    const room = deps.getLiveRoom?.(roomId);
    if (!room || room.id !== roomId) return null;
    await room.pendingWrites.catch(() => undefined);
    replay = goReplayForApi(roomId, room.events);
    if (replay?.projection.state.status.type !== 'finished') return null;
    const summary = buildTenantGameSummary(goTenant, { ...room, projection: replay.projection });
    game = {
      roomId,
      variant: GO_SPEC_ID,
      mode: summary.mode ?? 'pvp',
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
  // A finished record cannot turn an unfinished or aborted log into a review.
  if (replay.projection.state.status.type !== 'finished') return null;
  return {
    game: {
      ...game,
      plyCount: replay.payload.go.moves.length,
      ...(replay.pveEngineId ? { pveEngineId: replay.pveEngineId } : {}),
    },
    ...replay.payload,
  };
}

/** The TV frame for a playing room (/api/watch/live, the homepage featured
 *  game, the /games live cards): the finished record's shape, built from the
 *  room's own log, with an in-progress game summary as Gomoku's. Both players
 *  having passed is still a game in play: the board is the last position and
 *  the count under discussion is not served. The kill switch refuses it. */
export async function goLiveWatchPayload(roomId: string) {
  if (!goAdmits(null)) return null;
  const room = goRooms.get(roomId);
  if (!room || room.id !== roomId) return null;
  await room.pendingWrites.catch(() => undefined);
  const replay = goReplayForApi(roomId, room.events);
  if (replay?.projection.state.status.type !== 'playing') return null;
  const { projection, payload, pveEngineId } = replay;
  // Nothing has ended, so the record carries no ending.
  const { reason: _reason, ...go } = payload.go;
  return {
    game: {
      roomId,
      variant: GO_SPEC_ID,
      mode: pveEngineId ? 'pve' : 'pvp',
      result: 'in-progress',
      termination: 'in-progress',
      plyCount: go.moves.length,
      startedAt: new Date(room.events[0]!.at).toISOString(),
      endedAt: null,
      rated: projection.rated === true,
      visibility: 'public',
      initialMs: projection.timeControl?.initialMs ?? null,
      incrementMs: projection.timeControl?.incrementMs ?? null,
      ...(pveEngineId ? { pveEngineId } : {}),
    },
    ...payload,
    go,
  };
}

registerLiveWatchPayloadBuilder(GO_SPEC_ID, goLiveWatchPayload);

type GoSnapshot = { ply: number; at: number; clock?: TenantClockState<GoColor> };
type GoTimelineEntry =
  | { type: 'move-played'; at: number; color: GoColor; move: GoMoveRecord; ply: number }
  | {
      type: 'clock-expired' | 'seat-resigned' | 'seat-forfeited';
      at: number;
      color: GoColor;
      winner: GoColor;
    };

/** The finished game as the review reads it: the stones and passes in order
 *  (scoring actions are not plies), the clocks after each, and how it ended.
 *  `dead` and `score` are the room's accepted count, present only when the
 *  game ended by score; a resignation or a timeout has neither. */
export type GoPostgameRecord = {
  size: GoAnalysisInputs['size'];
  komi: number;
  moves: GoMoveRecord[];
  reason: GoRoomEndReason;
  winner: GoColor | null;
  dead: number[] | null;
  score: Pick<GoScore, 'black' | 'white' | 'neutral' | 'komi' | 'winner' | 'margin'> | null;
};

function goReplayForApi(roomId: string, events: readonly unknown[]) {
  if (!isTenantEventLog(goTenant, events, roomId)) return null;
  try {
    return guardTenantReplay(goTenant.kind, roomId, () => {
      const created = events[0]!;
      let projection = replayTenantEvents(goTenant, [created]);
      let ply = 0;
      const snapshot = (at: number): GoSnapshot => ({
        ply,
        at,
        ...(projection.clock ? { clock: projection.clock } : {}),
      });
      const truth = [snapshot(created.at)];
      const timeline: GoTimelineEntry[] = [];
      for (const event of events.slice(1)) {
        if (event.type === 'room-created') throw new Error('duplicate room-created');
        const next = applyTenantEvent(goTenant, projection, event);
        if (!tenantEventWasAccepted(projection, next, event))
          throw new Error(`rejected ${event.type}`);
        const before = projection.state.go.moves.length;
        projection = next;
        const after = projection.state.go.moves.length;
        if (event.type === 'move-played' && after === before + 1) {
          // A stone or a pass. A resumed scoring keeps the board's own moves, so
          // the record is read from the board, never from the log's ply count.
          ply += 1;
          timeline.push({
            type: event.type,
            at: event.at,
            color: event.color,
            move: projection.state.go.moves[after - 1]!,
            ply,
          });
          truth.push(snapshot(event.at));
        } else {
          if (event.type === 'move-played' && after !== before)
            throw new Error('scoring action changed the record');
          // Scoring actions, clock events and every terminal event fold into
          // the current ply; none is a move.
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
              winner: goTenant.oppositeColor(event.color),
            });
        }
      }
      const { state } = projection;
      const status = state.status;
      const pveEngineId = goTenant.colors
        .map((color) => projection.seats[color])
        .find((clientId) => isGoEngineClientId(clientId));
      const scored =
        status.type === 'finished' && status.reason === 'score' ? state.go.result : null;
      const go: GoPostgameRecord = {
        size: state.go.size,
        komi: state.go.rules.komi,
        moves: [...state.go.moves],
        reason: status.type === 'finished' ? status.reason : 'abandonment',
        winner: status.type === 'finished' ? status.winner : null,
        dead: scored ? [...scored.dead] : null,
        score: scored
          ? {
              black: scored.black,
              white: scored.white,
              neutral: scored.neutral,
              komi: scored.komi,
              winner: scored.winner,
              margin: scored.margin,
            }
          : null,
      };
      return {
        projection,
        pveEngineId,
        payload: {
          state: {
            status,
            moveNumber: state.moveNumber,
            ...(projection.clock ? { clock: projection.clock } : {}),
            ...(projection.timeControl ? { timeControl: projection.timeControl } : {}),
          },
          go,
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
