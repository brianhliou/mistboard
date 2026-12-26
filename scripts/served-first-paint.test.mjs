import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  boardPageSamples,
  EXTRA_PATHS,
  INDEX_PATHS,
  paintsBareCopy,
  routeShape,
  samplePlayers,
} from './served-first-paint.mjs';

const page = (app) =>
  `<html><head></head><body>${app}<script type="module" src="/assets/index.js"></script></body></html>`;

test('the live shelf and rating distribution are first-paint samples in every admitted locale', () => {
  for (const path of [
    '/practice',
    '/zh-hans/practice',
    '/zh-hant/practice',
    '/player/rating-stats',
  ])
    assert.ok(EXTRA_PATHS.includes(path), path);
});

test('flags the classless crawler copy /players painted before 2026-10-17', () => {
  // Planted failure: the shape prod served, text with no class and no wrapper.
  assert.equal(
    paintsBareCopy(
      page(
        '<div id="app"><main><h1>Xiangqi players</h1><ol><li>Meng Fanrui</li></ol></main></div>',
      ),
    ),
    true,
  );
});

test('passes the same copy inside the crawler-copy wrapper, baked markup, and the empty shell', () => {
  assert.equal(
    paintsBareCopy(
      page(
        '<div id="app"><div class="crawler-copy"><main><h1>Xiangqi players</h1></main></div></div>',
      ),
    ),
    false,
  );
  assert.equal(
    paintsBareCopy(
      page(
        '<div id="app" class="landing-page"><main class="article-page"><h1>Rules</h1></main></div>',
      ),
    ),
    false,
  );
  assert.equal(paintsBareCopy(page('<div id="app"></div>')), false);
});

// Known blind spot: a copy with a single stray class passes, as does a page
// whose classes exist but whose stylesheet the client brings late; the second
// is the stylesheet half of the same script (unlinkedMatchingRules).
test('groups paths by route shape, keeping the locale prefix', () => {
  assert.equal(routeShape('/players/zuo-wenjing'), '/players/*');
  assert.equal(routeShape('/zh-hans/study/abc'), '/zh-hans/study/*');
  assert.equal(routeShape('/players'), '/players');
  assert.equal(routeShape('/'), '/');
});

test('every locale index and community view is sampled as its own page kind', () => {
  for (const prefix of ['', '/zh-hans', '/zh-hant']) {
    for (const path of ['/blog', '/blog/community', '/rules']) {
      assert.ok(INDEX_PATHS.includes(`${prefix}${path}`));
      assert.equal(routeShape(`${prefix}${path}`), `${prefix}${path}`);
    }
    // Planted collision: article sampling must not displace the community view.
    assert.notEqual(
      routeShape(`${prefix}/blog/community`),
      routeShape(`${prefix}/blog/skill-vs-luck`),
    );
  }
});

test('first-paint samples cover the unsitemapped board templates and reject a missing public sample', () => {
  const samples = {
    games: [{ kind: 'historical', id: 'hxq_public' }],
    puzzles: [{ id: 'puzzle' }],
    players: [{ handle: 'public-player' }],
  };
  assert.deepEqual(boardPageSamples(samples), [
    '/historical-xiangqi/game/hxq_public',
    '/puzzles/puzzle',
    '/@/public-player',
  ]);
  for (const key of ['games', 'puzzles', 'players'])
    assert.throws(() => boardPageSamples({ ...samples, [key]: [] }), /needs a public/);
  assert.throws(
    () => boardPageSamples({ ...samples, games: [{ kind: 'mistboard', id: 'live' }] }),
    /needs a public/,
  );
});

const ladders = (players) => {
  const requested = [];
  const fetchJson = async (path) => {
    requested.push(path);
    const timeClass = new URL(path, 'http://ladder.test').searchParams.get('timeClass') ?? 'blitz';
    return {
      leaderboard: players[timeClass] ?? [],
      bucket: { variant: 'xiangqi', timeClass },
      timeClasses: ['bullet', 'blitz', 'rapid'],
    };
  };
  return { fetchJson, requested };
};

test('the profile sample comes from the default ladder when it has a player', async () => {
  const { fetchJson, requested } = ladders({ blitz: [{ handle: 'blitz-player' }] });
  assert.deepEqual(await samplePlayers(fetchJson), [{ handle: 'blitz-player' }]);
  assert.deepEqual(requested, ['/api/leaderboard?variant=xiangqi&limit=1']);
});

test('an empty default ladder falls back to another time class (#979)', async () => {
  const { fetchJson, requested } = ladders({ rapid: [{ handle: 'rapid-player' }] });
  assert.deepEqual(await samplePlayers(fetchJson), [{ handle: 'rapid-player' }]);
  assert.deepEqual(requested, [
    '/api/leaderboard?variant=xiangqi&limit=1',
    '/api/leaderboard?variant=xiangqi&limit=1&timeClass=bullet',
    '/api/leaderboard?variant=xiangqi&limit=1&timeClass=rapid',
  ]);
});

test('no player on any ladder leaves the profile sample empty', async () => {
  assert.deepEqual(await samplePlayers(ladders({}).fetchJson), []);
});
