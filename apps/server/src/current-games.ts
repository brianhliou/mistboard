import { isInternalEngineTestLog } from './internal-engine-test.js';
/**
 * Current games (/games): every game in progress right now, across the legacy
 * chess map and every registered variant tenant, live AND correspondence.
 *
 * This is the "list everything" sibling of watch-live.ts, which elects ONE
 * featured game per channel for the TV hero. The two share the room walk and
 * the visibility policy but differ on purpose:
 *
 * - No "has a board renderer" gate: a variant without a live board renderer is
 *   still listed, as a card with no board.
 * - Correspondence has no freshness window: a dormant days-per-move game is
 *   still a game in progress. A LIVE game whose last move is older than its
 *   time class's window (LIVE_STALE_AFTER_MS) is hidden, the way lichess TV and
 *   current games drop a game on secondsSinceLastMove (#469): a player who
 *   starts a new bot game without resigning the old one left the old one listed
 *   until its clock flagged, up to ~10 min at 10+5, and the list ran ~3x real
 *   activity. Hidden, not ended: the result is untouched and the game is listed
 *   again on its next move. Except while the player to move is still at the
 *   board with time on a running clock (moverIsThinking): that is a long think,
 *   not an abandoned game, and on a 30 + 20 or a custom hour it can outlast
 *   every window here. Up to half an hour, the wait a deploy gives it too: past
 *   that a tab left open on a three-hour clock is the likelier story.
 * - Correspondence rooms are hydrated from the durable room_deadlines index
 *   first, so a days-per-move game with nobody connected (and therefore no
 *   in-memory room) is still on the page.
 * - A variant that waits on its public surface (Xiangqi Mahjong) is not
 *   listed while its spec is 'hidden', the same gate its TV channel uses
 *   (listedOnSurface).
 * - "In play" is the deploy gate's own classification (isGameInPlay): paused
 *   rooms and rooms idle past the abandonment window are not listed. One
 *   definition of "is this game real" (see deploy-gate.ts).
 *
 * Hidden-information boundary (tested in current-games.test.ts):
 * - `observe` is liveObservePolicy(spec.visibility, specId), exhaustive and
 *   fail-closed. Only 'open' games ever carry a board payload, and only through
 *   the same per-tenant live payload builders TV uses (nothing hand-rolled).
 * - Every other field is knowledge both seated players already have: who is
 *   playing, the move count, the clocks, the time control, the deadline.
 *   Nothing about the position leaves the server for a masked or sealed game.
 */

import { clockPolicyKindFor, maybeGameSpecForId, timeClassForPace } from '@mistboard/game';
import {
  DEPLOY_GATE_THINKING_CAP_MS,
  type DeployGateRoom,
  isGameInPlay,
  moverIsThinking,
} from './deploy-gate.js';
import { liveSeatEngineName, liveSeatProfileIdentity } from './first-party-bots.js';
import type { FlairKey } from './flair.js';
import { logger } from './obs.js';
import * as persistence from './persistence.js';
import type { PlayerTitle } from './persistence-titles.js';
import { isReleaseSmokeRoom } from './release-smoke.js';
import type { HttpApiContext } from './routes/lib.js';
import { canServeLiveBoard, isServerEngineClient, liveObservePolicy } from './server-policy.js';
import type { Room } from './server-types.js';
import {
  registeredVariantTenants,
  type TenantManagedRoom,
  type VariantTenantRegistration,
  variantTenantForRoomId,
} from './variant-tenant/registry.js';
import { isUnlistedPlaytestGame, listedOnSurface, listWatchChannels } from './watch-channels.js';
import {
  hasLiveWatchPayloadBuilder,
  lastMoveAt,
  liveWatchPayloadForFeatured,
} from './watch-live.js';

export type CurrentGameObserve = 'open' | 'masked' | 'sealed';

export type CurrentGameTimeClass = 'bullet' | 'blitz' | 'rapid' | 'classical' | 'correspondence';

export type CurrentGamePlayer = {
  color: string;
  name: string | null;
  // Profile handle when the seat is a signed-in account; null for guests and
  // engines. Lets the card link the name without exposing a user id.
  handle: string | null;
  // The /bot/:id slug when the seat is a first-party bot; null otherwise —
  // including a raw engine version, which has no public page. Paired with
  // `handle` as the seat's linkable identity; at most one is ever set.
  botId: string | null;
  isEngine: boolean;
  // Verified title and flair beside a linkable handle (#1083); omitted when
  // unset and for every seat without a handle (liveSeatProfileIdentity).
  title?: PlayerTitle;
  flair?: FlairKey;
};

