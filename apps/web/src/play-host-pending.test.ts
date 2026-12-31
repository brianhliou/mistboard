import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirstMove } from './play/first-move-board.js';
import {
  clearPendingHostGame,
  FIRST_MOVE_TIMEOUT_MS,
  PENDING_HOST_GAME_MAX_AGE_MS,
  playFirstMove,
  readPendingHostGame,
  savePendingHostGame,
} from './play-host-pending.js';

type Options = {
  skipMoveConfirm?: boolean;
  applyHello(frame: unknown): void;
  applySnapshot(frame: unknown): void;
  onServerMessage(message: { type: string }): void;
  render(): void;
};
const socket = vi.hoisted(() => ({
  options: null as unknown,
  state: 'connecting',
  sent: [] as unknown[],
  closed: 0,
}));
vi.mock('./variant-tenant/socket-client.js', () => ({
  createTenantSocketClient: (options: unknown) => {
    socket.options = options;
    return {
      connect: () => {},
      close: () => {
        socket.closed += 1;
      },
      send: (move: unknown) => {
        socket.sent.push(move);
        return true;
      },
      connection: () => socket.state,
    };
  },
}));
const room = (): Options => socket.options as Options;

const KEY = 'mistboard.playHost.v1';
const MOVE: FirstMove = { type: 'move', from: 'h3', to: 'e3' };
const frame = (type: string, turn: string | null, status = 'playing', seat = 'red') => ({
  type,
  seat,
  state: { id: 'xq_1', status: { type: status, turn } },
});
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  Object.assign(socket, { options: null, state: 'connecting', sent: [], closed: 0 });
});
afterEach(() => {
  clearPendingHostGame();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the game asked for but not started', () => {
  it('is kept for this tab for half an hour', () => {
    savePendingHostGame({ gameSpecId: 'jieqi', side: 'first', move: MOVE });
    expect(readPendingHostGame()).toMatchObject({ gameSpecId: 'jieqi', side: 'first', move: MOVE });
    expect(Object.keys(JSON.parse(sessionStorage.getItem(KEY)!)).sort()).toEqual([
      'at',
      'gameSpecId',
      'move',
      'side',
    ]);
    vi.advanceTimersByTime(PENDING_HOST_GAME_MAX_AGE_MS + 1);
    expect(readPendingHostGame()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('is remembered by the page when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    savePendingHostGame({ gameSpecId: 'xiangqi', side: 'second', move: null });
    expect(readPendingHostGame()).toMatchObject({ gameSpecId: 'xiangqi', side: 'second' });
  });

  it.each([
    ['an unknown game', { gameSpecId: 'chess-but-wrong', side: 'first', move: null }],
    ['an unknown side', { gameSpecId: 'xiangqi', side: 'both', move: null }],
    ['something that is no move', { gameSpecId: 'xiangqi', side: 'first', move: { type: 'x' } }],
  ])('ignores %s', (_label, record) => {
    sessionStorage.setItem(KEY, JSON.stringify({ ...record, at: Date.now() }));
    expect(readPendingHostGame()).toBeNull();
  });

  it.each(['https://elsewhere.example/r', '//elsewhere.example', '/\\elsewhere.example'])(
    'never keeps an address off the site: %s',
    (url) => {
      sessionStorage.setItem(
        KEY,
        JSON.stringify({
          gameSpecId: 'xiangqi',
          side: 'first',
          move: MOVE,
          game: { roomId: 'r', url },
          at: Date.now(),
        }),
      );
      expect(readPendingHostGame()?.game).toBeUndefined();
    },
  );
});

describe('playing the move in the new game', () => {
  it('waits for the seat and the turn, sends it once, and is done when it is taken', async () => {
    const outcome = playFirstMove('xq_1', MOVE);
    expect(room().skipMoveConfirm).toBe(true);
    room().applySnapshot(frame('snapshot', 'red', 'waiting'));
    await flush();
    expect(socket.sent).toEqual([]);
    room().applyHello(frame('hello', 'red'));
    room().applySnapshot(frame('snapshot', 'red'));
    await flush();
    expect(socket.sent).toEqual([MOVE]);
    room().applySnapshot(frame('snapshot', 'black'));
    expect(await outcome).toBe('played');
    expect(socket.closed).toBe(1);
  });

  it('counts a game that already has the move as played', async () => {
    const outcome = playFirstMove('xq_1', MOVE);
    room().applyHello(frame('hello', 'black'));
    expect(await outcome).toBe('played');
    expect(socket.sent).toEqual([]);
  });

  it('sends it again after a reconnect that shows it never arrived', async () => {
    void playFirstMove('xq_1', MOVE);
    room().applyHello(frame('hello', 'red'));
    await flush();
    room().applyHello(frame('hello', 'red'));
    await flush();
    expect(socket.sent).toEqual([MOVE, MOVE]);
  });

  it('never sends one from a seat that is not the player’s', async () => {
    const outcome = playFirstMove('xq_1', MOVE);
    room().applyHello(frame('hello', 'red', 'playing', 'spectator'));
    await vi.advanceTimersByTimeAsync(FIRST_MOVE_TIMEOUT_MS);
    expect(await outcome).toBe('not-played');
    expect(socket.sent).toEqual([]);
  });

  it('gives up when it is refused, turned away or not answered', async () => {
    const refused = playFirstMove('xq_1', MOVE);
    room().onServerMessage({ type: 'move-rejected' });
    expect(await refused).toBe('not-played');

    const away = playFirstMove('xq_1', MOVE);
    socket.state = 'rejected';
    room().render();
    expect(await away).toBe('not-played');

    socket.state = 'connecting';
    const silent = playFirstMove('xq_1', MOVE);
    room().applyHello(frame('hello', 'red'));
    await vi.advanceTimersByTimeAsync(FIRST_MOVE_TIMEOUT_MS);
    expect(await silent).toBe('not-played');
  });
});
