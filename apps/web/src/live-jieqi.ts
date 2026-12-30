// Live multiplayer room client for jieqi (揭棋) — an IDENTITY-hidden tenant on
// the generic live-client core (variant-tenant/live-client.ts owns bootstrap,
// frame application, the renderAll skeleton, replay capture, and the two-column
// move list).
//
// Jieqi positions are fully PUBLIC: both players see every square, every piece's
// color, and every move. The only hidden axis is piece IDENTITY (a face-down
// piece's role). So this client carries NO fog: no fog mask, no visibleSquares,
// no opponent-move stripping, and the move list is unmasked (masked: false) —
// the server already redacts identities in the per-seat view, and there is
// nothing further to redact across replay.
//
// This module keeps what is genuinely jieqi's: the wire view type, board
// rendering (live-jieqi-render.ts), click/drag interaction
// (live-jieqi-interaction.ts), the captured-pool panel ("?" for an identity the
// viewer cannot see), sounds, and the from-to move notation.

import type {
  JieqiColor,
  JieqiGameStatus,
  JieqiMove,
  JieqiPieceRole,
  JieqiSquare,
} from '@mistboard/game';
import './live-xiangqi.css';
import { jieqiEnabled } from './feature-flags.js';
import { renderJieqiMaterial } from './jieqi-material.js';
import {
  jieqiRepetitionWarning,
  type PublicRepetitionPosition,
  type RepetitionWarning,
  warnsOfRepetitionLoss,
} from './jieqi-repetition-warning.js';
import { finishBadgesForResult, generalSquareOn } from './live-finish-badges.js';
import { mountJieqiCaptureStrips } from './live-jieqi-capture-strips.js';
import { jieqiClickResult } from './live-jieqi-interaction.js';
import {
  animateJieqiBoardMove,
  animateJieqiReveal,
  animateJieqiStepReveal,
  installJieqiBoardStyles,
  JIEQI_PIECE_PX,
  jieqiPieceGhostSvg,
  jieqiRevealSquare,
  renderJieqiBoardSvg,
} from './live-jieqi-render.js';
import { createJieqiRepetitionWarningUi } from './live-jieqi-repetition-warning.js';
import { rebuildLiveJieqiHistory } from './live-jieqi-replay-history.js';
import { mountRevealOdds, type RevealOddsMount } from './live-jieqi-reveal-odds.js';
import {
  maybePlayJieqiSnapshotSound,
  resetJieqiSoundState,
  soundForOwnJieqiMove,
} from './live-jieqi-sound.js';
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
import type { TenantReasonKey, WebVariantTenant } from './variant-tenant/room-chrome.js';
import { installSelectionClickAway } from './variant-tenant/selection-click-away.js';
import { readStoredXiangqiPieceSet } from './xiangqi-appearance-storage.js';
import { renderXiangqiPieceGlyphed } from './xiangqi-piece-sets.js';

// ── Wire shapes (mirror JieqiPlayerView; board entries are faceDown-tagged) ──

type JieqiWireBoardEntry =
  | { color: JieqiColor; role: JieqiPieceRole; faceDown: false }
  | { color: JieqiColor; faceDown: true };

// `takenFaceDown`: only beside a role this seat holds for a piece it captured
// while that piece was face-down (JieqiCapturedView).
type JieqiWireCaptured = { owner: JieqiColor; role: JieqiPieceRole | null; takenFaceDown?: true };

export type JieqiWireView = {
  id: string;
  perspective: JieqiColor;
  board: Partial<Record<JieqiSquare, JieqiWireBoardEntry>>;
  legalMoves: JieqiMove[];
  captured: JieqiWireCaptured[];
  inCheck: boolean;
  status: JieqiGameStatus;
  moveNumber: number;
  lastMove?: JieqiMove;
};

type JieqiMoveEvent = TenantMovePlayed<JieqiColor, JieqiMove>;

// ── Jieqi-owned interaction/render state ─────────────────────────────────────

