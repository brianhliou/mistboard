// The Go watch replay (#1231): a finished record replays to its final board,
// drawn by the Go renderer (never the chess fallback), with fixed seats (first =
// Black, second = White) whose rows turn over with the embed's flip. A record
// whose moves do not replay is refused, and a scored game shows its count.
import {
  createGoState,
  type GoMoveRecord,
  type GoState,
  playGoMove,
  resumeGoPlay,
} from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountReplay, type ReplayHandle } from './replay.js';
import { mountShowcaseBoard } from './showcase-board.js';
import { type GoWatchPayload, goWatchPositions, mountGoWatchReplay } from './watch-go-replay.js';

// The chess (chessground) showcase path, recorded: a Go card must never reach
// it. The adapter imports only types from replay.js.
vi.mock('./replay.js', () => ({
  mountReplay: vi.fn(async () => ({ destroy() {}, plyCount: () => 0, jumpToPly() {} })),
}));

const BASE = 1_700_000_000_000;
const ROOM = 'go_watch';
const handles: ReplayHandle[] = [];
const at = (x: number, y: number) => y * 9 + x;
type Step = number | 'pass';

// White's corner stone at (0, 0) is taken by Black's second stone: ply 3 captures.
const CAPTURE: Step[] = [at(1, 0), at(0, 0), at(0, 1), at(6, 6)];

/** A record of these steps, colours from the rules, resuming after two passes. */
function fixture(steps: Step[] = CAPTURE): { payload: GoWatchPayload; final: GoState } {
  let state = createGoState({ size: 9, komi: 7 });
  const moves: GoMoveRecord[] = [];
  for (const step of steps) {
    if (state.phase === 'scoring') {
      const resumed = resumeGoPlay(state);
      if (!resumed.ok) throw new Error('cannot resume');
      state = resumed.state;
    }
    const move: GoMoveRecord =
      step === 'pass'
        ? { type: 'pass', color: state.turn }
        : { type: 'place', color: state.turn, point: step };
    const next = playGoMove(state, move);
    if (!next.ok) throw new Error(`illegal ${step}`);
    state = next.state;
    moves.push(move);
  }
  const payload: GoWatchPayload = {
    game: {
      roomId: ROOM,
      variant: 'go',
      mode: 'pvp',
      result: 'in-progress',
      termination: 'in-progress',
      plyCount: moves.length,
      initialMs: null,
      incrementMs: null,
      rated: false,
      startedAt: new Date(BASE).toISOString(),
    },
    state: {},
    go: { size: 9, komi: 7, moves, dead: null, score: null },
    history: {
      truth: Array.from({ length: moves.length + 1 }, (_, ply) => ({
        ply,
        at: BASE + ply * 1_000,
      })),
    },
    timeline: moves.map((move, index) => ({
      type: 'move-played',
      at: BASE + (index + 1) * 1_000,
      color: move.color,
      ply: index + 1,
    })),
  };
  return { payload, final: state };
}

function finish(payload: GoWatchPayload, winner: 'black' | 'white', termination = 'resignation') {
  payload.game.result = `${winner}-wins`;
  payload.game.termination = termination;
  return payload;
}

async function mount(payload: unknown, options: Parameters<typeof mountGoWatchReplay>[2] = {}) {
  const fetcher = vi.fn(async () => new Response(JSON.stringify(payload)));
  vi.stubGlobal('fetch', fetcher);
  const root = document.createElement('div');
  document.body.append(root);
  const handle = await mountGoWatchReplay(root, ROOM, { autoplay: false, ...options });
  handles.push(handle);
  return { root, handle, fetcher };
}

const stones = (state: GoState) => ({
  black: state.board.filter((stone) => stone === 'black').length,
  white: state.board.filter((stone) => stone === 'white').length,
});
const drawn = (root: HTMLElement) => ({
  black: root.querySelectorAll('.go-stone--black').length,
  white: root.querySelectorAll('.go-stone--white').length,
});
const seatOrder = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('[data-seat]')].map((row) => row.dataset.seat);

