// Static content pages — about / source / faq / terms / not-found / articles / rules.

import './pages-static.css';

import { loadCachedCurrentUser, readCachedUser } from './account-nav.js';
import { track } from './analytics.js';
import { loadArticleI18n, translateArticle } from './article-i18n-runtime.js';
import { SITE_AUTHOR } from './articles/site-author.js';
import { buildContact } from './contact.js';
import {
  ABJCHESS_BROWSER_BUILD_URL,
  FAIRY_STOCKFISH_SOURCE_URL,
  KATAGO_BROWSER_BUILD_URL,
  KATAGO_NETWORKS_LICENSE_URL,
  KATAGO_REPO_URL,
  PIKAFISH_JIEQI_BUILD_URL,
  PIKAFISH_REPO_URL,
  PIKAFISH_SITE_URL,
  PIKAFISH_SOURCE_URL,
  RAPFI_BUILD_URL,
  RAPFI_NETWORKS_LICENSE_URL,
  RAPFI_REPO_URL,
  RAPFI_SOURCE_URL,
  XIANGQI_CC0_NET_URL,
} from './engine-credits.js';
import { goEnabled, gomokuEnabled, jqeEnabled } from './feature-flags.js';
import { t } from './i18n/catalog.js';
import { applyDocumentLocale, currentLocale, type Locale, localizedHref } from './i18n/locale.js';
import { buildMessageHostRow } from './message-host.js';
import { prerenderCopy, prerenderMount } from './prerender-copy.js';
import { isLikelySignedIn } from './signed-in-state.js';
import { buildNav, GITHUB_URL } from './site-shell.js';
import { buildStaticPageLayout } from './static-page-shell.js';
export function mountAbout(root: HTMLElement): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'about-route');
  root.append(buildNav(locale), buildStaticPageLayout('about', buildAbout(locale), locale));
  // The page mounts after a lazy import, so the browser's own jump to /about#who
  // found no target; make it again now the section exists.
  scrollToLocationHash();
}

export function mountSource(root: HTMLElement): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'source-route');
  root.append(buildNav(locale), buildStaticPageLayout('source', buildSource(locale), locale));
}

export function mountFaq(root: HTMLElement): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'faq-route');
  root.append(buildNav(locale), buildStaticPageLayout('faq', buildFaq(locale), locale));
}

export function mountTerms(root: HTMLElement): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'terms-route');
  root.append(buildNav(locale), buildStaticPageLayout('terms', buildTerms(locale), locale));
}

export function mountPrivacy(root: HTMLElement): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'privacy-route');
  root.append(buildNav(locale), buildStaticPageLayout('privacy', buildPrivacy(locale), locale));
}

export function mountNotFound(root: HTMLElement): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'not-found-route');
  root.append(buildNav(locale), buildNotFound(locale));
}

/* The async mounts below fetch their page module, build the page, and only
 * then swap it in. Emptying the root before the import left a prerendered
 * page blank for as long as the chunk took to download: 7 s on /rules at
 * Fast 3G with a 4x CPU. The server render stays on screen until the client
 * page replaces it in one step, and a failed import never touches it. */
function swapIn(root: HTMLElement, classes: string[], ...nodes: Node[]): void {
  root.replaceChildren(...nodes);
  root.classList.add(...classes);
}

/* The zh article dictionaries load only for a zh page (#1352). The renderer
 * falls back to currentLocale() when a page names no language, so that decides
 * too: an English URL read with a stored zh locale still renders zh chrome. */
function loadArticleI18nFor(lang: Locale | null | undefined): Promise<void> {
  return loadArticleI18n(lang ?? currentLocale());
}

export async function mountNews(root: HTMLElement): Promise<void> {
  const locale = currentLocale();
  const [{ buildNewsPage, newsArchiveHrefForHash, newsMonthExists, newsMonthFromPath }] =
    await Promise.all([import('./news-page.js'), loadArticleI18nFor(locale)]);
  let monthId = newsMonthFromPath(globalThis.location?.pathname ?? '');
  const hash = decodeURIComponent(globalThis.location?.hash ?? '').replace(/^#/, '');
  // A /feed#<entry> link from before the entry moved to its month's page.
  const archiveHref = !monthId && hash ? newsArchiveHrefForHash(hash) : null;
  if (archiveHref) {
    globalThis.location.replace(archiveHref);
    return;
  }
  // An unknown month renders /feed, so the address says so too.
  if (monthId && !newsMonthExists(monthId)) {
    globalThis.history.replaceState(null, '', '/feed');
    monthId = null;
  }
  swapIn(
    root,
    ['landing-page', 'news-route'],
    buildNav(locale),
    buildStaticPageLayout('news', buildNewsPage(locale, monthId), locale),
  );
}

export async function mountPatron(root: HTMLElement): Promise<void> {
  const locale = currentLocale();
  document.title = `${t('patron.heading', {}, locale)} · Mistboard`;
  const { buildPatronPage } = await import('./patron-page.js');
  // Focused, hero-led layout (no static side rail) to match the donate page
  // shape; the footer + other pages' rails still link here.
  swapIn(root, ['landing-page', 'patron-route'], buildNav(locale), buildPatronPage(locale));
}

export function mountContact(root: HTMLElement): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'contact-route');
  const cachedUser = readCachedUser();
  const contact = buildContact(cachedUser, isLikelySignedIn(), locale);
  root.append(buildNav(locale), buildStaticPageLayout('contact', contact.el, locale));
  void loadCachedCurrentUser()
    .then((user) => contact.applyAuth(user))
    .catch(() => contact.applyAuth(null));
}

export async function mountArticlesIndex(
  root: HTMLElement,
  lang?: import('./article-i18n.js').ArticleLang | null,
  view: import('./articles.js').ArticleIndexView = 'mistboard',
): Promise<void> {
  const [{ articleTopicFromSearch, buildArticlesIndex, mountArticleThumbnails }] =
    await Promise.all([import('./articles.js'), loadArticleI18nFor(lang)]);
  // ?topic= narrows the list here, on the client: the prerendered /blog is the
  // whole list whatever the query, and its canonical stays /blog.
  const topic = articleTopicFromSearch(window.location.search);
  const index = buildArticlesIndex(lang ?? undefined, view, topic);
  swapIn(root, ['landing-page', 'articles-route'], buildNav(), index);
  mountArticleThumbnails(index);
}

/* /blog/co-tuong and /blog/xadrez-chines (#1332): one content language's
 * articles. The page text is in that language, so the document says so; the
 * chrome (nav, card dates) stays English. */
export async function mountContentLanguageIndex(
  root: HTMLElement,
  lang: import('./articles/language-pairs.js').ContentLanguage,
): Promise<void> {
  const [{ buildContentLanguageIndex, mountArticleThumbnails }, { CONTENT_LANGUAGE_INDEXES }] =
    await Promise.all([
      import('./articles.js'),
      import('./articles/content-language-index.js'),
      loadArticleI18nFor(null),
    ]);
  const index = buildContentLanguageIndex(lang);
  document.documentElement.lang = lang;
  document.title = CONTENT_LANGUAGE_INDEXES[lang].title;
  swapIn(root, ['landing-page', 'articles-route'], buildNav('en'), index);
  mountArticleThumbnails(index);
}

