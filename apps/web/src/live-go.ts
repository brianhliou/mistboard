// Go 9x9 (#1231): against the bot, or between two people by invite link. The live room on the shared
// tenant client: the board comes from board-render's Go renderer, the input
// state machine (direct tap, or place then confirm on a phone) from its
// go-input module, and the server owns every rule. A refused point (ko,
// superko, suicide) is named in a bubble on the board, anchored to the point.
//
// Two passes open scoring inside the same "playing" status: both seats may
// mark groups dead or alive, accept the score, or resume play, which happens
// once a game. The clock runs for the seat that owes an answer. A finished game reviews at /go/game/:id, and
// Play again opens a fresh room: against the same bot, or a new invite link.
//
// Pass and the scoring panel live in the right column's game controls (the
// tenant's gameActions): Pass in the draw slot beside Resign, and in scoring a
// panel that takes the whole row. Nothing sits under the board.

import {
  createGoInputState,
  GO_BOARD_CSS,
  GO_CELL,
  type GoForbiddenReason,
  type GoInputEvent,
  type GoInputMode,
  type GoInputState,
  goConfirmDefault,
  goInputStep,
  renderGoBoardSvg,
} from '@mistboard/board-render';
import {
  applyGoRoomMove,
  formatGoPoint,
  GO_ROOM_SIZE,
  GO_SPEC_ID,
  type GoColor,
  type GoPlayerView,
  type GoRoomMove,
  type GoRoomState,
  type GoState,
  getGoPlayerView,
  goGameFromWire,
  isGoColor,
  isGoRoomMove,
  parseGoPoint,
} from '@mistboard/game';
import { GAME_ACTION_ICON_CHECK, GAME_ACTION_ICON_CROSS } from './game-action-icons.js';
import './go-live.css';
import { goCardResult, goCountLines, goPointsBreakdown } from './go-result.js';
import { t } from './i18n/catalog.js';
import { noticeReadMs, placeChaseBubble } from './live-banqi-chase-bubble.js';
import {
  maybePlayGoSnapshotSound,
  playOwnGoMoveSound,
  primeGoSoundState,
  resetGoSoundState,
} from './live-go-sound.js';
import type { LiveRefs } from './live-state.js';
import './live-xiangqi.css';
import type { TenantPageRoom } from './variant-tenant/deferred-room.js';
import {
  createTenantLiveClient,
  type TenantLiveClientContext,
  type TenantLiveEvent,
  type TenantMovePlayed,
} from './variant-tenant/live-client.js';
import type { TenantGameActions, WebVariantTenant } from './variant-tenant/room-chrome.js';

type GoView = GoPlayerView;

const GO_CELL_HALF = GO_CELL / 2;

let core: TenantLiveClientContext<GoColor, GoView> | null = null;
let roomMode: 'pvp' | 'pve' = 'pvp';
let pveEngineId: string | null = null;
let input: GoInputState = createGoInputState('direct');
let positionKey = '';
// The wire game rebuilt into a kernel state (history included, for ko), cached
// per position so a tap does not replay the whole game.
let kernel: { key: string; game: GoState | null } | null = null;
let bubble: { el: HTMLElement; point: number; timer: number } | null = null;
// The scoring panel is kept across renders (its contents are rebuilt), so the
// phone height budget can watch one element.
let panel: HTMLElement | null = null;
// The marking on screen and when the other side last changed it. Accept waits
// a moment after that, so a click aimed at one marking never lands on the next.
let marking: { key: string; changedAt: number } | null = null;
const MARKING_SETTLE_MS = 1_000;
// The player's own stone, shown as played from the moment it is placed (a tap,
// or Confirm on a phone), not one network round trip later when the server
// echoes it (270 ms and more on prod, the board frozen meanwhile). The kernel
// the server uses plays it on the full history (captures, suicide, superko).
// Drawn over the server's view while that view is still the position it was
// played on, the game is on and the socket is up; the echo (a new position), a
// refusal, a clock that fell, a dropped socket or OWN_MOVE_TIMEOUT_MS without
// an answer puts the server's board back.
let ownMove: { key: string; view: GoView; timer: ReturnType<typeof setTimeout> } | null = null;
// A server that never answers a move (one it refuses without a notice) gets
// its own board back after this long.
export const OWN_MOVE_TIMEOUT_MS = 5000;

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

