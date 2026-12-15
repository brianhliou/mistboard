import { DARK_CHESS_SPEC_ID, gameSpecForId } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analyticsTimeClass,
  applyInternalTag,
  applyLadderStepArm,
  classifyTimeControl,
  createGameLifecycleTracker,
  gameSpecAnalyticsProps,
  isInternalBrowser,
  markInternalBrowser,
  navigationTimingProps,
  pairingAnalyticsProps,
  puzzleAttemptedProps,
  resetIdentity,
  reviewOpenedProps,
  reviewRouteForAnalytics,
  roomModeAnalyticsProps,
  setPostHogInstance,
} from './analytics.js';
import {
  rememberCorrespondenceStartSource,
  rememberGameStartSource,
  resetTrackedGameStartsForTests,
} from './game-start-source.js';
import { ladderStepArm, resetLadderStepArmForTests } from './ladder-step-split.js';

describe('classifyTimeControl', () => {
  it('classifies bullet (1+0)', () => {
    expect(classifyTimeControl(60_000, 0)).toBe('bullet');
  });

  it('classifies blitz (3+2)', () => {
    expect(classifyTimeControl(3 * 60_000, 2_000)).toBe('blitz');
  });

  it('classifies official rapid (5+5)', () => {
    expect(classifyTimeControl(5 * 60_000, 5_000)).toBe('rapid');
  });

  it('classifies rapid (10+0)', () => {
    expect(classifyTimeControl(10 * 60_000, 0)).toBe('rapid');
  });

  it('classifies classical (30+0)', () => {
    expect(classifyTimeControl(30 * 60_000, 0)).toBe('classical');
  });

  it('uses increment in estimate (1+3 → blitz)', () => {
    // 1*60000 + 40*3000 = 60000 + 120000 = 180000 = 3 min → bullet boundary exact → blitz
    expect(classifyTimeControl(60_000, 3_000)).toBe('blitz');
  });
});

describe('gameSpecAnalyticsProps', () => {
  it('maps standard Dark chess to structured analytics fields', () => {
    const spec = gameSpecForId(DARK_CHESS_SPEC_ID);

    expect(gameSpecAnalyticsProps({ variant: 'dark-chess' })).toEqual({
      game_spec: spec.id,
      family: spec.family,
      setup: spec.setup,
      visibility: spec.visibility,
      rating_pool: spec.ratingPoolBase,
    });
  });
});

