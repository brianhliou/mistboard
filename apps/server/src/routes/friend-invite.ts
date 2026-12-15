import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from './../account-session.js';
import { logger } from './../obs.js';
import { registeredVariantTenants } from './../variant-tenant/registry.js';
import { tenantRoomPairing } from './../variant-tenant/runtime.js';
import { type HttpApiContext, requireMethod, writeJson } from './lib.js';

// GET /api/rooms/:roomId/invite: what a visitor opening a live friend link may
// read before taking the open seat (#1436). The room page asks this before it
// dials the room's socket, because a connection claims an open seat. The answer
// is always a 200: `{ invite: {...} }` means "this is an invitation for you" (the
// page shows "Alice invited you to Xiangqi, 3 + 2" with a Join button, and dials
// only when it is pressed); `{ invite: null }` means connect as before. Every
// room page asks, so a 404 for the common "no" logged a console error on each
// open. A room not live in memory (a finished game the page replays, an unknown
// id) is also `null`: telling those apart would take a database read the page
// does not need. The path sits under /api/rooms/<id> so the FFQ banqi HTTP guard
// (ffq-banqi-http.ts) screens it like every room-addressed read.
//
// What it answers, and nothing more: the game, the pace and the creator's
// display name (null for a guest), which every client in the room already
// receives on the seat map. Never a board, a seat token, a handle, an email, a
// device id or an account id.
//
// When it answers: a live friend-link room (pairing 'friend-link', no days per
// move) still in play, with at least one seat taken and at least one open, whose
// tenant admits a stranger's connection, and the reader's account holds none of
// its seats (an account creator on a second browser is reseated by the socket,
// not invited). Lobby, rematch, challenge, bot and correspondence rooms answer
// null.

const FRIEND_INVITE_PATH = /^\/api\/rooms\/([^/]+)\/invite$/;

export type FriendInvitePreview = {
  gameSpecId: string;
  timeControl: { initialMs: number; incrementMs: number } | null;
  creatorName: string | null;
};

/** The parts of a room the preview reads, from either room runtime. */
export type FriendInviteRoomSummary = {
  gameSpecId: string;
  pairing: string | undefined;
  daysPerMove: number | undefined;
  timeControl: { initialMs: number; incrementMs: number } | null;
  statusType: string;
  seats: readonly {
    filled: boolean;
    userId: string | null | undefined;
    userHandle: string | null | undefined;
    userDisplayName: string | null | undefined;
  }[];
};

/** Pure: the preview for this room and reader, or null when it is no invitation. */
export function friendInvitePreviewFor(
  room: FriendInviteRoomSummary,
  viewerUserId: string | null,
): FriendInvitePreview | null {
  if (room.pairing !== 'friend-link') return null;
  if (typeof room.daysPerMove === 'number' && room.daysPerMove > 0) return null;
  if (room.statusType !== 'playing') return null;
  const filled = room.seats.filter((seat) => seat.filled);
  // Nobody seated yet is the creator's own first arrival; nobody open is a
  // game in progress.
  if (filled.length === 0 || filled.length === room.seats.length) return null;
  if (viewerUserId && room.seats.some((seat) => seat.userId === viewerUserId)) return null;
  const creator = filled[0]!;
  const creatorName = creator.userId ? creator.userDisplayName || creator.userHandle || null : null;
  return {
    gameSpecId: room.gameSpecId,
    timeControl: room.timeControl,
    creatorName,
  };
}

export type FriendInviteDeps = {
  loadRoom: (roomId: string) => Promise<FriendInviteRoomSummary | null>;
  viewerUserId: () => Promise<string | null>;
};

export async function friendInvitePreviewResult(
  roomId: string,
  deps: FriendInviteDeps,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const noInvite = { status: 200, body: { invite: null } };
  const room = await deps.loadRoom(roomId);
  if (!room) return noInvite;
  const preview = friendInvitePreviewFor(room, await deps.viewerUserId());
  if (!preview) return noInvite;
  // Spelled out so nothing else on the summary reaches the wire.
  return {
    status: 200,
    body: {
      invite: {
        gameSpecId: preview.gameSpecId,
        timeControl: preview.timeControl
          ? {
              initialMs: preview.timeControl.initialMs,
              incrementMs: preview.timeControl.incrementMs,
            }
          : null,
        creatorName: preview.creatorName,
      },
    },
  };
}

