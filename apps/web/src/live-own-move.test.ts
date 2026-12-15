// #1397: the player's own move shows at the click on the live boards that
// declare ownMove 'instant'. Each game drives its shipped live client over a
// fake socket (the generic client's socketFactory seam): the move is on the
// board before the server's echo, the echo leaves the board as drawn and plays
// no second sound or glide, and a rejection or 5 s of silence puts the
// server's board back. Each case fails with that game's declaration reverted to
// 'server-decided' (the board then stays put until the echo).

import {
  applyAtomicXiangqiMove,
  applyBanqiMove,
  applyCrazyhouseXiangqiMove,
  applyDuckXiangqiTurn,
  applyFFQBanqiMove,
  applyFortressXiangqiMove,
  applyJieqiMove,
  applyJungleFlipMove,
  applyJungleMove,
  applyStandardXiangqiMove,
  applyThreeKingdomsBanqiMove,
  type BanqiGameState,
  createInitialAtomicXiangqiState,
  createInitialCrazyhouseXiangqiState,
  createInitialDuckXiangqiState,
  createInitialFFQBanqiState,
  createInitialFortressXiangqiState,
  createInitialJieqiState,
  createInitialJungleState,
  createInitialStandardXiangqiState,
  duckXiangqiDuckDestinations,
  type FFQBanqiState,
  type FortressXiangqiSquare,
  getAtomicXiangqiPlayerView,
  getBanqiPlayerView,
  getCrazyhouseXiangqiPlayerView,
  getDuckXiangqiPlayerView,
  getFFQBanqiLegalMoves,
  getFFQBanqiPlayerView,
  getFortressXiangqiPlayerView,
  getJieqiPlayerView,
  getJungleFlipPlayerView,
  getJunglePlayerView,
  getStandardXiangqiPlayerView,
  getThreeKingdomsBanqiPlayerView,
  type JungleFlipGameState,
  type ThreeKingdomsBanqiState,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ffqBanqiSquare } from './ffq-banqi-board.js';
import type { TenantLiveFrame } from './variant-tenant/live-client.js';
import type {
  TenantConnectionState,
  TenantSocketClientOptions,
} from './variant-tenant/socket-client.js';

const harness = vi.hoisted(() => ({
  options: null as unknown,
  sent: [] as unknown[],
  connection: 'connected' as TenantConnectionState,
}));

vi.mock('./variant-tenant/live-client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./variant-tenant/live-client.js')>();
  return {
    ...actual,
    createTenantLiveClient: ((config: Parameters<typeof actual.createTenantLiveClient>[0]) =>
      actual.createTenantLiveClient({
        ...config,
        socketFactory: (options: TenantSocketClientOptions) => {
          harness.options = options;
          return {
            connect: () => {},
            close: () => {},
            reconnectNow: () => {},
            reclaim: () => {},
            send: (payload: unknown) => {
              harness.sent.push(payload);
              return true;
            },
            startPing: () => {},
            connection: () => harness.connection,
            noticeTier: () => 'none',
            closeReason: () => '',
            clientId: () => 'test-client',
            latencyMs: () => null,
            reconnectAttempt: () => 0,
          };
        },
      })) as typeof actual.createTenantLiveClient,
  };
});

const sounds = vi.hoisted(() => ({ played: [] as string[] }));
vi.mock('./live-sound.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./live-sound.js')>();
  return {
    ...actual,
    playSound: (kind: string) => {
      sounds.played.push(kind);
    },
    playSoundWhenUnlocked: (kind: string) => {
      sounds.played.push(kind);
    },
  };
});

const glides = vi.hoisted(() => ({ count: 0 }));
vi.mock('./board-anim.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./board-anim.js')>();
  return {
    ...actual,
    glideSvgPiece: (...args: Parameters<typeof actual.glideSvgPiece>) => {
      glides.count += 1;
      return actual.glideSvgPiece(...args);
    },
  };
});

type Frame = TenantLiveFrame<string, unknown>;

