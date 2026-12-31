import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  ADMIN_ONLY_STUDY_SPEC_IDS,
  type GameSpecId,
  type JunglePuzzle,
  puzzleShortCode,
  type XiangqiPuzzle,
} from '@mistboard/game';
import { loadSeedPuzzleRegistry } from '@mistboard/game/puzzle-seed';
import { parseArticleSchedule, resetArticleScheduleCache } from './article-schedule.js';
import {
  broadcastDiscoveryFixture,
  broadcastSourceFixture,
} from './broadcast-discovery-test-support.js';
import { broadcastPageFor } from './broadcast-pages.js';
import { inFlightWork } from './obs.js';
import { CORRESPONDENCE_OG_IMAGE_PATH } from './og-correspondence.js';
import type { TenantGameCardStore } from './og-game-tenant.js';
import {
  PAGELESS_POSITION_VARIANTS,
  POSITION_OG_IMAGE_VERSION,
  POSITION_OG_VARIANTS,
} from './og-position.js';
import type {
  ForumCategory,
  ForumTopicDetail,
  RecentEveGameRecord,
  StudyWithChapters,
  UserProfile,
} from './persistence.js';
import type { XiangqiPlayerRecord } from './persistence-xiangqi-players.js';
import { playerPageFor } from './player-pages.js';
import { EMPTY_PLAYER_REFERENCE } from './player-reference.js';
import { recordPuzzleReport, resetPuzzleStoreForTests } from './puzzle-store.js';
import {
  isClientRoute,
  isNoindexRoute,
  LOCALIZED_ANALYSIS_SLUGS,
  LOCALIZED_EDITOR_SLUGS,
} from './server-policy.js';
import {
  articleIndexUpdates,
  COMMUNITY_INDEX_META,
  CONTENT_LANGUAGE_INDEX_META,
  DYNAMIC_SITEMAP_SECTIONS,
  injectPageMeta,
  positionRouteMeta,
  routePreloadLinksForPath,
  SITEMAP_CACHE_CONTROL,
  SITEMAP_SECTION_FRESH_MS,
  SITEMAP_SECTIONS,
  SITEMAP_STATIC_ROUTES,
  SPA_ROUTE_META,
  serveArticlePage,
  serveArticlesIndexPage,
  serveContentLanguageIndexPage,
  serveGamePage,
  serveNotFoundShell,
  servePrerenderedPage,
  serveRulesIndexPage,
  serveSitemap,
  serveSitemapIndex,
  serveSpaShellWithRoutePreloads,
  serveStudyPage,
  setRobotsMeta,
  sitemapSectionCache,
  sitemapSectionFromPath,
  warmSitemaps,
} from './server-static-pages.js';
import type { TenantManagedRoom } from './variant-tenant/registry.js';

test('the English home snippet leaves every other route description unchanged', async () => {
  const shell = await readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
  for (const [path, meta] of Object.entries(SPA_ROUTE_META)) {
    const html = injectPageMeta(shell, { ...meta, url: `https://mistboard.com${path}` });
    const description = meta.description
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    assert.equal(
      html.match(/<meta\s+name="description"\s+content="([^"]*)"/)?.[1],
      description,
      path,
    );
    assert.equal(
      html.match(/<meta\s+property="og:description"\s+content="([^"]*)"/)?.[1],
      description,
      path,
    );
  }
});

test('locale static routes are admitted, advertised and have locale shell metadata', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-locales-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf8');
  for (const path of [
    '/about',
    '/faq',
    '/terms',
    '/privacy',
    '/source',
    '/contribute',
    '/creators',
    '/data/about',
  ]) {
    for (const locale of ['en', 'zh-Hans', 'zh-Hant']) {
      const prefix = locale === 'en' ? '' : `/${locale.toLowerCase()}`;
      const pathname = `${prefix}${path}`;
      assert.ok(isClientRoute(pathname), pathname);
      assert.ok(SITEMAP_STATIC_ROUTES.includes(pathname), pathname);
      assert.equal(SPA_ROUTE_META[pathname]?.localeGroup, path);
      const response = captureResponse();
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        publicHost: 'https://mistboard.test',
      });
      assert.match(response.body, new RegExp(`<html lang="${locale}">`));
      for (const lang of ['en', 'zh-Hans', 'zh-Hant', 'x-default'])
        assert.ok(response.body.includes(`hreflang="${lang}"`));
      assert.ok(
        response.body.includes(`<link rel="canonical" href="https://mistboard.test${pathname}">`),
      );
    }
  }
  assert.equal(isClientRoute('/zh-hans/about/unrelated'), false);
  assert.equal(isClientRoute('/vi/about'), false);
});

type ResponseCapture = {
  body: string;
  headers: Record<string, string>;
  status: number | null;
};

function captureResponse(): ServerResponse & ResponseCapture {
  const capture = {
    body: '',
    headers: {},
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
  return capture as ServerResponse & ResponseCapture;
}

function indexHtml(): string {
  return [
    // Carries lang="en" because the real dist/index.html does, and the servers
    // rewrite that exact attribute for a localized route. Two tests used to
    // patch it in by hand, which is a fixture disagreeing with production on
    // precisely the attribute under test.
    '<html lang="en">',
    '<head>',
    '<title>Mistboard</title>',
    // The shell's one robots tag, as in apps/web/index.html: noindex pages
    // replace it (setRobotsMeta), so every noindex test below also proves the
    // page ends with exactly one tag.
    '<meta name="robots" content="max-image-preview:large" />',
    '<meta name="description" content="old">',
    '<meta property="og:title" content="old">',
    '<meta property="og:description" content="old">',
    '<meta property="og:url" content="old">',
    '<meta property="og:image" content="old">',
    '<meta name="twitter:title" content="old">',
    '<meta name="twitter:description" content="old">',
    '<meta name="twitter:image" content="old">',
    '</head>',
    '<body><div id="app"></div></body>',
    '</html>',
  ].join('');
}

test('injectPageMeta replaces share tags and escapes injected values', () => {
  const html = injectPageMeta(indexHtml(), {
    title: 'A "quoted" <title>',
    description: 'Dark & hidden <info>',
    url: 'https://example.test/game/abc',
    imageUrl: 'https://example.test/og.png?x=1&y=2',
  });

  assert.match(html, /<title>A &quot;quoted&quot; &lt;title&gt;<\/title>/);
  assert.match(html, /<meta name="description" content="Dark &amp; hidden &lt;info&gt;">/);
  assert.match(
    html,
    /<meta property="og:image" content="https:\/\/example.test\/og.png\?x=1&amp;y=2">/,
  );
});

test('serveNotFoundShell serves the SPA shell with a 404 status and noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveNotFoundShell({ response, staticDir });

  assert.equal(response.status, 404);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(response.body, /<title>Page not found · Mistboard<\/title>/);
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
  // The SPA mount point survives so the client can render the branded 404.
  assert.match(response.body, /<div id="app"><\/div>/);
});

test('serveArticlePage returns prerendered rules files from the rules base', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'rules'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(join(staticDir, 'rules', 'fog-chess.html'), '<h1>prerendered</h1>');
  const response = captureResponse();

  await serveArticlePage({
    slug: 'fog-chess',
    base: 'rules',
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(response.body, '<h1>prerendered</h1>');
});

test('unknown articles return a real 404 rather than a homepage shell or redirect', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const base of ['blog', 'rules', 'articles'] as const) {
    for (const slug of ['no-such-article-1109', 'constructor', '__proto__']) {
      const response = captureResponse();
      await serveArticlePage({
        slug,
        base,
        response,
        publicHost: 'https://mistboard.com',
        staticDir,
      });
      assert.equal(response.status, 404, `${base}/${slug}`);
      assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
      assert.equal(response.headers.location, undefined);
    }
  }
});

test('serveArticlePage falls back to index shell with rules metadata', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveArticlePage({
    slug: 'fog-chess',
    base: 'rules',
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 200);
  assert.match(response.body, /<title>Fog Chess Rules \| Mistboard<\/title>/);
  assert.match(
    response.body,
    /<meta property="og:url" content="https:\/\/mistboard.test\/rules\/fog-chess">/,
  );
  assert.match(
    response.body,
    /<meta property="og:image" content="https:\/\/mistboard.test\/og\/article\/fog-chess.png\?v=\d+">/,
  );
  assert.match(
    response.body,
    /<link rel="canonical" href="https:\/\/mistboard.test\/rules\/fog-chess">/,
  );
});

test('serveArticlePage redirects an unpublished localized article to its English prerender', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'blog'), { recursive: true });
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(join(staticDir, 'blog', 'misty.html'), '<h1>English article</h1>');
  const response = captureResponse();

  await serveArticlePage({
    slug: 'misty',
    base: 'blog',
    langPrefix: 'zh-hans',
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/blog/misty');
  assert.equal(response.body, '');
});

// Fortress and Atomic Xiangqi retired on 2026-10-11: their rules pages stay up
// by URL (200, never 410 or a redirect), but out of the index.
test('serveArticlePage marks an unlisted rules page as non-indexable', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');

  for (const slug of ['fortress-xiangqi', 'atomic-xiangqi']) {
    const response = captureResponse();
    await serveArticlePage({
      slug,
      base: 'rules',
      response,
      publicHost: 'https://mistboard.test',
      staticDir,
    });

    assert.equal(response.status, 200, slug);
    assert.match(response.body, /<meta name="robots" content="noindex, follow">/, slug);
  }
  // The Atomic Xiangqi launch post goes with its variant: up by URL, unindexed.
  const post = captureResponse();
  await serveArticlePage({
    slug: 'atomic-xiangqi-build',
    base: 'blog',
    response: post,
    publicHost: 'https://mistboard.test',
    staticDir,
  });
  assert.equal(post.status, 200);
  assert.match(post.body, /<meta name="robots" content="noindex, follow">/);
});

// Held back for polish on 2026-10-02 and public the same day: indexable now.
test('serveArticlePage leaves the Crazyhouse Xiangqi rules page indexable', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  await serveArticlePage({
    slug: 'crazyhouse-xiangqi',
    base: 'rules',
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });
  assert.equal(response.status, 200);
  assert.doesNotMatch(response.body, /noindex/);
  assert.deepEqual(robotsTags(response.body), ['max-image-preview:large']);
});

function robotsTags(html: string): string[] {
  return [...html.matchAll(/<meta\s+name="robots"\s+content="([^"]*)"/g)].map((m) => m[1]!);
}

test('setRobotsMeta replaces the shell robots tag instead of adding a second', () => {
  const html = setRobotsMeta(indexHtml(), 'noindex, follow');
  assert.deepEqual(robotsTags(html), ['noindex, follow']);
  // A page with no tag at all still gets one, in the head.
  const bare = '<html><head><title>x</title></head><body></body></html>';
  assert.equal(
    setRobotsMeta(bare, 'noindex, nofollow'),
    '<html><head><title>x</title><meta name="robots" content="noindex, nofollow"></head><body></body></html>',
  );
});

test('a noindex page carries one robots tag and no image-preview directive', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const notFound = captureResponse();
  await serveNotFoundShell({ response: notFound, staticDir });
  assert.deepEqual(robotsTags(notFound.body), ['noindex, follow']);
  const heldRules = captureResponse();
  await serveArticlePage({
    slug: 'fortress-xiangqi',
    base: 'rules',
    response: heldRules,
    publicHost: 'https://mistboard.test',
    staticDir,
  });
  assert.deepEqual(robotsTags(heldRules.body), ['noindex, follow']);
});

test('the real shell lets search show a large image preview, in one robots tag', async () => {
  const { readFile } = await import('node:fs/promises');
  const shell = await readFile(new URL('../../web/index.html', import.meta.url).pathname, 'utf-8');
  assert.deepEqual(robotsTags(shell), ['max-image-preview:large']);
});

// Every localized surface must be reachable AND advertised. Before this the
// sitemap named the zh articles and rules docs but not the blog indexes, not
// the locale-prefixed study permalinks (which the study page itself advertises
// through hreflang), and there was no Chinese home URL at all — /zh-hans fell
// through to the static handler, which answered with a directory listing of the
// build.
test('the Chinese home pages and blog indexes are routed, advertised and titled', async () => {
  for (const route of ['/zh-hans', '/zh-hant', '/zh-hans/blog', '/zh-hant/blog']) {
    assert.ok(isClientRoute(route), `${route} would 404 on a direct hit in production`);
    assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
  }
  // The bare English home stays the x-default; the prefixes are additions.
  assert.ok(SITEMAP_STATIC_ROUTES.includes('/'));

  // Each is exempt from the distinct-title sweep above because it has its own
  // renderer; this is that sweep, through the renderer each one actually uses.
  const staticDir = await staticDirWithPreloadManifest();
  for (const [file, marker] of [
    ['zh-hans-home.html', '中国象棋在线'],
    ['zh-hant-home.html', '象棋線上'],
  ] as const) {
    await writeFile(join(staticDir, file), `<title>${marker} | Mistboard</title>`, 'utf-8');
    const response = captureResponse();
    await servePrerenderedPage({ response, staticDir, file });
    assert.equal(response.status, 200);
    assert.ok(response.body.includes(marker), `${file} did not serve its own title`);
  }

  // Both scripts write the heading 文章 the same way, so the titles match by
  // rights; the description is where simplified and traditional part company,
  // and a shared description would mean one script is serving the other's page.
  const indexDescriptions = new Set<string>();
  for (const langPrefix of ['zh-hans', 'zh-hant']) {
    const response = captureResponse();
    await serveArticlesIndexPage({
      response,
      publicHost: 'https://mistboard.com',
      staticDir,
      langPrefix,
    });
    const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? 'Mistboard';
    assert.ok(title !== 'Mistboard', `/${langPrefix}/blog serves the default shell title`);
    const description =
      response.body.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
    assert.ok(description, `/${langPrefix}/blog serves no description`);
    indexDescriptions.add(description);
  }
  assert.equal(indexDescriptions.size, 2, 'the two Chinese blog indexes share a description');
});

test('serveSitemap omits held and retired rules while retaining public and unlisted-indexed pages', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'rules'), { recursive: true });
  await mkdir(join(staticDir, 'zh-hans', 'rules'), { recursive: true });
  await mkdir(join(staticDir, 'blog'), { recursive: true });
  for (const slug of [
    'xiangqi',
    'shogi4',
    'kriegspiel',
    'crazyhouse-xiangqi',
    'fortress-xiangqi',
    'atomic-xiangqi',
  ]) {
    await writeFile(join(staticDir, 'rules', `${slug}.html`), '<h1>rules</h1>');
  }
  await writeFile(join(staticDir, 'zh-hans', 'rules', 'fortress-xiangqi.html'), '<h1>规则</h1>');
  await writeFile(join(staticDir, 'zh-hans', 'rules', 'crazyhouse-xiangqi.html'), '<h1>规则</h1>');
  await writeFile(join(staticDir, 'blog', 'misty.html'), '<h1>article</h1>');
  await writeFile(join(staticDir, 'blog', 'atomic-xiangqi-build.html'), '<h1>article</h1>');
  await mkdir(join(staticDir, 'zh-hant', 'blog'), { recursive: true });
  await writeFile(join(staticDir, 'zh-hant', 'blog', 'atomic-xiangqi-build.html'), '<h1>文章</h1>');
  await writeFile(
    join(staticDir, 'prerender-sitemap.json'),
    JSON.stringify([
      ...[
        'xiangqi',
        'shogi4',
        'kriegspiel',
        'crazyhouse-xiangqi',
        'fortress-xiangqi',
        'atomic-xiangqi',
      ].map((slug) => ({ path: `/rules/${slug}`, lastmod: '2026-10-01' })),
      ...['misty', 'atomic-xiangqi-build'].map((slug) => ({
        path: `/blog/${slug}`,
        lastmod: '2026-10-01',
      })),
      { path: '/zh-hans/rules/fortress-xiangqi', lastmod: '2026-10-01' },
      { path: '/zh-hant/blog/atomic-xiangqi-build', lastmod: '2026-10-01' },
    ]),
  );
  const response = captureResponse();

  await serveSitemap({
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
    section: 'pages',
  });

  assert.equal(response.status, 200);
  assert.match(response.body, /https:\/\/mistboard\.test\/rules\/xiangqi/);
  assert.match(response.body, /https:\/\/mistboard\.test\/blog\/misty/);
  assert.match(response.body, /https:\/\/mistboard\.test\/rules\/crazyhouse-xiangqi/);
  // Shogi4 is unlisted on the site but indexed (2026-11-28).
  assert.match(response.body, /https:\/\/mistboard\.test\/rules\/shogi4/);
  assert.doesNotMatch(response.body, /kriegspiel/);
  assert.doesNotMatch(response.body, /rules\/(fortress|atomic)-xiangqi/);
  assert.doesNotMatch(response.body, /atomic-xiangqi-build/);
});

// Search Console reports indexing per submitted sitemap, so the index splits
// the site into the sections a decision is made about. The lastmod comes from
// the article's own JSON-LD, never the file: a date that moved on every deploy
// would teach a crawler to ignore it.
test('the sitemap is an index of sections, and articles carry their own lastmod', async () => {
  const index = captureResponse();
  serveSitemapIndex({ response: index, publicHost: 'https://mistboard.test' });
  assert.match(index.body, /<sitemapindex /);
  for (const section of SITEMAP_SECTIONS) {
    assert.ok(index.body.includes(`https://mistboard.test/sitemap-${section}.xml`), section);
    assert.equal(sitemapSectionFromPath(`/sitemap-${section}.xml`), section);
  }
  assert.equal(sitemapSectionFromPath('/sitemap-nope.xml'), null);
  assert.equal(sitemapSectionFromPath('/sitemap.xml'), null);

  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await mkdir(join(staticDir, 'blog'), { recursive: true });
  await mkdir(join(staticDir, 'rules'), { recursive: true });
  await writeFile(
    join(staticDir, 'blog', 'misty.html'),
    '<script type="application/ld+json">{"datePublished":"2026-08-23","dateModified":"2026-09-17"}</script>',
  );
  await writeFile(
    join(staticDir, 'rules', 'xiangqi.html'),
    '<script type="application/ld+json">{"datePublished":"2026-05-26"}</script>',
  );
  await writeFile(
    join(staticDir, 'prerender-sitemap.json'),
    JSON.stringify([
      { path: '/blog/misty', lastmod: '2026-09-17', alternates: [] },
      { path: '/rules/xiangqi', lastmod: '2026-05-26', alternates: [] },
    ]),
  );
  const pages = captureResponse();
  await serveSitemap({
    response: pages,
    publicHost: 'https://mistboard.test',
    staticDir,
    section: 'pages',
  });
  assert.match(pages.body, /\/blog\/misty<\/loc><lastmod>2026-09-17<\/lastmod>/);
  assert.match(pages.body, /\/rules\/xiangqi<\/loc><lastmod>2026-05-26<\/lastmod>/);
  assert.doesNotMatch(pages.body, /<loc>https:\/\/mistboard\.test\/about<\/loc>/);
  assert.doesNotMatch(pages.body, /\/study\//);
});

// /zh-hans/blog and /zh-hant/blog are in the sitemap; until 2026-10-02 they
// answered with the 4.7KB shell (no canonical, no hreflang, no post titles)
// while /blog served its baked file. Each locale serves its own baked index,
// and the community view stays on the shell.
test('serveArticlesIndexPage serves each locale its own prerendered index', async () => {
  resetArticleScheduleCache();
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(join(staticDir, 'blog.html'), '<html><body>baked en index</body></html>');
  for (const langDir of ['zh-hans', 'zh-hant']) {
    await mkdir(join(staticDir, langDir), { recursive: true });
    await writeFile(
      join(staticDir, langDir, 'blog.html'),
      `<html><body>baked ${langDir} index</body></html>`,
    );
  }

  for (const langPrefix of [undefined, 'zh-hans', 'zh-hant']) {
    const response = captureResponse();
    await serveArticlesIndexPage({
      response,
      publicHost: 'https://mistboard.test',
      staticDir,
      langPrefix,
    });
    assert.equal(response.status, 200);
    assert.match(response.body, new RegExp(`baked ${langPrefix ?? 'en'} index`));
  }

  const community = captureResponse();
  await serveArticlesIndexPage({
    response: community,
    publicHost: 'https://mistboard.test',
    staticDir,
    langPrefix: 'zh-hans',
    view: 'community',
  });
  assert.doesNotMatch(community.body, /baked/, 'the community view stays on the shell');
});

// A scheduled post (published, dated ahead) has no prerendered file; before
// its moment the server must 404 rather than hand a crawler the shell with
// real meta. Once it is live the baked index must survive, with the new post.
test('a scheduled article 404s before its moment and supplements the baked index after it', async () => {
  resetArticleScheduleCache();
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(
    join(staticDir, 'blog.html'),
    '<html><body><div id="app">baked index</div></body></html>',
    'utf-8',
  );
  const liveAt = new Date(Date.now() + 86_400_000).toISOString();
  await writeFile(
    join(staticDir, 'article-schedule.json'),
    JSON.stringify({
      builtAt: new Date().toISOString(),
      scheduled: [{ slug: 'pikafish', liveAt }],
    }),
    'utf-8',
  );

  const page = captureResponse();
  await serveArticlePage({
    slug: 'pikafish',
    base: 'blog',
    response: page,
    publicHost: 'https://mistboard.test',
    staticDir,
  });
  assert.equal(page.status, 404);
  assert.match(page.body, /noindex/);

  const index = captureResponse();
  await serveArticlesIndexPage({
    response: index,
    publicHost: 'https://mistboard.test',
    staticDir,
  });
  assert.equal(index.status, 200);
  assert.match(index.body, /baked index/, 'nothing has gone live: the prerendered index serves');

  resetArticleScheduleCache();
  await writeFile(
    join(staticDir, 'article-schedule.json'),
    JSON.stringify({
      builtAt: new Date(Date.now() - 3_600_000).toISOString(),
      scheduled: [{ slug: 'pikafish', liveAt: new Date(Date.now() - 60_000).toISOString() }],
    }),
    'utf-8',
  );
  const later = captureResponse();
  await serveArticlesIndexPage({
    response: later,
    publicHost: 'https://mistboard.test',
    staticDir,
  });
  assert.equal(later.status, 200);
  assert.match(
    later.body,
    /baked index/,
    'a post went live after the build: retain the full index',
  );
  assert.match(later.body, /href="\/blog\/pikafish"/);
  assert.match(later.body, /class="crawler-copy"/);
});

test('both blog views serve their own baked community/index file in every locale', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-community-'));
  for (const langPrefix of [undefined, 'zh-hans', 'zh-hant']) {
    const dir = join(staticDir, langPrefix ?? '');
    await mkdir(join(dir, 'blog'), { recursive: true });
    for (const view of ['mistboard', 'community'] as const) {
      const file = view === 'community' ? 'blog/community.html' : 'blog.html';
      const html = `<div id="app">${langPrefix ?? 'en'} ${view}</div>`;
      await writeFile(join(dir, file), html);
      const response = captureResponse();
      await serveArticlesIndexPage({
        response,
        publicHost: 'https://mistboard.test',
        staticDir,
        langPrefix,
        view,
      });
      assert.equal(response.status, 200);
      assert.equal(response.body, html);
    }
  }
});

