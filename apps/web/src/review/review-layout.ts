// Unified review layout. Two things live here:
//
//  1. `createReviewScaffold` — the pure LAYOUT: the hugging left/center/right
//     shell, the review-stage (dominant primary board + click-to-promote
//     secondaries), the underboard region, the eval-gauge column, the rail
//     material rows + strip adoption, the board-zoom grip, the uniboard token
//     grid (shared with the live room), and the viewport-fill sizing. It is
//     navigation-agnostic: the caller supplies the right-rail `navigation`
//     element (a linear scrubber, or a tree nav bar) and drives rendering.
//
//  2. `mountReviewLayout` — the LINEAR controller every variant's /game review
//     rides: an integer-ply scrubber + keyboard over the scaffold. Its adapter is
//     unchanged, so every postgame page keeps working untouched. The interactive
//     analysis board rides the SAME scaffold with a path-based (tree) controller,
//     so both surfaces share one layout and size identically.

import { reviewOpenedProps, track } from '../analytics.js';
import { attachBoardResizeGrip, currentBoardScale, restoreBoardScale } from '../board-resize.js';
import { createGameFavoriteButton } from '../game-favorite.js';
import { t } from '../i18n/catalog.js';
import { installMoveNavKeyboard } from '../move-nav-bar.js';
import { createReviewControls, REVIEW_MENU_ICONS } from './review-controls.js';
import { createReviewInfoSheet } from './review-info-sheet.js';
import './analysis-phone-bar.css';
import { type BoardStageHandle, type BoardStageSlot, createBoardStage } from './review-stage.js';
import '../seat-disc-ink.css';
import './review-shell.css';
import { createReviewShell } from './review-shell.js';

export type ReviewBoardEntry = {
  /** Stable identity (e.g. 'truth' | 'white' | 'black' | 'red'). */
  key: string;
  tier: 'primary' | 'secondary';
  /** The board host element (its own label + board) the variant renders into. */
  el: HTMLElement;
};

export type ReviewRenderContext = {
  ply: number;
  flipped: boolean;
  primaryKey: string;
};

export type ReviewSurface = 'analysis' | 'game' | 'study';

export type ReviewLayoutAdapter = {
  /** Root <main> class hook (e.g. 'dark-xiangqi-review'). */
  pageClassName?: string;
  ariaLabel: string;
  title: string;
  summary: string;
  /** Play again / home / room actions row. Optional on review pages with no local actions. */
  actions?: HTMLElement;
  /** Left-rail details panel (result / clock / date …). Optional. */
  details?: HTMLElement;
  /** Lichess-style game meta card (glyph / time control / players / result).
   *  When present it REPLACES the eyebrow/title/summary info card; the actions
   *  row renders beneath it. Build with review/game-meta-card.ts. */
  metaCard?: HTMLElement;
  /** Right-rail move list container (the layout owns the scrubber below it). */
  moves: HTMLElement;
  /** Controls pinned to the bottom of the right rail (e.g. a Reveal toggle).
   *  Kept out of the left rail so it stays button-free and uniform. */
  railFooter?: HTMLElement;
  enginePanel?: HTMLElement;
  analysisSummary?: HTMLElement;
  underboard?: HTMLElement;
  /** The underboard sits below the fold rather than shrinking the board (see
   *  the scaffold option of the same name). */
  underboardOverflows?: boolean;
  /** Eval gauge (thin vertical bar) — gets its own grid column between the
   *  board and the tools rail (lichess's gauge area). Hidden on col1. */
  gauge?: HTMLElement;
  /** Optional line right below the move list (lichess "Mistake. X was best."). */
  moveComment?: HTMLElement;
  /** Captured-material rows in the right rail (lichess round: mat-top above
   *  the table, mat-bot below). The variant re-fills them per ply/flip. */
  materialTop?: HTMLElement;
  materialBottom?: HTMLElement;
  /** Show captured material / reserves around the board or in the right rail.
   *  Off by default so every review's center column is board-only. */
  showBoardMaterial?: boolean;
  boards: ReviewBoardEntry[];
  /** Window event after which the board draws differently (the coordinates
   *  setting): the boards re-render and, with `resolveBoardAspect`, re-fit. */
  appearanceEvent?: string;
  resolveBoardAspect?: () => number;
  /** Board width / height, e.g. 552 / 612 for xiangqi. Drives the fill sizing. */
  boardAspect: number;
  /** Board columns (files). Sizes captured-material tiles to ≈ one board cell so
   *  they match the on-board pieces. Default 12 (small, generic). */
  boardCols?: number;
  /** Extra vertical px each board host adds beyond the board itself (reserve /
   *  hand / capture strips). Budgeted into the fill sizing so the page still
   *  fits without a vertical scroll. Default 0. */
  boardChromePx?: number;
  /** Width (px) of each click-to-promote secondary board. Default 92. */
  secondaryWidthPx?: number;
  /** Absolute primary-board width cap (px). */
  boardMaxPx?: number;
  maxPly: number;
  /** Re-render every board host for the given ply / flip / primary. */
  renderBoards(ctx: ReviewRenderContext): void;
  /** Optional: re-render an interactive move list for the ply; `jump` moves to a
   *  ply when a move row is clicked. Called on every ply change. */
  renderMoves?(ctx: ReviewRenderContext, jump: (ply: number) => void): void;
};

const NAV_AND_PADDING_PX = 102; // site nav + shell top/bottom padding
// Nav (49px above 600px) + shell paddings (10 top, 24 bottom) + 5px slack.
const VIEWPORT_CHROME_PX = 88;
/** The phone breakpoint the one-screen game review switches on (#619). */
const PHONE_QUERY = '(max-width: 600px)';
const RAILS_AND_GUTTERS_PX = 640;
// Where a full-page review's cluster starts (site nav + shell top padding): an
// embedded review below a taller host header gives the difference back.
const EMBED_BASE_TOP_PX = 59;
const EMBED_MIN_BOARD_H_PX = 440;
// Matches the embedded shell's two-column container query (review-shell.css).
const EMBED_TWO_COLUMN_MIN_PX = 640;
const PRIMARY_LABEL_PX = 30;
const STACK_GAP_PX = 16;
const SECONDARY_LABEL_PX = 24;
const SECONDARY_WIDTH_PX = 92;
const FLANK_GAP_PX = 8;
// Eval gauge footprint beside the board: bar width 20 + gap 8 (eval-bar.ts).
const EVAL_GAUGE_PX = 28;

