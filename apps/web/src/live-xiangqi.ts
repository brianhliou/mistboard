// Live multiplayer room client for standard Xiangqi (9x10) — an OPEN-INFORMATION
// tenant on the generic live-client core (variant-tenant/live-client.ts owns
// bootstrap, frame application, renderAll skeleton, the replay CAPTURE
// controller, and the two-column move list). This module keeps what is genuinely
// the live room's: seat-gated click/drag wiring, sounds, and replay capture.
// The intersection-board SVG (grid, river, last-move, selection, hints, pieces)
// and the pure click-to-move decision live in xiangqi-board.ts; this module
// re-exports renderXiangqiBoardSvg for its existing importers (watch replay,
// broadcast, postgame).
//
// Unlike Dark Xiangqi there is NO fog: every player and spectator receives the
// full truth board (plain pieces, no shrouding), so there is no fog mask, no
// shrouded entries, and no visible-square gating.

import {
  applyStandardXiangqiMove,
  applyStandardXiangqiRuledMove,
  coordOf,
  createStandardXiangqiStateFromSetup,
  formatXiangqiMoves,
  getStandardXiangqiPlayerView,
  type StandardXiangqiGameState,
  type StandardXiangqiPlayerView,
  standardXiangqiCheckedGeneral,
  XIANGQI_SPEC_ID,
  type XiangqiColor,
  type XiangqiMove,
  type XiangqiPieceRole,
  type XiangqiSquare,
} from '@mistboard/game';
import './live-xiangqi.css';
import { xiangqiEnabled } from './feature-flags.js';
import { finishBadgesForResult, generalSquareOn } from './live-finish-badges.js';
import { playSound } from './live-sound.js';
import type { LiveRefs } from './live-state.js';
import {
  createXiangqiCheckBubble,
  type XiangqiCheckBubble,
  type XiangqiCheckNotice,
  xiangqiCheckNoticeForMove,
  xiangqiCheckNoticeForTap,
} from './live-xiangqi-check-bubble.js';
import {
  createXiangqiRepetitionPrompt,
  xiangqiRepetitionLossForMove,
} from './live-xiangqi-repetition-warning.js';
import {
  maybePlayXiangqiSnapshotSound,
  resetXiangqiSoundState,
  soundForOwnXiangqiMove,
} from './live-xiangqi-sound.js';
import { fillCapturedPoolWith } from './review/captured-pool.js';
import { xiangqiAppearanceChangedEvent } from './theme.js';
import {
  annotationOwner,
  type BoardAnnotations,
  drawnBoardOverlays,
  installBoardAnnotations,
} from './variant-tenant/board-annotations.js';
import { installBoardDrag } from './variant-tenant/board-drag.js';
import type { TenantPageRoom } from './variant-tenant/deferred-room.js';
import {
  createTenantLiveClient,
  type TenantLiveClientContext,
  type TenantLiveEvent,
  type TenantMovePlayed,
} from './variant-tenant/live-client.js';
import type { TenantReasonKey, WebVariantTenant } from './variant-tenant/room-chrome.js';
import { installSelectionClickAway } from './variant-tenant/selection-click-away.js';
import {
  animateXiangqiBoardMove,
  isXiangqiColor,
  XIANGQI_PIECE_SIZE,
  xiangqiBoardSvg,
  xiangqiClickResult,
  xiangqiPieceGhostSvg,
} from './xiangqi-board.js';
import { xiangqiCapturedFromBoard } from './xiangqi-captures.js';
import { currentXiangqiNotationStyle, xiangqiNotationChangedEvent } from './xiangqi-notation.js';
import { renderXiangqiPiece } from './xiangqi-pieces.js';

// Board SVG + click decision are canonical in xiangqi-board.ts; re-exported here
// for the existing importers of this module.
export {
  renderXiangqiBoardSvg,
  type XiangqiClickResult,
  xiangqiClickResult,
} from './xiangqi-board.js';

import { drawsCrossedSoldier } from './xiangqi-crossed-soldier.js';