// /blog/co-tuong and /blog/xadrez-chines (#1332): one content language's list
// each, baked once in that language. The baked file serves as it is; without
// one, the shell in the page's language with its own canonical and no hreflang.
test('each content-language list serves its baked file, else a shell in its language', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-language-index-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await mkdir(join(staticDir, 'blog'), { recursive: true });
  assert.deepEqual(Object.keys(CONTENT_LANGUAGE_INDEX_META).sort(), ['co-tuong', 'xadrez-chines']);
  for (const [slug, meta] of Object.entries(CONTENT_LANGUAGE_INDEX_META)) {
    const shell = captureResponse();
    await serveContentLanguageIndexPage({
      slug,
      response: shell,
      publicHost: 'https://mistboard.test',
      staticDir,
    });
    assert.equal(shell.status, 200);
    assert.match(shell.body, new RegExp(`<html lang="${meta.htmlLang}">`));
    assert.ok(shell.body.includes(`<title>${meta.title}</title>`), slug);
    assert.ok(
      shell.body.includes(`<link rel="canonical" href="https://mistboard.test/blog/${slug}">`),
      slug,
    );
    assert.doesNotMatch(shell.body, /hreflang/);

    const baked = `<html lang="${meta.htmlLang}"><body>baked ${slug}</body></html>`;
    await writeFile(join(staticDir, 'blog', `${slug}.html`), baked);
    const served = captureResponse();
    await serveContentLanguageIndexPage({
      slug,
      response: served,
      publicHost: 'https://mistboard.test',
      staticDir,
    });
    assert.equal(served.status, 200);
    assert.equal(served.body, baked);
  }
  // Planted: an article slug is not a list page.
  await assert.rejects(
    serveContentLanguageIndexPage({
      slug: 'luat-co-tuong',
      response: captureResponse(),
      publicHost: 'https://mistboard.test',
      staticDir,
    }),
  );
});

test('a baked content-language list is in the pages sitemap', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-language-index-sitemap-'));
  await writeFile(
    join(staticDir, 'prerender-sitemap.json'),
    JSON.stringify([
      { path: '/blog/co-tuong', lastmod: '2026-12-03', alternates: [] },
      { path: '/blog/xadrez-chines', lastmod: '2026-12-03', alternates: [] },
    ]),
  );
  const pages = captureResponse();
  await serveSitemap({
    response: pages,
    publicHost: 'https://mistboard.test',
    staticDir,
    section: 'pages',
  });
  assert.match(pages.body, /<loc>https:\/\/mistboard\.test\/blog\/co-tuong<\/loc>/);
  assert.match(pages.body, /<loc>https:\/\/mistboard\.test\/blog\/xadrez-chines<\/loc>/);
});

test('stale blog and rules indexes retain all baked content/styles and prepend only newly live cards', async () => {
  const checker = new URL('../../web/scripts/prerender-copy-check.mjs', import.meta.url).href;
  const { crawlerCopyProblems } = await import(checker);
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-stale-index-'));
  const builtAt = Date.now() - 3_600_000;
  const liveAt = new Date(builtAt + 60_000).toISOString();
  function scheduled(
    slug: string,
    kind: 'article' | 'rules',
    publisher: 'mistboard' | 'community' = 'mistboard',
  ) {
    return {
      slug,
      liveAt,
      indexEntry: {
        kind,
        publisher,
        locales: Object.fromEntries(
          ['en', 'zh-hans', 'zh-hant'].map((locale) => [
            locale,
            {
              title: `${locale} ${slug} <title>`,
              summary: `${locale} ${slug} summary $&`,
              href: `/${locale}/${kind === 'rules' ? 'rules' : 'blog'}/${slug}`,
            },
          ]),
        ),
      },
    };
  }
  await writeFile(
    join(staticDir, 'article-schedule.json'),
    JSON.stringify({
      builtAt: new Date(builtAt).toISOString(),
      scheduled: [
        scheduled('new-post', 'article'),
        scheduled('new-rule', 'rules'),
        scheduled('community-post', 'article', 'community'),
        {
          ...scheduled('future-post', 'article'),
          liveAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
        {
          ...scheduled('already-baked', 'article'),
          liveAt: new Date(builtAt - 60_000).toISOString(),
        },
        { ...scheduled('unlisted', 'article'), indexEntry: null },
        {
          ...scheduled('newest-post', 'article'),
          liveAt: new Date(builtAt + 120_000).toISOString(),
        },
      ],
      announcements: [{ slug: 'not-an-article', liveAt }],
    }),
  );
  for (const langPrefix of [undefined, 'zh-hans', 'zh-hant']) {
    const dir = join(staticDir, langPrefix ?? '');
    await mkdir(join(dir, 'blog'), { recursive: true });
    for (const section of ['blog', 'community', 'rules'] as const) {
      const file = section === 'community' ? 'blog/community.html' : `${section}.html`;
      const html = `<html><head><link rel="stylesheet" href="/articles.css"><link rel="canonical" href="/${file}"></head><body><div id="app" class="articles-route"><main class="articles-index"><h1>Full ${section} index</h1><p>Older listed entries</p></main></div></body></html>`;
      await writeFile(join(dir, file), html);
      const response = captureResponse();
      const params = { response, publicHost: 'https://mistboard.test', staticDir, langPrefix };
      if (section === 'rules') await serveRulesIndexPage(params);
      else
        await serveArticlesIndexPage({
          ...params,
          view: section === 'community' ? 'community' : 'mistboard',
        });
      const copy = response.body.match(
        /<div class="crawler-copy" data-article-index-updates>[\s\S]*?<\/div>/,
      )?.[0];
      assert.ok(copy, `${langPrefix} ${section}: no new cards`);
      assert.equal(
        response.body,
        html
          .replace(
            '<main',
            () => `<div class="crawler-copy" data-article-index-fallback>${copy}<main`,
          )
          .replace('</main></div>', '</main></div></div>'),
        'all baked content and styles survive inside the first-paint protection',
      );
      const slug =
        section === 'rules' ? 'new-rule' : section === 'community' ? 'community-post' : 'new-post';
      assert.ok(copy.includes(`${langPrefix ?? 'en'} ${slug} &lt;title&gt;`));
      assert.ok(copy.includes('summary $&'), 'literal replacement metacharacters survive');
      assert.doesNotMatch(copy, /future-post|already-baked|unlisted|not-an-article/);
      if (section === 'blog') {
        assert.doesNotMatch(copy, /new-rule|community-post/);
        assert.ok(copy.indexOf('newest-post') < copy.indexOf('new-post'));
      } else assert.doesNotMatch(copy, /new-post|newest-post/);
      assert.ok(response.body.indexOf(copy) < response.body.indexOf('<main'));
      assert.deepEqual(crawlerCopyProblems(response.body.match(/<body>([\s\S]*)<\/body>/)![1]), []);
    }
  }
});

test('scheduled supplements pass crawler-copy ownership; a planted unwrapped list fails', async () => {
  const checker = new URL('../../web/scripts/prerender-copy-check.mjs', import.meta.url).href;
  const { crawlerCopyProblems } = await import(checker);
  const schedule = parseArticleSchedule(
    JSON.stringify({
      builtAt: '2026-01-01T00:00:00Z',
      scheduled: [{ slug: 'pikafish', liveAt: '2026-01-02T00:00:00Z' }],
    }),
  );
  const copy = articleIndexUpdates(schedule, 'article', 'en');
  assert.ok(copy.includes('/blog/pikafish'));
  assert.deepEqual(crawlerCopyProblems(copy), []);
  assert.ok(
    crawlerCopyProblems(copy.replace(/^<div[^>]*>|<\/div>$/g, '')).includes(
      'page text outside crawler-copy',
    ),
  );
  assert.equal(articleIndexUpdates(schedule, 'article', 'en', 'community'), '');
  assert.equal(articleIndexUpdates(schedule, 'rules', 'en'), '');
});

// The home pages keep their baked file after an announcement goes live: the
// fallback shell is English, and /zh-hans served it (English title, lang="en")
// until the next release. The feed still gives way to the shell.
test('a live scheduled entry leaves the baked home pages in place but not the feed', async () => {
  resetArticleScheduleCache();
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const file of ['home.html', 'zh-hans-home.html', 'zh-hant-home.html', 'feed.html']) {
    await writeFile(join(staticDir, file), `<html><body>baked ${file}</body></html>`, 'utf-8');
  }
  await writeFile(
    join(staticDir, 'article-schedule.json'),
    JSON.stringify({
      builtAt: new Date(Date.now() - 3_600_000).toISOString(),
      scheduled: [],
      announcements: [{ slug: 'news', liveAt: new Date(Date.now() - 60_000).toISOString() }],
    }),
    'utf-8',
  );
  for (const file of ['home.html', 'zh-hans-home.html', 'zh-hant-home.html'] as const) {
    const response = captureResponse();
    await servePrerenderedPage({ response, staticDir, file });
    assert.equal(response.status, 200);
    assert.match(response.body, new RegExp(`baked ${file}`), file);
  }
  await assert.rejects(
    servePrerenderedPage({ response: captureResponse(), staticDir, file: 'feed.html' }),
    /predates a scheduled entry/,
  );
});

test('serveArticlePage 301s legacy /articles/<rules-slug> to /rules/<clean>', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveArticlePage({
    slug: 'dark-chess-rules',
    base: 'articles',
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 301);
  assert.equal(response.headers.location, '/rules/fog-chess');
});

test('serveArticlePage 301s legacy rules slugs to their canonical slug', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');

  for (const [slug, canonical] of [
    ['flip-xiangqi', 'banqi'],
    ['dark-chess', 'fog-chess'],
    ['dark-xiangqi', 'fog-xiangqi'],
    ['reveal-xiangqi', 'jieqi'],
    ['xiangqi-mahjong', 'xiangqi-mahjong-32'],
  ] as const) {
    const response = captureResponse();
    await serveArticlePage({
      slug,
      base: 'rules',
      response,
      publicHost: 'https://mistboard.test',
      staticDir,
    });
    assert.equal(response.status, 301);
    assert.equal(response.headers.location, `/rules/${canonical}`);
  }
});

test('serveArticlePage 301s a rules slug requested under /articles to /rules, preserving lang', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveArticlePage({
    slug: 'fog-chess',
    base: 'articles',
    langPrefix: 'zh-hans',
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 301);
  assert.equal(response.headers.location, '/zh-hans/rules/fog-chess');
});

test('serveArticlePage 301s legacy /articles/<article-slug> to /blog/<slug>', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveArticlePage({
    slug: 'misty',
    base: 'articles',
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 301);
  assert.equal(response.headers.location, '/blog/misty');
});

test('serveArticlesIndexPage injects localized metadata', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveArticlesIndexPage({
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
    langPrefix: 'zh-hans',
  });

  assert.equal(response.status, 200);
  assert.match(response.body, /<html lang="zh-Hans">/);
  assert.match(response.body, /<title>象棋与变体文章 \| Mistboard<\/title>/);
  assert.match(
    response.body,
    /<meta property="og:url" content="https:\/\/mistboard.test\/zh-hans\/blog">/,
  );
});

test('serveArticlesIndexPage keeps the community-posts view canonical', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveArticlesIndexPage({
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
    view: 'community',
  });

  assert.equal(response.status, 200);
  assert.match(
    response.body,
    /<meta property="og:url" content="https:\/\/mistboard\.test\/blog\/community">/,
  );
});

// Bing filed /blog and /blog/community as duplicates (#1440): the community
// view had the post index's title and description in every language.
test('the community-posts view has its own title and description', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const langPrefix of [undefined, 'zh-hans', 'zh-hant'] as const) {
    const heads = [];
    for (const view of ['mistboard', 'community'] as const) {
      const response = captureResponse();
      await serveArticlesIndexPage({
        response,
        publicHost: 'https://mistboard.test',
        staticDir,
        langPrefix,
        view,
      });
      heads.push({
        title: /<title>([^<]+)<\/title>/.exec(response.body)?.[1],
        description: /<meta name="description" content="([^"]+)">/.exec(response.body)?.[1],
      });
    }
    const [index, community] = heads;
    const lang = langPrefix ?? 'en';
    assert.ok(community?.title && community.description, lang);
    assert.notEqual(community.title, index?.title, `${lang} title`);
    assert.notEqual(community.description, index?.description, `${lang} description`);
    assert.equal(community.title, COMMUNITY_INDEX_META[lang].title);
  }
});

// /puzzles/dashboard served the homepage's title and description until #1440.
test('the puzzle dashboard has its own head and stays out of search', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/puzzles/dashboard',
    publicHost: 'https://mistboard.com',
    puzzle: async () => null,
  });
  assert.match(
    response.body,
    /<title>Puzzle Dashboard: Your Xiangqi Puzzle Results \| Mistboard<\/title>/,
  );
  assert.match(response.body, /<meta name="description" content="Your Mistboard puzzle results/);
  assert.match(response.body, /<meta name="robots" content="noindex/);
  assert.ok(isNoindexRoute('/puzzles/dashboard'), 'noindex by route, not by a failed lookup');
});

test('serveArticlesIndexPage serves the prerendered post list when the build baked one', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(
    join(staticDir, 'blog.html'),
    '<html><body>baked post list</body></html>',
    'utf-8',
  );
  const response = captureResponse();

  await serveArticlesIndexPage({
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 200);
  assert.match(response.body, /baked post list/);
});

// Each locale's "By Mistboard" list has its own baked file. A localized index
// whose file is missing, and the community view, stay on the shell: handing
// them the English baked file would ship the wrong language or the wrong list.
test('serveArticlesIndexPage never hands a localized or community view the English file', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(
    join(staticDir, 'blog.html'),
    '<html><body>baked post list</body></html>',
    'utf-8',
  );

  for (const params of [{ langPrefix: 'zh-hans' }, { view: 'community' as const }]) {
    const response = captureResponse();
    await serveArticlesIndexPage({
      response,
      publicHost: 'https://mistboard.test',
      staticDir,
      ...params,
    });
    assert.equal(response.status, 200);
    assert.doesNotMatch(response.body, /baked post list/);
  }
});

// An older build (or a partial deploy) has no blog.html. The index still has to
// answer, so the shell path stays the fallback rather than a 500.
test('serveArticlesIndexPage falls back to the shell when no prerender exists', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveArticlesIndexPage({
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
  });

  assert.equal(response.status, 200);
  assert.match(response.body, /<title>Xiangqi and Variant Articles \| Mistboard<\/title>/);
});

test('serveRulesIndexPage injects rules metadata', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveRulesIndexPage({
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
    langPrefix: 'zh-hant',
  });

  assert.equal(response.status, 200);
  assert.match(response.body, /<html lang="zh-Hant">/);
  assert.match(response.body, /<title>象棋與變體規則 \| Mistboard<\/title>/);
  assert.match(
    response.body,
    /<meta property="og:url" content="https:\/\/mistboard.test\/zh-hant\/rules">/,
  );
});

// /rules, /zh-hans/rules and /zh-hant/rules are in the sitemap; until
// 2026-10-02 they answered with the 4.9KB shell (no canonical, no hreflang, no
// text). Each locale now serves its own baked index, and the shell fallback
// (an older build, or a scheduled page gone live since the build) still names
// its canonical and the locale group.
test('serveRulesIndexPage serves each locale its own prerendered index', async () => {
  resetArticleScheduleCache();
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(join(staticDir, 'rules.html'), '<html><body>baked en rules</body></html>');
  for (const langDir of ['zh-hans', 'zh-hant']) {
    await mkdir(join(staticDir, langDir), { recursive: true });
    await writeFile(
      join(staticDir, langDir, 'rules.html'),
      `<html><body>baked ${langDir} rules</body></html>`,
    );
  }
  for (const langPrefix of [undefined, 'zh-hans', 'zh-hant']) {
    const response = captureResponse();
    await serveRulesIndexPage({
      response,
      publicHost: 'https://mistboard.test',
      staticDir,
      langPrefix,
    });
    assert.equal(response.status, 200);
    assert.match(response.body, new RegExp(`baked ${langPrefix ?? 'en'} rules`));
  }
});

test('serveRulesIndexPage never hands a localized index the English file', async () => {
  resetArticleScheduleCache();
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(join(staticDir, 'rules.html'), '<html><body>baked en rules</body></html>');
  const response = captureResponse();
  await serveRulesIndexPage({
    response,
    publicHost: 'https://mistboard.test',
    staticDir,
    langPrefix: 'zh-hans',
  });
  assert.equal(response.status, 200);
  assert.doesNotMatch(response.body, /baked/);
  assert.match(response.body, /<title>象棋与变体规则 \| Mistboard<\/title>/);
});

test('the rules index shell fallback carries a self canonical and the locale group', async () => {
  resetArticleScheduleCache();
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const [langPrefix, path] of [
    [undefined, '/rules'],
    ['zh-hans', '/zh-hans/rules'],
    ['zh-hant', '/zh-hant/rules'],
  ] as const) {
    const response = captureResponse();
    await serveRulesIndexPage({
      response,
      publicHost: 'https://mistboard.test',
      staticDir,
      langPrefix,
    });
    assert.equal(response.status, 200);
    assert.ok(
      response.body.includes(`<link rel="canonical" href="https://mistboard.test${path}">`),
      `${path} has no self canonical`,
    );
    for (const [lang, href] of [
      ['en', 'https://mistboard.test/rules'],
      ['zh-Hans', 'https://mistboard.test/zh-hans/rules'],
      ['zh-Hant', 'https://mistboard.test/zh-hant/rules'],
      ['x-default', 'https://mistboard.test/rules'],
    ]) {
      assert.ok(
        response.body.includes(`<link rel="alternate" hreflang="${lang}" href="${href}">`),
        `${path} is missing the ${lang} alternate`,
      );
    }
    assert.equal(response.body.match(/hreflang="x-default"/g)?.length, 1, `${path} x-default`);
  }
});

// --- per-route modulepreload hints (issue #31) ---------------------------------