// ─────────────────────────────────────────────────────────────────────────────
// Scaffold — the shared, navigation-agnostic layout.
// ─────────────────────────────────────────────────────────────────────────────

/** Sizing inputs shared by applyBoardSizing / fitPrimaryToViewport. */
type SizingInput = {
  boards: ReviewBoardEntry[];
  boardAspect: number;
  boardCols?: number;
  boardChromePx?: number;
  secondaryWidthPx?: number;
  boardMaxPx?: number;
};

export type ReviewScaffoldConfig = SizingInput & {
  /** Preserve the mounted study shell and its document rail on chapter changes. */
  reuseShell?: HTMLElement;
  /** Stops the resize work when the review is destroyed. */
  signal?: AbortSignal;
  /** Board and moves only, inside a host page's column (review-shell.ts). */
  embedded?: boolean;
  /** Product surface using the shared scaffold. Analysis and game reviews share
   *  the same board/rail alignment contract; studies keep their document UI. */
  reviewSurface: ReviewSurface;
  ariaLabel: string;
  pageClassName?: string;
  /** Info-card eyebrow when no metaCard ('Game review' / 'Analysis'). */
  eyebrow?: string;
  title: string;
  summary: string;
  actions?: HTMLElement;
  details?: HTMLElement;
  metaCard?: HTMLElement;
  underboard?: HTMLElement;
  enginePanel?: HTMLElement;
  /** A caller's panel at the top of the moves box, above the engine panel: a
   *  broadcast's relay engine lines (one search on the server, the same for
   *  every viewer), where lichess keeps its ceval. */
  railTop?: HTMLElement;
  moves: HTMLElement;
  moveComment?: HTMLElement;
  /** Study annotation controls (glyph picker + comment editor), below the move
   *  list and above navigation in the rail box. Absent = a read-only review. */
  annotations?: HTMLElement;
  /** The right-rail navigation element: a linear scrubber or a tree nav bar. */
  navigation: HTMLElement;
  /** The navigation bar's ☰ menu dock (ReviewControls.dockMenu). At
   *  board-beside-table widths the menu opens as the bottom section of the
   *  moves box, which the move list shrinks to make room for, rather than as a
   *  popup over it (#1290); on the phone stack it stays the bar's popup. */
  dockNavigationMenu?(host: HTMLElement | null): void;
  /** Study move note, under navigation on wide screens and after phone moves. */
  navigationNote?: HTMLElement;
  /** Panel that opens over the rail from a control-bar tool (the opening
   *  explorer). Sits directly above navigation, so the tool that toggles it is
   *  adjacent to what it opens. */
  railPanel?: HTMLElement;
  /** Panel in the right column below the rail box (moves and navigation),
   *  leaving the box itself as it is. Banqi's tablebase sits here: its short
   *  board leaves the move list no room to share. On a phone it follows the
   *  move list. */
  railBelow?: HTMLElement;
  analysisSummary?: HTMLElement;
  /** Controls pinned to the bottom of the right rail (e.g. a Reveal toggle). */
  railFooter?: HTMLElement;
  gauge?: HTMLElement;
  materialTop?: HTMLElement;
  materialBottom?: HTMLElement;
  /** Show captured material / reserves around the board or in the right rail.
   *  Off by default so the primary board determines all three column heights. */
  showBoardMaterial?: boolean;
  /** A short line read together with the board (what is still face-down in a
   *  study), right under it at every width. The board shrinks to keep it on screen. */
  boardNote?: HTMLElement;
  /** Lichess analyse behavior: the underboard (advantage chart) lives below the
   *  fold instead of shrinking the board to keep everything above it. The board
   *  fills the viewport; the page scrolls to the chart. */
  underboardOverflows?: boolean;
  /** Phone review and analysis: on the one-column stack the board, navigation
   *  and the move strip share one screen, so the board also shrinks to
   *  leave room for what sits under it, down to the move list. */
  phoneOneScreen?: boolean;
  /** Fires after a secondary board is promoted; the caller re-renders (the
   *  scaffold re-fits afterward). */
  onPromote?(): void;
};

export type ReviewScaffold = {
  stage: BoardStageHandle;
  /** Re-measure and size the primary board to fill the viewport. Call once after
   *  the first render, and whenever the underboard region changes height. */
  refit(): void;
  /** Update the board width/height ratio after an appearance change, then refit. */
  setBoardAspect(aspect: number): void;
  /** Host for a panel that rises over the BOTTOM of the moves box and sits on
   *  the board's bottom line (the explorer's overlay grammar, sized to content):
   *  retro mode's box lives here while it is open. Empty = nothing drawn. */
  railFooter: HTMLElement;
};

/** Board-beside-table widths: the same breakpoint that pins the moves box to
 *  the board's height (review-shell.css). */
const WIDE_RAIL_QUERY = '(min-width: 800px)';

/** The ☰ menu takes the explorer's place in the grammar: a bottom section of
 *  the moves box (`review-rail-overlay`, so the box keeps the board's height
 *  and the list flexes into what is left), above the board line. Below the
 *  breakpoint the rail is a stacked column, and the menu goes back into the
 *  bar as its popup, where the phone sheets' rows and the unread-chat dot
 *  expect it. */
function dockMenuOnWideScreens(railMainWrap: HTMLElement, config: ReviewScaffoldConfig): void {
  const dock = config.dockNavigationMenu;
  if (!dock) return;
  const wide = typeof window.matchMedia === 'function' ? window.matchMedia(WIDE_RAIL_QUERY) : null;
  const sync = () => dock(wide?.matches ? railMainWrap : null);
  sync();
  wide?.addEventListener('change', sync, config.signal ? { signal: config.signal } : undefined);
}

