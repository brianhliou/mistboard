import { piecesToBoard, renderBoardComposition } from '@mistboard/board-render';
import {
  mountThumbnailBoard,
  type ThumbnailBoardController,
} from '@mistboard/board-render/interactive';
import {
  type Color,
  canonicalVariantOrderIndex,
  EMBED_DEFAULT_HEIGHT,
  EMBED_DEFAULT_WIDTH,
  type GameSpecId,
  isRetiredGameSpec,
  type Square,
} from '@mistboard/game';
import { track } from './analytics.js';
import { articleListable } from './articles/blog-listing.js';
import {
  CONTENT_LANGUAGE_INDEXES,
  contentLanguageIndexPath,
  contentLanguagePosts,
} from './articles/content-language-index.js';
import {
  type ContentLanguage,
  LANGUAGE_ENDONYMS,
  languagePartnersOf,
} from './articles/language-pairs.js';
import { articleIsLive } from './articles/publish-time.js';
import {
  articleMadeWithNote,
  CONTENT_LANGUAGE_DRAFTED_TRANSLATED,
  hasSiteByline,
  SITE_AUTHOR,
} from './articles/site-author.js';
import { makeFigureZoomable } from './figure-lightbox.js';
import { buildPhoneArticleRow } from './landing-phone-articles.js';
import { landingPhoneMediaQuery } from './site-shell.js';
import './community-rail.css';
import './articles.css';
import './hover-grammar.css';
import { trackArticleDecisionFrame } from './article-embed-engagement.js';
import type { ArticleLang } from './article-i18n.js';
import {
  localizedArticleHref,
  publishedArticleLang,
  translateArticle,
  translateArticleText,
} from './article-i18n-runtime.js';
import { createStepCard } from './article-step-card.js';
import {
  type AnimatedSvgBlock,
  type Article,
  type ArticleBlock,
  type ArticleSection,
  type ArticleThumbnail,
  type AtomicXiangqiReplayBlock,
  articles,
  type BanqiReplayBlock,
  type BilibiliBlock,
  type ChessReplayBlock,
  type CodeBlock,
  type CrazyhouseXiangqiReplayBlock,
  type CtaBlock,
  type DuckXiangqiReplayBlock,
  type EmbedBlock,
  type FaqBlock,
  type FortressXiangqiReplayBlock,
  findArticle,
  type HordeXiangqiReplayBlock,
  type ImageFigureBlock,
  type ImageRowBlock,
  type InteractiveBlock,
  type JieqiReplayBlock,
  type JungleFlipReplayBlock,
  type JungleReplayBlock,
  type ListBlock,
  type LiveBoardsBlock,
  type RawSvgBlock,
  type RawSvgStepperBlock,
  type RawSvgStepperStep,
  type StaticBoardsBlock,
  type StepGameSetBlock,
  type SubHeadingBlock,
  type SvgRowBlock,
  type TableBlock,
  type TableRowDiagram,
  type TimelineBlock,
  withXiangqiBoardArt,
  withXiangqiBoardLayout,
  withXiangqiPieceSet,
  type XiangqiReplayBlock,
} from './articles-data.js';
import { variantDiagramGlides } from './board-anim.js';
import { autosizeEmbedFrame } from './embed/embed-autosize.js';
import { embedPathWithSolutionHidden } from './embed/embed-route.js';
import { ffqBanqiOffered } from './ffq-banqi-access.js';
import { variantNameKeyForSpecId } from './game-display.js';
import {
  homeArticleThumbSrc,
  LAZY_BACKGROUND_DATASET_KEY,
  mountLazyBackgrounds,
} from './home-article-thumb.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import { loadRuntimeEngineRosters } from './playable-engines-fetch.js';
import { prependTitleBadge } from './player-titles.js';
import { hasLikelyVariantGrant, variantGrantsResolvedEvent } from './signed-in-state.js';
import {
  readStoredXiangqiBoardLayout,
  readStoredXiangqiPieceSet,
  xiangqiAppearanceChangedEvent,
} from './theme.js';
import { threeKingdomsBanqiOffered } from './three-kingdoms-banqi-access.js';
import { renderPlaceholderVariantMarker, renderVariantMarker } from './variant-markers.js';
import type { VariantMiniId } from './variant-mini-boards.js';
import {
  gameSpecIdFromRulesSlug,
  isGameSpecId,
  rulesSlugPublicSurfaceEnabled,
  variantPlaytestSurfaceEnabled,
  variantPublicSurfaceEnabled,
  variantSupportsPve,
} from './variant-public-surfaces.js';
import { xiangqiBoardArtFromRoot } from './xiangqi-board-surface.js';
import { DEFAULT_XIANGQI_PIECE_SET, type XiangqiPieceSet } from './xiangqi-piece-sets.js';

// Nav + footer come from landing.ts. We avoid re-implementing them by accepting
// pre-built nodes from the caller — keeps this module standalone and testable.

export type ChromeNodes = {
  nav: HTMLElement;
  footer: HTMLElement;
};

// Production hides non-published articles from both the index list and direct
// URL access (the URL 404s). Dev shows everything so we can review outlines
// and drafts locally before promoting them. Vite injects import.meta.env.DEV
// as true in the dev server and false in the production build.
//
// A published article dated in the future is scheduled: hidden in production
// until its live moment (articles/publish-time.ts), visible in dev for review.
function isArticleVisibleInThisEnv(article: Article): boolean {
  if (import.meta.env.DEV) return true;
  return articleIsLive(article);
}

function isArticleListedInThisEnv(article: Article): boolean {
  if (!isArticleVisibleInThisEnv(article)) return false;
  // Shared with the feeds (articles/blog-listing.ts), so /feed.xml carries
  // exactly what /blog lists. It also drops a page written in a language the
  // interface does not speak: the index is one reader's shelf, and a Vietnamese
  // card in an English list is noise to everyone: an English reader cannot
  // read it, and a Vietnamese reader never sees the list, because they arrive
  // from a search for `luật cờ úp` straight onto the page. Search and the
  // sitemap are the discovery path for these, plus a link from the English
  // original; the index is not. Structural rather than per-file
  // (`showInIndex: false` on each) so the next translated page cannot forget it.
  if (!articleListable(article)) return false;
  if (
    article.kind === 'rules' &&
    !rulesSlugPublicSurfaceEnabled(article.gameSpecId ?? article.slug)
  ) {
    return false;
  }
  return true;
}

const ARTICLE_STATUS_KEYS: Record<'draft' | 'outline', I18nKey> = {
  draft: 'articles.status.draft',
  outline: 'articles.status.outline',
};

function articleLocale(lang?: ArticleLang): Locale {
  return lang ?? currentLocale();
}

function isArticleStatusBadge(status: Article['status']): status is 'draft' | 'outline' {
  return status === 'draft' || status === 'outline';
}

export type ArticleIndexView = 'community' | 'mistboard';

export function buildArticlesIndex(
  lang?: ArticleLang,
  view: ArticleIndexView = 'mistboard',
  topic?: string | null,
): HTMLElement {
  return buildContentIndex('article', lang, view, topic);
}

/**
 * Topic filters on the blog index: `/blog?topic=<id>` narrows the one list in
 * place, so a topic is data (an id, its chip label, which posts it holds), never
 * a page of its own, and the canonical /blog stays the only URL search sees.
 * Add a topic by adding an entry here; chips render in this order. Engineering
 * holds the posts tagged `topic: 'engineering'` (unset is a post for players). Deep dives reuses the homepage row tag, so a post tagged
 * for the deep-dives row is in the deep-dives topic with no second edit.
 */
export type ArticleTopic = {
  id: string;
  labelKey: I18nKey;
  matches: (article: Article) => boolean;
};

const isEngineeringArticle = (article: Article): boolean =>
  article.kind === 'article' && article.topic === 'engineering';

export const ARTICLE_TOPICS: readonly ArticleTopic[] = [
  {
    id: 'deep-dives',
    labelKey: 'articles.deepDives',
    matches: (article) => article.homeRow === 'deep-dives',
  },
  {
    id: 'engineering',
    labelKey: 'articles.topicEngineering',
    matches: isEngineeringArticle,
  },
];

export function articleTopicHref(topicId: string, locale: Locale = currentLocale()): string {
  return localizedHref(`/blog?topic=${encodeURIComponent(topicId)}`, locale);
}

/** The `?topic=` value of a search string, or null when it has none. */
export function articleTopicFromSearch(search: string): string | null {
  return new URLSearchParams(search).get('topic');
}

// The topics that narrow these posts: at least one post, and not every one. A
// topic with nothing in it gets no chip, and a link to it falls back to All: a
// filter must never open on an empty list while the posts exist one click away.
// A topic holding every post is All under another name, so it gets no chip
// either.
function articleTopicsWithPosts(entries: readonly Article[]): ArticleTopic[] {
  return ARTICLE_TOPICS.filter(
    (topic) =>
      entries.some((article) => topic.matches(article)) &&
      !entries.every((article) => topic.matches(article)),
  );
}

/**
 * The posts in the Featured row on /blog, in their `pinned` order: evergreen
 * posts search keeps sending readers to, so they stay findable once newer
 * posts push them down the dated list (where they still appear).
 */
export function pinnedArticles(entries: readonly Article[]): Article[] {
  return entries
    .filter(
      (article): article is Article & { kind: 'article'; pinned: number } =>
        article.kind === 'article' && typeof article.pinned === 'number',
    )
    .sort((a, b) => a.pinned - b.pinned || a.title.localeCompare(b.title));
}

function buildFeaturedRow(
  featured: readonly Article[],
  lang: ArticleLang | undefined,
  locale: Locale,
): HTMLElement {
  const section = document.createElement('section');
  section.className = 'articles-featured';
  const heading = document.createElement('h2');
  heading.className = 'articles-featured-heading';
  heading.id = 'articles-featured-heading';
  heading.textContent = t('articles.featured', {}, locale);
  section.setAttribute('aria-labelledby', heading.id);
  const list = document.createElement('ul');
  list.className = 'articles-featured-list';
  for (const article of featured) list.append(articleCard(article, lang));
  section.append(heading, list);
  return section;
}

function buildArticleTopicChips(
  topics: readonly ArticleTopic[],
  list: HTMLElement,
  locale: Locale,
  activeTopicId: string | null,
  featured: HTMLElement | null,
): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = 'articles-topic-chips';
  nav.setAttribute('aria-label', t('articles.topicsLabel', {}, locale));

  const chips: Array<{ topicId: string | null; link: HTMLAnchorElement }> = [
    {
      topicId: null,
      label: t('articles.topicAll', {}, locale),
      href: localizedHref('/blog', locale),
    },
    ...topics.map((topic) => ({
      topicId: topic.id,
      label: t(topic.labelKey, {}, locale),
      href: articleTopicHref(topic.id, locale),
    })),
  ].map(({ topicId, label, href }) => {
    const link = document.createElement('a');
    link.className = 'articles-topic-chip';
    link.href = href;
    link.textContent = label;
    link.dataset.topic = topicId ?? '';
    return { topicId, link };
  });

  const select = (topicId: string | null): void => {
    applyArticleTopicFilter(list, topicId);
    // Featured belongs to the whole blog; under a topic it would show posts
    // outside the filter, so it steps aside until All is chosen again.
    if (featured) featured.hidden = topicId !== null;
    for (const chip of chips) {
      if (chip.topicId === topicId) chip.link.setAttribute('aria-current', 'true');
      else chip.link.removeAttribute('aria-current');
    }
  };

  for (const chip of chips) {
    // The chip is a real link, so a new tab or a shared URL lands on the same
    // filtered list; a plain click narrows the list in place without a reload.
    chip.link.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      select(chip.topicId);
      try {
        window.history.replaceState(window.history.state, '', chip.link.getAttribute('href'));
      } catch {
        // A sandboxed frame may refuse; the list is filtered either way.
      }
      track('blog_topic_selected', { topic: chip.topicId ?? 'all' });
    });
    nav.append(chip.link);
  }
  select(activeTopicId);
  return nav;
}

function applyArticleTopicFilter(list: HTMLElement, topicId: string | null): void {
  for (const item of list.querySelectorAll<HTMLLIElement>(':scope > li')) {
    const topics = (item.dataset.topics ?? '').split(' ').filter(Boolean);
    item.hidden = topicId !== null && !topics.includes(topicId);
  }
}

export function buildRulesIndex(lang?: ArticleLang): HTMLElement {
  return buildRulesLanding(lang);
}

/**
 * /blog/co-tuong and /blog/xadrez-chines (#1332): every article in one content
 * language, newest first, as the same cards /blog shows. The heading, intro
 * and machine-translation note are in that language and carry its `lang`; the
 * cards' dates and the chrome stay English, like the article pages themselves.
 */
export function buildContentLanguageIndex(lang: ContentLanguage): HTMLElement {
  const index = CONTENT_LANGUAGE_INDEXES[lang];
  const main = document.createElement('main');
  main.className = 'site-section article-shell articles-index content-language-index';
  main.lang = lang;

  const sheet = document.createElement('div');
  sheet.className = 'article-sheet';

  const headingBlock = document.createElement('div');
  headingBlock.className = 'articles-index-heading';
  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = index.heading;
  headingBlock.append(heading);

  const intro = document.createElement('p');
  intro.className = 'articles-index-intro';
  intro.textContent = index.intro;
  const note = document.createElement('p');
  note.className = 'articles-index-intro article-meta-drafted';
  note.textContent = CONTENT_LANGUAGE_DRAFTED_TRANSLATED[lang];

  const list = document.createElement('ul');
  list.className = 'articles-index-list';
  for (const article of contentLanguagePosts(articles, lang, isArticleVisibleInThisEnv)) {
    const card = articleCard(article);
    // The card's date is chrome (English); its title and summary are the page's.
    for (const el of card.querySelectorAll<HTMLElement>(
      '.articles-index-card-title, .articles-index-card-summary',
    ))
      el.lang = lang;
    card.querySelector('.articles-index-card-date')?.setAttribute('lang', 'en');
    list.append(card);
  }

  sheet.append(headingBlock, intro, note, list);
  main.append(sheet);
  return main;
}

function buildContentIndex(
  kind: Article['kind'],
  lang?: ArticleLang,
  articleView: ArticleIndexView = 'community',
  topic?: string | null,
): HTMLElement {
  const locale = articleLocale(lang);
  const main = document.createElement('main');
  main.className =
    kind === 'article'
      ? 'community-shell articles-community-shell articles-index'
      : 'site-section article-shell articles-index';

  const layout = document.createElement('div');
  if (kind === 'article') {
    layout.className = 'community-layout articles-community-layout';
    layout.append(buildArticleCommunityRail(locale, articleView));
  }

  const sheet = document.createElement('div');
  sheet.className = 'article-sheet';

  const headingBlock = document.createElement('div');
  headingBlock.className = 'articles-index-heading';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = kind === 'article' ? 'Recent posts' : t('rules.heading', {}, locale);
  headingBlock.append(heading);

  const list = document.createElement('ul');
  list.className = 'articles-index-list';

  const entries = articles
    .filter((article) => {
      if (article.kind !== kind || !isArticleListedInThisEnv(article)) return false;
      if (article.kind !== 'article') return true;
      return article.publisher === articleView;
    })
    .sort(compareArticlesNewestFirst);
  for (const article of entries) {
    const card = articleCard(article, lang);
    const topicIds = ARTICLE_TOPICS.filter((entry) => entry.matches(article)).map(
      (entry) => entry.id,
    );
    if (topicIds.length > 0) card.dataset.topics = topicIds.join(' ');
    list.append(card);
  }

  const pinned = kind === 'article' ? pinnedArticles(entries) : [];
  const featured = pinned.length > 0 ? buildFeaturedRow(pinned, lang, locale) : null;

  // Chips only when they choose between something: All plus at least one topic
  // with posts in this view. An unknown or empty topic falls back to All.
  const topics = kind === 'article' ? articleTopicsWithPosts(entries) : [];
  if (topics.length > 0) {
    const activeTopicId = topics.some((entry) => entry.id === topic) ? (topic ?? null) : null;
    headingBlock.append(buildArticleTopicChips(topics, list, locale, activeTopicId, featured));
  }

  sheet.append(headingBlock);
  if (featured) sheet.append(featured);
  if (kind !== 'article') {
    const intro = document.createElement('p');
    intro.className = 'articles-index-intro';
    intro.textContent = t('rules.intro', {}, locale);
    sheet.append(intro);
  }
  if (entries.length > 0) {
    sheet.append(list);
  } else if (kind === 'article') {
    // An empty list read as a broken page, so with no posts this view asks for
    // writers instead; the first community post replaces it.
    heading.textContent = t(COMMUNITY_WRITER_HEADING, {}, locale);
    sheet.append(buildCommunityWriterPitch(locale));
  }
  if (kind === 'article') {
    layout.append(sheet);
    main.append(layout);
  } else {
    main.append(sheet);
  }
  return main;
}

