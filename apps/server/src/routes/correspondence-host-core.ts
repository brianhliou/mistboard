import { FFQ_BANQI_SPEC_ID, type GameSpecId, isRetiredGameSpec } from '@mistboard/game';
import { captureServerEvent } from './../analytics-server.js';
import { correspondenceEnabled, correspondenceHostHandle } from './../feature-flags.js';
import { ffqBanqiAdmits } from './../ffq-banqi-access.js';
import { logger } from './../obs.js';
import type { SeekColorPreference, UserAccount } from './../persistence.js';
import * as persistence from './../persistence.js';
import { correspondenceTenantForSpecId } from './../variant-tenant/registry.js';
import { CORRESPONDENCE_ELIGIBLE_SPECS } from './correspondence-rooms.js';

/** A route's answer before it is written: lets quick-pair and host routes reuse
 *  the post and accept paths (every gate, the race, the start email) without a socket. */
export type SeekRouteResult = { status: number; body: Record<string, unknown> };

/**
 * A seek's side preference, in MOVE ORDER rather than colors, so one board serves every
 * eligible variant (migration 106). Deliberately NOT parsePreferredColor: that one parses
 * the chess literals the dark-chess-only room-create route still speaks. Unknown input ->
 * undefined -> the caller's 'random' default, never a thrown 500.
 */
export function parseSeekColorPreference(value: unknown): SeekColorPreference | undefined {
  if (value === 'first' || value === 'second' || value === 'random') return value;
  return undefined;
}

// ── Play the host & standing host seeks ───────────────────────────────────────
// The site owner offers himself as a correspondence opponent: a signed-in player
// starts a casual game against the host account (MISTBOARD_CORRESPONDENCE_HOST_HANDLE),
// either via POST /api/correspondence/host (the host card) or by accepting a
// standing host seek listed first on GET /api/correspondence/seeks (decided
// 2026-12-07). Both are made the way any directed challenge is: a private seek
// posted as the host and aimed at the player, then accepted as the player, so
// every post and accept gate is the board's own; this module adds only the
// fixed terms and the caps. Its seek mails no challenge, and the accept sends
// the host a "new game" email and the player a receipt (#1057).
// Caps (decided 2026-12-07, per-player cap kept 2026-12-13): at most
// HOST_MAX_GAMES_PER_PLAYER active games per player against the host, at most
// HOST_MAX_GAMES_PER_VARIANT of them in one variant, and at most
// HOST_MAX_ACTIVE_GAMES active correspondence games the host is seated in
// across all players.
export const HOST_PATH = '/api/correspondence/host';
// One number for the host card and the standing seeks (decided 2026-12-13).
export const HOST_DAYS_PER_MOVE = 3;
// The host's load: active correspondence games he is seated in, any opponent.
export const HOST_MAX_ACTIVE_GAMES = 30;
// Active games one player may have against the host, any variants.
export const HOST_MAX_GAMES_PER_PLAYER = 2;
// One active game per variant against the host per player.
export const HOST_MAX_GAMES_PER_VARIANT = 1;

export const HOST_STANDING_SEEK_PREFIX = 'host-standing:';

// The standing host seeks are a curated spotlight, in this order, not the host
// card's full menu (decided 2026-12-13, regular Banqi added the same day ahead
// of Three Kingdoms Banqi); the host card stays the way into the rest. Each is
// listed only while the host card offers it (launch gates, flags).
export const HOST_STANDING_SEEK_SPECS: readonly GameSpecId[] = [
  'xiangqi',
  'jieqi',
  'duck-xiangqi',
  'banqi',
  'three-kingdoms-banqi',
  'dark-xiangqi',
  'dark-chess',
  'chinese-checkers',
  'go',
  'jungle-flip',
];

export function hostStandingSeekId(gameSpecId: string): string {
  return `${HOST_STANDING_SEEK_PREFIX}${gameSpecId}`;
}