describe('Go watch replay', () => {
  afterEach(() => {
    for (const handle of handles.splice(0)) handle.destroy();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('replays a finished game to its final board with the Go renderer', async () => {
    const { payload, final } = fixture();
    const { root, handle, fetcher } = await mount(finish(payload, 'black'), { followEnd: true });
    expect(fetcher).toHaveBeenCalledWith('/api/go/games/go_watch', { credentials: 'same-origin' });
    expect(handle.plyCount?.()).toBe(4);
    // The captured stone is off the board: two black, one white.
    expect(stones(final)).toEqual({ black: 2, white: 1 });
    expect(drawn(root)).toEqual(stones(final));
    expect(root.querySelector('svg.go-board')).not.toBeNull();
    // Planted: the chess fallback (chessground) is never mounted for this game.
    expect(root.querySelector('.cg-wrap, cg-board, cg-container')).toBeNull();
    expect(handle.gameResult?.()).toBe('black-wins');
    expect(handle.availablePovs?.()).toEqual(['truth']);
  });

  it('steps from the empty board through every ply, capture included', async () => {
    const { payload } = fixture();
    const { root, handle } = await mount(payload);
    expect(drawn(root)).toEqual({ black: 0, white: 0 });
    const positions = goWatchPositions(payload)!;
    expect(positions.captured).toEqual([0, 0, 0, 1, 0]);
    for (let ply = 1; ply <= 4; ply += 1) {
      handle.jumpToPly?.(ply);
      expect(drawn(root)).toEqual(stones(positions.states[ply]!));
    }
    expect(handle.moveEntries?.().map((entry) => entry.ply)).toEqual([1, 2, 3, 4]);
  });

  it("draws the embed's rings and verdict badge on the ply they belong to", async () => {
    const { root, handle } = await mount(fixture().payload);
    handle.setBoardOverlay?.((ply) => ({
      arrows: [],
      glyphs:
        ply === 1
          ? [{ square: 'B1', kind: 'glyph', text: '??', className: 'xq-marker--blunder' }]
          : [],
      ...(ply === 0
        ? {
            rings: [
              { square: 'B1', kind: 'played', judgment: 'blunder' },
              { square: 'E5', kind: 'best' },
            ],
          }
        : {}),
    }));
    const rings = () =>
      [...root.querySelectorAll('.go-ring')].map((el) => [
        el.getAttribute('class'),
        Number(el.getAttribute('data-go-ring')),
      ]);
    expect(rings()).toEqual([
      ['go-ring go-ring--played', at(1, 0)],
      ['go-ring go-ring--best', at(4, 4)],
    ]);
    handle.jumpToPly?.(1);
    expect(rings()).toEqual([]);
    expect(root.querySelector('.go-glyph .xq-marker--blunder')).not.toBeNull();
  });

  it('turns only the seat rows over with the flip', async () => {
    const { payload } = fixture();
    const plain = await mount(payload, { compact: true });
    expect(plain.handle.bottomSeat?.()).toBe('first');
    expect(seatOrder(plain.root)).toEqual(['second', 'first']);
    const turned = await mount(payload, { compact: true, flipped: true });
    expect(turned.handle.bottomSeat?.()).toBe('second');
    expect(seatOrder(turned.root)).toEqual(['first', 'second']);
    expect(turned.root.querySelector('svg.go-board')!.outerHTML).toBe(
      plain.root.querySelector('svg.go-board')!.outerHTML,
    );
  });

  it('replays a game resumed after two passes', () => {
    const { payload, final } = fixture([at(2, 2), at(6, 6), 'pass', 'pass', at(4, 4), 'pass']);
    const positions = goWatchPositions(payload);
    expect(positions?.states).toHaveLength(7);
    expect(positions!.states.at(-1)!.board).toEqual(final.board);
  });

  it('shows the agreed count on the final position of a scored game, and only there', async () => {
    const { payload } = fixture([at(2, 2), at(6, 6), 'pass', 'pass']);
    payload.go.dead = [at(6, 6)];
    payload.go.score = { margin: 74 };
    const { root, handle } = await mount(finish(payload, 'black', 'score'), { followEnd: true });
    expect(root.textContent).toContain('74');
    const scored = root.querySelector('svg.go-board')!.outerHTML;
    handle.jumpToPly?.(2);
    const before = root.querySelector('svg.go-board')!.outerHTML;
    expect(before).not.toContain('go-territory');
    expect(scored).toContain('go-territory');
    // Planted: the same final position with no count draws no territory.
    const resigned = fixture([at(2, 2), at(6, 6), 'pass', 'pass']).payload;
    const other = await mount(finish(resigned, 'black'), { followEnd: true });
    expect(other.root.querySelector('svg.go-board')!.outerHTML).not.toContain('go-territory');
  });

  it('refuses a record that is not a whole Go game', () => {
    const good = () => fixture().payload;
    expect(goWatchPositions(good())).not.toBeNull();
    const broken: Array<[string, (payload: GoWatchPayload) => void]> = [
      ['another variant', (p) => Object.assign(p.game, { variant: 'gomoku' })],
      ['a missing frame', (p) => p.history.truth.pop()],
      ['a wrong colour', (p) => Object.assign(p.go.moves[1]!, { color: 'black' })],
      ['an occupied point', (p) => Object.assign(p.go.moves[2]!, { point: at(1, 0) })],
      ['a size that is not played', (p) => Object.assign(p.go, { size: 4 })],
    ];
    for (const [name, spoil] of broken) {
      const payload = good();
      spoil(payload);
      expect(goWatchPositions(payload), name).toBeNull();
    }
    expect(goWatchPositions(null)).toBeNull();
  });

  it('draws a showcase card (/games, correspondence inbox, TV) on its own board, not chess', async () => {
    const { payload, final } = fixture();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(finish(payload, 'black')))),
    );
    const root = document.createElement('div');
    document.body.append(root);
    const handle = await mountShowcaseBoard(root, 'go', ROOM, {
      metadataByRoomId: {},
      namesByRoomId: {},
      pov: 'white',
      loaderForId: async () => [],
      autoplay: false,
      followEnd: true,
    });
    handles.push(handle);
    expect(drawn(root)).toEqual(stones(final));
    expect(mountReplay).not.toHaveBeenCalled();
  });
});
