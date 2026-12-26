// Live multiplayer room client for banqi (半棋 / Chinese Dark Chess) — a
// SYMMETRIC-information tenant on the generic live-client core
// (variant-tenant/live-client.ts owns bootstrap, frame application, the
// renderAll skeleton, replay capture, and the two-column move list).
//
// Banqi positions are fully PUBLIC and a face-down tile carries NO colour or
// identity to anyone (the deal is the only hidden state, hidden from both seats
// equally). So this client carries NO fog: no fog mask, no visibleSquares, no
// opponent-move stripping, and the move list is unmasked. It renders the masked
// BanqiPlayerView the server sends; there is NO hidden-info logic client-side.
//
// This module keeps what is genuinely banqi's: the wire view type, board
// rendering (face-down tile-backs vs revealed pieces), click-to-flip / drag
// interaction (live-banqi-interaction.ts), the captured-pool panel, sounds, and
// the flip-aware move notation. Seats are first/second mover and the ink is
// bound by the opening flip — so player labels come from tenant.seatLabel and
// the captured pool groups by bound ink, not by seat name.

import type {
  BanqiChaseRule,
  BanqiColor,
  BanqiGameStatus,
  BanqiMove,
  BanqiPieceRole,
  BanqiSeat,
  BanqiSquare,
} from '@mistboard/game';
import { banqiMoveLabel, banqiMoveLabelOnBoard } from '@mistboard/game';
import './live-xiangqi.css';
import { createBanqiFinalReveal } from './banqi-final-reveal.js';
import './banqi-final-reveal.css';
import { renderBanqiMaterial } from './banqi-material.js';
import { banqiBoardAsPlayed } from './banqi-reveal-odds.js';
import { pieceFlipDurationMs } from './board-anim.js';
import { boardCoordinatesEnabled } from './display-preferences.js';
import { banqiEnabled } from './feature-flags.js';
import { setReplayRevealControl } from './game-table.js';
import { placeHiddenPoolUnderBoard } from './hidden-pool-placement.js';
import { t } from './i18n/catalog.js';
import {
  type BanqiChaseBubble,
  createBanqiChaseBubble,
  noticeReadMs,
} from './live-banqi-chase-bubble.js';
import { banqiClickResult, banqiForbiddenMove } from './live-banqi-interaction.js';
import {
  animateBanqiBoardMove,
  animateBanqiReveal,
  BANQI_PIECE_PX,
  banqiPieceGhostSvg,
  banqiRevealFlipSquare,
  installBanqiBoardStyles,
  renderBanqiBoardSvg,
} from './live-banqi-render.js';
import { rebuildFinishedBanqiHistory } from './live-banqi-replay-history.js';
import {
  maybePlayBanqiSnapshotSound,
  resetBanqiSoundState,
  soundForOwnBanqiMove,
} from './live-banqi-sound.js';
import { playSound } from './live-sound.js';
import type { LiveRefs } from './live-state.js';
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
import { adoptLiveHistory } from './variant-tenant/live-history.js';
import type {
  TenantReasonKey,
  TenantSeatKey,
  WebVariantTenant,
} from './variant-tenant/room-chrome.js';
import { installSelectionClickAway } from './variant-tenant/selection-click-away.js';

// ── Wire shapes (mirror BanqiPlayerView; board entries are faceDown-tagged) ──

type BanqiWireBoardEntry =
  | { color: BanqiColor; role: BanqiPieceRole; faceDown: false }
  | { faceDown: true };

type BanqiWireCaptured = { owner: BanqiColor; role: BanqiPieceRole };

export type BanqiWireView = {
  id: string;
  perspective: BanqiSeat;
  board: Partial<Record<BanqiSquare, BanqiWireBoardEntry>>;
  legalMoves: BanqiMove[];
  captured: BanqiWireCaptured[];
  status: BanqiGameStatus;
  ply: number;
  firstColor: BanqiColor | null;
  moveNumber: number;
  lastMove?: BanqiMove;
  // The 長捉 rule the game is played under; absent on a pre-rule game (rule off).
  chaseRule?: BanqiChaseRule;
  // The no-progress limit (plies without a capture or flip) the game draws at:
  // 60 since 2026-10-17; absent or 40 on an older game.
  noProgressLimit?: number;
  // The seat to move's board moves the 長捉 rule forbids right now; absent when
  // none, on the other seat's view, and for spectators.
  forbiddenMoves?: BanqiMove[];
};