/** Build the shared review layout into `root`. The caller renders board/move
 *  content and drives navigation; the scaffold owns the shell, stage, sizing,
 *  gauge, material rows, and zoom grip. */
export function createReviewScaffold(
  root: HTMLElement,
  config: ReviewScaffoldConfig,
): ReviewScaffold {
  // Both review controllers (linear and tree) build their chrome here, so this
  // is the one place a game review open can be counted. Studies and the
  // analysis board are other surfaces and stay out of the funnel.
  if (config.reviewSurface === 'game') {
    track(
      'review_opened',
      reviewOpenedProps({
        pathname: window.location.pathname,
        referrer: document.referrer,
        origin: window.location.origin,
        reviewSurface: config.reviewSurface,
        hasAnalysis: Boolean(config.analysisSummary || config.enginePanel),
        pageClassName: config.pageClassName ?? null,
      }),
    );
  }
  let boardAspect = config.boardAspect;
  const sizingConfig = (): SizingInput => ({ ...config, boardAspect });
  const slots: BoardStageSlot[] = config.boards.map((board) => ({
    key: board.key,
    el: board.el,
    tier: board.tier,
  }));

  const stage = createBoardStage(slots, {
    onPromote: () => {
      config.onPromote?.();
      refit();
    },
  });

  const showBoardMaterial = config.showBoardMaterial ?? false;
  stage.el.classList.toggle('review-stage--board-only', !showBoardMaterial);

  // Material is intentionally absent from the standardized review for now. Keep
  // the old adoption path behind an explicit switch so a future material rework
  // can restore it without changing variant replay adapters.
  let adoptedMaterialTop: HTMLElement | undefined;
  let adoptedMaterialBottom: HTMLElement | undefined;
  const stripsAdopted =
    showBoardMaterial && !config.materialTop && !config.materialBottom && slots.length === 1;
  if (stripsAdopted && slots[0]) {
    const strips = [...slots[0].el.querySelectorAll<HTMLElement>(':scope > .captures-strip')];
    const top = strips.find(
      (strip) =>
        strip.classList.contains('replay-captures-top') ||
        strip.classList.contains('captures-strip-top'),
    );
    const bottom = strips.find((strip) => strip !== top);
    adoptedMaterialTop = top;
    adoptedMaterialBottom = bottom;
  }
  const materialTop = showBoardMaterial ? (config.materialTop ?? adoptedMaterialTop) : undefined;
  const materialBottom = showBoardMaterial
    ? (config.materialBottom ?? adoptedMaterialBottom)
    : undefined;

  applyBoardSizing(
    stage.el,
    sizingConfig(),
    !showBoardMaterial || stripsAdopted,
    !showBoardMaterial,
  );

  const favoriteGameId = root.dataset.favoriteGameId;
  if (favoriteGameId && config.metaCard) {
    config.metaCard.append(createGameFavoriteButton(favoriteGameId, { compact: true }));
  }
  const actions =
    favoriteGameId && !config.metaCard
      ? reviewActionsWithFavorite(config.actions, favoriteGameId)
      : config.actions;
  const left = config.embedded || config.reuseShell ? [] : infoRail({ ...config, actions });
  // Right rail, lichess order: material-top · [analyse table: engine panel ·
  // move list · advice · navigation] · summary · material-bottom. The analyse
  // table is ONE visually connected box (lichess's analyse tools) whose bottom
  // tracks the board bottom; the summary sits below it.
  materialTop?.classList.add('review-material-row');
  materialBottom?.classList.add('review-material-row');
  const railMain = document.createElement('div');
  railMain.className = 'review-rail-main';
  // The box that tracks the board's bottom is MOVES ONLY (engine head + move list +
  // advice + any study annotations). Playback controls live BELOW it (lichess
  // analyse), so the box bottom lines up with the board and the controls sit under
  // both — see config.navigation's position in the rail group below.
  // Studies included (Brian, 2026-11-04: the controls sit under the right column
  // and the column ends with the move list, on the board line, as on lichess).
  // With a pocket, the box that tracks the board is [top pocket · moves · bottom
  // pocket] (lichess crazyhouse), and the controls sit below that box.
  const hasPocketBox = Boolean(materialTop || materialBottom);
  railMain.append(
    ...[
      config.railTop,
      config.enginePanel,
      config.moves,
      config.moveComment,
      config.annotations,
    ].filter((el): el is HTMLElement => el != null),
  );
  // The rail panel (opening explorer) is the bottom section of the moves box: a
  // wrapper holds railMain and the panel, keeps the box's board-height footprint
  // while the panel is open, and the panel (capped, scrolling on its own) takes
  // its share from the move list (review-shell.css .review-rail-overlay).
  // Navigation stays a sibling below, so the scrub controls remain usable with
  // the explorer open.
  const railMainWrap = document.createElement('div');
  railMainWrap.className = 'review-rail-mainwrap';
  railMainWrap.append(railMain);
  if (config.railPanel) {
    config.railPanel.classList.add('review-rail-overlay');
    railMainWrap.append(config.railPanel);
  }
  const railFooter = document.createElement('div');
  railFooter.className = 'review-rail-footer';
  railMainWrap.append(railFooter);
  if (config.dockNavigationMenu) dockMenuOnWideScreens(railMainWrap, config);
  // Drop-variant pockets are part of the analysis box, not rail rows floating
  // above and below it: lichess fuses [pocket · tools · pocket] into one panel
  // whose top and bottom land on the board's top and bottom. Wrapping the three
  // gives them a single gapless container to size against the board (CSS pins
  // its height); the moves region inside flexes, so the pockets stay pinned to
  // the box edges while the list absorbs the difference.
  let boardTrackingBox: HTMLElement = railMainWrap;
  if (hasPocketBox) {
    const pocketBox = document.createElement('div');
    pocketBox.className = 'review-rail-pocketbox';
    pocketBox.append(
      ...[materialTop, railMainWrap, materialBottom].filter((el): el is HTMLElement => el != null),
    );
    boardTrackingBox = pocketBox;
  }
  const right = railGroup(
    [
      boardTrackingBox,
      config.navigation,
      config.navigationNote,
      config.analysisSummary,
      config.railFooter,
    ].filter((el): el is HTMLElement => el != null),
  );
  const center =
    config.underboard || config.boardNote
      ? centerColumn(stage.el, config.boardNote, config.underboard)
      : stage.el;
  // Phone stack (col1): the center column and the right rail dissolve and each
  // piece takes its own row, so the arrows sit right under the board instead of
  // after the underboard and the whole move list (review-shell.css "col1 stack").
  markCol1Areas({
    board: stage.el,
    note: config.boardNote,
    nav: config.navigation,
    moves: boardTrackingBox,
    extra: config.railFooter,
    under: config.underboard,
    summary: config.analysisSummary,
  });
  if (config.navigationNote) config.navigationNote.dataset.col1Area = 'extra';

  const nextShell = createReviewShell({
    ariaLabel: config.ariaLabel,
    // `review-shell--pocket` stands in for `.review-shell:has(.review-rail-pocketbox)`:
    // a :has() whose subject is the whole shell re-matched all of its descendants
    // on every board rebuild (#608). The pocket box is built only here and never
    // removed, so the class is set once with it.
    pageClassName: [
      config.pageClassName,
      `review-shell--${config.reviewSurface}`,
      hasPocketBox ? 'review-shell--pocket' : null,
    ]
      .filter(Boolean)
      .join(' '),
    left,
    center,
    right,
    embedded: config.embedded,
  });
  const shell = config.reuseShell ?? nextShell;
  if (config.reuseShell) {
    const cluster = shell.querySelector('.review-shell__cluster')!;
    for (const child of [...cluster.children]) {
      if (!child.classList.contains('review-shell__left')) child.remove();
    }
    cluster.append(...nextShell.querySelectorAll('.review-shell__center, .review-shell__right'));
    shell.className = nextShell.className;
  }
  shell.querySelector('.review-shell__cluster')?.classList.add(COL1_STACK_CLASS);
  if (config.phoneOneScreen && config.reviewSurface === 'game' && !config.embedded) {
    // A short board leaves room above the dock. Keep that room measurable so
    // the next board fit does not count it as control chrome and shrink again.
    const spacer = document.createElement('div');
    spacer.className = 'review-phone-spacer';
    spacer.setAttribute('aria-hidden', 'true');
    stage.el.after(spacer);
  }
  if (config.railBelow) {
    config.railBelow.classList.add('review-rail-below');
    config.railBelow.dataset.col1Area = 'extra';
    shell.querySelector('.review-shell__right')?.append(config.railBelow);
  }
  if (config.gauge) {
    const cluster = shell.querySelector<HTMLElement>('.review-shell__cluster');
    if (cluster) {
      cluster.classList.add('review-shell__cluster--gauge');
      const gaugeCol = document.createElement('div');
      gaugeCol.className = 'review-shell__gauge';
      gaugeCol.append(config.gauge);
      cluster.append(gaugeCol);
    }
  }
  if (!config.reuseShell) root.append(shell);

  // Board zoom: restore the persisted scale and glue the drag grip to the primary
  // slot's bottom-right corner (re-anchored after every refit).
  restoreBoardScale();
  const grip = attachBoardResizeGrip(stage.el, () =>
    stage.el.querySelector<HTMLElement>('.review-stage__slot--primary'),
  );
  // The grip is hidden until its first placement. Its CSS default is the
  // stage's corner, and the stage runs past the board into the seat-label
  // margin, so a fresh stage (every study chapter switch) painted it under the
  // board until this ran.
  grip.classList.add('board-resize-grip--unplaced');
  const positionGrip = (): void => placeReviewGrip(stage.el, grip);
  // Re-place in the frame the board's box changes: refit places it from the
  // fit's own animation frame (below), and this observer covers size changes
  // that don't go through refit. Its callback runs after layout and before
  // paint. Placement used to wait on a 60ms timer per refit, so during a drag
  // (every pointermove refits) the grip trailed the board by up to 45px.
  let observePrimarySlot = (): void => {};
  if (typeof ResizeObserver !== 'undefined') {
    const gripObserver = new ResizeObserver(() => positionGrip());
    gripObserver.observe(stage.el);
    // Fog review promotes a secondary board into the primary slot, so each
    // refit observes whichever slot is primary now (observe() is idempotent).
    observePrimarySlot = () => {
      const slot = stage.el.querySelector<HTMLElement>('.review-stage__slot--primary');
      if (slot) gripObserver.observe(slot);
    };
    observePrimarySlot();
    config.signal?.addEventListener('abort', () => gripObserver.disconnect(), { once: true });
  }

  function refit(): void {
    applyBoardSizing(
      stage.el,
      sizingConfig(),
      !showBoardMaterial || stripsAdopted,
      !showBoardMaterial,
    );
    fitPrimaryToViewport(stage.el, boardAspect, config.boardMaxPx, {
      underboardOverflows: config.underboardOverflows,
      phoneOneScreen: config.phoneOneScreen,
      // Place the grip once the fit has written the board's final width, in
      // the same animation frame, before paint. Not here, synchronously:
      // applyBoardSizing leaves a provisional (larger) width until the fit
      // runs, and a grip placed against it stayed there, because the observer
      // above only fires when the size differs from the last one it saw, and
      // the fitted size usually equals it.
      onFitted: positionGrip,
    });
    observePrimarySlot();
    // Backstop for a board that settles its size a tick later.
    setTimeout(positionGrip, 60);
  }

  function setBoardAspect(aspect: number): void {
    boardAspect = aspect;
    refit();
  }

  const signal = config.signal;
  const refitUnlessDestroyed = () => {
    if (!signal?.aborted) refit();
  };
  setTimeout(refitUnlessDestroyed, 60);
  setTimeout(refitUnlessDestroyed, 260);
  window.addEventListener('resize', refit, signal ? { signal } : undefined);
  if (typeof ResizeObserver !== 'undefined') {
    let lastViewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0;
    const observer = new ResizeObserver(() => {
      if (window.innerHeight === lastViewportHeight) return;
      lastViewportHeight = window.innerHeight;
      refit();
    });
    observer.observe(stage.el);
    signal?.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  return { stage, refit, setBoardAspect, railFooter };
}

function reviewActionsWithFavorite(existing: HTMLElement | undefined, roomId: string): HTMLElement {
  const actions = existing ?? document.createElement('div');
  actions.classList.add('review-actions');
  actions.append(createGameFavoriteButton(roomId));
  return actions;
}

// ─────────────────────────────────────────────────────────────────────────────
// Linear controller — every /game review page. Unchanged behavior.
// ─────────────────────────────────────────────────────────────────────────────

export function mountReviewLayout(root: HTMLElement, adapter: ReviewLayoutAdapter): void {
  let ply = adapter.maxPly;
  let flipped = false;
  appearanceAbort?.abort();
  const abort = new AbortController();
  appearanceAbort = abort;
  const gameSheet = adapter.metaCard
    ? createReviewInfoSheet({
        signal: abort.signal,
        kind: 'game',
        label: t('underboard.gameInfo'),
        icon: REVIEW_MENU_ICONS.info,
        blocks: () => [
          adapter.metaCard,
          adapter.actions,
          adapter.underboard,
          adapter.analysisSummary,
        ],
      })
    : null;
  const chatSheet =
    gameSheet && adapter.details
      ? createReviewInfoSheet({
          signal: abort.signal,
          kind: 'chat',
          label: t('chat.title'),
          blocks: () => [adapter.details],
        })
      : null;
  const sheets = [gameSheet, chatSheet].filter((sheet) => sheet !== null);
  if (gameSheet) {
    root.classList.add('has-review-info-sheet');
    root.append(...sheets.map((sheet) => sheet.sheet));
    abort.signal.addEventListener(
      'abort',
      () => {
        for (const sheet of sheets) {
          sheet.close();
          sheet.sheet.remove();
        }
        root.classList.remove('has-review-info-sheet');
      },
      { once: true },
    );
  }

  // Shared lichess control bar (nav + menu overlay), the SAME component the
  // xiangqi tree surface uses — so every /game review page carries identical
  // chrome. Playback stays integer-ply over server snapshots; only the chrome is
  // standardized. The muted placeholders were cut 2026-07-23 (see tree-review.ts
  // for the reasoning); this controller replays server snapshots and owns no
  // tree, so it cannot offer Study or Clear moves either. Flip is what it has.
  const controls = createReviewControls({
    signal: abort.signal,
    onFirst: () => go(0),
    onPrevious: () => go(ply - 1),
    onNext: () => go(ply + 1),
    onLast: () => go(adapter.maxPly),
    menuItems: [
      { label: t('review.flipBoard'), icon: REVIEW_MENU_ICONS.flip, onClick: () => flip() },
      ...sheets.map((sheet) => sheet.menuItem),
    ],
  });
  const scaffold = createReviewScaffold(root, {
    signal: abort.signal,
    reviewSurface: 'game',
    ariaLabel: adapter.ariaLabel,
    pageClassName: adapter.pageClassName,
    eyebrow: 'Game review',
    title: adapter.title,
    summary: adapter.summary,
    actions: adapter.actions,
    details: adapter.details,
    metaCard: adapter.metaCard,
    boards: adapter.boards,
    boardAspect: adapter.boardAspect,
    boardCols: adapter.boardCols,
    boardChromePx: adapter.boardChromePx,
    secondaryWidthPx: adapter.secondaryWidthPx,
    boardMaxPx: adapter.boardMaxPx,
    underboard: adapter.underboard,
    underboardOverflows: adapter.underboardOverflows,
    phoneOneScreen: Boolean(gameSheet),
    enginePanel: adapter.enginePanel,
    moves: adapter.moves,
    moveComment: adapter.moveComment,
    navigation: controls.el,
    dockNavigationMenu: controls.dockMenu,
    analysisSummary: adapter.analysisSummary,
    railFooter: adapter.railFooter,
    gauge: adapter.gauge,
    materialTop: adapter.materialTop,
    materialBottom: adapter.materialBottom,
    showBoardMaterial: adapter.showBoardMaterial,
    onPromote: () => render(),
  });

  function render(): void {
    const ctx = { ply, flipped, primaryKey: scaffold.stage.primaryKey() };
    adapter.renderBoards(ctx);
    adapter.renderMoves?.(ctx, go);
    controls.setBounds({ atStart: ply <= 0, atEnd: ply >= adapter.maxPly });
  }

  const go = (target: number): void => {
    ply = Math.max(0, Math.min(adapter.maxPly, target));
    render();
  };
  const flip = (): void => {
    flipped = !flipped;
    render();
  };

  installReviewKeyboard({
    stepBack: () => go(ply - 1),
    stepForward: () => go(ply + 1),
    toStart: () => go(0),
    toEnd: () => go(adapter.maxPly),
    flip,
  });

  // One listener per page: a re-mount drops the previous page's.
  if (adapter.appearanceEvent) {
    window.addEventListener(
      adapter.appearanceEvent,
      () => {
        if (adapter.resolveBoardAspect) scaffold.setBoardAspect(adapter.resolveBoardAspect());
        render();
      },
      { signal: appearanceAbort.signal },
    );
  }

  render();
  scaffold.refit();
}

let appearanceAbort: AbortController | null = null;

// Global playback keys (arrows anywhere on the page, lichess-style), ignoring
// typing targets. The one move-nav key map lives with the bar (move-nav-bar.ts,
// #523); this name stays for the review surfaces and TV that install it.
export const installReviewKeyboard = installMoveNavKeyboard;

// ─────────────────────────────────────────────────────────────────────────────
// Board sizing (viewport-fill). Shared by every scaffold consumer.
// ─────────────────────────────────────────────────────────────────────────────

function fitPrimaryToViewport(
  stageEl: HTMLElement,
  aspect: number,
  maxPx?: number,
  opts?: { underboardOverflows?: boolean; phoneOneScreen?: boolean; onFitted?: () => void },
): void {
  scheduleAnimationFrame(() => {
    if (typeof window === 'undefined') return;
    const centerCol = stageEl.parentElement;
    const underboard = centerCol?.classList.contains('review-center-column')
      ? centerCol.querySelector<HTMLElement>('.review-underboard')
      : null;
    // Below-the-fold underboards (lichess analyse chart) don't shrink the board:
    // they contribute 0 to the height budget and the page scrolls to them.
    // On the phone stack the underboard sits below the arrows and the moves,
    // so it never shares the board's screen and must not shrink it either.
    const stacked = col1Stacked(stageEl);
    // A board note is read with the board, so it shares the board's screen (the
    // phone stack measures it in oneScreenBoardWidth).
    const boardNotePx =
      (!stacked &&
        centerCol?.querySelector<HTMLElement>(':scope > .review-board-note')?.offsetHeight) ||
      0;
    const underboardPx =
      boardNotePx +
      (underboard && !opts?.underboardOverflows && !stacked
        ? underboard.getBoundingClientRect().height + STACK_GAP_PX
        : 0);
    const cluster = stageEl.closest<HTMLElement>('.review-shell__cluster');
    const seatRowsTopPx = cluster
      ? Number.parseFloat(getComputedStyle(cluster).paddingTop) || 0
      : 0;
    // An embedded review starts below its host's header, not under the site
    // nav, so the board fits the height left beneath that header, never less
    // than a readable board.
    // One column (a phone) scrolls past the header to a full-width board.
    const embeddedShell = cluster?.closest<HTMLElement>('.review-shell--embedded');
    const hostHeaderPx =
      cluster && embeddedShell && embeddedShell.clientWidth >= EMBED_TWO_COLUMN_MIN_PX
        ? Math.round(
            Math.min(
              Math.max(0, cluster.getBoundingClientRect().top + window.scrollY - EMBED_BASE_TOP_PX),
              Math.max(0, window.innerHeight - VIEWPORT_CHROME_PX - EMBED_MIN_BOARD_H_PX),
            ),
          )
        : 0;
    if (cluster) {
      const baseChrome = Number(cluster.dataset.uniBaseChrome ?? '0') || 0;
      cluster.style.setProperty(
        '--uni-board-chrome-h',
        `${baseChrome + Math.round(underboardPx) + hostHeaderPx + seatRowsTopPx}px`,
      );
    }
    const available =
      window.innerHeight - VIEWPORT_CHROME_PX - underboardPx - hostHeaderPx - seatRowsTopPx;
    const slot = stageEl.querySelector<HTMLElement>('.review-stage__slot--primary');
    if (available <= 0 || !slot) return;
    const visibleStageRows = [...stageEl.children].filter(
      (child) => child.getBoundingClientRect().height > 0,
    );
    const gaps = Math.max(0, visibleStageRows.length - 1) * STACK_GAP_PX;
    const contentHeight =
      visibleStageRows.reduce((h, child) => h + child.getBoundingClientRect().height, 0) + gaps;
    const currentWidth = slot.getBoundingClientRect().width;
    const flankBoard = slot.querySelector<HTMLElement>('.review-flank__board');
    const boardWidth = flankBoard ? flankBoard.getBoundingClientRect().width : currentWidth;
    const flankCols = flankBoard
      ? [...slot.querySelectorAll<HTMLElement>('.review-flank__col')]
      : [];
    const flankPx = flankCols.reduce(
      (width, col) => width + col.getBoundingClientRect().width + FLANK_GAP_PX,
      0,
    );
    const nonBoardChrome = Math.max(0, contentHeight - boardWidth / aspect);
    const centerEl = stageEl.closest<HTMLElement>('.review-shell__center');
    const gaugePx = stageEl.querySelector('.review-eval-bar') ? EVAL_GAUGE_PX : 0;
    // A dissolved center column has no box (width 0): the cluster is the column.
    const columnEl = stacked ? cluster : centerEl;
    const measuredCap = columnEl ? columnEl.getBoundingClientRect().width - gaugePx : 0;
    const widthCap =
      measuredCap > 0 ? measuredCap : Math.max(240, window.innerWidth - RAILS_AND_GUTTERS_PX);
    const targetBoardWidth = Math.floor(
      (available - nonBoardChrome - 6) * aspect * currentBoardScale(),
    );
    const oneScreenWidth =
      opts?.phoneOneScreen && stacked
        ? oneScreenBoardWidth(stageEl, boardWidth / aspect, aspect)
        : Number.POSITIVE_INFINITY;
    const targetWidth = Math.max(
      160,
      Math.min(
        widthCap,
        maxPx ?? Number.POSITIVE_INFINITY,
        targetBoardWidth + flankPx,
        oneScreenWidth + flankPx,
      ),
    );
    stageEl.style.setProperty('--review-stage-primary-max', `${targetWidth}px`);
    stageEl
      .closest<HTMLElement>('.review-shell__cluster')
      ?.style.setProperty('--uni-board-fit-w', `${targetWidth}px`);
    // The note takes the room a full-width board leaves. Only its one-line
    // minimum participates in fitting, so a tall phone never shrinks its board
    // to accommodate the note's previous height after a resize.
    const studyShell = stageEl.closest<HTMLElement>('.review-shell--study');
    if (studyShell && window.matchMedia?.(PHONE_QUERY).matches) {
      const note = studyShell.querySelector<HTMLElement>(
        '.review-comment-panel--study:not([hidden])',
      );
      const dock = studyShell.parentElement?.querySelector<HTMLElement>('.study-phone-dock');
      const moves = studyShell.querySelector<HTMLElement>('.review-move-list');
      if (note && dock && moves) {
        const gap = cluster ? Number.parseFloat(getComputedStyle(cluster).rowGap) || 0 : 0;
        const remaining =
          dock.getBoundingClientRect().top - moves.getBoundingClientRect().bottom - gap - 2;
        studyShell.style.setProperty(
          '--study-note-height',
          `${Math.max(30, Math.floor(remaining))}px`,
        );
      }
    }
    opts?.onFitted?.();
  });
}
// Matches .board-resize-grip. The box sits flush in the corner; its lines are
// drawn a little inside it (board-resize.css).
const GRIP_SIZE_PX = 20;

/**
 * Put the resize grip in the primary board's bottom-right corner, inside the
 * board, and show it. A no-op while the stage has no laid-out primary slot.
 */
export function placeReviewGrip(stageEl: HTMLElement, grip: HTMLElement): void {
  const slot = stageEl.querySelector<HTMLElement>('.review-stage__slot--primary');
  if (!slot) return;
  const slotRect = slot.getBoundingClientRect();
  const stageRect = stageEl.getBoundingClientRect();
  if (slotRect.width === 0 || stageRect.width === 0) return;
  grip.style.right = `${Math.max(0, stageRect.right - slotRect.right)}px`;
  grip.style.bottom = 'auto';
  // Fog review keeps its "viewing as" row inside the slot, under the board, so
  // there the corner is the board's own (the slot's in-flow child that isn't
  // the row), or the grip sits on the row's button.
  const pov = slot.querySelector<HTMLElement>(':scope > .review-pov');
  const board = pov
    ? Array.from(slot.children).find((child) => {
        const position = getComputedStyle(child).position;
        return child !== pov && position !== 'absolute' && position !== 'fixed';
      })
    : undefined;
  const bottom = board
    ? board.getBoundingClientRect().bottom
    : (pov?.getBoundingClientRect().top ?? slotRect.bottom);
  grip.style.top = `${bottom - stageRect.top - GRIP_SIZE_PX}px`;
  grip.classList.remove('board-resize-grip--unplaced');
}

/** The widest board that keeps the phone stack, from the board down to the
 *  move list and the shell's bottom padding, inside the viewport (#619). What
 *  sits between the board and the move list (seat row, arrow bar, gaps) does
 *  not change with the board's size, so one measurement settles it. The engine
 *  row under the move strip counts (reserved while the engine is off); the
 *  engine card lives in the More sheet. Standalone analysis also reserves its
 *  fixed toolbar. Phones only:
 *  the 601-799px stack keeps its full move list and its board size. */
export function oneScreenBoardWidth(
  stageEl: HTMLElement,
  boardHeight: number,
  aspect: number,
): number {
  if (typeof window.matchMedia !== 'function' || !window.matchMedia(PHONE_QUERY).matches) {
    return Number.POSITIVE_INFINITY;
  }
  const shell = stageEl.closest<HTMLElement>('.review-shell');
  const moves = shell?.querySelector<HTMLElement>('.review-rail-main .review-move-list');
  if (!shell || !moves || boardHeight <= 0) return Number.POSITIVE_INFINITY;
  const stageTop = stageEl.getBoundingClientRect().top + window.scrollY;
  const dockSpace =
    shell.querySelector('.review-phone-spacer')?.getBoundingClientRect().height ?? 0;
  // The engine row sits under the move strip on both phone surfaces (#1312),
  // its row kept while the engine is off, so it counts whatever the engine does.
  const engineRow = shell.querySelector<HTMLElement>('.review-rail-main > .analysis-engine-bar');
  const engineRect = engineRow?.getBoundingClientRect();
  const stackBottom = Math.max(
    moves.getBoundingClientRect().bottom,
    engineRect && engineRect.height > 0 ? engineRect.bottom : 0,
  );
  const belowBoard = stackBottom - stageEl.getBoundingClientRect().top - dockSpace;
  const shellBottomPad = Number.parseFloat(getComputedStyle(shell).paddingBottom) || 0;
  const phonePage = shell.closest<HTMLElement>('.has-analysis-phone-bar');
  const pageBottomPad = phonePage
    ? Number.parseFloat(getComputedStyle(phonePage).paddingBottom) || 0
    : 0;
  const studyDock = shell.classList.contains('review-shell--study')
    ? shell.parentElement?.querySelector<HTMLElement>('.study-phone-dock')
    : null;
  const studyNote = shell.querySelector<HTMLElement>('.review-comment-panel--study:not([hidden])');
  const noteGap = studyNote
    ? Number.parseFloat(
        getComputedStyle(shell.querySelector('.review-shell__cluster') ?? shell).rowGap,
      ) || 0
    : 0;
  const viewportBottom = studyDock?.getBoundingClientRect().top ?? window.innerHeight;
  const room =
    viewportBottom -
    stageTop -
    shellBottomPad -
    pageBottomPad -
    (belowBoard - boardHeight) -
    (studyNote ? 30 + noteGap : 0);
  if (room <= 0) return Number.POSITIVE_INFINITY;
  return Math.floor((room - 2) * aspect * currentBoardScale());
}

function scheduleAnimationFrame(callback: () => void): void {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(callback);
    return;
  }
  setTimeout(callback, 0);
}

