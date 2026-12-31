import type { FirstMoveOwedFailure } from './correspondence-first-move.js';
import type { SeekPreferredColor } from './correspondence-model.js';
import { displayLiveName, variantDisplayLabel, variantNameKeyForSpecId } from './game-display.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';

// Play the host: the site's author offers casual correspondence games. Shared by
// the /correspondence host card and the homepage Play a game dialog, so both read
// the same offer, start a game the same way and refuse with the same words.

export const HOST_PATH = '/api/correspondence/host';

export type HostInfo = {
  host: { handle: string; displayName: string };
  daysPerMove: number;
  gameSpecIds: string[];
  limits: { perVariant?: number; perPlayer?: number; total: number };
  signedIn: boolean;
  isHost?: boolean;
  activeWithYou?: number;
  activeSpecsWithYou?: string[];
  canPlay?: boolean;
  reason?: 'host_spec_active' | 'host_full' | 'player_limit_reached' | null;
};

// The server's cap on the host's games at once (HOST_MAX_ACTIVE_GAMES in
// correspondence-host-core.ts), for a refusal that arrives without its limit.
export const HOST_MAX_ACTIVE_GAMES_FALLBACK = 30;
// The same for one player's games with the host (HOST_MAX_GAMES_PER_PLAYER).
export const HOST_MAX_GAMES_PER_PLAYER_FALLBACK = 2;

// Two names (decided 2026-12-13). The host card's title and its Play button
// talk about the author as a person and read HOST_NAME, as the news items and
// the /play-brian page do. Everything that names his account as a player
// (seek cards, seats, refusals, opponent labels) reads the account's name by
// the rule every account follows: hostDisplayName.
export const HOST_NAME = 'Brian H. Liou';

/** The host account's name as a player: its display name, else its handle. */
export function hostDisplayName(info: Pick<HostInfo, 'host'>): string {
  return displayLiveName(info.host.displayName, info.host.handle);
}

/** What every "Play ..." title calls him (decided 2026-12-30): the account's
 *  name in full, or HOST_NAME while the account only has a handle to show. */
export function hostFullName(info: Pick<HostInfo, 'host'> | null): string {
  const shown = info?.host.displayName?.trim() ?? '';
  return /\s/.test(shown) ? shown : HOST_NAME;
}

/** What a sentence calls him ("Sign in to send it to ..."): the first word. */
export function hostFirstName(info: Pick<HostInfo, 'host'> | null): string {
  const full = hostFullName(info);
  return full.split(/\s+/)[0] ?? full;
}

export const HOST_PHOTO = '/brand/brian-h-liou.jpg';

/** The host offer, or null while it is off (404) or unreachable. */
export async function fetchHostInfo(): Promise<HostInfo | null> {
  try {
    const res = await fetch(HOST_PATH);
    if (!res.ok) return null;
    const body = (await res.json()) as Partial<HostInfo> & { enabled?: boolean };
    if (body.enabled !== true || !body.host || !Array.isArray(body.gameSpecIds)) return null;
    return body as HostInfo;
  } catch {
    return null;
  }
}

/** The variants the host plays, in the caller's order, limited to what it offers. */
export function hostOfferedSpecIds<T extends string>(info: HostInfo, offered: readonly T[]): T[] {
  const host = new Set(info.gameSpecIds);
  return offered.filter((id) => host.has(id));
}

// A link that opens the host card (2026-12-08): /correspondence?play=host, and
// with &game=<gameSpecId> that variant picked in it. Another site's "Play me"
// tiles land here. The game is only a request: hostDeepLinkGame keeps it only
// when the card offers it, and never maps an unknown id to another variant.
export const HOST_PLAY_PARAM = 'play';
export const HOST_PLAY_VALUE = 'host';
export const HOST_GAME_PARAM = 'game';

export type HostDeepLink = { gameSpecId: string | null };

/** ?play=host[&game=<id>], or null when the address does not ask for the host. */
export function parseHostDeepLink(search: string): HostDeepLink | null {
  const params = new URLSearchParams(search);
  if (params.get(HOST_PLAY_PARAM) !== HOST_PLAY_VALUE) return null;
  const game = params.get(HOST_GAME_PARAM)?.trim();
  return { gameSpecId: game ? game : null };
}

