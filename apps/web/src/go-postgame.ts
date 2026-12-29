import {
  exportFormatsForVariant,
  formatGoPoint,
  GO_SPEC_ID,
  type GoColor,
  type GoMove,
  type GoMoveRecord,
  type GoScore,
} from '@mistboard/game';
import { loadCachedCurrentUser } from './account-nav.js';
import { loginHrefForCurrentPage } from './auth-redirect.js';
import { gameOutcome, variantDisplayLabel } from './game-display.js';
import { goOffered } from './go-access.js';
import { goCardResult } from './go-result.js';
import { t } from './i18n/catalog.js';
import { currentLocale } from './i18n/locale.js';
import { profileTargetFor } from './profile-link.js';
import {
  computeGameAnalysis,
  fetchCachedGameAnalysis,
  type GameAnalysis,
  requestGameAnalysis,
} from './review/game-analysis.js';
import { gameExportLinks, gameImageLink } from './review/game-export-links.js';
import {
  buildReviewMeta,
  type ReviewMetaPlayer,
  reviewOutcomeLine,
} from './review/game-review-meta.js';
import { goAnalysisHref, mountGoReview } from './review/go-review.js';
import { retroSideForViewer } from './review/retro-side.js';
import { downloadRow } from './review/underboard-tabs.js';
import { isLikelySignedIn } from './signed-in-state.js';
import { buildNav } from './site-shell.js';
import { readTenantWebClock, type TenantWebClock } from './variant-tenant/clock-projection.js';
import './landing.css';
import './game-route.css';

