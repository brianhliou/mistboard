import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RoomTimeControl, VariantId } from '@mistboard/game';
import serveHandler from 'serve-handler';
import { articleIsRetired } from './article-meta.js';
import { serveArticleThumbnail } from './article-thumb.js';
import { ffqBanqiHttpTarget, guardFFQBanqiHttpRead } from './ffq-banqi-http.js';
import { guardGoHttpRead } from './go-http.js';
import { homeCacheControl, homeCachePolicy } from './home-edge-cache.js';
import { type HttpApiContext, handleApiRequest } from './http-api.js';
import { INDEXNOW_KEY, isIndexNowKeyRequest } from './indexnow.js';
import { httpRoutePattern, logger } from './obs.js';
import { serveBroadcastBoardOgImage } from './og-broadcast.js';
import { isCardAspect } from './og-card-board.js';
import { serveCorrespondenceOgImage } from './og-correspondence.js';
import { serveAnyGameOgImage } from './og-game-tenant.js';
import { isArticleOgLang, serveArticleOgImage, serveStudyOgImage } from './og-image.js';
import { servePlayerOgImage } from './og-player.js';
import { servePositionOgImage } from './og-position.js';
import { serveRivalryOgImage } from './og-rivalry.js';
import * as persistence from './persistence.js';
import { type PrerenderRoute, readPrerenderRoutes } from './prerender-routes.js';
import { RequestBodyTooLargeError } from './routes/lib.js';
import { isSecurityTxtRequest, securityTxt } from './security-txt.js';
import type { DrainController } from './server-drain.js';
import {
  clientIpForRateLimit,
  gamesSearchQueryRedirect,
  isClientRoute,
  isEmbedRoute,
  isReviewShellRoute,
  legacyPageRedirect,
  localePuzzlesRedirect,
  withRequestQuery,
} from './server-policy.js';
import {
  ARTICLE_META,
  CONTENT_LANGUAGE_INDEX_META,
  serveArticlePage,
  serveArticlesIndexPage,
  serveContentLanguageIndexPage,
  serveGamePage,
  serveGoneShell,
  serveNotFoundShell,
  servePrerenderedPage,
  serveRulesIndexPage,
  serveSitemap,
  serveSitemapIndex,
  serveSpaShellWithRoutePreloads,
  serveStudyPage,
  sitemapSectionFromPath,
} from './server-static-pages.js';
import type { LobbyTicket, Room } from './server-types.js';
import { UnreplayableTenantGameError } from './variant-tenant/replay-guard.js';
import { viewerCountryCookie, viewerCountryFromRequest } from './viewer-country.js';
import { xShortLinkRedirect } from './x-short-links.js';
import { broadcastViewers } from './xiangqi-broadcast-viewers.js';

export type PersistenceHealthEntry = {
  at: number;
  roomId: string;
  eventType: string;
};

export type CrawlerPageSources = Pick<
  Parameters<typeof serveSpaShellWithRoutePreloads>[0],
  | 'playerPage'
  | 'broadcastPage'
  | 'gameMeta'
  | 'puzzle'
  | 'listPublicStudies'
  | 'profile'
  | 'historicalGame'
  | 'bot'
  | 'dataPages'
  | 'practiceStudies'
  | 'routeBody'
> & {
  getStudy?: Parameters<typeof serveStudyPage>[0]['getStudy'];
};

type ServerHttpHandlerOptions = {
  /** In-process fixture injection; never set from HTTP or environment input. */
  crawlerSources?: CrawlerPageSources;
  rooms: Map<string, Room>;
  lobbyTickets: Map<string, LobbyTicket>;
  lobbyQueue: LobbyTicket[];
  databaseRequired: boolean;
  persistenceErrors: PersistenceHealthEntry[];
  pveBuiltinEngineClientId: string;
  annotationsFile: string;
  liveClockInitialMs: number;
  liveClockIncrementMs: number;
  staticDir: string;
  publicHost: string;
  drainController: DrainController;
  createRoom(
    mode: 'pvp' | 'pve',
    variant: VariantId,
    engineId: string,
    timeControl?: RoomTimeControl,
    rated?: boolean,
    options?: {
      randomSeating?: boolean;
      lobbyMatch?: boolean;
      engineColor?: 'white' | 'black';
      engineReservationId?: string;
      creatorPreference?: 'white' | 'black';
      region?: string;
    },
  ): Promise<Room>;
  reserveLiveEngineSeat(engineId: string, color: 'white' | 'black'): Promise<string | null>;
  releaseLiveEngineReservation(reservationId: string, reason: string): void;
  abandonRoom(
    roomId: string,
    seatToken: string,
  ): Promise<
    { ok: true } | { ok: false; error: 'not_found' | 'unauthorized' | 'already_terminal' }
  >;
  inMemoryGameSummary(roomId: string): persistence.RecentEveGameRecord | null;
};

export function createHttpRequestHandler(options: ServerHttpHandlerOptions) {
  const dispatch = createHttpRequestDispatcher(options);
  return function handleHttpRequest(request: IncomingMessage, response: ServerResponse): void {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      // Validate encoding before any route can decode a component. Keep the
      // original path for dispatch so encoded separators retain their meaning.
      decodeURIComponent(url.pathname);
      // The API dispatcher owns its own boundary, including direct callers.
      // Pages, OG images and embeds must be checked before static/meta loading.
      if (url.pathname.startsWith('/api/') || !ffqBanqiHttpTarget(url)) {
        dispatch(request, response);
        return;
      }
      void guardFFQBanqiHttpRead(options, request, response, url)
        .then(async (handled) => {
          if (handled || (await guardGoHttpRead(options, request, response, url))) return;
          dispatch(request, response);
        })
        .catch((err) => answerHttpFailure(response, request.url ?? '/', err));
    } catch (err) {
      // Node invokes this callback directly. A synchronous route failure must
      // never escape into the process, including failures before a promise exists.
      answerHttpFailure(response, request.url ?? '/', err);
    }
  };
}