export type CurrentGameClock = {
  activeColor: string | null;
  remainingMs: Record<string, number>;
  // Server time the snapshot was taken; the client drains the active side from
  // here so a stale poll never shows a clock that stopped.
  asOf: number;
  running: boolean;
};

export type CurrentGame = {
  roomId: string;
  gameSpecId: string;
  // The Mistboard TV channel this game belongs to, or null when its variant has
  // no watch channel. Drives the rail filter.
  channelId: string | null;
  composition: 'pvp' | 'pve';
  observe: CurrentGameObserve;
  players: CurrentGamePlayer[];
  ply: number;
  rated: boolean;
  startedAt: number | null;
  lastActivityAt: number | null;
  timeControl: { initialMs: number; incrementMs: number; daysPerMove?: number } | null;
  timeClass: CurrentGameTimeClass | null;
  clock: CurrentGameClock | null;
  // Correspondence only: the seat on the move and its forfeit deadline.
  deadline: { seat: string; dueAt: string } | null;
  url: string;
};

// How long a live game may go without a move before /games stops listing it,
// by time class. Lichess's TV freshness windows (Tv.scala): 2 min for blitz, 5
// for rapid, 8 for classical; bullet gets 1 min rather than lichess's 35 s
// because our only bullet pace carries a 1 s increment (1+1) and the list is
// polled, not pushed. An unclassified live game (no time control) gets the
// classical window: nothing flags it, so the deploy gate's idle cutoff is the
// only other bound.
export const LIVE_STALE_AFTER_MS: Record<
  Exclude<CurrentGameTimeClass, 'correspondence'>,
  number
> = {
  bullet: 60_000,
  blitz: 2 * 60_000,
  rapid: 5 * 60_000,
  classical: 8 * 60_000,
};

// A live game nobody has moved in for its class's window. With the player to
// move gone from the board (isStaleLiveRoom checks), they have left or opened
// another game and the clock is running down to a flag. Correspondence is
// never stale here.
export function isStaleLiveGame(
  timeClass: CurrentGameTimeClass | null,
  lastMoveTime: number | null,
  now: number,
): boolean {
  if (timeClass === 'correspondence') return false;
  if (lastMoveTime === null) return false;
  return now - lastMoveTime > LIVE_STALE_AFTER_MS[timeClass ?? 'classical'];
}

// The same check from a room, which also knows whether the player to move is
// still there. live-room-stats.ts calls it too, for who is playing right now.
export function isStaleLiveRoom(
  room: DeployGateRoom,
  timeControl:
    | { initialMs?: number; incrementMs?: number; daysPerMove?: number }
    | null
    | undefined,
  events: readonly { type: string; at?: number }[],
  now: number,
): boolean {
  const lastMove = lastMoveAt(events);
  const withinThinkingCap = lastMove === null || now - lastMove < DEPLOY_GATE_THINKING_CAP_MS;
  if (withinThinkingCap && moverIsThinking(room, now)) return false;
  return isStaleLiveGame(timeClassFor(normalizeTimeControl(timeControl ?? null)), lastMove, now);
}

type EngineSeatPredicate = (clientId: string | undefined) => boolean;

type DeadlineByRoom = ReadonlyMap<string, { seat: string; dueAt: Date }>;

// Load every active correspondence room into its tenant's live map so the walk
// below sees it. Returns the deadline index keyed by room id. Persistence-less
// runtimes (dev:memory) have no correspondence and skip this entirely; a query
// failure logs and degrades to the in-memory set rather than failing the page.
export async function hydrateCorrespondenceRooms(ctx: HttpApiContext): Promise<DeadlineByRoom> {
  const byRoom = new Map<string, { seat: string; dueAt: Date }>();
  if (!persistence.isInitialized()) return byRoom;
  let rows: persistence.ActiveRoomDeadline[];
  try {
    rows = await persistence.listActiveRoomDeadlines();
  } catch (err) {
    logger.warn(
      { kind: 'current_games_deadlines_failure', error: (err as Error).message },
      'current games: room_deadlines read failed; listing in-memory rooms only',
    );
    return byRoom;
  }
  const liveIds = inMemoryRoomIds(ctx);
  await Promise.all(
    rows.map(async (row) => {
      byRoom.set(row.roomId, { seat: row.seat, dueAt: row.dueAt });
      if (liveIds.has(row.roomId)) return;
      const registration = listedTenantForRoom(row.roomId);
      if (!registration) return;
      try {
        await registration.getOrLoadRoom(row.roomId);
      } catch (err) {
        logger.warn(
          {
            kind: 'current_games_hydrate_failure',
            room_id: row.roomId,
            error: (err as Error).message,
          },
          'current games: correspondence room failed to hydrate',
        );
      }
    }),
  );
  return byRoom;
}