const COMMUNITY_WRITER_HEADING = 'articles.writer.heading';

const COMMUNITY_WRITER_LEDE = 'articles.writer.lede';

const COMMUNITY_WRITER_BENEFITS: ReadonlyArray<{ title: I18nKey; body: I18nKey }> = [
  {
    title: 'articles.writer.languagesTitle',
    body: 'articles.writer.languagesBody',
  },
  {
    title: 'articles.writer.boardsTitle',
    body: 'articles.writer.boardsBody',
  },
  {
    title: 'articles.writer.homepageTitle',
    body: 'articles.writer.homepageBody',
  },
  {
    title: 'articles.writer.bylineTitle',
    body: 'articles.writer.bylineBody',
  },
];

// Each column idea points at one of our own posts of that shape, shown with
// that post's own card thumbnail, so the page shows what a finished post looks
// like instead of an empty list.
const COMMUNITY_WRITER_IDEAS: ReadonlyArray<{ title: I18nKey; body: I18nKey; example: string }> = [
  {
    title: 'articles.writer.gameTitle',
    body: 'articles.writer.gameBody',
    example: 'jieqi-bot-wins',
  },
  {
    title: 'articles.writer.openingTitle',
    body: 'articles.writer.openingBody',
    example: 'jieqi-openings',
  },
  {
    title: 'articles.writer.playerTitle',
    body: 'articles.writer.playerBody',
    example: 'yin-sheng',
  },
  {
    title: 'articles.writer.variantTitle',
    body: 'articles.writer.variantBody',
    example: 'duck-xiangqi-strategy',
  },
];

const COMMUNITY_WRITER_STEPS: ReadonlyArray<{ title: I18nKey; body: I18nKey }> = [
  {
    title: 'articles.writer.sampleTitle',
    body: 'articles.writer.sampleBody',
  },
  { title: 'articles.writer.firstPostTitle', body: 'articles.writer.firstPostBody' },
  { title: 'articles.writer.continueTitle', body: 'articles.writer.continueBody' },
];

function communityPitchSection(title: string, list: HTMLElement): HTMLElement {
  const section = document.createElement('section');
  section.className = 'articles-community-pitch-section';
  const heading = document.createElement('h2');
  heading.textContent = title;
  section.append(heading, list);
  return section;
}

function communityPitchTextCard(
  item: HTMLElement,
  entry: { title: I18nKey; body: I18nKey },
  locale: Locale,
): HTMLElement {
  const title = document.createElement('h3');
  title.textContent = t(entry.title, {}, locale);
  const body = document.createElement('p');
  body.textContent = t(entry.body, {}, locale);
  item.append(title, body);
  return item;
}

function buildCommunityWriterPitch(locale: Locale): HTMLElement {
  const pitch = document.createElement('div');
  pitch.className = 'articles-community-pitch';

  const lede = document.createElement('p');
  lede.className = 'articles-community-pitch-lede';
  lede.textContent = t(COMMUNITY_WRITER_LEDE, {}, locale);

  const benefits = document.createElement('ul');
  benefits.className = 'articles-community-pitch-benefits';
  for (const benefit of COMMUNITY_WRITER_BENEFITS) {
    benefits.append(communityPitchTextCard(document.createElement('li'), benefit, locale));
  }

  const ideas = document.createElement('ul');
  ideas.className = 'articles-community-pitch-ideas';
  for (const idea of COMMUNITY_WRITER_IDEAS) {
    const example = articles.find(
      (article) => article.slug === idea.example && isArticleListedInThisEnv(article),
    );
    const item = document.createElement('li');
    // The whole card links to the example post; with no listed example it is
    // plain text, so a retired slug never leaves a dead link or a blank frame.
    const card = document.createElement(example ? 'a' : 'div');
    card.className = 'articles-community-pitch-idea';
    if (example && card instanceof HTMLAnchorElement) {
      card.href = localizedArticleHref(example, locale);
      if (example.thumbnail) {
        const media = document.createElement('div');
        media.className = 'articles-index-card-media';
        media.append(renderArticleThumbnail(example.thumbnail, locale));
        card.append(media);
      }
    }
    const body = communityPitchTextCard(document.createElement('div'), idea, locale);
    body.className = 'articles-community-pitch-idea-body';
    if (example) {
      const exampleLine = document.createElement('span');
      exampleLine.className = 'articles-community-pitch-example';
      const exampleLang = publishedArticleLang(example.slug, locale === 'en' ? undefined : locale);
      const localized = exampleLang ? translateArticle(example, exampleLang) : example;
      exampleLine.textContent = t('articles.writer.example', { title: localized.title }, locale);
      body.append(exampleLine);
    }
    card.append(body);
    item.append(card);
    ideas.append(item);
  }

  const steps = document.createElement('ol');
  steps.className = 'articles-community-pitch-steps';
  for (const step of COMMUNITY_WRITER_STEPS) {
    steps.append(communityPitchTextCard(document.createElement('li'), step, locale));
  }

  const row = document.createElement('div');
  row.className = 'article-cta-row articles-community-pitch-cta';
  const buttons = [
    {
      label: t('articles.writer.apply', {}, locale),
      href: '/contact?about=/blog/community',
      emphasis: 'primary',
    },
    { label: t('articles.writer.readBlog', {}, locale), href: '/blog', emphasis: 'secondary' },
  ];
  for (const button of buttons) {
    const link = document.createElement('a');
    link.className = `article-cta article-cta-${button.emphasis}`;
    link.href = button.href;
    link.textContent = button.label;
    row.append(link);
  }
  pitch.append(
    lede,
    communityPitchSection(t('articles.writer.benefits', {}, locale), benefits),
    communityPitchSection(t('articles.writer.ideas', {}, locale), ideas),
    communityPitchSection(t('articles.writer.steps', {}, locale), steps),
    row,
  );
  return pitch;
}

function buildArticleCommunityRail(locale: Locale, activeView: ArticleIndexView): HTMLElement {
  const rail = document.createElement('aside');
  rail.className = 'community-rail articles-community-rail';
  rail.setAttribute('aria-label', t('articles.navigation', {}, locale));

  const links: Array<{ label: string; href: string; view: ArticleIndexView }> = [
    {
      label: t('articles.byMistboard', {}, locale),
      href: localizedHref('/blog', locale),
      view: 'mistboard',
    },
    {
      label: t('articles.communityPosts', {}, locale),
      href: localizedHref('/blog/community', locale),
      view: 'community',
    },
  ];

  // A view with no posts is marked so the phone tab row can drop it (the
  // desktop rail keeps both links); the view being shown always stays.
  const viewHasPosts = (view: ArticleIndexView): boolean =>
    articles.some(
      (article) =>
        article.kind === 'article' &&
        article.publisher === view &&
        isArticleListedInThisEnv(article),
    );

  for (const item of links) {
    const link = document.createElement('a');
    link.href = item.href;
    link.textContent = item.label;
    if (!viewHasPosts(item.view)) link.dataset.empty = 'true';
    if (item.view === activeView) {
      link.className = 'community-rail-active';
      link.setAttribute('aria-current', 'page');
    }
    rail.append(link);
  }

  return rail;
}

// /rules is a landing page in the pychess shape: a short intro in the sheet
// with the variant rail as the selector. Below the rail breakpoint a
// thumbnail tile grid takes over as the picker.
//
// The two pickers hold the SAME entries in the SAME order, ungrouped, so the
// swap at 1280px reflows one list instead of substituting a differently
// organised page. The grid used to carry family headings (Xiangqi / Chess /
// Animal) that the rail has no equivalent of, which is what made the
// compressed page read as a different page rather than a narrower one.
function buildRulesLanding(lang?: ArticleLang): HTMLElement {
  const locale = articleLocale(lang);
  const main = document.createElement('main');
  main.className = 'site-section article-shell articles-index rules-landing';

  const sheet = document.createElement('div');
  sheet.className = 'article-sheet';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('rules.heading', {}, locale);

  const intro = document.createElement('p');
  intro.className = 'articles-index-intro';
  intro.textContent = t('rules.intro', {}, locale);

  sheet.append(heading, intro);

  const body = document.createElement('p');
  body.className = 'rules-landing-paragraph';
  body.textContent = t('rules.body1', {}, locale);
  sheet.append(body);

  const entries = listedRulesArticles();
  const grid = document.createElement('ul');
  grid.className = 'rules-landing-grid';
  // Rail order, not the index's own sort: this grid IS the rail at a narrower
  // width, and two orders for one list is what a reader notices when the
  // layout swaps under them.
  for (const article of entries) {
    const articleLang = publishedArticleLang(article.slug, lang);
    const localized = articleLang ? translateArticle(article, articleLang) : article;
    const li = document.createElement('li');
    const tile = document.createElement('a');
    tile.className = 'rules-landing-tile';
    tile.href = localizedArticleHref(article, locale);
    tile.append(renderRulesMarkerThumb(article.slug));
    const label = document.createElement('span');
    label.className = 'rules-landing-tile-label';
    label.textContent = rulesGameName(localized, locale);
    tile.append(label);
    if (localized.kind === 'rules' && localized.tagline) {
      const tagline = document.createElement('span');
      tagline.className = 'rules-landing-tile-tagline';
      tagline.textContent = localized.tagline;
      tile.append(tagline);
    }
    li.append(tile);
    grid.append(li);
  }
  sheet.append(grid);

  const variantNav = buildVariantSidebar(null, lang);
  if (variantNav) main.append(variantNav);
  main.append(sheet);
  return main;
}

// Compact article carousel for the homepage center column: a single row of
// compact cards (thumb on top, title below) spanning the column width, that
// auto-rotates like the lichess blog row. Returns null when there are no
// articles, so the caller can omit it. Thumbnails are bound by the caller's
// mountArticleThumbnails pass; rotation is started by initLandingCarousel once
// the section is in the document (it needs measured widths).
// Every listed editorial article is a candidate, newest first: publishing an
// article is what puts it on the homepage, with no second list to edit. The row
// used to render a hand-kept slug list, and articles shipped without joining it
// (the world-championship post for a day, the jieqi-bot-wins post when its
// session excused it). Rules reference pages live on /rules, never here.
//
// The one thing still hand-written is the order of articles that share a
// publish date: a slug listed here goes ahead of an unlisted one on the same
// day. The Duck Xiangqi launch post shares 2026-09-11 with the puzzles post and
// leads it, to put a new variant in front of people while it is new.
export const HOME_ARTICLE_LEAD_ON_TIE = ['duck-xiangqi-strategy'] as const;

type HomeCardItem = {
  date: string;
  article: Article;
};

/**
 * How far back the homepage row reaches, and how short it is allowed to get.
 *
 * The row is a "what's new" strip, and with the curated list at eight entries it
 * was showing articles from June beside ones from yesterday: the oldest card was
 * roughly eighty days old, which reads as an archive rather than as news.
 *
 * The floor is the part that matters. A pure age cut empties the row during any
 * quiet stretch, and an empty strip on the homepage is a worse failure than a
 * stale one: it looks broken, where an old article merely looks old. So age
 * trims the row while there is enough fresh material, and below the floor the
 * newest cards are kept whatever their age.
 */
const HOME_CARD_MAX_AGE_DAYS = 60;
const HOME_CARD_MIN = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

export type HomeArticleCardOptions = {
  /** Reference point for the age cut. Injected so tests are not time-dependent. */
  now?: Date;
  /** Days of history the row reaches back over. Infinity disables the cut. */
  maxAgeDays?: number;
  /** Cards kept regardless of age, so a quiet month cannot empty the row. */
  minCards?: number;
  /**
   * Which homepage row to build. 'latest' (the default, "From the blog") is
   * every article with no homeRow, articles only: announcements live in the
   * News box (Brian, 2026-10-26); 'deep-dives' is the articles tagged
   * for it, with no age cut, since a player page does not go stale in 60 days.
   * Engineering posts are in neither row: the homepage is for players, and those
   * posts live under the blog's Engineering chip (Brian, 2026-10-21).
   */
  row?: HomeArticleRow;
};

export type HomeArticleRow = 'latest' | 'deep-dives';

/** Cards the homepage row shows at once (landing.ts). */
export const HOME_ARTICLE_ROW_SIZE = 6;

/** The articles a homepage row holds, newest first, and how many it could hold. */
function homeArticleRowArticles(
  row: HomeArticleRow,
  limit: number,
  options: HomeArticleCardOptions,
): { kept: Article[]; candidates: number } {
  const leadOnTie = HOME_ARTICLE_LEAD_ON_TIE as readonly string[];
  const tieRank = (article: Article): number => {
    const index = leadOnTie.indexOf(article.slug);
    return index === -1 ? leadOnTie.length : index;
  };
  const articleItems = articles
    .filter((article) => isArticleListedInThisEnv(article) && article.kind !== 'rules')
    // Engineering posts join the latest row and never the deep-dives row
    // (2026-11-29; they were off the homepage from 2026-10-21).
    .filter(
      (article) =>
        (isEngineeringArticle(article) ? 'latest' : (article.homeRow ?? 'latest')) === row,
    )
    // Newest first; on a shared publish date a HOME_ARTICLE_LEAD_ON_TIE slug leads.
    .sort(
      (a, b) =>
        articleDateKey(b).localeCompare(articleDateKey(a)) ||
        tieRank(a) - tieRank(b) ||
        a.title.localeCompare(b.title),
    )
    .map<HomeCardItem>((article) => ({ date: articleDateKey(article), article }));
  // Articles only: the row used to slot in the newest announcement, which the
  // News box already shows (Brian, 2026-10-26).
  const ordered = articleItems;

  const maxAgeDays =
    options.maxAgeDays ??
    (row === 'deep-dives' ? Number.POSITIVE_INFINITY : HOME_CARD_MAX_AGE_DAYS);
  const minCards = options.minCards ?? HOME_CARD_MIN;
  const now = options.now ?? new Date();
  // A card with an unparseable date counts as fresh rather than being dropped:
  // failing to read a date is not evidence that the article is old.
  const fresh = ordered.filter((item) => {
    const published = Date.parse(item.date);
    if (!Number.isFinite(published)) return true;
    return (now.getTime() - published) / DAY_MS <= maxAgeDays;
  });
  const kept = fresh.length >= minCards ? fresh : ordered.slice(0, minCards);
  return {
    kept: kept.map((item) => item.article).slice(0, limit),
    candidates: articleItems.length,
  };
}

/**
 * The phone home's one article row (#1437): what the two desktop rows hold
 * (six each, by their own rules), merged newest first, eight at most, each
 * card led by its kind (landing-phone-articles.ts).
 */
export function buildHomePhoneArticleCards(
  locale: Locale = currentLocale(),
  options: Omit<HomeArticleCardOptions, 'row'> = {},
): HTMLElement | null {
  const entries = (['latest', 'deep-dives'] as const).flatMap((row) =>
    homeArticleRowArticles(row, HOME_ARTICLE_ROW_SIZE, options).kept.map((article) => ({
      card: landingArticleCard(article, locale),
      date: articleDateKey(article),
      kind: row === 'deep-dives' ? ('deep-dive' as const) : ('blog' as const),
    })),
  );
  return buildPhoneArticleRow(entries, locale);
}

export function buildHomeArticleCards(
  limit = 8,
  locale: Locale = currentLocale(),
  options: HomeArticleCardOptions = {},
): HTMLElement | null {
  const row = options.row ?? 'latest';
  const { kept, candidates } = homeArticleRowArticles(row, limit, options);
  const cards = kept.map((article) => landingArticleCard(article, locale));
  if (cards.length === 0) return null;

  const section = document.createElement('section');
  section.className = 'landing-articles';
  section.setAttribute(
    'aria-label',
    t(row === 'deep-dives' ? 'articles.deepDives' : 'articles.latest', {}, locale),
  );

  // Both rows carry a short label (Brian, 2026-10-03: the unlabelled row read
  // as nothing next to "Xiangqi deep dives"; "Latest" became "From the blog"
  // 2026-10-26, when it moved under the deep dives and dropped announcements),
  // and its label line links to the blog index, which the strip had no way to
  // reach.
  const header = document.createElement('div');
  header.className = 'landing-row-header';
  const label = document.createElement('h2');
  label.className = 'landing-row-label';
  label.textContent = t(
    row === 'deep-dives' ? 'articles.deepDives' : 'articles.latest',
    {},
    locale,
  );
  header.append(label);
  // The deep-dives row links on only when it is holding posts back: with every
  // tagged post already on screen, "More" would open a list of the same cards.
  const moreHref =
    row === 'latest'
      ? localizedHref('/blog', locale)
      : candidates > cards.length
        ? articleTopicHref(row, locale)
        : null;
  if (moreHref) {
    const more = document.createElement('a');
    more.className = 'landing-row-more hover-link';
    more.href = moreHref;
    more.textContent = t('site.more', {}, locale);
    // Autocapture is off, so a homepage link with no track() call is invisible
    // in PostHog: these are the only ways off the homepage into the blog index.
    more.addEventListener('click', () => {
      track('landing_row_more_clicked', { row, href: more.getAttribute('href') });
    });
    header.append(more);
  }
  section.append(header);
  const carousel = document.createElement('div');
  carousel.className = 'landing-carousel';

  const carouselTrack = document.createElement('div');
  carouselTrack.className = 'landing-carousel-track';
  for (const card of cards) carouselTrack.append(card);

  const prev = carouselNavButton('prev', '‹', locale);
  const next = carouselNavButton('next', '›', locale);

  carousel.append(prev, carouselTrack, next);
  section.append(carousel);
  return section;
}