describe('createGameLifecycleTracker', () => {
  const capture = vi.fn();
  const calls = () => capture.mock.calls as Array<[string, Record<string, unknown>]>;
  const named = (name: string) => calls().filter(([n]) => n === name);
  const base = { gameId: 'g1', game_spec: 'dark-mini-xiangqi' };

  beforeEach(() => {
    capture.mockReset();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    resetTrackedGameStartsForTests();
    // track() routes through the posthog instance; install a spy so emissions
    // are observable even outside PROD (enqueue runs the action immediately).
    setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
  });

  it('emits game_started once on entering playing, and not on repeats', () => {
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'playing', baseProps: base });
    t.update({ statusType: 'playing', baseProps: base });
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_started')[0][1]).toMatchObject(base);
  });

  it.each(['blitz', 'correspondence'])(
    'remembers a seated %s start once, excluding spectators and repeated renders',
    (timeClass) => {
      const setItem = vi.spyOn(window.localStorage, 'setItem');
      try {
        const key = 'mistboard:last-played-variant';
        const writes = () => setItem.mock.calls.filter(([name]) => name === key);
        const playing = {
          statusType: 'playing',
          baseProps: { gameId: 'flip_1', game_spec: 'jungle-flip', time_class: timeClass },
        } as const;
        const tracker = createGameLifecycleTracker();
        tracker.update({ ...playing, seat: 'spectator' });
        tracker.update({ ...playing, seat: null });
        expect(writes()).toEqual([]);
        tracker.update({ ...playing, seat: 'red' });
        expect(writes()).toEqual([[key, 'jungle-flip']]);
        tracker.update({ ...playing, seat: 'red' });
        tracker.reset();
        tracker.update({ ...playing, seat: 'red' });
        createGameLifecycleTracker().update({ ...playing, seat: 'red' });
        expect(writes()).toEqual([[key, 'jungle-flip']]);

        createGameLifecycleTracker().update({
          ...playing,
          seat: 'black',
          baseProps: { ...playing.baseProps, gameId: 'jq_2', game_spec: 'jieqi' },
        });
        // Reopening an older game must not replace the newer game's preference.
        createGameLifecycleTracker().update({ ...playing, seat: 'red' });
        expect(window.localStorage.getItem(key)).toBe('jieqi');
        expect(writes()).toHaveLength(2);
      } finally {
        setItem.mockRestore();
      }
    },
  );

  it.each(['unavailable', 'disabled'])(
    'remembers the game even when analytics is %s',
    async (analyticsState) => {
      vi.resetModules();
      const analytics = await import('./analytics.js');
      if (analyticsState === 'disabled') {
        // DNT and opt-out make SDK capture a no-op.
        analytics.setPostHogInstance({ capture: () => {}, identify: () => {}, reset: () => {} });
      }
      analytics.createGameLifecycleTracker().update({
        statusType: 'playing',
        seat: 'black',
        baseProps: { gameId: 'unmeasured_1', game_spec: 'jungle-flip' },
      });
      expect(window.localStorage.getItem('mistboard:last-played-variant')).toBe('jungle-flip');
    },
  );

  it('emits game_finished with outcome fields and a numeric durationMs', () => {
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'playing', baseProps: base });
    t.update({
      statusType: 'finished',
      baseProps: base,
      outcome: { winner: 'red', reason: 'general-captured', moveNumber: 12 },
    });
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({
      winner: 'red',
      reason: 'general-captured',
      moveNumber: 12,
    });
    expect(typeof named('game_finished')[0][1].durationMs).toBe('number');
  });

  it.each([
    ['red', 'red', 'win'],
    ['black', 'red', 'loss'],
    ['white', null, 'draw'],
    ['east', 'east', 'win'],
    ['spectator', 'red', null],
    ['spectator', null, 'draw'],
  ] as const)('records the %s viewer outcome against winner %s', (seat, winner, result) => {
    const tracker = createGameLifecycleTracker();
    tracker.update({ statusType: 'playing', baseProps: base, seat });
    tracker.update({
      statusType: 'finished',
      baseProps: base,
      seat,
      outcome: { winner, reason: winner ? 'resign' : 'draw', moveNumber: 12 },
    });
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({ seat, result, winner, moveNumber: 12 });
    expect(named('game_started')).toHaveLength(seat === 'spectator' ? 0 : 1);
  });

  it('emits no finish for a watcher who opens an already finished room', () => {
    const tracker = createGameLifecycleTracker();
    const finished = {
      statusType: 'finished',
      baseProps: base,
      outcome: { winner: 'red', reason: 'resign', moveNumber: 12 },
    } as const;
    tracker.update({ ...finished, seat: 'spectator' });
    tracker.update({ ...finished, seat: 'spectator' });
    expect(named('game_finished')).toHaveLength(0);
    // The seated player's own finish on this browser is still counted.
    tracker.update({ ...finished, seat: 'red' });
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({ seat: 'red', result: 'win' });
  });

  it('records an abort once across repeats and reconnects, without calling it a draw', () => {
    const tracker = createGameLifecycleTracker();
    const aborted = {
      statusType: 'aborted',
      baseProps: base,
      seat: 'black',
      moveNumber: 0,
    } as const;
    tracker.update(aborted);
    tracker.update(aborted);
    tracker.reset();
    tracker.update(aborted);
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({
      seat: 'black',
      result: 'aborted',
      winner: null,
      reason: 'aborted',
      moveNumber: 0,
    });
  });

  it('counts the player start after a spectator takes a seat in a playing room', () => {
    const tracker = createGameLifecycleTracker();
    tracker.update({ statusType: 'playing', baseProps: base, seat: 'spectator', ownMoveCount: 0 });
    expect(named('game_started')).toHaveLength(0);
    tracker.update({ statusType: 'playing', baseProps: base, seat: 'red', ownMoveCount: 0 });
    tracker.update({ statusType: 'playing', baseProps: base, seat: 'red', ownMoveCount: 1 });
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_first_move')).toHaveLength(1);
  });

  it('treats null updates as no-ops', () => {
    const t = createGameLifecycleTracker();
    t.update(null);
    expect(capture).not.toHaveBeenCalled();
  });

  it('does not emit game_finished without an outcome', () => {
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'playing', baseProps: base });
    t.update({ statusType: 'finished', baseProps: base, outcome: null });
    expect(named('game_finished')).toHaveLength(0);
  });

  it.each(['correspondence', 'blitz'])(
    'counts one %s finish across three deliveries, a reconnect and a page revisit',
    (timeClass) => {
      const finished = {
        statusType: 'finished',
        baseProps: { ...base, time_class: timeClass },
        outcome: { winner: 'red', reason: 'timeout', moveNumber: 12 },
      } as const;
      const t = createGameLifecycleTracker();
      t.update({ ...finished, statusType: 'playing', outcome: null });
      for (let i = 0; i < 3; i++) t.update(finished);
      t.reset();
      t.update(finished);
      // A new document loses module memory but keeps this viewer's storage.
      resetTrackedGameStartsForTests();
      createGameLifecycleTracker().update(finished);
      expect(named('game_finished')).toHaveLength(1);
      expect(named('game_finished')[0][1]).toMatchObject({
        ...finished.baseProps,
        ...finished.outcome,
        durationMs: expect.any(Number),
      });
    },
  );

  it('counts a different finished room even when the previous room was also finished', () => {
    const t = createGameLifecycleTracker();
    const finished = {
      statusType: 'finished',
      baseProps: base,
      outcome: { winner: 'red', reason: 'timeout', moveNumber: 12 },
    } as const;
    t.update(finished);
    t.update({ ...finished, baseProps: { ...base, gameId: 'g2' } });
    expect(named('game_finished').map(([, props]) => props.gameId)).toEqual(['g1', 'g2']);
  });

  it('counts a finish when its outcome arrives after the finished status', () => {
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'finished', baseProps: base, outcome: null });
    t.update({
      statusType: 'finished',
      baseProps: base,
      outcome: { winner: null, reason: 'draw', moveNumber: 12 },
    });
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1].durationMs).toBeNull();
  });

  it.each(['getItem', 'setItem'] as const)(
    'dedupes finishes across resets and trackers when storage %s throws',
    (method) => {
      vi.spyOn(window.localStorage, method).mockImplementation(() => {
        throw new Error('blocked');
      });
      try {
        const finished = {
          statusType: 'finished',
          baseProps: base,
          outcome: { winner: 'red', reason: 'timeout', moveNumber: 12 },
        } as const;
        const t = createGameLifecycleTracker();
        t.update(finished);
        t.reset();
        t.update(finished);
        createGameLifecycleTracker().update(finished);
        expect(named('game_finished')).toHaveLength(1);
      } finally {
        vi.restoreAllMocks();
      }
    },
  );

  it('counts the same room independently for another browser viewer', () => {
    const finished = {
      statusType: 'finished',
      baseProps: base,
      outcome: { winner: 'red', reason: 'timeout', moveNumber: 12 },
    } as const;
    createGameLifecycleTracker().update(finished);
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    resetTrackedGameStartsForTests();
    createGameLifecycleTracker().update(finished);
    expect(named('game_finished')).toHaveLength(2);
  });

  it('re-arms the start transition after reset, for the next game', () => {
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'playing', baseProps: base });
    t.reset();
    t.update({ statusType: 'playing', baseProps: { ...base, gameId: 'g2' } });
    expect(named('game_started')).toHaveLength(2);
  });

  // #437: every reload of a seated live room is a fresh page with a fresh
  // tracker whose first render is `playing`; each one counted as a start.
  it('fires once per live game across page reloads and reconnects', () => {
    const live = { ...base, time_class: 'blitz', rated: true };
    createGameLifecycleTracker().update({ statusType: 'playing', baseProps: live });
    // Reload: a fresh page, a fresh tracker, the same game.
    createGameLifecycleTracker().update({ statusType: 'playing', baseProps: live });
    // Same page re-initialised (initRender resets the tracker).
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'playing', baseProps: live });
    t.reset();
    t.update({ statusType: 'playing', baseProps: live });
    expect(named('game_started')).toHaveLength(1);
    // Properties unchanged, so the dashboard series stays comparable.
    expect(named('game_started')[0][1]).toMatchObject({ ...live, entry_source: 'none' });
    // The next game (a rematch is a new room and a new id) still counts.
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { ...live, gameId: 'g2' },
    });
    expect(named('game_started')).toHaveLength(2);
  });

  it('still dedupes within the page when storage is blocked', () => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    createGameLifecycleTracker().update({ statusType: 'playing', baseProps: base });
    createGameLifecycleTracker().update({ statusType: 'playing', baseProps: base });
    expect(named('game_started')).toHaveLength(1);
  });

  it('keeps separate trackers from bleeding transitions into each other', () => {
    const chess = createGameLifecycleTracker();
    const dmx = createGameLifecycleTracker();
    chess.update({ statusType: 'playing', baseProps: { game_spec: 'dark-chess' } });
    dmx.update({ statusType: 'playing', baseProps: base });
    // Both fire independently; one tracker reaching 'playing' must not suppress
    // the other's game_started.
    expect(named('game_started')).toHaveLength(2);
  });
});

