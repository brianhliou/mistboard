/**
 * Games in progress for one viewer (#1456): the unfinished live rooms (real
 * time or against a bot) the viewer holds a seat in, so the homepage and the
 * Play menu can offer a way back after the player navigates away.
 *
 * Two ways a seat is recognised:
 * - A signed-in account: every in-memory room whose seat token for some colour
 *   carries that account's user id (the server's own record, no lookup table).
 * - A guest browser: it names the rooms and seats it holds a seat token for
 *   (`roomId:seat` pairs from localStorage). The token itself is never sent or
 *   needed, so this answers only what a spectator with the room link could see
 *   already: who sits in the room and which side is to move.
 *
 * Hidden-information boundary (tested in my-live-games.test.ts): an entry is
 * the room id, the variant, the opponents' names and whether the viewer's side
 * is to move. Side to move is public in every variant (the clock shows it).
 * Nothing from the board, the hand, the deal or the move list leaves here, and
 * the entry type is spelled out field by field so nothing rides along.
 *
 * FFQ banqi keeps its own boundary (ffq-banqi-http.ts): its rooms are listed
 * only for a viewer ffqBanqiAdmits lets play it, so a closed door stays closed.
 *
 * Which rooms count: status 'playing', not paused, a live clock policy
 * (correspondence has its own homepage row), a known variant (unknown spec ids
 * are refused, never mapped to a default), not a release smoke or internal
 * engine test, at least one human seat, and a move or other event within
 * RESUME_WINDOW_MS. The window is wider than the deploy gate's idle cutoff on
 * purpose: that one asks whether a game is being played right now, this one
 * whether there is a game the viewer could go back to. A live game with a
 * running clock ends on its own when the clock flags.
 */

import { clockPolicyKindFor, maybeGameSpecForId } from '@mistboard/game';
import { isFFQBanqiGame } from './ffq-banqi-access.js';
import { liveSeatEngineName, liveSeatProfileIdentity } from './first-party-bots.js';
import { isInternalEngineTestLog } from './internal-engine-test.js';
import { isReleaseSmokeRoom } from './release-smoke.js';
import type { HttpApiContext } from './routes/lib.js';
import { isServerEngineClient } from './server-policy.js';
import type { Room } from './server-types.js';
import {
  registeredVariantTenants,
  type TenantManagedRoom,
  type VariantTenantRegistration,
} from './variant-tenant/registry.js';

// How long after its last event an unfinished live room is still offered.
export const RESUME_WINDOW_MS = 60 * 60_000;

// At most this many guest pairs are read per request.
export const MAX_GUEST_ROOMS = 20;

const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;
const SEAT_PATTERN = /^[a-z]{1,16}$/;

export type GameInProgressOpponent = {
  name: string | null;
  isEngine: boolean;
  // The /bot/:id slug for a first-party bot; null otherwise.
  botId: string | null;
};

export type GameInProgress = {
  roomId: string;
  url: string;
  gameSpecId: string;
  opponents: GameInProgressOpponent[];
  yourTurn: boolean;
};

export type GuestSeat = { roomId: string; seat: string };

// Parse `roomId:seat,roomId:seat` from the query. Malformed pairs are dropped;
// at most MAX_GUEST_ROOMS are kept.
export function parseGuestSeats(raw: string | null): GuestSeat[] {
  if (!raw) return [];
  const seats: GuestSeat[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(',')) {
    if (seats.length >= MAX_GUEST_ROOMS) break;
    const [roomId, seat, extra] = part.split(':');
    if (extra !== undefined || !roomId || !seat) continue;
    if (!ROOM_ID_PATTERN.test(roomId) || !SEAT_PATTERN.test(seat)) continue;
    if (seen.has(roomId)) continue;
    seen.add(roomId);
    seats.push({ roomId, seat });
  }
  return seats;
}

type SeatEntry = {
  clientId: string;
  isEngine: boolean;
  name: string | null;
  botId: string | null;
  userId: string | null;
  deviceId: string | null;
};

