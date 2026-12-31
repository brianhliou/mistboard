// The Chinese checkers room (#1232): casual games against the server's bot,
// unlaunched. Tap one of your pieces, then a lit hole; the server referees every
// move and the bot replies from a worker thread. A refused tap is told as a
// bubble on the board at the hole, never as a card beside it.

import {
  CHINESE_CHECKERS_NO_SELECTION,
  type ChineseCheckersSelection,
  chineseCheckersFlipFor,
  chineseCheckersHoleCenter,
  chineseCheckersInputContext,
  chineseCheckersTap,
  GRID_INTERACTION_COLORS,
  renderChineseCheckersBoardSvg,
} from '@mistboard/board-render';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRejection,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersHomeDeadlineMovesLeft,
  chineseCheckersKernelState,
  chineseCheckersMoveRejection,
  chineseCheckersRulesAsServed,
  chineseCheckersStartingCornerPieces,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersPlayerView,
  isChineseCheckersPlayableEngineId,
  isChineseCheckersSide,
} from '@mistboard/game';
import {
  animateChineseCheckersMove,
  chineseCheckersAnimationPath,
} from './chinese-checkers-anim.js';
import {
  currentChineseCheckersBoardLook,
  currentChineseCheckersMarbleStyle,
} from './chinese-checkers-board-look.js';
import { DISPLAY_PREFERENCES_CHANGE_EVENT, readDisplayPreferences } from './display-preferences.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { noticeReadMs, placeChaseBubble } from './live-banqi-chase-bubble.js';
import {
  chineseCheckersMoveSoundTimesMs,
  maybePlayChineseCheckersTerminalSound,
  playChineseCheckersMoveSounds,
  resetChineseCheckersSoundState,
} from './live-chinese-checkers-sound.js';
import './live-chinese-checkers.css';
import './live-xiangqi.css';
import type { LiveRefs } from './live-state.js';
import { installBoardDrag } from './variant-tenant/board-drag.js';
import type { TenantPageRoom } from './variant-tenant/deferred-room.js';
import {
  createTenantLiveClient,
  type TenantLiveClientContext,
  type TenantLiveEvent,
  type TenantMovePlayed,
} from './variant-tenant/live-client.js';
import type { WebVariantTenant } from './variant-tenant/room-chrome.js';

let core: TenantLiveClientContext<ChineseCheckersSide, ChineseCheckersPlayerView> | null = null;
let roomMode: 'pvp' | 'pve' = 'pvp';
let pveEngineId: string | null = null;
let selection: ChineseCheckersSelection = CHINESE_CHECKERS_NO_SELECTION;
// The position the selection was made on; any other position drops it.
let selectionKey: string | null = null;
// The hole a marble is being dragged from: its marble stays there, faded, while
// the ghost is up (Jungle's drag source), and the selection disc under it goes.
let draggingFrom: number | null = null;
// The legal destination under a dragged marble, lit like Jungle's hover target.
let dragOverHole: number | null = null;
// The player's own move, shown as played from the moment it is released (a
// tap or a drop), not one network round trip later when the server echoes it
// (270 ms and more on prod, the board frozen meanwhile). Drawn over the
// server's view while that view is still the position it was played on, the
// game is on and the socket is up; the echo (a new ply), a refusal, a clock
// that fell, a dropped socket or OWN_MOVE_TIMEOUT_MS without an answer puts
// the server's board back. `play` is what the next render plays, once: a tap
// hops the marble along its path, a drop only clicks it down where it was
// dropped (no slide back from its origin).
let ownMove: {
  key: string;
  view: ChineseCheckersPlayerView;
  play: 'glide' | 'land' | null;
  timer: ReturnType<typeof setTimeout>;
} | null = null;
// The move this client sent, until its echo: that echo neither animates nor
// sounds again (the release already did both).
let sentMove: { from: number; to: number } | null = null;
// A server that never answers a move (an out-of-step client it ignores) gets
// its own board back after this long.
export const OWN_MOVE_TIMEOUT_MS = 5000;
// Follow the pointer for the drag target while a marble is in hand (`setup`).
let startDragHover = (): void => {};
let stopDragHover = (): void => {};

const REJECTION_KEYS: Record<ChineseCheckersRejection, I18nKey> = {
  'game-over': 'live.chineseCheckersRefused',
  'unknown-hole': 'live.chineseCheckersRefused',
  'same-hole': 'live.chineseCheckersRefused',
  'no-piece': 'live.chineseCheckersNoPiece',
  'not-your-piece': 'live.chineseCheckersNotYours',
  occupied: 'live.chineseCheckersOccupied',
  // A tap on a hole out of reach just drops the selection, with no notice; the
  // referee refusing one (a client out of step) gets the plain refusal.
  unreachable: 'live.chineseCheckersRefused',
  'neutral-corner': 'live.chineseCheckersSideCorner',
  'home-closed': 'live.chineseCheckersHomeClosed',
};