// game_started fires when a room's status becomes 'playing', before anyone
// moves, so a room the player opened and left counts as a start (about 9% of
// counted PvE starts, 2026-10-25). game_first_move is the count of games the
// human actually played: the seat's own first move, accepted by the server.
describe('game_first_move', () => {
  const capture = vi.fn();
  const named = (name: string) =>
    (capture.mock.calls as Array<[string, Record<string, unknown>]>).filter(([n]) => n === name);
  const base = { gameId: 'g1', game_spec: 'xiangqi', roomMode: 'pve', bot_name: 'Misty' };
  const playing = (ownMoveCount: number, moveNumber: number) =>
    ({ statusType: 'playing', baseProps: base, ownMoveCount, moveNumber }) as const;

  beforeEach(() => {
    capture.mockReset();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    resetTrackedGameStartsForTests();
    setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
  });

  it('fires once, after the seat has a move accepted, with the start props and moveNumber', () => {
    rememberGameStartSource('panel-bot');
    const t = createGameLifecycleTracker();
    t.update(playing(0, 0));
    // Opening the room is a start, not a first move.
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_first_move')).toHaveLength(0);
    t.update(playing(1, 1));
    t.update(playing(1, 2));
    t.update(playing(2, 3));
    expect(named('game_first_move')).toHaveLength(1);
    expect(named('game_first_move')[0][1]).toEqual({
      ...base,
      entry_source: 'panel-bot',
      moveNumber: 1,
    });
  });

  it('does not fire while only the opponent or bot has moved', () => {
    const t = createGameLifecycleTracker();
    t.update(playing(0, 0));
    t.update(playing(0, 1));
    t.update({ ...playing(0, 2), statusType: 'finished' });
    expect(named('game_first_move')).toHaveLength(0);
  });

  it('does not fire for a room first seen with the move already made', () => {
    // A reload mid-game, or a finished game opened later: this page never saw
    // the empty board, so nothing it watched was a first move.
    createGameLifecycleTracker().update(playing(3, 6));
    createGameLifecycleTracker().update({ ...playing(3, 6), statusType: 'finished' });
    expect(named('game_first_move')).toHaveLength(0);
  });

  it('fires once across a reconnect, a reset and a reload of the same game', () => {
    const t = createGameLifecycleTracker();
    t.update(playing(0, 0));
    // initRender resets the tracker; the move lands in the next snapshot.
    t.reset();
    t.update(playing(1, 1));
    expect(named('game_first_move')).toHaveLength(1);
    t.reset();
    t.update(playing(1, 1));
    // A takeback to an empty board and a fresh page cannot count it again.
    t.update(playing(0, 0));
    t.update(playing(1, 1));
    const reload = createGameLifecycleTracker();
    reload.update(playing(0, 0));
    reload.update(playing(1, 1));
    expect(named('game_first_move')).toHaveLength(1);
  });

  it('fires on a reload whose first render already has the move, when an earlier page saw the seat empty', () => {
    // #1227: the move was accepted, but the page reloaded (or the tab was
    // discarded) before it rendered the echo. The next page's first seated
    // render has the move, so it never sees the empty board in this page.
    createGameLifecycleTracker().update(playing(0, 0));
    expect(named('game_first_move')).toHaveLength(0);
    const reload = createGameLifecycleTracker();
    reload.update(playing(1, 1));
    expect(named('game_first_move')).toHaveLength(1);
    expect(named('game_first_move')[0][1]).toEqual({ ...base, entry_source: null, moveNumber: 1 });
    // Another reload, or the game ending, cannot count it again.
    createGameLifecycleTracker().update(playing(2, 4));
    createGameLifecycleTracker().update({ ...playing(2, 4), statusType: 'finished' });
    expect(named('game_first_move')).toHaveLength(1);
  });

  it('fires on a reload that first sees the game already over, when an earlier page saw the seat empty', () => {
    // The move was the last thing this page sent: the game ended (bot mate,
    // flag) before the reloaded page rendered it.
    createGameLifecycleTracker().update(playing(0, 0));
    createGameLifecycleTracker().update({ ...playing(1, 3), statusType: 'finished' });
    expect(named('game_first_move')).toHaveLength(1);
    // An aborted game is not one the seat played.
    capture.mockReset();
    const other = { ...base, gameId: 'g2' };
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: other,
      ownMoveCount: 0,
    });
    createGameLifecycleTracker().update({
      statusType: 'aborted',
      baseProps: other,
      ownMoveCount: 1,
    });
    expect(named('game_first_move')).toHaveLength(0);
  });

  it('carries a null entry source when the start fired on an earlier page load', () => {
    createGameLifecycleTracker().update(playing(0, 0));
    const reload = createGameLifecycleTracker();
    reload.update(playing(0, 0));
    reload.update(playing(1, 2));
    expect(named('game_first_move')[0][1]).toMatchObject({ entry_source: null, moveNumber: 2 });
  });

  it('stays silent for callers that pass no move count', () => {
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'playing', baseProps: base });
    t.update({ statusType: 'playing', baseProps: base, moveNumber: 4 });
    expect(named('game_first_move')).toHaveLength(0);
  });
});