function articleDateKey(article: Article): string {
  return article.publishedAt ?? article.updatedAt ?? '';
}

function compareArticlesNewestFirst(a: Article, b: Article): number {
  const dateCompare = articleDateKey(b).localeCompare(articleDateKey(a));
  if (dateCompare !== 0) return dateCompare;
  return a.title.localeCompare(b.title);
}

function carouselNavButton(dir: 'prev' | 'next', glyph: string, locale: Locale): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `landing-carousel-nav landing-carousel-nav-${dir}`;
  button.setAttribute(
    'aria-label',
    t(dir === 'prev' ? 'articles.previousArticles' : 'articles.moreArticles', {}, locale),
  );
  button.textContent = glyph;
  return button;
}

function landingArticleCard(article: Article, locale: Locale): HTMLElement {
  const requestedLang: ArticleLang | undefined =
    locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : undefined;
  const articleLang = publishedArticleLang(article.slug, requestedLang);
  const localized = articleLang ? translateArticle(article, articleLang) : article;
  const link = document.createElement('a');
  link.className = 'landing-article-card hover-card';
  link.dataset.cardKind = 'article';
  link.href = localizedArticleHref(article, locale);
  // The phone's merged row orders prerendered cards by it (landing-phone-articles.ts).
  const dateKey = articleDateKey(article);
  if (dateKey) link.dataset.date = dateKey;

  const thumb = document.createElement('div');
  thumb.className = 'landing-article-card-thumb';
  // Variant articles use their shared marker;
  // non-variant articles (e.g. concept pieces) keep their own diagram.
  const mini = renderVariantMiniThumb(article.slug);
  if (mini) {
    thumb.append(mini);
  } else if (article.thumbnail) {
    thumb.append(renderArticleThumbnail(article.thumbnail, locale, { imageAsBackground: true }));
  } else {
    thumb.classList.add('is-empty');
  }

  const title = document.createElement('strong');
  title.className = 'landing-article-card-title hover-title';
  appendCardTitle(title, localized.cardTitle ?? localized.title);

  link.append(thumb, title);
  // The date sits under the title as muted text, never over the art, so a
  // thumbnail needs no empty corner for it.
  const dateIso = article.publishedAt ?? article.updatedAt;
  if (dateIso) link.append(landingCardDate(dateIso, locale));
  return link;
}

// A romanized name followed by its Chinese ("Zuo Wenjing 左文静").
const TRAILING_HAN_NAME = /^([^\p{Script=Han}]*\p{L}[^\p{Script=Han}]*?)\s+(\p{Script=Han}+)$/u;

/** A title ending in a Chinese name breaks before the name, so the name never
 *  splits across lines; the trailing space keeps the two apart wherever a
 *  stylesheet hides the break. */
export function appendCardTitle(title: HTMLElement, text: string): void {
  const match = TRAILING_HAN_NAME.exec(text);
  if (!match) {
    title.textContent = text;
    return;
  }
  const brk = document.createElement('br');
  brk.className = 'landing-article-card-title-break';
  const name = document.createElement('span');
  name.className = 'landing-article-card-title-han';
  name.textContent = match[2];
  title.append(`${match[1]} `, brk, name);
}

function landingCardDate(iso: string, locale: Locale): HTMLElement {
  const date = document.createElement('span');
  date.className = 'landing-article-card-date';
  date.textContent = formatCardDate(iso, locale);
  return date;
}

function formatCardDate(iso: string, locale: Locale): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleDateString(LOCALE_META[locale].dateLocale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatArticleDate(iso: string, locale: Locale): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (!Number.isFinite(date.getTime())) return '';
  return date.toLocaleDateString(LOCALE_META[locale].dateLocale, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

// Auto-rotating horizontal carousel for the homepage article row. Ping-pongs
// the track between its start and the point where the last card is flush right,
// so any overflow scrolls into view without a jarring rewind. No-ops (and hides
// the arrows) when every card already fits. Self-clears its timer once the
// carousel leaves the DOM, matching the other landing pollers.
// Wires every `.landing-carousel` on the page (the blog strip and, since band 4,
// the video strip) so each auto-rotates and drives its own arrows independently.
const LANDING_CAROUSEL_ROTATION_MS = 10_000;

export function initLandingCarousel(root: HTMLElement): void {
  for (const carousel of root.querySelectorAll<HTMLElement>('.landing-carousel')) {
    initSingleCarousel(carousel);
  }
}

function initSingleCarousel(carousel: HTMLElement): void {
  const track = carousel.querySelector<HTMLElement>('.landing-carousel-track');
  if (!track) return;
  const cards = [...track.children] as HTMLElement[];
  const prev = carousel.querySelector<HTMLButtonElement>('.landing-carousel-nav-prev');
  const next = carousel.querySelector<HTMLButtonElement>('.landing-carousel-nav-next');
  if (cards.length === 0) return;

  let index = 0;
  let dir = 1;
  let timer: number | null = null;
  let inView = false;
  let hovered = false;
  let touched = false;
  let observer: IntersectionObserver | null = null;
  const phone = (): boolean => window.matchMedia?.(landingPhoneMediaQuery).matches ?? false;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  const stepPx = (): number => {
    if (cards.length < 2) return 0;
    return cards[1]!.getBoundingClientRect().left - cards[0]!.getBoundingClientRect().left;
  };
  const overflow = (): number =>
    Math.max(0, (phone() ? carousel.scrollWidth : track.scrollWidth) - carousel.clientWidth);
  const maxIndex = (): number => {
    const step = stepPx();
    if (step <= 0) return 0;
    // Ceil, not round: with a part card in view (the desktop band-2 rows) the
    // last stop must reach the end; apply() clamps it there.
    return Math.ceil(overflow() / step - 0.05);
  };

  const apply = (move = false) => {
    const mi = maxIndex();
    carousel.classList.toggle('is-static', mi <= 0);
    index = Math.max(0, Math.min(index, mi));
    if (prev) prev.disabled = index <= 0;
    if (next) next.disabled = index >= mi;
    if (mi <= 0) {
      index = 0;
      track.style.transform = 'none';
      return;
    }
    const left = Math.min(index * stepPx(), overflow());
    if (phone()) {
      track.style.transform = 'none';
      if (move) carousel.scrollTo({ left, behavior: reduceMotion ? 'instant' : 'smooth' });
    } else {
      track.style.transform = `translateX(${-left}px)`;
    }
  };

  const tick = () => {
    const mi = maxIndex();
    if (mi <= 0) return;
    if (index >= mi) dir = -1;
    else if (index <= 0) dir = 1;
    index += dir;
    apply(true);
  };

  const stop = () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
  // Only explicit input ends rotation. Native scroll events also fire for
  // scrollTo, so listening to them would stop after the first automatic card.
  const stopForever = () => {
    touched = true;
    stop();
    observer?.disconnect();
  };
  const onResize = () => {
    if (!carousel.isConnected) {
      stopForever();
      window.removeEventListener('resize', onResize);
      return;
    }
    apply();
  };

  const nudge = (delta: number) => {
    stopForever();
    const mi = maxIndex();
    if (mi <= 0) return;
    index = Math.max(0, Math.min(index + delta, mi));
    dir = delta >= 0 ? 1 : -1;
    apply(true);
  };
  prev?.addEventListener('click', () => nudge(-1));
  next?.addEventListener('click', () => nudge(1));

  for (const event of ['pointerdown', 'touchstart', 'focusin']) {
    carousel.addEventListener(event, stopForever, { passive: true, once: true });
  }
  // A sideways wheel or trackpad swipe is input on the row; a vertical wheel
  // only scrolls the page past it and leaves rotation running.
  carousel.addEventListener(
    'wheel',
    (event) => {
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) stopForever();
    },
    { passive: true },
  );
  carousel.addEventListener('mouseenter', () => {
    hovered = true;
  });
  carousel.addEventListener('mouseleave', () => {
    hovered = false;
  });
  window.addEventListener('resize', onResize);

  apply();
  if (!reduceMotion && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver(
      (entries) => {
        inView = entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.5);
      },
      { threshold: [0, 0.5] },
    );
    observer.observe(carousel);
    timer = window.setInterval(() => {
      if (!carousel.isConnected) {
        stopForever();
        window.removeEventListener('resize', onResize);
        return;
      }
      if (!touched && inView && !hovered && document.visibilityState !== 'hidden') tick();
    }, LANDING_CAROUSEL_ROTATION_MS);
  }
}

export function buildArticlePage(slug: string, lang?: ArticleLang): HTMLElement {
  const base = findArticle(slug);
  const articleLang = base ? publishedArticleLang(base.slug, lang) : undefined;
  const locale = articleLocale(articleLang);
  if (!base) return buildArticleNotFound(locale);
  if (!isArticleVisibleInThisEnv(base)) return buildArticleNotFound(locale);
  return buildArticlePageFrom(base, articleLang);
}

/** The page for an article already in hand. buildArticlePage looks one up in
 *  the registry; tests build a variant of a registered article (a rules page
 *  with a showcase study) through this. */
export function buildArticlePageFrom(base: Article, articleLang?: ArticleLang): HTMLElement {
  const locale = articleLocale(articleLang);
  const article = articleLang ? translateArticle(base, articleLang) : base;

  const main = document.createElement('main');
  main.className = 'site-section article-shell article-page';
  main.dataset.articleSlug = article.slug;
  if (articleLang) main.dataset.articleLang = articleLang;
  // The chrome follows the UI language (articleLocale), so <html lang> can say
  // zh-Hant over an English article. The article's own text says what it is,
  // for screen readers, browser translate and hyphenation. A Vietnamese page
  // is its own article (sourceLang), not a rendering, and says so.
  const contentLang: string = articleLang ?? article.sourceLang ?? 'en';

  // The sheet is the page's single anchoring panel; both rails sit beside
  // it directly on the page background (pychess grammar).
  const sheet = document.createElement('div');
  sheet.className = 'article-sheet';

  // Centered header block (lichess ublog grammar): fluid regular-weight
  // title, one quiet meta row (kind chip, dates, status), summary as lede.
  const header = document.createElement('header');
  header.className = 'article-header';

  const heading = document.createElement('h1');
  heading.className = 'article-title';
  heading.lang = contentLang;
  heading.textContent = article.title;
  header.append(heading);

  const metaRow = document.createElement('p');
  metaRow.className = 'article-meta-row';
  if (isArticleStatusBadge(article.status)) {
    const badge = document.createElement('span');
    badge.className = `article-status-badge article-status-${article.status}`;
    badge.textContent = t(ARTICLE_STATUS_KEYS[article.status], {}, locale);
    metaRow.append(badge);
  }
  // An engineering post says so first on the row, linking to the blog's
  // Engineering chip, so a player who lands on a build story knows it is one
  // (Brian, 2026-10-28: "make sure it's labeled engineering").
  if (isEngineeringArticle(base)) {
    const topic = document.createElement('a');
    topic.className = 'articles-topic-chip article-topic-label';
    topic.href = articleTopicHref('engineering', locale);
    topic.dataset.topic = 'engineering';
    topic.textContent = t('articles.topicEngineering', {}, locale);
    metaRow.append(topic);
  }
  // Guest byline leads the meta row, before the dates: who wrote it matters
  // more to a reader than when. Absent on everything Mistboard wrote itself.
  if (article.author) {
    const byline = document.createElement('span');
    byline.className = 'article-meta-byline';
    byline.append(`${t('articles.by', {}, locale)} `);
    const nameEl = article.author.handle
      ? document.createElement('a')
      : document.createElement('span');
    if (nameEl instanceof HTMLAnchorElement) {
      nameEl.href = `/@/${encodeURIComponent(article.author.handle ?? '')}`;
    }
    nameEl.className = 'article-meta-author';
    prependTitleBadge(nameEl, article.author.title, locale);
    const name = document.createElement('span');
    name.className = 'article-meta-author-name';
    name.textContent = article.author.displayName;
    nameEl.append(name);
    byline.append(nameEl);
    metaRow.append(byline);
  } else if (hasSiteByline(article)) {
    // Everything Mistboard publishes as an article has a person behind it; the
    // name links to the About section that says who he is and how the pages
    // are made. Rules pages are reference documents and stay unsigned.
    const byline = document.createElement('span');
    byline.className = 'article-meta-byline';
    byline.append(`${t('articles.by', {}, locale)} `);
    const nameEl = document.createElement('a');
    nameEl.href = localizedHref(SITE_AUTHOR.href, locale);
    nameEl.className = 'article-meta-author';
    const name = document.createElement('span');
    name.className = 'article-meta-author-name';
    name.textContent = SITE_AUTHOR.name;
    nameEl.append(name);
    byline.append(nameEl);
    // How the text was made sits with who made it (the brianhliou.com
    // post-drafted note). A zh rendering also says it is a machine translation.
    const madeWith = articleMadeWithNote(base, articleLang);
    if (madeWith) {
      const note = document.createElement('span');
      note.className = 'article-meta-drafted';
      // A content-language page has no interface locale, so its note is written here.
      note.textContent = base.sourceLang
        ? CONTENT_LANGUAGE_DRAFTED_TRANSLATED[base.sourceLang]
        : t(
            madeWith === 'drafted' ? 'articles.draftedWithClaude' : 'articles.draftedTranslated',
            {},
            locale,
          );
      if (base.sourceLang) note.lang = base.sourceLang;
      byline.append(' · ', note);
    }
    metaRow.append(byline);
  }
  if (article.publishedAt) {
    const dates = document.createElement('span');
    dates.className = 'article-meta-dates';
    const published = document.createElement('span');
    published.className = 'article-meta-date';
    published.textContent = `${t('articles.published', {}, locale)} ${formatArticleDate(
      article.publishedAt,
      locale,
    )}`;
    dates.append(published);
    if (article.updatedAt && article.updatedAt !== article.publishedAt) {
      const updated = document.createElement('span');
      updated.className = 'article-meta-date';
      updated.textContent = `${t('articles.updated', {}, locale)} ${formatArticleDate(
        article.updatedAt,
        locale,
      )}`;
      dates.append(updated);
    }
    metaRow.append(dates);
  }
  // Content-language readers can return to the English page from the byline.
  // The sitemap and hreflang alternates cover discovery in both directions.
  for (const partner of languagePartnersOf(base.slug)) {
    if (!base.sourceLang || partner.lang !== 'en') continue;
    const target = findArticle(partner.slug);
    if (!target || !isArticleVisibleInThisEnv(target)) continue;
    const link = document.createElement('a');
    link.className = 'article-meta-language';
    link.href = `/${target.kind === 'rules' ? 'rules' : 'blog'}/${encodeURIComponent(target.slug)}`;
    link.hreflang = partner.lang;
    link.lang = partner.lang;
    link.textContent = LANGUAGE_ENDONYMS[partner.lang];
    let byline = metaRow.querySelector('.article-meta-byline');
    if (!byline) {
      byline = document.createElement('span');
      byline.className = 'article-meta-byline';
      metaRow.prepend(byline);
    }
    if (byline.hasChildNodes()) byline.append(' · ');
    byline.append(link);
  }
  if (metaRow.childElementCount > 0) header.append(metaRow);

  // What the update on the meta row's "Updated" date changed. The note text is
  // authored in English and stays English on a translation unless the
  // dictionary carries it; the label is chrome and follows the locale.
  if (article.updateNote && article.updatedAt && article.updatedAt !== article.publishedAt) {
    const updateNote = document.createElement('p');
    updateNote.className = 'article-update-note';
    const label = document.createElement('span');
    label.className = 'article-update-note-label';
    label.textContent = t('articles.updateNote', {}, locale);
    const text = document.createElement('span');
    text.className = 'article-update-note-text';
    if (articleLang) text.lang = article.updateNote === base.updateNote ? 'en' : articleLang;
    text.textContent = article.updateNote;
    // Kept out of search snippets: Bing led the Pikafish result with this line
    // instead of what the page is (2026-11-22). Bing reads the attribute on any
    // element; Google only on span, div and section, hence the spans too.
    for (const el of [updateNote, label, text]) el.setAttribute('data-nosnippet', '');
    updateNote.append(label, ' ', text);
    header.append(updateNote);
  }

  const showSummaryOnPage = article.showSummaryOnPage ?? true;
  if (showSummaryOnPage) {
    const lede = document.createElement('p');
    lede.className = 'article-lede';
    lede.lang = contentLang;
    lede.textContent = article.summary;
    header.append(lede);
  }

  if (article.kind === 'article') {
    const breadcrumb = document.createElement('p');
    breadcrumb.className = 'article-breadcrumb';
    // /blog never lists a content-language page, so a page in Vietnamese or
    // Portuguese goes back to its own language's list (#1332), in that
    // language, and not to the English /blog. The only links to those lists
    // are these; the English page is linked from the byline.
    if (base.sourceLang) {
      const own = document.createElement('a');
      own.className = 'article-breadcrumb-language';
      own.href = contentLanguageIndexPath(base.sourceLang);
      own.lang = base.sourceLang;
      own.textContent = `← ${CONTENT_LANGUAGE_INDEXES[base.sourceLang].linkText}`;
      breadcrumb.append(own);
    } else {
      const back = document.createElement('a');
      back.href = localizedHref('/blog', locale);
      back.textContent = `← ${t('articles.allArticles', {}, locale)}`;
      breadcrumb.append(back);
    }
    sheet.append(breadcrumb);
  } else if (article.kind === 'rules') {
    // The way back to /rules where the rail is hidden (phones, tablets): the
    // rail's own heading does this job from its breakpoint up, and articles.css
    // hides this link at that same breakpoint so exactly one of the two shows.
    const breadcrumb = document.createElement('p');
    breadcrumb.className = 'article-breadcrumb article-rules-back';
    const back = document.createElement('a');
    back.href = localizedHref('/rules', locale);
    back.textContent = `← ${t('rules.allRules', {}, locale)}`;
    breadcrumb.append(back);
    sheet.append(breadcrumb);
  }
  sheet.append(header);

  // Above the intro on purpose: the reader who arrived from a search for this
  // game already knows they want it, and should not have to read to the bottom
  // to find the board.
  if (article.kind === 'rules') {
    const playCta = buildRulesPlayCta(base.slug, article.title, locale, article.playButtons);
    if (playCta) sheet.append(playCta);
  }

  // First, like the blog's posts: the short version before anything else.
  if (article.tldr && article.tldr.length > 0) {
    const tldr = document.createElement('aside');
    tldr.className = 'article-tldr';
    const tldrHeading = document.createElement('strong');
    tldrHeading.className = 'article-tldr-heading';
    tldrHeading.textContent = t('articles.tldr', {}, locale);
    const tldrList = document.createElement('ul');
    tldrList.className = 'article-tldr-list';
    for (const line of article.tldr) {
      const li = document.createElement('li');
      appendRichText(li, line);
      tldrList.append(li);
    }
    tldr.append(tldrHeading, tldrList);
    sheet.append(tldr);
  }

  // A data post's method, restated from its own text, so a reader can judge
  // the numbers before reading them.
  if (article.method && article.method.length > 0) {
    const method = document.createElement('aside');
    method.className = 'article-method';
    const methodHeading = document.createElement('strong');
    methodHeading.className = 'article-method-heading';
    methodHeading.textContent = t('articles.method', {}, locale);
    const methodList = document.createElement('ul');
    methodList.className = 'article-method-list';
    article.method.forEach((line, index) => {
      const li = document.createElement('li');
      // A line the zh dictionary does not carry yet renders in English.
      li.lang = articleLang && line === base.method?.[index] ? 'en' : contentLang;
      appendRichText(li, line);
      methodList.append(li);
    });
    method.append(methodHeading, methodList);
    sheet.append(method);
  }

  if (article.intro && article.intro.length > 0) {
    const intro = document.createElement('div');
    intro.className = 'article-intro';
    for (const block of article.intro) intro.append(renderBlock(block, articleLang));
    sheet.append(intro);
  }

  const body = document.createElement('div');
  body.className = 'article-body';
  body.lang = contentLang;

  const usedIds = new Set<string>();
  let headingIndex = 0;
  const studiesSlot = rulesStudiesSlot(article, base, locale);
  const studiesAt = studiesSlot ? rulesStudiesSlotIndex(article.sections) : -1;
  // The section's heading id (RULES_STUDIES_HEADING_ID), kept from the page's own.
  if (studiesSlot) usedIds.add('recommended-studies');
  for (const [sectionIndex, section] of article.sections.entries()) {
    if (studiesSlot && sectionIndex === studiesAt) body.append(studiesSlot);
    const h2 = document.createElement('h2');
    h2.className = 'article-section-heading';
    h2.textContent = section.heading;
    h2.id = uniqueId(section.heading, usedIds, headingIndex++);
    body.append(h2);
    for (const node of renderSectionBody(section, articleLang)) {
      // These closing play rows use the header's labels, locale and links, so
      // a bot button appears only where the variant really offers a bot.
      if (
        (base.slug === 'gomoku' ||
          base.slug === 'three-kingdoms-banqi' ||
          base.slug === 'fanfanqi' ||
          base.slug === 'chinese-checkers' ||
          (article.kind === 'rules' && article.playButtons !== undefined)) &&
        node.classList.contains('article-cta-row')
      ) {
        const playCta = buildRulesPlayCta(
          base.slug,
          article.title,
          locale,
          article.kind === 'rules' ? article.playButtons : undefined,
        );
        if (playCta) body.append(playCta);
        continue;
      }
      if (node instanceof HTMLHeadingElement && node.tagName === 'H3') {
        node.id = uniqueId(node.textContent ?? '', usedIds, headingIndex++);
      }
      body.append(node);
    }
  }
  if (studiesSlot && studiesAt === article.sections.length) body.append(studiesSlot);

  // The variant rail lists the registered rules pages. An unregistered page
  // (its caller has checked it may be shown) joins the rail on its own page
  // only, so a reader there can still move between games.
  if (article.kind === 'rules') {
    const variantNav = buildVariantSidebar(
      base.slug,
      articleLang,
      findArticle(base.slug) ? undefined : base,
    );
    if (variantNav) {
      main.append(variantNav);
      // Opts this page into the rail's narrower breakpoint (articles.css); the
      // /rules landing keeps its tile grid there instead.
      main.classList.add('article-page-with-rail');
    }
  }
  sheet.append(body);
  const footer = buildArticleFooter(base, articleLang);
  if (footer) sheet.append(footer);
  main.append(sheet);
  const sidebar = buildTocSidebar(body, articleLang);
  if (sidebar) main.append(sidebar);
  if (article.contactNote) main.append(articleContactNote(article.slug, locale));

  return main;
}