type BanqiMoveEvent = TenantMovePlayed<BanqiSeat, BanqiMove>;

// ── Banqi-owned interaction/render state ─────────────────────────────────────

let core: TenantLiveClientContext<BanqiSeat, BanqiWireView> | null = null;
let finalReveal: ReturnType<typeof createBanqiFinalReveal> | null = null;
let revealUnmount: (() => void) | null = null;
let revealStatus: HTMLParagraphElement | null = null;
let selectedSquare: BanqiSquare | null = null;
// Right-click arrows/circles the player drew on this board.
let annotations: BoardAnnotations | null = null;
// The square a piece is being dragged from (its piece is lifted off the board so
// only the floating ghost shows). Null when not dragging.
let draggingFrom: BanqiSquare | null = null;
// The move the player tried that the 長捉 rule forbids: its ply and the cross's
// square. The notice is a bubble on the board over that square, up until the
// next selection, a move, a ply change, a click elsewhere, or noticeReadMs.
// Null when no notice is up.
let chaseNotice: { ply: number; square: BanqiSquare; from: BanqiSquare | null } | null = null;
let chaseNoticeTimer: ReturnType<typeof setTimeout> | null = null;
let chaseBubble: BanqiChaseBubble | null = null;
// Snapshot extras that ride the frame (read by the chrome + play-again body).
let roomMode: 'pve' | 'pvp' = 'pvp';
let pveEngineId: string | null = null;

// Banqi seats are first/second mover ('red' seat = first); the actual ink is bound by the
// opening flip (view.firstColor). The first-mover seat plays firstColor; the second-mover
// seat plays the opposite. Null until the flip binds.
export function banqiSeatInk(seat: BanqiSeat, view: BanqiWireView | null): BanqiColor | null {
  if (!view || view.firstColor === null) return null;
  return seat === 'red' ? view.firstColor : view.firstColor === 'red' ? 'black' : 'red';
}

// A seat's player label. Banqi's seat names are NOT colors, so labeling by seat shows the
// engine as "Red" even when it flipped black. Label by the bound ink once the flip
// assigns it, else by move order ("First"/"Second") — colors do not exist pre-flip.
function banqiSeatLabel(seat: BanqiSeat): TenantSeatKey {
  const ink = banqiLiveSeatInk(seat);
  if (ink) return ink === 'red' ? 'setup.red' : 'setup.black';
  return seat === 'red' ? 'setup.first' : 'setup.second';
}

// The ink for the CURRENT live view — what the meta card's player disc renders.
function banqiLiveSeatInk(seat: BanqiSeat): BanqiColor | null {
  return banqiSeatInk(seat, core?.state.view ?? null);
}

const banqiWebTenant: WebVariantTenant<BanqiSeat> = {
  displayName: 'variant.banqi.name',
  colors: ['red', 'black'],
  isColor: isBanqiSeat,
  oppositeColor: (color) => (color === 'red' ? 'black' : 'red'),
  enabled: banqiEnabled,
  reviewUrl: (roomId) => `/banqi/game/${encodeURIComponent(roomId)}`,
  reasonPhrase: banqiReasonPhrase,
  spectatorBody: 'live.spectatorNoPrivateInfo',
  selectInstruction: 'live.selectBanqi',
  // Banqi colors are assigned by the opening flip; label players by ink (or move order
  // before the flip), and surface the opening "to move" before the clock arms.
  seatLabel: banqiSeatLabel,
  seatInk: banqiLiveSeatInk,
  showPregameTurn: true,
};