describe('analyticsTimeClass', () => {
  it('reports a days-per-move control as correspondence, not the classical its ms fall in', () => {
    // 1 day = 86,400,000 ms with no increment; the pace formula says classical.
    expect(classifyTimeControl(86_400_000, 0)).toBe('classical');
    expect(analyticsTimeClass({ initialMs: 86_400_000, incrementMs: 0, daysPerMove: 1 })).toBe(
      'correspondence',
    );
  });

  it('trusts the room mode when the clock carries no daysPerMove (chess stack)', () => {
    expect(
      analyticsTimeClass({ initialMs: 86_400_000, incrementMs: 0 }, { correspondence: true }),
    ).toBe('correspondence');
  });

  it('keeps the live classes and null for a room with no clock', () => {
    expect(analyticsTimeClass({ initialMs: 5 * 60_000, incrementMs: 5_000 })).toBe('rapid');
    expect(analyticsTimeClass(null)).toBeNull();
  });
});

describe('correspondence game_started', () => {
  const capture = vi.fn();
  const started = () =>
    (capture.mock.calls as Array<[string, Record<string, unknown>]>).filter(
      ([name]) => name === 'game_started',
    );
  const corr = { gameId: 'jq_1', game_spec: 'jieqi', time_class: 'correspondence' };

  beforeEach(() => {
    capture.mockReset();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    sessionStorage.clear();
    resetTrackedGameStartsForTests();
    setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
  });

  it('fires once per game across page loads, not on every daily visit', () => {
    createGameLifecycleTracker().update({ statusType: 'playing', baseProps: corr });
    // The next day's visit is a fresh page with a fresh tracker.
    createGameLifecycleTracker().update({ statusType: 'playing', baseProps: corr });
    expect(started()).toHaveLength(1);
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { ...corr, gameId: 'jq_2' },
    });
    expect(started()).toHaveLength(2);
  });

  it('labels the accepter from the session source and the poster from the long-lived one', () => {
    rememberGameStartSource('lobby-seek');
    createGameLifecycleTracker().update({ statusType: 'playing', baseProps: corr });
    expect(started()[0]?.[1].entry_source).toBe('lobby-seek');

    // The poster: no session source (they came from an email days later).
    rememberCorrespondenceStartSource('lobby-seek', 'jieqi');
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { ...corr, gameId: 'jq_3' },
    });
    expect(started()[1]?.[1].entry_source).toBe('lobby-seek');
    // Consumed: a later correspondence game is unlabeled.
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { ...corr, gameId: 'jq_4' },
    });
    expect(started()[2]?.[1].entry_source).toBe('none');
  });

  it('does not hand the long-lived source to another variant or to a live game', () => {
    rememberCorrespondenceStartSource('lobby-seek', 'jieqi');
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { ...corr, gameId: 'xq_1', game_spec: 'xiangqi' },
    });
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { gameId: 'live_1', game_spec: 'jieqi', time_class: 'blitz' },
    });
    expect(started().map(([, props]) => props.entry_source)).toEqual(['none', 'none']);
    // A reload of the live game is not another start (#437).
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { gameId: 'live_1', game_spec: 'jieqi', time_class: 'blitz' },
    });
    expect(started()).toHaveLength(2);
  });
});