function routePreloadManifestJson(): string {
  return JSON.stringify({
    version: 1,
    routes: [
      {
        pattern: '^/watch$',
        css: ['assets/watch-route-abc.css'],
        js: ['assets/watch-route-abc.js', 'assets/review-shell-def.js'],
      },
      { pattern: '^/game/[^/]+$', css: [], js: ['assets/landing-ghi.js'] },
      { pattern: '^/empty$', css: [], js: [] },
    ],
  });
}

async function staticDirWithPreloadManifest(): Promise<string> {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(join(staticDir, 'route-preload-manifest.json'), routePreloadManifestJson());
  return staticDir;
}

test('routePreloadLinksForPath renders stylesheet + modulepreload links for a matched route', async () => {
  const staticDir = await staticDirWithPreloadManifest();

  const links = await routePreloadLinksForPath({ staticDir, pathname: '/watch' });

  assert.equal(
    links,
    '<link rel="stylesheet" crossorigin href="/assets/watch-route-abc.css">' +
      '<link rel="modulepreload" crossorigin href="/assets/watch-route-abc.js">' +
      '<link rel="modulepreload" crossorigin href="/assets/review-shell-def.js">',
  );
});

test('routePreloadLinksForPath normalizes trailing slashes like isClientRoute', async () => {
  const staticDir = await staticDirWithPreloadManifest();

  const links = await routePreloadLinksForPath({ staticDir, pathname: '/watch/' });

  assert.match(links ?? '', /watch-route-abc\.js/);
});

test('routePreloadLinksForPath returns null for unmatched routes, empty entries, and missing or malformed manifests', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  assert.equal(await routePreloadLinksForPath({ staticDir, pathname: '/streamer' }), null);
  assert.equal(await routePreloadLinksForPath({ staticDir, pathname: '/empty' }), null);

  const bareDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(bareDir, 'index.html'), indexHtml(), 'utf-8');
  assert.equal(await routePreloadLinksForPath({ staticDir: bareDir, pathname: '/watch' }), null);

  const brokenDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(brokenDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(join(brokenDir, 'route-preload-manifest.json'), 'not json');
  assert.equal(await routePreloadLinksForPath({ staticDir: brokenDir, pathname: '/watch' }), null);
});

test('routePreloadLinksForPath skips an invalid pattern without dropping later routes', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(
    join(staticDir, 'route-preload-manifest.json'),
    JSON.stringify({
      version: 1,
      routes: [
        { pattern: '^/(watch$', js: ['assets/broken.js'] },
        { pattern: '^/watch$', js: ['assets/watch-route-abc.js'] },
      ],
    }),
  );

  const links = await routePreloadLinksForPath({ staticDir, pathname: '/watch' });

  assert.equal(links, '<link rel="modulepreload" crossorigin href="/assets/watch-route-abc.js">');
});

test('serveSpaShellWithRoutePreloads injects hints into the shell head for a known route', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const response = captureResponse();

  const served = await serveSpaShellWithRoutePreloads({ response, staticDir, pathname: '/watch' });

  assert.equal(served, true);
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(
    response.body,
    /<link rel="modulepreload" crossorigin href="\/assets\/watch-route-abc\.js"><link rel="modulepreload" crossorigin href="\/assets\/review-shell-def\.js"><\/head>/,
  );
  // Still the SPA shell: the mount point holds only the server's crawler copy,
  // which the client clears on mount.
  assert.match(response.body, /<div id="app"><div class="crawler-copy"><main><h1>/);
});

test('a room shell carries a dns-prefetch for the game socket host; bad values and other routes get none', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  await writeFile(
    join(staticDir, 'route-preload-manifest.json'),
    JSON.stringify({
      version: 1,
      routes: [
        {
          pattern: '^/room(?:/[^/]+)?$',
          // The real origin, then planted values the server must drop: a
          // non-http scheme, an attribute break-out, a non-string, garbage.
          dnsPrefetch: [
            'https://socket.mistboard.com',
            'javascript:alert(1)',
            'https://x.test/"><script>alert(1)</script>',
            42,
            'not a url',
          ],
          css: ['assets/live-abc.css'],
          js: ['assets/live-abc.js'],
        },
        { pattern: '^/watch$', js: ['assets/watch-route-abc.js'] },
      ],
    }),
  );

  const room = captureResponse();
  const served = await serveSpaShellWithRoutePreloads({
    response: room,
    staticDir,
    pathname: '/room/abc123',
    publicHost: 'https://mistboard.com',
    gameMeta: async () => null,
  });
  assert.equal(served, true);
  assert.equal(room.status, 200);
  const head = room.body.slice(0, room.body.indexOf('</head>'));
  assert.ok(
    head.includes('<link rel="dns-prefetch" href="https://socket.mistboard.com">'),
    'room head names the socket host',
  );
  // The break-out value parses as a URL; only its escaped origin survives.
  assert.equal(head.match(/rel="dns-prefetch"/g)?.length, 2);
  assert.ok(head.includes('<link rel="dns-prefetch" href="https://x.test">'));
  assert.ok(!head.includes('javascript:'));
  assert.ok(!room.body.includes('<script>alert(1)'));
  // The hint leads the route's links, ahead of the stylesheets and preloads.
  assert.ok(
    head.indexOf('rel="dns-prefetch"') < head.indexOf('href="/assets/live-abc.css"'),
    'dns-prefetch comes first',
  );

  const watch = captureResponse();
  await serveSpaShellWithRoutePreloads({ response: watch, staticDir, pathname: '/watch' });
  assert.ok(!watch.body.includes('dns-prefetch'), 'a route without a socket gets no hint');
});

test('serveSpaShellWithRoutePreloads gives a route with meta its own title and canonical url', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const response = captureResponse();

  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/learn/xiangqi',
    publicHost: 'https://mistboard.com',
  });

  assert.equal(served, true);
  assert.match(response.body, /<title>Learn Chinese Chess \(Xiangqi\) \| Mistboard<\/title>/);
  assert.match(
    response.body,
    /<meta property="og:url" content="https:\/\/mistboard\.com\/learn\/xiangqi">/,
  );
  // Still the SPA shell: the meta is the only thing prerendered.
  assert.match(response.body, /<div id="app"><\/div>/);
});

test('serveSpaShellWithRoutePreloads serves route meta even with no preload manifest entry', async () => {
  // /learn/xiangqi has route meta but no manifest entry in the fixture. The old
  // early-return on missing preloads would have dropped the meta entirely.
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/learn/xiangqi',
    publicHost: 'https://mistboard.com',
  });

  assert.equal(served, true);
  assert.match(response.body, /<title>Learn Chinese Chess \(Xiangqi\) \| Mistboard<\/title>/);
});

test('/correspondence previews the house game in its title, description and share card', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/correspondence',
    publicHost: 'https://mistboard.com',
  });
  assert.equal(served, true);
  const title = 'Play Brian H. Liou by Correspondence | Mistboard';
  assert.match(response.body, new RegExp(`<title>${title.replace(/[|()]/g, '\\$&')}</title>`));
  for (const tag of ['property="og:title"', 'name="twitter:title"']) {
    assert.ok(response.body.includes(`<meta ${tag} content="${title}"`), tag);
  }
  for (const tag of [
    'name="description"',
    'property="og:description"',
    'name="twitter:description"',
  ]) {
    const content = response.body.match(new RegExp(`<meta\\s+${tag}\\s+content="([^"]*)"`))?.[1];
    assert.match(content ?? '', /Brian H\. Liou at 3 days per move/, tag);
  }
  // Its own card (#1357), not the site card the shell carries.
  for (const tag of ['property="og:image"', 'name="twitter:image"']) {
    assert.ok(
      response.body.includes(
        `<meta ${tag} content="https://mistboard.com${CORRESPONDENCE_OG_IMAGE_PATH}"`,
      ),
      tag,
    );
  }
  assert.match(CORRESPONDENCE_OG_IMAGE_PATH, /^\/og\/correspondence\.png\?v=\d+$/);
  // Still a play surface, not a search landing page.
  assert.match(response.body, /<meta name="robots" content="noindex/);
});

test('the correspondence page serves all three locales, each distinct and cross-linked (#1359)', async () => {
  // Until #1359 only /correspondence was routable: the page's copy was in the
  // zh catalogs, but /zh-hans/correspondence and /zh-hant/correspondence 404'd.
  const staticDir = await staticDirWithPreloadManifest();
  const titles = new Set<string>();
  const descriptions = new Set<string>();
  for (const route of ['/correspondence', '/zh-hans/correspondence', '/zh-hant/correspondence']) {
    assert.ok(isClientRoute(route), `${route} would 404 on a direct hit in production`);
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    assert.equal(served, true, `${route} fell through to the plain shell`);
    const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    assert.ok(title && title !== 'Mistboard', `${route} serves the default title`);
    titles.add(title);
    descriptions.add(
      response.body.match(/<meta\s+name="description"\s+content="([^"]*)"/)?.[1] ?? '',
    );
    assert.ok(
      response.body.includes(`<link rel="canonical" href="https://mistboard.com${route}">`),
      `${route} is missing its self canonical`,
    );
    for (const [lang, href] of [
      ['en', 'https://mistboard.com/correspondence'],
      ['zh-Hans', 'https://mistboard.com/zh-hans/correspondence'],
      ['zh-Hant', 'https://mistboard.com/zh-hant/correspondence'],
      ['x-default', 'https://mistboard.com/correspondence'],
    ]) {
      assert.ok(
        response.body.includes(`<link rel="alternate" hreflang="${lang}" href="${href}">`),
        `${route} is missing the ${lang} alternate`,
      );
    }
    const lang = route.startsWith('/zh-hans')
      ? 'zh-Hans'
      : route.startsWith('/zh-hant')
        ? 'zh-Hant'
        : 'en';
    assert.match(response.body, new RegExp(`<html lang="${lang}">`));
    // Each language previews the house game with its own card, and stays out
    // of search like the English page.
    assert.ok(
      response.body.includes(
        `<meta property="og:image" content="https://mistboard.com${CORRESPONDENCE_OG_IMAGE_PATH}"`,
      ),
      `${route} lost its share card`,
    );
    assert.match(response.body, /<meta name="robots" content="noindex/);
    assert.ok(!SITEMAP_STATIC_ROUTES.includes(route), `${route} is noindex but in the sitemap`);
  }
  assert.equal(titles.size, 3, 'titles must not fall back to English');
  assert.equal(descriptions.size, 3, 'descriptions must not fall back to English');
  assert.ok(!isClientRoute('/zh-hans/correspondence/anything'));
});

for (const [pathname, title, description] of [
  [
    '/practice/position',
    'Play Out a Xiangqi Position | Mistboard',
    'Practise a xiangqi (Chinese chess) position against the engine. Set up a position in the board editor, then play it out to practise winning or holding a draw.',
  ],
]) {
  test(`${pathname} serves a noindex static preview without disclosing query content`, async () => {
    const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
    await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
    let bareShell: string | undefined;
    for (const search of [
      '',
      '?fen=PRIVATE_POSITION_SENTINEL&solution=SECRET_SOLUTION_SENTINEL&goal=mate&side=black',
      '?fen=invalid&goal=INVALID_GOAL_SENTINEL&side=red&title=PRIVATE_TITLE_SENTINEL',
    ]) {
      const response = captureResponse();
      const served = await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        search,
        publicHost: 'https://mistboard.com',
      });
      assert.equal(served, true);
      assert.equal(response.status, 200);
      assert.ok(response.body.includes(`<title>${title}</title>`));
      assert.ok(response.body.includes(`<meta property="og:title" content="${title}">`));
      assert.ok(
        response.body.includes(`<meta property="og:description" content="${description}">`),
      );
      assert.ok(response.body.includes(`<meta name="description" content="${description}">`));
      assert.ok(response.body.includes(`<meta name="twitter:title" content="${title}">`));
      assert.ok(
        response.body.includes(`<meta name="twitter:description" content="${description}">`),
      );
      assert.ok(
        response.body.includes(
          `<meta property="og:url" content="https://mistboard.com${pathname}">`,
        ),
      );
      assert.match(response.body, /<meta name="robots" content="noindex, nofollow">/);
      assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow');
      // A noindex page carries no canonical: one pointing at another page
      // (/play used to name the homepage) sends a crawler conflicting signals.
      assert.doesNotMatch(response.body, /rel="canonical"/);
      assert.equal(response.body.match(/<meta name="robots"/g)?.length, 1);
      assert.match(response.body, /<meta property="og:image" content="old">/);
      assert.doesNotMatch(response.body, /SENTINEL|\/og\/position\//);
      bareShell ??= response.body;
      assert.equal(response.body, bareShell, 'query fields must not affect any part of the shell');
    }
  });
}

for (const pathname of [
  '/titles',
  '/reports',
  '/engines',
  '/engine/PRIVATE_ENGINE_SENTINEL',
  '/accounts',
  '/database',
  '/broadcast/xiangqi/ops',
  '/forum/reports',
]) {
  test(`${pathname} serves only the generic noindex shell`, async () => {
    const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
    await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
    for (const suffix of ['', '/']) {
      const response = captureResponse();
      const served = await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: `${pathname}${suffix}`,
        search:
          '?q=PRIVATE_ACCOUNT_SENTINEL&fen=PRIVATE_POSITION_SENTINEL&solution=SECRET_SOLUTION_SENTINEL',
        publicHost: 'https://mistboard.com',
      });
      assert.equal(served, true);
      assert.equal(response.status, 200);
      assert.equal(response.headers['x-robots-tag'], 'noindex, nofollow');
      assert.match(response.body, /<title>Mistboard<\/title>/);
      assert.match(response.body, /<meta property="og:title" content="old">/);
      assert.match(response.body, /<meta property="og:description" content="old">/);
      assert.match(response.body, /<meta name="robots" content="noindex, nofollow">/);
      assert.equal(response.body.match(/<meta name="robots"/g)?.length, 1);
      assert.doesNotMatch(response.body, /SENTINEL|rel="canonical"|hreflang|\/og\//);
      assert.equal(response.body, setRobotsMeta(indexHtml(), 'noindex, nofollow'));
    }
  });
}

// Sitemap routes whose meta comes from a dedicated per-locale renderer rather
// than SPA_ROUTE_META: the article and rules indexes, and '/' which is the
// static index itself. There is no third category any more. Every other
// advertised route now carries its own title.
const SITEMAP_ROUTES_WITH_OWN_RENDERER = new Set([
  '/',
  // The Chinese home pages: prerendered files with meta baked at build time
  // (prerender-articles.mjs), served by servePrerenderedPage. The test below
  // covers them through that renderer instead.
  '/zh-hans',
  '/zh-hant',
  '/blog',
  '/zh-hans/blog',
  '/zh-hant/blog',
  '/rules',
  '/zh-hans/rules',
  '/zh-hant/rules',
  // The play pages, likewise: the build bakes each game's head with its board
  // (apps/web/src/play/play-prerender.ts), and play-copy.test.ts there holds
  // the 48 titles distinct and to length.
  ...SITEMAP_STATIC_ROUTES.filter((route) => /^(?:\/zh-han[st])?\/play(?:\/|$)/.test(route)),
]);

// The old version of this test hand-listed four routes while claiming "every",
// which is how /videos came to sit in the sitemap with no meta at all, serving
// the homepage title to a crawler. Ten more were in the same state behind it.
test('every sitemap SPA route carries its own distinct title', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const titles = new Map<string, string>();
  for (const route of SITEMAP_STATIC_ROUTES) {
    if (SITEMAP_ROUTES_WITH_OWN_RENDERER.has(route)) continue;
    assert.ok(isClientRoute(route), `${route} is advertised but is not a client route`);
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? 'Mistboard';
    assert.ok(
      title !== 'Mistboard',
      `${route} serves the default shell title. Give it an SPA_ROUTE_META entry before advertising it in the sitemap.`,
    );
    const clash = [...titles.entries()].find(([, other]) => other === title);
    assert.ok(!clash, `${route} shares a title with ${clash?.[0]}`);
    titles.set(route, title);
  }
  assert.ok(titles.size > 0, 'expected sitemap SPA routes to be checked');
});

// The point of #293: a Chinese-language visitor arriving at a prefixed URL used
// to get the 404 page, and a crawler had no Chinese URL to index at all.
test('the videos library serves all three locales, each distinct and cross-linked', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const seen = new Map<string, { title: string; body: string }>();
  for (const route of ['/videos', '/zh-hans/videos', '/zh-hant/videos']) {
    assert.ok(isClientRoute(route), `${route} would 404 on a direct hit in production`);
    assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    assert.equal(served, true, `${route} fell through to the plain shell`);
    const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    assert.ok(title && title !== 'Mistboard', `${route} serves the default title`);
    seen.set(route, { title, body: response.body });
    // hreflang, so the three read as one page in three languages rather than
    // three near-duplicates competing with each other.
    // x-default (missing until 2026-10-15) names the page for a reader whose
    // language is none of the three.
    for (const [lang, href] of [
      ['en', 'https://mistboard.com/videos'],
      ['zh-Hans', 'https://mistboard.com/zh-hans/videos'],
      ['zh-Hant', 'https://mistboard.com/zh-hant/videos'],
      ['x-default', 'https://mistboard.com/videos'],
    ]) {
      assert.ok(
        response.body.includes(`<link rel="alternate" hreflang="${lang}" href="${href}">`),
        `${route} is missing the ${lang} alternate`,
      );
    }
  }
  assert.equal(new Set([...seen.values()].map((v) => v.title)).size, 3, 'titles must differ');
  // <html lang> follows the prefix, so a crawler and a screen reader both get
  // the served language rather than index.html's baked-in English.
  assert.match(seen.get('/zh-hans/videos')!.body, /<html lang="zh-Hans">/);
  assert.match(seen.get('/zh-hant/videos')!.body, /<html lang="zh-Hant">/);
  assert.match(seen.get('/videos')!.body, /<html lang="en">/);
});

// Moved from brianhliou.com/challenges/ with its zh copies (2026-10-07), so
// each language needs a URL of its own for the old pages to redirect to.
test('Washington Xiangqi serves three distinct locale metas with canonical and all alternates', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const seenDescriptions = new Set<string>();
  for (const [prefix, lang, expectedTitle] of [
    ['', 'en', 'Washington Xiangqi: Chinese chess in Greater Seattle'],
    ['/zh-hans', 'zh-Hans', '华州象棋 Washington Xiangqi：大西雅图地区的象棋'],
    ['/zh-hant', 'zh-Hant', '華州象棋 Washington Xiangqi：大西雅圖地區的象棋'],
  ]) {
    const route = `${prefix}/washington-xiangqi`;
    assert.ok(isClientRoute(route), `${route} would 404 on a direct hit`);
    assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
    const response = captureResponse();
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: route,
        publicHost: 'https://mistboard.com',
      }),
      true,
    );
    assert.ok(response.body.includes(`<title>${expectedTitle}</title>`), route);
    assert.ok(response.body.includes(`<html lang="${lang}">`), route);
    assert.ok(
      response.body.includes(`<link rel="canonical" href="https://mistboard.com${route}">`),
      route,
    );
    for (const [alternatePrefix, alternateLang] of [
      ['', 'en'],
      ['/zh-hans', 'zh-Hans'],
      ['/zh-hant', 'zh-Hant'],
      ['', 'x-default'],
    ]) {
      assert.ok(
        response.body.includes(
          `<link rel="alternate" hreflang="${alternateLang}" href="https://mistboard.com${alternatePrefix}/washington-xiangqi">`,
        ),
        `${route}: ${alternateLang}`,
      );
    }
    const description = SPA_ROUTE_META[route]!.description;
    assert.ok(response.body.includes(`<meta name="description" content="${description}">`));
    assert.doesNotMatch(
      `${expectedTitle} ${description}`,
      /\u2014|\bfirst\b|\bonly\b|首个|首個|唯一/i,
    );
    if (lang === 'en') assert.doesNotMatch(`${expectedTitle} ${description}`, /[\u4e00-\u9fff]/);
    else assert.match(description, /象棋/);
    seenDescriptions.add(description);
  }
  assert.equal(seenDescriptions.size, 3, 'descriptions must not fall back to English');
  assert.ok(!isClientRoute('/zh-hans/washington-xiangqi/anything'));
});

