import { prerenderMount } from './prerender-copy.js';
// Curated video library at /videos. External cards link out in a new tab
// instead of embedding: the dev server is cross-origin isolated site-wide (COEP
// require-corp in vite.config.ts), which blocks YouTube iframes (the embed
// document sends no COEP), while thumbnail <img> loads pass because
// img.youtube.com sends CORP: cross-origin. Link-out behaves identically in dev
// and prod; revisit lazy embeds only if the dev header scoping changes.
//
// The page has two views. The default one is an editorial home: a large
// "Start here" pick (see pickFeatured) and then short curated rows by topic. Any narrowing (a topic tab, a filter, a search, a non-default sort, or
// "Browse all") swaps it for a plain ranked grid. Controls are one language
// switch, one row of topic tabs and one Filters menu for the rest (level, game,
// sort), replacing the stacked chip rows the page used to carry.
//
// Watch URL and thumbnail are derived per `source` so first-party Mistboard
// videos render alongside YouTube and Bilibili ones.

import './videos.css';

import { track } from './analytics.js';
import { t } from './i18n/catalog.js';
import { currentLocale, type Locale } from './i18n/locale.js';
import { buildNav } from './site-shell.js';
import {
  FIRST_PARTY_VIDEOS,
  isShort,
  isVideoAvailableForViewer,
  isVideoLive,
  OUR_CHANNEL_SHELF_ON,
  VIDEO_LANGUAGES,
  VIDEO_LEVELS,
  VIDEO_TAGS,
  VIDEOS,
  type VideoEntry,
  type VideoLanguage,
  type VideoLevel,
  type VideoSource,
  type VideoTag,
  type VideoVariant,
  videoDisplayCopy,
  videoKey,
  videoThumbUrl,
  videoWatchUrl,
} from './videos-data.js';
import { isBlockedForViewer, YOUTUBE_BLOCKED_IN } from './viewer-geo.js';

// Re-exported so the page's own callers and tests keep one import site.
export { videoThumbUrl, videoWatchUrl };

const TAG_LABEL_KEYS: Record<VideoTag, `videos.tag.${VideoTag}`> = {
  basics: 'videos.tag.basics',
  openings: 'videos.tag.openings',
  tactics: 'videos.tag.tactics',
  endgames: 'videos.tag.endgames',
  strategy: 'videos.tag.strategy',
  games: 'videos.tag.games',
  culture: 'videos.tag.culture',
};

const LEVEL_LABEL_KEYS: Record<VideoLevel, `videos.level.${VideoLevel}`> = {
  intro: 'videos.level.intro',
  intermediate: 'videos.level.intermediate',
  advanced: 'videos.level.advanced',
};

const VARIANT_LABEL_KEYS: Record<VideoVariant, `videos.variant.${VideoVariant}`> = {
  xiangqi: 'videos.variant.xiangqi',
  jieqi: 'videos.variant.jieqi',
  fog: 'videos.variant.fog',
};

const SOURCE_LABEL_KEYS: Record<VideoSource, `videos.source.${VideoSource}`> = {
  youtube: 'videos.source.youtube',
  bilibili: 'videos.source.bilibili',
  mistboard: 'videos.source.mistboard',
};

// The switch names each language in itself, as language pickers do, so a
// reader who cannot read the page's locale still finds their own.
const LANGUAGE_NAME_KEYS: Record<VideoLanguage, `videos.languageName.${VideoLanguage}`> = {
  en: 'videos.languageName.en',
  zh: 'videos.languageName.zh',
};

// Site locale to spoken video language. Both Chinese locales want Mandarin
// video: script is a writing-system axis, speech is not. Exhaustive switch with
// no default, so a new Locale member fails the build here instead of silently
// falling back to English.
export function videoLanguageForLocale(locale: Locale): VideoLanguage {
  switch (locale) {
    case 'en':
      return 'en';
    case 'zh-Hans':
    case 'zh-Hant':
      return 'zh';
  }
}

export type VideoSort = 'featured' | 'newest' | 'longest' | 'shortest';

const SORT_OPTIONS: readonly VideoSort[] = ['featured', 'newest', 'longest', 'shortest'];

const SORT_LABEL_KEYS: Record<VideoSort, `videos.sort.${VideoSort}`> = {
  featured: 'videos.sort.featured',
  newest: 'videos.sort.newest',
  longest: 'videos.sort.longest',
  shortest: 'videos.sort.shortest',
};

