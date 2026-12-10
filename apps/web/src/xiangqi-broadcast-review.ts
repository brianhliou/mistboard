// A finished broadcast board on the site's review surface: the same shell an
// archive game gets (engine, advantage chart, the reader's notation, share and
// export, one-click study), with the round's pairings in the left rail so the
// reader can move between boards without leaving. A live board is the same
// shell (#1234), remounted as moves arrive, so the page keeps its shape when
// the result comes in.

import type {
  XiangqiBroadcastPlayerTag,
  XiangqiBroadcastResult,
  XiangqiBroadcastTour,
  XiangqiColor,
  XiangqiMove,
} from '@mistboard/game';
import {
  broadcastRecordsSourceName,
  XIANGQI_SPEC_ID,
  xiangqiBroadcastRoundStart,
} from '@mistboard/game';
import { variantDisplayLabel } from './game-display.js';
import { DEFAULT_STUDY_VARIANT } from './study-catalog.js';
import { broadcastEmbedCode } from './xiangqi-broadcast-embed-code.js';
import {
  type BroadcastPgnInput,
  broadcastGamePgn,
  broadcastPgnFileName,
  pgnDataHref,
} from './xiangqi-broadcast-pgn.js';
import './game-shell.css';
import './live-xiangqi.css';
import './dark-xiangqi-postgame.css';
import './xiangqi-postgame.css';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { barPhotosCredit, playerBarCard } from './players/player-card.js';
import type { ProfileTarget } from './profile-link.js';
import { fetchCachedGameAnalysis } from './review/game-analysis.js';
import { createGameMetaCard } from './review/game-meta-card.js';
import { downloadRow, shareRow } from './review/underboard-tabs.js';
import { buildXiangqiClientAnalysisSource } from './review/xiangqi-client-analysis.js';
import type { XiangqiAnalysisSource } from './review/xiangqi-review.js';
import { mountXiangqiReview } from './review/xiangqi-review.js';
import { buildXiangqiReplayFromMoves } from './review/xiangqi-review-model.js';
import { buildNav } from './site-shell.js';
import { localFederation, localPersonName, localTitle } from './xiangqi-broadcast-names.js';
import {
  broadcastCount,
  broadcastRoundName,
  broadcastName as primary,
} from './xiangqi-broadcast-pages.js';
import { formatEventDateTime } from './xiangqi-broadcast-time.js';

export type BroadcastReviewBoard = {
  id: string;
  tourSlug: string;
  roundId: string;
  boardNumber: number;
  red: XiangqiBroadcastPlayerTag;
  black: XiangqiBroadcastPlayerTag;
  result: XiangqiBroadcastResult;
  sourceUrl?: string;
  /** A record we do not replay (it reads two legal ways); see the schema. */
  recordWithheld?: 'ambiguous';
  details?: { playedAt?: string };
};

export type BroadcastReviewInput = {
  board: BroadcastReviewBoard;
  timeline: Array<{ ply: number; color: XiangqiColor; move: XiangqiMove }>;
  /** Names for the meta card and provenance; the round payload when it loaded. */
  context?: {
    tour: Pick<XiangqiBroadcastTour, 'name' | 'nameEn' | 'deviceCredit'>;
    round: { name: string; nameEn?: string; startsAt?: string };
  } | null;
  /** Each side's player page slug, when the player has one (the board API
   *  resolves them against the player index). */
  playerSlugs?: { red: string | null; black: string | null };
};

