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

function play(points: readonly (number | 'pass')[]): { state: GoRoomState; log: Logged[] } {
  let state = createGoRoomState(ROOM);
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
    expect(document.querySelector('[data-go-confirm]')).not.toBeNull();
    press('[data-go-confirm]');
    expect(moves()).toEqual([{ type: 'move', to: 'E5' }]);
  });

  it('narrows the board frame at phone width so points sit 40px apart at 390px', async () => {
    const viewBox = () => document.querySelector('svg.go-board')?.getAttribute('viewBox');
    phone(false);
    const wide = play([]);
    await mount(wide.state, wide.log, 'black');
    expect(viewBox()).toBe('0 0 344 344');
    document.body.innerHTML = '';
    phone(true);
    const narrow = play([]);
    await mount(narrow.state, narrow.log, 'black');
    expect(viewBox()).toBe('0 0 312 312');
    // 390px wide (the board fills the phone): 390 * 32 / 312.
    expect((390 * 32) / 312).toBeGreaterThanOrEqual(40);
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

  it('marks a group dead and accepts the count after two passes', async () => {
    const { state, log } = play([E5, B1, 'pass', 'pass']);
    expect(state.go.phase).toBe('scoring');
    await mount(state, log, 'black');
    expect(document.querySelector('[data-go-score]')?.textContent).toMatch(/^Black /);
    tap(B1);
    expect(moves().at(-1)).toEqual({ type: 'move', action: 'toggle-dead', to: 'B1' });
    press('[data-go-accept]');
    expect(moves().at(-1)).toEqual({ type: 'move', action: 'accept' });
    press('[data-go-resume]');
    expect(moves().at(-1)).toEqual({ type: 'move', action: 'resume' });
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
    expect(document.body.textContent).toContain('Black wins by 73.5 points');
    expect(document.querySelector('[data-go-pass]')).toBeNull();
  });

  // Phone, 390x844: the board block had a fixed height, so the controls under
  // it ran under the bottom seat line, which took the taps meant for Pass and
  // hid the scoring hint. Their height now reaches the phone budget as chrome.
  it('hands the controls height to the phone board budget', async () => {
    phone(true);
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const height = this.matches('[data-go-controls]') ? 98 : 0;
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
      const controls = document.querySelector<HTMLElement>('[data-go-controls]');
      expect(controls?.closest('.review-shell__cluster')).toBe(cluster);
      expect(cluster?.style.getPropertyValue('--go-controls-h')).toBe('98px');
    } finally {
      rect.mockRestore();
    }
    const css = readFileSync(resolve(__dirname, 'go-live.css'), 'utf-8');
    // At every width, not only on phones: on a desktop the scoring row (hint,
    // count, Accept count) fell below the first screen at 1280x800 while the
    // rule sat inside the phone media query.
    const phoneAt = css.indexOf('@media (max-width: 600px)');
    const phoneCss = css.slice(phoneAt);
    expect(css.slice(0, phoneAt)).toMatch(
      /\.live-route--go \.review-shell__cluster\.live-review__cluster \{\s*--uni-board-chrome-h: var\(--go-controls-h, 0px\);/,
    );
    expect(phoneCss).toMatch(/\.live-route--go \.go-controls button \{\s*min-height: 40px;/);
    // The budget that variable feeds: the board block grows by it, and the
    // board's height budget gives it up.
    const room = readFileSync(resolve(__dirname, 'live-review.css'), 'utf-8');
    expect(room).toContain(
      'height: calc(var(--phone-room-board-h) + var(--uni-board-chrome-h, 0px));',
    );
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

  // Go has no review page and no game between people: the finished room offers
  // the rematch and a new bot game, and nothing that leads back to this room or
  // to a two-player one.
  it('ends a bot game with Rematch and New game only', async () => {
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
    expect(labels).toHaveLength(2);
    expect(labels[1]).toBe('New game');
    expect(labels).not.toContain('Review game');
    expect(labels).not.toContain('Challenge a friend');
    const hrefs = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].map((a) =>
      a.getAttribute('href'),
    );
    expect(hrefs).toContain('/?play=computer&variant=go');
    expect(hrefs.filter((href) => href?.includes(ROOM))).toEqual([]);
    expect(hrefs.filter((href) => href?.includes('play=friend'))).toEqual([]);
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
