import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isXiangqiBroadcastPollMode,
  normalizeXiangqiBroadcastPollMode,
  XIANGQI_BROADCAST_POLL_LATE_CAP_MS,
  xiangqiBroadcastPollState,
  xiangqiBroadcastRoundFinal,
  xiangqiBroadcastTourSettled,
} from './xiangqi-broadcast-poll-window.js';

const DAY = 24 * 60 * 60_000;

// The 2026 Asian individual championship as prod holds it.
const ASIAN = {
  sourceUrl: 'mistboard-discover://dpxq-tour?tour=12526&tourSlug=2026-asian-individual-men',
  startsAt: '2026-10-02T00:00:00+08:00',
  endsAt: '2026-10-08T23:59:59+08:00',
};
const at = (iso: string) => Date.parse(iso);

test('auto polls from 12 h before the start to 7 days after the end', () => {
  const state = (now: string) =>
    xiangqiBroadcastPollState({ ...ASIAN, pollMode: 'auto', now: at(now) });

  const before = state('2026-10-01T11:59:59+08:00');
  assert.equal(before.polling, false);
  assert.equal(before.reason, 'auto-before');
  // The window reads on the event's own clock.
  assert.equal(before.opensAt, '2026-10-01T12:00:00+08:00');
  assert.equal(before.closesAt, '2026-10-15T23:59:59+08:00');

  assert.equal(state('2026-10-01T12:00:00+08:00').polling, true);
  assert.equal(state('2026-10-05T15:00:00+08:00').reason, 'auto-open');
  assert.equal(state('2026-10-05T15:00:00+08:00').afterEvent, false);

  const tail = state('2026-10-09T20:00:00+08:00');
  assert.equal(tail.polling, true, 'records land the evening after the last round');
  assert.equal(tail.afterEvent, true);

  assert.equal(state('2026-10-15T23:59:59+08:00').polling, true);
  const after = state('2026-10-16T00:00:00+08:00');
  assert.equal(after.polling, false);
  assert.equal(after.reason, 'auto-closed');
});

test('a tour seeded after its event polls for the tail counted from its creation', () => {
  // The 2026 women's league qualifier: played 09-20..22, seeded 10-02, after
  // its own window had closed on 09-29.
  const QUALIFIER = {
    sourceUrl: 'mistboard-discover://dpxq-tour?tour=12791&tourSlug=2026-womens-league-qualifier',
    startsAt: '2026-09-20T00:00:00+08:00',
    endsAt: '2026-09-22T23:59:59+08:00',
    pollMode: 'auto' as const,
  };
  const createdAt = new Date('2026-10-02T04:50:00Z');
  const state = (now: string, seeded: Date | null = createdAt) =>
    xiangqiBroadcastPollState({ ...QUALIFIER, createdAt: seeded, now: at(now) });

  // Without the creation time the window is closed, which is the bug.
  assert.equal(state('2026-10-02T05:00:00Z', null).reason, 'auto-closed');
  assert.equal(state('2026-10-02T05:00:00Z').reason, 'auto-open');
  assert.equal(state('2026-10-02T05:00:00Z').afterEvent, true);
  assert.equal(state('2026-10-09T04:49:00Z').polling, true);
  assert.equal(state('2026-10-09T04:51:00Z').reason, 'auto-closed');
  assert.equal(state('2026-10-02T05:00:00Z').closesAt, '2026-10-09T12:50:00+08:00');
  // A tour seeded before its event keeps the event's own window.
  const early = xiangqiBroadcastPollState({
    ...ASIAN,
    pollMode: 'auto',
    createdAt: '2026-09-25T18:31:06.212Z',
    now: at('2026-10-16T00:00:00+08:00'),
  });
  assert.equal(early.reason, 'auto-closed');
  assert.equal(early.closesAt, '2026-10-15T23:59:59+08:00');
});

