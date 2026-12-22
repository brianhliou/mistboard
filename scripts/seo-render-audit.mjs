#!/usr/bin/env node
// Render every sitemap page the way Google does and flag the ones a search
// engine would index wrong.
//
// Google runs our client JavaScript before it indexes a page, so a page whose
// server HTML is perfect can still be indexed as whatever the client left on
// screen. On 2026-09-25 Google showed /rules/duck-xiangqi as
// "Articles · Mistboard" with a TypeError for a summary: the client remount
// failed and its error panel replaced a complete prerendered page. Nothing
// else we run renders pages as a crawler, so nothing caught it.
//
// Per URL: the raw HTML (status, title, noindex, canonical, server h1) and the
// rendered DOM under a Googlebot user agent (title, h1, error panel, uncaught
// errors). A broadcast, player or study URL whose server HTML has neither a
// body in #app nor a canonical fails: until 2026-10-17 all 195 broadcast URLs
// served that empty shell and Search Console filed them as duplicates, while
// this audit passed them because the client drew a page after the fact.
// `--block-lazy-chunks` also aborts every script the raw HTML does not name,
// which is what a renderer holding a pre-deploy entry bundle sees; a page
// that survives it keeps its content when a chunk goes missing.
//
//   npm run seo:render-audit                          # sitemap-pages.xml, prod
//   npm run seo:render-audit -- --sitemaps all --limit 40
//   npm run seo:render-audit -- --block-lazy-chunks --base http://localhost:3000
//   npm run seo:render-audit -- --url /rules/duck-xiangqi --json out.json
//
// The server HTML's meta is checked too (serverMetaFindings): a page other
// than the homepage serving the homepage's title fails, since Bing files it as
// a duplicate of '/' (/terms, /privacy, /contact, /watch and 35 endgame deep
// links did until 2026-10-24). The homepage's description elsewhere, a title
// or description under the length floors, and an <img> with no alt attribute
// warn: the floors are gated where each title is written (seo-meta-length
// tests), and this run is the backstop for data-driven pages.
//
// The raw/rendered ratio compares the page's own text on both sides
// (documentTexts): the site shell's chrome is left out of each. The client adds
// the top bar and the menu dialog to every page, while the server crawler
// bodies for players, broadcasts and studies carry none, so counting the whole
// <body> failed any such page with under about 550 characters of its own text
// (2026-12-15: about 363 of 463 failures). The 150-character raw floor still
// reads the whole server body. The move lists of embedded game widgets are
// left out of both sides too (MOVE_LIST_SELECTOR), and a few routes carry
// their own ratio floor or none (ratioFloor, each with its reason; #1474).
//
// Exit 1 when any page fails; warnings (a rendered title that differs from
// the server's) never fail the run.
// HTML fetches and failed browser connections retry at most three times. A
// recovered transport failure stays in the report; content findings and HTTP
// errors never retry. Exhausted navigation failures are not empty-page findings.
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
// The server's copy, not a third one: it imports nothing and its types are
// erasable, so Node (22.18 and later) loads it as it stands.
import { seoMetaLengthProblems } from '../apps/server/src/seo-meta-length.ts';
import { crawlerCharCount, crawlerDocument } from './lib/crawler-text.mjs';

const GOOGLEBOT_UA =
  'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const SITEMAPS = ['pages', 'studies', 'players', 'broadcasts'];