describe('roomModeAnalyticsProps', () => {
  it('flags a bot room and carries the bot name', () => {
    expect(roomModeAnalyticsProps('pve', 'Misty')).toEqual({
      roomMode: 'pve',
      pve: true,
      bot_name: 'Misty',
    });
  });

  it('never names a bot in a human room', () => {
    expect(roomModeAnalyticsProps('pvp', 'Misty')).toEqual({
      roomMode: 'pvp',
      pve: false,
      bot_name: null,
    });
  });

  it('treats an unknown mode as human play', () => {
    expect(roomModeAnalyticsProps(undefined)).toEqual({
      roomMode: 'pvp',
      pve: false,
      bot_name: null,
    });
  });
});

describe('reviewOpenedProps', () => {
  it('strips ids from the route but keeps variant slugs', () => {
    expect(reviewRouteForAnalytics('/xiangqi/games/hxq_fbd5991a8240047ccb2f9145')).toBe(
      '/xiangqi/games/:id',
    );
    expect(reviewRouteForAnalytics('/game/b8054d34')).toBe('/game/:id');
  });

  it('resolves the variant from the route and classifies the referrer', () => {
    const base = {
      pathname: '/xiangqi/games/hxq_1',
      referrer: 'https://mistboard.com/room/xq_1',
      origin: 'https://mistboard.com',
      reviewSurface: 'game',
      hasAnalysis: true,
      pageClassName: 'xiangqi-review',
    };
    const props = reviewOpenedProps(base);
    expect(props.route).toBe('/xiangqi/games/:id');
    expect(props.variant).toBe('xiangqi');
    expect(props.game_spec).toBe('xiangqi');
    expect(props.referrer_kind).toBe('same-site');
    expect(props.has_analysis).toBe(true);
    expect(props.page_class).toBe('xiangqi-review');
    expect(reviewOpenedProps({ ...base, referrer: '' }).referrer_kind).toBe('none');
    expect(reviewOpenedProps({ ...base, referrer: 'https://lichess.org/' }).referrer_kind).toBe(
      'external',
    );
    expect(reviewOpenedProps({ ...base, pathname: '/game/b8054d34' }).variant).toBeNull();
  });
});