type Candidate = {
  roomId: string;
  gameSpecId: string;
  turn: string | null;
  seats: Map<string, SeatEntry>;
};

type SeatTokenLike = {
  userId?: string | null;
  deviceId?: string | null;
  userHandle?: string | null;
  userDisplayName?: string | null;
  revokedAt?: Date | null;
};

function lastEventAt(events: readonly { at?: number }[] | undefined): number | null {
  if (!events) return null;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const at = events[index]?.at;
    if (typeof at === 'number') return at;
  }
  return null;
}

function resumable(args: {
  status: { type: string };
  paused: unknown;
  timeControl: Parameters<typeof clockPolicyKindFor>[0];
  events: readonly { at?: number }[] | undefined;
  gameSpecId: string;
  now: number;
}): boolean {
  if (args.status.type !== 'playing') return false;
  if (args.paused) return false;
  if (clockPolicyKindFor(args.timeControl) !== 'live') return false;
  if (!maybeGameSpecForId(args.gameSpecId)) return false;
  const last = lastEventAt(args.events);
  return last !== null && args.now - last <= RESUME_WINDOW_MS;
}

function turnOf(status: { type: string }): string | null {
  const turn = (status as { turn?: unknown }).turn;
  return typeof turn === 'string' ? turn : null;
}

function seatEntry(args: {
  clientId: string;
  isEngine: boolean;
  token: SeatTokenLike | undefined;
  pveBotId: string | null | undefined;
  engineName: () => string;
}): SeatEntry {
  const token = args.token && !args.token.revokedAt ? args.token : undefined;
  const handle = token?.userHandle ?? null;
  const identity = liveSeatProfileIdentity(
    args.isEngine ? args.clientId : null,
    handle,
    args.pveBotId,
  );
  return {
    botId: identity.botId ?? null,
    clientId: args.clientId,
    isEngine: args.isEngine,
    name:
      token?.userDisplayName ??
      handle ??
      (args.isEngine ? liveSeatEngineName(args.clientId, args.pveBotId, args.engineName) : null),
    userId: token?.userId ?? null,
    deviceId: token?.deviceId ?? null,
  };
}

function chessCandidate(room: Room, now: number): Candidate | null {
  if (room.mode === 'pve' && isReleaseSmokeRoom(room, isServerEngineClient)) return null;
  const state = room.projection.state;
  if (
    !resumable({
      events: room.events as readonly { at?: number }[],
      gameSpecId: room.gameSpecId,
      now,
      paused: (room.projection as { paused?: unknown }).paused,
      status: state.status,
      timeControl: room.timeControl,
    })
  )
    return null;
  const seats = new Map<string, SeatEntry>();
  for (const color of ['white', 'black'] as const) {
    const clientId = room.projection.seats[color];
    if (!clientId) return null;
    seats.set(
      color,
      seatEntry({
        clientId,
        engineName: () => clientId,
        isEngine: isServerEngineClient(clientId),
        pveBotId: room.pveBotId,
        token: room.seatTokens[color],
      }),
    );
  }
  return { gameSpecId: room.gameSpecId, roomId: room.id, seats, turn: turnOf(state.status) };
}

function tenantCandidate(
  registration: VariantTenantRegistration,
  original: TenantManagedRoom,
  now: number,
): Candidate | null {
  const isEngine = registration.isEngineClientId ?? isServerEngineClient;
  if (isInternalEngineTestLog(original.events ?? [])) return null;
  if (isReleaseSmokeRoom(original, isEngine)) return null;
  // Status and seats come from the public view (Xiangqi Mahjong masks its
  // room for anyone not seated); seat identities from the server's tokens.
  const room = registration.publicRoom?.(original) ?? original;
  const projection = room.projection;
  if (!projection) return null;
  if (
    !resumable({
      events: room.events ?? original.events,
      gameSpecId: registration.gameSpecId,
      now,
      paused: (projection as { paused?: unknown }).paused,
      status: projection.state.status,
      timeControl: projection.timeControl,
    })
  )
    return null;
  const seats = new Map<string, SeatEntry>();
  for (const [color, clientId] of Object.entries(projection.seats ?? {})) {
    if (!clientId) continue;
    seats.set(
      color,
      seatEntry({
        clientId,
        engineName: () => registration.engineDisplayName?.(clientId) ?? clientId,
        isEngine: isEngine(clientId),
        pveBotId: original.pveBotId,
        token: original.seatTokens?.[color] as SeatTokenLike | undefined,
      }),
    );
  }
  if (seats.size < 2) return null;
  return {
    gameSpecId: registration.gameSpecId,
    roomId: original.id,
    seats,
    turn: turnOf(projection.state.status),
  };
}