// Titles the client sets as a stand-in while a route loads. Indexed, they
// replace a page's real title in results.
const PLACEHOLDER_TITLES = new Set(['Articles', 'News', 'Mistboard', 'Page failed to load']);
// apps/web/index.html's own title: what every route without route meta serves,
// and the fallback when the run cannot read the homepage itself.
const SHELL_TITLE = 'Free Online Chinese Chess (Xiangqi) | Mistboard';
const HOME_PATHS = new Set(['/', '/zh-hans', '/zh-hant']);
// The site shell's own chrome (apps/web/src/site-shell.ts): the top bar, the
// menu dialog the client appends to <body>, and the homepage footer. Not every
// header, nav or footer: pages draw their own (a player's board head, the
// broadcast rail, an article header), and that text is the page's content.
export const SITE_CHROME_SELECTOR = '.site-nav,#site-menu,.landing-footer';
// Move lists the board widgets draw beside a game: an article's embedded
// replay (.xq-replay-moves) and the review rail of studies and TV
// (.review-move-list, engine marks and comments included). They are notation
// for the board, drawn from the game record, not the page's prose; counted,
// one annotated game put an article's ratio at 0.27 on zh pages, where every
// move is ideographs (#1474). The prose around them still counts.
export const MOVE_LIST_SELECTOR = '.xq-replay-moves,.review-move-list';
// What the ratio leaves out of both sides.
export const NOT_CONTENT_SELECTOR = `${SITE_CHROME_SELECTOR},${MOVE_LIST_SELECTOR}`;

/**
 * A document's readable text, whole and without the site chrome. Runs in the
 * page through page.evaluate and on the parsed server HTML, so it must not
 * reach anything outside itself.
 */
export function documentTexts(chromeSelector, doc = document) {
  const read = (selector) => {
    const body = doc.body?.cloneNode(true);
    if (!body) return '';
    for (const node of body.querySelectorAll(selector)) node.remove();
    return (body.textContent ?? '').replace(/\s+/gu, ' ').trim();
  };
  const base = 'script,style,template,svg';
  return { bodyText: read(base), contentText: read(`${base},${chromeSelector}`) };
}

function parseArgs(argv) {
  const args = {
    base: 'https://mistboard.com',
    sitemaps: [...SITEMAPS],
    limit: 0,
    urls: [],
    concurrency: 4,
    blockLazyChunks: false,
    json: null,
    timeoutMs: 25_000,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => argv[++i];
    if (flag === '--base') args.base = next().replace(/\/+$/, '');
    else if (flag === '--sitemaps') {
      const value = next();
      args.sitemaps = value === 'all' ? SITEMAPS : value.split(',');
    } else if (flag === '--limit') args.limit = Number(next());
    else if (flag === '--url') args.urls.push(next());
    else if (flag === '--concurrency') args.concurrency = Number(next());
    else if (flag === '--block-lazy-chunks') args.blockLazyChunks = true;
    else if (flag === '--json') args.json = next();
    else if (flag === '--timeout-ms') args.timeoutMs = Number(next());
    else throw new Error(`unknown flag ${flag}`);
  }
  return args;
}

// Sitemaps always name https://mistboard.com; --base points the same paths at
// a local pair or a preview.
function rebase(url, base) {
  const parsed = new URL(url, base);
  return `${base}${parsed.pathname}${parsed.search}`;
}

export async function sitemapUrls(
  base,
  name,
  limit,
  { fetchImpl = fetch, wait = delay, timeoutMs = 15_000 } = {},
) {
  const filename = `sitemap-${name}.xml`;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let retryable = true;
    try {
      // The deadline covers the response body too, with a fresh signal on
      // every attempt. Transient runner/network failures should get a short,
      // bounded retry; a broken sitemap must still fail the audit.
      const res = await fetchImpl(`${base}/${filename}`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        retryable = res.status === 429 || res.status >= 500;
        await res.body?.cancel();
        throw new Error(`${filename} returned ${res.status}`);
      }
      const xml = await res.text();
      const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => rebase(m[1], base));
      return limit > 0 ? urls.slice(0, limit) : urls;
    } catch (error) {
      if (!retryable) throw error;
      if (attempt === 3) {
        throw new Error(`${filename} could not be fetched after 3 attempts`, { cause: error });
      }
      console.warn(`Retrying ${filename} after attempt ${attempt}/3`);
      await wait(attempt * 1000);
    }
  }
}

function baseTitle(title) {
  return (title ?? '').replace(/\s*[|·]\s*Mistboard\s*$/, '').trim();
}