test('the engine champions page serves all three locales, each distinct and cross-linked', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const titles = new Set<string>();
  for (const route of ['/champions', '/zh-hans/champions', '/zh-hant/champions']) {
    assert.ok(isClientRoute(route), `${route} would 404 on a direct hit in production`);
    assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    assert.equal(served, true, `${route} fell through to the plain shell`);
    const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    assert.ok(title && title !== 'Mistboard', `${route} serves the default title`);
    titles.add(title);
    for (const [lang, href] of [
      ['en', 'https://mistboard.com/champions'],
      ['zh-Hans', 'https://mistboard.com/zh-hans/champions'],
      ['zh-Hant', 'https://mistboard.com/zh-hant/champions'],
    ]) {
      assert.ok(
        response.body.includes(`<link rel="alternate" hreflang="${lang}" href="${href}">`),
        `${route} is missing the ${lang} alternate`,
      );
    }
    const lang = route.startsWith('/zh-hans')
      ? 'zh-Hans'
      : route.startsWith('/zh-hant')
        ? 'zh-Hant'
        : 'en';
    assert.match(response.body, new RegExp(`<html lang="${lang}">`));
  }
  assert.equal(titles.size, 3, 'titles must differ');
  // The page's first name, /challenges, is a 301 hop, never a sitemap entry.
  for (const old of ['/challenges', '/zh-hans/challenges', '/zh-hant/challenges']) {
    assert.ok(!SITEMAP_STATIC_ROUTES.includes(old), `${old} is still in the sitemap`);
  }
  // /challenge/:id (a correspondence invite) is a different route; the
  // champions page and its old name must not swallow it.
  assert.ok(isClientRoute('/challenge/abc123'));
  assert.ok(!isClientRoute('/challenges/abc123'));
  assert.ok(!isClientRoute('/champions/abc123'));
});

test('the xiangqi course serves all three locales, each distinct and cross-linked', async () => {
  // Before 2026-09-22 only /learn/xiangqi was routable: the zh course existed
  // in the bundle (learn-copy-zh.ts) and had no URL, so nothing could index
  // or share it. Same contract as the videos library above.
  const staticDir = await staticDirWithPreloadManifest();
  const seen = new Map<string, { title: string; body: string }>();
  for (const route of ['/learn/xiangqi', '/zh-hans/learn/xiangqi', '/zh-hant/learn/xiangqi']) {
    assert.ok(isClientRoute(route), `${route} would 404 on a direct hit in production`);
    assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    assert.equal(served, true, `${route} fell through to the plain shell`);
    const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    assert.ok(title && title !== 'Mistboard', `${route} serves the default title`);
    seen.set(route, { title, body: response.body });
    for (const [lang, href] of [
      ['en', 'https://mistboard.com/learn/xiangqi'],
      ['zh-Hans', 'https://mistboard.com/zh-hans/learn/xiangqi'],
      ['zh-Hant', 'https://mistboard.com/zh-hant/learn/xiangqi'],
    ]) {
      assert.ok(
        response.body.includes(`<link rel="alternate" hreflang="${lang}" href="${href}">`),
        `${route} is missing the ${lang} alternate`,
      );
    }
  }
  assert.equal(new Set([...seen.values()].map((v) => v.title)).size, 3, 'titles must differ');
  assert.match(seen.get('/zh-hans/learn/xiangqi')!.body, /<html lang="zh-Hans">/);
  assert.match(seen.get('/zh-hant/learn/xiangqi')!.body, /<html lang="zh-Hant">/);
  assert.match(seen.get('/learn/xiangqi')!.body, /<html lang="en">/);
});

test('the practice shelf serves all three locales, each distinct and cross-linked', async () => {
  // /zh-hans/practice 404'd in production on 2026-10-07 while the Chinese course
  // beside it served: the page and its zh catalogue existed, but only the English
  // URL was a route. Same contract as the course above.
  const staticDir = await staticDirWithPreloadManifest();
  const titles = new Set<string>();
  for (const [route, lang] of [
    ['/practice', 'en'],
    ['/zh-hans/practice', 'zh-Hans'],
    ['/zh-hant/practice', 'zh-Hant'],
  ] as const) {
    assert.ok(isClientRoute(route), `${route} would 404 on a direct hit in production`);
    assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    assert.equal(served, true, `${route} fell through to the plain shell`);
    titles.add(response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '');
    assert.match(response.body, new RegExp(`<html lang="${lang}">`));
    for (const [alt, href] of [
      ['en', 'https://mistboard.com/practice'],
      ['zh-Hans', 'https://mistboard.com/zh-hans/practice'],
      ['zh-Hant', 'https://mistboard.com/zh-hant/practice'],
    ]) {
      assert.ok(
        response.body.includes(`<link rel="alternate" hreflang="${alt}" href="${href}">`),
        `${route} is missing the ${alt} alternate`,
      );
    }
  }
  assert.equal(titles.size, 3, 'titles must differ');
});

// The locale groups carried hreflang but no canonical until 2026-10-02, so a
// crawler had alternates naming three URLs and nothing saying which URL each
// page is (a query-string variant or a trailing-slash copy could compete). Each
// member names itself, exactly once.
test('every locale-group SPA route names itself as canonical', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const groups = [
    '/videos',
    '/bots',
    '/learn/xiangqi',
    '/champions',
    '/washington-xiangqi',
    '/practice',
    '/analysis/xiangqi',
    '/editor/xiangqi',
  ];
  for (const group of groups) {
    for (const route of [group, `/zh-hans${group}`, `/zh-hant${group}`]) {
      const response = captureResponse();
      const served = await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: route,
        publicHost: 'https://mistboard.com',
        routeBody: async () => null,
      });
      assert.equal(served, true, `${route} fell through to the plain shell`);
      const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
      assert.deepEqual(
        canonicals,
        [`<link rel="canonical" href="https://mistboard.com${route}">`],
        `${route} canonical`,
      );
    }
  }
});

// --- position routes (/analysis, /editor) --------------------------------------

// Until 2026-10-15 the xiangqi board and editor had one English URL each, so a
// Chinese search (象棋AI分析, 摆残局) had nothing in its language to land on.
test('the xiangqi analysis board and editor serve all three locales, cross-linked', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  for (const surface of ['analysis', 'editor'] as const) {
    const group = `/${surface}/xiangqi`;
    const titles = new Set<string>();
    for (const [route, lang] of [
      [group, 'en'],
      [`/zh-hans${group}`, 'zh-Hans'],
      [`/zh-hant${group}`, 'zh-Hant'],
    ] as const) {
      assert.ok(isClientRoute(route), `${route} would 404 on a direct hit in production`);
      assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
      const response = captureResponse();
      const served = await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: route,
        publicHost: 'https://mistboard.com',
      });
      assert.equal(served, true, `${route} fell through to the plain shell`);
      const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
      titles.add(title);
      assert.match(response.body, new RegExp(`<html lang="${lang}">`));
      assert.ok(
        response.body.includes(`<link rel="canonical" href="https://mistboard.com${route}">`),
        `${route} has no self canonical`,
      );
      for (const [alt, href] of [
        ['en', `https://mistboard.com${group}`],
        ['zh-Hans', `https://mistboard.com/zh-hans${group}`],
        ['zh-Hant', `https://mistboard.com/zh-hant${group}`],
        ['x-default', `https://mistboard.com${group}`],
      ]) {
        assert.ok(
          response.body.includes(`<link rel="alternate" hreflang="${alt}" href="${href}">`),
          `${route} is missing the ${alt} alternate`,
        );
      }
      if (lang !== 'en') {
        assert.match(
          title,
          surface === 'analysis' ? /象棋AI(在线|線上)分析/ : /象棋(摆|擺)残|象棋(摆|擺)殘/,
        );
        assert.doesNotMatch(response.body, /Xiangqi (Analysis Board|Board Editor) \|/);
      }
      assert.doesNotMatch(title, /\u2014/, `${route} title has an em dash`);
    }
    assert.equal(titles.size, 3, `${surface} titles must differ`);
  }
});

// Until 2026-12-02 only the xiangqi board had zh URLs; a Chinese reader who
// switched boards landed on an English page with an English head.
test('every launched analysis board serves all three locales with its Chinese name', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const names: Record<string, readonly [string, string]> = {
    jieqi: ['揭棋', '揭棋'],
    banqi: ['暗棋', '暗棋'],
    'three-kingdoms-banqi': ['三国暗棋', '三國暗棋'],
    'ffq-banqi': ['翻翻棋', '翻翻棋'],
    'duck-xiangqi': ['鸭子象棋', '鴨子象棋'],
    'crazyhouse-xiangqi': ['疯狂屋象棋', '瘋狂屋象棋'],
    'dark-xiangqi': ['迷雾象棋', '迷霧象棋'],
    'dark-chess': ['迷雾国际象棋', '迷霧西洋棋'],
    jungle: ['斗兽棋', '鬥獸棋'],
    'jungle-flip': ['翻翻兽棋', '翻翻獸棋'],
    go: ['围棋', '圍棋'],
    gomoku: ['五子棋', '五子棋'],
    'chinese-checkers': ['中国跳棋', '中國跳棋'],
  };
  const others = LOCALIZED_ANALYSIS_SLUGS.filter((slug) => slug !== 'xiangqi');
  assert.deepEqual([...others].sort(), Object.keys(names).sort());
  // Boards with no engine in the browser never promise one.
  const engineless = new Set([
    'three-kingdoms-banqi',
    'ffq-banqi',
    'duck-xiangqi',
    'dark-xiangqi',
    'dark-chess',
  ]);
  for (const slug of others) {
    const group = `/analysis/${slug}`;
    for (const [route, lang, name] of [
      [group, 'en', null],
      [`/zh-hans${group}`, 'zh-Hans', names[slug]![0]],
      [`/zh-hant${group}`, 'zh-Hant', names[slug]![1]],
    ] as const) {
      assert.ok(isClientRoute(route), route);
      assert.ok(SITEMAP_STATIC_ROUTES.includes(route), `${route} is not in the sitemap`);
      const response = captureResponse();
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: route,
        publicHost: 'https://mistboard.com',
      });
      const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
      const description =
        response.body.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
      assert.match(response.body, new RegExp(`<html lang="${lang}">`), route);
      assert.ok(
        response.body.includes(`<link rel="canonical" href="https://mistboard.com${route}">`),
        `${route} has no self canonical`,
      );
      for (const [alt, href] of [
        ['en', group],
        ['zh-Hans', `/zh-hans${group}`],
        ['zh-Hant', `/zh-hant${group}`],
        ['x-default', group],
      ]) {
        assert.ok(
          response.body.includes(
            `<link rel="alternate" hreflang="${alt}" href="https://mistboard.com${href}">`,
          ),
          `${route} is missing the ${alt} alternate`,
        );
      }
      if (name) {
        assert.ok(
          title.startsWith(lang === 'zh-Hans' ? `${name}在线分析` : `${name}線上分析`),
          title,
        );
        assert.match(
          title,
          lang === 'zh-Hans' ? /分析棋盘 \| Mistboard$/ : /分析棋盤 \| Mistboard$/,
        );
        assert.ok(description.includes(name), `${route}: ${description}`);
        assert.equal(/引擎/.test(title + description), !engineless.has(slug), route);
        assert.doesNotMatch(title + description, /皮卡|Pikafish/, route);
      } else {
        assert.match(title, / Analysis Board \| Mistboard$/, route);
      }
      assert.doesNotMatch(title + description, /—/, `${route} has an em dash`);
    }
  }
});

// Chinese Checkers launched (#1232): its three board URLs carry their head copy
// from the launch switch, like every launched board, indexable and in the
// sitemap; the server flag stays a kill switch for play, not for these pages.
test('the launched Chinese Checkers board serves its head copy in all three languages', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const group = '/analysis/chinese-checkers';
  const routes = [
    [group, 'en', null],
    [`/zh-hans${group}`, 'zh-Hans', '中国跳棋在线分析'],
    [`/zh-hant${group}`, 'zh-Hant', '中國跳棋線上分析'],
  ] as const;
  assert.ok(LOCALIZED_ANALYSIS_SLUGS.includes('chinese-checkers'));
  for (const [route, lang, zhTitle] of routes) {
    assert.ok(SITEMAP_STATIC_ROUTES.includes(route), route);
    assert.equal(isClientRoute(route), true, route);
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    const body = response.body;
    assert.doesNotMatch(body, /<meta name="robots" content="noindex/, route);
    const title = body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
    if (zhTitle) {
      assert.match(body, new RegExp(`<html lang="${lang}">`), route);
      assert.ok(title.startsWith(zhTitle), `${route}: ${title}`);
      assert.match(title, /引擎/, route);
      assert.doesNotMatch(body, /FEN/, `${route}: the board has no import panel`);
    } else {
      assert.equal(title, 'Chinese Checkers Analysis Board | Mistboard', route);
    }
    assert.doesNotMatch(title, /—/, route);
    for (const [alt, href] of [
      ['zh-Hans', `/zh-hans${group}`],
      ['zh-Hant', `/zh-hant${group}`],
    ]) {
      assert.ok(
        body.includes(
          `<link rel="alternate" hreflang="${alt}" href="https://mistboard.com${href}">`,
        ),
        `${route} is missing the ${alt} alternate`,
      );
    }
  }
});

// #1314: until 2026-12-03 only the xiangqi editor had zh URLs; the other
// launched boards' editors (摆局) were English-only.
test('every launched board editor serves all three locales with its Chinese name', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const names: Record<string, readonly [string, string]> = {
    jieqi: ['揭棋', '揭棋'],
    banqi: ['暗棋', '暗棋'],
    'duck-xiangqi': ['鸭子象棋', '鴨子象棋'],
    'crazyhouse-xiangqi': ['疯狂屋象棋', '瘋狂屋象棋'],
    'dark-xiangqi': ['迷雾象棋', '迷霧象棋'],
    'dark-chess': ['迷雾国际象棋', '迷霧西洋棋'],
    jungle: ['斗兽棋', '鬥獸棋'],
    'jungle-flip': ['翻翻兽棋', '翻翻獸棋'],
    'three-kingdoms-banqi': ['三国暗棋', '三國暗棋'],
    'ffq-banqi': ['翻翻棋', '翻翻棋'],
    go: ['围棋', '圍棋'],
    gomoku: ['五子棋', '五子棋'],
    'chinese-checkers': ['中国跳棋', '中國跳棋'],
  };
  const others = LOCALIZED_EDITOR_SLUGS.filter((slug) => slug !== 'xiangqi');
  assert.deepEqual([...others].sort(), Object.keys(names).sort());
  for (const slug of others) {
    const group = `/editor/${slug}`;
    for (const [route, lang, name] of [
      [group, 'en', null],
      [`/zh-hans${group}`, 'zh-Hans', names[slug]![0]],
      [`/zh-hant${group}`, 'zh-Hant', names[slug]![1]],
    ] as const) {
      assert.ok(isClientRoute(route), route);
      assert.ok(SITEMAP_STATIC_ROUTES.includes(route), `${route} is not in the sitemap`);
      const response = captureResponse();
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: route,
        publicHost: 'https://mistboard.com',
      });
      const title = response.body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
      const description =
        response.body.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '';
      assert.match(response.body, new RegExp(`<html lang="${lang}">`), route);
      assert.ok(
        response.body.includes(`<link rel="canonical" href="https://mistboard.com${route}">`),
        `${route} has no self canonical`,
      );
      for (const [alt, href] of [
        ['en', group],
        ['zh-Hans', `/zh-hans${group}`],
        ['zh-Hant', `/zh-hant${group}`],
        ['x-default', group],
      ]) {
        assert.ok(
          response.body.includes(
            `<link rel="alternate" hreflang="${alt}" href="https://mistboard.com${href}">`,
          ),
          `${route} is missing the ${alt} alternate`,
        );
      }
      if (name) {
        assert.ok(title.startsWith(lang === 'zh-Hans' ? `${name}摆局` : `${name}擺局`), title);
        assert.ok(description.includes(name), `${route}: ${description}`);
      } else {
        assert.match(title, / Board Editor \| Mistboard$/, route);
      }
      assert.doesNotMatch(title + description, /\u2014/, `${route} has an em dash`);
    }
  }
});

test('a zh xiangqi board keeps its FEN card, and only launched boards have zh board URLs', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const fen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
  for (const pathname of ['/zh-hans/analysis/xiangqi', '/zh-hant/editor/xiangqi']) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search: `?fen=${encodeURIComponent(fen)}`,
      publicHost: 'https://mistboard.com',
    });
    assert.match(response.body, /<html lang="zh-Han[st]">/, pathname);
    assert.match(
      response.body,
      /<meta property="og:image" content="https:\/\/mistboard\.com\/og\/position\/xiangqi\.png\?fen=/,
      pathname,
    );
    // The canonical drops the query: one URL per locale, not one per position.
    assert.ok(
      response.body.includes(`<link rel="canonical" href="https://mistboard.com${pathname}">`),
      pathname,
    );
  }
  assert.equal(isClientRoute('/zh-hans/analysis/banqi'), true);
  for (const route of [
    '/zh-hans/analysis/fortress-xiangqi',
    '/zh-hant/analysis/atomic-xiangqi',
    '/zh-hans/analysis/chess960',
    '/zh-hant/editor/fortress-xiangqi',
    '/zh-hans/editor/xiangqi-mahjong',
    '/zh-hans/analysis',
    '/zh-hans/editor',
  ]) {
    assert.equal(isClientRoute(route), false, `${route} should 404`);
  }
});

test('bare /analysis and /editor name their /xiangqi page as canonical', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  for (const [route, target] of [
    ['/analysis', '/analysis/xiangqi'],
    ['/editor', '/editor/xiangqi'],
  ] as const) {
    assert.equal(SITEMAP_STATIC_ROUTES.includes(route), false, `${route} is an alias, not a page`);
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: route,
      publicHost: 'https://mistboard.com',
    });
    const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
    assert.deepEqual(canonicals, [`<link rel="canonical" href="https://mistboard.com${target}">`]);
    assert.doesNotMatch(response.body, /hreflang/);
  }
});

// A mid-game banqi deal: five public fields plus the sixth field naming the
// identities under the face-down tiles. The og:image URL must carry only the
// five public fields; the sixth is the one thing a share preview may not name.
const BANQI_PUBLIC_FEN = 'X1X2r1X/2XGX1X1/X1s1XX1X/1XXX2XX r A2E2R1H2C1S3a1e1h1c1 3 12';
const BANQI_DEALT_FEN = `${BANQI_PUBLIC_FEN} AAEERHHCSSSaehc`;

test('a variant analysis link with a FEN gets its own title, og:url, and a position card', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/analysis/banqi',
    search: `?fen=${encodeURIComponent(BANQI_DEALT_FEN)}`,
    publicHost: 'https://mistboard.com',
  });

  assert.equal(served, true);
  assert.match(response.body, /<title>Banqi Analysis Board \| Mistboard<\/title>/);
  const image = /<meta property="og:image" content="([^"]*)">/.exec(response.body)?.[1] ?? '';
  assert.equal(
    image,
    `https://mistboard.com/og/position/banqi.png?fen=${encodeURIComponent(BANQI_PUBLIC_FEN).replace(/&/g, '&amp;')}&amp;v=${POSITION_OG_IMAGE_VERSION}`,
  );
  assert.ok(!image.includes('AAEERHHCSSSaehc'), 'the image URL must not carry the deal');
  assert.match(
    response.body,
    /<meta name="twitter:image" content="https:\/\/mistboard\.com\/og\/position\/banqi\.png/,
  );
  // og:url is the link as shared.
  assert.match(
    response.body,
    new RegExp(
      `<meta property="og:url" content="https://mistboard\\.com/analysis/banqi\\?fen=${encodeURIComponent(BANQI_DEALT_FEN).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}">`,
    ),
  );
  assert.match(response.body, /<div id="app"><\/div>/);
});

// --- broadcast pages, /games, puzzle deep links -------------------------------

test('unlisted event, round and both live/finished board HTML keeps its content and one noindex tag', async () => {
  const { tours, rounds, boards, sources } = broadcastDiscoveryFixture();
  const hidden = tours[1]!;
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-unlisted-broadcast-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf8');
  const paths = [
    `/broadcast/xiangqi/${hidden.slug}`,
    `/broadcast/xiangqi/${hidden.slug}/round/${rounds[1]!.id}`,
    ...boards
      .filter((board) => board.tourSlug === hidden.slug)
      .map((board) => `/broadcast/xiangqi/board/${board.id}`),
  ];
  for (const pathname of paths) {
    const response = captureResponse();
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        publicHost: 'https://mistboard.com',
        playerPage: async () => null,
        gameMeta: async () => null,
        broadcastPage: (path) => broadcastPageFor(path, sources),
      }),
      true,
    );
    assert.deepEqual(robotsTags(response.body), ['noindex, follow'], pathname);
    assert.ok(response.body.includes(hidden.name), pathname);
    assert.match(response.body, /<main><p>/, pathname);
  }
});