function applyBoardSizing(
  stageEl: HTMLElement,
  config: SizingInput,
  materialOutsideBoard = false,
  primaryChromeHidden = false,
): void {
  const aspect = config.boardAspect;
  const extraPerBoard = materialOutsideBoard ? 0 : (config.boardChromePx ?? 0);
  const secondaryWidth = config.secondaryWidthPx ?? SECONDARY_WIDTH_PX;
  const hasSecondaries = config.boards.some((board) => board.tier === 'secondary');
  const secondaryStackPx = hasSecondaries
    ? STACK_GAP_PX + SECONDARY_LABEL_PX + Math.round(secondaryWidth / aspect) + extraPerBoard
    : 0;
  const primaryChromePx = primaryChromeHidden ? 0 : PRIMARY_LABEL_PX;
  const chromePx = NAV_AND_PADDING_PX + primaryChromePx + extraPerBoard + secondaryStackPx;
  const cluster = stageEl.closest<HTMLElement>('.review-shell__cluster');
  if (cluster) {
    cluster.style.setProperty('--uni-board-aspect', aspect.toFixed(4));
    const baseChrome = Math.max(0, chromePx - VIEWPORT_CHROME_PX);
    cluster.dataset.uniBaseChrome = String(baseChrome);
    cluster.style.setProperty('--uni-board-chrome-h', `${baseChrome}px`);
    cluster.style.removeProperty('--uni-board-fit-w');
  }
  stageEl.style.setProperty(
    '--review-stage-primary-max',
    `calc(min(max(240px, calc(100vw - ${RAILS_AND_GUTTERS_PX}px)), calc((100svh - ${chromePx}px) * ${aspect.toFixed(4)})) * var(--uni-board-scale, 1))`,
  );
  stageEl.style.setProperty('--review-stage-secondary-max', `${secondaryWidth}px`);
  stageEl.style.setProperty('--capture-cols', String(config.boardCols ?? 12));
}