/** The board after this seat's own move of a face-up piece, drawn at the
 *  click (#1397). A flip is never predicted: its face is the server's to tell.
 *  A face-up piece only lands on an empty square or takes a face-up enemy, so
 *  the mover knows the board it leaves. Whether it ends the game can turn on
 *  the face-down tiles, and the chase rule needs the history, so the drawn
 *  board stays in play and the server's answer carries both. */
function viewAfterOwnBanqiMove(view: BanqiWireView, payload: unknown): BanqiWireView | null {
  const sent = payload as { from?: unknown; to?: unknown } | null;
  const move = view.legalMoves.find((legal) => legal.from === sent?.from && legal.to === sent?.to);
  if (!move || move.from === move.to || view.status.type !== 'playing') return null;
  const moved = view.board[move.from];
  const target = view.board[move.to];
  if (!moved || moved.faceDown || target?.faceDown) return null;
  const board = { ...view.board, [move.to]: moved };
  delete board[move.from];
  const ply = view.ply + 1;
  const { forbiddenMoves: _forbidden, ...rest } = view;
  return {
    ...rest,
    board,
    captured: target
      ? [...view.captured, { owner: target.color, role: target.role }]
      : view.captured,
    legalMoves: [],
    ply,
    moveNumber: Math.floor(ply / 2) + 1,
    status: { type: 'playing', turn: ply % 2 === 0 ? 'red' : 'black' },
    lastMove: move,
  };
}