function options(): TenantSocketClientOptions {
  return harness.options as TenantSocketClientOptions;
}

function feed(kind: 'hello' | 'snapshot' | 'event-appended', frame: Record<string, unknown>) {
  const message = { type: kind, seats: {}, ...frame } as unknown as Frame;
  if (kind === 'hello') options().applyHello(message);
  else if (kind === 'snapshot') options().applySnapshot(message);
  else options().applyEvent(message);
  options().render();
}

function reject(): void {
  options().onServerMessage?.({ type: 'move-rejected', reason: 'illegal' });
  options().render();
}

function clickSquare(square: string): void {
  const target = document.querySelector(`.board [data-square="${square}"]`);
  if (!target) throw new Error(`no square ${square}`);
  target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

const moves = () => harness.sent.filter((each) => (each as { type?: string }).type === 'move');
const board = () => document.querySelector('.board')?.innerHTML ?? '';

async function mountRoom(room: string, load: () => Promise<() => void>): Promise<void> {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', `/room/${room}`);
  harness.sent.length = 0;
  harness.connection = 'connected';
  vi.resetModules();
  const bootstrap = await load();
  bootstrap();
}

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 }));
  vi.stubEnv('VITE_JUNGLE_ENABLED', 'true');
  vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
  vi.stubEnv('VITE_THREE_KINGDOMS_BANQI_ENABLED', 'true');
  vi.stubEnv('VITE_XIANGQI_ENABLED', 'true');
  vi.stubEnv('VITE_JIEQI_ENABLED', 'true');
  sounds.played.length = 0;
  glides.count = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type OwnMoveCase = {
  name: string;
  room: string;
  load: () => Promise<() => void>;
  seat: string;
  /** The seat's view of the position the move is played on. */
  before: unknown;
  /** The seat's view the server echoes after the move. */
  after: unknown;
  from: string;
  to: string;
  /** The payload the click sends. */
  sent: Record<string, unknown>;
  /** The squares clicked to play it, when not just from and to. */
  clicks?: string[];
  /** A second move of the same seat, tried while the first is out. */
  second?: [string, string];
  /** Clicks that send a move whose outcome is hidden (a flip, a reveal): it
   *  is sent, and the board waits for the server. */
  waits?: string[];
};

const pieceAt = (square: string) => document.querySelector(`[data-piece-square="${square}"]`);

function describeOwnMove(game: OwnMoveCase): void {
  describe(game.name, () => {
    async function mount() {
      await mountRoom(game.room, game.load);
      feed('hello', { seat: game.seat, state: game.before, events: [] });
    }

    function play() {
      for (const square of game.clicks ?? [game.from, game.to]) clickSquare(square);
    }

    it('shows the move before the echo, and the echo leaves it as drawn', async () => {
      await mount();
      play();
      expect(moves()).toEqual([{ type: 'move', ...game.sent }]);
      expect(pieceAt(game.from)).toBeNull();
      expect(pieceAt(game.to)).not.toBeNull();
      const heard = sounds.played.length;
      expect(heard).toBeGreaterThan(0);
      const drawn = board();
      const glided = glides.count;
      feed('event-appended', {
        seat: game.seat,
        state: game.after,
        event: { type: 'move-played', color: game.seat, move: game.sent, at: 1, ply: 1 },
      });
      expect(board()).toBe(drawn);
      expect(sounds.played).toHaveLength(heard);
      expect(glides.count).toBe(glided);
    });

    if (game.second) {
      const [from, to] = game.second;
      it('takes no second move while the first is out', async () => {
        await mount();
        play();
        clickSquare(from);
        clickSquare(to);
        expect(moves()).toHaveLength(1);
      });
    }

    if (game.waits) {
      const clicks = game.waits;
      it('waits for the server on a move whose outcome is hidden', async () => {
        await mount();
        const drawn = board();
        for (const square of clicks) clickSquare(square);
        expect(moves()).toHaveLength(1);
        expect(board()).toBe(drawn);
      });
    }

    it('puts the server board back on a rejection', async () => {
      vi.useFakeTimers();
      await mount();
      play();
      expect(pieceAt(game.to)).not.toBeNull();
      reject();
      // A board that glides its own move holds the redraw until the glide
      // lands (at most 2 s), well inside the 5 s timeout.
      vi.advanceTimersByTime(2_000);
      expect(pieceAt(game.from)).not.toBeNull();
      expect(pieceAt(game.to)).toBeNull();
    });

    it('puts the server board back after 5 s with no answer', async () => {
      vi.useFakeTimers();
      await mount();
      play();
      expect(pieceAt(game.to)).not.toBeNull();
      vi.advanceTimersByTime(5_000);
      expect(pieceAt(game.from)).not.toBeNull();
      expect(pieceAt(game.to)).toBeNull();
    });
  });
}