export interface VideoFilters {
  tags: ReadonlySet<VideoTag>;
  levels: ReadonlySet<VideoLevel>;
  variants: ReadonlySet<VideoVariant>;
  sources: ReadonlySet<VideoSource>;
  languages: ReadonlySet<VideoLanguage>;
  query: string;
}

/** Below this many videos in a language the home view would be a featured pick
 *  over empty rows, so the page opens straight on the grid instead. */
const HOME_MIN_VIDEOS = 8;
/** Videos per curated row: phones list four, 900px and up show four across.
 *  A row holds only what some width shows, because a row also claims its
 *  videos (see buildHome) and a hidden one would be kept out of later rows. */
const ROW_LENGTH = 4;
/** A row thinner than this reads as an accident rather than a shelf. */
const ROW_MIN = 3;

type Topic = VideoTag | 'all';

let sortGroupSeq = 0;

export function mountVideos(root: HTMLElement): void {
  const locale = currentLocale();
  document.title = `${t('videos.heading', {}, locale)} · Mistboard`;
  root.replaceChildren();
  root.classList.add('landing-page', 'videos-route');
  const nav = buildNav(locale);
  root.append(nav, buildVideosPage(locale));
  trackNavHeight(root, nav);
}

// The topic tabs stick under the site nav on narrow screens (videos.css), and
// the nav's height changes with the width and what it holds, so publish it
// rather than guess it.
function trackNavHeight(root: HTMLElement, nav: HTMLElement): void {
  if (typeof ResizeObserver !== 'function') return;
  const observer = new ResizeObserver(() => {
    if (!nav.isConnected) {
      observer.disconnect();
      return;
    }
    root.style.setProperty('--videos-nav-h', `${nav.offsetHeight}px`);
  });
  observer.observe(nav);
}

