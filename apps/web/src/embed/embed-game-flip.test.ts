// "Flip the board" on a game embed (#1258): the card owns the item, and every
// embeddable variant's board receives it. The renderers are recorded here, so
// the per-variant test proves the wiring from the card through the tenant
// registry and each variant's own watch module; the tests at the bottom prove
// the shared compact renderer actually turns the board over.
import { GAME_SPECS } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { embedRendererKindForVariant } from '../showcase-dispatch.js';
import type {
  mountTenantWatchReplay as MountTenantWatchReplay,
  TenantWatchAdapter,
  WatchPostgameMeta,
} from '../watch-tenant-replay.js';
import { mountEmbedGame } from './embed-game-page.js';

type Mount = {
  path: 'tenant' | 'gomoku' | 'chinese-checkers' | 'go' | 'chess';
  variant?: string;
  options: Record<string, unknown>;
};
const mounts: Mount[] = [];
/** Each in-place turn a tenant board was asked for. */
const turns: boolean[] = [];

/** A recorded renderer. `inPlace` boards turn over through setFlipped, the
 *  way the shared tenant renderer does; the others only take `flipped` (or an
 *  orientation) at mount. */
function stubHandle(
  options: Record<string, unknown>,
  bottomFlipped: () => boolean,
  inPlace = false,
) {
  let turned = false;
  return {
    destroy() {},
    moveEntries: () => [],
    plyCount: () => 2,
    jumpToPly() {},
    loadGame: async () => {},
    bottomSeat: () => (bottomFlipped() !== turned ? 'second' : 'first'),
    ...(inPlace
      ? {
          setFlipped: (flipped: boolean) => {
            turned = flipped;
            turns.push(flipped);
          },
        }
      : {}),
    options,
  };
}

vi.mock('../watch-tenant-replay.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../watch-tenant-replay.js')>();
  return {
    ...actual,
    mountTenantWatchReplay: async (
      _root: HTMLElement,
      _roomId: string,
      options: Record<string, unknown>,
      adapter: { variant: string },
    ) => {
      mounts.push({ path: 'tenant', variant: adapter.variant, options });
      return stubHandle(options, () => options.flipped === true, true);
    },
  };
});
vi.mock('../watch-gomoku-replay.js', () => ({
  mountGomokuWatchReplay: async (
    _root: HTMLElement,
    _id: string,
    options: Record<string, unknown>,
  ) => {
    mounts.push({ path: 'gomoku', options });
    return stubHandle(options, () => options.flipped === true);
  },
}));
vi.mock('../watch-chinese-checkers-replay.js', () => ({
  mountChineseCheckersWatchReplay: async (
    _root: HTMLElement,
    _id: string,
    options: Record<string, unknown>,
  ) => {
    mounts.push({ path: 'chinese-checkers', options });
    return stubHandle(options, () => options.flipped === true);
  },
}));
vi.mock('../watch-go-replay.js', () => ({
  mountGoWatchReplay: async (_root: HTMLElement, _id: string, options: Record<string, unknown>) => {
    mounts.push({ path: 'go', options });
    return stubHandle(options, () => options.flipped === true);
  },
}));
vi.mock('../replay.js', () => ({
  mountReplay: async (_root: HTMLElement, _id: string, options: Record<string, unknown>) => {
    mounts.push({ path: 'chess', options });
    return stubHandle(options, () => options.orientation === 'black');
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  mounts.length = 0;
  turns.length = 0;
  document.body.innerHTML = '';
});

/** Every variant a game embed draws: the launched specs with an embed renderer,
 *  and the legacy fog rows. */
const EMBEDDABLE = [
  ...GAME_SPECS.filter(
    (spec) => spec.runtimeStatus === 'live' && embedRendererKindForVariant(spec.id) !== null,
  ).map((spec) => spec.id),
  'fog',
];

/** Boards drawn one way up by design; their cards offer no flip (decided
 *  2026-11-29). Kept apart from embedBoardFlips so the test checks it. */
const FIXED_BOARDS = new Set(['banqi', 'three-kingdoms-banqi', 'jungle-flip', 'gomoku', 'go']);

function flipItem(root: HTMLElement): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>('.embed-card-menu-item')].find(
    (item) => item.textContent === 'Flip board',
  );
}