// The rules page's Recommended studies section (#1480) is fetched after the
// page mounts (rules-studies.ts fills this slot), so the page leaves a hidden,
// empty slot where it goes: before the Common questions section, else before
// the closing play section, else last. The slot takes no space and has no
// heading, so a game with no recommended study shows nothing.
function rulesStudiesSlot(article: Article, base: Article, locale: Locale): HTMLElement | null {
  if (article.kind !== 'rules') return null;
  const gameSpecId = base.gameSpecId ?? gameSpecIdFromRulesSlug(base.slug);
  if (!gameSpecId) return null;
  const slot = document.createElement('div');
  // RULES_STUDIES_SLOT_CLASS in rules-studies.ts, spelled out so this module
  // does not pull the study cards into every article.
  slot.className = 'article-rules-studies-slot';
  slot.hidden = true;
  slot.dataset.gameSpecId = gameSpecId;
  slot.dataset.heading = t('rules.recommendedStudies', {}, locale);
  return slot;
}

function rulesStudiesSlotIndex(sections: readonly ArticleSection[]): number {
  const faq = sections.findIndex((section) =>
    (section.blocks ?? []).some((block) => block.kind === 'faq'),
  );
  if (faq >= 0) return faq;
  const last = sections.at(-1);
  const closing =
    last?.blocks?.some((block) => block.kind === 'cta') &&
    last.blocks.every((block) => block.kind === 'cta' || block.kind === 'paragraph');
  return closing ? sections.length - 1 : sections.length;
}

// Blog posts used to end at the last section: no footer (the site footer is
// homepage-only by design), no onward link, nothing. Every post was a dead end
// for a reader and for a crawler. This is the lichess ublog footer minus the
// social half — the "you may also like" row, which is the part that costs no
// social proof we don't have yet.
//
// Rules docs already carry the variant rail as their onward path, so they keep
// their current shape and only /blog gets this. The one exception is the zh
// rules pages, which end in a single line inviting a reader to review the
// machine translation (buildRulesTranslateNote).
export function buildArticleFooter(article: Article, lang?: ArticleLang): HTMLElement | null {
  if (article.kind === 'rules') return buildRulesTranslateNote(article, lang);
  if (article.kind !== 'article') return null;
  const related = relatedArticles(article);
  if (related.length === 0) return null;
  const locale = articleLocale(lang);

  const footer = document.createElement('footer');
  footer.className = 'article-footer';

  const heading = document.createElement('h2');
  heading.className = 'article-footer-heading';
  heading.textContent = t('articles.readNext', {}, locale);

  // An English-only page read with a zh UI still offers the zh version of each
  // onward post that has one, as the heading and dates already follow the UI.
  const cardLang = lang ?? (locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : undefined);
  const list = document.createElement('ul');
  list.className = 'articles-index-list article-footer-list';
  for (const entry of related) {
    list.append(articleCard(entry, cardLang));
  }

  footer.append(heading, list);
  return footer;
}

// zh rules pages ship on machine translation; this line lets a reader who
// spots a bad term report it from the contact form, which arrives labelled with
// the page (`?about=`). The volunteer review role stays on /contribute.
// English pages have nothing to review, so they get no line. nofollow keeps
// crawlers from filing the ?about= copy as another URL for /contact.
function buildRulesTranslateNote(article: Article, lang?: ArticleLang): HTMLElement | null {
  if (!lang) return null;
  const locale = articleLocale(lang);
  const footer = document.createElement('footer');
  footer.className = 'article-translate-note';
  const line = document.createElement('p');
  const link = document.createElement('a');
  const path = localizedHref(`/rules/${article.slug}`, locale);
  link.href = localizedHref(`/contact?about=${encodeURIComponent(path)}`, locale);
  link.rel = 'nofollow';
  link.textContent = t('rules.translateIssueLink', {}, locale);
  line.append(t('rules.translateIssue', {}, locale), link);
  footer.append(line);
  return footer;
}

const ARTICLE_FOOTER_RELATED_COUNT = 3;

// `publisher` lives only on the blog arm of the union, so the related-post walk
// works in the narrowed type rather than re-checking `kind` at every access.
type BlogArticle = Extract<Article, { kind: 'article' }>;

// Deterministic on purpose: the page is baked at build time, so a shuffle (what
// lichess does here) would make the prerendered HTML disagree with what the
// client re-renders on takeover. Straight recency would point every post at the
// same newest three, so we walk the date-sorted ring starting just after the
// current post: every post gets a distinct trio and it reads as "the posts
// either side of this one".
//
// The ring keeps to the post's own kind first: an engineering post's footer
// offers engineering posts and a player post's offers player posts, and the
// other kind fills only when one runs short. `topic` is that field.
// `boardFamily` is not a topic signal: it selects which appearance pickers an
// article shows, so it is set on the banqi engine write-up and unset on the
// xiangqi champions list, and ranking by it demoted a xiangqi article below a
// banqi one on a xiangqi page.
//
// A xiangqi deep dive (a player page or game deep dive marked `game: 'xiangqi'`)
// is stricter: its footer offers only xiangqi player posts, other deep dives
// first, then the rest, and never another variant or an engineering post, even
// when that leaves fewer than three cards (Brian, 2026-10-28: a player page
// ended on a fortress/atomic post and a jieqi post).
function relatedArticles(article: BlogArticle): BlogArticle[] {
  // A content-language page walks its OWN language's ring. `isArticleListedInThisEnv`
  // rejects everything with `sourceLang` set, so an unqualified pool leaves a
  // Vietnamese reader a footer of three English cards, one of which is this page's
  // own English source: the reader dead-ends and the two pages read as duplicates
  // of each other rather than as a pair. Same-language candidates only need to be
  // visible; they are absent from the index by design, not unpublished.
  const sameLanguage = (candidate: BlogArticle): boolean =>
    article.sourceLang
      ? candidate.sourceLang === article.sourceLang && isArticleVisibleInThisEnv(candidate)
      : isArticleListedInThisEnv(candidate);
  const xiangqiDeepDive = isXiangqiDeepDive(article);
  const pool = articles
    .filter(
      (candidate): candidate is BlogArticle =>
        candidate.kind === 'article' &&
        candidate.slug !== article.slug &&
        candidate.publisher === article.publisher &&
        sameLanguage(candidate) &&
        (!xiangqiDeepDive || isXiangqiPlayerPost(candidate)),
    )
    .sort(compareArticlesNewestFirst);
  if (pool.length === 0) return [];

  // An author-chosen list leads; the ring fills whatever it leaves open.
  const chosen = (article.readNext ?? [])
    .map((slug) => pool.find((candidate) => candidate.slug === slug))
    .filter((candidate): candidate is BlogArticle => candidate !== undefined)
    .slice(0, ARTICLE_FOOTER_RELATED_COUNT);
  const chosenSlugs = new Set(chosen.map((candidate) => candidate.slug));

  // Slot this post back into the same ordering so the ring can start at its
  // next-older neighbour and wrap around to the newest.
  const ordered = [...pool, article].sort(compareArticlesNewestFirst);
  const start = ordered.findIndex((candidate) => candidate.slug === article.slug);
  const ring = Array.from(
    { length: ordered.length - 1 },
    (_, i) => ordered[(start + 1 + i) % ordered.length]!,
  ).filter((candidate) => !chosenSlugs.has(candidate.slug));
  if (xiangqiDeepDive) {
    const deepDives = ring.filter(isXiangqiDeepDive);
    const rest = ring.filter((candidate) => !isXiangqiDeepDive(candidate));
    return [...chosen, ...deepDives, ...rest].slice(0, ARTICLE_FOOTER_RELATED_COUNT);
  }
  const sameTopic = ring.filter((candidate) => candidate.topic === article.topic);
  const otherTopic = ring.filter((candidate) => candidate.topic !== article.topic);
  if (!article.game) {
    return [...chosen, ...sameTopic, ...otherTopic].slice(0, ARTICLE_FOOTER_RELATED_COUNT);
  }
  const sameGameTopic = sameTopic.filter((candidate) => candidate.game === article.game);
  const restSameTopic = sameTopic.filter((candidate) => candidate.game !== article.game);
  const sameGameOtherTopic = otherTopic.filter((candidate) => candidate.game === article.game);
  const restOtherTopic = otherTopic.filter((candidate) => candidate.game !== article.game);
  return [
    ...chosen,
    ...sameGameTopic,
    ...restSameTopic,
    ...sameGameOtherTopic,
    ...restOtherTopic,
  ].slice(0, ARTICLE_FOOTER_RELATED_COUNT);
}

function isXiangqiPlayerPost(article: BlogArticle): boolean {
  return article.game === 'xiangqi' && article.topic !== 'engineering';
}

function isXiangqiDeepDive(article: BlogArticle): boolean {
  return article.homeRow === 'deep-dives' && isXiangqiPlayerPost(article);
}

// Left rail on rules surfaces (pychess variant-page grammar): every listed
// rules article with the current one highlighted. Pass null for the rules
// index, which shares the shell without a current page. The order follows the
// global canonical variant order so the rail scans as one list.
// The current page is force-included so a dev-only draft still shows itself
// highlighted — but NOT when it opted out of listings via showInIndex:false
// (a guest page like shogi4): those render the rail without self-including, so
// nothing is highlighted and the page reads as "other games on this site."
function buildVariantSidebar(
  currentSlug: string | null,
  lang?: ArticleLang,
  unregisteredCurrent?: Article,
): HTMLElement | null {
  const locale = articleLocale(lang);
  const listed = listedRulesArticles();
  const current =
    currentSlug && !listed.some((article) => article.slug === currentSlug)
      ? articles.find(
          (article) =>
            article.kind === 'rules' &&
            article.slug === currentSlug &&
            article.showInIndex !== false &&
            rulesSlugPublicSurfaceEnabled(article.gameSpecId ?? article.slug),
        )
      : undefined;
  const entries = current ? [...listed, current] : [...listed];
  if (unregisteredCurrent) entries.push(unregisteredCurrent);
  if (entries.length < 2) return null;

  // One labelled landmark: the rail is navigation, so the outer element is the
  // <nav> a screen reader lists, not an aside wrapping an unnamed nav.
  const rail = document.createElement('nav');
  rail.className = 'article-variant-sidebar';
  rail.setAttribute('aria-label', t('rules.navigation', {}, locale));

  const box = document.createElement('div');
  box.className = 'article-toc-sticky';

  // The way back to /rules from any rules page, in the TOC title's voice. On
  // /rules itself it names the page you are on.
  const heading = document.createElement('a');
  heading.className = 'article-variant-rail-heading';
  heading.href = localizedHref('/rules', locale);
  heading.textContent = t('rules.allRules', {}, locale);
  if (currentSlug === null) heading.setAttribute('aria-current', 'page');
  box.append(heading);

  const nav = document.createElement('div');
  nav.className = 'article-toc-nav';
  const list = document.createElement('ul');
  for (const entry of buildRulesArticleRailEntries(entries)) {
    const entryLang = publishedArticleLang(entry.slug, lang);
    const li = document.createElement('li');
    const link = document.createElement('a');
    link.className = 'article-variant-link';
    link.href = localizedArticleHref(entry, locale);
    link.append(renderRulesMarkerThumb(entry.slug));
    const localized = entryLang ? translateArticle(entry, entryLang) : entry;
    const label = document.createElement('span');
    label.className = 'article-variant-label';
    label.textContent = rulesGameName(localized, locale);
    link.append(label);
    if (entry.slug === currentSlug) {
      link.classList.add('active');
      link.setAttribute('aria-current', 'page');
    }
    li.append(link);
    list.append(li);
  }
  nav.append(list);
  box.append(nav);

  rail.append(box);
  return rail;
}