export function mountBroadcastBoardReview(
  root: HTMLElement,
  data: BroadcastReviewInput,
  opts: {
    /** The left rail's second group (the review's chat slot): the event's
     *  chat. On a phone it is the Chat sheet. */
    rail?: HTMLElement | null;
    /** Under the game card in the left rail (the review's actions slot): the
     *  round's game list. On a phone it is lent to the Game info sheet. */
    side?: HTMLElement | null;
    context?: BroadcastReviewInput['context'];
    /** Board and moves only, in another page's column: the page around it
     *  already names the event and the result. */
    embedded?: boolean;
    /** A game still being played (#1234): the same shell, with the state
     *  "Live" where the result goes, no stored analysis to fetch, and the
     *  relay's engine panel at the top of the moves box. */
    live?: { railTop?: HTMLElement | null; onPlyChange?(ply: number): void } | null;
  } = {},
): { destroy(): void } {
  const context = opts.context ?? data.context ?? null;
  const live = opts.live ?? null;
  const moves = [...data.timeline].sort((a, b) => a.ply - b.ply).map((entry) => entry.move);
  const replay = buildXiangqiReplayFromMoves(moves, undefined, { record: true });
  const red = playerLabel(data.board.red);
  const black = playerLabel(data.board.black);
  const result = live ? { score: '*', label: t('broadcast.live') } : resultOf(data.board.result);
  const eventName = context ? primary(context.tour) : null;
  const roundName = context ? broadcastRoundName(context.round) : null;
  const playedOn = context ? formatEventDateTime(gameDate(data.board, context)) : null;

  document.title = `${red}${t('broadcast.vs')}${black} · ${eventName ?? 'Mistboard'}`;
  if (!opts.embedded) {
    root.classList.add('landing-page', 'xiangqi-postgame-route', 'xqb-review-route');
  }

  const metaCard = createGameMetaCard({
    markerId: 'xiangqi',
    headline: [eventName ?? t('broadcast.eyebrow')],
    // Lichess's board view names its event as the way back to the boards.
    headlineHref: localizedHref(
      `/broadcast/xiangqi/${encodeURIComponent(
        data.board.tourSlug,
      )}/round/${encodeURIComponent(data.board.roundId)}`,
    ),
    variantName: variantDisplayLabel(XIANGQI_SPEC_ID),
    subline: [roundName, t('broadcast.boardNumber', { n: data.board.boardNumber }), playedOn]
      .filter(Boolean)
      .join(' · '),
    // The players are named in the strips above and below the board, the way
    // lichess seats a broadcast game; the card keeps the event and the result.
    status: result.label,
  });
  const slugs = data.playerSlugs;
  const profileFor = (slug: string | null | undefined): ProfileTarget | null =>
    slug ? { kind: 'player', slug } : null;

  // The game as PGN for a creator's own tools (#454), beside the JSON.
  const pgnInput: BroadcastPgnInput = {
    boardId: data.board.id,
    red: data.board.red,
    black: data.board.black,
    result: data.board.result,
    moves: [...data.timeline].sort((a, b) => a.ply - b.ply).map((entry) => entry.move),
    tour: context?.tour ?? null,
    round: context?.round ?? null,
    ...(data.board.details?.playedAt ? { playedAt: data.board.details.playedAt } : {}),
    origin: window.location.origin,
  };
  if (opts.embedded) root.replaceChildren();
  else root.replaceChildren(buildNav());
  const review = mountXiangqiReview(root, {
    embedded: opts.embedded,
    pageClassName: 'xiangqi-review',
    ariaLabel: t('broadcast.boardAriaLabel'),
    title: `${red}${t('broadcast.vs')}${black}`,
    summary: `${result.label} · ${broadcastCount(replay.maxPly, 'ply')}`,
    boardAriaLabel: t('broadcast.boardAriaLabel'),
    ...(opts.embedded ? {} : { metaCard: metaCard.el }),
    ...(opts.rail && !opts.embedded ? { details: opts.rail } : {}),
    ...(opts.side && !opts.embedded ? { actions: opts.side } : {}),
    ...(live?.railTop ? { railTop: live.railTop } : {}),
    ...(live?.onPlyChange ? { onPlyChange: live.onPlyChange } : {}),
    provenance: provenance(data, context),
    moves,
    record: true,
    players: { red, black },
    seatLabels: true,
    playerProfiles: { red: profileFor(slugs?.red), black: profileFor(slugs?.black) },
    seatCards: {
      red: playerBarCard(data.board.red, slugs?.red),
      black: playerBarCard(data.board.black, slugs?.black),
      credit: barPhotosCredit([slugs?.red, slugs?.black]),
    },
    seatDetails: { red: teamOf(data.board.red), black: teamOf(data.board.black) },
    // A game in progress has no result for the strips to stamp.
    ...(live ? {} : { result }),
    // A link can name a move (?ply=34), for a creator's video description.
    urlPly: true,
    shareExtra: [
      downloadRow([
        {
          text: 'PGN',
          href: pgnDataHref(broadcastGamePgn(pgnInput)),
          filename: broadcastPgnFileName(pgnInput),
        },
        exportLink(data.board.id),
      ]),
      embedRow(data.board.id, `${red}${t('broadcast.vs')}${black} · Mistboard`),
    ],
    studyExport: {
      variant: DEFAULT_STUDY_VARIANT,
      name: eventName
        ? `${red}${t('broadcast.vs')}${black} (${eventName})`
        : `${red}${t('broadcast.vs')}${black}`,
      label: t('review.newStudyFromGame'),
    },
    // The server analyses every finished broadcast game once and stores it
    // (xiangqi-broadcast-analysis.ts), so the review opens with the chart and
    // the move marks already there, as a site game's does. Until the sweep
    // reaches a game, the button runs the same sweep in the reader's browser.
    // A live game is analysed once it ends; until then the relay's engine
    // panel reads the position at the head.
    analysis: live ? null : broadcastAnalysisSource(data.board.id, replay),
  });
  if (moves.length === 0 && !live) markNoRecord(root);
  return review;
}