export function buildVideosPage(locale: Locale = currentLocale()): HTMLElement {
  const available = VIDEOS.filter(
    (video) => isVideoLive(video) && isVideoAvailableForViewer(video),
  );
  const section = document.createElement('section');
  section.className = 'site-section videos-page';

  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('videos.heading', {}, locale);

  const youtubeBlocked = isBlockedForViewer(YOUTUBE_BLOCKED_IN);

  const intro = document.createElement('p');
  intro.className = 'videos-intro';
  intro.textContent = t(youtubeBlocked ? 'videos.introMainland' : 'videos.intro', {}, locale);

  const ours = OUR_CHANNEL_SHELF_ON ? buildOurShelf(locale, youtubeBlocked) : null;

  const presentLanguages = VIDEO_LANGUAGES.filter((language) =>
    available.some((video) => video.language === language),
  );
  const presentSources = presentVideoSources(available);

  // The language is a single choice, never "all": the two shelves are ranked
  // separately and a mixed list interleaves nothing useful. It opens on the
  // visitor's own language when the library stocks it, and the switch only
  // renders when there is a second language to switch to, so a mainland
  // visitor (Bilibili only, all Chinese) sees no switch at all.
  const preferredLanguage = videoLanguageForLocale(locale);
  const state: {
    language: VideoLanguage | null;
    topic: Topic;
    levels: Set<VideoLevel>;
    variants: Set<VideoVariant>;
    query: string;
    sort: VideoSort;
    browseAll: boolean;
  } = {
    language: presentLanguages.includes(preferredLanguage)
      ? preferredLanguage
      : (presentLanguages[0] ?? null),
    topic: 'all',
    levels: new Set(),
    variants: new Set(),
    query: '',
    sort: 'featured',
    browseAll: false,
  };

  const toolbar = document.createElement('div');
  toolbar.className = 'videos-toolbar';

  const languageButtons = new Map<VideoLanguage, HTMLButtonElement>();
  if (presentLanguages.length > 1) {
    const switcher = document.createElement('div');
    switcher.className = 'videos-language';
    switcher.setAttribute('role', 'group');
    switcher.setAttribute('aria-label', t('videos.languageLabel', {}, locale));
    for (const language of presentLanguages) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'videos-language-option';
      button.dataset.value = language;
      button.lang = language;
      button.textContent = t(LANGUAGE_NAME_KEYS[language], {}, locale);
      button.addEventListener('click', () => {
        if (state.language === language) return;
        state.language = language;
        state.browseAll = false;
        apply();
      });
      languageButtons.set(language, button);
      switcher.append(button);
    }
    toolbar.append(switcher);
  }

  const search = document.createElement('input');
  search.type = 'search';
  search.className = 'videos-search';
  search.placeholder = t('videos.searchPlaceholder', {}, locale);
  search.setAttribute('aria-label', t('videos.searchLabel', {}, locale));
  search.addEventListener('input', () => {
    state.query = search.value;
    apply();
  });

  const filters = buildFiltersMenu(locale, {
    onLevel(level) {
      toggle(state.levels, level);
      apply();
    },
    onVariant(variant) {
      toggle(state.variants, variant);
      apply();
    },
    onSort(sort) {
      state.sort = sort;
      apply();
    },
    onClear() {
      state.levels.clear();
      state.variants.clear();
      state.sort = 'featured';
      apply();
    },
  });
  toolbar.append(search, filters.root);

  const topics = document.createElement('div');
  topics.className = 'videos-topics';
  topics.setAttribute('role', 'group');
  topics.setAttribute('aria-label', t('videos.topicLabel', {}, locale));
  const topicButtons = new Map<Topic, HTMLButtonElement>();
  for (const topic of ['all', ...VIDEO_TAGS] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'videos-topic';
    button.dataset.value = topic;
    button.textContent = t(topic === 'all' ? 'videos.allTag' : TAG_LABEL_KEYS[topic], {}, locale);
    button.addEventListener('click', () => {
      state.topic = topic;
      // "All" is also the way home from "Browse all".
      state.browseAll = false;
      apply();
      revealList();
    });
    topicButtons.set(topic, button);
    topics.append(button);
  }

  const home = document.createElement('div');
  home.className = 'videos-home';

  const count = document.createElement('p');
  count.className = 'videos-count';
  count.setAttribute('aria-live', 'polite');

  const grid = document.createElement('ul');
  grid.className = 'videos-grid videos-catalog-grid';

  const empty = document.createElement('p');
  empty.className = 'videos-empty';
  empty.textContent = t(
    youtubeBlocked && available.length === 0 ? 'videos.unavailableInCountry' : 'videos.empty',
    {},
    locale,
  );
  empty.hidden = true;

  const note = document.createElement('p');
  note.className = 'videos-note';
  note.textContent = t(
    presentSources.includes('bilibili')
      ? presentSources.includes('youtube')
        ? 'videos.opensExternally'
        : 'videos.opensOnBilibili'
      : 'videos.opensOnYoutube',
    {},
    locale,
  );
  note.hidden = !presentSources.some((source) => source === 'youtube' || source === 'bilibili');

  function showTopic(topic: Topic): void {
    state.topic = topic;
    state.browseAll = topic === 'all';
    apply();
    revealList();
  }

  // Bring the top of the new list on screen. Where the tabs stick (under
  // 900px) they never leave the screen, so a tap deep in the page would leave
  // the reader mid-list: scroll to what starts under them instead. Elsewhere
  // the tabs themselves come into view, which is a no-op when they already are.
  function revealList(): void {
    const sticky =
      typeof getComputedStyle === 'function' && getComputedStyle(topics).position === 'sticky';
    const target = sticky ? (home.hidden ? count : home) : topics;
    if (typeof target.scrollIntoView !== 'function') return;
    const reduceMotion =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  function apply(): void {
    const shelf =
      state.language === null
        ? available
        : available.filter((video) => video.language === state.language);

    // Every option on screen is derived from the current language's shelf, so
    // no single control can narrow the page to nothing.
    const presentTags = VIDEO_TAGS.filter((tag) => shelf.some((video) => video.tags.includes(tag)));
    const presentLevels = VIDEO_LEVELS.filter((level) =>
      shelf.some((video) => video.level === level),
    );
    const presentVariants = presentVideoVariants(shelf);
    if (state.topic !== 'all' && !presentTags.includes(state.topic)) state.topic = 'all';
    for (const level of state.levels)
      if (!presentLevels.includes(level)) state.levels.delete(level);
    for (const variant of state.variants) {
      if (!presentVariants.includes(variant)) state.variants.delete(variant);
    }

    for (const [language, button] of languageButtons) {
      button.setAttribute('aria-pressed', String(state.language === language));
    }
    for (const [topic, button] of topicButtons) {
      button.hidden = topic !== 'all' && !presentTags.includes(topic);
      button.setAttribute('aria-pressed', String(state.topic === topic));
    }
    filters.sync({
      levels: presentLevels.length > 1 ? presentLevels : [],
      variants: presentVariants.length > 1 ? presentVariants : [],
      selectedLevels: state.levels,
      selectedVariants: state.variants,
      sort: state.sort,
    });

    const isHome =
      state.topic === 'all' &&
      !state.browseAll &&
      state.levels.size === 0 &&
      state.variants.size === 0 &&
      state.query.trim() === '' &&
      state.sort === 'featured' &&
      shelf.length >= HOME_MIN_VIDEOS;

    home.hidden = !isHome;
    count.hidden = isHome;
    if (isHome) {
      home.replaceChildren(
        ...buildHome(shelf, presentTags, locale, {
          onSeeAllTopic: showTopic,
          onSeeAllBeginners() {
            state.levels = new Set(['intro']);
            showTopic('all');
          },
          onBrowseAll() {
            showTopic('all');
          },
        }),
      );
      grid.replaceChildren();
      grid.hidden = true;
      empty.hidden = true;
      return;
    }
    home.replaceChildren();

    const matches = sortVideos(
      filterVideos(shelf, {
        tags: state.topic === 'all' ? new Set() : new Set([state.topic]),
        levels: state.levels,
        variants: state.variants,
        sources: new Set(),
        languages: new Set(),
        query: state.query,
      }),
      state.sort,
    );
    count.textContent =
      matches.length === 1
        ? t('videos.countOne', {}, locale)
        : t('videos.count', { count: matches.length }, locale);
    grid.replaceChildren(...matches.map((video) => buildVideoCard(video, locale)));
    grid.hidden = matches.length === 0;
    empty.hidden = matches.length > 0;
  }

  apply();

  section.append(heading, intro);
  if (ours) section.append(ours);
  section.append(toolbar, topics, home, count, grid, empty);
  if (!note.hidden) section.append(note);
  return section;
}

