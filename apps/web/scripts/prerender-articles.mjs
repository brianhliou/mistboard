// Build-time pre-render for published articles.
//
// Runs AFTER `vite build`, against the hashed `dist/index.html` shell. For each
// published article it renders the real client renderer (buildArticlePage) under
// happy-dom, bakes the nav and the resulting <main> into #app with the route
// classes mountArticle sets (the frame the client mounts, so nothing jumps on
// takeover, #557), injects per-route meta from
// articles-data (single source of truth), and writes dist/blog/<slug>.html.
//
// The server serves these files for /blog/<slug>; the client SPA still boots
// and replaceChildren()s #app on takeover, mounting the deferred board widgets.
// So crawlers/LLMs and first paint get real prose; humans get the full app.
import { promises as fs } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import { crawlerCopyProblems } from './prerender-copy-check.mjs';
import { prerenderedCssMisses } from './prerender-css-coverage.mjs';
import { createPageRenderer } from './prerender-page.mjs';
import { prerenderedPreloadMisses } from './prerender-preload-budget.mjs';
import {
  expandPrerenderRoutes,
  prerenderAlternateLinks,
  prerenderAlternateProblems,
  prerenderBakeRows,
  prerenderRouteManifest,
} from './prerender-routes.mjs';
import { writePrerenderSitemap } from './prerender-sitemap.mjs';
import { socketDnsPrefetchOrigins } from './route-dns-prefetch.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = resolve(__dirname, '..', 'dist');
const host = process.env.MISTBOARD_HOST ?? 'https://mistboard.com';

// --- happy-dom globals (Node 26: some globals are read-only getters) ---------
const win = new Window({ url: host });
const define = (key, value) => {
  try {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  } catch {
    /* read-only getter we can't override; leave Node's own */
  }
};
const windowGlobals = [
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLDivElement',
  'HTMLInputElement',
  'HTMLSelectElement',
  'HTMLHeadingElement',
  'HTMLParagraphElement',
  'HTMLAnchorElement',
  'HTMLLIElement',
  'HTMLUListElement',
  'Element',
  'Node',
  'SVGElement',
  'SVGSVGElement',
  'SVGGElement',
  'SVGPathElement',
  'SVGRectElement',
  'SVGCircleElement',
  'SVGTextElement',
  'SVGUseElement',
  'SVGLineElement',
  'SVGImageElement',
  'CustomEvent',
  'Event',
  'DOMParser',
  'customElements',
  'IntersectionObserver',
  'MutationObserver',
  'ResizeObserver',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
];

function installWindowGlobals(current) {
  define('window', current);
  define('document', current.document);
  define('navigator', current.navigator);
  for (const key of windowGlobals) {
    if (current[key] !== undefined) define(key, current[key]);
  }
}
installWindowGlobals(win);

// Each page gets its own window and starts with empty storage, like a first
// visit (prerender-page.mjs says why a page must not inherit the last one's).
const renderPage = createPageRenderer({ Window, bootstrap: win, install: installWindowGlobals });

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Mirror of the server's injectPageMeta so pre-rendered pages carry the same
// share-card surface. Source of truth is the article record, not a duplicated map.
function injectPageMeta(html, meta) {
  let out = html
    .replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(meta.title)}</title>`)
    .replace(
      /(<meta\s+name="description"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.description)}$2`,
    )
    .replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/, `$1${escapeHtml(meta.title)}$2`)
    .replace(
      /(<meta\s+property="og:description"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.description)}$2`,
    )
    .replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/, `$1${escapeHtml(meta.url)}$2`)
    .replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/, `$1${escapeHtml(meta.title)}$2`)
    .replace(
      /(<meta\s+name="twitter:description"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.description)}$2`,
    );
  if (meta.imageUrl) {
    out = out
      .replace(
        /(<meta\s+property="og:image"\s+content=")[^"]*(")/,
        `$1${escapeHtml(meta.imageUrl)}$2`,
      )
      .replace(
        /(<meta\s+name="twitter:image"\s+content=")[^"]*(")/,
        `$1${escapeHtml(meta.imageUrl)}$2`,
      );
  }
  // The shell declares og:type="website" for the site as a whole. A blog post is
  // an article, and og:type is what tells a share card renderer to look for
  // published/modified times and a byline instead of treating the page as a
  // site homepage.
  if (meta.ogType) {
    out = out.replace(
      /(<meta\s+property="og:type"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.ogType)}$2`,
    );
  }
  // Likewise og:image:alt, which the shell sets to the site's generic card
  // description. On an article the card is that article's own card.
  if (meta.imageAlt) {
    out = out.replace(
      /(<meta\s+property="og:image:alt"\s+content=")[^"]*(")/,
      `$1${escapeHtml(meta.imageAlt)}$2`,
    );
  }
  return out;
}

// The homepage's baked text paints once its stylesheets are in, and nothing on
// it waits for the entry script. Vite writes the entry script and its
// modulepreloads ahead of the stylesheets, so on a connection that opens few
// streams (HTTP/1.1, an old proxy) the ~700 KB entry graph took the
// connections first and the stylesheets queued behind it (2026-12-04: Slow 4G,
// first paint at 8.0 s with the entry ahead, 5.7 s with the stylesheets ahead).
// Moving the entry tags to the end of the head lets the stylesheets go out
// first; a module script is deferred, so it still runs after parsing as before.
function moveEntryScriptsAfterStylesheets(html) {
  const headEnd = html.indexOf('</head>');
  if (headEnd < 0) return html;
  const head = html.slice(0, headEnd);
  const entryTags =
    /<script type="module" crossorigin src="[^"]+"><\/script>|<link rel="modulepreload" crossorigin href="[^"]+">/g;
  const moved = head.match(entryTags) ?? [];
  if (moved.length === 0) return html;
  return `${head.replace(entryTags, '')}${moved.join('')}${html.slice(headEnd)}`;
}

// --- route-chunk CSS + modulepreload baking -----------------------------------
// The prerendered pages carry real route markup, but Vite code-splits each
// route's CSS into its JS chunk, so without these links the markup paints
// half-styled (a large FOUC/CLS: measured 0.6 layout shift on the homepage)
// until the chunk loads and injects its stylesheet. Walking the build manifest
// from the route's source module collects the transitive CSS (linked so first
// paint is fully styled) and JS files (modulepreloaded so the client takeover
// happens sooner). Vite's runtime preload helper dedupes by href, so the baked
// links are not double-loaded.
function collectRouteAssets(manifest, entryId) {
  const css = new Set();
  const js = new Set();
  const seen = new Set();
  const walk = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = manifest[id];
    if (!node) return;
    if (node.file) js.add(node.file);
    for (const file of node.css ?? []) css.add(file);
    for (const dep of node.imports ?? []) walk(dep);
  };
  walk(entryId);
  return { css: [...css], js: [...js] };
}

// The manifest key of the chunk a source module landed in. A module only ever
// imported on demand keeps its own path as the key; one that other chunks also
// import becomes a shared chunk, keyed by hash and named after the module.
function moduleChunkKey(manifest, id) {
  if (manifest[id]) return id;
  const name = id.replace(/^.*\//, '').replace(/\.\w+$/, '');
  return Object.keys(manifest).find(
    (key) => manifest[key].name === name && manifest[key].file.endsWith('.js'),
  );
}

function routeAssetLinks(manifest, entryId, shellHtml, { preloadJs = true } = {}) {
  const { css, js } = collectRouteAssets(manifest, entryId);
  const links = [];
  for (const file of css) {
    if (shellHtml.includes(file)) continue; // already linked by the entry shell
    links.push(`<link rel="stylesheet" crossorigin href="/${file}">`);
  }
  for (const file of preloadJs ? js : []) {
    if (shellHtml.includes(file)) continue; // the entry script itself
    links.push(`<link rel="modulepreload" crossorigin href="/${file}">`);
  }
  return links.join('');
}

// The article layout (rail, sheet, TOC grid: articles.css and the board styles
// its diagrams use) lives in the chunk pages-static.ts reaches through
// `import('./articles.js')`, a dynamic import the static walk above stops at.
// Unlinked, every baked /rules and /blog page painted unstyled and then snapped
// into its grid once that chunk injected its CSS. The CSS order is Vite's own
// preload order (a chunk's imports before its own CSS), so the cascade matches
// a client-side visit.
function dynamicChunkAssetLinks(
  manifest,
  ownerId,
  chunkName,
  alreadyLinked,
  { preloadJs = true } = {},
) {
  const key = (manifest[ownerId]?.dynamicImports ?? []).find(
    (id) => manifest[id]?.name === chunkName,
  );
  if (!key) {
    throw new Error(
      `prerender: no "${chunkName}" chunk among ${ownerId}'s dynamic imports in the build manifest`,
    );
  }
  const css = [];
  const js = [];
  const seen = new Set();
  const walk = (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const node = manifest[id];
    if (!node) return;
    if (node.file) js.push(node.file);
    for (const dep of node.imports ?? []) walk(dep);
    for (const file of node.css ?? []) if (!css.includes(file)) css.push(file);
  };
  walk(key);
  const links = [];
  for (const file of css) {
    if (!alreadyLinked.includes(file)) {
      links.push(`<link rel="stylesheet" crossorigin href="/${file}">`);
    }
  }
  for (const file of preloadJs ? js : []) {
    if (!alreadyLinked.includes(file)) {
      links.push(`<link rel="modulepreload" crossorigin href="/${file}">`);
    }
  }
  return links.join('');
}