// ─────────────────────────────────────────────────────────────────────────────
// Rail composition.
// ─────────────────────────────────────────────────────────────────────────────

/* Returns the left rail's groups in order. `details` (the spectator chat) comes
   back as its OWN group rather than a third card in the primary one: on col1 the
   shell splits the two, so "who played, who won" lands under the board while the
   chat drops past the move list. Same visual stack on desktop (the rail is a
   12px-gap flex column either way). */
function infoRail(config: {
  metaCard?: HTMLElement;
  eyebrow?: string;
  title: string;
  summary: string;
  actions?: HTMLElement;
  details?: HTMLElement;
}): HTMLElement[] {
  const deferred = config.details ? [deferredRailGroup([config.details])] : [];
  if (config.metaCard) {
    const actions = config.actions;
    const actionsCard = actions ? document.createElement('div') : null;
    if (actionsCard && actions) {
      actionsCard.className = 'review-actions review-actions--rail';
      actionsCard.append(actions);
    }
    return [railGroup([config.metaCard, ...(actionsCard ? [actionsCard] : [])]), ...deferred];
  }
  const card = document.createElement('section');
  card.className = 'review-info-card';
  // An explicitly empty eyebrow ('') suppresses the row (the study page leads
  // with its title); undefined keeps the default label.
  if (config.eyebrow !== '') {
    const eyebrow = document.createElement('p');
    eyebrow.className = 'review-info-card__eyebrow';
    eyebrow.textContent = config.eyebrow ?? 'Game review';
    card.append(eyebrow);
  }
  const title = document.createElement('h1');
  title.className = 'review-info-card__title';
  title.textContent = config.title;
  const summary = document.createElement('p');
  summary.className = 'review-info-card__summary';
  summary.textContent = config.summary;
  card.append(title, summary);
  if (config.actions) card.append(config.actions);
  return [railGroup([card]), ...deferred];
}

