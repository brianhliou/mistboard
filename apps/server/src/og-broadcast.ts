// Share cards for the xiangqi broadcast pages (issue #454): a game link posted
// in a Discord, a forum or under a video previews as that game's position with
// both players' English names, and an event or round link previews as one of
// its games. The card is the same board card a site game gets
// (og-card-board.ts); the page meta rides the same slot as the tenant games'
// (server-static-pages.ts, liveGameMeta).

import type { ServerResponse } from 'node:http';
import {
  applyXiangqiRecordMove,
  createInitialXiangqiState,
  isStandardXiangqiLegalMove,
  standardXiangqiFen,
  type XiangqiBroadcastPlayerTag,
  type XiangqiMove,
} from '@mistboard/game';
import { loadCardArt, renderBoardCard } from './og-card-board.js';
import type { TenantGamePageMeta } from './og-game-tenant.js';
import { resolvePositionOg } from './og-position.js';
import { createPngCache, redirectToDefault, svgToPng, writePng } from './og-raster.js';
import * as persistence from './persistence.js';
import { EVENT_NAME_STEPS, fitTitle } from './seo-title-fit.js';

// v3 (2026-10-15): the piece look of 2026-10-14: one dark ring on both sides, pieces at 98% of the point gap (banqi 92%), no shadow, full-size face-down backs, Jungle rounded squares.
// v4 (2026-10-15): the international pieces with smooth edges, one line width on the straight figures.
export const BROADCAST_OG_IMAGE_VERSION = 6;

const cache = createPngCache(64);

type Named = { name: string; nameEn?: string };

function english(entity: Named): string {
  return entity.nameEn?.trim() || entity.name;
}

/** "<event> | Mistboard broadcast", held to the title ceiling (#1351): it
 *  first loses " broadcast", then the parts of the event name a title can
 *  spare, then is cut at a word. */
export function broadcastTourTitle(tour: Named): string {
  return fitTitle(
    english(tour),
    [(name) => `${name} | Mistboard broadcast`, (name) => `${name} | Mistboard`],
    EVENT_NAME_STEPS,
  );
}

/** "Round N · <event> | Mistboard", the event name shortened the same way. */
export function broadcastRoundTitle(round: Named, tour: Named): string {
  const roundName = english(round);
  return fitTitle(
    english(tour),
    [(name) => `${roundName} · ${name} | Mistboard`],
    EVENT_NAME_STEPS,
  );
}

/** "Red vs Black · Round N · <event> | Mistboard"; a long one drops the
 *  event, then the round. */
export function broadcastBoardTitle(
  board: { red: Named; black: Named },
  round: Named | null | undefined,
  tour: Named | null | undefined,
): string {
  const where = [round ? english(round) : null, tour ? english(tour) : null].filter(
    (part): part is string => !!part,
  );
  const frames = [where, where.slice(0, 1), []].map(
    (parts) => (name: string) =>
      `${name}${parts.length > 0 ? ` · ${parts.join(' · ')}` : ''} | Mistboard`,
  );
  return fitTitle(`${english(board.red)} vs ${english(board.black)}`, frames);
}

/** The position after the last legal move in the source record. */
export function broadcastFinalFen(moves: readonly XiangqiMove[]): string {
  let state = createInitialXiangqiState('broadcast-og');
  for (const move of moves) {
    if (state.status.type !== 'playing' || !isStandardXiangqiLegalMove(state, move)) break;
    state = applyXiangqiRecordMove(state, move);
  }
  return standardXiangqiFen(state);
}

function seatScore(result: string, seat: 'red' | 'black'): string | undefined {
  if (result === '1-0') return seat === 'red' ? '1' : '0';
  if (result === '0-1') return seat === 'red' ? '0' : '1';
  if (result === '1/2-1/2') return '½';
  return undefined;
}

export function broadcastOutcome(board: {
  red: XiangqiBroadcastPlayerTag;
  black: XiangqiBroadcastPlayerTag;
  result: string;
  moves: readonly unknown[];
}): string {
  // A result the source published without the game's moves.
  if (board.moves.length === 0) {
    if (board.result === '1-0')
      return `${english(board.red)} beat ${english(board.black)} with Red`;
    if (board.result === '0-1')
      return `${english(board.black)} beat ${english(board.red)} with Black`;
    if (board.result === '1/2-1/2') return 'Drawn';
    return 'Not played yet';
  }
  const moves = Math.max(1, Math.ceil(board.moves.length / 2));
  const count = `${moves} ${moves === 1 ? 'move' : 'moves'}`;
  if (board.result === '1-0') return `${english(board.red)} won with Red in ${count}`;
  if (board.result === '0-1') return `${english(board.black)} won with Black in ${count}`;
  if (board.result === '1/2-1/2') return `Drawn in ${count}`;
  return `In play, ${count} so far`;
}

