// The Chinese checkers watch replay (#1232): a finished record replays to its
// final board, drawn by the Chinese checkers renderer (never the chess
// fallback), with fixed seats (first = Red, second = Blue) that turn over with
// the embed's flip. A record whose moves do not replay is refused.
import {
  applyChineseCheckersRoomMove,
  type ChineseCheckersMove,
  type ChineseCheckersSide,
  chineseCheckersKernelState,
  createChineseCheckersRoomState,
  formatChineseCheckersMove,
  getChineseCheckersLegalMoves,
  getChineseCheckersPlayerView,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountReplay, type ReplayHandle } from './replay.js';
import { mountShowcaseBoard } from './showcase-board.js';
import {
  type ChineseCheckersWatchPayload,
  chineseCheckersWatchPositions,
  mountChineseCheckersWatchReplay,
} from './watch-chinese-checkers-replay.js';

// The chess (chessground) showcase path, recorded: a Chinese checkers card must
// never reach it. The adapter imports only types from replay.js.
vi.mock('./replay.js', () => ({
  mountReplay: vi.fn(async () => ({ destroy() {}, plyCount: () => 0, jumpToPly() {} })),
}));

const BASE = 1_700_000_000_000;
const ROOM = 'ccp_watch';
const handles: ReplayHandle[] = [];

/** A game of `count` plies, each the first legal move, with the final board as a
 *  spectator sees it. */
function fixture(count = 4) {
  let state = createChineseCheckersRoomState(ROOM);
  const truth: ChineseCheckersWatchPayload['history']['truth'] = [{ ply: 0, at: BASE }];
  const timeline: ChineseCheckersWatchPayload['timeline'] = [];
  for (let ply = 1; ply <= count; ply += 1) {
    if (state.status.type !== 'playing') throw new Error('fixture ended early');
    const color = state.status.turn as ChineseCheckersSide;
    const [move] = getChineseCheckersLegalMoves(chineseCheckersKernelState(state));
    if (!move) throw new Error('no legal move');
    const next = applyChineseCheckersRoomMove(state, move);
    if (!next.ok) throw new Error(next.reason);
    state = next.state;
    const at = BASE + ply * 1_000;
    timeline.push({ type: 'move-played', at, color, move, ply });
    truth.push({ ply, at });
  }
  const payload: ChineseCheckersWatchPayload = {
    game: {
      roomId: ROOM,
      variant: 'chinese-checkers',
      mode: 'pvp',
      result: 'in-progress',
      termination: 'in-progress',
      plyCount: count,
      initialMs: null,
      incrementMs: null,
      rated: false,
      startedAt: new Date(BASE).toISOString(),
    },
    state: {},
    history: { truth },
    timeline,
  };
  const finalBoard = getChineseCheckersPlayerView(state, 'red', true).board;
  return { payload, finalBoard };
}

function finish(payload: ChineseCheckersWatchPayload, winner: ChineseCheckersSide) {
  payload.game.result = `${winner}-wins`;
  payload.game.termination = 'resignation';
  const loser = winner === 'red' ? 'blue' : 'red';
  payload.timeline.push({
    type: 'seat-resigned',
    at: payload.history.truth.at(-1)!.at + 1_000,
    color: loser,
  });
  return payload;
}

async function mount(
  payload: unknown,
  options: Parameters<typeof mountChineseCheckersWatchReplay>[2] = {},
) {
  const fetcher = vi.fn(async () => new Response(JSON.stringify(payload)));
  vi.stubGlobal('fetch', fetcher);
  const root = document.createElement('div');
  document.body.append(root);
  const handle = await mountChineseCheckersWatchReplay(root, ROOM, { autoplay: false, ...options });
  handles.push(handle);
  return { root, handle, fetcher };
}

/** Holes holding a marble of each side, as the board draws them. */
function drawn(root: HTMLElement) {
  const holes = (side: string) =>
    [...root.querySelectorAll<SVGElement>(`circle.cc-piece--${side}`)]
      .map((piece) => Number(piece.dataset.pieceHole))
      .sort((a, b) => a - b);
  return { red: holes('red'), blue: holes('blue') };
}

function holesOf(board: readonly (string | null)[]) {
  const holes = (side: string) =>
    board.flatMap((hole, index) => (hole === side ? [index] : [])).sort((a, b) => a - b);
  return { red: holes('red'), blue: holes('blue') };
}

const seatOrder = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('[data-seat]')].map((row) => row.dataset.seat);

