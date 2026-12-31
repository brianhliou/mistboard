// First: built-ins older Safari lacks, before any other module body runs.
import './legacy-polyfills.js';
import './app-base.css';
import {
  embedChannelFromSearch,
  embedColorFromSearch,
  embedLineFromSearch,
  embedNotationFromSearch,
  embedPlyFromSearch,
  embedPovFromSearch,
  embedRouteFromPath,
  embedSolutionHiddenFromSearch,
  embedTablebaseFromSearch,
  embedThemeFromSearch,
} from './embed/embed-route.js';
import './board-fog.css';
import './styles.css';
import { isPlayIndexPath, playPageFromPath } from '@mistboard/game/play-pages';
import { initializeAccountNav } from './account-nav.js';
import { analysisVariantFromPath } from './analysis-catalog.js';
import { captureException, initializeAnalytics, track, trackLocaleResolved } from './analytics.js';
import type { ArticleLang } from './article-i18n.js';
import { contentLanguageIndexForSlug } from './articles/content-language-index.js';
import { initializeAuthSourceTracking } from './auth-redirect.js';
import {
  chunkLoadFailureContext,
  chunkReloadPending,
  clearChunkReloadAttempt,
  installGlobalChunkLoadRecovery,
  mountFailureText,
  reloadForChunkLoadError,
  stylesheetServedDespiteFailure,
  takeChunkReloadReport,
} from './chunk-load-recovery.js';
import { editorVariantFromPath } from './editor/editor-catalog.js';
import { coordinateTrainerEnabled, correspondenceEnabled } from './feature-flags.js';
import { ensureLocaleCatalog, type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, initializeLocaleFromCurrentUrl, resolveLocale } from './i18n/locale.js';
import {
  achievementsNotificationSource,
  challengesNotificationSource,
  correspondenceFinishedNotificationSource,
  correspondenceNotificationSource,
  followersNotificationSource,
  forumNotificationSource,
  inboxNotificationSource,
  registerNotificationSource,
  seekExpiryNotificationSource,
} from './notification-nav.js';
import { setRatedModeEnabled } from './rated-flag.js';
import {
  mountRestartBanner,
  refreshRestartBanner,
  restartBannerModeFrom,
  setRestartBanner,
} from './restart-banner.js';
import { captureServerRender } from './server-render-fallback.js';
import { syncNavQuickPieces } from './site-shell.js';
import { initializeThemeSettings, pinSiteTheme, relabelThemeControls } from './theme.js';
import {
  legacyGameRouteForRoomId,
  type WebVariantTenant,
  webVariantTenantForRoomId,
  webVariantTenants,
} from './variant-tenant/registry.js';
import { pinXiangqiNotation } from './xiangqi-notation.js';

// Installed before anything else so EVERY later dynamic import — including
// post-bootstrap lazy loads on long-lived tabs (/watch) that no per-mount guard
// wraps — gets the one-shot stale-chunk reload after a deploy.
installGlobalChunkLoadRecovery();
// This page is the landing of a stale-chunk reload: report it from here, since
// the page that reloaded could not (#1418).
const chunkReloadReport = takeChunkReloadReport();
if (chunkReloadReport) track('stale_chunk_reload', chunkReloadReport);
// Resolved before the initializer, which writes a URL-prefixed locale into
// storage: reading the source after that write would report every /zh-hans
// visit as 'stored' and hide how the visitor actually arrived.
const bootLocaleResolution = resolveLocale();
const bootLocale = initializeLocaleFromCurrentUrl();
trackLocaleResolved(bootLocaleResolution);
// zh catalogs live in lazy per-locale chunks (see i18n/catalog.ts). Kick the
// load off now and hold localized rendering (nav, page mounts, localized
// titles) on this one promise, so zh visitors get zh copy on first paint; for
// English it resolves immediately. A failed fetch degrades to English copy;
// the stale-chunk-after-deploy case is already covered by the one-shot reload
// in installGlobalChunkLoadRecovery above.
const localeReady = ensureLocaleCatalog(bootLocale).catch(() => undefined);
initializeThemeSettings();
void localeReady.then(() => relabelThemeControls());
// The phone bar's pieces button in a prerendered page shows the set the build
// baked; redraw it from the reader's own now, not when the route chunk mounts
// (piece-set-first-paint.ts holds the first-paint hide this ends).
syncNavQuickPieces();
// Register notification sources before the nav mounts — account-nav mounts the
// bell once signed in, and a bell with no sources is a no-op. Correspondence
// rides its build flag; the inbox source is unconditional (its fetch 401s to a
// zero snapshot for anonymous visitors, and the bell only mounts signed-in).
if (correspondenceEnabled()) registerNotificationSource(correspondenceNotificationSource);
registerNotificationSource(inboxNotificationSource);
registerNotificationSource(followersNotificationSource);
registerNotificationSource(forumNotificationSource);
// Directed challenges are correspondence seeks, so this source has nothing to
// report unless correspondence is on.
if (correspondenceEnabled()) registerNotificationSource(challengesNotificationSource);
// A public board seek that lapsed with no taker: told once, then seen.
if (correspondenceEnabled()) registerNotificationSource(seekExpiryNotificationSource);
// A correspondence game that ended while you were away: told once, then seen.
if (correspondenceEnabled()) registerNotificationSource(correspondenceFinishedNotificationSource);
// Newly unlocked achievements (bot ladders and milestones): told once, then seen.
registerNotificationSource(achievementsNotificationSource);
// An embed runs inside SOMEONE ELSE'S page, so the site bootstrap below is not
// just wasted work there, it is work we have no business doing in their document:
// the account nav fetches /api/auth/me with credentials, and analytics reports a
// pageview for a visit to a third party's site. embed-route.ts is deliberately
// import-free so this question can be answered before any of that runs.
const isEmbedDocument =
  embedRouteFromPath(window.location.pathname.replace(/\/+$/, '') || '/') !== null;

// An embedder with one theme can pin the board to it. Applied after the theme
// bootstrap above, so it overrides what that resolved from the reader's OS.
if (isEmbedDocument) {
  const pinned = embedThemeFromSearch(window.location.search);
  if (pinned) pinSiteTheme(pinned);
  // Same idea for move labels: an embed's reader has no stored preference, so
  // without this every embed shows the coordinate default.
  const notation = embedNotationFromSearch(window.location.search);
  if (notation) pinXiangqiNotation(notation);
}

// The account nav renders localized labels, so it waits for the locale chunk
// like the route mounts do (mountOrReport). The restart banner mounts at once
// (a drain must never wait on a chunk) and repaints in the page's language
// once the chunk lands; until then it reads in English.
if (!isEmbedDocument) {
  void localeReady.then(() => initializeAccountNav());
  mountRestartBanner();
  void localeReady.then(() => refreshRestartBanner());
}
// Its only consumers are the restart banner and the rated-mode flag, both of
// which an embed has no use for.
if (!isEmbedDocument)
  void fetch('/api/server-status')
    .then((r) => (r.ok ? r.json() : null))
    .then(
      (
        data: {
          restartAt: number | null;
          restartPhase?: 'pending' | 'restarting' | null;
          restartMode?: 'hold' | 'resume' | null;
          ratedEnabled?: boolean;
          correspondenceRatedEnabled?: boolean;
        } | null,
      ) => {
        if (data) {
          const phase =
            data.restartPhase === 'pending' || data.restartPhase === 'restarting'
              ? data.restartPhase
              : typeof data.restartAt === 'number'
                ? 'pending'
                : null;
          setRestartBanner(phase, data.restartAt, restartBannerModeFrom(data.restartMode));
        }
        if (data) {
          setRatedModeEnabled(data.ratedEnabled === true, data.correspondenceRatedEnabled === true);
        }
      },
    )
    .catch(() => {
      /* banner stays hidden; WS broadcast still covers in-game users */
    });

if (!isEmbedDocument) initializeAuthSourceTracking();
void initializeAnalytics(isEmbedDocument);

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('missing #app');
const appRoot = app;
// Before any mount touches #app: what the server prerendered, if anything.
const serverRender = captureServerRender(appRoot);