const seatOrder = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('.embed-card-seat')].map((s) => s.dataset.seat);

describe('Flip the board on every game embed', () => {
  it('covers the launched variants', () => {
    // A sanity floor, so an empty filter cannot pass every test below.
    expect(EMBEDDABLE.length).toBeGreaterThan(8);
    expect(EMBEDDABLE).toContain('xiangqi');
    expect(EMBEDDABLE).toContain('gomoku');
    expect(EMBEDDABLE).toContain('chinese-checkers');
    expect(EMBEDDABLE).toContain('go');
  });

  it.each(EMBEDDABLE)('%s: the card menu flips the board and its seat rows', async (variant) => {
    vi.stubGlobal('fetch', async () => ({
      ok: true,
      status: 200,
      json: async () => ({ game: { roomId: 'r1', variant, result: 'red-wins' }, events: [] }),
    }));
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedGame(root, { roomId: 'r1' });
    expect(mounts, variant).toHaveLength(1);
    const first = mounts[0]!;
    const before = seatOrder(root);
    expect(before.at(-1)).toBe('first');
    const item = flipItem(root);
    if (FIXED_BOARDS.has(variant)) {
      expect(item, `${variant}: a fixed board offers "Flip board"`).toBeUndefined();
      return;
    }
    expect(item, `${variant}: no "Flip board" item in the card menu`).toBeDefined();
    if (first.path === 'tenant') {
      // Turned over in place: no second mount (each mount fetches the game).
      expect(first.options.flipped).toBe(false);
      item!.click();
      expect(turns).toEqual([true]);
      expect(seatOrder(root)).toEqual([...before].reverse());
      flipItem(root)!.click();
      expect(turns).toEqual([true, false]);
      expect(seatOrder(root)).toEqual(before);
      expect(mounts).toHaveLength(1);
      return;
    }
    item!.click();
    await vi.waitFor(() => expect(mounts).toHaveLength(2));
    const flipped = mounts[1]!;
    expect(flipped.path).toBe(first.path);
    if (flipped.path === 'chess') {
      expect(first.options.orientation).toBe('white');
      expect(flipped.options.orientation).toBe('black');
    } else {
      // Chinese checkers remounts with a flipped flag (#1232).
      expect(first.options.flipped).toBe(false);
      expect(flipped.options.flipped).toBe(true);
    }
    await vi.waitFor(() => expect(seatOrder(root)).toEqual([...before].reverse()));
    // And back.
    flipItem(root)!.click();
    await vi.waitFor(() => expect(mounts).toHaveLength(3));
    await vi.waitFor(() => expect(seatOrder(root)).toEqual(before));
  });

  it('turns a tenant board over without refetching or rebuilding the card', async () => {
    const fetched: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      fetched.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ game: { roomId: 'r1', variant: 'duck-xiangqi', result: 'red-wins' } }),
      };
    });
    const root = document.createElement('div');
    document.body.append(root);
    await mountEmbedGame(root, { roomId: 'r1' });
    const board = root.querySelector('.embed-board');
    const sheet = root.querySelector('.embed-card-moves')?.firstElementChild;
    const calls = fetched.length;
    expect(board).not.toBeNull();
    expect(sheet).toBeTruthy();
    flipItem(root)!.click();
    // Synchronous: the board is never left empty while a fetch runs.
    expect(seatOrder(root).at(-1)).toBe('second');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mounts).toHaveLength(1);
    expect(fetched).toHaveLength(calls);
    expect(root.querySelector('.embed-board')).toBe(board);
    expect(root.querySelector('.embed-card-moves')?.firstElementChild).toBe(sheet);
  });
});

type View = { ply: number };
type Postgame = WatchPostgameMeta & { history: View[] };

