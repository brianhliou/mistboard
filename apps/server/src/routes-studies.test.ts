import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  ADMIN_ONLY_STUDY_SPEC_IDS,
  createGomokuRoomState,
  type GameSpecId,
  gomokuFen,
} from '@mistboard/game';
import { close, getPool, init } from './persistence-db.js';
import {
  adminOnlyStudyVariantAdmits,
  parseChapterTags,
  setAdminOnlyStudyGateForTests,
  tryHandle,
} from './routes/studies.js';
import { studyHasAdminOnlyChapter } from './study-admin-only.js';

type ResponseCapture = { body: string; headers: Record<string, string>; status: number | null };

test('a released study card is dated by its release, and never names the release time', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  setAdminOnlyStudyGateForTests(async () => false);
  t.after(() => setAdminOnlyStudyGateForTests(null));
  const row = (id: string, visibility: string, releaseAt: Date | null) => ({
    id,
    owner_id: 'user_mistboard',
    slug: null,
    name: id,
    description: '',
    i18n: {},
    owner_handle: 'mistboard',
    owner_display_name: 'Mistboard',
    chapter_count: '1',
    chapter_preview: [{ name: 'Chapter 1', i18n: {} }],
    preview_board: null,
    like_count: '0',
    visibility,
    release_at: releaseAt,
    featured_at: null,
    created_at: new Date('2026-11-01T12:00:00Z'),
    updated_at: new Date('2026-11-01T12:00:00Z'),
  });
  t.mock.method(getPool(), 'query', async () => ({
    rows: [
      row('released', 'unlisted', new Date('2026-11-09T16:00:00Z')),
      row('plain', 'public', null),
    ],
  }));
  const response = captureResponse();
  await tryHandle(
    {},
    { method: 'GET', url: '/api/studies/public', headers: {} } as IncomingMessage,
    response,
    '/api/studies/public',
  );
  assert.equal(response.status, 200);
  const { studies } = JSON.parse(response.body) as { studies: Record<string, unknown>[] };
  assert.deepEqual(
    studies.map((study) => [study.id, study.visibility, study.createdAt]),
    [
      ['released', 'public', '2026-11-09T16:00:00.000Z'],
      ['plain', 'public', '2026-11-01T12:00:00.000Z'],
    ],
  );
  assert.doesNotMatch(response.body, /release_?at/i);
});

