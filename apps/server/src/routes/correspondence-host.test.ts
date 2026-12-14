import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UserAccount } from '../persistence.js';
import '../variant-tenant/register-tenants.js';
import {
  anonymousHostStandingPreview,
  HOST_DAYS_PER_MOVE,
  HOST_MAX_ACTIVE_GAMES,
  HOST_MAX_GAMES_PER_PLAYER,
  HOST_STANDING_SEEK_SPECS,
  type HostCounts,
  type HostDeps,
  hostChallengeResult,
  hostInfoResult,
  hostSpecIds,
  hostStandingSeekId,
  hostStandingSpecIds,
  listHostStandingSeeks,
  parseHostStandingSeekId,
  viewHostStandingSeekResult,
} from './correspondence-host.js';

const brian = { id: 'u-brian', handle: 'brian', displayName: 'Brian' } as UserAccount;
const me = { id: 'u-me', handle: 'me', displayName: 'Me' } as UserAccount;

type Calls = {
  posts: Array<{ host: UserAccount; body: Record<string, unknown> }>;
  accepts: Array<{ player: UserAccount; seekId: string }>;
  cancels: string[];
  started: Array<{ player: UserAccount; game: Record<string, unknown> }>;
};

function harness(overrides: Partial<HostDeps> & { counts?: HostCounts } = {}): {
  deps: HostDeps;
  calls: Calls;
} {
  const calls: Calls = { posts: [], accepts: [], cancels: [], started: [] };
  const counts: HostCounts = overrides.counts ?? {
    total: 0,
    withPlayer: 0,
    activeSpecsWithPlayer: [],
  };
  const deps: HostDeps = {
    correspondenceEnabled: () => true,
    hostHandle: () => 'brian',
    findHost: async (handle) => (handle === 'brian' ? brian : null),
    countGames: async () => counts,
    specIds: () => ['xiangqi', 'jieqi'],
    post: async (host, body) => {
      calls.posts.push({ host, body });
      return { status: 201, body: { seek: { id: 'seek_1' } } };
    },
    accept: async (player, seekId) => {
      calls.accepts.push({ player, seekId });
      return {
        status: 201,
        body: { roomId: 'room_1', url: '/xiangqi/room_1', seat: 'red', gameSpecId: 'xiangqi' },
      };
    },
    cancel: async (_host, seekId) => {
      calls.cancels.push(seekId);
    },
    started: (player, game) => {
      calls.started.push({ player, game });
    },
    ...overrides,
  };
  return { deps, calls };
}

test('host off: no handle, no account, or correspondence off is a 404 everywhere', async () => {
  for (const overrides of [
    { hostHandle: () => null },
    { findHost: async () => null },
    { correspondenceEnabled: () => false },
  ] satisfies Array<Partial<HostDeps>>) {
    const { deps, calls } = harness(overrides);
    assert.deepEqual(await hostInfoResult(me, deps), {
      status: 404,
      body: { error: 'host_disabled' },
    });
    assert.equal((await hostInfoResult(null, deps)).status, 404);
    const posted = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
    assert.equal(posted.status, 404);
    assert.equal(calls.posts.length, 0);
    assert.deepEqual(await listHostStandingSeeks(me, deps), []);
    assert.equal((await viewHostStandingSeekResult(me, 'xiangqi', deps)).status, 404);
    assert.equal(await anonymousHostStandingPreview('xiangqi', deps), null);
  }
});

// Migration 225 renamed the host account while the env var still named the old
// handle; findHost follows the reservation, and the card shows the new handle.
test("an env var naming the host's old handle still finds him under the new one", async () => {
  const renamed = {
    id: 'u-brian',
    handle: 'brianhliou',
    displayName: 'Brian H. Liou',
  } as UserAccount;
  const { deps, calls } = harness({
    hostHandle: () => 'brianhliou-dev',
    findHost: async (handle) =>
      handle === 'brianhliou-dev' || handle === 'brianhliou' ? renamed : null,
  });
  const info = await hostInfoResult(me, deps);
  assert.equal(info.status, 200);
  assert.deepEqual(info.body.host, { handle: 'brianhliou', displayName: 'Brian H. Liou' });
  assert.equal(info.body.canPlay, true);
  assert.equal((await hostInfoResult(renamed, deps)).body.isHost, true);
  const posted = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
  assert.equal(posted.status, 201);
  assert.equal(calls.posts[0]?.host.id, 'u-brian');
});