/** The link's game when it is one of the card's variants, else null. */
export function hostDeepLinkGame(
  gameSpecId: string | null | undefined,
  cardSpecIds: readonly string[],
): string | null {
  if (!gameSpecId) return null;
  return cardSpecIds.includes(gameSpecId) ? gameSpecId : null;
}

/** The host's offered variants that this player does not already have an active game in. */
export function hostAvailableSpecIds<T extends string>(info: HostInfo, offered: readonly T[]): T[] {
  const active = new Set(info.activeSpecsWithYou ?? []);
  return hostOfferedSpecIds(info, offered).filter((id) => !active.has(id));
}

function hostVariantLabel(gameSpecId: string, locale: Locale): string {
  const key = variantNameKeyForSpecId(gameSpecId);
  return key ? t(key, {}, locale) : variantDisplayLabel(gameSpecId);
}

export function hostRefusalText(
  code: string | null | undefined,
  info: Pick<HostInfo, 'limits' | 'host'>,
  limit: number | undefined,
  locale: Locale = currentLocale(),
  gameSpecId?: string,
): string {
  const name = hostDisplayName(info);
  switch (code) {
    case 'host_spec_active':
      return gameSpecId
        ? t(
            'correspondence.hostSpecActive',
            { name, variant: hostVariantLabel(gameSpecId, locale) },
            locale,
          )
        : t('correspondence.hostAllSpecsActive', { name }, locale);
    case 'player_limit_reached':
      return t(
        'correspondence.hostPlayerLimit',
        { name, limit: limit ?? info.limits.perPlayer ?? 1 },
        locale,
      );
    case 'host_full':
      return t('correspondence.hostFull', { name, limit: limit ?? info.limits.total }, locale);
    case 'cannot_challenge_self':
      return t('correspondence.hostIsYou', {}, locale);
    case 'server_draining':
      return t('setup.serverRestartTimeout', {}, locale);
    default:
      return t('correspondence.hostCouldNotStart', {}, locale);
  }
}

export function buildHostPhoto(
  size = 56,
  className = 'correspondence-host-photo',
): HTMLImageElement {
  const photo = document.createElement('img');
  photo.className = className;
  photo.src = HOST_PHOTO;
  photo.alt = '';
  photo.width = size;
  photo.height = size;
  return photo;
}

export type HostStartOutcome =
  | { kind: 'started'; url: string; roomId?: string; seat?: string }
  | { kind: 'sign-in' }
  | { kind: 'first-move-owed'; failure: FirstMoveOwedFailure }
  // A cap refusal stays refused until a game ends; anything else may pass on retry.
  | { kind: 'refused'; message: string; capped: boolean; error?: string; gameSpecId?: string };

/** Starts a casual game against the host; the outcome says what to show. */
export async function startHostGame(
  info: HostInfo,
  request: { gameSpecId: string; side: SeekPreferredColor },
  locale: Locale = currentLocale(),
): Promise<HostStartOutcome> {
  try {
    const res = await fetch(HOST_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ gameSpecId: request.gameSpecId, side: request.side }),
    });
    const result = (await res.json().catch(() => null)) as
      | ({
          url?: string;
          roomId?: string;
          seat?: string;
          error?: string;
          limit?: number;
          gameSpecId?: string;
        } & FirstMoveOwedFailure)
      | null;
    if (res.ok && result?.url) {
      return {
        kind: 'started',
        url: result.url,
        ...(result.roomId ? { roomId: result.roomId } : {}),
        ...(result.seat ? { seat: result.seat } : {}),
      };
    }
    if (res.status === 401) return { kind: 'sign-in' };
    if (result?.error === 'first_move_owed' && result.roomId) {
      return { kind: 'first-move-owed', failure: result };
    }
    const capped = result?.error === 'player_limit_reached' || result?.error === 'host_full';
    const refusedSpecId =
      result?.error === 'host_spec_active' ? (result.gameSpecId ?? request.gameSpecId) : undefined;
    return {
      kind: 'refused',
      message: hostRefusalText(result?.error, info, result?.limit, locale, refusedSpecId),
      capped,
      ...(result?.error ? { error: result.error } : {}),
      ...(refusedSpecId ? { gameSpecId: refusedSpecId } : {}),
    };
  } catch {
    return {
      kind: 'refused',
      message: t('correspondence.hostCouldNotStart', {}, locale),
      capped: false,
    };
  }
}