export async function renderContentLanguageIndexShellForPrerender(
  lang: import('./articles/language-pairs.js').ContentLanguage,
): Promise<string> {
  const { buildContentLanguageIndex } = await import('./articles.js');
  await loadArticleI18nFor(null);
  return `${buildNav('en').outerHTML}${buildContentLanguageIndex(lang).outerHTML}`;
}

/** Self-referencing canonical only: the page is not a translation of /blog, so
 *  it names no hreflang group (the article pages it lists pair only with their
 *  own English source). */
export function contentLanguageIndexPrerenderHead(
  host: string,
  index: import('./articles/content-language-index.js').ContentLanguageIndex,
): Omit<IndexPrerenderHead, 'htmlLang'> & { htmlLang: string } {
  const url = `${host}/blog/${index.slug}`;
  return {
    title: index.title,
    description: index.description,
    url,
    htmlLang: index.lang,
    headLinks: `<link rel="canonical" href="${url}" />`,
  };
}

/* Both blog views use the client renderer in every locale. The community
 * copy replaces an empty shell without adding a first-paint UI (#964). */
export async function renderArticlesIndexShellForPrerender(
  lang?: import('./article-i18n.js').ArticleLang | null,
  view: 'mistboard' | 'community' = 'mistboard',
): Promise<string> {
  const { buildArticlesIndex } = await import('./articles.js');
  await loadArticleI18nFor(lang);
  const locale: Locale = lang ?? 'en';
  const nav = buildNav(locale);
  const index = buildArticlesIndex(lang ?? undefined, view);
  return view === 'community' ? prerenderCopy(nav, index) : `${nav.outerHTML}${index.outerHTML}`;
}

// Meta and head links for each baked index (blog, rules). The three indexes of
// a section are one page in three languages, so every one names the same
// alternate set (hreflang is a property of the group, not the page) and a
// self-referencing canonical. Title and description match ARTICLES_INDEX_META,
// COMMUNITY_INDEX_META and RULES_INDEX_META in apps/server/src/server-static-pages.ts, which cover
// the shell fallback.
type IndexPrerenderMeta = Record<Locale, { title: string; description: string }>;

const INDEX_PATH_PREFIX: Record<Locale, string> = {
  en: '',
  'zh-Hans': '/zh-hans',
  'zh-Hant': '/zh-hant',
};

const ARTICLES_INDEX_PRERENDER_META: IndexPrerenderMeta = {
  en: {
    title: 'Xiangqi and Variant Articles | Mistboard',
    description:
      'Long-form articles on xiangqi (Chinese chess) and its variants: rules explained, champions and players, engine research, puzzles, and how Mistboard is built.',
  },
  'zh-Hans': {
    title: '象棋与变体文章 | Mistboard',
    description:
      '象棋与变体文章：关于象棋（中国象棋）及其变体的长文，包括规则详解、历届冠军与顶尖棋手、引擎研究、残局与题目，以及 Mistboard 是怎样做出来的。文中的棋局都可以在棋盘上逐步回放，免费阅读，无需注册。',
  },
  'zh-Hant': {
    title: '象棋與變體文章 | Mistboard',
    description:
      '象棋與變體文章：關於象棋（中國象棋）及其變體的長文，包括規則詳解、歷屆冠軍與頂尖棋手、引擎研究、殘局與題目，以及 Mistboard 是怎樣做出來的。文中的棋局都可以在棋盤上逐步重播，免費閱讀，不必註冊。',
  },
};

// /blog/community had the post index's title and description until #1440;
// Bing reported the pair as duplicates.
const COMMUNITY_INDEX_PRERENDER_META: IndexPrerenderMeta = {
  en: {
    title: 'Community Xiangqi Articles and Contributors | Mistboard',
    description:
      'Posts by players who write for Mistboard, and how to join them: a game you learned from, opening notes, a player or a tournament, the case for a variant. Each post runs in English and both Chinese scripts, with boards readers can play through.',
  },
  'zh-Hans': {
    title: '象棋社区文章与撰稿人招募 | Mistboard',
    description:
      '由棋手为 Mistboard 撰写的社区文章，以及成为撰稿人的方法：讲一盘让你学到东西的对局、整理你研究过的布局、介绍一位棋手或一场比赛，或者为一种变体说几句话。每篇文章都会以英文、简体中文和繁体中文发布，文中的着法会做成读者可以逐步走的互动棋盘，并在发布前用引擎核对。欢迎发来一篇你写过的样稿。',
  },
  'zh-Hant': {
    title: '象棋社群文章與撰稿人招募 | Mistboard',
    description:
      '由棋手為 Mistboard 撰寫的社群文章，以及成為撰稿人的方法：講一盤讓你學到東西的對局、整理你研究過的佈局、介紹一位棋手或一場比賽，或者為一種變體說幾句話。每篇文章都會以英文、簡體中文和繁體中文發布，文中的著法會做成讀者可以逐步走的互動棋盤，並在發布前用引擎核對。歡迎寄來一篇你寫過的樣稿。',
  },
};

const RULES_INDEX_PRERENDER_META: IndexPrerenderMeta = {
  en: {
    title: 'Xiangqi and Variant Rules | Mistboard',
    description:
      'Full rules for every game on Mistboard: xiangqi (Chinese chess), jieqi, banqi, Jungle and chess, plus Fog of War, Duck Xiangqi and other xiangqi variants.',
  },
  'zh-Hans': {
    title: '象棋与变体规则 | Mistboard',
    description:
      '象棋与变体规则：Mistboard 上每一种棋的完整规则，包括象棋（中国象棋）、揭棋、暗棋、斗兽棋、围棋、五子棋和国际象棋，以及迷雾、鸭子等象棋变体。规则写得清楚易懂，学会后就能在线免费对弈，无需注册。',
  },
  'zh-Hant': {
    title: '象棋與變體規則 | Mistboard',
    description:
      '象棋與變體規則：Mistboard 上每一種棋類的完整規則，包括象棋（中國象棋）、揭棋、暗棋、鬥獸棋、圍棋、五子棋和西洋棋，以及迷霧、鴨子等象棋變體。規則寫得清楚易懂，學會後就能線上免費對弈，不必註冊。',
  },
};

type IndexPrerenderHead = {
  title: string;
  description: string;
  url: string;
  htmlLang: Locale;
  headLinks: string;
};

function indexPrerenderHead(
  host: string,
  section: 'blog' | 'blog/community' | 'rules',
  table: IndexPrerenderMeta,
  lang?: import('./article-i18n.js').ArticleLang | null,
): IndexPrerenderHead {
  const locale: Locale = lang ?? 'en';
  const meta = table[locale];
  const urlFor = (l: Locale) => `${host}${INDEX_PATH_PREFIX[l]}/${section}`;
  const url = urlFor(locale);
  const alternates = (['en', 'zh-Hans', 'zh-Hant'] as const)
    .map((l) => `<link rel="alternate" hreflang="${l}" href="${urlFor(l)}" />`)
    .join('');
  return {
    title: meta.title,
    description: meta.description,
    url,
    htmlLang: locale,
    headLinks: `<link rel="canonical" href="${url}" />${alternates}<link rel="alternate" hreflang="x-default" href="${urlFor('en')}" />`,
  };
}

