// Go 9x9 against the bot (#1231), unlaunched. The live room on the shared
// tenant client: the board comes from board-render's Go renderer, the input
// state machine (direct tap, or place then confirm on a phone) from its
// go-input module, and the server owns every rule. A refused point (ko,
// superko, suicide) is named in a bubble on the board, anchored to the point.
//
// Two passes open scoring inside the same "playing" status: both seats may
// mark groups dead or alive, accept the count, or resume play. The clock is
// paused meanwhile (server side). There is no review page: a finished game
// stays in its room, and Play again opens a fresh one.

import {
  createGoInputState,
  GO_BOARD_CSS,
  type GoForbiddenReason,
  type GoInputEvent,
  type GoInputMode,
  type GoInputState,
  goConfirmDefault,
  goForbiddenMessage,
  goInputStep,
  renderGoBoardSvg,
} from '@mistboard/board-render';
import {
  formatGoPoint,
  GO_ROOM_SIZE,
  GO_SPEC_ID,
  type GoColor,
  type GoPlayerView,
  type GoRoomMove,
  type GoState,
  goGameFromWire,
  isGoColor,
  isGoRoomMove,
  parseGoPoint,
} from '@mistboard/game';
import { goOffered } from './go-access.js';
import './go-live.css';
import { GO_RULES_HREF } from './go-rules-route.js';
import { t } from './i18n/catalog.js';
import { noticeReadMs, placeChaseBubble } from './live-banqi-chase-bubble.js';
import type { LiveRefs } from './live-state.js';
import './live-xiangqi.css';
import {
  createTenantLiveClient,
  type TenantLiveClientContext,
  type TenantLiveEvent,
  type TenantMovePlayed,
} from './variant-tenant/live-client.js';
import type { WebVariantTenant } from './variant-tenant/room-chrome.js';

type GoView = GoPlayerView;

let core: TenantLiveClientContext<GoColor, GoView> | null = null;
let roomMode: 'pvp' | 'pve' = 'pvp';
let pveEngineId: string | null = null;
let input: GoInputState = createGoInputState('direct');
let positionKey = '';
// The wire game rebuilt into a kernel state (history included, for ko), cached
// per position so a tap does not replay the whole game.
let kernel: { key: string; game: GoState | null } | null = null;
let bubble: { el: HTMLElement; point: number; timer: number } | null = null;
let controls: HTMLElement | null = null;

function oppositeColor(color: GoColor): GoColor {
  return color === 'black' ? 'white' : 'black';
}

function viewPositionKey(view: GoView): string {
  return `${view.id}|${view.game.moves.length}|${view.game.phase}|${view.status.type}`;
}

function kernelFor(view: GoView): GoState | null {
  const key = viewPositionKey(view);
  if (kernel?.key !== key) kernel = { key, game: goGameFromWire(view.game) };
  return kernel.game;
}

function inScoring(view: GoView | null): boolean {
  return view?.status.type === 'playing' && view.game.phase === 'scoring' && view.scoring !== null;
}

function hasAccepted(view: GoView, seat: GoColor): boolean {
  return view.scoring?.accepted[seat] === true;
}

function phoneWidth(): boolean {
  return window.matchMedia?.('(max-width: 600px)').matches ?? false;
}

/** Place then confirm on a phone, or whenever the points are too close for a fingertip. */
function preferredMode(board: HTMLElement | null): GoInputMode {
  if (phoneWidth()) return 'confirm';
  const width = board?.getBoundingClientRect().width ?? 0;
  return width > 0 && goConfirmDefault(GO_ROOM_SIZE, width) ? 'confirm' : 'direct';
}

function canActLive(): boolean {
  return (core?.canActNow() ?? false) && core?.connection() === 'connected';
}

// ---- The notice bubble (live-banqi-chase-bubble.ts geometry and look) ----

function clearBubble(): void {
  if (!bubble) return;
  window.clearTimeout(bubble.timer);
  bubble.el.remove();
  bubble = null;
}

function positionBubble(): void {
  const board = core?.refs.board;
  if (!bubble || !board) return;
  const host = bubble.el.parentElement;
  const cell = board.querySelector(`[data-go-point="${bubble.point}"]`);
  const surface = board.querySelector('svg') ?? board;
  if (!host || !cell) return;
  const hostRect = host.getBoundingClientRect();
  const cellRect = cell.getBoundingClientRect();
  const boardRect = surface.getBoundingClientRect();
  if (cellRect.width === 0 || boardRect.width === 0) return;
  const rel = (r: DOMRect) => ({
    left: r.left - hostRect.left,
    top: r.top - hostRect.top,
    width: r.width,
    height: r.height,
  });
  bubble.el.style.setProperty('--banqi-chase-board-max', `${Math.max(0, boardRect.width - 12)}px`);
  const placed = placeChaseBubble(rel(cellRect), rel(boardRect), {
    width: bubble.el.offsetWidth,
    height: bubble.el.offsetHeight,
  });
  bubble.el.style.left = `${placed.left}px`;
  bubble.el.style.top = `${placed.top}px`;
  bubble.el.style.setProperty('--banqi-chase-caret-x', `${placed.caretX}px`);
  bubble.el.classList.toggle('banqi-chase-bubble--below', placed.below);
}