function railGroup(children: HTMLElement[]): HTMLElement {
  const group = document.createElement('div');
  group.className = 'review-rail-group';
  group.append(...children);
  return group;
}

/** A rail group the phone stack pushes below the move list. */
function deferredRailGroup(children: HTMLElement[]): HTMLElement {
  const group = railGroup(children);
  group.classList.add('review-rail-group--deferred');
  return group;
}

/** Cluster class that opts a scaffold into the col1 phone stack. Only the
 *  scaffold sets it: the live room and /watch share the cluster classes but put
 *  other things in the rails, and dissolving those scrambles their stack. */
export const COL1_STACK_CLASS = 'review-shell__cluster--col1-stack';

/** The rows of the col1 phone stack, top to bottom. review-shell.css gives each
 *  one an `order`; the left rail's groups follow as `side` and `aside`. */
export const COL1_AREAS = [
  'board',
  'note',
  'nav',
  'moves',
  'extra',
  'under',
  'side',
  'summary',
  'aside',
] as const;

/** The areas the scaffold tags; `side` and `aside` are the left rail's groups,
 *  placed by their own classes. */
type Col1Area = Exclude<(typeof COL1_AREAS)[number], 'side' | 'aside'>;

function markCol1Areas(pieces: Partial<Record<Col1Area, HTMLElement>>): void {
  for (const [area, el] of Object.entries(pieces)) {
    if (el) el.dataset.col1Area = area;
  }
}