function toggle<T>(set: Set<T>, value: T): void {
  if (set.has(value)) set.delete(value);
  else set.add(value);
}

// Ours lead when the shelf is on. The library's job changed the day the
// channel published: it is the site's one surface that can turn a visitor
// into a subscriber, and a page whose every card sends traffic to another
// channel cannot do that. Returns null when there is nothing to show.
function buildOurShelf(locale: Locale, youtubeBlocked: boolean): HTMLElement | null {
  const live = FIRST_PARTY_VIDEOS.filter(
    (video) => isVideoLive(video) && isVideoAvailableForViewer(video),
  );
  if (live.length === 0 && youtubeBlocked) return null;
  const ours = document.createElement('section');
  ours.className = 'videos-ours';
  const oursHeading = document.createElement('h2');
  oursHeading.className = 'videos-ours-heading';
  oursHeading.textContent = t('videos.ourHeading', {}, locale);
  const oursIntro = document.createElement('p');
  oursIntro.className = 'videos-ours-intro';
  oursIntro.textContent = t('videos.ourIntro', {}, locale);
  const oursList = document.createElement('ul');
  oursList.className = 'videos-grid videos-ours-grid';
  for (const video of live.filter((video) => !isShort(video)))
    oursList.append(buildVideoCard(video, locale));
  // Shorts get their own row: a 9:16 card in the 16:9 grid would set every
  // row's height. Newest first, like the episodes.
  const shorts = live.filter(isShort).reverse();
  const shortsBlock: HTMLElement[] = [];
  if (shorts.length) {
    const shortsHeading = document.createElement('h3');
    shortsHeading.className = 'videos-shorts-heading';
    shortsHeading.textContent = t('videos.shortsHeading', {}, locale);
    const shortsList = document.createElement('ul');
    shortsList.className = 'videos-grid videos-shorts-grid';
    for (const video of shorts) shortsList.append(buildVideoCard(video, locale));
    shortsBlock.push(shortsHeading, shortsList);
  }
  ours.append(oursHeading, oursIntro, oursList, ...shortsBlock);
  if (!youtubeBlocked) {
    const subscribe = document.createElement('a');
    subscribe.className = 'videos-subscribe';
    subscribe.href = 'https://www.youtube.com/@Mistboard?sub_confirmation=1';
    subscribe.target = '_blank';
    subscribe.rel = 'noopener noreferrer';
    subscribe.textContent = t('videos.subscribe', {}, locale);
    subscribe.addEventListener('click', () => {
      track('video_clicked', { kind: 'subscribe', source: 'youtube', video_key: null });
    });
    ours.append(subscribe);
  }
  return ours;
}

