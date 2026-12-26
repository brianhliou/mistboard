// Live multiplayer room client for Flip Jungle (翻翻兽棋) — a SYMMETRIC-information
// tenant on the generic live-client core (variant-tenant/live-client.ts owns
// bootstrap, frame application, the renderAll skeleton, replay capture, and the
// two-column move list). Modeled on live-banqi.ts (symmetric hidden identity,
// flip-or-move).
//
// Symmetric information: the server sends the IDENTICAL masked board to both seats (a
// face-down tile carries no ink/identity; the only hidden state is the deal). Seat is
// the move order ('red' = first); the ink binds on the opening flip (view.firstColor).
// So this client carries NO fog and the move list is unmasked.
//
// This module keeps what is genuinely Flip Jungle's: the wire view type, board
// rendering (jungle-flip-render.ts), tap-to-flip / select-and-move interaction, the
// flip-aware move notation, and sounds. Seats are first/second mover and the ink is
// bound by the opening flip, so player labels come from tenant.seatLabel.

import type {
  JungleFlipColor,
  JungleFlipGameStatus,
  JungleFlipMove,
  JungleFlipPieceRole,
  JungleFlipSeat,
  JungleFlipSquare,
} from '@mistboard/game';
import {
  jungleFlipLastMoverInk,
  jungleFlipMoveLabel,
  jungleFlipMoveLabelOnBoard,
  jungleFlipResolveCapture,
} from '@mistboard/game';
import './live-xiangqi.css';
import { pieceFlipDurationMs } from './board-anim.js';
import { jungleFlipEnabled } from './feature-flags.js';
import { placeHiddenPoolUnderBoard } from './hidden-pool-placement.js';
import { renderJungleFlipMaterial } from './jungle-flip-material.js';
import {
  animateJungleFlipBoardMove,
  animateJungleFlipReveal,
  JUNGLE_FLIP_BOARD_VIEW,
  type JungleFlipRenderBoard,
  jungleFlipPieceGhostSvg,
  renderJungleFlipBoardSvg,
} from './jungle-flip-render.js';
import { jungleFlipSeatInk as jungleFlipSeatInkForFirstColor } from './jungle-flip-result-label.js';
import { rebuildFinishedJungleFlipHistory } from './live-jungle-flip-replay-history.js';
import {
  maybePlayJungleFlipSnapshotSound,
  resetJungleFlipSoundState,
  soundForOwnJungleFlipMove,
} from './live-jungle-flip-sound.js';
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

// ── Wire shapes (mirror JungleFlipPlayerView) ─────────────────────────────────

type JungleFlipWireBoardEntry =
  | { faceDown: true }
  | { color: JungleFlipColor; role: JungleFlipPieceRole; faceDown: false };

export type JungleFlipWireView = {
  id: string;
  perspective: JungleFlipSeat;
  board: Partial<Record<JungleFlipSquare, JungleFlipWireBoardEntry>>;
  legalMoves: JungleFlipMove[];
  captured: { owner: JungleFlipColor; role: JungleFlipPieceRole }[];
  status: JungleFlipGameStatus;
  ply: number;
  firstColor: JungleFlipColor | null;
  moveNumber: number;
  lastMove?: JungleFlipMove;
};

type JungleFlipMoveEvent = TenantMovePlayed<JungleFlipSeat, JungleFlipMove>;

// ── Flip-Jungle-owned interaction/render state ────────────────────────────────

let core: TenantLiveClientContext<JungleFlipSeat, JungleFlipWireView> | null = null;
let selectedSquare: JungleFlipSquare | null = null;
// Right-click arrows/circles the player drew on this board.
let annotations: BoardAnnotations | null = null;
// The square a piece is being dragged from (its piece is lifted off the board so
// only the floating ghost shows). Null when not dragging.
let draggingFrom: JungleFlipSquare | null = null;
// Snapshot extra that rides the frame (read by the chrome + play-again body).
let roomMode: 'pve' | 'pvp' = 'pvp';

function isJungleFlipSeat(value: unknown): value is JungleFlipSeat {
  return value === 'red' || value === 'black';
}

