import { isInternalEngineTestLog } from './internal-engine-test.js';
/**
 * Mistboard TV live-featured election (watch-live).
 *
 * Scans the in-memory live room maps (the legacy chess map + every registered
 * variant tenant's map) for in-progress games whose spec visibility permits a
 * live board (liveObservePolicy === 'open'), and elects a featured game per
 * channel plus a cross-channel 'top' channel. Lazy per-request: at Mistboard's
 * liquidity there is no timer/actor — GET /api/watch/live runs the scan.
 *
 * Fail-closed invariants (tested in watch-live.test.ts):
 * - Fog ('dark') and hidden-identity rooms NEVER become candidates; the only
 *   policy consulted is liveObservePolicy, which is exhaustive over
 *   VisibilityRulesId.
 * - The live payload is only built for rooms that re-pass canServeLiveBoard,
 *   and only channels with a registered payload builder (a per-tenant function
 *   over public state) ever feature, so nothing hand-rolled leaves the server.
 *
 * Election: PvP outranks PvE (a live human game takes the hero over an engine
 * game); at equal composition, standard xiangqi outranks other variants on the
 * cross-variant 'top' channel; within a tier, the most recently active room.
 * Hysteresis: the currently featured room keeps the board while it is still
 * live and active (moving inside LIVE_TV_STALL_MS, every human seat connected
 * within LIVE_TV_ABSENT_GRACE_MS) and its tier is unbeaten, so recency alone
 * never yanks a game mid-broadcast; even a better tier waits out
 * LIVE_TV_MIN_DWELL_MS. An inactive game gives the board only to an active
 * one; with none it keeps it until the server ends it (room finished or clock
 * flagged), and the board never trades between two inactive games. EvE never
 * appears here — engine-vs-engine games run headless in the worker and reach
 * TV only as completed games.
 */

import { XIANGQI_SPEC_ID } from '@mistboard/game';
import { liveSeatEngineName, liveSeatProfileIdentity } from './first-party-bots.js';
import type { FlairKey } from './flair.js';
import type { PlayerTitle } from './persistence-titles.js';
import { isReleaseSmokeRoom } from './release-smoke.js';
import type { HttpApiContext } from './routes/lib.js';
import { canServeLiveBoard, isServerEngineClient } from './server-policy.js';
import type { Room } from './server-types.js';
import {
  registeredVariantTenants,
  type TenantManagedRoom,
  type VariantTenantRegistration,
} from './variant-tenant/registry.js';
import { listedOnSurface, listWatchChannels, type WatchChannel } from './watch-channels.js';

export const LIVE_TV_TOP_CHANNEL_ID = 'top';

// Per-channel live payload builders, registered as a module side effect by the
// owning games-route module (routes/xiangqi-games.ts etc.), mirroring the
// tenant-registration pattern. A builder produces the tenant's postgame-SHAPED
// payload for an IN-PROGRESS room (same per-ply views/timeline the finished
// replay serves, built from the events so far), which is what the web watch
// renderers replay. Doubles as the rendering-capability gate: a channel with no
// builder never produces live candidates (a tenant whose bespoke watch
// renderer has no live path yet), so the client is never handed a live game it
// cannot draw.
export type LiveWatchPayloadBuilder = (roomId: string) => Promise<Record<string, unknown> | null>;

const liveWatchPayloadBuilders = new Map<string, LiveWatchPayloadBuilder>();

export function registerLiveWatchPayloadBuilder(
  channelId: string,
  builder: LiveWatchPayloadBuilder,
): void {
  liveWatchPayloadBuilders.set(channelId, builder);
}

export function hasLiveWatchPayloadBuilder(channelId: string): boolean {
  return liveWatchPayloadBuilders.has(channelId);
}

// The featured room's live payload. Re-checks the visibility policy before the
// builder runs (fail-closed: a room whose spec is not 'open' serves nothing, no
// matter how it was elected). Null when the builder is missing or the room has
// moved on (e.g. just finished) — the route then withholds the featured moment
// for this poll rather than serving a stale board.
export async function liveWatchPayloadForFeatured(
  featured: LiveTvCandidate,
): Promise<Record<string, unknown> | null> {
  if (!listedOnSurface(featured.gameSpecId)) return null;
  if (!canServeLiveBoard(featured.gameSpecId)) return null;
  const builder = liveWatchPayloadBuilders.get(featured.channelId);
  if (!builder) return null;
  return builder(featured.roomId);
}

