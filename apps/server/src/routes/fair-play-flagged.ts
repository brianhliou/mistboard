// Admin-only list of flagged games for the Flagged tab on /reports (fair-play
// stage 1, decided 2026-12-13).
//
//   GET /api/admin/fair-play/flagged?limit=<n>
//
// Session-admin gated (open in local dev, like every /api/admin route). A
// flagged game is one with two or more signals over their lines; one alone
// never shows here. The payload carries who, which finished game, and the
// signal figures: never moves, positions, deals or analysis, so a hidden-
// information game reveals nothing through it. The game link opens the
// finished game through its own page and gates.
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type FairPlayFlaggedGame,
  listFlaggedFairPlayGames,
} from '../persistence-fair-play-scores.js';
import { requireAdminSession, requireMethod, requirePersistence, writeJson } from './lib.js';

export const FAIR_PLAY_FLAGGED_DEFAULT_LIMIT = 200;
export const FAIR_PLAY_FLAGGED_MAX_LIMIT = 500;

type ApiResult = { status: number; payload: Record<string, unknown> };

/** The fields the tab reads, copied one by one so a column added to the query
 * never reaches the wire unreviewed. */
function wireGame(game: FairPlayFlaggedGame) {
  return {
    gameId: game.gameId,
    color: game.color,
    accountId: game.accountId,
    handle: game.handle,
    displayName: game.displayName,
    opponent: game.opponent,
    mode: game.mode,
    variant: game.variant,
    timeClass: game.timeClass,
    endedAt: game.endedAt,
    signalsOver: game.signalsOver,
    engineStatus: game.engineStatus,
    scorerVersion: game.scorerVersion,
    signals: Object.fromEntries(
      Object.entries(game.signals).map(([name, signal]) => [
        name,
        { value: signal?.value ?? null, line: signal?.line, over: signal?.over === true },
      ]),
    ),
  };
}

export async function fairPlayFlaggedForApi(
  params: URLSearchParams,
  list: typeof listFlaggedFairPlayGames = listFlaggedFairPlayGames,
): Promise<ApiResult> {
  const raw = params.get('limit');
  const limit = raw === null ? FAIR_PLAY_FLAGGED_DEFAULT_LIMIT : Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > FAIR_PLAY_FLAGGED_MAX_LIMIT) {
    return { status: 400, payload: { error: 'invalid_limit' } };
  }
  const games = await list(limit);
  return { status: 200, payload: { games: games.map(wireGame) } };
}

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
): Promise<boolean> {
  if (pathname !== '/api/admin/fair-play/flagged') return false;
  if (!requireMethod(request, response, 'GET')) return true;
  if (!(await requireAdminSession(request, response))) return true;
  if (!requirePersistence(response)) return true;
  const result = await fairPlayFlaggedForApi(parsedUrl.searchParams);
  writeJson(response, result.status, result.payload);
  return true;
}
