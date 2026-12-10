import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyGoRoomMove,
  canonicalGoRoomMove,
  createGoRoomState,
  type GoColor,
  type GoRoomMove,
  type GoRoomState,
  getGoPlayerView,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TenantSocketClientOptions,
  TenantSocketFrame,
} from './variant-tenant/socket-client.js';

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
        startPing: () => {},
        send: (payload: unknown) => {
          socket.sent.push(payload);
          return true;
        },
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

const ROOM = 'go_webtest';
// Point index: y * 9 + x, A1 = 0.
const E5 = 40;
const E6 = 49;
const B1 = 1;
const A2 = 9;

type Logged = { move: GoRoomMove; color: GoColor };

function play(
  points: readonly (number | 'pass')[],
  komi?: number,
): { state: GoRoomState; log: Logged[] } {
  let state = createGoRoomState(ROOM, komi);
  const log: Logged[] = [];
  for (const point of points) {
    const seat = state.go.turn;
    const move = canonicalGoRoomMove(
      state,
      point === 'pass' ? { type: 'pass' } : { type: 'place', point },
      seat,
    );
    if (!move) throw new Error(`refused ${point}`);
    state = applyGoRoomMove(state, move);
    log.push({ move, color: seat });
  }
  return { state, log };
}

async function mount(state: GoRoomState, log: readonly Logged[], seat: GoColor) {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', `/room/${ROOM}`);
  socket.sent = [];
  socket.options = null;
  vi.resetModules();
  const { bootstrapGoLiveRoom } = await import('./live-go.js');
  bootstrapGoLiveRoom();
  const options = socket.options as TenantSocketClientOptions | null;
  if (!options) throw new Error('no socket');
  options.applyHello({
    type: 'hello',
    seat,
    seats: { black: 'black-player', white: 'white-player' },
    state: getGoPlayerView(state, seat),
    events: [
      { type: 'room-created', roomId: ROOM, gameSpecId: 'go', at: 0 },
      ...log.map((entry, index) => ({
        type: 'move-played',
        color: entry.color,
        move: entry.move,
        at: index + 1,
        ply: index + 1,
      })),
    ],
    timeControl: { initialMs: 300_000, incrementMs: 5_000 },
    roomMode: 'pve',
    pveEngineId: 'go-bot-level-3',
  } as TenantSocketFrame);
  options.render();
  return options;
}

function phone(narrow: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn((media: string) => ({
      media,
      matches: media === '(max-width: 600px)' && narrow,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    })),
  );
}

const tap = (point: number) =>
  document
    .querySelector<SVGElement>(`[data-go-point="${point}"]`)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
const press = (selector: string) => document.querySelector<HTMLButtonElement>(selector)?.click();
const moves = () => socket.sent.filter((value) => (value as { type?: string }).type === 'move');
const controls = () => document.querySelector<HTMLElement>('[data-game-controls]');
const hoverStone = () => document.querySelector<SVGElement>('[data-go-hover]');
const pointer = (point: number, type: string, pointerType = 'mouse', buttons = 0) =>
  document
    .querySelector(`[data-go-point="${point}"]`)
    ?.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, buttons }));
