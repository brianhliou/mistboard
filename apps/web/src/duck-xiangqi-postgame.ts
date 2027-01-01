import type {
  DuckXiangqiColor,
  DuckXiangqiGameStatus,
  DuckXiangqiPlayerView,
  DuckXiangqiTurn,
} from '@mistboard/game';
import { DUCK_XIANGQI_SPEC_ID } from '@mistboard/game';
// The board stylesheets (live-xiangqi.css, then duck-xiangqi.css, in that
// order) come with the review bundle, which imports them itself.
import './landing.css';
import './game-route.css';
import { type AuthUser, loadCachedCurrentUser } from './account-nav.js';
import { loginHrefForCurrentPage } from './auth-redirect.js';
import { duckXiangqiEnabled } from './feature-flags.js';
import { gameOutcome, variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import { reviewSeatProfiles } from './profile-link.js';
import { crosstableConfig } from './review/crosstable.js';
import { mountDuckXiangqiReview } from './review/duck-xiangqi-review.js';
import { fetchCachedGameAnalysis, requestGameAnalysis } from './review/game-analysis.js';
import { gameExportShareExtra } from './review/game-export-links.js';
import { buildReviewMeta, reviewOutcomeLine } from './review/game-review-meta.js';
import { reviewMoveClocks } from './review/move-clocks.js';
import { retroSideForViewer } from './review/retro-side.js';
import { isLikelySignedIn } from './signed-in-state.js';
import { buildNav } from './site-shell.js';
import { setBoardFamily } from './theme.js';

// Postgame review for Duck Xiangqi: the duck tree review (branching board with
// the two-phase turn, move tree, variations, annotations, share and export)
// over the game's turns, the surface every other board variant's finished game
// has. Perfect information (9x10 xiangqi plus one shared blocker), so there is a
// single board and no per-seat POV split.
//
// Until 2026-11-28 this page replayed the server's per-ply snapshots into a
// flat move list (no tree, clocks or crosstable). The tree reconstructs each
// position from the full turn {from, to, duckTo} through the kernel, so the duck
// is where the server put it on every ply, and absent at ply 0.

type DuckXiangqiViewKey = 'truth';

export type DuckXiangqiPostgameResponse = {
  game: {
    roomId: string;
    variant: 'duck-xiangqi';
    mode: string;
    redName?: string | null;
    blackName?: string | null;
    result: string;
    termination: string;
    plyCount: number;
    startedAt: string;
    endedAt: string;
    rated: boolean;
    visibility: string;
    initialMs: number | null;
    incrementMs: number | null;
    pveEngineId?: string | null;
    players?: Array<{
      color: string;
      name: string;
      rating: number | null;
      kind: 'account' | 'guest' | 'engine';
      handle?: string | null;
      botId?: string | null;
    }>;
  };
  state: {
    status: DuckXiangqiGameStatus;
    moveNumber: number;
    clock?: unknown;
    timeControl?: { initialMs: number; incrementMs: number };
  };
  timeline: Array<{
    type: string;
    at: number;
    color?: DuckXiangqiColor;
    move?: DuckXiangqiTurn;
    ply?: number;
    winner?: DuckXiangqiColor;
    reason?: string;
  }>;
  view: DuckXiangqiPlayerView;
  views?: Partial<Record<DuckXiangqiViewKey, DuckXiangqiPlayerView>>;
  history?: Partial<
    Record<DuckXiangqiViewKey, Array<{ ply: number; view: DuckXiangqiPlayerView }>>
  >;
};

type LoadResult =
  | { ok: true; postgame: DuckXiangqiPostgameResponse }
  | { ok: false; status: number; error: string };

export function mountDuckXiangqiPostgame(root: HTMLElement, roomId: string): void {
  root.classList.add('landing-page', 'game-route');
  setBoardFamily('xiangqi');
  root.replaceChildren(buildNav(), loadingView());
  if (!duckXiangqiEnabled()) {
    renderError(
      root,
      t('replay.variantUnavailable', { variant: variantDisplayLabel('duck-xiangqi') }),
      t('replay.routeNotEnabled'),
    );
    return;
  }
  void Promise.all([loadDuckXiangqiPostgame(roomId), loadCachedCurrentUser().catch(() => null)])
    .then(([result, viewer]) => {
      if (result.ok) {
        renderPostgame(root, result.postgame, viewer);
        return;
      }
      renderError(root, errorTitle(result.status), errorBody(result));
    })
    .catch(() => {
      renderError(root, t('replay.postgameUnavailable'), t('replay.gameCouldNotBeLoaded'));
    });
}

export async function loadDuckXiangqiPostgame(roomId: string): Promise<LoadResult> {
  const response = await fetch(duckXiangqiPostgameApiUrl(roomId));
  if (!response.ok) {
    const body = await safeJson(response);
    return {
      ok: false,
      status: response.status,
      error: typeof body?.error === 'string' ? body.error : 'request_failed',
    };
  }
  return { ok: true, postgame: (await response.json()) as DuckXiangqiPostgameResponse };
}

export function duckXiangqiPostgameApiUrl(roomId: string): string {
  const url = new URL(
    `/api/duck-xiangqi/games/${encodeURIComponent(roomId)}`,
    window.location.href,
  );
  return url.pathname;
}

function renderPostgame(
  root: HTMLElement,
  postgame: DuckXiangqiPostgameResponse,
  viewer: AuthUser | null,
): void {
  // Perfect information: the tree reconstructs every position from the move
  // list client-side through the duck kernel (duck-xiangqi-tree-adapter.ts), so
  // the duck's square on each ply comes from the same rules the server applied.
  // The server per-ply snapshots are used only by the watch adapter
  // (postgameViewAtPly below).
  const moveEvents = postgame.timeline.filter(
    (entry) => entry.type === 'move-played' && entry.move,
  );
  const moves = moveEvents.map((entry) => entry.move as DuckXiangqiTurn);

  // Per-ply elapsed time from consecutive event timestamps (the server persists
  // no per-move clock, so the first ply's delta is measured from the earliest
  // event).
  let prevAt = postgame.timeline[0]?.at ?? moveEvents[0]?.at ?? 0;
  const moveTimes = moveEvents.map((entry) => {
    const delta = Math.max(0, entry.at - prevAt);
    prevAt = entry.at;
    return delta;
  });
  const hasMoveTimes = moveTimes.some((ms) => ms > 0);

  const gamePlayers = postgame.game.players ?? [];
  const playerNames = {
    red: gamePlayers.find((p) => p.color === 'red')?.name,
    black: gamePlayers.find((p) => p.color === 'black')?.name,
  };

  const status = reviewOutcomeLine(
    gameOutcome(postgame.game.result),
    postgame.game.termination,
    DUCK_XIANGQI_SPEC_ID,
  );
  const { metaCard, details } = buildReviewMeta({
    gameSpecId: DUCK_XIANGQI_SPEC_ID,
    variantName: variantDisplayLabel(DUCK_XIANGQI_SPEC_ID),
    game: postgame.game,
    status,
  });

  root.replaceChildren(buildNav());
  mountDuckXiangqiReview(root, {
    pageClassName: 'duck-xiangqi-review',
    ariaLabel: 'Duck Xiangqi postgame',
    title: 'Duck Xiangqi',
    summary: `${status} · ${postgame.game.plyCount} plies`,
    metaCard,
    details,
    moves,
    moveTimes: hasMoveTimes ? moveTimes : undefined,
    moveClocks: hasMoveTimes ? reviewMoveClocks(postgame) : undefined,
    // Name the seats at the board. The meta card carries the pairing too, but
    // it sits below the fold on a normal viewport, so without these a reader
    // sees a board and has to scroll past it to learn who is playing.
    seatLabels: true,
    players: playerNames,
    playerProfiles: reviewSeatProfiles(gamePlayers),
    ...crosstableConfig(postgame.game.roomId, postgame.game.players),
    // Open information: every reader may review either side's mistakes, starting
    // from their own seat when they played.
    retroSide: retroSideForViewer(gamePlayers, viewer),
    retroBothSides: true,
    // Share and export (download, embed, image), plus the position hand-offs:
    // continue this node on /analysis, or open it in the editor.
    ...gameExportShareExtra(DUCK_XIANGQI_SPEC_ID, postgame.game.roomId),
    // Server whole-game analysis by Misty's engine, DB-cached: an already-analysed
    // game loads from cache on open (a GET that never computes). Requesting a
    // fresh compute is account-gated (the server rejects anon POSTs), so a
    // signed-out visitor gets a sign-in CTA instead of a request that would 401.
    // The server stores each ply's best move and line as the tree's turn key
    // (`b3e3@h9`), so there is no engine dialect here. It grades the game; the
    // engine panel beside it is the browser's own (duck-xiangqi-review.ts).
    analysis: {
      requestLabel: isLikelySignedIn()
        ? t('replay.requestComputerAnalysis')
        : t('replay.signInToRequestAnalysis'),
      requestHref: isLikelySignedIn() ? undefined : loginHrefForCurrentPage(),
      fetchCached: (options) =>
        fetchCachedGameAnalysis(DUCK_XIANGQI_SPEC_ID, postgame.game.roomId, options),
      run: (_progress, signal, onStatus) =>
        requestGameAnalysis(DUCK_XIANGQI_SPEC_ID, postgame.game.roomId, { signal, onStatus }),
    },
  });
}

export function postgameReplayMaxPly(postgame: DuckXiangqiPostgameResponse): number {
  const history = Object.values(postgame.history ?? {}).flat();
  return Math.max(postgame.game.plyCount, ...history.map((snapshot) => snapshot.ply), 0);
}

export function postgameViewAtPly(
  postgame: DuckXiangqiPostgameResponse,
  key: DuckXiangqiViewKey,
  ply: number,
): DuckXiangqiPlayerView | null {
  const history = postgame.history?.[key];
  if (!history || history.length === 0) return null;
  let selected = history[0] ?? null;
  for (const snapshot of history) {
    if (snapshot.ply > ply) break;
    selected = snapshot;
  }
  return selected?.view ?? null;
}

function loadingView(): HTMLElement {
  const shell = document.createElement('main');
  shell.className = 'game-shell';
  const heading = document.createElement('h1');
  heading.textContent = t('replay.loadingGame');
  shell.append(heading);
  return shell;
}

function renderError(root: HTMLElement, titleText: string, bodyText: string): void {
  const shell = document.createElement('main');
  shell.className = 'game-shell';
  const title = document.createElement('h1');
  title.textContent = titleText;
  const body = document.createElement('p');
  body.textContent = bodyText;
  shell.append(title, body);
  root.replaceChildren(buildNav(), shell);
}

function errorTitle(status: number): string {
  if (status === 404) return t('replay.gameNotFound');
  return t('replay.postgameUnavailable');
}

function errorBody(result: Extract<LoadResult, { ok: false }>): string {
  if (result.status === 404)
    return t('replay.variantGameUnavailable', { variant: variantDisplayLabel('duck-xiangqi') });
  if (result.status === 503) return t('replay.postgameServiceUnavailable');
  return result.error;
}

async function safeJson(response: Response): Promise<{ error?: unknown } | null> {
  try {
    return (await response.json()) as { error?: unknown };
  } catch {
    return null;
  }
}
