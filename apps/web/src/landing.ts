import type { GameEvent } from '@mistboard/game';
import './landing-play.css';
import './landing.css';
import './hover-grammar.css';
import './game-route.css';
import { afterFirstPaint, whenNearViewport } from './after-first-paint.js';
import { track } from './analytics.js';
import type * as ArticlesModule from './articles.js';
import type * as ArticlesDataModule from './articles-data.js';
import { setCreateGameOpener } from './create-game-nav.js';
import { cardSeatName } from './current-games-model.js';
import { setFFQBanqiEngineOptions } from './ffq-banqi-access.js';
import {
  displayParticipantName,
  type FeaturedGame,
  matchupLabel,
  matchupSeats,
  participantForColor,
  type SeatNames,
  variantDisplayLabel,
  withSeatDecorations,
} from './game-display.js';
import { buildLandingGameInProgress } from './game-in-progress.js';
import { gameMetaForGame } from './game-meta.js';
import { updateHomeDescription } from './home-meta.js';
import {
  cachedHomeDailyPuzzle,
  loadHomeDailyPuzzle,
  renderHomePuzzleWidget,
} from './home-puzzle-widget.js';
import { t } from './i18n/catalog.js';
import { currentLocale, localizedHref } from './i18n/locale.js';
import { buildLandingActivity, landingActivityPlaceholder } from './landing-activity.js';
import type * as LandingAnnouncementsModule from './landing-announcements.js';
import { buildLandingChat } from './landing-chat.js';
import { buildTopStudiesWidget } from './landing-community-widgets.js';
import {
  buildLandingCorrespondenceMoves,
  buildLandingIncomingChallenges,
  createYourMoveFeed,
} from './landing-correspondence-moves.js';
import {
  BROADCAST_SLOT_PENDING_CLASS,
  buildLandingEventBanners,
  loadBroadcastBanners,
} from './landing-event-banners.js';
import { buildLandingForumPreview, fetchActiveTopics } from './landing-forum-preview.js';
import {
  buildLandingPhoneMission,
  buildLandingPhoneTiles,
  buildLandingTvStrip,
  isPhoneHome,
  type LandingTvStrip,
} from './landing-phone.js';
import { mergePrebuiltArticleRows } from './landing-phone-articles.js';
import {
  buildLandingPhoneForum,
  buildLandingPhonePlayAgain,
  buildLandingPhonePuzzle,
  cachedPhoneForumTopics,
  rememberPhoneForumTopics,
} from './landing-phone-boxes.js';
import {
  buildLandingPlayPanel,
  buildLobbyPanel,
  closeActiveLandingDialog,
  fallbackPlayableEngines,
  maybeOpenPlayDeepLink,
  openCreateGameDialog,
  type PlayableEngine,
  setRoomNavigator,
} from './landing-play.js';
import {
  buildPlayPanel,
  playPanelEnabled,
  setPlayPanelArticleLookup,
  setPlayPanelRulesHint,
} from './landing-play-panel.js';
import { homepageShowcaseGames, pickHeroPovForGame } from './landing-showcase.js';
import { homepageTvAdmits, type LandingTvMode, mountLandingTv } from './landing-tv.js';
import { trackShowcaseBoardAspect } from './landing-tv-board-aspect.js';
import { fetchLiveStats } from './live-stats-client.js';
import { participantNameDecoration } from './profile-link.js';
import type { GameMeta } from './replay.js';
import { renderWatchReplaySkeleton } from './replay-skeleton.js';
import { roomIdFromPath } from './room-url.js';
import { type ShowcaseEntry, showcaseAirFields } from './showcase-cycler.js';
import { specIdForShowcaseVariant } from './showcase-dispatch.js';
import { buildHomeFooter, buildNav, buildNotice } from './site-shell.js';
import { setThreeKingdomsBanqiEngineOptions } from './three-kingdoms-banqi-access.js';
import {
  setJungleEngineOptions,
  setJungleFlipEngineOptions,
  type WebVariantTenant,
  webVariantTenantForRoomId,
} from './variant-tenant/registry.js';

// Adaptive hero-pool refresh. Poll faster while games are being played (they
// unlock on completion, soon), slower when idle. Pool is capped. These three are
// the only knobs — tune from traffic (mirrors the server's SHOWCASE_POOL_SIZE).
const SHOWCASE_REFRESH_ACTIVE_MS = 45_000;
const SHOWCASE_REFRESH_IDLE_MS = 5 * 60_000;
const SHOWCASE_POOL_CAP = 14;
// How long the first paint waits for /api/games/showcase before giving up on
// winning the race. The fetch starts at mount, so on a healthy connection
// (~150-250ms observed) the real pool wins the first paint. On a race loss, dev
// falls back to the bundled static demo; production keeps the skeleton until the
// refresh tick lands real games.
const SHOWCASE_FIRST_PAINT_RACE_MS = 600;

// Honest caption for the showcase: variant name + relative finish time, marking
// these as replays of finished games, not live play. Bundled cold-start demos
// have no real finish time and read as an engine demo. No em dashes in
// user-facing copy; the separator is a middot.
function showcaseCaptionText(variant: string | undefined, endedAt: string | undefined): string {
  const name = variant ? variantDisplayLabel(variant) : 'Recent game';
  if (!endedAt) return `${name} · engine demo`;
  const ended = Date.parse(endedAt);
  if (Number.isNaN(ended)) return `${name} · recent game`;
  const mins = Math.max(0, Math.round((Date.now() - ended) / 60_000));
  if (mins < 1) return `${name} · just now`;
  if (mins < 60) return `${name} · ${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${name} · ${hours}h ago`;
  const days = Math.round(hours / 24);
  return `${name} · ${days}d ago`;
}

// The article rows and the News box come from the article table and the
// announcement list, which with their translations are about four fifths of the
// homepage's script (1.5 MB of 2 MB gzipped, 2026-11-25). Imported statically,
// the page and its board waited for all of it on a slow connection; loaded here
// after the shell, the board boots on the rest. The prerendered rows stay in
// place until the fresh ones replace them, so nothing moves.
type LandingContent = Pick<
  typeof ArticlesModule,
  | 'buildHomeArticleCards'
  | 'buildHomePhoneArticleCards'
  | 'HOME_ARTICLE_ROW_SIZE'
  | 'initLandingCarousel'
  | 'mountArticleThumbnails'
> &
  Pick<typeof LandingAnnouncementsModule, 'buildLandingAnnouncements'> &
  Pick<typeof ArticlesDataModule, 'findArticle'>;

const LANDING_CONTENT_MAX_WAIT_MS = 15_000;
let landingContent: LandingContent | null = null;
let landingContentLoad: Promise<LandingContent> | null = null;

export function loadLandingContent(): Promise<LandingContent> {
  landingContentLoad ??= Promise.all([
    import('./articles.js'),
    import('./articles-data.js'),
    import('./landing-announcements.js'),
    // The article rows render in the page's locale; only zh needs the
    // dictionaries (#1352).
    import('./article-i18n-runtime.js').then(({ loadArticleI18n }) =>
      loadArticleI18n(currentLocale()),
    ),
  ]).then(([articles, data, news]) => {
    landingContent = {
      buildHomeArticleCards: articles.buildHomeArticleCards,
      buildHomePhoneArticleCards: articles.buildHomePhoneArticleCards,
      HOME_ARTICLE_ROW_SIZE: articles.HOME_ARTICLE_ROW_SIZE,
      initLandingCarousel: articles.initLandingCarousel,
      mountArticleThumbnails: articles.mountArticleThumbnails,
      buildLandingAnnouncements: news.buildLandingAnnouncements,
      findArticle: data.findArticle,
    };
    setPlayPanelArticleLookup(data.findArticle);
    return landingContent;
  });
  // A failed chunk load leaves the prerendered rows; the next mount retries.
  landingContentLoad.catch(() => {
    landingContentLoad = null;
  });
  return landingContentLoad;
}