/** The view after the player's own stone, as the kernel plays it; null for a
 *  stone it refuses. */
function viewAfterOwnMove(view: GoView, game: GoState, point: number): GoView | null {
  const { game: _wire, perspective, spectator, legalPoints: _legal, score: _score, ...rest } = view;
  const room: GoRoomState = { ...rest, go: game };
  const next = applyGoRoomMove(room, { type: 'place', point });
  return next === room ? null : getGoPlayerView(next, perspective, spectator);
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
    viewPositionKey(view) !== ownMove.key ||
    view.status.type !== 'playing' ||
    core?.connection() !== 'connected'
  ) {
    dropOwnMove();
    return null;
  }
  return ownMove;
}

/** Send the stone and show it played at once; a send the socket refuses shows nothing. */
function playOwnMove(view: GoView, game: GoState, point: number): void {
  if (!core) return;
  dropOwnMove();
  if (!core.send({ type: 'move', to: formatGoPoint(point, GO_ROOM_SIZE) })) return;
  const after = viewAfterOwnMove(view, game, point);
  if (!after) return;
  // The stone sounds as it is shown, a capture if it takes stones off.
  playOwnGoMoveSound(view, after);
  const key = viewPositionKey(view);
  ownMove = {
    key,
    view: after,
    timer: setTimeout(() => {
      if (ownMove?.key !== key) return;
      dropOwnMove();
      core?.renderAll();
    }, OWN_MOVE_TIMEOUT_MS),
  };
}

function inScoring(view: GoView | null): boolean {
  return view?.status.type === 'playing' && view.game.phase === 'scoring' && view.scoring !== null;
}

function hasAccepted(view: GoView, seat: GoColor): boolean {
  return view.scoring?.accepted[seat] === true;
}