test('a guest sees the card terms but cannot start a game', async () => {
  const { deps, calls } = harness();
  const info = await hostInfoResult(null, deps);
  assert.equal(info.status, 200);
  assert.equal(info.body.signedIn, false);
  assert.deepEqual(info.body.host, { handle: 'brian', displayName: 'Brian' });
  assert.equal(info.body.daysPerMove, HOST_DAYS_PER_MOVE);
  assert.deepEqual(info.body.gameSpecIds, ['xiangqi', 'jieqi']);

  const posted = await hostChallengeResult(null, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(posted, { status: 401, body: { error: 'not_signed_in' } });
  assert.equal(calls.posts.length, 0);
});

test('the host cannot challenge himself', async () => {
  const { deps, calls } = harness();
  const info = await hostInfoResult(brian, deps);
  assert.equal(info.body.isHost, true);
  assert.equal(info.body.canPlay, false);
  const posted = await hostChallengeResult(brian, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(posted, { status: 400, body: { error: 'cannot_challenge_self' } });
  assert.equal(calls.posts.length, 0);
});

test('a variant the host does not offer is refused before any seek', async () => {
  const { deps, calls } = harness();
  const posted = await hostChallengeResult(me, { gameSpecId: 'dark-chess' }, deps);
  assert.deepEqual(posted, { status: 400, body: { error: 'host_unsupported_spec' } });
  assert.equal(calls.posts.length, 0);
});

test('per-variant cap: an active game in one variant refuses only that variant and keeps others open', async () => {
  const { deps, calls } = harness({
    counts: { total: 3, withPlayer: 1, activeSpecsWithPlayer: ['xiangqi'] },
  });
  const info = await hostInfoResult(me, deps);
  assert.equal(info.body.canPlay, true);
  assert.equal(info.body.reason, null);
  assert.equal(info.body.activeWithYou, 1);
  assert.deepEqual(info.body.activeSpecsWithYou, ['xiangqi']);

  const refused = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(refused, {
    status: 409,
    body: { error: 'host_spec_active', gameSpecId: 'xiangqi' },
  });
  assert.equal(calls.posts.length, 0);

  const allowed = await hostChallengeResult(me, { gameSpecId: 'jieqi' }, deps);
  assert.equal(allowed.status, 201);
  assert.equal(calls.posts.length, 1);
});

test('when every host variant is already active with the player, GET reports canPlay false', async () => {
  const { deps, calls } = harness({
    specIds: () => ['xiangqi'],
    counts: { total: 4, withPlayer: 1, activeSpecsWithPlayer: ['xiangqi'] },
  });
  const info = await hostInfoResult(me, deps);
  assert.equal(info.body.canPlay, false);
  assert.equal(info.body.reason, 'host_spec_active');
  assert.deepEqual(info.body.activeSpecsWithYou, ['xiangqi']);

  const refused = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(refused, {
    status: 409,
    body: { error: 'host_spec_active', gameSpecId: 'xiangqi' },
  });
  assert.equal(calls.posts.length, 0);
});

test('the host at thirty active games refuses everyone', async () => {
  const { deps, calls } = harness({
    counts: { total: HOST_MAX_ACTIVE_GAMES, withPlayer: 0, activeSpecsWithPlayer: [] },
  });
  const info = await hostInfoResult(me, deps);
  assert.equal(info.body.canPlay, false);
  assert.equal(info.body.reason, 'host_full');
  const posted = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(posted, {
    status: 409,
    body: { error: 'host_full', limit: HOST_MAX_ACTIVE_GAMES },
  });
  assert.equal(calls.posts.length, 0);
});

test('one below the total cap with a free variant still plays with one game in another variant', async () => {
  const { deps } = harness({
    specIds: () => ['xiangqi', 'jieqi', 'banqi'],
    counts: {
      total: HOST_MAX_ACTIVE_GAMES - 1,
      withPlayer: 1,
      activeSpecsWithPlayer: ['jieqi'],
    },
  });
  const info = await hostInfoResult(me, deps);
  assert.equal(info.body.canPlay, true);
  assert.equal(info.body.reason, null);
  assert.equal((await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps)).status, 201);
});

test('per-player cap: two games with the host refuse a third in a free variant, everywhere', async () => {
  const enabledSpecs = ['xiangqi', 'jieqi', 'banqi'];
  const { deps, calls } = harness({
    specIds: () => enabledSpecs,
    counts: {
      total: 4,
      withPlayer: HOST_MAX_GAMES_PER_PLAYER,
      activeSpecsWithPlayer: ['jieqi', 'banqi'],
    },
  });
  assert.equal(HOST_MAX_GAMES_PER_PLAYER, 2);
  const info = await hostInfoResult(me, deps);
  assert.equal(info.body.canPlay, false);
  assert.equal(info.body.reason, 'player_limit_reached');
  assert.equal((info.body.limits as { perPlayer?: number }).perPlayer, 2);

  const refused = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(refused, {
    status: 409,
    body: { error: 'player_limit_reached', limit: HOST_MAX_GAMES_PER_PLAYER },
  });
  assert.equal(calls.posts.length, 0);

  // The standing seeks stay listed for that player, greyed with the player limit
  // (it outranks the variants already going), and the accept view refuses.
  const listed = await listHostStandingSeeks(me, deps);
  assert.deepEqual(
    listed.map((s) => [s.gameSpecId, s.unavailableReason]),
    [
      ['xiangqi', 'player_limit_reached'],
      ['jieqi', 'player_limit_reached'],
      ['banqi', 'player_limit_reached'],
    ],
  );
  const view = await viewHostStandingSeekResult(me, 'xiangqi', deps);
  assert.equal(view.body.canAccept, false);
  assert.equal(view.body.hostPlayerLimit, true);
});

test('the host takes the side the player did not pick; random stays random', async () => {
  const cases: Array<[unknown, string]> = [
    ['first', 'second'],
    ['second', 'first'],
    ['random', 'random'],
    [undefined, 'random'],
    ['nonsense', 'random'],
  ];
  for (const [side, hostSide] of cases) {
    const { deps, calls } = harness();
    await hostChallengeResult(me, { gameSpecId: 'jieqi', side }, deps);
    assert.equal(calls.posts[0]?.body.preferredColor, hostSide, `player side ${String(side)}`);
  }
});

test('a start posts a casual 3-day private seek as the host and accepts it as the player', async () => {
  const { deps, calls } = harness();
  const result = await hostChallengeResult(
    me,
    { gameSpecId: 'xiangqi', side: 'first', daysPerMove: 7, rated: true },
    deps,
  );
  assert.equal(result.status, 201);
  assert.deepEqual(result.body, {
    roomId: 'room_1',
    url: '/xiangqi/room_1',
    seat: 'red',
    gameSpecId: 'xiangqi',
    daysPerMove: HOST_DAYS_PER_MOVE,
    rated: false,
    host: { handle: 'brian', displayName: 'Brian' },
  });
  // The body's own daysPerMove and rated are ignored: the terms are fixed.
  assert.equal(calls.posts.length, 1);
  assert.equal(calls.posts[0]?.host, brian);
  assert.deepEqual(calls.posts[0]?.body, {
    gameSpecId: 'xiangqi',
    daysPerMove: 3,
    preferredColor: 'second',
    targetUserId: me.id,
    rated: false,
  });
  assert.deepEqual(calls.accepts, [{ player: me, seekId: 'seek_1' }]);
  assert.deepEqual(calls.cancels, []);
});

test('a refused post passes its answer through and accepts nothing', async () => {
  const { deps, calls } = harness({
    post: async () => ({ status: 403, body: { error: 'challenge_blocked' } }),
  });
  const result = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(result, { status: 403, body: { error: 'challenge_blocked' } });
  assert.equal(calls.accepts.length, 0);
});

test('a refused accept withdraws the host seek so it never stands', async () => {
  const { deps, calls } = harness({
    accept: async () => ({ status: 503, body: { error: 'server_draining' } }),
  });
  const result = await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, deps);
  assert.deepEqual(result, { status: 503, body: { error: 'server_draining' } });
  assert.deepEqual(calls.cancels, ['seek_1']);
});

