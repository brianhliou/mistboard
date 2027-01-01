// @vitest-environment happy-dom
// The confirm prompt before a standard xiangqi move that loses by perpetual
// check or chase: the pure ruling against stored games, then the real live
// client's tap and drop paths.
import {
  applyStandardXiangqiRuledMove,
  createStandardXiangqiStateFromSetup,
  getStandardXiangqiLegalMoves,
  getStandardXiangqiPlayerView,
  STANDARD_XIANGQI_OWN_MOVE_RULE,
  STANDARD_XIANGQI_WXF_RULE,
  type StandardXiangqiGameState,
  type XiangqiMove,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import repetitionGames from '../../../packages/game/fixtures/xiangqi-repetition-games.json';
import { xiangqiRepetitionLossForMove } from './live-xiangqi-repetition-warning.js';
import type { TenantSocketClientOptions } from './variant-tenant/socket-client.js';

const socket = vi.hoisted(() => ({
  options: null as TenantSocketClientOptions | null,
  sent: [] as unknown[],
}));

vi.mock('./variant-tenant/socket-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./variant-tenant/socket-client.js')>();
  return {
    ...actual,
    createTenantSocketClient: (options: TenantSocketClientOptions) => {
      socket.options = options;
      return {
        connect: () => {},
        close: () => {},
        reconnectNow: () => {},
        send: (payload: unknown) => {
          socket.sent.push(payload);
          return true;
        },
        startPing: () => {},
        connection: () => 'connected',
        noticeTier: () => 'none',
        closeReason: () => '',
        clientId: () => 'test-client',
        latencyMs: () => null,
        reconnectAttempt: () => 0,
      };
    },
  };
});

const WXF = { progressClockLimit: 120, adjudicationRule: STANDARD_XIANGQI_WXF_RULE };
const OWN_MOVE = { progressClockLimit: 120, adjudicationRule: STANDARD_XIANGQI_OWN_MOVE_RULE };
const OLD = { progressClockLimit: 120 };

function gameMoves(roomPrefix: string): string[] {
  const game = repetitionGames.games.find((g) => g.roomId.startsWith(roomPrefix));
  if (!game) throw new Error(`no fixture ${roomPrefix}`);
  return game.moves.split(' ');
}

function play(setup: unknown, tokens: readonly string[]) {
  let state: StandardXiangqiGameState = createStandardXiangqiStateFromSetup('xq_prompt', setup);
  const moves: XiangqiMove[] = [];
  for (const token of tokens) {
    const move = getStandardXiangqiLegalMoves(state).find((m) => m.from + m.to === token);
    if (!move) throw new Error(`illegal ${token}`);
    state = applyStandardXiangqiRuledMove(state, move);
    moves.push(move);
  }
  return { state, moves };
}

function legal(state: StandardXiangqiGameState, token: string): XiangqiMove {
  const move = getStandardXiangqiLegalMoves(state).find((m) => m.from + m.to === token);
  if (!move) throw new Error(`illegal ${token}`);
  return move;
}

// xq_46d6446a: the red horse shuttles d6-e4 against the black chariot on f5/f6.
// Red's last move d6e4 makes the third repetition, chasing on every move.
const CHASE = gameMoves('xq_46d6446a');
const CHASE_BEFORE = CHASE.slice(0, -1);
const CHASE_LAST = CHASE.at(-1)!;
// xq_b09b399a: the red chariot checks f9-e9 on every move; f9e9 at the end
// is Red's own third repetition.
const CHECK_BEFORE = gameMoves('xq_b09b399a').slice(0, -1);

// Games the other side's reply brought to a third repetition. In a new room they
// go on, and the side at fault loses by making its next cycle move.
const CONTINUED = [
  { id: 'xq_483eaf3b', seat: 'black', repeat: 'i8i9', loss: 'perpetual-chase' },
  { id: 'xq_c88859f5', seat: 'black', repeat: 'c8e7', loss: 'perpetual-chase' },
  { id: 'xq_b2812ea3', seat: 'black', repeat: 'b2b1', loss: 'perpetual-check' },
  { id: 'xq_5f87ed3d', seat: 'red', repeat: 'f8f9', loss: 'perpetual-check' },
] as const;