let core: TenantLiveClientContext<JieqiColor, JieqiWireView> | null = null;
let selectedSquare: JieqiSquare | null = null;
// Right-click arrows/circles the player drew on this board.
let annotations: BoardAnnotations | null = null;
// The live board the last animateBoard saw: whether a moving piece was face
// down before its move (public), for the reveal turn-over (#709 prototype).
let lastLiveBoard: JieqiWireView['board'] | null = null;
// The live reveal odds (live-jieqi-reveal-odds.ts), mounted once at setup.
let revealOdds: RevealOddsMount | null = null;
// The square a piece is being dragged from (its piece is lifted off the board so
// only the floating ghost shows). Null when not dragging.
let draggingFrom: JieqiSquare | null = null;
// Snapshot extras that ride the frame (read by the chrome + play-again body).
let roomMode: 'pve' | 'pvp' = 'pvp';
let pveEngineId: string | null = null;
// The server's + / # per ply (jieqi-tenant jieqiLiveCheckMarks). Rides every
// frame; absent means no move has given check yet.
let checkMarks: readonly string[] = [];
let adjudicationRule: unknown;
let repetitionUi: ReturnType<typeof createJieqiRepetitionWarningUi> | null = null;
let repetitionCache: {
  view: JieqiWireView;
  ply: number;
  seat: unknown;
  rule: unknown;
  warning: RepetitionWarning;
} | null = null;

const jieqiWebTenant: WebVariantTenant<JieqiColor> = {
  undoAgainstBot: true,
  displayName: 'variant.jieqi.name',
  colors: ['red', 'black'],
  isColor: isJieqiColor,
  oppositeColor: (color) => (color === 'red' ? 'black' : 'red'),
  enabled: jieqiEnabled,
  reviewUrl: (roomId) => `/jieqi/game/${encodeURIComponent(roomId)}`,
  reasonPhrase: jieqiReasonPhrase,
  spectatorBody: 'live.spectatorNoPrivateInfo',
  selectInstruction: 'live.selectPieceThenDestination',
};

/** The board after this seat's own move of a face-up piece, drawn at the
 *  click (#1397). A move of a face-down piece reveals it and a capture of a
 *  face-down piece names it, so both wait for the server. A face-up piece onto
 *  an empty point or a face-up enemy leaves a board the mover already knows;
 *  check, mate and the repetition rules come with the server's answer. */
function viewAfterOwnJieqiMove(view: JieqiWireView, payload: unknown): JieqiWireView | null {
  const sent = payload as { from?: unknown; to?: unknown } | null;
  const move = view.legalMoves.find((legal) => legal.from === sent?.from && legal.to === sent?.to);
  if (!move || view.status.type !== 'playing' || view.status.turn !== view.perspective) return null;
  const moved = view.board[move.from];
  const target = view.board[move.to];
  if (!moved || moved.faceDown || target?.faceDown) return null;
  const board = { ...view.board, [move.to]: moved };
  delete board[move.from];
  const turn = view.status.turn;
  return {
    ...view,
    board,
    captured: target
      ? [...view.captured, { owner: target.color, role: target.role }]
      : view.captured,
    legalMoves: [],
    inCheck: false,
    status: { type: 'playing', turn: turn === 'red' ? 'black' : 'red' },
    moveNumber: turn === 'black' ? view.moveNumber + 1 : view.moveNumber,
    lastMove: move,
  };
}