/** What a crawler that does not run the bundle reads in the server HTML. */
export function serverHtmlFacts(html) {
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1] ?? null;
  const noindex = /<meta[^>]+name="robots"[^>]+noindex/i.test(html);
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const canonicalLinks = [...head.matchAll(/<link\b(?=[^>]*\brel=["']canonical["'])[^>]*>/gi)];
  const canonical = canonicalLinks[0]?.[0].match(/\bhref=["']([^"']*)["']/i)?.[1] ?? null;
  const h1 =
    html
      .match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]
      ?.replace(/<[^>]+>/g, '')
      .trim() || null;
  // An empty #app means the client draws the whole page: nothing to fall back
  // to when a chunk fails, and nothing for a crawler that does not run it.
  const prerendered = html !== '' && !/<div id="app">\s*<\/div>/.test(html);
  const htmlLang = html.match(/<html[^>]*\slang="([^"]*)"/i)?.[1] || null;
  const description = html.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i)?.[1];
  // alt="" is a decorative image and fine; no alt attribute at all is not.
  const imgsMissingAlt = [...html.matchAll(/<img\b[^>]*>/gi)].filter(
    (m) => !/\salt\s*=/i.test(m[0]),
  ).length;
  const texts = documentTexts(NOT_CONTENT_SELECTOR, crawlerDocument(html));
  return {
    rawChars: crawlerCharCount(texts.bodyText),
    rawContentChars: crawlerCharCount(texts.contentText),
    title: title === null ? null : decodeEntities(title),
    noindex,
    canonical,
    canonicalCount: canonicalLinks.length,
    h1,
    prerendered,
    htmlLang,
    description: description === undefined ? null : decodeEntities(description),
    imgsMissingAlt,
  };
}