test('a board relayed from dpxq is served with noindex, follow in the meta tag and the header', async () => {
  const { byKey, sources } = broadcastSourceFixture();
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-dpxq-broadcast-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf8');
  const serve = async (pathname: string) => {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      playerPage: async () => null,
      gameMeta: async () => null,
      broadcastPage: (path) => broadcastPageFor(path, sources),
    });
    return response;
  };
  // Planted: one dpxq board by its own URL, one by its tour's discovery URL.
  for (const key of ['dpxqBoard', 'dpxqTour'] as const) {
    const response = await serve(`/broadcast/xiangqi/board/${byKey[key].board.id}`);
    assert.deepEqual(robotsTags(response.body), ['noindex, follow'], key);
    assert.equal(response.headers['x-robots-tag'], 'noindex, follow', key);
    assert.match(response.body, /<main>/, key);
    const event = await serve(`/broadcast/xiangqi/${byKey[key].tour.slug}`);
    assert.ok(!robotsTags(event.body).some((tag) => tag.includes('noindex')), key);
    assert.equal(event.headers['x-robots-tag'], undefined, key);
  }
  const control = await serve(`/broadcast/xiangqi/board/${byKey.elsewhere.board.id}`);
  assert.ok(!robotsTags(control.body).some((tag) => tag.includes('noindex')));
  assert.equal(control.headers['x-robots-tag'], undefined);
});

// Until 2026-10-17 every URL of sitemap-broadcasts.xml served the empty shell:
// no canonical, no heading, nothing in #app, and Search Console folded them as
// duplicates of one another.
test('a broadcast round serves its canonical and a crawlable body with an h1 and game links', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const path = '/broadcast/xiangqi/2026-wuyang-cup/round/2026-wuyang-cup-r02';
  const response = captureResponse();
  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: `${path}/`,
    search: '?utm_source=x',
    publicHost: 'https://mistboard.com',
    playerPage: async () => null,
    gameMeta: async () => null,
    broadcastPage: async (pathname) =>
      pathname.startsWith(path)
        ? {
            meta: {
              title: 'Round 2 · 32nd Five Rams Cup | Mistboard',
              description: 'Round 2 of the 32nd Five Rams Cup.',
              urlPath: path,
            },
            body: '<main><h1>Round 2 · 32nd Five Rams Cup</h1><ol><li><a href="/broadcast/xiangqi/board/b1">1-0</a></li></ol></main>',
          }
        : null,
  });
  assert.equal(served, true);
  const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
  assert.deepEqual(canonicals, [`<link rel="canonical" href="https://mistboard.com${path}">`]);
  assert.match(response.body, /<title>Round 2 · 32nd Five Rams Cup \| Mistboard<\/title>/);
  const app = /<div id="app">(.*?)<\/div><\/body>/.exec(response.body)?.[1] ?? '';
  assert.match(app, /<h1>Round 2 · 32nd Five Rams Cup<\/h1>/);
  assert.match(app, /<a href="\/broadcast\/xiangqi\/board\/b1">/);
  assert.doesNotMatch(response.body, /noindex/);
});

test('an unknown broadcast id is noindexed and gets no canonical', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/broadcast/xiangqi/board/no-such-board',
    publicHost: 'https://mistboard.com',
    playerPage: async () => null,
    gameMeta: async () => null,
    broadcastPage: async () => ({ noindex: true }),
  });
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
  assert.doesNotMatch(response.body, /rel="canonical"/);
});

test('/games names itself as canonical without its query and carries a heading', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/games/',
    search: '?variant=jieqi',
    publicHost: 'https://mistboard.com',
    playerPage: async () => null,
    broadcastPage: async () => null,
  });
  const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
  assert.deepEqual(canonicals, ['<link rel="canonical" href="https://mistboard.com/games">']);
  assert.match(
    response.body,
    /<div id="app"><div class="crawler-copy"><main><h1>Current games<\/h1>/,
  );
});

test('an unknown puzzle deep link keeps the generic shell with noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const pathname of ['/puzzles/pz_abc123', '/puzzles/pz_abc123/']) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search: '?utm_source=reddit&utm_medium=social',
      publicHost: 'https://mistboard.com',
      playerPage: async () => null,
      broadcastPage: async () => null,
    });
    const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
    assert.deepEqual(canonicals, [], pathname);
    assert.match(response.body, /<title>Mistboard<\/title>/);
    assert.match(response.body, /<meta property="og:title" content="old">/);
    assert.match(response.body, /<meta property="og:description" content="old">/);
    assert.match(response.body, /<meta name="robots" content="noindex, follow">/, pathname);
  }
});

// The site's share and copy controls tag the links they hand out with
// utm_source=share (#1223). The tags are for analytics only: the page a tagged
// link opens names the untagged URL as canonical and og:url, and the served
// HTML never echoes them.
test('a share-tagged game, invite, challenge or broadcast link serves utm-free HTML', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const roundPath = '/broadcast/xiangqi/t/round/r';
  const cases = [
    // A game page carries og:url and no canonical link; a round carries both.
    // A room link gets the noindex shell (2026-11-27) and, like a challenge,
    // no og:url or canonical that could echo a tag.
    {
      pathname: '/game/room-1',
      campaign: 'game',
      ogUrl: '/game/room-1',
      canonical: null,
      rewritten: true,
    },
    {
      pathname: '/game/room-1',
      campaign: 'review',
      ogUrl: '/game/room-1',
      canonical: null,
      rewritten: true,
    },
    {
      pathname: '/room/room-2',
      campaign: 'invite',
      ogUrl: null,
      canonical: null,
      rewritten: true,
    },
    {
      pathname: '/challenge/seek_abc',
      campaign: 'challenge',
      ogUrl: null,
      canonical: null,
      rewritten: true,
    },
    {
      pathname: roundPath,
      campaign: 'broadcast',
      ogUrl: roundPath,
      canonical: roundPath,
      rewritten: true,
    },
  ];
  for (const { pathname, campaign, ogUrl, canonical, rewritten } of cases) {
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search: `?utm_source=share&utm_medium=referral&utm_campaign=${campaign}`,
      publicHost: 'https://mistboard.com',
      playerPage: async () => null,
      gameMeta: async (path) =>
        path === '/game/room-1'
          ? {
              title: 'A game | Mistboard',
              description: 'A finished game.',
              urlPath: '/game/room-1',
              imagePath: '/og/game/room-1.png?v=1',
            }
          : null,
      broadcastPage: async (path) =>
        path === roundPath
          ? {
              meta: { title: 'Round | Mistboard', description: 'A round.', urlPath: roundPath },
              body: '<main><h1>Round</h1></main>',
            }
          : null,
    });
    const label = `${pathname} (${campaign})`;
    assert.equal(served, rewritten, label);
    if (!rewritten) {
      assert.equal(response.body, '', label);
      continue;
    }
    // An empty or failed response would pass the utm check below for free.
    assert.equal(response.status, 200, label);
    assert.match(response.body, /<title>[^<]+<\/title>/, label);
    assert.doesNotMatch(response.body, /utm_/, label);
    const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
    assert.deepEqual(
      canonicals,
      canonical ? [`<link rel="canonical" href="https://mistboard.com${canonical}">`] : [],
      label,
    );
    if (ogUrl) {
      assert.match(
        response.body,
        new RegExp(`<meta property="og:url" content="https://mistboard.com${ogUrl}">`),
        label,
      );
    }
  }
});

// A puzzle answers at /puzzles/<id> and /puzzles/<short code>; until
// 2026-10-17 each named itself, so Google saw two self-canonical pages per
// puzzle. Both now name the full-id URL the client links to, through the same
// lookup /api/puzzles/:id uses (the seed store here: persistence is off).
test('a puzzle linked by id or by short code names the full-id URL as canonical', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const puzzle = (loadSeedPuzzleRegistry('xiangqi') as readonly XiangqiPuzzle[])[0]!;
  const code = puzzleShortCode(puzzle.id);
  assert.notEqual(code, puzzle.id);
  const expected = `<link rel="canonical" href="https://mistboard.com/puzzles/${encodeURIComponent(puzzle.id)}">`;
  for (const pathname of [`/puzzles/${puzzle.id}`, `/puzzles/${code}`, `/puzzles/${code}/`]) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search: '?utm_source=reddit&utm_medium=social',
      publicHost: 'https://mistboard.com',
      playerPage: async () => null,
      broadcastPage: async () => null,
    });
    assert.equal(response.status, 200, pathname);
    const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
    assert.deepEqual(canonicals, [expected], pathname);
    assert.doesNotMatch(response.body, /utm_source/, pathname);
  }
});

// Decided 2026-12-15: one puzzle page stays playable and shareable (its title,
// description, og tags and canonical are unchanged) but leaves search, in meta
// and header alike, and the sitemap index no longer names a puzzle file. Per-
// puzzle pages were ~70% of the URLs submitted for one search click in 28 days.
// The /puzzles hub stays indexed.
test('puzzle pages are noindex,follow and out of the sitemap; the /puzzles hub stays indexed', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const index = captureResponse();
  serveSitemapIndex({ response: index, publicHost: 'https://mistboard.com' });
  assert.match(index.body, /sitemap-pages\.xml/);
  assert.doesNotMatch(index.body, /puzzle/);
  assert.equal(sitemapSectionFromPath('/sitemap-puzzles.xml'), null);

  const puzzle = (loadSeedPuzzleRegistry('xiangqi') as readonly XiangqiPuzzle[])[0]!;
  for (const search of ['', '?lang=zh-hans']) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: `/puzzles/${puzzle.id}`,
      search,
      publicHost: 'https://mistboard.com',
      puzzle: async () => puzzle,
    });
    assert.equal(response.status, 200, search);
    assert.deepEqual(robotsTags(response.body), ['noindex, follow'], search);
    assert.equal(response.headers['x-robots-tag'], 'noindex, follow', search);
    // Still a real page: its own preview and the crawler copy, not the shell.
    assert.doesNotMatch(response.body, /<title>Mistboard<\/title>/, search);
    assert.doesNotMatch(response.body, /<meta property="og:title" content="old">/, search);
    assert.match(response.body, /class="crawler-copy"/, search);
  }
  for (const pathname of ['/puzzles', '/puzzles/']) {
    const hub = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response: hub,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
    });
    assert.ok(!robotsTags(hub.body).some((tag) => tag.includes('noindex')), pathname);
    assert.equal(hub.headers['x-robots-tag'], undefined, pathname);
  }
});

test('a puzzle lookup that throws keeps the generic shell with noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/puzzles/bMpKA',
    search: '?utm_source=x',
    publicHost: 'https://mistboard.com',
    playerPage: async () => null,
    broadcastPage: async () => null,
    puzzle: async () => {
      throw new Error('store down');
    },
  });
  assert.equal(response.status, 200);
  const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
  assert.deepEqual(canonicals, []);
  assert.match(response.body, /<title>Mistboard<\/title>/);
  assert.match(response.body, /<meta property="og:title" content="old">/);
  assert.match(response.body, /<meta property="og:description" content="old">/);
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
});

// Each puzzle names itself by its short code and says where it comes from
// (#1440); 4,421 pages had shared about a dozen titles. puzzle-page-meta.test.ts
// covers the wording; this covers the head the shell serves.
test('public puzzle previews name the puzzle, side and goal without solution hints', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const xiangqi = (loadSeedPuzzleRegistry('xiangqi') as readonly XiangqiPuzzle[])[0]!;
  const jungle = (loadSeedPuzzleRegistry('jungle') as readonly JunglePuzzle[])[0]!;
  const cases = [
    {
      puzzle: { ...xiangqi, goal: { type: 'checkmate' } },
      variant: 'Xiangqi',
      goal: 'mates in 2',
      task: 'mate in 2',
    },
    {
      puzzle: { ...xiangqi, goal: { type: 'winning-advantage' } },
      variant: 'Xiangqi',
      goal: 'finds a winning advantage',
      task: 'find a winning advantage',
    },
    {
      puzzle: { ...jungle, goal: { type: 'win' } },
      variant: 'Jungle',
      goal: 'wins in 2',
      task: 'win in 2',
    },
    {
      puzzle: { ...jungle, goal: { type: 'winning-advantage' } },
      variant: 'Jungle',
      goal: 'finds a winning advantage',
      task: 'find a winning advantage',
    },
  ] as const;
  const titles = new Set<string>();
  for (const [entry, turn] of cases.flatMap((entry) =>
    (['red', 'black'] as const).map((turn) => [entry, turn] as const),
  )) {
    const side = turn === 'red' ? 'Red' : 'Black';
    const puzzle = {
      ...entry.puzzle,
      title: 'SOLUTION_HINT: move the cannon to e9',
      initial: { ...entry.puzzle.initial, status: { type: 'playing', turn } },
      solution: [
        { from: 'a1', to: 'a2' },
        { from: 'a9', to: 'a8' },
        { from: 'a2', to: 'a3' },
      ],
    } as XiangqiPuzzle | JunglePuzzle;
    const code = puzzleShortCode(puzzle.id);
    let expectedBody: string | undefined;
    for (const pathname of [`/puzzles/${puzzle.id}`, `/puzzles/${code}/`]) {
      const response = captureResponse();
      let reads = 0;
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        search: '?utm_source=x',
        publicHost: 'https://mistboard.com',
        puzzle: async (id) => {
          assert.ok(id === puzzle.id || id === puzzleShortCode(puzzle.id));
          reads++;
          return puzzle;
        },
      });
      const head = response.body.split('</head>')[0]!;
      const title = /<title>([^<]+)<\/title>/.exec(head)?.[1] ?? '';
      assert.match(
        title,
        new RegExp(
          `^${entry.variant} puzzle #${code}: ${side} ${entry.goal}( at move \\d+)? \\| Mistboard$`,
        ),
      );
      if (pathname.endsWith('/')) titles.add(title);
      const description = /<meta name="description" content="([^"]+)">/.exec(head)?.[1] ?? '';
      assert.ok(description.startsWith(`${side} to move and ${entry.task}`), description);
      assert.ok(description.includes(`#${code}`), description);
      assert.equal(reads, 1, 'one public lookup supplies both meta and canonical');
      for (const tag of ['<meta property="og:title"', '<meta name="twitter:title"']) {
        assert.ok(response.body.includes(`${tag} content="${title}">`));
      }
      for (const tag of ['<meta property="og:description"', '<meta name="twitter:description"']) {
        assert.ok(response.body.includes(`${tag} content="${description}">`));
      }
      // Playable and shareable, out of search (2026-12-15).
      assert.deepEqual(robotsTags(response.body), ['noindex, follow']);
      assert.equal(response.headers['x-robots-tag'], 'noindex, follow');
      assert.doesNotMatch(head, /SOLUTION_HINT|cannon|a1|a2|a3|a9|a8|utm_source/);
      assert.match(response.body, /class="crawler-copy"/);
      assert.match(response.body, /<details><summary>Solution<\/summary>/);
      assert.ok(
        response.body.includes(
          `<meta property="og:url" content="https://mistboard.com/puzzles/${puzzle.id}">`,
        ),
      );
      assert.ok(
        response.body.includes(
          `<link rel="canonical" href="https://mistboard.com/puzzles/${puzzle.id}">`,
        ),
      );
      assert.match(response.body, /<meta property="og:image" content="old">/);
      if (expectedBody) assert.equal(response.body, expectedBody);
      expectedBody = response.body;
    }
    // Neither solution moves, editorial hints nor the board may influence a
    // byte of the preview head. The body carries a closed solution (#959).
    const altered = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response: altered,
      staticDir,
      pathname: `/puzzles/${puzzle.id}`,
      publicHost: 'https://mistboard.com',
      puzzle: async () =>
        ({
          ...puzzle,
          title: 'OTHER_HINT',
          initial: { ...puzzle.initial, board: {} },
          solution: puzzle.solution.map(() => ({ from: 'i1', to: 'i2' })),
        }) as XiangqiPuzzle | JunglePuzzle,
    });
    assert.equal(
      altered.body.split('</head>')[0],
      expectedBody?.split('</head>')[0],
      'solution data must not affect the preview head',
    );
  }
  assert.equal(titles.size, cases.length * 2, 'each goal and side reads differently');
});

test('withheld puzzle previews are generic and noindex by full id and short code', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  resetPuzzleStoreForTests();
  const puzzle = (loadSeedPuzzleRegistry('xiangqi') as readonly XiangqiPuzzle[])[0]!;
  try {
    for (const userId of ['reporter1', 'reporter2', 'reporter3']) {
      await recordPuzzleReport({
        puzzleId: puzzle.id,
        userId,
        deviceId: null,
        reason: 'wrong-solution',
        evidence: {
          initial: puzzle.initial,
          position: puzzle.initial,
          moves: [],
          movePlayed: null,
          solution: puzzle.solution,
        },
      });
    }
    for (const id of [puzzle.id, puzzleShortCode(puzzle.id)]) {
      const response = captureResponse();
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: `/puzzles/${id}`,
        publicHost: 'https://mistboard.com',
      });
      assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
      assert.match(response.body, /<title>Mistboard<\/title>/);
      assert.match(response.body, /<meta property="og:title" content="old">/);
      assert.match(response.body, /<meta property="og:description" content="old">/);
      assert.doesNotMatch(response.body, /rel="canonical"/);
      assert.ok(!response.body.includes(puzzle.title));
    }
  } finally {
    resetPuzzleStoreForTests();
  }
});

test('unpublished puzzle variants cannot expose hidden information in a preview', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const fixture = (loadSeedPuzzleRegistry('xiangqi') as readonly XiangqiPuzzle[])[0]!;
  for (const variant of ['jieqi', 'fog-xiangqi', 'three-kingdoms-banqi', 'unknown']) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: '/puzzles/hidden',
      publicHost: 'https://mistboard.com',
      puzzle: async () =>
        ({ ...fixture, variant, title: 'HIDDEN_TITLE' }) as unknown as XiangqiPuzzle,
    });
    assert.equal(
      response.body,
      indexHtml().replace(
        '<meta name="robots" content="max-image-preview:large" />',
        '<meta name="robots" content="noindex, follow">',
      ),
    );
  }
});

test('malformed puzzle ids keep the generic shell with noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/puzzles/%ZZ',
    publicHost: 'https://mistboard.com',
  });
  assert.match(response.body, /<title>Mistboard<\/title>/);
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
  assert.doesNotMatch(response.body, /rel="canonical"/);
});

// --- tenant game pages (/<tenant>/game/:id, /room/:id) ------------------------

test('live game previews name only the seats and variant, never the hidden position', async () => {
  await import('./variant-tenant/register-tenants.js');
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const hidden = {
    board: { a1: { role: 'chariot', secretIdentity: 'HIDDEN_PIECE_SENTINEL' } },
    fen: 'SECRET_FEN_SENTINEL',
    moves: ['h3e3', 'h10g8'],
  };
  // Reverse seat insertion order: Red still comes first. Identity fields and
  // the entire canonical position must stay outside the serialized shell.
  const room = {
    id: 'jq_live',
    clients: [],
    pendingWrites: Promise.resolve(),
    projection: {
      seats: { black: 'b', red: 'r' },
      state: { status: { type: 'playing' }, ...hidden },
    },
    events: [{ type: 'move-played', ...hidden }],
    seatTokens: {
      red: { userId: 'PRIVATE_ACCOUNT_SENTINEL', userDisplayName: 'Alice <Red>' },
      black: { userDisplayName: 'Bob & Black' },
    },
  };
  const tenantGameStore = {
    summary: async () => null,
    room: async () => room,
    events: async () => {
      throw new Error('Live preview must not read the event log');
    },
    analysis: async () => {
      throw new Error('Live preview must not read analysis');
    },
  } satisfies TenantGameCardStore & { room: (id: string) => Promise<TenantManagedRoom | null> };
  for (const [variant, prefix, label] of [
    ['xiangqi', 'xq', 'Xiangqi'],
    ['jieqi', 'jq', 'Jieqi'],
  ]) {
    room.id = `${prefix}_live`;
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: `/${variant}/game/${room.id}`,
      publicHost: 'https://mistboard.com',
      tenantGameStore,
    });
    const title = `Alice &lt;Red&gt; vs Bob &amp; Black · ${label}, live · Mistboard`;
    const description = `Alice &lt;Red&gt; vs Bob &amp; Black. Live ${label} game on Mistboard.`;
    assert.equal(response.status, 200);
    assert.ok(response.body.includes(`<title>${title}</title>`), response.body);
    assert.ok(response.body.includes(`<meta property="og:title" content="${title}">`));
    assert.ok(response.body.includes(`<meta property="og:description" content="${description}">`));
    assert.deepEqual(robotsTags(response.body), ['noindex, follow']);
    assert.match(response.body, /<div id="app"><\/div>/);
    // Check the whole response, not just the meta tags.
    assert.doesNotMatch(
      JSON.stringify(response.body),
      /SENTINEL|chariot|h3e3|h10g8|\bboard\b|\bfen\b|\bmoves\b|\/og\/game\//,
    );
    assert.doesNotMatch(response.body, /rel="canonical"/);
  }
});