// A live game with no event in this window is dormant (an abandoned room the
// sweeps have not reaped yet) and does not belong on the hero board.
// Correspondence never does, fresh or not (see isCorrespondence). A live clock still ticking toward its flag overrides it
// (see clockStillRunning).
export const LIVE_TV_FRESH_WINDOW_MS = 10 * 60 * 1000;

// A live (non-correspondence) clock that is running and has not yet flagged
// means the game ends on the board soon, by a move or by the flag, so it is
// not dormant however long the mover has sat. Until 2026-10-03 the window
// above alone decided: a 10+5 jungle game whose guest walked away left the
// feed at last-move + 10:00, 8 s before the flag, the homepage board's load
// of the finished record 404'd, and it hard-swapped to a 2-hour-old game.
function clockStillRunning(clock: unknown, timeControl: unknown, now: number): boolean {
  if (isCorrespondence(timeControl)) return false;
  const live = clock as {
    activeColor?: string | null;
    remainingMs?: Record<string, number>;
    runningSince?: number | null;
  } | null;
  if (!live?.activeColor || typeof live.runningSince !== 'number') return false;
  const remaining = live.remainingMs?.[live.activeColor];
  return typeof remaining === 'number' && now - live.runningSince < remaining;
}

// A live game with no MOVE in this long has been walked away from, and must not
// hold the featured board while its clock runs down to the flag (2026-10-08:
// four abandoned 2-19 ply games each froze the homepage for ~10 minutes). It
// stays a candidate (the clock rule above still owns "is it live"), and the
// election prefers any game that is still moving over it, sticky pick included.
// The bar is a preference, never a filter (2026-10-28): with no moving game a
// stalled one keeps the board, because a long think is not an ended game and
// the fallback was an older finished one (jgl_08d3d49f, 10+5: a guest's 100 s
// think with 356 s on the clock blanked the live board for ~40 s). Slower paces
// scale the bar so a thinking player is not passed over: see liveTvStallMs.
export const LIVE_TV_STALL_MS = 60 * 1000;

// Three average moves' worth of thinking at this pace (the 40-move estimate of
// estimatedTimeControlSeconds: initial/40 + increment per move), never below
// LIVE_TV_STALL_MS. 10+5 stays at 60 s; 30+0 gets 135 s; untimed gets the floor.
export function liveTvStallMs(timeControl: unknown): number {
  const tc = timeControl as { initialMs?: number; incrementMs?: number } | null;
  const initialMs = typeof tc?.initialMs === 'number' ? tc.initialMs : 0;
  const incrementMs = typeof tc?.incrementMs === 'number' ? tc.incrementMs : 0;
  return Math.max(LIVE_TV_STALL_MS, 3 * (initialMs / 40 + incrementMs));
}

function isStalled(candidate: LiveTvCandidate, now: number): boolean {
  return now - candidate.lastMoveAt > liveTvStallMs(candidate.timeControl);
}

// A human seat with no connected socket has left the game (closed the tab, lost
// the network). Neither PvP nor PvE forfeits on a disconnect, so the room stays
// live until the clock flags, and until 2026-11-29 the only signal was the
// stall bar above (60 s or more), which kept a game whose player had gone on
// the hero board over a game both players were still playing. A reload or a
// network blip reconnects within a few seconds, so absence counts only once it
// has lasted this long, measured from the first poll that saw it.
export const LIVE_TV_ABSENT_GRACE_MS = 15 * 1000;

// Once a game takes the board, a better tier waits this long before taking it
// away, so two games never trade the board on consecutive polls. An inactive
// featured game does not get the dwell: it already took the stall bar or the
// absence grace to become inactive, and an active game should replace it.
export const LIVE_TV_MIN_DWELL_MS = 20 * 1000;

// Inactive: no move past the stall bar, or a human seat gone past the grace.
// A preference, never a filter: an inactive game still features when no game
// on the channel is active.
function isInactive(candidate: LiveTvCandidate, now: number): boolean {
  if (isStalled(candidate, now)) return true;
  const absentSince = candidate.absentSince;
  return typeof absentSince === 'number' && now - absentSince >= LIVE_TV_ABSENT_GRACE_MS;
}

// When each live room was first seen with a human seat unconnected; cleared on
// reconnect and pruned to the rooms of the latest scan.
const absentSinceByRoom = new Map<string, number>();

type PresenceClient = { seat?: string; displaced?: boolean };