function showBubble(point: number, reason: GoForbiddenReason): void {
  const board = core?.refs.board;
  if (!board) return;
  clearBubble();
  const text = goForbiddenMessage(reason);
  const el = document.createElement('div');
  el.className = 'banqi-chase-bubble';
  el.dataset.goForbiddenNotice = reason;
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
  el.textContent = text;
  (board.closest<HTMLElement>('.board-stage') ?? board).append(el);
  const timer = window.setTimeout(() => {
    clearBubble();
    if (input.forbidden) {
      input = { ...input, forbidden: null };
      core?.renderAll();
    }
  }, noticeReadMs(text));
  bubble = { el, point, timer };
  positionBubble();
}

// ---- Input ----

function step(event: GoInputEvent): void {
  const view = core?.state.view;
  if (!core || !view) return;
  const game = kernelFor(view);
  if (!game) return;
  if (event.type === 'tap' || event.type === 'confirm' || event.type === 'cancel') clearBubble();
  const canAct = canActLive() && !(inScoring(view) && hasAccepted(view, view.perspective));
  const next = goInputStep(input, event, { game, canAct, dead: view.scoring?.dead ?? [] });
  input = next.state;
  const effect = next.effect;
  if (effect?.type === 'play') {
    core.send({ type: 'move', to: formatGoPoint(effect.point, GO_ROOM_SIZE) });
  } else if (effect?.type === 'set-dead' && event.type === 'tap' && event.point !== null) {
    // The server toggles the whole group through the tapped stone.
    core.send({
      type: 'move',
      action: 'toggle-dead',
      to: formatGoPoint(event.point, GO_ROOM_SIZE),
    });
  }
  core.renderAll();
  if (effect?.type === 'rejected') showBubble(effect.point, effect.reason);
}

function sendAction(action: 'pass' | 'accept' | 'resume'): void {
  if (!core || !canActLive()) return;
  clearBubble();
  input = createGoInputState(input.mode);
  core.send({ type: 'move', action });
  core.renderAll();
}

// ---- Rendering ----

function boardHtml(view: GoView, enabled: boolean): string {
  const scoring = inScoring(view);
  const finished = view.status.type === 'finished' && view.score;
  const actionable = scoring
    ? new Set(view.game.board.flatMap((stone, point) => (stone ? [point] : [])))
    : new Set(view.legalPoints);
  const lastMove = view.lastMove?.type === 'place' ? view.lastMove.point : null;
  return renderGoBoardSvg(
    {
      size: view.game.size,
      board: view.game.board,
      lastMove,
      ghost:
        enabled && input.ghost !== null ? { point: input.ghost, color: view.perspective } : null,
      forbidden: enabled ? input.forbidden : null,
      scoring:
        (scoring || finished) && view.score
          ? { dead: view.score.dead, ownership: view.score.ownership }
          : null,
    },
    {
      interactive: enabled,
      actionable,
      includeStyle: false,
      label: t('live.goBoard'),
      // The narrow frame gives a phone 40px between points (36px otherwise).
      compact: phoneWidth(),
    },
  );
}

function button(label: string, onClick: () => void, className = ''): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  if (className) el.className = className;
  el.textContent = label;
  el.addEventListener('click', onClick);
  return el;
}

/**
 * The phone room sizes the board's block from a fixed height budget, so the
 * controls stacked under the board ran under the bottom seat line: the scoring
 * hint sat behind it and a tap on Pass landed on the seat line. The controls'
 * height (plus the column gap above them) goes to the room as `--go-controls-h`,
 * which go-live.css hands to that budget as board chrome.
 */
export function goControlsHeight(el: HTMLElement): number {
  const height = el.hidden ? 0 : el.getBoundingClientRect().height;
  if (height <= 0) return 0;
  const gap = Number.parseFloat(getComputedStyle(el.parentElement ?? el).rowGap) || 0;
  return Math.ceil(height + gap);
}

