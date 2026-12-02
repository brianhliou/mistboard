// The Chinese checkers room (#1232): casual games against the server's bot,
// unlaunched. Tap one of your pieces, then a lit hole; the server referees every
// move and the bot replies from a worker thread. A refused tap is told as a
// bubble on the board at the hole, never as a card beside it.

import {
  CHINESE_CHECKERS_NO_SELECTION,
  type ChineseCheckersSelection,
  chineseCheckersFlipFor,
  chineseCheckersInputContext,
  chineseCheckersTap,
  renderChineseCheckersBoardSvg,
} from '@mistboard/board-render';
import {
  applyChineseCheckersRoomMove,
  CHINESE_CHECKERS_SPEC_ID,
  type ChineseCheckersMove,
  type ChineseCheckersPlayerView,
  type ChineseCheckersRejection,
  type ChineseCheckersSide,
  type ChineseCheckersState,
  chineseCheckersKernelState,
  chineseCheckersMoveRejection,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersPlayerView,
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

const REJECTION_KEYS: Record<ChineseCheckersRejection, I18nKey> = {
  'game-over': 'live.chineseCheckersRefused',
  'unknown-hole': 'live.chineseCheckersRefused',
  'same-hole': 'live.chineseCheckersRefused',
  'no-piece': 'live.chineseCheckersNoPiece',
  'not-your-piece': 'live.chineseCheckersNotYours',
  occupied: 'live.chineseCheckersOccupied',
  unreachable: 'live.chineseCheckersUnreachable',
  'neutral-corner': 'live.chineseCheckersSideCorner',
};

export function chineseCheckersRejectionText(reason: unknown): string {
  return t(
    typeof reason === 'string' && reason in REJECTION_KEYS
      ? REJECTION_KEYS[reason as ChineseCheckersRejection]
      : 'live.chineseCheckersRefused',
  );
}

function viewKernel(view: ChineseCheckersPlayerView): ChineseCheckersState {
  const { perspective: _perspective, legalMoves: _legalMoves, ...room } = view;
  return chineseCheckersKernelState({ ...room, repetitions: {} });
}

function positionKey(view: ChineseCheckersPlayerView): string {
  return `${view.id}:${view.ply}`;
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
  spectatorBody: 'live.spectatorFullBoard',
  selectInstruction: 'live.chineseCheckersSelect',
};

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

const client = createTenantLiveClient<
  ChineseCheckersSide,
  ChineseCheckersPlayerView,
  ChineseCheckersMove
>({
  tenant,
  gameSpecId: CHINESE_CHECKERS_SPEC_ID,
  defaultRoomId: 'ccp_dev',
  boardClass: 'cc-live-board',
  chrome: { roomMode: () => roomMode },
  onFrame: (frame) => {
    if (frame.roomMode === 'pvp' || frame.roomMode === 'pve') roomMode = frame.roomMode;
    if (typeof frame.pveEngineId === 'string') pveEngineId = frame.pveEngineId;
  },
  onServerMessage: (message) => {
    // The referee refused a move (tenant wire.rejectionFor): say why at the hole.
    if (message.type !== 'move-rejected' || !core?.refs.board.isConnected) return;
    if (!Number.isInteger(message.to)) return;
    showBubble(core.refs.board, message.to as number, chineseCheckersRejectionText(message.reason));
  },
  // The game end sounds for a seated player (live-chinese-checkers-sound.ts);
  // the start is the tenant client's own.
  onSnapshotApplied: () => {
    if (core) maybePlayChineseCheckersTerminalSound(core.state.view, core.state.seat);
  },
  onEventApplied: () => {
    if (core) maybePlayChineseCheckersTerminalSound(core.state.view, core.state.seat);
  },
  resetSounds: resetChineseCheckersSoundState,
  resetState: () => {
    roomMode = 'pvp';
    pveEngineId = null;
    selection = CHINESE_CHECKERS_NO_SELECTION;
    selectionKey = null;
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
    ...(roomMode === 'pve' && pveEngineId ? { engineId: pveEngineId } : {}),
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  renderBoard: (refs: LiveRefs, view) => {
    refs.board.className = 'board cc-live-board';
    refs.board.setAttribute('aria-label', t('live.chineseCheckersBoard'));
    refs.board.innerHTML = view
      ? boardSvg(view, (core?.canActNow() ?? false) && core?.connection() === 'connected')
      : '';
  },
  // Every move played live slides or hops along its path, the player's own as
  // it comes back from the server and the opponent's or bot's alike. Stepping
  // through the move list and reconnecting draw the position at once (the
  // channel gives no live move for them). The returned time holds a reply that
  // lands mid-chain until this marble has arrived. The same live move is the
  // only thing that sounds a move, so stepping and reconnects stay silent.
  animateBoard: (liveRefs, view, takePendingAnimation) => {
    const pending = takePendingAnimation();
    if (!view || !pending || pending.kind !== 'live') return 0;
    const { move, color } = pending;
    const seated = isChineseCheckersSide(core?.state.seat);
    // Only on the position this move made (not an older ply being viewed); a
    // seated player looking back still hears the move arrive.
    if (view.lastMove?.from !== move.from || view.lastMove.to !== move.to) {
      if (seated) playChineseCheckersMoveSounds([0], () => false);
      return 0;
    }
    const path = chineseCheckersAnimationPath(viewKernel(view), move, color, view.lastMove);
    const flip = chineseCheckersFlipFor(core?.orientation() ?? view.perspective);
    const totalMs = path ? animateChineseCheckersMove(liveRefs.board, path, flip) : 0;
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
    const tap = (event: Event) => {
      if (!(event.target instanceof Element) || !ctx.refs.board.contains(event.target)) return;
      const view = ctx.state.view;
      if (!view || !ctx.canActNow() || ctx.connection() !== 'connected') return;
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
        ctx.send({ type: 'move', from: result.move.from, to: result.move.to });
        ctx.renderAll();
        return;
      }
      ctx.renderAll();
      // A tap that neither picked a piece nor moved one: say why, at the hole.
      if (hole === null || result.selection.selected !== null) return;
      if (kernel.board[hole] === view.perspective && hole !== before.selected) {
        // Your own piece that did not select: it has nowhere to go.
        showBubble(ctx.refs.board, hole, t('live.chineseCheckersNoMoves'));
      } else if (before.selected !== null && hole !== before.selected) {
        const reason = chineseCheckersMoveRejection(kernel, { from: before.selected, to: hole });
        if (reason) showBubble(ctx.refs.board, hole, chineseCheckersRejectionText(reason));
      } else if (before.selected === null && kernel.board[hole] !== null) {
        showBubble(ctx.refs.board, hole, t('live.chineseCheckersNotYours'));
      }
    };
    ctx.refs.board.addEventListener('click', tap);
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
      let game = createChineseCheckersRoomState(view.id);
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

export function bootstrapChineseCheckersLiveRoom(): void {
  client.bootstrap();
}