describeOwnMove({
  name: 'Jungle',
  room: 'jgl_own',
  load: async () => (await import('./live-jungle.js')).bootstrapJungleLiveRoom,
  seat: 'red',
  before: getJunglePlayerView(createInitialJungleState('jgl_own'), 'red'),
  after: getJunglePlayerView(
    applyJungleMove(createInitialJungleState('jgl_own'), { from: 'a3', to: 'a4' }),
    'red',
  ),
  from: 'a3',
  to: 'a4',
  sent: { from: 'a3', to: 'a4' },
  second: ['g3', 'g4'],
});

{
  const start = createInitialFortressXiangqiState('fxq_own');
  const move = getFortressXiangqiPlayerView(start, 'red').legalMoves.find(
    (each): each is { from: FortressXiangqiSquare; to: FortressXiangqiSquare } =>
      'from' in each && !start.board[each.to],
  );
  if (!move) throw new Error('no quiet fortress move');
  describeOwnMove({
    name: 'Fortress xiangqi',
    room: 'fxq_own',
    load: async () => (await import('./live-fortress-xiangqi.js')).bootstrapFortressXiangqiLiveRoom,
    seat: 'red',
    before: getFortressXiangqiPlayerView(start, 'red'),
    after: getFortressXiangqiPlayerView(applyFortressXiangqiMove(start, move), 'red'),
    from: move.from,
    to: move.to,
    sent: { from: move.from, to: move.to },
  });
}

{
  const start = createInitialDuckXiangqiState('dkx_own');
  const piece = getDuckXiangqiPlayerView(start, 'red').legalPieceMoves.find(
    (each) => !start.board[each.to],
  );
  if (!piece) throw new Error('no quiet duck xiangqi move');
  const duckTo = duckXiangqiDuckDestinations(start.board, start.duck, piece.from, piece.to)[0];
  if (!duckTo) throw new Error('no duck square');
  const turn = { ...piece, duckTo };
  describeOwnMove({
    name: 'Duck xiangqi',
    room: 'dkx_own',
    load: async () => (await import('./live-duck-xiangqi.js')).bootstrapDuckXiangqiLiveRoom,
    seat: 'red',
    before: getDuckXiangqiPlayerView(start, 'red'),
    after: getDuckXiangqiPlayerView(applyDuckXiangqiTurn(start, turn), 'red'),
    from: piece.from,
    to: piece.to,
    clicks: [piece.from, piece.to, duckTo],
    sent: turn,
  });
}

{
  const start = createInitialCrazyhouseXiangqiState('chx_own');
  const move = getCrazyhouseXiangqiPlayerView(start, 'red').legalMoves.find(
    (each): each is { from: string; to: string } & typeof each =>
      'from' in each && !start.board[each.to],
  );
  if (!move || !('from' in move)) throw new Error('no quiet crazyhouse xiangqi move');
  describeOwnMove({
    name: 'Crazyhouse xiangqi',
    room: 'chx_own',
    load: async () =>
      (await import('./live-crazyhouse-xiangqi.js')).bootstrapCrazyhouseXiangqiLiveRoom,
    seat: 'red',
    before: getCrazyhouseXiangqiPlayerView(start, 'red'),
    after: getCrazyhouseXiangqiPlayerView(applyCrazyhouseXiangqiMove(start, move), 'red'),
    from: move.from,
    to: move.to,
    sent: { from: move.from, to: move.to },
  });
}

