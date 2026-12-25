// Live multiplayer room client for Duck Xiangqi — an OPEN-INFORMATION tenant on
// the generic live-client core (variant-tenant/live-client.ts owns bootstrap,
// frame application, the renderAll skeleton, replay capture and the move list).
//
// What is genuinely this variant's, and lives here: the TWO-PHASE TURN. A turn
// is a piece move and then a duck placement, and only the completed pair is
// sent. Nothing about the first half reaches the server, so a player who
// disconnects between the two halves has made no move at all.

import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  DUCK_XIANGQI_SPEC_ID,
  type DuckXiangqiColor,
  type DuckXiangqiGameState,
  type DuckXiangqiPlayerView,
  type DuckXiangqiSquare,
  type DuckXiangqiTurn,
  duckXiangqiDuckDestinations,
  getDuckXiangqiPlayerView,
} from '@mistboard/game';
import {
  animateDuckXiangqiTurn,
  type DuckXiangqiBoardPhase,
  duckXiangqiBoardSvg,
  duckXiangqiClickResult,
  installDuckXiangqiDrag,
  installDuckXiangqiGhost,
} from './duck-xiangqi-board.js';
// The xiangqi surface stylesheets. WITHOUT THESE the board ground, palace
// diagonals and river label are all drawn and all invisible — the markup is
// correct and the page looks broken.
import './live-xiangqi.css';
import './duck-xiangqi.css';
import { duckPlacementCue, enterDuckGame } from './duck-xiangqi-intro.js';
import {
  playDuckQuack,
  preloadDuckQuack,
  quackForFrameEvent,
  quackForOwnTurn,
} from './duck-xiangqi-quack.js';
import { duckXiangqiTurnLabel } from './duck-xiangqi-turn-label.js';
import { duckXiangqiEnabled } from './feature-flags.js';
import { t } from './i18n/catalog.js';
import { finishBadgesForResult, generalSquareIn } from './live-finish-badges.js';
import { playSound, playTerminalPlan } from './live-sound.js';
import type { LiveRefs } from './live-state.js';
import { setBoardFamily, xiangqiAppearanceChangedEvent } from './theme.js';
import {
  annotationOwner,
  type BoardAnnotations,
  drawnBoardOverlays,
  installBoardAnnotations,
} from './variant-tenant/board-annotations.js';
import type { TenantPageRoom } from './variant-tenant/deferred-room.js';
import {
  createTenantLiveClient,
  type TenantLiveClientContext,
  type TenantLiveEvent,
  type TenantMovePlayed,
} from './variant-tenant/live-client.js';
import type { TenantReasonKey, WebVariantTenant } from './variant-tenant/room-chrome.js';
import { installSelectionClickAway } from './variant-tenant/selection-click-away.js';
import { readStoredXiangqiBoardLayout } from './xiangqi-appearance-storage.js';
import { xiangqiNotationChangedEvent } from './xiangqi-notation.js';

type DuckMoveEvent = TenantMovePlayed<DuckXiangqiColor, DuckXiangqiTurn>;

let core: TenantLiveClientContext<DuckXiangqiColor, DuckXiangqiPlayerView> | null = null;
// The whole two-phase turn, in one variable. `piece` is the ordinary state;
// `duck` means a piece move is chosen, shown optimistically, and NOT yet sent.
let phase: DuckXiangqiBoardPhase = { kind: 'piece', selected: null };
// The point a drag has lifted its piece (or the duck) off, drawn empty while
// the ghost follows the pointer.
let lifted: DuckXiangqiSquare | null = null;
let annotations: BoardAnnotations | null = null;
let roomMode: 'pvp' | 'pve' = 'pvp';
let forfeitDeadline: number | null = null;
let lastStatusType: string | null = null;
// The duck square the live board last drew, so the board is told to play the
// landing exactly once when it moves. Lives here, in the room's own state and
// reset with it, not in the renderer: replay and postgame boards share that.
let lastDrawnDuck: DuckXiangqiSquare | null = null;
// Whether this room is one of the browser's first duck games, which get the full
// placement card (duck-xiangqi-intro.ts). Decided once per room.
let introGame: { room: string; intro: boolean } | null = null;

function isDuckColor(value: unknown): value is DuckXiangqiColor {
  return value === 'red' || value === 'black';
}