/**
 * A finished game whose source record we do not replay (`recordWithheld`):
 * the players, the result, why, and the source page, with no board. A board
 * here would be the start position standing in for a game that was played.
 */
export function mountBroadcastHeldBoard(
  root: HTMLElement,
  data: Pick<BroadcastReviewInput, 'board' | 'context'>,
  opts: { context?: BroadcastReviewInput['context']; embedded?: boolean } = {},
): void {
  const context = opts.context ?? data.context ?? null;
  const red = playerLabel(data.board.red);
  const black = playerLabel(data.board.black);
  const result = resultOf(data.board.result);
  const eventName = context ? primary(context.tour) : null;
  document.title = `${red}${t('broadcast.vs')}${black} · ${eventName ?? 'Mistboard'}`;

  const view = document.createElement('section');
  view.className = 'xqb-held';
  const title = document.createElement('h1');
  title.className = 'xqb-held-title';
  title.textContent = `${red}${t('broadcast.vs')}${black}`;
  const seats = document.createElement('div');
  seats.className = 'xqb-held-seats';
  const [redScore = '', blackScore = ''] =
    data.board.result === '1/2-1/2' ? ['½', '½'] : result.score.split('-');
  for (const [side, player, score] of [
    ['red', data.board.red, redScore],
    ['black', data.board.black, blackScore],
  ] as const) {
    const seat = document.createElement('p');
    seat.className = `xqb-held-seat xqb-held-seat-${side}`;
    const name = document.createElement('span');
    name.className = 'xqb-held-name';
    name.textContent = playerLabel(player);
    const team = teamOf(player);
    if (team) {
      const muted = document.createElement('span');
      muted.className = 'xqb-held-team';
      muted.textContent = team;
      name.append(' ', muted);
    }
    const points = document.createElement('span');
    points.className = 'xqb-held-score';
    points.textContent = score;
    seat.append(name, points);
    seats.append(seat);
  }
  const status = document.createElement('p');
  status.className = 'xqb-held-result';
  status.textContent = result.label;
  view.append(title, seats, status, heldRecordNote(data.board.sourceUrl));
  view.append(provenance({ board: data.board, timeline: [] }, context));
  if (opts.embedded) root.replaceChildren(view);
  else root.replaceChildren(buildNav(), view);
}

/** "The source record of this game can be read two ways, so it isn't
 *  replayed.", the source record linking the game's page at the source. */
export function heldRecordNote(sourceUrl: string | undefined): HTMLElement {
  const note = document.createElement('p');
  note.className = 'xqb-held-note';
  const [before = '', after = ''] = t('broadcast.recordAmbiguous').split('{source}');
  const label = t('broadcast.recordAmbiguousSource');
  let source: Node = document.createTextNode(label);
  if (sourceUrl) {
    const link = document.createElement('a');
    link.href = sourceUrl;
    link.rel = 'noreferrer';
    link.textContent = label;
    source = link;
  }
  note.append(before, source, after);
  return note;
}

/**
 * A finished game the source published with its result and no moves: the
 * board view says so over the start position, as its card in the round grid
 * does, so the empty board does not read as a page that failed to load.
 */
function markNoRecord(root: HTMLElement): void {
  const wrap = root.querySelector<HTMLElement>('.review-board-host');
  if (!wrap) return;
  wrap.classList.add('xqb-review-no-record');
  const stamp = document.createElement('p');
  stamp.className = 'xqb-review-no-record-label';
  stamp.textContent = t('broadcast.noRecord');
  stamp.title = t('broadcast.resultOnlyHint');
  wrap.append(stamp);
}