const params = new URLSearchParams(window.location.search);
const path = window.location.pathname.replace(/\/+$/, '') || '/';
const replaySample = params.get('replay');
const playDeepLink = params.get('play');
// The dev live-room shortcut (?room= / ?variant= / ?dev). /games/search,
// /data and profiles own their own ?variant= (the picker), so the shortcut must not claim
// those pages.
const wantsLive =
  import.meta.env.DEV &&
  !playDeepLink &&
  path !== '/games/search' &&
  !path.startsWith('/@/') &&
  path !== '/data' &&
  !playPageFromPath(path) &&
  (params.has('room') || params.has('variant') || params.has('dev'));
const page = params.get('page');
const gameRoomId = gameRoomIdFromPath(path);
const legacyGameRoute = gameRoomId ? legacyGameRouteForRoomId(gameRoomId) : null;
const tenantPostgame = tenantPostgameFromPath(path);
const liveRoomId = liveRoomIdFromPath(path);
const wantsAbout =
  path === '/about' || path === '/zh-hans/about' || path === '/zh-hant/about' || page === 'about';
const wantsSource =
  path === '/source' ||
  path === '/zh-hans/source' ||
  path === '/zh-hant/source' ||
  page === 'source';
const wantsContact = path === '/contact' || page === 'contact';
const wantsPatron = path === '/patron' || page === 'patron';
const wantsFaq =
  path === '/faq' || path === '/zh-hans/faq' || path === '/zh-hant/faq' || page === 'faq';
const wantsTerms =
  path === '/terms' || path === '/zh-hans/terms' || path === '/zh-hant/terms' || page === 'terms';
const wantsPrivacy =
  path === '/privacy' ||
  path === '/zh-hans/privacy' ||
  path === '/zh-hant/privacy' ||
  page === 'privacy';
const wantsContribute =
  path === '/contribute' ||
  path === '/zh-hans/contribute' ||
  path === '/zh-hant/contribute' ||
  page === 'contribute';
const wantsCreators =
  path === '/creators' ||
  path === '/zh-hans/creators' ||
  path === '/zh-hant/creators' ||
  page === 'creators';
// Engine champions: locale-prefixed like /bots, so the zh copies moved from
// brianhliou.com/zh-hans/challenges/ have URLs of their own. The page was
// /challenges until 2026-10-07: the server 301s the old paths
// (legacyPageRedirect); the client still takes them (Vite dev, a cached shell)
// and swaps the address bar to the canonical URL.
const wantsLegacyChampions =
  path === '/challenges' || path === '/zh-hans/challenges' || path === '/zh-hant/challenges';
if (wantsLegacyChampions) {
  window.history.replaceState(
    window.history.state,
    '',
    `${path.replace(/challenges$/, 'champions')}${window.location.search}${window.location.hash}`,
  );
}
const wantsChampions =
  wantsLegacyChampions ||
  path === '/champions' ||
  path === '/zh-hans/champions' ||
  path === '/zh-hant/champions';
const wantsChangelog =
  path === '/changelog' || /^\/changelog\/\d{4}-\d{2}$/.exec(path) !== null || page === 'changelog';
const wantsDevelopers = path === '/developers' || page === 'developers';
const wantsApiDocs = path === '/api-docs' || page === 'api-docs';
const wantsThanks = path === '/thanks' || page === 'thanks';
const wantsLag = path === '/lag' || page === 'lag';
const wantsClubWashington =
  path === '/washington-xiangqi' ||
  path === '/zh-hans/washington-xiangqi' ||
  path === '/zh-hant/washington-xiangqi';
const wantsAccount = path === '/account' || page === 'account';
const wantsAccountSettings =
  path === '/account/settings' ||
  path.startsWith('/account/settings/') ||
  page === 'account-settings';
// /inbox (thread list) and /inbox/:handle (open conversation). Signed-in-only
// surface; the page itself renders a sign-in prompt for anonymous visitors.
// /inbox/reports is the admin report queue and wins over the :handle pattern
// (same reserved-literal tradeoff as the API routes).
const wantsInboxReports = path === '/inbox/reports';
const inboxMatch = wantsInboxReports ? null : path.match(/^\/inbox(?:\/([^/]+))?$/);
const wantsInbox = inboxMatch !== null;
const inboxHandle = inboxMatch?.[1] ? decodeURIComponent(inboxMatch[1]) : null;
// The Friends page (/following): the signed-in viewer's followed players.
// Signed-in-only; the page itself renders a sign-in prompt for anonymous
// visitors. Deliberately not in the sitemap (a private, self-only surface).
const wantsFollowing = path === '/following' || path === '/friends' || page === 'following';
// The bell's full history (/notifications): self-only like /following, with a
// sign-in notice for anonymous visitors and never in the sitemap.
const wantsNotifications = path === '/notifications';
// Interactive beginner course (lichess /learn parity), xiangqi first. Ungated —
// distinct from the legacy /learn hub above.
// Locale-prefixed too (/zh-hans/learn/xiangqi): localeFromPath() lands the
// visitor on the Chinese course, the same shape as /zh-hans/videos.
const wantsLearnXiangqi =
  path === '/learn/xiangqi' ||
  path === '/zh-hans/learn/xiangqi' ||
  path === '/zh-hant/learn/xiangqi';
// Coordinate + file-number drill. Its own surface rather than a Learn stage:
// Learn levels are declarative positions graded by board asserts, and this is a
// timed generator whose answer is a typed or tapped name. Parked: see #327.
const wantsNotationTrainer = coordinateTrainerEnabled() && path === '/learn/coordinates';
// The routes rendered inside someone else's page. Checked before everything
// else so an embed never picks up site chrome.
const embedRoute = embedRouteFromPath(path);
const wantsRulesIndex =
  path === '/rules' || path === '/zh-hans/rules' || path === '/zh-hant/rules' || page === 'rules';
const articleSlug = articleSlugFromPath(path);
const articleLang = articleLangFromPath(path);
const articleIndexView = articleIndexViewFromPath(path);
const contentLanguageIndex = contentLanguageIndexFromPath(path);
const wantsArticlesIndex = articleIndexView !== null || page === 'blog';
const wantsNews =
  path === '/feed' ||
  /^\/feed\/\d{4}-\d{2}$/.test(path) ||
  path === '/news' ||
  page === 'feed' ||
  page === 'news';
const forumRedirectPostId = forumRedirectPostIdFromPath(path);
const forumTopicId = forumTopicIdFromPath(path);
const wantsForumReports = path === '/forum/reports';
// Reserved literal below the /forum/:category pattern (same tradeoff as
// /forum/reports): it must win over the category dispatch.
const wantsForumEtiquette = path === '/forum/etiquette';
const forumCategorySlug = forumCategorySlugFromPath(path);
const wantsForum =
  path === '/forum' ||
  (forumCategorySlug !== null && !wantsForumReports && !wantsForumEtiquette) ||
  page === 'forum';
// /play/<game>: the game on the board at once; /play: the index of them.
const playPage = playPageFromPath(path);
const wantsPlayIndex = isPlayIndexPath(path) || page === 'play';
const wantsWatch = path === '/watch' || page === 'watch';
// Locale-prefixed too. localeFromPath() is generic over any /zh-han[st]/*
// pathname and outranks both the stored choice and the browser language, so the
// prefix alone lands a visitor on the Chinese catalogue -- which is the whole
// point of a shareable, indexable Chinese URL (#293).
const wantsVideos =
  path === '/videos' ||
  path === '/zh-hans/videos' ||
  path === '/zh-hant/videos' ||
  page === 'videos';