function inMemoryRoomIds(ctx: HttpApiContext): Set<string> {
  const ids = new Set<string>(ctx.rooms.keys());
  for (const registration of registeredVariantTenants()) {
    for (const id of registration.rooms.keys()) ids.add(id);
  }
  return ids;
}

function listedTenantForRoom(roomId: string): VariantTenantRegistration | null {
  const registration = variantTenantForRoomId(roomId);
  if (!registration?.enabled()) return null;
  return listedOnSurface(registration.gameSpecId) ? registration : null;
}

// The homepage "N games in play": how many games this page lists. It counts the
// list itself instead of repeating the rules, because a second copy of them kept
// drifting (paused rooms, abandoned rooms, then invites nobody had joined).
//
// `correspondenceRoomIds` is the active correspondence index. This page loads
// those rooms into memory to draw them; the count is polled by every homepage
// visitor, so a room not in memory is counted from the index without loading it.
// A room in memory is judged by the list alone, whatever the index says.
export function countCurrentGames(
  ctx: HttpApiContext,
  now = Date.now(),
  correspondenceRoomIds: readonly string[] = [],
): number {
  const inMemory = inMemoryRoomIds(ctx);
  const unloaded = correspondenceRoomIds.filter(
    (roomId) => !inMemory.has(roomId) && listedTenantForRoom(roomId) !== null,
  );
  return collectCurrentGames(ctx, now).length + unloaded.length;
}

export function collectCurrentGames(
  ctx: HttpApiContext,
  now = Date.now(),
  deadlines: DeadlineByRoom = new Map(),
): CurrentGame[] {
  const channels = listWatchChannels();
  const channelForSpec = (gameSpecId: string): string | null =>
    channels.find((channel) => channel.gameSpecIds.includes(gameSpecId as never))?.id ?? null;
  const games: CurrentGame[] = [];

  for (const room of ctx.rooms.values()) {
    const game = gameFromChessRoom(room, channelForSpec(room.gameSpecId), now, deadlines);
    if (game) games.push(game);
  }
  for (const registration of registeredVariantTenants()) {
    if (!registration.enabled()) continue;
    // A variant gated on its public surface is listed only once it is public;
    // until then its room is spectatable by URL, never advertised here.
    if (!listedOnSurface(registration.gameSpecId)) continue;
    const channelId = registration.watch?.channelId ?? channelForSpec(registration.gameSpecId);
    const isEngine = registration.isEngineClientId ?? isServerEngineClient;
    for (const room of registration.rooms.values()) {
      const game = gameFromTenantRoom(registration, room, channelId, isEngine, now, deadlines);
      if (game) games.push(game);
    }
  }
  return sortCurrentGames(games);
}

function gameFromChessRoom(
  room: Room,
  channelId: string | null,
  now: number,
  deadlines: DeadlineByRoom,
): CurrentGame | null {
  if (room.mode === 'pve' && isReleaseSmokeRoom(room, isServerEngineClient)) return null;
  if (room.projection.state.status.type !== 'playing') return null;
  if (!isGameInPlay(room, now)) return null;
  const seats = room.projection.seats;
  const players: CurrentGamePlayer[] = [];
  for (const color of ['white', 'black'] as const) {
    const clientId = seats[color];
    if (!clientId) return null;
    const isEngine = isServerEngineClient(clientId);
    const token = room.seatTokens[color];
    players.push({
      color,
      handle: null,
      botId: null,
      isEngine,
      name:
        token?.userDisplayName ??
        token?.userHandle ??
        (isEngine ? liveSeatEngineName(clientId, room.pveBotId, () => clientId) : null),
      ...liveSeatProfileIdentity(
        isEngine ? clientId : null,
        token?.userHandle ?? null,
        room.pveBotId,
        token,
      ),
    });
  }
  return finishGame({
    channelId,
    clock: room.projection.state.clock ?? null,
    deadlines,
    events: room.events as readonly { type: string; at?: number }[],
    gameSpecId: room.gameSpecId,
    now,
    players,
    ply: (room.projection.state as { moveNumber?: number }).moveNumber ?? 0,
    rated: room.rated,
    room,
    roomId: room.id,
    timeControl: room.timeControl ?? null,
  });
}

