import {
  type BanqiSeat,
  FFQ_BANQI_SPEC_ID,
  type FFQBanqiMove,
  type FFQBanqiPlayerView,
  type FFQBanqiStatus,
} from '@mistboard/game';
import { variantDisplayLabel } from './game-display.js';
import { t } from './i18n/catalog.js';
import './live-xiangqi.css';
import './landing.css';
import './game-route.css';
import { loginHrefForCurrentPage } from './auth-redirect.js';
import { banqiOutcome } from './banqi-result-label.js';
import { ffqBanqiEnabled } from './feature-flags.js';
import { ffqBanqiSquare } from './ffq-banqi-board.js';
import { installBanqiBoardStyles } from './live-banqi-render.js';
import { reviewSeatProfiles } from './profile-link.js';
import { crosstableConfig } from './review/crosstable.js';
import {
  fetchCachedFFQBanqiDecisions,
  requestFFQBanqiDecisions,
} from './review/ffq-banqi-decisions.js';
import { mountFFQBanqiReview } from './review/ffq-banqi-review.js';
import type { FFQBanqiReviewSnapshot } from './review/ffq-banqi-tree-adapter.js';
import { fetchCachedGameAnalysis, requestGameAnalysis } from './review/game-analysis.js';
import { buildReviewMeta, reviewOutcomeLine } from './review/game-review-meta.js';
import { reviewMoveClocks } from './review/move-clocks.js';
import { studyFromGameExport } from './review/study-export.js';
import { isLikelySignedIn } from './signed-in-state.js';
import { buildNav } from './site-shell.js';

// Finished replay uses only server-projected masked frames.

export type FFQBanqiPostgameResponse = {
  game: {
    roomId: string;
    variant: typeof FFQ_BANQI_SPEC_ID;
    mode: string;
    result: string;
    termination: string;
    plyCount: number;
    startedAt: string;
    endedAt: string;
    rated: boolean;
    visibility: string;
    initialMs: number | null;
    incrementMs: number | null;
    players?: Array<{
      color: string;
      name: string;
      rating: number | null;
      kind: 'account' | 'guest' | 'engine';
    }>;
  };
  state: {
    status: FFQBanqiStatus;
    moveNumber: number;
    clock?: unknown;
    timeControl?: { initialMs: number; incrementMs: number };
  };
  timeline: Array<{
    type: string;
    at: number;
    color?: BanqiSeat;
    move?: FFQBanqiMove;
    ply?: number;
    winner?: BanqiSeat;
    reason?: string;
  }>;
  view: FFQBanqiPlayerView;
  history: { truth: FFQBanqiReviewSnapshot[] };
};

type LoadResult =
  | { ok: true; postgame: FFQBanqiPostgameResponse }
  | { ok: false; status: number; error: string };

const VARIANT = FFQ_BANQI_SPEC_ID;

export function mountFFQBanqiPostgame(root: HTMLElement, roomId: string): void {
  root.classList.add('landing-page', 'game-route');
  installBanqiBoardStyles();
  root.replaceChildren(buildNav(), loadingView());
  if (!ffqBanqiEnabled()) {
    renderError(
      root,
      t('replay.variantUnavailable', { variant: variantDisplayLabel(VARIANT) }),
      t('replay.routeNotEnabled'),
    );
    return;
  }
  const watch = new URLSearchParams(window.location.search).get('watch') === '1';
  // The stored grades are read beside the game, not after it: otherwise the
  // analysis GET waits for the game to load and mount, and the decisions GET
  // for the analysis, three round trips in a row before a grade shows.
  const loading = loadFFQBanqiPostgame(roomId);
  const prefetched = watch ? null : prefetchStoredGrades(roomId);
  void loading
    .then((result) => {
      if (result.ok) {
        if (watch) {
          const host = document.createElement('main');
          host.className = 'game-shell';
          root.replaceChildren(buildNav(), host);
          void import('./watch-ffq-banqi-replay.js')
            .then(({ mountFFQBanqiWatchReplay }) =>
              mountFFQBanqiWatchReplay(host, roomId, { autoplay: true }),
            )
            .catch(() =>
              renderError(root, t('replay.postgameUnavailable'), t('replay.gameCouldNotBeLoaded')),
            );
        } else renderPostgame(root, result.postgame, prefetched);
        return;
      }
      renderError(root, errorTitle(result.status), errorBody(result));
    })
    .catch(() => {
      renderError(root, t('replay.postgameUnavailable'), t('replay.gameCouldNotBeLoaded'));
    });
}

export async function loadFFQBanqiPostgame(roomId: string): Promise<LoadResult> {
  const response = await fetch(ffqBanqiPostgameApiUrl(roomId));
  if (!response.ok) {
    const body = await safeJson(response);
    return {
      ok: false,
      status: response.status,
      error: typeof body?.error === 'string' ? body.error : 'request_failed',
    };
  }
  return { ok: true, postgame: (await response.json()) as FFQBanqiPostgameResponse };
}

