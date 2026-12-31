// feature-flags has no imports, so this module still loads without
// @mistboard/game built.

export type Locale = 'en' | 'zh-Hans' | 'zh-Hant';

export const SUPPORTED_LOCALES: readonly Locale[] = ['en', 'zh-Hans', 'zh-Hant'];

export const DEFAULT_LOCALE: Locale = 'en';
export const LOCALE_STORAGE_KEY = 'mistboard.locale';
export const FIRST_LOCALE_STORAGE_KEY = 'mistboard.firstLocale';

export type LocaleMeta = {
  dateLocale: string;
  displayName: string;
  htmlLang: string;
  pathPrefix: string;
};

export const LOCALE_META: Record<Locale, LocaleMeta> = {
  en: {
    dateLocale: 'en-US',
    displayName: 'English',
    htmlLang: 'en',
    pathPrefix: '',
  },
  'zh-Hans': {
    dateLocale: 'zh-CN',
    displayName: '简体中文',
    htmlLang: 'zh-Hans',
    pathPrefix: '/zh-hans',
  },
  'zh-Hant': {
    dateLocale: 'zh-TW',
    displayName: '繁體中文',
    htmlLang: 'zh-Hant',
    pathPrefix: '/zh-hant',
  },
};

export function isLocale(value: string | null | undefined): value is Locale {
  return SUPPORTED_LOCALES.includes(value as Locale);
}

export function isArticleLocale(
  locale: Locale | null | undefined,
): locale is 'zh-Hans' | 'zh-Hant' {
  return locale === 'zh-Hans' || locale === 'zh-Hant';
}

export function localeFromPath(pathname = currentPathname()): Locale | null {
  const lower = pathname.toLowerCase();
  if (lower === '/zh-hans' || lower.startsWith('/zh-hans/')) return 'zh-Hans';
  if (lower === '/zh-hant' || lower.startsWith('/zh-hant/')) return 'zh-Hant';
  return null;
}

// /puzzles has no locale prefix; the server sends /zh-hans/puzzles/... to
// /puzzles/...?lang=zh-hans. Store that language and drop the parameter, so a
// later switch from the language menu is not undone by the same URL reloading.
export function puzzlesQueryLocale(): Locale | null {
  if (typeof window === 'undefined') return null;
  const { pathname, search, hash } = window.location;
  if (pathname !== '/puzzles' && !pathname.startsWith('/puzzles/')) return null;
  const params = new URLSearchParams(search);
  const raw = params.get('lang')?.toLowerCase();
  const locale =
    raw === 'zh-hans' ? 'zh-Hans' : raw === 'zh-hant' ? 'zh-Hant' : raw === 'en' ? 'en' : null;
  if (!locale) return null;
  params.delete('lang');
  const query = params.toString();
  try {
    window.history.replaceState(
      window.history.state,
      '',
      `${pathname}${query ? `?${query}` : ''}${hash}`,
    );
  } catch {
    // A sandboxed frame can refuse replaceState; the stored locale still holds.
  }
  return locale;
}

export function storedLocale(): Locale | null {
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function setStoredLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Storage can be unavailable in private mode or tests.
  }
}

// Every language the browser lists, in order. Empty outside a browser.
export function browserLanguageList(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  const languages = navigator.languages ?? [];
  if (languages.length > 0) return languages;
  return navigator.language ? [navigator.language] : [];
}

export function browserLocale(): Locale | null {
  if (typeof navigator === 'undefined') return null;
  const languages = navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  for (const language of languages) {
    const locale = localeFromLanguageTag(language);
    if (locale) return locale;
  }
  return null;
}

// Regions that pin a script regardless of the language subtag. Neither list is
// exhaustive; an unlisted region falls through to the per-language default.
// Exported, with the script sets and per-language defaults below, for the
// piece-set first-paint script (piece-set-first-paint.ts), which mirrors
// localeFromLanguageTag before the app loads.
export const ZH_HANT_REGIONS: ReadonlySet<string> = new Set(['tw', 'hk', 'mo']);
export const ZH_HANS_REGIONS: ReadonlySet<string> = new Set(['cn', 'sg', 'my']);