// --- per-route modulepreload manifest for the SPA shell (issue #31) ------------
// dist/index.html (the shell the server serves for every non-prerendered client
// route) declares only the entry script, so a cold load discovers the route's
// chunk one round-trip AFTER the entry executes: HTML -> entry -> route chunk
// (+ its deps, preloaded together by Vite's helper) -> data. The server
// collapses the route-chunk layer by injecting the matched route's stylesheet +
// modulepreload links into the shell head (server-static-pages.ts,
// routePreloadLinksForPath), so the route graph downloads in parallel with the
// entry. This table is the only hand-maintained part: route pattern -> source
// module, mirroring main.ts's dispatch for the public, cold-load-heavy routes.
// The emitted file lists are generated from the build manifest, so hrefs always
// point at really-emitted hashed chunks; a renamed/missing module key fails the
// build loudly instead of silently shipping stale hints. A route absent from
// this table just serves the plain shell (graceful degradation).
const ROUTE_PRELOADS = [
  { pattern: '^/watch$', module: 'src/watch-route.ts' },
  // opensSocket: the room dials the game socket host, so its shell also gets a
  // dns-prefetch for that host (route-dns-prefetch.mjs).
  { pattern: '^/room(?:/[^/]+)?$', module: 'src/live.ts', opensSocket: true },
  // /game/:id mounts the replay/review surface through landing.ts (mountGame),
  // which statically pulls the shared replay + board graph.
  { pattern: '^/game/[^/]+$', module: 'src/landing.ts' },
  { pattern: '^/puzzles(?:/[^/]+)?$', module: 'src/puzzles.ts' },
  // /player normally serves the prerendered player.html (already hinted); this
  // covers /player/rating-stats and the fallback when player.html is absent.
  { pattern: '^/player(?:/rating-stats)?$', module: 'src/profile.ts' },
  { pattern: '^/@/[^/]+$', module: 'src/profile.ts' },
  { pattern: '^/videos$', module: 'src/videos.ts' },
  { pattern: '^/forum(?:/.+)?$', module: 'src/forum.ts' },
  {
    pattern: '^(?:/zh-han[st])?/learn/xiangqi$',
    module: 'src/learn-xiangqi/learn-xiangqi-page.ts',
  },
  { pattern: '^/account(?:/.+)?$', module: 'src/account.ts' },
  { pattern: '^/inbox(?:/.+)?$', module: 'src/inbox.ts' },
  {
    pattern: '^/(?:about|source|contact|patron|faq|terms|privacy|feed|news)$',
    module: 'src/pages-static.ts',
  },
  { pattern: '^/feed/\\d{4}-\\d{2}$', module: 'src/pages-static.ts' },
  { pattern: '^/changelog(?:/\\d{4}-\\d{2})?$', module: 'src/changelog-page.ts' },
];

async function writeRoutePreloadManifest(manifest, shellHtml, socketOrigins) {
  const routes = ROUTE_PRELOADS.map(({ pattern, module, opensSocket }) => {
    if (!manifest[module]) {
      throw new Error(
        `route-preload manifest: "${module}" is not in the build manifest (route ${pattern}); ` +
          'update ROUTE_PRELOADS to match main.ts',
      );
    }
    const { css, js } = collectRouteAssets(manifest, module);
    return {
      pattern,
      ...(opensSocket && socketOrigins.length > 0 ? { dnsPrefetch: socketOrigins } : {}),
      css: css.filter((file) => !shellHtml.includes(file)),
      js: js.filter((file) => !shellHtml.includes(file)),
    };
  });
  await fs.writeFile(
    resolve(distDir, 'route-preload-manifest.json'),
    `${JSON.stringify({ version: 1, routes }, null, 2)}\n`,
    'utf-8',
  );
  console.log(`route-preload manifest: ${routes.length} route pattern(s)`);
}

// Production env for the SSR pass so modules see the same import.meta.env the
// built client bundle does: NODE_ENV drives DEV/PROD, mode drives .env file
// selection. Without both, the prerender baked dev-on flag-gated variants into
// prod HTML (leaking hidden variants and flashing panels that hydration then
// removes).
process.env.NODE_ENV = 'production';

// Advertised in the head of every blog page so a reader's extension finds the
// feed without being told it exists.
const BLOG_RSS_LINK = `<link rel="alternate" type="application/rss+xml" title="Mistboard blog" href="${host}/blog/feed.xml" />`;

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
  logLevel: 'error',
  mode: 'production',
});