test('the host plays FFQ once players may, and never while its flag is off', () => {
  const before = process.env.MISTBOARD_FFQ_BANQI_ENABLED;
  try {
    process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'true';
    assert.ok(hostSpecIds().includes('ffq-banqi'));
    assert.ok(!hostSpecIds(() => false).includes('ffq-banqi'));
    process.env.MISTBOARD_FFQ_BANQI_ENABLED = 'false';
    assert.ok(!hostSpecIds().includes('ffq-banqi'));
    assert.ok(!hostSpecIds(() => true).includes('ffq-banqi'), 'the tenant flag still gates it');
  } finally {
    if (before === undefined) delete process.env.MISTBOARD_FFQ_BANQI_ENABLED;
    else process.env.MISTBOARD_FFQ_BANQI_ENABLED = before;
  }
});

test('a started host game is recorded once for the funnel; a refused one is not', async () => {
  const ok = harness();
  await hostChallengeResult(me, { gameSpecId: 'xiangqi', side: 'first' }, ok.deps);
  assert.deepEqual(ok.calls.started, [
    { player: me, game: { gameSpecId: 'xiangqi', side: 'first', roomId: 'room_1' } },
  ]);
  const refused = harness({ accept: async () => ({ status: 409, body: { error: 'nope' } }) });
  await hostChallengeResult(me, { gameSpecId: 'xiangqi' }, refused.deps);
  assert.deepEqual(refused.calls.started, []);
});