// The ink a seat owns, once the opening flip binds it (null before). Thin view-shaped
// wrapper over the shared helper so the seat -> ink rule lives in exactly one place.
function jungleFlipSeatInk(
  seat: JungleFlipSeat,
  view: JungleFlipWireView | null,
): JungleFlipColor | null {
  return jungleFlipSeatInkForFirstColor(seat, view?.firstColor ?? null);
}

// The ink for the CURRENT live view — what the meta card's player disc renders.
function jungleFlipLiveSeatInk(seat: JungleFlipSeat): JungleFlipColor | null {
  return jungleFlipSeatInk(seat, core?.state.view ?? null);
}

// A seat's player label. Flip Jungle's seat names are NOT colors, so label by the bound ink
// once the flip assigns it, else by move order ("First"/"Second").
function jungleFlipSeatLabel(seat: JungleFlipSeat): TenantSeatKey {
  const ink = jungleFlipLiveSeatInk(seat);
  // The Jungle family brands its navy ink "Blue" (internal ink id stays 'black').
  if (ink) return ink === 'red' ? 'setup.red' : 'setup.blue';
  return seat === 'red' ? 'setup.first' : 'setup.second';
}

const jungleFlipWebTenant: WebVariantTenant<JungleFlipSeat> = {
  displayName: 'variant.jungleFlip.name',
  colors: ['red', 'black'],
  isColor: isJungleFlipSeat,
  oppositeColor: (color) => (color === 'red' ? 'black' : 'red'),
  enabled: jungleFlipEnabled,
  reviewUrl: (roomId) => `/jungle-flip/game/${encodeURIComponent(roomId)}`,
  reasonPhrase: jungleFlipReasonPhrase,
  spectatorBody: 'live.spectatorWatchingGame',
  selectInstruction: 'live.selectJungleFlip',
  seatLabel: jungleFlipSeatLabel,
  seatInk: jungleFlipLiveSeatInk,
  showPregameTurn: true,
};

/** The board after this seat's own move of a face-up animal, drawn at the
 *  click (#1397). A flip is never predicted: its face is the server's to tell.
 *  A face-up move only ever lands on an empty square or a face-up enemy, so
 *  the mover knows the board it leaves. Whether it ends the game can turn on
 *  the face-down tiles, so the drawn board stays in play and the server's
 *  answer carries any finish. */
function viewAfterOwnJungleFlipMove(
  view: JungleFlipWireView,
  payload: unknown,
): JungleFlipWireView | null {
  const sent = payload as { from?: unknown; to?: unknown } | null;
  const move = view.legalMoves.find((legal) => legal.from === sent?.from && legal.to === sent?.to);
  if (!move || move.from === move.to || view.status.type !== 'playing') return null;
  const moved = view.board[move.from];
  const target = view.board[move.to];
  if (!moved || moved.faceDown || target?.faceDown) return null;
  const board = { ...view.board };
  let captured = view.captured;
  delete board[move.from];
  if (!target) {
    board[move.to] = moved;
  } else {
    const outcome = jungleFlipResolveCapture(moved.role, target.role);
    if (outcome === 'blocked') return null;
    captured = [...captured, { owner: target.color, role: target.role }];
    if (outcome === 'trade') {
      captured = [...captured, { owner: moved.color, role: moved.role }];
      delete board[move.to];
    } else {
      board[move.to] = moved;
    }
  }
  const ply = view.ply + 1;
  return {
    ...view,
    board,
    captured,
    legalMoves: [],
    ply,
    moveNumber: Math.floor(ply / 2) + 1,
    status: { type: 'playing', turn: ply % 2 === 0 ? 'red' : 'black' },
    lastMove: move,
  };
}

