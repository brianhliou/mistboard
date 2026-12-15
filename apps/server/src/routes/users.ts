import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from './../account-session.js';
import { chineseCheckersEnabled } from '../feature-flags.js';
import { ffqBanqiInsider } from '../ffq-banqi-access.js';
import { parseGamePageCursor } from '../game-page-cursor.js';
import { goAdmits } from '../go-access.js';
import * as persistence from './../persistence.js';
import {
  isProfileActivitySpecId,
  type ProfileActivitySpecId,
  profileListedHiddenSpecs,
} from '../persistence-profiles.js';
import { resolveTimeZone } from './../play-streak.js';
import { attachProfileBoards } from './../profile-game-boards.js';
import { attachProfileOpenings } from './../profile-game-openings.js';
import {
  PUBLIC_RATING_TIME_CLASS,
  parseRatingVariant,
  parseVisibleRatingTimeClass,
} from './../rating-buckets.js';
import { markUnavailableGames } from './../replayable-games.js';
import { requireMethod, requirePersistence, writeJson } from './lib.js';

const HANDLE_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/;
// Upper bound on a single games page; mirrors the server-side clamp in
// getUserGamesPage so a hand-crafted URL can't request an unbounded page.
const GAMES_PAGE_MAX = 50;

// A profile's game rows as both routes send them: marked when they cannot be
// opened, a xiangqi row with its first moves and opening name, and each with its
// final position when the client asks (`boards=1`, #509).
async function profileGameRows<T extends { roomId: string; variant: string }>(
  games: readonly T[],
  parsedUrl: URL,
  listedHidden: readonly string[],
  goAdmitted: boolean,
) {
  const marked = await markUnavailableGames(games, undefined, listedHidden);
  const rows = await attachProfileOpenings(marked);
  return parsedUrl.searchParams.get('boards') === '1'
    ? attachProfileBoards(rows, undefined, { goAdmitted })
    : rows;
}

// Which hidden playtests this viewer's profile reads may list: FFQ banqi for
// its insiders, and, while the Chinese checkers flag is on, a signed-in
// player's own Chinese checkers games (#1232; persistence applies it only on
// their own profile). `personal` marks a response that must not be cached.
export function profileHiddenAccess(
  viewer: Awaited<ReturnType<typeof currentAccountUser>>,
  flagOn: () => boolean = chineseCheckersEnabled,
) {
  const includeFFQ = ffqBanqiInsider(viewer);
  const ownChineseCheckers = viewer !== null && viewer !== undefined && flagOn();
  return {
    filters: { includeFFQ, ownChineseCheckers },
    personal: includeFFQ || ownChineseCheckers,
  };
}

// The profile Games tab's casual activity filter, for a casual-only variant (none
// today: Chinese checkers since #1232 and Fanfanqi since 2026-12-12 filter
// through their rating pools). Only narrows the list: which hidden games may be
// listed at all is profileListedHiddenSpecs' decision, never this parameter's.
export function profileActivityVariantParam(value: string | null): ProfileActivitySpecId | null {
  return isProfileActivitySpecId(value) ? value : null;
}