describe('xiangqiRepetitionLossForMove', () => {
  it.each(CONTINUED)('$id: names the loss after the game went on past a third repetition', (c) => {
    const { state, moves } = play(OWN_MOVE, gameMoves(c.id));
    expect(state.status).toEqual({ type: 'playing', turn: c.seat });
    const view = getStandardXiangqiPlayerView(state, c.seat);
    expect(xiangqiRepetitionLossForMove(view, moves, legal(state, c.repeat))).toBe(c.loss);
    const other = getStandardXiangqiLegalMoves(state).find((m) => m.from + m.to !== c.repeat)!;
    expect(xiangqiRepetitionLossForMove(view, moves, other)).toBeNull();
  });

  it('names a perpetual chase loss for the move that completes it', () => {
    const { state, moves } = play(WXF, CHASE_BEFORE);
    const view = getStandardXiangqiPlayerView(state, 'red');
    expect(view.adjudicationRule).toBe('wxf-v1');
    expect(xiangqiRepetitionLossForMove(view, moves, legal(state, CHASE_LAST))).toBe(
      'perpetual-chase',
    );
    // Any other move is not a loss.
    const other = getStandardXiangqiLegalMoves(state).find((m) => m.from + m.to !== CHASE_LAST)!;
    expect(xiangqiRepetitionLossForMove(view, moves, other)).toBeNull();
  });

  it('names a perpetual check loss in any room', () => {
    for (const setup of [WXF, OLD]) {
      const { state, moves } = play(setup, CHECK_BEFORE);
      const view = getStandardXiangqiPlayerView(state, 'red');
      expect(xiangqiRepetitionLossForMove(view, moves, legal(state, 'f9e9'))).toBe(
        'perpetual-check',
      );
    }
  });

  it('a room from before the chase rule never prompts on a chase (planted)', () => {
    const { state, moves } = play(OLD, CHASE_BEFORE);
    const view = getStandardXiangqiPlayerView(state, 'red');
    expect(view.adjudicationRule).toBeUndefined();
    expect(xiangqiRepetitionLossForMove(view, moves, legal(state, CHASE_LAST))).toBeNull();
  });

  it('fails closed when the history does not reach the live view', () => {
    const { state, moves } = play(WXF, CHASE_BEFORE);
    const view = getStandardXiangqiPlayerView(state, 'red');
    const move = legal(state, CHASE_LAST);
    expect(xiangqiRepetitionLossForMove(view, moves.slice(2), move)).toBeNull();
    expect(xiangqiRepetitionLossForMove(view, [], move)).toBeNull();
  });
});

// ── The live room ────────────────────────────────────────────────────────────

let client: TenantSocketClientOptions;

function snapshot(setup: unknown, tokens: readonly string[], seat: 'red' | 'black' = 'red') {
  const { state, moves } = play(setup, tokens);
  const view = getStandardXiangqiPlayerView(state, seat);
  client.applySnapshot({
    type: 'snapshot',
    seat,
    seats:
      seat === 'red'
        ? { red: 'test-client', black: 'other-client' }
        : { red: 'other-client', black: 'test-client' },
    roomMode: 'pvp',
    state: view,
    events: [
      { type: 'room-created', roomId: view.id, at: 0 },
      ...moves.map((move, index) => ({
        type: 'move-played',
        color: index % 2 === 0 ? 'red' : 'black',
        move,
        at: index + 1,
        ply: index + 1,
      })),
    ],
  } as Parameters<TenantSocketClientOptions['applySnapshot']>[0]);
  client.render();
}
function point(square: string) {
  return document.querySelector<HTMLElement>(`.xiangqi-live-board [data-square="${square}"] rect`)!;
}
function attempt(method: string, from: string, to: string) {
  if (method === 'tap') {
    point(from).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    point(to).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return;
  }
  point(from).dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 0, clientY: 0 }),
  );
  document.dispatchEvent(new PointerEvent('pointermove', { clientX: 20, clientY: 20 }));
  vi.spyOn(document, 'elementFromPoint').mockImplementation(() => point(to));
  document.dispatchEvent(new PointerEvent('pointerup', { clientX: 20, clientY: 20 }));
}
function moves() {
  return socket.sent.filter((item) => (item as { type: string }).type === 'move');
}
function dialogButton(which: string) {
  return document.querySelector<HTMLButtonElement>(`.confirm-dialog-${which}`)!;
}