test('a tour with no boards past its window polls daily until 60 days after its end (#493)', () => {
  // The 2026 women's league: ended 09-27 with 0 records on dpxq; its 7-day
  // tail closed 10-04 and nothing would ever poll it again.
  const LEAGUE = {
    sourceUrl: 'mistboard-discover://dpxq-tour?tour=12776&tourSlug=2026-womens-xiangqi-league',
    startsAt: '2026-09-25T00:00:00+08:00',
    endsAt: '2026-09-27T23:59:59+08:00',
    createdAt: '2026-09-20T00:00:00Z',
    pollMode: 'auto' as const,
  };
  const NONE = { total: 0, recorded: 0 };
  const state = (now: string, boards?: { total: number; recorded: number }) =>
    xiangqiBroadcastPollState({ ...LEAGUE, boards, now: at(now) });

  // Inside the plain window nothing changes.
  assert.equal(state('2026-10-02T00:00:00+08:00', NONE).reason, 'auto-open');
  // Past it, an empty tour keeps a late tail; one with recorded boards, or
  // one whose boards the caller does not know, closes as before.
  const late = state('2026-10-14T12:00:00+08:00', NONE);
  assert.equal(late.polling, true);
  assert.equal(late.reason, 'auto-late');
  assert.equal(late.afterEvent, true);
  assert.equal(late.closesAt, '2026-11-26T23:59:59+08:00');
  assert.equal(state('2026-10-14T12:00:00+08:00', { total: 4, recorded: 4 }).reason, 'auto-closed');
  assert.equal(state('2026-10-14T12:00:00+08:00').reason, 'auto-closed');
  assert.equal(state('2026-10-14T12:00:00+08:00').closesAt, '2026-10-04T23:59:59+08:00');
  // The late tail ends sixty days after the event.
  assert.equal(state('2026-11-26T23:59:59+08:00', NONE).polling, true);
  const over = state('2026-11-27T00:00:00+08:00', NONE);
  assert.equal(over.polling, false);
  assert.equal(over.reason, 'auto-closed');
  // Only `auto` earns it: off stays off.
  assert.equal(
    xiangqiBroadcastPollState({
      ...LEAGUE,
      pollMode: 'off',
      boards: NONE,
      now: at('2026-10-14T12:00:00+08:00'),
    }).polling,
    false,
  );
});

test('a finished tour whose boards hold results but no records keeps a daily check', () => {
  // Shaped like the 2026 World Xiangqi Open: 231 boards came in with results
  // and no moves, and dpxq posted the records after the 7-day tail closed.
  const OPEN = {
    sourceUrl: 'mistboard-discover://dpxq-tour?tour=1&tourSlug=results-only',
    startsAt: '2026-11-10T00:00:00+08:00',
    endsAt: '2026-11-15T23:59:59+08:00',
    createdAt: '2026-11-01T00:00:00Z',
  };
  const state = (
    now: string,
    boards: { total: number; recorded: number } | undefined,
    pollMode: 'auto' | 'on' | 'off' = 'auto',
  ) => xiangqiBroadcastPollState({ ...OPEN, pollMode, boards, now: at(now) });
  const RESULTS_ONLY = { total: 231, recorded: 0 };
  const EIGHT_DAYS_ON = '2026-11-23T23:59:59+08:00';

  // Inside the plain window it polls as any tour does.
  assert.equal(state('2026-11-20T00:00:00+08:00', RESULTS_ONLY).reason, 'auto-open');
  // Eight days past the end, with no records, it is checked daily.
  const late = state(EIGHT_DAYS_ON, RESULTS_ONLY);
  assert.equal(late.polling, true);
  assert.equal(late.reason, 'auto-late');
  assert.equal(late.closesAt, '2027-01-14T23:59:59+08:00', 'sixty days after the end');
  // The cap ends it.
  assert.equal(state('2027-01-14T23:59:59+08:00', RESULTS_ONLY).polling, true);
  const capped = state('2027-01-15T00:00:00+08:00', RESULTS_ONLY);
  assert.equal(capped.polling, false);
  assert.equal(capped.reason, 'auto-closed');

  // A tour with its records closes at the plain window, as before.
  const recorded = state(EIGHT_DAYS_ON, { total: 231, recorded: 231 });
  assert.equal(recorded.polling, false);
  assert.equal(recorded.reason, 'auto-closed');
  assert.equal(recorded.closesAt, '2026-11-22T23:59:59+08:00');
  // A partial upload keeps the check while fewer than half the boards hold a
  // record, and closes once half do.
  assert.equal(state(EIGHT_DAYS_ON, { total: 231, recorded: 115 }).reason, 'auto-late');
  assert.equal(state(EIGHT_DAYS_ON, { total: 231, recorded: 116 }).reason, 'auto-closed');

  // The overrides behave as before: off never polls, on always does.
  assert.equal(state(EIGHT_DAYS_ON, RESULTS_ONLY, 'off').polling, false);
  assert.equal(state(EIGHT_DAYS_ON, RESULTS_ONLY, 'off').reason, 'off');
  assert.equal(state('2027-06-01T00:00:00+08:00', RESULTS_ONLY, 'on').reason, 'on');
});