// True when some human seat has no live, non-displaced socket on that color.
function humanSeatAbsent(
  clients: Iterable<PresenceClient> | undefined,
  players: readonly LiveTvPlayer[],
): boolean {
  const connected = new Set<string>();
  for (const client of clients ?? []) {
    if (client.displaced || !client.seat || client.seat === 'spectator') continue;
    connected.add(client.seat);
  }
  return players.some((player) => !player.isEngine && !connected.has(player.color));
}

// A game earns the hero board only once BOTH sides have moved. The gate reads
// the state's moveNumber, which every variant starts at 1 and advances after
// the second mover's ply, so 2 is the first position both players have
// touched. Below that the board is untouched or one move old, and a room
// abandoned at that point strands the homepage on an all-face-down board
// (2026-08-27: the hero sat on a one-flip banqi room after both guests left).
export const LIVE_TV_MIN_MOVE_NUMBER = 2;

function isMoveEvent(event: { type: string }): boolean {
  return event.type === 'move-played' || event.type === 'move';
}

// A candidate's `ply` is the number of plies PLAYED (move events), the same
// count the tenant runtime stamps on client events, and it is what followers
// compare to learn the position changed. Until 2026-09-21 it was the
// moveNumber above, which only advances after the SECOND mover's ply, so
// `?ply=` reported "unchanged" for every first-mover move and the /watch and
// homepage boards updated on every other ply, one move behind half the time.
function pliesPlayed(events: readonly { type: string }[]): number {
  let ply = 0;
  for (const event of events) {
    if (isMoveEvent(event)) ply += 1;
  }
  return ply;
}

// When the last move was played (room start when none has been). Not the last
// event: seat joins, reconnects and clock pauses append events too, and none of
// them moves the board.
export function lastMoveAt(events: readonly { type: string; at?: number }[]): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (isMoveEvent(event) && typeof event.at === 'number') return event.at;
  }
  return firstEventAt(events);
}

export type LiveTvComposition = 'pvp' | 'pve';

export type LiveTvPlayer = {
  color: string;
  name: string | null;
  isEngine: boolean;
  // Profile identity for the seat, so TV can link a live name the same way the
  // finished-game surfaces do. At most one is ever set: `handle` addresses
  // /@/<handle> for a signed-in human, `botId` addresses /bot/<id> for a
  // first-party bot. Both absent for a guest, and for a raw engine-version seat
  // with no bot identity in front of it — neither has a public page.
  handle?: string | null;
  botId?: string | null;
  // Verified title and flair beside a linkable handle (#1083); omitted when
  // unset and for every seat without a handle (liveSeatProfileIdentity).
  title?: PlayerTitle;
  flair?: FlairKey;
};

export type LiveTvCandidate = {
  roomId: string;
  gameSpecId: string;
  channelId: string;
  composition: LiveTvComposition;
  players: LiveTvPlayer[];
  // Plies played so far (see pliesPlayed); the follower's change token.
  ply: number;
  rated: boolean;
  startedAt: number | null;
  lastActivityAt: number;
  // The last move's time (see lastMoveAt); the stall rule reads this.
  lastMoveAt: number;
  timeControl: unknown;
  clock: unknown;
  // When a human seat was first seen with no connected socket, or null while
  // every human seat is connected (see LIVE_TV_ABSENT_GRACE_MS). Election
  // input only: the route strips it from the public payload.
  absentSince?: number | null;
};

type EngineSeatPredicate = (clientId: string | undefined) => boolean;

export function collectLiveTvCandidates(ctx: HttpApiContext, now = Date.now()): LiveTvCandidate[] {
  const channels = listWatchChannels();
  const enabledChannelIds = new Set(channels.map((channel) => channel.id));
  const candidates: LiveTvCandidate[] = [];

  // Legacy chess map. Every chess-stack spec is fog today, so this walk yields
  // nothing — kept generic so an open chess-stack spec would light up through
  // the same policy gate instead of a second code path.
  for (const room of ctx.rooms.values()) {
    const candidate = candidateFromChessRoom(room, channels, now);
    if (candidate) candidates.push(candidate);
  }

  for (const registration of registeredVariantTenants()) {
    const watch = registration.watch;
    if (!watch || !registration.enabled() || !listedOnSurface(registration.gameSpecId)) continue;
    if (!enabledChannelIds.has(watch.channelId)) continue;
    if (!canServeLiveBoard(registration.gameSpecId)) continue;
    if (!hasLiveWatchPayloadBuilder(watch.channelId)) continue;
    const isEngine = registration.isEngineClientId ?? isServerEngineClient;
    for (const room of registration.rooms.values()) {
      const candidate = candidateFromTenantRoom(registration, room, isEngine, now);
      if (!candidate) continue;
      if (humanSeatAbsent(room.clients as Iterable<PresenceClient>, candidate.players)) {
        const since = absentSinceByRoom.get(candidate.roomId) ?? now;
        absentSinceByRoom.set(candidate.roomId, since);
        candidate.absentSince = since;
      } else {
        absentSinceByRoom.delete(candidate.roomId);
        candidate.absentSince = null;
      }
      candidates.push(candidate);
    }
  }
  const live = new Set(candidates.map((candidate) => candidate.roomId));
  for (const roomId of absentSinceByRoom.keys()) {
    if (!live.has(roomId)) absentSinceByRoom.delete(roomId);
  }
  return candidates;
}