test('standing host seek ids round-trip; the parse reads only the prefix', () => {
  for (const specId of HOST_STANDING_SEEK_SPECS) {
    const id = hostStandingSeekId(specId);
    assert.equal(id, `host-standing:${specId}`);
    assert.equal(parseHostStandingSeekId(id), specId);
  }
  // Whether the host plays the variant is the caller's check (hostStandingSpecIds).
  assert.equal(parseHostStandingSeekId('host-standing:'), null);
  assert.equal(parseHostStandingSeekId('seek_123'), null);
});

test('the standing seeks are a curated spotlight, in its order', () => {
  assert.deepEqual(HOST_STANDING_SEEK_SPECS, [
    'xiangqi',
    'jieqi',
    'duck-xiangqi',
    'banqi',
    'three-kingdoms-banqi',
    'dark-xiangqi',
    'dark-chess',
    'chinese-checkers',
    'go',
    'jungle-flip',
  ]);
});

test('hostStandingSpecIds keeps the spotlight order and drops what the host card does not offer', () => {
  const reversed = [...HOST_STANDING_SEEK_SPECS].reverse();
  assert.deepEqual(hostStandingSpecIds([...reversed, 'dark-chess', 'gomoku']), [
    ...HOST_STANDING_SEEK_SPECS,
  ]);
  assert.deepEqual(hostStandingSpecIds(['dark-chess', 'banqi', 'gomoku', 'xiangqi']), [
    'xiangqi',
    'banqi',
    'dark-chess',
  ]);
  // Launch gates come through the host card's own list.
  for (const specId of hostStandingSpecIds()) assert.ok(hostSpecIds().includes(specId));
});

test('listHostStandingSeeks: priority order, per-spec exclusion, host cap, guest and host self-view', async () => {
  const now = new Date('2026-12-07T00:00:00.000Z');
  const enabledSpecs = ['banqi', 'go', 'jieqi', 'xiangqi', 'ffq-banqi', 'dark-chess'];

  // Signed-out viewer sees all enabled standing specs in priority order.
  const guestHarness = harness({ specIds: () => enabledSpecs });
  const guestSeeks = await listHostStandingSeeks(null, guestHarness.deps, now);
  assert.deepEqual(
    guestSeeks.map((s) => s.id),
    [
      'host-standing:xiangqi',
      'host-standing:jieqi',
      'host-standing:banqi',
      'host-standing:dark-chess',
      'host-standing:go',
    ],
  );
  assert.deepEqual(guestSeeks[0], {
    id: 'host-standing:xiangqi',
    gameSpecId: 'xiangqi',
    daysPerMove: HOST_DAYS_PER_MOVE,
    preferredColor: 'random',
    rated: false,
    // The username, not the display name ('Brian'): decided 2026-12-13.
    creatorName: 'Brian',
    creatorHandle: 'brian',
    creatorUserId: 'u-brian',
    createdAt: now,
    isHostStanding: true,
  });

  // Signed-in non-host viewer keeps a spec already active against the host,
  // greyed with host_spec_active; the others carry no reason.
  const playerHarness = harness({
    specIds: () => enabledSpecs,
    counts: { total: 4, withPlayer: 1, activeSpecsWithPlayer: ['dark-chess'] },
  });
  const playerSeeks = await listHostStandingSeeks(me, playerHarness.deps, now);
  assert.deepEqual(
    playerSeeks.map((s) => [s.gameSpecId, s.unavailableReason]),
    [
      ['xiangqi', undefined],
      ['jieqi', undefined],
      ['banqi', undefined],
      ['dark-chess', 'host_spec_active'],
      ['go', undefined],
    ],
  );
  assert.ok(!('unavailableReason' in (playerSeeks[0] ?? {})));

  // Host self-view gets all enabled standing specs with creatorUserId === host.id.
  const hostSeeks = await listHostStandingSeeks(brian, playerHarness.deps, now);
  assert.deepEqual(
    hostSeeks.map((s) => s.gameSpecId),
    ['xiangqi', 'jieqi', 'banqi', 'dark-chess', 'go'],
  );
  assert.ok(hostSeeks.every((s) => s.creatorUserId === brian.id && s.isHostStanding === true));
  assert.ok(hostSeeks.every((s) => s.unavailableReason === undefined));

  // Host at the total cap: signed-out viewers and the host see none; a signed-in
  // player sees every seek greyed with host_full, which outranks a variant already
  // going but not the player limit.
  const fullHarness = harness({
    specIds: () => enabledSpecs,
    counts: { total: HOST_MAX_ACTIVE_GAMES, withPlayer: 1, activeSpecsWithPlayer: ['jieqi'] },
  });
  assert.deepEqual(await listHostStandingSeeks(null, fullHarness.deps, now), []);
  assert.deepEqual(await listHostStandingSeeks(brian, fullHarness.deps, now), []);
  const fullSeeks = await listHostStandingSeeks(me, fullHarness.deps, now);
  assert.deepEqual(
    fullSeeks.map((s) => [s.gameSpecId, s.unavailableReason]),
    [
      ['xiangqi', 'host_full'],
      ['jieqi', 'host_full'],
      ['banqi', 'host_full'],
      ['dark-chess', 'host_full'],
      ['go', 'host_full'],
    ],
  );
  const fullAndCapped = harness({
    specIds: () => enabledSpecs,
    counts: {
      total: HOST_MAX_ACTIVE_GAMES,
      withPlayer: HOST_MAX_GAMES_PER_PLAYER,
      activeSpecsWithPlayer: ['jieqi', 'go'],
    },
  });
  assert.ok(
    (await listHostStandingSeeks(me, fullAndCapped.deps, now)).every(
      (s) => s.unavailableReason === 'player_limit_reached',
    ),
  );
});

