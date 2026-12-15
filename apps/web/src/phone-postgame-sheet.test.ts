import type { PlayerView } from '@mistboard/game';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { track } from './analytics.js';
import { createGameTable } from './game-table.js';
import { readGuestBotLadderUnlocks } from './guest-bot-ladder.js';
import { renderRoomActions } from './live-room-actions.js';
import { liveState } from './live-state.js';
import { renderGameResult, renderPostGameActions } from './postgame-panel.js';
import { setResolvedSignedIn } from './signed-in-state.js';

vi.mock('./analytics.js', () => ({ track: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document.body.replaceChildren();
  liveState.state = null;
  liveState.seat = 'spectator';
  liveState.roomMode = 'pvp';
});

function room(width: number, mode: 'pve' | 'pvp' = 'pve', seated = true) {
  const media = new EventTarget() as MediaQueryList;
  Object.defineProperty(media, 'matches', { value: width <= 600, writable: true });
  vi.spyOn(window, 'matchMedia').mockReturnValue(media);
  const table = createGameTable();
  const cluster = document.createElement('div');
  cluster.className = 'live-review__cluster';
  cluster.append(table.el);
  document.body.replaceChildren(cluster);
  liveState.room = 'phone-postgame';
  liveState.roomMode = mode;
  liveState.seat = seated ? 'white' : 'spectator';
  liveState.events = [];
  liveState.state = {
    id: liveState.room,
    variant: 'dark-chess',
    board: {},
    visibleSquares: [],
    legalMoves: [],
    status: { type: 'finished', winner: 'white', reason: 'king-captured' },
    perspective: 'white',
    moveNumber: 4,
  } as PlayerView;
  const render = () => renderRoomActions(table.refs, { sendSocket: vi.fn(() => true) });
  renderGameResult(table.refs.actionSection, { score: '1-0', summary: 'White wins' });
  render();
  const sheet = () => cluster.querySelector<HTMLDialogElement>('.postgame-sheet');
  const trigger = () => cluster.querySelector<HTMLButtonElement>('.postgame-sheet-toggle');
  return { table, cluster, sheet, trigger, render, media };
}

describe('phone post-game sheet', () => {
  it.each([360, 390])('opens the result and every seated bot action at %ipx', (width) => {
    const { sheet, trigger } = room(width);
    expect(sheet()?.open).toBe(true);
    expect(sheet()?.textContent).toContain('White wins');
    expect(sheet()?.textContent).toContain('1-0');
    expect(
      [...sheet()!.querySelectorAll('.postgame-actions > *')].map((el) => el.textContent),
    ).toEqual(['Rematch', 'Review game', 'New game', 'Challenge a friend']);
    expect(trigger()?.hidden).toBe(false);
    expect(trigger()?.getAttribute('aria-expanded')).toBe('true');
  });

  it('stays dismissed across snapshots and reopens from the bar', () => {
    const { sheet, trigger, render } = room(390);
    sheet()?.querySelector<HTMLButtonElement>('.postgame-sheet__close')?.click();
    expect(sheet()?.open).toBe(false);
    render();
    expect(sheet()?.open).toBe(false);
    expect(trigger()?.getAttribute('aria-expanded')).toBe('false');
    trigger()?.click();
    expect(sheet()?.open).toBe(true);
  });

  it('keeps the PvP offer and its current controls in the sheet', () => {
    const { sheet, render } = room(360, 'pvp');
    expect(sheet()?.querySelector('.room-rematch')).not.toBeNull();
    expect(sheet()?.textContent).toContain('New opponent');
    render();
    expect(sheet()?.querySelectorAll('.room-rematch')).toHaveLength(1);
    expect(sheet()?.textContent).toContain('Challenge a friend');
  });

  it('uses the original review handler and analytics name after reopening', () => {
    const { sheet, trigger } = room(390);
    sheet()?.close();
    trigger()?.click();
    const review = sheet()?.querySelector<HTMLAnchorElement>('a[href="/game/phone-postgame"]');
    review?.addEventListener('click', (event) => event.preventDefault());
    review?.click();
    expect(track).toHaveBeenCalledWith('postgame_action', {
      action: 'review',
      variant: 'dark-chess',
      mode: 'pve',
    });
  });

  it('retains every action name and the rematch callback', () => {
    const { table, sheet } = room(390);
    const rematch = document.createElement('button');
    const onRematch = vi.fn();
    rematch.addEventListener('click', onRematch);
    renderPostGameActions(table.refs.roomActions, {
      variant: 'dark-chess',
      mode: 'pve',
      seated: true,
      rematch,
      reviewHref: '/game/test',
    });
    sheet()?.addEventListener('click', (event) => event.preventDefault());
    const actions = sheet()!.querySelectorAll<HTMLElement>('.postgame-actions > *');
    for (const [index, action] of [
      'rematch',
      'review',
      'new_opponent',
      'challenge_friend',
    ].entries()) {
      actions[index].click();
      expect(track).toHaveBeenLastCalledWith('postgame_action', {
        action,
        variant: 'dark-chess',
        mode: 'pve',
      });
    }
    expect(onRematch).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledTimes(4);
  });

  it('dismisses with a downward swipe or Escape, but ignores canceled and sideways drags', () => {
    const { sheet, trigger } = room(390);
    const header = sheet()!.querySelector<HTMLElement>('.postgame-sheet__header')!;
    header.setPointerCapture = vi.fn();
    const pointer = (type: string, x: number, y: number) =>
      header.dispatchEvent(
        new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y }),
      );
    pointer('pointerdown', 150, 200);
    pointer('pointerup', 250, 210);
    expect(sheet()?.open).toBe(true);
    pointer('pointerdown', 150, 200);
    pointer('pointercancel', 150, 280);
    pointer('pointerup', 150, 290);
    expect(sheet()?.open).toBe(true);
    pointer('pointerdown', 150, 200);
    pointer('pointerup', 150, 280);
    expect(sheet()?.open).toBe(false);
    trigger()?.click();
    sheet()?.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(sheet()?.open).toBe(false);
  });

  it('restores inline controls on desktop and preserves dismissal when returning to a phone', () => {
    const { table, sheet, media, trigger } = room(390);
    sheet()?.querySelector<HTMLButtonElement>('.postgame-sheet__close')?.click();
    Object.assign(media, { matches: false });
    media.dispatchEvent(new Event('change'));
    expect(table.refs.roomActions.querySelector(':scope > .postgame-actions')).not.toBeNull();
    expect(trigger()?.hidden).toBe(true);
    Object.assign(media, { matches: true });
    media.dispatchEvent(new Event('change'));
    expect(sheet()?.open).toBe(false);
    trigger()?.click();
    expect(sheet()?.open).toBe(true);
  });

  it('updates a late result and clears the sheet when play resumes', () => {
    const { table, sheet, render, trigger } = room(390);
    renderGameResult(table.refs.actionSection, { score: '½-½', summary: 'Draw' });
    expect(sheet()?.querySelector('.postgame-sheet__result')?.textContent).toBe('½-½Draw');
    liveState.state!.status = { type: 'playing', turn: 'white' };
    render();
    expect(sheet()).toBeNull();
    expect(trigger()).toBeNull();
    expect(table.refs.roomActions.dataset.postgameSheet).toBeUndefined();
  });

  it('leaves desktop actions inline and keeps the spectator review shortcut', () => {
    const desktop = room(1200);
    expect(desktop.sheet()?.open ?? false).toBe(false);
    expect(
      desktop.table.refs.roomActions.querySelector(':scope > .postgame-actions'),
    ).not.toBeNull();
    expect(desktop.trigger()?.hidden ?? true).toBe(true);
    const spectator = room(390, 'pve', false);
    expect(spectator.sheet()).toBeNull();
    expect(
      spectator.table.refs.roomActions.querySelector('.postgame-actions--solo'),
    ).not.toBeNull();
  });
});