interface HomeActions {
  onSeeAllTopic: (topic: VideoTag) => void;
  onSeeAllBeginners: () => void;
  onBrowseAll: () => void;
}

/** The "Start here" pick: the first video in editorial order that teaches the
 *  rules to a beginner (tagged basics, level intro), so a newcomer's first click
 *  is a lesson rather than whatever leads the ranking (on the Bilibili-only
 *  shelf, an opening). Falls back to the first video when none qualifies. */
export function pickFeatured(shelf: readonly VideoEntry[]): VideoEntry | undefined {
  return (
    shelf.find(
      (video) =>
        video.variant === 'xiangqi' && video.tags.includes('basics') && video.level === 'intro',
    ) ?? shelf[0]
  );
}

// The editorial home: the "Start here" pick large, then rows. The featured
// entry is left out of the rows so no row repeats it.
function buildHome(
  shelf: readonly VideoEntry[],
  presentTags: readonly VideoTag[],
  locale: Locale,
  actions: HomeActions,
): HTMLElement[] {
  const featured = pickFeatured(shelf);
  if (!featured) return [];
  const rest = shelf.filter((video) => video !== featured);
  const blocks: HTMLElement[] = [buildFeatured(featured, locale)];

  // Each video appears once on the home view: a row takes only videos no
  // earlier row showed, so a video tagged twice does not repeat down the page.
  const shown = new Set<VideoEntry>([featured]);
  const take = (videos: readonly VideoEntry[]): VideoEntry[] => {
    const fresh = videos.filter((video) => !shown.has(video)).slice(0, ROW_LENGTH);
    if (fresh.length >= ROW_MIN) for (const video of fresh) shown.add(video);
    return fresh;
  };

  const beginners = take(rest.filter((video) => video.level === 'intro'));
  if (beginners.length >= ROW_MIN) {
    blocks.push(
      buildRow('intro', t('videos.forBeginners', {}, locale), beginners, locale, () =>
        actions.onSeeAllBeginners(),
      ),
    );
  }
  // Basics is left to the beginners row, which it mostly duplicates; the tab
  // still reaches it.
  for (const tag of presentTags) {
    if (tag === 'basics') continue;
    const videos = take(rest.filter((video) => video.tags.includes(tag)));
    if (videos.length < ROW_MIN) continue;
    blocks.push(
      buildRow(tag, t(TAG_LABEL_KEYS[tag], {}, locale), videos, locale, () =>
        actions.onSeeAllTopic(tag),
      ),
    );
  }

  const browseAll = document.createElement('button');
  browseAll.type = 'button';
  browseAll.className = 'videos-browse-all';
  browseAll.textContent = t('videos.browseAll', { count: shelf.length }, locale);
  browseAll.addEventListener('click', actions.onBrowseAll);
  blocks.push(browseAll);
  return blocks;
}

function buildRow(
  key: string,
  title: string,
  videos: readonly VideoEntry[],
  locale: Locale,
  onSeeAll: () => void,
): HTMLElement {
  const row = document.createElement('section');
  row.className = 'videos-shelf';
  row.dataset.row = key;

  const header = document.createElement('div');
  header.className = 'videos-shelf-header';
  const heading = document.createElement('h2');
  heading.className = 'videos-shelf-heading';
  heading.textContent = title;
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'videos-shelf-more';
  more.textContent = t('videos.seeAll', {}, locale);
  more.addEventListener('click', onSeeAll);
  header.append(heading, more);

  const list = document.createElement('ul');
  list.className = 'videos-row';
  for (const video of videos.slice(0, ROW_LENGTH)) list.append(buildVideoCard(video, locale));

  row.append(header, list);
  return row;
}

interface FiltersMenuActions {
  onLevel: (level: VideoLevel) => void;
  onVariant: (variant: VideoVariant) => void;
  onSort: (sort: VideoSort) => void;
  onClear: () => void;
}

