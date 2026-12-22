import assert from 'node:assert/strict';
import test from 'node:test';
import { getJson, roundDateFindings } from './broadcast-round-dates.mjs';

test('a round with games and no date is caught; dated and empty rounds pass', () => {
  const findings = roundDateFindings('2026-xiangqi-league', [
    // Planted: the league's round 12 before the poller read 比赛时间.
    { id: 'r12', boardCount: 16, startsAt: null, startedAt: null },
    { id: 'r06', boardCount: 16, startedAt: '2026-09-22T13:00:00+08:00' },
    // Seeded and unplayed: nothing to show yet, nothing wrong.
    { id: 'r18', boardCount: 0, startsAt: null },
    // A seed alone still fills the menu.
    { id: 'r01', boardCount: 16, startsAt: '2026-09-13T14:30:00+08:00' },
  ]);
  assert.deepEqual(findings, [
    { kind: 'undated', tourSlug: '2026-xiangqi-league', roundId: 'r12', boards: 16 },
  ]);
});

test('a seed on another day than the games is reported, compared in their own offsets', () => {
  const findings = roundDateFindings('t', [
    // Planted: the league's round 2, seeded a day after it was played.
    {
      id: 'r02',
      boardCount: 16,
      startsAt: '2026-09-14T14:30:00+08:00',
      startedAt: '2026-09-13T19:00:00+08:00',
    },
    // Same calendar day in two offsets (the North American championship's
    // midnight seeds against China-midnight records) is not a finding.
    { id: 'r03', boardCount: 8, startsAt: '2026-04-03T00:00:00-05:00', startedAt: '2026-04-03' },
  ]);
  assert.deepEqual(
    findings.map((f) => [f.kind, f.roundId]),
    [['seed-day', 'r02']],
  );
});

/** A fetch that answers from a script of [status, retryAfter?] pairs, then 200. */
function scriptedFetch(script) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    const [status, retryAfter] = script[calls.length - 1] ?? [200];
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => (name === 'retry-after' ? (retryAfter ?? null) : null) },
      json: async () => ({ rounds: [] }),
    };
  };
  return { fetchImpl, calls };
}

test('a read refused with 429 is tried again and answers (#1473)', async () => {
  // Planted: the refusal every weekly run met from 2026-12-01.
  const { fetchImpl, calls } = scriptedFetch([[429], [503]]);
  const slept = [];
  const body = await getJson('https://example.test/api/xiangqi/broadcasts/t', {
    fetchImpl,
    sleep: async (ms) => slept.push(ms),
    log: () => {},
  });
  assert.deepEqual(body, { rounds: [] });
  assert.equal(calls.length, 3);
  assert.deepEqual(slept, [1_000, 2_000]);
});

test('Retry-After in seconds sets the pause, capped at a minute', async () => {
  const { fetchImpl } = scriptedFetch([
    [429, '3'],
    [429, '600'],
  ]);
  const slept = [];
  await getJson('https://example.test/x', {
    fetchImpl,
    sleep: async (ms) => slept.push(ms),
    log: () => {},
  });
  assert.deepEqual(slept, [3_000, 60_000]);
});

test('a read refused on every try fails with its status and URL', async () => {
  const { fetchImpl, calls } = scriptedFetch(Array.from({ length: 10 }, () => [429]));
  await assert.rejects(
    getJson('https://example.test/x', { fetchImpl, sleep: async () => {}, log: () => {} }),
    /^Error: 429 https:\/\/example\.test\/x$/,
  );
  assert.equal(calls.length, 6);
});

test('a missing tour is an answer, not a slow server: no second try', async () => {
  const { fetchImpl, calls } = scriptedFetch([[404]]);
  await assert.rejects(
    getJson('https://example.test/x', { fetchImpl, sleep: async () => {}, log: () => {} }),
    /404/,
  );
  assert.equal(calls.length, 1);
});
