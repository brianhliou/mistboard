import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readPrerenderRoutes } from '../apps/server/src/prerender-routes.ts';
import { crawlerCopyProblems } from '../apps/web/scripts/prerender-copy-check.mjs';
import {
  expandPrerenderRoutes,
  prerenderAlternateLinks,
  prerenderAlternateProblems,
  prerenderBakeRows,
  prerenderRouteManifest,
} from '../apps/web/scripts/prerender-routes.mjs';
import { writePrerenderSitemap } from '../apps/web/scripts/prerender-sitemap.mjs';

const table = JSON.parse(
  await readFile(new URL('../config/prerender-routes.json', import.meta.url), 'utf8'),
);
const rows = expandPrerenderRoutes(table, {
  analysis: ['xiangqi', 'banqi', 'fortress-xiangqi'],
  analysisLocalized: ['xiangqi', 'banqi'],
  editor: ['xiangqi', 'banqi', 'fortress-xiangqi'],
  editorLocalized: ['xiangqi', 'banqi'],
  play: ['xiangqi', 'banqi'],
});

test('every table route has exactly one server lookup and the reverse', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'prerender-routes-'));
  assert.equal(readPrerenderRoutes(dir).size, 0, 'old builds retain shell fallback');
  const manifest = prerenderRouteManifest(rows);
  await writeFile(join(dir, 'prerender-routes.json'), JSON.stringify(manifest));
  const server = readPrerenderRoutes(dir);
  assert.deepEqual([...server.keys()].sort(), rows.map(({ route }) => route).sort());
  for (const row of rows) assert.equal(server.get(row.route).file, row.file);
  assert.equal(server.get('/zh-hans/analysis/xiangqi').file, 'zh-hans/analysis-xiangqi.html');
  assert.equal(server.get('/zh-hant/analysis/banqi').file, 'zh-hant/analysis-banqi.html');
  // Only the launched boards and their editors have zh files.
  assert.equal(server.has('/zh-hans/analysis/fortress-xiangqi'), false);
  assert.equal(server.get('/zh-hans/editor/banqi').file, 'zh-hans/editor-banqi.html');
  assert.equal(server.has('/zh-hant/editor/fortress-xiangqi'), false);
  // Every play page has its zh files, and so has the index above them.
  assert.equal(server.get('/play/banqi').file, 'play-banqi.html');
  assert.equal(server.get('/zh-hans/play/banqi').file, 'zh-hans/play-banqi.html');
  assert.equal(server.get('/zh-hant/play').file, 'zh-hant/play.html');
  assert.equal(server.has('/about/deep-link'), false);
  // Planted failures: route collisions and escaping dist must fail closed.
  assert.throws(() => prerenderRouteManifest([...rows, rows[0]]), /Duplicate/);
  await writeFile(
    join(dir, 'prerender-routes.json'),
    JSON.stringify({ version: 1, routes: [{ route: '/about', file: '../outside.html' }] }),
  );
  assert.throws(() => readPrerenderRoutes(dir), /Invalid/);
  await writeFile(
    join(dir, 'prerender-routes.json'),
    JSON.stringify({
      version: 1,
      routes: [{ route: '/videos', file: 'videos.html', countryFiles: { CN: '../outside.html' } }],
    }),
  );
  assert.throws(() => readPrerenderRoutes(dir), /Invalid/);
});

// Mainland China cannot reach YouTube, so /videos is baked once more for it.
test('a row with countries is baked once more per country and the server learns each file', async () => {
  const videos = rows.filter(({ route }) => route.endsWith('/videos'));
  const baked = prerenderBakeRows(videos);
  assert.deepEqual(
    baked.map(({ route, file, country }) => [route, file, country]),
    [
      ['/videos', 'videos.html', undefined],
      ['/videos', 'country/cn/videos.html', 'CN'],
      ['/zh-hans/videos', 'zh-hans/videos.html', undefined],
      ['/zh-hans/videos', 'country/cn/zh-hans/videos.html', 'CN'],
      ['/zh-hant/videos', 'zh-hant/videos.html', undefined],
      ['/zh-hant/videos', 'country/cn/zh-hant/videos.html', 'CN'],
    ],
  );
  // The sitemap keeps one record per URL and drops a page whose text falls below
  // its floor, so it must read the page everyone gets, never the shorter copy.
  const dist = await mkdtemp(join(tmpdir(), 'prerender-country-'));
  for (const { route, file, country } of baked) {
    await mkdir(join(dist, file, '..'), { recursive: true });
    await writeFile(
      join(dist, file),
      `<link rel="canonical" href="https://mistboard.test${route}"><h1>Videos</h1><p>${'Card. '.repeat(country ? 100 : 900)}</p>`,
    );
  }
  await writePrerenderSitemap(dist, 'https://mistboard.test', dist);
  const records = JSON.parse(await readFile(join(dist, 'prerender-sitemap.json'), 'utf8'));
  for (const { route, file } of videos)
    assert.equal(records.find(({ path }) => path === route).file, file);
  assert.ok(records.every(({ file }) => !file?.startsWith('country/')));
  // Every country file the server is told about is one the build writes.
  const files = new Set(baked.map(({ file }) => file));
  for (const { countryFiles } of prerenderRouteManifest(videos).routes)
    assert.ok(files.has(countryFiles.CN), countryFiles.CN);
  // A row that names no country is baked once and says nothing about countries.
  const about = rows.filter(({ route }) => route === '/about');
  assert.deepEqual(prerenderBakeRows(about), about);
  assert.equal('countryFiles' in prerenderRouteManifest(about).routes[0], false);
});