function syncControlsHeight(el: HTMLElement): void {
  el.closest<HTMLElement>('.review-shell__cluster')?.style.setProperty(
    '--go-controls-h',
    `${goControlsHeight(el)}px`,
  );
}

let controlsObserver: ResizeObserver | null = null;

function watchControlsHeight(el: HTMLElement): void {
  controlsObserver?.disconnect();
  controlsObserver = null;
  syncControlsHeight(el);
  if (typeof ResizeObserver !== 'function') return;
  controlsObserver = new ResizeObserver(() => syncControlsHeight(el));
  controlsObserver.observe(el);
}

function renderControls(refs: LiveRefs, view: GoView | null): void {
  const shell = refs.board.closest<HTMLElement>('.board-shell');
  if (!shell) return;
  if (!controls?.isConnected) {
    controls = document.createElement('div');
    controls.className = 'go-controls';
    controls.dataset.goControls = '';
    shell.after(controls);
    watchControlsHeight(controls);
  }
  const seat = core?.state.seat;
  const live = core?.replay.isLive() ?? false;
  if (!view || !isGoColor(seat) || !live || view.status.type !== 'playing' || view.spectator) {
    controls.replaceChildren();
    controls.hidden = true;
    syncControlsHeight(controls);
    return;
  }
  controls.hidden = false;
  const enabled = canActLive();
  const children: HTMLElement[] = [];
  if (inScoring(view)) {
    const hint = document.createElement('p');
    hint.className = 'go-controls__hint';
    hint.textContent = t('live.goScoringHint');
    children.push(hint);
    if (view.score) {
      const line = document.createElement('p');
      line.className = 'go-controls__score';
      line.dataset.goScore = '';
      line.textContent = t('live.goScoreLine', {
        black: String(view.score.black),
        white: String(view.score.white),
        komi: String(view.score.komi),
      });
      children.push(line);
    }
    const row = document.createElement('div');
    row.className = 'go-controls__row';
    if (hasAccepted(view, seat)) {
      const waiting = document.createElement('p');
      waiting.className = 'go-controls__hint';
      waiting.textContent = t('live.goWaiting');
      children.push(waiting);
    } else {
      const accept = button(t('live.goAccept'), () => sendAction('accept'), 'primary');
      accept.dataset.goAccept = '';
      accept.disabled = !enabled;
      row.append(accept);
    }
    const resume = button(t('live.goResume'), () => sendAction('resume'));
    resume.dataset.goResume = '';
    resume.disabled = !enabled;
    row.append(resume);
    children.push(row);
  } else {
    const row = document.createElement('div');
    row.className = 'go-controls__row';
    const myTurn = enabled && view.status.turn === seat;
    if (input.ghost !== null && myTurn) {
      const confirm = button(t('live.goConfirm'), () => step({ type: 'confirm' }), 'primary');
      confirm.dataset.goConfirm = '';
      const cancel = button(t('live.goCancel'), () => step({ type: 'cancel' }));
      cancel.dataset.goCancel = '';
      row.append(confirm, cancel);
    }
    const pass = button(t('live.goPass'), () => sendAction('pass'));
    pass.dataset.goPass = '';
    pass.disabled = !myTurn;
    row.append(pass);
    children.push(row);
  }
  controls.replaceChildren(...children);
  syncControlsHeight(controls);
}

// ---- Tenant ----

