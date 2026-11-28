// The Duck Xiangqi postgame is the shared tree review (the Atomic and Fog
// Xiangqi surface), not the snapshot step-through page it replaced (until
// 2026-11-28): move tree, meta card with favorite, spectator chat, Share &
// export, the duck on every ply, and no engine panel (no eval API and no
// browser engine yet, #601).
import {
  applyDuckXiangqiTurn,
  createInitialDuckXiangqiState,
  type DuckXiangqiGameState,
  type DuckXiangqiTurn,
  getDuckXiangqiPlayerView,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type DuckXiangqiPostgameResponse,
  duckXiangqiPostgameApiUrl,
  mountDuckXiangqiPostgame,
} from './duck-xiangqi-postgame.js';
import { duckXiangqiTurnLabel } from './duck-xiangqi-turn-label.js';

const ROOM_ID = 'dkx_postgame';

// Two real turns through the kernel, so the fixture's per-ply snapshots carry
// the duck exactly as the server would send them.
const TURNS: DuckXiangqiTurn[] = [
  { from: 'a4', to: 'a5', duckTo: 'e5' },
  { from: 'a7', to: 'a6', duckTo: 'e6' },
];

describe('Duck Xiangqi postgame review', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: memoryStorage(),
    });
  });

  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mounted(): Promise<{ root: HTMLElement; fetchSpy: ReturnType<typeof vi.fn> }> {
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `/api/duck-xiangqi/games/${ROOM_ID}`) return jsonResponse(postgameFixture());
      if (url === `/api/chat/game/${ROOM_ID}`) return jsonResponse(chatFixture());
      if (url === `/api/games/${ROOM_ID}/favorite`)
        return jsonResponse({ authenticated: true, favorited: false });
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const root = document.createElement('div');
    root.dataset.favoriteGameId = ROOM_ID;
    document.body.append(root);
    mountDuckXiangqiPostgame(root, ROOM_ID);
    await flushPromises();
    return { root, fetchSpy };
  }

  it('builds the public postgame API URL', () => {
    expect(duckXiangqiPostgameApiUrl('dkx room')).toBe('/api/duck-xiangqi/games/dkx%20room');
  });

  it('writes a turn as from-to@duck, and a general capture as x…#', () => {
    expect(duckXiangqiTurnLabel({ from: 'a4', to: 'a5', duckTo: 'e5' })).toBe('a4-a5@e5');
    expect(duckXiangqiTurnLabel({ from: 'e3', to: 'e10', duckTo: null })).toBe('e3xe10#');
  });

  it('mounts the tree review with one board and the whole turn in the move tree', async () => {
    const { root, fetchSpy } = await mounted();

    expect(fetchSpy).toHaveBeenCalledWith(`/api/duck-xiangqi/games/${ROOM_ID}`);
    expect(root.querySelector('.site-nav')).not.toBeNull();
    expect(root.querySelector('.review-shell')).not.toBeNull();
    expect(root.querySelector('.duck-xiangqi-review')).not.toBeNull();
    // The old snapshot page's board host is gone.
    expect(root.querySelector('.duck-xiangqi-postgame__board')).toBeNull();
    expect(root.textContent).toContain('Black is victorious');

    // One perfect-information board, drawn by the duck board renderer.
    const boards = root.querySelectorAll('.dxq-postgame__board');
    expect(boards).toHaveLength(1);
    expect(boards[0]?.querySelector('svg.dkx-live-svg')).not.toBeNull();

    // The move tree writes the whole turn, duck half included.
    const moves = [...root.querySelectorAll('.move-tree__move')].map((el) => el.textContent);
    expect(moves).toHaveLength(2);
    expect(moves[0]).toContain('a4-a5@e5');
    expect(moves[1]).toContain('a7-a6@e6');
    // Seats are named at the board.
    expect(root.textContent).toContain('Red player');
    expect(root.textContent).toContain('Black player');
  });

  it('has no engine: no engine panel and no eval gauge', async () => {
    const { root, fetchSpy } = await mounted();
    expect(root.querySelector('.engine-panel')).toBeNull();
    expect(root.querySelector('.eval-gauge')).toBeNull();
    // No whole-game analysis request either.
    const urls = fetchSpy.mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.endsWith('/analysis'))).toBe(false);
  });

  it('keeps the meta card favorite and the spectator chat', async () => {
    const { root, fetchSpy } = await mounted();
    expect(fetchSpy).toHaveBeenCalledWith(`/api/chat/game/${ROOM_ID}`);
    expect(root.textContent).toContain('Spectator room');
    expect(root.textContent).toContain('hello from review');
    const favorite = root.querySelector<HTMLButtonElement>(
      '.game-meta-card > .game-favorite-action--compact',
    );
    expect(favorite?.getAttribute('aria-label')).toBe('Save game');
  });

  it('offers the embed code under Share & export, as the other variants do', async () => {
    const { root } = await mounted();
    const codes = [...root.querySelectorAll<HTMLTextAreaElement>('textarea')].map((el) => el.value);
    expect(codes.some((code) => code.includes('/embed/game/'))).toBe(true);
  });

  it('draws the duck on every ply, and nothing on ply 0 where it is off the board', async () => {
    const { root } = await mounted();
    const duckSquare = (): string | null =>
      root.querySelector('.dxq-postgame__board .dkx-duck')?.getAttribute('data-duck-square') ??
      null;

    // Mount lands on the last ply.
    expect(duckSquare()).toBe('e6');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(duckSquare()).toBe('e5');

    // Ply 0 is the start position: the duck has not been placed yet, so the
    // layer draws nothing rather than a stale square from the next ply.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(duckSquare()).toBeNull();
    expect(root.querySelector('svg.dkx-live-svg')).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(duckSquare()).toBe('e6');
  });
});