test('auto with no dates never polls; one missing date reads as a one-day event', () => {
  const undated = xiangqiBroadcastPollState({
    pollMode: 'auto',
    sourceUrl: ASIAN.sourceUrl,
    startsAt: null,
    endsAt: undefined,
    now: at('2026-10-05T00:00:00Z'),
  });
  assert.equal(undated.polling, false);
  assert.equal(undated.reason, 'auto-undated');
  assert.equal(undated.opensAt, null);
  assert.equal(undated.closesAt, null);

  const garbage = xiangqiBroadcastPollState({
    pollMode: 'auto',
    sourceUrl: ASIAN.sourceUrl,
    startsAt: 'not a date',
    endsAt: 'nor this',
    now: at('2026-10-05T00:00:00Z'),
  });
  assert.equal(garbage.reason, 'auto-undated');

  const startOnly = (now: string) =>
    xiangqiBroadcastPollState({
      pollMode: 'auto',
      sourceUrl: ASIAN.sourceUrl,
      startsAt: '2026-10-02T09:00:00+08:00',
      endsAt: null,
      now: at(now),
    });
  assert.equal(startOnly('2026-10-01T20:59:59+08:00').polling, false);
  assert.equal(startOnly('2026-10-01T21:00:00+08:00').polling, true);
  assert.equal(startOnly('2026-10-09T09:00:00+08:00').polling, true);
  assert.equal(startOnly('2026-10-09T09:00:01+08:00').polling, false);
});

test('on always polls, off never does, and a tour with no source never polls', () => {
  const now = at('2027-06-01T00:00:00Z');
  const on = xiangqiBroadcastPollState({ ...ASIAN, pollMode: 'on', now });
  assert.equal(on.polling, true);
  assert.equal(on.reason, 'on');
  assert.equal(on.afterEvent, true, 'past the end, so the scheduler slows it down');
  assert.equal(
    xiangqiBroadcastPollState({ pollMode: 'on', sourceUrl: 'x', startsAt: null, endsAt: null, now })
      .polling,
    true,
  );

  const off = xiangqiBroadcastPollState({
    ...ASIAN,
    pollMode: 'off',
    now: at('2026-10-05T00:00:00+08:00'),
  });
  assert.equal(off.polling, false);
  assert.equal(off.reason, 'off');

  const sourceless = xiangqiBroadcastPollState({
    ...ASIAN,
    sourceUrl: null,
    pollMode: 'on',
    now: at('2026-10-05T00:00:00+08:00'),
  });
  assert.equal(sourceless.polling, false);
  assert.equal(sourceless.reason, 'no-source');
});

test('a UTC date keeps its window in UTC', () => {
  const state = xiangqiBroadcastPollState({
    pollMode: 'auto',
    sourceUrl: 'x',
    startsAt: '2025-09-21T00:00:00.000Z',
    endsAt: '2025-09-27T00:00:00.000Z',
    now: 0,
  });
  assert.equal(state.opensAt, '2025-09-20T12:00:00.000Z');
  assert.equal(state.closesAt, '2025-10-04T00:00:00.000Z');
});

test('poll modes parse strictly and a stored unknown reads as auto', () => {
  assert.equal(isXiangqiBroadcastPollMode('auto'), true);
  assert.equal(isXiangqiBroadcastPollMode('on'), true);
  assert.equal(isXiangqiBroadcastPollMode('off'), true);
  assert.equal(isXiangqiBroadcastPollMode('ON'), false);
  assert.equal(isXiangqiBroadcastPollMode(true), false);
  assert.equal(normalizeXiangqiBroadcastPollMode('bogus'), 'auto');
  assert.equal(normalizeXiangqiBroadcastPollMode('off'), 'off');
});