test('the classical tab serves the collections as full cards in reading order, paged', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  setAdminOnlyStudyGateForTests(async () => false);
  t.after(() => setAdminOnlyStudyGateForTests(null));
  const now = new Date('2026-11-17T12:00:00Z');
  const row = (id: string, name: string, owner = 'mistboard') => ({
    id,
    owner_id: `user_${owner}`,
    slug: null,
    name,
    description: '',
    i18n: {},
    owner_handle: owner,
    owner_display_name: owner === 'mistboard' ? 'Mistboard' : owner,
    chapter_count: '10',
    chapter_preview: [{ name: 'Chapter 1', i18n: {} }],
    preview_board: null,
    like_count: '2',
    visibility: 'public',
    featured_at: null,
    created_at: now,
    updated_at: now,
  });
  const newest = Array.from({ length: 31 }, (_, i) =>
    row(`engine${i}`, 'AB-JChess vs jqe, all 600 games'),
  );
  const elegant = Array.from({ length: 6 }, (_, i) => {
    const name = `Elegant Pastime Manual, Vol. ${i + 1}: 90 classical compositions`;
    return i === 1
      ? { ...row(`elegant${i + 1}`, '适情雅趣 卷二'), i18n: { en: { name } } }
      : row(`elegant${i + 1}`, name);
  });
  // The reading order the All studies shelf showed before it became a tab.
  const classics = [
    row('uXnuObfx', 'Seven Stars', 'teacher'),
    ...elegant,
    row('9IIMlPp1', 'Secret in the Tangerine: 137 classical compositions'),
    row('vQveCryp', 'Deep Abyss, Wide Sea: 315 classical compositions'),
    row('SsKhaRTs', 'Dream of Divine Strategy: 152 classical compositions'),
    row('plum', 'Plum Blossom Spring: 50 classical games'),
    row('bamboo', 'Bamboo Fragrance Studio Manual: 208 classical compositions'),
    row('rhrGqFnM', 'Eighteen Variations of the Golden Roc'),
    row('forest', 'Forest of Affairs: 2 classical games'),
    row('Dfi3NpRE', 'Secret in the Tangerine, Vol. 1'),
    row('XBQuhA9n', 'Secret in the Tangerine, Vol. 2'),
  ];
  const audits = [
    row('audit1', 'What the solver found: 47 classical compositions'),
    row('audit2', 'Nine records whose printed line does not hold: classical compositions'),
    row('audit3', '渊深海阔 第217局: classical compositions'),
  ];
  const candidates = [
    ...newest,
    ...audits,
    ...[...classics].reverse(),
    row('player', 'My classical compositions', 'player'),
  ];
  let classicalQueries = 0;
  t.mock.method(getPool(), 'query', async (sql: string, params: unknown[] = []) => {
    // Privacy is the SQL's job: only publicly listable studies are candidates.
    assert.match(sql, /s\.visibility = 'public'/);
    assert.match(sql, /u\.closed_at IS NULL/);
    if (!sql.includes('ANY($1::text[])')) return { rows: newest.slice(0, 31) };
    classicalQueries++;
    assert.doesNotMatch(sql, /OFFSET/, 'the whole set is ranked before the page is cut');
    const pattern = typeof params[1] === 'string' ? params[1] : undefined;
    if (pattern) assert.match(sql, /s\.name ILIKE \$2/);
    const needle = pattern?.replaceAll('%', '').toLowerCase();
    return {
      rows: needle
        ? candidates.filter((study) => study.name.toLowerCase().includes(needle))
        : candidates,
    };
  });
  const read = async (path: string, query: string) => {
    const response = captureResponse();
    assert.equal(
      await tryHandle(
        {},
        { method: 'GET', url: `${path}?${query}`, headers: {} } as IncomingMessage,
        response,
        path,
      ),
      true,
    );
    assert.equal(response.status, 200);
    return JSON.parse(response.body) as {
      studies: Array<Record<string, unknown> & { id: string }>;
      hasMore: boolean;
      classicalStudies?: unknown;
    };
  };
  const ids = (body: { studies: Array<{ id: string }> }) => body.studies.map((study) => study.id);

  const body = await read('/api/studies/classical', 'limit=30');
  assert.deepEqual(
    ids(body),
    classics.map((study) => study.id),
  );
  assert.equal(body.hasMore, false);
  // A full card, the same shape the All studies and Recommended grids render.
  const seven = body.studies[0]!;
  assert.deepEqual(seven.owner, {
    handle: 'teacher',
    displayName: 'teacher',
    title: null,
    flair: null,
  });
  assert.equal(seven.likeCount, 2);
  assert.equal(seven.chapterCount, 10);
  assert.deepEqual(seven.chapterPreview, [{ name: 'Chapter 1', i18n: {} }]);
  assert.deepEqual(seven.chapterNames, ['Chapter 1']);
  assert.equal(seven.visibility, 'public');
  assert.equal(seven.previewBoard, null);
  assert.deepEqual(body.studies[2]!.i18n, elegant[1]!.i18n);

  const firstPage = await read('/api/studies/classical', 'limit=10');
  assert.deepEqual(
    ids(firstPage),
    classics.slice(0, 10).map((study) => study.id),
  );
  assert.equal(firstPage.hasMore, true);
  const secondPage = await read('/api/studies/classical', 'limit=10&offset=10');
  assert.deepEqual(
    ids(secondPage),
    classics.slice(10).map((study) => study.id),
  );
  assert.equal(secondPage.hasMore, false);
  const search = await read('/api/studies/classical', 'q=tangerine');
  assert.deepEqual(ids(search), ['9IIMlPp1', 'Dfi3NpRE', 'XBQuhA9n']);

  // All studies opens straight on its list: no classical shelf, even when asked.
  const classicalBefore = classicalQueries;
  const index = await read('/api/studies/public', 'limit=30&classical=1');
  assert.equal(index.classicalStudies, undefined);
  assert.deepEqual(
    ids(index),
    newest.slice(0, 30).map((study) => study.id),
  );
  assert.equal(classicalQueries, classicalBefore);
});