// The index and each player page also answer under /zh-hans and /zh-hant
// (#1314); the teams pages do not.
const playersPath = /^\/zh-han[st](\/players(?:\/(?!teams$)[^/]+)?)$/.exec(path)?.[1] ?? path;
const wantsXiangqiPlayersIndex = playersPath === '/players';
// Teams first: /players/teams would otherwise read as a player slug.
const wantsXiangqiTeamsIndex = path === '/players/teams';
const xiangqiTeamKey = /^\/players\/teams\/([^/]+)$/.exec(path)?.[1] ?? null;
const xiangqiPlayerSlug = wantsXiangqiTeamsIndex
  ? null
  : (/^\/players\/([^/]+)$/.exec(playersPath)?.[1] ?? null);
// #1314: the broadcast index and each event page also answer under /zh-hans
// and /zh-hant; rounds, boards and the section's own pages stay English-only.
const broadcastPath =
  /^\/zh-han[st](\/broadcast\/xiangqi(?:\/(?!(?:board|calendar|about|ops)$)[^/]+)?)$/.exec(
    path,
  )?.[1] ?? path;
const wantsXiangqiBroadcastIndex = broadcastPath === '/broadcast/xiangqi';
const wantsXiangqiBroadcastOps = path === '/broadcast/xiangqi/ops';
// The section's own pages. Matched before the tour route below, which would
// otherwise read `calendar` and `about` as tour slugs.
const wantsXiangqiBroadcastCalendar = path === '/broadcast/xiangqi/calendar';
const wantsXiangqiBroadcastAbout = path === '/broadcast/xiangqi/about';
const xiangqiBroadcastBoardId = xiangqiBroadcastBoardIdFromPath(path);
const xiangqiBroadcastRound = xiangqiBroadcastRoundFromPath(path);
const xiangqiBroadcastTourSlug = xiangqiBroadcastTourSlugFromPath(broadcastPath);
const wantsPuzzleReplay = path === '/puzzles/replay';
const wantsPuzzleHistory = path === '/puzzles/history';
const puzzleId = puzzleIdFromPath(path);
const wantsPuzzleDashboard = path === '/puzzles/dashboard';
const wantsPuzzles = path === '/puzzles' || page === 'puzzles' || puzzleId !== null;
// Behind the correspondence build flag (soft launch). The nav bell + this
// dashboard share the gate; the route is invisible until the flag is on.
// Locale-prefixed too (#1359): localeFromPath() lands /zh-hans/correspondence
// on the Chinese page.
const wantsCorrespondence =
  correspondenceEnabled() &&
  (path === '/correspondence' ||
    path === '/zh-hans/correspondence' ||
    path === '/zh-hant/correspondence');
// The challenge landing page (/challenge/:id) rides the correspondence flag:
// challenges are correspondence seeks, so the surface is invisible until it is on.
const challengeId =
  correspondenceEnabled() && path.startsWith('/challenge/')
    ? decodeURIComponent(path.slice('/challenge/'.length))
    : null;
const wantsLeaderboard = path === '/player' || path === '/leaderboard' || page === 'leaderboard';
const wantsRatingStats = path === '/player/rating-stats';
// Unlisted admin game browser. No nav entry; the page itself is admin-gated by
// the /api/admin/games/query endpoint (open in local dev). Direct-URL only.
const wantsDatabase = path === '/database';
// Public statistics are separate from the unified admin Ops area.
const wantsStats = path === '/stats';
// Preserve old bookmarks and email links through the Ops canonicalizer.
const wantsOps = path === '/ops' || path === '/metrics' || path === '/readouts';
// Title verification: player-facing request form. Linked from profile copy,
// no nav entry.
const wantsVerifyTitle = path === '/verify-title';
// Player report form (/report?username=...), reached from a profile's More menu.
const wantsReportPlayer = path === '/report';
// Streamers directory: /streamer (public list). Basic empty-state scaffold for
// now (apps/web/src/streamer.ts), linked from the Watch nav.
const wantsStreamer = path === '/streamer';
// Coach directory: /coach (public list) and /coach/:handle (public detail)
// share one module. /coach/edit is the signed-in editor, a reserved literal
// below the :handle pattern that must win over it (same tradeoff as
// /inbox/reports).
const wantsCoachEdit = path === '/coach/edit';
const coachMatch = wantsCoachEdit ? null : path.match(/^\/coach(?:\/([^/]+))?$/);
const wantsCoach = coachMatch !== null;
const coachHandle = coachMatch?.[1] ? decodeURIComponent(coachMatch[1]) : null;
// Unlisted admin review queue for title requests. No nav entry; admin-gated by
// /api/admin/titles (open in local dev). Direct-URL only.
const wantsTitlesAdmin = path === '/titles';
// Unlisted admin review queue for player reports. No nav entry; admin-gated by
// /api/admin/reports (open in local dev). Direct-URL only.
const wantsReportsAdmin = path === '/reports';
// Unlisted admin engine tracker. No nav entry; admin-gated by /api/admin/engines
// (open in local dev). Direct-URL only.
const wantsEngines = path === '/engines';
// Unlisted admin player roster (/accounts): every registered account. Admin-
// gated by /api/admin/accounts (open in local dev); reached from the account
// menu's admin group.
const wantsAccountsAdmin = path === '/accounts';
// Unlisted admin per-engine profile (/engine/:id). Same admin gate as /engines.
const engineProfileId = path.startsWith('/engine/')
  ? decodeURIComponent(path.slice('/engine/'.length))
  : null;
// Locale-prefixed too, the /zh-hans/videos shape: the prefix alone sets the
// locale, so 象棋人机对战 has an indexable Chinese URL.
const wantsBots = path === '/bots' || path === '/zh-hans/bots' || path === '/zh-hant/bots';
const botProfileId = path.startsWith('/bot/')
  ? decodeURIComponent(path.slice('/bot/'.length))
  : null;
const profileHandle = profileHandleFromPath(path);
const profileAchievementsHandle = profileAchievementsHandleFromPath(path);
const rivalryHandles = rivalryHandlesFromPath(path);
// Standalone analysis boards (lichess.org/analysis): /analysis opens the
// flagship (xiangqi); /analysis/<variant> opens any catalog variant. Unknown
// slugs return null and fall through to 404 (fail-closed — see analysis-catalog).
const analysisVariant = analysisVariantFromPath(path);
// The board editor (lichess.org/editor) covers the same catalog: /editor opens
// the flagship, /editor/<variant> any catalog variant, unknown slugs 404.
const editorVariant = editorVariantFromPath(path);
// /games is the current-games page: everything in progress right now, live and
// correspondence, across every variant (lichess's "Current games").
const wantsCurrentGames = path === '/games';
// The games database is canonically /games/search (lichess's advanced search).
// The old /historical-xiangqi index paths named one of the three sources the
// page lists rather than the page, and server-http 301s them here, so this
// matcher stays single-valued: a route literal here that isClientRoute does not
// know about is a conformance failure.
const wantsHistoricalXiangqiSearch = path === '/games/search';
const wantsXiangqiImport = path === '/import';
// Monthly downloads of every finished game (lichess's database.lichess.org).
const wantsDataPage = path === '/data';
// What the data files hold, the licence, and how hidden pieces appear.
const wantsDataAbout =
  path === '/data/about' || path === '/zh-hans/data/about' || path === '/zh-hant/data/about';
const historicalXiangqiGameId = historicalXiangqiGameIdFromPath(path);
// Accepts the locale-prefixed permalink too (/zh-hans/study/:id). The locale
// itself is already picked up from the URL by initializeLocaleFromCurrentUrl;
// without this pattern the localized URL fell through to the 404 shell even
// though the server happily served it with localized meta.
const studyBaseId = /^(?:\/(?:zh-hans|zh-hant))?\/study\/([A-Za-z0-9]+)$/.exec(path)?.[1] ?? null;
const studyChapterRoute = studyChapterRouteFromPath(path);
const studyId = studyBaseId ?? studyChapterRoute?.studyId ?? null;
const studyChapterId = studyChapterRoute?.chapterId ?? null;
// Locale-prefixed too (/zh-hans/study): the prefix alone sets the locale, and
// the list's links go to the same-locale study pages.
const wantsStudyIndex = path === '/study' || path === '/zh-hans/study' || path === '/zh-hant/study';
// Locale-prefixed too, like the course: localeFromPath() picks the language.
const wantsPractice =
  path === '/practice' || path === '/zh-hans/practice' || path === '/zh-hant/practice';