// Matched against any subtag, not just the script position: `zh-Hant-HK` is the
// canonical BCP-47 tag for Hong Kong Traditional, and the legacy `zh-cht` /
// `zh-chs` forms put the script where a region would normally sit. An earlier
// exact-match allowlist missed both and fell through to Simplified, so a Hong
// Kong reader was served the wrong script.
export const ZH_HANT_SCRIPTS: ReadonlySet<string> = new Set(['hant', 'cht']);
export const ZH_HANS_SCRIPTS: ReadonlySet<string> = new Set(['hans', 'chs']);

// Cantonese resolves to a Chinese locale rather than the English fallback: its
// readers are concentrated in Hong Kong and Macau, and written Cantonese there
// is Traditional. Only the default differs from `zh` — an explicit script or a
// mainland region still decides, so `yue-CN` is Simplified.
export const DEFAULT_SCRIPT_BY_LANGUAGE: Readonly<Record<string, Locale>> = {
  yue: 'zh-Hant',
  zh: 'zh-Hans',
};

export function localeFromLanguageTag(language: string | null | undefined): Locale | null {
  if (!language) return null;
  const subtags = language.toLowerCase().split('-');
  const primary = subtags[0];
  if (primary === 'en') return 'en';
  const fallback = primary ? DEFAULT_SCRIPT_BY_LANGUAGE[primary] : undefined;
  if (!fallback) return null;
  // An explicit script wins over the region: `zh-Hans-HK` is Simplified.
  if (subtags.some((subtag) => ZH_HANT_SCRIPTS.has(subtag))) return 'zh-Hant';
  if (subtags.some((subtag) => ZH_HANS_SCRIPTS.has(subtag))) return 'zh-Hans';
  if (subtags.some((subtag) => ZH_HANT_REGIONS.has(subtag))) return 'zh-Hant';
  if (subtags.some((subtag) => ZH_HANS_REGIONS.has(subtag))) return 'zh-Hans';
  return fallback;
}

// Which input decided the locale. Reported with the resolution so we can tell a
// visitor we routed from their browser (a guess we might be getting wrong) apart
// from one who picked a language themselves (a guess they already corrected).
export type LocaleSource = 'path' | 'stored' | 'browser' | 'default';

export type LocaleResolution = {
  browserTag: string | null;
  locale: Locale;
  source: LocaleSource;
};

// The raw first entry of navigator.languages, unmapped. Carried through so the
// tag distribution is visible in telemetry: localeFromLanguageTag above folds
// unknown tags into a supported locale silently, and the raw tag is the only way
// to catch a fold that is wrong.
function primaryBrowserTag(): string | null {
  if (typeof navigator === 'undefined') return null;
  const languages = navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  return languages[0] ?? null;
}

export function resolveLocale(): LocaleResolution {
  const browserTag = primaryBrowserTag();
  const fromPath = localeFromPath();
  if (fromPath) return { browserTag, locale: fromPath, source: 'path' };
  const fromStorage = storedLocale();
  if (fromStorage) return { browserTag, locale: fromStorage, source: 'stored' };
  const fromBrowser = browserLocale();
  if (fromBrowser) return { browserTag, locale: fromBrowser, source: 'browser' };
  return { browserTag, locale: DEFAULT_LOCALE, source: 'default' };
}

export function currentLocale(): Locale {
  return resolveLocale().locale;
}

// Sent with the /api/auth/me request of a page load, and only there. It tells
// the server which language the player reads the site in, for the language of
// their email, and that they opened a page. A background poll must not send it.
export function pageVisitHeaders(): Record<string, string> {
  return { 'x-mistboard-page-locale': currentLocale() };
}

export function applyAccountLocalePreference(locale: string | null | undefined): boolean {
  if (!locale || localeFromPath()) return false;
  const previous = currentLocale();
  const supportedLocale = isLocale(locale) ? locale : DEFAULT_LOCALE;
  setStoredLocale(supportedLocale);
  applyDocumentLocale(supportedLocale);
  return previous !== supportedLocale;
}