test('study decision reads omit disabled luck and preserve the stored row for re-enabling', async (t) => {
  const previous = process.env.MISTBOARD_JIEQI_LUCK_ENABLED;
  t.after(() => {
    if (previous === undefined) delete process.env.MISTBOARD_JIEQI_LUCK_ENABLED;
    else process.env.MISTBOARD_JIEQI_LUCK_ENABLED = previous;
  });
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  const tree = {
    version: 1,
    rootFen:
      'xxxxkxxxx/9/1x5x1/x1x1x1x1x/9/9/X1X1X1X1X/1X5X1/9/XXXXKXXXX w R2A2C2P5N2B2r2a2c2p5n2b2 0 1 prnabpbrccppanpCNPNAPAPBRPPRCB',
    root: { children: [{ uci: 'i4i5', children: [] }] },
  };
  const decisions = [{ ply: 1, mover: 'red', playedWin: 50, realizedWin: 62 }];
  t.mock.method(getPool(), 'query', async (sql: string) => {
    if (sql.includes('FROM study_chapters c JOIN studies'))
      return {
        rows: [
          {
            chapter_id: 'c',
            visibility: 'public',
            owner_id: 'owner',
            variant: 'jieqi',
            root: tree,
            engine_id: 'offline',
            source: 'match',
            decisions,
            updated_at: new Date(),
          },
        ],
      };
    if (sql.includes('LEFT JOIN study_chapters')) return { rows: [{ variant: 'jieqi' }] };
    assert.fail(`Unexpected study query: ${sql}`);
  });
  const read = async () => {
    const response = captureResponse();
    assert.equal(
      await tryHandle(
        {},
        { method: 'GET', headers: {} } as IncomingMessage,
        response,
        '/api/studies/s/chapters/c/decisions',
      ),
      true,
    );
    assert.equal(response.status, 200);
    return JSON.parse(response.body);
  };
  delete process.env.MISTBOARD_JIEQI_LUCK_ENABLED;
  const enabled = await read();
  assert.deepEqual(enabled, { engineId: 'offline', source: 'match', decisions });
  process.env.MISTBOARD_JIEQI_LUCK_ENABLED = 'false';
  const disabled = await read();
  assert.doesNotMatch(JSON.stringify(disabled), /"(?:realizedWin|luck|netLuck|totalLuck)"/);
  assert.deepEqual(disabled.decisions, [{ ply: 1, mover: 'red', playedWin: 50 }]);
  process.env.MISTBOARD_JIEQI_LUCK_ENABLED = 'true';
  assert.deepEqual(await read(), enabled);
});

test('the Recommended list filters by game, and an unknown game is refused before any read', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  setAdminOnlyStudyGateForTests(async () => false);
  t.after(() => setAdminOnlyStudyGateForTests(null));
  const calls: { sql: string; values: unknown[] }[] = [];
  t.mock.method(getPool(), 'query', async (sql: string, values: unknown[] = []) => {
    calls.push({ sql, values });
    return { rows: [] };
  });
  const get = async (url: string) => {
    const response = captureResponse();
    const path = url.split('?')[0]!;
    await tryHandle({}, { method: 'GET', url, headers: {} } as IncomingMessage, response, path);
    return response;
  };

  for (const bad of ['not-a-game', '', 'XIANGQI']) {
    const refused = await get(`/api/studies/staff?variant=${encodeURIComponent(bad)}`);
    assert.equal(refused.status, 400, `variant=${bad}`);
    assert.deepEqual(JSON.parse(refused.body), { error: 'invalid_variant' });
  }
  assert.equal(calls.length, 0, 'an unknown game reads nothing');

  const filtered = await get('/api/studies/staff?variant=banqi&limit=3');
  assert.equal(filtered.status, 200);
  const list = calls.find((call) => call.sql.includes('featured_at IS NOT NULL'));
  assert.ok(list, 'the staff list query ran');
  assert.ok(list.values.includes('banqi'), 'the game is a bound parameter');
  assert.match(list.sql, /NOT EXISTS \(SELECT 1 FROM study_chapters vc/);

  calls.length = 0;
  const unfiltered = await get('/api/studies/staff');
  assert.equal(unfiltered.status, 200);
  const all = calls.find((call) => call.sql.includes('featured_at IS NOT NULL'));
  assert.ok(all);
  assert.doesNotMatch(all.sql, /study_chapters vc/, 'no filter without ?variant');
});

test('Recommended curation rejects a non-admin before reading persistence', async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const response = captureResponse();
    const request = {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as IncomingMessage;

    const handled = await tryHandle({}, request, response, '/api/admin/studies/study1/featured');

    assert.equal(handled, true);
    assert.equal(response.status, 403);
    assert.deepEqual(JSON.parse(response.body), { error: 'admin_required' });
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});