function decodeEntities(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Meta findings for a 200 response's server HTML, against the homepage's own
 * title and description. A noindexed page is out of search, so none apply.
 */
export function serverMetaFindings(pathname, facts, home = { title: SHELL_TITLE }) {
  const failures = [];
  const warnings = [];
  if (facts.noindex) return { failures, warnings };
  if (!HOME_PATHS.has(pathname.replace(/\/+$/, '') || '/')) {
    if (facts.title && home.title && facts.title === home.title) {
      failures.push(`serves the homepage title "${facts.title}"`);
    }
    if (facts.description && home.description && facts.description === home.description) {
      warnings.push('serves the homepage description');
    }
  }
  if (facts.title !== null || facts.description !== null) {
    for (const problem of seoMetaLengthProblems(pathname, {
      title: facts.title ?? '',
      description: facts.description ?? '',
    })) {
      warnings.push(problem.slice(pathname.length + 2));
    }
  }
  if (facts.imgsMissingAlt > 0) warnings.push(`${facts.imgsMissingAlt} <img> without alt`);
  return { failures, warnings };
}

/** Failures when the client changes the language <html lang> declares. The
 *  vi pages shipped lang="vi" and the client's locale init reset it to "en", so
 *  the rendered page Google indexes said it was English (2026-10-21). Case is
 *  not a change: BCP 47 tags compare case-insensitively. */
export function htmlLangFailures(serverLang, renderedLang) {
  if (!serverLang || !renderedLang) return [];
  if (serverLang.toLowerCase() === renderedLang.toLowerCase()) return [];
  return [`html lang changed: "${serverLang}" -> "${renderedLang}"`];
}

// Pages the server renders for a crawler (broadcast-pages.ts, player-pages.ts,
// the study pages), with or without a locale prefix.
const SERVER_RENDERED_PAGE =
  /^(?:\/zh-han[st])?\/(?:broadcast\/xiangqi(?:\/|$)|players(?:\/|$)|study(?:\/|$))/;

// The analysis board (/analysis/<variant>) is a tool: the board is the page,
// drawn in the browser, and its server HTML is a title and a line of intro
// (114 to 204 characters). Every locale's copy failed the raw floor or the
// ratio on every run from 2026-09-28 (#1474). Exempt from both content checks;
// canonical, meta, lang and render checks still apply.
const ANALYSIS_BOARD_PAGE = /^(?:\/zh-han[st])?\/analysis(?:\/[^/]+)?\/?$/;

// Per-route floors for the raw/rendered ratio, each for text the client draws
// by design and the server does not send. Every other page is held to 0.5.
const RATIO_FLOORS = [
  // Live lists: the games in progress, the TV board and its channels, recent
  // finished games, the ladders and who is online. They change with every game
  // and are fetched on each load; a crawler snapshot of them is stale at once.
  { pattern: /^(?:\/zh-han[st])?\/(?:games|games\/search|watch|player)$/, floor: 0 },
  // The forum index: the server sends the categories with their last post; the
  // topic feed under them is fetched on load and moves with every post.
  { pattern: /^(?:\/zh-han[st])?\/forum$/, floor: 0 },
  // A broadcast event page: the server names every round and player once; the
  // client adds the latest round's board grid, a rail of recent boards (the
  // same names again, per board) and a team filter. Measured 0.43 to 0.48 on
  // 2026-12-21; an event page that loses its round or player list still fails.
  { pattern: /^(?:\/zh-han[st])?\/broadcast\/xiangqi\/[^/]+$/, floor: 0.3 },
];

/** The raw/rendered floor for a path; null when the ratio does not apply. */
export function ratioFloor(pathname) {
  const path = pathname.replace(/(.)\/+$/, '$1');
  if (ANALYSIS_BOARD_PAGE.test(path)) return null;
  return RATIO_FLOORS.find(({ pattern }) => pattern.test(path))?.floor ?? 0.5;
}

/** Failures for a 200 response's server HTML; empty when it is fine. */
export function serverHtmlFailures(pathname, facts) {
  if (facts.noindex) return [];
  const failures = [];
  if (!facts.canonical) failures.push('missing canonical');
  if (facts.canonicalCount > 1) failures.push(`multiple canonicals: ${facts.canonicalCount}`);
  if (facts.rawChars < 150 && !ANALYSIS_BOARD_PAGE.test(pathname)) {
    failures.push(`raw body ${facts.rawChars} < 150 chars`);
  }
  if (!SERVER_RENDERED_PAGE.test(pathname)) return failures;
  if (!facts.prerendered && !facts.canonical) {
    failures.push('empty shell: no server-rendered body and no canonical');
  }
  return failures;
}

class AuditTransportError extends Error {
  constructor(phase, cause) {
    const details = [];
    for (let error = cause; error && details.length < 3; error = error.cause) {
      const code = typeof error.code === 'string' ? ` (${error.code})` : '';
      details.push(
        `${error.name ?? 'Error'}${code}: ${error.message ?? String(error)}`.split('\n')[0],
      );
    }
    super(details.join('; '), { cause });
    this.phase = phase;
  }
}

async function fetchServerHtml(url, { fetchImpl = fetch, timeoutMs = 25_000 } = {}) {
  let res;
  let html;
  try {
    res = await fetchImpl(url, {
      headers: { 'user-agent': GOOGLEBOT_UA },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    html = res.status === 200 ? await res.text() : '';
    if (res.status !== 200) await res.body?.cancel();
  } catch (error) {
    throw new AuditTransportError('server HTML', error);
  }
  const scripts = new Set(
    [...html.matchAll(/<(?:script[^>]+src|link[^>]+href)="([^"]+\.js)"/g)].map(
      (m) => new URL(m[1], url).pathname,
    ),
  );
  return {
    status: res.status,
    location: res.headers.get('location'),
    scripts,
    ...serverHtmlFacts(html),
  };
}

export async function auditUrl(browser, url, args, { fetchImpl = fetch, wait = delay } = {}) {
  const transportErrors = [];
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const result = await auditUrlOnce(browser, url, args, { fetchImpl });
      Object.assign(result, { attempts: attempt, transportErrors });
      if (transportErrors.length) {
        result.warnings.push(
          `transport recovered after ${attempt} attempts: ${transportErrors.join('; ')}`,
        );
      }
      return result;
    } catch (error) {
      if (!(error instanceof AuditTransportError)) throw error;
      transportErrors.push(`${error.phase}: ${error.message}`);
      if (attempt === 3) {
        return {
          url,
          attempts: attempt,
          transportErrors,
          failures: [`${error.phase} failed after ${attempt} attempts: ${error.message}`],
          warnings: [],
        };
      }
      await wait(attempt * 1000);
    }
  }
}

