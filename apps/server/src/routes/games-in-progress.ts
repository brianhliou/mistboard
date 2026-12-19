import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from '../account-session.js';
import { ffqBanqiAdmits } from '../ffq-banqi-access.js';
import { collectGamesInProgress, parseGuestSeats } from '../my-live-games.js';
import { logger } from '../obs.js';
import type { UserAccount } from '../persistence.js';
import { type HttpApiContext, requireMethod, writeJson } from './lib.js';

// GET /api/games/in-progress — the viewer's unfinished live games (#1456), for
// the homepage "Game in progress" card and the Play menu.
//
// Signed in: every live room the account holds a seat in. Guest (or both): the
// browser names the rooms it holds seat tokens for as `rooms=roomId:seat,...`
// (at most 20); each is returned only while it is still in progress. Seat
// tokens are never sent or echoed. Entries carry no board state; see
// my-live-games.ts for the boundary.
export const GAMES_IN_PROGRESS_PATH = '/api/games/in-progress';

export type GamesInProgressDeps = {
  currentAccountUser: (
    request: IncomingMessage,
  ) => Promise<{ id: string; accountRole: UserAccount['accountRole'] } | null>;
  now: () => number;
};

const defaultDeps: GamesInProgressDeps = {
  currentAccountUser,
  now: () => Date.now(),
};

export async function tryHandle(
  ctx: HttpApiContext,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl: URL,
  deps: GamesInProgressDeps = defaultDeps,
): Promise<boolean> {
  if (pathname !== GAMES_IN_PROGRESS_PATH) return false;
  if (!requireMethod(request, response, 'GET')) return true;
  let account: Awaited<ReturnType<GamesInProgressDeps['currentAccountUser']>> = null;
  try {
    account = await deps.currentAccountUser(request);
  } catch (err) {
    // A session lookup failure degrades to the guest answer, never a 500 on
    // the homepage.
    logger.warn(
      { kind: 'games_in_progress_account_failure', error: (err as Error).message },
      'games in progress: account lookup failed; answering as a guest',
    );
  }
  const guestSeats = parseGuestSeats(parsedUrl.searchParams.get('rooms'));
  const games = collectGamesInProgress(
    ctx,
    { ffqAdmitted: ffqBanqiAdmits(account), guestSeats, userId: account?.id ?? null },
    deps.now(),
  );
  writeJson(response, 200, { games }, { 'cache-control': 'private, no-store' });
  return true;
}