describe('the shared compact renderer turns the board over', () => {
  async function mount(options: { pov?: 'white' | 'truth' | 'black'; flipped?: boolean }) {
    const { mountTenantWatchReplay } = await vi.importActual<{
      mountTenantWatchReplay: typeof MountTenantWatchReplay;
    }>('../watch-tenant-replay.js');
    const drawn: Array<{ orientation: string; key: string }> = [];
    let loads = 0;
    const postgame: Postgame = {
      game: {
        mode: 'pvp',
        result: 'red-wins',
        termination: 'resignation',
        plyCount: 1,
        rated: false,
        initialMs: null,
        incrementMs: null,
      },
      state: {},
      history: [{ ply: 0 }, { ply: 1 }],
    };
    // A fog-shaped game: each seat's own pane and the truth.
    const adapter: TenantWatchAdapter<Postgame, View, 'red' | 'truth' | 'black'> = {
      variant: 'dark-xiangqi',
      installStyles: () => {},
      loadPostgame: async () => {
        loads += 1;
        return { ok: true, postgame };
      },
      maxPly: (game) => game.game.plyCount,
      viewEntries: () => [
        { key: 'red', label: 'Red' },
        { key: 'truth', label: 'Truth' },
        { key: 'black', label: 'Black' },
      ],
      viewAtPly: (game, _key, ply) => game.history[ply] ?? null,
      paneKind: (key) => (key === 'red' ? 'white' : key),
      renderBoard: (view, orientation, key) => {
        drawn.push({ orientation, key });
        return `<svg data-ply="${view.ply}"></svg>`;
      },
      fillCaptures: () => {},
    };
    const root = document.createElement('div');
    const handle = await mountTenantWatchReplay(
      root,
      'room-a',
      { autoplay: false, compact: true, ...options },
      adapter,
    );
    return { handle, root, loads: () => loads, last: () => drawn.at(-1) };
  }

  it.each(['white', 'black'] as const)(
    "keeps %s's fogged view and only turns the board",
    async (pov) => {
      const plain = await mount({ pov });
      const turned = await mount({ pov, flipped: true });
      const key = pov === 'white' ? 'red' : 'black';
      expect(plain.last()).toEqual({ key, orientation: pov === 'white' ? 'red' : 'black' });
      // The view is the same seat's (no more and no less is shown); the board
      // is drawn from the other side and the seat rows follow.
      expect(turned.last()).toEqual({ key, orientation: pov === 'white' ? 'black' : 'red' });
      expect(turned.handle.bottomSeat?.()).not.toBe(plain.handle.bottomSeat?.());
      plain.handle.destroy();
      turned.handle.destroy();
    },
  );

  it('turns over in place: same view and ply, seat rows swapped, nothing reloaded', async () => {
    const board = await mount({ pov: 'white' });
    board.handle.jumpToPly?.(1);
    const layout = board.root.querySelector('.replay-layout');
    const seats = () =>
      [...(layout?.children ?? [])].flatMap((el) =>
        el instanceof HTMLElement && el.dataset.seat ? [el.dataset.seat] : [],
      );
    const pane = board.root.querySelector('.replay-layout > :not([data-seat])');
    expect(seats()).toEqual(['second', 'first']);
    expect(board.handle.bottomSeat?.()).toBe('first');
    board.handle.setFlipped?.(true);
    expect(board.last()).toEqual({ key: 'red', orientation: 'black' });
    expect(board.handle.bottomSeat?.()).toBe('second');
    expect(seats()).toEqual(['first', 'second']);
    expect(board.root.querySelector('svg')?.dataset.ply).toBe('1');
    expect(board.root.querySelector('.replay-layout > :not([data-seat])')).toBe(pane);
    board.handle.setFlipped?.(false);
    expect(board.last()).toEqual({ key: 'red', orientation: 'red' });
    expect(seats()).toEqual(['second', 'first']);
    expect(board.loads()).toBe(1);
    board.handle.destroy();
  });
});
