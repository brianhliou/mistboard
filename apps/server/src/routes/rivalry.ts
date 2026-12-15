// GET /api/users/:handle/vs/:other — the rivalry page's read (#1428).
//
// Gated like a profile: both accounts must be linkable (open, not private),
// otherwise 404, and the same account twice is a 404 too. A visitor who is
// one of the two also sees their private games together; anyone else, and the
// share card, sees every game but a private game or a private seat. The page is built by rivalry.ts.
// `?view=score` answers the score alone (the profile line and the game-end
// subtitle), without reading analysis or drawing boards.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentAccountUser } from '../account-session.js';
import { crosstableReviewUrl } from '../crosstable-review-url.js';
import { goAdmits } from '../go-access.js';
import * as persistence from '../persistence.js';
import { attachProfileBoards, boardAtPly } from '../profile-game-boards.js';
import { attachProfileOpenings } from '../profile-game-openings.js';
import {
  ANALYSIS_VARIANTS,
  buildRivalry,
  type RivalryPlayer,
  type RivalryResponse,
} from '../rivalry.js';
import { requireMethod, requirePersistence, writeJson } from './lib.js';

const HANDLE_PATTERN = /^[a-zA-Z0-9_-]{1,40}$/;

function playerOf(account: persistence.RivalryAccount): RivalryPlayer {
  return {
    handle: account.handle,
    displayName: account.displayName,
    title: account.title,
    flair: account.flair,
  };
}

export async function tryHandle(
  _ctx: unknown,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  parsedUrl?: URL,
): Promise<boolean> {
  const match = pathname.match(/^\/api\/users\/([^/]+)\/vs\/([^/]+)$/);
  if (!match) return false;
  if (!requireMethod(request, response, 'GET')) return true;
  if (!requirePersistence(response)) return true;
  const handles = [match[1], match[2]].map((part) => {
    try {
      return decodeURIComponent(part ?? '').trim();
    } catch {
      return '';
    }
  });
  if (!handles.every((handle) => HANDLE_PATTERN.test(handle))) {
    writeJson(response, 400, { error: 'invalid_handle' });
    return true;
  }
  const [a, b] = await Promise.all(handles.map((handle) => persistence.loadRivalryAccount(handle)));
  if (!a || !b || a.id === b.id) {
    writeJson(response, 404, { error: 'not_found' });
    return true;
  }
  const viewer = await currentAccountUser(request);
  const viewerSide = viewer?.id === a.id ? 'a' : viewer?.id === b.id ? 'b' : null;
  if (viewer) response.setHeader('Cache-Control', 'no-store');
  if (parsedUrl?.searchParams.get('view') === 'score') {
    writeJson(response, 200, { rivalry: await loadRivalryScore(a, b, viewerSide) });
    return true;
  }
  writeJson(response, 200, {
    rivalry: await loadRivalry(a, b, viewerSide, goAdmits(viewer)),
  });
  return true;
}

export type RivalryScoreResponse = Pick<
  RivalryResponse,
  'players' | 'viewerSide' | 'score' | 'firstGameAt' | 'lastGameAt'
>;

export async function loadRivalryScore(
  a: persistence.RivalryAccount,
  b: persistence.RivalryAccount,
  viewerSide: 'a' | 'b' | null,
): Promise<RivalryScoreResponse> {
  const games = await persistence.queryRivalryGames(a.id, b.id, {
    includePrivate: viewerSide !== null,
  });
  const { players, score, firstGameAt, lastGameAt } = buildRivalry({
    players: [playerOf(a), playerOf(b)],
    viewerSide,
    games,
    analyses: new Map(),
    openings: new Map(),
    reviewUrl: () => null,
  });
  return { players, viewerSide, score, firstGameAt, lastGameAt };
}

/** The score an anonymous visitor reads, from two raw handles: the share card
 *  and the page's preview tags. Null for anything the API would 400 or 404. */
export async function loadPublicRivalryScore(
  handleA: string,
  handleB: string,
): Promise<RivalryScoreResponse | null> {
  if (!HANDLE_PATTERN.test(handleA) || !HANDLE_PATTERN.test(handleB)) return null;
  const [a, b] = await Promise.all([
    persistence.loadRivalryAccount(handleA),
    persistence.loadRivalryAccount(handleB),
  ]);
  if (!a || !b || a.id === b.id) return null;
  return loadRivalryScore(a, b, null);
}

export async function loadRivalry(
  a: persistence.RivalryAccount,
  b: persistence.RivalryAccount,
  viewerSide: 'a' | 'b' | null,
  goAdmitted: boolean,
): Promise<RivalryResponse> {
  const games = await persistence.queryRivalryGames(a.id, b.id, {
    includePrivate: viewerSide !== null,
  });
  const analysed = games.filter((game) => ANALYSIS_VARIANTS.has(game.variant));
  const [analyses, opened] = await Promise.all([
    persistence.loadLatestGameAnalyses(analysed.map((game) => game.roomId)),
    attachProfileOpenings(games.filter((game) => game.variant === 'xiangqi')),
  ]);
  const rivalry = buildRivalry({
    players: [playerOf(a), playerOf(b)],
    viewerSide,
    games,
    analyses,
    openings: new Map(opened.map((row) => [row.roomId, row.opening ?? undefined])),
    reviewUrl: (roomId, variant) => crosstableReviewUrl(roomId, variant),
  });
  await attachMomentBoards(rivalry, goAdmitted);
  return rivalry;
}

// A swing or comeback shows the board at its ply (an analysed perfect-
// information game only); the longest game shows its final public board, the
// profile thumbnail's projection, which a hidden variant draws face-down.
async function attachMomentBoards(rivalry: RivalryResponse, goAdmitted: boolean): Promise<void> {
  const midGame = rivalry.moments.filter(
    (moment) => moment.kind !== 'longest' && ANALYSIS_VARIANTS.has(moment.variant),
  );
  const finals = rivalry.moments.filter((moment) => moment.kind === 'longest');
  const [events, finalBoards] = await Promise.all([
    midGame.length > 0
      ? persistence.loadRoomsEvents(midGame.map((moment) => moment.roomId)).catch(() => null)
      : null,
    finals.length > 0
      ? attachProfileBoards(
          finals.map((moment) => ({ roomId: moment.roomId, variant: moment.variant })),
          undefined,
          { goAdmitted },
        )
      : [],
  ]);
  for (const moment of midGame) {
    const log = events?.get(moment.roomId);
    moment.board = log ? boardAtPly(moment.roomId, log, moment.ply) : null;
  }
  for (const moment of finals) {
    moment.board = finalBoards.find((row) => row.roomId === moment.roomId)?.finalBoard ?? null;
  }
}