export function articlesIndexPrerenderHead(
  host: string,
  lang?: import('./article-i18n.js').ArticleLang | null,
  view: 'mistboard' | 'community' = 'mistboard',
): IndexPrerenderHead {
  return indexPrerenderHead(
    host,
    view === 'community' ? 'blog/community' : 'blog',
    view === 'community' ? COMMUNITY_INDEX_PRERENDER_META : ARTICLES_INDEX_PRERENDER_META,
    lang,
  );
}

export function rulesIndexPrerenderHead(
  host: string,
  lang?: import('./article-i18n.js').ArticleLang | null,
): IndexPrerenderHead {
  return indexPrerenderHead(host, 'rules', RULES_INDEX_PRERENDER_META, lang);
}

/* /rules, /zh-hans/rules and /zh-hant/rules, baked at build time: the same DOM
 * mountRulesIndex builds, minus the thumbnail hydration it runs after mount.
 * All three served a 4.9KB client shell with no canonical, hreflang or text
 * until 2026-10-02 while sitting in the sitemap. */
export async function renderRulesIndexShellForPrerender(
  lang?: import('./article-i18n.js').ArticleLang | null,
): Promise<string> {
  const { buildRulesIndex } = await import('./articles.js');
  await loadArticleI18nFor(lang);
  const locale: Locale = lang ?? 'en';
  return prerenderCopy(buildNav(locale), buildRulesIndex(lang ?? undefined));
}

export async function mountRulesIndex(
  root: HTMLElement,
  lang?: import('./article-i18n.js').ArticleLang | null,
): Promise<void> {
  const [{ buildRulesIndex, mountArticleThumbnails }] = await Promise.all([
    import('./articles.js'),
    loadArticleI18nFor(lang),
  ]);
  const index = buildRulesIndex(lang ?? undefined);
  swapIn(root, ['landing-page', 'articles-route', 'rules-route'], buildNav(), index);
  mountArticleThumbnails(index);
}

/* /blog/<slug>, /rules/<slug> and their zh copies, baked at build time into a
 * root carrying ARTICLE_ROUTE_CLASS: the same frame mountArticle builds, nav
 * first. Until #557 the bake was the bare <main> in a classless root, so the
 * client mount put the nav above it and restyled the root, and the whole page
 * jumped (rules p75 layout shift 0.40, blog 0.26). */
export const ARTICLE_ROUTE_CLASS = 'landing-page articles-route';

export async function renderArticlePageShellForPrerender(
  slug: string,
  lang?: import('./article-i18n.js').ArticleLang | null,
): Promise<string> {
  const { buildArticlePage } = await import('./articles.js');
  await loadArticleI18nFor(lang);
  const locale: Locale = lang ?? 'en';
  return `${buildNav(locale).outerHTML}${buildArticlePage(slug, lang ?? undefined).outerHTML}`;
}

type ArticleLangOrNull = import('./article-i18n.js').ArticleLang | null;

type ArticleModules = {
  articles: typeof import('./articles.js');
  findArticle: typeof import('./articles-data.js').findArticle;
  translateArticle: typeof translateArticle;
  theme: typeof import('./theme.js');
};

// The article on screen, kept so a link to another article can swap it in
// place. `teardown` releases what the content (not the rail) mounted;
// `teardownPage` what the page element itself carries (lightbox, play links,
// rail thumbnails), which lives until the whole page is replaced.
let mountedArticle: {
  root: HTMLElement;
  slug: string;
  lang: ArticleLangOrNull;
  modules: ArticleModules;
  teardown: () => void;
  teardownPage: () => void;
} | null = null;

export async function mountArticle(
  root: HTMLElement,
  slug: string,
  lang?: ArticleLangOrNull,
): Promise<void> {
  // Load everything before clearing the root: a failed import then leaves the
  // prerendered article on screen instead of an empty page.
  const modules: ArticleModules = {
    articles: await import('./articles.js'),
    findArticle: (await import('./articles-data.js')).findArticle,
    translateArticle,
    theme: await import('./theme.js'),
  };
  await loadArticleI18nFor(lang);
  mountedArticle?.teardown();
  mountedArticle?.teardownPage();
  root.replaceChildren();
  root.classList.add(...ARTICLE_ROUTE_CLASS.split(' '));
  applyArticleChrome(modules, slug, lang);
  const articlePage = modules.articles.buildArticlePage(slug, lang ?? undefined);
  root.append(buildNav(), articlePage);
  mountedArticle = {
    root,
    slug,
    lang: lang ?? null,
    modules,
    teardownPage: mountArticlePage(modules, articlePage),
    teardown: mountArticleContent(modules, articlePage),
  };
  installArticleLinkNavigation();
  // The client builds the page after the load event, when the browser has
  // already given up looking for the #fragment, so the mount scrolls to it.
  scrollToLocationHash();
}

/** Scrolls the element the address's #fragment names into view; false when
 *  there is no fragment or nothing on the page carries that id. */
export function scrollToLocationHash(): boolean {
  const raw = window.location.hash.slice(1);
  if (!raw) return false;
  let id = raw;
  try {
    id = decodeURIComponent(raw);
  } catch {
    // A malformed escape: look the id up as written.
  }
  const target = document.getElementById(id);
  if (!target) return false;
  target.scrollIntoView();
  return true;
}

function applyArticleChrome(modules: ArticleModules, slug: string, lang?: ArticleLangOrNull): void {
  const base = modules.findArticle(slug);
  // Show the family's board/piece pickers while the article is open so the
  // diagrams react to the right controls (each family only when its flag is on).
  const family = base?.boardFamily;
  modules.theme.setBoardFamily(
    family === 'xiangqi' && modules.theme.xiangqiAppearanceEnabled() ? 'xiangqi' : 'chess',
  );
  const article = base && lang ? modules.translateArticle(base, lang) : base;
  // seoTitle, as the prerender uses: the display title here would replace the
  // search title Google indexes the moment the client mounts.
  if (article) document.title = `${article.seoTitle ?? article.title} | Mistboard`;
  // A Vietnamese page is its own article, and the prerender ships it as
  // <html lang="vi">. Locale init had already reset that to the UI locale
  // ("en": the interface does not speak Vietnamese), so the rendered page told
  // Google it was English (2026-10-21). Any other article takes the UI locale
  // back, which an in-place rules swap away from a vi page needs.
  if (article?.sourceLang) document.documentElement.lang = article.sourceLang;
  else applyDocumentLocale(currentLocale());
}

/** Mounts what the page element itself carries and keeps across a rail swap:
 *  the delegated lightbox and play links, and the variant rail's board-kind
 *  thumbnails. Returns their teardown. */