describe('Chinese checkers watch replay', () => {
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.destroy();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('replays a finished game to its final board with the Chinese checkers renderer', async () => {
    const { payload, finalBoard } = fixture();
    const { root, handle, fetcher } = await mount(finish(payload, 'blue'), { followEnd: true });
    expect(fetcher).toHaveBeenCalledWith('/api/chinese-checkers/games/ccp_watch', {
      credentials: 'same-origin',
    });
    expect(handle.plyCount?.()).toBe(4);
    // followEnd opens on the final position, and it is the record's final board.
    expect(drawn(root)).toEqual(holesOf(finalBoard));
    expect(root.querySelector('svg.cc-board')).not.toBeNull();
    // Planted: the chess fallback (chessground) is never mounted for this game.
    expect(root.querySelector('.cg-wrap, cg-board, cg-container')).toBeNull();
    expect(handle.gameResult?.()).toBe('blue-wins');
    expect(handle.availablePovs?.()).toEqual(['truth']);
  });

  it('steps from the start position through every ply', async () => {
    const { payload } = fixture();
    const { root, handle } = await mount(payload);
    const start = getChineseCheckersPlayerView(createChineseCheckersRoomState(ROOM), 'red', true);
    expect(drawn(root)).toEqual(holesOf(start.board));
    const positions = chineseCheckersWatchPositions(payload)!;
    expect(positions.views).toHaveLength(5);
    for (let ply = 1; ply <= 4; ply += 1) {
      handle.jumpToPly?.(ply);
      expect(drawn(root)).toEqual(holesOf(positions.views[ply]!.board));
    }
    const moves = payload.timeline.map((event) => event.move as ChineseCheckersMove);
    expect(handle.moveEntries?.()).toEqual(
      moves.map((move, index) => ({ ply: index + 1, label: formatChineseCheckersMove(move) })),
    );
    expect(handle.playedMoves?.().map((entry) => entry.ply)).toEqual([1, 2, 3, 4]);
  });

  it('turns the board and its seat rows over with the flip', async () => {
    const { payload } = fixture();
    const plain = await mount(payload, { compact: true });
    expect(plain.handle.bottomSeat?.()).toBe('first');
    expect(seatOrder(plain.root)).toEqual(['second', 'first']);
    expect(plain.root.querySelector('svg.cc-board')?.getAttribute('data-flip')).toBe('false');
    const turned = await mount(payload, { compact: true, flipped: true });
    expect(turned.handle.bottomSeat?.()).toBe('second');
    expect(seatOrder(turned.root)).toEqual(['first', 'second']);
    expect(turned.root.querySelector('svg.cc-board')?.getAttribute('data-flip')).toBe('true');
    // Blue's point of view, flipped back, is Red's again.
    const back = await mount(payload, { compact: true, pov: 'black', flipped: true });
    expect(back.handle.bottomSeat?.()).toBe('first');
  });

  it('draws a showcase card (/games, correspondence inbox, TV) on its own board, not chess', async () => {
    const { payload, finalBoard } = fixture();
    const fetcher = vi.fn(async () => new Response(JSON.stringify(finish(payload, 'red'))));
    vi.stubGlobal('fetch', fetcher);
    const root = document.createElement('div');
    document.body.append(root);
    const handle = await mountShowcaseBoard(root, 'chinese-checkers', ROOM, {
      metadataByRoomId: {},
      namesByRoomId: {},
      autoplay: false,
      followEnd: true,
      pov: 'white',
      loaderForId: async () => [],
    });
    handles.push(handle);
    // Planted: the chess fallback is the default for any spec without a watch
    // renderer; this card must not reach it.
    expect(mountReplay).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledWith('/api/chinese-checkers/games/ccp_watch', {
      credentials: 'same-origin',
    });
    expect(root.querySelector('svg.cc-board')).not.toBeNull();
    expect(drawn(root)).toEqual(holesOf(finalBoard));
    expect(seatOrder(root)).toEqual(['second', 'first']);
  });

  it('refuses a record whose moves do not replay or do not match its plies', async () => {
    const { payload } = fixture(2);
    const illegal = structuredClone(payload);
    illegal.timeline[1]!.move = {
      ...illegal.timeline[1]!.move!,
      to: illegal.timeline[1]!.move!.from,
    };
    const short = structuredClone(payload);
    short.history.truth.pop();
    const wrongVariant = structuredClone(payload) as unknown as { game: { variant: string } };
    wrongVariant.game.variant = 'gomoku';
    for (const bad of [illegal, short, wrongVariant, null]) {
      expect(chineseCheckersWatchPositions(bad)).toBeNull();
    }
    const { root } = await mount(illegal);
    expect(root.querySelector('.watch-empty')).not.toBeNull();
    expect(root.querySelector('svg.cc-board')).toBeNull();
    expect(chineseCheckersWatchPositions(payload)).not.toBeNull();
  });
});