const duckWebTenant: WebVariantTenant<DuckXiangqiColor> = {
  displayName: 'variant.duckXiangqi.name',
  colors: ['red', 'black'],
  isColor: isDuckColor,
  oppositeColor: (color) => (color === 'red' ? 'black' : 'red'),
  enabled: duckXiangqiEnabled,
  // Must match `gameRouteBase` in the web tenant registry. Left pointing at the
  // bare `/game/:id` shell, a player who just finished a game lands on the CHESS
  // postgame, which 403s on a tenant event log.
  reviewUrl: (roomId) => `/duck-xiangqi/game/${encodeURIComponent(roomId)}`,
  reasonPhrase: duckReasonPhrase,
  spectatorBody: 'live.spectatorFullBoard',
  selectInstruction: 'live.selectDuck',
  // The compact placement cue: the mover's own chip reads "place duck" while the
  // duck half of the turn is pending.
  turnChipLabel: (seat) => {
    const view = core?.state.view;
    if (!view || phase.kind !== 'duck' || seat !== core?.state.seat || !canInteract(view)) {
      return null;
    }
    return 'live.duckPlaceChip';
  },
};

/** The board after this seat's whole turn (piece and duck), drawn at the
 *  click that completes it (#1397). Open information: the mover knows the
 *  whole result. Repetition and the no-capture limit need history the view
 *  lacks, so a game they end shows ended when the server says so. */
function viewAfterOwnDuckTurn(
  view: DuckXiangqiPlayerView,
  payload: unknown,
): DuckXiangqiPlayerView | null {
  const sent = payload as { from?: unknown; to?: unknown; duckTo?: unknown } | null;
  const piece = view.legalPieceMoves.find(
    (legal) => legal.from === sent?.from && legal.to === sent?.to,
  );
  if (!piece) return null;
  const duckTo = typeof sent?.duckTo === 'string' ? (sent.duckTo as DuckXiangqiSquare) : null;
  const state: DuckXiangqiGameState = {
    id: view.id,
    board: view.board,
    ...(view.duck ? { duck: view.duck } : {}),
    status: view.status,
    moveNumber: view.moveNumber,
    positionCounts: {},
    progressPlies: 0,
  };
  try {
    return getDuckXiangqiPlayerView(
      applyDuckXiangqiTurn(state, { ...piece, duckTo }),
      view.perspective,
    );
  } catch {
    // The kernel throws on a turn it refuses; the board waits for the server.
    return null;
  }
}

