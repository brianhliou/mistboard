import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  DARK_CHESS_SPEC_ID,
  DAY_MS,
  isCorrespondenceRatedSpec,
  isOfficialCorrespondenceTimeControl,
  isRetiredGameSpec,
  type RoomPairing,
  type RoomTimeControl,
} from '@mistboard/game';
import { currentAccountUser } from './../account-session.js';
import {
  mayPlayCorrespondence,
  mayPlayCorrespondenceByUserId,
} from './../correspondence-access.js';
import {
  challengeTargetStatus,
  notifyCorrespondenceChallenge,
  notifyCorrespondenceHostStart,
  notifyCorrespondenceJoinedStart,
} from './../correspondence-player-emails.js';
import {
  type CorrespondenceStartNotice,
  notifyCorrespondenceStart,
} from './../correspondence-start-email.js';
import { isFairPlayMarked, isUserIdFairPlayMarked } from '../fair-play.js';
import { correspondenceEnabled, correspondenceRatedEnabled } from './../feature-flags.js';
import { logger } from './../obs.js';
import type { CorrespondenceSeekOutcome, SeekVisibility, UserAccount } from './../persistence.js';
import * as persistence from './../persistence.js';
import { createWithPairing } from './../room-pairing.js';
import { notifySeekPosted, type SeekAlertNotice } from './../seek-alert-email.js';
import {
  correspondenceTenantForSpecId,
  variantTenantForRoomId,
} from './../variant-tenant/registry.js';
import {
  anonymousHostStandingPreview,
  defaultHostReadDeps,
  type HostDeps,
  hostChallengeResult,
  hostGameStartedRecorder,
  hostStandingSpecIds,
  listHostStandingSeeks,
  parseHostStandingSeekId,
  parseSeekColorPreference,
  type SeekRouteResult,
  viewHostStandingSeekResult,
} from './correspondence-host-core.js';
import {
  CORRESPONDENCE_ALLOWLISTED_SPECS,
  CORRESPONDENCE_ELIGIBLE_SPECS,
  CORRESPONDENCE_RESTRICTED_SPECS,
  parseCorrespondenceTimeControl,
} from './correspondence-rooms.js';
import {
  type HttpApiContext,
  readJsonBody,
  requireMethod,
  requirePersistence,
  writeJson,
} from './lib.js';

export { parseSeekColorPreference, type SeekRouteResult };

// Cap on simultaneously-open seeks per account — bounds board spam while still
// leaving room to offer a few time controls / colors at once. Counts directed
// and link challenges too, so it bounds total outstanding invitations.
const MAX_OPEN_SEEKS_PER_USER = 6;

// How long a challenge (private seek: direct or link) stays live before the
// sweep reclaims it. Public board seeks lapse on their own, longer clock
// (persistence.CORRESPONDENCE_SEEK_TTL_MS, read-time from created_at). A week is long enough for
// a shared "play me" link to reach a friend, short enough that dead links do not
// accrete (lichess uses 1 day open / 2 weeks direct; one window is simpler).
const CHALLENGE_TTL_MS = 7 * DAY_MS;

// Parse the optional visibility field of a create request. A seek is 'public'
// (the open board) unless explicitly made 'private' (off-board, link-accepted)
// or given a target (which forces 'private').
export function parseSeekVisibility(value: unknown): SeekVisibility | undefined {
  if (value === undefined || value === null) return undefined;
  return value === 'public' || value === 'private' ? value : undefined;
}

/**
 * Rated correspondence (2026-10-02): why a rated seek on these terms is refused, or null
 * when it may be rated. One gate for both create and accept, so a seek that was legal
 * when posted but whose terms stopped qualifying (the flag turned off, the spec left the
 * rated set) is refused at accept rather than silently seated casual.
 *   - the rated switches: MISTBOARD_RATED_ENABLED, as the live lobby, AND
 *     MISTBOARD_CORRESPONDENCE_RATED_ENABLED (off by default; feature-flags.ts). Off,
 *     a rated post is REFUSED (403 rated_disabled), never stored casual, and a rated
 *     seek posted while it was on cannot be accepted;
 *   - isCorrespondenceRatedSpec: correspondence-eligible AND an active rating pool;
 *   - an official days-per-move allowance: a compressed dev allowance has no pool
 *     (bucketForGame would never rate it), so calling it rated would be a lie.
 */
export function ratedSeekError(
  gameSpecId: string,
  timeControl: RoomTimeControl,
  enabled: boolean = correspondenceRatedEnabled(),
  account: Pick<UserAccount, 'fairPlayMarkedAt'> | null = null,
):
  | 'rated_account_marked'
  | 'rated_disabled'
  | 'rated_unsupported_spec'
  | 'rated_unsupported_time_control'
  | null {
  if (isFairPlayMarked(account)) return 'rated_account_marked';
  if (!enabled) return 'rated_disabled';
  if (!isCorrespondenceRatedSpec(gameSpecId)) return 'rated_unsupported_spec';
  if (!isOfficialCorrespondenceTimeControl(timeControl)) return 'rated_unsupported_time_control';
  return null;
}

function ratedSeekErrorStatus(error: NonNullable<ReturnType<typeof ratedSeekError>>): number {
  if (error === 'rated_disabled' || error === 'rated_account_marked') return 403;
  if (error === 'rated_unsupported_spec') return 501;
  return 400;
}

// Pure accept gate, shared by the accept route and its tests. Returns the error
// code that blocks this user from accepting this seek, or null when allowed:
//   - a creator can never accept their own seek;
//   - a directed challenge (targetUserId set) admits only that user; a link
//     challenge (target null) admits anyone who holds the id.
export function challengeAcceptError(
  seek: { creatorUserId: string; targetUserId: string | null },
  userId: string,
): 'cannot_accept_own_seek' | 'not_your_challenge' | null {
  if (seek.creatorUserId === userId) return 'cannot_accept_own_seek';
  if (seek.targetUserId !== null && seek.targetUserId !== userId) return 'not_your_challenge';
  return null;
}

/**
 * Seeks this reader may see, admitting a hidden variant only through its
 * existing room access policy. An anonymous reader sees none of them. Costs a
 * query only when the list holds such a seek.
 */
export async function seeksVisibleTo<T extends { gameSpecId: string; creatorUserId?: string }>(
  seeks: readonly T[],
  user: UserAccount | null,
  playableSpecs: (user: UserAccount) => Promise<readonly string[]> = (reader) =>
    persistence.playableAllowlistedSpecs(reader),
): Promise<T[]> {
  // A formerly granted playtest can launch with correspondence held off.
  // Such stored seeks must not become public when its grant gate disappears.
  const supported = seeks.filter(
    (seek) =>
      CORRESPONDENCE_ELIGIBLE_SPECS.has(seek.gameSpecId) ||
      CORRESPONDENCE_RESTRICTED_SPECS.has(seek.gameSpecId),
  );
  if (!supported.some((seek) => CORRESPONDENCE_RESTRICTED_SPECS.has(seek.gameSpecId))) {
    return supported;
  }
  const needsGrants = supported.some((seek) =>
    CORRESPONDENCE_ALLOWLISTED_SPECS.has(seek.gameSpecId),
  );
  const playable = new Set(user && needsGrants ? await playableSpecs(user) : []);
  const visible = await Promise.all(
    supported.map(async (seek) => {
      if (!CORRESPONDENCE_RESTRICTED_SPECS.has(seek.gameSpecId)) return true;
      if (CORRESPONDENCE_ALLOWLISTED_SPECS.has(seek.gameSpecId)) {
        return playable.has(seek.gameSpecId);
      }
      return mayPlayCorrespondence(user, seek.gameSpecId);
    }),
  );
  return supported.filter((_, index) => visible[index]);
}