/** A board page's share description: the game, where it was played, the
 *  outcome, then what the page holds. The players, round and event lead
 *  because an outcome alone ("Drawn", "Not played yet") read the same on
 *  every board of an event, and Bing filed them as duplicates (#1440). */
export function broadcastBoardDescription(
  board: Parameters<typeof broadcastOutcome>[0] & { recordWithheld?: string },
  round?: Named | null,
  tour?: Named | null,
): string {
  const where = [round, tour].flatMap((part) => (part ? [english(part)] : [])).join(', ');
  const game = `${english(board.red)} vs ${english(board.black)}${where ? `, ${where}` : ''}.`;
  const outcome = `${game} ${broadcastOutcome(board)}.`;
  if (board.recordWithheld) {
    return `${outcome} The source record of this game can be read two ways, so it isn't replayed. Every round in English, on Mistboard.`;
  }
  return board.moves.length > 0
    ? `${outcome} Replay it move by move with an engine eval, in English, on Mistboard.`
    : `${outcome} The result is in; the moves are not published. Every round in English, on Mistboard.`;
}

/** A round page's share description: the round, its event and day, then what
 *  the page holds. Without the event, "Round 3" of every event read alike. */
export function broadcastRoundDescription(
  round: Named & { startsAt?: string },
  tour: Named,
  games: number,
): string {
  const day = eventDateRange(round.startsAt);
  return `${english(round)} of ${english(tour)}${day ? `, ${day}` : ''}: ${games} ${
    games === 1 ? 'game' : 'games'
  } in English, with an engine eval on every board and the standings, on Mistboard.`;
}

/** "2-8 Oct 2026", "30 Sep - 2 Oct 2026", or one day; null without a start. */
export function eventDateRange(startsAt?: string, endsAt?: string): string | null {
  // The event's own calendar day: the stored instants carry its offset
  // (2026-10-02T00:00:00+08:00), so the date is read off the string, not
  // converted to the server's zone.
  const day = (iso?: string) => {
    const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? { y: Number(m[1]), mo: Number(m[2]) - 1, d: Number(m[3]) } : null;
  };
  const start = day(startsAt);
  if (!start) return null;
  const end = day(endsAt) ?? start;
  const month = (mo: number) =>
    ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][mo]!;
  if (start.y === end.y && start.mo === end.mo && start.d === end.d) {
    return `${start.d} ${month(start.mo)} ${start.y}`;
  }
  if (start.y === end.y && start.mo === end.mo) {
    return `${start.d}-${end.d} ${month(start.mo)} ${start.y}`;
  }
  if (start.y === end.y)
    return `${start.d} ${month(start.mo)} - ${end.d} ${month(end.mo)} ${end.y}`;
  return `${start.d} ${month(start.mo)} ${start.y} - ${end.d} ${month(end.mo)} ${end.y}`;
}

/** The site's own card, for an event with no game to show yet. */
export const BROADCAST_FALLBACK_IMAGE_PATH = '/og-image.png?v=11';

/** Meta for an event page before any of its games has moves: the event's
 *  name, its dates and place, the site card. Without it a link shared before
 *  round 1 previewed as the homepage. */
export function broadcastEventFallbackMeta(
  tour: Named & { location?: string; startsAt?: string; endsAt?: string },
  pathname: string,
  round?: Named | null,
): TenantGamePageMeta {
  const when = [eventDateRange(tour.startsAt, tour.endsAt), tour.location?.trim() || null]
    .filter(Boolean)
    .join(', ');
  const title = round ? broadcastRoundTitle(round, tour) : broadcastTourTitle(tour);
  // A round names itself first, so the rounds of one event stay apart.
  const name = round ? `${english(round)} of ${english(tour)}` : english(tour);
  return {
    title,
    description: `${name}${when ? `, ${when}` : ''}. Follow every round in English with results, standings and engine evals, on Mistboard.`,
    urlPath: pathname,
    imagePath: BROADCAST_FALLBACK_IMAGE_PATH,
  };
}

const BOARD_ROUTE = /^\/broadcast\/xiangqi\/board\/([^/]+)$/;
const ROUND_ROUTE = /^\/broadcast\/xiangqi\/([^/]+)\/round\/([^/]+)$/;
const TOUR_ROUTE = /^\/broadcast\/xiangqi\/([^/]+)$/;
// The section's own pages, which the tour route would read as tour slugs.
const SECTION_PAGES = new Set(['board', 'calendar', 'about', 'ops']);

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

// The image is served immutable for a year, so the URL names the position:
// the move count changes as a live game moves, and so does the card's URL.
function imagePath(boardId: string, plies: number): string {
  return `/og/broadcast/board/${encodeURIComponent(boardId)}.png?v=${BROADCAST_OG_IMAGE_VERSION}&p=${plies}`;
}