// A calendar day (YYYY-MM-DD) for the Games list's date bounds (#1366): null
// when absent, undefined when present but not a real day (the route's 400).
export function parseProfileGamesDay(value: string | null): string | null | undefined {
  if (value === null || value === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) return undefined;
  return date.toISOString().startsWith(value) ? value : undefined;
}

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
): Promise<boolean> {
  const profileMatch = pathname.match(/^\/api\/users\/([^/]+)\/profile$/);
  if (profileMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const handle = decodeURIComponent(profileMatch[1] ?? '').trim();
    if (!HANDLE_PATTERN.test(handle)) {
      writeJson(response, 400, { error: 'invalid_handle' });
      return true;
    }
    const viewer = await currentAccountUser(request);
    const hiddenAccess = profileHiddenAccess(viewer);
    if (hiddenAccess.personal) response.setHeader('Cache-Control', 'no-store');
    const profile = await persistence.getUserProfileByHandle(handle, viewer?.id ?? null, {
      // Play-streak days are bucketed on the viewer's calendar (play-streak.ts).
      timeZone: parsedUrl.searchParams.get('tz'),
      ...hiddenAccess.filters,
    });
    if (!profile) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    const isViewer = viewer?.handle.toLowerCase() === profile.user.handle.toLowerCase();
    // Who holds the admin role is not public. Only the account itself and
    // other admins read it; everyone else is told 'player', so a visitor
    // cannot list the staff accounts from this read and sees no Admin badge.
    const roleVisible = isViewer || viewer?.accountRole === 'admin';
    // The viewer's own edge toward this profile (follow/block buttons). Only
    // for a signed-in non-self viewer; blockedBy stays server-side so the
    // payload can't reveal who blocked the viewer.
    const relation =
      viewer && !isViewer ? await persistence.viewerRelationForHandle(viewer.id, handle) : null;
    writeJson(response, 200, {
      profile: {
        ...profile,
        user: roleVisible ? profile.user : { ...profile.user, accountRole: 'player' as const },
        // The first page of the Games tab: same marking as the pager below.
        games: await profileGameRows(
          profile.games,
          parsedUrl,
          profileListedHiddenSpecs(hiddenAccess.filters, isViewer),
          goAdmits(viewer),
        ),
        isViewer,
        relation: relation ? { following: relation.following, blocked: relation.blocked } : null,
      },
    });
    return true;
  }

  const gamesMatch = pathname.match(/^\/api\/users\/([^/]+)\/games$/);
  if (gamesMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const handle = decodeURIComponent(gamesMatch[1] ?? '').trim();
    if (!HANDLE_PATTERN.test(handle)) {
      writeJson(response, 400, { error: 'invalid_handle' });
      return true;
    }
    const before = parseGamePageCursor(parsedUrl.searchParams.get('before'));
    if (before === undefined) {
      writeJson(response, 400, { error: 'invalid_before' });
      return true;
    }
    const offset = clampInt(parsedUrl.searchParams.get('offset'), 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = clampInt(parsedUrl.searchParams.get('limit'), 15, 1, GAMES_PAGE_MAX);
    const viewer = await currentAccountUser(request);
    const hiddenAccess = profileHiddenAccess(viewer);
    if (hiddenAccess.personal) response.setHeader('Cache-Control', 'no-store');
    // Optional pool filter for the profile's Games tab. parseRatingVariant is
    // fail-closed: an unknown value yields null, which serves the unfiltered
    // history rather than erroring or, worse, matching nothing.
    const ratingVariant = parseRatingVariant(parsedUrl.searchParams.get('variant'));
    // Result (from the profile owner's seat) and opponent handle. A value that
    // is not one is a 400: unlike the pool, a typo here would otherwise read as
    // "this player never lost".
    const resultParam = parsedUrl.searchParams.get('result');
    if (resultParam && !persistence.isProfileGameResultFilter(resultParam)) {
      writeJson(response, 400, { error: 'invalid_result' });
      return true;
    }
    // The counts row's other cells (#1383): rated games, and games with people
    // or with a bot. Same rule as the result: a value that is not one is a 400.
    const ratedParam = parsedUrl.searchParams.get('rated');
    if (ratedParam && ratedParam !== '1') {
      writeJson(response, 400, { error: 'invalid_rated' });
      return true;
    }
    const opponentKindParam = parsedUrl.searchParams.get('with');
    if (opponentKindParam && !persistence.isProfileGameOpponentKind(opponentKindParam)) {
      writeJson(response, 400, { error: 'invalid_opponent_kind' });
      return true;
    }
    const opponent = parsedUrl.searchParams.get('vs')?.trim() ?? '';
    if (opponent && !HANDLE_PATTERN.test(opponent)) {
      writeJson(response, 400, { error: 'invalid_opponent' });
      return true;
    }
    // Date bounds, inclusive, on the day the game ended in the viewer's time
    // zone (`tz`, the browser's; UTC when absent or unknown). A malformed day
    // or a range that ends before it starts is a 400, like the result filter.
    const from = parseProfileGamesDay(parsedUrl.searchParams.get('from'));
    const to = parseProfileGamesDay(parsedUrl.searchParams.get('to'));
    if (from === undefined || to === undefined) {
      writeJson(response, 400, { error: 'invalid_date' });
      return true;
    }
    if (from && to && from > to) {
      writeJson(response, 400, { error: 'invalid_date_range' });
      return true;
    }
    const page = await persistence.getUserGamesPage(
      handle,
      viewer?.id ?? null,
      offset,
      limit,
      {
        ...hiddenAccess.filters,
        ratingVariant,
        activityVariant: profileActivityVariantParam(parsedUrl.searchParams.get('variant')),
        result: persistence.isProfileGameResultFilter(resultParam) ? resultParam : null,
        ratedOnly: ratedParam === '1',
        opponentKind: persistence.isProfileGameOpponentKind(opponentKindParam)
          ? opponentKindParam
          : null,
        opponent: opponent || null,
        endedOnOrAfterDay: from,
        endedOnOrBeforeDay: to,
        timeZone: from || to ? resolveTimeZone(parsedUrl.searchParams.get('tz')) : null,
      },
      before,
    );
    if (!page) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    // A game that cannot be opened (old rules, a variant with no game page)
    // stays in the owner's history, marked, rather than vanishing from it
    // (replayable-games.ts markUnavailableGames).
    writeJson(response, 200, {
      games: await profileGameRows(
        page.games,
        parsedUrl,
        profileListedHiddenSpecs(
          hiddenAccess.filters,
          viewer?.handle.toLowerCase() === handle.toLowerCase(),
        ),
        goAdmits(viewer),
      ),
      total: page.total,
      // With the first page: what each cell of the counts row lists, under this
      // request's variant, opponent and date filters.
      ...(page.gameCounts ? { gameCounts: page.gameCounts } : {}),
    });
    return true;
  }

  // The Activity tab (#1383): what the player did, whole days at a time.
  const activityMatch = pathname.match(/^\/api\/users\/([^/]+)\/activity$/);
  if (activityMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const handle = decodeURIComponent(activityMatch[1] ?? '').trim();
    if (!HANDLE_PATTERN.test(handle)) {
      writeJson(response, 400, { error: 'invalid_handle' });
      return true;
    }
    const before = parseProfileGamesDay(parsedUrl.searchParams.get('before'));
    if (before === undefined) {
      writeJson(response, 400, { error: 'invalid_before' });
      return true;
    }
    const viewer = await currentAccountUser(request);
    const hiddenAccess = profileHiddenAccess(viewer);
    const activity = await persistence.getUserProfileActivity(handle, viewer?.id ?? null, {
      timeZone: parsedUrl.searchParams.get('tz'),
      before,
      ...hiddenAccess.filters,
    });
    if (!activity) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    // The owner's own read may hold their private games.
    writeJson(response, 200, activity, { 'cache-control': 'private, no-store' });
    return true;
  }

  const puzzleRatingHistoryMatch = pathname.match(/^\/api\/users\/([^/]+)\/puzzle-rating-history$/);
  if (puzzleRatingHistoryMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const handle = decodeURIComponent(puzzleRatingHistoryMatch[1] ?? '').trim();
    if (!HANDLE_PATTERN.test(handle)) {
      writeJson(response, 400, { error: 'invalid_handle' });
      return true;
    }
    const viewer = await currentAccountUser(request);
    const points = await persistence.getUserPuzzleRatingHistory(handle, viewer?.id ?? null);
    if (!points) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    writeJson(response, 200, { points }, { 'cache-control': 'private, no-store' });
    return true;
  }

  const ratingHistoryMatch = pathname.match(/^\/api\/users\/([^/]+)\/rating-history$/);
  if (ratingHistoryMatch) {
    if (!requireMethod(request, response, 'GET')) return true;
    if (!requirePersistence(response)) return true;
    const handle = decodeURIComponent(ratingHistoryMatch[1] ?? '').trim();
    if (!HANDLE_PATTERN.test(handle)) {
      writeJson(response, 400, { error: 'invalid_handle' });
      return true;
    }
    const variant = parseRatingVariant(parsedUrl.searchParams.get('variant'));
    if (!variant) {
      writeJson(response, 400, { error: 'invalid_rating_variant' });
      return true;
    }
    // An omitted timeClass keeps the pre-multi-pace default (blitz), so links
    // minted before rated widened still resolve to the same ladder.
    const timeClassParam = parsedUrl.searchParams.get('timeClass');
    const timeClass =
      timeClassParam === null
        ? PUBLIC_RATING_TIME_CLASS
        : parseVisibleRatingTimeClass(timeClassParam);
    if (!timeClass) {
      writeJson(response, 400, { error: 'invalid_rating_time_class' });
      return true;
    }
    const viewer = await currentAccountUser(request);
    const history = await persistence.getUserRatingHistory(
      handle,
      viewer?.id ?? null,
      variant,
      timeClass,
    );
    if (!history) {
      writeJson(response, 404, { error: 'not_found' });
      return true;
    }
    writeJson(response, 200, { history });
    return true;
  }

  return false;
}

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const parsed = parseInt(raw ?? '', 10);
  if (Number.isNaN(parsed)) return fallback;
  return Math.max(min, Math.min(parsed, max));
}