function postgameFixture(): DuckXiangqiPostgameResponse {
  const finalStatus = { type: 'finished', winner: 'black', reason: 'resignation' } as const;
  let state: DuckXiangqiGameState = createInitialDuckXiangqiState(ROOM_ID);
  const history = [{ ply: 0, view: getDuckXiangqiPlayerView(state, 'red') }];
  TURNS.forEach((turn, index) => {
    state = applyDuckXiangqiTurn(state, turn);
    history.push({ ply: index + 1, view: getDuckXiangqiPlayerView(state, 'red') });
  });
  const truth = {
    ...getDuckXiangqiPlayerView(state, 'red'),
    status: finalStatus,
  };
  return {
    game: {
      roomId: ROOM_ID,
      variant: 'duck-xiangqi',
      mode: 'pvp',
      result: 'black-wins',
      termination: 'resignation',
      plyCount: TURNS.length,
      startedAt: '2026-09-09T08:00:00.000Z',
      endedAt: '2026-09-09T08:05:00.000Z',
      rated: false,
      visibility: 'private',
      initialMs: 300000,
      incrementMs: 5000,
      players: [
        { color: 'red', name: 'Red player', rating: null, kind: 'guest' },
        { color: 'black', name: 'Black player', rating: null, kind: 'guest' },
      ],
    },
    state: {
      status: finalStatus,
      moveNumber: state.moveNumber,
      timeControl: { initialMs: 300000, incrementMs: 5000 },
    },
    timeline: TURNS.map((move, index) => ({
      type: 'move-played',
      at: 10 + index,
      color: index % 2 === 0 ? ('red' as const) : ('black' as const),
      move,
      ply: index + 1,
    })),
    view: truth,
    views: { truth },
    history: { truth: history },
  };
}

function chatFixture() {
  return {
    lines: [
      {
        id: 'chln_review_1',
        handle: 'viewer',
        text: 'hello from review',
        createdAt: '2026-09-09T08:06:00.000Z',
      },
    ],
    canPost: true,
    canReport: false,
    viewerHandle: 'viewer',
  };
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

async function flushPromises(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}