/** The variant a standing host seek id names, or null for any other id. Whether
 *  the host plays that variant is the caller's check, against deps.specIds(). */
export function parseHostStandingSeekId(seekId: string): string | null {
  if (!seekId.startsWith(HOST_STANDING_SEEK_PREFIX)) return null;
  const specId = seekId.slice(HOST_STANDING_SEEK_PREFIX.length);
  return specId.length > 0 ? specId : null;
}

export type HostCounts = {
  total: number;
  withPlayer: number;
  activeSpecsWithPlayer: string[];
};

export type HostReadDeps = {
  correspondenceEnabled: () => boolean;
  hostHandle: () => string | null;
  findHost: (handle: string) => Promise<UserAccount | null>;
  countGames: (hostUserId: string, playerUserId: string | null) => Promise<HostCounts>;
  /** Variants the host plays: correspondence-eligible, live, server flag on. */
  specIds: () => readonly string[];
};

export type HostDeps = HostReadDeps & {
  post: (host: UserAccount, body: Record<string, unknown>) => Promise<SeekRouteResult>;
  accept: (player: UserAccount, seekId: string) => Promise<SeekRouteResult>;
  /** Withdraw the host's seek when the accept refuses it, so it never stands. */
  cancel: (host: UserAccount, seekId: string) => Promise<void>;
  /** Records a started host game for the play-the-host funnel. */
  started: (
    player: UserAccount,
    game: { gameSpecId: string; side: string; roomId: unknown },
  ) => void;
};

/** The funnel event for a started host game. Sent by the server so ad-blocked
 *  browsers count, with the player's id as the distinct id so it joins the
 *  person their landing UTMs sit on. */
// The visitor's address is read only when a game starts (ip is a thunk), as
// the request it comes from is not needed for any other outcome.
export function hostGameStartedRecorder(
  ip: () => string | null,
  source: 'host_card' | 'standing_seek',
): HostDeps['started'] {
  return (player, game) => {
    void captureServerEvent({
      event: 'correspondence_host_game_started',
      distinctId: player.id,
      properties: {
        game_spec_id: game.gameSpecId,
        side: game.side,
        room_id: game.roomId,
        source,
      },
      ip: ip(),
    });
  };
}

export type StandingHostSeek = {
  id: string;
  gameSpecId: string;
  daysPerMove: number;
  preferredColor: 'random';
  rated: false;
  creatorName: string;
  creatorHandle: string;
  creatorUserId: string;
  createdAt: Date;
  isHostStanding: true;
  /** Set when this viewer cannot take the seek; the card stays listed, greyed. */
  unavailableReason?: HostStandingUnavailableReason;
};

/** Why a signed-in player cannot take a standing host seek, in the host card's order. */
export type HostStandingUnavailableReason =
  | 'player_limit_reached'
  | 'host_full'
  | 'host_spec_active';

export type StandingHostPreview = {
  gameSpecId: string;
  daysPerMove: number;
  preferredColor: 'random';
  visibility: 'public';
  rated: false;
  challengerName: string;
  challengerHandle: string;
};

export function hostSpecIds(admitsFFQ: () => boolean = () => ffqBanqiAdmits(null)): string[] {
  // FFQ is never on the eligible list (its runtime flag is a kill switch, so it
  // sits with the tenant-gated specs); the host plays it whenever any signed-in
  // player may, which is when it is launched and its flag is on.
  const ids = [...CORRESPONDENCE_ELIGIBLE_SPECS];
  if (admitsFFQ()) ids.push(FFQ_BANQI_SPEC_ID);
  return ids.filter(
    (specId) =>
      !isRetiredGameSpec(specId) && correspondenceTenantForSpecId(specId)?.enabled() === true,
  );
}

/** HOST_STANDING_SEEK_SPECS in its order, kept to the variants the host card
 *  offers now (eligibleSpecs, deps.specIds), so a gated variant never shows. */