test('cloning a study requires a session', async () => {
  const response = captureResponse();
  const request = {
    method: 'POST',
    headers: {},
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as IncomingMessage;
  const handled = await tryHandle({}, request, response, '/api/studies/study1/clone');
  assert.equal(handled, true);
  // Without persistence the route answers 503 before the session check; with
  // it, 401. Either way nothing is cloned for a signed-out caller.
  assert.ok(response.status === 401 || response.status === 503, String(response.status));
});

test('chapter tags keep the allowlist and drop everything else', () => {
  assert.deepEqual(
    parseChapterTags({
      red: 'Xu Chao',
      black: 'Huang Xueqian',
      result: '1-0',
      event: '2019 World Championship',
      date: '2019-11-24',
      round: '9',
      site: 'http://www.dpxq.com/x.html',
    }),
    {
      red: 'Xu Chao',
      black: 'Huang Xueqian',
      result: '1-0',
      event: '2019 World Championship',
      date: '2019-11-24',
      round: '9',
      site: 'http://www.dpxq.com/x.html',
    },
  );

  // The case that cost a whole study: PGN writes its tags capitalised, so
  // sending Red/Black/Event/Result is the natural mistake. They are not on the
  // allowlist, the write still returns 201, and the chapter stores {}. The drop
  // is deliberate (an unknown key is not a reason to reject a whole save) but it
  // is silent, which is why a caller has to read its own write back.
  assert.deepEqual(parseChapterTags({ Red: 'Xu Chao', Black: 'Huang Xueqian', Result: '1-0' }), {});

  // Gomoku's seats are Black then White; without `white` the second seat's
  // player was dropped and the embed fell back to the colour name.
  assert.deepEqual(parseChapterTags({ black: 'Rapfi Level 8', white: 'Rapfi Level 7' }), {
    black: 'Rapfi Level 8',
    white: 'Rapfi Level 7',
  });

  // Blank strings clear rather than store, and non-strings are ignored.
  assert.deepEqual(parseChapterTags({ red: '   ', black: 42, result: '1-0' }), { result: '1-0' });
  assert.deepEqual(parseChapterTags(null), {});
  assert.deepEqual(parseChapterTags(['red', 'Xu Chao']), {});

  // A finished Go game's dead stones (#1231) outgrow the 120-character cap that
  // fits a name, so `dead` keeps up to 400: every point of a 9x9 board.
  const everyPoint = Array.from(
    { length: 81 },
    (_, i) => `${'ABCDEFGHJ'[i % 9]}${1 + Math.floor(i / 9)}`,
  ).join(' ');
  assert.equal(parseChapterTags({ dead: everyPoint }).dead, everyPoint);
  assert.equal(parseChapterTags({ event: everyPoint }).event?.length, 120);
});

/** Puts Go back on the admin-only study list for one test, as before its launch. */
function regateGoStudies(t: { after(fn: () => void): void }) {
  const list = ADMIN_ONLY_STUDY_SPEC_IDS as GameSpecId[];
  list.push('go');
  t.after(() => {
    list.splice(list.indexOf('go'), 1);
  });
}

// Go studies left the admin-only list at launch (#1231): a guest reads one and a
// member creates one with the flag off. With Go put back on the list, the real
// gate (go-access.ts), not a stub, hides the same study from both.
test('a Go study is open once launched, and reads as missing on every study route when admin-only', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  const flag = process.env.MISTBOARD_GO_ENABLED;
  delete process.env.MISTBOARD_GO_ENABLED;
  t.after(() => {
    if (flag === undefined) delete process.env.MISTBOARD_GO_ENABLED;
    else process.env.MISTBOARD_GO_ENABLED = flag;
  });
  const now = new Date('2026-11-24T12:00:00Z');
  let role: 'user' | 'admin' = 'user';
  let writes = 0;
  const study = {
    id: 'gostudy',
    owner_id: 'admin',
    name: 'Go example',
    description: '',
    visibility: 'public',
    featured_at: null,
    created_at: now,
    updated_at: now,
  };
  const chapter = {
    id: 'gochapter',
    study_id: 'gostudy',
    name: 'Level 7 vs level 8',
    variant: 'go',
    orientation: 'black',
    root: { version: 1, rootFen: '9/9/9/9/9/9/9/9/9 b 0 0,0 7.5', root: { children: [] } },
    tags: { result: 'W+6.5', dead: 'C3 D4' },
    version: 1,
  };
  const query = async (sql: string) => {
    if (sql.includes('UPDATE account_sessions')) {
      return { rows: [{ id: role, handle: role, display_name: role, account_role: role }] };
    }
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('INSERT INTO')) {
      writes++;
      return { rows: [] };
    }
    if (sql.includes('SELECT c.variant FROM studies s')) return { rows: [{ variant: 'go' }] };
    if (sql.includes('FROM study_likes'))
      return { rows: [{ like_count: '0', liked_by_viewer: false }] };
    if (sql.includes('FROM study_chapter_analysis') || sql.includes('FROM study_chapter_decisions'))
      return { rows: [] };
    if (sql.includes('FROM studies s')) return { rows: [study] };
    if (sql.includes('FROM study_chapters')) return { rows: [chapter] };
    return { rows: [] };
  };
  t.mock.method(getPool(), 'query', query);
  t.mock.method(getPool(), 'connect', async () => ({ query, release() {} }));

  async function get(path: string, cookie?: string) {
    const response = captureResponse();
    const request = {
      method: 'GET',
      url: path,
      headers: cookie ? { cookie } : {},
    } as IncomingMessage;
    assert.equal(await tryHandle({}, request, response, path), true);
    return response;
  }
  const paths = [
    '/api/studies/gostudy',
    '/api/studies/gostudy/chapters/gochapter',
    '/api/studies/gostudy/chapters/gochapter/analysis',
    '/api/studies/gostudy/chapters/gochapter/decisions',
  ];
  const cookie = 'mistboard_session=member.test-token';
  // The bare chapter path answers edits only (PATCH, DELETE), so a read of it is
  // not one of the launched pages; hidden, it still has to look absent.
  for (const path of paths.filter((path) => !path.endsWith('/gochapter'))) {
    for (const who of [undefined, cookie]) {
      const response = await get(path, who);
      // The fixture stores no bot decisions, which that route answers with 204.
      const expected = path.endsWith('/decisions') ? 204 : 200;
      assert.equal(response.status, expected, `launched: ${who ? 'member' : 'guest'} ${path}`);
    }
  }

  regateGoStudies(t);
  for (const path of paths) {
    for (const who of [undefined, cookie]) {
      const response = await get(path, who);
      assert.equal(response.status, 404, `${who ? 'member' : 'guest'} ${path}`);
      assert.ok(!response.body.includes('W+6.5'), 'nothing of the chapter leaks');
    }
  }

  // A member cannot create one either: the same refusal an unknown variant gets.
  const create = async () => {
    const request = Readable.from([
      JSON.stringify({
        name: 'Go lesson',
        visibility: 'public',
        chapter: { name: 'One', variant: 'go', root: chapter.root },
      }),
    ]) as IncomingMessage;
    request.method = 'POST';
    request.headers = { cookie };
    const response = captureResponse();
    assert.equal(await tryHandle({}, request, response, '/api/studies'), true);
    return response;
  };
  const refused = await create();
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(refused.body), { error: 'unsupported_variant' });
  assert.equal(writes, 0);

  // An admin reads it, chapter tags included.
  role = 'admin';
  const read = await get('/api/studies/gostudy', cookie);
  assert.equal(read.status, 200, read.body);
  assert.equal(JSON.parse(read.body).chapters[0].variant, 'go');
  const created = await create();
  assert.equal(created.status, 201, created.body);
});