test('unknown live-game links serve a real 404 shell, including bad ids and wrong variants', async () => {
  await import('./variant-tenant/register-tenants.js');
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const pathname of [
    '/xiangqi/game/xq_missing',
    '/jieqi/game/jq_missing',
    '/xiangqi/game/nonsense',
    '/xiangqi/game/jq_other_variant',
    '/jieqi/game/%ZZ',
    '/jieqi/game/jq_%2Fbad',
  ]) {
    const response = captureResponse();
    const tenantGameStore = {
      summary: async () => null,
      events: async () => null,
      analysis: async () => null,
      room: async () => null,
    };
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      tenantGameStore,
    });
    assert.equal(response.status, 404, pathname);
    assert.match(response.body, /<title>Page not found · Mistboard<\/title>/);
    assert.deepEqual(robotsTags(response.body), ['noindex, follow']);
    assert.doesNotMatch(response.body, /\/og\/game\//);
  }
});

test('a game embed of a real tenant room serves the 200 embed shell, not the 404 page', async () => {
  await import('./variant-tenant/register-tenants.js');
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  // The banqi-luck article embeds a real banqi room; any tenant prefix reached
  // the 404 shell through the review route's optional prefix.
  for (const pathname of ['/embed/game/bq_7e8ce2e7', '/embed/game/xq_card']) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      tenantGameStore: {
        summary: async () => assert.fail('an embed must not read a game for route meta'),
        events: async () => null,
        analysis: async () => null,
      },
    });
    assert.equal(response.status, 200, pathname);
    assert.doesNotMatch(response.body, /Page not found/, pathname);
    assert.deepEqual(robotsTags(response.body), ['noindex, follow'], pathname);
  }
});

test('hidden playtests and failed game reads keep a generic noindex shell', async () => {
  await import('./variant-tenant/register-tenants.js');
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const pathname of ['/three-kingdoms-banqi/game/tkb_secret', '/jieqi/game/jq_unavailable']) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      tenantGameStore: {
        summary: async () => {
          throw new Error('unavailable');
        },
        events: async () => null,
        analysis: async () => null,
      },
    });
    assert.equal(response.status, 200);
    assert.match(response.body, /<title>Mistboard<\/title>/);
    assert.match(response.body, /<meta property="og:title" content="old">/);
    assert.match(response.body, /<meta property="og:description" content="old">/);
    assert.deepEqual(robotsTags(response.body), ['noindex, follow']);
    assert.doesNotMatch(response.body, /\/og\/game\/|rel="canonical"/);
  }
});

test('a finished tenant game page gets its pairing as title, the review URL as og:url, and its card', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const gameMeta = async (pathname: string) =>
    pathname === '/room/jq_x' || pathname === '/jieqi/game/jq_x'
      ? {
          title: 'Guest vs Pikafish · Jieqi | Mistboard',
          description: 'Pikafish won by resignation after 16 moves.',
          urlPath: '/jieqi/game/jq_x',
          imagePath: '/og/game/jq_x.png?v=1',
        }
      : null;

  for (const pathname of ['/room/jq_x', '/jieqi/game/jq_x']) {
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      gameMeta,
    });
    assert.equal(served, true, pathname);
    assert.match(response.body, /<title>Guest vs Pikafish · Jieqi \| Mistboard<\/title>/);
    // The room URL in a player's address bar canonicalises to the review URL.
    assert.match(
      response.body,
      /<meta property="og:url" content="https:\/\/mistboard\.com\/jieqi\/game\/jq_x">/,
    );
    assert.match(
      response.body,
      /<meta property="og:image" content="https:\/\/mistboard\.com\/og\/game\/jq_x\.png\?v=1">/,
    );
    assert.match(response.body, /<div id="app"><\/div>/);
    // A site-played game page is noindexed like the bare /game/:id (SEO D8,
    // widened 2026-10-17), and so is its room (2026-11-27): neither carries a
    // canonical beside the robots tag, and the room keeps its link preview.
    assert.deepEqual(robotsTags(response.body), ['noindex, follow'], pathname);
    assert.doesNotMatch(response.body, /rel="canonical"/, pathname);
  }

  // A live room (no finished game) keeps the generic shell meta: the room's
  // very existence is not announced.
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/room/jq_live',
    publicHost: 'https://mistboard.com',
    gameMeta,
  });
  assert.doesNotMatch(response.body, /Pikafish/);
  assert.doesNotMatch(response.body, /og\/game\//);
  // Live or finished, a room is a play surface and stays out of search.
  assert.deepEqual(robotsTags(response.body), ['noindex, follow']);
  assert.doesNotMatch(response.body, /rel="canonical"/);
});

test('the bare analysis and editor routes keep the xiangqi wording and take a FEN too', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const fen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

  for (const [pathname, title] of [
    ['/analysis', 'Xiangqi Analysis Board | Mistboard'],
    ['/editor', 'Xiangqi Board Editor | Mistboard'],
  ] as const) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search: `?fen=${encodeURIComponent(fen)}`,
      publicHost: 'https://mistboard.com',
    });
    assert.match(response.body, new RegExp(`<title>${title.replace('|', '\\|')}</title>`));
    assert.match(
      response.body,
      /<meta property="og:image" content="https:\/\/mistboard\.com\/og\/position\/xiangqi\.png\?fen=/,
    );
  }
});

test('a position route without a FEN, or with a bad one, keeps the default card', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');

  for (const search of ['', '?fen=nonsense', '?moves=e2e4']) {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: '/editor/jieqi',
      search,
      publicHost: 'https://mistboard.com',
    });
    assert.match(response.body, /<title>Jieqi Board Editor \| Mistboard<\/title>/, search);
    assert.match(response.body, /<meta property="og:image" content="old">/, search);
    assert.match(
      response.body,
      /<meta property="og:url" content="https:\/\/mistboard\.com\/editor\/jieqi">/,
      search,
    );
  }
});

test('every catalog variant gets a distinct analysis and editor title', () => {
  const titles = new Set<string>();
  const catalog = POSITION_OG_VARIANTS.filter(
    (variant) => !PAGELESS_POSITION_VARIANTS.has(variant),
  );
  for (const variant of catalog) {
    for (const surface of ['analysis', 'editor']) {
      const meta = positionRouteMeta(`/${surface}/${variant}`, '');
      assert.ok(meta, `${surface}/${variant}`);
      assert.ok(meta.title.endsWith('| Mistboard'));
      assert.ok(!meta.title.includes('\u2014') && !meta.description.includes('\u2014'));
      titles.add(meta.title);
    }
  }
  assert.equal(titles.size, catalog.length * 2);
  // A variant drawn only on profiles has no analysis page.
  for (const variant of PAGELESS_POSITION_VARIANTS) {
    assert.equal(positionRouteMeta(`/analysis/${variant}`, ''), null);
    assert.equal(positionRouteMeta(`/editor/${variant}`, ''), null);
  }
});

test('an unknown variant slug gets no position meta', () => {
  assert.equal(positionRouteMeta('/analysis/chess', ''), null);
  assert.equal(positionRouteMeta('/editor/mini-xiangqi', '?fen=x'), null);
  assert.equal(positionRouteMeta('/analysis/xiangqi/extra', ''), null);
});

test('serveSpaShellWithRoutePreloads leaves the response untouched when nothing matches', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const response = captureResponse();

  // A path with no meta, no preload manifest entry, and no robots tag. It is
  // synthetic on purpose: this used to name /streamer, and broke the day
  // /streamer got a title, because "a route with nothing" is a moving target
  // while "a path that matches nothing" is not.
  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/not-a-route-with-hints',
  });

  assert.equal(served, false);
  assert.equal(response.status, null);
  assert.equal(response.body, '');
});

// The load-bearing case: /following has no route meta and no preload manifest
// entry, so before the noindex branch joined the bail condition this handler
// returned false and served the plain static shell with no robots tag. The
// policy would have looked correct in server-policy.ts and done nothing.
test('serveSpaShellWithRoutePreloads serves a robots tag for a private route with no meta or preloads', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const response = captureResponse();

  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/following',
  });

  assert.equal(served, true);
  assert.equal(response.status, 200);
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
});

test('serveSpaShellWithRoutePreloads leaves a public route indexable', async () => {
  const staticDir = await staticDirWithPreloadManifest();
  const response = captureResponse();

  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/rules',
    publicHost: 'https://mistboard.com',
  });

  assert.doesNotMatch(response.body, /noindex/);
  assert.equal(response.headers['x-robots-tag'], undefined);
});

test('serveStudyPage without persistence serves the plain shell (no meta leak, no crash)', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();

  await serveStudyPage({
    studyId: 'AbCd1234',
    response,
    staticDir,
    publicHost: 'https://mistboard.com',
  });

  assert.equal(response.status, 200);
  // Uninitialized persistence -> no study -> the generic shell title survives.
  assert.match(response.body, /<title>Mistboard<\/title>/);
  // ...and because it does, the page must not be indexable. A study page that
  // injects no meta of its own wears the home page's title, and Google had
  // eleven chapters of an unlisted manual indexed under exactly that.
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
});

// SEO backlog D8 (2026-09-17 Search Console read): 1,373 of 1,492 sitemap URLs
// were study chapters, each about forty words on the study's shell, folded as
// duplicates. Chapters leave the sitemap and canonicalise to their study root;
// study roots stay listed. Not noindex: Brian chose the reversible version.
test('study chapters are out of the sitemap; study roots stay', () => {
  assert.deepEqual(
    [...SITEMAP_SECTIONS],
    ['pages', 'studies', 'players', 'broadcasts', 'historical'],
  );
  const index = captureResponse();
  serveSitemapIndex({ response: index, publicHost: 'https://mistboard.test' });
  assert.doesNotMatch(index.body, /sitemap-chapters/);
  assert.ok(index.body.includes('https://mistboard.test/sitemap-studies.xml'));
  assert.equal(sitemapSectionFromPath('/sitemap-chapters.xml'), null);
});

function studyFixture() {
  const at = new Date('2026-09-01T00:00:00Z');
  const chapter = {
    id: 'cAA',
    studyId: 'S1',
    ordinal: 0,
    name: 'Seven Stars',
    i18n: {},
    variant: 'xiangqi',
    orientation: 'red',
    root: { version: 1, root: { children: [] } },
    tags: {},
    denorm: {},
    version: 0,
    gamebook: false,
    practice: false,
    practiceGoal: null,
    createdAt: at,
    updatedAt: at,
  };
  return {
    id: 'S1',
    ownerId: 'u1',
    slug: null,
    name: 'Compositions',
    description: 'Classical compositions.',
    i18n: {},
    visibility: 'public',
    featuredAt: null,
    createdAt: at,
    updatedAt: at,
    chapters: [chapter],
  } as unknown as StudyWithChapters;
}

// #1470: fifteen study requests whose reads landed together rendered in one loop
// turn and held live games for over a second.
test('study renders that become ready together each take their own loop turn', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');

  let turn = 0;
  let counting = true;
  const tick = () => {
    turn += 1;
    if (counting) setImmediate(tick);
  };
  setImmediate(tick);

  // Every read resolves at once, after all the requests are waiting on it.
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const total = 6;
  let waiting = 0;
  const renderTurns: Set<number>[] = [];
  const getStudy = async () => {
    const turns = new Set<number>();
    renderTurns.push(turns);
    waiting += 1;
    if (waiting === total) release();
    await ready;
    const study = studyFixture();
    const { chapters } = study;
    // The body reads the chapters while it renders; the gate before it does too.
    Object.defineProperty(study, 'chapters', {
      get: () => {
        turns.add(turn);
        return chapters;
      },
    });
    return study;
  };
  const slugs = ['en', 'zh-hans', 'zh-hant'] as const;
  const responses = Array.from({ length: total }, () => captureResponse());
  await Promise.all(
    responses.map((response, i) =>
      serveStudyPage({
        studyId: 'S1',
        localeSlug: slugs[i % 3],
        response,
        staticDir,
        publicHost: 'https://mistboard.com',
        getStudy,
      }),
    ),
  );
  counting = false;

  const rendered = renderTurns.map((turns) => Math.max(...turns));
  assert.equal(new Set(rendered).size, total, `renders ran in turns ${rendered.join(', ')}`);
  for (const response of responses) assert.match(response.body, /Compositions/);
});

test('a study page follows an edit and a visibility change on the next request', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  // Same id and same updatedAt throughout: several chapter writers never move
  // the study's own timestamp, so it cannot be what tells a page it is stale.
  let current: StudyWithChapters | null = studyFixture();
  const get = async () => {
    const response = captureResponse();
    await serveStudyPage({
      studyId: 'S1',
      response,
      staticDir,
      publicHost: 'https://mistboard.com',
      getStudy: async () => current,
    });
    return response.body;
  };
  assert.match(await get(), /Classical compositions\./);

  current = { ...studyFixture(), description: 'Rewritten blurb.' };
  const edited = await get();
  assert.match(edited, /Rewritten blurb\./);
  assert.doesNotMatch(edited, /Classical compositions\./);

  current = { ...studyFixture(), visibility: 'private' };
  const closed = await get();
  assert.match(closed, /noindex/);
  assert.doesNotMatch(closed, /Compositions|compositions/);

  current = { ...studyFixture(), visibility: 'unlisted' };
  const unlisted = await get();
  assert.match(unlisted, /noindex/);
  assert.match(unlisted, /<div id="app"><\/div>/, 'an unlisted study serves no body');

  current = null;
  assert.doesNotMatch(await get(), /Compositions|compositions/);
});

test('a chapter page canonicalises to its study root in the same locale, and is not noindexed', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const getStudy = async () => studyFixture();

  for (const [localeSlug, prefix] of [
    ['en', ''],
    ['zh-hans', '/zh-hans'],
    ['zh-hant', '/zh-hant'],
  ] as const) {
    const response = captureResponse();
    await serveStudyPage({
      studyId: 'S1',
      chapterId: 'cAA',
      localeSlug,
      response,
      staticDir,
      publicHost: 'https://mistboard.com',
      getStudy,
    });
    assert.ok(
      response.body.includes(
        `<link rel="canonical" href="https://mistboard.com${prefix}/study/S1">`,
      ),
      localeSlug,
    );
    assert.equal(response.body.match(/rel="canonical"/g)?.length, 1, localeSlug);
    assert.doesNotMatch(response.body, /noindex/, localeSlug);
    // hreflang lives on the study root only; the chapter still shares as itself.
    assert.doesNotMatch(response.body, /hreflang/, localeSlug);
    assert.ok(
      response.body.includes(
        `<meta property="og:url" content="https://mistboard.com${prefix}/study/S1/cAA">`,
      ),
      localeSlug,
    );
  }

  // The study root: a self canonical (none until 2026-10-15), hreflang across
  // the three locales with x-default, and the prefix's <html lang> (the zh
  // roots said lang="en" until then).
  for (const [localeSlug, prefix, lang] of [
    ['en', '', 'en'],
    ['zh-hans', '/zh-hans', 'zh-Hans'],
    ['zh-hant', '/zh-hant', 'zh-Hant'],
  ] as const) {
    const root = captureResponse();
    await serveStudyPage({
      studyId: 'S1',
      localeSlug,
      response: root,
      staticDir,
      publicHost: 'https://mistboard.com',
      getStudy,
    });
    assert.deepEqual(
      root.body.match(/<link rel="canonical"[^>]*>/g),
      [`<link rel="canonical" href="https://mistboard.com${prefix}/study/S1">`],
      localeSlug,
    );
    assert.match(root.body, new RegExp(`<html lang="${lang}">`), localeSlug);
    for (const [alt, href] of [
      ['en', 'https://mistboard.com/study/S1'],
      ['zh-Hans', 'https://mistboard.com/zh-hans/study/S1'],
      ['zh-Hant', 'https://mistboard.com/zh-hant/study/S1'],
      ['x-default', 'https://mistboard.com/study/S1'],
    ]) {
      assert.ok(
        root.body.includes(`<link rel="alternate" hreflang="${alt}" href="${href}">`),
        `${localeSlug} root is missing the ${alt} alternate`,
      );
    }
  }
});

/** Puts Go back on the admin-only study list for one test, as before its launch. */
function regateGoStudies(t: { after(fn: () => void): void }) {
  const list = ADMIN_ONLY_STUDY_SPEC_IDS as GameSpecId[];
  list.push('go');
  t.after(() => {
    list.splice(list.indexOf('go'), 1);
  });
}

// An admin-only variant's study page is the bare shell, public or unlisted: its
// meta, canonical and card would publish it to crawlers. Go left that list at
// launch (#1231), so it is put back here; off the list, the same study has its title.
test('an admin-only study page serves the bare shell: no title, card or canonical', async (t) => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const visibility of ['public', 'unlisted'] as const) {
    const study = studyFixture() as unknown as {
      visibility: string;
      chapters: { variant: string; name: string }[];
    };
    study.visibility = visibility;
    study.chapters[0]!.variant = 'go';
    study.chapters[0]!.name = 'Level 7 vs level 8';
    if (visibility === 'public') {
      const launched = captureResponse();
      await serveStudyPage({
        studyId: 'S1',
        chapterId: undefined,
        response: launched,
        staticDir,
        publicHost: 'https://mistboard.com',
        getStudy: async () => study as unknown as StudyWithChapters,
      });
      assert.match(launched.body, /Compositions/, 'launched');
      assert.match(launched.body, /rel="canonical"/, 'launched');
      regateGoStudies(t);
    }
    for (const chapterId of [undefined, 'cAA']) {
      const response = captureResponse();
      await serveStudyPage({
        studyId: 'S1',
        chapterId,
        response,
        staticDir,
        publicHost: 'https://mistboard.com',
        getStudy: async () => study as unknown as StudyWithChapters,
      });
      assert.doesNotMatch(response.body, /Compositions|Level 7 vs level 8/, visibility);
      assert.doesNotMatch(response.body, /rel="canonical"|\/study\/S1|og-image/, visibility);
      assert.match(
        response.body,
        /<meta property="og:url" content="old">/,
        'the shell is untouched',
      );
    }
  }
});

// /game/:id is the Fog Chess replay route only (tenant games live under
// /<variant>/game/:id, pinned in the tenant test above). Most of these are the
// site's own testing games, and they served indexable.
test('a bare /game/:id replay is noindex, with or without a stored game', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const game = {
    participants: [],
    whiteName: 'Alice',
    blackName: 'Bob',
  } as unknown as RecentEveGameRecord;
  for (const stored of [game, null]) {
    const response = captureResponse();
    await serveGamePage({
      roomId: '0b6f2c1e-1111-4222-8333-444455556666',
      response,
      staticDir,
      publicHost: 'https://mistboard.com',
      getGame: async () => stored,
    });
    assert.equal(response.status, 200);
    assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
  }
});

// /watch?channel=…&game=… is one page tuned to a channel or game; every
// combination crawled as its own URL (SEO D8).
test('/watch canonicalises to the bare path whatever its query', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const [pathname, search] of [
    ['/watch', '?channel=xiangqi&game=xq_abc'],
    ['/watch/', '?game=xq_abc'],
    ['/watch', ''],
  ] as const) {
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search,
      publicHost: 'https://mistboard.com',
    });
    assert.equal(served, true, `${pathname}${search}`);
    assert.ok(
      response.body.includes('<link rel="canonical" href="https://mistboard.com/watch">'),
      `${pathname}${search}`,
    );
  }
  // Other routes get no canonical from this rule.
  const other = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response: other,
    staticDir,
    pathname: '/settings',
    publicHost: 'https://mistboard.com',
  });
  assert.doesNotMatch(other.body, /rel="canonical"/);
});

// Every player, team and broadcast page links /contact?about=<its own path>, so
// each crawled page minted another contact URL; with no canonical, Search
// Console filed 43 of them as "Duplicate without user-selected canonical"
// (validation failed 2026-10-19). The contact page stays indexable.
test('/contact canonicalises to the bare path whatever its ?about=', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const [pathname, search] of [
    ['/contact', '?about=%2Fbroadcast%2Fxiangqi%2F2026-gaogang-cup'],
    ['/contact', '?about=/players/teams/hubei-xiangqi-association'],
    ['/contact/', '?about=/x'],
    ['/contact', ''],
  ] as const) {
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search,
      publicHost: 'https://mistboard.com',
      routeBody: async () => null,
    });
    assert.equal(served, true, `${pathname}${search}`);
    const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
    assert.deepEqual(
      canonicals,
      ['<link rel="canonical" href="https://mistboard.com/contact">'],
      `${pathname}${search}`,
    );
    assert.doesNotMatch(response.body, /noindex/, `${pathname}${search} must stay indexable`);
  }
});

