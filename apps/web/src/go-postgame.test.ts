import { GO_SPEC_ID } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finishedSeatScores } from './current-games-model.js';
import { writeDisplayPreference } from './display-preferences.js';
import type { FeaturedGame } from './game-display.js';
import type { GoPostgameResponse } from './go-postgame.js';
import { profileResultTone } from './profile-ui.js';

function memoryStorage(): void {
  const store = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
}

// The start position each review's tree adapter was built from, so a test can
// read the komi the review counts at.
const adapterRoots = vi.hoisted(() => [] as unknown[]);
vi.mock('./review/go-tree-adapter.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./review/go-tree-adapter.js')>();
  return {
    ...actual,
    makeGoTreeAdapter: (...args: Parameters<typeof actual.makeGoTreeAdapter>) => {
      adapterRoots.push(args[0]);
      return actual.makeGoTreeAdapter(...args);
    },
  };
});

const ROOM = 'go_review';
const E5 = 40;
const D5 = 39;
const C3 = 20; // points count from A1

// E5, D5, then both pass. Scored, D5 is the dead stone both players accepted.
function fixture(ending: 'score' | 'resignation'): GoPostgameResponse {
  const scored = ending === 'score';
  const moves: GoPostgameResponse['go']['moves'] = scored
    ? [
        { type: 'place', point: E5, color: 'black' },
        { type: 'place', point: D5, color: 'white' },
        { type: 'pass', color: 'black' },
        { type: 'pass', color: 'white' },
      ]
    : [
        { type: 'place', point: E5, color: 'black' },
        { type: 'place', point: D5, color: 'white' },
      ];
  return {
    game: {
      roomId: ROOM,
      variant: 'go',
      mode: 'pve',
      result: 'black-wins',
      termination: scored ? 'points' : 'resignation',
      plyCount: moves.length,
      rated: false,
      initialMs: null,
      incrementMs: null,
      players: [
        { color: 'black', name: 'Alice' },
        { color: 'white', name: 'Go Bot Level 3' },
      ],
    },
    state: { status: { type: 'finished' }, moveNumber: moves.length + 1 },
    go: {
      size: 9,
      komi: 7.5,
      moves,
      reason: ending,
      winner: 'black',
      dead: scored ? [D5] : null,
      score: scored
        ? { black: 81, white: 0, neutral: 0, komi: 7.5, winner: 'black', margin: 73.5 }
        : null,
    },
    history: {
      truth: Array.from({ length: moves.length + 1 }, (_, ply) => ({ ply, at: 1000 + ply * 1000 })),
    },
    timeline: moves.map((move, index) => ({
      type: 'move-played',
      at: 2000 + index * 1000,
      color: move.color,
      move,
      ply: index + 1,
    })),
  };
}

beforeEach(() => {
  memoryStorage();
  vi.stubEnv('VITE_GO_ENABLED', 'false');
  window.history.replaceState(null, '', `/go/game/${ROOM}`);
  document.body.innerHTML = '<div id="app"></div>';
});

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function mount(
  payload: unknown,
  admin: boolean,
  status = 200,
  analysis?: unknown,
  handle = 'reader',
) {
  vi.resetModules();
  const { setResolvedAdmin, setResolvedSignedIn } = await import('./signed-in-state.js');
  setResolvedAdmin(admin);
  setResolvedSignedIn(true);
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/auth/me')
      return Response.json({ user: { handle, accountRole: admin ? 'admin' : 'user' } });
    if (url.endsWith('/analysis'))
      return analysis ? Response.json(analysis) : new Response(null, { status: 204 });
    return Response.json(url === `/api/go/games/${ROOM}` ? payload : {}, {
      status: url === `/api/go/games/${ROOM}` ? status : 404,
    });
  });
  vi.stubGlobal('fetch', fetchSpy);
  const { currentLocale } = await import('./i18n/locale.js');
  const { ensureLocaleCatalog } = await import('./i18n/catalog.js');
  await ensureLocaleCatalog(currentLocale());
  const { webVariantTenants } = await import('./variant-tenant/registry.js');
  const tenant = webVariantTenants().find((entry) => entry.gameRouteBase === '/go/game')!;
  const root = document.querySelector<HTMLDivElement>('#app')!;
  await tenant.mountPostgame!(root, ROOM);
  return { root, fetchSpy };
}

const toEnd = () =>
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));

