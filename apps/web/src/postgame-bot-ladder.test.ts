import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadAppI18nDomains } from './i18n/catalog.js';
import { lastFinishedGame } from './last-finished-game.js';
import { createPostGameBotLadderController } from './postgame-bot-ladder.js';
import { setResolvedSignedIn } from './signed-in-state.js';

beforeAll(async () => {
  await loadAppI18nDomains();
});

describe('postgame bot-ladder congratulations and next-level nudge', () => {
  afterEach(() => {
    setResolvedSignedIn(undefined);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows nothing on losses, draws, spectators, PvP, EvE, or off-ladder bots', () => {
    setResolvedSignedIn(false);
    const controller = createPostGameBotLadderController();
    const base = {
      roomId: 'xq_1',
      variant: 'xiangqi',
      mode: 'pve',
      seated: true,
      playerWon: true,
      engineId: 'fairy-stockfish-xiangqi-level-4',
      buildChallengeBody: (engineId: string) => ({ mode: 'pve', gameSpecId: 'xiangqi', engineId }),
      postRoom: vi.fn(async () => new Response('{"url":"/room/xq_next"}', { status: 201 })),
      onChange: vi.fn(),
    };

    for (const overrides of [
      { playerWon: false },
      { seated: false },
      { mode: 'pvp' },
      { mode: 'eve' },
      { engineId: 'fairy-stockfish-xiangqi-worst' },
      { variant: 'atomic-xiangqi', engineId: 'fairy-stockfish-atomic-level-1' },
    ]) {
      const result = controller.build({ ...base, ...overrides });
      expect(result).toEqual({ banner: null, nextBotButton: null, guestSignInNote: null });
    }
  });

  it('offers one-click next bot challenge and guest sign-in prompt for signed-out winners without calling the API', async () => {
    setResolvedSignedIn(false);
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const assignSpy = vi.fn();
    vi.stubGlobal('location', {
      ...window.location,
      pathname: '/room/xq_guest_win',
      search: '',
      hash: '',
      assign: assignSpy,
    });

    const postedBodies: Record<string, unknown>[] = [];
    const controller = createPostGameBotLadderController();
    const result = controller.build({
      roomId: 'xq_guest_win',
      variant: 'xiangqi',
      mode: 'pve',
      seated: true,
      playerWon: true,
      engineId: 'fairy-stockfish-xiangqi-level-4',
      buildChallengeBody: (nextEngineId) => ({
        mode: 'pve',
        gameSpecId: 'xiangqi',
        preferredColor: 'black',
        engineId: nextEngineId,
      }),
      postRoom: async (body) => {
        postedBodies.push(body);
        return new Response(JSON.stringify({ url: '/room/xq_level_5' }), { status: 201 });
      },
      onChange: vi.fn(),
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.banner).toBeNull();
    expect(result.nextBotButton?.textContent).toBe('Challenge Fairy-Stockfish Level 5 →');
    expect(result.nextBotButton?.dataset.nextEngineId).toBe('fairy-stockfish-xiangqi-level-5');
    expect(result.guestSignInNote?.textContent).toBe('Sign in to save your bot ladder progress');
    expect(result.guestSignInNote?.querySelector('a')?.getAttribute('href')).toBe(
      '/account?tab=login&referrer=%2Froom%2Fxq_guest_win',
    );

    result.nextBotButton?.click();
    await vi.waitFor(() => expect(assignSpy).toHaveBeenCalledWith('/room/xq_level_5'));
    expect(postedBodies).toEqual([
      {
        mode: 'pve',
        gameSpecId: 'xiangqi',
        preferredColor: 'black',
        engineId: 'fairy-stockfish-xiangqi-level-5',
      },
    ]);
  });

  it('a win after taking a move back offers the next bot and claims no level', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const result = createPostGameBotLadderController().build({
      roomId: 'xq_undo_win',
      variant: 'xiangqi',
      mode: 'pve',
      seated: true,
      playerWon: true,
      engineId: 'fairy-stockfish-xiangqi-level-4',
      usedUndo: true,
      buildChallengeBody: () => null,
      postRoom: async () => new Response('{}'),
      onChange: vi.fn(),
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.banner).toBeNull();
    expect(result.guestSignInNote).toBeNull();
    expect(result.nextBotButton?.textContent).toBe('Challenge Fairy-Stockfish Level 5 →');
  });

  it('shows celebratory unlock banner for signed-in winners and refreshes notifications', async () => {
    setResolvedSignedIn(true);
    const fetchedUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchedUrls.push(String(url));
        if (String(url) === '/api/achievements/game/xq_signed_win') {
          return new Response(
            JSON.stringify({
              handle: 'river_horse',
              recorded: true,
              unlocked: [{ id: 'bot-ladder-xiangqi:4', awardedAt: '2026-12-07T12:00:00.000Z' }],
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const onChange = vi.fn();
    const controller = createPostGameBotLadderController();
    const input = {
      roomId: 'xq_signed_win',
      variant: 'xiangqi',
      mode: 'pve',
      seated: true,
      playerWon: true,
      engineId: 'fairy-stockfish-xiangqi-level-4',
      buildChallengeBody: (nextEngineId: string) => ({
        mode: 'pve',
        gameSpecId: 'xiangqi',
        engineId: nextEngineId,
      }),
      postRoom: vi.fn(async () => new Response('{}', { status: 201 })),
      onChange,
    };

    const initial = controller.build(input);
    expect(initial.banner).toBeNull();
    expect(initial.guestSignInNote).toBeNull();
    expect(initial.nextBotButton?.textContent).toBe('Challenge Fairy-Stockfish Level 5 →');

    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    const updated = controller.build(input);
    expect(updated.banner?.dataset.metal).toBe('silver');
    expect(updated.banner?.textContent).toContain('Xiangqi Bot Ladder: Level 4 cleared');
    const link = updated.banner?.querySelector<HTMLAnchorElement>('.postgame-ladder-banner__link');
    expect(link?.textContent).toBe('View achievements');
    expect(link?.getAttribute('href')).toBe('/@/river_horse/achievements');
    expect(fetchedUrls).toContain('/api/achievements/game/xq_signed_win');
  });

  it('retries briefly when recordGameEnd has not committed yet and renders mastered banner at top rung', async () => {
    vi.useFakeTimers();
    setResolvedSignedIn(true);
    let calls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url) === '/api/achievements/game/xq_pikafish_win') {
          calls += 1;
          return new Response(
            JSON.stringify(
              calls === 1
                ? { handle: 'river_horse', recorded: false, unlocked: [] }
                : {
                    handle: 'river_horse',
                    recorded: true,
                    unlocked: [
                      { id: 'bot-ladder-xiangqi:9', awardedAt: '2026-12-07T12:00:00.000Z' },
                    ],
                  },
            ),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 200 });
      }),
    );

    const onChange = vi.fn();
    const controller = createPostGameBotLadderController();
    const input = {
      roomId: 'xq_pikafish_win',
      variant: 'xiangqi',
      mode: 'pve',
      seated: true,
      playerWon: true,
      engineId: 'pikafish-xiangqi-level-8',
      buildChallengeBody: () => null,
      postRoom: vi.fn(async () => new Response('{}', { status: 201 })),
      onChange,
    };

    const first = controller.build(input);
    expect(first.nextBotButton).toBeNull();
    expect(first.banner).toBeNull();

    await vi.advanceTimersByTimeAsync(300);
    expect(onChange).toHaveBeenCalled();

    const second = controller.build(input);
    expect(second.banner?.dataset.metal).toBe('platinum');
    expect(second.banner?.dataset.mastered).toBe('true');
    expect(second.banner?.textContent).toContain('Xiangqi Bot Ladder mastered!');
    controller.reset();
  });

  it('records a seated finished game for the homepage Next level (#1450), never a spectator one', () => {
    setResolvedSignedIn(false);
    const values = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
    });
    const controller = createPostGameBotLadderController();
    const base = {
      roomId: 'xq_tc',
      variant: 'xiangqi',
      mode: 'pve',
      seated: true,
      playerWon: true,
      engineId: 'fairy-stockfish-xiangqi-level-4',
      buildChallengeBody: (engineId: string) => ({
        mode: 'pve',
        gameSpecId: 'xiangqi',
        engineId,
        timeControl: { initialMs: 600_000, incrementMs: 5_000 },
      }),
      postRoom: vi.fn(async () => new Response('{"url":"/room/xq_next"}', { status: 201 })),
      onChange: vi.fn(),
    };

    controller.build({ ...base, roomId: 'xq_watch', seated: false });
    expect(lastFinishedGame()).toBeNull();

    controller.build(base);
    expect(lastFinishedGame()).toEqual({
      roomId: 'xq_tc',
      gameSpecId: 'xiangqi',
      mode: 'pve',
      won: true,
      engineId: 'fairy-stockfish-xiangqi-level-4',
      timeControl: { initialMs: 600_000, incrementMs: 5_000 },
    });

    controller.build({ ...base, roomId: 'xq_pvp', mode: 'pvp', playerWon: false });
    expect(lastFinishedGame()).toEqual({
      roomId: 'xq_pvp',
      gameSpecId: 'xiangqi',
      mode: 'pvp',
      won: false,
      engineId: null,
    });
  });
});