test('admin-only study variants admit by their own rule, else admins only', (t) => {
  // Launched Go is no longer one, so the crawler surfaces serve its studies.
  assert.equal(studyHasAdminOnlyChapter({ chapters: [{ variant: 'go' }] }), false);
  regateGoStudies(t);
  type Viewer = Parameters<typeof adminOnlyStudyVariantAdmits>[1];
  // Only the role matters to the rule; the rest of the account is never read.
  const member = {
    id: 'm',
    handle: 'm',
    displayName: 'm',
    accountRole: 'user',
  } as unknown as Viewer;
  const admin = { ...member, accountRole: 'admin' } as unknown as Viewer;
  const flag = process.env.MISTBOARD_GO_ENABLED;
  delete process.env.MISTBOARD_GO_ENABLED;
  try {
    assert.equal(adminOnlyStudyVariantAdmits('go', null), false);
    assert.equal(adminOnlyStudyVariantAdmits('go', member), false);
    assert.equal(adminOnlyStudyVariantAdmits('go', admin), true);
    // A variant added to the admin-only list without its own rule.
    assert.equal(adminOnlyStudyVariantAdmits('some-new-variant', member), false);
    assert.equal(adminOnlyStudyVariantAdmits('some-new-variant', admin), true);
    // The crawler surfaces (page meta, oEmbed, sitemap) skip a study on this
    // predicate for everyone, admin or not.
    assert.equal(
      studyHasAdminOnlyChapter({ chapters: [{ variant: 'xiangqi' }, { variant: 'go' }] }),
      true,
    );
    assert.equal(studyHasAdminOnlyChapter({ chapters: [{ variant: 'gomoku' }] }), false);
  } finally {
    if (flag !== undefined) process.env.MISTBOARD_GO_ENABLED = flag;
  }
});

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    headers: {} as Record<string, string>,
    status: null as number | null,
    writeHead(status: number, headers?: Record<string, string>) {
      capture.status = status;
      capture.headers = headers ?? {};
      return capture;
    },
    end(chunk?: string) {
      capture.body += chunk ?? '';
      return capture;
    },
  };
  return capture as unknown as ServerResponse & ResponseCapture;
}