export function ffqBanqiPostgameApiUrl(roomId: string): string {
  return `/api/ffq-banqi/games/${encodeURIComponent(roomId)}`;
}

type StoredGrades = {
  analysis: () => Promise<Response> | undefined;
  decisions: () => Promise<Response> | undefined;
};

/** Start the cached analysis and decisions reads now. Each response is handed
 * over once; a retry or a later read fetches again. */
function prefetchStoredGrades(roomId: string): StoredGrades {
  const once = (path: string) => {
    let pending: Promise<Response> | undefined = fetch(`${ffqBanqiPostgameApiUrl(roomId)}/${path}`);
    // A failed read surfaces where it is awaited, not as an unhandled rejection.
    pending.catch(() => {});
    return () => {
      const taken = pending;
      pending = undefined;
      return taken;
    };
  };
  return { analysis: once('analysis'), decisions: once('decisions') };
}

function renderPostgame(
  root: HTMLElement,
  postgame: FFQBanqiPostgameResponse,
  prefetched: StoredGrades | null = null,
): void {
  const moveEvents = postgame.timeline.filter(
    (entry): entry is typeof entry & { move: FFQBanqiMove } =>
      entry.type === 'move-played' && !!entry.move,
  );
  const moves = moveEvents.map(({ move }) => ({
    from: ffqBanqiSquare(move.from),
    to: ffqBanqiSquare(move.to),
  }));

  // Per-ply elapsed time from consecutive event timestamps, as banqi.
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
    banqiOutcome(postgame.game.result, 'red'),
    postgame.game.termination,
    VARIANT,
  );
  const variantName = variantDisplayLabel(VARIANT);
  const { metaCard, details } = buildReviewMeta({
    gameSpecId: VARIANT,
    variantName,
    game: postgame.game,
    status,
  });

  // The as-played replay sits with the share links, so the left column keeps
  // the meta card alone, as banqi's and Three Kingdoms' review pages do.
  const watchRow = document.createElement('div');
  watchRow.className = 'review-share__row review-share__row--downloads';
  const watchLabel = document.createElement('span');
  watchLabel.className = 'review-share__label';
  watchLabel.textContent = t('nav.watch');
  const watch = document.createElement('a');
  watch.className = 'review-share__copy review-share__download';
  watch.href = `/ffq-banqi/game/${encodeURIComponent(postgame.game.roomId)}?watch=1`;
  watch.textContent = t('replay.watchAsPlayed');
  const watchGroup = document.createElement('div');
  watchGroup.className = 'review-share__downloads';
  watchGroup.append(watch);
  watchRow.append(watchLabel, watchGroup);
  root.replaceChildren(buildNav());
  mountFFQBanqiReview(root, postgame.history.truth, {
    pageClassName: 'banqi-review ffq-banqi-review',
    ariaLabel: variantName,
    title: variantName,
    summary: `${status} · ${postgame.game.plyCount} plies`,
    metaCard,
    details,
    ...crosstableConfig(postgame.game.roomId, postgame.game.players),
    shareExtra: [watchRow],
    // "New study from this game" (#1363): the server copies the game's public
    // replay (the opening four, each flip and each covered capture), so every
    // reveal in the study is the one in this game.
    ...studyFromGameExport({
      variant: VARIANT,
      game: postgame.game,
      players: playerNames,
      fallbackName: 'Fanfanqi game',
    }),
    phoneInfoSheet: true,
    moves,
    moveTimes: hasMoveTimes ? moveTimes : undefined,
    moveClocks: hasMoveTimes ? reviewMoveClocks(postgame) : undefined,
    seatLabels: true,
    players: playerNames,
    playerProfiles: reviewSeatProfiles(gamePlayers),
    urlPly: true,
    decisions: {
      canRun: isLikelySignedIn(),
      fetchCached: (options) =>
        fetchCachedFFQBanqiDecisions(postgame.game.roomId, {
          ...options,
          initialResponse: prefetched?.decisions(),
        }),
      run: (options) => requestFFQBanqiDecisions(postgame.game.roomId, options),
    },
    analysis: {
      requestLabel: isLikelySignedIn()
        ? t('replay.requestComputerAnalysis')
        : t('replay.signInToRequestAnalysis'),
      requestHref: isLikelySignedIn() ? undefined : loginHrefForCurrentPage(),
      fetchCached: (options) =>
        fetchCachedGameAnalysis(VARIANT, postgame.game.roomId, {
          ...options,
          initialResponse: prefetched?.analysis(),
        }),
      run: (_progress, signal, onStatus) => {
        // Decisions read before this analysis existed are stale once it runs.
        prefetched?.decisions();
        return requestGameAnalysis(VARIANT, postgame.game.roomId, { signal, onStatus });
      },
    },
  });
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
    return t('replay.variantGameUnavailable', { variant: variantDisplayLabel(VARIANT) });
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