const client = createTenantLiveClient<BanqiSeat, BanqiWireView, BanqiMove>({
  tenant: banqiWebTenant,
  gameSpecId: 'banqi',
  defaultRoomId: 'bq_dev',
  boardClass: 'banqi-live-board',
  ownMove: { mode: 'instant', predict: viewAfterOwnBanqiMove },
  chrome: {
    roomMode: () => roomMode,
  },
  playAgainRequestBody: (state) => ({
    mode: roomMode,
    gameSpecId: 'banqi',
    // Swap who opens each rematch: the 'red' seat moves first, so request the seat opposite
    // this game's to alternate the opener (you and the engine take turns going first).
    preferredColor: isBanqiSeat(state.seat) ? (state.seat === 'red' ? 'black' : 'red') : 'random',
    ...(roomMode === 'pve' && pveEngineId ? { engineId: pveEngineId } : {}),
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  onFrame: (frame) => {
    if (frame.roomMode === 'pve' || frame.roomMode === 'pvp') roomMode = frame.roomMode;
    if (typeof frame.pveEngineId === 'string') pveEngineId = frame.pveEngineId;
  },
  onSnapshotApplied: () => {
    if (core) maybePlayBanqiSnapshotSound(core.state.view, core.state.seat);
  },
  onEventApplied: () => {
    if (core) maybePlayBanqiSnapshotSound(core.state.view, core.state.seat);
  },
  resetSounds: resetBanqiSoundState,
  resetState: () => {
    finalReveal?.dispose();
    finalReveal = null;
    revealUnmount?.();
    revealUnmount = null;
    revealStatus = null;
    selectedSquare = null;
    draggingFrom = null;
    clearChaseNotice();
    roomMode = 'pvp';
    pveEngineId = null;
  },
  renderBoard,
  // Piece glides (pieceAnimation pref). Live: only REMOTE moves animate -- an own
  // move already re-rendered synchronously at input time, so animating the server
  // echo would double-play it. Scrubs glide the stepped-into move forward and
  // reverse-glide the undone one. Skipped mid-drag so a glide never fights the
  // drag ghost. A live flip turns the tile over instead (#709), own flips
  // included: the face exists only from the server's echo, so the echo is the
  // first time anyone sees it.
  animateBoard: (liveRefs, view, takePendingAnimation) => {
    if (!view || draggingFrom) return;
    const pending = takePendingAnimation();
    if (!pending) return;
    if (pending.kind === 'live') {
      const flipped = banqiRevealFlipSquare(pending, view.board);
      if (flipped) {
        animateBanqiReveal(liveRefs.board, flipped);
        // Held for the core: the bot's instant reply waits for the turn-over.
        return pieceFlipDurationMs();
      }
      if (pending.color === core?.state.seat) return;
      animateBanqiBoardMove(liveRefs.board, pending.move);
      return;
    }
    if (pending.direction === 'forward') {
      const stepped = view.lastMove;
      if (!stepped) return;
      // A scrub onto a flip turns the tile over, as it did live.
      if (stepped.from === stepped.to) animateBanqiReveal(liveRefs.board, stepped.to);
      else animateBanqiBoardMove(liveRefs.board, stepped);
      return;
    }
    const undone = pending.prevView?.lastMove;
    if (undone && undone.from !== undone.to) {
      animateBanqiBoardMove(liveRefs.board, undone, { reverse: true });
    }
  },
  renderExtras: (refs, view) => {
    renderCapturedPools(refs, finalReveal?.state().view ?? view);
  },
  onDisabled: (refs) => {
    // renderCapturedPools ran before the enabled guard in the original, so it
    // paints even when the flag is off; then the selection clears.
    renderCapturedPools(refs, core?.displayedView() ?? null);
    selectedSquare = null;
  },
  setup: (ctx) => {
    core = ctx;
    const reveal = createBanqiFinalReveal({
      changed: ctx.renderAll,
      mounted: () => core === ctx && ctx.refs.board.isConnected,
    });
    finalReveal = reveal;
    revealStatus = document.createElement('p');
    revealStatus.className = 'banqi-reveal-status';
    revealStatus.dataset.banqiRevealStatus = '';
    revealStatus.setAttribute('role', 'status');
    revealStatus.setAttribute('aria-live', 'polite');
    revealStatus.hidden = true;
    ctx.refs.board.parentElement?.append(revealStatus);
    const unmount = () => {
      reveal.dispose();
      observer.disconnect();
      window.removeEventListener('pagehide', unmount);
    };
    const observer = new MutationObserver(() => {
      if (!ctx.refs.board.isConnected) unmount();
    });
    observer.observe(document.getElementById('app') ?? document.body, { childList: true });
    window.addEventListener('pagehide', unmount);
    revealUnmount = unmount;
    chaseBubble = createBanqiChaseBubble(ctx.refs.board);
    installBanqiBoardStyles();
    installBanqiBoardInteraction(ctx.refs);
    placeHiddenPoolUnderBoard(ctx.refs);
    // Repaint when the viewer changes their xiangqi piece set in settings — the
    // board and captured pool both render from the stored set, so a live game
    // must hot-reload it (mirrors the chess family's boardAppearanceChangedEvent
    // hook). Without this the room keeps the piece set it mounted with.
    window.addEventListener(xiangqiAppearanceChangedEvent, ctx.renderAll);
    installSelectionClickAway({
      roots: () => [core?.refs.board],
      hasSelection: () => selectedSquare !== null,
      clearSelection: () => {
        selectedSquare = null;
        draggingFrom = null;
        clearChaseNotice();
        if (core) renderBoard(core.refs, core.displayedView());
      },
    });
  },
  moveList: {
    rowClass: 'move-row xiangqi-move-row',
    cellPrefix: 'xiangqi-move-row',
    listClass: 'xiangqi-move-list',
    masked: false,
    // The site's one banqi label (flip-move-label.ts): "b1-b2", and a flip
    // names the piece it turned up, read off this viewer's board after it
    // ("f2(C)"). Per-move, never per-seat, so it rides the standard two-column
    // move list keyed by seat.
    notate: (move) => banqiMoveLabel(move, null),
    notateWithView: (move, viewAfter) => banqiMoveLabelOnBoard(move, viewAfter?.board),
    isMoveEvent: isBanqiMoveEvent,
  },
  replayCapture: {
    positionKey: replayPositionKey,
    plyForView: (view, ctx) => replayPlyForView(view, ctx.positionChanged, ctx.latestPly),
  },
  // Live and finished reconnects adopt masked per-ply views. Legacy completed
  // truth snapshots can still rebuild their history without affecting the
  // explicit final-board overlay.
  replayHistory: {
    rebuild: ({ events, view, state, frame }) => {
      const moves = events.filter(isBanqiMoveEvent).map((event) => event.move);
      return (
        rebuildFinishedBanqiHistory(
          moves,
          view,
          isBanqiSeat(state.seat) ? state.seat : view.perspective,
        ) ??
        // A LIVE room: the hello carries this viewer's own per-ply masked views
        // (server-built; a spectator's are the public board), installed as sent.
        adoptLiveHistory(frame.liveHistory, view, moves.length, { finished: true })
      );
    },
  },
});

export function bootstrapBanqiLiveRoom(page?: TenantPageRoom): void {
  client.bootstrap(page);
}

function banqiReasonPhrase(reason: string): TenantReasonKey {
  switch (reason) {
    case 'stalemate':
      return 'result.noLegalMove';
    case 'no-progress':
      return 'result.noProgress';
    case 'repetition':
      return 'result.repetition';
    case 'timeout':
      return 'result.timeout';
    case 'resignation':
      return 'result.resignation';
    case 'abandonment':
      return 'result.abandonment';
    default:
      return 'result.gameRules';
  }
}

// ── Rendering ────────────────────────────────────────────────────────────────

function renderBoard(liveRefs: LiveRefs, view: BanqiWireView | null): void {
  finalReveal?.sync(
    core?.state.room ?? '',
    core?.state.view ?? null,
    core?.replay.isLive() ?? false,
  );
  const reveal = finalReveal?.state();
  if (revealStatus) {
    revealStatus.textContent = reveal?.failed ? t('review.revealFailed') : '';
    revealStatus.hidden = !reveal?.failed;
  }
  setReplayRevealControl(
    liveRefs.moveList,
    reveal?.visible
      ? {
          label: reveal.loading
            ? t('review.revealLoading')
            : reveal.wanted
              ? t('review.hideRevealedPieces')
              : t('review.revealAllPieces'),
          disabled: !reveal.ready,
          pressed: reveal.wanted,
          onClick: () => {
            core?.replay.jumpToPly(core.replay.latestPly());
            void finalReveal?.toggle();
          },
        }
      : null,
  );
  liveRefs.board.className = 'board banqi-live-board';
  liveRefs.board.setAttribute('aria-label', 'Banqi board');
  if (!view) {
    liveRefs.board.replaceChildren();
    return;
  }

  const perspective = orientationFor(view);
  const drawn = drawnBoardOverlays<BanqiSquare>(annotations?.shapes() ?? []);
  // A finished room keeps the tiles nobody turned over face down.
  liveRefs.board.innerHTML = renderBanqiBoardSvg(
    reveal?.view ?? banqiBoardAsPlayed(view, playedMoves()),
    perspective,
    {
      arrows: drawn.arrows,
      markers: drawn.markers,
      interactive: true,
      selectedSquare,
      draggingFrom,
      coordinates: boardCoordinatesEnabled(),
      // A face-down tile is clicked directly to flip, so the renderer wants only
      // the selected piece's board moves (it already excludes self-move flips).
      legalMoves: selectedSquare
        ? view.legalMoves.filter((move) => move.from === selectedSquare && move.to !== move.from)
        : [],
      forbiddenMoves: selectedSquare ? (view.forbiddenMoves ?? []) : [],
    },
  );
  // Click + drag are delegated to the persistent board container once at mount
  // (installBanqiBoardInteraction), so they survive these innerHTML re-renders.
  syncChaseNotice(view);
}

// The 長捉 bubble rides the board: a new ply, a finished game or a step back
// into the replay ends it; otherwise it re-anchors to the redrawn cross.
function syncChaseNotice(view: BanqiWireView): void {
  if (!chaseNotice) return;
  if (view.status.type !== 'playing' || view.ply !== chaseNotice.ply || !core?.replay.isLive()) {
    clearChaseNotice();
    return;
  }
  chaseBubble?.sync();
}

function showChaseNotice(view: BanqiWireView, square: BanqiSquare, from: BanqiSquare | null): void {
  chaseNotice = { ply: view.ply, square, from };
  if (chaseNoticeTimer) clearTimeout(chaseNoticeTimer);
  chaseNoticeTimer = setTimeout(
    () => {
      chaseNoticeTimer = null;
      clearChaseNotice();
    },
    noticeReadMs(t('live.banqiChaseForbidden')),
  );
}

function clearChaseNotice(): void {
  if (chaseNoticeTimer) clearTimeout(chaseNoticeTimer);
  chaseNoticeTimer = null;
  chaseNotice = null;
  chaseBubble?.clear();
}

/** True when the click sent a move (which the board then draws, played or waiting). */
function handleSquareClick(view: BanqiWireView, square: BanqiSquare): boolean {
  // canActNow is false while this seat's own move waits on the server (#1397).
  if (!core?.canActNow() || core.connection() !== 'connected') return false;
  const result = banqiClickResult(view, core.state.seat, selectedSquare, square);
  if (result.kind === 'noop') return false;
  if (result.kind === 'forbidden') {
    // Nothing is sent: the selection stays so the cross stays in view, and the
    // bubble over it says why the move did not happen.
    showChaseNotice(view, square, selectedSquare);
    return false;
  }
  clearChaseNotice();
  if (result.kind === 'select') {
    selectedSquare = result.square;
    return false;
  }
  if (result.kind === 'clear') {
    selectedSquare = null;
    return false;
  }
  selectedSquare = null;
  if (!core.send({ type: 'move', from: result.move.from, to: result.move.to })) return false;
  playSound(soundForOwnBanqiMove(view, result.move));
  return true;
}

// Click + drag, delegated to the persistent board container once at mount so they
// survive every innerHTML re-render. Click is the existing flip/select/move; drag
// lifts a revealed piece and drops it on a legal target. A tap that never crosses
// the movement threshold falls through to the click handler.
function installBanqiBoardInteraction(liveRefs: LiveRefs): void {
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
    ghostSizePx: BANQI_PIECE_PX,
    onSquareClick: (square) => {
      const view = core?.state.view;
      if (!view) return;
      if (handleSquareClick(view, square as BanqiSquare)) core?.renderAll();
      else renderBoard(liveRefs, core?.displayedView() ?? view);
      // Shown after the render so it anchors to the cross just drawn.
      if (chaseNotice)
        chaseBubble?.show(chaseNotice.square, chaseNotice.from, t('live.banqiChaseForbidden'));
    },
    canDragFrom: (square) => canDragBanqiPiece(square as BanqiSquare),
    ghostHtml: (square) => {
      const entry = core?.state.view?.board[square as BanqiSquare];
      if (!entry || entry.faceDown) return null;
      return banqiPieceGhostSvg({ color: entry.color, role: entry.role });
    },
    onDragStart: (from) => {
      selectedSquare = from as BanqiSquare;
      draggingFrom = from as BanqiSquare;
      const view = core?.displayedView();
      if (view) renderBoard(liveRefs, view);
    },
    onDrop: (from, to) => dropBanqiPiece(liveRefs, from as BanqiSquare, to as BanqiSquare | null),
  });
}