const wantsPracticePosition = path === '/practice/position';
// One shelf exercise by set slug and position (article links, #521): a bounce
// page that resolves the chapter in this database. The module validates the
// pair; isClientRoute already 404s anything that is not one.
const wantsPracticeChapter = /^\/practice\/([a-z-]+)\/([a-z0-9-]+)$/.exec(path) !== null;
// Hidden DEV-only lab for Jungle river-movement cues (rat / tiger / lion). No nav entry.
const wantsJungleCuesLab = import.meta.env.DEV && path === '/jungle-cues';
// Hidden DEV-only audition lab for sound sets. No nav entry.
const wantsSoundLab = import.meta.env.DEV && path === '/sound-lab';
// Hidden DEV-only variant sheet: every variant's opening in the showcase widget.
const wantsShowcaseSheet = import.meta.env.DEV && path === '/showcase-sheet';
// Hidden DEV-only game sheet: every live variant's room + review page with a
// watch-feed sample (tuning sweep).
const wantsGameSheet =
  import.meta.env.DEV && (path === '/game-sheet' || path === '/postgame-sheet');
// Tenants with a self-contained live client are routed to it
// *before* the shared live-room shell so they never touch the fog-critical
// live.ts monolith; tenants riding the chess shell fall through to it.
const tenantLiveRoomCandidate = liveRoomId ?? (wantsLive ? params.get('room') : null);
const tenantLiveRoom = tenantLiveRoomCandidate
  ? webVariantTenantForRoomId(tenantLiveRoomCandidate)
  : null;
const wantsTenantLiveRoom =
  tenantLiveRoom?.loadLiveRoomClient !== undefined &&
  (tenantLiveRoom.enabled() || tenantLiveRoom.liveRoomServerGated === true);