// Pure view model for the challenge landing page, shared by the view route and
// its tests. `visible` false → the viewer is a stranger to a directed challenge
// and must be told it does not exist. A directed challenge admits only its
// target; a link challenge (target null) admits anyone who holds the id.
export function challengeViewModel(
  seek: { creatorUserId: string; targetUserId: string | null; expiresAt: Date | null },
  userId: string,
  nowMs: number,
): {
  visible: boolean;
  isMine: boolean;
  expired: boolean;
  canAccept: boolean;
  canDecline: boolean;
} {
  const isCreator = seek.creatorUserId === userId;
  const isTarget = seek.targetUserId === userId;
  const isLink = seek.targetUserId === null;
  const visible = isCreator || isTarget || isLink;
  const expired = seek.expiresAt !== null && seek.expiresAt.getTime() <= nowMs;
  return {
    visible,
    isMine: isCreator,
    expired,
    // Accept: someone else's, not lapsed, and either the named target or a link.
    canAccept: visible && !isCreator && !expired && (isTarget || isLink),
    // Decline: only the named target of a still-live directed challenge.
    canDecline: isTarget && !expired,
  };
}

/** Why a /challenge/<id> link no longer opens, as the landing page shows it. */
export type SeekGoneReason = 'taken' | 'withdrawn' | 'declined' | 'expired';

export type SeekGoneGameStatus = 'playing' | 'finished' | 'aborted';

export type SeekGoneView = {
  reason: SeekGoneReason;
  // Taken only: the game the accept created, and who took it.
  roomId?: string;
  accepterName?: string | null;
  // Taken only: the viewer plays in that game (creator or accepter), so the page
  // offers "Open game" rather than "Watch".
  youPlay?: boolean;
  // Taken only: present when the game has already ended so the landing links to
  // Review (finished) or open games (aborted) rather than saying it started (#1241).
  gameStatus?: SeekGoneGameStatus;
  // Taken + finished only: resolved variant spec so the client picks the right
  // postgame review route even for legacy room ids without a tenant prefix.
  gameSpecId?: string;
};

/**
 * Pure: what a closed seek's outcome (migration 165) may tell this viewer, or null
 * when it must stay a plain 404. A public board seek was offered to everyone, so
 * its fate is public. A private one (a direct or link challenge) is told only to
 * the people involved: its creator, its named target, and whoever took it. A
 * stranger holding a private link learns nothing, exactly as before #527.
 */
export function seekGoneView(
  outcome: Pick<
    CorrespondenceSeekOutcome,
    | 'outcome'
    | 'creatorUserId'
    | 'targetUserId'
    | 'visibility'
    | 'roomId'
    | 'accepterUserId'
    | 'accepterName'
  > &
    Partial<Pick<CorrespondenceSeekOutcome, 'gameStatus' | 'gameSpecId' | 'gameVariant'>>,
  viewerUserId: string,
): SeekGoneView | null {
  const isPublic = outcome.visibility === 'public' && outcome.targetUserId === null;
  const youPlay = viewerUserId === outcome.creatorUserId || viewerUserId === outcome.accepterUserId;
  const involved = youPlay || viewerUserId === outcome.targetUserId;
  if (!isPublic && !involved) return null;
  switch (outcome.outcome) {
    case 'taken': {
      if (!outcome.roomId) return null;
      const gameStatus: SeekGoneGameStatus | undefined =
        outcome.gameStatus === 'completed'
          ? 'finished'
          : outcome.gameStatus === 'aborted'
            ? 'aborted'
            : undefined;
      const gameSpecId =
        gameStatus === 'finished'
          ? (outcome.gameSpecId ?? outcome.gameVariant ?? undefined)
          : undefined;
      return {
        reason: 'taken',
        roomId: outcome.roomId,
        accepterName: outcome.accepterName,
        youPlay,
        ...(gameStatus ? { gameStatus } : {}),
        ...(gameSpecId ? { gameSpecId } : {}),
      };
    }
    case 'cancelled':
      return { reason: 'withdrawn' };
    case 'declined':
      return { reason: 'declined' };
    case 'expired':
      return { reason: 'expired' };
    default:
      return null;
  }
}

/** The ONE request these routes serve without an account: reading the public
 *  board. Kept as a named predicate (and pinned by tests) so the anonymous
 *  surface is a single line to audit rather than an implicit branch order —
 *  every other verb, including every write and the per-user challenge lists,
 *  needs a signed-in user. */
export function allowsAnonymousAccess(pathname: string, method: string): boolean {
  return pathname === '/api/correspondence/seeks' && method === 'GET';
}