/** The rules pages /rules lists, in its order: the one source for the landing
 *  grid and the rail, so the two cannot disagree. Gated, retired and unlisted
 *  pages drop out here (isArticleListedInThisEnv). */
export function listedRulesArticles(): Article[] {
  return buildRulesArticleRailEntries(
    articles.filter((article) => article.kind === 'rules' && isArticleListedInThisEnv(article)),
  );
}

/** The game a rules page is about, as the rail, the /rules tiles, the index
 *  entry and the "Play X" button name it: the variant's catalog name in the
 *  reader's locale, never a cut of the page title. Titles are search copy and
 *  get rewritten for search (#1349 made zh-hant banqi "暗棋規則與玩法：…"), and
 *  a label carved from one renamed the game with every retitle: the button
 *  read "下暗棋規則與玩法". The chess primer is no rules spec but is the `chess`
 *  spec's game. A page whose game has no catalog name (unlisted ones: Hong
 *  Kong mahjong, Shogi4) falls back to its title; article-rail-label.test.ts
 *  holds every label, fallback included, to a short name. */
export function rulesGameName(
  article: { slug: string; title: string; gameSpecId?: GameSpecId },
  locale: Locale,
): string {
  const spec = article.gameSpecId ?? gameSpecIdFromRulesSlug(article.slug) ?? article.slug;
  const key = variantNameKeyForSpecId(spec);
  return key ? t(key, {}, locale) : titleGameName(article.title);
}

// Fallback for a rules page with no catalog name: strip the search freight (an
// alias parenthetical, a zh subtitle after a fullwidth colon), then "Rules".
function titleGameName(title: string): string {
  return title
    .replace(/^How to play\s+/i, '')
    .replace(/：.*$/u, '')
    .replace(/\s*\([^)]*\)\s*$/u, '')
    .replace(/\s*Rules$/i, '')
    .replace(/(规则|規則)$/u, '')
    .trim();
}

export function buildRulesArticleRailEntries(entries: readonly Article[]): Article[] {
  return [...entries].sort(compareRulesArticleRailEntries);
}

function compareRulesArticleRailEntries(a: Article, b: Article): number {
  const order = rulesArticleRailSortIndex(a) - rulesArticleRailSortIndex(b);
  if (order !== 0) return order;
  return a.title.localeCompare(b.title);
}

// Explicit placement for rules pages outside the canonical public shelf, as an
// offset from a shelf entry. The banqi family runs Banqi, Fanfanqi, then
// Three Kingdoms Banqi (decided 2026-11-14, until Fanfanqi has players here).
// Gomoku, a separate board-game family, follows Go at the shelf's end.
const RULES_RAIL_PLACEMENT: Record<string, { spec: string; offset: number }> = {
  fanfanqi: { spec: 'banqi', offset: 0.25 },
  'three-kingdoms-banqi': { spec: 'banqi', offset: 0.5 },
  gomoku: { spec: 'go', offset: 0.5 },
};

function rulesArticleRailSortIndex(article: Article): number {
  const placement = RULES_RAIL_PLACEMENT[article.slug];
  if (placement && isGameSpecId(placement.spec)) {
    return canonicalVariantOrderIndex(placement.spec) + placement.offset;
  }
  const gameSpecId = article.gameSpecId ?? gameSpecIdFromRulesSlug(article.slug);
  if (gameSpecId && isGameSpecId(gameSpecId)) return canonicalVariantOrderIndex(gameSpecId);
  return Number.MAX_SAFE_INTEGER;
}

function uniqueId(text: string, used: Set<string>, fallback: number): string {
  let base = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!base) base = `section-${fallback}`;
  let id = base;
  let n = 2;
  while (used.has(id)) {
    id = `${base}-${n}`;
    n += 1;
  }
  used.add(id);
  return id;
}

function buildTocSidebar(body: HTMLElement, lang?: ArticleLang): HTMLElement | null {
  const headings = body.querySelectorAll<HTMLHeadingElement>('h2, h3');
  if (headings.length === 0) return null;
  const locale = articleLocale(lang);

  const aside = document.createElement('aside');
  aside.className = 'article-toc-sidebar';
  const sticky = document.createElement('div');
  sticky.className = 'article-toc-sticky';
  const title = document.createElement('h3');
  title.className = 'article-toc-title';
  title.textContent = t('articles.tocTitle', {}, locale);
  const nav = document.createElement('nav');
  nav.className = 'article-toc-nav';
  nav.setAttribute('aria-label', t('articles.tableOfContents', {}, locale));

  const rootList = document.createElement('ul');
  let currentH2Li: HTMLLIElement | null = null;
  let currentH3Ul: HTMLUListElement | null = null;

  headings.forEach((h) => {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = `#${h.id}`;
    a.textContent = h.textContent ?? '';
    a.dataset.headingId = h.id;
    li.append(a);
    if (h.tagName === 'H2') {
      rootList.append(li);
      currentH2Li = li;
      currentH3Ul = null;
    } else if (currentH2Li) {
      if (!currentH3Ul) {
        currentH3Ul = document.createElement('ul');
        currentH2Li.append(currentH3Ul);
      }
      currentH3Ul.append(li);
    } else {
      rootList.append(li);
    }
  });

  nav.append(rootList);
  sticky.append(title, nav);
  aside.append(sticky);
  return aside;
}

// Click any article figure to see it full size. Screenshots of the review panel
// are unreadable at article-column width, which is where most of this page's
// evidence lives.
//
// A native <dialog> opened with showModal(), because it brings focus trapping,
// Esc-to-close and inertness of the page behind it for free; hand-rolling a
// modal means reimplementing all three and getting one of them wrong. Delegated
// from the root rather than bound per figure, so it covers prerendered HTML and
// any figure mounted later without a second wiring pass.
export function mountArticleLightbox(root: HTMLElement): () => void {
  const dialog = document.createElement('dialog');
  dialog.className = 'article-lightbox';
  const frame = document.createElement('div');
  frame.className = 'article-lightbox-frame';
  dialog.append(frame);

  const close = (): void => {
    if (dialog.open) dialog.close();
  };

  const onClick = (event: Event): void => {
    const trigger = (event.target as HTMLElement | null)?.closest?.('.article-figure-zoom');
    if (!trigger || !root.contains(trigger)) return;
    // A themed figure holds two images; zoom the one on screen.
    const candidates = [...trigger.querySelectorAll<HTMLElement | SVGElement>('img, svg')];
    const source =
      candidates.find((el) => getComputedStyle(el).display !== 'none') ?? candidates[0];
    if (!source) return;
    frame.replaceChildren(source.cloneNode(true));
    // The caption is part of the evidence, so it comes along.
    const caption = trigger.closest('figure')?.querySelector('.article-figure-caption');
    if (caption) {
      const copy = document.createElement('p');
      copy.className = 'article-lightbox-caption';
      copy.textContent = caption.textContent;
      frame.append(copy);
    }
    if (!dialog.isConnected) document.body.append(dialog);
    dialog.showModal();
  };

  // Clicking the backdrop closes. The dialog element itself is the backdrop, so a
  // click that lands on it rather than on the frame inside it means "outside".
  const onDialogClick = (event: MouseEvent): void => {
    if (event.target === dialog) close();
  };

  root.addEventListener('click', onClick);
  dialog.addEventListener('click', onDialogClick);
  return () => {
    root.removeEventListener('click', onClick);
    dialog.removeEventListener('click', onDialogClick);
    close();
    dialog.remove();
  };
}

const ARTICLE_PLAY_LINK_ROOT = /^(\/zh-han[st])?\/?$/;
const ARTICLE_PLAY_MODES = new Set(['computer', 'engine', 'friend', 'lobby']);

/**
 * Intercepts unmodified primary clicks on `/?play=...` links inside an article
 * and opens the shared Play a game setup dialog in place, keeping the link's
 * real `href` intact for crawlers, prerendered HTML, and open-in-new-tab.
 */
export function mountArticlePlayLinks(root: HTMLElement): () => void {
  const onClick = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    const anchor = target instanceof Element ? target.closest<HTMLAnchorElement>('a[href]') : null;
    if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return;
    let url: URL;
    try {
      url = new URL(anchor.href, window.location.href);
    } catch {
      return;
    }
    if (url.origin !== window.location.origin) return;
    if (!ARTICLE_PLAY_LINK_ROOT.test(url.pathname)) return;
    const play = url.searchParams.get('play');
    if (!play || !ARTICLE_PLAY_MODES.has(play)) return;
    event.preventDefault();
    void Promise.all([import('./landing-play.js'), import('./landing-play.css')]).then(
      ([mod]) => {
        if (!mod.openPlayDeepLinkInPlace(url.search)) {
          window.location.assign(url.href);
        }
      },
      () => {
        window.location.assign(url.href);
      },
    );
  };
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}

export function mountArticleEnhancements(root: HTMLElement): () => void {
  const sidebar = root.querySelector<HTMLElement>('.article-toc-sidebar');
  const body = root.querySelector<HTMLElement>('.article-body');
  if (!sidebar || !body) return () => {};

  const headings = Array.from(body.querySelectorAll<HTMLHeadingElement>('h2, h3'));
  if (headings.length === 0) {
    sidebar.style.display = 'none';
    return () => {};
  }

  const links = Array.from(sidebar.querySelectorAll<HTMLAnchorElement>('a[data-heading-id]'));
  const linkById = new Map(links.map((l) => [l.dataset.headingId!, l]));

  const setActive = (id: string): void => {
    for (const l of links) l.classList.remove('active');
    const active = linkById.get(id);
    if (!active) return;
    active.classList.add('active');
    // Auto-scroll the TOC pane to keep the active item visible.
    const sidebarRect = sidebar.getBoundingClientRect();
    const linkRect = active.getBoundingClientRect();
    if (linkRect.top < sidebarRect.top || linkRect.bottom > sidebarRect.bottom) {
      active.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const observer = new IntersectionObserver(
    (entries) => {
      // The most-recently-intersected heading wins. With the rootMargin we
      // use, only one heading is typically intersecting at a time.
      const intersecting = entries.filter((e) => e.isIntersecting);
      if (intersecting.length === 0) return;
      const last = intersecting[intersecting.length - 1]!;
      setActive(last.target.id);
    },
    { rootMargin: '-80px 0px -75% 0px' },
  );
  for (const h of headings) observer.observe(h);

  const onLinkClick = (e: Event): void => {
    const target = e.currentTarget as HTMLAnchorElement;
    e.preventDefault();
    const id = target.getAttribute('href')!.slice(1);
    const el = document.getElementById(id);
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.pageYOffset - 64;
    window.scrollTo({ top, behavior: 'smooth' });
    history.replaceState(null, '', `#${id}`);
  };
  for (const l of links) l.addEventListener('click', onLinkClick);

  let scrollFrame: number | null = null;
  const onScroll = (): void => {
    if (scrollFrame !== null) return;
    scrollFrame = window.requestAnimationFrame(() => {
      scrollFrame = null;
      const atBottom = window.innerHeight + window.scrollY >= document.body.offsetHeight - 10;
      if (atBottom) {
        const last = headings[headings.length - 1]!;
        setActive(last.id);
      }
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });

  return () => {
    observer.disconnect();
    for (const l of links) l.removeEventListener('click', onLinkClick);
    window.removeEventListener('scroll', onScroll);
    if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
  };
}

function renderSectionBody(section: ArticleSection, lang?: ArticleLang): HTMLElement[] {
  if (section.blocks && section.blocks.length > 0) {
    return section.blocks.map((block) => renderBlock(block, lang));
  }
  if (section.paragraphs) {
    return section.paragraphs.map(paragraphNode);
  }
  return [];
}

// Interactive blocks need their parent DOM tree to be sized before chessground
// boots, so we defer the actual mount until the article element is attached.
// renderBlock stamps the wrapper with a `data-pending-widget` marker that
// mountPendingWidgets() picks up and dispatches by widget kind.
type PendingBlock =
  | InteractiveBlock
  | LiveBoardsBlock
  | XiangqiReplayBlock
  | ChessReplayBlock
  | FortressXiangqiReplayBlock
  | CrazyhouseXiangqiReplayBlock
  | DuckXiangqiReplayBlock
  | HordeXiangqiReplayBlock
  | AtomicXiangqiReplayBlock
  | JieqiReplayBlock
  | BanqiReplayBlock
  | JungleReplayBlock
  | JungleFlipReplayBlock
  | StepGameSetBlock;
type PendingMount = {
  block: PendingBlock;
  lang?: ArticleLang;
};
const pendingMounts = new WeakMap<HTMLElement, PendingMount>();

function rememberPendingMount(figure: HTMLElement, block: PendingBlock, lang?: ArticleLang): void {
  pendingMounts.set(figure, { block, lang });
}

/** One body block as DOM. Exported for tests. */
export function renderBlock(block: ArticleBlock, lang?: ArticleLang): HTMLElement {
  if (block.kind === 'paragraph') return paragraphNode(block.text);
  if (block.kind === 'note') return noteNode(block.text, block.label);
  if (block.kind === 'sub-heading') return subHeadingNode(block);
  if (block.kind === 'static-boards') return renderStaticBoardsBlock(block);
  if (block.kind === 'cta') return renderCtaBlock(block);
  if (block.kind === 'image-figure') return renderImageFigureBlock(block, lang);
  if (block.kind === 'raw-svg') return renderRawSvgBlock(block, lang);
  if (block.kind === 'animated-svg') return renderAnimatedSvgBlock(block, lang);
  if (block.kind === 'svg-row') return renderSvgRowBlock(block, lang);
  if (block.kind === 'raw-svg-stepper') return renderRawSvgStepperBlock(block, lang);
  if (block.kind === 'step-game-set') return renderStepGameSetBlock(block, lang);
  if (block.kind === 'code') return renderCodeBlock(block);
  if (block.kind === 'embed') return renderEmbedBlock(block);
  if (block.kind === 'bilibili') return renderBilibiliBlock(block);
  if (block.kind === 'table') return renderTableBlock(block);
  if (block.kind === 'faq') return renderFaqBlock(block);
  if (block.kind === 'timeline') return renderTimelineBlock(block, lang);
  if (block.kind === 'list') return renderListBlock(block);
  if (block.kind === 'image-row') return renderImageRowBlock(block);
  if (block.kind === 'live-boards') return renderLiveBoardsBlock(block);
  if (block.kind === 'xq-replay') {
    return block.study
      ? renderEmbedBlock(xiangqiReplayStudyEmbed(block))
      : renderXiangqiReplayBlock(block, lang);
  }
  if (block.kind === 'fortress-xiangqi-replay')
    return renderFortressXiangqiReplayBlock(block, lang);
  if (block.kind === 'crazyhouse-xiangqi-replay')
    return renderCrazyhouseXiangqiReplayBlock(block, lang);
  if (block.kind === 'duck-xiangqi-replay') return renderDuckXiangqiReplayBlock(block, lang);
  if (block.kind === 'horde-xiangqi-replay') return renderHordeXiangqiReplayBlock(block, lang);
  if (block.kind === 'atomic-xiangqi-replay') return renderAtomicXiangqiReplayBlock(block, lang);
  if (block.kind === 'chess-replay') return renderChessReplayBlock(block, lang);
  if (block.kind === 'jieqi-replay') return renderJieqiReplayBlock(block, lang);
  if (block.kind === 'banqi-replay') return renderBanqiReplayBlock(block, lang);
  if (block.kind === 'jungle-replay') return renderJungleReplayBlock(block, lang);
  if (block.kind === 'jungle-flip-replay') return renderJungleFlipReplayBlock(block, lang);
  return renderInteractiveBlock(block);
}

function renderChessReplayBlock(block: ChessReplayBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive';
  figure.dataset.pendingWidget = 'chess-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderJieqiReplayBlock(block: JieqiReplayBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-jieqi';
  figure.dataset.pendingWidget = 'jieqi-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderBanqiReplayBlock(block: BanqiReplayBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-banqi';
  figure.dataset.pendingWidget = 'banqi-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderJungleReplayBlock(block: JungleReplayBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-jungle';
  figure.dataset.pendingWidget = 'jungle-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderJungleFlipReplayBlock(
  block: JungleFlipReplayBlock,
  lang?: ArticleLang,
): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-jungle-flip';
  figure.dataset.pendingWidget = 'jungle-flip-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderXiangqiReplayBlock(block: XiangqiReplayBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-xq';
  figure.dataset.pendingWidget = 'xq-replay';
  if (block.id) figure.id = block.id;

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderHordeXiangqiReplayBlock(
  block: HordeXiangqiReplayBlock,
  lang?: ArticleLang,
): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-xq';
  figure.dataset.pendingWidget = 'horde-xiangqi-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderStepGameSetBlock(block: StepGameSetBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-xq';
  figure.dataset.pendingWidget = 'step-game-set';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderAtomicXiangqiReplayBlock(
  block: AtomicXiangqiReplayBlock,
  lang?: ArticleLang,
): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-xq';
  figure.dataset.pendingWidget = 'atomic-xiangqi-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderDuckXiangqiReplayBlock(
  block: DuckXiangqiReplayBlock,
  lang?: ArticleLang,
): HTMLElement {
  const figure = document.createElement('figure');
  // No reserve rail on this board, so it takes the plain xiangqi figure classes
  // rather than the shared reserve ones the fortress replay borrows.
  figure.className = 'article-figure article-figure-interactive article-figure-xq';
  figure.dataset.pendingWidget = 'duck-xiangqi-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  rememberPendingMount(figure, block, lang);
  return figure;
}

// Same figure as the Fortress replay: the shared reserve frame, hands above
// and below the board.
function renderCrazyhouseXiangqiReplayBlock(
  block: CrazyhouseXiangqiReplayBlock,
  lang?: ArticleLang,
): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-xq';
  figure.dataset.pendingWidget = 'crazyhouse-xiangqi-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderFortressXiangqiReplayBlock(
  block: FortressXiangqiReplayBlock,
  lang?: ArticleLang,
): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-xq';
  figure.dataset.pendingWidget = 'fortress-xiangqi-replay';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block, lang);
  return figure;
}