const tenant: WebVariantTenant<GoColor> = {
  displayName: 'variant.go.name',
  colors: ['black', 'white'],
  isColor: isGoColor,
  oppositeColor,
  // Admission is the server's (go-access.ts); a refused visitor gets the
  // generic room-not-active line, the same as an unknown room.
  enabled: () => true,
  // No review page yet: the finished game stays readable in its room, and the
  // room offers no Review game link (it only led back to the same room).
  reviewUrl: () => null,
  // The admin-only rules page (go-rules-route.ts); the room is server-gated,
  // so a viewer here is admitted, and the hint keeps the link off otherwise.
  rulesHref: () => (goOffered() ? GO_RULES_HREF : null),
  reasonPhrase: (reason) => {
    switch (reason) {
      case 'score':
        return 'result.goPoints';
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
  selectInstruction: 'live.goPlace',
  drawOffers: false,
  // In scoring both seats act at once (mark, accept, resume); in play, turns alternate.
  seatMayAct: (view, seat) => {
    const go = view as GoView;
    if (go.status.type !== 'playing') return false;
    if (go.game.phase === 'scoring') return true;
    return go.status.turn === seat;
  },
  finishedLine: (winner, reason) => {
    const score = core?.state.view?.score;
    if (winner && reason === 'score' && score) {
      return t('result.goWinsByPoints', {
        color: t(winner === 'black' ? 'setup.black' : 'setup.white'),
        margin: String(score.margin),
      });
    }
    const why = t(tenant.reasonPhrase(reason));
    const lead = why.charAt(0).toUpperCase() + why.slice(1);
    return winner
      ? t('result.colorVictorious', {
          reason: lead,
          color: t(winner === 'black' ? 'setup.black' : 'setup.white'),
        })
      : t('result.drawByReason', { reason: lead });
  },
};

function isMoveEvent(event: TenantLiveEvent): event is TenantMovePlayed<GoColor, GoRoomMove> {
  if (event.type !== 'move-played' || !isGoColor(event.color)) return false;
  return isGoRoomMove(event.move) && (event.move.type === 'place' || event.move.type === 'pass');
}

const client = createTenantLiveClient<GoColor, GoView, GoRoomMove>({
  tenant,
  gameSpecId: GO_SPEC_ID,
  defaultRoomId: 'go_dev',
  boardClass: 'go-live-board',
  chrome: { roomMode: () => roomMode },
  onFrame: (frame) => {
    if (frame.roomMode === 'pvp' || frame.roomMode === 'pve') roomMode = frame.roomMode;
    if (typeof frame.pveEngineId === 'string') pveEngineId = frame.pveEngineId;
  },
  onServerMessage: (message) => {
    if (message.type !== 'go-forbidden' || typeof message.point !== 'string') return;
    const reason = message.reason;
    if (reason !== 'ko' && reason !== 'superko' && reason !== 'suicide') return;
    const point = parseGoPoint(message.point, GO_ROOM_SIZE);
    if (point === null) return;
    input = { mode: input.mode, ghost: null, forbidden: { point, reason } };
    core?.renderAll();
    showBubble(point, reason);
  },
  resetState: () => {
    roomMode = 'pvp';
    pveEngineId = null;
    input = createGoInputState(input.mode);
    positionKey = '';
    kernel = null;
    clearBubble();
  },
  renderExtras: (refs, view) => renderControls(refs, view),
  playAgainRequestBody: (state) => ({
    mode: roomMode,
    gameSpecId: GO_SPEC_ID,
    preferredColor: isGoColor(state.seat) ? state.seat : 'random',
    rated: false,
    ...(roomMode === 'pve' && pveEngineId ? { engineId: pveEngineId } : {}),
    ...(state.timeControl ? { timeControl: state.timeControl } : {}),
  }),
  renderBoard: (refs: LiveRefs, view) => {
    refs.board.className = 'board go-live-board';
    refs.board.setAttribute('aria-label', t('live.goBoard'));
    if (!view) {
      refs.board.innerHTML = '';
      return;
    }
    const key = viewPositionKey(view);
    if (key !== positionKey) {
      positionKey = key;
      input = createGoInputState(preferredMode(refs.board));
      clearBubble();
    } else {
      const mode = preferredMode(refs.board);
      if (mode !== input.mode) input = createGoInputState(mode);
    }
    const enabled = canActLive() && !(inScoring(view) && hasAccepted(view, view.perspective));
    refs.board.innerHTML = boardHtml(view, enabled);
    positionBubble();
  },
  setup: (ctx) => {
    core = ctx;
    if (!document.querySelector('style[data-go-board-css]')) {
      const style = document.createElement('style');
      style.dataset.goBoardCss = '';
      style.textContent = GO_BOARD_CSS;
      document.head.append(style);
    }
    const tap = (event: Event) => {
      if (!(event.target instanceof Element) || !ctx.refs.board.contains(event.target)) return;
      const hit = event.target.closest('[data-go-point]');
      const point = hit ? Number(hit.getAttribute('data-go-point')) : null;
      if (point !== null && !Number.isInteger(point)) return;
      step({ type: 'tap', point });
    };
    ctx.refs.board.addEventListener('click', tap);
    ctx.refs.board.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        tap(event);
      } else if (event.key === 'Escape' && input.ghost !== null) {
        step({ type: 'cancel' });
      }
    });
  },
  moveList: {
    rowClass: 'move-row xiangqi-move-row',
    cellPrefix: 'xiangqi-move-row',
    listClass: 'xiangqi-move-list',
    masked: false,
    notate: (move) =>
      move.type === 'place' ? formatGoPoint(move.point, GO_ROOM_SIZE) : t('live.goPass'),
    isMoveEvent,
  },
  replayCapture: {
    positionKey: (view) => JSON.stringify([view.game.board, view.scoring?.dead ?? null]),
    plyForView: (view) => view.game.moves.length,
  },
});

export function bootstrapGoLiveRoom(): void {
  client.bootstrap();
}