function candidateFor(ctx: HttpApiContext, roomId: string, now: number): Candidate | null {
  const chess = ctx.rooms.get(roomId);
  if (chess) return chessCandidate(chess, now);
  for (const registration of registeredVariantTenants()) {
    if (!registration.enabled()) continue;
    const room = registration.rooms.get(roomId);
    if (room) return tenantCandidate(registration, room, now);
  }
  return null;
}

function* allCandidates(ctx: HttpApiContext, now: number): Generator<Candidate> {
  for (const room of ctx.rooms.values()) {
    const candidate = chessCandidate(room, now);
    if (candidate) yield candidate;
  }
  for (const registration of registeredVariantTenants()) {
    if (!registration.enabled()) continue;
    for (const room of registration.rooms.values()) {
      const candidate = tenantCandidate(registration, room, now);
      if (candidate) yield candidate;
    }
  }
}

// The entry for one seat of a candidate, or null when that seat is not a
// human seat in a game with at least one other occupant.
function entryFor(candidate: Candidate, seat: string): GameInProgress | null {
  const mine = candidate.seats.get(seat);
  if (!mine || mine.isEngine) return null;
  const opponents: GameInProgressOpponent[] = [];
  for (const [color, entry] of candidate.seats) {
    if (color === seat) continue;
    opponents.push({ botId: entry.botId, isEngine: entry.isEngine, name: entry.name });
  }
  if (opponents.length === 0) return null;
  return {
    gameSpecId: candidate.gameSpecId,
    opponents,
    roomId: candidate.roomId,
    url: `/room/${encodeURIComponent(candidate.roomId)}`,
    yourTurn: candidate.turn === seat,
  };
}

/**
 * The viewer's games in progress: the account's seats first (when signed in),
 * then the guest pairs the browser named, one entry per room.
 */
export function collectGamesInProgress(
  ctx: HttpApiContext,
  viewer: { userId: string | null; guestSeats: readonly GuestSeat[]; ffqAdmitted: boolean },
  now = Date.now(),
): GameInProgress[] {
  const games: GameInProgress[] = [];
  const seen = new Set<string>();
  const admitted = (candidate: Candidate): boolean =>
    viewer.ffqAdmitted || !isFFQBanqiGame(candidate);
  if (viewer.userId) {
    for (const candidate of allCandidates(ctx, now)) {
      if (!admitted(candidate)) continue;
      for (const [color, entry] of candidate.seats) {
        if (entry.userId !== viewer.userId) continue;
        const game = entryFor(candidate, color);
        if (game && !seen.has(game.roomId)) {
          seen.add(game.roomId);
          games.push(game);
        }
        break;
      }
    }
  }
  for (const { roomId, seat } of viewer.guestSeats.slice(0, MAX_GUEST_ROOMS)) {
    if (seen.has(roomId)) continue;
    const candidate = candidateFor(ctx, roomId, now);
    if (!candidate || !admitted(candidate)) continue;
    const game = entryFor(candidate, seat);
    if (!game) continue;
    seen.add(roomId);
    games.push(game);
  }
  return games;
}