function candidateFromChessRoom(
  room: Room,
  channels: readonly WatchChannel[],
  now: number,
): LiveTvCandidate | null {
  if (room.mode === 'pve' && isReleaseSmokeRoom(room, isServerEngineClient)) return null;
  if (room.projection.state.status.type !== 'playing') return null;
  if (!canServeLiveBoard(room.gameSpecId)) return null;
  const channel = channels.find((entry) => entry.gameSpecIds.includes(room.gameSpecId));
  if (!channel || !hasLiveWatchPayloadBuilder(channel.id)) return null;
  const seats = room.projection.seats;
  const players: LiveTvPlayer[] = [];
  for (const color of ['white', 'black'] as const) {
    const clientId = seats[color];
    if (!clientId) return null;
    const isEngine = isServerEngineClient(clientId);
    const token = room.seatTokens[color];
    players.push({
      color,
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
  return finishCandidate({
    channelId: channel.id,
    clock: null,
    events: room.events as readonly { type: string; at?: number }[],
    gameSpecId: room.gameSpecId,
    moveNumber: (room.projection.state as { moveNumber?: number }).moveNumber ?? 0,
    now,
    players,
    rated: room.rated,
    roomId: room.id,
    timeControl: room.timeControl ?? null,
  });
}

function candidateFromTenantRoom(
  registration: VariantTenantRegistration,
  room: TenantManagedRoom,
  isEngine: EngineSeatPredicate,
  now: number,
): LiveTvCandidate | null {
  if (isInternalEngineTestLog(room.events)) return null;
  if (isReleaseSmokeRoom(room, isEngine)) return null;
  room = registration.publicRoom?.(room) ?? room;
  const projection = room.projection;
  if (projection?.state.status.type !== 'playing') return null;
  const seats = projection.seats ?? {};
  const players: LiveTvPlayer[] = [];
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
  return finishCandidate({
    channelId: registration.watch!.channelId,
    clock: projection.clock ?? null,
    events: room.events ?? [],
    gameSpecId: registration.gameSpecId,
    moveNumber: projection.state.moveNumber ?? 0,
    now,
    players,
    rated: projection.rated ?? false,
    roomId: room.id,
    timeControl: projection.timeControl ?? null,
  });
}

function finishCandidate(args: {
  channelId: string;
  clock: unknown;
  events: readonly { type: string; at?: number }[];
  gameSpecId: string;
  moveNumber: number;
  now: number;
  players: LiveTvPlayer[];
  rated: boolean;
  roomId: string;
  timeControl: unknown;
}): LiveTvCandidate | null {
  // Headless EvE never creates rooms; a both-engine live room would be a new
  // code path this module has not vetted, so refuse rather than mislabel.
  if (args.players.every((player) => player.isEngine)) return null;
  if (args.moveNumber < LIVE_TV_MIN_MOVE_NUMBER) return null;
  if (isCorrespondence(args.timeControl)) return null;
  const lastActivityAt = latestEventAt(args.events);
  if (lastActivityAt === null) return null;
  if (
    args.now - lastActivityAt > LIVE_TV_FRESH_WINDOW_MS &&
    !clockStillRunning(args.clock, args.timeControl, args.now)
  ) {
    return null;
  }
  return {
    channelId: args.channelId,
    clock: args.clock,
    composition: args.players.some((player) => player.isEngine) ? 'pve' : 'pvp',
    gameSpecId: args.gameSpecId,
    lastActivityAt,
    lastMoveAt: lastMoveAt(args.events) ?? lastActivityAt,
    players: args.players,
    ply: pliesPlayed(args.events),
    rated: args.rated,
    roomId: args.roomId,
    startedAt: firstEventAt(args.events),
    timeControl: args.timeControl,
  };
}

// The hero board is a live TV (lichess parity): a correspondence game moves
// once a day, so it reads as a frozen board even right after a move.
function isCorrespondence(timeControl: unknown): boolean {
  return Boolean((timeControl as { daysPerMove?: number } | null)?.daysPerMove);
}

function latestEventAt(events: readonly { at?: number }[]): number | null {
  const last = events[events.length - 1];
  return typeof last?.at === 'number' ? last.at : null;
}

function firstEventAt(events: readonly { at?: number }[]): number | null {
  const first = events[0];
  return typeof first?.at === 'number' ? first.at : null;
}

// Featured-room memory per channel, for hysteresis across polls: the room and
// when it took the board (the dwell reads it). Room ids are unguessable and the
// map only ever grows by one entry per channel, so this is safe module-level
// state; entries clear when their channel has no candidates.
const featuredRoomByChannel = new Map<string, { roomId: string; since: number }>();

export function resetLiveTvFeaturedForTest(): void {
  featuredRoomByChannel.clear();
  absentSinceByRoom.clear();
}

// Ranking score for the featured board. Two signals, in priority order:
//
//   1. Composition: a human game always outranks an engine game (worth 2, so
//      the flagship bonus below can never lift a PvE game over a PvP one).
//   2. Flagship variant: at equal composition, standard xiangqi wins (worth 1).
//
// The flagship bonus exists because the cross-variant 'top' channel is the
// default landing channel, and its only other signal is recency. A visitor
// arriving from xiangqi content would otherwise land on whichever variant
// happened to move most recently, which in practice is a bot game on a mini
// variant. On a variant-filtered channel every candidate shares a gameSpecId,
// so the bonus cancels out and this is exactly the old pvp-over-pve rule.
function tier(candidate: LiveTvCandidate): number {
  const composition = candidate.composition === 'pvp' ? 2 : 0;
  const flagship = candidate.gameSpecId === XIANGQI_SPEC_ID ? 1 : 0;
  return composition + flagship;
}

export function electLiveTvFeatured(
  channelId: string,
  candidates: LiveTvCandidate[],
  now: number,
): LiveTvCandidate | null {
  const onChannel = candidates.filter(
    (candidate) => channelId === LIVE_TV_TOP_CHANNEL_ID || candidate.channelId === channelId,
  );
  if (onChannel.length === 0) {
    featuredRoomByChannel.delete(channelId);
    return null;
  }
  const active = onChannel.filter((candidate) => !isInactive(candidate, now));
  const memory = featuredRoomByChannel.get(channelId);
  const current = memory
    ? onChannel.find((candidate) => candidate.roomId === memory.roomId)
    : undefined;
  let chosen: LiveTvCandidate;
  if (!current) {
    // Cold (or the featured game ended): the best active game, else the best of
    // the inactive ones, so a live game on the clock never leaves the board empty.
    chosen = bestCandidate(active.length > 0 ? active : onChannel);
  } else if (isInactive(current, now)) {
    // Inactive yields to any active game, and only to one: two inactive games
    // never trade the board, so a stalled pair cannot alternate on tier.
    chosen = active.length > 0 ? bestCandidate(active) : current;
  } else {
    // Active: recency never switches the board mid-game; a strictly better
    // active tier does, once the current game has held it LIVE_TV_MIN_DWELL_MS.
    const best = bestCandidate(active);
    const dwelling = memory !== undefined && now - memory.since < LIVE_TV_MIN_DWELL_MS;
    chosen = !dwelling && tier(best) > tier(current) ? best : current;
  }
  if (memory?.roomId !== chosen.roomId) {
    featuredRoomByChannel.set(channelId, { roomId: chosen.roomId, since: now });
  }
  return chosen;
}

function bestCandidate(pool: readonly LiveTvCandidate[]): LiveTvCandidate {
  return pool.reduce((left, right) =>
    tier(right) > tier(left) ||
    (tier(right) === tier(left) && right.lastActivityAt > left.lastActivityAt)
      ? right
      : left,
  );
}

// Valid ?channel= values for /api/watch/live: 'top' plus every enabled channel.
export function isLiveTvChannelId(channelId: string): boolean {
  if (channelId === LIVE_TV_TOP_CHANNEL_ID) return true;
  return listWatchChannels().some((channel) => channel.id === channelId);
}