function renderLiveBoardsBlock(block: LiveBoardsBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive';
  figure.dataset.pendingWidget = 'live-boards';

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block);
  return figure;
}

// Xiangqi diagrams draw pieces as inline SVG glyphs, so — unlike chess diagrams,
// which restyle through chessground CSS sprites — they must be re-rendered when
// the piece-set picker changes. Each reactive holder keeps its render thunk; a
// single app-life listener repaints every in-document holder on appearance
// change. Holders detached by SPA navigation drop out of the query and are
// garbage-collected with their WeakMap entry, so there is no per-figure listener
// and no leak. Board theme + fog react through CSS vars, so they need no JS.
const xqDiagramThunks = new WeakMap<HTMLElement, () => string>();
let xqDiagramListenerInstalled = false;

function markNoTranslate(element: Element): void {
  element.classList.add('notranslate');
  element.setAttribute('translate', 'no');
}

function markXqDiagramsNoTranslate(root: ParentNode): void {
  root.querySelectorAll('.xq-article-svg').forEach(markNoTranslate);
}

// Replace the holder's <svg> in place so the diagram stays a direct child (the
// article CSS targets `.article-figure-xq > .xq-article-svg`) and any caption is
// preserved. Each diagram thunk returns exactly one <svg> root.
function paintXqDiagram(holder: HTMLElement, set: XiangqiPieceSet): void {
  const thunk = xqDiagramThunks.get(holder);
  if (!thunk) return;
  const caption =
    Array.from(holder.children).find((child) =>
      child.classList.contains('article-figure-caption'),
    ) ?? null;
  const layout = readStoredXiangqiBoardLayout();
  // The reader's art board (Green, Pine) is drawn only here, in the reader's
  // repaint: the build-time prerender runs on a fresh root and bakes the
  // default board, and takeover repaints inside the same viewBox.
  const art = xiangqiBoardArtFromRoot();
  let html: string;
  try {
    html = withXiangqiBoardArt(art, () =>
      withXiangqiBoardLayout(layout, () => withXiangqiPieceSet(set, thunk)),
    );
  } catch (err) {
    console.warn('xiangqi diagram render failed; falling back to default piece set', err);
    html = withXiangqiBoardArt(art, () =>
      withXiangqiBoardLayout(layout, () => withXiangqiPieceSet(DEFAULT_XIANGQI_PIECE_SET, thunk)),
    );
  }
  const scratch = document.createElement('div');
  scratch.innerHTML = html;
  const nodes = Array.from(scratch.childNodes);
  holder.replaceChildren(...nodes, ...(caption ? [caption] : []));
  markXqDiagramsNoTranslate(holder);
}

// Index/announcement card thumbnails are also xiangqi SVGs, but they re-apply
// their own sizing attributes, so they carry a bespoke painter rather than the
// in-place diagram repaint. Same single listener drives both.
const xqThumbPainters = new WeakMap<HTMLElement, () => void>();

function ensureXqDiagramListener(): void {
  if (xqDiagramListenerInstalled) return;
  xqDiagramListenerInstalled = true;
  window.addEventListener(xiangqiAppearanceChangedEvent, () => {
    const set = readStoredXiangqiPieceSet();
    document.querySelectorAll<HTMLElement>('[data-xq-diagram]').forEach((holder) => {
      paintXqDiagram(holder, set);
    });
    document.querySelectorAll<HTMLElement>('[data-xq-thumb]').forEach((wrap) => {
      xqThumbPainters.get(wrap)?.();
    });
  });
}

function trackXqDiagram(holder: HTMLElement, thunk: () => string): void {
  holder.dataset.xqDiagram = '';
  xqDiagramThunks.set(holder, thunk);
  ensureXqDiagramListener();
}

function localizeSvgMarkup(raw: string, lang?: ArticleLang): string {
  if (!lang) return raw;
  const template = document.createElement('template');
  template.innerHTML = raw;
  localizeInlineSvgText(template.content, lang);
  return template.innerHTML;
}

function localizeInlineSvgText(root: ParentNode, lang?: ArticleLang): void {
  if (!lang) return;
  root
    .querySelectorAll<SVGTextElement | SVGTitleElement | SVGDescElement>(
      'svg text, svg title, svg desc',
    )
    .forEach((node) => {
      const text = node.textContent;
      if (!text || node.getAttribute('translate') === 'no') return;
      // data-i18n-key names the dictionary key when the visible English word
      // is shared by labels that translate differently (a red and a black
      // General are both "General", but 帥 and 將). Untranslated, it keeps the
      // English text rather than showing the key.
      const keyed = node.getAttribute('data-i18n-key');
      const out = translateArticleText(lang, keyed ?? text.trim());
      if (keyed && out === keyed) return;
      node.textContent = out;
    });
  // A figure's aria-label usually repeats its <title>; a screen reader reads
  // the label, so it follows the title into the page language when the
  // dictionary has it.
  root.querySelectorAll<SVGSVGElement>('svg[aria-label]').forEach((svg) => {
    const label = svg.getAttribute('aria-label')?.trim();
    if (!label || svg.getAttribute('translate') === 'no') return;
    const out = translateArticleText(lang, label);
    if (out !== label) svg.setAttribute('aria-label', out);
  });
}

// The player pages' small print (rightsContactNote), written here so an
// article does not pull in the broadcast module.
function articleContactNote(slug: string, locale: Locale): HTMLElement {
  const note = document.createElement('p');
  note.className = 'article-contact-note';
  const link = document.createElement('a');
  link.href = localizedHref(`/contact?about=${encodeURIComponent(`/blog/${slug}`)}`, locale);
  link.rel = 'nofollow';
  link.textContent = t('contact.correctionsLink', {}, locale);
  note.append(
    t('contact.correctionsPrefix', {}, locale),
    link,
    t('contact.correctionsSuffix', {}, locale),
  );
  return note;
}

function renderImageFigureBlock(block: ImageFigureBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-image';
  if (block.className) figure.classList.add(...block.className.split(/\s+/).filter(Boolean));
  const img = document.createElement('img');
  img.src = block.src;
  img.alt = block.alt;
  img.loading = 'lazy';
  let darkImg: HTMLImageElement | null = null;
  if (block.darkSrc) {
    // Both ship; CSS shows the one matching the site theme, so the page is
    // right before any script runs and when the reader flips the theme.
    img.classList.add('article-figure-light');
    darkImg = document.createElement('img');
    darkImg.src = block.darkSrc;
    darkImg.alt = block.alt;
    darkImg.loading = 'lazy';
    darkImg.className = 'article-figure-dark';
  }
  // A real <button>, so the zoom is keyboard-reachable and announced, and so the
  // markup carries the affordance rather than a click handler that the prerender
  // cannot serialize. mountArticleLightbox wires the behaviour in the browser.
  const zoom = document.createElement('button');
  zoom.type = 'button';
  zoom.className = 'article-figure-zoom';
  zoom.append(img);
  if (darkImg) zoom.append(darkImg);
  figure.append(zoom);
  if (block.caption || block.credit) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption ?? '';
    if (block.credit) {
      const link = document.createElement('a');
      link.href = block.credit.href;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = block.credit.text;
      // The catalog string is 'Photo: {source}'; split it so the source stays a link.
      const [before, after = ''] = t(
        'broadcast.playerPhotoCredit',
        { source: '\u0000' },
        articleLocale(lang),
      ).split('\u0000');
      cap.append(`${block.caption ? ' ' : ''}${before}`, link, after);
    }
    figure.append(cap);
  }
  return figure;
}

function renderRawSvgBlock(block: RawSvgBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-static';
  if (block.className) figure.classList.add(...block.className.split(/\s+/).filter(Boolean));
  if (typeof block.svg === 'function') {
    const rawSvg = block.svg;
    const svgThunk = () => localizeSvgMarkup(rawSvg(), lang);
    // Render once to detect the family (and seed the figure), then track for
    // re-render on that family's appearance event.
    figure.innerHTML = svgThunk();
    trackXqDiagram(figure, svgThunk);
    paintXqDiagram(figure, readStoredXiangqiPieceSet());
    if (figure.querySelector('.xq-article-svg')) {
      figure.classList.add('article-figure-xq');
    }
  } else {
    figure.innerHTML = localizeSvgMarkup(block.svg, lang);
    if (figure.querySelector('.xq-article-svg')) {
      figure.classList.add('article-figure-xq');
      markXqDiagramsNoTranslate(figure);
    }
  }
  if (block.zoomable) {
    makeFigureZoomable(figure, block.caption ?? 'Figure');
  }
  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    appendRichText(cap, block.caption);
    figure.append(cap);
  }
  return figure;
}

// An SVG that plays its keyframes once (AnimatedSvgBlock). The <svg> sits in a
// stage div that is the repaint holder, so a piece-set repaint keeps the
// Replay button and the caption. data-anim-state is 'idle' (CSS holds the
// keyframes paused on their first frame) until the figure is half in view,
// then 'playing'; Replay swaps in a fresh copy of the <svg>, which restarts
// every keyframe. Reduced motion gets the static frames and no button.
function renderAnimatedSvgBlock(block: AnimatedSvgBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-static article-anim';
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const source = reduced ? block.reducedSvg : block.svg;
  const stage = document.createElement('div');
  stage.className = 'article-anim-stage';
  figure.append(stage);
  if (typeof source === 'function') {
    const thunk = () => localizeSvgMarkup(source(), lang);
    stage.innerHTML = thunk();
    trackXqDiagram(stage, thunk);
    paintXqDiagram(stage, readStoredXiangqiPieceSet());
  } else {
    stage.innerHTML = localizeSvgMarkup(source, lang);
  }
  if (reduced) {
    figure.dataset.animState = 'static';
  } else {
    figure.dataset.animState = 'idle';
    const replay = document.createElement('button');
    replay.type = 'button';
    replay.className = 'article-anim-replay';
    replay.textContent = translateArticleText(lang, 'Replay');
    replay.addEventListener('click', () => {
      for (const svg of Array.from(stage.querySelectorAll('svg'))) {
        svg.replaceWith(svg.cloneNode(true));
      }
      figure.dataset.animState = 'playing';
    });
    figure.append(replay);
    playWhenSeen(figure);
  }
  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  return figure;
}

// Start an animated figure the first time half of it is on screen, once.
// Without IntersectionObserver it plays straight away.
function playWhenSeen(figure: HTMLElement): void {
  if (typeof IntersectionObserver === 'undefined') {
    figure.dataset.animState = 'playing';
    return;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      if (figure.dataset.animState === 'idle') figure.dataset.animState = 'playing';
      observer.disconnect();
    },
    { threshold: 0.5 },
  );
  observer.observe(figure);
}

// A row of raw-SVG figures. Each item goes through renderRawSvgBlock, so the
// per-family tracking (xiangqi appearance re-render),
// localization and caption handling stay in ONE place; this only owns the
// layout wrapper.
function renderSvgRowBlock(block: SvgRowBlock, lang?: ArticleLang): HTMLElement {
  const row = document.createElement('div');
  row.className = 'article-figure-row';
  if (block.className) row.classList.add(...block.className.split(/\s+/).filter(Boolean));
  row.dataset.columns = String(block.items.length);
  for (const item of block.items) {
    row.append(renderRawSvgBlock({ kind: 'raw-svg', ...item }, lang));
  }
  if (block.caption) {
    const cap = document.createElement('p');
    cap.className = 'article-figure-caption article-figure-row-caption';
    cap.textContent = block.caption;
    row.append(cap);
  }
  return row;
}

function renderRawSvgStepperBlock(block: RawSvgStepperBlock, lang?: ArticleLang): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive article-figure-raw-svg-stepper';

  const markup = (step: RawSvgStepperStep | undefined): string => {
    if (!step) return '';
    return typeof step.svg === 'function'
      ? localizeSvgMarkup(
          withXiangqiBoardArt(xiangqiBoardArtFromRoot(), () =>
            withXiangqiBoardLayout(readStoredXiangqiBoardLayout(), () =>
              withXiangqiPieceSet(readStoredXiangqiPieceSet(), step.svg as () => string),
            ),
          ),
          lang,
        )
      : localizeSvgMarkup(step.svg, lang);
  };
  // A frame wider than tall (several boards in a row, the fog stepper's
  // three panes) takes the card's width with its text under it.
  const view = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(markup(block.steps[0]));
  const wide = view ? Number(view[1]) / Number(view[2]) > 1.2 : false;
  // A game: every step after the start names its move, and the rail is the
  // score sheet with each step's narrative as the note under its move.
  const asGame = block.steps.length > 1 && block.steps.slice(1).every((step) => step.move);
  let shown = -1;
  const paint = (board: HTMLElement, index: number): void => {
    shown = index;
    board.innerHTML = markup(block.steps[index]);
    if (board.querySelector('.xq-article-svg')) markXqDiagramsNoTranslate(board);
  };
  const card = createStepCard(
    {
      lang,
      title: block.header?.players,
      subtitle: block.header?.event,
      // A game is one board, so its sheet sits beside it however wide it is.
      wide: wide && !asGame,
    },
    {
      count: block.steps.length,
      paint,
      ...(asGame
        ? {
            moves: block.steps.slice(1).map((step) => ({
              label: step.move ?? '',
              ...(step.narrative ? { note: step.narrative } : {}),
            })),
            intro: block.steps[0]?.narrative,
          }
        : { narratives: block.steps.map((step) => step.narrative) }),
      ...(block.seats ? { seats: block.seats } : {}),
      ...(block.result ? { result: block.result } : {}),
      // A step glides its mover only when the block names a variant that may
      // show the move (board-anim.ts variantDiagramGlides); fog stays static.
      ...(variantDiagramGlides(block.gameSpecId) && block.steps.some((step) => step.motion)
        ? { motion: (index: number) => block.steps[index]?.motion ?? null }
        : {}),
    },
  );
  figure.append(card.el);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  // Reactive piece set: repaint the shown step when the picker changes.
  if (block.steps.some((step) => typeof step.svg === 'function')) {
    const board = card.el.querySelector<HTMLElement>('.article-step-card-board');
    if (board) {
      trackXqDiagram(board, () => {
        const step = block.steps[shown];
        if (!step) return '';
        const raw = typeof step.svg === 'function' ? step.svg() : step.svg;
        return localizeSvgMarkup(raw, lang);
      });
    }
  }

  return figure;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Minimal dark-theme tokenizer for the article's JSON and TypeScript blocks.
// One left-to-right pass: whichever token starts first wins, so words inside
// strings or comments are never re-tokenized. Run on already-escaped text.
const CODE_TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"(?=\s*:))|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(\b\d[\d_.eE+-]*\b)|\b(true|false|null|undefined)\b|\b(function|return|const|let|new|for|of|if|else|in|typeof|void)\b/g;