describe('Go postgame review', () => {
  it('a visitor who is not an admin sees a missing game and the page asks for nothing', async () => {
    const { root, fetchSpy } = await mount(fixture('score'), false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(root.querySelector('h1')?.textContent).toBe('Game not found');
    expect(root.querySelector('[data-go-point]')).toBeNull();
  });

  it('a server 404 reads the same as a missing game', async () => {
    const { root } = await mount({ error: 'not_found' }, true, 404);
    expect(root.querySelector('h1')?.textContent).toBe('Game not found');
  });

  it("a scored game ends on the room's count and the dead stones both players accepted", async () => {
    const { root, fetchSpy } = await mount(fixture('score'), true);
    expect(fetchSpy).toHaveBeenCalledWith(`/api/go/games/${ROOM}`);
    // One line in the info card: the winner phrase, then the totals muted after
    // a middle dot; the komi working is the line's hover text, not inline.
    const status = root.querySelector<HTMLElement>('.game-meta-card__status');
    expect(status?.textContent).toBe('Black wins by 73.5 · 81 to 7.5');
    expect(status?.querySelector('.game-meta-card__status-detail')?.textContent).toBe(
      '· 81 to 7.5',
    );
    expect(status?.title).toBe('Black wins by 73.5 points: Black 81, White 7.5 (0 + 7.5 komi)');
    expect(root.textContent).not.toContain('komi');
    toEnd();
    const dead = [...root.querySelectorAll('[data-go-dead]')].map((el) =>
      Number(el.getAttribute('data-go-dead')),
    );
    expect(dead).toEqual([D5]);
    expect(root.querySelectorAll('.go-territory--black').length).toBeGreaterThan(0);
    expect(root.querySelector('.go-territory--white')).toBeNull();
  });

  it('a game recorded at the old 7.5 komi reviews at 7.5, and a new one at 7', async () => {
    adapterRoots.length = 0;
    await mount(fixture('score'), true);
    expect((adapterRoots.at(-1) as { rules: { komi: number } }).rules.komi).toBe(7.5);
    window.dispatchEvent(new Event('pagehide'));
    document.body.innerHTML = '<div id="app"></div>';
    const current = fixture('score');
    current.go.komi = 7;
    await mount(current, true);
    expect((adapterRoots.at(-1) as { rules: { komi: number } }).rules.komi).toBe(7);
  });

  it('a tie at komi 7 reads as a draw, with both totals and the komi working (jigo)', async () => {
    const tie = fixture('score');
    tie.game.result = 'draw';
    tie.go.komi = 7;
    tie.go.winner = null;
    tie.go.score = { black: 44, white: 37, neutral: 0, komi: 7, winner: null, margin: 0 };
    const { root } = await mount(tie, true);
    const status = root.querySelector<HTMLElement>('.game-meta-card__status');
    expect(status?.textContent).toBe('Draw · 44 to 44');
    expect(status?.querySelector('.game-meta-card__status-detail')?.textContent).toBe('· 44 to 44');
    expect(status?.title).toBe('Draw: Black 44, White 44 (37 + 7 komi)');
  });

  it("White's total leads when White wins, komi already in it", async () => {
    const { currentLocale } = await import('./i18n/locale.js');
    const { ensureLocaleCatalog } = await import('./i18n/catalog.js');
    await ensureLocaleCatalog(currentLocale());
    const { goCardResult } = await import('./go-result.js');
    expect(goCardResult('white', { black: 25, white: 56, komi: 7.5, margin: 38.5 })).toEqual({
      line: 'White wins by 38.5',
      detail: '63.5 to 25',
      title: 'White wins by 38.5 points: Black 25, White 63.5 (56 + 7.5 komi)',
    });
    expect(goCardResult(null, { black: 41, white: 34, komi: 7, margin: 0 })).toEqual({
      line: 'Draw',
      detail: '41 to 41',
      title: 'Draw: Black 41, White 41 (34 + 7 komi)',
    });
  });

  it('a resigned game shows the recorded result and no count', async () => {
    const { root } = await mount(fixture('resignation'), true);
    expect(root.textContent).not.toContain('points');
    const status = root.querySelector<HTMLElement>('.game-meta-card__status');
    expect(status?.querySelector('.game-meta-card__status-detail')).toBeNull();
    expect(status?.hasAttribute('title')).toBe(false);
    toEnd();
    expect(root.querySelector('[data-go-stone="40"]')).not.toBeNull();
    expect(root.querySelector('[data-go-dead]')).toBeNull();
    expect(root.querySelector('[data-go-territory]')).toBeNull();
  });

  it('Share & export offers the SGF, the JSON and the board image, and no embed', async () => {
    const { root } = await mount(fixture('resignation'), true);
    const downloads = [...root.querySelectorAll<HTMLAnchorElement>('.review-share__download')];
    expect(downloads.map((link) => link.getAttribute('href'))).toEqual([
      `/api/games/${ROOM}/export.sgf`,
      `/api/games/${ROOM}/export.json`,
      expect.stringMatching(new RegExp(`^/og/game/${ROOM}\\.png\\?v=\\d+$`)),
    ]);
    expect(downloads[0]?.getAttribute('download')).toBe(`mistboard-${ROOM}.sgf`);
    // The embed would serve the game outside the admin gate while Go is hidden.
    const fields = [...root.querySelectorAll<HTMLTextAreaElement>('textarea')];
    expect(fields.some((field) => field.value.includes('<iframe'))).toBe(false);
  });

  // A finished game becomes a study chapter: "Add to study", then "New study",
  // posts a private Go study whose mainline is the record, rooted at the
  // game's own komi, with a scored game's dead stones as the `dead` tag.
  it('turns the game into a Go study from the review menu', async () => {
    const { root, fetchSpy } = await mount(fixture('score'), true);
    const item = [...root.querySelectorAll<HTMLButtonElement>('.move-nav-menu__item')].find(
      (button) => button.textContent?.trim() === 'Add to study',
    );
    expect(item).toBeDefined();
    item!.click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[data-add-to-study]')!;
    dialog.querySelector<HTMLButtonElement>('.add-to-study__row--new')!.click();
    await vi.waitFor(() =>
      expect(fetchSpy.mock.calls.some(([input]) => String(input) === '/api/studies')).toBe(true),
    );
    const post = fetchSpy.mock.calls.find(([input]) => String(input) === '/api/studies');
    const body = JSON.parse(String(((post as unknown[])[1] as RequestInit).body)) as {
      name: string;
      visibility: string;
      chapter: {
        variant: string;
        tags?: Record<string, string>;
        root: { version: number; rootFen?: string; root: { children: unknown[] } };
      };
    };
    expect(body.name).toBe('Alice vs Go Bot Level 3');
    expect(body.visibility).toBe('private');
    expect(body.chapter.variant).toBe(GO_SPEC_ID);
    expect(body.chapter.root.version).toBe(1);
    expect(body.chapter.root.rootFen).toBe('9/9/9/9/9/9/9/9/9 b 0 0,0 7.5');
    expect(body.chapter.tags).toEqual({ dead: 'D5' });
    type Node = { uci?: string; children: Node[] };
    const mainline: string[] = [];
    for (let node = body.chapter.root.root.children[0] as Node | undefined; node; ) {
      mainline.push(node.uci ?? '');
      node = node.children[0];
    }
    expect(mainline).toEqual(['E5', 'D5', 'pass', 'pass']);
    dialog.close();
  });

  it('a resigned game goes to a study with no dead stones', async () => {
    const { root, fetchSpy } = await mount(fixture('resignation'), true);
    [...root.querySelectorAll<HTMLButtonElement>('.move-nav-menu__item')]
      .find((button) => button.textContent?.trim() === 'Add to study')!
      .click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[data-add-to-study]')!;
    dialog.querySelector<HTMLButtonElement>('.add-to-study__row--new')!.click();
    await vi.waitFor(() =>
      expect(fetchSpy.mock.calls.some(([input]) => String(input) === '/api/studies')).toBe(true),
    );
    const post = fetchSpy.mock.calls.find(([input]) => String(input) === '/api/studies');
    const body = JSON.parse(String(((post as unknown[])[1] as RequestInit).body)) as {
      chapter: { tags?: unknown };
    };
    expect(body.chapter.tags).toBeUndefined();
    dialog.close();
  });

  it('a payload whose moves and snapshots disagree is refused', async () => {
    const broken = fixture('score');
    broken.history.truth.pop();
    const { root } = await mount(broken, true);
    expect(root.querySelector('[data-go-point]')).toBeNull();
    expect(root.querySelector('h1')?.textContent).toBe('Postgame unavailable');
  });

  it('the review board follows the Coordinates setting, A to J without I', async () => {
    const { root } = await mount(fixture('score'), true);
    const labels = () =>
      [...root.querySelectorAll('.go-coordinate')].map((el) => el.textContent).join('');
    writeDisplayPreference('boardCoordinates', true);
    expect(labels()).toBe('A1B2C3D4E5F6G7H8J9');
    writeDisplayPreference('boardCoordinates', false);
    expect(labels()).toBe('');
  });

  it('offers the browser engine switched off, and starts it only when the reader does', async () => {
    const workers: string[] = [];
    vi.stubGlobal(
      'Worker',
      class {
        onmessage = null;
        onerror = null;
        constructor(url: string | URL) {
          workers.push(String(url));
        }
        postMessage(): void {}
        addEventListener(): void {}
        removeEventListener(): void {}
        terminate(): void {}
      },
    );
    const { root, fetchSpy } = await mount(fixture('resignation'), true);
    const toggle = root.querySelector<HTMLButtonElement>('.engine-panel__switch');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    const gets = () => fetchSpy.mock.calls.map(([input]) => String(input));
    // Nothing of the engine is fetched or started for a reader who only looks.
    expect(workers).toEqual([]);
    expect(gets().some((url) => /katago|\.bin|\.wasm/.test(url))).toBe(false);
    // The server analysis is still one press away.
    await vi.waitFor(() => expect(root.textContent).toContain('Request computer analysis'));
    toggle!.click();
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    await vi.waitFor(() => expect(workers.length).toBeGreaterThan(0));
    // Remembered, on the same key as the analysis board.
    expect(window.localStorage.getItem('mistboard.review.go.localEngine')).toBe('on');
  });

  it("rings the engine's better point on the position a judged move was played from", async () => {
    // White's D5 (ply 2) throws the game away; the analysis preferred C3.
    const analysis = {
      engineId: 'katago',
      depth: 25,
      plies: [
        { ply: 0, cp: 0, mate: null, best: 'E5' },
        { ply: 1, cp: 0, mate: null, best: 'C3', pv: ['C3', 'G7'] },
        { ply: 2, cp: 2000, mate: null, best: 'pass' },
        { ply: 3, cp: 2000, mate: null, best: 'pass' },
        { ply: 4, cp: 2000, mate: null, best: null },
      ],
    };
    const { root } = await mount(fixture('score'), true, 200, analysis);
    await vi.waitFor(
      () => expect(root.querySelector('.review-move-list__eval')?.textContent).toBeTruthy(),
      { timeout: 2000 },
    );
    const ringAt = () =>
      [...root.querySelectorAll('.go-ring--best')].map((el) =>
        Number(el.getAttribute('data-go-ring')),
      );
    const goTo = (san: string) =>
      [...root.querySelectorAll<HTMLElement>('.review-move-list__san')]
        .find((el) => el.textContent?.startsWith(san))
        ?.click();
    const playedAt = () =>
      [...root.querySelectorAll('.go-ring--played')].map((el) => [
        Number(el.getAttribute('data-go-ring')),
        el.getAttribute('stroke'),
      ]);
    goTo('E5');
    expect(ringAt()).toEqual([C3]);
    // Under it, D5 itself, in the blunder's colour.
    expect(playedAt()).toEqual([[D5, '#e5222c']]);
    // The judged move's own position carries its badge, not the ring.
    goTo('D5');
    expect(ringAt()).toEqual([]);
    expect(playedAt()).toEqual([]);
    expect(root.querySelector('.go-glyph')).not.toBeNull();
    // The engine's line hangs off E5 as a branch: C3 G7, clickable and playable.
    const sans = [...root.querySelectorAll('.review-move-list__san')].map((el) => el.textContent);
    expect(sans).toEqual(['E5', 'D5', 'C3', 'G7', 'pass', 'pass']);
    goTo('C3');
    const stones = [...root.querySelectorAll('[data-go-stone]')].map((el) =>
      Number(el.getAttribute('data-go-stone')),
    );
    expect(stones.sort((a, b) => a - b)).toEqual([C3, E5]);
  });

  // White's D5 gave the game away.
  const JUDGED = {
    engineId: 'katago-go-analysis@3+test',
    depth: 0,
    plies: [
      { ply: 0, cp: 0, mate: null, best: 'E5', scoreLead: 0 },
      { ply: 1, cp: 0, mate: null, best: 'C3', scoreLead: 0 },
      { ply: 2, cp: 700, mate: null, best: 'C3', scoreLead: 12 },
    ],
  };

  it.each([
    ['bob', "Review White's mistakes"],
    ['reader', "Review Black's mistakes"],
  ])('opens Learn for %s on the right side', async (handle, label) => {
    const payload = fixture('resignation');
    payload.game.players = [
      { color: 'black', name: 'Alice', kind: 'account', handle: 'alice' },
      { color: 'white', name: 'Bob', kind: 'account', handle: 'bob' },
    ];
    const { root } = await mount(payload, true, 200, JUDGED, handle);
    await vi.waitFor(() =>
      expect(root.querySelector('.analysis-summary__learn')?.textContent).toBe(label),
    );
  });
});

describe('a drawn Go game in the lists (#1231)', () => {
  it('a profile row reads a draw for either seat, and a finished list gives each seat ½', () => {
    for (const playerColor of ['black', 'white'] as const) {
      const row = { variant: GO_SPEC_ID, result: 'draw', playerColor } as unknown as FeaturedGame;
      expect(profileResultTone(row)).toBe('draw');
    }
    expect([...finishedSeatScores('draw', 'black', 'white')]).toEqual([
      ['black', '½'],
      ['white', '½'],
    ]);
  });
});