// The locale this browser was first served, kept for good. Board defaults (piece
// set, river text, move notation) read it instead of the current locale, so a
// reader who switches the interface language keeps the board they started on
// (Brian, 2026-10-29: switching to Chinese should not switch the notation). Only
// the guess is kept; what the board defaults to for it can still change.
export function firstLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(FIRST_LOCALE_STORAGE_KEY);
    if (isLocale(stored)) return stored;
    const locale = currentLocale();
    window.localStorage.setItem(FIRST_LOCALE_STORAGE_KEY, locale);
    return locale;
  } catch {
    return currentLocale();
  }
}

export function initializeLocaleFromCurrentUrl(): Locale {
  // Before the path is stored, so a first visit records the page it landed on.
  firstLocale();
  const pathLocale = localeFromPath() ?? puzzlesQueryLocale();
  if (pathLocale) setStoredLocale(pathLocale);
  const locale = currentLocale();
  applyDocumentLocale(locale);
  return locale;
}

export function applyDocumentLocale(locale: Locale): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = LOCALE_META[locale].htmlLang;
}

export function localizedHref(path: string, locale = currentLocale()): string {
  if (!path.startsWith('/')) return path;
  const { pathname, suffix } = splitPathSuffix(stripLocalePrefix(path));
  const prefix = contentLocalePrefix(locale);
  if (!prefix || !isContentPath(pathname)) return `${pathname}${suffix}`;
  return `${prefix}${pathname}${suffix}`;
}

export type LocaleSwitchNavigation = { kind: 'navigate'; href: string } | { kind: 'reload' };

// How the language switcher should leave the page once the new locale is
// stored. Only the routes isContentPath lists (home, /rules, /blog,
// /learn/xiangqi, /practice, /bots, /champions, /videos, the About pages with
// zh copies, the study list and its permalinks, the launched analysis boards,
// editors, players, broadcasts and the correspondence page) carry a locale prefix, so on every
// other route localizedHref hands back the current URL unchanged. Assigning an identical
// URL to location.href normally reloads, but when the URL carries a fragment
// (/feed#id, /learn#/stage, /api-docs#tag) the browser treats it as a
// same-document fragment navigation and reloads nothing, leaving the page in
// the old language until a manual refresh. Reload explicitly in that case.
export function localeSwitchNavigation(
  currentHref: string,
  locale: Locale,
): LocaleSwitchNavigation {
  const href = localizedHref(currentHref, locale);
  const { pathname: nextPath, suffix: nextSuffix } = splitPathSuffix(href);
  const { pathname: currentPath, suffix: currentSuffix } = splitPathSuffix(currentHref);
  const nextSearch = nextSuffix.split('#')[0];
  const currentSearch = currentSuffix.split('#')[0];
  if (nextPath === currentPath && nextSearch === currentSearch) return { kind: 'reload' };
  return { kind: 'navigate', href };
}

export function contentLocalePrefix(locale: Locale): string {
  if (locale === 'zh-Hans' || locale === 'zh-Hant') return LOCALE_META[locale].pathPrefix;
  return '';
}

export function stripLocalePrefix(path: string): string {
  const { pathname, suffix } = splitPathSuffix(path);
  const lower = pathname.toLowerCase();
  for (const locale of SUPPORTED_LOCALES) {
    const prefix = LOCALE_META[locale].pathPrefix;
    if (!prefix) continue;
    if (lower === prefix || lower.startsWith(`${prefix}/`)) {
      const stripped = pathname.slice(prefix.length) || '/';
      return `${stripped}${suffix}`;
    }
  }
  return path;
}

/** The analysis boards that also answer under /zh-hans and /zh-hant. Spelled out
 *  here, not imported from analysis-catalog, because this module is loaded by
 *  nearly every web file and must not pull in @mistboard/game (the i18n check
 *  runs without it built). analysis-catalog.test.ts pins it to the catalog's
 *  LOCALIZED_ANALYSIS_VARIANT_IDS. */
export const LOCALIZED_ANALYSIS_PATH_SLUGS: readonly string[] = [
  'xiangqi',
  'jieqi',
  'banqi',
  'ffq-banqi',
  'three-kingdoms-banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'jungle-flip',
  'chinese-checkers',
  'go',
  'gomoku',
];