describe('live xiangqi repetition prompt', () => {
  beforeEach(async () => {
    window.localStorage?.clear();
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, '', '/room/xq_prompt');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    if (!HTMLDialogElement.prototype.showModal)
      HTMLDialogElement.prototype.showModal = function () {
        this.open = true;
      };
    vi.resetModules();
    const { bootstrapXiangqiLiveRoom } = await import('./live-xiangqi.js');
    bootstrapXiangqiLiveRoom();
    client = socket.options!;
    socket.sent = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const [from, to] = [CHASE_LAST.slice(0, 2), CHASE_LAST.slice(2)];

  it.each(['tap', 'drop'])('%s asks first, and Play move sends exactly one move', (method) => {
    snapshot(WXF, CHASE_BEFORE);
    attempt(method, from, to);
    expect(document.querySelector('dialog[open] .confirm-dialog-title')?.textContent).toBe(
      'Lose by perpetual chase?',
    );
    expect(moves()).toEqual([]);
    dialogButton('confirm').click();
    expect(moves()).toEqual([{ type: 'move', from, to }]);
  });

  it.each(['tap', 'drop'])('%s Cancel never sends', (method) => {
    snapshot(WXF, CHASE_BEFORE);
    attempt(method, from, to);
    dialogButton('cancel').click();
    expect(document.querySelector('dialog')).toBeNull();
    expect(moves()).toEqual([]);
  });

  it('asks before a perpetual check loss', () => {
    snapshot(OLD, CHECK_BEFORE);
    attempt('tap', 'f9', 'e9');
    expect(document.querySelector('dialog[open] .confirm-dialog-title')?.textContent).toBe(
      'Lose by perpetual check?',
    );
    expect(moves()).toEqual([]);
  });

  it.each(CONTINUED)('$id: asks before the repeat that loses in a new room', (c) => {
    snapshot(OWN_MOVE, gameMoves(c.id), c.seat);
    const [, a, b] = /^([a-i]\d+)([a-i]\d+)$/.exec(c.repeat)!;
    attempt('tap', a!, b!);
    expect(document.querySelector('dialog[open] .confirm-dialog-title')?.textContent).toBe(
      c.loss === 'perpetual-check' ? 'Lose by perpetual check?' : 'Lose by perpetual chase?',
    );
    expect(moves()).toEqual([]);
    dialogButton('confirm').click();
    expect(moves()).toEqual([{ type: 'move', from: a, to: b }]);
  });

  it('with the confirm setting off, the move goes at once', async () => {
    const { writeAccountPreference } = await import('./account-preferences.js');
    writeAccountPreference('confirmGameActions', false);
    snapshot(WXF, CHASE_BEFORE);
    attempt('tap', from, to);
    expect(document.querySelector('dialog')).toBeNull();
    expect(moves()).toEqual([{ type: 'move', from, to }]);
  });

  it('a room from before the chase rule plays the chase without asking', () => {
    snapshot(OLD, CHASE_BEFORE);
    attempt('tap', from, to);
    expect(document.querySelector('dialog')).toBeNull();
    expect(moves()).toEqual([{ type: 'move', from, to }]);
  });
});