{
  const start = createInitialAtomicXiangqiState('axq_own');
  const move = getAtomicXiangqiPlayerView(start, 'red').legalMoves.find(
    (each) => !start.board[each.to],
  );
  if (!move) throw new Error('no quiet atomic xiangqi move');
  describeOwnMove({
    name: 'Atomic xiangqi',
    room: 'axq_own',
    load: async () => (await import('./live-atomic-xiangqi.js')).bootstrapAtomicXiangqiLiveRoom,
    seat: 'red',
    before: getAtomicXiangqiPlayerView(start, 'red'),
    after: getAtomicXiangqiPlayerView(applyAtomicXiangqiMove(start, move), 'red'),
    from: move.from,
    to: move.to,
    sent: { from: move.from, to: move.to },
  });
}

{
  // Red's ink is bound; a face-up red rat beside an empty square, a face-up
  // blue cat to take, and face-down tiles still out.
  const start: JungleFlipGameState = {
    id: 'jgf_own',
    board: {
      a1: { color: 'red', role: 'rat', faceDown: false },
      b1: { color: 'red', role: 'dog', faceDown: false },
      c1: { color: 'black', role: 'cat', faceDown: false },
      d4: { color: 'black', role: 'elephant', faceDown: true },
      c4: { color: 'red', role: 'lion', faceDown: true },
    },
    status: { type: 'playing', turn: 'red' },
    ply: 2,
    firstColor: 'red',
    moveNumber: 2,
    noProgressClock: 0,
    repCounts: {},
    captures: [],
  };
  const move = { from: 'a1', to: 'a2' } as const;
  const after = applyJungleFlipMove(start, move);
  if (after === start) throw new Error('flip jungle a1-a2 is not legal');
  describeOwnMove({
    name: 'Flip Jungle',
    room: 'jgf_own',
    load: async () => (await import('./live-jungle-flip.js')).bootstrapJungleFlipLiveRoom,
    seat: 'red',
    before: getJungleFlipPlayerView(start, 'red'),
    after: getJungleFlipPlayerView(after, 'red'),
    from: move.from,
    to: move.to,
    sent: move,
    waits: ['d4'],
  });
}

{
  // Red's ink is bound; a face-up red chariot beside an empty square, a
  // face-up black soldier, and face-down tiles still out.
  const start: BanqiGameState = {
    id: 'bnq_own',
    board: {
      a1: { color: 'red', role: 'chariot', faceDown: false },
      h4: { color: 'black', role: 'soldier', faceDown: false },
      d2: { color: 'black', role: 'general', faceDown: true },
      e3: { color: 'red', role: 'horse', faceDown: true },
    },
    status: { type: 'playing', turn: 'red' },
    ply: 2,
    firstColor: 'red',
    moveNumber: 2,
    noProgressClock: 0,
    repCounts: {},
    captures: [],
  };
  const move = { from: 'a1', to: 'a2' } as const;
  const after = applyBanqiMove(start, move);
  if (after === start) throw new Error('banqi a1-a2 is not legal');
  describeOwnMove({
    name: 'Banqi',
    room: 'bnq_own',
    load: async () => (await import('./live-banqi.js')).bootstrapBanqiLiveRoom,
    seat: 'red',
    before: getBanqiPlayerView(start, 'red'),
    after: getBanqiPlayerView(after, 'red'),
    from: move.from,
    to: move.to,
    sent: move,
    waits: ['d2'],
  });
}