// A revealed own piece with a board move can be dragged; face-down tiles stay
// click-only (a flip is a self-move, not a drag to another square).
function canDragBanqiPiece(square: BanqiSquare): boolean {
  const view = core?.state.view;
  if (!view || !core?.canActNow() || core.connection() !== 'connected') return false;
  if (!isBanqiSeat(core.state.seat)) return false;
  if (view.status.type !== 'playing' || view.status.turn !== core.state.seat) return false;
  const entry = view.board[square];
  if (!entry || entry.faceDown) return false;
  // Any of your face-up pieces can be lifted on your turn (it snaps back if you
  // drop it somewhere it cannot move), not just ones with a legal move right now.
  return entry.color === banqiSeatInk(core.state.seat, view);
}

function dropBanqiPiece(liveRefs: LiveRefs, from: BanqiSquare, to: BanqiSquare | null): void {
  draggingFrom = null;
  const view = core?.state.view;
  const move =
    to && view
      ? view.legalMoves.find((m) => m.from === from && m.to === to && m.to !== m.from)
      : undefined;
  let sent = false;
  if (move && view && core?.canActNow()) {
    selectedSquare = null;
    clearChaseNotice();
    sent = core.send({ type: 'move', from: move.from, to: move.to });
    if (sent) playSound(soundForOwnBanqiMove(view, move));
  } else if (to && view && banqiForbiddenMove(view, from, to)) {
    // Dropped on a 長捉 cross: keep the piece selected and say why.
    selectedSquare = from;
    showChaseNotice(view, to, from);
  } else {
    selectedSquare = null;
    clearChaseNotice();
  }
  if (sent) core?.renderAll();
  else {
    const shown = core?.displayedView();
    if (shown) renderBoard(liveRefs, shown);
  }
  if (chaseNotice)
    chaseBubble?.show(chaseNotice.square, chaseNotice.from, t('live.banqiChaseForbidden'));
}

