import {
  CHINESE_CHECKERS_HOLE_COUNT,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersSide,
  exportFormatsForVariant,
} from '@mistboard/game';
import { chineseCheckersEnabled } from './feature-flags.js';
import { type GameOutcome, gameOutcome, variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { profileTargetFor } from './profile-link.js';
import {
  chineseCheckersAnalysisHref,
  mountChineseCheckersReview,
} from './review/chinese-checkers-review.js';
import { gameExportLinks } from './review/game-export-links.js';
import {
  buildReviewMeta,
  type ReviewMetaPlayer,
  reviewOutcomeLine,
} from './review/game-review-meta.js';
import { downloadRow } from './review/underboard-tabs.js';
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
  const moveClocks = clocks.every((clock) => clock !== null)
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
    moves: moveEvents.map((entry) => entry.move),
    moveTimes,
    moveClocks,
    outcome,
    red: postgame.game.players?.find((player) => player.color === 'red'),
    blue: postgame.game.players?.find((player) => player.color === 'blue'),
  };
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
    root.replaceChildren(buildNav());
    const review = mountChineseCheckersReview(root, {
      pageClassName: 'chinese-checkers-review',
      ariaLabel: t('replay.postgameReview'),
      title: variant,
      summary: status,
      metaCard,
      details,
      phoneInfoSheet: true,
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
      // The review steps the record only, so a node's ply indexes the mainline.
      analyseFromHere: (truth) => chineseCheckersAnalysisHref(model.moves.slice(0, truth.ply)),
      // No stored analysis for this variant yet; the analysis board has the engine.
      analysis: null,
      shareExtra: [
        downloadRow(gameExportLinks(roomId, exportFormatsForVariant(CHINESE_CHECKERS_SPEC_ID))),
      ],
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