const client = createTenantLiveClient<DuckXiangqiColor, DuckXiangqiPlayerView, DuckXiangqiTurn>({
  tenant: duckWebTenant,
  gameSpecId: DUCK_XIANGQI_SPEC_ID,
  defaultRoomId: 'dkx_dev',
  flippable: true,
  boardClass: 'duck-xiangqi-live-board',
  ownMove: { mode: 'instant', predict: viewAfterOwnDuckTurn },
  finishBadges: (view, previous) =>
    view.status.type === 'finished'
      ? finishBadgesForResult({
          variant: DUCK_XIANGQI_SPEC_ID,
          colors: duckWebTenant.colors,
          winner: view.status.winner,
          reason: view.status.reason,
          // A captured general is gone from the final board: badge where it stood.
          generalSquare: (color) => generalSquareIn([view.board, previous?.board], color),
        })
      : [],
  chrome: {
    roomMode: () => roomMode,
    forfeitDeadline: () => forfeitDeadline,
  },
  playAgainRequestBody: (state) => ({
    mode: roomMode,
    gameSpecId: DUCK_XIANGQI_SPEC_ID,
    preferredColor: 'random',
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  onFrame: (frame) => {
    if (frame.roomMode === 'pve' || frame.roomMode === 'pvp') roomMode = frame.roomMode;
    forfeitDeadline = typeof frame.forfeitDeadline === 'number' ? frame.forfeitDeadline : null;
    const event = frame.event;
    if (
      event &&
      (event as { type?: unknown }).type === 'move-played' &&
      (event as { color?: unknown }).color !== frame.seat
    ) {
      playSound('move');
    }
    if (quackForFrameEvent(event, frame.seat)) playDuckQuack();
    maybePlayTerminalSound();
  },
  resetState: () => {
    phase = { kind: 'piece', selected: null };
    lifted = null;
    roomMode = 'pvp';
    forfeitDeadline = null;
    lastStatusType = null;
    lastDrawnDuck = null;
    introGame = null;
  },
  renderBoard: (refs, view) => {
    reconcileInteractionState(core?.state.view ?? null);
    renderBoard(refs, view);
  },
  // Scrubbing the room's replay glides the turn stepped over, the piece and the
  // duck together. Live turns keep the landing plop (renderBoard) and no glide.
  animateBoard: (liveRefs, view, takePendingAnimation) => {
    if (!view) return;
    const pending = takePendingAnimation();
    if (pending?.kind !== 'scrub') return;
    const perspective = orientationFor(view);
    if (pending.direction === 'forward') {
      animateDuckXiangqiTurn(liveRefs.board, pending.prevView, view, perspective);
    } else if (pending.prevView) {
      animateDuckXiangqiTurn(liveRefs.board, view, pending.prevView, perspective, {
        reverse: true,
      });
    }
  },
  renderExtras: (refs, view) => renderPhaseNotice(refs, view),
  onDisabled: (refs) => {
    phase = { kind: 'piece', selected: null };
    renderPhaseNotice(refs, null);
  },
  setup: (ctx) => {
    core = ctx;
    setBoardFamily('xiangqi');
    installBoardInteraction(ctx.refs);
    window.addEventListener(xiangqiAppearanceChangedEvent, ctx.renderAll);
    // The board draws coordinates in the reader's notation style when they are
    // on, and the theme gear changes it mid-game, as the standard room handles.
    window.addEventListener(xiangqiNotationChangedEvent, () => ctx.renderAll());
    installSelectionClickAway({
      roots: () => [core?.refs.board],
      hasSelection: () => {
        const current = phase;
        return current.kind === 'duck' || current.selected !== null;
      },
      clearSelection: () => {
        // Clicking away in phase two abandons the whole turn. Safe: nothing has
        // been sent, so there is no half-move on the server to unwind.
        phase = { kind: 'piece', selected: null };
        core?.renderAll();
      },
    });
  },
  moveList: {
    rowClass: 'move-row xiangqi-move-row',
    cellPrefix: 'xiangqi-move-row',
    listClass: 'xiangqi-move-list',
    masked: false,
    notate: duckXiangqiTurnLabel,
    isMoveEvent: isDuckMoveEvent,
  },
  replayCapture: {
    positionKey: replayPositionKey,
    plyForView: (view, ctx) => replayPlyForView(view, ctx.positionChanged, ctx.latestPly),
  },
  // Perfect information: the event log carries every turn unredacted, so the
  // per-ply history is rebuilt through the kernel on mount and after reconnect.
  replayHistory: {
    rebuild: ({ events, view, state }) => {
      const perspective = isDuckColor(state.seat) ? state.seat : view.perspective;
      let gameState = createInitialDuckXiangqiState(view.id);
      const snapshots = [{ ply: 0, view: getDuckXiangqiPlayerView(gameState, perspective) }];
      for (const event of events) {
        if (!isDuckMoveEvent(event)) continue;
        let next: typeof gameState;
        try {
          next = applyDuckXiangqiTurn(gameState, event.move);
        } catch {
          // The kernel throws on an illegal turn rather than returning the same
          // state. Keep the captured history instead of rebuilding a wrong one.
          return null;
        }
        gameState = next;
        snapshots.push({
          ply: snapshots.length,
          view: getDuckXiangqiPlayerView(gameState, perspective),
        });
      }
      return snapshots;
    },
  },
});

export function bootstrapDuckXiangqiLiveRoom(page?: TenantPageRoom): void {
  client.bootstrap(page);
}

// ── Rendering ────────────────────────────────────────────────────────────────

/** Legal destinations for whichever half of the turn is being collected. */
function targetsForPhase(view: DuckXiangqiPlayerView): DuckXiangqiSquare[] {
  const current = phase;
  if (current.kind === 'duck') {
    return duckXiangqiDuckDestinations(view.board, view.duck, current.move.from, current.move.to);
  }
  if (!current.selected) return [];
  const from = current.selected;
  return view.legalPieceMoves.filter((move) => move.from === from).map((move) => move.to);
}

function renderBoard(liveRefs: LiveRefs, view: DuckXiangqiPlayerView | null): void {
  liveRefs.board.className = 'board duck-xiangqi-live-board';
  liveRefs.board.setAttribute('aria-label', 'Duck Xiangqi board');
  if (!view) {
    liveRefs.board.replaceChildren();
    return;
  }
  // Right-click arrows and circles. `installBoardAnnotations` below captures the
  // gesture, but the shapes only exist on screen if each render draws them.
  const drawn = drawnBoardOverlays<DuckXiangqiSquare>(annotations?.shapes() ?? []);
  // Land once, live only: scrubbing the replay moves the duck too, and that is
  // reading a game, not watching a duck arrive.
  const live = core?.replay.isLive() ?? true;
  const duckLanded = live && !!view.duck && lastDrawnDuck !== null && view.duck !== lastDrawnDuck;
  if (live) lastDrawnDuck = view.duck ?? null;
  liveRefs.board.innerHTML = duckXiangqiBoardSvg(view, orientationFor(view), {
    interactive: true,
    phase,
    targets: targetsForPhase(view),
    arrows: drawn.arrows,
    markers: drawn.markers,
    duckLanded,
    lifted,
  });
}

/**
 * Say which half of the turn is pending. A two-action turn is unfamiliar enough
 * that without this a player reads the pause after their piece move as the move
 * having failed, and clicks the piece again.
 */
function renderPhaseNotice(liveRefs: LiveRefs, view: DuckXiangqiPlayerView | null): void {
  // Return WITHOUT clearing when there is nothing to say. The shared room
  // chrome owns this element: it writes "Invite opponent" and "Viewing replay"
  // into it and hides the whole section during normal connected play. Clearing
  // unconditionally here blanked those, and unhiding is what makes this one
  // visible at all - the section is `hidden` in the markup, so appending to it
  // rendered a notice nobody could see. Same shape as the fortress check notice.
  if (!view || phase.kind !== 'duck' || !canInteract(view)) return;
  // A player new to the variant gets the card; everyone else gets the chip
  // (`turnChipLabel` above), which says the same thing without taking space.
  // This seat has placed the duck once per completed full move.
  const room = core?.state.room ?? '';
  if (introGame?.room !== room) introGame = { room, intro: enterDuckGame(room) };
  const placementIndex = Math.max(0, view.moveNumber - 1);
  if (duckPlacementCue({ introGame: introGame.intro, placementIndex }) !== 'card') return;
  liveRefs.actionSection.hidden = false;
  liveRefs.actionStatus.replaceChildren();
  const notice = document.createElement('div');
  // The site's own notice card, in the pending tone, rather than a bespoke one:
  // a player has seen this exact card say "Invite opponent" a minute earlier.
  notice.className = 'action-notice pending';
  const strong = document.createElement('strong');
  strong.textContent = t('live.duckPlaceTitle');
  const body = document.createElement('p');
  body.textContent = t('live.duckPlaceBody');
  notice.append(strong, body);
  liveRefs.actionStatus.append(notice);
}

// ── Interaction ──────────────────────────────────────────────────────────────

function installBoardInteraction(liveRefs: LiveRefs): void {
  preloadDuckQuack();
  annotations = installBoardAnnotations({
    board: liveRefs.board,
    gameId: () => annotationOwner(core?.state.view),
    repaint: () => {
      const view = core?.displayedView();
      if (view) renderBoard(liveRefs, view);
    },
  });
  // Phase two shows no target dots when the duck may go anywhere, so the ghost
  // under the cursor IS the affordance. Installed once on the board element; it
  // writes into the ghost layer rather than triggering a render.
  installDuckXiangqiGhost({
    board: liveRefs.board,
    active: () => {
      const view = core?.state.view;
      // Not while the duck itself is being dragged: the drag ghost is under the
      // pointer and the snap disc marks the point, as for a dragged piece.
      return !!view && phase.kind === 'duck' && lifted === null && canInteract(view);
    },
    isTarget: (square) => {
      const view = core?.state.view;
      return !!view && targetsForPhase(view).includes(square);
    },
    perspective: () => orientationFor(core?.state.view ?? null),
    // Mirrors the renderer's own default: this client never passes a layout.
    layout: () => readStoredXiangqiBoardLayout(),
    pieceSet: () => undefined,
  });
  // Drag and click share one rule set: a drag resolves through the same click
  // handler, so dropping a piece arms phase two and dropping the duck ends it.
  installDuckXiangqiDrag({
    board: liveRefs.board,
    view: () => {
      const view = core?.state.view;
      return view && canInteract(view) ? view : null;
    },
    seat: () => (isDuckColor(core?.state.seat) ? core.state.seat : null),
    phase: () => phase,
    setPhase: (next) => {
      phase = next;
    },
    targets: () => {
      const view = core?.state.view;
      return view ? targetsForPhase(view) : [];
    },
    lift: (square) => {
      lifted = square;
      const view = core?.displayedView();
      if (view) renderBoard(liveRefs, view);
    },
    click: handleSquareClick,
  });
}

function handleSquareClick(square: DuckXiangqiSquare): void {
  const view = core?.state.view;
  if (!view || !canInteract(view)) return;

  const result = duckXiangqiClickResult({
    view,
    seat: isDuckColor(core?.state.seat) ? core.state.seat : null,
    phase,
    targets: targetsForPhase(view),
    square,
    capturesGeneral: (_from, to) => {
      const target = view.board[to];
      return !!target && target.role === 'general' && target.color !== core?.state.seat;
    },
  });

  switch (result.kind) {
    case 'select':
      phase = { kind: 'piece', selected: result.square };
      break;
    case 'clear':
      phase = { kind: 'piece', selected: null };
      break;
    case 'await-duck':
      // Phase one. Deliberately silent and unsent: the turn is half-made.
      phase = { kind: 'duck', move: result.move };
      break;
    case 'turn':
      core?.send({
        type: 'move',
        from: result.turn.from,
        to: result.turn.to,
        ...(result.turn.duckTo === null ? {} : { duckTo: result.turn.duckTo }),
      });
      playSound('move');
      if (quackForOwnTurn(result.turn)) playDuckQuack();
      phase = { kind: 'piece', selected: null };
      break;
    case 'noop':
      return;
  }
  core?.renderAll();
}

function canInteract(view: DuckXiangqiPlayerView): boolean {
  return (
    !!core &&
    // False while this seat's own turn waits on the server (#1397).
    core.canActNow() &&
    core.replay.isLive() &&
    core.connection() === 'connected' &&
    view.status.type === 'playing' &&
    isDuckColor(core.state.seat) &&
    view.status.turn === core.state.seat
  );
}

/**
 * Drop a half-made turn whenever the frame that arrived invalidates it.
 *
 * This is the failure mode a two-phase turn adds and a one-phase turn cannot
 * have: a reconnect, an opponent move, or the game ending while the duck is
 * pending would otherwise strand `phase` in `duck` pointing at a piece move the
 * server never saw, and the next click would send a turn from a stale position.
 */
function reconcileInteractionState(view: DuckXiangqiPlayerView | null): void {
  if (!view || !canInteract(view)) {
    phase = { kind: 'piece', selected: null };
    return;
  }
  const current = phase;
  if (current.kind === 'duck') {
    // The pending piece move must still be legal in the position we now hold.
    const stillLegal = view.legalPieceMoves.some(
      (move) => move.from === current.move.from && move.to === current.move.to,
    );
    if (!stillLegal) phase = { kind: 'piece', selected: null };
    return;
  }
  const selected = current.selected;
  if (selected && !view.legalPieceMoves.some((move) => move.from === selected)) {
    phase = { kind: 'piece', selected: null };
  }
}

// ── Sound, notation, replay ──────────────────────────────────────────────────

function maybePlayTerminalSound(): void {
  const view = core?.state.view;
  if (!view) return;
  const status = view.status.type;
  if (lastStatusType === 'playing' && status === 'finished') {
    const seat = core?.state.seat;
    const winner = view.status.type === 'finished' ? view.status.winner : null;
    const reason = view.status.type === 'finished' ? view.status.reason : null;
    playTerminalPlan(winner === null ? 'draw' : winner === seat ? 'win' : 'lose', reason);
  }
  lastStatusType = status;
}

function isDuckMoveEvent(event: TenantLiveEvent): event is DuckMoveEvent {
  return (event as { type?: unknown }).type === 'move-played';
}

function orientationFor(view: DuckXiangqiPlayerView | null): DuckXiangqiColor {
  // The core's orientation carries the viewer's flip.
  if (core) return core.orientation();
  return view?.perspective ?? 'red';
}

function replayPlyForView(
  view: DuckXiangqiPlayerView,
  positionChanged: boolean,
  latestPly: number,
): number {
  if (view.status.type === 'playing') {
    const completedFullMoves = Math.max(0, view.moveNumber - 1);
    return completedFullMoves * 2 + (view.status.turn === 'black' ? 1 : 0);
  }
  if (positionChanged && view.lastMove) return latestPly + 1;
  return latestPly;
}

function replayPositionKey(view: DuckXiangqiPlayerView): string {
  const board = Object.entries(view.board)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([square, piece]) => [square, piece.color, piece.role]);
  // The duck is part of the position: two boards with identical pieces and the
  // duck elsewhere are different positions, and every piece's move set differs.
  return JSON.stringify({ board, duck: view.duck ?? null, moveNumber: view.moveNumber });
}

export function duckReasonPhrase(reason: string): TenantReasonKey {
  switch (reason) {
    case 'general-captured':
      return 'result.generalCapture';
    case 'stalemate':
      return 'result.noLegalTurn';
    case 'progress':
      return 'result.sixtyMovesNoCapture';
    case 'repetition':
      return 'result.threefoldRepetition';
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