// The other English-only pages with no canonical of their own: a ?utm= or
// ?ref= copy of any of them would be filed the same way as the contact copies.
test('/terms, /privacy, /thanks, /faq and /streamer canonicalise to the bare path', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  for (const pathname of ['/terms', '/privacy', '/thanks', '/faq', '/streamer']) {
    const response = captureResponse();
    const served = await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search: '?utm_source=x&about=/y',
      publicHost: 'https://mistboard.com',
      routeBody: async () => null,
    });
    assert.equal(served, true, pathname);
    const canonicals = response.body.match(/<link rel="canonical"[^>]*>/g) ?? [];
    assert.deepEqual(
      canonicals,
      [`<link rel="canonical" href="https://mistboard.com${pathname}">`],
      pathname,
    );
    assert.doesNotMatch(response.body, /noindex/, `${pathname} must stay indexable`);
  }
});

test('the /games database carries its own route meta and sitemap entry', async () => {
  // /games spent its life serving the generic homepage <title> and staying out
  // of the sitemap. It is not a search form: unfiltered it lists the most
  // recently finished games, so it is indexable content.
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  // Since 2026-09-03 the database lives at /games/search and /games is the
  // current-games page; each carries its own title and both are in the sitemap.
  const search = captureResponse();
  const servedSearch = await serveSpaShellWithRoutePreloads({
    response: search,
    staticDir,
    pathname: '/games/search',
    publicHost: 'https://mistboard.com',
  });
  assert.equal(servedSearch, true);
  assert.match(search.body, /<title>Xiangqi Game Database \| Mistboard<\/title>/);
  assert.doesNotMatch(search.body, /noindex/);

  const current = captureResponse();
  const servedCurrent = await serveSpaShellWithRoutePreloads({
    response: current,
    staticDir,
    pathname: '/games',
    publicHost: 'https://mistboard.com',
  });
  assert.equal(servedCurrent, true);
  assert.match(current.body, /<title>Current Games \| Mistboard<\/title>/);
  assert.doesNotMatch(current.body, /noindex/);

  const sitemap = captureResponse();
  await serveSitemap({
    response: sitemap,
    publicHost: 'https://mistboard.com',
    staticDir,
    section: 'pages',
  });
  assert.doesNotMatch(sitemap.body, /<loc>https:\/\/mistboard\.com\/games<\/loc>/); // No build source date in this fixture.
  assert.doesNotMatch(sitemap.body, /<loc>https:\/\/mistboard\.com\/games\/search<\/loc>/); // Existing content gap.
});

// /watch reached crawlers as an empty shell with no heading at all.
test('/watch serves a crawler body with its own h1 inside the protected wrapper', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/watch',
    publicHost: 'https://mistboard.com',
  });
  assert.equal(served, true);
  assert.equal(response.status, 200);
  assert.equal(response.body.match(/<h1>/g)?.length, 1);
  assert.match(response.body, /<div class="crawler-copy"><main><h1>Watch live games<\/h1>/);
  assert.match(response.body, /<a href="\/broadcast\/xiangqi">/);
  assert.doesNotMatch(response.body, /noindex/);
  assert.doesNotMatch(response.body, /—/);
});

test('the /study index carries its own route meta and sitemap entry', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/study',
    publicHost: 'https://mistboard.com',
  });
  assert.equal(served, true);
  assert.match(response.body, /<title>Xiangqi Studies \| Mistboard<\/title>/);

  const sitemap = captureResponse();
  await serveSitemap({
    response: sitemap,
    publicHost: 'https://mistboard.com',
    staticDir,
    section: 'pages',
  });
  assert.doesNotMatch(sitemap.body, /<loc>https:\/\/mistboard\.com\/study<\/loc>/); // Sparse study lists remain a known gap.
});

// The /bots body lands inside #app of the served shell, beside the route's own
// meta, so a crawler without the bundle reads the page and not an empty root.
test('a route body is served inside the app root', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/zh-hans/bots',
    publicHost: 'https://mistboard.com',
    routeBody: async (pathname) =>
      pathname === '/zh-hans/bots' ? '<main><h1>和电脑下象棋</h1></main>' : null,
  });
  assert.equal(served, true);
  assert.match(
    response.body,
    /<div id="app"><div class="crawler-copy"><main><h1>和电脑下象棋<\/h1><\/main><\/div><\/div>/,
  );
  assert.match(response.body, /<title>象棋人机对战 · 八个等级与皮卡鱼 \| Mistboard<\/title>/);
});

// A player page (#458) carries its own title, a canonical link, its card and a
// crawler body; a slug the archive does not know keeps the generic meta and is
// kept out of the index.
test('a player page gets its meta, canonical link and body; an unknown one is noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const response = captureResponse();
  const served = await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/players/meng-fanrui',
    publicHost: 'https://mistboard.com',
    playerPage: async (pathname) =>
      pathname === '/players/meng-fanrui'
        ? {
            meta: {
              title: 'Meng Fanrui (孟繁睿) · Xiangqi player · Mistboard',
              description: 'Xiangqi grandmaster for Zhejiang.',
              urlPath: '/players/meng-fanrui',
              imagePath: '/og/player/meng-fanrui.png?v=1&k=abc',
            },
            body: '<main><h1>Meng Fanrui</h1></main>',
          }
        : null,
  });
  assert.equal(served, true);
  assert.match(
    response.body,
    /<title>Meng Fanrui \(孟繁睿\) · Xiangqi player · Mistboard<\/title>/,
  );
  assert.match(
    response.body,
    /<link rel="canonical" href="https:\/\/mistboard\.com\/players\/meng-fanrui">/,
  );
  assert.match(
    response.body,
    /property="og:image" content="https:\/\/mistboard\.com\/og\/player\/meng-fanrui\.png\?v=1&amp;k=abc"/,
  );
  assert.match(
    response.body,
    /<div id="app"><div class="crawler-copy"><main><h1>Meng Fanrui<\/h1><\/main><\/div><\/div>/,
  );
  assert.doesNotMatch(response.body, /noindex/);

  const unknown = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response: unknown,
    staticDir,
    pathname: '/players/nobody',
    publicHost: 'https://mistboard.com',
    playerPage: async () => ({ noindex: true }),
  });
  assert.match(unknown.body, /<meta name="robots" content="noindex, follow">/);
  assert.match(unknown.body, /<title>Mistboard<\/title>/);
  assert.doesNotMatch(unknown.body, /rel="canonical"/);
});

// A corrected romanisation moves a player's slug (RENAMED_PLAYER_SLUGS). The
// old URL answers 301 to the new one once the stored names say the new name,
// and keeps serving its page until then.
test('a renamed player slug 301s to the corrected one, and only once the data moved', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const fan = (slug: string, nameEn: string): XiangqiPlayerRecord => ({
    slug,
    name: '范志',
    nameEn,
    federation: '洛杉矶',
    federationEn: 'Los Angeles',
    games: 9,
    wins: 3,
    draws: 3,
    losses: 3,
    events: [],
    firstPlayedOn: '2026-07-01',
    lastPlayedOn: '2026-07-03',
  });
  const serve = async (players: XiangqiPlayerRecord[], pathname: string, search = '') => {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      search,
      publicHost: 'https://mistboard.com',
      playerPage: (path, locale) =>
        playerPageFor(
          path,
          {
            listPlayers: async () => players,
            listBoards: async () => [],
            reference: async () => EMPTY_PLAYER_REFERENCE,
          },
          locale,
        ),
    });
    return response;
  };

  const corrected = [fan('fan-chi', 'Fan Chi')];
  const hop = await serve(corrected, '/players/fan-zhi', '?lang=zh-hans');
  assert.equal(hop.status, 301);
  assert.equal(hop.headers.location, '/players/fan-chi?lang=zh-hans');
  const landed = await serve(corrected, '/players/fan-chi');
  assert.equal(landed.status, 200);
  assert.match(
    landed.body,
    /<link rel="canonical" href="https:\/\/mistboard\.com\/players\/fan-chi">/,
  );

  // Before the stored names are corrected the old slug is still the page.
  const before = await serve([fan('fan-zhi', 'Fan Zhi')], '/players/fan-zhi');
  assert.equal(before.status, 200);
  assert.match(
    before.body,
    /<link rel="canonical" href="https:\/\/mistboard\.com\/players\/fan-zhi">/,
  );
});

// #1314: the player index and each player page in three languages. One self
// canonical per page and the same four alternates, from the live page or (with
// no archive, as in-memory dev) from the route table.
test('the player index and a player page serve all three locales with one canonical', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const meng: XiangqiPlayerRecord = {
    slug: 'meng-fanrui',
    name: '孟繁睿',
    nameEn: 'Meng Fanrui',
    federation: '浙江',
    federationEn: 'Zhejiang',
    games: 4,
    wins: 2,
    draws: 1,
    losses: 1,
    events: [],
    firstPlayedOn: '2026-07-01',
    lastPlayedOn: '2026-07-03',
  };
  const serve = async (pathname: string, live: boolean) => {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      playerPage: live
        ? (path, locale) =>
            playerPageFor(
              path,
              {
                listPlayers: async () => [meng],
                listBoards: async () => [],
                reference: async () => EMPTY_PLAYER_REFERENCE,
              },
              locale,
            )
        : async () => null,
      broadcastPage: async () => null,
    });
    return response;
  };
  for (const live of [true, false])
    for (const group of live ? ['/players', '/players/meng-fanrui'] : ['/players']) {
      for (const [route, lang, titleStart] of [
        [group, 'en', null],
        [`/zh-hans${group}`, 'zh-Hans', group === '/players' ? '象棋棋手 · ' : '孟繁睿 · '],
        [`/zh-hant${group}`, 'zh-Hant', group === '/players' ? '象棋棋手 · ' : '孟繁睿 · '],
      ] as const) {
        assert.ok(isClientRoute(route), route);
        const { body } = await serve(route, live);
        const where = `${route} (${live ? 'live' : 'no archive'})`;
        assert.match(body, new RegExp(`<html lang="${lang}">`), where);
        assert.equal(body.match(/rel="canonical"/g)?.length, 1, where);
        assert.ok(
          body.includes(`<link rel="canonical" href="https://mistboard.com${route}">`),
          where,
        );
        for (const [alt, href] of [
          ['en', group],
          ['zh-Hans', `/zh-hans${group}`],
          ['zh-Hant', `/zh-hant${group}`],
          ['x-default', group],
        ])
          assert.ok(
            body.includes(
              `<link rel="alternate" hreflang="${alt}" href="https://mistboard.com${href}">`,
            ),
            `${where} is missing the ${alt} alternate`,
          );
        const title = body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
        if (titleStart) assert.ok(title.startsWith(titleStart), `${where}: ${title}`);
        else assert.match(title, /Xiangqi player/, where);
        assert.doesNotMatch(body.match(/<head>[\s\S]*<\/head>/)?.[0] ?? '', /\u2014/, where);
      }
    }
  // The teams pages stay English-only.
  for (const route of ['/zh-hans/players/teams', '/zh-hant/players/teams/zhejiang'])
    assert.equal(isClientRoute(route), false, route);
});

test('the broadcast index and an event page serve all three locales with one canonical', async () => {
  const { tours, sources } = broadcastDiscoveryFixture();
  const tour = tours.find((entry) => entry.listed)!;
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const serve = async (pathname: string, live: boolean) => {
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      playerPage: async () => null,
      gameMeta: async () => null,
      broadcastPage: live ? (path) => broadcastPageFor(path, sources) : async () => null,
    });
    return response;
  };
  const event = `/broadcast/xiangqi/${tour.slug}`;
  for (const live of [true, false])
    for (const group of live ? ['/broadcast/xiangqi', event] : ['/broadcast/xiangqi']) {
      const index = group === '/broadcast/xiangqi';
      for (const [route, lang, titleStart] of [
        [group, 'en', null],
        [`/zh-hans${group}`, 'zh-Hans', index ? '象棋赛事直播 · ' : `${tour.name} · `],
        [`/zh-hant${group}`, 'zh-Hant', index ? '象棋賽事直播 · ' : `${tour.name} · `],
      ] as const) {
        assert.ok(isClientRoute(route), route);
        const { body } = await serve(route, live);
        const where = `${route} (${live ? 'live' : 'no archive'})`;
        assert.match(body, new RegExp(`<html lang="${lang}">`), where);
        assert.equal(body.match(/rel="canonical"/g)?.length, 1, where);
        assert.ok(
          body.includes(`<link rel="canonical" href="https://mistboard.com${route}">`),
          where,
        );
        for (const [alt, href] of [
          ['en', group],
          ['zh-Hans', `/zh-hans${group}`],
          ['zh-Hant', `/zh-hant${group}`],
          ['x-default', group],
        ])
          assert.ok(
            body.includes(
              `<link rel="alternate" hreflang="${alt}" href="https://mistboard.com${href}">`,
            ),
            `${where} is missing the ${alt} alternate`,
          );
        const title = body.match(/<title>([^<]*)<\/title>/)?.[1] ?? '';
        if (titleStart) assert.ok(title.startsWith(titleStart), `${where}: ${title}`);
        else assert.doesNotMatch(title, /象棋/, where);
        assert.doesNotMatch(body.match(/<head>[\s\S]*<\/head>/)?.[0] ?? '', /\u2014/, where);
      }
    }
  // Rounds, boards and the section's own pages stay English-only.
  for (const route of [
    '/zh-hans/broadcast/xiangqi/calendar',
    '/zh-hant/broadcast/xiangqi/about',
    '/zh-hans/broadcast/xiangqi/ops',
    '/zh-hans/broadcast/xiangqi/board/abc',
    `/zh-hans${event}/round/r1`,
  ])
    assert.equal(isClientRoute(route), false, route);
});

test('the sitemap index lists the players and broadcasts sections', () => {
  const index = captureResponse();
  serveSitemapIndex({ response: index, publicHost: 'https://mistboard.test' });
  assert.ok(index.body.includes('https://mistboard.test/sitemap-players.xml'));
  assert.ok(index.body.includes('https://mistboard.test/sitemap-broadcasts.xml'));
  assert.equal(sitemapSectionFromPath('/sitemap-players.xml'), 'players');
  assert.equal(sitemapSectionFromPath('/sitemap-broadcasts.xml'), 'broadcasts');
});

// An unlisted study is shared by link (a teaching kit sent to the player it is
// about), so the link preview names it. It stays out of search (noindex) and
// gets no canonical, crawler copy or generated board card: those advertise or
// publish beyond the link. A private study stays the bare shell.
test('an unlisted study previews with its own title but stays noindex and cardless', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-static-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml(), 'utf-8');
  const unlisted = async () =>
    ({ ...studyFixture(), visibility: 'unlisted' }) as unknown as StudyWithChapters;
  const response = captureResponse();
  await serveStudyPage({
    studyId: 'S1',
    response,
    staticDir,
    publicHost: 'https://mistboard.com',
    getStudy: unlisted,
  });
  assert.match(response.body, /<title>Compositions[^<]*<\/title>/);
  assert.match(response.body, /<meta property="og:title" content="Compositions/);
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
  assert.doesNotMatch(response.body, /rel="canonical"|hreflang|\/og\/study\//);

  const privateStudy = async () =>
    ({ ...studyFixture(), visibility: 'private' }) as unknown as StudyWithChapters;
  const bare = captureResponse();
  await serveStudyPage({
    studyId: 'S1',
    response: bare,
    staticDir,
    publicHost: 'https://mistboard.com',
    getStudy: privateStudy,
  });
  assert.doesNotMatch(bare.body, /Compositions/);
  assert.match(bare.body, /<meta name="robots" content="noindex, follow">/);
});

function profilePreviewFixture(): UserProfile {
  return {
    user: {
      champions: [],
      handle: 'Player_1',
      displayName: 'Lin & "棋" <player>',
      bio: 'PROFILE_BIO_SENTINEL',
      location: 'PROFILE_LOCATION_SENTINEL',
      profileLinks: ['https://example.test/PROFILE_LINK_SENTINEL'],
      accountRole: 'player',
      isFounder: false,
      title: null,
      flair: null,
      patronSince: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    },
    activity: [],
    ratings: [
      {
        variant: 'xiangqi',
        timeClass: 'blitz',
        eloRating: 1742,
        ratedGamesPlayed: 12,
        totalGamesPlayed: 15,
        provisional: true,
      },
      {
        variant: 'banqi',
        timeClass: 'blitz',
        eloRating: null,
        ratedGamesPlayed: 0,
        totalGamesPlayed: 3,
        provisional: false,
      },
    ],
    puzzleRatings: [],
    puzzleStreak: { current: 0, best: 0 },
    puzzleModes: { storm: { best: 0, runs: 0 }, streak: { best: 0, runs: 0 } },
    studiesCount: 0,
    forumPostsCount: 0,
    achievements: [],
    games: [],
    gamesTotal: 18,
    gameCounts: {
      all: 18,
      wins: 9,
      losses: 6,
      draws: 3,
      rated: 4,
      withPlayers: 10,
      withBots: 8,
    },
  };
}

test('profile link previews name public accounts using only public profile facts', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-profile-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  const fixture = profilePreviewFixture();
  const title = 'Lin &amp; &quot;棋&quot; &lt;player&gt; (@Player_1) · Mistboard';
  const description = 'Plays Xiangqi (blitz rating 1742?), Banqi on Mistboard.';
  for (const pathname of ['/@/player_1', '/@/%50layer_1/']) {
    const response = captureResponse();
    let reads = 0;
    assert.ok(isClientRoute(pathname));
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        search: '?utm_source=share&variant=banqi',
        publicHost: 'https://mistboard.com',
        profile: async (handle, viewerUserId) => {
          reads++;
          assert.equal(handle.toLowerCase(), 'player_1');
          assert.equal(viewerUserId, null, 'previews must always use the anonymous read');
          return fixture;
        },
      }),
      true,
    );
    assert.equal(reads, 1);
    assert.equal(response.status, 200);
    assert.ok(response.body.includes(`<title>${title}</title>`));
    for (const tag of [
      `<meta property="og:title" content="${title}">`,
      `<meta name="twitter:title" content="${title}">`,
      `<meta name="description" content="${description}">`,
      `<meta property="og:description" content="${description}">`,
      `<meta name="twitter:description" content="${description}">`,
      '<meta property="og:url" content="https://mistboard.com/@/Player_1">',
      '<link rel="canonical" href="https://mistboard.com/@/Player_1">',
      '<meta name="robots" content="max-image-preview:large" />',
    ]) {
      assert.ok(response.body.includes(tag), `missing ${tag}`);
    }
    assert.doesNotMatch(
      response.body,
      /noindex|PROFILE_\w+_SENTINEL|utm_source|\/og\/(game|study)/,
    );
    assert.match(response.body, /<div id="app"><div class="crawler-copy"><main><h1>/);
  }
});

test('profile link previews keep unknown and failed lookups generic and noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-profile-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  const shells: string[] = [];
  for (const profile of [
    async () => null,
    async () => {
      throw new Error('lookup unavailable');
    },
  ]) {
    const response = captureResponse();
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: '/@/Player_1',
        publicHost: 'https://mistboard.com',
        profile,
      }),
      true,
    );
    assert.equal(response.status, 200);
    assert.match(response.body, /<title>Mistboard<\/title>/);
    assert.match(response.body, /<meta property="og:title" content="old">/);
    assert.match(response.body, /<meta property="og:description" content="old">/);
    assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
    assert.equal((response.body.match(/name="robots"/g) ?? []).length, 1);
    assert.doesNotMatch(response.body, /Player_1|Lin|1742|PROFILE_\w+_SENTINEL|rel="canonical"/);
    shells.push(response.body);
  }
  assert.equal(new Set(shells).size, 1, 'a failed lookup reads like a missing profile');
});

test('profile link previews fail closed on malformed handles without reading profiles', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-profile-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  for (const pathname of ['/@/%ZZ', '/@/%2Fprivate', '/@/bad.name', `/@/${'a'.repeat(41)}`]) {
    const response = captureResponse();
    let reads = 0;
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname,
      publicHost: 'https://mistboard.com',
      profile: async () => {
        reads++;
        return profilePreviewFixture();
      },
    });
    assert.equal(reads, 0, 'invalid handle must not reach persistence');
    assert.match(response.body, /<title>Mistboard<\/title>/);
    assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
    assert.doesNotMatch(response.body, /rel="canonical"/);
  }
});