/** GET /api/go/games/:id (apps/server/src/routes/go-games.ts). */
export type GoPostgameResponse = {
  game: {
    roomId: string;
    variant: typeof GO_SPEC_ID;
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
  state: {
    status: { type: string };
    moveNumber: number;
    timeControl?: { initialMs: number; incrementMs: number };
  };
  go: {
    size: 9 | 13 | 19;
    komi: number;
    moves: GoMoveRecord[];
    reason: 'score' | 'timeout' | 'resignation' | 'abandonment';
    winner: GoColor | null;
    /** The accepted dead stones and count; set only when the game was scored. */
    dead: number[] | null;
    score: Pick<GoScore, 'black' | 'white' | 'neutral' | 'komi' | 'winner' | 'margin'> | null;
  };
  history: {
    truth: Array<{ ply: number; at: number; clock?: TenantWebClock<GoColor> }>;
  };
  timeline: Array<{ type: string; at: number; color?: GoColor; move?: GoMoveRecord; ply?: number }>;
};

function isGoMoveRecord(move: unknown, size: number): move is GoMoveRecord {
  if (!move || typeof move !== 'object') return false;
  const { type, point, color } = move as Record<string, unknown>;
  if (color !== 'black' && color !== 'white') return false;
  if (type === 'pass') return true;
  return (
    type === 'place' &&
    typeof point === 'number' &&
    Number.isInteger(point) &&
    point >= 0 &&
    point < size * size
  );
}

export async function mountGoPostgame(root: HTMLElement, roomId: string): Promise<void> {
  const variant = variantDisplayLabel(GO_SPEC_ID);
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
  // The admin hint only keeps the fetch off for a visitor the server would
  // refuse; the server's 404 is the gate, and it reads the same as a missing game.
  if (!goOffered()) {
    message(t('replay.gameNotFound'), t('replay.variantGameUnavailable', { variant }));
    return;
  }
  message(t('replay.loadingGame'));
  try {
    // Who is reading decides whose mistakes Learn opens on; never a reason to fail.
    const viewerLoad = loadCachedCurrentUser().catch(() => null);
    const response = await fetch(`/api/go/games/${encodeURIComponent(roomId)}`);
    if (!response.ok) {
      message(
        t(response.status === 404 ? 'replay.gameNotFound' : 'replay.postgameUnavailable'),
        response.status === 404
          ? t('replay.variantGameUnavailable', { variant })
          : t('replay.postgameServiceUnavailable'),
      );
      return;
    }
    const postgame = (await response.json()) as GoPostgameResponse;
    const history = postgame.history?.truth;
    const go = postgame.go;
    if (
      postgame.game?.roomId !== roomId ||
      postgame.game.variant !== GO_SPEC_ID ||
      postgame.state?.status?.type !== 'finished' ||
      go?.size !== 9 ||
      !Array.isArray(go.moves) ||
      !go.moves.every((move) => isGoMoveRecord(move, go.size)) ||
      !Array.isArray(history) ||
      history.length !== go.moves.length + 1 ||
      !history.every((snapshot, index) => snapshot.ply === index)
    ) {
      throw new Error('invalid go recording');
    }
    const lastPly = go.moves.length;
    const moves: GoMove[] = go.moves.map((move) =>
      move.type === 'pass' ? { type: 'pass' } : { type: 'place', point: move.point },
    );
    // A scored game reads as the room's card ("White wins by 38.5 · 63.5 to
    // 25", the komi working as its hover text); any other ending reads as the
    // recorded result, with no count. A tie at whole-number komi (jigo) is
    // scored too: "Draw · 41 to 41".
    const scored =
      go.reason === 'score' && go.score ? goCardResult(go.score.winner, go.score) : null;
    const status =
      scored?.line ??
      reviewOutcomeLine(
        gameOutcome(postgame.game.result, GO_SPEC_ID),
        postgame.game.termination,
        GO_SPEC_ID,
      );
    const { metaCard, details } = buildReviewMeta({
      gameSpecId: GO_SPEC_ID,
      variantName: variant,
      game: postgame.game,
      status,
      statusTitle: scored?.title ?? null,
      statusDetail: scored?.detail ?? null,
    });
    const black = postgame.game.players?.find((player) => player.color === 'black');
    const white = postgame.game.players?.find((player) => player.color === 'white');
    const moveEvents = postgame.timeline.filter((entry) => entry.type === 'move-played');
    let prevAt = history[0]!.at;
    const moveTimes = moveEvents.map((entry) => {
      const elapsed = Math.max(0, entry.at - prevAt);
      prevAt = entry.at;
      return elapsed;
    });
    // The room's own clocks after each ply, resignation and timeout included.
    const recordedClocks = history.map((snapshot) =>
      readTenantWebClock(snapshot.clock, ['black', 'white'] as const),
    );
    const moveClocks = recordedClocks.every((clock) => clock !== null)
      ? recordedClocks.map((clock) => ({
          first: clock.remainingMs.black,
          second: clock.remainingMs.white,
        }))
      : undefined;
    const checkedAnalysis = (analysis: GameAnalysis): GameAnalysis => {
      if (
        analysis.evals.length !== lastPly + 1 ||
        analysis.evals.some((point, i) => point.ply !== i)
      )
        throw new Error('analysis_incomplete');
      if (analysis.evals.every((point) => point.cp === null && point.mate === null))
        throw new Error('analysis_engine_unavailable');
      return computeGameAnalysis(
        { engineId: analysis.engineId, depth: analysis.depth, plies: analysis.evals },
        { firstMover: 'red' },
      );
    };
    const viewer = await viewerLoad;
    const signedIn = isLikelySignedIn();
    root.replaceChildren(buildNav());
    const review = mountGoReview(root, {
      // Open information: every reader may review either side's mistakes, starting
      // from their own seat when they played.
      retroSide: retroSideForViewer(postgame.game.players, viewer, 'black', 'white'),
      retroBothSides: true,
      pageClassName: 'go-review',
      ariaLabel: t('replay.postgameReview'),
      title: variant,
      summary: status,
      metaCard,
      details,
      phoneInfoSheet: true,
      moves,
      moveTimes,
      moveClocks,
      seatLabels: true,
      players: { red: black?.name, black: white?.name },
      playerProfiles: {
        red: black ? profileTargetFor(black) : null,
        black: white ? profileTargetFor(white) : null,
      },
      urlPly: true,
      // The analysis board at the position on screen, its engine included.
      analyseFromHere: goAnalysisHref,
      // The final position shows the dead stones both players accepted, and
      // only when the game was scored; a resignation or timeout has no count.
      dead: go.dead ?? [],
      // The game's own komi: 7 from 2026-12-09, 7.5 for a game recorded before.
      komi: go.komi,
      countAt: go.reason === 'score' && go.dead ? lastPly : 'none',
      // SGF, JSON and the board card, each behind the same kill switch as this
      // page (go-http.ts).
      shareExtra: [
        downloadRow([
          ...gameExportLinks(roomId, exportFormatsForVariant(GO_SPEC_ID)),
          // The card's result line and name follow the page's language.
          gameImageLink(roomId, currentLocale()),
        ]),
      ],
      // KataGo in the browser, off until the reader turns it on.
      localAnalysis: true,
      // The whole game is analysed by the server's KataGo, on request.
      analysis: {
        requestLabel: signedIn
          ? t('replay.requestComputerAnalysis')
          : t('replay.signInToRequestAnalysis'),
        requestHref: signedIn ? undefined : loginHrefForCurrentPage(),
        fetchCached: async (options) => {
          const cached = await fetchCachedGameAnalysis('go', roomId, options);
          return cached ? checkedAnalysis(cached) : null;
        },
        run: async (_progress, signal, onStatus) =>
          checkedAnalysis(await requestGameAnalysis('go', roomId, { signal, onStatus })),
      },
      // "Add to study": the game becomes a private study chapter from the empty
      // board at the game's komi, its moves the mainline. A scored game's dead
      // stones go with it as the chapter's `dead` tag, so the study shows the
      // same count.
      studyExport: {
        variant: GO_SPEC_ID,
        name: black?.name && white?.name ? `${black.name} vs ${white.name}` : variant,
        ...(go.reason === 'score' && go.dead?.length
          ? { tags: { dead: go.dead.map((point) => formatGoPoint(point, go.size)).join(' ') } }
          : {}),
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