function gameFromTenantRoom(
  registration: VariantTenantRegistration,
  room: TenantManagedRoom,
  channelId: string | null,
  isEngine: EngineSeatPredicate,
  now: number,
  deadlines: DeadlineByRoom,
): CurrentGame | null {
  if (isInternalEngineTestLog(room.events)) return null;
  if (isReleaseSmokeRoom(room, isEngine)) return null;
  room = registration.publicRoom?.(room) ?? room;
  const projection = room.projection;
  if (projection?.state.status.type !== 'playing') return null;
  if (
    isUnlistedPlaytestGame({
      roomId: room.id,
      gameSpecId: registration.gameSpecId,
      timeControl: projection.timeControl,
    })
  )
    return null;
  if (!isGameInPlay(room as Parameters<typeof isGameInPlay>[0], now)) return null;
  const seats = projection.seats ?? {};
  const players: CurrentGamePlayer[] = [];
  for (const [color, clientId] of Object.entries(seats)) {
    if (!clientId) continue;
    const engineSeat = isEngine(clientId);
    const token = room.seatTokens?.[color];
    const engineName = engineSeat
      ? liveSeatEngineName(
          clientId,
          room.pveBotId,
          () => registration.engineDisplayName?.(clientId) ?? clientId,
        )
      : null;
    players.push({
      color,
      handle: null,
      botId: null,
      isEngine: engineSeat,
      name: token?.userDisplayName ?? token?.userHandle ?? engineName,
      ...liveSeatProfileIdentity(
        engineSeat ? clientId : null,
        token?.userHandle ?? null,
        room.pveBotId,
        token,
      ),
    });
  }
  if (players.length < 2) return null;
  return finishGame({
    channelId,
    clock: projection.clock ?? null,
    deadlines,
    events: room.events ?? [],
    gameSpecId: registration.gameSpecId,
    now,
    players,
    ply: projection.state.moveNumber ?? 0,
    rated: projection.rated ?? false,
    room: room as DeployGateRoom,
    roomId: room.id,
    timeControl: projection.timeControl ?? null,
  });
}

function finishGame(args: {
  channelId: string | null;
  clock: unknown;
  deadlines: DeadlineByRoom;
  events: readonly { type: string; at?: number }[];
  gameSpecId: string;
  now: number;
  players: CurrentGamePlayer[];
  ply: number;
  rated: boolean;
  room: DeployGateRoom;
  roomId: string;
  timeControl: { initialMs?: number; incrementMs?: number; daysPerMove?: number } | null;
}): CurrentGame | null {
  // Headless EvE never creates rooms; a both-engine live room is a code path
  // nothing here has vetted, so refuse rather than mislabel (as watch-live does).
  if (args.players.every((player) => player.isEngine)) return null;
  // Unknown spec ids are refused (fail-closed), never mapped to a default.
  const spec = maybeGameSpecForId(args.gameSpecId);
  if (!spec) return null;
  const observe = liveObservePolicy(spec.visibility, spec.id);
  const timeControl = normalizeTimeControl(args.timeControl);
  const timeClass = timeClassFor(timeControl);
  if (isStaleLiveRoom(args.room, args.timeControl, args.events, args.now)) return null;
  const deadline = args.deadlines.get(args.roomId) ?? null;
  return {
    channelId: args.channelId,
    clock: snapshotClock(args.clock, args.now),
    composition: args.players.some((player) => player.isEngine) ? 'pve' : 'pvp',
    deadline: deadline ? { dueAt: deadline.dueAt.toISOString(), seat: deadline.seat } : null,
    gameSpecId: args.gameSpecId,
    lastActivityAt: latestEventAt(args.events),
    observe,
    players: args.players,
    ply: args.ply,
    rated: args.rated,
    roomId: args.roomId,
    startedAt: firstEventAt(args.events),
    timeClass,
    timeControl,
    url: `/room/${encodeURIComponent(args.roomId)}`,
  };
}

function normalizeTimeControl(
  tc: { initialMs?: number; incrementMs?: number; daysPerMove?: number } | null,
): CurrentGame['timeControl'] {
  if (!tc || typeof tc.initialMs !== 'number') return null;
  return {
    initialMs: tc.initialMs,
    incrementMs: typeof tc.incrementMs === 'number' ? tc.incrementMs : 0,
    ...(typeof tc.daysPerMove === 'number' ? { daysPerMove: tc.daysPerMove } : {}),
  };
}