const client = createTenantLiveClient<JieqiColor, JieqiWireView, JieqiMove>({
  tenant: jieqiWebTenant,
  gameSpecId: 'jieqi',
  defaultRoomId: 'jq_dev',
  flippable: true,
  boardClass: 'jieqi-live-board',
  ownMove: { mode: 'instant', predict: viewAfterOwnJieqiMove },
  chrome: {
    roomMode: () => roomMode,
  },
  playAgainRequestBody: (state) => ({
    mode: roomMode,
    gameSpecId: 'jieqi',
    preferredColor: 'random',
    ...(roomMode === 'pve' && pveEngineId ? { engineId: pveEngineId } : {}),
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  onFrame: (frame) => {
    if (frame.roomMode === 'pve' || frame.roomMode === 'pvp') roomMode = frame.roomMode;
    if (typeof frame.pveEngineId === 'string') pveEngineId = frame.pveEngineId;
    checkMarks = jieqiFrameCheckMarks(frame.checkMarks);
    adjudicationRule = frame.adjudicationRule;
  },
  onSnapshotApplied: () => {
    if (core) maybePlayJieqiSnapshotSound(core.state.view, core.state.seat);
  },
  onEventApplied: () => {
    if (core) maybePlayJieqiSnapshotSound(core.state.view, core.state.seat);
  },
  resetSounds: resetJieqiSoundState,
  resetState: () => {
    selectedSquare = null;
    draggingFrom = null;
    roomMode = 'pvp';
    pveEngineId = null;
    checkMarks = [];
    lastLiveBoard = null;
    adjudicationRule = undefined;
    repetitionCache = null;
    repetitionUi?.destroy();
    repetitionUi = null;
  },
  renderBoard,
  // Piece glides (pieceAnimation pref). Live: only REMOTE moves animate -- an own
  // move already re-rendered synchronously at input time, so animating the server
  // echo would double-play it. Scrubs glide the stepped-into move forward and
  // reverse-glide the undone one. Skipped mid-drag so a glide never fights the
  // drag ghost. A jieqi move may also REVEAL the piece it moves; the glide
  // carries whatever the final render put on the destination square, so the
  // reveal lands with the piece rather than ahead of it.
  finishBadges: (view) =>
    view.status.type === 'finished'
      ? finishBadgesForResult({
          variant: 'jieqi',
          colors: jieqiWebTenant.colors,
          winner: view.status.winner,
          reason: view.status.reason,
          generalSquare: (color) => generalSquareOn(view.board, color),
        })
      : [],
  // A live move that reveals its piece turns it over (#709 prototype): during
  // the glide for a remote move, in place for an own one (which does not glide).
  // A forward scrub step turns it along its glide; back steps and jumps never do.
  animateBoard: (liveRefs, view, takePendingAnimation) => {
    const live = core?.replay.isLive() ?? false;
    const before = lastLiveBoard;
    lastLiveBoard = live && view ? view.board : null;
    if (!view || draggingFrom) return;
    const pending = takePendingAnimation();
    if (!pending) return;
    const perspective = orientationFor(view);
    if (pending.kind === 'live') {
      const own = pending.color === core?.state.seat;
      if (!own) animateJieqiBoardMove(liveRefs.board, pending.move, perspective);
      const revealed = live ? jieqiRevealSquare(pending.move, before, view.board) : null;
      if (revealed) {
        animateJieqiReveal(liveRefs.board, revealed, pending.color, perspective, {
          alongGlide: !own,
        });
      }
      return;
    }
    if (pending.direction === 'forward') {
      const stepped = view.lastMove;
      if (!stepped) return;
      animateJieqiBoardMove(liveRefs.board, stepped, perspective);
      animateJieqiStepReveal(
        liveRefs.board,
        stepped,
        pending.prevView?.board,
        view.board,
        perspective,
      );
      return;
    }
    const undone = pending.prevView?.lastMove;
    if (undone) animateJieqiBoardMove(liveRefs.board, undone, perspective, { reverse: true });
  },
  renderExtras: (refs, view) => {
    renderCapturedPools(refs, view);
    renderRevealOdds(view);
  },
  onDisabled: (refs) => {
    // renderCapturedPools ran before the enabled guard in the original, so it
    // paints even when the flag is off; then the selection clears.
    renderCapturedPools(refs, core?.displayedView() ?? null);
    selectedSquare = null;
  },
  setup: (ctx) => {
    core = ctx;
    repetitionUi = createJieqiRepetitionWarningUi(ctx.refs.board, () => {
      if (core) renderBoard(core.refs, core.displayedView());
    });
    installJieqiBoardStyles();
    installJieqiBoardInteraction(ctx.refs);
    revealOdds = mountRevealOdds(ctx.refs, () => {
      const pieceSet = readStoredXiangqiPieceSet();
      return ({ color, role }) =>
        renderXiangqiPieceGlyphed({ color, role }, pieceSet, { ariaLabel: '' });
    });
    mountJieqiCaptureStrips(ctx.refs);
    // Hot-reload the viewer's xiangqi piece set mid-game (board + captured pool
    // render from the stored set); mirrors the chess family's appearance hook.
    window.addEventListener(xiangqiAppearanceChangedEvent, ctx.renderAll);
    installSelectionClickAway({
      roots: () => [core?.refs.board],
      hasSelection: () => selectedSquare !== null,
      clearSelection: () => {
        repetitionUi?.cancel();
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
    notate: (move) => `${move.from}-${move.to}`,
    notateLine: (moves) => jieqiLiveMoveLabels(moves, checkMarks),
    isMoveEvent: isJieqiMoveEvent,
  },
  replayCapture: {
    positionKey: replayPositionKey,
    plyForView: (view, ctx) =>
      replayPlyForView(
        view,
        ctx.positionChanged,
        ctx.latestPly,
        ctx.events.filter(isJieqiMoveEvent).length,
      ),
  },
  // A cold join or reload gets every ply back (live-jieqi-replay-history),
  // rebuilt from this viewer's own masked view, live or finished, so a role it
  // never saw stays masked on every ply.
  replayHistory: {
    rebuild: ({ events, view, state }) => {
      const moves = events.filter(isJieqiMoveEvent).map((event) => event.move);
      const seat = isJieqiColor(state.seat) ? state.seat : null;
      return rebuildLiveJieqiHistory(moves, view, seat);
    },
  },
});

export function bootstrapJieqiLiveRoom(page?: TenantPageRoom): void {
  client.bootstrap(page);
}

/** The frame's check marks, or none when absent or malformed. */
export function jieqiFrameCheckMarks(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.map((mark) => (mark === '+' || mark === '#' ? mark : ''));
}

/** from-to labels with the server's + / # for each ply. Exported for tests. */
export function jieqiLiveMoveLabels(
  moves: readonly JieqiMove[],
  marks: readonly string[],
): string[] {
  return moves.map((move, index) => `${move.from}-${move.to}${marks[index] ?? ''}`);
}

export function jieqiReasonPhrase(reason: string): TenantReasonKey {
  switch (reason) {
    case 'checkmate':
      return 'result.checkmate';
    case 'stalemate':
      return 'result.stalemate';
    case 'no-capture-clock':
      return 'result.noProgress';
    case 'repetition':
      return 'result.threefoldRepetition';
    case 'chasing':
      return 'result.perpetualCheck';
    case 'perpetual-chase':
      return 'result.perpetualChase';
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

function renderBoard(liveRefs: LiveRefs, view: JieqiWireView | null): void {
  liveRefs.board.className = 'board jieqi-live-board';
  liveRefs.board.setAttribute('aria-label', 'Jieqi board');
  if (!view) {
    repetitionUi?.update(null, { losingMoves: [] }, false);
    liveRefs.board.replaceChildren();
    return;
  }

  const perspective = orientationFor(view);
  if (repetitionUi && core) {
    const ply = core.replay.latestPly();
    if (
      repetitionCache?.view !== view ||
      repetitionCache.ply !== ply ||
      repetitionCache.seat !== core.state.seat ||
      repetitionCache.rule !== adjudicationRule
    ) {
      const history: PublicRepetitionPosition[] = [];
      // Only consecutive snapshots, ending at this live view. A partial cold
      // history cannot justify a warning, so fail closed until rebuilt.
      for (let at = 0; at <= ply; at++) {
        const snapshot = core.replay.viewAtPly(at);
        if (!snapshot) {
          history.length = 0;
          break;
        }
        history.push(snapshot);
      }
      repetitionCache = {
        view,
        ply,
        seat: core.state.seat,
        rule: adjudicationRule,
        warning: jieqiRepetitionWarning(adjudicationRule, history, view, core.state.seat),
      };
    }
    repetitionUi.update(
      view,
      repetitionCache.warning,
      core.replay.isLive() &&
        core.connection() === 'connected' &&
        !core.state.paused &&
        warnsOfRepetitionLoss(adjudicationRule),
    );
  }
  const drawn = drawnBoardOverlays<JieqiSquare>(annotations?.shapes() ?? []);
  const preview = repetitionUi?.preview(view) ?? view;
  const pending = preview !== view;
  liveRefs.board.innerHTML = renderJieqiBoardSvg(preview, perspective, {
    arrows: drawn.arrows,
    markers: drawn.markers,
    interactive: true,
    selectedSquare: pending ? null : selectedSquare,
    draggingFrom,
    repetitionLossPoints: repetitionUi?.losingDestinations(selectedSquare),
    legalMoves:
      !pending && selectedSquare
        ? view.legalMoves.filter((move) => move.from === selectedSquare)
        : [],
  });
  repetitionUi?.select(selectedSquare, view.legalMoves);
  repetitionUi?.sync();
  // Click + drag are delegated to the persistent board container once at mount
  // (installJieqiBoardInteraction), so they survive these innerHTML re-renders.
}

function handleSquareClick(view: JieqiWireView, square: JieqiSquare): void {
  // canActNow is false while this seat's own move waits on the server (#1397).
  if (!core?.canActNow() || core.connection() !== 'connected') return;
  const result = jieqiClickResult(view, core.state.seat, selectedSquare, square);
  if (result.kind !== 'move') repetitionUi?.cancel();
  if (result.kind === 'noop') return;
  if (result.kind === 'select') {
    selectedSquare = result.square;
    return;
  }
  if (result.kind === 'clear') {
    selectedSquare = null;
    return;
  }
  requestJieqiMove(view, result.move);
}

function requestJieqiMove(view: JieqiWireView, move: JieqiMove): void {
  const play = () => {
    if (!core?.canActNow()) return;
    selectedSquare = null;
    if (core.send({ type: 'move', from: move.from, to: move.to })) {
      playSound(soundForOwnJieqiMove(view, move));
      // A face-up move is drawn played at once (#1397); the move list and
      // clocks follow it.
      core.renderAll();
    }
  };
  if (!repetitionUi || repetitionUi.allowMove(move, play)) play();
}

// Click + drag, delegated to the persistent board container once at mount so they
// survive every innerHTML re-render. Click is the existing select/move; drag lifts
// one of your pieces (face-down or revealed) and drops it on a legal target. A tap
// that never crosses the movement threshold falls through to the click handler.
function installJieqiBoardInteraction(liveRefs: LiveRefs): void {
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
    ghostSizePx: JIEQI_PIECE_PX,
    onSquareClick: (square) => {
      const view = core?.state.view;
      if (!view) return;
      handleSquareClick(view, square as JieqiSquare);
      renderBoard(liveRefs, core?.displayedView() ?? view);
    },
    canDragFrom: (square) => canDragJieqiPiece(square as JieqiSquare),
    ghostHtml: (square) => {
      const entry = core?.state.view?.board[square as JieqiSquare];
      if (!entry) return null;
      return jieqiPieceGhostSvg(entry, undefined, square as JieqiSquare);
    },
    onDragStart: (from) => {
      selectedSquare = from as JieqiSquare;
      draggingFrom = from as JieqiSquare;
      const view = core?.displayedView();
      if (view) renderBoard(liveRefs, view);
    },
    onDrop: (from, to) => dropJieqiPiece(liveRefs, from as JieqiSquare, to as JieqiSquare | null),
  });
}

// Any of YOUR OWN pieces can be lifted on your turn — INCLUDING face-down ones
// (a face-down jieqi piece moves AND reveals, so it is draggable, unlike banqi
// where face-down = click-to-flip). It snaps back if you drop it somewhere it
// cannot move, so this need not require a legal move right now.
function canDragJieqiPiece(square: JieqiSquare): boolean {
  const view = core?.state.view;
  if (!view || !core?.canActNow() || core.connection() !== 'connected') return false;
  if (!isJieqiColor(core.state.seat)) return false;
  if (view.status.type !== 'playing' || view.status.turn !== core.state.seat) return false;
  const entry = view.board[square];
  if (!entry) return false;
  // Jieqi seats ARE colors (red/black): a piece is yours if its color is your seat.
  return entry.color === core.state.seat;
}

function dropJieqiPiece(liveRefs: LiveRefs, from: JieqiSquare, to: JieqiSquare | null): void {
  draggingFrom = null;
  const view = core?.state.view;
  const move = to && view ? view.legalMoves.find((m) => m.from === from && m.to === to) : undefined;
  if (move && view && core?.canActNow()) {
    requestJieqiMove(view, move);
  } else {
    repetitionUi?.cancel();
    selectedSquare = null;
  }
  const shown = core?.displayedView();
  if (shown) renderBoard(liveRefs, shown);
}

// ── Material: captured pools ─────────────────────────────────────────────────

// The captured pools (jieqi-material.ts, shared with Mistboard TV's rail), from the
// DISPLAYED view: the seat's own PlayerView, or the spectator's public view.
function renderCapturedPools(liveRefs: LiveRefs, view: JieqiWireView | null): void {
  renderJieqiMaterial(liveRefs, view, orientationFor(view));
}

// Reveal odds from the DISPLAYED view only: the seat's own PlayerView (or the
// spectator's public view) at the ply on screen, so a scrub shows the odds as
// they stood then and nothing reads past what this viewer was sent.
function renderRevealOdds(view: JieqiWireView | null): void {
  revealOdds?.render({ view, orientation: orientationFor(view) });
}

// ── Replay capture (no fog to redact; capture every distinct position) ────────

function replayPlyForView(
  view: JieqiWireView,
  positionChanged: boolean,
  latestPly: number,
  moveEvents: number,
): number {
  if (view.status.type === 'playing') {
    const completedFullMoves = Math.max(0, view.moveNumber - 1);
    return completedFullMoves * 2 + (view.status.turn === 'black' ? 1 : 0);
  }
  // A game that is over sits at its move count. Counting from what this client
  // happened to capture filed a cold join's final position as ply 1 (it had
  // captured nothing), and a resignation's reveal as a ply past the last move.
  if (moveEvents > 0) return moveEvents;
  if (positionChanged && view.lastMove) return latestPly + 1;
  return latestPly;
}

function replayPositionKey(view: JieqiWireView): string {
  const board = Object.entries(view.board)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([square, entry]) =>
      entry.faceDown ? [square, entry.color, true] : [square, entry.color, entry.role, false],
    );
  return JSON.stringify({
    board,
    lastMove: view.lastMove ?? null,
    moveNumber: view.moveNumber,
    perspective: view.perspective,
    captured: view.captured,
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function isJieqiMoveEvent(event: TenantLiveEvent): event is JieqiMoveEvent {
  const move = (event as { move?: unknown }).move;
  return (
    event.type === 'move-played' &&
    isJieqiColor((event as { color?: unknown }).color) &&
    typeof move === 'object' &&
    move !== null &&
    typeof (move as { from?: unknown }).from === 'string' &&
    typeof (move as { to?: unknown }).to === 'string'
  );
}

function orientationFor(view: JieqiWireView | null): JieqiColor {
  // The core's orientation carries the viewer's flip.
  if (core) return core.orientation();
  return view?.perspective ?? 'red';
}

function isJieqiColor(value: unknown): value is JieqiColor {
  return value === 'red' || value === 'black';
}