function answerHttpFailure(response: ServerResponse, url: string, err: unknown): void {
  if (response.writableEnded || response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  if (
    err instanceof URIError ||
    (err instanceof TypeError && 'code' in err && err.code === 'ERR_INVALID_URL')
  ) {
    response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Bad request');
    return;
  }
  answerApiFailure(
    response,
    url,
    err instanceof Error ? err : new Error('Unknown request failure'),
  );
}

function createHttpRequestDispatcher(options: ServerHttpHandlerOptions) {
  const prerenderRoutes = readPrerenderRoutes(options.staticDir);
  return function handleHttpRequest(request: IncomingMessage, response: ServerResponse): void {
    const url = request.url ?? '/';
    const pathname = url.split('?', 1)[0] ?? '/';
    // The raw '?...' part of the target, or ''. Every redirect below carries it.
    const search = url.slice(pathname.length);

    // Hardening headers on every response, embeds included (#290). nosniff only
    // bites a script or stylesheet served under a non-matching type, which
    // serve-handler's extension map never produces. The referrer policy is the
    // browsers' own default, sent explicitly so no UA falls back to leaking full
    // URLs (study ids, room ids) to outbound links.
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    // Framing policy. Every route on this site was frameable by anyone, which
    // is a clickjacking surface on every authenticated page: a hostile site
    // could overlay /account/settings or a challenge accept and harvest the
    // click. Same-origin is the default because the postgame sheet frames
    // /room/:id and the review URLs from our own pages.
    //
    // /embed/study/:studyId/:chapterId is the deliberate exception: it exists
    // to be rendered in someone else's page, so it opts out of both headers
    // rather than being locked down and then quietly failing to embed.
    //
    // Both headers on purpose: frame-ancestors is the one modern browsers
    // honour, X-Frame-Options is what older ones and some scanners read. The
    // pair only disagrees where the older one has no ancestor list to express,
    // which is why the allow case sends neither rather than a wildcard XFO
    // (there is no such value; UAs treat a malformed XFO as DENY).
    if (!isEmbedRoute(pathname)) {
      response.setHeader('X-Frame-Options', 'SAMEORIGIN');
      response.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    } else {
      // Widgets are alternate presentations, not search landing pages. Keep
      // them crawlable so engines can observe this policy on existing URLs.
      response.setHeader('X-Robots-Tag', 'noindex, follow');
      // An embed shell lives in OTHER PEOPLE'S pages, and the static fallback
      // that serves it sets no Cache-Control and no ETag: only Last-Modified.
      // Chrome then applies heuristic freshness, roughly a tenth of the
      // Last-Modified age, and replays the response with no revalidation.
      //
      // That turns any momentarily-bad shell into a lasting one. On 2026-09-02
      // /embed/puzzle joined the allowlist above fourteen minutes before the
      // deploy carrying it went live; embedders who framed it inside that
      // window kept being handed the framing-blocked response back from disk
      // long after the fix shipped, through ordinary reloads. The same shape
      // applies to a shell pointing at chunk hashes a later deploy replaced.
      //
      // no-cache is "revalidate", not "do not store": the browser still keeps
      // it and still takes a 304, it just may not replay it unasked.
      response.setHeader('Cache-Control', 'no-cache');
    }

    // The client allowlist trims slashes, but page metadata and article/study
    // handlers match exact paths. Redirect first so /rules/banqi/ cannot fall
    // through to an indexable homepage shell with no canonical. Keep the query
    // intact for shared positions, filters and campaign attribution.
    const cleanPath = pathname.replace(/\/+$/, '') || '/';
    if (
      pathname !== cleanPath &&
      !pathname.startsWith('//') &&
      (isClientRoute(cleanPath) ||
        prerenderRoutes.has(cleanPath) ||
        /^(?:\/zh-han[st])?\/articles\/[^/]+$/.test(cleanPath)) &&
      (request.method === 'GET' || request.method === 'HEAD') &&
      !cleanPath.slice(cleanPath.lastIndexOf('/') + 1).includes('.')
    ) {
      response.writeHead(301, { location: `${cleanPath}${url.slice(pathname.length)}` });
      response.end();
      return;
    }

    // The postgame review shell mounts an in-browser analysis engine that runs
    // WASM threads, which need SharedArrayBuffer and therefore cross-origin
    // isolation. Send COOP/COEP on exactly the review document routes (set here,
    // before the various index.html handlers below, which only writeHead a
    // content-type and so preserve these), leaving the rest of the site
    // (patron's Stripe redirect, etc.) non-isolated. See
    // docs-private/analysis-board-track.md.
    //
    // COEP is require-corp, for every browser (#276). It was credentialless
    // until 2026-10-14, and WebKit does not implement credentialless: it ignores
    // the header, so every iPhone/iPad browser and desktop Safari stayed
    // un-isolated and could never start the engine. require-corp isolates all
    // three engines. It is one policy rather than a WebKit-only one on purpose:
    // the SPA keeps this COEP across pushState navigations, so a cross-origin
    // no-cors subresource anywhere on the site is blocked unless it sends CORP,
    // and with one policy that breakage shows up in Chrome during development
    // instead of only on the phones nobody tests on. The cross-origin loads the
    // site makes all pass: posthog-js loads its extras with crossorigin=anonymous
    // (us-assets answers ACAO *), and the Cloudflare beacon and YouTube
    // thumbnails send CORP: cross-origin. server-http.test.ts pins the header.
    if (isReviewShellRoute(pathname)) {
      response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    }

    // Ceval engines run as dedicated workers (Fairy-Stockfish additionally as
    // emscripten pthreads). A dedicated worker only becomes cross-origin
    // isolated (and can accept the SharedArrayBuffer memory the main thread
    // hands it) when its OWN script response carries COEP; the document's
    // header does not extend to it, so the worker spawns
    // un-isolated and dies (pthreads: an opaque "pthread sent an error";
    // Chrome on COEP documents: ERR_BLOCKED_BY_RESPONSE before the script
    // runs). Serve ALL vendored engine assets (/engine/<pkg>/<file>) with
    // their own COEP + CORP so the workers isolate; matching on the deeper
    // segment keeps the /engine/:id admin document non-isolated. Scoping this
    // to one engine dir is how misty-* shipped broken in prod on 2026-07-15.
    // (Vite sets these on every dev response, which is why this class only
    // ever breaks in prod.) setHeader survives the static serve-handler's
    // writeHead merge, same as the review-document headers above.
    if (isIsolatedEngineAssetPath(pathname)) {
      response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      // These files are immutable by construction: every reference carries a
      // ?v= built from the engine commit, the net's date and the toolchain, so
      // a new build is a new URL rather than a new body at the old one. Without
      // this header nothing downstream knows that, and Pikafish's 51 MB net was
      // re-fetched from the origin on every visit -- no browser cache, and
      // cf-cache-status DYNAMIC, since Cloudflare caches an unknown extension
      // like .nnue only when told to. The browser half is fixed here; the edge
      // half needs a Cloudflare cache rule on /engine/*.
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }

    // Vite's build output (/assets/<name>-<hash>.<ext>) names every file by its
    // content, so a changed file is a new URL. With no Cache-Control the edge
    // applied its 4h default and browsers revalidated each chunk on every
    // visit, a round trip per file through a possibly distant edge. Only a
    // successful response is marked: a 404 for a chunk asked of an instance
    // that does not have it yet (a deploy swap) must not be pinned for a year.
    // HTML, feeds and the sitemap keep their own (absent) headers.
    if (isHashedBuildAssetPath(pathname)) {
      setHeaderOnSuccess(response, 'Cache-Control', 'public, max-age=31536000, immutable');
    }

    // Piece art the client asks for with a ?v= (jungle-art.ts PIECES_VERSION,
    // the xiangqi sets' own versions) is versioned the same way: new art is a
    // bumped ?v=, so a new URL. Without a header each visit revalidated all
    // sixteen Jungle animals, one round trip each (#1295). Zodiac flair art
    // (/flair/, flair.ts zodiacFlairSrc) is asked for the same way (#1429). A
    // bare URL keeps the edge default, since nothing promises its body is fixed.
    if (isVersionedArtAssetUrl(url)) {
      setHeaderOnSuccess(response, 'Cache-Control', 'public, max-age=31536000, immutable');
    }

    // Page navigations carry the viewer's country (Cloudflare's CF-IPCountry)
    // to the client as a readable cookie, so the nav can skip links that are
    // dead ends there (Discord in mainland China). setHeader survives the
    // later writeHead merges, like the headers above; nothing else sets a
    // cookie on a page navigation. A logged-out home is the exception: the
    // edge caches it for everyone, so it sets no cookie and the page fetches
    // /api/viewer-country instead (home-edge-cache.ts, #1336).
    const homeCache = homeCachePolicy(request, pathname);
    if (isPageNavigationRequest(request, pathname) && homeCache !== 'edge') {
      const country = viewerCountryFromRequest(request);
      if (country) response.setHeader('set-cookie', viewerCountryCookie(country));
    }

    if (url === '/health') {
      void handleHealthRequest(options, response);
      return;
    }

    // Count the creates a drain turns away. Every create route answers 503
    // server_draining while draining, so the status is the signal and no route
    // has to remember to report itself.
    // Every POST is tracked so the shutdown can let a create already past its
    // gate land its room before the pause walk (#1301).
    // (Optional call: handler tests pass a partial controller.)
    if (request.method === 'POST') options.drainController.trackRequest?.(response);
    if (request.method === 'POST' && options.drainController.isDraining()) {
      response.once('finish', () => {
        if (response.statusCode === 503) {
          options.drainController.noteRefusedCreate(pathname, clientIpForRateLimit(request));
        }
      });
    }

    if (pathname === '/admin/drain' || pathname === '/admin/drain/cancel') {
      void options.drainController.handleRequest(request, response, pathname).catch((err) => {
        logHttpRouteFailure(url, err, '500', 'drain_handler_failure');
        if (!response.headersSent) {
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: 'internal_error' }));
        }
      });
      return;
    }

    if (url.startsWith('/api/')) {
      // Crawlers fetch the API while rendering client pages, so robots.txt
      // must not block it; the header keeps the JSON itself out of the index.
      response.setHeader('x-robots-tag', 'noindex');
      void handleApiRequest(buildApiContext(options), request, response).catch((err) =>
        answerApiFailure(response, url, err),
      );
      return;
    }

    // /og/position/:variant.png?fen=… — the card for a shared analysis or
    // editor position. Needs no persistence: the position is in the query.
    const positionOgMatch = pathname.match(/^\/og\/position\/([a-z0-9-]+)\.png$/);
    if (positionOgMatch) {
      const fen = new URLSearchParams(url.slice(pathname.length)).get('fen');
      void servePositionOgImage({
        variant: positionOgMatch[1]!,
        fen,
        response,
        renderKey: clientIpForRateLimit(request),
        staticDir: options.staticDir,
      }).catch((err: Error) => {
        console.warn('position og render failed', err.message);
        if (!response.headersSent) {
          response.writeHead(302, { location: '/og-image.png' });
          response.end();
        }
      });
      return;
    }

    // /og/correspondence.png: the house correspondence offer's card (#1357).
    // Needs no persistence: the host photo and the offer are fixed.
    if (pathname === '/og/correspondence.png') {
      void serveCorrespondenceOgImage(response, options.staticDir).catch((err: Error) => {
        console.warn('correspondence og render failed', err.message);
        if (!response.headersSent) {
          response.writeHead(302, { location: '/og-image.png' });
          response.end();
        }
      });
      return;
    }

    // /og/game/:id.png — the per-game card. A tenant room id (jq_, xq_, …)
    // draws the variant's position card; anything else is the fog chess card.
    const ogImageMatch = pathname.match(/^\/og\/game\/([^/]+)\.png$/);
    if (ogImageMatch && persistence.isInitialized()) {
      const roomId = decodeURIComponent(ogImageMatch[1]!);
      const lang = new URLSearchParams(search).get('lang');
      void serveAnyGameOgImage(roomId, response, options.staticDir, lang).catch((err) => {
        console.warn('og image render failed', (err as Error).message);
        if (!response.headersSent) {
          response.writeHead(302, { location: '/og-image.png' });
          response.end();
        }
      });
      return;
    }

    // /og/broadcast/board/:id.png: a broadcast game's card (#454).
    const broadcastOgMatch = pathname.match(/^\/og\/broadcast\/board\/([^/]+)\.png$/);
    if (broadcastOgMatch && persistence.isInitialized()) {
      void serveBroadcastBoardOgImage(
        decodeURIComponent(broadcastOgMatch[1]!),
        response,
        options.staticDir,
      ).catch((err: Error) => {
        console.warn('broadcast og render failed', err.message);
        if (!response.headersSent) {
          response.writeHead(302, { location: '/og-image.png' });
          response.end();
        }
      });
      return;
    }

    // /og/rivalry/:a/:b.png: the rivalry page's card (#1428), the public score.
    const rivalryOgMatch = pathname.match(/^\/og\/rivalry\/([^/]+)\/([^/]+)\.png$/);
    if (rivalryOgMatch && persistence.isInitialized()) {
      let handles: [string, string] | null = null;
      try {
        handles = [decodeURIComponent(rivalryOgMatch[1]!), decodeURIComponent(rivalryOgMatch[2]!)];
      } catch {
        handles = null;
      }
      if (!handles) {
        response.writeHead(302, { location: '/og-image.png' });
        response.end();
        return;
      }
      void serveRivalryOgImage(handles[0], handles[1], response, options.staticDir).catch(
        (err: Error) => {
          console.warn('rivalry og render failed', err.message);
          if (!response.headersSent) {
            response.writeHead(302, { location: '/og-image.png' });
            response.end();
          }
        },
      );
      return;
    }

    // /og/player/:slug.png: a player page's card (#458).
    const playerOgMatch = pathname.match(/^\/og\/player\/([^/]+)\.png$/);
    if (playerOgMatch && persistence.isInitialized()) {
      let slug: string | null = null;
      try {
        slug = decodeURIComponent(playerOgMatch[1]!);
      } catch {
        slug = null;
      }
      if (!slug) {
        response.writeHead(302, { location: '/og-image.png' });
        response.end();
        return;
      }
      void servePlayerOgImage(slug, response, options.staticDir).catch((err: Error) => {
        console.warn('player og render failed', err.message);
        if (!response.headersSent) {
          response.writeHead(302, { location: '/og-image.png' });
          response.end();
        }
      });
      return;
    }

    // /og/study/:studyId.png and /og/study/:studyId/:chapterId.png. The chapter
    // form is what makes a shared composition preview as its own diagram; the
    // study form falls back to its first chapter.
    const studyOgMatch = pathname.match(/^\/og\/study\/([^/]+?)(?:\/([^/]+?))?\.png$/);
    if (studyOgMatch && persistence.isInitialized()) {
      void serveStudyOgImage({
        studyId: decodeURIComponent(studyOgMatch[1]!),
        chapterId: studyOgMatch[2] ? decodeURIComponent(studyOgMatch[2]) : undefined,
        response,
        staticDir: options.staticDir,
      }).catch((err: Error) => {
        console.warn('study og render failed', err.message);
        if (!response.headersSent) {
          response.writeHead(302, { location: '/og-image.png' });
          response.end();
        }
      });
      return;
    }

    // /thumb/article/:slug.png: a blog post's card art at 16:10, linked from the
    // feeds' <media:content> (article-thumb.ts). The ?v= is a cache buster only.
    const articleThumbMatch = pathname.match(/^\/thumb\/article\/([^/]+)\.png$/);
    if (articleThumbMatch) {
      void serveArticleThumbnail({
        slug: articleThumbMatch[1]!,
        response,
        staticDir: options.staticDir,
      }).catch((err: Error) => {
        console.warn('article thumbnail render failed', err.message);
        if (!response.headersSent) {
          response.writeHead(302, { location: '/og-image.png' });
          response.end();
        }
      });
      return;
    }

    const articleOgMatch = pathname.match(/^\/og\/article\/([^/]+)\.png$/);
    if (articleOgMatch) {
      const slug = decodeURIComponent(articleOgMatch[1]!);
      const meta = ARTICLE_META[slug];
      // ?aspect=16x9|4x3|1x1 asks for the JSON-LD shapes; anything else is a
      // 400, never quietly the wide card under a URL that promised a square.
      // ?lang=zh-hans|zh-hant asks for a zh page's card (hanzi pieces, the
      // page's zh title); English is the absent parameter, so anything else is
      // a 400 too, never quietly mapped to the nearest language.
      const query = new URLSearchParams(url.slice(pathname.length));
      const aspectParam = query.get('aspect');
      if (aspectParam !== null && !isCardAspect(aspectParam)) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('aspect must be 16x9, 4x3 or 1x1');
        return;
      }
      const langParam = query.get('lang');
      if (langParam !== null && !isArticleOgLang(langParam)) {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('lang must be zh-hans or zh-hant');
        return;
      }
      const aspect = aspectParam ?? undefined;
      const lang = langParam ?? undefined;
      if ((aspect || lang) && !meta) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        response.end('no such article');
        return;
      }
      if (meta) {
        void serveArticleOgImage({
          slug,
          title: meta.title,
          kind: meta.kind,
          response,
          staticDir: options.staticDir,
          ...(aspect ? { aspect } : {}),
          ...(lang ? { lang } : {}),
          ...(meta.zhTitles ? { zhTitles: meta.zhTitles } : {}),
        }).catch((err: Error) => {
          logHttpRouteFailure(url, err, aspect || lang ? '500' : 'fallback');
          if (!response.headersSent) {
            // An aspect or zh URL must not answer with the wide site card.
            if (aspect || lang) {
              response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
              response.end('render failed');
            } else {
              response.writeHead(302, { location: '/og-image.png' });
              response.end();
            }
          }
        });
      } else {
        response.writeHead(302, { location: '/og-image.png' });
        response.end();
      }
      return;
    }

    if (pathname === '/robots.txt') {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(robotsTxt(options.publicHost));
      return;
    }

    if (isSecurityTxtRequest(pathname)) {
      response.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'public, max-age=86400',
      });
      response.end(securityTxt(options.publicHost));
      return;
    }

    // IndexNow ownership proof; see indexnow.ts.
    if (isIndexNowKeyRequest(pathname)) {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(INDEXNOW_KEY);
      return;
    }

    if (pathname === '/sitemap.xml') {
      serveSitemapIndex({ response, publicHost: options.publicHost });
      return;
    }

    const sitemapSection = sitemapSectionFromPath(pathname);
    if (sitemapSection) {
      void serveSitemap({
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
        section: sitemapSection,
      }).catch((err) => {
        logHttpRouteFailure(url, err, '500');
        // A failure after the head went out cannot change the status; a second
        // writeHead would throw from inside this catch.
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      return;
    }

    const gameRouteMatch = pathname.match(/^\/game\/([^/]+)$/);
    if (gameRouteMatch && persistence.isInitialized()) {
      const roomId = decodeURIComponent(gameRouteMatch[1]!);
      void serveGamePage({
        roomId,
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    // /study/:id and /study/:id/:chapterId mirror /game/:id: a public study
    // bakes its own title/meta AND a server-rendered body into the shell
    // (crawlers + link previews); unlisted/private serve the plain shell.
    // Locale-prefixed forms get the same treatment. A chapter permalink is
    // resolved to that chapter so it carries its own title and prose rather
    // than repeating the study's on every one of its chapters.
    const studyRouteMatch = pathname.match(
      /^(?:\/(zh-hans|zh-hant))?\/study\/([^/]+)(?:\/([^/]+))?$/,
    );
    if (studyRouteMatch && (persistence.isInitialized() || options.crawlerSources?.getStudy)) {
      const studyId = decodeURIComponent(studyRouteMatch[2]!);
      const localeSlug = studyRouteMatch[1] ?? 'en';
      const chapterId = studyRouteMatch[3] ? decodeURIComponent(studyRouteMatch[3]) : undefined;
      void serveStudyPage({
        getStudy: options.crawlerSources?.getStudy,
        studyId,
        chapterId,
        localeSlug: localeSlug as 'en' | 'zh-hans' | 'zh-hant',
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    // The blog's RSS feed, written to dist/blog/feed.xml by the prerender. It
    // has to be claimed here because 'feed.xml' otherwise matches the
    // /blog/:slug article route below, which would answer a feed reader with
    // the SPA shell at 200 rather than 404ing.
    if (pathname === '/blog/feed.xml') {
      request.url = '/blog/feed.xml';
      void serveHandler(request, response, { public: options.staticDir });
      return;
    }

    // The community-posts view is a reserved blog index path, so it must win
    // over the generic /blog/:slug article route below.
    const blogIndexMatch = pathname.match(/^(?:\/(zh-hans|zh-hant))?\/blog(?:\/(community))?\/?$/);
    if (blogIndexMatch) {
      void serveArticlesIndexPage({
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
        langPrefix: blogIndexMatch[1],
        view: blogIndexMatch[2] === 'community' ? 'community' : 'mistboard',
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    // Each content language's list page (#1332) is a reserved blog path too,
    // unprefixed only: a /zh-hans/blog/co-tuong falls to the article route
    // below, which has no such article.
    const contentLanguageIndexMatch = pathname.match(/^\/blog\/([^/]+?)\/?$/);
    if (
      contentLanguageIndexMatch &&
      Object.hasOwn(CONTENT_LANGUAGE_INDEX_META, contentLanguageIndexMatch[1]!)
    ) {
      void serveContentLanguageIndexPage({
        slug: contentLanguageIndexMatch[1]!,
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    const blogRouteMatch = pathname.match(/^(?:\/(zh-hans|zh-hant))?\/blog\/([^/]+)$/);
    if (blogRouteMatch) {
      const langPrefix = blogRouteMatch[1];
      const slug = decodeURIComponent(blogRouteMatch[2]!);
      void serveArticlePage({
        slug,
        base: 'blog',
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
        langPrefix,
        search,
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    // Legacy /articles/<slug> (the blog surface was renamed to /blog): the
    // 'articles' base is never canonical, so serveArticlePage 301s every hit to
    // the slug's /blog (or /rules) home, preserving any language prefix.
    const legacyArticleRouteMatch = pathname.match(/^(?:\/(zh-hans|zh-hant))?\/articles\/([^/]+)$/);
    if (legacyArticleRouteMatch) {
      const langPrefix = legacyArticleRouteMatch[1];
      const slug = decodeURIComponent(legacyArticleRouteMatch[2]!);
      void serveArticlePage({
        slug,
        base: 'articles',
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
        langPrefix,
        search,
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    // Rules docs are canonical under /rules/<slug>; same renderer as articles,
    // with serveArticlePage 301ing any base/slug mismatch to the canonical path.
    const rulesArticleRouteMatch = pathname.match(/^(?:\/(zh-hans|zh-hant))?\/rules\/([^/]+)$/);
    if (rulesArticleRouteMatch) {
      const langPrefix = rulesArticleRouteMatch[1];
      const slug = decodeURIComponent(rulesArticleRouteMatch[2]!);
      if (articleIsRetired(slug)) {
        void serveGoneShell({ response, staticDir: options.staticDir }).catch((err) => {
          logHttpRouteFailure(url, err, 'fallback');
          request.url = '/';
          void serveHandler(request, response, { public: options.staticDir });
        });
        return;
      }
      void serveArticlePage({
        slug,
        base: 'rules',
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
        langPrefix,
        search,
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    // Short links for X and Facebook posts and the YouTube address (x-short-links.ts): a 302 so a slug can be
    // repointed, and no-store so neither the edge nor a browser pins the hop.
    const xShortLinkTarget = xShortLinkRedirect(pathname);
    if (xShortLinkTarget) {
      response.writeHead(302, { location: xShortLinkTarget, 'cache-control': 'no-store' });
      response.end();
      return;
    }

    // Renamed page routes (see legacyPageRedirect): one permanent hop to the
    // canonical path so published links and crawler-cached URLs do not 404.
    // The games database's old filter links (/games?player=...) hop to
    // /games/search with their query; a bare /games is the current-games page.
    // The first two build their own query; the plain renames carry the
    // request's query through withRequestQuery.
    const legacyRename = legacyPageRedirect(pathname);
    const legacyPageTarget =
      gamesSearchQueryRedirect(pathname, search) ??
      localePuzzlesRedirect(pathname, search) ??
      (legacyRename ? withRequestQuery(legacyRename, search) : null);
    if (legacyPageTarget) {
      response.writeHead(301, { location: legacyPageTarget });
      response.end();
      return;
    }

    // Legacy /articles index (renamed to /blog): permanent redirect, preserving
    // any language prefix and the query.
    const legacyArticlesIndexMatch = pathname.match(/^(?:\/(zh-hans|zh-hant))?\/articles\/?$/);
    if (legacyArticlesIndexMatch) {
      const langPrefix = legacyArticlesIndexMatch[1];
      response.writeHead(301, {
        location: withRequestQuery(`${langPrefix ? `/${langPrefix}` : ''}/blog`, search),
      });
      response.end();
      return;
    }

    const rulesIndexMatch = pathname.match(/^(?:\/(zh-hans|zh-hant))?\/rules\/?$/);
    if (rulesIndexMatch) {
      void serveRulesIndexPage({
        response,
        publicHost: options.publicHost,
        staticDir: options.staticDir,
        langPrefix: rulesIndexMatch[1],
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        request.url = '/';
        void serveHandler(request, response, { public: options.staticDir });
      });
      return;
    }

    // Older/incomplete builds have no route manifest. Keep their homepage
    // reachable: '/' is intentionally outside the client-route allowlist.
    const prerender: PrerenderRoute | undefined =
      prerenderRoutes.get(pathname.replace(/\/+$/, '') || '/') ??
      (pathname === '/' ? { route: '/', file: 'home.html' } : undefined);
    // Position/filter queries retain the existing request-specific share meta.
    if (prerender && !(prerender.kind === 'tool' && url.includes('?'))) {
      // The homes' edge (or, signed in, private) caching. Set here rather than
      // in servePrerenderedPage so only the three home paths carry it, and
      // dropped again if the bake is missing and a fallback answers instead.
      if (homeCache) response.setHeader('Cache-Control', homeCacheControl(homeCache));
      // Never on a home: the edge caches those for every country at once.
      const country = viewerCountryFromRequest(request);
      void servePrerenderedPage({
        response,
        staticDir: options.staticDir,
        file: (country && prerender.countryFiles?.[country]) || prerender.file,
        pathname,
        practiceStudies: options.crawlerSources?.practiceStudies,
      }).catch((err) => {
        logHttpRouteFailure(url, err, 'fallback');
        if (!response.headersSent) response.removeHeader('Cache-Control');
        if (prerender.fallback) {
          response.writeHead(302, { location: prerender.fallback });
          response.end();
          return;
        }
        void serveSpaShellWithRoutePreloads({
          ...options.crawlerSources,
          response,
          staticDir: options.staticDir,
          pathname: pathname.replace(/\/+$/, '') || '/',
          publicHost: options.publicHost,
        })
          .catch((err) => {
            logHttpRouteFailure(url, err, 'fallback');
            return false;
          })
          .then((served) => {
            if (served) return;
            request.url = '/';
            void serveHandler(request, response, { public: options.staticDir });
          });
      });
      return;
    }
    const changelogMonth = /^\/changelog\/(\d{4}-\d{2})$/.exec(pathname)?.[1];
    if (changelogMonth) {
      response.writeHead(302, { location: `/changelog#${changelogMonth}` });
      response.end();
      return;
    }

    if (pathname === '/leaderboard') {
      response.writeHead(308, { location: withRequestQuery('/player', search) });
      response.end();
      return;
    }

    if (isClientRoute(pathname)) {
      // Known client route: serve the SPA shell with the route's chunk preloads
      // baked into <head> (issue #31) so a cold load fetches the route graph in
      // parallel with the entry instead of one round-trip after it, plus the
      // route's own title/description where it has one. Routes with neither a
      // manifest entry nor route meta fall back to the plain static shell
      // exactly as before.
      void serveSpaShellWithRoutePreloads({
        ...options.crawlerSources,
        response,
        staticDir: options.staticDir,
        pathname,
        // The query string rides along for the position routes, whose share
        // meta depends on ?fen=.
        search,
        publicHost: options.publicHost,
      })
        .catch((err) => {
          logHttpRouteFailure(url, err, 'fallback');
          return false;
        })
        .then((served) => {
          if (served) return;
          request.url = '/';
          void serveHandler(request, response, { public: options.staticDir });
        });
      return;
    }

    // Unknown, non-asset page navigation (e.g. a mistyped or stale URL): serve
    // the SPA shell with a 404 so the client renders the branded not-found page
    // (nav + panel) instead of serve-handler's bare default 404. Requests for
    // missing *assets* (extensioned paths) fall through to serve-handler's real
    // asset 404 — handing back the HTML shell for a missing .js would break
    // caching and mask load failures.
    if (isPageNavigationRequest(request, pathname)) {
      void serveNotFoundShell({ response, staticDir: options.staticDir }).catch((err) => {
        console.warn('not-found shell render failed', (err as Error).message);
        if (!response.headersSent) {
          response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          response.end('Not found');
        }
      });
      return;
    }

    void serveHandler(request, response, { public: options.staticDir });
  };
}

// /api/data/ holds the /data page's monthly and collection downloads: gzip
// files that are built on first request in the live web process and can run to
// tens of MB. Crawlers follow the page's links to them, so they are kept off.
// The rest of /api stays crawlable on purpose: the client-rendered pages
// (game reviews, broadcasts, /games, /data's own listing at GET /api/data) load
// their content from /api, and a search engine that renders the page needs those
// fetches to see it. Every rule here is a path prefix, longest match wins.
/**
 * The API's catch-all: what a handler that threw answers.
 *
 * - A stored game the current rules no longer replay (a variant's rules
 *   changed under it) is gone for good, not missing: 410 retired_rules, not
 *   404 or 500, so its page can say why (the profile row says the same, see
 *   replayable-games.ts markUnavailableGames). The replay guard already warned
 *   once for the room (variant-tenant/replay-guard.ts), so nothing is logged
 *   here.
 * - An oversized body is a client error, not a server fault: answering 500
 *   sends the caller hunting a nonexistent bug (it cost a real debugging
 *   session on the studies API), so it maps to 413 and skips the error log.
 * - Anything else is a 500 with an error log.
 */
export function answerApiFailure(
  response: Pick<ServerResponse, 'headersSent' | 'writeHead' | 'end'>,
  url: string,
  err: unknown,
): void {
  if (err instanceof UnreplayableTenantGameError) {
    if (!response.headersSent) {
      response.writeHead(410, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'retired_rules' }));
    }
    return;
  }
  const tooLarge = err instanceof RequestBodyTooLargeError;
  if (!tooLarge) logHttpRouteFailure(url, err, '500', 'api_handler_failure');
  if (!response.headersSent) {
    response.writeHead(tooLarge ? 413 : 500, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: tooLarge ? 'request_body_too_large' : 'internal_error' }));
  }
}

/**
 * A route that threw and answered a 500, or fell back to another page, logs
 * through pino with its route and stack. The route is the matched pattern
 * (httpRoutePattern), never the raw path or query, which carry ids.
 */
export function logHttpRouteFailure(
  url: string,
  err: unknown,
  answer: '500' | 'fallback',
  kind = 'http_route_failure',
): void {
  const error = err instanceof Error ? err : null;
  const fields = {
    kind,
    route: httpRoutePattern(url),
    answer,
    error_name: error?.name ?? typeof err,
    error: error ? error.message.slice(0, 500) : 'non-error rejection',
    stack: error?.stack,
  };
  if (answer === '500') logger.error(fields, 'http route failed');
  else logger.warn(fields, 'http route failed, served a fallback');
}

// Paths no crawler should spend a fetch on: each answers a file download or a
// noindex frame, never a page that could rank. Search Console's "Crawled,
// currently not indexed" list on 2026-12-08 was 427 of its first 500 rows game
// exports (#1348). `*` and a closing `$` are honoured by Google and Bing alike.
// JSON the client pages render from stays crawlable and keeps its
// x-robots-tag: a crawler that cannot fetch it renders an empty page.
// /room/ is noindex,follow, not disallowed: the noindex landed 2026-11-27 and
// the crawler has to keep fetching rooms to see it.
export const ROBOTS_DISALLOW: readonly string[] = [
  // The /data downloads, built in the live web process on first request.
  '/api/data/',
  // Per-game downloads: export.pgn and export.json.
  '/api/games/*/export.',
  '/api/historical-xiangqi/games/*/export.',
  '/api/xiangqi/broadcasts/boards/*/export$',
  // Frame-only widgets (noindex, without indexifembedded, so a framing article
  // never drew on their content); the full pages rank instead.
  '/embed/',
];

// Exa's crawler loads a study's whole JSON once for every chapter link it
// follows: 3.9 GB of study data on 2026-12-24, one 5.2 MB study 520 times. It
// can keep the pages, which carry their own titles and text, without the data.
// A named group replaces `*` for its crawler, so it repeats the whole list.
export const EXA_DISALLOW: readonly string[] = ['/api/studies/'];

export function robotsTxt(publicHost: string): string {
  const group = (agent: string, disallow: readonly string[]): string[] => [
    `User-agent: ${agent}`,
    'Allow: /',
    ...disallow.map((path) => `Disallow: ${path}`),
  ];
  return [
    ...group('ExaSearchBot', [...ROBOTS_DISALLOW, ...EXA_DISALLOW]),
    '',
    ...group('*', ROBOTS_DISALLOW),
    `Sitemap: ${publicHost}/sitemap.xml`,
    '',
  ].join('\n');
}

// Vendored ceval engine assets live at /engine/<pkg>/<file> (fairy-stockfish,
// misty-*, and any future engine). The deeper segment is what distinguishes
// them from the /engine/:id admin document, which must stay non-isolated.
export function isIsolatedEngineAssetPath(pathname: string): boolean {
  return /^\/engine\/[^/]+\//.test(pathname);
}

// A Vite build chunk: /assets/<name>-<hash>.<ext>, the hash 8 base64url
// characters (Vite's default naming; vite.config.ts sets no override, and every
// file the build writes under dist/assets carries one). Nothing else writes
// into /assets (copyPublicDir is off), so the hash check is a second guard
// rather than the only one.
export function isHashedBuildAssetPath(pathname: string): boolean {
  return /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/.test(pathname);
}

// A file under /piece-sets/ or /flair/ requested with a non-empty ?v= (the
// request URL, query included).
const VERSIONED_ART_PREFIXES = ['/piece-sets/', '/flair/'];
export function isVersionedArtAssetUrl(url: string): boolean {
  const query = url.indexOf('?');
  if (query < 0 || !VERSIONED_ART_PREFIXES.some((prefix) => url.startsWith(prefix))) return false;
  if (url.slice(0, query).endsWith('/')) return false;
  return Boolean(new URLSearchParams(url.slice(query + 1)).get('v'));
}

// Set a header only if the response turns out to be a success (2xx or 304).
// The static handler decides the status after this point, so the decision is
// made at writeHead, which Node also calls for an implicit header flush.
export function setHeaderOnSuccess(response: ServerResponse, name: string, value: string): void {
  const writeHead = response.writeHead.bind(response) as (...args: unknown[]) => ServerResponse;
  response.writeHead = ((statusCode: number, ...rest: unknown[]) => {
    if ((statusCode >= 200 && statusCode < 300) || statusCode === 304) {
      response.setHeader(name, value);
    }
    return writeHead(statusCode, ...rest);
  }) as ServerResponse['writeHead'];
}

// A page navigation is an extensionless GET/HEAD whose Accept header asks for
// HTML (or is absent — direct address-bar hits and crawlers). Asset requests
// carry a file extension in the final path segment; those are excluded so they
// keep flowing to serve-handler and get a real 404 when absent.
export function isPageNavigationRequest(
  request: Pick<IncomingMessage, 'method' | 'headers'>,
  pathname: string,
): boolean {
  const method = request.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') return false;
  const lastSegment = pathname.split('/').pop() ?? '';
  if (lastSegment.includes('.')) return false;
  const accept = request.headers.accept ?? '';
  return accept === '' || accept.includes('text/html');
}

async function handleHealthRequest(
  options: Pick<ServerHttpHandlerOptions, 'databaseRequired' | 'persistenceErrors'>,
  response: ServerResponse,
): Promise<void> {
  const persistenceHealth = currentPersistenceHealth(options.persistenceErrors);
  const dbReachable = options.databaseRequired ? await persistence.probeDb() : true;
  const ok = persistenceHealth.count1m === 0 && dbReachable;
  response.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
  response.end(
    JSON.stringify({
      ok,
      databaseRequired: options.databaseRequired,
      persistence: persistence.isInitialized() ? 'enabled' : 'disabled',
      persistenceErrors: persistenceHealth,
    }),
  );
}

function buildApiContext(options: ServerHttpHandlerOptions): HttpApiContext {
  return {
    rooms: options.rooms,
    lobbyTickets: options.lobbyTickets,
    lobbyQueue: options.lobbyQueue,
    databaseRequired: options.databaseRequired,
    pveBuiltinEngineClientId: options.pveBuiltinEngineClientId,
    annotationsFile: options.annotationsFile,
    liveClockInitialMs: options.liveClockInitialMs,
    liveClockIncrementMs: options.liveClockIncrementMs,
    createRoom: options.createRoom,
    reserveLiveEngineSeat: options.reserveLiveEngineSeat,
    releaseLiveEngineReservation: options.releaseLiveEngineReservation,
    abandonRoom: options.abandonRoom,
    inMemoryGameSummary: options.inMemoryGameSummary,
    refusesCreate: options.drainController.refusesCreate,
    drainDeadlineMs: options.drainController.drainDeadlineMs,
    restartPhase: options.drainController.restartPhase,
    restartMode: options.drainController.restartMode,
    activeGameCount: options.drainController.activeGameCount,
    deployGateCensus: options.drainController.deployGateCensus,
    persistenceHealth: () => currentPersistenceHealth(options.persistenceErrors),
    broadcastViewers: () => broadcastViewers.stats(),
  };
}

function currentPersistenceHealth(persistenceErrors: readonly PersistenceHealthEntry[]): {
  count1m: number;
  lastAt: number | null;
} {
  const cutoff1m = Date.now() - 60_000;
  const recent = persistenceErrors.filter((entry) => entry.at > cutoff1m);
  const lastAt =
    persistenceErrors.length > 0 ? persistenceErrors[persistenceErrors.length - 1]!.at : null;
  return { count1m: recent.length, lastAt };
}