function highlightCode(text: string): string {
  return escapeHtml(text).replace(CODE_TOKEN, (m, comment, key, str, num, bool, kw) => {
    const cls = comment
      ? 'tok-comment'
      : key
        ? 'tok-key'
        : str
          ? 'tok-string'
          : num
            ? 'tok-number'
            : bool
              ? 'tok-bool'
              : kw
                ? 'tok-keyword'
                : '';
    return cls ? `<span class="${cls}">${m}</span>` : m;
  });
}

// A <dl> rather than heading/paragraph pairs: the questions are labels for their
// answers, not sections of the document, and keeping them out of the heading
// hierarchy stops them colonising the on-this-page rail. The prerender reads the
// same block to emit FAQPage JSON-LD, so the markup and the structured data can
// never describe different questions.
function renderFaqBlock(block: FaqBlock): HTMLElement {
  const list = document.createElement('dl');
  list.className = 'article-faq';
  for (const item of block.items) {
    const dt = document.createElement('dt');
    dt.className = 'article-faq-question';
    dt.textContent = item.question;
    const dd = document.createElement('dd');
    dd.className = 'article-faq-answer';
    dd.textContent = item.answer;
    list.append(dt, dd);
  }
  return list;
}

const TIMELINE_ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A dated sequence: entries whose day has passed get a filled marker. */
function renderTimelineBlock(block: TimelineBlock, lang?: ArticleLang): HTMLElement {
  const list = document.createElement('ol');
  list.className = 'article-timeline';
  const today = new Date().toISOString().slice(0, 10);
  const locale = lang === 'zh-Hans' ? 'zh-CN' : lang === 'zh-Hant' ? 'zh-TW' : 'en-US';
  for (const item of block.items) {
    const li = document.createElement('li');
    li.className = 'article-timeline-item';
    const date = document.createElement('p');
    date.className = 'article-timeline-date';
    if (TIMELINE_ISO_DAY.test(item.date)) {
      const time = document.createElement('time');
      time.dateTime = item.date;
      time.textContent = new Date(`${item.date}T12:00:00Z`).toLocaleDateString(locale, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'UTC',
      });
      date.append(time);
      if (item.date <= today) li.classList.add('is-past');
    } else {
      date.textContent = item.date;
      li.classList.add('is-open');
    }
    const title = document.createElement('p');
    title.className = 'article-timeline-title';
    appendRichText(title, item.title);
    li.append(date, title);
    if (item.text) {
      const text = document.createElement('p');
      text.className = 'article-timeline-text';
      appendRichText(text, item.text);
      li.append(text);
    }
    list.append(li);
  }
  return list;
}

function renderListBlock(block: ListBlock): HTMLElement {
  const list = document.createElement(block.ordered ? 'ol' : 'ul');
  list.className = 'article-list';
  for (const item of block.items) {
    const li = document.createElement('li');
    appendRichText(li, item);
    list.append(li);
  }
  return list;
}

const WIDE_IMAGE_ROW_ITEM_PX = 300;

/** Standalone images side by side; each shows its dark twin under the dark theme. */
function renderImageRowBlock(block: ImageRowBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-image-row';
  const row = document.createElement('div');
  row.className = 'article-image-row-items';
  for (const item of block.items) {
    const cell = document.createElement('div');
    cell.className = 'article-image-row-item';
    if (item.width) {
      cell.style.maxWidth = `${item.width}px`;
      // A wide screenshot stacks on a phone rather than shrink to half the column.
      if (item.width >= WIDE_IMAGE_ROW_ITEM_PX)
        cell.style.flexBasis = `${WIDE_IMAGE_ROW_ITEM_PX}px`;
    }
    const img = document.createElement('img');
    img.src = item.src;
    img.alt = item.alt;
    img.loading = 'lazy';
    cell.append(img);
    if (item.darkSrc) {
      img.classList.add('article-figure-light');
      const dark = document.createElement('img');
      dark.src = item.darkSrc;
      dark.alt = item.alt;
      dark.loading = 'lazy';
      dark.className = 'article-figure-dark';
      cell.append(dark);
    }
    row.append(cell);
  }
  figure.append(row);
  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    appendRichText(cap, block.caption);
    figure.append(cap);
  }
  return figure;
}

const STUDY_CHAPTER_REF = /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+$/;

/** A game board that names its study chapter, as that chapter's embed: the
 *  frame the rules pages use, opened on the move the stepper would have.
 *  Exported for tests. */
export function xiangqiReplayStudyEmbed(block: XiangqiReplayBlock): EmbedBlock {
  const ref = block.study ?? '';
  if (!STUDY_CHAPTER_REF.test(ref)) {
    throw new Error(`xq-replay study must be studyId/chapterId: ${ref}`);
  }
  const ply = block.spec.startPly ? `?ply=${block.spec.startPly}` : '';
  return {
    kind: 'embed',
    path: `/embed/study/${ref}${ply}`,
    title: block.spec.event ?? `${block.spec.red} vs ${block.spec.black}`,
    caption: block.caption,
    aspect: [702, 800],
  };
}

function renderEmbedBlock(block: EmbedBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-embed';
  const iframe = document.createElement('iframe');
  iframe.className = 'article-embed-frame';
  iframe.src = block.hideSolution ? embedPathWithSolutionHidden(block.path) : block.path;
  iframe.title = block.title;
  iframe.setAttribute('loading', 'lazy');
  const [w, h] = block.aspect ?? [EMBED_DEFAULT_WIDTH, EMBED_DEFAULT_HEIGHT];
  // The aspect is a placeholder: the card inside reports the height that fits
  // its width, so no block's guess leaves empty space under it.
  iframe.style.aspectRatio = `${w} / ${h}`;
  autosizeEmbedFrame(iframe);
  if (block.hideSolution) trackArticleDecisionFrame(iframe);
  figure.append(iframe);
  if (block.caption) {
    const caption = document.createElement('figcaption');
    caption.textContent = block.caption;
    figure.append(caption);
  }
  return figure;
}

function renderBilibiliBlock(block: BilibiliBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-bilibili';
  const bvid = encodeURIComponent(block.bvid);
  const iframe = document.createElement('iframe');
  iframe.className = 'article-bilibili-frame';
  iframe.src = `https://player.bilibili.com/player.html?bvid=${bvid}&autoplay=0`;
  iframe.title = block.title;
  iframe.setAttribute('loading', 'lazy');
  iframe.setAttribute('allowfullscreen', '');
  iframe.width = '560';
  iframe.height = '315';
  iframe.style.aspectRatio = '16 / 9';
  figure.append(iframe);

  const caption = document.createElement('figcaption');
  if (block.caption) caption.append(`${block.caption} `);
  const link = document.createElement('a');
  link.href = `https://www.bilibili.com/video/${bvid}`;
  link.textContent = 'Watch on Bilibili';
  link.target = '_blank';
  link.rel = 'noopener';
  caption.append(link);
  figure.append(caption);
  return figure;
}

function renderTableBlock(block: TableBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-table';
  const table = document.createElement('table');
  table.className = 'article-table';
  if (block.keyColumn) table.classList.add('article-table-key-column');
  if (block.wrap) table.classList.add('article-table-wrap');
  if (block.compact) table.classList.add('article-table-compact');
  const diagrams = block.rowDiagrams;
  if (diagrams) table.classList.add('article-table-diagrams');
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  if (diagrams) headRow.append(document.createElement('th'));
  const highlightCols = new Set(block.highlightColumns ?? []);
  const nowrapCols = new Set(block.nowrapColumns ?? []);
  block.headers.forEach((h, col) => {
    const th = document.createElement('th');
    if (highlightCols.has(col)) th.classList.add('article-table-col-emphasis');
    if (nowrapCols.has(col)) th.classList.add('article-table-nowrap');
    appendRichText(th, h);
    headRow.append(th);
  });
  thead.append(headRow);
  const tbody = document.createElement('tbody');
  const highlight = new Set(block.highlightRows ?? []);
  block.rows.forEach((row, i) => {
    const tr = document.createElement('tr');
    if (highlight.has(i)) tr.className = 'article-table-row-emphasis';
    const tone = block.rowTones?.[i];
    if (tone) tr.classList.add(`article-table-row-${tone}`);
    if (diagrams) tr.append(renderTableRowDiagram(diagrams[i]));
    row.forEach((cell, col) => {
      const td = document.createElement('td');
      if (highlightCols.has(col)) td.classList.add('article-table-col-emphasis');
      if (nowrapCols.has(col)) td.classList.add('article-table-nowrap');
      // Cells take the same inline markdown as paragraphs. They rendered as raw
      // textContent until 2026-08-27, so a [label](/href) in a cell showed its
      // own brackets.
      const side = block.sideColumn?.column === col ? block.sideColumn.sides[i] : undefined;
      if (side) {
        const swatch = document.createElement('span');
        swatch.className = `article-table-side article-table-side-${side}`;
        swatch.setAttribute('aria-hidden', 'true');
        td.append(swatch);
      }
      appendRichText(td, cell);
      tr.append(td);
    });
    tbody.append(tr);
  });
  table.append(thead, tbody);
  figure.append(table);
  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  return figure;
}

// A table row's leading board. The cell is the diagram holder, so the board
// repaints with the reader's piece set and layout like any raw-svg figure; the
// label goes on the <svg> itself (role="img"), inside the thunk, so a repaint
// keeps it.
function renderTableRowDiagram(diagram: TableRowDiagram | undefined): HTMLElement {
  const td = document.createElement('td');
  td.className = 'article-table-diagram';
  if (!diagram) return td;
  const label = diagram.label.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const thunk = () => diagram.svg().replace(/^<svg /, `<svg aria-label="${label}" `);
  td.innerHTML = thunk();
  trackXqDiagram(td, thunk);
  paintXqDiagram(td, readStoredXiangqiPieceSet());
  return td;
}

function renderCodeBlock(block: CodeBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-code';
  const pre = document.createElement('pre');
  pre.className = 'article-code-block';
  if (block.language) pre.dataset.language = block.language;
  const code = document.createElement('code');
  code.innerHTML = highlightCode(block.text);
  pre.append(code);
  figure.append(pre);
  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  return figure;
}

/** The slug of the article being read, for event attribution. */
function currentArticleSlug(): string {
  return document.querySelector('[data-article-slug]')?.getAttribute('data-article-slug') ?? '';
}

/**
 * An internal /blog or /rules link whose target is not visible in this build.
 * A draft's URL 404s in production, so a published page linking to one ships a
 * dead button; in dev everything is visible, so the link renders and can be
 * reviewed. This is what lets a piece carry a link to its companion before the
 * companion publishes: the button appears when the target does.
 */
function pointsAtHiddenArticle(href: string): boolean {
  const match = /^\/(blog|rules)\/([^/?#]+)/.exec(href);
  if (!match) return false;
  const target = articles.find((a) => a.slug === decodeURIComponent(match[2] as string));
  if (!target) return false;
  return !isArticleVisibleInThisEnv(target);
}

/** What a CTA actually offers the reader: a game, or another page. */
function ctaKindForHref(href: string): 'play' | 'nav' {
  return /[?&]play=/.test(href) ? 'play' : 'nav';
}

/** The play row on a rules page.
 *
 *  Rules pages are where search traffic lands (they are the pages that rank),
 *  and until this existed 22 of them, including every flagship variant, had no
 *  path to a board at all: a reader who arrived on /rules/banqi wanting to play
 *  banqi had to find "Play" in the nav, land back on the homepage, and pick the
 *  variant again from scratch. The play CTA was an authored body block, so it
 *  was present only where someone had remembered to add one.
 *
 *  Whether a bot is offered comes from `variantSupportsPve`, the same helper the
 *  play dialog uses, so this row can never advertise an opponent the dialog then
 *  fails to provide. Variants with no bot get the friend link alone rather than
 *  a dead "play the computer".
 */
function buildRulesPlayCta(
  slug: string,
  title: string,
  locale: Locale,
  playButtons?: 'computer-and-friend',
  rosterSettled = false,
): HTMLElement | null {
  const gameSpecId = gameSpecIdFromRulesSlug(slug);
  if (!gameSpecId) return null;
  // The variant's switch, not the page's: an unlisted rules page for a public
  // variant (crazyhouse-xiangqi's, while it was held back for polish) still
  // offers the board, and a hidden variant (mahjong) still does not.
  if (!variantPublicSurfaceEnabled(gameSpecId) && !variantPlaytestSurfaceEnabled(gameSpecId)) {
    return null;
  }

  const game = rulesGameName({ slug, title, gameSpecId }, locale);
  const row = document.createElement('div');
  row.className = 'article-cta-row article-play-cta';

  // TK's and Fanfanqi's bots come from the server's playable roster, which
  // only the landing page loads, so this page fetches it. Until it answers the
  // row already has its two-button shape, the first button opening a friend
  // game: the prerendered page and a slow connection then see the same row the
  // roster produces, and only the first button's target changes when the bot
  // is there. A roster with no bot collapses the row to the friend link alone.
  // A failed load is not kept: the next render of this page fetches again.
  const loadRoster =
    !rosterSettled &&
    ((gameSpecId === 'three-kingdoms-banqi' && threeKingdomsBanqiOffered()) ||
      (gameSpecId === 'ffq-banqi' && ffqBanqiOffered()))
      ? loadRuntimeEngineRosters
      : null;
  const hasBot = variantSupportsPve(gameSpecId);
  const rosterPending = loadRoster !== null && !hasBot;

  const buttons: { label: string; href: string; emphasis: 'primary' | 'secondary' }[] = [];
  const spec = encodeURIComponent(gameSpecId);
  if (hasBot || rosterPending) {
    buttons.push({
      label:
        playButtons === 'computer-and-friend' && hasBot
          ? t('articles.playVsComputer', {}, locale)
          : t('articles.playThisGame', { game }, locale),
      href: hasBot ? `/?play=computer&gameSpecId=${spec}` : `/?play=friend&gameSpecId=${spec}`,
      emphasis: 'primary',
    });
    buttons.push({
      label: t('articles.playAFriend', {}, locale),
      href: `/?play=friend&gameSpecId=${spec}`,
      emphasis: 'secondary',
    });
  } else {
    buttons.push({
      label: t('articles.playThisGame', { game }, locale),
      href: `/?play=friend&gameSpecId=${spec}`,
      emphasis: 'primary',
    });
  }

  for (const btn of buttons) {
    const a = document.createElement('a');
    a.className = `article-cta article-cta-${btn.emphasis}`;
    a.href = btn.href;
    a.textContent = btn.label;
    a.addEventListener('click', () => {
      track('article_cta_clicked', {
        slug,
        label: btn.label,
        href: btn.href,
        emphasis: btn.emphasis,
        kind: 'play',
        placement: 'rules-header',
      });
    });
    row.append(a);
  }
  if (rosterPending && loadRoster) {
    void loadRoster().then(() => {
      if (!row.isConnected) return;
      const fresh = buildRulesPlayCta(slug, title, locale, playButtons, true);
      if (fresh) row.replaceWith(fresh);
    });
  }
  return row;
}

/** The variant a play CTA opens (`/?play=…&gameSpecId=…`), or null. */
function playCtaGameSpecId(href: string): GameSpecId | null {
  if (ctaKindForHref(href) !== 'play') return null;
  const id = new URLSearchParams(href.split('?')[1] ?? '').get('gameSpecId');
  return id && isGameSpecId(id) ? id : null;
}

/** Whether this viewer can sit down at the variant a play CTA opens: a public
 *  variant, or a playtest one the account is granted. Otherwise the play
 *  dialog would silently fall back to xiangqi. Cosmetic: the server's seat
 *  check is the gate. */
function playCtaOpenToViewer(href: string): boolean {
  const id = playCtaGameSpecId(href);
  return (
    id === null ||
    variantPublicSurfaceEnabled(id) ||
    variantPlaytestSurfaceEnabled(id) ||
    hasLikelyVariantGrant(id)
  );
}

/** A retired variant is closed to everyone, grant or not, so its rules page
 *  shows neither the buttons nor the note about asking to join a playtest. */
function playCtaIsRetired(href: string): boolean {
  const id = playCtaGameSpecId(href);
  return id !== null && isRetiredGameSpec(id);
}

function renderCtaBlock(block: CtaBlock): HTMLElement {
  const row = document.createElement('div');
  row.className = 'article-cta-row';
  if (block.layout) row.classList.add(`article-cta-row-${block.layout}`);
  const buttons = block.buttons.filter((btn) => !playCtaIsRetired(btn.href));
  const gated = buttons.filter((btn) => !playCtaOpenToViewer(btn.href));
  if (gated.length > 0) {
    // A playtest variant's rules page: redraw once the account's real grants
    // are in, so a player granted since their last visit gets the buttons.
    window.addEventListener(
      variantGrantsResolvedEvent,
      () => {
        if (row.isConnected) row.replaceWith(renderCtaBlock(block));
      },
      { once: true },
    );
  }
  for (const btn of buttons) {
    if (pointsAtHiddenArticle(btn.href)) continue;
    if (gated.includes(btn)) continue;
    const a = document.createElement('a');
    a.className = `article-cta article-cta-${btn.emphasis ?? 'primary'}`;
    a.href = btn.href;
    a.textContent = btn.label;
    if (btn.external) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    // Article CTAs were the one conversion step on these pages with no signal
    // at all: navigation to another route fires its own pageview, but nothing
    // said which article sent the reader or which button they took.
    //
    // `kind` splits the two things this event was conflating. Most authored CTA
    // blocks are cross-links to another article ("Back to all rules"), and
    // counting those beside the handful that open the play dialog made the
    // event's conversion rate meaningless: it read as "CTA clickers convert at
    // 89%" when the denominator was mostly navigation.
    a.addEventListener('click', () => {
      track('article_cta_clicked', {
        slug: currentArticleSlug(),
        label: btn.label,
        href: btn.href,
        emphasis: btn.emphasis ?? 'primary',
        kind: ctaKindForHref(btn.href),
      });
    });
    row.append(a);
  }
  if (gated.length > 0 && row.childElementCount === 0) {
    row.classList.add('article-cta-row-playtest');
    const note = document.createElement('p');
    note.className = 'article-cta-playtest-note';
    note.append(`${t('articles.playtestOnly', {}, currentLocale())} `);
    const link = document.createElement('a');
    link.href = localizedHref('/forum/feedback');
    link.textContent = t('articles.playtestAsk', {}, currentLocale());
    note.append(link);
    row.append(note);
  }
  return row;
}

function subHeadingNode(block: SubHeadingBlock): HTMLHeadingElement {
  const h3 = document.createElement('h3');
  h3.className = 'article-sub-heading';
  h3.textContent = block.text;
  return h3;
}

function paragraphNode(text: string): HTMLParagraphElement {
  const p = document.createElement('p');
  p.className = 'article-paragraph';
  appendRichText(p, text);
  return p;
}

/** An editorial note: one paragraph of rich text in a bordered aside. */
function noteNode(text: string, label?: string): HTMLElement {
  const aside = document.createElement('aside');
  aside.className = 'article-note';
  if (label) {
    const name = document.createElement('p');
    name.className = 'article-note-label';
    name.textContent = label;
    aside.append(name);
  }
  const p = document.createElement('p');
  p.className = 'article-note-text';
  appendRichText(p, text);
  aside.append(p);
  return aside;
}

// Lightweight inline parser. Recognizes Markdown-style `code`, [text](href) for
// links, **text** for bold and *text* for italics (a lone asterisk, as in
// "5 * 3", stays literal). External link hrefs (http/https) open in a new
// tab; internal hrefs (/foo, #foo) do not. Anything that isn't a recognized
// token is appended as a plain text node.
const INLINE_REGEX =
  /`([^`\n]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)|(?<![*\w])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![*\w])/g;