export function hostStandingSpecIds(eligibleSpecs: readonly string[] = hostSpecIds()): string[] {
  const allowed = new Set(eligibleSpecs);
  return HOST_STANDING_SEEK_SPECS.filter((specId) => allowed.has(specId));
}

export function defaultHostReadDeps(): HostReadDeps {
  return {
    correspondenceEnabled,
    hostHandle: correspondenceHostHandle,
    // Follows a reserved old handle, so renaming the host account does not take
    // the card dark before the env var names the new handle (migration 225).
    findHost: (handle) => persistence.findUserByHandleOrReservation(handle),
    countGames: (hostUserId, playerUserId) =>
      persistence.countHostCorrespondenceGames(hostUserId, playerUserId),
    specIds: hostSpecIds,
  };
}

type HostResolution = { ok: true; host: UserAccount } | { ok: false; result: SeekRouteResult };

// Off unless correspondence is on, the handle is set and names a live account.
async function resolveHost(deps: HostReadDeps): Promise<HostResolution> {
  const notFound: HostResolution = {
    ok: false,
    result: { status: 404, body: { error: 'host_disabled' } },
  };
  if (!deps.correspondenceEnabled()) return notFound;
  const handle = deps.hostHandle();
  if (!handle) return notFound;
  const host = await deps.findHost(handle);
  if (!host) {
    logger.warn({ handle }, 'correspondence host: handle names no open account');
    return notFound;
  }
  if (host.handle.toLowerCase() !== handle.toLowerCase()) {
    logger.warn(
      { handle, current: host.handle },
      'correspondence host: env names an old handle; set MISTBOARD_CORRESPONDENCE_HOST_HANDLE to the current one',
    );
  }
  return { ok: true, host };
}

function hostPayload(host: UserAccount): Record<string, unknown> {
  return { handle: host.handle, displayName: host.displayName || host.handle };
}

export async function hostInfoResult(
  user: UserAccount | null,
  deps: HostReadDeps,
): Promise<SeekRouteResult> {
  const resolved = await resolveHost(deps);
  if (!resolved.ok) return resolved.result;
  const { host } = resolved;
  const specIds = [...deps.specIds()];
  const base = {
    enabled: true,
    host: hostPayload(host),
    daysPerMove: HOST_DAYS_PER_MOVE,
    gameSpecIds: specIds,
    limits: {
      perPlayer: HOST_MAX_GAMES_PER_PLAYER,
      perVariant: HOST_MAX_GAMES_PER_VARIANT,
      total: HOST_MAX_ACTIVE_GAMES,
    },
  };
  if (!user) return { status: 200, body: { ...base, signedIn: false } };
  if (user.id === host.id) {
    return { status: 200, body: { ...base, signedIn: true, isHost: true, canPlay: false } };
  }
  const counts = await deps.countGames(host.id, user.id);
  const activeSpecs = new Set(counts.activeSpecsWithPlayer);
  const availableSpecs = specIds.filter((specId) => !activeSpecs.has(specId));
  const playerLimit = counts.withPlayer >= HOST_MAX_GAMES_PER_PLAYER;
  const hostFull = counts.total >= HOST_MAX_ACTIVE_GAMES;
  const canPlay = !playerLimit && !hostFull && availableSpecs.length > 0;
  const reason = playerLimit
    ? 'player_limit_reached'
    : hostFull
      ? 'host_full'
      : availableSpecs.length === 0
        ? 'host_spec_active'
        : null;
  return {
    status: 200,
    body: {
      ...base,
      signedIn: true,
      isHost: false,
      activeWithYou: counts.withPlayer,
      activeSpecsWithYou: counts.activeSpecsWithPlayer,
      canPlay,
      reason,
    },
  };
}