if (replaySample) {
  setTitle('Replay');
  // Honor &ply=N as a start cursor (mirrors the /game/:id review route). Lets a
  // deep-link drop straight onto a position of interest in a long replay.
  const replayPlyRaw = params.get('ply');
  const replayPly = replayPlyRaw ? Number.parseInt(replayPlyRaw, 10) : NaN;
  // Keep the White/Black POV panes fogged even after the game ends — only the
  // Truth pane reveals. A finished game shouldn't retroactively lift the fog a
  // player actually saw the game under.
  const replayOpts = {
    revealOnFinish: false,
    ...(Number.isFinite(replayPly) ? { initialPly: replayPly } : {}),
  };
  void mountOrReport(() =>
    import('./replay.js').then(({ mountReplay }) =>
      mountReplay(appRoot, replaySample, replayOpts).then(() => undefined),
    ),
  );
} else if (wantsTenantLiveRoom && tenantLiveRoom?.loadLiveRoomClient) {
  setTitleKey(tenantLiveRoom.pageTitleKey);
  const loadTenantLiveRoom = tenantLiveRoom.loadLiveRoomClient;
  void mountOrReport(() =>
    loadTenantLiveRoom().then((bootstrap) => {
      bootstrap();
    }),
  );
} else if (liveRoomId || wantsLive) {
  setTitleKey('live.pageTitle');
  void mountOrReport(() =>
    import('./live.js').then(({ bootstrapLiveRoom }) => bootstrapLiveRoom()),
  );
} else if (tenantPostgame?.tenant.enabled()) {
  const { tenant, mount, roomId } = tenantPostgame;
  appRoot.dataset.favoriteGameId = roomId;
  setTitleKey(tenant.pageTitleKey);
  void mountOrReport(() => mount(appRoot, roomId).then(() => undefined));
} else if (legacyGameRoute?.kind === 'redirect') {
  // A stale/shared /game/<tenant-id> link (e.g. /game/dxq_..., /game/xmj_...):
  // variant-tenant games replay ONLY on their own page (postgame route, or the
  // room for Xiangqi Mahjong); the legacy chess shell 403s (game_not_public) on
  // their event log. Redirect to the canonical route so the link works and the
  // URL is correct (replace, not push, so the broken URL leaves no history
  // entry). The reload lands on the tenantPostgame or live-room branch.
  window.location.replace(legacyGameRoute.href);
} else if (legacyGameRoute?.kind === 'not-found') {
  // A tenant game with no finished-game page (Hong Kong mahjong) or a build
  // flag that is off: not found, never the chess shell's "Page failed to load".
  setTitleKey('notFound.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountNotFound }) => mountNotFound(appRoot)),
  );
} else if (gameRoomId) {
  appRoot.dataset.favoriteGameId = gameRoomId;
  setTitle('Game');
  // mountGame loads replay.js and review.js on demand so they stay off the home
  // page's critical path (#1404); start both beside landing.js so this route
  // does not wait on landing before fetching them. A failure here is reported
  // by mountGame's own import.
  void import('./replay.js').catch(() => undefined);
  void import('./review.js').catch(() => undefined);
  void mountOrReport(() =>
    import('./landing.js').then(({ mountGame }) => mountGame(appRoot, gameRoomId)),
  );
} else if (wantsLeaderboard) {
  setTitleKey('profile.leaderboard');
  void mountOrReport(() =>
    import('./profile.js').then(({ mountLeaderboard }) => mountLeaderboard(appRoot)),
  );
} else if (wantsRatingStats) {
  setTitleKey('profile.ratingStats');
  void mountOrReport(() =>
    import('./profile.js').then(({ mountRatingStats }) => mountRatingStats(appRoot)),
  );
} else if (analysisVariant) {
  // The title is set inside the mount, after the locale chunk: built before it,
  // t() returns English, and a stored zh locale on an unprefixed URL then shows
  // a Chinese board under an English tab title.
  void mountOrReport(() =>
    import('./analysis-page.js').then(({ analysisPageTitle, mountAnalysisPage }) => {
      setTitle(analysisPageTitle(analysisVariant));
      return mountAnalysisPage(appRoot, analysisVariant);
    }),
  );
} else if (editorVariant) {
  void mountOrReport(() =>
    import('./editor/editor-page.js').then(({ editorPageTitle, mountEditorPage }) => {
      setTitle(editorPageTitle(editorVariant));
      return mountEditorPage(appRoot, editorVariant);
    }),
  );
} else if (wantsPracticePosition) {
  setTitleKey('nav.practice');
  void mountOrReport(() =>
    import('./practice-position.js').then(({ mountPracticePosition }) => {
      mountPracticePosition(appRoot);
    }),
  );
} else if (wantsPracticeChapter) {
  setTitleKey('nav.practice');
  void mountOrReport(() =>
    import('./practice-chapter-redirect.js').then(({ mountPracticeChapterRedirect }) =>
      mountPracticeChapterRedirect(path),
    ),
  );
} else if (wantsPractice) {
  setTitleKey('nav.practice');
  void mountOrReport(() =>
    import('./practice-index.js').then(({ mountPracticeIndex }) => {
      mountPracticeIndex(appRoot);
    }),
  );
} else if (wantsStudyIndex) {
  setTitleKey('nav.studies');
  void mountOrReport(() =>
    import('./study-index.js').then(({ mountStudyIndex }) => {
      mountStudyIndex(appRoot);
    }),
  );
} else if (studyId) {
  setTitleKey('nav.studies');
  void mountOrReport(() =>
    import('./study.js').then(({ mountStudy }) => {
      void mountStudy(appRoot, studyId, studyChapterId ?? undefined);
    }),
  );
} else if (wantsXiangqiImport) {
  setTitle('Import a game');
  void mountOrReport(() =>
    import('./xiangqi-import-page.js').then(({ mountXiangqiImport }) =>
      mountXiangqiImport(appRoot),
    ),
  );
} else if (wantsCurrentGames) {
  setTitleKey('nav.currentGames');
  void mountOrReport(() =>
    import('./current-games.js').then(({ mountCurrentGames }) => mountCurrentGames(appRoot)),
  );
} else if (wantsDataAbout) {
  setTitleKey('data.aboutHeading');
  void mountOrReport(() =>
    import('./data-page.js').then(({ mountDataAbout }) => mountDataAbout(appRoot)),
  );
} else if (wantsDataPage) {
  setTitleKey('data.heading');
  void mountOrReport(() =>
    import('./data-page.js').then(({ mountDataPage }) => mountDataPage(appRoot)),
  );
} else if (wantsHistoricalXiangqiSearch) {
  // The page retitles itself per picked variant once mounted.
  setTitleKey('historical.heading');
  void mountOrReport(() =>
    import('./historical-xiangqi-search.js').then(({ mountHistoricalXiangqiSearch }) =>
      mountHistoricalXiangqiSearch(appRoot),
    ),
  );
} else if (historicalXiangqiGameId) {
  setTitle('Xiangqi game');
  void mountOrReport(() =>
    import('./historical-xiangqi-postgame.js').then(({ mountHistoricalXiangqiPostgame }) => {
      mountHistoricalXiangqiPostgame(appRoot, historicalXiangqiGameId);
    }),
  );
} else if (wantsDatabase) {
  setTitle('Game database');
  void mountOrReport(() =>
    import('./database.js').then(({ mountDatabase }) => mountDatabase(appRoot)),
  );
} else if (wantsStats) {
  setTitle('Statistics');
  void mountOrReport(() =>
    import('./metrics.js').then(({ mountMetrics }) => mountMetrics(appRoot, { admin: false })),
  );
} else if (wantsOps) {
  setTitle('Ops');
  void mountOrReport(() => import('./ops-admin.js').then(({ mountOps }) => mountOps(appRoot)));
} else if (wantsVerifyTitle) {
  setTitleKey('verifyTitle.heading');
  void mountOrReport(() =>
    import('./verify-title.js').then(({ mountVerifyTitle }) => mountVerifyTitle(appRoot)),
  );
} else if (wantsReportPlayer) {
  setTitleKey('report.heading');
  void mountOrReport(() =>
    import('./report-player.js').then(({ mountReportPlayer }) => mountReportPlayer(appRoot)),
  );
} else if (wantsStreamer) {
  setTitleKey('streamer.heading');
  void mountOrReport(() =>
    import('./streamer.js').then(({ mountStreamer }) => mountStreamer(appRoot)),
  );
} else if (wantsCoachEdit) {
  setTitleKey('coach.editHeading');
  void mountOrReport(() =>
    import('./coach-edit.js').then(({ mountCoachEdit }) => mountCoachEdit(appRoot)),
  );
} else if (wantsCoach) {
  if (coachHandle) {
    setTitle(`@${coachHandle}`);
  } else {
    setTitleKey('coach.heading');
  }
  void mountOrReport(() =>
    import('./coach.js').then(({ mountCoach }) => mountCoach(appRoot, coachHandle)),
  );
} else if (wantsTitlesAdmin) {
  setTitle('Title verification');
  void mountOrReport(() =>
    import('./titles-admin.js').then(({ mountTitlesAdmin }) => mountTitlesAdmin(appRoot)),
  );
} else if (wantsReportsAdmin) {
  setTitle('Player reports');
  void mountOrReport(() =>
    import('./reports-admin.js').then(({ mountReportsAdmin }) => mountReportsAdmin(appRoot)),
  );
} else if (wantsAccountsAdmin) {
  setTitle('Accounts');
  void mountOrReport(() =>
    import('./accounts-admin.js').then(({ mountAccountsAdmin }) => mountAccountsAdmin(appRoot)),
  );
} else if (wantsEngines) {
  setTitle('Engines');
  void mountOrReport(() =>
    import('./engines.js').then(({ mountEngines }) => mountEngines(appRoot)),
  );
} else if (engineProfileId) {
  setTitle('Engine');
  void mountOrReport(() =>
    import('./engine-profile.js').then(({ mountEngineProfile }) =>
      mountEngineProfile(appRoot, engineProfileId),
    ),
  );
} else if (wantsBots) {
  // The one title setter for /bots; the page itself sets none, so the two
  // cannot race (the old pair left zh tabs reading 机器人).
  setTitleKey('bots.tabTitle');
  void mountOrReport(() => import('./bots.js').then(({ mountBots }) => mountBots(appRoot)));
} else if (botProfileId) {
  setTitle('Bot');
  void mountOrReport(() =>
    import('./bots.js').then(({ mountBotProfile }) => mountBotProfile(appRoot, botProfileId)),
  );
} else if (rivalryHandles) {
  setTitle(`@${rivalryHandles[0]} vs @${rivalryHandles[1]}`);
  void mountOrReport(() =>
    import('./rivalry.js').then(({ mountRivalry }) =>
      mountRivalry(appRoot, rivalryHandles[0], rivalryHandles[1]),
    ),
  );
} else if (profileAchievementsHandle) {
  setTitle(`@${profileAchievementsHandle}`);
  void mountOrReport(() =>
    import('./profile-achievements.js').then(({ mountProfileAchievements }) =>
      mountProfileAchievements(appRoot, profileAchievementsHandle),
    ),
  );
} else if (profileHandle) {
  setTitle(`@${profileHandle}`);
  void mountOrReport(() =>
    import('./profile.js').then(({ mountProfile }) => mountProfile(appRoot, profileHandle)),
  );
} else if (wantsAccountSettings) {
  setTitleKey('account.settings');
  void mountOrReport(() =>
    import('./account.js').then(({ mountAccountSettings }) => mountAccountSettings(appRoot)),
  );
} else if (wantsAccount) {
  setTitleKey('account.account');
  void mountOrReport(() =>
    import('./account.js').then(({ mountAccount }) => mountAccount(appRoot)),
  );
} else if (wantsNotifications) {
  setTitleKey('notifications.title');
  void mountOrReport(() =>
    import('./notifications-page.js').then(({ mountNotificationsPage }) =>
      mountNotificationsPage(appRoot),
    ),
  );
} else if (wantsFollowing) {
  setTitleKey('nav.friends');
  void mountOrReport(() =>
    import('./following.js').then(({ mountFollowing }) => mountFollowing(appRoot)),
  );
} else if (wantsInboxReports) {
  setTitle('Message reports');
  void mountOrReport(() =>
    import('./inbox.js').then(({ mountInboxReports }) => mountInboxReports(appRoot)),
  );
} else if (wantsInbox) {
  setTitleKey('inbox.title');
  void mountOrReport(() =>
    import('./inbox.js').then(({ mountInbox }) => mountInbox(appRoot, inboxHandle)),
  );
} else if (wantsCorrespondence) {
  setTitleKey('correspondence.heading');
  void mountOrReport(() =>
    import('./correspondence.js').then(({ mountCorrespondence }) => mountCorrespondence(appRoot)),
  );
} else if (challengeId) {
  setTitle('Challenge');
  void mountOrReport(() =>
    import('./challenge-accept.js').then(({ mountChallengeAccept }) =>
      mountChallengeAccept(appRoot, challengeId),
    ),
  );
} else if (wantsWatch) {
  setTitleKey('nav.watch');
  void mountOrReport(() =>
    import('./watch-route.js').then(({ mountWatch }) => mountWatch(appRoot)),
  );
} else if (wantsVideos) {
  setTitleKey('nav.videoLibrary');
  void mountOrReport(() => import('./videos.js').then(({ mountVideos }) => mountVideos(appRoot)));
} else if (wantsXiangqiPlayersIndex) {
  setTitleKey('broadcast.playersTitle');
  void mountOrReport(() =>
    import('./xiangqi-players.js').then(({ mountXiangqiPlayersIndex }) =>
      mountXiangqiPlayersIndex(appRoot),
    ),
  );
} else if (wantsXiangqiTeamsIndex) {
  setTitle('Xiangqi teams');
  void mountOrReport(() =>
    import('./xiangqi-players.js').then(({ mountXiangqiTeamsIndex }) =>
      mountXiangqiTeamsIndex(appRoot),
    ),
  );
} else if (xiangqiTeamKey) {
  setTitle('Xiangqi team');
  void mountOrReport(() =>
    import('./xiangqi-players.js').then(({ mountXiangqiTeam }) =>
      mountXiangqiTeam(appRoot, decodeURIComponent(xiangqiTeamKey)),
    ),
  );
} else if (xiangqiPlayerSlug) {
  setTitle('Xiangqi player');
  void mountOrReport(() =>
    import('./xiangqi-players.js').then(({ mountXiangqiPlayer }) =>
      mountXiangqiPlayer(appRoot, decodeURIComponent(xiangqiPlayerSlug)),
    ),
  );
} else if (wantsXiangqiBroadcastIndex) {
  setTitle('Xiangqi broadcasts');
  void mountOrReport(() =>
    import('./xiangqi-broadcast.js').then(
      ({ installBroadcastNavigation, mountXiangqiBroadcastIndex }) => {
        installBroadcastNavigation(appRoot);
        return mountXiangqiBroadcastIndex(appRoot);
      },
    ),
  );
} else if (wantsXiangqiBroadcastCalendar) {
  setTitle('Xiangqi broadcast calendar');
  void mountOrReport(() =>
    import('./xiangqi-broadcast.js').then(
      ({ installBroadcastNavigation, broadcastPageForPath }) => {
        installBroadcastNavigation(appRoot);
        return broadcastPageForPath(path)?.(appRoot);
      },
    ),
  );
} else if (wantsXiangqiBroadcastAbout) {
  setTitle('About xiangqi broadcasts');
  void mountOrReport(() =>
    import('./xiangqi-broadcast.js').then(
      ({ installBroadcastNavigation, broadcastPageForPath }) => {
        installBroadcastNavigation(appRoot);
        return broadcastPageForPath(path)?.(appRoot);
      },
    ),
  );
} else if (wantsXiangqiBroadcastOps) {
  setTitle('Xiangqi broadcast ops');
  void mountOrReport(() =>
    import('./xiangqi-broadcast-ops.js').then(({ mountXiangqiBroadcastOps }) =>
      mountXiangqiBroadcastOps(appRoot),
    ),
  );
} else if (xiangqiBroadcastBoardId) {
  setTitle('Xiangqi broadcast');
  void mountOrReport(() =>
    import('./xiangqi-broadcast.js').then(
      ({ installBroadcastNavigation, mountXiangqiBroadcastBoard }) => {
        installBroadcastNavigation(appRoot);
        return mountXiangqiBroadcastBoard(appRoot, xiangqiBroadcastBoardId);
      },
    ),
  );
} else if (xiangqiBroadcastRound) {
  setTitle('Xiangqi broadcast');
  void mountOrReport(() =>
    import('./xiangqi-broadcast.js').then(
      ({ installBroadcastNavigation, mountXiangqiBroadcastRound }) => {
        installBroadcastNavigation(appRoot);
        return mountXiangqiBroadcastRound(
          appRoot,
          xiangqiBroadcastRound.tourSlug,
          xiangqiBroadcastRound.roundId,
        );
      },
    ),
  );
} else if (xiangqiBroadcastTourSlug) {
  setTitle('Xiangqi broadcast');
  void mountOrReport(() =>
    import('./xiangqi-broadcast.js').then(
      ({ installBroadcastNavigation, mountXiangqiBroadcastTour }) => {
        installBroadcastNavigation(appRoot);
        return mountXiangqiBroadcastTour(appRoot, xiangqiBroadcastTourSlug);
      },
    ),
  );
} else if (wantsPuzzleDashboard) {
  setTitleKey('puzzle.dashboardTitle');
  void mountOrReport(() =>
    import('./puzzles/dashboard.js').then(({ mountPuzzleDashboard }) =>
      mountPuzzleDashboard(appRoot),
    ),
  );
} else if (wantsPuzzleHistory) {
  setTitleKey('puzzle.historyTitle');
  void mountOrReport(() =>
    import('./puzzles/history.js').then(({ mountPuzzleHistory }) => mountPuzzleHistory(appRoot)),
  );
} else if (wantsPuzzleReplay) {
  setTitleKey('nav.puzzles');
  void mountOrReport(() =>
    import('./puzzles.js').then(({ mountPuzzles }) => mountPuzzles(appRoot)),
  );
} else if (wantsPuzzles) {
  setTitleKey('nav.puzzles');
  void mountOrReport(() =>
    import('./puzzles.js').then(({ mountPuzzles }) => mountPuzzles(appRoot, puzzleId)),
  );
} else if (wantsJungleCuesLab) {
  setTitle('Jungle movement cues');
  void mountOrReport(() =>
    import('./jungle-cues-lab.js').then(({ mountJungleCuesLab }) => mountJungleCuesLab(appRoot)),
  );
} else if (wantsShowcaseSheet) {
  setTitle('Showcase sheet');
  void mountOrReport(() =>
    import('./showcase-sheet.js').then(({ mountShowcaseSheet }) => mountShowcaseSheet(appRoot)),
  );
} else if (wantsGameSheet) {
  setTitle('Game sheet');
  void mountOrReport(() =>
    import('./game-sheet.js').then(({ mountGameSheet }) => mountGameSheet(appRoot)),
  );
} else if (wantsSoundLab) {
  setTitle('Sound lab');
  void mountOrReport(() =>
    import('./sound-lab.js').then(({ mountSoundLab }) => mountSoundLab(appRoot)),
  );
} else if (playPage) {
  void mountOrReport(() =>
    import('./play/play-page.js').then(({ mountPlayPage }) => mountPlayPage(appRoot, playPage)),
  );
} else if (wantsPlayIndex) {
  void mountOrReport(() =>
    import('./play/play-index.js').then(({ mountPlayIndex }) => mountPlayIndex(appRoot)),
  );
} else if (articleSlug) {
  // A prerendered article already carries its own title; "Articles" would
  // stand in for it until mountArticle's imports land, and a crawler that
  // snapshots in that window indexes the placeholder.
  if (!serverRender.present) setTitleKey('articles.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountArticle }) =>
      mountArticle(appRoot, articleSlug, articleLang),
    ),
  );
} else if (contentLanguageIndex) {
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountContentLanguageIndex }) =>
      mountContentLanguageIndex(appRoot, contentLanguageIndex),
    ),
  );
} else if (wantsNews) {
  setTitleKey('news.feedHeading');
  void mountOrReport(() => import('./pages-static.js').then(({ mountNews }) => mountNews(appRoot)));
} else if (forumRedirectPostId) {
  setTitle('Forum');
  void mountOrReport(() =>
    import('./forum.js').then(({ mountForumPostRedirect }) =>
      mountForumPostRedirect(appRoot, forumRedirectPostId),
    ),
  );
} else if (forumTopicId) {
  setTitle('Forum');
  void mountOrReport(() =>
    import('./forum.js').then(({ mountForumTopic }) => mountForumTopic(appRoot, forumTopicId)),
  );
} else if (wantsForumReports) {
  setTitle('Forum reports');
  void mountOrReport(() =>
    import('./forum.js').then(({ mountForumReports }) => mountForumReports(appRoot)),
  );
} else if (wantsForumEtiquette) {
  setTitle('Forum etiquette');
  void mountOrReport(() =>
    import('./forum.js').then(({ mountForumEtiquette }) => mountForumEtiquette(appRoot)),
  );
} else if (wantsForum) {
  setTitle('Forum');
  void mountOrReport(() => import('./forum.js').then(({ mountForum }) => mountForum(appRoot)));
} else if (wantsArticlesIndex) {
  setTitleKey('articles.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountArticlesIndex }) =>
      mountArticlesIndex(appRoot, articleLang, articleIndexView ?? 'mistboard'),
    ),
  );
} else if (wantsRulesIndex) {
  setTitleKey('rules.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountRulesIndex }) =>
      mountRulesIndex(appRoot, articleLang),
    ),
  );
} else if (embedRoute?.kind === 'study') {
  const studyRoute = embedRoute.route;
  // `?ply=N` was parsed but only ever reached the GAME embed, so a study
  // embed silently ignored it and always opened on move one. A chapter
  // linked to make a point about one move should be able to open on it.
  const studyPly = embedPlyFromSearch(window.location.search);
  // `?pov=` opens a fog chess chapter in one seat's view; its picker still
  // switches.
  const studyPov = embedPovFromSearch(window.location.search);
  // `?solution=hidden` covers the sheet until the reader asks: a problem chapter.
  const hideSolution = embedSolutionHiddenFromSearch(window.location.search);
  // `?tablebase=1` puts a banqi chapter's endgame table under the board.
  const tablebase = embedTablebaseFromSearch(window.location.search);
  void mountOrReport(() =>
    import('./embed/embed-study-page.js').then(({ mountEmbedStudy }) =>
      mountEmbedStudy(appRoot, studyRoute, {
        startPly: studyPly,
        pov: studyPov,
        hideSolution,
        tablebase,
      }),
    ),
  );
} else if (embedRoute?.kind === 'game') {
  const gameRoute = embedRoute.route;
  const startPly = embedPlyFromSearch(window.location.search);
  const pov = embedPovFromSearch(window.location.search);
  void mountOrReport(() =>
    import('./embed/embed-game-page.js').then(({ mountEmbedGame }) =>
      mountEmbedGame(appRoot, gameRoute, { startPly, pov }),
    ),
  );
} else if (embedRoute?.kind === 'tv') {
  const channel = embedChannelFromSearch(window.location.search);
  void mountOrReport(() =>
    import('./embed/embed-tv-page.js').then(({ mountEmbedTv }) =>
      mountEmbedTv(appRoot, { channel }),
    ),
  );
} else if (embedRoute?.kind === 'puzzle') {
  const puzzleRoute = embedRoute.route;
  void mountOrReport(() =>
    import('./embed/embed-puzzle-page.js').then(({ mountEmbedPuzzle }) =>
      mountEmbedPuzzle(appRoot, puzzleRoute),
    ),
  );
} else if (embedRoute?.kind === 'line') {
  const lineRoute = embedRoute.route;
  const line = embedLineFromSearch(window.location.search);
  const startPly = embedPlyFromSearch(window.location.search);
  void mountOrReport(() =>
    import('./embed/embed-line-page.js').then(({ mountEmbedLine }) =>
      mountEmbedLine(appRoot, lineRoute, line, {
        startPly,
        hideSolution: embedSolutionHiddenFromSearch(window.location.search),
      }),
    ),
  );
} else if (embedRoute?.kind === 'broadcast') {
  const broadcastRoute = embedRoute.route;
  const startPly = embedPlyFromSearch(window.location.search);
  void mountOrReport(() =>
    import('./embed/embed-broadcast-page.js').then(({ mountEmbedBroadcast }) =>
      mountEmbedBroadcast(appRoot, broadcastRoute, { startPly }),
    ),
  );
} else if (embedRoute?.kind === 'analysis') {
  const color = embedColorFromSearch(window.location.search);
  void mountOrReport(() =>
    import('./embed/embed-analysis-page.js').then(({ mountEmbedAnalysis }) =>
      mountEmbedAnalysis(appRoot, { color }),
    ),
  );
} else if (wantsLearnXiangqi) {
  setTitleKey('nav.learn');
  void mountOrReport(() =>
    import('./learn-xiangqi/learn-xiangqi-page.js').then(({ mountLearnXiangqi }) =>
      mountLearnXiangqi(appRoot),
    ),
  );
} else if (wantsNotationTrainer) {
  setTitleKey('nav.learn');
  void mountOrReport(() =>
    import('./notation-trainer/notation-trainer-page.js').then(({ mountNotationTrainer }) =>
      mountNotationTrainer(appRoot),
    ),
  );
} else if (wantsAbout) {
  setTitleKey('footer.about');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountAbout }) => mountAbout(appRoot)),
  );
} else if (wantsSource) {
  setTitleKey('source.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountSource }) => mountSource(appRoot)),
  );
} else if (wantsContact) {
  setTitleKey('contact.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountContact }) => mountContact(appRoot)),
  );
} else if (wantsPatron) {
  setTitleKey('patron.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountPatron }) => mountPatron(appRoot)),
  );
} else if (wantsFaq) {
  setTitleKey('faq.heading');
  void mountOrReport(() => import('./pages-static.js').then(({ mountFaq }) => mountFaq(appRoot)));
} else if (wantsTerms) {
  setTitleKey('footer.terms');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountTerms }) => mountTerms(appRoot)),
  );
} else if (wantsPrivacy) {
  setTitleKey('footer.privacy');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountPrivacy }) => mountPrivacy(appRoot)),
  );
} else if (wantsContribute) {
  setTitleKey('contribute.heading');
  void mountOrReport(() =>
    import('./contribute-page.js').then(({ mountContribute }) => mountContribute(appRoot)),
  );
} else if (wantsCreators) {
  setTitleKey('creators.heading');
  void mountOrReport(() =>
    import('./creators-page.js').then(({ mountCreators }) => mountCreators(appRoot)),
  );
} else if (wantsChampions) {
  setTitleKey('champions.heading');
  void mountOrReport(() =>
    import('./champions-page.js').then(({ mountChampions }) => mountChampions(appRoot)),
  );
} else if (wantsChangelog) {
  setTitleKey('changelog.heading');
  void mountOrReport(() =>
    import('./changelog-page.js').then(({ mountChangelog }) => mountChangelog(appRoot)),
  );
} else if (wantsDevelopers) {
  setTitleKey('developers.heading');
  void mountOrReport(() =>
    import('./developers-page.js').then(({ mountDevelopers }) => mountDevelopers(appRoot)),
  );
} else if (wantsApiDocs) {
  setTitleKey('apiDocs.heading');
  void mountOrReport(() =>
    import('./api-docs-page.js').then(({ mountApiDocs }) => mountApiDocs(appRoot)),
  );
} else if (wantsThanks) {
  setTitleKey('thanks.heading');
  void mountOrReport(() =>
    import('./thanks-page.js').then(({ mountThanks }) => mountThanks(appRoot)),
  );
} else if (wantsLag) {
  setTitleKey('lag.heading');
  void mountOrReport(() => import('./lag-page.js').then(({ mountLag }) => mountLag(appRoot)));
} else if (wantsClubWashington) {
  void mountOrReport(() =>
    import('./club-washington-page.js').then(({ mountClubWashington }) =>
      mountClubWashington(appRoot),
    ),
  );
} else if (path === '/' || path === '/zh-hans' || path === '/zh-hant') {
  // The bare locale prefix is the Chinese home page, the same landing in the
  // reader's language. Compared explicitly, the way /rules does above, rather
  // than stripping the prefix for every route: each route decides for itself
  // whether it has a localized URL.
  void mountOrReport(() =>
    import('./landing.js').then(({ mountLanding }) => mountLanding(appRoot)),
  );
} else {
  setTitleKey('notFound.heading');
  void mountOrReport(() =>
    import('./pages-static.js').then(({ mountNotFound }) => mountNotFound(appRoot)),
  );
}