/** The prerendered article rows and News box, kept on screen until the client
 *  builds its own. Only the desktop shell is prerendered. */
type PrebuiltContent = { articles?: Element; dives?: Element; news?: Element };

/** The rules pages the prerendered play panel linked, as `/rules/<slug>`. */
function prerenderedRulesHrefs(root: HTMLElement): string[] {
  const hrefs: string[] = [];
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a.pp-name[href]')) {
    const path = link.getAttribute('href')?.match(/(\/rules\/[^/?#]+)$/)?.[1];
    if (path) hrefs.push(path);
  }
  return hrefs;
}

function takePrebuiltContent(root: HTMLElement): PrebuiltContent {
  const demo = root.querySelector('.landing-demo');
  if (!demo) return {};
  const found: PrebuiltContent = {};
  const articles = demo.querySelector(':scope > .landing-articles-row:not(.landing-dives-row)');
  const dives = demo.querySelector(':scope > .landing-dives-row');
  const news = demo.querySelector(':scope > .landing-news-column > *');
  if (articles) found.articles = articles;
  if (dives) found.dives = dives;
  if (news) found.news = news;
  return found;
}

export async function mountLanding(root: HTMLElement): Promise<void> {
  updateHomeDescription();
  // Kick the showcase fetch off before any DOM work. Measured on prod: waiting
  // for the first refresh tick serialized it behind a /api/live-stats round-trip
  // and it didn't start until ~900ms in, so the static demo always painted first
  // and was visibly torn down ~1s later. Pre-settled to null on failure so the
  // race below and the first refresh tick can both await it safely.
  const firstShowcaseLoad: Promise<FeaturedGame[] | null> = fetchShowcaseGames().catch(() => null);
  // The article and News chunks wait for the first board: on a slow link they
  // would otherwise share the bandwidth the viewer and the bot roster need, and
  // their prerendered rows are already on screen.
  let releaseContent: () => void = () => undefined;
  const contentAfter = new Promise<void>((release) => {
    releaseContent = release;
  });
  // A phone mount keeps the prerendered rows too: landing.css shows the same
  // three News entries the phone builds, so the rows hold their place until the
  // content chunk swaps in its own instead of collapsing and growing back.
  const prebuilt = takePrebuiltContent(root);
  setPlayPanelRulesHint(prerenderedRulesHrefs(root));

  root.replaceChildren();
  root.classList.add('landing-page');

  // Render the homepage shell immediately from synchronous fallbacks: a built-in
  // engine seeds the play panel and the board slot holds a skeleton. First paint
  // never waits on a network round-trip. The two homepage APIs (playable engines,
  // recent showcase games) then upgrade both in place below.
  //
  // Previously these two were awaited serially before anything but the nav
  // painted, so a slow /api/games/showcase hung the whole page behind a "Loading
  // games" spinner (much worse over high-latency links). Shell-first also makes a
  // hanging API non-blocking: the shell just keeps standing until real data
  // arrives, instead of stalling the page.
  // [render-jank: render the shell first, fill async — feedback_render_jank_prevention]
  let usingRealGames = false;

  // Shared, by-reference maps the cycler reads: pre-registered here for the static
  // fallback pool, then merged with each live-showcase refresh below.
  const metadataByRoomId: Record<string, GameMeta> = {};
  const povByRoomId: Record<string, 'white' | 'black'> = {};
  // First/second-mover participant names for the tenant compact seats, resolved
  // through the shared seat model (red/black for xiangqi and jungle,
  // white/black otherwise), each with the seat's title and flair when it has them.
  const namesByRoomId: Record<string, SeatNames> = {};
  // When each game finished, for the honest "recent · 2h ago" caption. Undefined
  // for the bundled cold-start demos (no real finish time) -> caption reads "demo".
  const endedAtByRoomId: Record<string, string | undefined> = {};
  // Persisted variant per room, for the caption's variant name.
  const variantByRoomId: Record<string, string> = {};
  const toShowcaseEntry = (game: FeaturedGame): ShowcaseEntry => {
    metadataByRoomId[game.roomId] ??= gameMetaForGame(game);
    const pov = povByRoomId[game.roomId] ?? pickHeroPovForGame(game);
    povByRoomId[game.roomId] = pov;
    const [firstSeat, secondSeat] = matchupSeats(game);
    // Bot names shortened as on the game cards: "Misty Level 3", not "Misty
    // Three Kingdoms Banqi Level 3", which the narrow board cut off.
    const variant = variantDisplayLabel(specIdForShowcaseVariant(game.variant));
    namesByRoomId[game.roomId] ??= withSeatDecorations(
      {
        first: cardSeatName(displayParticipantName(game, firstSeat), variant),
        second: cardSeatName(displayParticipantName(game, secondSeat), variant),
      },
      participantNameDecoration(participantForColor(game, firstSeat)),
      participantNameDecoration(participantForColor(game, secondSeat)),
    );
    endedAtByRoomId[game.roomId] = game.endedAt;
    variantByRoomId[game.roomId] = game.variant;
    return {
      roomId: game.roomId,
      specId: specIdForShowcaseVariant(game.variant),
      pov,
      ...(game.endedAt ? { endedAt: game.endedAt } : {}),
      ...showcaseAirFields(game),
    };
  };
  const params = new URLSearchParams(window.location.search);
  // Dev aid: ?only=<specId> pins the showcase to a single variant (e.g.
  // ?only=fortress-xiangqi) instead of the normal all-variants cycle. No param =
  // normal behavior; handy for eyeballing one variant's board/hand.
  const onlySpec = params.get('only');
  // ?demo=<sampleId> forces a specific bundled game to open first.
  const requested = params.get('demo');
  // The bundled Misty self-play demos are an explicit visual-testing aid, never
  // the default homepage in any environment. Local mode follows production:
  // a race loss or empty pool keeps the skeleton until real games arrive, so
  // developers exercise the same cross-variant renderer and clock UI users see.
  // ?demo stays as an escape hatch for opening a bundled sample deliberately.
  const allowBundledDemos = shouldUseBundledShowcaseDemos(window.location.search);
  // With demos available they hold the slot until the real pool is worth cycling
  // (3+); without them any real game beats an empty skeleton.
  const minShowcasePool = allowBundledDemos ? 3 : 1;
  let initialPool = allowBundledDemos ? homepageShowcaseGames().map(toShowcaseEntry) : [];
  if (onlySpec) initialPool = initialPool.filter((entry) => entry.specId === onlySpec);

  const forcedIdx = requested ? initialPool.findIndex((entry) => entry.roomId === requested) : -1;
  if (forcedIdx > 0) {
    const [forced] = initialPool.splice(forcedIdx, 1);
    initialPool.unshift(forced!);
  }

  const stage = buildLandingStage(fallbackPlayableEngines(), { prebuilt, contentAfter });
  root.replaceChildren(buildNav(), stage.el);
  // The nav's Create a game opens the dialog here instead of reloading the page
  // (create-game-nav.ts), with the roster the hero button has at that moment.
  let playEngines = fallbackPlayableEngines();
  const releaseCreateGameOpener = setCreateGameOpener(() => {
    if (!stage.el.isConnected) {
      releaseCreateGameOpener();
      return false;
    }
    openCreateGameDialog(playEngines);
    return true;
  });
  void stage.content.then((content) => {
    if (!content || !stage.el.isConnected) return;
    content.mountArticleThumbnails(stage.el);
    content.initLandingCarousel(stage.el);
  });

  // Give the real pool a short head start before falling back to the bundled
  // static demo: the shell is already painted (skeleton in the board slot), and
  // mounting the real game directly beats mounting the demo and visibly swapping
  // it out a second later. ?demo pins a specific bundled game, so it skips the
  // race. A race loss falls back to the static pool; the refresh tick below still
  // swaps real games in when they arrive.
  renderWatchReplaySkeleton(stage.replayRoot);
  let cyclePool = initialPool;
  if (!requested) {
    const early = await Promise.race([
      firstShowcaseLoad,
      delay(SHOWCASE_FIRST_PAINT_RACE_MS).then(() => null),
    ]);
    if (early && early.length >= minShowcasePool) {
      let realEntries = early.slice(0, SHOWCASE_POOL_CAP).map(toShowcaseEntry);
      if (onlySpec) realEntries = realEntries.filter((entry) => entry.specId === onlySpec);
      if (realEntries.length > 0) {
        cyclePool = realEntries;
        usingRealGames = true;
      }
    }
  }

  // Mistboard TV controller: a channel that keeps running while nobody looks.
  // A LIVE game when one exists; else a fog game on its delayed air (joined at
  // the ply it is on now); else the last finished game's final position. Each
  // game shows as a single compact board; the completed pool refreshes below.
  const tv = await mountLandingTv(stage.replayRoot, cyclePool, {
    metadataByRoomId,
    namesByRoomId,
    loaderForId: landingEventLoader,
    isConnected: () => stage.el.isConnected,
    admitSpec: homepageTvAdmits,
    onGameChange: ({ roomId, specId, mode }) => {
      stage.viewerLink.href = localizedHref(watchHrefForTvGame(mode, roomId), currentLocale());
      stage.tvStrip.update({
        mode,
        variantLabel: variantDisplayLabel(variantByRoomId[roomId] ?? specId),
      });
      stage.caption.textContent =
        mode === 'live'
          ? `${variantDisplayLabel(variantByRoomId[roomId] ?? specId)} · live`
          : showcaseCaptionText(variantByRoomId[roomId] ?? specId, endedAtByRoomId[roomId]);
    },
  });
  // An empty showcase can leave the board on its skeleton for good; the content
  // still loads, a while after the shell.
  void tv.firstBoard.then(releaseContent);
  window.setTimeout(releaseContent, LANDING_CONTENT_MAX_WAIT_MS);

  // Upgrade the play panel + deep-link handling once the real playable engines
  // load. The shell already rendered with the "Misty" placeholder, so this is an
  // in-place swap, not a blocker. The fetch is retried with backoff so a
  // transient failure (e.g. the web service restarting mid-deploy) doesn't strand
  // the placeholder until a manual reload; the real roster swaps in on success.
  let enginesLoaded = false;
  const applyRealEngines = (engines: PlayableEngine[]): void => {
    if (enginesLoaded || !stage.el.isConnected) return;
    enginesLoaded = true;
    playEngines = engines;
    stage.applyEngines(engines);
    maybeOpenPlayDeepLink(engines);
  };
  void loadPlayableEnginesWithRetry().then((engines) => {
    if (engines) {
      applyRealEngines(engines);
    } else {
      // Every retry failed. Keep the placeholder, but still honor a ?play deep
      // link against it; the focus handler below retries when the tab returns.
      maybeOpenPlayDeepLink(fallbackPlayableEngines());
    }
  });

  // Self-heal a stranded placeholder: if the initial load and its retries never
  // landed the real roster (e.g. the tab was opened mid-deploy), fetch again when
  // the tab regains focus so the visitor never has to reload to get the real
  // engine. Self-removes once the landing unmounts (mirrors the showcase poll's
  // isConnected guard) and is also torn down on the room transition below.
  const refetchEnginesOnFocus = (): void => {
    if (!stage.el.isConnected) {
      document.removeEventListener('visibilitychange', refetchEnginesOnFocus);
      return;
    }
    if (enginesLoaded || document.visibilityState !== 'visible') return;
    void fetchPlayableEnginesOnce().then((engines) => {
      if (engines) applyRealEngines(engines);
    });
  };
  document.addEventListener('visibilitychange', refetchEnginesOnFocus);

  // Adaptively refresh the hero pool so newly finished games rotate in without a
  // page reload. New games' metadata/POV merge into the shared maps the replay
  // reads by reference, then the loop pool is swapped (the current game finishes
  // first). Polls fast while games are live, slow when idle; self-clears on
  // unmount.
  const poolIds = new Set(cyclePool.map((entry) => entry.roomId));
  let showcaseTimer: number | null = null;
  const stopShowcaseRefresh = () => {
    if (showcaseTimer !== null) {
      window.clearTimeout(showcaseTimer);
      showcaseTimer = null;
    }
  };
  // `preloaded` lets the first tick reuse the mount-time fetch (it may have lost
  // the first-paint race but still carry a fresh pool) instead of refetching.
  const refreshShowcasePool = async (preloaded?: FeaturedGame[] | null) => {
    let fresh: FeaturedGame[];
    if (preloaded) {
      fresh = preloaded;
    } else {
      try {
        fresh = await fetchShowcaseGames();
      } catch (err) {
        console.warn('showcase refresh failed', err);
        return;
      }
    }
    if (fresh.length < minShowcasePool) return; // not enough real games yet; keep the pool
    let nextEntries = fresh.slice(0, SHOWCASE_POOL_CAP).map(toShowcaseEntry);
    if (onlySpec) nextEntries = nextEntries.filter((entry) => entry.specId === onlySpec);
    if (nextEntries.length === 0) return; // filtered pool empty; keep what we have
    const nextIds = nextEntries.map((entry) => entry.roomId);
    const changed = nextIds.length !== poolIds.size || nextIds.some((id) => !poolIds.has(id));
    if (!changed) return;
    poolIds.clear();
    for (const id of nextIds) poolIds.add(id);
    // First time real games arrive, jump straight to one instead of letting the
    // static Misty-vs-Misty placeholder play out — it runs minutes before it
    // would end, so visitors otherwise only ever see the fallback.
    const leavingStaticFallback = !usingRealGames;
    if (leavingStaticFallback) usingRealGames = true;
    tv.updateCompletedPool(nextEntries, { jumpNow: leavingStaticFallback });
  };
  let firstRefreshTick = true;
  const tickShowcaseRefresh = async () => {
    if (!stage.el.isConnected) {
      stopShowcaseRefresh();
      return;
    }
    // live-stats only paces the NEXT tick, so it runs in parallel with the pool
    // refresh instead of serializing a round-trip in front of it.
    const playingPromise = fetchLiveStats().then((data) =>
      typeof data?.playing === 'number' ? data.playing : 0,
    );
    const preloaded = firstRefreshTick ? await firstShowcaseLoad : null;
    firstRefreshTick = false;
    await refreshShowcasePool(preloaded);
    const playing = await playingPromise;
    if (!stage.el.isConnected) {
      stopShowcaseRefresh();
      return;
    }
    // An empty pool means the board slot is still a skeleton (prod race loss with
    // no bundled fallback): retry at the active cadence so the visitor isn't
    // staring at it for the idle interval.
    showcaseTimer = window.setTimeout(
      () => void tickShowcaseRefresh(),
      playing > 0 || poolIds.size === 0 ? SHOWCASE_REFRESH_ACTIVE_MS : SHOWCASE_REFRESH_IDLE_MS,
    );
  };
  // Kick the first refresh promptly so real games replace the static showcase as
  // soon as /api/games/showcase responds when the first-paint race was lost (the
  // tick reuses that same in-flight fetch). Subsequent ticks reschedule at the
  // adaptive active/idle cadence.
  showcaseTimer = window.setTimeout(() => void tickShowcaseRefresh(), 0);

  // Hand off room navigation to an in-place SPA transition so the starting
  // click's user activation survives into the room. A full-document nav would
  // drop it, and browser autoplay policy would then swallow the engine's
  // opening-move sound until the visitor clicked again. The navigator is wired
  // only after the hero replay exists, so a click before then uses the default
  // full reload (safe, just no opening-move sound).
  const teardownLanding = () => {
    setRoomNavigator(null);
    closeActiveLandingDialog();
    stopShowcaseRefresh();
    document.removeEventListener('visibilitychange', refetchEnginesOnFocus);
    tv.destroy();
  };
  setRoomNavigator((url) => {
    // The navigator also carries plain pages (a correspondence seek lands on
    // /correspondence). Swapping one in as a room mounted the live shell with no
    // room and showed "Access rejected"; a page gets a normal load.
    if (landingNavigationKind(url) === 'page') {
      window.location.assign(url);
      return;
    }
    void transitionToRoom(root, url, teardownLanding);
  });
}

async function transitionToRoom(
  root: HTMLElement,
  url: string,
  teardownLanding: () => void,
): Promise<void> {
  // Load the live room chunk while the landing is still on screen (no blank
  // flash), then dispose the landing and swap the room in place. Same-document
  // navigation preserves the click's sticky user activation.
  const tenant = landingRoomTenantForUrl(url);
  if (tenant?.loadLiveRoomClient) {
    const bootstrap = await tenant.loadLiveRoomClient().catch((err) => {
      console.warn('live room chunk failed to load; falling back to full reload', err);
      return null;
    });
    if (bootstrap === null) {
      window.location.href = url;
      return;
    }
    prepareRoomTransition(root, url, teardownLanding, t(tenant.pageTitleKey));
    bootstrap();
    return;
  }
  const liveModule = await import('./live.js').catch((err) => {
    console.warn('live room chunk failed to load; falling back to full reload', err);
    return null;
  });
  if (liveModule === null) {
    window.location.href = url;
    return;
  }
  prepareRoomTransition(root, url, teardownLanding, t('live.pageTitle'));
  liveModule.bootstrapLiveRoom();
}

// Only a room URL can be swapped in place; anything else is a page.
export function landingNavigationKind(url: string): 'room' | 'page' {
  const next = new URL(url, window.location.href);
  return roomIdFromPath(next.pathname) || next.searchParams.get('room') ? 'room' : 'page';
}

// Tenants with a self-contained live client transition through
// their own chunk; everything else boots the shared chess live shell.
export function landingRoomTenantForUrl(url: string): WebVariantTenant | null {
  const next = new URL(url, window.location.href);
  const roomId = roomIdFromPath(next.pathname) ?? next.searchParams.get('room');
  const tenant = roomId ? webVariantTenantForRoomId(roomId) : null;
  return tenant?.loadLiveRoomClient && tenant.enabled() ? tenant : null;
}

export function landingRoomClientKindForUrl(url: string): 'tenant' | 'standard' {
  return landingRoomTenantForUrl(url) ? 'tenant' : 'standard';
}

// The room gets the tab title a full load of its URL would (main.ts setTitle);
// without it the tab kept the homepage's English title for the whole game.
// Pageviews are captured by hand (analytics.ts), so the in-place swap counts
// one the way a document load of the room URL would.
export function prepareRoomTransition(
  root: HTMLElement,
  url: string,
  teardownLanding: () => void,
  title: string,
  reload: () => void = () => window.location.reload(),
): void {
  teardownLanding();
  window.history.pushState(null, '', url);
  track('$pageview', { path: window.location.pathname });
  document.title = `${title} · Mistboard`;
  root.classList.remove('landing-page', 'game-route');
  root.replaceChildren();
  if (roomPopStateListener) window.removeEventListener('popstate', roomPopStateListener);
  roomPopStateListener = reloadOffRoomOnPopState(
    `${window.location.pathname}${window.location.search}`,
    reload,
  );
  window.addEventListener('popstate', roomPopStateListener);
}

let roomPopStateListener: (() => void) | null = null;

// After an in-place landing -> room swap, Back/Forward changes the URL without a
// document load. A step to any other address (Back to the homepage) would leave
// the live room stranded on a non-room URL, and the room has no teardown, so a
// full reload re-runs main.ts route dispatch for that URL. A step that stays on
// the room's own address (a #fragment entry, or Forward back to it) leaves the
// room on screen: reloading there dropped the live game's state for nothing.
// The listener dies with the document on reload, so it never needs removal.
function reloadOffRoomOnPopState(roomAddress: string, reload: () => void): () => void {
  return () => {
    if (`${window.location.pathname}${window.location.search}` === roomAddress) return;
    reload();
  };
}

// A showcase fetch that has not answered by now is abandoned (the first paint
// keeps the bundled pool, a refresh keeps the current one), so a request
// stalled on a weak link cannot hold the pool for good.
const SHOWCASE_FETCH_TIMEOUT_MS = 10_000;

async function fetchShowcaseGames(): Promise<FeaturedGame[]> {
  const resp = await fetch('/api/games/showcase', {
    signal: AbortSignal.timeout(SHOWCASE_FETCH_TIMEOUT_MS),
  });
  if (!resp.ok) throw new Error(`failed to load showcase games: ${resp.status}`);
  const data = (await resp.json()) as { games: FeaturedGame[] };
  return data.games;
}

export function shouldUseBundledShowcaseDemos(search: string): boolean {
  return new URLSearchParams(search).has('demo');
}

export async function mountGame(root: HTMLElement, roomId: string): Promise<void> {
  root.replaceChildren();
  root.classList.add('landing-page', 'game-route');

  const shell = document.createElement('main');
  shell.className = 'game-shell';
  const replayRoot = document.createElement('div');
  replayRoot.className = 'game-replay';
  shell.append(replayRoot);
  root.append(buildNav(), shell);

  // The replay and review modules carry the rules engines and the board
  // renderer, which the home page never needs; /game/:id loads them here so
  // they stay out of the home page's critical path (#1404).
  const [{ mountReplay }, { enginePanelsForReview, loadGameForReview }] = await Promise.all([
    import('./replay.js'),
    import('./review.js'),
  ]);
  const loaded = await loadGameForReview(roomId);
  if (!loaded) {
    replayRoot.append(
      buildNotice('Game not found', 'This game is not available as a public replay.'),
    );
    return;
  }

  const { game, events } = loaded;
  document.title = buildGamePageTitle(game);

  // Flagship Dark Chess rides the shared review-layout shell (truth-primary +
  // POV secondaries), matching every other fog variant. The rich chessground
  // replay stays only for games that carry engine analysis artifacts (belief /
  // trace panels), which the standardized shell does not host yet.
  const hasEngineAnalysis = loaded.beliefRows.length > 0 || loaded.traceRows.length > 0;
  if (game.variant === 'dark-chess' && !hasEngineAnalysis) {
    const gameEvents = events ?? (await apiEventLoader(game.roomId));
    const { mountDarkChessPostgame } = await import('./dark-chess-postgame.js');
    mountDarkChessPostgame(root, game, gameEvents);
    return;
  }

  const exportLinks = buildGameExportLinks(game.roomId);
  if (exportLinks) shell.append(exportLinks);
  await mountReplay(replayRoot, game.roomId, {
    autoplay: false,
    initialPly: initialGamePly(),
    onPlyChange: syncGamePlyUrl,
    showControls: true,
    controlsMode: 'panel',
    metadataMode: 'header',
    captureLayout: 'split',
    // FoW review preserves each player's perspective: keep their fog as it
    // was at game end. Truth is always shown on the truth pane; the only
    // post-finish change to the POVs is the king-capture attacker reveal —
    // i.e. the attacker becoming visible at the moment of death, which is
    // what the loser actually saw.
    revealOnFinish: false,
    loaderForId: events ? async () => events : apiEventLoader,
    metadataByRoomId: {
      [game.roomId]: gameMetaForGame(game),
    },
    enginePanels: loaded.review
      ? enginePanelsForReview(
          loaded.review,
          loaded.beliefRows.length > 0,
          loaded.beliefRows.length > 0 && loaded.traceRows.length > 0,
        )
      : undefined,
    belief:
      loaded.beliefRows.length > 0
        ? {
            rowsForSampleId: () => loaded.beliefRows,
            traceRowsForSampleId: () => loaded.traceRows,
          }
        : undefined,
    // Annotation panel is research-only — not shown on the public game viewer
    // (use a dedicated research surface when annotating).
    annotation: undefined,
  });
}

// One attempt at loading the real playable roster. Returns the engines on
// success, or null if the API is unreachable, errors, or (defensively) returns
// an empty list — callers keep the placeholder and may retry. Never throws.
// The runtime rosters change only once the request settles: a failure still
// withdraws them (the server could not confirm them), but blanking them while
// the request was in flight greyed out a bot another fetch had already loaded.
export async function fetchPlayableEnginesOnce(): Promise<PlayableEngine[] | null> {
  const withdrawRuntimeRosters = (): null => {
    setThreeKingdomsBanqiEngineOptions([]);
    setFFQBanqiEngineOptions([]);
    setJungleFlipEngineOptions([]);
    setJungleEngineOptions([]);
    return null;
  };
  try {
    const resp = await fetch('/api/engines/playable');
    if (!resp.ok) return withdrawRuntimeRosters();
    const data = (await resp.json()) as {
      engines: PlayableEngine[];
      ffqBanqiEngines?: PlayableEngine[];
      threeKingdomsBanqiEngines?: PlayableEngine[];
      jungleEngines?: PlayableEngine[];
      jungleFlipEngines?: PlayableEngine[];
    };
    setThreeKingdomsBanqiEngineOptions(data.threeKingdomsBanqiEngines ?? []);
    setFFQBanqiEngineOptions(data.ffqBanqiEngines ?? []);
    setJungleFlipEngineOptions(data.jungleFlipEngines ?? []);
    setJungleEngineOptions(data.jungleEngines ?? []);
    return data.engines.length > 0 ? data.engines : null;
  } catch {
    return withdrawRuntimeRosters();
  }
}

// Retry the engines fetch with backoff so a transient failure (a deploy/restart,
// a cold start, a network blip) doesn't strand the placeholder until the visitor
// manually reloads. Returns the roster, or null if every attempt failed.
export async function loadPlayableEnginesWithRetry(): Promise<PlayableEngine[] | null> {
  const backoffMs = [600, 1200, 2400, 4800];
  for (let attempt = 0; ; attempt += 1) {
    const engines = await fetchPlayableEnginesOnce();
    if (engines) return engines;
    if (attempt >= backoffMs.length) return null;
    await delay(backoffMs[attempt]!);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function apiEventLoader(roomId: string): Promise<GameEvent[]> {
  const resp = await fetch(`/api/games/${encodeURIComponent(roomId)}/events`);
  if (!resp.ok) throw new Error(`failed to load events for ${roomId}: ${resp.status}`);
  const data = (await resp.json()) as { events: GameEvent[] };
  return data.events;
}

async function landingEventLoader(roomId: string): Promise<GameEvent[]> {
  if (isStaticReplaySampleId(roomId)) return fetchStaticSample(roomId);
  return apiEventLoader(roomId);
}

function isStaticReplaySampleId(roomId: string): boolean {
  return /^(sample-\d+|engine-v2-g\d{4})$/.test(roomId);
}

async function fetchStaticSample(sampleId: string): Promise<GameEvent[]> {
  const safeId = sampleId.replace(/[^a-zA-Z0-9_-]/g, '');
  const resp = await fetch(`/replay-samples/${safeId}.jsonl`);
  if (!resp.ok) throw new Error(`failed to load replay sample ${safeId}: ${resp.status}`);
  // Vite's SPA fallback returns 200 + text/html for any unmatched path. Detect it so we get a
  // clear error instead of a JSON.parse crash on <!doctype html>.
  const contentType = resp.headers.get('content-type') ?? '';
  if (contentType.startsWith('text/html')) throw new Error(`static sample not found: ${safeId}`);
  const text = await resp.text();
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as GameEvent);
}

function initialGamePly(): number {
  const value = new URLSearchParams(window.location.search).get('ply');
  if (!value) return 0;
  const ply = Number.parseInt(value, 10);
  return Number.isFinite(ply) ? ply : 0;
}

function syncGamePlyUrl(ply: number): void {
  const url = new URL(window.location.href);
  if (ply <= 0) {
    url.searchParams.delete('ply');
  } else {
    url.searchParams.set('ply', String(ply));
  }
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

// Where the TV widget's click goes. A frozen/aired board hands /watch the exact
// room it is showing (?game=), so clicking through continues THAT game instead
// of the channel's own head. The two agree on the freshest game (Featured and
// the homepage pool share one curation bar), but the widget also airs a game
// that finished mid-session and freezes on it, so the board can legitimately sit
// on a non-head game. A LIVE board links to the bare channel: /watch runs the
// same top-election poll and picks the live game up itself, and ?game= resolves
// only against the COMPLETED feed, which a still-running room is not in.
export function watchHrefForTvGame(mode: LandingTvMode, roomId: string): string {
  if (mode === 'live') return '/watch?channel=top';
  return `/watch?channel=top&game=${encodeURIComponent(roomId)}`;
}

// `phone` builds the phone home (mobile pass #576, #1437): the TV board, Play
// a game, Play again (after a bot game), the shortcut tiles, the day's puzzle,
// the forum's latest threads, News, one article strip (blog posts and deep
// dives, newest first), the chat room, then
// the mission with games-played totals and the footer. The lobby panel, event
// banners (until the broadcast pages work on a phone, Brian 2026-10-23) and top
// studies are not built at all there, so none of them fetches, polls or opens
// a socket on a phone; the puzzle and forum boxes are the phone's own
// (landing-phone-boxes.ts), not the desktop widgets. The tagline and the three
// newest News entries came back to the phone home 2026-11-08. The prerender
// always bakes the full desktop shell, plus the phone mission, and landing.css
// gives a phone the phone mount's boxes.
export const PHONE_NEWS_ROWS = 3;

export function buildLandingStage(
  engines: PlayableEngine[],
  opts: {
    skipLiveWidgets?: boolean;
    phone?: boolean;
    prebuilt?: PrebuiltContent;
    /** Hold the article and News chunks until this settles. */
    contentAfter?: Promise<unknown>;
  } = {},
): {
  el: HTMLElement;
  replayRoot: HTMLElement;
  caption: HTMLElement;
  viewerLink: HTMLAnchorElement;
  tvStrip: LandingTvStrip;
  applyEngines: (engines: PlayableEngine[]) => void;
  /** Settles once the article rows and News are the client's own (null if their
   *  chunk failed to load and the prerendered ones, if any, stay). */
  content: Promise<LandingContent | null>;
} {
  const locale = currentLocale();
  const phone = opts.phone ?? isPhoneHome();
  // Phone only: the mission sits under the shortcut tiles and above News and
  // holds every count (games played, games in play). Build it before activity,
  // which owns the one counters hydrate/poll and stays hidden on phones.
  // The prerendered shell carries it too (display:none above 719px), with a
  // placeholder totals line, so a phone's first paint already has its box.
  const missionBlock = phone || opts.skipLiveWidgets ? buildLandingPhoneMission(locale) : null;
  const missionTotals =
    missionBlock?.querySelector<HTMLElement>('.landing-phone-mission-totals') ?? undefined;
  if (!phone) missionTotals?.append(landingActivityPlaceholder());
  const stage = document.createElement('main');
  stage.className = 'landing-stage';
  if (phone) stage.classList.add('landing-stage-phone');

  const section = document.createElement('section');
  section.className = 'landing-demo';
  // iOS Safari paints :active (the phone home's pressed states, #1437) only
  // under an element with a touch listener.
  if (phone) section.addEventListener('touchstart', () => {}, { passive: true });

  // ── Left column (grid-area: left, band 1): the cycling showcase board. The
  // event-banner spotlight moved to the play column 2026-09-20; the News feed
  // left the homepage earlier and lives on at /feed. ──
  const leftColumn = document.createElement('div');
  leftColumn.className = 'landing-left-column';
  const viewerColumn = document.createElement('div');
  viewerColumn.className = 'landing-viewer-column';
  const boardColumn = document.createElement('div');
  boardColumn.className = 'landing-board-column';
  // The viewer is a link to the Featured channel on Mistboard TV: /watch's Top
  // channel follows the very same top-election game this widget shows (live,
  // ply-synced, else frozen on the latest), so clicking through keeps watching
  // it full-size. Wrapping the board (not just the caption) makes the whole
  // widget the click target.
  const viewerLink = document.createElement('a');
  viewerLink.className = 'landing-viewer-link';
  viewerLink.href = localizedHref('/watch?channel=top', locale);
  viewerLink.setAttribute('aria-label', 'Watch the top game on Mistboard TV');
  const replayRoot = document.createElement('div');
  replayRoot.id = 'landing-replay';
  // Widget styling (compact board + name/clock seats) is keyed on this class,
  // shared with the dev variant sheet's cells.
  replayRoot.classList.add('showcase-widget');
  // The board's placeholder is part of the shell, prerender included, so first
  // paint already holds the viewer's room instead of an empty slot that the
  // skeleton, then the board, grow into.
  renderWatchReplaySkeleton(replayRoot);
  // The board's shape drives its desktop size (landing.css): a tall board goes
  // height-flush instead of growing the band beside the hero.
  trackShowcaseBoardAspect(replayRoot);
  viewerLink.append(replayRoot);
  boardColumn.append(viewerLink);
  // Honest "recent · 2h ago" caption: kept wired (the cycler's onGameChange still
  // updates it) but NOT mounted for now — the viewer shows only players/clock/result
  // and the board, no variant/time metadata. Re-append to restore.
  const caption = document.createElement('div');
  caption.className = 'showcase-caption';
  viewerColumn.append(boardColumn);
  // Phone only (hidden above 719px): one line over the board saying what it is
  // (the board under it is the link), which the desktop rail never needed.
  const tvStrip = buildLandingTvStrip(locale);
  leftColumn.append(tvStrip.el, viewerColumn);

  // ── Center panel (grid-area: panel, band 1): the tabbed lobby board — Lobby
  // (engine seeds + live player seeks) / Quick pairing / Correspondence
  // (lichess's central lobby). The start-a-game entry stays on the right; this
  // is the complementary "join a game" surface. ──
  const lobbyPanel = document.createElement('section');
  lobbyPanel.className = 'landing-lobby-panel';
  // One load of the player's correspondence games on their move feeds both the
  // phone card under Play and the desktop panel's Your move tab.
  const yourMove = createYourMoveFeed({ hydrate: !opts.skipLiveWidgets });
  // The bot-first play panel (#491) is the default; `?hero=lobby` brings the
  // lichess-shaped tabs back on a device (playPanelEnabled).
  const panelListsYourMove = !phone && playPanelEnabled();
  // The panel's All games row opens the setup window on the roster that is
  // current when it is clicked (applyEngines below swaps it in).
  let panelEngines = engines;
  if (!phone) {
    lobbyPanel.append(
      panelListsYourMove
        ? buildPlayPanel(locale, {
            hydrate: !opts.skipLiveWidgets,
            yourMove,
            engines: () => panelEngines,
          })
        : buildLobbyPanel(locale, { hydrate: !opts.skipLiveWidgets }),
    );
  }

  // ── Play column (grid-area: play, band 1 right): the small h1 tagline, then
  // the single unified Play button (the setup dialog owns the opponent choice)
  // and the activity stats. Chat left this rail for the band-2 slot, so the
  // remaining trio centers vertically against the tall lobby panel. ──
  let playPanel = buildLandingPlayPanel(engines, { locale, showLobbyRequests: false });
  const playStack = document.createElement('div');
  playStack.className = 'landing-play-stack';
  // Button then the activity box render their frame synchronously (placeholder /
  // skeleton rows) so the column reserves its footprint from first paint; the
  // prerendered shell carries the same frames, hydration skipped.
  // A signed-in player's correspondence games on their move sit under the Play
  // button (#1058); the row stays hidden for everyone else. Where the Play
  // panel lists them (its Your move tab), the card shows only at phone width.
  // Phone only: Play again under Play a game (#1437), re-resolved once the
  // engine roster answers (applyEngines), since some rungs are gated on it.
  const phonePlayAgainSlot = document.createElement('div');
  phonePlayAgainSlot.className = 'landing-phone-play-again-slot';
  const paintPhonePlayAgain = (next: PlayableEngine[], rostersKnown: boolean): void => {
    const row = buildLandingPhonePlayAgain(locale, next, { rostersKnown });
    phonePlayAgainSlot.replaceChildren(...(row ? [row] : []));
  };
  if (phone && !opts.skipLiveWidgets) paintPhonePlayAgain(engines, false);
  playStack.append(
    playPanel,
    ...(phone ? [phonePlayAgainSlot] : []),
    buildLandingGameInProgress({ hydrate: !opts.skipLiveWidgets }),
    buildLandingIncomingChallenges({ hydrate: !opts.skipLiveWidgets }),
    buildLandingCorrespondenceMoves({
      hydrate: !opts.skipLiveWidgets,
      feed: yourMove,
      phoneOnly: panelListsYourMove,
    }),
    buildLandingActivity({
      hydrate: !opts.skipLiveWidgets,
      totalsTarget: phone ? missionTotals : undefined,
    }),
  );
  // The page's single (small) h1: the about tagline at the top of the right rail.
  const about = document.createElement('div');
  about.className = 'landing-about';
  const heading = document.createElement('h1');
  heading.className = 'landing-about-heading';
  heading.textContent = t('home.tagline', {}, locale);
  about.append(heading);
  // The tagline, button and stats centre against the lobby panel as before
  // (inside .landing-play-center, which takes the column's free height); the
  // event spotlight sits at the column's bottom edge, level with the panel's
  // bottom, so an event never moves the page's one conversion element.
  // Broadcast rows arrive from the API; the slot collapses until they do.
  // One line under the tagline that answers what a 象棋在线 / "xiangqi online"
  // searcher checks first: is it the web version, is it free, can I play the
  // computer. The tagline says who the site is for; this says what it does.
  // Each phrase is a no-wrap item carrying the · before it, so a narrow rail
  // breaks between phrases and never inside one. The list is shifted left by
  // one separator width inside a clipping box, so the · that starts a wrapped
  // line falls outside it: no line ever ends or starts on a stray dot.
  const playSummary = document.createElement('p');
  playSummary.className = 'landing-play-summary';
  const playSummaryList = document.createElement('span');
  playSummaryList.className = 'landing-play-summary-list';
  t('home.playSummary', {}, locale)
    .split(' · ')
    .forEach((phrase, index) => {
      const item = document.createElement('span');
      item.className = 'landing-play-summary-item';
      if (index > 0) {
        const sep = document.createElement('span');
        sep.className = 'landing-play-summary-sep';
        sep.textContent = '·';
        item.append(sep);
      }
      const span = document.createElement('span');
      span.className = 'landing-play-summary-phrase';
      span.textContent = phrase;
      item.append(span);
      playSummaryList.append(item);
    });
  playSummary.append(playSummaryList);
  // Tagline and summary read as one unit, tighter to each other than to the
  // button below.
  const playIntro = document.createElement('div');
  playIntro.className = 'landing-play-intro';
  const aboutLink = document.createElement('a');
  aboutLink.className = 'hover-link landing-about-more';
  aboutLink.href = localizedHref('/about', locale);
  aboutLink.textContent = t('home.missionAbout', {}, locale);
  playIntro.append(about, playSummary, aboutLink);
  const playCenter = document.createElement('div');
  playCenter.className = 'landing-play-center';
  playCenter.append(playIntro, playStack);
  const playColumn = document.createElement('div');
  playColumn.className = 'landing-play-column';
  playColumn.append(playCenter);
  if (!phone) {
    const eventBanners = buildLandingEventBanners();
    // Pending in the prerendered shell too, so first paint already holds the
    // cards' room.
    eventBanners.classList.add(BROADCAST_SLOT_PENDING_CLASS);
    if (!opts.skipLiveWidgets) {
      void loadBroadcastBanners(eventBanners, locale, {
        beforeFetch: () => new Promise((resolve) => afterFirstPaint(resolve)),
      });
    }
    playColumn.append(eventBanners);
  }

  // ── Band 3 center: forum topics, beside the chat (Brian, 2026-10-25: the
  // articles took its band-2 slot, and the two community boxes read as one
  // strip). Band 3 left: Top studies, which held the band-2 right rail from
  // 2026-09-26 until News took it 2026-10-26 (Brian: News matters more). ──
  const forumColumn = document.createElement('div');
  forumColumn.className = 'landing-forum-column';
  const studiesColumn = document.createElement('div');
  studiesColumn.className = 'landing-studies-column';
  if (!phone) {
    // Band 3 sits below the first screen: fetch when it nears the viewport.
    const schedule = (box: HTMLElement, start: () => void) => whenNearViewport(box, start);
    forumColumn.append(buildLandingForumPreview({ hydrate: !opts.skipLiveWidgets, schedule }));
    studiesColumn.append(buildTopStudiesWidget({ hydrate: !opts.skipLiveWidgets, schedule }));
  }

  // ── Band 2 center, second row (grid-area: blogs): the blog row between the
  // daily puzzle and Top studies, "From the blog": compact article cards, newest
  // first, articles only (announcements stay in the News box, Brian 2026-10-26). Every article with no homeRow lands here on publish. It took
  // the forum's slot 2026-10-25 (Brian: the articles are the work we are proud
  // of; the forum gets little use). ──
  //
  // ── Band 2 center, top row (grid-area: dives; on top since 2026-10-26): the
  // deep-dives row above it, the same carousel filled with articles tagged
  // homeRow: 'deep-dives' (player pages, game deep dives), no age cut. It replaced the learn row (learn-row.ts) on
  // 2026-10-01: one learn_card_clicked in two weeks against 177 homepage
  // visitors. Phones build it too (Brian, 2026-10-17): the articles are bundled,
  // so it costs no fetch. ──
  //
  // ── Band 2 right rail: the News feed (its full history stays at /feed),
  // beside the article rows. Band 3 right: the lobby chat at the forum's height. The
  // chat box is server-driven (the empty mount paints nothing until the chat
  // flag is confirmed). ──
  //
  // All three come from loadLandingContent: built now when it has loaded (the
  // prerender, a return to the homepage), else the prerendered ones hold their
  // places until it lands.
  const newsColumn = document.createElement('div');
  newsColumn.className = 'landing-news-column';
  const buildContent = (
    content: LandingContent,
  ): { articleCards: HTMLElement | null; deepDives: HTMLElement | null; news: HTMLElement } => {
    // The phone home has one article row, both kinds newest first (#1437).
    const articleCards = phone
      ? content.buildHomePhoneArticleCards(locale)
      : content.buildHomeArticleCards(content.HOME_ARTICLE_ROW_SIZE, locale);
    articleCards?.classList.add('landing-articles-row');
    const deepDives = phone
      ? null
      : content.buildHomeArticleCards(content.HOME_ARTICLE_ROW_SIZE, locale, {
          row: 'deep-dives',
        });
    deepDives?.classList.add('landing-articles-row', 'landing-dives-row');
    // The phone home shows the three newest entries; the rest stay at /feed.
    const news = content.buildLandingAnnouncements(
      locale,
      phone ? { maxRows: PHONE_NEWS_ROWS, moreRow: false } : {},
    );
    return { articleCards, deepDives, news };
  };
  const built = landingContent ? buildContent(landingContent) : null;
  // A phone holds the two prerendered desktop rows' cards in its one row.
  const articleCards = built
    ? built.articleCards
    : phone
      ? mergePrebuiltArticleRows(opts.prebuilt?.articles, opts.prebuilt?.dives, locale)
      : (opts.prebuilt?.articles ?? null);
  const deepDives = built ? built.deepDives : phone ? null : (opts.prebuilt?.dives ?? null);
  const news = built ? built.news : opts.prebuilt?.news;
  if (news) newsColumn.append(news);
  const chatColumn = document.createElement('div');
  chatColumn.className = 'landing-chat-column';
  chatColumn.append(
    buildLandingChat({
      hydrate: !opts.skipLiveWidgets,
      mode: import.meta.env.DEV ? 'mock' : 'live',
    }),
  );

  // ── Puzzle column (grid-area: puzzle, band 2 left): the daily puzzle. ──
  const puzzleColumn = document.createElement('div');
  puzzleColumn.className = 'landing-puzzle-column';
  if (!opts.skipLiveWidgets && !phone) {
    // Daily puzzle: render instantly from the cached copy (exact real footprint,
    // no pop-in) and swap in place if the day rolled over; only a first-ever visit
    // still appends on load.
    const cachedPuzzle = cachedHomeDailyPuzzle();
    let puzzleEl: HTMLElement | null = cachedPuzzle ? renderHomePuzzleWidget(cachedPuzzle) : null;
    if (puzzleEl) puzzleColumn.append(puzzleEl);
    void new Promise<void>((resolve) => afterFirstPaint(resolve))
      .then(() => loadHomeDailyPuzzle())
      .then((daily) => {
        if (!daily) return; // API failed: keep the cached render
        if (cachedPuzzle && daily.puzzle.id === cachedPuzzle.puzzle.id) return; // same day
        const fresh = renderHomePuzzleWidget(daily);
        if (puzzleEl) {
          puzzleEl.replaceWith(fresh);
        } else {
          puzzleColumn.append(fresh);
        }
        puzzleEl = fresh;
      });
  }

  // Swap the play panel in place once the real playable engines arrive (the shell
  // renders first with a built-in fallback).
  const applyEngines = (next: PlayableEngine[]): void => {
    panelEngines = next;
    const replacement = buildLandingPlayPanel(next, { locale, showLobbyRequests: false });
    playPanel.replaceWith(replacement);
    playPanel = replacement;
    if (phone && !opts.skipLiveWidgets) paintPhonePlayAgain(next, true);
  };

  // ── Phone only (#1437): the day's puzzle and the forum's latest threads,
  // under the shortcut tiles. The puzzle paints at once from the cached copy
  // and swaps in place if the day rolled over; the forum box appears only
  // when it has a thread from the last week. Neither books anything. ──
  const phonePuzzleSlot = document.createElement('div');
  phonePuzzleSlot.className = 'landing-phone-puzzle-slot';
  const phoneForumSlot = document.createElement('div');
  phoneForumSlot.className = 'landing-phone-forum-slot';
  // No layout jump when they land: with no cached puzzle the slot holds the
  // box's height until the day's puzzle arrives (is-pending, landing.css; the
  // prerendered shell holds it too), and the forum paints the rows it showed
  // last time, or knows it had none, before its fetch.
  if (phone && !opts.skipLiveWidgets) {
    const cachedPuzzle = cachedHomeDailyPuzzle();
    if (cachedPuzzle) phonePuzzleSlot.append(buildLandingPhonePuzzle(cachedPuzzle, locale));
    else phonePuzzleSlot.classList.add('is-pending');
    void new Promise<void>((resolve) => afterFirstPaint(resolve))
      .then(() => loadHomeDailyPuzzle())
      .then((daily) => {
        phonePuzzleSlot.classList.remove('is-pending');
        if (!daily) return; // API failed: keep the cached render
        if (cachedPuzzle && daily.puzzle.id === cachedPuzzle.puzzle.id) return; // same day
        phonePuzzleSlot.replaceChildren(buildLandingPhonePuzzle(daily, locale));
      });
    const cachedTopics = cachedPhoneForumTopics(locale);
    const cachedForum = cachedTopics ? buildLandingPhoneForum(cachedTopics, locale) : null;
    if (cachedForum) phoneForumSlot.append(cachedForum);
    // Watch News, which sits right under it: the slot itself is display:none
    // until it holds the box, and a hidden element never intersects.
    whenNearViewport(newsColumn, () => {
      void fetchActiveTopics()
        .then((topics) => {
          rememberPhoneForumTopics(topics, locale);
          const box = buildLandingPhoneForum(topics, locale);
          phoneForumSlot.replaceChildren(...(box ? [box] : []));
        })
        .catch(() => {
          if (!cachedForum) phoneForumSlot.replaceChildren();
        });
    });
  } else if (opts.skipLiveWidgets) {
    // The prerendered shell holds the puzzle box's place for a phone.
    phonePuzzleSlot.classList.add('is-pending');
  }

  // Grid placement (see landing.css): band 1 = [banners+viewer · lobby panel ·
  // play button+activity], band 2 = [puzzle · deep-dives row then blog row ·
  // news], with the two side rails spanning both rows, band 3 = [top studies ·
  // forum · chat]. Append order is irrelevant (grid-area governs).
  section.append(
    ...(phone
      ? [
          leftColumn,
          playColumn,
          phonePuzzleSlot,
          phoneForumSlot,
          newsColumn,
          chatColumn,
          ...(missionBlock ? [missionBlock] : []),
        ]
      : [
          leftColumn,
          lobbyPanel,
          playColumn,
          puzzleColumn,
          forumColumn,
          chatColumn,
          ...(missionBlock ? [missionBlock] : []),
          newsColumn,
          studiesColumn,
          // display:none above 719px: a phone's first paint keeps the puzzle's place.
          ...(opts.skipLiveWidgets ? [phonePuzzleSlot] : []),
        ]),
  );
  if (articleCards) section.append(articleCards);
  if (deepDives) section.append(deepDives);
  // Phone only (hidden above 719px, so it takes no grid cell there): the
  // shortcut tiles under the Play buttons, placed by `order` in landing.css.
  const phoneTiles = buildLandingPhoneTiles(locale);
  section.append(phoneTiles);

  // Each row takes the place of the one held for it, or its own place in the
  // append order above (before the phone tiles) when none was.
  const swapIn = (fresh: Element | null, held: Element | null, place: () => void): void => {
    if (held && fresh) held.replaceWith(fresh);
    else if (held) held.remove();
    else if (fresh) place();
  };
  const content: Promise<LandingContent | null> = built
    ? Promise.resolve(landingContent)
    : (opts.contentAfter
        ? opts.contentAfter.then(() => loadLandingContent())
        : loadLandingContent()
      ).then(
        (loaded) => {
          const fresh = buildContent(loaded);
          newsColumn.replaceChildren(fresh.news);
          swapIn(fresh.articleCards, articleCards, () =>
            section.insertBefore(fresh.articleCards!, phoneTiles),
          );
          swapIn(fresh.deepDives, deepDives, () =>
            section.insertBefore(fresh.deepDives!, phoneTiles),
          );
          return loaded;
        },
        () => null,
      );

  // Center tenant (SVG) showcase boards within the square box so a non-square
  // (portrait xiangqi) board pillarboxes symmetrically rather than jamming against
  // the center column. The tenant frameworks re-render the board SVG every ply, so
  // a one-shot attribute set (like the puzzle's static render) wouldn't stick;
  // re-apply on each mutation. Chess is on chessground (no viewBox <svg>), so it
  // never matches — no-op there.
  if (!opts.skipLiveWidgets && typeof MutationObserver !== 'undefined') {
    const centerTenantBoards = (): void => {
      for (const svg of replayRoot.querySelectorAll<SVGElement>(
        '.replay-layout-solo .replay-board svg',
      )) {
        if (svg.getAttribute('preserveAspectRatio') !== 'xMidYMid meet') {
          svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        }
      }
    };
    new MutationObserver(centerTenantBoards).observe(replayRoot, {
      childList: true,
      subtree: true,
    });
    centerTenantBoards();
  }

  // The footer lives only on the homepage now (stripped from interior routes),
  // blended into the bottom of the stage rather than rendered as a separate bar.
  stage.append(section, buildHomeFooter(locale));
  return { el: stage, replayRoot, caption, viewerLink, tvStrip, applyEngines, content };
}

// Build-time static render of the homepage (nav + stage), baked by the prerender
// so crawlers, no-JS clients, and first paint get real content (the heading, play
// panel, article links, footer) instead of the empty SPA shell. The board replay
// and live game pool stay client-hydrated; the live lobby widget is skipped
// because it fetches on construction. Returns the inner HTML for `#app`.
// Await loadLandingContent() first: a baked homepage without its article rows
// and News would be a silent loss for crawlers, so this refuses instead.
export function renderLandingShellForPrerender(): string {
  if (!landingContent) {
    throw new Error('renderLandingShellForPrerender: await loadLandingContent() first');
  }
  const nav = buildNav();
  const stage = buildLandingStage(fallbackPlayableEngines(), {
    skipLiveWidgets: true,
    phone: false,
  });
  return `${nav.outerHTML}${stage.el.outerHTML}`;
}

export function renderLandingPageForPrerender(shell: string, htmlLang: string): string {
  return shell
    .replace('<html lang="en">', `<html lang="${htmlLang}">`)
    .replace('<div id="app"></div>', `<div id="app">${renderLandingShellForPrerender()}</div>`);
}

function buildGameExportLinks(roomId: string): HTMLElement | null {
  const section = document.createElement('section');
  section.className = 'game-export-links';

  const heading = document.createElement('span');
  heading.className = 'game-export-links-label';
  heading.textContent = 'Download';

  const encoded = encodeURIComponent(roomId);
  const pgnLink = document.createElement('a');
  pgnLink.href = `/api/games/${encoded}/export.pgn`;
  pgnLink.textContent = 'PGN';
  pgnLink.setAttribute('download', `mistboard-${roomId}.pgn`);
  // Files, never pages: crawlers stay off them (robots.txt carries the rule, #1348).
  pgnLink.rel = 'nofollow';

  const jsonLink = document.createElement('a');
  jsonLink.href = `/api/games/${encoded}/export.json`;
  jsonLink.textContent = 'JSON';
  jsonLink.setAttribute('download', `mistboard-${roomId}.json`);
  jsonLink.rel = 'nofollow';

  section.append(heading, pgnLink, jsonLink);
  return section;
}

function buildGamePageTitle(game: FeaturedGame): string {
  return `${matchupLabel(game)} · Mistboard`;
}