test('a tour is settled once the late cap has passed, counted from a later backfill; never undated or forced on (#1479)', () => {
  const endsAt = '2026-10-08T18:00:00+08:00';
  const end = Date.parse(endsAt);
  const tour = { pollMode: 'auto' as const, startsAt: '2026-10-02T09:00:00+08:00', endsAt };
  assert.equal(xiangqiBroadcastTourSettled(tour, end + XIANGQI_BROADCAST_POLL_LATE_CAP_MS), false);
  assert.equal(
    xiangqiBroadcastTourSettled(tour, end + XIANGQI_BROADCAST_POLL_LATE_CAP_MS + 1),
    true,
  );
  assert.equal(
    xiangqiBroadcastTourSettled(
      { ...tour, startsAt: undefined },
      end + XIANGQI_BROADCAST_POLL_LATE_CAP_MS + 1,
    ),
    true,
    'one date is enough',
  );
  const backfilled = { ...tour, createdAt: new Date(end + 30 * DAY) };
  assert.equal(
    xiangqiBroadcastTourSettled(backfilled, end + XIANGQI_BROADCAST_POLL_LATE_CAP_MS + 1),
    false,
    'a backfill counts its tail from its creation',
  );
  assert.equal(
    xiangqiBroadcastTourSettled(
      backfilled,
      end + 30 * DAY + XIANGQI_BROADCAST_POLL_LATE_CAP_MS + 1,
    ),
    true,
  );
  const later = end + 365 * DAY;
  assert.equal(xiangqiBroadcastTourSettled({ ...tour, pollMode: 'on' }, later), false);
  assert.equal(xiangqiBroadcastTourSettled({ ...tour, pollMode: 'off' }, later), true);
  assert.equal(
    xiangqiBroadcastTourSettled({ pollMode: 'auto', startsAt: null, endsAt: undefined }, later),
    false,
  );
});

test('an old event imported with polling off is settled at once, not sixty days after its import (#1479)', () => {
  // As prod held it on 2026-12-27, when a crawl of these games opened streams.
  const imported = {
    pollMode: 'off' as const,
    startsAt: '2008-10-04T00:00:00+08:00',
    endsAt: '2008-10-06T23:59:59+08:00',
    createdAt: '2026-11-29T02:37:54.096Z',
  };
  const now = Date.parse('2026-12-27T07:10:00Z');
  assert.equal(xiangqiBroadcastTourSettled(imported, now), true);
  assert.equal(xiangqiBroadcastRoundFinal(imported, [{ status: 'complete' }], now), true);
  // The scheduler may still poll an `auto` import, so that one keeps its tail.
  assert.equal(xiangqiBroadcastTourSettled({ ...imported, pollMode: 'auto' }, now), false);
  // Off is not settled by itself: a recent event keeps its sixty days.
  const recent = { ...imported, startsAt: '2026-12-01', endsAt: '2026-12-20' };
  assert.equal(xiangqiBroadcastTourSettled(recent, now), false);
});

test('the scheduler never polls a settled tour, whatever its boards say (#1479)', () => {
  const endsAt = '2026-10-08T18:00:00+08:00';
  const end = Date.parse(endsAt);
  for (const pollMode of ['auto', 'on', 'off'] as const) {
    for (const createdAt of [new Date(0), new Date(end + 10 * DAY)]) {
      for (let days = -2; days <= 120; days += 1) {
        const now = end + days * DAY;
        const input = { pollMode, startsAt: '2026-10-02T09:00:00+08:00', endsAt, createdAt };
        if (!xiangqiBroadcastTourSettled(input, now)) continue;
        const state = xiangqiBroadcastPollState({
          ...input,
          sourceUrl: 'https://source.example/feed',
          boards: { total: 4, recorded: 0 },
          now,
        });
        assert.equal(state.polling, false, `${pollMode} ${createdAt.toISOString()} day ${days}`);
      }
    }
  }
});

test('a round is final only when settled and every one of its boards is complete (#1479)', () => {
  const tour = { pollMode: 'auto' as const, startsAt: '2020-01-01', endsAt: '2020-01-05' };
  const now = Date.parse('2026-12-01');
  const complete = { status: 'complete' };
  assert.equal(xiangqiBroadcastRoundFinal(tour, [complete, complete], now), true);
  assert.equal(xiangqiBroadcastRoundFinal(tour, [complete, { status: 'live' }], now), false);
  assert.equal(xiangqiBroadcastRoundFinal(tour, [{ status: 'scheduled' }], now), false);
  assert.equal(xiangqiBroadcastRoundFinal(tour, [], now), false);
  assert.equal(xiangqiBroadcastRoundFinal({ ...tour, pollMode: 'on' }, [complete], now), false);
});