function setTitle(page: string): void {
  document.title = `${page} · Mistboard`;
}

function setTitleKey(key: I18nKey): void {
  // Localized titles wait for the locale chunk so zh visitors never see an
  // English tab title stick around; for English this resolves immediately.
  // A title the server chose for this route (SPA_ROUTE_META) is put back in
  // the same tick, not only after the mount, so the short UI title never shows
  // while the page chunk loads ("Terms · Mistboard" over the served title).
  void localeReady.then(() => {
    const locale = currentLocale();
    setTitle(t(key, {}, locale));
    serverRender.keepTitle(locale);
  });
}

async function mountOrReport(run: () => Promise<void>): Promise<void> {
  try {
    // Every page mount renders through t(), so the locale chunk gates all of
    // them here; awaiting the resolved promise is free for English visitors.
    await localeReady;
    await run();
    serverRender.keepTitle(currentLocale());
  } catch (err) {
    console.error(err);
    // A prerendered page is complete without the client: put it back rather
    // than leave a half-mounted root, whether or not a reload follows (search
    // renderers may ignore the reload and index what is on screen).
    serverRender.restore();
    // The global stale-chunk handler already started a reload, and that is why
    // import() handed this mount undefined: no panel, no error report.
    if (chunkReloadPending()) return;
    if (reloadForChunkLoadError(err)) return;
    // Surface the swallowed mount failure to Error Tracking. Without this the
    // friendly "Page failed to load" panel below is the ONLY trace of a broken
    // route (e.g. a stale /game/<tenant-id> link 403ing on the chess shell) —
    // handled errors never reach posthog's automatic $exception hook.
    // A stylesheet the server still serves was blocked by this browser, not
    // lost in a deploy, so it stays out of Error Tracking. The probe runs
    // beside the error panel rather than before it.
    const failure = {
      context: 'route_mount',
      path: window.location.pathname,
      ...chunkLoadFailureContext(err),
    };
    void stylesheetServedDespiteFailure(err).then((blockedByBrowser) => {
      if (!blockedByBrowser) captureException(err, failure);
    });
    if (serverRender.present) return;
    appRoot.replaceChildren();
    appRoot.classList.add('landing-page');
    const shell = document.createElement('main');
    shell.className = 'site-section app-error-panel';
    const heading = document.createElement('h1');
    heading.className = 'site-section-heading';
    heading.textContent = 'Page failed to load';
    const detail = document.createElement('pre');
    detail.textContent = mountFailureText(err);
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'landing-cta-primary';
    reload.textContent = 'Reload';
    reload.addEventListener('click', () => {
      clearChunkReloadAttempt();
      location.reload();
    });
    shell.append(heading, detail, reload);
    appRoot.append(shell);
  }
}