/**
 * The requester's unfinished live game against a bot, if any (#1459): one bot
 * game at a time per account, or per guest browser when signed out. Same
 * rooms as the Game in progress card (live clock, playing, within
 * RESUME_WINDOW_MS, no release smoke or internal engine test), narrowed to
 * games whose every opponent is a server engine, so the refusal points at a
 * game the card also offers. A signed-in requester is matched by account only;
 * a signed-out one by the browser id its seats recorded (the attribution
 * LiveGameAdmission uses). EvE has no human seat and never matches.
 */
/**
 * A bot room that is still open and that no person has joined yet (#1459), or
 * null. A room created over the API counts as a live game only once a player
 * takes its seat, so the one-bot-game limit also remembers the room a request
 * just made and looks it up here: creating several rooms first and joining
 * them all afterwards is refused the same way.
 */
export function unjoinedBotRoom(ctx: HttpApiContext, roomId: string): GameInProgress | null {
  type Open = {
    status?: { type: string };
    seatTokens?: Record<string, SeatTokenLike | undefined>;
    gameSpecId: string;
    engines: SeatEntry[];
  };
  let open: Open | null = null;
  const chess = ctx.rooms.get(roomId);
  if (chess) {
    if (chess.mode !== 'pve') return null;
    const engines: SeatEntry[] = [];
    for (const clientId of Object.values(chess.projection.seats)) {
      if (!clientId || !isServerEngineClient(clientId)) continue;
      engines.push(
        seatEntry({
          clientId,
          engineName: () => clientId,
          isEngine: true,
          pveBotId: chess.pveBotId,
          token: undefined,
        }),
      );
    }
    open = {
      engines,
      gameSpecId: chess.gameSpecId,
      seatTokens: chess.seatTokens as Record<string, SeatTokenLike | undefined>,
      status: chess.projection.state.status,
    };
  } else {
    for (const registration of registeredVariantTenants()) {
      if (!registration.enabled()) continue;
      const original = registration.rooms.get(roomId);
      if (!original) continue;
      const room = registration.publicRoom?.(original) ?? original;
      const isEngine = registration.isEngineClientId ?? isServerEngineClient;
      const engines: SeatEntry[] = [];
      for (const clientId of Object.values(room.projection?.seats ?? {})) {
        if (!clientId || !isEngine(clientId)) continue;
        engines.push(
          seatEntry({
            clientId,
            engineName: () => registration.engineDisplayName?.(clientId) ?? clientId,
            isEngine: true,
            pveBotId: original.pveBotId,
            token: undefined,
          }),
        );
      }
      open = {
        engines,
        gameSpecId: registration.gameSpecId,
        seatTokens: original.seatTokens as Record<string, SeatTokenLike | undefined> | undefined,
        status: room.projection?.state.status,
      };
      break;
    }
  }
  if (open?.status?.type !== 'playing') return null;
  const joined = Object.values(open.seatTokens ?? {}).some(
    (token) => token && !token.revokedAt && (token.userId || token.deviceId),
  );
  if (joined) return null;
  const opponents: GameInProgressOpponent[] = open.engines.map((entry) => ({
    botId: entry.botId,
    isEngine: true,
    name: entry.name,
  }));
  return {
    gameSpecId: open.gameSpecId,
    opponents,
    roomId,
    url: `/room/${encodeURIComponent(roomId)}`,
    yourTurn: false,
  };
}

export function findLiveBotGame(
  ctx: HttpApiContext,
  identity: { userId?: string | null; deviceId?: string | null },
  now = Date.now(),
): GameInProgress | null {
  const userId = identity.userId ?? null;
  const deviceId = identity.deviceId ?? null;
  if (!userId && !deviceId) return null;
  const mine = (entry: SeatEntry): boolean =>
    !entry.isEngine && (userId ? entry.userId === userId : entry.deviceId === deviceId);
  for (const candidate of allCandidates(ctx, now)) {
    for (const [color, entry] of candidate.seats) {
      if (!mine(entry)) continue;
      const game = entryFor(candidate, color);
      if (game?.opponents.every((opponent) => opponent.isEngine)) return game;
    }
  }
  return null;
}