type SeatTokenNames = {
  userId?: string | null;
  userHandle?: string | null;
  userDisplayName?: string | null;
};

/**
 * A tenant room's seats for the preview. `projection.seats` holds only the
 * seats someone has taken (a missing key is an open seat), and the route does
 * not know the tenant's seat colors, so it counts: every table seats at least
 * two, and fewer than two taken means one is open. A larger table (mahjong)
 * with two or more taken reads as full here, and its visitor is seated on
 * arrival as before the Join step: the miss falls back to the old behaviour,
 * never to a wrong invitation.
 */
export function tenantSeatSummaries(
  seats: Partial<Record<string, string>> | undefined,
  tokens: Partial<Record<string, SeatTokenNames | undefined>> | undefined,
): FriendInviteRoomSummary['seats'] {
  const taken = Object.keys(seats ?? {})
    .filter((color) => Boolean(seats?.[color]))
    .map((color) => ({
      filled: true,
      userId: tokens?.[color]?.userId,
      userHandle: tokens?.[color]?.userHandle,
      userDisplayName: tokens?.[color]?.userDisplayName,
    }));
  const open = { filled: false, userId: null, userHandle: null, userDisplayName: null };
  return taken.length >= 2 ? taken : [...taken, ...Array(2 - taken.length).fill(open)];
}

function liveTimeControl(
  timeControl: { initialMs?: unknown; incrementMs?: unknown } | null | undefined,
): { initialMs: number; incrementMs: number } | null {
  if (!timeControl || typeof timeControl.initialMs !== 'number') return null;
  return {
    initialMs: timeControl.initialMs,
    incrementMs: typeof timeControl.incrementMs === 'number' ? timeControl.incrementMs : 0,
  };
}

function defaultFriendInviteDeps(ctx: HttpApiContext, request: IncomingMessage): FriendInviteDeps {
  return {
    loadRoom: async (roomId) => {
      const registration =
        registeredVariantTenants().find((entry) => roomId.startsWith(entry.roomIdPrefix)) ?? null;
      if (registration) {
        // The same door the room's socket uses: a gated tenant invites nobody.
        if (registration.admitsConnection) {
          if (!registration.admitsConnection(null)) return null;
        } else if (!registration.enabled()) {
          return null;
        }
        try {
          // Live rooms are in memory; a room that is not is no invitation.
          const room = registration.rooms.get(roomId);
          const projection = room?.projection;
          if (!room || !projection) return null;
          return {
            gameSpecId: registration.gameSpecId,
            pairing: room.events ? tenantRoomPairing({ events: room.events }) : undefined,
            daysPerMove: projection.timeControl?.daysPerMove,
            timeControl: liveTimeControl(projection.timeControl),
            statusType: projection.state.status.type,
            seats: tenantSeatSummaries(
              projection.seats,
              room.seatTokens as Partial<Record<string, SeatTokenNames | undefined>> | undefined,
            ),
          };
        } catch (err) {
          logger.warn({ err, roomId }, 'friend invite: room unavailable');
          return null;
        }
      }
      // Fog Chess runs on the chess runtime: its rooms live in ctx.rooms.
      const room = ctx.rooms.get(roomId);
      if (!room) return null;
      const seats = room.projection.seats;
      return {
        gameSpecId: room.gameSpecId,
        pairing: room.pairing,
        daysPerMove: room.projection.timeControl?.daysPerMove,
        timeControl: liveTimeControl(room.projection.timeControl),
        statusType: room.projection.state.status.type,
        seats: (['white', 'black'] as const).map((color) => {
          const token = room.seatTokens[color];
          const live = token && !token.revokedAt ? token : null;
          return {
            filled: Boolean(seats[color]),
            userId: live?.userId,
            userHandle: live?.userHandle,
            userDisplayName: live?.userDisplayName,
          };
        }),
      };
    },
    viewerUserId: async () => {
      try {
        return (await currentAccountUser(request))?.id ?? null;
      } catch {
        return null;
      }
    },
  };
}

export async function tryHandle(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const match = pathname.match(FRIEND_INVITE_PATH);
  if (!match) return false;
  if (!requireMethod(request, response, 'GET')) return true;
  const result = await friendInvitePreviewResult(
    decodeURIComponent(match[1]!),
    defaultFriendInviteDeps(ctx, request),
  );
  writeJson(response, result.status, result.body);
  return true;
}