{
  // A face-up red chariot with an empty point beside it, a face-up black
  // soldier, and covered tiles still out.
  const board: FFQBanqiState['board'] = Array.from({ length: 32 }, () => null);
  board[0] = { color: 'red', role: 'chariot', faceDown: false };
  board[31] = { color: 'black', role: 'soldier', faceDown: false };
  board[10] = { color: 'black', role: 'general', faceDown: true };
  board[20] = { color: 'red', role: 'horse', faceDown: true };
  const start: FFQBanqiState = {
    ...createInitialFFQBanqiState('ffq_own', 1),
    board,
    ply: 2,
    moveNumber: 2,
  };
  const move = getFFQBanqiLegalMoves(start).find((each) => each.from === 0 && !board[each.to]);
  if (!move) throw new Error('no quiet FFQ banqi move');
  describeOwnMove({
    name: 'FFQ banqi',
    room: 'ffq_own',
    load: async () => (await import('./live-ffq-banqi.js')).bootstrapFFQBanqiLiveRoom,
    seat: 'red',
    before: getFFQBanqiPlayerView(start, 'red'),
    after: getFFQBanqiPlayerView(applyFFQBanqiMove(start, move), 'red'),
    from: ffqBanqiSquare(move.from),
    to: ffqBanqiSquare(move.to),
    sent: move,
    waits: [ffqBanqiSquare(10)],
  });
}

{
  // Red's ink is bound; a face-up red chariot beside an empty point, a
  // face-up black soldier, and covered tiles still out.
  const start: ThreeKingdomsBanqiState = {
    id: 'tkb_own',
    board: {
      a1: { color: 'red', role: 'chariot', faceDown: false },
      i5: { color: 'black', role: 'soldier', faceDown: false },
      d3: { color: 'black', role: 'general', faceDown: true },
      f4: { color: 'red', role: 'horse', faceDown: true },
    },
    status: { type: 'playing', turn: 'red' },
    ply: 2,
    moveNumber: 2,
    firstColor: 'red',
    scores: { red: 0, black: 0 },
    noProgressClock: 0,
    captures: [],
    repCounts: {},
  };
  const move = { from: 'a1', to: 'a2' } as const;
  const after = applyThreeKingdomsBanqiMove(start, move);
  if (after === start) throw new Error('three kingdoms a1-a2 is not legal');
  describeOwnMove({
    name: 'Three Kingdoms banqi',
    room: 'tkb_own',
    load: async () =>
      (await import('./live-three-kingdoms-banqi.js')).bootstrapThreeKingdomsBanqiLiveRoom,
    seat: 'red',
    before: getThreeKingdomsBanqiPlayerView(start, 'red'),
    after: getThreeKingdomsBanqiPlayerView(after, 'red'),
    from: move.from,
    to: move.to,
    sent: move,
    waits: ['d3'],
  });
}

{
  const start = createInitialStandardXiangqiState('xq_own');
  const move = { from: 'a1', to: 'a2' } as const;
  const after = applyStandardXiangqiMove(start, move);
  if (after === start) throw new Error('xiangqi a1-a2 is not legal');
  describeOwnMove({
    name: 'Xiangqi',
    room: 'xq_own',
    load: async () => (await import('./live-xiangqi.js')).bootstrapXiangqiLiveRoom,
    seat: 'red',
    before: getStandardXiangqiPlayerView(start, 'red'),
    after: getStandardXiangqiPlayerView(after, 'red'),
    from: move.from,
    to: move.to,
    sent: move,
    second: ['i1', 'i2'],
  });
}

{
  // The generals start face up: the general's step is a face-up move. The
  // face-down chariot's first move reveals it, so it waits.
  const start = createInitialJieqiState('jq_own');
  const move = { from: 'e1', to: 'e2' } as const;
  const after = applyJieqiMove(start, move);
  if (after === start) throw new Error('jieqi e1-e2 is not legal');
  describeOwnMove({
    name: 'Jieqi',
    room: 'jq_own',
    load: async () => (await import('./live-jieqi.js')).bootstrapJieqiLiveRoom,
    seat: 'red',
    before: getJieqiPlayerView(start, 'red'),
    after: getJieqiPlayerView(after, 'red'),
    from: move.from,
    to: move.to,
    sent: move,
    waits: ['a1', 'a2'],
  });
}