test('viewHostStandingSeekResult & anonymousHostStandingPreview reflect eligibility and caps', async () => {
  const open = harness({ specIds: () => ['xiangqi', 'jieqi'] });
  const view = await viewHostStandingSeekResult(me, 'xiangqi', open.deps);
  assert.equal(view.status, 200);
  assert.deepEqual(view.body, {
    id: 'host-standing:xiangqi',
    gameSpecId: 'xiangqi',
    daysPerMove: HOST_DAYS_PER_MOVE,
    preferredColor: 'random',
    rated: false,
    visibility: 'public',
    challengerName: 'Brian',
    challengerHandle: 'brian',
    isMine: false,
    isHostStanding: true,
    canAccept: true,
    canDecline: false,
    expired: false,
    expiresAt: null,
  });

  // Disabled spec is 404.
  assert.equal((await viewHostStandingSeekResult(me, 'banqi', open.deps)).status, 404);
  assert.equal(await anonymousHostStandingPreview('banqi', open.deps), null);

  // Anonymous preview works when active.
  assert.deepEqual(await anonymousHostStandingPreview('xiangqi', open.deps), {
    gameSpecId: 'xiangqi',
    daysPerMove: HOST_DAYS_PER_MOVE,
    preferredColor: 'random',
    visibility: 'public',
    rated: false,
    challengerName: 'Brian',
    challengerHandle: 'brian',
  });

  // Host self-view has isMine: true and canAccept: false.
  const selfView = await viewHostStandingSeekResult(brian, 'xiangqi', open.deps);
  assert.equal(selfView.status, 200);
  assert.equal(selfView.body.isMine, true);
  assert.equal(selfView.body.canAccept, false);

  // Already active in that spec -> canAccept: false, hostSpecActive: true.
  const active = harness({
    counts: { total: 2, withPlayer: 1, activeSpecsWithPlayer: ['xiangqi'] },
  });
  const activeView = await viewHostStandingSeekResult(me, 'xiangqi', active.deps);
  assert.equal(activeView.status, 200);
  assert.equal(activeView.body.canAccept, false);
  assert.equal(activeView.body.hostSpecActive, true);

  // Host full -> canAccept: false, hostFull: true, and anonymous preview is null.
  const full = harness({
    counts: { total: HOST_MAX_ACTIVE_GAMES, withPlayer: 0, activeSpecsWithPlayer: [] },
  });
  const fullView = await viewHostStandingSeekResult(me, 'xiangqi', full.deps);
  assert.equal(fullView.status, 200);
  assert.equal(fullView.body.canAccept, false);
  assert.equal(fullView.body.hostFull, true);
  assert.equal(await anonymousHostStandingPreview('xiangqi', full.deps), null);
});