interface FiltersMenuState {
  levels: readonly VideoLevel[];
  variants: readonly VideoVariant[];
  selectedLevels: ReadonlySet<VideoLevel>;
  selectedVariants: ReadonlySet<VideoVariant>;
  sort: VideoSort;
}

// One "Filters" button holding the secondary axes. A <details> keeps it
// keyboard- and screen-reader-operable without a popover library; an outside
// click or Escape closes it.
function buildFiltersMenu(
  locale: Locale,
  actions: FiltersMenuActions,
): { root: HTMLElement; sync: (state: FiltersMenuState) => void } {
  const root = document.createElement('details');
  root.className = 'videos-filters';

  const summary = document.createElement('summary');
  summary.className = 'videos-filters-button';
  const label = document.createElement('span');
  label.textContent = t('videos.filters', {}, locale);
  const badge = document.createElement('span');
  badge.className = 'videos-filters-count';
  badge.hidden = true;
  summary.append(label, badge);

  const panel = document.createElement('div');
  panel.className = 'videos-filters-panel';

  const levelGroup = buildFilterGroup(t('videos.levelLabel', {}, locale));
  const variantGroup = buildFilterGroup(t('videos.variantLabel', {}, locale));
  const sortGroup = buildFilterGroup(t('videos.sortLabel', {}, locale));
  sortGroupSeq += 1;
  const sortName = `videos-sort-${sortGroupSeq}`;
  const sortInputs = new Map<VideoSort, HTMLInputElement>();
  for (const sort of SORT_OPTIONS) {
    const { option, input } = buildFilterOption('radio', t(SORT_LABEL_KEYS[sort], {}, locale));
    input.name = sortName;
    input.value = sort;
    input.addEventListener('change', () => {
      if (input.checked) actions.onSort(sort);
    });
    sortInputs.set(sort, input);
    sortGroup.options.append(option);
  }

  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'videos-filters-clear';
  clear.textContent = t('videos.clearFilters', {}, locale);
  clear.addEventListener('click', actions.onClear);

  panel.append(levelGroup.root, variantGroup.root, sortGroup.root, clear);
  root.append(summary, panel);

  const onOutside = (event: Event) => {
    if (!root.isConnected) {
      document.removeEventListener('click', onOutside);
      document.removeEventListener('keydown', onKey);
      return;
    }
    if (root.open && event.target instanceof Node && !root.contains(event.target)) {
      root.open = false;
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && root.open) {
      root.open = false;
      summary.focus();
    }
  };
  document.addEventListener('click', onOutside);
  document.addEventListener('keydown', onKey);

  let levelKey = '';
  let variantKey = '';

  function sync(state: FiltersMenuState): void {
    // Rebuild the option lists only when the language changed what exists, so
    // a click never replaces the checkbox under the pointer.
    const nextLevelKey = state.levels.join(',');
    if (nextLevelKey !== levelKey) {
      levelKey = nextLevelKey;
      levelGroup.options.replaceChildren(
        ...state.levels.map((level) => {
          const { option, input } = buildFilterOption(
            'checkbox',
            t(LEVEL_LABEL_KEYS[level], {}, locale),
          );
          input.value = level;
          input.addEventListener('change', () => actions.onLevel(level));
          return option;
        }),
      );
    }
    const nextVariantKey = state.variants.join(',');
    if (nextVariantKey !== variantKey) {
      variantKey = nextVariantKey;
      variantGroup.options.replaceChildren(
        ...state.variants.map((variant) => {
          const { option, input } = buildFilterOption(
            'checkbox',
            t(VARIANT_LABEL_KEYS[variant], {}, locale),
          );
          input.value = variant;
          input.addEventListener('change', () => actions.onVariant(variant));
          return option;
        }),
      );
    }
    levelGroup.root.hidden = state.levels.length === 0;
    variantGroup.root.hidden = state.variants.length === 0;
    for (const input of levelGroup.options.querySelectorAll('input')) {
      input.checked = state.selectedLevels.has(input.value as VideoLevel);
    }
    for (const input of variantGroup.options.querySelectorAll('input')) {
      input.checked = state.selectedVariants.has(input.value as VideoVariant);
    }
    for (const [sort, input] of sortInputs) input.checked = state.sort === sort;

    const active =
      state.selectedLevels.size + state.selectedVariants.size + (state.sort === 'featured' ? 0 : 1);
    badge.textContent = String(active);
    badge.hidden = active === 0;
    clear.hidden = active === 0;
    root.classList.toggle('is-active', active > 0);
  }

  return { root, sync };
}