function isLocalizedAnalysisPathname(pathname: string): boolean {
  const match = /^\/analysis\/([a-z0-9-]+)$/.exec(pathname);
  if (match === null) return false;
  return LOCALIZED_ANALYSIS_PATH_SLUGS.includes(match[1]);
}

/** The board editors that also answer under /zh-hans and /zh-hant: every
 *  launched board with an editor. Spelled out for the same
 *  reason as the analysis list; editor-catalog.test.ts pins it to the catalog's
 *  LOCALIZED_EDITOR_VARIANT_IDS. */
export const LOCALIZED_EDITOR_PATH_SLUGS: readonly string[] = [
  'xiangqi',
  'jieqi',
  'banqi',
  'ffq-banqi',
  'three-kingdoms-banqi',
  'duck-xiangqi',
  'crazyhouse-xiangqi',
  'dark-xiangqi',
  'dark-chess',
  'jungle',
  'jungle-flip',
  'chinese-checkers',
  'go',
  'gomoku',
];

function isLocalizedEditorPathname(pathname: string): boolean {
  const match = /^\/editor\/([a-z0-9-]+)$/.exec(pathname);
  return match !== null && LOCALIZED_EDITOR_PATH_SLUGS.includes(match[1]);
}

function isContentPath(pathname: string): boolean {
  return (
    pathname === '/' ||
    pathname === '/rules' ||
    pathname.startsWith('/rules/') ||
    pathname === '/blog' ||
    pathname.startsWith('/blog/') ||
    pathname === '/learn/xiangqi' ||
    pathname === '/practice' ||
    // 揭棋在线玩: the play pages and their index (packages/game play-pages.ts).
    pathname === '/play' ||
    pathname.startsWith('/play/') ||
    // 象棋人机对战: the bot directory has Chinese URLs, so a link or the
    // language switcher on it lands a Chinese reader on /zh-hans/bots.
    pathname === '/bots' ||
    // Engine champions, moved from brianhliou.com with its zh pages.
    pathname === '/champions' ||
    // The About pages prerendered in Chinese since 2026-11-07. The rest of the
    // About rail (stats, news, changelog, contact, lag, developers, API docs,
    // thanks, verify title) has no zh URL and stays bare.
    pathname === '/about' ||
    pathname === '/faq' ||
    pathname === '/terms' ||
    pathname === '/privacy' ||
    pathname === '/source' ||
    pathname === '/contribute' ||
    pathname === '/creators' ||
    pathname === '/data/about' ||
    pathname === '/washington-xiangqi' ||
    pathname === '/videos' ||
    // 通信对局: the correspondence page (#1359); a challenge invite stays bare.
    pathname === '/correspondence' ||
    // The study list and its permalinks (/zh-hans/study, /zh-hans/study/:id).
    pathname === '/study' ||
    pathname.startsWith('/study/') ||
    // 象棋AI分析, 揭棋在线分析 and 摆残局: every launched analysis board and
    // board editor has zh URLs; a retired board and the bare /analysis and
    // /editor aliases do not.
    isLocalizedAnalysisPathname(pathname) ||
    isLocalizedEditorPathname(pathname) ||
    // 象棋棋手: the player index and each player page (#1314); the teams
    // pages stay English-only.
    pathname === '/players' ||
    /^\/players\/(?!teams$)[^/]+$/.test(pathname) ||
    // 象棋赛事直播: the broadcast index and each event page (#1314); rounds,
    // boards and the section's own pages stay English-only.
    pathname === '/broadcast/xiangqi' ||
    /^\/broadcast\/xiangqi\/(?!(?:board|calendar|about|ops)$)[^/]+$/.test(pathname)
  );
}

function splitPathSuffix(path: string): { pathname: string; suffix: string } {
  const match = path.match(/^([^?#]*)(.*)$/);
  return {
    pathname: match?.[1] || '/',
    suffix: match?.[2] || '',
  };
}

function currentPathname(): string {
  return typeof window === 'undefined' ? '/' : window.location.pathname;
}