describe('puzzleAttemptedProps', () => {
  it('keeps Storm attempts unrated even if a shared preference changed', () => {
    expect(
      puzzleAttemptedProps({
        puzzleId: 'storm-p1',
        variant: 'xiangqi',
        rated: true,
        mode: 'storm',
        outcome: 'solved',
        clean: true,
      }),
    ).toMatchObject({ mode: 'storm', rated: false, outcome: 'solved', clean: true });
  });

  it('carries the spec identity, themes, and the clean-solve flag', () => {
    expect(
      puzzleAttemptedProps({
        puzzleId: 'p1',
        variant: 'xiangqi',
        themes: ['checkmate', 'matein2'],
        rated: true,
        mode: 'session',
        outcome: 'solved',
        clean: true,
      }),
    ).toMatchObject({
      puzzle_id: 'p1',
      variant: 'xiangqi',
      game_spec: 'xiangqi',
      themes: ['checkmate', 'matein2'],
      rated: true,
      mode: 'session',
      outcome: 'solved',
      clean: true,
    });
  });
});

describe('internal browser tag', () => {
  beforeEach(() => {
    // happy-dom here has no Storage; stub a fresh one per test (as account-nav.test does).
    const store = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  });

  it('tags nothing for an ordinary browser', () => {
    const register = vi.fn();
    applyInternalTag({ register });
    expect(isInternalBrowser()).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it('marks the browser and registers is_internal on the live instance', () => {
    const register = vi.fn();
    const setPersonProperties = vi.fn();
    setPostHogInstance({
      capture: vi.fn(),
      identify: vi.fn(),
      reset: vi.fn(),
      register,
      setPersonProperties,
    });
    markInternalBrowser();
    expect(isInternalBrowser()).toBe(true);
    expect(register).toHaveBeenCalledWith({ is_internal: true });
    expect(setPersonProperties).toHaveBeenCalledWith({ $internal_or_test_user: true });
  });

  it('re-tags after sign-out, because posthog.reset() clears super properties', () => {
    const calls: string[] = [];
    const register = vi.fn((props: Record<string, unknown>) =>
      calls.push(`register:${Object.keys(props).join(',')}`),
    );
    const reset = vi.fn(() => calls.push('reset'));
    setPostHogInstance({ capture: vi.fn(), identify: vi.fn(), reset, register });
    markInternalBrowser();
    calls.length = 0;
    resetIdentity();
    // The ladder step arm (#1432) is a super property too, so it is re-applied.
    expect(calls).toEqual(['reset', 'register:is_internal', 'register:ladder_step_arm']);
  });
});

// #1432: every event carries the browser's ladder step arm as a super property,
// and the two game events carry it explicitly, so a funnel can split on it
// even for events captured before the SDK registered it.
describe('ladder step arm', () => {
  const capture = vi.fn();
  const named = (name: string) =>
    (capture.mock.calls as Array<[string, Record<string, unknown>]>).filter(([n]) => n === name);

  beforeEach(() => {
    capture.mockReset();
    Object.defineProperty(window, 'localStorage', { configurable: true, value: memoryStorage() });
    sessionStorage.clear();
    resetTrackedGameStartsForTests();
    resetLadderStepArmForTests();
    setPostHogInstance({ capture, identify: vi.fn(), reset: vi.fn() });
  });

  afterEach(() => {
    resetLadderStepArmForTests();
  });

  it.each([
    ['control', 0.2],
    ['test', 0.7],
  ] as const)('puts the %s arm on game_started and game_finished', (arm, draw) => {
    ladderStepArm(() => draw);
    const base = { gameId: `g_${arm}`, game_spec: 'xiangqi' };
    const t = createGameLifecycleTracker();
    t.update({ statusType: 'playing', seat: 'red', baseProps: base });
    t.update({
      statusType: 'finished',
      seat: 'red',
      baseProps: base,
      outcome: { winner: 'red', reason: 'checkmate', moveNumber: 30 },
    });
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_started')[0][1]).toMatchObject({ ladder_step_arm: arm });
    expect(named('game_finished')).toHaveLength(1);
    expect(named('game_finished')[0][1]).toMatchObject({ ladder_step_arm: arm });
  });

  it('puts the arm on a correspondence game_started', () => {
    ladderStepArm(() => 0.9);
    createGameLifecycleTracker().update({
      statusType: 'playing',
      baseProps: { gameId: 'jq_arm', game_spec: 'jieqi', time_class: 'correspondence' },
    });
    expect(named('game_started')).toHaveLength(1);
    expect(named('game_started')[0][1]).toMatchObject({ ladder_step_arm: 'test' });
  });

  it('registers the arm as a super property', () => {
    ladderStepArm(() => 0.1);
    const register = vi.fn();
    applyLadderStepArm({ register });
    expect(register).toHaveBeenCalledWith({ ladder_step_arm: 'control' });
  });
});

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
      values.set(key, String(value));
    },
  };
}