try {
  const { ARTICLE_ROUTE_CLASS, renderArticlePageShellForPrerender } =
    await server.ssrLoadModule('/src/pages-static.ts');
  const { articles } = await server.ssrLoadModule('/src/articles-data.ts');
  const { isArticleTranslationPublished, translateArticle } =
    await server.ssrLoadModule('/src/article-i18n.ts');
  const { articleIsNoindex } = await server.ssrLoadModule('/src/variant-public-surfaces.ts');
  // The same author the page's byline names (articles/site-author.ts).
  const { articleJsonLdAuthor } = await server.ssrLoadModule('/src/articles/site-author.ts');
  // Breadcrumbs and Datasets (#1353). The zh breadcrumb labels are nav keys
  // from the lazy zh catalog chunks, so both load before the first page.
  const { articleBreadcrumbLd, articleDatasetsLd } = await server.ssrLoadModule(
    '/src/article-structured-data.ts',
  );
  const { ensureLocaleCatalog } = await server.ssrLoadModule('/src/i18n/catalog.ts');
  await Promise.all([ensureLocaleCatalog('zh-Hans'), ensureLocaleCatalog('zh-Hant')]);
  const { articleIsLive, articleGoesLiveAt } = await server.ssrLoadModule(
    '/src/articles/publish-time.ts',
  );
  // RSS for /feed.xml and /blog/feed.xml, and the card art behind each post's
  // feed thumbnail (/thumb/article/<slug>.png, rasterised by the server).
  const { renderNewsRss, renderArticlesRss, feedThumbnailPath } =
    await server.ssrLoadModule('/src/feed-rss.ts');
  const { feedThumbnails } = await server.ssrLoadModule('/src/articles/feed-thumbnail.ts');
  // The posts /blog lists, the one source for both feeds' post items.
  const { blogPosts } = await server.ssrLoadModule('/src/articles/blog-listing.ts');
  const { scheduledArticleIndexEntry } = await server.ssrLoadModule(
    '/src/article-index-schedule.ts',
  );
  // Card URLs (the ?v= and which slugs have aspect cards) mirror the server's
  // renderer; og-image.test.ts pins the mirror.
  const { articleOgImageUrl, articleStructuredDataImage } = await server.ssrLoadModule(
    '/src/article-og-image.ts',
  );

  // en + the two zh scripts. urlPrefix feeds canonical/hreflang URLs; htmlLang
  // sets <html lang> and JSON-LD inLanguage; langDir is the output-path segment.
  // The base segment (articles vs rules) is chosen per-article from its kind.
  const baseVariants = [
    { lang: null, urlPrefix: '', htmlLang: 'en', langDir: null },
    { lang: 'zh-Hans', urlPrefix: '/zh-hans', htmlLang: 'zh-Hans', langDir: 'zh-hans' },
    { lang: 'zh-Hant', urlPrefix: '/zh-hant', htmlLang: 'zh-Hant', langDir: 'zh-hant' },
  ];

  // An article written in a language the interface does not speak keeps the
  // same output path and canonical, and only changes what it DECLARES itself
  // to be. Without this a Vietnamese page ships as <html lang="en"> with
  // hreflang="en", which is the site telling Google the page is English.
  const variantsFor = (article) =>
    article.sourceLang ? [{ ...baseVariants[0], htmlLang: article.sourceLang }] : baseVariants;

  const shell = await fs.readFile(resolve(distDir, 'index.html'), 'utf-8');
  if (!shell.includes('<div id="app"></div>')) {
    throw new Error('shell index.html missing empty <div id="app"></div> mount point');
  }

  // Build manifest for route-chunk CSS/preload baking. Articles mount through
  // src/pages-static.ts; the homepage through src/landing.ts (main.ts dispatch).
  const manifest = JSON.parse(
    await fs.readFile(resolve(distDir, '.vite', 'manifest.json'), 'utf-8'),
  );
  const pagesStaticLinks = routeAssetLinks(manifest, 'src/pages-static.ts', shell);
  const articleChunkLinks =
    pagesStaticLinks +
    dynamicChunkAssetLinks(manifest, 'src/pages-static.ts', 'articles', shell + pagesStaticLinks);
  // The article widgets (replays, steppers, live boards) are their own chunk,
  // loaded by articles.ts only when a page has one (#1352). Their stylesheets
  // also style static diagrams (atomic blast marks, live-board lines), so every
  // content page links them; their scripts are preloaded only on a page whose
  // baked markup carries a widget (withWidgetPreloads).
  const articleAssetLinks =
    articleChunkLinks +
    dynamicChunkAssetLinks(
      manifest,
      'src/articles.ts',
      'article-widgets',
      shell + articleChunkLinks,
      { preloadJs: false },
    );
  const widgetPreloadLinks = dynamicChunkAssetLinks(
    manifest,
    'src/articles.ts',
    'article-widgets',
    shell + articleAssetLinks,
  );
  const withWidgetPreloads = (html) =>
    html.includes('data-pending-widget=')
      ? `${articleAssetLinks}${widgetPreloadLinks}`
      : articleAssetLinks;
  // The homepage's article rows and News come from lazy chunks (landing.ts
  // loadLandingContent) so the board does not wait on the article table. Their
  // markup is baked, so their stylesheets are linked; their scripts are not
  // preloaded, which would put the same bytes back ahead of the board.
  // landing.ts's own graph (replay, review, TV, the boards: ~60 chunks, ~490 KB)
  // is not preloaded either (2026-12-04): on Slow 4G those preloads shared the
  // wire with the stylesheets the baked text waits on and held first paint back
  // by seconds. main.ts imports landing.js as soon as the entry runs, and Vite's
  // preload helper fetches the graph then, after the page has painted.
  let landingAssetLinks = routeAssetLinks(manifest, 'src/landing.ts', shell, {
    preloadJs: false,
  });
  for (const chunk of ['articles', 'articles-data', 'landing-announcements']) {
    landingAssetLinks += dynamicChunkAssetLinks(
      manifest,
      'src/landing.ts',
      chunk,
      shell + landingAssetLinks,
      { preloadJs: false },
    );
  }

  // server.config.env is the production env Vite resolved (process env over
  // .env files), the same values the client bundle was built with.
  await writeRoutePreloadManifest(
    manifest,
    shell,
    socketDnsPrefetchOrigins(server.config.env.VITE_MISTBOARD_WS_URL),
  );

  // zh catalogs live in lazy per-locale chunks (i18n/catalog.ts); main.ts gates
  // every localized mount on that fetch. The prerender knows each page's locale,
  // so bake a modulepreload for the locale chunk into the zh variants — the
  // catalog then downloads in parallel with the entry instead of one round-trip
  // after it. Keyed by the ArticleLang the variants table uses below.
  const localePreloadLinks = {};
  for (const [lang, moduleId] of [
    ['zh-Hans', 'src/i18n/locales/zh-hans.ts'],
    ['zh-Hant', 'src/i18n/locales/zh-hant.ts'],
  ]) {
    const node = manifest[moduleId];
    if (!node?.file) {
      throw new Error(`locale preload: "${moduleId}" is not in the build manifest`);
    }
    localePreloadLinks[lang] = `<link rel="modulepreload" crossorigin href="/${node.file}">`;
  }
  // The zh article dictionaries (article-i18n, about 2.5 MB) are a lazy chunk
  // the client imports only for a zh page (article-i18n-runtime.ts, #1352), so
  // English pages never fetch them. A zh content page preloads them with its
  // catalog, so the client render does not wait a round-trip after the entry.
  // The runtime module is shared by pages-static and articles, so the manifest
  // keys it as a chunk (_article-i18n-runtime-<hash>.js), not by source path.
  const articleI18nRuntime = Object.keys(manifest).find(
    (id) => manifest[id]?.name === 'article-i18n-runtime',
  );
  const articleI18nLinks = dynamicChunkAssetLinks(
    manifest,
    articleI18nRuntime ?? 'src/article-i18n-runtime.ts',
    'article-i18n',
    shell + articleAssetLinks,
  );
  const contentLocaleLinks = (lang) =>
    lang ? `${localePreloadLinks[lang] ?? ''}${articleI18nLinks}` : '';

  // Cross-language alternates. The zh variants below are URL-prefixed renderings of
  // ONE article, so their hreflang is derived. A Vietnamese page is a SEPARATE
  // article, so the pairs are declared in src/articles/language-pairs.ts, which
  // also feeds the visible link between partners (articles.ts).
  //
  // Declared once per pair and expanded both ways, so the two directions cannot
  // drift apart. An alternate is only emitted when the partner is actually
  // published: pointing Google at a draft is pointing it at a 404.
  const { CROSS_LANGUAGE_PAIRS } = await server.ssrLoadModule('/src/articles/language-pairs.ts');

  // Scheduled posts (published, dated in the future at build time) are left
  // out of every baked surface and listed in article-schedule.json instead, so
  // the server can 404 them until their moment and supplement the baked
  // index once one goes live without a rebuild. publish-time.ts has the
  // full story.
  //
  // Announcements keep the same clock (announcements.ts): the ones still ahead
  // are listed beside the posts, so the server also stops serving home.html and
  // feed.html once an entry goes live without a rebuild.
  const builtAt = Date.now();
  const scheduled = articles
    .filter((a) => a.status === 'published' && !articleIsLive(a, builtAt))
    .map((a) => ({
      slug: a.slug,
      liveAt: new Date(articleGoesLiveAt(a.publishedAt)).toISOString(),
      indexEntry: scheduledArticleIndexEntry(a),
    }));
  const { allAnnouncements, announcementIsLive, announcementSlug } =
    await server.ssrLoadModule('/src/announcements.ts');
  const scheduledAnnouncements = allAnnouncements()
    .filter((entry) => !announcementIsLive(entry, builtAt))
    .map((entry) => ({
      slug: announcementSlug(entry),
      liveAt: new Date(articleGoesLiveAt(entry.date)).toISOString(),
    }));
  await fs.writeFile(
    resolve(distDir, 'article-schedule.json'),
    `${JSON.stringify(
      {
        builtAt: new Date(builtAt).toISOString(),
        scheduled,
        announcements: scheduledAnnouncements,
      },
      null,
      2,
    )}\n`,
    'utf-8',
  );
  for (const [label, list] of [
    ['scheduled, not prerendered', scheduled],
    ['announcements scheduled, not baked', scheduledAnnouncements],
  ]) {
    if (list.length > 0) {
      console.log(`${label}: ${list.map((s) => `${s.slug} (${s.liveAt})`).join(', ')}`);
    }
  }

  // The player pages' reference data for the server (issue #458): the CXA
  // points and rating lists and the title tags live in the web app
  // (src/players/), and the server, which writes each player page's title,
  // description, crawler body and share card, cannot import web code. It reads
  // this file instead (apps/server/src/player-reference.ts), so the lists stay
  // single-sourced here. Only each player's latest entry: that is all a title
  // or a description names.
  const { CXA_POINTS, CXA_POINTS_LISTS } = await server.ssrLoadModule('/src/players/cxa-points.ts');
  const { CXA_RATINGS, CXA_LISTS } = await server.ssrLoadModule('/src/players/cxa-ratings.ts');
  const { PLAYER_PROFILES } = await server.ssrLoadModule('/src/players/profiles.ts');
  const { playerTitleFor, titledNames } = await server.ssrLoadModule(
    '/src/players/player-title.ts',
  );
  const { CXA_NAME_ALIASES } = await server.ssrLoadModule('/src/players/cxa-coverage.ts');
  // Keyed by the archive's spelling where the CXA list prints a variant one
  // (players/cxa-coverage.ts), since the server looks players up by that.
  const archiveName = (name) => CXA_NAME_ALIASES[name] ?? name;
  const playerPoints = {};
  for (const [name, entries] of Object.entries(CXA_POINTS)) {
    const last = entries[entries.length - 1];
    if (!last) continue;
    const list = CXA_POINTS_LISTS.find((l) => l.id === last.list);
    playerPoints[archiveName(name)] = {
      points: last.points,
      rank: last.rank,
      group: last.group,
      of: list ? (last.group === 'men' ? list.men : list.women) : null,
      listDate: list?.date ?? null,
    };
  }
  const playerRatings = {};
  const playerTitlesByName = {};
  for (const [name, entries] of Object.entries(CXA_RATINGS)) {
    const last = entries[entries.length - 1];
    if (!last) continue;
    const list = CXA_LISTS.find((l) => l.id === last.list);
    playerRatings[archiveName(name)] = {
      rating: last.rating,
      rank: last.rank,
      of: list?.size ?? null,
      listLabel: list?.label ?? last.list,
    };
  }
  // Every name a title source knows (the CXA grades, the WXF list, the 等级分
  // lists), each through the same precedence and sanctions rule the pages use.
  for (const name of titledNames()) {
    const archived = archiveName(name);
    const title = playerTitleFor({ name: archived });
    if (title) playerTitlesByName[archived] = title;
  }
  // The match-fixing rulings' one sentence per named player (players/sanctions.ts).
  const { SANCTIONS, sanctionSentence } = await server.ssrLoadModule('/src/players/sanctions.ts');
  const playerSanctions = {};
  for (const [name, sanction] of Object.entries(SANCTIONS)) {
    playerSanctions[name] = sanctionSentence(sanction);
  }
  const playerTitlesBySlug = {};
  // The authored facts the page shows (born, profile link, photo credit), for
  // the crawler body (#1442).
  const playerProfiles = {};
  for (const [slug, profile] of Object.entries(PLAYER_PROFILES)) {
    if (profile.title) playerTitlesBySlug[slug] = profile.title;
    const facts = {};
    if (profile.born) facts.born = profile.born;
    if (profile.profileHref) facts.profileHref = profile.profileHref;
    if (profile.photoCredit) facts.photoCredit = profile.photoCredit;
    if (Object.keys(facts).length > 0) playerProfiles[slug] = facts;
  }
  // A xiangqiqipu.com portrait's credit, for players with no authored photo:
  // the same rule as sourcedPhotoFor in players/player-card.ts.
  const { XIANGQIQIPU_PHOTOS } = await server.ssrLoadModule('/src/players/xiangqiqipu-photos.ts');
  const playerPhotoCredits = {};
  for (const photo of XIANGQIQIPU_PHOTOS) {
    if (PLAYER_PROFILES[photo.slug]?.photo) continue;
    playerPhotoCredits[photo.slug] = { credit: photo.credit, sourceUrl: photo.sourceUrl };
  }
  await fs.writeFile(
    resolve(distDir, 'players-reference.json'),
    `${JSON.stringify({
      points: playerPoints,
      ratings: playerRatings,
      titlesByName: playerTitlesByName,
      titlesBySlug: playerTitlesBySlug,
      sanctions: playerSanctions,
      profiles: playerProfiles,
      photoCredits: playerPhotoCredits,
    })}\n`,
    'utf-8',
  );
  console.log(
    `players reference: ${Object.keys(playerPoints).length} on the points list, ${Object.keys(playerRatings).length} rated, ${Object.keys(playerTitlesByName).length} titled`,
  );

  const published = articles.filter((a) => articleIsLive(a, builtAt));
  const publishedBySlug = new Map(published.map((a) => [a.slug, a]));
  // Every page of a translation group emits the SAME alternate set, built from
  // the group's English page: English (x-default), its zh renderings when
  // published, and each published content-language partner. The pairs used to
  // be expanded per page, so /blog/co-up named only itself and English and
  // called itself x-default while /blog/jieqi-platform named four pages with
  // itself as x-default. Google reads a group whose members disagree as no
  // group (2026-09-25).
  const englishRootOf = new Map();
  const partnersOfRoot = new Map();
  for (const pair of CROSS_LANGUAGE_PAIRS) {
    if (!publishedBySlug.has(pair.en)) continue;
    const partners = Object.entries(pair)
      .filter(([lang]) => lang !== 'en')
      .map(([lang, partnerSlug]) => ({ lang, slug: partnerSlug }))
      .filter((partner) => publishedBySlug.has(partner.slug));
    if (partners.length === 0) continue;
    partnersOfRoot.set(pair.en, partners);
    for (const partner of partners) englishRootOf.set(partner.slug, pair.en);
  }
  const articleUrl = (target) =>
    `${host}/${target.kind === 'rules' ? 'rules' : 'blog'}/${encodeURIComponent(target.slug)}`;
  const translationGroupLinks = (article) => {
    const root = publishedBySlug.get(englishRootOf.get(article.slug) ?? article.slug) ?? article;
    const rootBase = root.kind === 'rules' ? 'rules' : 'blog';
    const rootSlug = encodeURIComponent(root.slug);
    return [
      `<link rel="alternate" hreflang="${root.sourceLang ?? 'en'}" href="${articleUrl(root)}" />`,
      ...(isArticleTranslationPublished(root.slug)
        ? [
            `<link rel="alternate" hreflang="zh-Hans" href="${host}/zh-hans/${rootBase}/${rootSlug}" />`,
            `<link rel="alternate" hreflang="zh-Hant" href="${host}/zh-hant/${rootBase}/${rootSlug}" />`,
          ]
        : []),
      ...(partnersOfRoot.get(root.slug) ?? []).map(
        (partner) =>
          `<link rel="alternate" hreflang="${partner.lang}" href="${articleUrl(publishedBySlug.get(partner.slug))}" />`,
      ),
      `<link rel="alternate" hreflang="x-default" href="${articleUrl(root)}" />`,
    ].join('');
  };
  let count = 0;
  // Alternate links as written, by page path, for the group check below.
  const emittedAlternates = new Map();

  for (const article of published) {
    const slug = encodeURIComponent(article.slug);
    // Rules docs are canonical under /rules/<slug>, everything else /blog/<slug>.
    const base = article.kind === 'rules' ? 'rules' : 'blog';
    // Localized variants and hreflang alternates exist only after the article
    // crosses the explicit translation publication boundary.
    // og:image stays the wide card; the JSON-LD offers 16:9, 4:3 and 1:1 too,
    // because Google crops the wide one to a square in places and cuts its
    // caption (src/article-og-image.ts). A zh page of a page whose card is a
    // xiangqi-family board gets its own script's card (hanzi pieces, the zh
    // title as caption, ?lang=); every other page's card stays English, so
    // both URLs are per language below.
    const translationPublished = isArticleTranslationPublished(article.slug);
    const hreflang = translationGroupLinks(article);

    const localeVariants = variantsFor(article);
    const articleVariants = translationPublished ? localeVariants : localeVariants.slice(0, 1);
    for (const v of articleVariants) {
      const localized = v.lang ? translateArticle(article, v.lang) : article;
      // Rendered at its locale's root, so a zh article's board defaults (the
      // nav's piece set) follow the zh locale; the full article address would
      // also change which nav link the bake marks current.
      const appInner = await renderPage(`${host}${v.urlPrefix}`, () =>
        renderArticlePageShellForPrerender(article.slug, v.lang),
      );
      const url = `${host}${v.urlPrefix}/${base}/${slug}`;
      const imageUrl = articleOgImageUrl(host, article.slug, v.lang);
      const structuredImage = articleStructuredDataImage(host, article.slug, v.lang);
      let html = shell
        .replace('<html lang="en">', `<html lang="${v.htmlLang}">`)
        .replace(
          '<div id="app"></div>',
          `<div id="app" class="${ARTICLE_ROUTE_CLASS}">${appInner}</div>`,
        );
      html = injectPageMeta(html, {
        // seoTitle drives the document title and, through injectPageMeta, the
        // og/twitter titles — all the places a stranger meets the page cold. The
        // h1 and the JSON-LD headline keep `title`, so the page still presents
        // itself under the name we actually use for the variant and the two stay
        // consistent with each other.
        title: `${localized.seoTitle ?? localized.title} | Mistboard`,
        description: localized.summary,
        url,
        imageUrl,
        ogType: 'article',
        imageAlt: localized.title,
      });
      const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'Article',
        inLanguage: v.htmlLang,
        headline: localized.title,
        description: localized.summary,
        image: structuredImage,
        author: articleJsonLdAuthor(article),
        publisher: { '@type': 'Organization', name: 'Mistboard' },
        mainEntityOfPage: { '@type': 'WebPage', '@id': url },
        ...(article.publishedAt ? { datePublished: article.publishedAt } : {}),
        ...(article.updatedAt ? { dateModified: article.updatedAt } : {}),
      };
      // Extra documents ride alongside the Article node, each in its own script
      // tag so a malformed one cannot take the Article down with it. Two
      // independent sources feed this list and both must survive: an article's
      // own structuredData() (the champions ItemList), and FAQ blocks.
      //
      // FAQ blocks become a separate FAQPage rather than folding into the
      // Article node, because they are a different schema type that Google reads
      // independently. Built from the SAME block the page renders, so the markup
      // and the structured data cannot describe different questions, and from the
      // LOCALIZED article, so a zh or vi variant emits its own language's.
      const faqItems = [
        ...(localized.intro ?? []),
        ...(localized.sections ?? []).flatMap((sec) => sec.blocks ?? []),
      ]
        .filter((b) => b.kind === 'faq')
        .flatMap((b) => b.items ?? []);
      const faqLd =
        faqItems.length > 0
          ? {
              '@context': 'https://schema.org',
              '@type': 'FAQPage',
              inLanguage: v.htmlLang,
              mainEntity: faqItems.map((item) => ({
                '@type': 'Question',
                name: item.question,
                acceptedAnswer: { '@type': 'Answer', text: item.answer },
              })),
            }
          : null;
      const ldScript = [
        jsonLd,
        articleBreadcrumbLd(host, localized, v.lang, url),
        ...articleDatasetsLd(host, localized, url),
        ...(article.structuredData?.() ?? []),
        ...(faqLd ? [faqLd] : []),
      ]
        .map(
          (doc) =>
            `<script type="application/ld+json">${JSON.stringify(doc).replace(/</g, '\\u003c')}</script>`,
        )
        .join('');
      // Self-referencing canonical: each language variant declares its OWN clean
      // URL as canonical (not all three → English). hreflang expresses the
      // language relationship; the canonical consolidates query-param, SPA-shell,
      // and trailing-slash variants of THIS url into a single indexed page.
      const canonical = `<link rel="canonical" href="${url}" />`;
      // The shell carries the one robots tag (max-image-preview:large); a
      // noindex page replaces it rather than adding a second.
      if (articleIsNoindex(article)) {
        const shellRobots = /<meta\s+name="robots"\s+content="[^"]*"\s*\/?>/;
        if (!shellRobots.test(html)) {
          throw new Error('prerender: the shell lost its robots tag; noindex has nothing to set');
        }
        html = html.replace(shellRobots, '<meta name="robots" content="noindex, follow" />');
      }
      const localeLinks = contentLocaleLinks(v.lang);
      const rssLink = article.kind === 'rules' ? '' : BLOG_RSS_LINK;
      html = html.replace(
        '</head>',
        `${canonical}${hreflang}${rssLink}${ldScript}${withWidgetPreloads(html)}${localeLinks}</head>`,
      );

      const dir = resolve(distDir, ...(v.langDir ? [v.langDir, base] : [base]));
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(resolve(dir, `${article.slug}.html`), html, 'utf-8');
      emittedAlternates.set(
        `${v.urlPrefix}/${base}/${article.slug}`,
        (html.match(/<link rel="alternate" hreflang=[^>]*>/g) ?? []).join(''),
      );
      count += 1;
      console.log(`prerendered ${v.urlPrefix}/${base}/${article.slug} (lang=${v.htmlLang})`);
    }
  }
  console.log(
    `done: ${count} page(s) across ${published.length} article(s); localized variants require publication lock`,
  );

  // Every member of a translation group must carry the English page's alternate
  // set, read from the HTML actually written. The per-page expansion this
  // replaced was locally correct on each page and inconsistent across the
  // group, which nothing noticed for three weeks (2026-09-25), so the build
  // fails on a mismatch instead.
  const groupMismatches = [];
  for (const [rootSlug, partners] of partnersOfRoot) {
    const root = publishedBySlug.get(rootSlug);
    const rootPath = (prefix) =>
      `${prefix}/${root.kind === 'rules' ? 'rules' : 'blog'}/${root.slug}`;
    const expected = emittedAlternates.get(rootPath(''));
    const members = [
      ...(isArticleTranslationPublished(rootSlug) ? ['/zh-hans', '/zh-hant'].map(rootPath) : []),
      ...partners.map((partner) => {
        const partnerArticle = publishedBySlug.get(partner.slug);
        return `/${partnerArticle.kind === 'rules' ? 'rules' : 'blog'}/${partnerArticle.slug}`;
      }),
    ];
    for (const member of members) {
      if (emittedAlternates.get(member) !== expected)
        groupMismatches.push(`${member} vs ${rootPath('')}`);
    }
  }
  if (groupMismatches.length > 0) {
    throw new Error(`translation group alternates disagree: ${groupMismatches.join('; ')}`);
  }

  // Homepage: bake the static landing shell so crawlers, no-JS clients, and
  // first paint get real content (heading, play panel, article links, footer)
  // instead of the empty SPA shell. index.html already carries the homepage meta;
  // we add a self-referencing canonical and write a separate home.html (the bare
  // index.html stays the empty shell that every other client route falls back to).
  //
  // Once per interface language. The landing reads its locale from the URL the
  // same way the browser does, so the page is baked by pointing the DOM at the
  // URL it will be served from rather than threading a locale through every
  // widget the stage builds; a widget that reads currentLocale() four levels
  // down gets it for free, and a missed one would have baked English into a
  // Chinese page silently. /zh-hans and /zh-hant are the Chinese home pages:
  // before this the path served a directory listing of dist/, and the site had
  // no Chinese URL for the page that matters most to a Chinese search.
  const { loadLandingContent, renderLandingPageForPrerender } =
    await server.ssrLoadModule('/src/landing.ts');
  // The article rows and News load lazily on the client; the bake needs them now.
  await loadLandingContent();
  const { homeStructuredDataScripts } = await server.ssrLoadModule('/src/home-structured-data.ts');
  // The English home keeps the description index.html already carries; the
  // JSON-LD repeats each page's own description rather than a second copy.
  const shellDescription = shell.match(/<meta\s+name="description"\s+content="([^"]*)"/)?.[1];
  if (!shellDescription) throw new Error('shell index.html has no meta description');
  const homeVariants = [
    { path: '/', file: 'home.html', htmlLang: 'en', meta: null },
    {
      path: '/zh-hans',
      file: 'zh-hans-home.html',
      htmlLang: 'zh-Hans',
      meta: {
        title: '中国象棋在线 · 免费对弈与分析 | Mistboard',
        description:
          '免费在线下中国象棋：和真人对弈或挑战电脑，服务器严格执行规则，皮卡鱼在浏览器里帮你分析棋局。还有残局题目、从第一步教起的入门课程，以及揭棋、暗棋等象棋变体。网站免费、开源、无广告，不用注册账号就能直接开始下棋。',
      },
    },
    {
      path: '/zh-hant',
      file: 'zh-hant-home.html',
      htmlLang: 'zh-Hant',
      meta: {
        title: '象棋線上 · 免費對弈與分析 | Mistboard',
        description:
          '免費線上下象棋：和真人對弈或挑戰電腦，伺服器嚴格執行規則，皮卡魚在瀏覽器裡幫你分析棋局。還有殘局題目、從第一步教起的入門課程，以及揭棋、暗棋等象棋變體。網站免費、開源、無廣告，不必註冊帳號就能直接開始下棋。',
      },
    },
  ];
  const homeHreflang = [
    ...homeVariants.map(
      (v) =>
        `<link rel="alternate" hreflang="${v.htmlLang}" href="${host}${v.path === '/' ? '/' : v.path}" />`,
    ),
    `<link rel="alternate" hreflang="x-default" href="${host}/" />`,
  ].join('');
  for (const variant of homeVariants) {
    let homeHtml = await renderPage(`${host}${variant.path}`, () =>
      renderLandingPageForPrerender(shell, variant.htmlLang),
    );
    const url = `${host}${variant.path === '/' ? '/' : variant.path}`;
    if (variant.meta) {
      homeHtml = injectPageMeta(homeHtml, {
        title: variant.meta.title,
        description: variant.meta.description,
        url,
      });
    }
    const homeLd = homeStructuredDataScripts({
      inLanguage: variant.htmlLang,
      url,
      description: variant.meta?.description ?? shellDescription,
    });
    homeHtml = homeHtml.replace(
      '</head>',
      `<link rel="canonical" href="${url}" />${homeHreflang}${homeLd}${landingAssetLinks}</head>`,
    );
    homeHtml = moveEntryScriptsAfterStylesheets(homeHtml);
    await fs.writeFile(resolve(distDir, variant.file), homeHtml, 'utf-8');
    console.log(`prerendered ${variant.path} (${variant.file}, lang=${variant.htmlLang})`);
  }

  // /blog, /zh-hans/blog, /zh-hant/blog: the post index, once per interface
  // language. Authored data only, so the baked DOM is the page a reader gets.
  // Each was in the sitemap while answering with the empty shell, which is
  // worse than not being listed. The DOM points at the URL the page is served
  // from while it bakes, as the homepage does, so a widget that reads
  // currentLocale() itself gets the right language.
  const {
    renderArticlesIndexShellForPrerender,
    articlesIndexPrerenderHead,
    renderRulesIndexShellForPrerender,
    rulesIndexPrerenderHead,
  } = await server.ssrLoadModule('/src/pages-static.ts');
  for (const { v, view } of baseVariants.flatMap((v) =>
    ['mistboard', 'community'].map((view) => ({ v, view })),
  )) {
    const head = articlesIndexPrerenderHead(host, v.lang, view);
    const blogIndexInner = await renderPage(head.url, () =>
      renderArticlesIndexShellForPrerender(v.lang, view),
    );
    if (view === 'community') {
      const problems = crawlerCopyProblems(blogIndexInner);
      if (problems.length) throw new Error(`${head.url}: ${problems.join('; ')}`);
    }
    let blogIndexHtml = shell
      .replace('<html lang="en">', `<html lang="${v.htmlLang}">`)
      .replace(
        '<div id="app"></div>',
        `<div id="app" class="landing-page articles-route">${blogIndexInner}</div>`,
      );
    // Full meta, not a title-only replace: the server returns this file as-is
    // and never runs its own injection, so anything left alone here ships the
    // homepage's copy.
    blogIndexHtml = injectPageMeta(blogIndexHtml, {
      title: head.title,
      description: head.description,
      url: head.url,
    });
    const localeLinks = contentLocaleLinks(v.lang);
    blogIndexHtml = blogIndexHtml.replace(
      '</head>',
      `${head.headLinks}${BLOG_RSS_LINK}${withWidgetPreloads(blogIndexHtml)}${localeLinks}</head>`,
    );
    const routeFile = view === 'community' ? 'blog/community.html' : 'blog.html';
    const file = resolve(distDir, v.langDir ?? '', routeFile);
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, blogIndexHtml, 'utf-8');
    console.log(`prerendered ${head.url} (${routeFile})`);
  }

  // /blog/co-tuong and /blog/xadrez-chines (#1332): every article in one
  // content language, baked once (no interface-locale copies) with the page's
  // own <html lang> and a self-referencing canonical. Listed by the article
  // clock at build time; the client re-renders on mount with its own.
  const { contentLanguageIndexPrerenderHead, renderContentLanguageIndexShellForPrerender } =
    await server.ssrLoadModule('/src/pages-static.ts');
  const { CONTENT_LANGUAGE_INDEX_LIST } = await server.ssrLoadModule(
    '/src/articles/content-language-index.ts',
  );
  for (const index of CONTENT_LANGUAGE_INDEX_LIST) {
    const head = contentLanguageIndexPrerenderHead(host, index);
    const inner = await renderPage(head.url, () =>
      renderContentLanguageIndexShellForPrerender(index.lang),
    );
    // A language with nothing live yet bakes no file: the server answers with
    // the shell (meta and canonical, the client lists what is live), and the
    // sitemap, which lists only baked pages, leaves out an empty list.
    if (/<ul class="articles-index-list"><\/ul>/.test(inner)) {
      console.log(`skipped ${head.url}: no live articles at build time`);
      continue;
    }
    let html = shell
      .replace('<html lang="en">', `<html lang="${head.htmlLang}">`)
      .replace(
        '<div id="app"></div>',
        `<div id="app" class="landing-page articles-route">${inner}</div>`,
      );
    html = injectPageMeta(html, {
      title: head.title,
      description: head.description,
      url: head.url,
    });
    html = html.replace('</head>', `${head.headLinks}${withWidgetPreloads(html)}</head>`);
    const routeFile = `blog/${index.slug}.html`;
    const file = resolve(distDir, routeFile);
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, html, 'utf-8');
    console.log(`prerendered ${head.url} (${routeFile})`);
  }

  // /rules, /zh-hans/rules, /zh-hant/rules: the rules landing, once per
  // interface language, same shape as the blog indexes above. All three were in
  // the sitemap answering with the 4.9KB shell (no canonical, no hreflang, no
  // text) until 2026-10-02. rules.html sits beside the rules/ directory of
  // docs; the server routes /rules before the static handler, so the two never
  // collide.
  for (const v of baseVariants) {
    const head = rulesIndexPrerenderHead(host, v.lang);
    const rulesIndexInner = await renderPage(head.url, () =>
      renderRulesIndexShellForPrerender(v.lang),
    );
    let rulesIndexHtml = shell
      .replace('<html lang="en">', `<html lang="${v.htmlLang}">`)
      .replace(
        '<div id="app"></div>',
        `<div id="app" class="landing-page articles-route rules-route">${rulesIndexInner}</div>`,
      );
    rulesIndexHtml = injectPageMeta(rulesIndexHtml, {
      title: head.title,
      description: head.description,
      url: head.url,
    });
    const localeLinks = contentLocaleLinks(v.lang);
    rulesIndexHtml = rulesIndexHtml.replace(
      '</head>',
      `${head.headLinks}${withWidgetPreloads(rulesIndexHtml)}${localeLinks}</head>`,
    );
    const file = v.langDir
      ? resolve(distDir, v.langDir, 'rules.html')
      : resolve(distDir, 'rules.html');
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, rulesIndexHtml, 'utf-8');
    console.log(`prerendered ${v.urlPrefix}/rules (${v.langDir ? `${v.langDir}/` : ''}rules.html)`);
  }

  // Each live post's card art as one self-contained SVG, read by the server's
  // /thumb/article/<slug>.png route. The feeds link the PNG with a content
  // hash, since the route serves it immutable.
  const thumbs = feedThumbnails(published);
  const thumbDir = resolve(distDir, 'thumb', 'article');
  await fs.mkdir(thumbDir, { recursive: true });
  for (const thumb of thumbs.values()) {
    await fs.writeFile(resolve(thumbDir, `${thumb.slug}.svg`), thumb.svg, 'utf-8');
  }
  console.log(`wrote /thumb/article/*.svg (${thumbs.size} posts)`);
  const listedPosts = blogPosts(articles, builtAt);
  const feedOptions = {
    host,
    blogPosts: listedPosts,
    postForSlug: (slug) => {
      const post = publishedBySlug.get(slug);
      return post?.kind === 'article' ? post : undefined;
    },
    thumbnailUrl: (slug) => {
      const thumb = thumbs.get(slug);
      return thumb ? `${host}${feedThumbnailPath(slug, thumb.version)}` : undefined;
    },
  };

  // blog/feed.xml: the posts as RSS, alongside the announcement feed at
  // /feed.xml. Exactly what /blog lists, newest first: rules docs are
  // reference pages, not posts; drafts and scheduled posts are not public; an
  // unlisted, noindex or translated-only post is served by URL only.
  const blogFeedEntries = listedPosts;
  await fs.mkdir(resolve(distDir, 'blog'), { recursive: true });
  await fs.writeFile(
    resolve(distDir, 'blog', 'feed.xml'),
    renderArticlesRss(blogFeedEntries, feedOptions),
    'utf-8',
  );
  console.log(`wrote /blog/feed.xml (${blogFeedEntries.length} entries)`);

  const table = JSON.parse(
    await fs.readFile(resolve(distDir, '../../../config/prerender-routes.json'), 'utf8'),
  );
  const {
    ANALYSIS_VARIANTS,
    ADMIN_ONLY_ANALYSIS_VARIANT_IDS,
    LOCALIZED_ANALYSIS_VARIANT_IDS,
    UNRELEASED_ANALYSIS_VARIANT_IDS,
  } = await server.ssrLoadModule('/src/analysis-catalog.ts');
  const { EDITOR_VARIANT_IDS, LOCALIZED_EDITOR_VARIANT_IDS } = await server.ssrLoadModule(
    '/src/editor/editor-catalog.ts',
  );
  const { PLAY_PAGE_SLUGS } = await server.ssrLoadModule('@mistboard/game/play-pages');
  const rows = expandPrerenderRoutes(table, {
    // Admin-only and unreleased boards get no baked page: the SPA shell answers
    // them, and their access/flag checks decide what a visitor sees.
    analysis: ANALYSIS_VARIANTS.map(({ id }) => id).filter(
      (id) =>
        !ADMIN_ONLY_ANALYSIS_VARIANT_IDS.includes(id) &&
        !UNRELEASED_ANALYSIS_VARIANT_IDS.includes(id),
    ),
    analysisLocalized: LOCALIZED_ANALYSIS_VARIANT_IDS,
    editor: EDITOR_VARIANT_IDS,
    editorLocalized: LOCALIZED_EDITOR_VARIANT_IDS,
    play: PLAY_PAGE_SLUGS,
  });
  const { newsMonthIds } = await server.ssrLoadModule('/src/news-page.ts');
  const { changelogArchiveMonthIds, formatMonth } =
    await server.ssrLoadModule('/src/changelog-page.ts');
  for (const [base, months] of [
    ['/feed', newsMonthIds()],
    ['/changelog', changelogArchiveMonthIds()],
  ]) {
    const parent = rows.find((row) => row.route === base);
    for (const month of months) {
      const label = formatMonth(month, 'en');
      rows.push({
        ...parent,
        route: `${base}/${month}`,
        file: `${base.slice(1)}-${month}.html`,
        args: [month],
        title: `${base === '/feed' ? 'News' : 'Changelog'}: ${label} | Mistboard`,
        description:
          base === '/feed'
            ? `Mistboard news from ${label}: new variants, articles, features and changes to the site.`
            : `Every change to mistboard.com in ${label}: playing, learning, watching, community, the site, removals and fixes, each linking its commit.`,
        ...(base === '/changelog' ? { fallback: `/changelog#${month}` } : {}),
      });
    }
  }

  // feed.xml: the same archive as RSS 2.0, so the announcements are followable
  // without opening the site. Gated by the same public-surface filter as the
  // page, or the feed would announce variants the site hides.
  const { announcements } = await server.ssrLoadModule('/src/announcements.ts');
  const { rulesHrefPublicSurfaceEnabled } = await server.ssrLoadModule(
    '/src/variant-public-surfaces.ts',
  );
  const feedEntries = announcements(builtAt)
    .filter((entry) => rulesHrefPublicSurfaceEnabled(entry.href))
    .sort((a, b) => b.date.localeCompare(a.date));
  await fs.writeFile(
    resolve(distDir, 'feed.xml'),
    renderNewsRss(feedEntries, feedOptions),
    'utf-8',
  );
  console.log(`wrote /feed.xml (${feedEntries.length} entries)`);

  const { t } = await server.ssrLoadModule('/src/i18n/catalog.ts');
  const { variantDisplayLabel } = await server.ssrLoadModule('/src/game-display.ts');
  const { buildOpenApiDocument } = await server.ssrLoadModule(
    resolve(distDir, '../../server/src/openapi.ts'),
  );
  const routeMappings = homeVariants.map(({ path, file }) => ({ route: path, file }));
  for (const row of prerenderBakeRows(rows)) {
    const { inner, head, modules } = await renderPage(`${host}${row.route}`, async () => {
      const module = await server.ssrLoadModule(`/${row.module}`);
      const args =
        row.args ??
        (row.openapi
          ? [row.locale, buildOpenApiDocument(host)]
          : row.variant
            ? [row.locale, row.variant]
            : row.existing && row.locales.length === 1 && row.route !== '/patron' && !row.headExport
              ? []
              : row.country
                ? [row.locale, row.country]
                : [row.locale]);
      const inner = await module[row.export](...args);
      if (!row.existing || row.route.endsWith('/learn/xiangqi')) {
        const problems = crawlerCopyProblems(inner);
        if (problems.length) throw new Error(`${row.route}: ${problems.join('; ')}`);
      }
      const params =
        row.variant && !row.headExport ? { variant: variantDisplayLabel(row.variant) } : {};
      const head = row.headExport
        ? await module[row.headExport](host, row.locale, row.variant)
        : {
            title:
              row.metaByLocale?.[row.locale]?.title ??
              row.title ??
              `${t(row.titleKey, params, row.locale)} | Mistboard`,
            description:
              row.metaByLocale?.[row.locale]?.description ??
              row.description ??
              t(row.descriptionKey, params, row.locale),
            url: `${host}${row.route}`,
          };
      return {
        inner,
        head,
        modules: row.modulesExport ? module[row.modulesExport](row.variant) : [],
      };
    });
    // Modules named by the page itself must be real chunks: a renamed file
    // would otherwise bake the page unstyled and say nothing.
    const moduleKeys = modules.map((id) => {
      const key = moduleChunkKey(manifest, id);
      if (!key) throw new Error(`${row.route}: ${id} is not in the build`);
      return key;
    });
    let html = shell
      .replace('<html lang="en">', `<html lang="${row.locale}">`)
      .replace(
        '<div id="app"></div>',
        `<div id="app"${row.classes ? ` class="${row.classes}"` : ''}>${inner}</div>`,
      );
    html = injectPageMeta(html, head);
    let assets = '';
    for (const entry of [row.module, ...(row.assets ?? []), ...moduleKeys]) {
      assets += routeAssetLinks(manifest, entry, shell + assets);
    }
    const alternates = prerenderAlternateLinks(row, host);
    html = html.replace(
      '</head>',
      `${head.headLinks ?? `<link rel="canonical" href="${head.url}">${alternates}`}${assets}${localePreloadLinks[row.locale] ?? ''}</head>`,
    );
    const file = resolve(distDir, row.file);
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, html, 'utf8');
    for (const alias of row.aliasFiles ?? [])
      await fs.writeFile(resolve(distDir, alias), html, 'utf8');
  }
  // The server consumes exactly the concrete routes written above.
  await fs.writeFile(
    resolve(distDir, 'prerender-routes.json'),
    `${JSON.stringify(prerenderRouteManifest(rows, routeMappings), null, 2)}\n`,
  );

  const alternateProblems = await prerenderAlternateProblems(distDir, host);
  if (alternateProblems.length) {
    throw new Error(
      `prerendered pages advertise missing files:\n  ${alternateProblems.join('\n  ')}`,
    );
  }

  // Every baked page must link the stylesheets that style its markup, or it
  // paints unstyled until a lazy chunk brings them (the /rules flash, 10-16).
  // Fix a miss by linking the chunk that renders the page (dynamicChunkAssetLinks
  // above) or by importing the CSS from the module that emits the class.
  const cssCheck = await prerenderedCssMisses(distDir);
  if (cssCheck.lines.length) {
    throw new Error(
      `prerendered pages missing stylesheets that style their markup:\n  ${cssCheck.lines.join('\n  ')}`,
    );
  }
  console.log(`css check: ${cssCheck.pages} baked pages link every stylesheet that styles them`);

  // Googlebot fetches every preloaded script to render a page (#1352). A miss
  // means a module came back into the articles chunk's static graph: import it
  // where it is used, lazily, as articles.ts does the widgets.
  const preloadCheck = await prerenderedPreloadMisses(distDir);
  if (preloadCheck.lines.length) {
    throw new Error(
      `prerendered content pages over the preload budget:\n  ${preloadCheck.lines.join('\n  ')}`,
    );
  }
  console.log(`preload check: ${preloadCheck.pages} content pages within the preload budget`);
  const { SITEMAP_STATIC_ROUTES, sitemapContract, localeAlternates } = await server.ssrLoadModule(
    resolve(__dirname, '../../server/src/sitemap-content.ts'),
  );
  const trackedGaps = SITEMAP_STATIC_ROUTES.filter((path) => sitemapContract(path)?.knownGap).map(
    (path) => ({
      path,
      alternates: sitemapContract(path).hreflang.length
        ? localeAlternates(path.replace(/^\/zh-han[st](?=\/|$)/, '') || '/')
        : [],
    }),
  );
  await writePrerenderSitemap(distDir, host, resolve(__dirname, '../../..'), trackedGaps);
} catch (err) {
  console.error('prerender failed:', err);
  process.exitCode = 1;
} finally {
  await win.happyDOM.close();
  await server.close();
}