// ── Material: captured pools + the face-down pool ────────────────────────────

// Lichess convention: a player's captured material sits next to that player.
// The bottom strip is the viewer's side, so it shows the pieces the viewer has
// captured (the opponent's lost pieces); the top strip is the opponent's side,
// so it shows the pieces the opponent has captured (the viewer's lost pieces).
// Captures are always REVEALED in banqi (adjacency and cannon both require a
// revealed target), so every captured piece has a known identity and there is
// no "?" case. Under the strips, the face-down pool lists what each ink still
// has unrevealed: public arithmetic (start minus revealed minus captured) that
// the player would otherwise do by hand.
function renderCapturedPools(liveRefs: LiveRefs, view: BanqiWireView | null): void {
  renderBanqiMaterial(liveRefs, view, view ? viewerInkFor(view) : null, playedMoves());
}

function playedMoves() {
  return (core?.state.events ?? []).filter(isBanqiMoveEvent).map((event) => event.move);
}

// The viewer's INK (glyph colour), once the first flip binds it. Falls back to
// the seated viewer's ink via firstColor; spectators and pre-binding return null.
function viewerInkFor(view: BanqiWireView): BanqiColor | null {
  if (view.firstColor === null) return null;
  const seat = orientationFor(view);
  return seat === 'red' ? view.firstColor : view.firstColor === 'red' ? 'black' : 'red';
}