async function auditUrlOnce(browser, url, args, { fetchImpl }) {
  const server = await fetchServerHtml(url, { fetchImpl, timeoutMs: args.timeoutMs });
  const result = {
    url,
    status: server.status,
    serverTitle: server.title,
    canonical: server.canonical,
    serverH1: server.h1,
    failures: [],
    warnings: [],
  };
  if (server.status >= 300 && server.status < 400) {
    result.warnings.push(`redirects to ${server.location}`);
    return result;
  }
  if (server.status !== 200) {
    result.failures.push(`HTTP ${server.status}`);
    return result;
  }
  if (server.noindex) result.warnings.push('server HTML is noindex');
  result.failures.push(...serverHtmlFailures(new URL(url).pathname, server));
  const meta = serverMetaFindings(new URL(url).pathname, server, args.home);
  result.failures.push(...meta.failures);
  result.warnings.push(...meta.warnings);

  const context = await browser.newContext({
    userAgent: GOOGLEBOT_UA,
    viewport: { width: 412, height: 915 },
    isMobile: true,
  });
  try {
    const page = await context.newPage();
    const pageErrors = [];
    let navigations = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations += 1;
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    if (args.blockLazyChunks) {
      await page.route('**/*.js', (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.startsWith('/assets/') && !server.scripts.has(path)) return route.abort();
        return route.continue();
      });
    }
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: args.timeoutMs });
    } catch (err) {
      // A failed connection can leave Chromium's error document with no #app.
      // Do not label that a content regression. ERR_ABORTED (including the
      // app's one-shot reload) and networkidle timeouts still inspect the DOM.
      if (
        /net::ERR_(?:CONNECTION_|TIMED_OUT|NAME_NOT_RESOLVED|NETWORK_CHANGED|INTERNET_DISCONNECTED|EMPTY_RESPONSE|HTTP2_PROTOCOL_ERROR|QUIC_PROTOCOL_ERROR)/.test(
          err.message,
        )
      ) {
        throw new AuditTransportError('navigation', err);
      }
      result.warnings.push(`load: ${err.message.split('\n')[0]}`);
    }
    // A blocked chunk triggers the one-shot stale-chunk reload; let it settle.
    await page.waitForTimeout(args.blockLazyChunks ? 2500 : 800);
    const rendered = await page
      .evaluate(() => ({
        title: document.title,
        h1: document.querySelector('h1')?.textContent?.trim() ?? null,
        lang: document.documentElement.lang,
        errorPanel: document.querySelector('.app-error-panel') !== null,
        appText: (document.querySelector('#app')?.textContent ?? '').trim().length,
        imgsMissingAlt: document.querySelectorAll('img:not([alt])').length,
      }))
      .catch((err) => ({ evaluateError: err.message }));
    const texts = rendered.evaluateError
      ? {}
      : await page
          .evaluate(documentTexts, NOT_CONTENT_SELECTOR)
          .catch((err) => ({ evaluateError: err.message }));
    if (texts.evaluateError) rendered.evaluateError = texts.evaluateError;

    const renderedChars = crawlerCharCount(texts.bodyText ?? '');
    const renderedContentChars = crawlerCharCount(texts.contentText ?? '');
    Object.assign(result, {
      rawChars: server.rawChars,
      rawContentChars: server.rawContentChars,
      renderedChars,
      renderedContentChars,
      renderedTitle: rendered.title,
      h1: rendered.h1,
      pageErrors,
      navigations,
    });
    const ratio = server.rawContentChars / renderedContentChars;
    const floor = ratioFloor(new URL(url).pathname);
    if (!server.noindex && floor !== null && renderedContentChars > 0 && ratio < floor) {
      result.failures.push(
        `raw/rendered ${ratio.toFixed(3)} < ${floor} (${server.rawContentChars}/${renderedContentChars} content chars)`,
      );
    }
    if (navigations > 2) result.failures.push(`reload loop: ${navigations} document navigations`);
    if (rendered.evaluateError) result.failures.push(`evaluate: ${rendered.evaluateError}`);
    // With chunks blocked, a client-only page has nothing else to show: that is
    // the known gap (prerender it to close), not a regression.
    const brokenBody = rendered.errorPanel || rendered.appText === 0;
    if (brokenBody && args.blockLazyChunks && !server.prerendered) {
      result.warnings.push('client-only page: a crawler sees the error panel if a chunk fails');
    } else {
      if (rendered.errorPanel) result.failures.push('error panel replaced the page');
      if (rendered.appText === 0) result.failures.push('#app is empty');
    }
    if (!rendered.h1) result.warnings.push('no h1');
    // The client draws most images; the server-HTML count above sees only the
    // prerendered ones.
    if (rendered.imgsMissingAlt > (server.imgsMissingAlt ?? 0)) {
      result.warnings.push(`${rendered.imgsMissingAlt} rendered <img> without alt`);
    }
    if (!rendered.evaluateError) {
      result.failures.push(...htmlLangFailures(server.htmlLang, rendered.lang));
    }
    const renderedBase = baseTitle(rendered.title);
    const serverBase = baseTitle(server.title);
    // A placeholder the client put there is a regression; one the server sends
    // is a weak title to rewrite, not a render failure.
    if (PLACEHOLDER_TITLES.has(renderedBase)) {
      if (renderedBase === serverBase) result.warnings.push(`generic title "${server.title}"`);
      else result.failures.push(`placeholder title "${rendered.title}"`);
    } else if (server.title && renderedBase !== serverBase) {
      result.warnings.push(`title changed: "${server.title}" -> "${rendered.title}"`);
    }
    // Chunk errors are the point of --block-lazy-chunks, not a finding.
    const unexpected = args.blockLazyChunks
      ? pageErrors.filter((m) => !/dynamically imported module|preload/i.test(m))
      : pageErrors;
    if (unexpected.length) result.warnings.push(`uncaught: ${unexpected[0]}`);
    return result;
  } finally {
    await context.close();
  }
}