const notice = () => document.querySelector<HTMLElement>('[data-go-forbidden-notice]');

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{}', { status: 404 })),
  );
  vi.stubEnv('VITE_GO_ENABLED', 'true');
  phone(false);
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Go live room', () => {
  it('places a stone with one tap on a wide screen, and passes', async () => {
    const { state, log } = play([]);
    await mount(state, log, 'black');
    // Pass is in the right column's game controls, in the draw slot: Go has
    // no draw, and the server takes no draw offer for it.
    const pass = controls()?.querySelector<HTMLButtonElement>('[data-go-pass]');
    expect(pass?.textContent).toBe('Pass');
    expect(pass?.disabled).toBe(false);
    expect(controls()?.querySelector('[data-game-action="draw"]')).toBeNull();
    expect(document.querySelector('.board-shell ~ *')?.textContent ?? '').not.toContain('Pass');
    tap(E5);
    expect(moves()).toEqual([{ type: 'move', to: 'E5' }]);
    press('[data-go-pass]');
    expect(moves().at(-1)).toEqual({ type: 'move', action: 'pass' });
  });

  it('places then confirms at phone width', async () => {
    phone(true);
    const { state, log } = play([]);
    await mount(state, log, 'black');
    tap(E5);
    expect(moves()).toEqual([]);
    // Cancel and Confirm take Pass's slot in the game controls.
    expect(controls()?.querySelector('[data-go-confirm]')).not.toBeNull();
    expect(controls()?.querySelector('[data-go-cancel]')).not.toBeNull();
    expect(controls()?.querySelector('[data-go-pass]')).toBeNull();
    press('[data-go-cancel]');
    expect(controls()?.querySelector('[data-go-pass]')).not.toBeNull();
    tap(E5);
    press('[data-go-confirm]');
    expect(moves()).toEqual([{ type: 'move', to: 'E5' }]);
  });

  it('previews a stone under a mouse on legal points only, on the mover turn', async () => {
    const { state, log } = play([E5]);
    await mount(state, log, 'white');
    const stone = hoverStone();
    expect(stone?.classList.contains('go-stone--white')).toBe(true);
    expect(stone?.getAttribute('visibility')).toBe('hidden');
    pointer(E6, 'pointermove');
    expect(stone?.getAttribute('visibility')).toBe('visible');
    const hit = document.querySelector(`[data-go-point="${E6}"]`);
    expect(Number(stone?.getAttribute('cx'))).toBe(Number(hit?.getAttribute('x')) + 16);
    pointer(E6, 'pointerleave');
    expect(stone?.getAttribute('visibility')).toBe('hidden');
    // A finger, a pressed button and an occupied point show nothing.
    for (const [point, kind, buttons] of [
      [E6, 'touch', 0],
      [E6, 'mouse', 1],
      [E5, 'mouse', 0],
    ] as const) {
      pointer(point, 'pointermove', kind, buttons);
      expect(stone?.getAttribute('visibility')).toBe('hidden');
    }
  });

  it('offers no hover stone off turn or in scoring', async () => {
    const offTurn = play([E5]);
    await mount(offTurn.state, offTurn.log, 'black');
    expect(hoverStone()).toBeNull();
    window.dispatchEvent(new Event('pagehide'));
    const scoring = play([E5, B1, 'pass', 'pass']);
    await mount(scoring.state, scoring.log, 'black');
    expect(hoverStone()).toBeNull();
  });

  it('narrows the board frame at phone width so points sit 41px apart at 390px', async () => {
    const viewBox = () => document.querySelector('svg.go-board')?.getAttribute('viewBox');
    phone(false);
    const wide = play([]);
    await mount(wide.state, wide.log, 'black');
    expect(viewBox()).toBe('0 0 324 324');
    document.body.innerHTML = '';
    phone(true);
    const narrow = play([]);
    await mount(narrow.state, narrow.log, 'black');
    expect(viewBox()).toBe('0 0 304 304');
    // 390px wide (the board fills the phone): 390 * 32 / 304.
    expect((390 * 32) / 304).toBeGreaterThanOrEqual(41);
  });

  it('names a suicide point in a bubble on the board and sends nothing', async () => {
    // White on B1 and A2 leaves black's A1 with no liberties.
    const { state, log } = play([E5, B1, E6, A2]);
    await mount(state, log, 'black');
    tap(0);
    expect(moves()).toEqual([]);
    const bubble = notice();
    expect(bubble?.textContent).toBe('That stone would have no liberties.');
    expect(bubble?.getAttribute('aria-live')).toBe('polite');
    expect(bubble?.closest('.board-stage')).not.toBeNull();
    expect(bubble?.closest('[data-board]')).toBeNull();
  });

  it('shows the server refusal as a bubble with its reason', async () => {
    const { state, log } = play([E5]);
    const options = await mount(state, log, 'white');
    options.onServerMessage?.({ type: 'go-forbidden', point: 'D5', reason: 'ko' });
    expect(notice()?.dataset.goForbiddenNotice).toBe('ko');
    expect(notice()?.textContent).toContain('Ko');
  });

  it('marks a group dead and accepts the score in the right-column panel', async () => {
    const { state, log } = play([E5, B1, 'pass', 'pass']);
    expect(state.go.phase).toBe('scoring');
    await mount(state, log, 'black');
    const panel = controls()?.querySelector<HTMLElement>('[data-go-scoring-panel]');
    expect(panel).not.toBeNull();
    // The panel replaces Pass and Resign while scoring.
    expect(controls()?.querySelector('[data-go-pass]')).toBeNull();
    expect(controls()?.querySelector('[data-game-action="resign"]')).toBeNull();
    expect(panel?.querySelector('h3')?.textContent).toBe('Mark dead stones');
    expect(panel?.textContent).toContain(
      'Tap a group to mark it dead. The site’s marking counts if a clock runs out, or if play resumes and both players pass again.',
    );
    // Totals first, komi already in White's, the working after it.
    const count = panel?.querySelector('[data-go-score]')?.textContent ?? '';
    const parts = /^Black (\d+), White (\d+(?:\.\d+)?) \((\d+) \+ 7 komi\)$/.exec(count);
    expect(parts, count).not.toBeNull();
    expect(Number(parts?.[2])).toBe(Number(parts?.[3]) + 7);
    expect(panel?.querySelector('.go-scoring-panel__komi')?.textContent).toBe(
      `(${parts?.[3]} + 7 komi)`,
    );
    expect(panel?.querySelector('[data-go-accept]')?.textContent).toBe('Accept score');
    expect(panel?.querySelector('[data-go-resume]')?.textContent).toBe('Resume play');
    expect(panel?.querySelector('[data-go-accepted]')).toBeNull();
    // Nothing about scoring under the board.
    expect(document.querySelector('.board-shell')?.parentElement?.textContent ?? '').not.toMatch(
      /Accept|Mark dead/,
    );
    tap(B1);
    expect(moves().at(-1)).toEqual({ type: 'move', action: 'toggle-dead', to: 'B1' });
    press('[data-go-accept]');
    // The accept names the marking on screen.
    expect(moves().at(-1)).toEqual({
      type: 'move',
      action: 'accept',
      dead: [...(state.scoring?.dead ?? [])],
    });
    press('[data-go-resume]');
    expect(moves().at(-1)).toEqual({ type: 'move', action: 'resume' });
  });

  // Planted: the other side switches the marking just as Accept is clicked.
  it('holds Accept for a moment after the other side changes the marking', async () => {
    let { state, log } = play([E5, B1, 'pass', 'pass']);
    const options = await mount(state, log, 'white');
    const accept = () => document.querySelector<HTMLButtonElement>('[data-go-accept]');
    expect(accept()?.disabled).toBe(false);
    vi.useFakeTimers();
    const toggle = (color: GoColor) => {
      const move = canonicalGoRoomMove(state, { type: 'toggle-dead', point: B1 }, color);
      if (!move) throw new Error('toggle refused');
      state = applyGoRoomMove(state, move);
      log = [...log, { move, color }];
      options.applyEvent({
        type: 'event-appended',
        seat: 'white',
        event: { type: 'move-played', color, move, at: log.length, ply: log.length },
        state: getGoPlayerView(state, 'white'),
      } as unknown as TenantSocketFrame);
      options.render();
    };
    toggle('black');
    expect(accept()?.disabled).toBe(true);
    const before = moves().length;
    press('[data-go-accept]');
    expect(moves().length).toBe(before);
    vi.advanceTimersByTime(1_000);
    expect(accept()?.disabled).toBe(false);
    // Your own change holds nothing.
    toggle('white');
    expect(accept()?.disabled).toBe(false);
    vi.useRealTimers();
  });

  it('says who accepted, and keeps the panel for one seat that has', async () => {
    let { state, log } = play([E5, B1, 'pass', 'pass']);
    const move = canonicalGoRoomMove(state, { type: 'accept' }, 'white');
    if (!move) throw new Error('accept refused');
    state = applyGoRoomMove(state, move);
    log = [...log, { move, color: 'white' }];
    await mount(state, log, 'black');
    expect(document.querySelector('[data-go-accepted]')?.textContent).toBe('White accepted.');
    window.dispatchEvent(new Event('pagehide'));
    await mount(state, log, 'white');
    expect(document.querySelector('[data-go-accepted]')?.textContent).toBe(
      'You accepted. Waiting for Black.',
    );
    expect(document.querySelector('[data-go-accept]')).toBeNull();
    expect(document.querySelector('[data-go-resume]')).not.toBeNull();
  });

  it('says who won on points once both accept', async () => {
    let { state, log } = play([E5, 'pass', 'pass']);
    for (const seat of ['black', 'white'] as const) {
      const move = canonicalGoRoomMove(state, { type: 'accept' }, seat);
      if (!move) throw new Error('accept refused');
      state = applyGoRoomMove(state, move);
      log = [...log, { move, color: seat }];
    }
    expect(state.status.type).toBe('finished');
    await mount(state, log, 'black');
    // The info card reads on one line, the totals muted after a middle dot; the
    // komi working is its hover text. Under the move list the result keeps its
    // second line, which a phone can read without a hover.
    const breakdown = 'Black wins by 74 points: Black 81, White 7 (0 + 7 komi)';
    expect(document.body.textContent).not.toContain(breakdown);
    const card = document.querySelector<HTMLElement>('.game-meta-card__status');
    expect(card?.textContent).toBe('Black wins by 74 · 81 to 7');
    expect(card?.querySelector('.game-meta-card__status-detail')?.textContent).toBe('· 81 to 7');
    expect(card?.title).toBe(breakdown);
    expect(document.querySelector('.game-result__detail')?.textContent).toBe(
      'Black 81, White 7 (0 + 7 komi)',
    );
    const summary = document.querySelector<HTMLElement>('.game-result__summary');
    expect(summary?.textContent).toBe('Black wins by 74 points');
    expect(summary?.title).toBe(breakdown);
    expect(document.querySelector('[data-go-pass]')).toBeNull();
    expect(document.querySelector('[data-go-scoring-panel]')).toBeNull();
  });

  it('reads a tie at komi 7 as a draw, with both totals and the komi working (jigo)', async () => {
    // Two walls: Black owns 44 points, White 37, so 44 to 37 + 7 is level.
    const walls: number[] = [];
    for (let y = 0; y < 9; y += 1) {
      const bend = y === 4 ? 1 : 0;
      walls.push(y * 9 + 4 - bend, y * 9 + 5 - bend);
    }
    let { state, log } = play([...walls, 'pass', 'pass']);
    for (const seat of ['black', 'white'] as const) {
      const move = canonicalGoRoomMove(state, { type: 'accept' }, seat);
      if (!move) throw new Error('accept refused');
      state = applyGoRoomMove(state, move);
      log = [...log, { move, color: seat }];
    }
    expect(state.status).toEqual({ type: 'finished', winner: null, reason: 'score' });
    await mount(state, log, 'black');
    const breakdown = 'Draw: Black 44, White 44 (37 + 7 komi)';
    const card = document.querySelector<HTMLElement>('.game-meta-card__status');
    expect(card?.textContent).toBe('Draw · 44 to 44');
    expect(card?.title).toBe(breakdown);
    expect(document.querySelector('.game-result__detail')?.textContent).toBe(
      'Black 44, White 44 (37 + 7 komi)',
    );
    const summary = document.querySelector<HTMLElement>('.game-result__summary');
    expect(summary?.textContent).toBe('Draw • Points');
    expect(summary?.title).toBe(breakdown);
  });

  it('keeps a room recorded at the old 7.5 komi counting at 7.5', async () => {
    let { state, log } = play([E5, 'pass', 'pass'], 7.5);
    for (const seat of ['black', 'white'] as const) {
      const move = canonicalGoRoomMove(state, { type: 'accept' }, seat);
      if (!move) throw new Error('accept refused');
      state = applyGoRoomMove(state, move);
      log = [...log, { move, color: seat }];
    }
    await mount(state, log, 'black');
    const card = document.querySelector<HTMLElement>('.game-meta-card__status');
    expect(card?.textContent).toBe('Black wins by 73.5 · 81 to 7.5');
    expect(card?.title).toBe('Black wins by 73.5 points: Black 81, White 7.5 (0 + 7.5 komi)');
  });

  // Phone, 390x844: the scoring panel takes a line of its own above the move
  // arrows, so its height reaches the board's phone budget and the room stays
  // one screen.
  it('hands the scoring panel height to the phone board budget', async () => {
    phone(true);
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height = this.matches('[data-go-scoring-panel]') ? 150 : 0;
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 390,
          bottom: height,
          width: 390,
          height,
        } as DOMRect;
      });
    try {
      const { state, log } = play([E5, B1, 'pass', 'pass']);
      await mount(state, log, 'black');
      const cluster = document.querySelector<HTMLElement>('.review-shell__cluster');
      expect(
        document.querySelector('[data-go-scoring-panel]')?.closest('.review-shell__cluster'),
      ).toBe(cluster);
      expect(cluster?.style.getPropertyValue('--go-panel-h')).toBe('150px');
    } finally {
      rect.mockRestore();
    }
    const css = readFileSync(resolve(__dirname, 'go-live.css'), 'utf-8');
    const phoneCss = css.slice(css.indexOf('@media (max-width: 600px)'));
    expect(phoneCss).toMatch(
      /\.review-shell__cluster\.live-review__cluster:has\(\.go-scoring-panel\) \{\s*--phone-room-extra: var\(--go-panel-h, 0px\);/,
    );
    // The budget that variable feeds.
    const room = readFileSync(resolve(__dirname, 'live-review.css'), 'utf-8');
    expect(room).toMatch(/--uni-board-h-budget: calc\([^;]*var\(--phone-room-extra, 0px\)/);
  });

  // The shared game table carried a hard-coded "Pieces still face-down" label
  // on its hidden-pool slot in every room, Go included. Go has no face-down
  // anything, so no state of its room may say so, in text or in an attribute.
  it('says nothing about face-down pieces in play, scoring or a finished game', async () => {
    const finished = (() => {
      let { state, log } = play([E5, 'pass', 'pass']);
      for (const seat of ['black', 'white'] as const) {
        const move = canonicalGoRoomMove(state, { type: 'accept' }, seat);
        if (!move) throw new Error('accept refused');
        state = applyGoRoomMove(state, move);
        log = [...log, { move, color: seat }];
      }
      return { state, log };
    })();
    for (const { state, log } of [play([E5, B1]), play([E5, B1, 'pass', 'pass']), finished]) {
      await mount(state, log, 'black');
      expect(document.body.innerHTML).not.toMatch(/face[- ]down|flip a tile|hidden pool/i);
      window.dispatchEvent(new Event('pagehide'));
    }
  });

  // The finished bot room offers the rematch, the review, a new bot game and,
  // as every room with a friend dialog does, a challenge to a friend.
  it('ends a bot game with Rematch, New game, the review and a friend challenge', async () => {
    let { state, log } = play([E5, 'pass', 'pass']);
    for (const seat of ['black', 'white'] as const) {
      const move = canonicalGoRoomMove(state, { type: 'accept' }, seat);
      if (!move) throw new Error('accept refused');
      state = applyGoRoomMove(state, move);
      log = [...log, { move, color: seat }];
    }
    await mount(state, log, 'black');
    const actions = document.querySelector<HTMLElement>('.postgame-actions');
    expect(actions).not.toBeNull();
    const labels = [...(actions?.children ?? [])].map((child) => child.textContent?.trim());
    expect(labels).toEqual(['Rematch', 'Review game', 'New game', 'Challenge a friend']);
    const hrefs = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toContain('/?play=computer&variant=go');
    // Review game opens the review; the replay's analyse link opens it on the
    // position the room shows, the last pass.
    expect(hrefs.filter((href) => href?.includes(ROOM)).sort()).toEqual([
      `/go/game/${ROOM}`,
      `/go/game/${ROOM}?ply=3`,
    ]);
    // The friend challenge opens the setup dialog's Play a friend on Go, the
    // invite-link room (go-setup.test.ts), on the coin flip.
    expect(hrefs.filter((href) => href?.includes('play=friend'))).toEqual([
      '/?play=friend&variant=go&side=random',
    ]);
  });
});

describe('Go live room: rules link', () => {
  const rulesLink = () =>
    document.querySelector<HTMLAnchorElement>('a.game-meta-card__variant-link');

  it('links the variant name to the admin-only rules page when Go is offered', async () => {
    const { state, log } = play([]);
    await mount(state, log, 'black');
    expect(rulesLink()?.getAttribute('href')).toBe('/rules/go');
  });

  it('leaves the variant name unlinked for a viewer Go is not offered to', async () => {
    vi.stubEnv('VITE_GO_ENABLED', 'false');
    const { state, log } = play([]);
    await mount(state, log, 'black');
    expect(document.querySelector('.game-meta-card__variant')).not.toBeNull();
    expect(rulesLink()).toBeNull();
    expect(document.querySelector('a[href="/rules/go"]')).toBeNull();
  });
});