test('profile link previews handle unrated and new players without inventing ratings or activity', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-profile-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  for (const rated of [false, true]) {
    const fixture = profilePreviewFixture();
    fixture.user.displayName = 'Lin';
    fixture.ratings = rated
      ? [{ ...fixture.ratings[0]!, provisional: false, timeClass: 'rapid' }]
      : [fixture.ratings[1]!];
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: '/@/Player_1',
      publicHost: 'https://mistboard.com',
      profile: async () => fixture,
    });
    assert.ok(
      response.body.includes(
        `content="${rated ? 'Plays Xiangqi (rapid rating 1742) on Mistboard.' : 'Plays Banqi on Mistboard.'}"`,
      ),
    );
    assert.doesNotMatch(response.body, /noindex|1742\?/);
  }
  const fixture = profilePreviewFixture();
  fixture.user.displayName = 'Lin';
  fixture.ratings = [];
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/@/Player_1',
    publicHost: 'https://mistboard.com',
    profile: async () => fixture,
  });
  assert.match(response.body, /<title>Lin \(@Player_1\) · Mistboard<\/title>/);
  assert.match(response.body, /og:description" content="View Lin's public profile on Mistboard\."/);
  assert.doesNotMatch(response.body, /1742|noindex|Plays /);
  // The zh shells fall back too, never to an empty description tag.
  for (const [lang, label] of [
    ['zh-hans', '玩家资料'],
    ['zh-hant', '玩家個人資料'],
  ] as const) {
    const zh = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response: zh,
      staticDir,
      pathname: '/@/Player_1',
      search: `?lang=${lang}`,
      publicHost: 'https://mistboard.com',
      profile: async () => fixture,
    });
    assert.doesNotMatch(zh.body, /<meta name="description" content="">/, lang);
    assert.ok(zh.body.includes(`<meta name="description" content="Lin · ${label}">`), lang);
  }
});

test('profile link previews ignore account restrictions and all non-preview content', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-profile-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  const fixture = profilePreviewFixture();
  const shells: string[] = [];
  for (const restricted of [false, true]) {
    const response = captureResponse();
    const profile = restricted
      ? {
          ...fixture,
          user: {
            ...fixture.user,
            bio: 'CHANGED_BIO',
            playDisabledAt: new Date(),
            statsExcludedAt: new Date(),
            email: 'PRIVATE_EMAIL_SENTINEL',
          },
          games: [{ roomId: 'PRIVATE_ROOM_SENTINEL', board: 'HIDDEN_PIECE_SENTINEL' }],
          puzzleRatings: [{ solution: 'PUZZLE_SOLUTION_SENTINEL' }],
          ratings: [
            ...fixture.ratings,
            { ...fixture.ratings[0]!, variant: 'atomic_xiangqi', eloRating: 9999 },
            {
              ...fixture.ratings[0]!,
              variant: 'jungle',
              eloRating: 1500,
              ratedGamesPlayed: 0,
              totalGamesPlayed: 0,
            },
          ],
        }
      : fixture;
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: '/@/Player_1',
      publicHost: 'https://mistboard.com',
      profile: async () => profile as unknown as UserProfile,
    });
    assert.match(response.body, /\(@Player_1\) · Mistboard/);
    assert.doesNotMatch(response.body, /noindex|SENTINEL|CHANGED_BIO/);
    shells.push(response.body);
  }
  assert.equal(shells[0], shells[1], 'non-preview data must not change the serialized shell');
});

function forumPreviewFixture(): ForumTopicDetail {
  const now = new Date('2026-11-01T00:00:00Z');
  return {
    id: 'topic_950',
    slug: 'opening-question',
    title: 'How to meet "Central Cannon" & <more>?',
    category: { slug: 'xiangqi', name: 'Xiangqi & variants', i18n: {} },
    author: null,
    latestPost: null,
    postCount: 2,
    pinnedAt: null,
    lockedAt: null,
    createdAt: now,
    updatedAt: now,
    lastPostAt: now,
    viewer: null,
    posts: [
      {
        id: 'post_950',
        author: null,
        bodyText:
          '> Quoted words\n\nMy opening question is about "horses" & <cannons>.\n   What would you study first?',
        hiddenAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

function assertForumPreview(html: string, title: string, description: string): void {
  for (const tag of [
    `<title>${title}</title>`,
    `<meta property="og:title" content="${title}">`,
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="description" content="${description}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta name="twitter:description" content="${description}">`,
    '<meta name="robots" content="max-image-preview:large" />',
  ]) {
    assert.ok(html.includes(tag), `missing ${tag}`);
  }
  assert.doesNotMatch(html, /noindex/);
}

test('forum link previews name public threads from one anonymous opening-post read', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-forum-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  for (const pathname of [
    '/forum/t/topic_950/opening-question',
    '/forum/t/%74opic_950/old-slug/',
  ]) {
    const response = captureResponse();
    let reads = 0;
    assert.ok(isClientRoute(pathname));
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        publicHost: 'https://mistboard.com',
        search: '?page=2&utm_source=share',
        forumTopic: async (id, options) => {
          reads++;
          assert.equal(id, 'topic_950');
          assert.deepEqual(options, { postLimit: 1, postOffset: 0, viewerAccountId: null });
          return forumPreviewFixture();
        },
      }),
      true,
    );
    assert.equal(reads, 1);
    assert.equal(response.status, 200);
    assertForumPreview(
      response.body,
      'How to meet &quot;Central Cannon&quot; &amp; &lt;more&gt;? · Xiangqi &amp; variants · Mistboard forum',
      'My opening question is about &quot;horses&quot; &amp; &lt;cannons&gt;. What would you study first?',
    );
    assert.match(
      response.body,
      /og:url" content="https:\/\/mistboard.com\/forum\/t\/topic_950\/opening-question"/,
    );
    assert.match(
      response.body,
      /rel="canonical" href="https:\/\/mistboard.com\/forum\/t\/topic_950\/opening-question"/,
    );
    assert.doesNotMatch(response.body, /Quoted words|utm_source|page=2|\/og\/(game|study)/);
    assert.match(response.body, /<div id="app"><\/div>/);
  }
});

test('forum link previews trim opening words and ignore replies and private ancillary data', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-forum-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  const shells: string[] = [];
  for (const changed of [false, true]) {
    const topic = forumPreviewFixture();
    topic.posts[0]!.bodyText = `Opening words ${'about horses '.repeat(30)}TAIL_SENTINEL`;
    const response = captureResponse();
    await serveSpaShellWithRoutePreloads({
      response,
      staticDir,
      pathname: '/forum/t/topic_950/opening-question',
      publicHost: 'https://mistboard.com',
      forumTopic: async () =>
        changed
          ? ({
              ...topic,
              viewer: { watching: true },
              latestPost: { bodyText: 'PRIVATE_REPLY_SENTINEL' },
              posts: [
                ...topic.posts,
                { ...topic.posts[0]!, bodyText: 'PUZZLE_SOLUTION_SENTINEL', hiddenAt: new Date() },
              ],
              hiddenGame: 'HIDDEN_PIECE_SENTINEL',
            } as unknown as ForumTopicDetail)
          : topic,
    });
    assert.match(response.body, /og:description" content="Opening words [^"]*\.\.\."/);
    const description = response.body.match(/og:description" content="([^"]*)"/)![1]!;
    assert.ok(description.length <= 160);
    assert.doesNotMatch(response.body, /SENTINEL|watching/);
    shells.push(response.body);
  }
  assert.equal(shells[0], shells[1], 'non-preview content must not change the complete shell');
});

test('forum link previews keep hidden, deleted, moderated and unavailable threads generic with noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-forum-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  const hiddenOpening = forumPreviewFixture();
  hiddenOpening.posts[0]!.hiddenAt = new Date();
  hiddenOpening.posts[0]!.bodyText = 'HIDDEN_OPENING_SENTINEL';
  hiddenOpening.posts.push({
    ...hiddenOpening.posts[0]!,
    id: 'reply_950',
    bodyText: 'VISIBLE_REPLY_SENTINEL',
    hiddenAt: null,
  });
  const missingOpening = { ...forumPreviewFixture(), posts: [] };
  const shells: string[] = [];
  // Hidden/deleted topics return null through the anonymous persistence read.
  for (const forumTopic of [
    async () => null,
    async () => hiddenOpening,
    async () => missingOpening,
    async () => {
      throw new Error('PRIVATE_LOOKUP_ERROR_SENTINEL');
    },
  ]) {
    const response = captureResponse();
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: '/forum/t/topic_950/opening-question',
        publicHost: 'https://mistboard.com',
        forumTopic,
      }),
      true,
    );
    assert.match(response.body, /<title>Mistboard<\/title>/);
    assert.match(response.body, /og:title" content="old"/);
    assert.match(response.body, /og:description" content="old"/);
    assert.match(response.body, /name="robots" content="noindex, follow"/);
    assert.equal((response.body.match(/name="robots"/g) ?? []).length, 1);
    assert.doesNotMatch(response.body, /SENTINEL|Central Cannon|rel="canonical"|topic_950/);
    shells.push(response.body);
  }
  assert.equal(new Set(shells).size, 1);
});

test('forum link previews name categories from the public categories data', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-forum-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  const category: ForumCategory = {
    id: 'category_950',
    slug: 'xiangqi',
    name: 'Xiangqi & variants',
    description: 'Talk about "xiangqi" & its variants.',
    i18n: {},
    sortOrder: 1,
    topicWritePolicy: 'account',
    topicCount: 1,
    postCount: 2,
    latestPost: null,
  };
  for (const pathname of ['/forum/xiangqi', '/forum/%78iangqi/']) {
    const response = captureResponse();
    let reads = 0;
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        publicHost: 'https://mistboard.com',
        forumCategories: async () => {
          reads++;
          return [category];
        },
        forumTopic: async () => {
          assert.fail('categories must not read threads');
        },
      }),
      true,
    );
    assert.equal(reads, 1);
    assertForumPreview(
      response.body,
      'Xiangqi &amp; variants · Mistboard forum',
      'Talk about &quot;xiangqi&quot; &amp; its variants.',
    );
    assert.match(response.body, /og:url" content="https:\/\/mistboard.com\/forum\/xiangqi"/);
    assert.match(response.body, /rel="canonical" href="https:\/\/mistboard.com\/forum\/xiangqi"/);
  }
  for (const forumCategories of [
    async () => [],
    async () => {
      throw new Error('unavailable');
    },
  ]) {
    const response = captureResponse();
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname: '/forum/unknown',
        publicHost: 'https://mistboard.com',
        forumCategories,
      }),
      true,
    );
    assert.match(response.body, /<title>Mistboard<\/title>/);
    assert.match(response.body, /og:title" content="old"/);
    assert.match(response.body, /og:description" content="old"/);
    assert.match(response.body, /name="robots" content="noindex, follow"/);
    assert.doesNotMatch(response.body, /rel="canonical"/);
  }
});

test('forum link previews give etiquette its static metadata and keep reports generic with noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-forum-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  for (const pathname of ['/forum/etiquette', '/forum/reports', '/forum/reports/']) {
    const response = captureResponse();
    let reads = 0;
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        publicHost: 'https://mistboard.com',
        forumTopic: async () => {
          reads++;
          assert.fail('static/admin routes must not read threads');
        },
        forumCategories: async () => {
          reads++;
          assert.fail('static/admin routes must not read categories');
        },
      }),
      true,
    );
    assert.equal(reads, 0);
    if (pathname === '/forum/etiquette') {
      assert.ok(SPA_ROUTE_META[pathname]);
      assertForumPreview(
        response.body,
        'Forum etiquette · Mistboard',
        SPA_ROUTE_META[pathname]!.description,
      );
    } else {
      assert.match(response.body, /<title>Mistboard<\/title>/);
      assert.match(response.body, /og:title" content="old"/);
      assert.match(response.body, /og:description" content="old"/);
      assert.match(response.body, /name="robots" content="noindex, nofollow"/);
    }
  }
});

test('forum link previews reject malformed routes without reading forum data', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-forum-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  for (const pathname of [
    '/forum/t/%ZZ/slug',
    '/forum/t/%2Fsecret/slug',
    '/forum/t/id/slug/extra',
    '/forum/%ZZ',
    '/forum/%2Fsecret',
  ]) {
    const response = captureResponse();
    let reads = 0;
    assert.equal(
      await serveSpaShellWithRoutePreloads({
        response,
        staticDir,
        pathname,
        publicHost: 'https://mistboard.com',
        forumTopic: async () => {
          reads++;
          assert.fail('invalid route reached thread lookup');
        },
        forumCategories: async () => {
          reads++;
          assert.fail('invalid route reached category lookup');
        },
      }),
      true,
    );
    assert.equal(reads, 0);
    assert.match(response.body, /<title>Mistboard<\/title>/);
    assert.match(response.body, /name="robots" content="noindex, follow"/);
  }
});

// #1347: the player sitemap took 18-46 s and went out DYNAMIC, so every crawler
// fetch paid the rebuild. The index and every section are cacheable for an hour.
// (A section whose read failed goes out no-store; no section here can be made
// to fail without persistence, so that branch is not exercised.)
test('sitemaps are cacheable for an hour', async () => {
  const index = captureResponse();
  serveSitemapIndex({ response: index, publicHost: 'https://mistboard.test' });
  assert.equal(index.headers['cache-control'], SITEMAP_CACHE_CONTROL);
  assert.match(SITEMAP_CACHE_CONTROL, /\bpublic\b/);
  assert.match(SITEMAP_CACHE_CONTROL, /max-age=3600\b/);

  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-sitemap-cache-'));
  for (const section of SITEMAP_SECTIONS) {
    const response = captureResponse();
    await serveSitemap({ response, publicHost: 'https://mistboard.test', staticDir, section });
    assert.equal(response.status, 200, section);
    assert.equal(response.headers['cache-control'], SITEMAP_CACHE_CONTROL, section);
  }
});

// #1347: sitemap-broadcasts took 9.4 s on prod because it rendered every event
// page inside the request, as players did. Only a section's first build may
// wait; after the fresh window the last copy comes back at once while one
// rebuild runs, and a failed rebuild keeps it.
test('a sitemap section serves its last copy while the rebuild is pending', async () => {
  let clock = 0;
  let loads = 0;
  let fail = false;
  const rebuild: { release?: (entries: Array<{ path: string }>) => void } = {};
  const first = [{ path: '/broadcast/xiangqi' }];
  const second = [{ path: '/broadcast/xiangqi' }, { path: '/broadcast/xiangqi/new-event' }];
  const read = sitemapSectionCache('broadcasts', '/static', {
    load: () => {
      loads += 1;
      if (fail) return Promise.reject(new Error('db down'));
      if (loads === 1) return Promise.resolve(first);
      return new Promise((resolve) => {
        rebuild.release = resolve;
      });
    },
    now: () => clock,
  });
  assert.equal(await read(), first);
  clock = SITEMAP_SECTION_FRESH_MS;
  assert.equal(await read(), first);
  assert.equal(loads, 1, 'fresh for the whole window');

  clock = SITEMAP_SECTION_FRESH_MS + 1;
  const pending = Symbol('pending');
  const stale = await Promise.race([
    read(),
    new Promise<symbol>((resolve) => setImmediate(() => resolve(pending))),
  ]);
  assert.equal(stale, first, 'the stale read does not wait on the rebuild');
  assert.equal(await read(), first);
  assert.equal(loads, 2, 'one rebuild, not one per read');
  assert.ok(rebuild.release, 'the rebuild is running');
  rebuild.release(second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await read(), second);

  clock += 10 * 60 * 60_000;
  fail = true;
  assert.equal(await read(), second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await read(), second, 'a failed rebuild keeps the last copy');
  assert.equal(loads, 4, 'and the next read retries it');
});

// #1447: a stall log lists the work in flight, and "a section" was not enough to act on.
test('a sitemap rebuild is logged as work in flight under its section', async () => {
  let work = '';
  await sitemapSectionCache('studies', '/static-job-name', {
    load: async () => {
      const now = Date.now();
      work = inFlightWork.across([{ start: now - 1, end: now + 1 }], now + 1).work;
      return [];
    },
  })();
  assert.match(work, /"name":"sitemap_section_refresh:studies"/);
});

// #1379: after a boot every section falls stale in the same half hour, and on
// prod four rebuilt at once. Yielding rebuilds that run together resume in the
// same loop turn, so they take turns instead; a failed one does not stop the next.
test('sitemap section rebuilds run one at a time across sections', async () => {
  const started: string[] = [];
  const release = new Map<string, () => void>();
  const cache = (section: 'players' | 'broadcasts' | 'historical', fail = false) =>
    sitemapSectionCache(section, '/static-serial', {
      load: () => {
        started.push(section);
        return new Promise((resolve, reject) => {
          release.set(section, () => (fail ? reject(new Error('db down')) : resolve([])));
        });
      },
    });
  const reads = [cache('players', true)(), cache('broadcasts')(), cache('historical')()];
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  assert.deepEqual(started, ['players'], 'the second section waits for the first');
  release.get('players')!();
  await assert.rejects(reads[0]!, /db down/);
  await settle();
  assert.deepEqual(started, ['players', 'broadcasts'], 'a failed rebuild still hands over');
  release.get('broadcasts')!();
  await settle();
  assert.deepEqual(started, ['players', 'broadcasts', 'historical']);
  release.get('historical')!();
  assert.deepEqual(await Promise.all(reads.slice(1)), [[], []]);
});

test('warmSitemaps builds every dynamic section once, one at a time', async () => {
  assert.deepEqual(
    [...DYNAMIC_SITEMAP_SECTIONS].sort(),
    SITEMAP_SECTIONS.filter((section) => section !== 'pages').sort(),
  );
  const started: string[] = [];
  let running = 0;
  let overlapped = false;
  const { timer, done } = warmSitemaps('/static', {
    delayMs: 0,
    read: async (section) => {
      started.push(section);
      running += 1;
      if (running > 1) overlapped = true;
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      // A failing section must not stop the ones after it.
      if (section === 'broadcasts') throw new Error('db down');
      return [];
    },
  });
  assert.equal(started.length, 0, 'nothing runs on the boot path');
  // The server unrefs this timer so it never holds a process open; here it
  // must, or the runner can see an empty event loop before it fires (CI).
  timer.ref();
  await done;
  clearTimeout(timer);
  assert.deepEqual(started, [...DYNAMIC_SITEMAP_SECTIONS]);
  assert.equal(overlapped, false);
});

// #1428: the rivalry page stays out of the index, but a shared link previews
// with both names, the public score and a card whose URL moves with the score.
test('rivalry link previews carry both names, the public score and the card, and stay noindex', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'mistboard-rivalry-'));
  await writeFile(join(staticDir, 'index.html'), indexHtml());
  const reads: string[] = [];
  const rivalryScore = async (a: string, b: string) => {
    reads.push(`${a}/${b}`);
    if (a !== 'Conan') return null;
    return {
      players: [
        { handle: 'Conan', displayName: 'Conan', title: null, flair: null },
        { handle: 'bo', displayName: '', title: null, flair: null },
      ] as [
        { handle: string; displayName: string; title: null; flair: null },
        { handle: string; displayName: string; title: null; flair: null },
      ],
      viewerSide: null,
      score: { a: 13, b: 9, draws: 2, total: 24 },
      firstGameAt: null,
      lastGameAt: null,
    };
  };
  const response = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response,
    staticDir,
    pathname: '/@/Conan/vs/bo',
    publicHost: 'https://mistboard.com',
    rivalryScore,
  });
  assert.match(response.body, /<title>Conan vs bo · Mistboard<\/title>/);
  assert.ok(response.body.includes('Conan and bo on Mistboard: 13 : 9 in 24 games.'));
  assert.ok(
    response.body.includes('https://mistboard.com/og/rivalry/Conan/bo.png?v=1&amp;s=13-9-2') ||
      response.body.includes('https://mistboard.com/og/rivalry/Conan/bo.png?v=1&s=13-9-2'),
  );
  assert.match(response.body, /<meta name="robots" content="noindex, follow">/);
  // The preview names the bare page: the ?from= an entry link adds for
  // rivalry_viewed never reaches a shared card.
  assert.match(
    response.body,
    /property="og:url" content="https:\/\/mistboard\.com\/@\/Conan\/vs\/bo"/,
  );
  assert.doesNotMatch(response.body, /from=/);

  const missing = captureResponse();
  await serveSpaShellWithRoutePreloads({
    response: missing,
    staticDir,
    pathname: '/@/ghost/vs/bo',
    publicHost: 'https://mistboard.com',
    rivalryScore,
  });
  assert.match(missing.body, /<title>Mistboard<\/title>/);
  assert.match(missing.body, /<meta name="robots" content="noindex, follow">/);
  assert.doesNotMatch(missing.body, /og\/rivalry/);
  assert.deepEqual(reads, ['Conan/bo', 'ghost/bo']);
});