/** The homepage's served title and description, the duplicate check's reference. */
async function homeMeta(base, timeoutMs) {
  try {
    const res = await fetch(`${base}/`, {
      headers: { 'user-agent': GOOGLEBOT_UA },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const facts = serverHtmlFacts(res.ok ? await res.text() : '');
    return { title: facts.title ?? SHELL_TITLE, description: facts.description };
  } catch {
    return { title: SHELL_TITLE, description: null };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const urls = args.urls.length
    ? args.urls.map((u) => rebase(u, args.base))
    : (await Promise.all(args.sitemaps.map((s) => sitemapUrls(args.base, s, args.limit)))).flat();
  args.home = await homeMeta(args.base, args.timeoutMs);
  const { launchChromium } = await import('./lib/launch-browser.mjs');
  const browser = await launchChromium();
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        results.push(await auditUrl(browser, url, args));
      } catch (err) {
        results.push({ url, failures: [`audit crashed: ${err.message}`], warnings: [] });
      }
      if (results.length % 25 === 0) console.error(`… ${results.length}/${urls.length}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.concurrency, urls.length) }, worker));
  await browser.close();

  results.sort((a, b) => a.url.localeCompare(b.url));
  const failed = results.filter((r) => r.failures.length);
  const warned = results.filter((r) => !r.failures.length && r.warnings.length);
  for (const r of failed) console.log(`FAIL  ${r.url}\n      ${r.failures.join('; ')}`);
  for (const r of warned) console.log(`warn  ${r.url}\n      ${r.warnings.join('; ')}`);
  console.log(
    `\n${results.length} pages${args.blockLazyChunks ? ' (lazy chunks blocked)' : ''}: ` +
      `${failed.length} failed, ${warned.length} warned, ${results.length - failed.length - warned.length} clean`,
  );
  if (args.json) {
    await writeFile(
      args.json,
      `${JSON.stringify({ at: new Date().toISOString(), args, results }, null, 2)}\n`,
    );
  }
  process.exit(failed.length ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