function gameRoomIdFromPath(value: string): string | null {
  const match = value.match(/^\/game\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

function studyChapterRouteFromPath(value: string): { studyId: string; chapterId: string } | null {
  const match = value.match(/^(?:\/(?:zh-hans|zh-hant))?\/study\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)$/);
  return match ? { studyId: match[1]!, chapterId: match[2]! } : null;
}

// Variant-tenant postgame routes (<gameRouteBase>/:roomId) resolve through the
// web registry; a miss falls through to the chess routes. Tenants without a
// postgame surface (dark-chess correspondence) are skipped the same way.
function tenantPostgameFromPath(value: string): {
  tenant: WebVariantTenant;
  mount: NonNullable<WebVariantTenant['mountPostgame']>;
  roomId: string;
} | null {
  for (const tenant of webVariantTenants()) {
    if (!tenant.gameRouteBase || !tenant.mountPostgame) continue;
    const prefix = `${tenant.gameRouteBase}/`;
    if (!value.startsWith(prefix)) continue;
    const rest = value.slice(prefix.length);
    if (!rest || rest.includes('/')) continue;
    return { tenant, mount: tenant.mountPostgame.bind(tenant), roomId: decodeURIComponent(rest) };
  }
  return null;
}

function liveRoomIdFromPath(value: string): string | null {
  if (value === '/room') return 'dev-room';
  const match = value.match(/^\/room\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

function puzzleIdFromPath(value: string): string | null {
  const match = value.match(/^\/puzzles\/([^/]+)$/);
  // Fixed pages under /puzzles/ that are not puzzle ids.
  if (!match || match[1] === 'replay' || match[1] === 'history') return null;
  return decodeURIComponent(match[1]!);
}

function xiangqiBroadcastTourSlugFromPath(value: string): string | null {
  const match = value.match(/^\/broadcast\/xiangqi\/([^/]+)$/);
  if (!match || match[1] === 'board') return null;
  return decodeURIComponent(match[1]!);
}

function xiangqiBroadcastRoundFromPath(value: string): {
  tourSlug: string;
  roundId: string;
} | null {
  const match = value.match(/^\/broadcast\/xiangqi\/([^/]+)\/round\/([^/]+)$/);
  return match
    ? { tourSlug: decodeURIComponent(match[1]!), roundId: decodeURIComponent(match[2]!) }
    : null;
}

function xiangqiBroadcastBoardIdFromPath(value: string): string | null {
  const match = value.match(/^\/broadcast\/xiangqi\/board\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

function historicalXiangqiGameIdFromPath(value: string): string | null {
  const match = value.match(/^\/historical-xiangqi\/game\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

function profileHandleFromPath(value: string): string | null {
  const match = value.match(/^\/@\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

// /@/<handle>/achievements: the account's achievements as cards.
function profileAchievementsHandleFromPath(value: string): string | null {
  const match = value.match(/^\/@\/([^/]+)\/achievements$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

// /@/<handle>/vs/<other>: two accounts' games against each other (#1428).
// Kept beside the other parsers rather than imported from rivalry.ts, so the
// page's module and styles stay out of the entry chunk.
function rivalryHandlesFromPath(value: string): [string, string] | null {
  const match = value.match(/^\/@\/([^/]+)\/vs\/([^/]+)$/);
  if (!match) return null;
  try {
    return [decodeURIComponent(match[1]!), decodeURIComponent(match[2]!)];
  } catch {
    return null;
  }
}

function forumCategorySlugFromPath(value: string): string | null {
  const match = value.match(/^\/forum\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

function forumTopicIdFromPath(value: string): string | null {
  const match = value.match(/^\/forum\/t\/([^/]+)(?:\/[^/]+)?$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

function forumRedirectPostIdFromPath(value: string): string | null {
  const match = value.match(/^\/forum\/redirect\/post\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]!) : null;
}

// Article + rules-doc routes accept an optional language prefix:
// /zh-han[st]/{blog,rules}/<slug>. Rules docs and blog posts share the same
// renderer; only the URL base differs. The slug parser strips the lang prefix
// and matches either base (but NOT the bare /rules or /blog index, which
// have no slug segment); the lang parser reports the prefix.
function articleSlugFromPath(value: string): string | null {
  const match = value.replace(/^\/zh-han[st]/, '').match(/^\/(?:blog|rules)\/([^/]+)$/);
  const slug = match ? decodeURIComponent(match[1]!) : null;
  // Reserved blog-level pages, not articles: the community view and each
  // content language's list (#1332).
  if (
    slug &&
    value.includes('/blog/') &&
    (slug === 'community' || contentLanguageIndexForSlug(slug))
  )
    return null;
  return slug;
}

/** /blog/co-tuong, /blog/xadrez-chines: one content language's articles (#1332).
 *  Unprefixed only; the interface locales have no copy of these pages. */
function contentLanguageIndexFromPath(
  value: string,
): import('./articles/language-pairs.js').ContentLanguage | null {
  const match = /^\/blog\/([^/]+)$/.exec(value);
  return match ? (contentLanguageIndexForSlug(decodeURIComponent(match[1]!))?.lang ?? null) : null;
}

function articleIndexViewFromPath(value: string): import('./articles.js').ArticleIndexView | null {
  const normalized = value.replace(/^\/zh-han[st]/, '');
  if (normalized === '/blog') return 'mistboard';
  if (normalized === '/blog/community') return 'community';
  return null;
}

function articleLangFromPath(value: string): ArticleLang | null {
  if (value === '/zh-hans/rules' || value.startsWith('/zh-hans/rules/')) return 'zh-Hans';
  if (value === '/zh-hant/rules' || value.startsWith('/zh-hant/rules/')) return 'zh-Hant';
  if (value === '/zh-hans/blog' || value.startsWith('/zh-hans/blog/')) return 'zh-Hans';
  if (value === '/zh-hant/blog' || value.startsWith('/zh-hant/blog/')) return 'zh-Hant';
  return null;
}
