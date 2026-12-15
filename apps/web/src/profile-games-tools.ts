// The profile Games tab's filters (lichess: the games filter), all held in the
// page URL (/@/handle?variant=jieqi&result=win&vs=bob&from=2026-11-01&to=2026-11-30).
// The counts above the list set `show`, the rating rail sets the variant, and
// the opponent and the dates come only from a link (profile-games-panel.ts
// names them above the list).
//
// The server is the source of truth: the filters are query parameters of
// /api/users/:handle/games, because the list is paginated and a filter cannot
// be a narrowing of the page in hand.

import type { RatingVariant } from '@mistboard/game';
import type { ProfileActivityVariantId } from './variants.js';

// Profile filters include casual activity without widening any rated surface.
export type ProfileGamesVariant = RatingVariant | ProfileActivityVariantId;

/** The counts above the list, each one a filter; only one is on at a time, and
 *  null is every game. */
export type ProfileGamesShow = 'rated' | 'win' | 'loss' | 'draw' | 'players' | 'bots';

/** How many games each count holds (server: ProfileGameCounts). */
export type ProfileGameCounts = {
  all: number;
  wins: number;
  losses: number;
  draws: number;
  rated: number;
  withPlayers: number;
  withBots: number;
};

export type ProfileGamesFilter = {
  variant: ProfileGamesVariant | null;
  show: ProfileGamesShow | null;
  vs: string | null;
  /** First day the game ended on, YYYY-MM-DD in the viewer's zone, inclusive. */
  from: string | null;
  /** Last day the game ended on, YYYY-MM-DD in the viewer's zone, inclusive. */
  to: string | null;
};

export const NO_PROFILE_GAMES_FILTER: ProfileGamesFilter = {
  variant: null,
  show: null,
  vs: null,
  from: null,
  to: null,
};

/** The query each count stands for, in the page URL and on the games route. */
const SHOW_PARAM: Readonly<Record<ProfileGamesShow, readonly [key: string, value: string]>> = {
  rated: ['rated', '1'],
  win: ['result', 'win'],
  loss: ['result', 'loss'],
  draw: ['result', 'draw'],
  players: ['with', 'players'],
  bots: ['with', 'bots'],
};
const SHOWS = Object.keys(SHOW_PARAM) as ProfileGamesShow[];
const HANDLE = /^[a-zA-Z0-9_-]{1,40}$/;
const FILTER_KEYS = ['variant', 'show', 'vs', 'from', 'to'] as const;
const FILTER_PARAMS = ['variant', 'result', 'rated', 'with', 'vs', 'from', 'to'] as const;

export function hasProfileGamesFilter(filter: ProfileGamesFilter): boolean {
  return FILTER_KEYS.some((key) => filter[key] !== null);
}

export function sameProfileGamesFilter(a: ProfileGamesFilter, b: ProfileGamesFilter): boolean {
  return FILTER_KEYS.every((key) => a[key] === b[key]);
}

/** A real calendar day as YYYY-MM-DD, or null (2026-02-30 is not one). */
export function profileGamesDay(value: string | null | undefined): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

/** The two bounds in order: a range typed backwards is the same range. */
function orderedDays(
  from: string | null,
  to: string | null,
): Pick<ProfileGamesFilter, 'from' | 'to'> {
  return from && to && from > to ? { from: to, to: from } : { from, to };
}

/** The filter a profile URL holds. Anything malformed is dropped, never
 *  guessed at: `isVariant` is the rail's own list of pools. */
export function profileGamesFilterFromSearch(
  search: string,
  isVariant: (value: string) => value is ProfileGamesVariant,
): ProfileGamesFilter {
  const params = new URLSearchParams(search);
  const variant = params.get('variant') ?? '';
  const vs = (params.get('vs') ?? '').trim();
  return {
    variant: isVariant(variant) ? variant : null,
    show: SHOWS.find((show) => params.get(SHOW_PARAM[show][0]) === SHOW_PARAM[show][1]) ?? null,
    vs: HANDLE.test(vs) ? vs : null,
    ...orderedDays(profileGamesDay(params.get('from')), profileGamesDay(params.get('to'))),
  };
}

/** The query a filter adds to the page URL. The API read adds the zone the
 *  days are read in (profileGamesApiParams). */
export function profileGamesFilterParams(filter: ProfileGamesFilter): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = filter[key];
    if (!value) continue;
    const [name, text] = key === 'show' ? SHOW_PARAM[value as ProfileGamesShow] : [key, value];
    params.set(name, text);
  }
  return params;
}

/** The query for /api/users/:handle/games: the filter, plus the browser's time
 *  zone when a date bound is set, so a day means the viewer's day. The page URL leaves the zone out. */
export function profileGamesApiParams(
  filter: ProfileGamesFilter,
  timeZone: string | undefined = browserTimeZone(),
): URLSearchParams {
  const params = profileGamesFilterParams(filter);
  if ((filter.from || filter.to) && timeZone) params.set('tz', timeZone);
  return params;
}

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The current page URL with the filter written in and nothing else changed. */
export function profileUrlWithFilter(href: string, filter: ProfileGamesFilter): string {
  const url = new URL(href);
  for (const key of FILTER_PARAMS) url.searchParams.delete(key);
  for (const [key, value] of profileGamesFilterParams(filter)) url.searchParams.set(key, value);
  return `${url.pathname}${url.search}${url.hash}`;
}