export async function hostChallengeResult(
  user: UserAccount | null,
  body: Record<string, unknown>,
  deps: HostDeps,
): Promise<SeekRouteResult> {
  const resolved = await resolveHost(deps);
  if (!resolved.ok) return resolved.result;
  const { host } = resolved;
  if (!user) return { status: 401, body: { error: 'not_signed_in' } };
  if (user.id === host.id) return { status: 400, body: { error: 'cannot_challenge_self' } };
  if (persistence.isPlayDisabled(user)) return { status: 403, body: { error: 'play_disabled' } };

  const gameSpecId = typeof body.gameSpecId === 'string' ? body.gameSpecId : '';
  if (!deps.specIds().includes(gameSpecId)) {
    return { status: 400, body: { error: 'host_unsupported_spec' } };
  }
  // The player's side; the host's seek asks for the other one. Random stays
  // random, and the accept path flips the coin.
  const side = parseSeekColorPreference(body.side) ?? 'random';
  const hostSide = side === 'first' ? 'second' : side === 'second' ? 'first' : 'random';

  // Best-effort like the seek cap: two simultaneous requests can both pass at
  // the limit, which costs one extra game, never a wrong one.
  const counts = await deps.countGames(host.id, user.id);
  if (counts.withPlayer >= HOST_MAX_GAMES_PER_PLAYER) {
    return {
      status: 409,
      body: { error: 'player_limit_reached', limit: HOST_MAX_GAMES_PER_PLAYER },
    };
  }
  if (counts.total >= HOST_MAX_ACTIVE_GAMES) {
    return { status: 409, body: { error: 'host_full', limit: HOST_MAX_ACTIVE_GAMES } };
  }
  if (counts.activeSpecsWithPlayer.includes(gameSpecId)) {
    return { status: 409, body: { error: 'host_spec_active', gameSpecId } };
  }

  const posted = await deps.post(host, {
    gameSpecId,
    daysPerMove: HOST_DAYS_PER_MOVE,
    preferredColor: hostSide,
    targetUserId: user.id,
    rated: false,
  });
  const seek = posted.body.seek as { id?: unknown } | undefined;
  if (posted.status !== 201 || typeof seek?.id !== 'string') {
    // challenge_blocked (the player blocked the host), the host's own play lock,
    // a variant switched off, the drain: the post's own answer.
    return posted;
  }
  const accepted = await deps.accept(user, seek.id);
  if (accepted.status !== 201) {
    await deps.cancel(host, seek.id).catch((err: unknown) => {
      logger.warn({ err, seekId: seek.id }, 'correspondence host: withdrawing the seek failed');
    });
    return accepted;
  }
  deps.started(user, { gameSpecId, side, roomId: accepted.body.roomId });
  return {
    status: 201,
    body: {
      roomId: accepted.body.roomId,
      url: accepted.body.url,
      seat: accepted.body.seat,
      gameSpecId: accepted.body.gameSpecId,
      daysPerMove: HOST_DAYS_PER_MOVE,
      rated: false,
      host: hostPayload(host),
    },
  };
}

/**
 * Standing host seeks, listed before user-posted open seeks on GET /api/correspondence/seeks.
 * They carry the host's name by the rule every seek follows, display name else handle
 * (decided 2026-12-13: no special name for the host anywhere).
 * Hidden when the host feature is disabled. A signed-out viewer or the host sees none
 * while the host is at HOST_MAX_ACTIVE_GAMES.
 * A signed-in non-host viewer sees every standing seek; one they cannot take carries
 * `unavailableReason` (player limit, then host full, then a game of that variant already
 * going with the host), so the card stays listed, greyed, with the reason. Accept still
 * refuses each case server-side.
 * Included with creatorUserId === host.id (so openSeekPayload sets isMine: true) for the host.
 */