export function chineseCheckersRejectionText(reason: unknown): string {
  return t(
    typeof reason === 'string' && reason in REJECTION_KEYS
      ? REJECTION_KEYS[reason as ChineseCheckersRejection]
      : 'live.chineseCheckersRefused',
  );
}

/** The bot a new game opens against: the room's own level, or the top offered
 *  level for a room recorded against one no longer offered (level 8). */
export function playAgainEngineId(engineId: string): string {
  return isChineseCheckersPlayableEngineId(engineId)
    ? engineId
    : CHINESE_CHECKERS_PLAYABLE_ENGINE_IDS.at(-1)!;
}

function viewKernel(view: ChineseCheckersPlayerView): ChineseCheckersState {
  const { perspective: _perspective, legalMoves: _legalMoves, ...room } = view;
  return chineseCheckersKernelState({ ...room, repetitions: {} });
}

/** The view after the player's own move, as the kernel plays it, for the board
 *  only (its path and where every marble stands); null for a move it refuses. */
function viewAfterOwnMove(
  view: ChineseCheckersPlayerView,
  move: ChineseCheckersMove,
): ChineseCheckersPlayerView | null {
  const { perspective, legalMoves: _legalMoves, ...room } = view;
  const next = applyChineseCheckersRoomMove({ ...room, repetitions: {} }, move);
  return next.ok ? getChineseCheckersPlayerView(next.state, perspective) : null;
}

function dropOwnMove(): void {
  if (ownMove) clearTimeout(ownMove.timer);
  ownMove = null;
}

/** The own move still waiting on the server, or null (dropping it) once the
 *  server's view moved on, the game stopped or the socket went. */
function pendingOwnMove(): typeof ownMove {
  if (!ownMove) return null;
  const view = core?.state.view;
  if (
    !view ||
    positionKey(view) !== ownMove.key ||
    view.status.type !== 'playing' ||
    core?.connection() !== 'connected'
  ) {
    dropOwnMove();
    return null;
  }
  return ownMove;
}

function positionKey(view: ChineseCheckersPlayerView): string {
  return `${view.id}:${view.ply}`;
}

/** Own moves before the deadline from which the room warns about it. */
export const CHINESE_CHECKERS_DEADLINE_WARNING_MOVES = 10;

/**
 * The starting-corner deadline warning for the seated player on their turn:
 * the hole of a piece still in their starting corner and the line to show
 * there, from the last ten own moves before the deadline (the deadline move
 * included) while any piece remains. Null otherwise, and always for a game
 * whose rules set no deadline.
 */
export function chineseCheckersDeadlineNotice(
  view: ChineseCheckersPlayerView,
  seat: unknown,
): { hole: number; text: string } | null {
  if (!isChineseCheckersSide(seat) || seat !== view.perspective) return null;
  if (view.status.type !== 'playing' || view.status.turn !== seat) return null;
  const deadline = view.rules.homeDeadlineMove;
  const left = chineseCheckersHomeDeadlineMovesLeft(view);
  if (deadline === null || left === null || left > CHINESE_CHECKERS_DEADLINE_WARNING_MOVES)
    return null;
  const home = chineseCheckersStartingCornerPieces(view, seat);
  if (home.length === 0) return null;
  const count =
    left === 1
      ? t('live.chineseCheckersMovesLeftOne')
      : t('live.chineseCheckersMovesLeft', { count: left });
  return {
    hole: home[0]!,
    text: `${t('live.chineseCheckersHomeDeadlineWarning', { move: deadline })} ${count}`,
  };
}

// The position the deadline warning was last shown on: once per position, so
// a redraw (a tap, a resize) does not bring a dismissed one back.
let deadlineNoticeKey: string | null = null;

function maybeShowDeadlineNotice(): void {
  if (!core?.refs.board.isConnected) return;
  const view = core.state.view;
  if (!view || !core.canActNow()) return;
  const key = positionKey(view);
  if (deadlineNoticeKey === key) return;
  const notice = chineseCheckersDeadlineNotice(view, core.state.seat);
  if (!notice) return;
  deadlineNoticeKey = key;
  showBubble(core.refs.board, notice.hole, notice.text);
}

// --- The board notice ------------------------------------------------------

let bubble: HTMLElement | null = null;
let bubbleHole: number | null = null;
let bubbleTimer: ReturnType<typeof setTimeout> | null = null;

function clearBubble(): void {
  if (bubbleTimer) clearTimeout(bubbleTimer);
  bubbleTimer = null;
  bubble?.remove();
  bubble = null;
  bubbleHole = null;
}