// Correspondence is decided by the same predicate the clock policy uses
// (presence of daysPerMove), never by the ms values: a 1-day allowance is
// 86,400,000 ms, which timeClassForPace would call classical.
export function timeClassFor(tc: CurrentGame['timeControl']): CurrentGameTimeClass | null {
  if (!tc) return null;
  if (clockPolicyKindFor(tc) === 'days-per-move') return 'correspondence';
  return timeClassForPace(tc.initialMs, tc.incrementMs);
}

// Both the chess ClockState and the tenant TenantClockState share this shape.
function snapshotClock(clock: unknown, now: number): CurrentGameClock | null {
  if (!clock || typeof clock !== 'object') return null;
  const record = clock as {
    activeColor?: unknown;
    remainingMs?: unknown;
    runningSince?: unknown;
  };
  if (!record.remainingMs || typeof record.remainingMs !== 'object') return null;
  const remainingMs: Record<string, number> = {};
  for (const [color, ms] of Object.entries(record.remainingMs as Record<string, unknown>)) {
    if (typeof ms === 'number' && Number.isFinite(ms)) remainingMs[color] = ms;
  }
  const activeColor = typeof record.activeColor === 'string' ? record.activeColor : null;
  const runningSince = typeof record.runningSince === 'number' ? record.runningSince : null;
  // Drain the running side to "now" so the snapshot is current at asOf, the
  // way the room's own clock tick would present it.
  if (activeColor && runningSince !== null && remainingMs[activeColor] !== undefined) {
    // A clock may start a moment after the move (a tenant's clockRunsFrom).
    remainingMs[activeColor] = Math.max(
      0,
      remainingMs[activeColor] - Math.max(0, now - runningSince),
    );
  }
  return {
    activeColor,
    asOf: now,
    remainingMs,
    running: activeColor !== null && runningSince !== null,
  };
}

function latestEventAt(events: readonly { at?: number }[]): number | null {
  let newest: number | null = null;
  for (const event of events) {
    if (typeof event.at === 'number' && (newest === null || event.at > newest)) newest = event.at;
  }
  return newest;
}

function firstEventAt(events: readonly { at?: number }[]): number | null {
  const first = events[0];
  return typeof first?.at === 'number' ? first.at : null;
}

// Live (clock-driven) games lead, human games before engine games;
// correspondence games follow. Within each group the newest game leads and the
// rest keep their start order, so a new game pushes the others down once and a
// move never reshuffles the page (decided 2026-11-14; activity and deadline
// order moved cards on every move). A game with no start time yet is the newest.
export function sortCurrentGames(games: CurrentGame[]): CurrentGame[] {
  const tier = (game: CurrentGame): number =>
    (game.timeClass === 'correspondence' ? 0 : 10) + (game.composition === 'pvp' ? 1 : 0);
  const started = (game: CurrentGame): number => game.startedAt ?? Number.POSITIVE_INFINITY;
  return [...games].sort((a, b) => {
    const byTier = tier(b) - tier(a);
    if (byTier !== 0) return byTier;
    const byStart = started(b) - started(a);
    if (byStart !== 0 && !Number.isNaN(byStart)) return byStart;
    return a.roomId < b.roomId ? -1 : a.roomId > b.roomId ? 1 : 0;
  });
}

// The live board payload for one listed game, or null. Fail-closed twice over:
// the game must be 'open' AND its spec must pass canServeLiveBoard, and only a
// registered per-tenant builder ever produces the payload (the same builders
// Mistboard TV uses). Masked and sealed games get nothing here by construction.
export async function currentGameBoardPayload(
  game: CurrentGame,
): Promise<Record<string, unknown> | null> {
  if (game.observe !== 'open') return null;
  if (!canServeLiveBoard(game.gameSpecId)) return null;
  if (!game.channelId || !hasLiveWatchPayloadBuilder(game.channelId)) return null;
  return liveWatchPayloadForFeatured({
    channelId: game.channelId,
    clock: game.clock,
    composition: game.composition,
    gameSpecId: game.gameSpecId,
    lastActivityAt: game.lastActivityAt ?? 0,
    lastMoveAt: game.lastActivityAt ?? 0,
    players: game.players.map((player) => ({
      color: player.color,
      isEngine: player.isEngine,
      name: player.name,
    })),
    ply: game.ply,
    rated: game.rated,
    roomId: game.roomId,
    startedAt: game.startedAt,
    timeControl: game.timeControl,
  });
}