function mountArticlePage(modules: ArticleModules, page: HTMLElement): () => void {
  const stopLightbox = modules.articles.mountArticleLightbox(page);
  const stopPlayLinks = modules.articles.mountArticlePlayLinks(page);
  const rail = page.querySelector<HTMLElement>(':scope > .article-variant-sidebar');
  const railThumbnails = rail ? modules.articles.mountArticleThumbnails(rail) : [];
  return () => {
    stopLightbox();
    stopPlayLinks();
    for (const controller of railThumbnails) controller.destroy();
  };
}

/** Mounts the widgets, TOC tracking and thumbnails of everything in the page
 *  except the variant rail; returns their teardown. */
function mountArticleContent(modules: ArticleModules, page: HTMLElement): () => void {
  const content = [...page.children].filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement && !el.classList.contains('article-variant-sidebar'),
  );
  const controllers = content.flatMap((el) => [
    ...modules.articles.mountPendingWidgets(el),
    ...modules.articles.mountArticleThumbnails(el),
  ]);
  let stopEnhancements = modules.articles.mountArticleEnhancements(page);
  // A rules page's Recommended studies section (#1480) arrives after the page:
  // once it is drawn, the table-of-contents tracking re-mounts to include its
  // heading. The study cards load only on a page that has the slot.
  let live = true;
  let stopStudies = (): void => {};
  if (page.querySelector('.article-rules-studies-slot')) {
    void import('./rules-studies.js').then(({ mountRulesStudies }) => {
      if (!live) return;
      stopStudies = mountRulesStudies(page, () => {
        if (!live) return;
        stopEnhancements();
        stopEnhancements = modules.articles.mountArticleEnhancements(page);
      });
    });
  }
  return () => {
    live = false;
    stopStudies();
    stopEnhancements();
    for (const controller of controllers) controller.destroy();
  };
}

// --- in-place article navigation ---------------------------------------------
// A link from one article to another was a full document load: the prerendered
// HTML painted, then the client rebuilt the whole page (and on a rules page the
// rail jumped back to its top). A plain click from an article to another
// article of the same locale now swaps the page in place under the site nav;
// between two rules pages the rail element itself stays, with its scroll and
// thumbnails. Anything else (a modified click, a cross-locale link, an alias or
// an article this build does not show) keeps the browser's own navigation, so
// the server answers it as it would a typed address.

const ARTICLE_PATH = /^(\/zh-han[st])?\/(blog|rules)\/([^/]+)$/;

type ArticleRoute = {
  prefix: string;
  base: 'blog' | 'rules';
  slug: string;
  lang: ArticleLangOrNull;
};

/** The article a path names (/blog/<slug> or /rules/<slug>, either with an
 *  optional /zh-hans or /zh-hant prefix); null for any other path. Mirrors
 *  main.ts's articleSlugFromPath/articleLangFromPath. */
export function articleRoute(pathname: string): ArticleRoute | null {
  const match = pathname.match(ARTICLE_PATH);
  if (!match) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(match[3]!);
  } catch {
    return null;
  }
  const prefix = match[1] ?? '';
  const lang = prefix === '/zh-hans' ? 'zh-Hans' : prefix === '/zh-hant' ? 'zh-Hant' : null;
  return { prefix, base: match[2] as ArticleRoute['base'], slug, lang };
}

/** The rules article a path names, with its locale prefix; null for any other
 *  path. */
export function rulesArticleRoute(
  pathname: string,
): { prefix: string; slug: string; lang: ArticleLangOrNull } | null {
  const route = articleRoute(pathname);
  if (route?.base !== 'rules') return null;
  return { prefix: route.prefix, slug: route.slug, lang: route.lang };
}

/** True when `route` is an article's own address: a registered slug (not an
 *  alias the server redirects) under its kind's base. */
function isCanonicalArticleRoute(modules: ArticleModules, route: ArticleRoute): boolean {
  const article = modules.findArticle(route.slug);
  if (!article || article.slug !== route.slug) return false;
  return (article.kind === 'rules' ? 'rules' : 'blog') === route.base;
}

let articleNavInstalled = false;
let articleNavPushed = false;

function installArticleLinkNavigation(): void {
  if (articleNavInstalled) return;
  articleNavInstalled = true;
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const current = mountedArticle;
    if (!current?.root.isConnected) return;
    const link = (event.target as Element | null)?.closest?.('a[href]');
    if (!(link instanceof HTMLAnchorElement) || !current.root.contains(link)) return;
    if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    const target = articleRoute(url.pathname);
    const here = articleRoute(window.location.pathname);
    if (!target || !here || target.prefix !== here.prefix) return;
    if (url.pathname === window.location.pathname) {
      // A #fragment on the page on screen: the browser scrolls to it.
      if (url.hash) return;
      event.preventDefault();
      window.scrollTo(0, 0);
      return;
    }
    if (!isCanonicalArticleRoute(current.modules, target)) return;
    event.preventDefault();
    if (!swapArticle(target.slug, target.lang)) {
      window.location.assign(url.href);
      return;
    }
    window.history.pushState({ article: true }, '', `${url.pathname}${url.search}${url.hash}`);
    articleNavPushed = true;
    window.scrollTo(0, 0);
    afterArticleSwap();
  });
  window.addEventListener('popstate', () => {
    const current = mountedArticle;
    const here = articleRoute(window.location.pathname);
    // A hash step within the page on screen: the browser scrolls it.
    if (here && current && here.slug === current.slug && here.lang === current.lang) return;
    if (
      here &&
      current &&
      here.lang === current.lang &&
      isCanonicalArticleRoute(current.modules, here) &&
      swapArticle(here.slug, here.lang)
    ) {
      afterArticleSwap();
    } else if (articleNavPushed) {
      window.location.reload();
    }
  });
}

/** Replaces the mounted article page with `slug`'s in place, under the same
 *  site nav. Between two pages that both carry the variant rail, the rail
 *  element stays and only the content columns swap. False when no article is
 *  mounted or the target would not render (not found, not shown in this
 *  build): the caller then loads the page instead. */