/** A game page's share meta from the board, round and event already read:
 *  the crawler page (broadcast-pages.ts) builds it from its own reads rather
 *  than reading the three rows a second time. */
export function broadcastBoardShareMeta(
  board: Parameters<typeof broadcastBoardDescription>[0] & {
    id: string;
    red: Named;
    black: Named;
    moves: readonly unknown[];
  },
  round: Named | null | undefined,
  tour: Named | null | undefined,
): { title: string; description: string; imagePath: string } {
  return {
    title: broadcastBoardTitle(board, round, tour),
    description: broadcastBoardDescription(board, round, tour),
    imagePath: imagePath(board.id, board.moves.length),
  };
}

/** Meta for a broadcast game, round or event page, or null when the path is
 *  not one or names nothing stored. */
export async function broadcastPageMeta(pathname: string): Promise<TenantGamePageMeta | null> {
  const boardMatch = BOARD_ROUTE.exec(pathname);
  if (boardMatch) {
    const boardId = decode(boardMatch[1]!);
    const board = boardId ? await persistence.getXiangqiBroadcastBoard(boardId) : null;
    if (!board) return null;
    const tour = await persistence.getXiangqiBroadcastTour(board.tourSlug);
    const rounds = tour ? await persistence.listXiangqiBroadcastRounds(tour.slug) : [];
    const round = rounds.find((entry) => entry.id === board.roundId);
    return { ...broadcastBoardShareMeta(board, round, tour), urlPath: pathname };
  }
  const roundMatch = ROUND_ROUTE.exec(pathname);
  const tourMatch = roundMatch ? null : TOUR_ROUTE.exec(pathname);
  const slug = decode((roundMatch ?? tourMatch)?.[1] ?? '');
  if (!slug || (tourMatch && SECTION_PAGES.has(slug))) return null;
  const tour = await persistence.getXiangqiBroadcastTour(slug);
  if (!tour) return null;
  const rounds = await persistence.listXiangqiBroadcastRounds(tour.slug);
  const roundId = roundMatch ? decode(roundMatch[2]!) : null;
  // A round link previews one of its games; an event link, a game from its
  // latest round that has one.
  const ordered = roundId ? rounds.filter((entry) => entry.id === roundId) : [...rounds].reverse();
  if (roundId && ordered.length === 0) return null;
  for (const round of ordered) {
    const boards = await persistence.listXiangqiBroadcastBoards(round.id);
    const shown = boards.find((board) => board.moves.length > 0);
    if (!shown && roundId) break;
    if (!shown) continue;
    return {
      title: roundId ? broadcastRoundTitle(round, tour) : broadcastTourTitle(tour),
      description: roundId
        ? broadcastRoundDescription(round, tour, boards.length)
        : `Every game of ${english(tour)} in English, with engine evals, results and standings, on Mistboard.`,
      urlPath: pathname,
      imagePath: imagePath(shown.id, shown.moves.length),
    };
  }
  return broadcastEventFallbackMeta(tour, pathname, roundId ? (ordered[0] ?? null) : null);
}

/** /og/broadcast/board/:id.png: the game's final position, the two players
 *  at their back ranks, the event under them. */
export async function serveBroadcastBoardOgImage(
  boardId: string,
  response: ServerResponse,
  staticDir?: string,
): Promise<void> {
  const board = await persistence.getXiangqiBroadcastBoard(boardId);
  const key = `broadcast-board:v${BROADCAST_OG_IMAGE_VERSION}:${boardId}:${board?.moves.length ?? 0}`;
  const cached = cache.get(key);
  if (cached) {
    writePng(response, cached, 'HIT');
    return;
  }
  const resolved = board ? resolvePositionOg('xiangqi', broadcastFinalFen(board.moves)) : null;
  if (!board || !resolved) {
    redirectToDefault(response);
    return;
  }
  const tour = await persistence.getXiangqiBroadcastTour(board.tourSlug);
  const art = staticDir ? await loadCardArt(staticDir) : new Map();
  const redScore = seatScore(board.result, 'red');
  const blackScore = seatScore(board.result, 'black');
  const svg = renderBoardCard(resolved.board, art, {
    players: {
      top: {
        name: english(board.black),
        ink: 'black',
        ...(blackScore ? { score: blackScore } : {}),
      },
      bottom: { name: english(board.red), ink: 'red', ...(redScore ? { score: redScore } : {}) },
      variant: tour ? english(tour) : 'Xiangqi broadcast',
    },
  });
  const png = await svgToPng(svg);
  cache.set(key, png);
  writePng(response, png, 'MISS');
}