const client = createTenantLiveClient<JungleFlipSeat, JungleFlipWireView, JungleFlipMove>({
  tenant: jungleFlipWebTenant,
  gameSpecId: 'jungle-flip',
  defaultRoomId: 'jgf_dev',
  boardClass: 'jungle-flip-live-board',
  ownMove: { mode: 'instant', predict: viewAfterOwnJungleFlipMove },
  chrome: {
    roomMode: () => roomMode,
  },
  playAgainRequestBody: (state) => ({
    mode: roomMode,
    gameSpecId: 'jungle-flip',
    // The 'red' seat moves first; request the opposite seat to alternate the opener.
    preferredColor: isJungleFlipSeat(state.seat)
      ? state.seat === 'red'
        ? 'black'
        : 'red'
      : 'random',
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  onFrame: (frame) => {
    if (frame.roomMode === 'pve' || frame.roomMode === 'pvp') roomMode = frame.roomMode;
  },
  onSnapshotApplied: () => {
    if (core) maybePlayJungleFlipSnapshotSound(core.state.view, core.state.seat);
  },
  onEventApplied: () => {
    if (core) maybePlayJungleFlipSnapshotSound(core.state.view, core.state.seat);
  },
  resetSounds: resetJungleFlipSoundState,
  resetState: () => {
    selectedSquare = null;
    draggingFrom = null;
    roomMode = 'pvp';
  },
  renderBoard,
  // Piece glides (pieceAnimation pref). Live: only REMOTE moves animate -- an own
  // move already re-rendered synchronously at input time, so animating the server
  // echo would double-play it. Scrubs glide the stepped-into move forward and
  // reverse-glide the undone one. Skipped mid-drag so a glide never fights the
  // drag ghost. A flip turns the tile over, the player's own included: its face
  // is unknown until the server answers, so nothing played it at input (Brian,
  // 2026-10-30: the flip never animated live).
  animateBoard: (liveRefs, view, takePendingAnimation) => {
    if (!view || draggingFrom) return;
    const pending = takePendingAnimation();
    if (!pending) return;
    if (pending.kind === 'live') {
      if (pending.move.from === pending.move.to) {
        animateJungleFlipReveal(liveRefs.board, pending.move.to);
        // Held for the core: the bot's instant reply waits for the turn-over.
        return pieceFlipDurationMs();
      }
      if (pending.color === core?.state.seat) return;
      animateJungleFlipBoardMove(liveRefs.board, pending.move);
      return;
    }
    if (pending.direction === 'forward') {
      const stepped = view.lastMove;
      if (!stepped) return;
      if (stepped.from === stepped.to) animateJungleFlipReveal(liveRefs.board, stepped.to);
      else animateJungleFlipBoardMove(liveRefs.board, stepped);
      return;
    }
    const undone = pending.prevView?.lastMove;
    if (undone) animateJungleFlipBoardMove(liveRefs.board, undone, { reverse: true });
  },
  renderExtras: (refs, view) => renderCapturedPools(refs, view),
  onDisabled: (refs) => {
    renderCapturedPools(refs, core?.displayedView() ?? null);
    selectedSquare = null;
  },
  setup: (ctx) => {
    core = ctx;
    installJungleFlipBoardInteraction(ctx.refs);
    placeHiddenPoolUnderBoard(ctx.refs);
    // Repaint when the viewer changes their Jungle piece set in settings; the
    // board renders from the stored set, so a live game hot-reloads it.
    window.addEventListener(xiangqiAppearanceChangedEvent, ctx.renderAll);
    installSelectionClickAway({
      roots: () => [core?.refs.board],
      hasSelection: () => selectedSquare !== null,
      clearSelection: () => {
        selectedSquare = null;
        draggingFrom = null;
        if (core) renderBoard(core.refs, core.displayedView());
      },
    });
  },
  moveList: {
    rowClass: 'move-row xiangqi-move-row',
    cellPrefix: 'xiangqi-move-row',
    listClass: 'xiangqi-move-list',
    masked: false,
    // The site's one Flip Jungle label (flip-move-label.ts): "a1-b1", and a
    // flip names the animal it turned up, read off this viewer's board after
    // it ("a1(E)").
    notate: (move) => jungleFlipMoveLabel(move, null),
    notateWithView: (move, viewAfter) => jungleFlipMoveLabelOnBoard(move, viewAfter?.board),
    isMoveEvent: isJungleFlipMoveEvent,
  },
  replayCapture: {
    positionKey: (view) =>
      JSON.stringify({
        board: view.board,
        lastMove: view.lastMove ?? null,
        lastMoveInk: jungleFlipLastMoverInk(view),
        status: view.status,
        ply: view.ply,
        firstColor: view.firstColor,
      }),
    // Flip Jungle's view carries its own ply count; capture every distinct position at it.
    plyForView: (view) => view.ply,
  },
  // A FINISHED room: its truth view plus the public move log recover the deal,
  // so a cold join or reload gets every ply back (live-jungle-flip-replay-history).
  // A LIVE room cannot replay its log (the deal is a server secret), so it
  // adopts the per-ply masked views the server sent in this viewer's hello
  // (variant-tenant/live-history); face-down tiles stay masked in every ply.
  replayHistory: {
    rebuild: ({ events, view, state, frame }) => {
      const moves = events.filter(isJungleFlipMoveEvent).map((event) => event.move);
      return (
        rebuildFinishedJungleFlipHistory(
          moves,
          view,
          isJungleFlipSeat(state.seat) ? state.seat : view.perspective,
        ) ??
        // A LIVE room: the hello carries this viewer's own per-ply masked views
        // (server-built; a spectator's are the public board), installed as sent.
        adoptLiveHistory(frame.liveHistory, view, moves.length)
      );
    },
  },
});

export function bootstrapJungleFlipLiveRoom(page?: TenantPageRoom): void {
  client.bootstrap(page);
}

// ── Material: captured pools + the face-down pool ────────────────────────────

// Lichess convention: a player's captured material sits next to that player.
// The bottom strip is the viewer's side, so it shows the animals the viewer has
// captured (the opponent's lost ones); the top strip is the opponent's side.
// Captures only ever remove REVEALED animals (a face-down tile cannot be taken),
// so every captured animal has a known ink and rank, and a 同归于尽 trade puts
// one animal in each strip. Under the strips, the face-down pool lists what each
// ink still has unrevealed: public arithmetic (start minus revealed minus
// captured) that the player would otherwise do by hand, and in a 16-tile game
// with one of each animal it is most of the information there is.
function renderCapturedPools(liveRefs: LiveRefs, view: JungleFlipWireView | null): void {
  const seat = core?.state.seat;
  const viewerSeat: JungleFlipSeat = isJungleFlipSeat(seat) ? seat : (view?.perspective ?? 'red');
  renderJungleFlipMaterial(liveRefs, view, jungleFlipSeatInk(viewerSeat, view));
}

// The material renderer lives in jungle-flip-material.ts so the TV rail can draw
// the same strips without pulling in the live room; re-exported for the room's tests.
export { renderJungleFlipMaterial };

function jungleFlipReasonPhrase(reason: string): TenantReasonKey {
  switch (reason) {
    case 'stalemate':
      return 'result.noLegalMove';
    case 'no-progress':
      return 'result.noProgress';
    case 'repetition':
      return 'result.repetition';
    case 'dead-position':
      return 'result.deadPosition';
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

function renderBoard(liveRefs: LiveRefs, view: JungleFlipWireView | null): void {
  liveRefs.board.className = 'board jungle-flip-live-board';
  liveRefs.board.setAttribute('aria-label', 'Flip Jungle board');
  if (!view) {
    liveRefs.board.replaceChildren();
    return;
  }
  // Target dots are for board MOVES only; a flip is clicked on the tile directly.
  const targets = selectedSquare
    ? view.legalMoves.filter((m) => m.from === selectedSquare && m.to !== m.from).map((m) => m.to)
    : [];
  const drawn = drawnBoardOverlays<JungleFlipSquare>(annotations?.shapes() ?? []);
  liveRefs.board.innerHTML = renderJungleFlipBoardSvg(view.board as JungleFlipRenderBoard, {
    arrows: drawn.arrows,
    markers: drawn.markers,
    interactive: true,
    selected: selectedSquare,
    targets,
    draggingFrom,
    lastMove: view.lastMove ?? null,
    lastMoveInk: jungleFlipLastMoverInk(view),
  });
}

// ── Interaction ──────────────────────────────────────────────────────────────

// Click + drag, delegated to the persistent board container once at mount so they
// survive every innerHTML re-render.
function installJungleFlipBoardInteraction(liveRefs: LiveRefs): void {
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
    // The board scales above its SVG units, so size the ghost to the on-screen cell.
    ghostSizePx: () => {
      const width = liveRefs.board.getBoundingClientRect().width;
      return width > 0 ? width / JUNGLE_FLIP_BOARD_VIEW.files : JUNGLE_FLIP_BOARD_VIEW.cell;
    },
    onSquareClick: (square) => {
      const view = core?.state.view;
      if (!view) return;
      if (handleSquareClick(view, square as JungleFlipSquare)) core?.renderAll();
      else renderBoard(liveRefs, core?.displayedView() ?? view);
    },
    canDragFrom: (square) => canDragFlipPiece(square as JungleFlipSquare),
    ghostHtml: (square) => {
      const entry = core?.state.view?.board[square as JungleFlipSquare];
      return entry && !entry.faceDown ? jungleFlipPieceGhostSvg(entry) : null;
    },
    onDragStart: (from) => {
      selectedSquare = from as JungleFlipSquare;
      draggingFrom = from as JungleFlipSquare;
      const view = core?.displayedView();
      if (view) renderBoard(liveRefs, view);
    },
    onDrop: (from, to) =>
      dropFlipPiece(liveRefs, from as JungleFlipSquare, to as JungleFlipSquare | null),
  });
}

// Only a revealed own animal can be lifted (face-down tiles are clicked to flip, not
// dragged). It snaps back if dropped somewhere it cannot move.
function canDragFlipPiece(square: JungleFlipSquare): boolean {
  if (!core?.canActNow() || core.connection() !== 'connected') return false;
  const seat = core.state.seat;
  const view = core.state.view;
  if (!view || !isJungleFlipSeat(seat)) return false;
  if (view.status.type !== 'playing' || view.status.turn !== seat) return false;
  const entry = view.board[square];
  const ink = jungleFlipSeatInk(seat, view);
  return !!entry && !entry.faceDown && !!ink && entry.color === ink;
}

function dropFlipPiece(
  liveRefs: LiveRefs,
  from: JungleFlipSquare,
  to: JungleFlipSquare | null,
): void {
  draggingFrom = null;
  const view = core?.state.view;
  const move =
    to && view
      ? view.legalMoves.find((m) => m.from === from && m.to === to && m.to !== m.from)
      : undefined;
  selectedSquare = null;
  if (
    move &&
    view &&
    core?.canActNow() &&
    core.send({ type: 'move', from: move.from, to: move.to })
  ) {
    playSound(soundForOwnJungleFlipMove(view, move));
    core.renderAll();
    return;
  }
  const shown = core?.displayedView();
  if (shown) renderBoard(liveRefs, shown);
}

/** True when the click sent a board move (which the board then draws played). */
function handleSquareClick(view: JungleFlipWireView, square: JungleFlipSquare): boolean {
  // canActNow is false while this seat's own move waits on the server (#1397).
  if (!core?.canActNow() || core.connection() !== 'connected') return false;
  const seat = core.state.seat;
  if (!isJungleFlipSeat(seat) || view.status.type !== 'playing' || view.status.turn !== seat) {
    selectedSquare = null;
    return false;
  }
  const entry = view.board[square];
  // Flip a face-down tile (the self-move from === to).
  if (entry?.faceDown) {
    selectedSquare = null;
    core.send({ type: 'move', from: square, to: square });
    playSound('flip');
    return false;
  }
  const ink = jungleFlipSeatInk(seat, view);
  // Select your own revealed animal.
  if (entry && !entry.faceDown && ink && entry.color === ink) {
    selectedSquare = square;
    return false;
  }
  // Move/capture to a legal target of the selected piece.
  if (selectedSquare) {
    const move = view.legalMoves.find(
      (m) => m.from === selectedSquare && m.to === square && m.to !== m.from,
    );
    if (move) {
      selectedSquare = null;
      if (!core.send({ type: 'move', from: move.from, to: move.to })) return false;
      playSound(soundForOwnJungleFlipMove(view, move));
      return true;
    }
  }
  selectedSquare = null;
  return false;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function isJungleFlipMoveEvent(event: TenantLiveEvent): event is JungleFlipMoveEvent {
  const move = (event as { move?: unknown }).move;
  return (
    event.type === 'move-played' &&
    isJungleFlipSeat((event as { color?: unknown }).color) &&
    typeof move === 'object' &&
    move !== null &&
    typeof (move as { from?: unknown }).from === 'string' &&
    typeof (move as { to?: unknown }).to === 'string'
  );
}