// Exercise the real route, session lookup and persistence serializers. Only the
// SQL boundary is in memory, with admin-only access explicitly denied.
test('a non-admin creates public Gomoku chapters and unknown variants fail closed', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  setAdminOnlyStudyGateForTests(async () => false);
  t.after(() => setAdminOnlyStudyGateForTests(null));
  const now = new Date('2026-11-07T12:00:00Z');
  let study: Record<string, unknown> | undefined;
  let chapter: Record<string, unknown> | undefined;
  let writes = 0;
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes('UPDATE account_sessions')) {
      return {
        rows: [{ id: 'member', handle: 'member', display_name: 'member', account_role: 'user' }],
      };
    }
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('INSERT INTO studies')) {
      writes++;
      study = {
        id: values[0],
        owner_id: values[1],
        name: values[3],
        description: values[4],
        visibility: values[6],
        featured_at: null,
        created_at: now,
        updated_at: now,
      };
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO study_chapters')) {
      chapter = {
        id: values[0],
        study_id: values[1],
        name: values[2],
        variant: values[4],
        orientation: values[5],
        root: JSON.parse(values[6] as string),
        version: 1,
      };
      return { rows: [] };
    }
    if (sql.includes('FROM study_likes'))
      return { rows: [{ like_count: '0', liked_by_viewer: false }] };
    if (sql.includes('FROM study_chapter_analysis') || sql.includes('FROM study_chapter_decisions'))
      return { rows: [] };
    if (sql.includes('FROM studies s')) return { rows: study ? [study] : [] };
    if (sql.includes('FROM study_chapters')) return { rows: chapter ? [chapter] : [] };
    assert.fail(`Unexpected study query: ${sql}`);
  };
  t.mock.method(getPool(), 'query', query);
  t.mock.method(getPool(), 'connect', async () => ({ query, release() {} }));

  async function create(variant: string, root: unknown) {
    const request = Readable.from([
      JSON.stringify({
        name: 'Gomoku lesson',
        visibility: 'public',
        chapter: { name: 'One', variant, root },
      }),
    ]) as IncomingMessage;
    request.method = 'POST';
    request.headers = { cookie: 'mistboard_session=member.test-token' };
    const response = captureResponse();
    assert.equal(await tryHandle({}, request, response, '/api/studies'), true);
    return response;
  }

  const empty = { version: 1, root: { children: [] } };
  const dealt = {
    ...empty,
    rootFen: gomokuFen(
      createGomokuRoomState('route', {
        stones: [{ square: 'h8', color: 'black' }],
        turn: 'white',
      }),
    ),
    root: { children: [{ uci: 'a1', children: [{ uci: 'o15', children: [] }] }] },
  };
  for (const root of [empty, dealt]) {
    const response = await create('gomoku', root);
    assert.equal(response.status, 201, response.body);
    const body = JSON.parse(response.body);
    assert.equal(body.study.visibility, 'public');
    assert.equal(body.chapters[0].variant, 'gomoku');
    assert.deepEqual(body.chapters[0].root, root);
    // Public studies are readable by a guest, including their saved root and line.
    const read = captureResponse();
    const request = { method: 'GET', headers: {} } as IncomingMessage;
    assert.equal(await tryHandle({}, request, read, `/api/studies/${body.study.id}`), true);
    assert.equal(read.status, 200, read.body);
    assert.deepEqual(JSON.parse(read.body).chapters[0].root, root);
  }
  const beforeRefusal = writes;
  const refused = await create('unknown-gomoku', empty);
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(refused.body), { error: 'unsupported_variant' });
  assert.equal(writes, beforeRefusal);
});