type XiangqiMoveEvent = TenantMovePlayed<XiangqiColor, XiangqiMove>;

// ── Xiangqi-owned interaction/render state ───────────────────────────────────

let core: TenantLiveClientContext<XiangqiColor, StandardXiangqiPlayerView> | null = null;
// Snapshot extras that ride the frame (read by the chrome + play-again body).
let roomMode: 'pve' | 'pvp' = 'pvp';
let pveEngineId: string | null = null;
let selectedSquare: XiangqiSquare | null = null;
// The square a piece is being dragged from. The renderer keeps a dim source
// shadow while the shared drag layer shows the floating ghost.
let draggingFrom: XiangqiSquare | null = null;
// Right-click arrows/circles the player drew on this board.
let annotations: BoardAnnotations | null = null;
// The confirm prompt before a move that loses by perpetual check or chase.
let repetitionPrompt: ReturnType<typeof createXiangqiRepetitionPrompt> | null = null;
// The board bubble saying why the check rule refuses a move (#1468).
let checkBubble: XiangqiCheckBubble | null = null;

// ── Shared tenant room chrome config ─────────────────────────────────────────

const xiangqiWebTenant: WebVariantTenant<XiangqiColor> = {
  undoAgainstBot: true,
  displayName: 'variant.xiangqi.name',
  colors: ['red', 'black'],
  isColor: isXiangqiColor,
  oppositeColor: (color) => (color === 'red' ? 'black' : 'red'),
  enabled: xiangqiEnabled,
  reviewUrl: (roomId) => `/xiangqi/game/${encodeURIComponent(roomId)}`,
  reasonPhrase: xiangqiReasonPhrase,
  spectatorBody: 'live.spectatorFullBoard',
  selectInstruction: 'live.selectPieceThenDestination',
};

// Total over the reasons the standard kernel and the room emit, so the end line
// never falls back to "the game rules" for a reason the game knows.
export function xiangqiReasonPhrase(reason: string): TenantReasonKey {
  switch (reason) {
    case 'checkmate':
      return 'result.checkmate';
    case 'stalemate':
      return 'result.stalemate';
    case 'general-captured':
      return 'result.generalCapture';
    case 'timeout':
      return 'result.timeout';
    case 'resignation':
      return 'result.resignation';
    case 'abandonment':
      return 'result.abandonment';
    case 'repetition':
      return 'result.threefoldRepetition';
    case 'chasing':
      return 'result.perpetualCheck';
    case 'perpetual-chase':
      return 'result.perpetualChase';
    case 'progress-clock':
      return 'result.noCaptureLimit';
    default:
      return 'result.gameRules';
  }
}

/** The board after this seat's own move, drawn at the click (#1397). The
 *  board is open, so the kernel knows the result; the repetition and
 *  no-capture counts need the history, so those finishes come with the
 *  server's answer. */
function viewAfterOwnXiangqiMove(
  view: StandardXiangqiPlayerView,
  payload: unknown,
): StandardXiangqiPlayerView | null {
  const sent = payload as { from?: unknown; to?: unknown } | null;
  const move = view.legalMoves.find((legal) => legal.from === sent?.from && legal.to === sent?.to);
  if (!move) return null;
  const state: StandardXiangqiGameState = {
    id: view.id,
    board: view.board,
    status: view.status,
    moveNumber: view.moveNumber,
    progressClock: 0,
    positionCounts: {},
    ...(view.lastMove ? { lastMove: view.lastMove } : {}),
  };
  const next = applyStandardXiangqiMove(state, move);
  return next === state ? null : getStandardXiangqiPlayerView(next, view.perspective);
}