function broadcastAnalysisSource(
  boardId: string,
  replay: ReturnType<typeof buildXiangqiReplayFromMoves>,
): XiangqiAnalysisSource | null {
  const local = buildXiangqiClientAnalysisSource(replay);
  if (!local) return null;
  return {
    ...local,
    fetchCached: () => fetchCachedGameAnalysis('xiangqi-broadcasts', boardId),
  };
}

// A game's date is its own when the record states one; the round's seed is
// a guess (the 2026 league's seeds ran up to two days late).
function gameDate(
  board: BroadcastReviewBoard,
  context: NonNullable<BroadcastReviewInput['context']>,
): string | undefined {
  return xiangqiBroadcastRoundStart([board.details?.playedAt], context.round.startsAt);
}

function provenance(
  data: BroadcastReviewInput,
  context: BroadcastReviewInput['context'],
): HTMLElement {
  const details = document.createElement('dl');
  details.className = 'review-provenance';
  if (context) {
    addDetail(details, t('broadcast.event'), primary(context.tour));
    addDetail(details, t('broadcast.round'), broadcastRoundName(context.round));
    const date = formatEventDateTime(gameDate(data.board, context));
    if (date) addDetail(details, t('broadcast.date'), date);
  }
  addDetail(details, t('broadcast.board'), String(data.board.boardNumber));
  addDetail(details, t('setup.red'), playerLine(data.board.red));
  addDetail(details, t('setup.black'), playerLine(data.board.black));
  const device = context?.tour.deviceCredit;
  const sourceUrl = device?.url ?? data.board.sourceUrl;
  if (sourceUrl) {
    const dt = document.createElement('dt');
    dt.textContent = t('broadcast.source');
    const dd = document.createElement('dd');
    const link = document.createElement('a');
    link.href = sourceUrl;
    link.rel = 'noreferrer';
    // A recording device (#1107) or a named database (XQBase on
    // vietnamchess.vn) is credited by name.
    link.textContent =
      device?.name ?? broadcastRecordsSourceName(sourceUrl) ?? hostOf(sourceUrl) ?? sourceUrl;
    dd.append(link);
    details.append(dt, dd);
  }
  return details;
}

function addDetail(details: HTMLElement, label: string, value: string): void {
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  dd.textContent = value;
  details.append(dt, dd);
}

/** The player's team, for the strip's muted line. */
function teamOf(player: XiangqiBroadcastPlayerTag): string | undefined {
  return localFederation(player);
}

function playerLabel(player: XiangqiBroadcastPlayerTag): string {
  const name = localPersonName(player);
  return player.title ? `${localTitle(player.title)} ${name}` : name;
}

function playerLine(player: XiangqiBroadcastPlayerTag): string {
  const team = teamOf(player);
  return [playerLabel(player), team ? `· ${team}` : null].filter(Boolean).join(' ');
}

function resultOf(result: XiangqiBroadcastResult): { score: string; label: string } {
  if (result === '1-0') return { score: '1-0', label: t('broadcast.redWins') };
  if (result === '0-1') return { score: '0-1', label: t('broadcast.blackWins') };
  if (result === '1/2-1/2') return { score: '½-½', label: t('broadcast.draw') };
  return { score: '*', label: t('broadcast.inProgress') };
}

function hostOf(href: string): string | null {
  try {
    return new URL(href).host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** The game's iframe code, for a creator's own page (#454). */
function embedRow(boardId: string, title: string): HTMLElement {
  const code = document.createElement('textarea');
  code.value = broadcastEmbedCode(boardId, title, window.location.origin);
  code.rows = 2;
  // Dressed like the Moves field above it: the row is built outside the tab.
  code.className = 'review-share__field review-share__field--moves';
  code.readOnly = true;
  return shareRow(t('underboard.embed'), code);
}

function exportLink(boardId: string): { text: string; href: string; filename: string } {
  return {
    text: 'JSON',
    href: `/api/xiangqi/broadcasts/boards/${encodeURIComponent(boardId)}/export`,
    filename: `mistboard-broadcast-${boardId}.json`,
  };
}