// /analysis/jieqi shipped with "Jieqi analysis" as its whole description: the
// non-xiangqi boards dropped the row's meta and fell back to the page-title key.
test('a variant board with its own meta keeps it; the rest fall back to the catalog keys', () => {
  const boards = expandPrerenderRoutes(table, {
    analysis: ['xiangqi', 'jieqi', 'banqi', 'fortress-xiangqi'],
    analysisLocalized: ['xiangqi', 'jieqi', 'banqi'],
    editor: ['xiangqi'],
    editorLocalized: ['xiangqi'],
    play: ['xiangqi'],
  }).filter(({ route }) => route.includes('/analysis/'));
  const meta = (route) => boards.find((row) => row.route === route)?.metaByLocale;
  const jieqi = meta('/analysis/jieqi')?.en;
  assert.equal(jieqi?.title, 'Jieqi Analysis Board | Mistboard');
  assert.ok((jieqi?.description.length ?? 0) >= 120, jieqi?.description);
  assert.match(meta('/analysis/xiangqi').en.description, /^Analyse xiangqi/);
  assert.match(meta('/zh-hans/analysis/xiangqi')['zh-Hans'].title, /象棋AI在线分析/);
  assert.match(meta('/zh-hant/analysis/banqi')['zh-Hant'].title, /^暗棋線上分析/);
  assert.ok(
    boards.find(({ route }) => route === '/zh-hans/analysis/banqi').locales.includes('zh-Hant'),
    'a launched board cross-links all three languages',
  );
  // Planted: a board with no metaByVariant entry never borrows xiangqi's copy.
  assert.equal(meta('/analysis/fortress-xiangqi'), undefined);
  assert.equal(
    boards.find(({ route }) => route === '/analysis/fortress-xiangqi').locales.length,
    1,
  );
});

test('a localized board without copy in every locale, or a missing catalog, fails the build', () => {
  const analysis = table.filter(({ route }) => route === '/analysis/:variant');
  // Planted: a launched board whose zh copy was never written.
  assert.throws(
    () =>
      expandPrerenderRoutes(analysis, {
        analysis: ['xiangqi', 'chess960'],
        analysisLocalized: ['xiangqi', 'chess960'],
      }),
    /Missing prerender meta for chess960/,
  );
  assert.throws(
    () => expandPrerenderRoutes(analysis, { analysis: ['xiangqi'] }),
    /Missing prerender variant catalog: analysisLocalized/,
  );
});

test('new crawler text must belong to the protected wrapper', () => {
  assert.deepEqual(
    crawlerCopyProblems('<div class="crawler-copy"><h1>About</h1><p>Copy</p></div>'),
    [],
  );
  for (const fragment of [
    '<main class="styled"><h1>About</h1></main>',
    '<p class="stray">Flash</p><div class="crawler-copy"><h1>About</h1></div>',
    '<div class="crawler-copy"><h1>About</h1></div>Flash',
  ])
    assert.ok(crawlerCopyProblems(fragment).length > 0, fragment);
});

test('static pages and course expand to three files with the same complete hreflang group', async () => {
  for (const path of [
    '/about',
    '/faq',
    '/terms',
    '/privacy',
    '/source',
    '/contribute',
    '/creators',
    '/data/about',
    '/learn/xiangqi',
  ]) {
    const group = rows.filter((row) => row.route.replace(/^\/zh-han[st]/, '') === path);
    assert.equal(group.length, 3, path);
    const links = prerenderAlternateLinks(group[0], 'https://mistboard.test');
    for (const row of group) {
      assert.equal(prerenderAlternateLinks(row, 'https://mistboard.test'), links);
      for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'x-default'])
        assert.ok(links.includes(`hreflang="${locale}"`));
    }
  }
});

test('every hreflang target must have a file emitted by the build, including article groups', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'prerender-alternates-'));
  const group = rows.filter((row) => row.route.endsWith('/learn/xiangqi'));
  for (const row of group) {
    const file = join(dir, row.file);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(
      file,
      `<link rel="canonical" href="https://mistboard.test${row.route}">${prerenderAlternateLinks(row, 'https://mistboard.test')}`,
    );
  }
  assert.deepEqual(await prerenderAlternateProblems(dir, 'https://mistboard.test'), []);
  // Planted regression: the old English course advertised an unbuilt zh page.
  await writeFile(join(dir, group[1].file), '<div id="app"></div>');
  assert.equal((await prerenderAlternateProblems(dir, 'https://mistboard.test')).length, 2);
  // Article translation groups bypass the route table; inspect their output too.
  await writeFile(
    join(dir, 'article.html'),
    '<link rel="alternate" href="https://mistboard.test/zh-hant/blog/missing-article" hreflang="zh-Hant">',
  );
  assert.match(
    (await prerenderAlternateProblems(dir, 'https://mistboard.test')).join('\n'),
    /missing-article/,
  );
});