/** Milliseconds until Accept may be pressed on the marking now on screen. */
function markingSettlesIn(view: GoView, seat: GoColor): number {
  const key = `${view.id}|${view.game.moves.length}|${(view.scoring?.dead ?? []).join(',')}`;
  if (marking?.key !== key) {
    const last = view.lastMove;
    const changedByOther = marking !== null && last?.type === 'toggle-dead' && last.by !== seat;
    marking = { key, changedAt: changedByOther ? Date.now() : 0 };
  }
  return Math.max(0, marking.changedAt + MARKING_SETTLE_MS - Date.now());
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
  const text = t(`live.goForbidden.${reason}`);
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
  // The board takes nothing while the player's own stone waits on the server.
  if (!core || !view || pendingOwnMove()) return;
  const game = kernelFor(view);
  if (!game) return;
  if (event.type === 'tap' || event.type === 'confirm' || event.type === 'cancel') clearBubble();
  const canAct = canActLive() && !(inScoring(view) && hasAccepted(view, view.perspective));
  const next = goInputStep(input, event, { game, canAct, dead: view.scoring?.dead ?? [] });
  input = next.state;
  const effect = next.effect;
  if (effect?.type === 'play') {
    playOwnMove(view, game, effect.point);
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
  if (!core || !canActLive() || pendingOwnMove()) return;
  clearBubble();
  input = createGoInputState(input.mode);
  // An accept names the marking on screen; the server refuses it if the other
  // side has changed the marking since.
  const dead = action === 'accept' ? [...(core.state.view?.scoring?.dead ?? [])] : null;
  core.send({ type: 'move', action, ...(dead ? { dead } : {}) });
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
      // A mouse previews the stone on the mover's turn in play, never in scoring.
      hover: enabled && !scoring ? view.perspective : null,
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
      // The narrow frame gives a phone 41px between points (38.5px otherwise).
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

/** An icon button in the room's game-controls look (room-chrome's actionButton). */
function iconButton(action: string, label: string, icon: string, onClick: () => void) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'game-controls__action';
  el.dataset.gameAction = action;
  el.title = label;
  el.setAttribute('aria-label', label);
  el.innerHTML = icon;
  el.addEventListener('click', onClick);
  return el;
}

function colorWord(color: GoColor): string {
  return t(color === 'black' ? 'setup.black' : 'setup.white');
}

function seatedLiveView(): { view: GoView; seat: GoColor } | null {
  const view = core?.state.view ?? null;
  const seat = core?.state.seat;
  if (!view || !isGoColor(seat) || view.spectator || view.status.type !== 'playing') return null;
  if (!(core?.replay.isLive() ?? false)) return null;
  return { view, seat };
}

/**
 * On a phone the panel takes a line of its own above the move arrows, and the
 * room sizes the board from a fixed height budget. The panel's height goes to
 * the room as `--go-panel-h`, which go-live.css hands to that budget, so the
 * board gives up the room and the page stays one screen.
 */
export function goPanelHeight(el: HTMLElement): number {
  if (!el.isConnected) return 0;
  return Math.ceil(Math.max(0, el.getBoundingClientRect().height));
}

let panelObserver: ResizeObserver | null = null;

function syncPanelHeight(): void {
  const cluster = core?.refs.board.closest<HTMLElement>('.review-shell__cluster');
  if (!cluster) return;
  const height = panel?.isConnected ? goPanelHeight(panel) : 0;
  cluster.style.setProperty('--go-panel-h', `${height}px`);
}

function scoringPanel(view: GoView, seat: GoColor): HTMLElement {
  if (!panel) {
    panel = document.createElement('section');
    panel.className = 'go-scoring-panel';
    panel.dataset.goScoringPanel = '';
    if (typeof ResizeObserver === 'function') {
      panelObserver = new ResizeObserver(() => syncPanelHeight());
      panelObserver.observe(panel);
    }
  }
  const enabled = canActLive();
  const heading = document.createElement('h3');
  heading.className = 'go-scoring-panel__title';
  heading.textContent = t('live.goScoringTitle');
  const hint = document.createElement('p');
  hint.className = 'go-scoring-panel__hint';
  hint.textContent = t('live.goScoringHint');
  const children: HTMLElement[] = [heading, hint];
  if (view.score) {
    const line = document.createElement('p');
    line.className = 'go-scoring-panel__score';
    line.dataset.goScore = '';
    const count = goCountLines(view.score);
    line.textContent = count.totals;
    if (count.komi) {
      // Wraps as a unit below the totals where the column is narrow.
      const komi = document.createElement('span');
      komi.className = 'go-scoring-panel__komi';
      komi.textContent = count.komi;
      line.append(' ', komi);
    }
    children.push(line);
  }
  const row = document.createElement('div');
  row.className = 'go-scoring-panel__actions';
  const mine = hasAccepted(view, seat);
  if (!mine) {
    const accept = button(
      t('live.goAccept'),
      () => sendAction('accept'),
      'go-scoring-panel__accept',
    );
    accept.dataset.goAccept = '';
    const settlesIn = markingSettlesIn(view, seat);
    accept.disabled = !enabled || settlesIn > 0;
    if (settlesIn > 0) window.setTimeout(() => core?.renderAll(), settlesIn);
    row.append(accept);
  }
  const resume = button(t('live.goResume'), () => sendAction('resume'), 'go-scoring-panel__resume');
  resume.dataset.goResume = '';
  resume.disabled = !enabled;
  row.append(resume);
  children.push(row);
  const other = oppositeColor(seat);
  const status = mine
    ? t('live.goYouAccepted', { color: colorWord(other) })
    : hasAccepted(view, other)
      ? t('live.goSeatAccepted', { color: colorWord(other) })
      : null;
  if (status) {
    const line = document.createElement('p');
    line.className = 'go-scoring-panel__status';
    line.dataset.goAccepted = '';
    line.setAttribute('role', 'status');
    line.textContent = status;
    children.push(line);
  }
  panel.replaceChildren(...children);
  return panel;
}

/** Pass in the draw slot, or the scoring panel in place of the whole row. */
function gameActions(): TenantGameActions | null {
  const seated = seatedLiveView();
  if (!seated) return null;
  const { view, seat } = seated;
  if (inScoring(view)) return { kind: 'panel', elements: [scoringPanel(view, seat)] };
  // Not while the player's own stone waits on the server: it is shown played.
  const myTurn =
    canActLive() &&
    !pendingOwnMove() &&
    view.status.type === 'playing' &&
    view.status.turn === seat;
  // The board resets the input on a new position after this row is built, so
  // a ghost from an older position is not offered here.
  if (input.ghost !== null && myTurn && positionKey === viewPositionKey(view)) {
    // Place then confirm (phone): the pending stone's Cancel and Confirm take
    // Pass's slot, as icons so the row still fits beside the move arrows.
    const cancel = iconButton('go-cancel', t('live.goCancel'), GAME_ACTION_ICON_CROSS, () =>
      step({ type: 'cancel' }),
    );
    cancel.dataset.goCancel = '';
    const confirm = iconButton('go-confirm', t('live.goConfirm'), GAME_ACTION_ICON_CHECK, () =>
      step({ type: 'confirm' }),
    );
    confirm.dataset.goConfirm = '';
    return { kind: 'slot', elements: [cancel, confirm] };
  }
  const pass = button(t('live.goPass'), () => sendAction('pass'), 'go-pass');
  pass.dataset.gameAction = 'pass';
  pass.dataset.goPass = '';
  pass.setAttribute('aria-label', t('live.goPass'));
  pass.disabled = !myTurn;
  return { kind: 'slot', elements: [pass] };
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
  // The finished game's review (go-postgame.ts).
  reviewUrl: (roomId) => `/go/game/${encodeURIComponent(roomId)}`,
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
  // A game ends on the area count, between two people or against the bot, so
  // there is no draw by agreement; Pass takes the draw slot (gameActions).
  drawOffers: false,
  gameActions,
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
      // "Black wins by 73.5 points" under the move list and in the notice. The
      // counts follow as a second line under the move list (finishedDetail) and
      // as its hover text (finishedTitle); the info card has finishedCardLine.
      return t('result.goWinsByPoints', {
        color: colorWord(winner),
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
  finishedTitle: (winner, reason) => {
    const score = core?.state.view?.score;
    if (reason !== 'score' || !score) return null;
    // "Black wins by 11.5 points: Black 50, White 38.5 (31 + 7.5 komi)"; a tie
    // (no winner) reads "Draw: Black 41, White 41 (34 + 7 komi)".
    return goPointsBreakdown(winner, score);
  },
  // "White wins by 38.5 · 63.5 to 25" on one line in the ~300px card, the komi
  // working as its hover text; a tie reads "Draw · 41 to 41".
  finishedCardLine: (winner, reason) => {
    const score = core?.state.view?.score;
    if (reason !== 'score' || !score) return null;
    return goCardResult(winner, score);
  },
  finishedDetail: (_winner, reason) => {
    const score = core?.state.view?.score;
    if (reason !== 'score' || !score) return null;
    // "Black 50, White 38.5 (31 + 7.5 komi)", readable without a hover.
    const count = goCountLines(score);
    return count.komi ? `${count.totals} ${count.komi}` : count.totals;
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
  // #1397: Go's own move at the click lands with its launch branch; until
  // then the board waits for the server, as before.
  ownMove: { mode: 'server-decided', reason: 'migrated with the Go launch branch' },
  chrome: { roomMode: () => roomMode },
  onFrame: (frame) => {
    if (frame.roomMode === 'pvp' || frame.roomMode === 'pve') roomMode = frame.roomMode;
    if (typeof frame.pveEngineId === 'string') pveEngineId = frame.pveEngineId;
    if (frame.type === 'hello') primeGoSoundState(frame.state, frame.seat);
  },
  // Move, capture and game end sounds (live-go-sound.ts); the start is the
  // tenant client's own.
  onSnapshotApplied: () => {
    if (core) maybePlayGoSnapshotSound(core.state.view, core.state.seat);
  },
  onEventApplied: () => {
    if (core) maybePlayGoSnapshotSound(core.state.view, core.state.seat);
  },
  resetSounds: resetGoSoundState,
  onServerMessage: (message) => {
    // The referee refused a move: the stone shown at once comes off again.
    if ((message.type === 'go-forbidden' || message.type === 'move-rejected') && ownMove) {
      dropOwnMove();
      core?.renderAll();
    }
    if (message.type !== 'go-forbidden' || typeof message.point !== 'string') return;
    const reason = message.reason;
    if (reason !== 'ko' && reason !== 'superko' && reason !== 'suicide') return;
    const point = parseGoPoint(message.point, GO_ROOM_SIZE);
    if (point === null) return;
    input = { mode: input.mode, ghost: null, forbidden: { point, reason } };
    core?.renderAll();
    showBubble(point, reason);
  },
  onRoomAdopted: (view) => {
    if (!view) {
      dropOwnMove();
      return;
    }
    // The same position under the room's own id: the stone waiting to be
    // confirmed on a phone stays where it was put.
    positionKey = viewPositionKey(view);
    if (ownMove) ownMove.key = positionKey;
  },
  resetState: () => {
    roomMode = 'pvp';
    pveEngineId = null;
    input = createGoInputState(input.mode);
    positionKey = '';
    kernel = null;
    dropOwnMove();
    clearBubble();
    panelObserver?.disconnect();
    panelObserver = null;
    panel = null;
  },
  // The chrome placed the scoring panel (or took it away) before this runs.
  renderExtras: () => syncPanelHeight(),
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
    // The player's own stone, placed and not yet answered, stands played on
    // the live board, which takes no input until the answer.
    const own = core?.replay.isLive() ? pendingOwnMove() : null;
    if (own) {
      refs.board.innerHTML = boardHtml(own.view, false);
      positionBubble();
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
    // Hover preview, as in Gomoku: a mouse or pen (not a finger, not a press)
    // over a legal point shows the stone there. The board renders the hover
    // stone only while the viewer may play (boardHtml), and the hit targets
    // mark legal points with aria-disabled="false".
    const clearHover = () => {
      ctx.refs.board.querySelector('[data-go-hover]')?.setAttribute('visibility', 'hidden');
    };
    const hover = (event: PointerEvent) => {
      const stone = ctx.refs.board.querySelector('[data-go-hover]');
      if (!stone) return;
      const hit =
        event.target instanceof Element
          ? event.target.closest<SVGGraphicsElement>('[data-go-point][aria-disabled="false"]')
          : null;
      const point = hit ? Number(hit.getAttribute('data-go-point')) : Number.NaN;
      const view = ctx.state.view;
      if (
        (event.pointerType !== 'mouse' && event.pointerType !== 'pen') ||
        event.buttons !== 0 ||
        !hit ||
        !canActLive() ||
        !view ||
        inScoring(view) ||
        view.game.board[point] ||
        input.ghost === point
      ) {
        clearHover();
        return;
      }
      const half = GO_CELL_HALF;
      stone.setAttribute('cx', String(Number(hit.getAttribute('x')) + half));
      stone.setAttribute('cy', String(Number(hit.getAttribute('y')) + half));
      stone.setAttribute('visibility', 'visible');
    };
    ctx.refs.board.addEventListener('pointerover', hover);
    ctx.refs.board.addEventListener('pointermove', hover);
    for (const type of ['pointerout', 'pointerleave', 'pointerdown', 'pointercancel'])
      ctx.refs.board.addEventListener(type, clearHover);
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

export function bootstrapGoLiveRoom(page?: TenantPageRoom): void {
  client.bootstrap(page);
}