function buildFilterGroup(legendText: string): { root: HTMLElement; options: HTMLElement } {
  const root = document.createElement('fieldset');
  root.className = 'videos-filter-group';
  const legend = document.createElement('legend');
  legend.className = 'videos-filter-legend';
  legend.textContent = legendText;
  const options = document.createElement('div');
  options.className = 'videos-filter-options';
  root.append(legend, options);
  return { root, options };
}

function buildFilterOption(
  type: 'checkbox' | 'radio',
  text: string,
): { option: HTMLLabelElement; input: HTMLInputElement } {
  const option = document.createElement('label');
  option.className = 'videos-filter-option';
  const input = document.createElement('input');
  input.type = type;
  const span = document.createElement('span');
  span.textContent = text;
  option.append(input, span);
  return { option, input };
}

// Cross-axis AND, within-axis OR: a video shows if it matches at least one
// selected value in every axis that has a selection. The text query is a
// case-insensitive substring match on title + author.
export function filterVideos(videos: readonly VideoEntry[], filters: VideoFilters): VideoEntry[] {
  const needle = filters.query.trim().toLowerCase();
  return videos.filter((video) => {
    if (filters.tags.size > 0 && !video.tags.some((tag) => filters.tags.has(tag))) return false;
    if (filters.levels.size > 0 && !filters.levels.has(video.level)) return false;
    if (filters.variants.size > 0 && !filters.variants.has(video.variant)) return false;
    if (filters.sources.size > 0 && !filters.sources.has(video.source)) return false;
    if (filters.languages.size > 0 && !filters.languages.has(video.language)) return false;
    if (needle === '') return true;
    return [
      video.title,
      video.author,
      ...Object.values(videoDisplayCopy(video, 'zh-Hans')),
      ...Object.values(videoDisplayCopy(video, 'zh-Hant')),
    ].some((text) => text.toLowerCase().includes(needle));
  });
}

// Editorial order first: `featured` is the VIDEOS array as written, so the
// ranking is maintained by moving lines in videos-data.ts rather than by a score
// this has to recompute. It is deliberately a no-op sort and not the absence of
// one, so that a filtered subset still comes out ranked: the filters slice the
// list, the order survives the slice.
//
// The other modes reorder it. Length sorts push unknown-duration videos to the
// end, though the catalogue has none: `scripts/videos-audit.mjs` backfills
// durations and a test in videos.test.ts fails if one lands without.
export function sortVideos(videos: readonly VideoEntry[], sort: VideoSort): VideoEntry[] {
  const list = [...videos];
  switch (sort) {
    case 'featured':
      return list;
    case 'newest':
      return list.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    case 'longest':
      return list.sort((a, b) => (b.durationMinutes ?? -1) - (a.durationMinutes ?? -1));
    case 'shortest':
      return list.sort((a, b) => (a.durationMinutes ?? Infinity) - (b.durationMinutes ?? Infinity));
  }
}

function presentVideoVariants(videos: readonly VideoEntry[]): VideoVariant[] {
  const seen = new Set<VideoVariant>();
  for (const video of videos) seen.add(video.variant);
  // Stable, meaningful order rather than insertion order.
  return (['xiangqi', 'jieqi', 'fog'] as const).filter((variant) => seen.has(variant));
}

function presentVideoSources(videos: readonly VideoEntry[]): VideoSource[] {
  const seen = new Set<VideoSource>();
  for (const video of videos) seen.add(video.source);
  return (['youtube', 'bilibili', 'mistboard'] as const).filter((source) => seen.has(source));
}

// Shared by the card and the featured pick: destination, new-tab policy, and
// the click event. Outbound clicks are the only signal the library has: a
// YouTube visit leaves no pageview here, and the referrer is stripped on the
// way back.
function wireVideoLink(link: HTMLAnchorElement, video: VideoEntry): void {
  link.href = videoWatchUrl(video);
  switch (video.source) {
    case 'youtube':
    case 'bilibili':
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      break;
    case 'mistboard':
      break;
  }
  link.addEventListener('click', () => {
    track('video_clicked', {
      kind: 'card',
      source: video.source,
      video_key: videoKey(video),
      first_party: video.firstParty === true || video.source === 'mistboard',
      level: video.level,
      language: video.language,
    });
  });
}