function appendRichText(el: HTMLElement, text: string): void {
  let lastIndex = 0;
  for (const match of text.matchAll(INLINE_REGEX)) {
    const start = match.index ?? 0;
    if (start > lastIndex) el.append(text.slice(lastIndex, start));
    if (match[1] !== undefined) {
      const code = document.createElement('code');
      code.textContent = match[1];
      el.append(code);
    } else if (match[2] !== undefined) {
      const strong = document.createElement('strong');
      strong.textContent = match[2];
      el.append(strong);
    } else if (match[5] !== undefined) {
      const em = document.createElement('em');
      em.textContent = match[5];
      el.append(em);
    } else {
      const linkText = match[3]!;
      const href = match[4]!;
      const a = document.createElement('a');
      a.href = href;
      a.textContent = linkText;
      if (/^https?:\/\//.test(href)) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      el.append(a);
    }
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length) el.append(text.slice(lastIndex));
}

function renderInteractiveBlock(block: InteractiveBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-interactive';
  figure.dataset.pendingWidget = block.widget;

  const mountTarget = document.createElement('div');
  mountTarget.className = 'article-interactive-target';
  figure.append(mountTarget);

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }

  rememberPendingMount(figure, block);
  return figure;
}

/** A widget's teardown; `ready` settles once its lazily loaded code has mounted. */
export interface PendingWidgetController {
  destroy(): void;
  ready: Promise<void>;
}

// The widget code (replays, steppers, live boards) is its own chunk, fetched
// only by a page that has a widget, so a text-and-diagrams page does not load
// it (#1352). The figure keeps its placeholder until the chunk arrives.
export function mountPendingWidgets(root: HTMLElement): PendingWidgetController[] {
  const controllers: PendingWidgetController[] = [];
  let widgets: Promise<typeof import('./article-widgets.js')> | null = null;
  const pending = root.querySelectorAll<HTMLElement>('[data-pending-widget]');
  pending.forEach((figure) => {
    const pendingMount = pendingMounts.get(figure);
    if (!pendingMount) return;
    const { block, lang } = pendingMount;
    const target = figure.querySelector<HTMLElement>('.article-interactive-target');
    if (!target) return;
    pendingMounts.delete(figure);
    delete figure.dataset.pendingWidget;
    widgets ??= import('./article-widgets.js');
    let destroyed = false;
    let inner: { destroy(): void } | null = null;
    const ready = widgets
      .then(({ mountArticleWidget }) => {
        if (destroyed) return;
        inner = mountArticleWidget(target, block, lang);
      })
      .catch((error: unknown) => {
        console.error('article: widget failed to load', error);
      });
    controllers.push({
      destroy(): void {
        destroyed = true;
        inner?.destroy();
        inner = null;
      },
      ready,
    });
  });
  return controllers;
}

function renderStaticBoardsBlock(block: StaticBoardsBlock): HTMLElement {
  const figure = document.createElement('figure');
  figure.className = 'article-figure article-figure-static';

  const inner = renderBoardComposition({
    layout: block.layout,
    boards: block.boards,
    canvasWidth: block.canvasWidth,
    boardY: block.boardY,
    boardSize: block.boardSize,
    gap: block.gap,
    labelY: block.labelY,
    labelFill: block.labelFill,
    labelFontSize: block.labelFontSize,
    labelLetterSpacing: block.labelLetterSpacing,
  });

  const bg = block.background ?? 'transparent';
  const bgRect =
    bg === 'transparent'
      ? ''
      : `<rect width="${block.canvasWidth}" height="${block.canvasHeight}" fill="${bg}"/>`;
  figure.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${block.canvasWidth} ${block.canvasHeight}" width="100%" preserveAspectRatio="xMidYMid meet" role="img">${bgRect}${inner}</svg>`;

  if (block.caption) {
    const cap = document.createElement('figcaption');
    cap.className = 'article-figure-caption';
    cap.textContent = block.caption;
    figure.append(cap);
  }
  return figure;
}

// Article thumbnails are bound to chessground after the index lands in the
// DOM (chessground needs the host sized to render correctly). We stash the
// spec on each pending wrap and consume it in mountArticleThumbnails.
const pendingThumbnails = new WeakMap<HTMLElement, ArticleThumbnail>();

function articleCard(baseArticle: Article, lang?: ArticleLang): HTMLLIElement {
  const locale = articleLocale(lang);
  const articleLang = publishedArticleLang(baseArticle.slug, lang);
  const article = articleLang ? translateArticle(baseArticle, articleLang) : baseArticle;
  const item = document.createElement('li');
  item.className = 'articles-index-item';

  const link = document.createElement('a');
  link.className = 'articles-index-card';
  link.href = localizedArticleHref(article, locale);

  const thumb = document.createElement('div');
  thumb.className = 'articles-index-card-media';
  const mini = renderVariantMiniThumb(article.slug);
  if (mini) {
    thumb.append(mini);
  } else if (article.thumbnail) {
    thumb.append(renderArticleThumbnail(article.thumbnail, locale));
  } else {
    thumb.classList.add('is-empty');
  }

  if (isArticleStatusBadge(article.status)) {
    const badge = document.createElement('span');
    badge.className = `article-status-badge article-status-${article.status} articles-index-card-status`;
    badge.textContent = t(ARTICLE_STATUS_KEYS[article.status], {}, locale);
    thumb.append(badge);
  }

  const body = document.createElement('div');
  body.className = 'articles-index-card-body';

  const title = document.createElement('strong');
  title.className = 'articles-index-card-title';
  title.textContent = article.title;

  const summary = document.createElement('p');
  summary.className = 'articles-index-card-summary';
  summary.textContent = article.summary;

  body.append(title, summary);
  // Under the summary, not over the thumbnail, so the art keeps its corner.
  const dateIso = article.publishedAt ?? article.updatedAt;
  if (dateIso) {
    const date = document.createElement('span');
    date.className = 'articles-index-card-date';
    date.textContent = formatCardDate(dateIso, locale);
    body.append(date);
  }

  link.append(thumb, body);
  item.append(link);
  return item;
}

export function renderArticleThumbnail(
  thumb: ArticleThumbnail,
  locale: Locale = currentLocale(),
  options: { imageAsBackground?: boolean } = {},
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'articles-index-card-thumb';
  wrap.setAttribute('aria-hidden', 'true');
  if (thumb.kind === 'svg') {
    markNoTranslate(wrap);
    const applySvg = (raw: string): void => {
      const template = document.createElement('template');
      template.innerHTML = raw.trim();
      const svg = template.content.firstElementChild;
      if (svg instanceof SVGSVGElement) {
        // Card words go through the article dictionary like a figure's labels,
        // so a zh index does not carry English cards (2026-10-01).
        if (locale === 'zh-Hans' || locale === 'zh-Hant') localizeInlineSvgText(svg, locale);
        markNoTranslate(svg);
        svg.setAttribute('width', '100%');
        svg.setAttribute('height', '100%');
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        svg.style.display = 'block';
        wrap.replaceChildren(svg);
      }
    };
    if (typeof thumb.svg === 'function') {
      const svgThunk = thumb.svg;
      const paint = () =>
        applySvg(
          withXiangqiBoardLayout(readStoredXiangqiBoardLayout(), () =>
            withXiangqiPieceSet(readStoredXiangqiPieceSet(), () => svgThunk(locale)),
          ),
        );
      paint();
      wrap.dataset.xqThumb = '';
      xqThumbPainters.set(wrap, paint);
      ensureXqDiagramListener();
    } else {
      applySvg(thumb.svg);
    }
    return wrap;
  }
  if (thumb.kind === 'image') {
    // Only the homepage opts in: keep article photos out of its indexable
    // images, in both the prerender and the client render. Other listings keep
    // lazy img elements. The existing wrapper still reserves the same box.
    if (options.imageAsBackground) {
      // The photo itself is a small WebP set only once the card nears the
      // viewport (mountArticleThumbnails), so the baked homepage does not
      // fetch ~480 KB of photos ahead of its first paint (2026-12-04).
      wrap.dataset[LAZY_BACKGROUND_DATASET_KEY] = homeArticleThumbSrc(thumb.src);
      wrap.style.backgroundSize = 'cover';
      wrap.style.backgroundPosition = thumb.position ?? '50% 50%';
      if (thumb.alt) {
        wrap.removeAttribute('aria-hidden');
        wrap.setAttribute('role', 'img');
        wrap.setAttribute('aria-label', thumb.alt);
      }
      return wrap;
    }
    const img = document.createElement('img');
    img.src = thumb.src;
    img.alt = thumb.alt ?? '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.style.width = '100%';
    img.style.height = '100%';
    img.style.objectFit = 'cover';
    if (thumb.position) img.style.objectPosition = thumb.position;
    img.style.display = 'block';
    wrap.replaceChildren(img);
    return wrap;
  }
  const board = document.createElement('div');
  board.className = 'articles-thumb-board cg-wrap';
  wrap.append(board);
  pendingThumbnails.set(board, thumb);
  return wrap;
}

// Variant rules articles whose rail/landing thumbnail is the shared variant
// marker. Base-game articles map to their no-fog markers so the whole rail
// reads in one visual language. Chess is study-only, not a variant, and has no
// marker: off the rail it keeps its own board thumbnail.
const VARIANT_MINI_BY_SLUG: Record<string, VariantMiniId> = {
  gomoku: 'gomoku',
  go: 'go',
  'chinese-checkers': 'chinese-checkers',
  'fog-chess': 'dark-chess',
  xiangqi: 'xiangqi',
  'fog-xiangqi': 'dark-xiangqi',
  'fortress-xiangqi': 'fortress-xiangqi',
  'duck-xiangqi': 'duck-xiangqi',
  'atomic-xiangqi': 'atomic-xiangqi',
  'crazyhouse-xiangqi': 'crazyhouse-xiangqi',
  jieqi: 'jieqi',
  banqi: 'banqi',
  'three-kingdoms-banqi': 'three-kingdoms-banqi',
  fanfanqi: 'ffq-banqi',
  jungle: 'jungle',
  'jungle-flip': 'jungle-flip',
  'xiangqi-mahjong-32': 'xiangqi-mahjong',
};

// A rail/landing thumbnail rendered as the variant's marker, or null if the
// slug has no mini (caller falls back to the article's own thumbnail).
function renderVariantMiniThumb(slug: string): HTMLElement | null {
  const miniId = VARIANT_MINI_BY_SLUG[slug];
  if (!miniId) return null;
  return variantMarkerThumb(renderVariantMarker(miniId, { size: 100 }));
}

// The rules rail and landing tiles always show a marker: the variant's own, or
// the question-mark placeholder until it has art. Never the article's board
// thumbnail, which reads as a different visual language in a marker column.
function renderRulesMarkerThumb(slug: string): HTMLElement {
  return (
    renderVariantMiniThumb(slug) ??
    variantMarkerThumb(renderPlaceholderVariantMarker({ size: 100 }))
  );
}

function variantMarkerThumb(markerHtml: string): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'articles-index-card-thumb variant-mini-thumb variant-marker-thumb';
  wrap.setAttribute('aria-hidden', 'true');
  markNoTranslate(wrap);
  wrap.innerHTML = markerHtml;
  const marker = wrap.firstElementChild;
  if (marker instanceof HTMLElement) {
    marker.style.display = 'block';
  }
  return wrap;
}

export function mountArticleThumbnails(root: HTMLElement): ThumbnailBoardController[] {
  mountLazyBackgrounds(root);
  const controllers: ThumbnailBoardController[] = [];
  const hosts = root.querySelectorAll<HTMLElement>('.articles-thumb-board.cg-wrap');
  hosts.forEach((host) => {
    const thumb = pendingThumbnails.get(host);
    if (!thumb) return;
    if (thumb.kind === 'svg' || thumb.kind === 'image') return;
    const orientation = thumb.orientation ?? 'white';
    const isSplitFog = Boolean(thumb.splitFogSquares);
    const controller = mountThumbnailBoard(host, {
      board: piecesToBoard(thumb.pieces),
      fogSquares: thumb.splitFogSquares
        ? splitFogSquaresForThumbnail(thumb.splitFogSquares, orientation)
        : thumb.fogSquares,
      orientation,
    });
    if (isSplitFog) markSplitFogDivider(host);
    controllers.push(
      isSplitFog
        ? {
            destroy(): void {
              unmarkSplitFogDivider(host);
              controller.destroy();
            },
          }
        : controller,
    );
    pendingThumbnails.delete(host);
  });
  return controllers;
}

function markSplitFogDivider(host: HTMLElement): void {
  host.querySelector<HTMLElement>('cg-container')?.classList.add('article-thumb-split-board');
}

function unmarkSplitFogDivider(host: HTMLElement): void {
  host.querySelector<HTMLElement>('cg-container')?.classList.remove('article-thumb-split-board');
}

function splitFogSquaresForThumbnail(
  fogSquares: { left: Square[]; right: Square[] },
  orientation: Color,
): Square[] {
  const leftFog = new Set<Square>(fogSquares.left);
  const rightFog = new Set<Square>(fogSquares.right);
  const splitFog: Square[] = [];

  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const square = squareFromVisualPosition(col, row, orientation);
      const sideFog = col < 4 ? leftFog : rightFog;
      if (sideFog.has(square)) splitFog.push(square);
    }
  }

  return splitFog;
}

function squareFromVisualPosition(col: number, row: number, orientation: Color): Square {
  const fileIdx = orientation === 'white' ? col : 7 - col;
  const rankIdx = orientation === 'white' ? 7 - row : row;
  return `${String.fromCharCode('a'.charCodeAt(0) + fileIdx)}${rankIdx + 1}` as Square;
}

function buildArticleNotFound(locale: Locale = currentLocale()): HTMLElement {
  const main = document.createElement('main');
  main.className = 'site-section article-page';
  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('articles.notFoundTitle', {}, locale);
  const body = document.createElement('p');
  body.textContent = t('articles.notFoundBody', {}, locale);
  const back = document.createElement('p');
  const backLink = document.createElement('a');
  backLink.href = localizedHref('/blog', locale);
  backLink.textContent = `← ${t('articles.allArticles', {}, locale)}`;
  back.append(backLink);
  main.append(heading, body, back);
  return main;
}