/** True when the phone stack has dissolved the center column, so the board is
 *  a row of its own and nothing beside or under it shares its height budget. */
function col1Stacked(stageEl: HTMLElement): boolean {
  const center = stageEl.closest<HTMLElement>('.review-shell__center');
  return Boolean(center && getComputedStyle(center).display === 'contents');
}

function centerColumn(
  stageEl: HTMLElement,
  boardNote?: HTMLElement,
  underboard?: HTMLElement,
): HTMLElement {
  const col = document.createElement('div');
  col.className = 'review-center-column';
  underboard?.classList.add('review-underboard');
  boardNote?.classList.add('review-board-note');
  col.append(...[stageEl, boardNote, underboard].filter((el): el is HTMLElement => el != null));
  return col;
}

// ─────────────────────────────────────────────────────────────────────────────
// Navigation bars.
// ─────────────────────────────────────────────────────────────────────────────

function scrubButton(text: string, label: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'review-scrubber__button';
  button.setAttribute('aria-label', label);
  button.textContent = text;
  return button;
}

/** A scrubber-styled nav bar for a non-linear (tree) controller: the same
 *  |< < > >| Flip chrome as the postgame, with a free-form status label. */
export function createReviewNavBar(handlers: {
  first(): void;
  previous(): void;
  next(): void;
  last(): void;
  flip(): void;
}): {
  el: HTMLElement;
  status: HTMLElement;
  setBounds(state: { atStart: boolean; atEnd: boolean }): void;
} {
  const el = document.createElement('div');
  el.className = 'review-scrubber';
  const status = document.createElement('span');
  status.className = 'review-scrubber__status';
  status.setAttribute('aria-live', 'polite');
  const first = scrubButton('|<', 'First move');
  const previous = scrubButton('<', 'Previous move');
  const next = scrubButton('>', 'Next move');
  const last = scrubButton('>|', 'End of line');
  const flip = scrubButton('Flip', t('review.flipBoard'));
  flip.title = `${t('review.flipBoard')} (f)`;
  first.addEventListener('click', handlers.first);
  previous.addEventListener('click', handlers.previous);
  next.addEventListener('click', handlers.next);
  last.addEventListener('click', handlers.last);
  flip.addEventListener('click', handlers.flip);
  el.append(status, first, previous, next, last, flip);
  return {
    el,
    status,
    setBounds({ atStart, atEnd }) {
      first.disabled = atStart;
      previous.disabled = atStart;
      next.disabled = atEnd;
      last.disabled = atEnd;
    },
  };
}