export function swapArticle(slug: string, lang?: ArticleLangOrNull): boolean {
  const current = mountedArticle;
  if (!current?.root.isConnected) return false;
  const main = current.root.querySelector<HTMLElement>(':scope > main.article-page');
  if (!main) return false;
  const { modules } = current;
  const next = modules.articles.buildArticlePage(slug, lang ?? undefined);
  if (!next.dataset.articleSlug) return false;
  const rail = main.querySelector<HTMLElement>(':scope > .article-variant-sidebar');
  const nextRail = next.querySelector(':scope > .article-variant-sidebar');

  current.teardown();
  applyArticleChrome(modules, slug, lang);
  if (rail && nextRail) {
    nextRail.remove();
    main.className = next.className;
    for (const key of Object.keys(main.dataset)) delete main.dataset[key];
    Object.assign(main.dataset, next.dataset);
    main.replaceChildren(rail, ...next.children);
    for (const link of rail.querySelectorAll<HTMLAnchorElement>('a.article-variant-link')) {
      const active =
        rulesArticleRoute(new URL(link.href, window.location.href).pathname)?.slug === slug;
      link.classList.toggle('active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    current.teardown = mountArticleContent(modules, main);
  } else {
    current.teardownPage();
    main.replaceWith(next);
    current.teardownPage = mountArticlePage(modules, next);
    current.teardown = mountArticleContent(modules, next);
  }
  current.slug = slug;
  current.lang = lang ?? null;
  return true;
}

function afterArticleSwap(): void {
  const path = window.location.pathname;
  // A page load counts one pageview (main.ts); a swap is a page too.
  track('$pageview', { path });
  scrollToLocationHash();
  void syncHeadFromPrerender(path);
}

// Canonical, hreflang, description, Open Graph and structured data are baked
// per page by the prerender and nowhere else, so the swap copies them from the
// target's own baked HTML rather than re-deriving them. A response with no
// canonical (the dev server's client shell) is not a baked page and is skipped,
// as is one that lands after the reader has moved on.
const SYNCED_HEAD_SELECTOR = [
  'meta[name="description"]',
  'meta[property^="og:"]',
  'meta[name^="twitter:"]',
  'link[rel="canonical"]',
  'link[rel="alternate"][hreflang]',
  'script[type="application/ld+json"]',
].join(', ');

export async function syncHeadFromPrerender(path: string): Promise<void> {
  try {
    const response = await fetch(path, { headers: { accept: 'text/html' } });
    if (!response.ok) return;
    const baked = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (window.location.pathname !== path) return;
    if (!baked.head.querySelector('link[rel="canonical"]')) return;
    for (const el of document.head.querySelectorAll(SYNCED_HEAD_SELECTOR)) el.remove();
    for (const el of baked.head.querySelectorAll(SYNCED_HEAD_SELECTOR)) {
      document.head.append(document.importNode(el, true));
    }
  } catch {
    // The swap already showed the page; stale meta is all a failure costs.
  }
}

function buildAbout(locale: Locale = currentLocale()): HTMLElement {
  const section = document.createElement('section');
  section.className = 'site-section about-section';
  section.id = 'about';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('about.heading', {}, locale);

  const mission = aboutParagraph([t('about.mission', {}, locale)]);
  mission.className = 'about-mission';

  const promise = aboutParagraph([t('about.promise', {}, locale)]);
  promise.className = 'about-promise';

  const lede = aboutParagraph([t('about.lede', {}, locale)]);

  const whyHeading = aboutSubheading(t('about.whyHeading', {}, locale));
  const whyP = aboutParagraph([t('about.whyBody', {}, locale)]);

  const rulesHeading = aboutSubheading(t('about.darkChessHeading', {}, locale));
  const rulesP = aboutParagraph([t('about.darkChessBody', {}, locale)]);

  const featuresHeading = aboutSubheading(t('about.playStudyHeading', {}, locale));
  const featuresP = aboutParagraph([t('about.playStudyBody', {}, locale)]);

  const fairnessHeading = aboutSubheading(t('about.trustHeading', {}, locale));
  const fairnessP = aboutParagraph([t('about.trustBody', {}, locale)]);

  const engineHeading = aboutSubheading(t('about.enginesHeading', {}, locale));
  const engineP = aboutParagraph([t('about.enginesBody', {}, locale)]);
  engineP.append(
    ' ',
    aboutLink(t('champions.heading', {}, locale), localizedHref('/champions', locale)),
  );

  const communityHeading = aboutSubheading(t('about.communityHeading', {}, locale));
  const communityP = aboutParagraph([t('about.communityBody', {}, locale)]);
  communityP.append(
    ' ',
    aboutLink(t('creators.heading', {}, locale), localizedHref('/creators', locale)),
  );

  const oss1Heading = aboutSubheading(t('about.openSourceHeading', {}, locale));
  const oss1P = aboutParagraph([
    t('about.openSourcePrefix', {}, locale),
    aboutExternalLink('GitHub', GITHUB_URL),
    t('about.openSourceMiddle', {}, locale),
    aboutLink(t('footer.source', {}, locale), '/source'),
    t('about.openSourceSuffix', {}, locale),
  ]);

  const whoHeading = aboutSubheading(t('about.whoHeading', {}, locale));
  whoHeading.id = 'who';
  const whoP = aboutParagraph([t('about.whoBody', {}, locale)]);
  // Chinese runs on without spaces after 。 and ：.
  const gap = locale === 'en' ? ' ' : '';
  whoP.append(
    gap,
    t('about.whoSitePrefix', {}, locale),
    gap,
    aboutExternalLink('brianhliou.com', SITE_AUTHOR.sameAs),
  );

  const articlesHeading = aboutSubheading(t('about.articlesHeading', {}, locale));
  articlesHeading.id = 'articles';
  const articlesP = aboutParagraph([t('about.articlesBody', {}, locale)]);

  section.append(
    heading,
    mission,
    promise,
    lede,
    whyHeading,
    whyP,
    rulesHeading,
    rulesP,
    featuresHeading,
    featuresP,
    fairnessHeading,
    fairnessP,
    engineHeading,
    engineP,
    communityHeading,
    communityP,
    oss1Heading,
    oss1P,
    whoHeading,
    whoP,
    buildMessageHostRow(locale).el,
    articlesHeading,
    articlesP,
  );
  return section;
}

function aboutSubheading(text: string): HTMLElement {
  const h = document.createElement('h2');
  h.className = 'about-subheading';
  h.textContent = text;
  return h;
}

function aboutParagraph(parts: Array<string | Node>): HTMLParagraphElement {
  const p = document.createElement('p');
  for (const part of parts) {
    p.append(typeof part === 'string' ? document.createTextNode(part) : part);
  }
  return p;
}

function aboutLink(label: string, href: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.href = href;
  a.textContent = label;
  return a;
}

function aboutExternalLink(label: string, href: string): HTMLAnchorElement {
  const a = aboutLink(label, href);
  a.target = '_blank';
  a.rel = 'noreferrer noopener';
  return a;
}

function buildSource(locale: Locale = currentLocale()): HTMLElement {
  const section = document.createElement('section');
  section.className = 'site-section source-section';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('source.heading', {}, locale);

  const intro = document.createElement('p');
  intro.textContent = t('source.intro', {}, locale);

  const source = sourceBlock(t('source.projectSource', {}, locale), [
    linkLine(t('source.githubRepository', {}, locale), GITHUB_URL),
    textLine(t('source.licenseAgpl', {}, locale)),
    textLine(t('source.noWarranty', {}, locale)),
    aboutLink(t('developers.heading', {}, locale), localizedHref('/developers', locale)),
    aboutLink(t('apiDocs.heading', {}, locale), localizedHref('/api-docs', locale)),
    aboutLink(t('data.heading', {}, locale), localizedHref('/data', locale)),
    aboutLink(t('contribute.heading', {}, locale), localizedHref('/contribute', locale)),
    aboutLink(t('thanks.heading', {}, locale), localizedHref('/thanks', locale)),
  ]);

  const thirdParty = sourceBlock(t('source.thirdParty', {}, locale), [
    // Pikafish runs the top xiangqi bot and all xiangqi analysis; credited with
    // its home page and the CC0 Fairy-Stockfish net it runs on here (not
    // Pikafish's own weights, which are not licensed for commercial use).
    pikafishCreditLine(locale),
    // The exact source of the three engines we build from upstream: our copy,
    // tagged at the pinned commit, beside each upstream credit (engine-credits.ts).
    linkLine(t('source.pikafishCopy', {}, locale), PIKAFISH_SOURCE_URL),
    // The xiangqi ladder below Pikafish and the Duck Xiangqi and Crazyhouse Xiangqi
    // bots run upstream Fairy-Stockfish builds (fairy-stockfish-*.ref); uncredited
    // until 2026-10-17.
    linkLine(
      t('source.fairyStockfish', {}, locale),
      'https://github.com/fairy-stockfish/Fairy-Stockfish',
    ),
    linkLine(t('source.fairyStockfishCopy', {}, locale), FAIRY_STOCKFISH_SOURCE_URL),
    // The two patched GPL builds the browser runs for analysis: each README beside
    // the files carries the licence, the patch, the build recipe and the pinned
    // upstream commit, and /source is where a reader finds them (GPL-3.0 s6).
    linkLine(t('source.fairyStockfishBrowser', {}, locale), '/engine/fairy-stockfish/README.md'),
    linkLine(t('source.pikafishBrowser', {}, locale), '/engine/pikafish/README.md'),
    // Its authors asked for a credit with a link (lxsgx23/AB-JChess#1).
    linkLine(t('source.abJchess', {}, locale), 'https://github.com/lxsgx23/AB-JChess'),
    // Its WebAssembly build and corresponding source (#800), the jieqi analysis
    // default. Always listed: the build ships in every bundle, and
    // `?engine=abjchess` runs it even in a build that switched it off.
    linkLine(t('source.abJchessBrowser', {}, locale), ABJCHESS_BROWSER_BUILD_URL),
    // jqe (MIT, devinokeefe/jieqi), credited with a link like AB-JChess, in the same
    // VITE_JQE_ENABLED build that offers it.
    ...(jqeEnabled()
      ? [linkLine(t('source.jqe', {}, locale), 'https://github.com/devinokeefe/jieqi')]
      : []),
    // Pinned jieqi NNUE fork (pikafish-jieqi.ref): jieqi Levels 1-8 and the browser
    // ceval, on its independently trained MIT net. Each jieqi line names the bot
    // it plays, never a rank: rankings move with each engine release (2026-11-25).
    linkLine(t('source.pikafishJieqi', {}, locale), PIKAFISH_JIEQI_BUILD_URL),
    // Rapfi's code, networks and reproducible browser build follow the Gomoku gate.
    ...(gomokuEnabled()
      ? [
          linkLine(t('source.rapfi', {}, locale), RAPFI_REPO_URL),
          linkLine(t('source.rapfiCopy', {}, locale), RAPFI_SOURCE_URL),
          linkLine(t('source.rapfiNetworks', {}, locale), RAPFI_NETWORKS_LICENSE_URL),
          linkLine(t('source.rapfiBuild', {}, locale), RAPFI_BUILD_URL),
        ]
      : []),
    // The top jungle bot (#434): engine, the engine it is built on, and the net's
    // source, each linked; hzyhhzy agreed to it running here credited (hzyhhzy/KataGomo#12).
    linkLine(
      t('source.katagomo', {}, locale),
      'https://github.com/hzyhhzy/KataGomo/tree/AnimalChess2025',
    ),
    linkLine(t('source.katago', {}, locale), 'https://github.com/lightvector/KataGo'),
    ...(goEnabled()
      ? [
          linkLine(t('source.katagoGo', {}, locale), KATAGO_REPO_URL),
          linkLine(t('source.katagoNetworks', {}, locale), KATAGO_NETWORKS_LICENSE_URL),
          // The browser build behind the Go analysis board: recipe, licences, net.
          linkLine(t('source.katagoGoBrowser', {}, locale), KATAGO_BROWSER_BUILD_URL),
        ]
      : []),
    linkLine(t('source.dandelion', {}, locale), 'https://github.com/lxsgx23/Dandelion-Chess'),
    // The chess bot's native build (stockfish.ref), unmodified upstream.
    linkLine(
      t('source.stockfish', {}, locale),
      'https://github.com/official-stockfish/Stockfish/tree/cb3d4ee9b47d0c5aae855b12379378ea1439675c',
    ),
    // The tablebase in the explorer pane and practice grading read chessdb.cn
    // (through our server); credited with a link like the engines.
    linkLine(t('source.chessdb', {}, locale), 'https://www.chessdb.cn/'),
    textLine(t('source.chessground', {}, locale)),
    textLine(t('source.chessops', {}, locale)),
    // The six third-party xiangqi piece sets (five from 2026-10-08, Bold from
    // 2026-11-24); sources and licences sit beside the files in
    // public/piece-sets/xiangqi/<id>/README.md. Wood is CC BY 4.0, so its credit
    // names the author and links the licence; so does the Pine board, whose
    // grain comes from the same author. The Green board takes its colours from
    // an AGPL pychess-variants board.
    linkLine(t('source.pieceSetLacquer', {}, locale), PIECE_SET_SOURCE_URLS.lacquer),
    woodPieceSetCreditLine(locale),
    linkLine(t('source.pieceSetBook', {}, locale), PIECE_SET_SOURCE_URLS.book),
    linkLine(t('source.pieceSetBrush', {}, locale), PIECE_SET_SOURCE_URLS.brush),
    linkLine(t('source.pieceSetClerical', {}, locale), PIECE_SET_SOURCE_URLS.clerical),
    linkLine(t('source.pieceSetBold', {}, locale), PIECE_SET_SOURCE_URLS['2dhanzi']),
    linkLine(t('source.boardGreen', {}, locale), BOARD_SOURCE_URLS.green),
    pineBoardCreditLine(locale),
    // Chess pieces, sounds and fonts were credited only in public/*/CREDITS.md,
    // which nothing links to (2026-10-17).
    linkLine(
      t('source.chessPieceSets', {}, locale),
      'https://github.com/lichess-org/lila/tree/master/public/piece',
    ),
    linkLine(t('source.sounds', {}, locale), 'https://github.com/lichess-org/lila'),
    textLine(t('source.fonts', {}, locale)),
  ]);

  const identity = sourceBlock(t('source.projectIdentity', {}, locale), [
    textLine(t('source.identityAssets', {}, locale)),
    textLine(t('source.identityForksName', {}, locale)),
    textLine(t('source.identityForksBrand', {}, locale)),
  ]);

  section.append(heading, intro, source, thirdParty, identity);
  return section;
}

function buildFaq(locale: Locale = currentLocale()): HTMLElement {
  const section = document.createElement('section');
  section.className = 'site-section faq-section';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('faq.heading', {}, locale);

  // Playing online first: what a searcher for 象棋在线 / "xiangqi online" asks
  // before a first game. These sat on the homepage for a day (2026-09-25) and
  // moved here: the homepage stays the product, this page answers questions.
  const playQuestions = [
    ['faq.playWebQuestion', 'faq.playWebAnswer'],
    ['faq.playComputerQuestion', 'faq.playComputerAnswer'],
    ['faq.playFriendQuestion', 'faq.playFriendAnswer'],
    ['faq.playOtherQuestion', 'faq.playOtherAnswer'],
    ['faq.playReviewQuestion', 'faq.playReviewAnswer'],
  ] as const;
  const playBlock: HTMLElement[] = [];
  for (const [questionKey, answerKey] of playQuestions) {
    playBlock.push(aboutSubheading(t(questionKey, {}, locale)));
    const answer: Array<string | Node> = [t(answerKey, {}, locale)];
    if (answerKey === 'faq.playComputerAnswer') {
      answer.push(
        ' ',
        aboutLink(t('faq.playBotsLink', {}, locale), localizedHref('/bots', locale)),
      );
    }
    playBlock.push(aboutParagraph(answer));
  }

  const q1 = aboutSubheading(t('faq.darkChessQuestion', {}, locale));
  const a1 = aboutParagraph([
    t('faq.darkChessPrefix', {}, locale),
    aboutLink(t('faq.rulesReference', {}, locale), '/rules'),
    t('faq.darkChessSuffix', {}, locale),
  ]);

  const qAccount = aboutSubheading(t('faq.accountQuestion', {}, locale));
  const aAccount = aboutParagraph([t('faq.accountAnswer', {}, locale)]);

  const q2 = aboutSubheading(t('faq.contactQuestion', {}, locale));
  const a2 = aboutParagraph([
    t('faq.contactPrefix', {}, locale),
    aboutExternalLink('GitHub', GITHUB_URL),
    t('faq.contactMiddle', {}, locale),
    aboutLink(t('faq.contactLink', {}, locale), '/contact'),
    t('faq.contactSuffix', {}, locale),
  ]);

  const q3 = aboutSubheading(t('faq.cheatingQuestion', {}, locale));
  const a3 = aboutParagraph([
    t('faq.cheatingPrefix', {}, locale),
    aboutExternalLink(t('faq.openSource', {}, locale), GITHUB_URL),
    t('faq.cheatingSuffix', {}, locale),
  ]);

  const q4 = aboutSubheading(t('faq.enginesQuestion', {}, locale));
  const a4 = aboutParagraph([t('faq.enginesAnswer', {}, locale)]);

  const qWatch = aboutSubheading(t('faq.liveWatchQuestion', {}, locale));
  const aWatch = aboutParagraph([t('faq.liveWatchAnswer', {}, locale)]);

  const q5 = aboutSubheading(t('faq.ratedQuestion', {}, locale));
  const a5 = aboutParagraph([t('faq.ratedAnswer', {}, locale)]);

  const qLibrary = aboutSubheading(t('faq.libraryQuestion', {}, locale));
  const aLibrary = aboutParagraph([t('faq.libraryAnswer', {}, locale)]);
  const aLibraryExplorer = aboutParagraph([t('faq.libraryExplorer', {}, locale)]);

  section.append(
    heading,
    ...playBlock,
    q1,
    a1,
    qAccount,
    aAccount,
    q2,
    a2,
    q3,
    a3,
    q4,
    a4,
    qWatch,
    aWatch,
    q5,
    a5,
    qLibrary,
    aLibrary,
    aLibraryExplorer,
  );
  return section;
}

function buildTerms(locale: Locale = currentLocale()): HTMLElement {
  const section = document.createElement('section');
  section.className = 'site-section terms-section';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('terms.heading', {}, locale);

  const intro = aboutParagraph([t('terms.intro', {}, locale)]);

  const h1 = aboutSubheading(t('terms.offeredHeading', {}, locale));
  const p1 = aboutParagraph([t('terms.offeredBody', {}, locale)]);

  const h2 = aboutSubheading(t('terms.anonymousHeading', {}, locale));
  const p2 = aboutParagraph([t('terms.anonymousBody', {}, locale)]);

  const h3 = aboutSubheading(t('terms.acceptableHeading', {}, locale));
  const p3 = aboutParagraph([t('terms.acceptableBody', {}, locale)]);

  const hr1 = aboutSubheading(t('terms.ratedAccountHeading', {}, locale));
  const pr1 = aboutParagraph([t('terms.ratedAccountBody', {}, locale)]);

  const hr2 = aboutSubheading(t('terms.ratingsHeading', {}, locale));
  const pr2 = aboutParagraph([t('terms.ratingsBody', {}, locale)]);

  const hr3 = aboutSubheading(t('terms.fairPlayHeading', {}, locale));
  const pr3 = aboutParagraph([t('terms.fairPlayBody', {}, locale)]);

  const hr4 = aboutSubheading(t('terms.integrityHeading', {}, locale));
  const pr4 = aboutParagraph([
    t('terms.integrityPrefix', {}, locale),
    aboutLink(t('terms.privacyLink', {}, locale), '/privacy'),
    t('terms.integritySuffix', {}, locale),
  ]);

  const h4 = aboutSubheading(t('terms.finishedGamesHeading', {}, locale));
  const p4 = aboutParagraph([
    t('terms.finishedGamesPrefix', {}, locale),
    aboutExternalLink(
      t('terms.ccByLink', {}, locale),
      'https://creativecommons.org/licenses/by/4.0/',
    ),
    t('terms.finishedGamesMiddle', {}, locale),
    aboutLink(t('terms.contactLink', {}, locale), '/contact'),
    t('terms.finishedGamesSuffix', {}, locale),
  ]);

  const hp1 = aboutSubheading(t('terms.patronHeading', {}, locale));
  const pp1 = aboutParagraph([
    t('terms.patronPrefix', {}, locale),
    aboutLink(t('terms.patronLink', {}, locale), '/patron'),
    t('terms.patronSuffix', {}, locale),
  ]);

  const hp2 = aboutSubheading(t('terms.refundHeading', {}, locale));
  const pp2 = aboutParagraph([
    t('terms.refundPrefix', {}, locale),
    aboutLink(t('terms.contactLink', {}, locale), '/contact'),
    t('terms.refundSuffix', {}, locale),
  ]);

  const h5 = aboutSubheading(t('terms.openSourceHeading', {}, locale));
  const p5 = aboutParagraph([
    t('terms.openSourcePrefix', {}, locale),
    aboutLink(t('terms.sourceLink', {}, locale), '/source'),
    t('terms.openSourceSuffix', {}, locale),
  ]);

  section.append(
    heading,
    intro,
    h1,
    p1,
    h2,
    p2,
    h3,
    p3,
    hr1,
    pr1,
    hr2,
    pr2,
    hr3,
    pr3,
    hr4,
    pr4,
    h4,
    p4,
    hp1,
    pp1,
    hp2,
    pp2,
    h5,
    p5,
  );
  return section;
}

function buildPrivacy(locale: Locale = currentLocale()): HTMLElement {
  const section = document.createElement('section');
  section.className = 'site-section terms-section';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('privacy.heading', {}, locale);

  const intro = aboutParagraph([t('privacy.intro', {}, locale)]);

  const h1 = aboutSubheading(t('privacy.collectHeading', {}, locale));
  const p1 = aboutParagraph([t('privacy.collectBody', {}, locale)]);

  const h2 = aboutSubheading(t('privacy.noDoHeading', {}, locale));
  const p2 = aboutParagraph([t('privacy.noDoBody', {}, locale)]);

  const h3 = aboutSubheading(t('privacy.publicGamesHeading', {}, locale));
  const p3 = aboutParagraph([
    t('privacy.publicGamesPrefix', {}, locale),
    aboutLink(t('privacy.downloadsLink', {}, locale), '/data'),
    t('privacy.publicGamesMiddle', {}, locale),
    aboutExternalLink(
      t('privacy.ccByLink', {}, locale),
      'https://creativecommons.org/licenses/by/4.0/',
    ),
    t('privacy.publicGamesSuffix', {}, locale),
  ]);

  const h4 = aboutSubheading(t('privacy.promisesHeading', {}, locale));
  const p4 = aboutParagraph([t('privacy.promisesBody', {}, locale)]);

  section.append(heading, intro, h1, p1, h2, p2, h3, p3, h4, p4);
  return section;
}

function sourceBlock(titleText: string, lines: HTMLElement[]): HTMLElement {
  const block = document.createElement('section');
  block.className = 'source-block';
  const title = document.createElement('h2');
  title.textContent = titleText;
  const list = document.createElement('ul');
  for (const line of lines) {
    const item = document.createElement('li');
    item.append(line);
    list.append(item);
  }
  block.append(title, list);
  return block;
}

function textLine(value: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.textContent = value;
  return span;
}

function pikafishCreditLine(locale: Locale): HTMLSpanElement {
  const line = document.createElement('span');
  line.className = 'source-credit-pikafish';
  line.append(
    linkLine(t('source.pikafish', {}, locale), PIKAFISH_REPO_URL),
    ' ',
    linkLine(t('source.pikafishSite', {}, locale), PIKAFISH_SITE_URL),
    ' · ',
    linkLine(t('source.pikafishNet', {}, locale), XIANGQI_CC0_NET_URL),
  );
  return line;
}

const PYCHESS_XIANGQI_PIECES_URL =
  'https://github.com/gbtami/pychess-variants/tree/master/static/images/pieces/xiangqi';

export const PIECE_SET_SOURCE_URLS = {
  lacquer: `${PYCHESS_XIANGQI_PIECES_URL}/playok`,
  wood: 'https://github.com/Kadagaden/chess-pieces/tree/master/xiangqi_gmchess_style_wood',
  book: 'https://www.babelstone.co.uk/Fonts/Xiangqi.html',
  brush: `${PYCHESS_XIANGQI_PIECES_URL}/hnzw`,
  clerical: `${PYCHESS_XIANGQI_PIECES_URL}/lishuw`,
  '2dhanzi': `${PYCHESS_XIANGQI_PIECES_URL}/2dhanzi`,
} as const;

// Pinned to the commits the boards were drawn from (piece-sets/CREDITS.md).
export const BOARD_SOURCE_URLS = {
  green:
    'https://github.com/gbtami/pychess-variants/blob/5ebec9241a4a344204d63feaaeeee2549bd949ac/static/images/board/xiangqic.svg',
  pine: 'https://github.com/Kadagaden/chess-pieces/blob/b035b0cc6a68e9fb99c872c8fe073c3ae3eba8a0/boards/xiangqi_gmchess_wood.svg',
} as const;

const CC_BY_4_URL = 'https://creativecommons.org/licenses/by/4.0/';

function woodPieceSetCreditLine(locale: Locale): HTMLSpanElement {
  const line = document.createElement('span');
  line.className = 'source-credit-wood';
  line.append(
    linkLine(t('source.pieceSetWood', {}, locale), PIECE_SET_SOURCE_URLS.wood),
    ' · ',
    linkLine(t('source.pieceSetWoodLicense', {}, locale), CC_BY_4_URL),
  );
  return line;
}

function pineBoardCreditLine(locale: Locale): HTMLSpanElement {
  const line = document.createElement('span');
  line.className = 'source-credit-wood';
  line.append(
    linkLine(t('source.boardPine', {}, locale), BOARD_SOURCE_URLS.pine),
    ' · ',
    linkLine(t('source.pieceSetWoodLicense', {}, locale), CC_BY_4_URL),
  );
  return line;
}

function linkLine(label: string, href: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noreferrer noopener';
  link.textContent = label;
  return link;
}

function buildNotFound(locale: Locale = currentLocale()): HTMLElement {
  const section = document.createElement('section');
  section.className = 'site-section not-found-section';

  const code = document.createElement('div');
  code.className = 'not-found-code';
  code.setAttribute('aria-hidden', 'true');
  code.textContent = '404';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading not-found-heading';
  heading.textContent = t('notFound.heading', {}, locale);

  const lede = document.createElement('p');
  lede.className = 'not-found-lede';
  lede.textContent = t('notFound.lede', {}, locale);

  const home = aboutLink(t('notFound.homeCta', {}, locale), '/');
  home.className = 'not-found-cta';

  const quick = document.createElement('nav');
  quick.className = 'not-found-links';
  quick.setAttribute('aria-label', t('notFound.quickLinks', {}, locale));
  for (const [labelKey, href] of [
    ['nav.play', '/'],
    ['nav.rules', '/rules'],
    ['nav.watch', '/watch'],
    ['nav.puzzles', '/puzzles'],
  ] as const) {
    quick.append(aboutLink(t(labelKey, {}, locale), href));
  }

  const contact = document.createElement('p');
  contact.className = 'not-found-contact';
  contact.append(
    document.createTextNode(t('notFound.stillLost', {}, locale)),
    aboutLink(t('notFound.contact', {}, locale), '/contact'),
    document.createTextNode(t('notFound.suffix', {}, locale)),
  );

  section.append(code, heading, lede, home, quick, contact);
  return section;
}

export function renderAboutShellForPrerender(locale: Locale): Promise<string> {
  return prerenderMount(locale, mountAbout);
}

export function renderSourceShellForPrerender(locale: Locale): Promise<string> {
  return prerenderMount(locale, mountSource);
}

export function renderFaqShellForPrerender(locale: Locale): Promise<string> {
  return prerenderMount(locale, mountFaq);
}

export function renderTermsShellForPrerender(locale: Locale): Promise<string> {
  return prerenderMount(locale, mountTerms);
}

export function renderPrivacyShellForPrerender(locale: Locale): Promise<string> {
  return prerenderMount(locale, mountPrivacy);
}

export function renderContactShellForPrerender(locale: Locale): Promise<string> {
  return prerenderMount(locale, (root) => {
    const contact = buildContact(null, false, locale).el;
    // Inert crawler copy includes the hints a visitor sees in empty fields.
    // Attribute-only placeholders contribute no text to a no-JS reader.
    for (const field of contact.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input[placeholder],textarea[placeholder]',
    ))
      field.replaceWith(document.createTextNode(field.placeholder));
    // The anti-spam field is deliberately absent from the visible page.
    contact.querySelector('label[aria-hidden="true"]')?.remove();
    root.classList.add('landing-page', 'contact-route');
    root.append(buildNav(locale), buildStaticPageLayout('contact', contact, locale));
  });
}