function buildThumb(video: VideoEntry, locale: Locale, className: string): HTMLElement {
  const thumb = document.createElement('span');
  thumb.className = className;
  const img = document.createElement('img');
  img.referrerPolicy = 'no-referrer';
  // A failed remote request (hotlink protection, COEP or a blocker) falls back
  // once to local art. A missing fallback cannot trigger an error loop.
  img.addEventListener(
    'error',
    () => {
      img.src = '/video-thumbs/unavailable.svg';
    },
    { once: true },
  );
  img.src = videoThumbUrl(video);
  img.alt = '';
  img.loading = 'lazy';
  thumb.append(img);

  if (video.firstParty === true || video.source === 'mistboard') {
    const badge = document.createElement('span');
    badge.className = 'videos-source-badge';
    badge.textContent = t('videos.badge.mistboard', {}, locale);
    thumb.append(badge);
  }
  if (video.durationMinutes !== undefined) {
    const duration = document.createElement('span');
    duration.className = 'videos-duration';
    duration.textContent = t('videos.duration', { count: video.durationMinutes }, locale);
    thumb.append(duration);
  }
  return thumb;
}

// "author · YouTube": where the click goes is part of deciding to click.
function buildMeta(video: VideoEntry, locale: Locale, className: string): HTMLElement {
  const meta = document.createElement('span');
  meta.className = className;
  const author = document.createElement('span');
  author.className = 'videos-card-author';
  author.textContent = videoDisplayCopy(video, locale).author;
  meta.append(author);
  if (video.source !== 'mistboard') {
    const source = document.createElement('span');
    source.className = 'videos-card-source';
    source.textContent = t(SOURCE_LABEL_KEYS[video.source], {}, locale);
    meta.append(document.createTextNode(' · '), source);
  }
  return meta;
}

function buildFeatured(video: VideoEntry, locale: Locale): HTMLElement {
  const featured = document.createElement('article');
  featured.className = 'videos-featured';

  const link = document.createElement('a');
  link.className = 'videos-featured-link';
  wireVideoLink(link, video);

  const body = document.createElement('span');
  body.className = 'videos-featured-body';
  const eyebrow = document.createElement('span');
  eyebrow.className = 'videos-featured-eyebrow';
  eyebrow.textContent = t('videos.startHere', {}, locale);
  const title = document.createElement('span');
  title.className = 'videos-featured-title';
  title.textContent = videoDisplayCopy(video, locale).title;
  const meta = buildMeta(video, locale, 'videos-featured-meta');
  const about = document.createElement('span');
  about.className = 'videos-featured-about';
  about.textContent = [
    t(LEVEL_LABEL_KEYS[video.level], {}, locale),
    ...video.tags.slice(0, 1).map((tag) => t(TAG_LABEL_KEYS[tag], {}, locale)),
  ].join(' · ');
  body.append(eyebrow, title, meta, about);

  const thumb = buildThumb(video, locale, 'videos-thumb videos-featured-thumb');
  // The pick is above the fold: fetch it now, not when it scrolls in.
  const img = thumb.querySelector('img');
  if (img) img.loading = 'eager';
  link.append(thumb, body);
  featured.append(link);
  return featured;
}

export function buildVideoCard(video: VideoEntry, locale: Locale = currentLocale()): HTMLElement {
  const item = document.createElement('li');
  item.className = 'videos-card';

  const link = document.createElement('a');
  link.className = 'videos-card-link';
  wireVideoLink(link, video);

  const title = document.createElement('span');
  title.className = 'videos-card-title';
  title.textContent = videoDisplayCopy(video, locale).title;

  link.append(
    buildThumb(video, locale, 'videos-thumb'),
    title,
    buildMeta(video, locale, 'videos-card-meta'),
  );
  item.append(link);
  return item;
}

/** `country` bakes the copy for a country that blocks YouTube, without its cards. */
export function renderVideosShellForPrerender(locale: Locale, country?: string): Promise<string> {
  return prerenderMount(locale, mountVideos, country);
}