// How the two people were paired (#1229): bot games carry none, a PvP game
// with no pairing from the server reports unknown, a known value passes.
describe('pairingAnalyticsProps', () => {
  it('is null for a bot game, whatever the frame said', () => {
    expect(pairingAnalyticsProps('pve', 'lobby')).toEqual({ pairing: null });
  });
  it('reports unknown when a PvP room carries no pairing or an unknown one', () => {
    expect(pairingAnalyticsProps('pvp', null)).toEqual({ pairing: 'unknown' });
    expect(pairingAnalyticsProps('pvp', undefined)).toEqual({ pairing: 'unknown' });
    expect(pairingAnalyticsProps(null, 'carrier-pigeon')).toEqual({ pairing: 'unknown' });
  });
  it('passes a known pairing through', () => {
    expect(pairingAnalyticsProps('pvp', 'rematch')).toEqual({ pairing: 'rematch' });
    expect(pairingAnalyticsProps(undefined, 'correspondence-board')).toEqual({
      pairing: 'correspondence-board',
    });
  });
});

describe('navigationTimingProps', () => {
  it('reads time to first byte, DOMContentLoaded, document size and link type', () => {
    const entry = {
      entryType: 'navigation',
      responseStart: 412.6,
      domContentLoadedEventEnd: 2_310.2,
      transferSize: 31_204,
      encodedBodySize: 30_904,
      name: 'https://mistboard.com/?email=someone@example.com',
    } as unknown as PerformanceEntry;
    expect(navigationTimingProps(entry, { effectiveType: '3g' })).toEqual({
      nav_ttfb_ms: 413,
      nav_dom_content_loaded_ms: 2_310,
      nav_transfer_size: 31_204,
      nav_encoded_body_size: 30_904,
      nav_effective_type: '3g',
    });
  });

  it('leaves out what the browser has not measured yet', () => {
    const entry = {
      responseStart: 120,
      domContentLoadedEventEnd: 0,
      transferSize: 0,
      encodedBodySize: 0,
    } as unknown as PerformanceEntry;
    // A document from cache crossed no wire: transfer size 0 is kept.
    expect(navigationTimingProps(entry)).toEqual({ nav_ttfb_ms: 120, nav_transfer_size: 0 });
    expect(navigationTimingProps(undefined, {})).toEqual({});
  });
});