const client = createTenantLiveClient<XiangqiColor, StandardXiangqiPlayerView, XiangqiMove>({
  tenant: xiangqiWebTenant,
  gameSpecId: XIANGQI_SPEC_ID,
  defaultRoomId: 'xq_dev',
  flippable: true,
  boardClass: 'xiangqi-live-board',
  ownMove: { mode: 'instant', predict: viewAfterOwnXiangqiMove },
  // The server sends roomMode + the bot's engine id on every frame; before
  // 2026-09-30 this client ignored them, so a finished bot game read as PvP and
  // its "Play again" opened a friend room instead of the same bot.
  chrome: {
    roomMode: () => roomMode,
  },
  playAgainRequestBody: (state) => ({
    mode: roomMode,
    gameSpecId: XIANGQI_SPEC_ID,
    preferredColor: 'random',
    ...(roomMode === 'pve' && pveEngineId ? { engineId: pveEngineId } : {}),
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  onFrame: (frame) => {
    if (frame.roomMode === 'pve' || frame.roomMode === 'pvp') roomMode = frame.roomMode;
    if (typeof frame.pveEngineId === 'string') pveEngineId = frame.pveEngineId;
  },
  onSnapshotApplied: () => {
    if (core) maybePlayXiangqiSnapshotSound(core.state.view, core.state.seat);
  },
  onEventApplied: () => {
    if (core) maybePlayXiangqiSnapshotSound(core.state.view, core.state.seat);
  },
  resetSounds: resetXiangqiSoundState,
  resetState: () => {
    roomMode = 'pvp';
    pveEngineId = null;
    selectedSquare = null;
    draggingFrom = null;
    checkBubble?.clear();
  },
  renderBoard,
  renderExtras: renderCaptureStrips,
  // Piece glides (pieceAnimation pref). Live: only REMOTE moves animate — own
  // moves are drawn at the click (#1397), so animating the server echo would
  // double-play them. Spectators see both sides glide.
  // Scrubs: adjacent forward steps glide the stepped-into move; back steps
  // reverse-glide the undone move (the previous view's lastMove). Skipped
  // mid-drag so a glide never fights the drag ghost.
  finishBadges: (view) =>
    view.status.type === 'finished'
      ? finishBadgesForResult({
          variant: XIANGQI_SPEC_ID,
          colors: xiangqiWebTenant.colors,
          winner: view.status.winner,
          reason: view.status.reason,
          generalSquare: (color) => generalSquareOn(view.board, color),
        })
      : [],
  animateBoard: (liveRefs, view, takePendingAnimation) => {
    if (!view || draggingFrom) return;
    const pending = takePendingAnimation();
    if (!pending) return;
    const perspective = core?.orientation() ?? view.perspective;
    if (pending.kind === 'live') {
      if (pending.color === core?.state.seat) return;
      animateXiangqiBoardMove(liveRefs.board, pending.move, perspective);
      return;
    }
    if (pending.direction === 'forward') {
      if (view.lastMove) animateXiangqiBoardMove(liveRefs.board, view.lastMove, perspective);
      return;
    }
    const undone = pending.prevView?.lastMove;
    if (undone) animateXiangqiBoardMove(liveRefs.board, undone, perspective, { reverse: true });
  },
  onDisabled: () => {
    selectedSquare = null;
  },
  setup: (ctx) => {
    core = ctx;
    repetitionPrompt = createXiangqiRepetitionPrompt(() => ctx.renderAll());
    checkBubble = createXiangqiCheckBubble(ctx.refs.board);
    installXiangqiBoardInteraction(ctx.refs);
    installSelectionClickAway({
      roots: () => [core?.refs.board],
      hasSelection: () => selectedSquare !== null,
      clearSelection: () => {
        selectedSquare = null;
        draggingFrom = null;
        if (core) renderBoard(core.refs, core.displayedView());
      },
    });
    // The theme gear changes the notation mid-game; relabel the list in place.
    window.addEventListener(xiangqiNotationChangedEvent, () => ctx.renderAll());
    // Board appearance (layout, colour, start markers, piece set) also changes
    // mid-game; every sibling xiangqi room re-renders on it, this one did not.
    window.addEventListener(xiangqiAppearanceChangedEvent, ctx.renderAll);
  },
  moveList: {
    rowClass: 'move-row xiangqi-move-row',
    cellPrefix: 'xiangqi-move-row',
    listClass: 'xiangqi-move-list',
    masked: false,
    notate: (move) => `${move.from}-${move.to}`,
    // The reader's notation (algebraic by default) needs the pre-move board;
    // the live room always starts from the opening, so replay the line.
    notateLine: (moves) => formatXiangqiMoves(moves, currentXiangqiNotationStyle()),
    isMoveEvent: isXiangqiMoveEvent,
  },
  replayCapture: {
    positionKey: replayPositionKey,
    plyForView: (view, ctx) => {
      if (view.status.type === 'playing') {
        const completedFullMoves = Math.max(0, view.moveNumber - 1);
        return completedFullMoves * 2 + (view.status.turn === 'black' ? 1 : 0);
      }
      if (ctx.positionChanged && view.lastMove) return ctx.latestPly + 1;
      return ctx.latestPly;
    },
  },
  // Perfect information: the event log carries every move unredacted, so the
  // full per-ply history is rebuilt through the standard kernel on mount and
  // after every reconnect (#80). Same client-held data, no new server payload.
  replayHistory: {
    rebuild: ({ events, view, state }) => {
      const perspective = isXiangqiColor(state.seat) ? state.seat : view.perspective;
      let gameState = createStandardXiangqiStateFromSetup(view.id, view);
      const snapshots = [{ ply: 0, view: getStandardXiangqiPlayerView(gameState, perspective) }];
      for (const event of events) {
        if (!isXiangqiMoveEvent(event)) continue;
        // The room's own ruling, so a scrub to the last ply of a perpetual
        // check or chase shows the loss the server gave, not a draw.
        const next = applyStandardXiangqiRuledMove(gameState, event.move);
        if (next === gameState) return null; // kernel rejected: keep captured history
        gameState = next;
        snapshots.push({
          ply: snapshots.length,
          view: getStandardXiangqiPlayerView(gameState, perspective),
        });
      }
      return snapshots;
    },
  },
});

export function bootstrapXiangqiLiveRoom(page?: TenantPageRoom): void {
  client.bootstrap(page);
}

// ── Rendering ────────────────────────────────────────────────────────────────

// Each seat's strip shows the pieces that player captured (top strip = the
// bottom side's lost pieces), as in the jieqi and Fog rooms. Read off the
// displayed board, so a scrub back shows the captures as they stood then.
function renderCaptureStrips(liveRefs: LiveRefs, view: StandardXiangqiPlayerView | null): void {
  liveRefs.capturesTop.replaceChildren();
  liveRefs.capturesBottom.replaceChildren();
  liveRefs.capturesTop.classList.remove('has-captures');
  liveRefs.capturesBottom.classList.remove('has-captures');
  if (!view) return;
  const bottom = core?.orientation() ?? view.perspective;
  const top: XiangqiColor = bottom === 'red' ? 'black' : 'red';
  const captured = xiangqiCapturedFromBoard(view.board);
  const glyph = (piece: { color: XiangqiColor; role: XiangqiPieceRole }) =>
    renderXiangqiPiece(piece, { ariaLabel: `${piece.color} ${piece.role}` });
  fillCapturedPoolWith(liveRefs.capturesTop, captured, bottom, glyph);
  fillCapturedPoolWith(liveRefs.capturesBottom, captured, top, glyph);
}

function renderBoard(liveRefs: LiveRefs, view: StandardXiangqiPlayerView | null): void {
  liveRefs.board.className = 'board xiangqi-live-board';
  liveRefs.board.setAttribute('aria-label', 'Xiangqi board');
  if (!view) {
    checkBubble?.clear();
    liveRefs.board.replaceChildren();
    return;
  }

  repetitionPrompt?.update(promptableView());
  const perspective = core?.orientation() ?? view.perspective;
  const drawn = drawnBoardOverlays<XiangqiSquare>(annotations?.shapes() ?? []);
  liveRefs.board.innerHTML = xiangqiBoardSvg(view, perspective, {
    interactive: true,
    selectedSquare,
    draggingFrom,
    arrows: drawn.arrows,
    markers: drawn.markers,
    checkSquare: standardXiangqiCheckedGeneral(view.board, view.status),
  });
  // Click + drag are delegated to the persistent board container once at mount
  // (installXiangqiBoardInteraction), so they survive these innerHTML re-renders.
  // The check bubble is only for the seat's own live turn; a move, a scrub or
  // the game's end takes it down.
  if (core?.canActNow()) checkBubble?.sync();
  else checkBubble?.clear();
}

/** The check-rule notice for a tap, read before the tap changes the selection. */
function tapCheckNotice(
  view: StandardXiangqiPlayerView,
  square: XiangqiSquare,
): XiangqiCheckNotice | null {
  if (!core?.canActNow() || core.connection() !== 'connected') return null;
  return xiangqiCheckNoticeForTap(view, core.state.seat, selectedSquare, square);
}

/** The check-rule notice for a drop that played nothing: the refused point, or
 *  the dragged piece itself when it has no legal move. */
function dropCheckNotice(
  view: StandardXiangqiPlayerView,
  from: XiangqiSquare,
  to: XiangqiSquare | null,
): XiangqiCheckNotice | null {
  if (!core?.canActNow() || core.connection() !== 'connected') return null;
  const seat = core.state.seat;
  return (
    (to ? xiangqiCheckNoticeForMove(view, seat, from, to) : null) ??
    xiangqiCheckNoticeForTap(view, seat, null, from)
  );
}

// ── Interaction ──────────────────────────────────────────────────────────────

/** True when the click sent a move (which the board then draws played). */
function handleSquareClick(view: StandardXiangqiPlayerView, square: XiangqiSquare): boolean {
  // canActNow is false while this seat's own move waits on the server (#1397).
  if (!core?.canActNow() || core.connection() !== 'connected') return false;
  const result = xiangqiClickResult(view, core.state.seat, selectedSquare, square);
  if (result.kind === 'noop') return false;
  if (result.kind === 'select') {
    selectedSquare = result.square;
    return false;
  }
  if (result.kind === 'clear') {
    selectedSquare = null;
    return false;
  }
  selectedSquare = null;
  return requestXiangqiMove(view, result.move);
}

/** Sends an own move, first through the repetition prompt. True when it was
 *  sent now; a prompted move is sent on confirm. */
function requestXiangqiMove(view: StandardXiangqiPlayerView, move: XiangqiMove): boolean {
  const play = (): boolean => {
    if (!core?.canActNow() || core.connection() !== 'connected') return false;
    if (!core.send({ type: 'move', from: move.from, to: move.to })) return false;
    playSound(soundForOwnXiangqiMove(view, move));
    return true;
  };
  if (!repetitionPrompt) return play();
  let sent = false;
  let prompted = false;
  const now = repetitionPrompt.request(repetitionLoss(view, move), () => {
    sent = play();
    // A confirmed move is drawn played like any other own move.
    if (sent && prompted) core?.renderAll();
  });
  prompted = !now;
  return now && sent;
}

/** The live view the prompt may act on: the seat's own turn in a live,
 *  connected, unpaused room, at the latest ply. */
function promptableView(): StandardXiangqiPlayerView | null {
  const view = core?.state.view;
  if (!core || !view || view.status.type !== 'playing') return null;
  if (!core.replay.isLive() || core.connection() !== 'connected' || core.state.paused) return null;
  return view;
}

function repetitionLoss(view: StandardXiangqiPlayerView, move: XiangqiMove) {
  if (!core || promptableView() !== view) return null;
  // The live room starts from the opening, so the move list is each ply's
  // last move. A missing snapshot fails closed (no prompt).
  const moves: XiangqiMove[] = [];
  const latest = core.replay.latestPly();
  for (let ply = 1; ply <= latest; ply++) {
    const played = core.replay.viewAtPly(ply)?.lastMove;
    if (!played) return null;
    moves.push({ from: played.from, to: played.to });
  }
  return xiangqiRepetitionLossForMove(view, moves, move);
}

// Click + drag, delegated to the persistent board container once at mount so they
// survive every innerHTML re-render. Click is the existing select/move; drag lifts
// one of your pieces and drops it on a legal target. A tap that never crosses the
// movement threshold falls through to the click handler.
function installXiangqiBoardInteraction(liveRefs: LiveRefs): void {
  annotations = installBoardAnnotations({
    board: liveRefs.board,
    gameId: () => annotationOwner(core?.state.view),
    repaint: () => {
      const view = core?.displayedView();
      if (view) renderBoard(liveRefs, view);
    },
  });
  installBoardDrag({
    board: liveRefs.board,
    ghostSizePx: XIANGQI_PIECE_SIZE,
    onSquareClick: (square) => {
      const view = core?.state.view;
      if (!view) return;
      // Any tap is the next interaction: the last notice goes first.
      checkBubble?.clear();
      const notice = tapCheckNotice(view, square as XiangqiSquare);
      if (handleSquareClick(view, square as XiangqiSquare)) core?.renderAll();
      else renderBoard(liveRefs, core?.displayedView() ?? view);
      if (notice) checkBubble?.show(notice);
    },
    canDragFrom: (square) => canDragXiangqiPiece(square as XiangqiSquare),
    ghostHtml: (square) => {
      const piece = core?.state.view?.board[square as XiangqiSquare];
      if (!piece) return null;
      return xiangqiPieceGhostSvg(
        piece,
        drawsCrossedSoldier(piece, coordOf(square as XiangqiSquare).rank),
      );
    },
    onDragStart: (from) => {
      checkBubble?.clear();
      selectedSquare = from as XiangqiSquare;
      draggingFrom = from as XiangqiSquare;
      const view = core?.displayedView();
      if (view) renderBoard(liveRefs, view);
    },
    onDrop: (from, to) =>
      dropXiangqiPiece(liveRefs, from as XiangqiSquare, to as XiangqiSquare | null),
  });
}

// Your own piece can be lifted on your turn. (It snaps back if dropped somewhere
// it cannot move, so any of your pieces is draggable, not just ones with a legal
// move right now.)
function canDragXiangqiPiece(square: XiangqiSquare): boolean {
  const view = core?.state.view;
  if (!view || !core?.canActNow() || core.connection() !== 'connected') return false;
  if (!isXiangqiColor(core.state.seat)) return false;
  if (view.status.type !== 'playing' || view.status.turn !== core.state.seat) return false;
  const piece = view.board[square];
  if (!piece) return false;
  return piece.color === view.perspective;
}

function dropXiangqiPiece(liveRefs: LiveRefs, from: XiangqiSquare, to: XiangqiSquare | null): void {
  draggingFrom = null;
  const view = core?.state.view;
  const move = to && view ? view.legalMoves.find((m) => m.from === from && m.to === to) : undefined;
  selectedSquare = null;
  if (move && view && core?.canActNow() && requestXiangqiMove(view, move)) {
    core.renderAll();
    return;
  }
  const notice = !move && view ? dropCheckNotice(view, from, to) : null;
  const shown = core?.displayedView();
  if (shown) renderBoard(liveRefs, shown);
  if (notice) checkBubble?.show(notice);
}

// ── Notation + replay capture key ────────────────────────────────────────────

function isXiangqiMoveEvent(event: TenantLiveEvent): event is XiangqiMoveEvent {
  const move = (event as { move?: unknown }).move;
  return (
    event.type === 'move-played' &&
    isXiangqiColor((event as { color?: unknown }).color) &&
    typeof move === 'object' &&
    move !== null &&
    typeof (move as { from?: unknown }).from === 'string' &&
    typeof (move as { to?: unknown }).to === 'string'
  );
}

function replayPositionKey(view: StandardXiangqiPlayerView): string {
  const board = Object.entries(view.board)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([square, piece]) => [square, piece.color, piece.role]);
  return JSON.stringify({
    board,
    lastMove: view.lastMove ?? null,
    moveNumber: view.moveNumber,
    perspective: view.perspective,
    turn: view.status.type === 'playing' ? view.status.turn : view.status.type,
  });
}