// "Add to study" on a finished Go game (go-postgame.ts) posts the game as a
// tree from the empty board at the game's komi, with a scored game's dead
// stones as the `dead` tag. A member saves one, and a guest reads back the
// same moves, root and tag the study page counts from.
test('a member saves a finished Go game as a study, moves, komi and dead stones intact', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  setAdminOnlyStudyGateForTests(async () => false);
  t.after(() => setAdminOnlyStudyGateForTests(null));
  const flag = process.env.MISTBOARD_GO_ENABLED;
  delete process.env.MISTBOARD_GO_ENABLED;
  t.after(() => {
    if (flag === undefined) delete process.env.MISTBOARD_GO_ENABLED;
    else process.env.MISTBOARD_GO_ENABLED = flag;
  });
  const now = new Date('2026-12-13T12:00:00Z');
  let study: Record<string, unknown> | undefined;
  let chapter: Record<string, unknown> | undefined;
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes('UPDATE account_sessions')) {
      return {
        rows: [{ id: 'member', handle: 'member', display_name: 'member', account_role: 'user' }],
      };
    }
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('INSERT INTO studies')) {
      study = {
        id: values[0],
        owner_id: values[1],
        name: values[3],
        description: values[4],
        visibility: values[6],
        featured_at: null,
        created_at: now,
        updated_at: now,
      };
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO study_chapters')) {
      chapter = {
        id: values[0],
        study_id: values[1],
        name: values[2],
        variant: values[4],
        orientation: values[5],
        root: JSON.parse(values[6] as string),
        tags: JSON.parse(values[8] as string),
        version: 1,
      };
      return { rows: [] };
    }
    if (sql.includes('SELECT c.variant'))
      return { rows: chapter ? [{ variant: chapter.variant }] : [] };
    if (sql.includes('FROM study_likes'))
      return { rows: [{ like_count: '0', liked_by_viewer: false }] };
    if (sql.includes('FROM study_chapter_analysis') || sql.includes('FROM study_chapter_decisions'))
      return { rows: [] };
    if (sql.includes('FROM studies s')) return { rows: study ? [study] : [] };
    if (sql.includes('FROM study_chapters')) return { rows: chapter ? [chapter] : [] };
    assert.fail(`Unexpected study query: ${sql}`);
  };
  t.mock.method(getPool(), 'query', query);
  t.mock.method(getPool(), 'connect', async () => ({ query, release() {} }));

  const root = {
    version: 1,
    rootFen: '9/9/9/9/9/9/9/9/9 b 0 0,0 7.5',
    root: {
      children: [
        {
          uci: 'E5',
          children: [
            { uci: 'D5', children: [{ uci: 'pass', children: [{ uci: 'pass', children: [] }] }] },
          ],
        },
      ],
    },
  };
  const request = Readable.from([
    JSON.stringify({
      name: 'Alice vs Go Bot Level 3',
      visibility: 'private',
      chapter: { name: 'Alice vs Go Bot Level 3', variant: 'go', root, tags: { dead: 'D5' } },
    }),
  ]) as IncomingMessage;
  request.method = 'POST';
  request.headers = { cookie: 'mistboard_session=member.test-token' };
  const created = captureResponse();
  assert.equal(await tryHandle({}, request, created, '/api/studies'), true);
  assert.equal(created.status, 201, created.body);
  const body = JSON.parse(created.body);
  assert.equal(body.study.visibility, 'private');
  assert.equal(body.chapters[0].variant, 'go');
  assert.deepEqual(body.chapters[0].root, root);
  assert.deepEqual(body.chapters[0].tags, { dead: 'D5' });

  const read = captureResponse();
  const get = {
    method: 'GET',
    headers: { cookie: 'mistboard_session=member.test-token' },
  } as IncomingMessage;
  assert.equal(await tryHandle({}, get, read, `/api/studies/${body.study.id}`), true);
  assert.equal(read.status, 200, read.body);
  const shown = JSON.parse(read.body).chapters[0];
  assert.deepEqual(shown.root, root);
  assert.deepEqual(shown.tags, { dead: 'D5' });
});