// The open async-seek board (C3) plus directed + link challenges: standing
// correspondence invitations that form games without both players ever being
// online together (the cold-start lever). Account-only on every verb EXCEPT the
// public board's GET (see allowsAnonymousAccess).
//   GET    /api/correspondence/seeks             list open board seeks (+ isMine), no account needed
//   GET    /api/correspondence/seeks/incoming    directed challenges to me
//   GET    /api/correspondence/seeks/mine         challenges I sent (any visibility)
//   POST   /api/correspondence/seeks             post a seek or a challenge
//   GET    /api/correspondence/seeks/:id         view one seek (challenge landing)
//   POST   /api/correspondence/seeks/:id/accept  accept → create + seat a game
//   POST   /api/correspondence/seeks/:id/decline decline a directed challenge
//   DELETE /api/correspondence/seeks/:id         cancel your own seek
//   POST   /api/correspondence/quick-pair         homepage button: own seek, else accept, else post
export async function tryHandle(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === QUICK_PAIR_PATH) {
    if (!requireMethod(request, response, 'POST')) return true;
    if (!requirePersistence(response)) return true;
    const user = await currentAccountUser(request);
    const body = user ? await readJsonBody(request) : {};
    const result = await quickPairResult(user, body, defaultQuickPairDeps(ctx));
    writeJson(response, result.status, result.body);
    return true;
  }
  if (
    pathname !== '/api/correspondence/seeks' &&
    !pathname.startsWith('/api/correspondence/seeks/')
  ) {
    return false;
  }
  if (!correspondenceEnabled()) {
    writeJson(response, 404, { error: 'correspondence_disabled' });
    return true;
  }
  if (!requirePersistence(response)) return true;
  const user = await currentAccountUser(request);

  // The public seek board READS without an account. It is the shop window on the
  // homepage's Correspondence tab, and gating the read left that tab permanently
  // empty for exactly the signed-out visitors it exists to convert. Safe by
  // construction: listOpenCorrespondenceSeeks is already
  // `visibility = 'public' AND target_user_id IS NULL`, so a directed challenge
  // can never surface here, and `isMine` is false for a caller with no id.
  // Everything below still requires a user: posting, accepting, declining,
  // cancelling, the challenge landing, and the "challenges to me" list.
  if (allowsAnonymousAccess(pathname, request.method ?? 'GET')) {
    return listOpenSeeks(user, response);
  }
  if (!user) {
    // A signed-out visitor holding a /challenge link is still told to sign in,
    // but the 401 may carry who is asking, the game and the pace, so the page
    // can say so above the button (#1058). Never for a directed challenge.
    const viewMatch = pathname.match(/^\/api\/correspondence\/seeks\/([^/]+)$/);
    const preview =
      viewMatch && (request.method ?? 'GET') === 'GET'
        ? await anonymousChallengePreviewFor(decodeURIComponent(viewMatch[1]!))
        : null;
    writeJson(
      response,
      401,
      preview ? { error: 'not_signed_in', preview } : { error: 'not_signed_in' },
    );
    return true;
  }

  if (pathname === '/api/correspondence/seeks') {
    const method = request.method ?? 'GET';
    if (method === 'POST') return createSeek(ctx, user, request, response);
    writeJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  if (pathname === '/api/correspondence/seeks/incoming') {
    if (!requireMethod(request, response, 'GET')) return true;
    return listIncomingChallenges(user, response);
  }

  if (pathname === '/api/correspondence/seeks/mine') {
    if (!requireMethod(request, response, 'GET')) return true;
    return listOutgoingChallenges(user, response);
  }

  const acceptMatch = pathname.match(/^\/api\/correspondence\/seeks\/([^/]+)\/accept$/);
  if (acceptMatch) {
    if (!requireMethod(request, response, 'POST')) return true;
    return acceptSeek(ctx, user, decodeURIComponent(acceptMatch[1]!), response);
  }

  const declineMatch = pathname.match(/^\/api\/correspondence\/seeks\/([^/]+)\/decline$/);
  if (declineMatch) {
    if (!requireMethod(request, response, 'POST')) return true;
    return declineChallenge(user, decodeURIComponent(declineMatch[1]!), response);
  }

  const idMatch = pathname.match(/^\/api\/correspondence\/seeks\/([^/]+)$/);
  if (idMatch) {
    const seekId = decodeURIComponent(idMatch[1]!);
    const method = request.method ?? 'GET';
    if (method === 'GET') return viewSeek(user, seekId, response);
    if (method === 'DELETE') return cancelSeek(user, seekId, response);
    writeJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  writeJson(response, 404, { error: 'not_found' });
  return true;
}

/** One public-board row as the client sees it. `viewerUserId` is null for an
 *  anonymous reader: nobody owns a row without an account, so isMine is false
 *  rather than unknown — a signed-out visitor must never be handed a Cancel
 *  control for somebody else's seek. */
export function openSeekPayload(
  seek: {
    id: string;
    gameSpecId: string;
    daysPerMove: number;
    preferredColor: string;
    creatorName: string | null;
    creatorHandle?: string | null;
    createdAt: Date;
    creatorUserId: string;
    rated?: boolean;
    isHostStanding?: boolean;
    unavailableReason?: string;
  },
  viewerUserId: string | null,
): Record<string, unknown> {
  return {
    id: seek.id,
    gameSpecId: seek.gameSpecId,
    daysPerMove: seek.daysPerMove,
    preferredColor: seek.preferredColor,
    rated: seek.rated === true,
    creatorName: seek.creatorName,
    // Linkable handle (null for a closed/private account): the client links the
    // name only when this is present, never from the display name.
    creatorHandle: seek.creatorHandle ?? null,
    createdAt: seek.createdAt.toISOString(),
    isMine: viewerUserId !== null && seek.creatorUserId === viewerUserId,
    ...(seek.isHostStanding === true ? { isHostStanding: true } : {}),
    ...(seek.unavailableReason ? { unavailableReason: seek.unavailableReason } : {}),
  };
}

async function listOpenSeeks(user: UserAccount | null, response: ServerResponse): Promise<boolean> {
  const [userSeeks, hostSeeks] = await Promise.all([
    persistence.listOpenCorrespondenceSeeks().then((rows) => seeksVisibleTo(rows, user)),
    listHostStandingSeeks(user, defaultHostReadDeps()),
  ]);
  writeJson(response, 200, {
    seeks: [
      // The host's standing seeks are pinned first (decided 2026-12-13).
      ...hostSeeks.map((seek) => openSeekPayload(seek, user?.id ?? null)),
      ...userSeeks.map((seek) => openSeekPayload(seek, user?.id ?? null)),
    ],
  });
  return true;
}

async function listIncomingChallenges(
  user: UserAccount,
  response: ServerResponse,
): Promise<boolean> {
  const challenges = await seeksVisibleTo(await persistence.listChallengesForUser(user.id), user);
  writeJson(response, 200, {
    challenges: challenges.map((seek) => ({
      id: seek.id,
      gameSpecId: seek.gameSpecId,
      daysPerMove: seek.daysPerMove,
      preferredColor: seek.preferredColor,
      rated: seek.rated === true,
      challengerName: seek.creatorName,
      challengerHandle: seek.creatorHandle ?? null,
      // A directed challenge always stores its own expiry; the card shows it.
      expiresAt: seek.expiresAt?.toISOString() ?? null,
      createdAt: seek.createdAt.toISOString(),
    })),
  });
  return true;
}

// Everything this player has standing, so a private link is visible to whoever
// made it and can be cancelled. Carries the cap so the client can say WHY a
// create was refused instead of only reporting a number back (#353).
async function listOutgoingChallenges(
  user: UserAccount,
  response: ServerResponse,
): Promise<boolean> {
  const seeks = await persistence.listOutgoingSeeksForUser(user.id);
  writeJson(response, 200, {
    limit: MAX_OPEN_SEEKS_PER_USER,
    seeks: seeks.map((seek) => ({
      id: seek.id,
      gameSpecId: seek.gameSpecId,
      daysPerMove: seek.daysPerMove,
      preferredColor: seek.preferredColor,
      rated: seek.rated === true,
      visibility: seek.visibility,
      // Present only for a directed challenge; a link challenge has no target.
      targetName: seek.targetName,
      targetHandle: seek.targetHandle ?? null,
      // The share URL for a link challenge, so a creator can re-copy a link they
      // already sent. Public board posts have no private URL.
      challengeUrl:
        seek.visibility === 'private' ? `/challenge/${encodeURIComponent(seek.id)}` : null,
      expiresAt: seek.expiresAt?.toISOString() ?? null,
      createdAt: seek.createdAt.toISOString(),
    })),
  });
  return true;
}

async function createSeek(
  ctx: HttpApiContext,
  user: UserAccount,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<boolean> {
  const body = await readJsonBody(request);
  const result = await createSeekResult(ctx, user, body, 'board');
  writeJson(response, result.status, result.body);
  return true;
}

/** Options for a seek posted on a player's behalf rather than by them. */
export type CreateSeekOptions = {
  // The correspondence host route posts a private seek as the host and accepts it
  // in the same request, so it never stands; the host's own open seeks must not
  // block it.
  skipOpenSeekCap?: boolean;
  // The host route mails both players its own start emails once the game is
  // made, so the private seek it posts must not also mail a challenge (#1057).
  skipChallengeEmail?: boolean;
  // The host route posts as the host, who answers many players at once; a first
  // move the host owes elsewhere must not lock everyone else out (#1131). The
  // player accepting is still checked.
  skipFirstMoveOwed?: boolean;
};

/** Options for an accept made on a player's behalf (the correspondence host route). */
export type AcceptSeekOptions = {
  // Play the host: the host and the player get the host template and the
  // player's receipt instead of the generic start emails (#1057).
  hostGame?: boolean;
  // Accepted by the homepage quick-pair (#1229 pairing tag), not off the board.
  quickPair?: boolean;
};

/**
 * How an accepted seek paired its two people (#1229). Every seek shape names
 * its own value; the switch is exhaustive over SeekVisibility, so a new
 * visibility fails the typecheck here instead of borrowing another's value.
 */
export function correspondenceSeekPairing(
  seek: { visibility: SeekVisibility; targetUserId: string | null },
  options: AcceptSeekOptions,
): RoomPairing {
  if (options.hostGame) return 'correspondence-host';
  if (seek.targetUserId !== null) return 'correspondence-challenge';
  switch (seek.visibility) {
    case 'public':
      return options.quickPair ? 'correspondence-quick-pair' : 'correspondence-board';
    case 'private':
      return 'correspondence-link';
    default: {
      const unhandled: never = seek.visibility;
      throw new Error(`unhandled seek visibility ${String(unhandled)}`);
    }
  }
}

export async function createSeekResult(
  ctx: Pick<HttpApiContext, 'refusesCreate' | 'drainDeadlineMs'>,
  user: UserAccount,
  body: Record<string, unknown>,
  source: SeekAlertNotice['source'],
  options: CreateSeekOptions = {},
): Promise<SeekRouteResult> {
  // Per-account play lock (126). Correspondence never reaches seat assignment
  // through a socket the way a live room does, so posting a seek and accepting
  // one are their own enforcement points. Declining and cancelling stay open: a
  // locked account must still be able to clear challenges aimed at it.
  if (persistence.isPlayDisabled(user)) {
    return { status: 403, body: { error: 'play_disabled' } };
  }
  const owed = options.skipFirstMoveOwed ? null : await firstMoveOwedResult(user.id);
  if (owed) return owed;
  const gameSpecId = typeof body.gameSpecId === 'string' ? body.gameSpecId : DARK_CHESS_SPEC_ID;
  // A retired variant takes no new games: the same 410 the request gate gives.
  if (isRetiredGameSpec(gameSpecId)) {
    return { status: 410, body: { error: 'retired_game_spec' } };
  }
  // Fork-6 fail-closed allowlist — the same set the create route enforces — plus
  // the allowlisted playtest specs, for an account that holds the grant.
  const allowlisted = CORRESPONDENCE_RESTRICTED_SPECS.has(gameSpecId);
  if (!CORRESPONDENCE_ELIGIBLE_SPECS.has(gameSpecId) && !allowlisted) {
    return { status: 501, body: { error: 'correspondence_unsupported_spec' } };
  }
  if (allowlisted && !(await mayPlayCorrespondence(user, gameSpecId))) {
    return { status: 403, body: { error: 'variant_not_granted' } };
  }
  // A variant whose server flag is off cannot back a game: refuse the seek now,
  // not at accept time after the row is gone.
  if (!allowlisted && correspondenceTenantForSpecId(gameSpecId)?.enabled() === false) {
    return { status: 404, body: { error: 'variant_disabled' } };
  }
  const timeControl = parseCorrespondenceTimeControl(body.daysPerMove);
  const daysPerMove = timeControl?.daysPerMove;
  if (!timeControl || daysPerMove === undefined) {
    return { status: 400, body: { error: 'invalid_days_per_move' } };
  }
  const preferredColor = parseSeekColorPreference(body.preferredColor) ?? 'random';
  // Casual unless the body says exactly `rated: true`; a rated request that cannot be
  // honoured is refused, never quietly downgraded to casual.
  const rated = body.rated === true;
  if (rated) {
    const ratedError = ratedSeekError(gameSpecId, timeControl, undefined, user);
    if (ratedError) {
      return { status: ratedSeekErrorStatus(ratedError), body: { error: ratedError } };
    }
    // A stats-excluded account posts a rated seek like anyone (2026-11-26); a
    // second excluded account is refused at the accept below.
  }

  // Challenge dimensions. A target forces a private, directed seek; otherwise
  // visibility defaults to the public board.
  let targetUserId = typeof body.targetUserId === 'string' ? body.targetUserId : null;
  // Directed challenges from the social surfaces (profile / user-card) address the
  // target by handle — the rest of the user API is handle-based and we don't expose
  // ids to the client. Resolve it into the id the directed-seek path expects.
  if (!targetUserId) {
    const targetHandle = typeof body.targetHandle === 'string' ? body.targetHandle.trim() : '';
    if (targetHandle) {
      targetUserId = await persistence.userIdForHandle(targetHandle);
      if (!targetUserId) {
        return { status: 404, body: { error: 'target_not_found' } };
      }
    }
  }
  const requestedVisibility = parseSeekVisibility(body.visibility);
  const visibility: SeekVisibility = targetUserId ? 'private' : (requestedVisibility ?? 'public');

  if (targetUserId) {
    if (targetUserId === user.id) {
      return { status: 400, body: { error: 'cannot_challenge_self' } };
    }
    if (!(await persistence.userExists(targetUserId))) {
      return { status: 404, body: { error: 'target_not_found' } };
    }
    // The target blocking the challenger hides the challenge entirely, mirroring
    // the inbox send gate — the challenger cannot reach someone who blocked them.
    if (await persistence.hasBlock(targetUserId, user.id)) {
      return { status: 403, body: { error: 'challenge_blocked' } };
    }
    // An allowlisted variant is offered only to granted accounts: a challenge to
    // anyone else could never be accepted, and would show them the variant.
    if (allowlisted && !(await mayPlayCorrespondenceByUserId(targetUserId, gameSpecId))) {
      return { status: 403, body: { error: 'target_variant_not_granted' } };
    }
    if (rated && (await isUserIdFairPlayMarked(targetUserId))) {
      return { status: 403, body: { error: 'rated_account_marked' } };
    }
    // Two stats-excluded accounts never form a rated game, so a rated challenge
    // from one to another could never be accepted.
    if (
      rated &&
      persistence.isStatsExcluded(user) &&
      (await persistence.isUserIdStatsExcluded(targetUserId))
    ) {
      return { status: 403, body: { error: 'target_rated_requires_counted_account' } };
    }
  }

  if (ctx.refusesCreate()) {
    return { status: 503, body: { error: 'server_draining', restartAt: ctx.drainDeadlineMs() } };
  }
  // The same board offer posted twice returns the live one instead of stacking a
  // duplicate row. Checked before the cap so a player at the limit re-posting an
  // offer they already have gets it back rather than a refusal. Best-effort under
  // concurrency like the cap: two simultaneous posts can still both insert.
  if (visibility === 'public' && !targetUserId) {
    const existing = await persistence.findOpenDuplicatePublicSeek({
      creatorUserId: user.id,
      gameSpecId,
      daysPerMove,
      preferredColor,
      rated,
    });
    if (existing) {
      return {
        status: 200,
        body: {
          seek: {
            id: existing.id,
            gameSpecId: existing.gameSpecId,
            daysPerMove: existing.daysPerMove,
            preferredColor: existing.preferredColor,
            rated: existing.rated === true,
            targetUserId: null,
            visibility: existing.visibility,
            expiresAt: existing.expiresAt ? existing.expiresAt.toISOString() : null,
          },
          challengeUrl: null,
          existing: true,
        },
      };
    }
  }
  // Cap is best-effort under concurrency (no unique constraint); a racing pair of
  // creates could both pass at exactly the limit. Acceptable for a spam bound.
  const open = options.skipOpenSeekCap ? 0 : await persistence.countOpenSeeksForUser(user.id);
  if (open >= MAX_OPEN_SEEKS_PER_USER) {
    return { status: 409, body: { error: 'seek_limit_reached', limit: MAX_OPEN_SEEKS_PER_USER } };
  }
  // Private challenges store their expiry; a public board seek stores none and
  // lapses CORRESPONDENCE_SEEK_TTL_MS after posting, computed at read time.
  const now = Date.now();
  const expiresAt = visibility === 'private' ? new Date(now + CHALLENGE_TTL_MS) : null;
  const effectiveExpiresAt = expiresAt ?? new Date(now + persistence.CORRESPONDENCE_SEEK_TTL_MS);
  const id = `seek_${randomUUID()}`;
  await persistence.createCorrespondenceSeek({
    id,
    creatorUserId: user.id,
    gameSpecId,
    daysPerMove,
    preferredColor,
    targetUserId,
    visibility,
    expiresAt,
    rated,
  });
  // A public board post is the one a stranger has to find in time: tell the
  // operator (no-op unless MISTBOARD_SEEK_ALERT_EMAIL is set). Never awaited.
  if (visibility === 'public') {
    notifySeekPosted({
      seekId: id,
      gameSpecId,
      daysPerMove,
      creatorName: user.displayName || user.handle || null,
      source,
    });
  }
  // A directed challenge mails its target (#1057), unless the account turned
  // off correspondence game emails. Never awaited.
  if (targetUserId && expiresAt && !options.skipChallengeEmail) {
    notifyCorrespondenceChallenge({
      seekId: id,
      gameSpecId,
      targetUserId,
      challengerName: user.displayName || user.handle,
      challengerHandle: user.handle || null,
      daysPerMove,
      rated,
      expiresAt,
    });
  }
  return {
    status: 201,
    body: {
      seek: {
        id,
        gameSpecId,
        daysPerMove,
        preferredColor,
        rated,
        targetUserId,
        visibility,
        expiresAt: effectiveExpiresAt.toISOString(),
      },
      // The shareable "play me" URL: the accept page keyed by the unguessable id.
      // Present for off-board seeks (link + directed challenges); the public board
      // surfaces its own seeks without a private link.
      challengeUrl: visibility === 'private' ? `/challenge/${encodeURIComponent(id)}` : null,
    },
  };
}

/**
 * Who the "your seek was accepted" email goes to, and what it says. Split out
 * of acceptSeek so the mapping is testable without a socket, a database, or a
 * mail provider: the failure that matters here is a silent one — swapping the
 * two players, or inverting who owes the first move, still sends a
 * plausible-looking email to the wrong person.
 *
 * `creatorSide` is move order, already resolved (a 'random' seek has had its
 * coin flipped by this point), so the creator owes move 1 exactly when they
 * took the first side.
 */
export function correspondenceStartNoticeFor(
  roomId: string,
  seek: { creatorUserId: string; daysPerMove: number; gameSpecId: string },
  accepter: { displayName: string; handle: string },
  creatorSide: 'first' | 'second',
): CorrespondenceStartNotice {
  return {
    roomId,
    gameSpecId: seek.gameSpecId,
    creatorUserId: seek.creatorUserId,
    accepterName: accepter.displayName || accepter.handle,
    creatorOnMove: creatorSide === 'first',
    daysPerMove: seek.daysPerMove,
  };
}

async function acceptSeek(
  ctx: HttpApiContext,
  user: UserAccount,
  seekId: string,
  response: ServerResponse,
): Promise<boolean> {
  const result = await acceptSeekResult(ctx, user, seekId);
  writeJson(response, result.status, result.body);
  return true;
}

export async function acceptSeekResult(
  ctx: Pick<HttpApiContext, 'refusesCreate' | 'drainDeadlineMs'>,
  user: UserAccount,
  seekId: string,
  options: AcceptSeekOptions = {},
): Promise<SeekRouteResult> {
  const standingSpecId = !options.hostGame ? parseHostStandingSeekId(seekId) : null;
  if (standingSpecId) {
    const readDeps = defaultHostReadDeps();
    const hostDeps: HostDeps = {
      ...readDeps,
      // Only the spotlighted variants are standing seeks; the rest go through the host card.
      specIds: () => hostStandingSpecIds(readDeps.specIds()),
      post: (host, body) =>
        createSeekResult(ctx, host, body, 'board', {
          skipOpenSeekCap: true,
          skipChallengeEmail: true,
          skipFirstMoveOwed: true,
        }),
      accept: (player, realSeekId) => acceptSeekResult(ctx, player, realSeekId, { hostGame: true }),
      cancel: async (host, realSeekId) => {
        await persistence.closeCorrespondenceSeek(realSeekId, 'cancelled', host.id);
      },
      started: hostGameStartedRecorder(() => null, 'standing_seek'),
    };
    return hostChallengeResult(user, { gameSpecId: standingSpecId, side: 'random' }, hostDeps);
  }
  if (persistence.isPlayDisabled(user)) {
    return { status: 403, body: { error: 'play_disabled' } };
  }
  const owed = await firstMoveOwedResult(user.id);
  if (owed) return owed;
  if (ctx.refusesCreate()) {
    return { status: 503, body: { error: 'server_draining', restartAt: ctx.drainDeadlineMs() } };
  }
  const seek = await persistence.getCorrespondenceSeek(seekId);
  if (!seek) {
    return { status: 404, body: { error: 'seek_not_found' } };
  }
  const gateError = challengeAcceptError(seek, user.id);
  if (gateError) {
    return {
      status: gateError === 'cannot_accept_own_seek' ? 409 : 403,
      body: { error: gateError },
    };
  }
  // A lapsed challenge or board seek is gone: refuse it even before the sweep
  // reclaims the row. expiresAt is the effective expiry, board TTL included.
  if (seek.expiresAt && seek.expiresAt.getTime() <= Date.now()) {
    return { status: 410, body: { error: 'challenge_expired' } };
  }
  // A seek posted before its variant retired cannot start a game now; the row
  // lapses on its own TTL like any other unanswered seek.
  if (isRetiredGameSpec(seek.gameSpecId)) {
    return { status: 410, body: { error: 'retired_game_spec' } };
  }
  const allowlisted = CORRESPONDENCE_RESTRICTED_SPECS.has(seek.gameSpecId);
  if (!CORRESPONDENCE_ELIGIBLE_SPECS.has(seek.gameSpecId) && !allowlisted) {
    return { status: 501, body: { error: 'correspondence_unsupported_spec' } };
  }
  // Both seats of a restricted variant need access, checked before the race
  // consumes the row: a refused accepter leaves the seek standing.
  if (allowlisted) {
    if (!(await mayPlayCorrespondence(user, seek.gameSpecId))) {
      return { status: 403, body: { error: 'variant_not_granted' } };
    }
    if (!(await mayPlayCorrespondenceByUserId(seek.creatorUserId, seek.gameSpecId))) {
      return { status: 409, body: { error: 'opponent_variant_not_granted' } };
    }
  }
  const timeControl = parseCorrespondenceTimeControl(seek.daysPerMove);
  if (!timeControl) {
    return { status: 500, body: { error: 'invalid_seek' } };
  }
  // Variant switched off since the seek was posted: keep the row (it accepts
  // again once the flag is back) instead of consuming it for a 404.
  if (!allowlisted && correspondenceTenantForSpecId(seek.gameSpecId)?.enabled() === false) {
    return { status: 404, body: { error: 'variant_disabled' } };
  }
  // A rated seek re-passes the rated gate at accept (the terms may have stopped
  // qualifying since it was posted), and both players must be free to play: the
  // accepter's lock is checked above, the creator's here, because accepting seats them.
  if (seek.rated) {
    if (isFairPlayMarked(user) || (await isUserIdFairPlayMarked(seek.creatorUserId))) {
      return { status: 403, body: { error: 'rated_account_marked' } };
    }
    const ratedError = ratedSeekError(seek.gameSpecId, timeControl, undefined, user);
    if (ratedError) {
      return { status: ratedSeekErrorStatus(ratedError), body: { error: ratedError } };
    }
    if (await persistence.isUserIdPlayDisabled(seek.creatorUserId)) {
      return { status: 409, body: { error: 'opponent_play_disabled' } };
    }
    // A rated game is never formed between two stats-excluded accounts: the
    // second one is refused here. Against anyone else an excluded account
    // accepts like any signed-in account.
    if (
      persistence.isStatsExcluded(user) &&
      (await persistence.isUserIdStatsExcluded(seek.creatorUserId))
    ) {
      return { status: 409, body: { error: 'opponent_rated_requires_counted_account' } };
    }
  }
  // Which tenant backs this spec's correspondence rooms. Fail-closed twice over: the spec
  // already passed CORRESPONDENCE_ELIGIBLE_SPECS above, and a spec whose tenant offers no
  // seek factory is refused here rather than silently seated by another variant's.
  const tenant = correspondenceTenantForSpecId(seek.gameSpecId);
  const createGame = tenant?.createCorrespondenceGameForSeek ?? null;
  if (!createGame) {
    return { status: 501, body: { error: 'correspondence_unsupported_spec' } };
  }
  // The DB decides the race: deleteCorrespondenceSeek removes the row once, so
  // exactly one of two simultaneous accepters proceeds to create the game; the
  // loser gets 409 and the row is already gone.
  const won = await persistence.deleteCorrespondenceSeek(seekId);
  if (!won) {
    return { status: 409, body: { error: 'seek_taken' } };
  }
  // Creator's side is honored; the accepter takes the other (random → coin flip). Move
  // order, not color: the tenant maps first/second onto its own colors, so this path stays
  // variant-neutral.
  const creatorSide =
    seek.preferredColor === 'random'
      ? randomBytes(1)[0]! < 128
        ? 'first'
        : 'second'
      : seek.preferredColor;
  const accepterSide = creatorSide === 'first' ? 'second' : 'first';
  const created = await createWithPairing(correspondenceSeekPairing(seek, options), () =>
    createGame({
      timeControl,
      first: { userId: creatorSide === 'first' ? seek.creatorUserId : user.id },
      second: { userId: creatorSide === 'second' ? seek.creatorUserId : user.id },
      rated: seek.rated === true,
    }),
  );
  if (!created.ok) {
    // The seek row is already deleted, so a failure here is a rare persistence
    // error rather than a lost race — surface it; the creator can re-post.
    const status = created.error === 'disabled' ? 404 : 503;
    return { status: status, body: { error: created.error } };
  }
  // A dead link to this seek can now say who took it and link the game (#527).
  // Awaited but never fatal: the seated game is the durable outcome, so a failed
  // write costs only the nicer dead-link copy, never the accept.
  await persistence
    .recordCorrespondenceSeekTaken({ seek, roomId: created.room.id, accepterUserId: user.id })
    .catch((err: unknown) => {
      logger.warn(
        { err, seekId, roomId: created.room.id },
        'correspondence accept: outcome write failed',
      );
    });
  // The creator posted this seek and left; nothing else will tell them it was
  // taken. Fire-and-forget on purpose: the seated game is the durable outcome,
  // so a mail provider outage must never turn a successful accept into an error
  // for the accepter, who is right here watching this response.
  // #1057: the accepter gets a start email too. Play the host swaps both for
  // its own pair: the host's "new game" email and the player's receipt.
  const acceptedNotice = {
    roomId: created.room.id,
    gameSpecId: seek.gameSpecId,
    daysPerMove: seek.daysPerMove,
    creatorUserId: seek.creatorUserId,
    accepter: { id: user.id, displayName: user.displayName, handle: user.handle },
    accepterOnMove: accepterSide === 'first',
  };
  if (options.hostGame) {
    notifyCorrespondenceHostStart(acceptedNotice);
  } else {
    notifyCorrespondenceStart(
      correspondenceStartNoticeFor(created.room.id, seek, user, creatorSide),
    );
    notifyCorrespondenceJoinedStart(acceptedNotice);
  }
  const roomRated = created.room.rated === true;
  if ((seek.rated === true) !== roomRated) {
    // Unreachable while the conformance test holds (every isCorrespondenceRatedSpec
    // factory honours `rated`); logged loudly because the game already exists.
    logger.error(
      { roomId: created.room.id, gameSpecId: seek.gameSpecId, seekRated: seek.rated, roomRated },
      'correspondence accept: room rated flag does not match the seek',
    );
  }
  return {
    status: 201,
    body: {
      roomId: created.room.id,
      url: `/room/${encodeURIComponent(created.room.id)}`,
      // The tenant's own color for the side the accepter took (white/black, red/black, ...).
      seat: created.seats[accepterSide],
      gameSpecId: created.room.gameSpecId,
      rated: roomRated,
    },
  };
}

// ── Quick pair (homepage jieqi correspondence button, 2026-10-03) ─────────────
// One click for "give me a correspondence game": return the caller's own open
// seek if they already have one, else take the oldest open seek someone else
// posted on the same terms, else post one. Every step goes through the same
// post and accept paths as the board (gates, the delete-once race, the start
// email, the operator alert), so the button cannot pair a game the board could
// not. Restricted to the one offer the test needs: casual jieqi, 1 day a move.
export const QUICK_PAIR_PATH = '/api/correspondence/quick-pair';
export const QUICK_PAIR_TERMS = { gameSpecId: 'jieqi', daysPerMove: 1 } as const;
// Bounds the walk past seeks that vanish under us (taken, cancelled, expired).
const QUICK_PAIR_MAX_ACCEPT_ATTEMPTS = 5;
// Accept failures that mean "this seek is gone or not for you, try the next".
// Anything else (draining, play lock, a persistence error) is the answer.
const QUICK_PAIR_SKIPPABLE_ACCEPT_ERRORS = new Set([
  'seek_taken',
  'seek_not_found',
  'challenge_expired',
  'cannot_accept_own_seek',
  'not_your_challenge',
  'opponent_play_disabled',
]);

type QuickPairSeek = {
  id: string;
  creatorUserId: string;
  gameSpecId: string;
  daysPerMove: number;
  rated?: boolean;
  visibility: SeekVisibility;
  targetUserId: string | null;
  createdAt: Date;
};

export type QuickPairDeps = {
  correspondenceEnabled: () => boolean;
  variantEnabled: (gameSpecId: string) => boolean;
  /** The caller's own live seeks, any visibility. */
  listOwnSeeks: (userId: string) => Promise<QuickPairSeek[]>;
  /** The live public board, any order. */
  listBoardSeeks: () => Promise<QuickPairSeek[]>;
  accept: (user: UserAccount, seekId: string) => Promise<SeekRouteResult>;
  post: (user: UserAccount, body: Record<string, unknown>) => Promise<SeekRouteResult>;
  firstMoveOwed?: (userId: string) => Promise<SeekRouteResult | null>;
};

function defaultQuickPairDeps(ctx: HttpApiContext): QuickPairDeps {
  return {
    correspondenceEnabled,
    variantEnabled: (gameSpecId) =>
      !isRetiredGameSpec(gameSpecId) &&
      correspondenceTenantForSpecId(gameSpecId)?.enabled() === true,
    listOwnSeeks: (userId) => persistence.listOutgoingSeeksForUser(userId),
    listBoardSeeks: () => persistence.listOpenCorrespondenceSeeks(),
    accept: (user, seekId) => acceptSeekResult(ctx, user, seekId, { quickPair: true }),
    post: (user, body) => createSeekResult(ctx, user, body, 'quick-pair'),
    firstMoveOwed: firstMoveOwedResult,
  };
}

function isQuickPairOffer(seek: QuickPairSeek): boolean {
  return (
    seek.gameSpecId === QUICK_PAIR_TERMS.gameSpecId &&
    seek.daysPerMove === QUICK_PAIR_TERMS.daysPerMove &&
    seek.rated !== true &&
    seek.visibility === 'public' &&
    seek.targetUserId === null
  );
}

export async function quickPairResult(
  user: UserAccount | null,
  body: Record<string, unknown>,
  deps: QuickPairDeps,
): Promise<SeekRouteResult> {
  if (!deps.correspondenceEnabled()) {
    return { status: 404, body: { error: 'correspondence_disabled' } };
  }
  if (!user) return { status: 401, body: { error: 'not_signed_in' } };
  if (
    body.gameSpecId !== QUICK_PAIR_TERMS.gameSpecId ||
    body.daysPerMove !== QUICK_PAIR_TERMS.daysPerMove ||
    (body.rated !== undefined && body.rated !== false)
  ) {
    return { status: 400, body: { error: 'quick_pair_unsupported' } };
  }
  if (!deps.variantEnabled(QUICK_PAIR_TERMS.gameSpecId)) {
    return { status: 404, body: { error: 'variant_disabled' } };
  }
  if (persistence.isPlayDisabled(user)) {
    return { status: 403, body: { error: 'play_disabled' } };
  }

  const owed = await deps.firstMoveOwed?.(user.id);
  if (owed) return owed;

  // 1. Already waiting: hand back the open seek instead of stacking another.
  const own = (await deps.listOwnSeeks(user.id)).find(isQuickPairOffer);
  if (own) return quickPairSeekAnswer(own.id, true);

  // 2. Someone else is waiting: take the oldest offer first (it has waited longest).
  const candidates = (await deps.listBoardSeeks())
    .filter((seek) => isQuickPairOffer(seek) && seek.creatorUserId !== user.id)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .slice(0, QUICK_PAIR_MAX_ACCEPT_ATTEMPTS);
  for (const seek of candidates) {
    const accepted = await deps.accept(user, seek.id);
    if (accepted.status === 201) {
      const roomId = String(accepted.body.roomId);
      return {
        status: 201,
        body: {
          kind: 'game',
          roomId,
          gameUrl: String(accepted.body.url),
          gameSpecId: accepted.body.gameSpecId,
          daysPerMove: QUICK_PAIR_TERMS.daysPerMove,
        },
      };
    }
    if (!QUICK_PAIR_SKIPPABLE_ACCEPT_ERRORS.has(String(accepted.body.error))) return accepted;
  }

  // 3. Nobody is waiting: post the offer on the public board.
  const posted = await deps.post(user, {
    gameSpecId: QUICK_PAIR_TERMS.gameSpecId,
    daysPerMove: QUICK_PAIR_TERMS.daysPerMove,
    preferredColor: 'random',
    visibility: 'public',
    rated: false,
  });
  const seek = posted.body.seek as { id?: unknown } | undefined;
  if ((posted.status === 201 || posted.status === 200) && typeof seek?.id === 'string') {
    return quickPairSeekAnswer(seek.id, posted.status === 200);
  }
  return posted;
}

function quickPairSeekAnswer(seekId: string, existing: boolean): SeekRouteResult {
  return {
    status: existing ? 200 : 201,
    body: {
      kind: 'seek',
      seekId,
      existing,
      gameSpecId: QUICK_PAIR_TERMS.gameSpecId,
      daysPerMove: QUICK_PAIR_TERMS.daysPerMove,
    },
  };
}

async function firstMoveOwedResult(userId: string): Promise<SeekRouteResult | null> {
  if (!persistence.isInitialized()) return null;
  const owed = await persistence.firstMoveOwedForUser(userId);
  return owed ? { status: 409, body: { error: 'first_move_owed', ...owed } } : null;
}

/** What a signed-out visitor holding a challenge link may read (#1058). */
export type AnonymousChallengePreview = {
  gameSpecId: string;
  daysPerMove: number;
  preferredColor: string;
  visibility: string;
  rated: boolean;
  challengerName: string | null;
  challengerHandle: string | null;
};

/**
 * Pure: the preview a signed-out reader gets, or null. Only an open, unexpired
 * seek nobody is named on (a link challenge or a public board seek): the same
 * seeks a signed-in stranger holding the id already reads in full. A directed
 * challenge stays a plain "sign in", so its target and challenger are never
 * told to a stranger. Names, game, pace and move order only: no board, no seat, no email,
 * no account id, so a hidden-information variant has nothing to leak here; the
 * page draws the variant's own start-position thumbnail.
 */
export function anonymousChallengePreview(
  seek: {
    gameSpecId: string;
    daysPerMove: number;
    preferredColor: string;
    visibility: string;
    rated?: boolean;
    targetUserId: string | null;
    expiresAt: Date | null;
    creatorName: string | null;
    creatorHandle: string | null;
  },
  nowMs: number,
): AnonymousChallengePreview | null {
  if (seek.targetUserId !== null) return null;
  if (seek.expiresAt !== null && seek.expiresAt.getTime() <= nowMs) return null;
  return {
    gameSpecId: seek.gameSpecId,
    daysPerMove: seek.daysPerMove,
    preferredColor: seek.preferredColor,
    visibility: seek.visibility,
    rated: seek.rated === true,
    challengerName: seek.creatorName,
    challengerHandle: seek.creatorHandle ?? null,
  };
}

async function anonymousChallengePreviewFor(
  seekId: string,
): Promise<AnonymousChallengePreview | null> {
  const standingSpecId = parseHostStandingSeekId(seekId);
  if (standingSpecId) {
    return anonymousHostStandingPreview(standingSpecId, defaultHostReadDeps());
  }
  const seek = await persistence.getCorrespondenceSeekListing(seekId);
  if (!seek) return null;
  // A hidden or playtest variant passes only through its room door, which an
  // anonymous reader never holds (seeksVisibleTo with no user).
  if ((await seeksVisibleTo([seek], null)).length === 0) return null;
  return anonymousChallengePreview(seek, Date.now());
}

// The challenge landing page's read: enough to render "X challenged you to Y"
// with the right action buttons. A stranger to a directed challenge is told it
// does not exist (privacy), not that they are forbidden.
async function viewSeek(
  user: UserAccount,
  seekId: string,
  response: ServerResponse,
): Promise<boolean> {
  const standingSpecId = parseHostStandingSeekId(seekId);
  if (standingSpecId) {
    const result = await viewHostStandingSeekResult(user, standingSpecId, defaultHostReadDeps());
    writeJson(response, result.status, result.body);
    return true;
  }
  const seek = await persistence.getCorrespondenceSeekListing(seekId);
  if (!seek) {
    // Gone: say why when this viewer may know (#527), else the plain 404.
    const gone = await seekGoneFor(seekId, user);
    if (gone) writeJson(response, 410, { error: 'seek_gone', ...gone });
    else writeJson(response, 404, { error: 'seek_not_found' });
    return true;
  }
  const view = challengeViewModel(seek, user.id, Date.now());
  // Creators retain management access; every other reader must pass the room door.
  const hidden = !view.isMine && (await seeksVisibleTo([seek], user)).length === 0;
  if (!view.visible || hidden) {
    writeJson(response, 404, { error: 'seek_not_found' });
    return true;
  }
  // The creator's page of a directed challenge says whether the target was
  // emailed (#1057): their current email switch, never the reason it is off.
  const target =
    view.isMine && seek.targetUserId ? await challengeTargetStatus(seek.targetUserId) : null;
  writeJson(response, 200, {
    id: seek.id,
    gameSpecId: seek.gameSpecId,
    daysPerMove: seek.daysPerMove,
    preferredColor: seek.preferredColor,
    rated: seek.rated === true,
    visibility: seek.visibility,
    challengerName: seek.creatorName,
    challengerHandle: seek.creatorHandle ?? null,
    ...(target
      ? { targetName: target.name, targetHandle: target.handle, targetEmailed: target.emailed }
      : {}),
    isMine: view.isMine,
    canAccept: view.canAccept,
    canDecline: view.canDecline,
    expired: view.expired,
    expiresAt: seek.expiresAt ? seek.expiresAt.toISOString() : null,
  });
  return true;
}

// A closed seek's outcome row first (migration 165); then the 161 expiry notice,
// which only a public board seek ever has, for seeks swept before outcomes existed.
async function seekGoneFor(seekId: string, user: UserAccount): Promise<SeekGoneView | null> {
  const outcome = await persistence.getCorrespondenceSeekOutcome(seekId);
  // New outcomes retain the spec; legacy rows may still identify it through
  // the accepted room or public expiry notice.
  const specId =
    outcome?.gameSpecId ??
    (outcome?.roomId ? variantTenantForRoomId(outcome.roomId)?.gameSpecId : null) ??
    (await persistence.getClosedCorrespondenceSeekSpecId(seekId));
  const knowsChallenge = outcome?.creatorUserId === user.id || outcome?.targetUserId === user.id;
  if (
    !knowsChallenge &&
    (!specId || (await seeksVisibleTo([{ gameSpecId: specId }], user)).length === 0)
  )
    return null;
  return outcome ? seekGoneView(outcome, user.id) : { reason: 'expired' };
}

// The named target rejecting a directed challenge: deletes the seek. A link
// challenge (no target) has no one to decline it — only its creator can cancel.
async function declineChallenge(
  user: UserAccount,
  seekId: string,
  response: ServerResponse,
): Promise<boolean> {
  const seek = await persistence.getCorrespondenceSeek(seekId);
  if (!seek) {
    writeJson(response, 404, { error: 'seek_not_found' });
    return true;
  }
  if (seek.targetUserId !== user.id) {
    writeJson(response, 403, { error: 'not_your_challenge' });
    return true;
  }
  // Target-scoped delete plus the 'declined' outcome, in one statement.
  await persistence.closeCorrespondenceSeek(seekId, 'declined', user.id);
  writeJson(response, 200, { ok: true });
  return true;
}

async function cancelSeek(
  user: UserAccount,
  seekId: string,
  response: ServerResponse,
): Promise<boolean> {
  // Owner-scoped: deletes only when the seek belongs to this account, and records
  // the 'cancelled' outcome in the same statement.
  const deleted = await persistence.closeCorrespondenceSeek(seekId, 'cancelled', user.id);
  if (!deleted) {
    writeJson(response, 404, { error: 'seek_not_found' });
    return true;
  }
  writeJson(response, 200, { ok: true });
  return true;
}