function positionBubble(board: HTMLElement): void {
  if (!bubble || bubbleHole === null) return;
  const host = bubble.parentElement;
  const hole = board.querySelector(`[data-hole="${bubbleHole}"]`);
  const surface = board.querySelector('svg') ?? board;
  if (!host || !hole) return;
  const hostRect = host.getBoundingClientRect();
  const holeRect = hole.getBoundingClientRect();
  const boardRect = surface.getBoundingClientRect();
  if (holeRect.width === 0 || boardRect.width === 0) return;
  const rel = (r: DOMRect) => ({
    left: r.left - hostRect.left,
    top: r.top - hostRect.top,
    width: r.width,
    height: r.height,
  });
  bubble.style.setProperty('--banqi-chase-board-max', `${Math.max(0, boardRect.width - 12)}px`);
  const from =
    selection.selected === null ? null : board.querySelector(`[data-hole="${selection.selected}"]`);
  const placed = placeChaseBubble(
    rel(holeRect),
    rel(boardRect),
    { width: bubble.offsetWidth, height: bubble.offsetHeight },
    from ? rel(from.getBoundingClientRect()) : null,
  );
  bubble.style.left = `${placed.left}px`;
  bubble.style.top = `${placed.top}px`;
  bubble.style.setProperty('--banqi-chase-caret-x', `${placed.caretX}px`);
  bubble.classList.toggle('banqi-chase-bubble--below', placed.below);
}

/** Show a notice at a hole on the board, up for a reading time or until the next tap. */
function showBubble(board: HTMLElement, hole: number, text: string): void {
  const stage = board.closest<HTMLElement>('.board-stage') ?? board;
  if (!bubble) {
    bubble = document.createElement('div');
    bubble.className = 'banqi-chase-bubble cc-notice';
    bubble.dataset.ccNotice = '';
    bubble.setAttribute('role', 'status');
    bubble.setAttribute('aria-live', 'polite');
  }
  if (!bubble.isConnected) stage.append(bubble);
  bubbleHole = hole;
  bubble.textContent = text;
  positionBubble(board);
  if (bubbleTimer) clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(clearBubble, noticeReadMs(text));
}

// --- Room ------------------------------------------------------------------

const tenant: WebVariantTenant<ChineseCheckersSide> = {
  displayName: 'live.chineseCheckersTitle',
  colors: ['red', 'blue'],
  isColor: isChineseCheckersSide,
  oppositeColor: (color) => (color === 'red' ? 'blue' : 'red'),
  // Admission is the server's (MISTBOARD_CHINESE_CHECKERS_ENABLED).
  enabled: () => true,
  // The finished game's review page (#1232), behind the same flag as the room.
  reviewUrl: (roomId) => `/chinese-checkers/game/${encodeURIComponent(roomId)}`,
  reasonPhrase: (reason) => {
    switch (reason) {
      case 'home':
        return 'result.allHome';
      case 'no-moves':
        return 'result.noLegalMoves';
      case 'repetition':
        return 'result.repetition';
      case 'ply-cap':
        return 'result.moveLimit';
      case 'home-deadline':
        return 'result.homeDeadline';
      case 'agreement':
        return 'result.agreement';
      case 'timeout':
        return 'result.timeout';
      case 'resignation':
        return 'result.resignation';
      case 'abandonment':
        return 'result.abandonment';
      default:
        return 'result.gameRules';
    }
  },
  // The starting-corner deadline names the loser and the move it fell on; every
  // other ending keeps the shared line.
  finishedLine: (winner, reason) => chineseCheckersFinishedLine(winner, reason, core?.state.view),
  spectatorBody: 'live.spectatorFullBoard',
  selectInstruction: 'live.chineseCheckersSelect',
};

/** "Blue did not leave the starting corner by move 50", the move read from the
 *  game's own rules; null for any other ending (the shared line). */
export function chineseCheckersFinishedLine(
  winner: ChineseCheckersSide | null,
  reason: string,
  view: Pick<ChineseCheckersPlayerView, 'rules'> | null | undefined,
): string | null {
  const move = view?.rules.homeDeadlineMove ?? null;
  if (reason !== 'home-deadline' || winner === null || move === null) return null;
  const loser = winner === 'red' ? 'blue' : 'red';
  return t('result.chineseCheckersHomeDeadline', {
    color: t(loser === 'red' ? 'setup.red' : 'setup.blue'),
    move,
  });
}

function isMoveEvent(
  event: TenantLiveEvent,
): event is TenantMovePlayed<ChineseCheckersSide, ChineseCheckersMove> {
  if (event.type !== 'move-played' || !isChineseCheckersSide(event.color)) return false;
  const move = event.move as { from?: unknown; to?: unknown } | undefined;
  return Number.isInteger(move?.from) && Number.isInteger(move?.to);
}