export async function listHostStandingSeeks(
  user: UserAccount | null,
  deps: HostReadDeps,
  now: Date = new Date(),
): Promise<StandingHostSeek[]> {
  const resolved = await resolveHost(deps);
  if (!resolved.ok) return [];
  const { host } = resolved;
  const viewerId = user && user.id !== host.id ? user.id : null;
  const counts = await deps.countGames(host.id, viewerId);
  const hostFull = counts.total >= HOST_MAX_ACTIVE_GAMES;
  if (!viewerId && hostFull) return [];
  const playerLimit = viewerId !== null && counts.withPlayer >= HOST_MAX_GAMES_PER_PLAYER;
  const activeSpecs = new Set(viewerId ? counts.activeSpecsWithPlayer : []);
  const creatorName = host.displayName || host.handle;
  return hostStandingSpecIds(deps.specIds()).map((gameSpecId) => {
    const unavailableReason: HostStandingUnavailableReason | null = playerLimit
      ? 'player_limit_reached'
      : hostFull
        ? 'host_full'
        : activeSpecs.has(gameSpecId)
          ? 'host_spec_active'
          : null;
    return {
      id: hostStandingSeekId(gameSpecId),
      gameSpecId,
      daysPerMove: HOST_DAYS_PER_MOVE,
      preferredColor: 'random',
      rated: false,
      creatorName,
      creatorHandle: host.handle,
      creatorUserId: host.id,
      createdAt: now,
      isHostStanding: true,
      ...(unavailableReason ? { unavailableReason } : {}),
    };
  });
}

/**
 * Challenge landing view for GET /api/correspondence/seeks/host-standing:<specId>
 * (signed-in viewer, e.g. returning after sign-in from a standing host seek Accept).
 */
export async function viewHostStandingSeekResult(
  user: UserAccount,
  gameSpecId: string,
  deps: HostReadDeps,
): Promise<SeekRouteResult> {
  const resolved = await resolveHost(deps);
  if (!resolved.ok) return { status: 404, body: { error: 'seek_not_found' } };
  const { host } = resolved;
  if (!hostStandingSpecIds(deps.specIds()).includes(gameSpecId)) {
    return { status: 404, body: { error: 'seek_not_found' } };
  }
  const isMine = user.id === host.id;
  const counts = await deps.countGames(host.id, isMine ? null : user.id);
  const hostFull = counts.total >= HOST_MAX_ACTIVE_GAMES;
  const hostPlayerLimit = !isMine && counts.withPlayer >= HOST_MAX_GAMES_PER_PLAYER;
  const hostSpecActive = !isMine && counts.activeSpecsWithPlayer.includes(gameSpecId);
  const canAccept = !isMine && !hostFull && !hostPlayerLimit && !hostSpecActive;
  return {
    status: 200,
    body: {
      id: hostStandingSeekId(gameSpecId),
      gameSpecId,
      daysPerMove: HOST_DAYS_PER_MOVE,
      preferredColor: 'random',
      rated: false,
      visibility: 'public',
      challengerName: host.displayName || host.handle,
      challengerHandle: host.handle,
      isMine,
      isHostStanding: true,
      canAccept,
      canDecline: false,
      expired: false,
      expiresAt: null,
      ...(hostFull ? { hostFull: true } : {}),
      ...(hostPlayerLimit ? { hostPlayerLimit: true } : {}),
      ...(hostSpecActive ? { hostSpecActive: true } : {}),
    },
  };
}

/** Anonymous 401 preview for /challenge/host-standing:<specId> when active. */
export async function anonymousHostStandingPreview(
  gameSpecId: string,
  deps: HostReadDeps,
): Promise<StandingHostPreview | null> {
  const resolved = await resolveHost(deps);
  if (!resolved.ok) return null;
  const { host } = resolved;
  if (!hostStandingSpecIds(deps.specIds()).includes(gameSpecId)) return null;
  const counts = await deps.countGames(host.id, null);
  if (counts.total >= HOST_MAX_ACTIVE_GAMES) return null;
  return {
    gameSpecId,
    daysPerMove: HOST_DAYS_PER_MOVE,
    preferredColor: 'random',
    visibility: 'public',
    rated: false,
    challengerName: host.displayName || host.handle,
    challengerHandle: host.handle,
  };
}