// Chinese checkers studies left the flag gate at launch (#1232): with
// MISTBOARD_CHINESE_CHECKERS_ENABLED off, a member still creates, reads and
// adds a chapter to one like any other study. The gate's own behaviour for a
// re-gated id is pinned in study-flag-gate.test.ts.
test('launched Chinese checkers studies stay open with the flag off', async (t) => {
  init('postgres://mistboard@127.0.0.1:9/never');
  t.after(close);
  // Admins pass the admin-only gate: the flag gate must still hide the study.
  setAdminOnlyStudyGateForTests(async () => true);
  t.after(() => setAdminOnlyStudyGateForTests(null));
  const saved = process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
  t.after(() => {
    if (saved === undefined) delete process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED;
    else process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = saved;
  });
  const now = new Date('2026-12-03T12:00:00Z');
  let study: Record<string, unknown> | undefined;
  let chapter: Record<string, unknown> | undefined;
  let writes = 0;
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes('UPDATE account_sessions')) {
      return {
        rows: [{ id: 'member', handle: 'member', display_name: 'member', account_role: 'user' }],
      };
    }
    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.includes('INSERT INTO studies')) {
      writes++;
      study = {
        id: values[0],
        owner_id: values[1],
        name: values[3],
        description: values[4],
        visibility: values[6],
        featured_at: null,
        created_at: now,
        updated_at: now,
      };
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO study_chapters')) {
      writes++;
      chapter = {
        id: values[0],
        study_id: values[1],
        name: values[2],
        variant: values[4],
        orientation: values[5],
        root: JSON.parse(values[6] as string),
        version: 1,
      };
      return { rows: [chapter] };
    }
    if (sql.includes('SELECT c.variant'))
      return { rows: chapter ? [{ variant: chapter.variant }] : [] };
    if (sql.includes('FROM study_likes'))
      return { rows: [{ like_count: '0', liked_by_viewer: false }] };
    if (sql.includes('FROM study_chapter_analysis') || sql.includes('FROM study_chapter_decisions'))
      return { rows: [] };
    if (sql.includes('FROM studies s')) return { rows: study ? [study] : [] };
    if (sql.includes('FROM study_chapters')) return { rows: chapter ? [chapter] : [] };
    if (sql.startsWith('UPDATE studies SET updated_at')) return { rows: [] };
    if (sql.includes('SELECT owner_id FROM studies'))
      return { rows: study ? [{ owner_id: study.owner_id }] : [] };
    assert.fail(`Unexpected study query: ${sql}`);
  };
  t.mock.method(getPool(), 'query', query);
  t.mock.method(getPool(), 'connect', async () => ({ query, release() {} }));

  const member = { cookie: 'mistboard_session=member.test-token' };
  const root = {
    version: 1,
    rootFen: 'B/BB/BBB/1BBB/1B3/6/7/6/2R2/RRRR/1RR/RR/R r',
    root: { children: [{ uci: 'g1-c5', children: [] }] },
  };
  async function post(path: string, body: unknown) {
    const request = Readable.from([JSON.stringify(body)]) as IncomingMessage;
    request.method = 'POST';
    request.headers = member;
    const response = captureResponse();
    assert.equal(await tryHandle({}, request, response, path), true);
    return response;
  }
  const create = () =>
    post('/api/studies', {
      name: 'Hops',
      visibility: 'public',
      chapter: { name: 'One', variant: 'chinese-checkers', root },
    });
  async function read(id: string) {
    const response = captureResponse();
    const request = { method: 'GET', headers: member } as IncomingMessage;
    assert.equal(await tryHandle({}, request, response, `/api/studies/${id}`), true);
    return response;
  }

  process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = 'false';
  const created = await create();
  assert.equal(created.status, 201, created.body);
  const body = JSON.parse(created.body);
  assert.equal(body.chapters[0].variant, 'chinese-checkers');
  assert.deepEqual(body.chapters[0].root, root);
  const shown = await read(body.study.id);
  assert.equal(shown.status, 200, shown.body);
  assert.deepEqual(JSON.parse(shown.body).chapters[0].root, root);

  // The flag switched on changes nothing a reader sees, and a second chapter
  // goes in with it off.
  process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = 'true';
  assert.equal((await read(body.study.id)).status, 200);
  process.env.MISTBOARD_CHINESE_CHECKERS_ENABLED = 'false';
  const beforeAdd = writes;
  const added = await post(`/api/studies/${body.study.id}/chapters`, {
    name: 'Two',
    variant: 'chinese-checkers',
    root,
  });
  assert.equal(added.status, 201, added.body);
  assert.ok(writes > beforeAdd);
});