// The material renderer lives in banqi-material.ts so the TV rail can draw the
// same strips without pulling in the live room; re-exported for the room's tests.
export { renderBanqiMaterial };

// ── Replay capture (no fog to redact; capture every distinct position) ────────

// Banqi's view carries its own ply count, which is the move count whether the
// game is playing or over. Counting from what this client happened to capture
// filed a cold join's finished view as ply 1 (it had captured nothing), and a
// resignation's reveal as a ply past the last move.
function replayPlyForView(
  view: BanqiWireView,
  positionChanged: boolean,
  latestPly: number,
): number {
  if (view.status.type === 'playing' || view.status.type === 'finished') return view.ply;
  if (positionChanged && view.lastMove) return latestPly + 1;
  return latestPly;
}

function replayPositionKey(view: BanqiWireView): string {
  const board = Object.entries(view.board)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([square, entry]) =>
      entry.faceDown ? [square, true] : [square, entry.color, entry.role, false],
    );
  return JSON.stringify({
    board,
    lastMove: view.lastMove ?? null,
    ply: view.ply,
    perspective: view.perspective,
    firstColor: view.firstColor,
    captured: view.captured,
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function isBanqiMoveEvent(event: TenantLiveEvent): event is BanqiMoveEvent {
  const move = (event as { move?: unknown }).move;
  return (
    event.type === 'move-played' &&
    isBanqiSeat((event as { color?: unknown }).color) &&
    typeof move === 'object' &&
    move !== null &&
    typeof (move as { from?: unknown }).from === 'string' &&
    typeof (move as { to?: unknown }).to === 'string'
  );
}

function orientationFor(view: BanqiWireView | null): BanqiSeat {
  const seat = core?.state.seat;
  if (isBanqiSeat(seat)) return seat;
  return view?.perspective ?? 'red';
}

function isBanqiSeat(value: unknown): value is BanqiSeat {
  return value === 'red' || value === 'black';
}
