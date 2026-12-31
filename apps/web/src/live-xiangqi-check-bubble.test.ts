// @vitest-environment happy-dom
// The board bubble that says why the check rule refuses a xiangqi move (#1468):
// the pure notice, the strings in every locale, then the real live client.
import {
  getStandardXiangqiPlayerView,
  type StandardXiangqiGameState,
  type XiangqiBoard,
} from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureLocaleCatalog, t } from './i18n/catalog.js';
import { EN_PLAY } from './i18n/catalogs/play.js';
import {
  xiangqiCheckNoticeForMove,
  xiangqiCheckNoticeForTap,
  xiangqiCheckNoticeKey,
} from './live-xiangqi-check-bubble.js';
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

// Red to move. The e3 horse is the only piece between the red general (e1) and
// the black chariot (e10): every horse move leaves the general in check. The a1
// horse is hobbled by its own cannons on a2 and b1, so it has no move at all.
// The cannons move freely.
const BOARD: XiangqiBoard = {
  e1: { color: 'red', role: 'general' },
  e3: { color: 'red', role: 'horse' },
  a1: { color: 'red', role: 'horse' },
  a2: { color: 'red', role: 'cannon' },
  b1: { color: 'red', role: 'cannon' },
  d10: { color: 'black', role: 'general' },
  e10: { color: 'black', role: 'chariot' },
};

function stateOf(board: XiangqiBoard): StandardXiangqiGameState {
  return {
    id: 'xq_check',
    board,
    status: { type: 'playing', turn: 'red' },
    moveNumber: 1,
    progressClock: 0,
    positionCounts: {},
  };
}

const VIEW = getStandardXiangqiPlayerView(stateOf(BOARD), 'red');

describe('xiangqi check notice', () => {
  it('a pinned piece gets the reason; a blocked-in piece and a free piece get none', () => {
    expect(xiangqiCheckNoticeForTap(VIEW, 'red', null, 'e3')).toEqual({
      square: 'e3',
      from: null,
      reason: 'exposes-general',
      scope: 'piece',
    });
    expect(xiangqiCheckNoticeForTap(VIEW, 'red', null, 'a1')).toBeNull();
    expect(xiangqiCheckNoticeForTap(VIEW, 'red', null, 'a2')).toBeNull();
  });

  it('a refused destination for the piece in hand points at that destination', () => {
    // The e3 horse in hand (as if dragged), dropped on d5.
    expect(xiangqiCheckNoticeForMove(VIEW, 'red', 'e3', 'd5')).toEqual({
      square: 'd5',
      from: 'e3',
      reason: 'exposes-general',
      scope: 'move',
    });
    // A legal move, an unreachable point and the same point say nothing.
    expect(xiangqiCheckNoticeForMove(VIEW, 'red', 'a2', 'a5')).toBeNull();
    expect(xiangqiCheckNoticeForMove(VIEW, 'red', 'a2', 'c5')).toBeNull();
    expect(xiangqiCheckNoticeForMove(VIEW, 'red', 'e3', 'e3')).toBeNull();
  });

  it('says nothing off turn, to a spectator, or about the other side’s piece', () => {
    const black = getStandardXiangqiPlayerView(stateOf(BOARD), 'black');
    expect(xiangqiCheckNoticeForTap(black, 'black', null, 'e10')).toBeNull();
    expect(xiangqiCheckNoticeForTap(VIEW, null, null, 'e3')).toBeNull();
    expect(xiangqiCheckNoticeForTap(VIEW, 'red', null, 'e10')).toBeNull();
  });

  it('every reason has its line in English, simplified and traditional Chinese', async () => {
    await Promise.all([ensureLocaleCatalog('zh-Hans'), ensureLocaleCatalog('zh-Hant')]);
    for (const scope of ['piece', 'move'] as const) {
      for (const reason of ['exposes-general', 'generals-facing', 'in-check'] as const) {
        const key = xiangqiCheckNoticeKey({ square: 'e3', from: null, reason, scope });
        const en = t(key, {}, 'en');
        expect(en).toBe(EN_PLAY[key]);
        expect(en).toMatch(/general/);
        expect(en).not.toMatch(/—|\bking\b|\bsquare\b/);
        expect(t(key, {}, 'zh-Hans')).toMatch(/将/);
        expect(t(key, {}, 'zh-Hant')).toMatch(/將/);
      }
    }
  });
});

// ── The live room ────────────────────────────────────────────────────────────

let client: TenantSocketClientOptions;

function snapshot(board: XiangqiBoard) {
  const view = getStandardXiangqiPlayerView(stateOf(board), 'red');
  client.applySnapshot({
    type: 'snapshot',
    seat: 'red',
    seats: { red: 'test-client', black: 'other-client' },
    roomMode: 'pvp',
    state: view,
    events: [{ type: 'room-created', roomId: view.id, at: 0 }],
  } as Parameters<TenantSocketClientOptions['applySnapshot']>[0]);
  client.render();
}
function tap(square: string) {
  document
    .querySelector<HTMLElement>(`.xiangqi-live-board [data-square="${square}"] rect`)!
    .dispatchEvent(new MouseEvent('click', { bubbles: true }));
}
function notice() {
  return document.querySelector<HTMLElement>('[data-xiangqi-check-notice]');
}

describe('live xiangqi check bubble', () => {
  beforeEach(async () => {
    window.localStorage?.clear();
    document.body.innerHTML = '<div id="app"></div>';
    window.history.replaceState(null, '', '/room/xq_check');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 404 })),
    );
    vi.resetModules();
    const { bootstrapXiangqiLiveRoom } = await import('./live-xiangqi.js');
    bootstrapXiangqiLiveRoom();
    client = socket.options!;
    socket.sent = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('a tap on the pinned horse shows why it cannot move, on the board, and never sends', () => {
    snapshot(BOARD);
    expect(notice()).toBeNull();
    tap('e3');
    const el = notice();
    expect(el?.textContent).toBe(EN_PLAY['live.checkRefusal.pieceExposes']);
    expect(el?.classList.contains('banqi-chase-bubble')).toBe(true);
    expect(el?.getAttribute('role')).toBe('status');
    // It sits in the board's own stage, not a side column.
    expect(el?.closest('.board-stage, .xiangqi-live-board')).not.toBeNull();
    expect(socket.sent.filter((m) => (m as { type: string }).type === 'move')).toEqual([]);
  });

  it('a blocked-in horse and a free cannon get no bubble', () => {
    snapshot(BOARD);
    tap('a1');
    expect(notice()).toBeNull();
    tap('a2');
    expect(notice()).toBeNull();
  });

  it('a pinned piece selected then a refused point: the bubble names the move', () => {
    // A chariot on the pin can slide along it, so it selects; stepping off the
    // file is refused.
    snapshot({ ...BOARD, e3: { color: 'red', role: 'chariot' } });
    tap('e3');
    expect(notice()).toBeNull();
    tap('d3');
    expect(notice()?.textContent).toBe(EN_PLAY['live.checkRefusal.moveExposes']);
  });

  it('goes at the next tap, or after its reading time', () => {
    vi.useFakeTimers();
    snapshot(BOARD);
    tap('e3');
    expect(notice()).not.toBeNull();
    tap('a2');
    expect(notice()).toBeNull();
    tap('e3');
    expect(notice()).not.toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(notice()).toBeNull();
  });
});