// Decided 2026-12-07: the desktop right column stays exactly as on main; the
// bot-ladder banner, next-bot button and guest note ride only the phone sheet.
// A signed-in desktop win still runs the unlock check (it feeds the bell).
describe('bot ladder extras', () => {
  let roomSeq = 0;

  // These run in the control arm of the ladder step split (#1432), which the
  // test setup pins; postgame-panel.test.ts covers both arms.
  afterEach(() => {
    setResolvedSignedIn(undefined);
    liveState.pveEngineId = null;
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  function ladderRoom(width: number, signedIn: boolean) {
    setResolvedSignedIn(signedIn);
    window.sessionStorage.clear();
    const fetches: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        fetches.push(String(input));
        return new Response(JSON.stringify({ handle: 'misty', recorded: true, unlocked: [] }), {
          status: 200,
        });
      }),
    );
    const media = new EventTarget() as MediaQueryList;
    Object.defineProperty(media, 'matches', { value: width <= 600, writable: true });
    vi.spyOn(window, 'matchMedia').mockReturnValue(media);
    const table = createGameTable();
    const cluster = document.createElement('div');
    cluster.className = 'live-review__cluster';
    cluster.append(table.el);
    document.body.replaceChildren(cluster);
    roomSeq += 1;
    liveState.room = `ladder-room-${roomSeq}`;
    liveState.roomMode = 'pve';
    liveState.seat = 'white';
    liveState.events = [];
    // Dark chess runs in this (chess-stack) room and has a one-rung ladder.
    liveState.pveEngineId = 'python-v2-v1.6';
    liveState.state = {
      id: liveState.room,
      variant: 'dark-chess',
      board: {},
      visibleSquares: [],
      legalMoves: [],
      status: { type: 'finished', winner: 'white', reason: 'king-captured' },
      perspective: 'white',
      moveNumber: 20,
    } as PlayerView;
    renderGameResult(table.refs.actionSection, { score: '1-0', summary: 'White wins' });
    renderRoomActions(table.refs, { sendSocket: vi.fn(() => true) });
    return { table, cluster, fetches };
  }

  const actionNames = (root: ParentNode | null | undefined) =>
    [...(root?.querySelectorAll('.postgame-actions > *') ?? [])].map(
      (el) => el.className || el.textContent,
    );

  it('keeps the desktop column as on main and still checks a signed-in unlock', async () => {
    const { table, cluster, fetches } = ladderRoom(1200, true);
    const inline = table.refs.roomActions.querySelector(':scope > .postgame-actions');
    expect(inline).not.toBeNull();
    expect(inline?.querySelector('.postgame-actions__next-bot')).toBeNull();
    expect(cluster.querySelector('.postgame-bot-ladder, .postgame-actions__next-bot')).toBeNull();
    expect(cluster.textContent).not.toContain('Sign in to save');
    await vi.waitFor(() => expect(fetches).toContain(`/api/achievements/game/${liveState.room}`));
  });

  it('puts a next-bot challenge and the unlock banner in the phone sheet only', () => {
    function extras() {
      const banner = document.createElement('div');
      banner.className = 'postgame-bot-ladder';
      const next = document.createElement('button');
      next.className = 'postgame-actions__next-bot';
      next.textContent = 'Challenge Fairy-Stockfish Level 4';
      return { banner, next };
    }
    function render(width: number) {
      const media = new EventTarget() as MediaQueryList;
      Object.defineProperty(media, 'matches', { value: width <= 600, writable: true });
      vi.spyOn(window, 'matchMedia').mockReturnValue(media);
      const host = document.createElement('div');
      document.body.replaceChildren(host);
      const rematch = document.createElement('button');
      rematch.textContent = 'Rematch';
      const { banner, next } = extras();
      renderPostGameActions(host, {
        variant: 'xiangqi',
        mode: 'pve',
        seated: true,
        rematch,
        reviewHref: '/game/x',
        botLadderBanner: banner,
        nextBotChallenge: next,
        guestSignInNote: null,
      });
      return host;
    }
    const desktop = render(1200);
    const inline = actionNames(desktop.querySelector(':scope > .postgame-actions'));
    expect(inline[0]).toBe('postgame-actions__rematch');
    expect(inline).not.toContain('postgame-bot-ladder');
    expect(inline).not.toContain('postgame-actions__next-bot');
    expect(desktop.querySelector('.postgame-bot-ladder, .postgame-actions__next-bot')).toBeNull();

    const phone = render(390);
    const sheetActions = phone.querySelector('.postgame-sheet .postgame-actions');
    const names = actionNames(sheetActions);
    expect(names.slice(0, 3)).toEqual([
      'postgame-bot-ladder',
      'postgame-actions__rematch',
      'postgame-actions__next-bot',
    ]);
  });

  it('records a guest win for the session and shows the sign-in note on phone only', () => {
    const desktop = ladderRoom(1200, false);
    expect(desktop.cluster.textContent).not.toContain('Sign in to save');
    expect(readGuestBotLadderUnlocks()).toEqual([
      expect.objectContaining({ gameSpecId: 'dark-chess', rungIndex: 0, seen: false }),
    ]);
    // Signed out: no account fetch for the unlock.
    expect(desktop.fetches.filter((url) => url.startsWith('/api/achievements'))).toEqual([]);

    const phone = ladderRoom(390, false);
    const sheet = phone.cluster.querySelector('.postgame-sheet');
    expect(sheet?.textContent).toContain('Sign in to save your bot ladder progress');
  });
});