function boardSvg(view: ChineseCheckersPlayerView, actionable: boolean): string {
  if (!actionable || selectionKey !== positionKey(view)) {
    selection = CHINESE_CHECKERS_NO_SELECTION;
    selectionKey = null;
  }
  const mine = actionable
    ? view.board.flatMap((side, hole) => (side === view.perspective ? [hole] : []))
    : [];
  return renderChineseCheckersBoardSvg({
    board: view.board,
    piecesPerSide: view.rules.piecesPerSide,
    flip: chineseCheckersFlipFor(core?.orientation() ?? view.perspective),
    lastMovePath: view.lastMove?.path ?? null,
    selected: selection.selected,
    destinations: selection.destinations,
    interactive: true,
    actionable: mine,
    title: t('live.chineseCheckersBoard'),
    look: currentChineseCheckersBoardLook(),
    marbles: currentChineseCheckersMarbleStyle(),
  });
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The display setting "show legal move destinations" (account settings),
 *  read on every draw so a change applies at the next render. */
function showDestinations(): boolean {
  try {
    return readDisplayPreferences().pieceDestinations;
  } catch {
    return true;
  }
}

/**
 * What the shared renderer does not draw: the destination dots go when the
 * player turned them off (the holes stay focusable and keep their "legal
 * destination" label), and each destination of the selected marble gets a
 * hidden ghost of it, which a hovering mouse or pen shows (Gomoku's hover
 * stone, `setup` below). Drawn only beside a live selection, which boardSvg
 * already dropped off-turn, so a redraw for any other reason clears them.
 */
function decorateBoard(board: HTMLElement, view: ChineseCheckersPlayerView): void {
  if (!showDestinations()) board.querySelector('.cc-hints')?.remove();
  if (draggingFrom !== null) decorateDrag(board);
  const from = selection.selected;
  if (from === null || selection.destinations.length === 0) return;
  const marble = board.querySelector(`.cc-piece[data-piece-hole="${from}"]`);
  const hits = board.querySelector('.cc-hits');
  const side = view.board[from];
  if (!marble || !hits?.parentNode || !isChineseCheckersSide(side)) return;
  const flip = chineseCheckersFlipFor(core?.orientation() ?? view.perspective);
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('class', 'cc-ghosts');
  group.setAttribute('pointer-events', 'none');
  group.setAttribute('aria-hidden', 'true');
  for (const hole of selection.destinations) {
    // The same marble, paint and all, at the hole it would land on.
    const ghost = marble.cloneNode(false) as Element;
    ghost.removeAttribute('data-piece-hole');
    ghost.setAttribute('class', `cc-ghost cc-ghost--${side}`);
    ghost.setAttribute('data-ghost-hole', String(hole));
    const { x, y } = chineseCheckersHoleCenter(hole, flip);
    ghost.setAttribute('cx', String(x));
    ghost.setAttribute('cy', String(y));
    ghost.setAttribute('visibility', 'hidden');
    group.append(ghost);
  }
  hits.parentNode.insertBefore(group, hits);
}

/**
 * The board under a drag, as Jungle's: the lifted marble stays on its hole,
 * faded (`.cc-drag-source`, Jungle's `.jungle-drag-source`), with no selection
 * disc under it, and each legal destination gets a hidden filled disc in the
 * grid boards' hover-target green, which `showDragTarget` lights under the
 * pointer. Click-select keeps its disc; only the drag drops it.
 */
function decorateDrag(board: HTMLElement): void {
  const marble = board.querySelector(`.cc-piece[data-piece-hole="${draggingFrom}"]`);
  marble?.classList.add('cc-drag-source');
  board.querySelector('.cc-selected')?.remove();
  const radius = marble?.getAttribute('r');
  const hits = board.querySelector('.cc-hits');
  if (!radius || !hits?.parentNode || selection.destinations.length === 0) return;
  const group = document.createElementNS(SVG_NS, 'g');
  group.setAttribute('class', 'cc-drag-targets');
  group.setAttribute('pointer-events', 'none');
  group.setAttribute('aria-hidden', 'true');
  for (const hole of selection.destinations) {
    const centre = hits.querySelector(`.cc-hit[data-hole="${hole}"]`);
    if (!centre) continue;
    const target = document.createElementNS(SVG_NS, 'circle');
    target.setAttribute('class', 'cc-drag-target');
    target.setAttribute('data-target-hole', String(hole));
    target.setAttribute('cx', centre.getAttribute('cx') ?? '0');
    target.setAttribute('cy', centre.getAttribute('cy') ?? '0');
    // The marble's own size: the lit hole shows where the marble will sit.
    target.setAttribute('r', radius);
    target.setAttribute('fill', GRID_INTERACTION_COLORS.targetHover);
    target.setAttribute('visibility', 'hidden');
    group.append(target);
  }
  // Under the destination dots, as the grid boards draw it; the lit hole's dot
  // goes while it is lit.
  hits.parentNode.insertBefore(group, board.querySelector('.cc-hints') ?? hits);
  showDragTarget(board, dragOverHole);
}

/** Lights the drag target on `hole` (null or an illegal hole: none) and hides
 *  that hole's destination dot, as a grid board's hovered target does. */
function showDragTarget(board: HTMLElement, hole: number | null): void {
  dragOverHole = hole;
  let lit: Element | null = null;
  for (const target of board.querySelectorAll('.cc-drag-target')) {
    const on = target.getAttribute('data-target-hole') === String(hole);
    target.setAttribute('visibility', on ? 'visible' : 'hidden');
    if (on) lit = target;
  }
  for (const dot of board.querySelectorAll('.cc-hint')) {
    const under =
      lit !== null &&
      dot.getAttribute('cx') === lit.getAttribute('cx') &&
      dot.getAttribute('cy') === lit.getAttribute('cy');
    if (under) dot.setAttribute('visibility', 'hidden');
    else dot.removeAttribute('visibility');
  }
}

/** The marble on `hole` alone in its own SVG, for the drag ghost, with its
 *  size in board units (the marble and its rim). */
function marbleGhost(board: HTMLElement, hole: number): { html: string; units: number } | null {
  const marble = board.querySelector(`.cc-piece[data-piece-hole="${hole}"]`);
  if (!marble) return null;
  const half = Number(marble.getAttribute('r')) + Number(marble.getAttribute('stroke-width')) / 2;
  if (!(half > 0)) return null;
  const copy = marble.cloneNode(false) as Element;
  copy.removeAttribute('data-piece-hole');
  copy.removeAttribute('visibility');
  copy.classList.remove('cc-drag-source');
  copy.setAttribute('cx', String(half));
  copy.setAttribute('cy', String(half));
  // A shaded marble's fill names the board's own gradient (url(#cc-marble-…)),
  // which stays in the document under the ghost.
  return {
    html: `<svg xmlns="${SVG_NS}" viewBox="0 0 ${2 * half} ${2 * half}" aria-hidden="true">${copy.outerHTML}</svg>`,
    units: 2 * half,
  };
}

/** Board units to CSS pixels on the drawn board; 1 before layout. */
function boardScale(board: HTMLElement): number {
  const svg = board.querySelector('svg');
  const units = svg?.viewBox?.baseVal?.width ?? 0;
  const drawn = svg?.getBoundingClientRect().width ?? 0;
  return units > 0 && drawn > 0 ? drawn / units : 1;
}

// The destination-dots setting redraws the board at once, like Gomoku's.
window.addEventListener(DISPLAY_PREFERENCES_CHANGE_EVENT, () => {
  if (core?.refs.board.isConnected) core.renderAll();
});

const client = createTenantLiveClient<
  ChineseCheckersSide,
  ChineseCheckersPlayerView,
  ChineseCheckersMove
>({
  tenant,
  gameSpecId: CHINESE_CHECKERS_SPEC_ID,
  defaultRoomId: 'ccp_dev',
  boardClass: 'cc-live-board',
  // Chinese checkers already draws its own move at the click with its own
  // layer (#1397): a tap glides the hop chain, a drop lands without one, and
  // the rollback replays its own timing. The shared layer would lose the drop.
  ownMove: {
    mode: 'server-decided',
    reason: 'draws its own move at the click with its own layer',
  },
  chrome: { roomMode: () => roomMode },
  onFrame: (frame) => {
    if (frame.roomMode === 'pvp' || frame.roomMode === 'pve') roomMode = frame.roomMode;
    if (typeof frame.pveEngineId === 'string') pveEngineId = frame.pveEngineId;
  },
  onServerMessage: (message) => {
    // The referee refused a move (tenant wire.rejectionFor): the marble goes
    // back to where the server has it, and the bubble says why at the hole.
    if (message.type !== 'move-rejected' || !core?.refs.board.isConnected) return;
    if (ownMove || sentMove) {
      dropOwnMove();
      sentMove = null;
      core.renderAll();
    }
    if (!Number.isInteger(message.to)) return;
    showBubble(core.refs.board, message.to as number, chineseCheckersRejectionText(message.reason));
  },
  // The game end sounds for a seated player (live-chinese-checkers-sound.ts);
  // the start is the tenant client's own.
  onSnapshotApplied: () => {
    if (core) maybePlayChineseCheckersTerminalSound(core.state.view, core.state.seat);
    maybeShowDeadlineNotice();
  },
  onEventApplied: () => {
    if (core) maybePlayChineseCheckersTerminalSound(core.state.view, core.state.seat);
    maybeShowDeadlineNotice();
  },
  resetSounds: resetChineseCheckersSoundState,
  onRoomAdopted: (view) => {
    if (view) {
      const key = positionKey(view);
      if (ownMove) ownMove.key = key;
      if (selectionKey) selectionKey = key;
    } else {
      dropOwnMove();
      sentMove = null;
    }
  },
  resetState: () => {
    roomMode = 'pvp';
    pveEngineId = null;
    selection = CHINESE_CHECKERS_NO_SELECTION;
    selectionKey = null;
    draggingFrom = null;
    dragOverHole = null;
    stopDragHover();
    dropOwnMove();
    sentMove = null;
    deadlineNoticeKey = null;
    clearBubble();
  },
  renderExtras: () => {
    if (!core) return;
    // Nothing is captured in this game; the shared table's capture strips stay
    // empty, so they must not announce "Pieces captured by ..." either.
    core.refs.capturesTop.removeAttribute('aria-label');
    core.refs.capturesBottom.removeAttribute('aria-label');
    if (core.refs.board.isConnected) positionBubble(core.refs.board);
  },
  // New game: a bot game opens another bot room at the same level; a game
  // between people opens a fresh invite room (their mutual rematch is the
  // server's, through the room's rematch offer).
  playAgainRequestBody: (state) => ({
    mode: roomMode,
    gameSpecId: CHINESE_CHECKERS_SPEC_ID,
    preferredColor: isChineseCheckersSide(state.seat) ? state.seat : 'random',
    rated: false,
    ...(roomMode === 'pve' && pveEngineId ? { engineId: playAgainEngineId(pveEngineId) } : {}),
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  renderBoard: (refs: LiveRefs, view) => {
    refs.board.className = 'board cc-live-board';
    refs.board.setAttribute('aria-label', t('live.chineseCheckersBoard'));
    // The player's own move, released and not yet answered, stands played on
    // the live board, which takes no input until the answer.
    const own = view && core?.replay.isLive() ? pendingOwnMove() : null;
    const shown = own?.view ?? view;
    refs.board.innerHTML = shown
      ? boardSvg(shown, !own && (core?.canActNow() ?? false) && core?.connection() === 'connected')
      : '';
    if (shown) decorateBoard(refs.board, shown);
  },
  // Every move played live slides or hops along its path, the player's own the
  // moment it is released (not when the server echoes it) and the opponent's
  // or bot's as it arrives. A single
  // step through the move list plays that move too (forward along its path,
  // back along it reversed onto its origin), silently, as the review page and
  // the Jungle room do; a jump of more than one move and a reconnect draw the
  // position at once (the channel gives nothing for them). The returned time
  // holds a reply that lands mid-chain until this marble has arrived. Only a
  // live move sounds, so stepping and reconnects stay silent.
  animateBoard: (liveRefs, view, takePendingAnimation) => {
    const pending = takePendingAnimation();
    const flipFor = (perspective: ChineseCheckersSide) =>
      chineseCheckersFlipFor(core?.orientation() ?? perspective);
    // The player's own move, at its release: a tap hops it along its path from
    // the origin, a drop lands it where it was dropped. The glide's length
    // holds the server's echo (and a bot reply behind it) until it lands.
    const own = ownMove?.play && core?.replay.isLive() ? pendingOwnMove() : null;
    if (own?.play) {
      const glide = own.play === 'glide';
      own.play = null;
      const path = (glide ? own.view.lastMove?.path : null) ?? null;
      const totalMs = path
        ? animateChineseCheckersMove(liveRefs.board, path, flipFor(own.view.perspective))
        : 0;
      const marble = own.view.lastMove
        ? liveRefs.board.querySelector(`[data-piece-hole="${own.view.lastMove.to}"]`)
        : null;
      playChineseCheckersMoveSounds(
        chineseCheckersMoveSoundTimesMs(path, totalMs),
        () => marble?.isConnected ?? false,
      );
      return totalMs;
    }
    if (!view || !pending) return 0;
    if (pending.kind === 'scrub') {
      // Forward: the displayed view is the one the step's move made. Back: the
      // view stepped away from made the undone move; its marble now stands on
      // the origin hole, where the reversed path ends.
      const after = pending.direction === 'forward' ? view : pending.prevView;
      const recorded = after?.lastMove;
      const side = recorded ? after.board[recorded.to] : null;
      if (!after || !recorded || !isChineseCheckersSide(side)) return 0;
      const path = chineseCheckersAnimationPath(viewKernel(after), recorded, side, recorded);
      if (!path) return 0;
      animateChineseCheckersMove(
        liveRefs.board,
        pending.direction === 'forward' ? path : [...path].reverse(),
        flipFor(view.perspective),
      );
      // A step never holds a socket render back.
      return 0;
    }
    const { move, color } = pending;
    const seated = isChineseCheckersSide(core?.state.seat);
    // The echo of the player's own move: it played and sounded at its release.
    const sent = sentMove;
    sentMove = null;
    if (sent?.from === move.from && sent.to === move.to && color === view.perspective) return 0;
    // Only on the position this move made (not an older ply being viewed); a
    // seated player looking back still hears the move arrive.
    if (view.lastMove?.from !== move.from || view.lastMove.to !== move.to) {
      if (seated) playChineseCheckersMoveSounds([0], () => false);
      return 0;
    }
    const path = chineseCheckersAnimationPath(viewKernel(view), move, color, view.lastMove);
    const totalMs = path
      ? animateChineseCheckersMove(liveRefs.board, path, flipFor(view.perspective))
      : 0;
    if (seated) {
      // The marble that moves; a redraw under it (a tap, a step back) replaces
      // it, and the clicks of the landings it never made are dropped.
      const marble = liveRefs.board.querySelector(`[data-piece-hole="${move.to}"]`);
      playChineseCheckersMoveSounds(
        chineseCheckersMoveSoundTimesMs(path, totalMs),
        () => marble?.isConnected ?? false,
      );
    }
    return totalMs;
  },
  setup: (ctx) => {
    core = ctx;
    // The ghost marble over a lit hole, for a hovering mouse or pen on your
    // turn (Gomoku's hover stone): shown on the hole under the pointer, hidden
    // again on leave, press or cancel. A touch has no hover and gets none.
    let hovered: Element | null = null;
    const clearHover = () => {
      hovered?.setAttribute('visibility', 'hidden');
      hovered = null;
    };
    const hover = (event: PointerEvent) => {
      clearHover();
      if (
        (event.pointerType !== 'mouse' && event.pointerType !== 'pen') ||
        event.buttons !== 0 ||
        !ctx.canActNow() ||
        ctx.connection() !== 'connected' ||
        pendingOwnMove() ||
        !(event.target instanceof Element)
      )
        return;
      const hole = event.target.closest('[data-hole]')?.getAttribute('data-hole');
      if (hole === null || hole === undefined) return;
      hovered = ctx.refs.board.querySelector(`.cc-ghost[data-ghost-hole="${hole}"]`);
      hovered?.setAttribute('visibility', 'visible');
    };
    ctx.refs.board.addEventListener('pointerover', hover);
    ctx.refs.board.addEventListener('pointermove', hover);
    for (const name of ['pointerout', 'pointerleave', 'pointerdown', 'pointercancel'])
      ctx.refs.board.addEventListener(name, clearHover);
    // The click a finished drag leaves behind is not a tap.
    let dropped = false;
    // Send the player's own move and show it played at once (`ownMove`): a tap
    // hops it from its origin, a drop leaves it where it was dropped. A send
    // the socket refuses shows nothing moved.
    const playOwnMove = (
      view: ChineseCheckersPlayerView,
      move: ChineseCheckersMove,
      play: 'glide' | 'land',
    ) => {
      dropOwnMove();
      sentMove = null;
      if (ctx.send({ type: 'move', from: move.from, to: move.to })) {
        sentMove = { from: move.from, to: move.to };
        const after = viewAfterOwnMove(view, move);
        if (after) {
          const key = positionKey(view);
          ownMove = {
            key,
            view: after,
            play,
            timer: setTimeout(() => {
              if (ownMove?.key !== key) return;
              dropOwnMove();
              sentMove = null;
              ctx.renderAll();
            }, OWN_MOVE_TIMEOUT_MS),
          };
        }
      }
      ctx.renderAll();
    };
    const tap = (event: Event) => {
      if (dropped) return;
      if (!(event.target instanceof Element) || !ctx.refs.board.contains(event.target)) return;
      const view = ctx.state.view;
      if (!view || !ctx.canActNow() || ctx.connection() !== 'connected') return;
      if (pendingOwnMove()) return;
      const id = event.target.closest('[data-hole]')?.getAttribute('data-hole');
      const hole = id === null || id === undefined ? null : Number(id);
      const kernel = viewKernel(view);
      const before = selection;
      const result = chineseCheckersTap(
        selectionKey === positionKey(view) ? selection : CHINESE_CHECKERS_NO_SELECTION,
        hole,
        chineseCheckersInputContext(kernel, view.perspective),
      );
      clearBubble();
      selection = result.selection;
      selectionKey = positionKey(view);
      if (result.move) {
        playOwnMove(view, result.move, 'glide');
        return;
      }
      ctx.renderAll();
      // A tap that neither picked a piece nor moved one: say why, at the hole.
      // Two taps say nothing and only drop the selection: your own piece with
      // nowhere to go, and an empty hole the selected piece cannot reach.
      if (hole === null || result.selection.selected !== null) return;
      if (kernel.board[hole] === view.perspective) return;
      if (before.selected !== null && hole !== before.selected) {
        const reason = chineseCheckersMoveRejection(kernel, { from: before.selected, to: hole });
        if (reason && reason !== 'unreachable')
          showBubble(ctx.refs.board, hole, chineseCheckersRejectionText(reason));
      } else if (before.selected === null && kernel.board[hole] !== null) {
        showBubble(ctx.refs.board, hole, t('live.chineseCheckersNotYours'));
      }
    };
    ctx.refs.board.addEventListener('click', tap);
    // Drag a marble onto a lit hole: the shared board drag of every other board
    // (its threshold, ghost, touch handling and snap-back). A drop is a tap on
    // the hole it ends on, so a hop chain is chosen by its end hole, as a click
    // chooses it; any other drop puts the marble back and drops the selection.
    const playable = (view: ChineseCheckersPlayerView | null): view is ChineseCheckersPlayerView =>
      view !== null && ctx.canActNow() && ctx.connection() === 'connected';
    // The hole under a dragged marble, read from the point (a touch drag keeps
    // its events on the hole it started from), on the document so leaving the
    // board puts the light out.
    const dragHover = (event: PointerEvent) => {
      if (draggingFrom === null) return;
      const under = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest('.cc-hit[data-hole]')
        ?.getAttribute('data-hole');
      const hole = under === null || under === undefined ? null : Number(under);
      if (hole !== dragOverHole) showDragTarget(ctx.refs.board, hole);
    };
    startDragHover = () => document.addEventListener('pointermove', dragHover);
    stopDragHover = () => document.removeEventListener('pointermove', dragHover);
    installBoardDrag({
      board: ctx.refs.board,
      ghostSizePx: () => {
        const ghost = draggingFrom === null ? null : marbleGhost(ctx.refs.board, draggingFrom);
        return (ghost?.units ?? 0) * boardScale(ctx.refs.board);
      },
      // Clicks stay with `tap`, which also hears a click off the holes.
      onSquareClick: () => {},
      canDragFrom: (square) => {
        const view = ctx.state.view;
        return (
          playable(view) && !pendingOwnMove() && view.board[Number(square)] === view.perspective
        );
      },
      ghostHtml: (square) => marbleGhost(ctx.refs.board, Number(square))?.html ?? null,
      onDragStart: (square) => {
        const view = ctx.state.view;
        if (!view) return;
        const from = Number(square);
        clearBubble();
        clearHover();
        if (selection.selected !== from || selectionKey !== positionKey(view)) {
          selection = chineseCheckersTap(
            CHINESE_CHECKERS_NO_SELECTION,
            from,
            chineseCheckersInputContext(viewKernel(view), view.perspective),
          ).selection;
        }
        selectionKey = positionKey(view);
        draggingFrom = from;
        dragOverHole = null;
        startDragHover();
        ctx.renderAll();
      },
      onDrop: (_from, to) => {
        draggingFrom = null;
        dragOverHole = null;
        stopDragHover();
        dropped = true;
        setTimeout(() => {
          dropped = false;
        }, 0);
        const view = ctx.state.view;
        const move =
          to !== null && playable(view) && selectionKey === positionKey(view)
            ? chineseCheckersTap(
                selection,
                Number(to),
                chineseCheckersInputContext(viewKernel(view), view.perspective),
              ).move
            : undefined;
        selection = CHINESE_CHECKERS_NO_SELECTION;
        selectionKey = null;
        if (move && view) playOwnMove(view, move, 'land');
        else ctx.renderAll();
      },
    });
    ctx.refs.board.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        tap(event);
      }
    });
  },
  moveList: {
    rowClass: 'move-row xiangqi-move-row',
    cellPrefix: 'xiangqi-move-row',
    listClass: 'xiangqi-move-list',
    masked: false,
    notate: (move) => formatChineseCheckersMove(move),
    isMoveEvent,
  },
  replayCapture: {
    positionKey: (view) => JSON.stringify(view.board),
    plyForView: (view) => view.ply,
  },
  replayHistory: {
    rebuild: ({ events, view, state }) => {
      const perspective = isChineseCheckersSide(state.seat) ? state.seat : 'red';
      // The rules the game is played under, as served: a game recorded before
      // the starting-corner deadline replays with none.
      let rules: ReturnType<typeof chineseCheckersRulesAsServed>;
      try {
        rules = chineseCheckersRulesAsServed(view.rules);
      } catch {
        return null;
      }
      let game = createChineseCheckersRoomState(view.id, rules);
      const snapshots = [{ ply: 0, view: getChineseCheckersPlayerView(game, perspective) }];
      for (const event of events) {
        if (!isMoveEvent(event)) continue;
        const next = applyChineseCheckersRoomMove(game, event.move);
        if (!next.ok) return null;
        game = next.state;
        snapshots.push({ ply: game.ply, view: getChineseCheckersPlayerView(game, perspective) });
      }
      return snapshots;
    },
  },
});

export function bootstrapChineseCheckersLiveRoom(page?: TenantPageRoom): void {
  client.bootstrap(page);
}
