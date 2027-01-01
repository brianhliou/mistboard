import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRoomState,
  type ChineseCheckersRules,
  type ChineseCheckersSide,
  chineseCheckersRulesAsServed,
  exportFormatsForVariant,
  officialCorrespondenceDays,
} from '@mistboard/game';
import { loginHrefForCurrentPage } from './auth-redirect.js';
import { chineseCheckersEnabled } from './feature-flags.js';
import { type GameOutcome, gameOutcome, variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { profileTargetFor } from './profile-link.js';
import {
  chineseCheckersAnalysisHref,
  chineseCheckersReviewPosition,
  mountChineseCheckersReview,
} from './review/chinese-checkers-review.js';
import { makeChineseCheckersTreeAdapter } from './review/chinese-checkers-tree-adapter.js';
import {
  computeGameAnalysis,
  fetchCachedGameAnalysis,
  type GameAnalysis,
  requestGameAnalysis,
} from './review/game-analysis.js';
import { gameExportLinks } from './review/game-export-links.js';
import {
  buildReviewMeta,
  type ReviewMetaPlayer,
  reviewOutcomeLine,
} from './review/game-review-meta.js';
import { downloadRow } from './review/underboard-tabs.js';
import { isLikelySignedIn } from './signed-in-state.js';
import { buildNav } from './site-shell.js';
import { readTenantWebClock, type TenantWebClock } from './variant-tenant/clock-projection.js';
import './landing.css';
import './game-route.css';

/** The board's hole count: 49 on the canonical side-7 diamond. */
const HOLES = CHINESE_CHECKERS_HOLE_COUNT;

export type ChineseCheckersPostgameResponse = {
  game: {
    roomId: string;
    variant: typeof CHINESE_CHECKERS_SPEC_ID;
    mode: string;
    result: string;
    termination: string;
    plyCount: number;
    rated: boolean;
    initialMs: number | null;
    incrementMs: number | null;
    startedAt?: string;
    endedAt?: string;
    players?: ReviewMetaPlayer[];
  };
  /** The final position, served once. */
  view: ChineseCheckersPlayerView;
  /** One entry per ply (0 is the start) with the time and the clocks only: a
   *  position is the replay of the timeline's moves, which the review does. */
  history: {
    truth: Array<{
      ply: number;
      at: number;
      clock?: TenantWebClock<ChineseCheckersSide>;
    }>;
  };
  timeline: Array<{
    type: string;
    at: number;
    color?: ChineseCheckersSide;
    move?: ChineseCheckersMove;
  }>;
};

export type ChineseCheckersPostgameModel = {
  /** The rules the game was played under, as served (no deadline on a game
   *  recorded before it). */
  rules: ChineseCheckersRules;
  moves: ChineseCheckersMove[];
  moveTimes: number[];
  moveClocks: Array<{ first: number; second: number }> | undefined;
  outcome: GameOutcome;
  red: ReviewMetaPlayer | undefined;
  blue: ReviewMetaPlayer | undefined;
};

/** Check a record and pull out what the review needs, or throw. Pure, so the
 *  page's stepping can be tested without a DOM: the moves replayed from the
 *  start position must land on the record's final board (the test does that). */
export function chineseCheckersPostgameModel(
  postgame: ChineseCheckersPostgameResponse,
  roomId: string,
): ChineseCheckersPostgameModel {
  const history = postgame.history?.truth;
  if (
    postgame.game?.roomId !== roomId ||
    postgame.game.variant !== CHINESE_CHECKERS_SPEC_ID ||
    postgame.view?.status.type !== 'finished' ||
    postgame.view.board?.length !== HOLES ||
    !Array.isArray(history) ||
    history.length === 0 ||
    !history.every((snapshot, index) => snapshot.ply === index)
  ) {
    throw new Error('invalid chinese checkers recording');
  }
  // Throws on rules the kernel refuses, as on any other bad record.
  const rules = chineseCheckersRulesAsServed(postgame.view.rules);
  const moveEvents = postgame.timeline.filter(
    (entry): entry is typeof entry & { move: ChineseCheckersMove } =>
      entry.type === 'move-played' && entry.move !== undefined,
  );
  if (moveEvents.length !== history.length - 1) {
    throw new Error('invalid chinese checkers mainline');
  }
  let prevAt = postgame.timeline[0]?.at ?? moveEvents[0]?.at ?? 0;
  const moveTimes = moveEvents.map((entry) => {
    const elapsed = Math.max(0, entry.at - prevAt);
    prevAt = entry.at;
    return elapsed;
  });
  const clocks = history.map((snapshot) =>
    readTenantWebClock(snapshot.clock, ['red', 'blue'] as const),
  );
  // A correspondence game (days per move) records a clock too, holding the day
  // allowance; like every other review, draw no clock for it (move-clocks.ts).
  const correspondence =
    officialCorrespondenceDays(postgame.game.initialMs, postgame.game.incrementMs) !== null ||
    clocks.some(
      (clock) =>
        clock !== null && officialCorrespondenceDays(clock.initialMs, clock.incrementMs) !== null,
    );
  const moveClocks =
    !correspondence && clocks.every((clock) => clock !== null)
      ? clocks.map((clock) => ({ first: clock.remainingMs.red, second: clock.remainingMs.blue }))
      : undefined;
  const { result } = postgame.game;
  // The room persists 'red-wins' or 'blue-wins'; the shared helper knows no
  // blue seat, so name the side here.
  const outcome: GameOutcome =
    result === 'red-wins'
      ? { winner: t('setup.red') }
      : result === 'blue-wins'
        ? { winner: t('setup.blue') }
        : gameOutcome(result, CHINESE_CHECKERS_SPEC_ID);
  return {
    rules,
    moves: moveEvents.map((entry) => entry.move),
    moveTimes,
    moveClocks,
    outcome,
    red: postgame.game.players?.find((player) => player.color === 'red'),
    blue: postgame.game.players?.find((player) => player.color === 'blue'),
  };
}

/** A stored analysis checked against the record: one score per position, the
 *  start included, and at least one real score; then derived again with Red as
 *  the first mover. Throws on a series that does not fit the game. */
export function checkedChineseCheckersAnalysis(
  analysis: GameAnalysis,
  moveCount: number,
): GameAnalysis {
  if (analysis.evals.length !== moveCount + 1 || analysis.evals.some((point, i) => point.ply !== i))
    throw new Error('analysis_incomplete');
  if (analysis.evals.every((point) => point.cp === null && point.mate === null))
    throw new Error('analysis_engine_unavailable');
  return computeGameAnalysis(
    { engineId: analysis.engineId, depth: analysis.depth, plies: analysis.evals },
    { firstMover: 'red' },
  );
}

/** "Analyse from here" for a position of the review. On the record it carries the
 *  moves that reached it; off it (an engine line played out, a better line of the
 *  stored analysis) the ply names no recorded move, so it carries the position. */
export function chineseCheckersAnalyseFromHereHref(
  truth: ChineseCheckersRoomState,
  model: { moves: readonly ChineseCheckersMove[]; rules: ChineseCheckersRules },
): string {
  const adapter = makeChineseCheckersTreeAdapter(model.rules);
  const moves = model.moves.slice(0, truth.ply);
  const recorded = moves.reduce(
    (state, move) => adapter.applyMove(state, move),
    adapter.initialTruth(),
  );
  const position = chineseCheckersReviewPosition(truth);
  if (truth.ply === moves.length && chineseCheckersReviewPosition(recorded) === position)
    return chineseCheckersAnalysisHref(moves);
  return `/analysis/chinese-checkers?fen=${encodeURIComponent(position)}`;
}

/** /chinese-checkers/game/:id (#1232). Reached only with the build flag on; the
 *  server's record route answers 404 with its own flag off. */
export async function mountChineseCheckersPostgame(
  root: HTMLElement,
  roomId: string,
): Promise<void> {
  const variant = variantDisplayLabel(CHINESE_CHECKERS_SPEC_ID);
  const message = (title: string, body?: string): void => {
    const main = document.createElement('main');
    main.className = 'game-shell';
    const heading = document.createElement('h1');
    heading.textContent = title;
    main.append(heading);
    if (body) {
      const detail = document.createElement('p');
      detail.textContent = body;
      main.append(detail);
    }
    root.replaceChildren(buildNav(), main);
  };
  root.classList.add('landing-page', 'game-route');
  if (!chineseCheckersEnabled()) {
    message(t('replay.variantUnavailable', { variant }), t('replay.routeNotEnabled'));
    return;
  }
  message(t('replay.loadingGame'));
  try {
    const response = await fetch(`/api/chinese-checkers/games/${encodeURIComponent(roomId)}`);
    if (!response.ok) {
      message(
        t(response.status === 404 ? 'replay.gameNotFound' : 'replay.postgameUnavailable'),
        response.status === 404
          ? t('replay.variantGameUnavailable', { variant })
          : t('replay.postgameServiceUnavailable'),
      );
      return;
    }
    const postgame = (await response.json()) as ChineseCheckersPostgameResponse;
    const model = chineseCheckersPostgameModel(postgame, roomId);
    const status = reviewOutcomeLine(
      model.outcome,
      postgame.game.termination,
      CHINESE_CHECKERS_SPEC_ID,
    );
    const { metaCard, details } = buildReviewMeta({
      gameSpecId: CHINESE_CHECKERS_SPEC_ID,
      variantName: variant,
      game: postgame.game,
      status,
    });
    const signedIn = isLikelySignedIn();
    root.replaceChildren(buildNav());
    const review = mountChineseCheckersReview(root, {
      pageClassName: 'chinese-checkers-review',
      ariaLabel: t('replay.postgameReview'),
      title: variant,
      summary: status,
      metaCard,
      details,
      phoneInfoSheet: true,
      rules: model.rules,
      moves: model.moves,
      moveTimes: model.moveTimes,
      firstMover: 'red',
      moveClocks: model.moveClocks,
      seatLabels: true,
      // Review slots are red then black; Blue sits in the second slot.
      players: { red: model.red?.name, black: model.blue?.name },
      playerProfiles: {
        red: model.red ? profileTargetFor(model.red) : null,
        black: model.blue ? profileTargetFor(model.blue) : null,
      },
      urlPly: true,
      analyseFromHere: (truth) => chineseCheckersAnalyseFromHereHref(truth, model),
      // The stored whole-game analysis; its routes sit behind the same flag.
      // Scores, the chart and move grades on this variant's fitted curve.
      analysis: {
        requestLabel: signedIn
          ? t('replay.requestComputerAnalysis')
          : t('replay.signInToRequestAnalysis'),
        requestHref: signedIn ? undefined : loginHrefForCurrentPage(),
        fetchCached: async (options) => {
          const cached = await fetchCachedGameAnalysis('chinese-checkers', roomId, options);
          return cached ? checkedChineseCheckersAnalysis(cached, model.moves.length) : null;
        },
        run: async (_progress, signal, onStatus) =>
          checkedChineseCheckersAnalysis(
            await requestGameAnalysis('chinese-checkers', roomId, { signal, onStatus }),
            model.moves.length,
          ),
      },
      shareExtra: [
        downloadRow(gameExportLinks(roomId, exportFormatsForVariant(CHINESE_CHECKERS_SPEC_ID))),
      ],
      // "Study" in the review menu: the game becomes a private study chapter
      // from the start position, its moves the mainline. The route and the
      // study API both sit behind the same flag.
      studyExport: {
        variant: CHINESE_CHECKERS_SPEC_ID,
        name:
          model.red?.name && model.blue?.name ? `${model.red.name} vs ${model.blue.name}` : variant,
      },
    });
    const onPageHide = (event: PageTransitionEvent): void => {
      if (event.persisted) return;
      review.destroy();
      window.removeEventListener('pagehide', onPageHide);
    };
    window.addEventListener('pagehide', onPageHide);
  } catch {
    message(t('replay.postgameUnavailable'), t('replay.gameCouldNotBeLoaded'));
  }
}
