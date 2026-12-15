// /games — current games (lichess's "Current games"), laid out as a board wall:
// every game in progress right now, live and correspondence, across every
// variant, plus the open correspondence seeks, as board cards in one "Playing
// now" wall, with the most recent finished games below so the page never reads
// as dead. Built for low liquidity: no variant or player filters, since a
// handful of games needs no narrowing; each card's kind (live, correspondence,
// open seek) is its coloured top edge and tag (current-games.css [data-kind]).
//
// Data: GET /api/games/current (see apps/server/src/current-games.ts). Open
// specs arrive with a board payload and mount the same live tenant renderer
// the homepage TV uses (mountShowcaseBoard in live mode, payload override);
// masked and sealed specs arrive as cards only and get the misty tile, so
// nothing about a hidden position is ever on this page. Clocks tick
// client-side from the server snapshot; correspondence cards count down to the
// seat-on-move's deadline in that seat's clock. A game card is the board, one
// line per player and one quiet line under the board (the game and its time
// control). Open seeks draw the variant's starting position (seek-card.ts).
//
// Just finished: /api/watch's public replay pool across every variant, without
// the Featured channel's 20-ply bar (curated=0), so a game that leaves the wall
// lands here however short it was. When a card leaves the wall the pool is
// re-read on every poll until that game shows up (or FINISH_WAIT_MS passes: a
// private game never will), and tiles are keyed by room, so a new finish slides
// in at the front without redrawing the boards already on screen. Final
// positions are drawn by the same showcase renderer /watch's queue preview
// uses, in its default compact view. Open-information variants, the fog
// variants (a finished room is open to spectators, so the final board is
// revealed) and jieqi and banqi (face-down pieces face-down) draw a board
// (finishedTileKind); concealed hands keep the misty tile. Two rows first, "Show more" adds rows from the pool
// already loaded, and a board mounts only when its tile nears the viewport.
//
// Load order: the seeks, the current games, the finished pool and the board
// renderer's code are all requested at once; none waits on another.
//
// Pure logic (sections, urgency, tile kinds) lives in current-games-model.ts.

import './current-games.css';
import { type GameEvent, XIANGQI_MAHJONG_SPEC_ID } from '@mistboard/game';
import { availableSeeksFirst } from './correspondence-model.js';
import {
  type BoardSeat,
  type CurrentGame,
  type CurrentGamePlayer,
  type CurrentGamesResponse,
  cardSeatName,
  FINISHED_BOARD_BOTTOM_SEAT,
  FINISHED_BOARD_POV,
  FINISHED_POOL_URL,
  type FinishedSeatScore,
  finishedBoardAspect,
  finishedBoardTenantPov,
  finishedPoolDue,
  finishedSeatScores,
  finishedTileKind,
  finishedWinnerColor,
  isLowClock,
  liveCardShowsHands,
  liveTileKind,
  seatsTopToBottom,
  settleAwaitingFinish,
  splitSections,
} from './current-games-model.js';
import { watchQueueResultLabel } from './finished-result-label.js';
import {
  type FlipSeat,
  payloadFirstColor,
  seatInkForVariant,
  variantSeatsHaveInk,
} from './flip-seat-ink.js';
import { buildFogTile } from './fog-tile.js';
import {
  displayLiveName,
  displayParticipantName,
  type FeaturedGame,
  type GameParticipant,
  liveFirstMover,
  localizedBotName,
  matchupSeats,
  namesMatchupLabel,
  participantForColor,
  terminationLabel,
  terminationVariant,
  variantDisplayLabel,
} from './game-display.js';
import { gameMetaForGame, timeControlLabelForGame } from './game-meta.js';
import { t } from './i18n/catalog.js';
import { currentLocale } from './i18n/locale.js';
import { playerNameEl, profileTargetFor } from './profile-link.js';
import { formatGameTime, profileGameHref } from './profile-ui.js';
import type { ReplayHandle } from './replay.js';
import { seatDiscClass, seatDiscEl } from './seat-disc.js';
import {
  accepterColorLabel,
  buildCorrespondenceListDeadlineNotice,
  buildSeekAcceptAction,
  isSeekAvailable,
  posterColorLabel,
} from './seek-accept.js';
import { buildSeekCard } from './seek-card.js';
import { specIdForShowcaseVariant } from './showcase-dispatch.js';
import { buildNav, buildNotice } from './site-shell.js';
import { renderVariantMarker } from './variant-markers.js';
import { seatInkFamily } from './variant-seat-label.js';
import { WATCH_CHANNEL_MINI_IDS } from './watch-channel-markers.js';
import { correspondenceSeatClockLabel, formatClock } from './web-utils.js';

const POLL_MS = 5_000;
const HIDDEN_POLL_MS = 30_000;
const CLOCK_TICK_MS = 250;
// Two rows of final positions at desktop width; "Show more" adds this many again.
const FINISHED_PAGE = 12;
// The finished feed is re-read at most this often; the 5 s poll re-renders from cache.
const FINISHED_TTL_MS = 60_000;
// How long a game that left the wall is waited for in the finished pool.
const FINISH_WAIT_MS = 30_000;
// Start a finished board's fetch a little before its tile scrolls into view.
const FINISHED_MOUNT_MARGIN = '300px';

export type CorrespondenceSeek = {
  id: string;
  gameSpecId: string;
  daysPerMove: number;
  creatorName: string | null;
  creatorHandle?: string | null;
  rated?: boolean;
  isMine?: boolean;
  isHostStanding?: boolean;
  // A standing host seek this player cannot take: listed, greyed, never counted.
  unavailableReason?: string;
  // Move order the poster picked: 'first' | 'second' | 'random'.
  preferredColor?: string;
};

type CardState = {
  game: CurrentGame;
  root: HTMLElement;
  boardRoot: HTMLElement;
  clockEls: Record<string, HTMLElement>;
  meta: HTMLElement;
  // Client time the clock snapshot arrived; the tick drains from here.
  clockReceivedAt: number;
  handle: ReplayHandle | null;
  mounting: Promise<void> | null;
  payload: Record<string, unknown> | null;
  // A flip game's bound ink, read from the last board payload. The server sends
  // a payload only when the ply moved, so this persists between polls.
  firstColor: FlipSeat | null;
  shownPly: number;
};

type SectionEls = { root: HTMLElement; grid: HTMLElement; aside: HTMLElement };

export async function mountCurrentGames(root: HTMLElement): Promise<void> {
  root.classList.add('landing-page', 'current-games-page');
  root.replaceChildren(buildNav());

  // Everything the page needs, requested together: the seeks and the finished
  // pool used to wait on the current-games fetch, and the board code on all three.
  const seeksRequest = fetchSeeks();
  const finishedRequest = fetchFinished();
  void import('./showcase-board.js').catch(() => undefined);

  const shell = document.createElement('main');
  shell.className = 'site-section current-games-shell';

  // ---- header -------------------------------------------------------------
  const header = document.createElement('header');
  header.className = 'current-games-header current-games-hero';
  const titleBlock = document.createElement('div');
  titleBlock.className = 'current-games-titleblock';
  const titleRow = document.createElement('div');
  titleRow.className = 'current-games-titlerow';
  const heading = document.createElement('h1');
  heading.className = 'site-section-heading';
  heading.textContent = t('games.heading');
  const pill = document.createElement('span');
  pill.className = 'current-games-pill';
  pill.setAttribute('aria-live', 'polite');
  pill.hidden = true;
  titleRow.append(heading, pill);
  const subtitle = document.createElement('p');
  subtitle.className = 'current-games-subtitle';
  subtitle.textContent = t('games.subtitle');
  titleBlock.append(titleRow, subtitle);
  header.append(titleBlock, buildActions());

  // ---- sections -------------------------------------------------------------
  const emptyHost = document.createElement('section');
  emptyHost.className = 'current-games-empty-host';
  emptyHost.hidden = true;
  const playing = buildSection('playing', t('games.playingNow'));
  playing.root.hidden = true;
  // Open seeks sit at the end of the grid; the deadline is said once below them.
  const seekDeadline = buildCorrespondenceListDeadlineNotice();
  seekDeadline.hidden = true;
  playing.root.append(seekDeadline);
  const finished = buildSection('finished', t('games.justFinished'));
  finished.root.hidden = true;
  finished.grid.className = 'current-games-finished-grid';
  finished.aside.append(
    moreLink('/games/search', t('games.searchAll')),
    moreLink('/data', t('games.downloadData')),
  );
  const showMore = document.createElement('button');
  showMore.type = 'button';
  showMore.className = 'current-games-show-more';
  showMore.textContent = t('games.showMore');
  showMore.hidden = true;
  finished.root.append(showMore);

  shell.append(header, emptyHost, playing.root, finished.root);
  root.append(shell);

  const cards = new Map<string, CardState>();
  const seekCards = new Map<string, HTMLElement>();
  let destroyed = false;
  let pollTimer: number | null = null;
  let lastResponse: CurrentGamesResponse | null = null;
  let seeks: CorrespondenceSeek[] | null = null;
  let finishedCache: {
    at: number;
    games: FeaturedGame[];
    pending: Promise<FeaturedGame[]> | null;
  } = { at: Date.now(), games: [], pending: finishedRequest };
  let finishedShown = FINISHED_PAGE;
  // The tiles on screen, by room, so a pool change moves or adds tiles rather
  // than redrawing every board.
  const finishedTiles = new Map<string, { tile: HTMLElement; handle: ReplayHandle | null }>();
  let finishedKey = '';
  // Games that just left the wall, until they appear in the pool (or give up).
  const awaitingFinish = new Map<string, number>();
  const boardObserver =
    typeof IntersectionObserver === 'function'
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              boardObserver?.unobserve(entry.target);
              const host = entry.target as HTMLElement;
              const game = pendingBoards.get(host);
              pendingBoards.delete(host);
              if (game) void mountFinishedBoard(host, game);
            }
          },
          { rootMargin: FINISHED_MOUNT_MARGIN },
        )
      : null;
  const pendingBoards = new Map<HTMLElement, FeaturedGame>();

  const abort = new AbortController();
  const isConnected = (): boolean => !destroyed && root.isConnected;

  // ---- data -------------------------------------------------------------

  const knownParam = (): string =>
    [...cards.values()]
      .filter((card) => card.payload !== null)
      .map((card) => `${card.game.roomId}:${card.shownPly}`)
      .join(',');

  async function fetchCurrent(): Promise<CurrentGamesResponse | null> {
    const known = knownParam();
    const query = known ? `?${new URLSearchParams({ known }).toString()}` : '';
    const response = await fetch(`/api/games/current${query}`).catch(() => null);
    if (!response?.ok) return null;
    return (await response.json().catch(() => null)) as CurrentGamesResponse | null;
  }

  async function refresh(): Promise<void> {
    if (!isConnected()) return;
    const data = await fetchCurrent();
    if (!isConnected()) return;
    if (!data) {
      if (!lastResponse) {
        playing.root.hidden = false;
        playing.grid.replaceChildren(buildNotice(t('games.feedUnavailable'), t('games.subtitle')));
      }
      schedulePoll();
      return;
    }
    lastResponse = data;
    render();
    schedulePoll();
  }

  function schedulePoll(): void {
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    if (!isConnected()) return;
    pollTimer = window.setTimeout(() => void refresh(), document.hidden ? HIDDEN_POLL_MS : POLL_MS);
  }

  function render(): void {
    const data = lastResponse;
    if (!data) return;
    renderPill(pill, data.total);
    reconcile(data.games);
    renderEmpty(data.games.length === 0);
    void renderFinished();
  }

  // ---- cards ------------------------------------------------------------

  function reconcile(games: CurrentGame[]): void {
    const seen = new Set<string>();
    for (const game of games) {
      seen.add(game.roomId);
      const existing = cards.get(game.roomId);
      if (existing) updateCard(existing, game);
      else cards.set(game.roomId, createCard(game));
    }
    for (const [roomId, card] of cards) {
      if (seen.has(roomId)) continue;
      awaitingFinish.set(roomId, Date.now() + FINISH_WAIT_MS);
      card.handle?.destroy();
      card.root.remove();
      cards.delete(roomId);
    }
    // Live first (people, then bots), then correspondence, each newest started first,
    // then the seeks waiting for a second player. A card already in place is moved only
    // when the order changed, so a live board is not detached on every poll.
    const sections = splitSections(games);
    const order = [
      ...sections.live.map((game) => cards.get(game.roomId)!.root),
      ...sections.correspondence.map((game) => cards.get(game.roomId)!.root),
      ...seekCardList(),
    ];
    const current = [...playing.grid.children];
    if (current.length !== order.length || current.some((el, i) => el !== order[i])) {
      playing.grid.replaceChildren(...order);
    }
    playing.root.hidden = order.length === 0;
    seekDeadline.hidden = !(seeks ?? []).some((seek) => !seek.isMine && isSeekAvailable(seek));
    // Board mounts happen after the cards are on screen so a slow renderer
    // import never blocks the cards' text from appearing.
    for (const game of games) {
      const card = cards.get(game.roomId);
      if (card && game.payload && liveTileKind(game) === 'board') {
        void showBoard(card, game.payload);
      }
    }
  }

  // One card per open seek, built once: its start board is drawn on creation
  // and must not be redrawn on every poll.
  // Keyed by id and the greyed reason, so a seek that becomes takeable (or
  // stops being) is rebuilt; greyed seeks follow the ones you can take.
  function seekCardList(): HTMLElement[] {
    const list = availableSeeksFirst(seeks ?? []);
    const key = (seek: CorrespondenceSeek) => `${seek.id}|${seek.unavailableReason ?? ''}`;
    const live = new Set(list.map(key));
    for (const id of [...seekCards.keys()]) if (!live.has(id)) seekCards.delete(id);
    return list.map((seek) => {
      let card = seekCards.get(key(seek));
      if (!card) {
        card = buildGamesSeekCard(seek);
        seekCards.set(key(seek), card);
      }
      return card;
    });
  }

  function createCard(game: CurrentGame): CardState {
    const correspondence = game.timeClass === 'correspondence';
    const article = document.createElement('article');
    // is-slim scopes the one-line seats and the single meta line to these
    // cards; seek cards and the correspondence inbox share the base styles.
    article.className = 'current-game-card is-slim';
    article.dataset.roomId = game.roomId;
    article.dataset.observe = game.observe;
    article.dataset.kind = correspondence ? 'correspondence' : 'live';

    // The card is a box with a stretched overlay link rather than one big <a>:
    // the player names inside are profile links, and an <a> inside an <a> is
    // invalid (same pattern as the profile game rows).
    const open = document.createElement('a');
    open.className = 'current-game-open';
    open.href = game.url;
    open.setAttribute('aria-label', t('games.watchGame', { matchup: matchupLabel(game) }));

    const [top, bottom] = seatOrder(game);
    const clockEls: Record<string, HTMLElement> = {};
    const firstColor = payloadFirstColor(game.payload);
    const hasInk = variantSeatsHaveInk(game.gameSpecId);
    const ink = (seat: CurrentGamePlayer | null): string | null | false =>
      !hasInk ? false : seat ? seatInkForVariant(game.gameSpecId, seat.color, firstColor) : null;
    const topRow = buildSeatRow(top, clockEls, ink(top), game.gameSpecId);
    const boardRoot = document.createElement('div');
    boardRoot.className = 'current-game-board';
    renderBoardPlaceholder(boardRoot, game);
    const bottomRow = buildSeatRow(bottom, clockEls, ink(bottom), game.gameSpecId);
    article.append(open, topRow, boardRoot, bottomRow);
    stampSeatInkFamily(article, game.gameSpecId);

    const meta = document.createElement('p');
    meta.className = 'current-game-meta current-game-line';
    renderMeta(meta, game);
    article.append(meta);

    const card: CardState = {
      boardRoot,
      clockEls,
      clockReceivedAt: Date.now(),
      firstColor,
      game,
      handle: null,
      meta,
      mounting: null,
      payload: null,
      root: article,
      shownPly: -1,
    };
    tickCard(card, Date.now());
    return card;
  }

  function updateCard(card: CardState, game: CurrentGame): void {
    card.game = game;
    card.clockReceivedAt = Date.now();
    card.root.dataset.observe = game.observe;
    renderMeta(card.meta, game);
    tickCard(card, Date.now());
  }

  // Mount the live renderer once per card, then reload it on every new payload.
  // Serialized per card so a slow mount and a fast poll cannot interleave.
  function showBoard(card: CardState, payload: Record<string, unknown>): Promise<void> {
    card.payload = payload;
    // A flip game binds its inks on the opening flip, which only the board
    // payload carries; repaint the circles the first time it does.
    const firstColor = payloadFirstColor(payload);
    if (firstColor && firstColor !== card.firstColor) {
      card.firstColor = firstColor;
      paintSeatDiscs(card.root, card.game.gameSpecId, firstColor);
    }
    const run = async (): Promise<void> => {
      if (!isConnected() || !cards.has(card.game.roomId)) return;
      const { mountShowcaseBoard } = await import('./showcase-board.js');
      if (!isConnected() || !cards.has(card.game.roomId)) return;
      const names = namesFor(card.game);
      if (!card.handle) {
        card.boardRoot.replaceChildren();
        card.handle = await mountShowcaseBoard(
          card.boardRoot,
          card.game.gameSpecId,
          card.game.roomId,
          {
            autoplay: false,
            followEnd: true,
            hideReserve: !liveCardShowsHands(card.game.gameSpecId),
            live: true,
            loadPostgameOverride: async (roomId) =>
              card.payload && roomId === card.game.roomId
                ? { ok: true, postgame: card.payload }
                : { ok: false },
            loaderForId: async () => [],
            metadataByRoomId: {},
            namesByRoomId: { [card.game.roomId]: names },
            onLoadError: () => true,
            pov: 'white',
          },
        );
      } else {
        await card.handle.loadGame(card.game.roomId);
      }
      card.shownPly = card.game.ply;
    };
    card.mounting = (card.mounting ?? Promise.resolve()).then(run).catch((err) => {
      console.warn('[current-games] board mount failed', err);
      card.payload = null;
      renderBoardPlaceholder(card.boardRoot, card.game);
    });
    return card.mounting;
  }

  // ---- empty state ---------------------------------------------------------

  // A quiet line when nothing is in play; open seeks still fill the wall below.
  function renderEmpty(nothingInPlay: boolean): void {
    if (!nothingInPlay) {
      emptyHost.hidden = true;
      return;
    }
    const notice = document.createElement('div');
    notice.className = 'current-games-empty';
    const title = document.createElement('h2');
    title.textContent = t('games.none');
    const body = document.createElement('p');
    body.textContent = t('games.noneBody');
    notice.append(title, body);
    emptyHost.replaceChildren(notice);
    emptyHost.hidden = false;
  }

  // ---- just finished -------------------------------------------------------

  async function renderFinished(): Promise<void> {
    if (finishedCache.pending) {
      const fetched = await finishedCache.pending;
      if (!isConnected()) return;
      finishedCache = { at: Date.now(), games: fetched, pending: null };
      settleAwaitingFinish(awaitingFinish, fetched, Date.now());
    } else if (
      finishedPoolDue(Date.now() - finishedCache.at, awaitingFinish.size, POLL_MS, FINISHED_TTL_MS)
    ) {
      // Re-read in the background; this render keeps the cached pool.
      const pending = fetchFinished();
      finishedCache = { ...finishedCache, pending };
      void pending.then((games) => {
        finishedCache = { at: Date.now(), games, pending: null };
        settleAwaitingFinish(awaitingFinish, games, Date.now());
        if (isConnected()) void renderFinished();
      });
    }
    const pool = finishedCache.games;
    const shown = pool.slice(0, finishedShown);
    showMore.hidden = shown.length >= pool.length;
    const key = shown.map((game) => game.roomId).join(',');
    if (key === finishedKey) return;
    finishedKey = key;
    finished.root.hidden = shown.length === 0;
    const keep = new Set(shown.map((game) => game.roomId));
    for (const [roomId, entry] of finishedTiles) {
      if (keep.has(roomId)) continue;
      entry.handle?.destroy();
      const host = entry.tile.querySelector<HTMLElement>('.current-game-board');
      if (host) {
        boardObserver?.unobserve(host);
        pendingBoards.delete(host);
      }
      entry.tile.remove();
      finishedTiles.delete(roomId);
    }
    // Tiles already drawn keep their boards; a game that just finished, or a
    // "Show more" page, is built and slotted into its place in the order.
    shown.forEach((game, index) => {
      const existing = finishedTiles.get(game.roomId);
      const tile = existing?.tile ?? buildFinishedTile(game);
      const at = finished.grid.children[index] ?? null;
      if (at !== tile) finished.grid.insertBefore(tile, at);
      if (existing) return;
      finishedTiles.set(game.roomId, { tile, handle: null });
      if (finishedTileKind(game.variant) === 'fog') return;
      const host = tile.querySelector<HTMLElement>('.current-game-board');
      if (!host) return;
      if (boardObserver) {
        pendingBoards.set(host, game);
        boardObserver.observe(host);
      } else {
        void mountFinishedBoard(host, game);
      }
    });
  }

  showMore.addEventListener(
    'click',
    () => {
      finishedShown += FINISHED_PAGE;
      void renderFinished();
    },
    { signal: abort.signal },
  );

  // A tile replaced while its board loaded (a pool refresh) is off the page by
  // the time the mount resolves; its handle is destroyed rather than kept.
  async function mountFinishedBoard(host: HTMLElement, game: FeaturedGame): Promise<void> {
    const handle = await mountFinishedTileBoard(host, game, isConnected);
    if (!handle) return;
    const entry = finishedTiles.get(game.roomId);
    if (!entry?.tile.contains(host)) {
      handle.destroy();
      return;
    }
    entry.handle = handle;
  }

  // ---- clocks -----------------------------------------------------------

  const clockTimer = window.setInterval(() => {
    const now = Date.now();
    for (const card of cards.values()) tickCard(card, now);
  }, CLOCK_TICK_MS);

  // ---- lifecycle --------------------------------------------------------

  document.addEventListener(
    'visibilitychange',
    () => {
      if (!document.hidden) void refresh();
    },
    { signal: abort.signal },
  );

  const observer = new MutationObserver(() => {
    if (root.isConnected) return;
    destroyed = true;
    abort.abort();
    window.clearInterval(clockTimer);
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    for (const card of cards.values()) card.handle?.destroy();
    for (const entry of finishedTiles.values()) entry.handle?.destroy();
    boardObserver?.disconnect();
    observer.disconnect();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // The current games render as soon as they land; the seeks join the wall when
  // theirs does (usually first: it is the smaller read).
  void seeksRequest.then((list) => {
    seeks = list && gamesPageSeeks(list);
    if (isConnected() && lastResponse) render();
  });
  await refresh();
}

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

function buildActions(): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'current-games-actions';
  const play = document.createElement('a');
  play.className = 'current-games-cta';
  play.href = '/';
  play.textContent = t('games.playNow');
  const post = document.createElement('a');
  post.className = 'current-games-cta is-secondary';
  post.href = '/correspondence';
  post.textContent = t('games.postAGame');
  actions.append(play, post);
  return actions;
}

function buildSection(kind: string, title: string): SectionEls {
  const root = document.createElement('section');
  root.className = 'current-games-section';
  root.dataset.section = kind;
  const head = document.createElement('div');
  head.className = 'current-games-section-head';
  const h2 = document.createElement('h2');
  h2.textContent = title;
  const aside = document.createElement('div');
  aside.className = 'current-games-section-aside';
  head.append(h2, aside);
  const grid = document.createElement('div');
  grid.className = 'current-games-grid';
  root.append(head, grid);
  return { aside, grid, root };
}

function moreLink(href: string, label: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.className = 'current-games-more-link';
  link.href = href;
  link.textContent = label;
  return link;
}

function renderPill(el: HTMLElement, total: number): void {
  el.replaceChildren();
  const dot = document.createElement('span');
  dot.className = 'current-games-pill-dot';
  dot.setAttribute('aria-hidden', 'true');
  el.append(dot, document.createTextNode(t('games.inPlay', { count: total })));
  el.classList.toggle('is-quiet', total === 0);
  el.hidden = false;
}

// First mover (red / white / east) sits at the bottom, the way the player's own
// room and the TV board orient; the other seat is on top. Xiangqi Mahjong's
// spectator table draws east at the bottom whoever deals, and the feed may list
// west first, so the rows and the names handed to the board key off the same
// first-mover set (liveFirstMover), never off list order.
export function seatOrder(
  game: Pick<CurrentGame, 'players' | 'gameSpecId'>,
): [CurrentGamePlayer | null, CurrentGamePlayer | null] {
  const first = liveFirstMover(game.players, game.gameSpecId) ?? null;
  const second = game.players.find((player) => player !== first) ?? null;
  return [second, first];
}

// `ink` is the colour the seat plays (seatInkForVariant), drawn as the shared
// seat disc /watch uses; null is a flip game before its flip, a dashed ring;
// false is a variant whose seats have no colour (Xiangqi Mahjong), so no disc.
export function buildSeatRow(
  player: CurrentGamePlayer | null,
  clockEls: Record<string, HTMLElement>,
  ink: string | null | false,
  gameSpecId?: string,
): HTMLElement {
  // A bot goes by its short card name (FSF, Misty without the game, as Just
  // finished does); the full name is the tooltip.
  const nameEl = playerNameEl(
    liveSeatName(player, gameSpecId, true),
    profileTargetFor(player),
    'current-game-seat-name',
  );
  nameEl.title = liveSeatName(player, gameSpecId);
  const { row, clock } = seatRowFrame(nameEl, player ? ink : false, {
    color: player?.color,
    isEngine: player?.isEngine,
  });
  if (player) clockEls[player.color] = clock;
  return row;
}

// One seat line of a Playing now card: the disc, the name with the BOT tag
// beside a bot, and the clock badge (hidden until a tick fills it). The name
// gives way (ellipsis); the tag and the clock stay whole. /correspondence
// builds its game cards from the same line.
export function seatRowFrame(
  nameEl: HTMLElement,
  ink: string | null | false,
  options: { color?: string; isEngine?: boolean } = {},
): { row: HTMLElement; clock: HTMLElement } {
  const row = document.createElement('div');
  row.className = 'current-game-seat';
  if (options.color) row.dataset.color = options.color;
  const who = document.createElement('span');
  who.className = 'current-game-seat-who';
  if (ink !== false) who.append(seatDiscEl(ink, 'current-game-seat-disc'));
  const label = document.createElement('span');
  label.className = 'current-game-seat-label';
  label.append(nameEl);
  if (options.isEngine) {
    const badge = document.createElement('span');
    badge.className = 'current-game-bot';
    badge.textContent = t('games.bot');
    label.append(' ', badge);
  }
  who.append(label);
  const clock = document.createElement('span');
  clock.className = 'current-game-seat-clock';
  row.append(who, clock);
  return { row, clock };
}

// Recolour a card's seat discs once a flip game's opening flip is known. The
// rows are keyed by seat (data-color); the ink each seat plays follows the flip.
export function paintSeatDiscs(
  root: HTMLElement,
  variant: string,
  firstColor: FlipSeat | null,
): void {
  for (const row of root.querySelectorAll<HTMLElement>('.current-game-seat[data-color]')) {
    const disc = row.querySelector<HTMLElement>('.current-game-seat-disc');
    const seat = row.dataset.color;
    if (!disc || !seat) continue;
    disc.className = seatDiscClass(
      seatInkForVariant(variant, seat, firstColor),
      'current-game-seat-disc',
    );
  }
  stampSeatInkFamily(root, variant);
}

// The Jungle family paints its second ink blue through this ancestor stamp.
export function stampSeatInkFamily(root: HTMLElement, variant: string): void {
  const family = seatInkFamily(variant);
  if (family) root.dataset.seatInkFamily = family;
  else delete root.dataset.seatInkFamily;
}

function tickCard(card: CardState, now: number): void {
  const { game } = card;
  if (game.timeClass === 'correspondence') {
    tickDeadlineClocks(card.clockEls, game.deadline, now);
    return;
  }
  for (const [color, el] of Object.entries(card.clockEls)) {
    const remaining = clockRemaining(game, color, card.clockReceivedAt, now);
    el.hidden = remaining === null;
    if (remaining === null) continue;
    el.textContent = formatClock(remaining);
    el.classList.toggle('is-active', game.clock?.activeColor === color && !!game.clock?.running);
    el.classList.toggle('is-low', isLowClock(remaining, game.timeControl?.initialMs));
  }
}

// A correspondence game's one clock: the time left to move, on the seat that is
// to move (keyed by colour, as buildSeatRow files them); the other seat shows none.
export function tickDeadlineClocks(
  clockEls: Record<string, HTMLElement>,
  deadline: { seat: string; dueAt: string } | null,
  now: number,
): void {
  for (const [color, el] of Object.entries(clockEls)) {
    const onMove = deadline?.seat === color;
    el.textContent = onMove && deadline ? correspondenceSeatClockLabel(deadline.dueAt, now) : '';
    el.classList.toggle('is-deadline', onMove);
    el.hidden = !onMove;
  }
}

function clockRemaining(
  game: CurrentGame,
  color: string,
  receivedAt: number,
  now: number,
): number | null {
  const clock = game.clock;
  if (!clock) return null;
  const base = clock.remainingMs[color];
  if (base === undefined) return null;
  return clock.running && clock.activeColor === color
    ? Math.max(0, base - (now - receivedAt))
    : base;
}

// The tile shown where a board is not (yet) drawn. A hidden-information game
// gets the misty tile for its whole life on this page; an open game shows its
// variant marker until the live renderer mounts.
export function renderBoardPlaceholder(root: HTMLElement, game: CurrentGame): void {
  if (liveTileKind(game) === 'fog') {
    root.replaceChildren(buildFogTile(game.gameSpecId, t('games.inTheFog')));
    return;
  }
  root.replaceChildren();
  const tile = document.createElement('div');
  tile.className = 'current-game-hidden';
  const miniId = game.channelId ? WATCH_CHANNEL_MINI_IDS[game.channelId] : undefined;
  if (miniId) {
    const marker = document.createElement('span');
    marker.className = 'current-game-hidden-marker notranslate';
    marker.setAttribute('translate', 'no');
    marker.setAttribute('aria-hidden', 'true');
    marker.innerHTML = renderVariantMarker(miniId, { size: 160, label: '' });
    tile.append(marker);
  }
  const label = document.createElement('span');
  label.className = 'current-game-hidden-label';
  label.textContent = variantDisplayLabel(game.gameSpecId);
  tile.append(label);
  root.append(tile);
}

// The one quiet line under the board: the game and its time control
// ("Xiangqi · 10 + 5", "Xiangqi · 3 days per move"). Casual is the default and
// goes unsaid; a rated game says so. The kind is the card's top edge.
// /correspondence passes only the terms of one of your games.
export function cardMetaText(
  game: Pick<CurrentGame, 'gameSpecId' | 'rated' | 'timeClass' | 'timeControl'>,
): string {
  const parts = [variantDisplayLabel(game.gameSpecId)];
  if (game.timeClass === 'correspondence') {
    const days = game.timeControl?.daysPerMove ?? 0;
    if (days > 0) {
      parts.push(days === 1 ? t('games.oneDayPerMove') : t('games.daysPerMove', { count: days }));
    }
  } else if (game.timeControl) {
    const label = timeControlLabelForGame(asFeaturedGame(game as CurrentGame));
    if (label) parts.push(label);
  }
  if (game.rated) parts.push(t('games.rated'));
  return parts.join(' · ');
}

function renderMeta(root: HTMLElement, game: CurrentGame): void {
  const text = cardMetaText(game);
  root.textContent = text;
  root.title = text;
}

function matchupLabel(game: CurrentGame): string {
  const { first, second } = namesFor(game);
  return namesMatchupLabel(first, second);
}

export function namesFor(game: Pick<CurrentGame, 'players' | 'gameSpecId'>): {
  first: string;
  second: string;
} {
  const [top, bottom] = seatOrder(game);
  return {
    first: liveSeatName(bottom, game.gameSpecId),
    second: liveSeatName(top, game.gameSpecId),
  };
}

// A live seat's name; a bot's "Level N" in the visitor's language
// (localizedBotName). `short` is the card's one-line form of a bot's name
// (cardSeatName, which matches the English "Level N", so it runs first).
function liveSeatName(
  player: CurrentGamePlayer | null,
  gameSpecId?: string,
  short = false,
): string {
  const name = displayLiveName(
    player?.name,
    t('games.guest'),
    player ? { ...player, gameSpecId } : undefined,
  );
  if (!player?.isEngine) return name;
  const variantLabel = gameSpecId ? variantDisplayLabel(gameSpecId) : undefined;
  return localizedBotName(short ? cardSeatName(name, variantLabel) : name);
}

function asFeaturedGame(game: CurrentGame): FeaturedGame {
  return {
    blackName: null,
    corpusId: null,
    incrementMs: game.timeControl?.incrementMs ?? null,
    initialMs: game.timeControl?.initialMs ?? null,
    plyCount: game.ply,
    result: '',
    roomId: game.roomId,
    termination: '',
    variant: game.gameSpecId,
    whiteName: null,
  };
}

// ---------------------------------------------------------------------------
// Seeks + finished games
// ---------------------------------------------------------------------------

// Your own seek leads to /correspondence, where it is managed. Someone else's
// is accepted right on the card (seek-accept.ts) and lands in the room; the card
// already shows its terms, so it no longer opens the /challenge page.
export function buildGamesSeekCard(
  seek: CorrespondenceSeek,
  options: { signedIn?: boolean; navigate?: (url: string) => void } = {},
): HTMLElement {
  if (seek.isMine && seek.isHostStanding) {
    const standing = document.createElement('button');
    standing.type = 'button';
    standing.className = 'current-game-seek-accept is-host-standing-mine';
    standing.disabled = true;
    // A seek card's action slot is Accept-sized; the full phrase overflowed it.
    standing.textContent = t('correspondence.yourStandingSeekShort');
    standing.title = t('correspondence.yourStandingSeek');
    standing.setAttribute('aria-label', t('correspondence.yourStandingSeek'));
    return buildSeekCard(seek, {
      action: standing,
      color: seek.preferredColor,
      colorLabel: posterColorLabel(seek.gameSpecId, seek.preferredColor),
      href: null,
    });
  }
  if (seek.isMine) {
    return buildSeekCard(seek, {
      color: seek.preferredColor,
      colorLabel: posterColorLabel(seek.gameSpecId, seek.preferredColor),
      href: '/correspondence',
    });
  }
  const status = document.createElement('p');
  status.className = 'current-game-seek-status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  const action = buildSeekAcceptAction({
    className: 'current-game-seek-accept',
    navigate: options.navigate,
    seek,
    signedIn: options.signedIn,
    status,
    surface: 'games',
  });
  // Accept sits in your seat under the board; a picked side turns the board to
  // it, and the seat discs say the colours (seek-card.ts).
  return buildSeekCard(seek, {
    action,
    color: seek.preferredColor,
    colorLabel: accepterColorLabel(seek.gameSpecId, seek.preferredColor),
    href: null,
    status,
  });
}

// The host's standing seeks (the founder's pinned 3-day offers) belong to
// /correspondence, which lists them under its own heading; /games shows only
// the seeks players posted. Keyed on the server's flag, not a handle.
export function gamesPageSeeks(list: CorrespondenceSeek[]): CorrespondenceSeek[] {
  return list.filter((seek) => seek.isHostStanding !== true);
}

// null = the seek board is unavailable (correspondence disabled, or an error).
async function fetchSeeks(): Promise<CorrespondenceSeek[] | null> {
  const response = await fetch('/api/correspondence/seeks').catch(() => null);
  if (!response?.ok) return null;
  const body = (await response.json().catch(() => null)) as { seeks?: CorrespondenceSeek[] } | null;
  return body?.seeks ?? null;
}

async function fetchFinished(): Promise<FeaturedGame[]> {
  const response = await fetch(FINISHED_POOL_URL).catch(() => null);
  if (!response?.ok) return [];
  const body = (await response.json().catch(() => null)) as { unlocked?: FeaturedGame[] } | null;
  return body?.unlocked ?? [];
}

async function apiEventLoader(roomId: string): Promise<GameEvent[]> {
  const resp = await fetch(`/api/games/${encodeURIComponent(roomId)}/events`);
  if (!resp.ok) throw new Error(`failed to load events for ${roomId}: ${resp.status}`);
  const data = (await resp.json()) as { events: GameEvent[] };
  return data.events;
}

// The final position on a finished card (buildFinishedTile), drawn from the
// game's public event stream the same way for every viewer: /games "Just
// finished" and the correspondence page's Recently finished both mount it
// here. A fog-kind tile keeps its misty face and mounts nothing. Returns the
// board's handle, or null when nothing was mounted or the page went away
// (`isLive` false) while it loaded.
export async function mountFinishedTileBoard(
  host: HTMLElement,
  game: FeaturedGame,
  isLive: () => boolean,
): Promise<ReplayHandle | null> {
  const kind = finishedTileKind(game.variant);
  if (kind === 'fog') return null;
  if (kind === 'hands') {
    await mountFinishedHands(host, game, isLive);
    return null;
  }
  try {
    const { mountShowcaseBoard } = await import('./showcase-board.js');
    if (!isLive() || !host.isConnected) return null;
    const [first, second] = matchupSeats(game);
    const tenantPov = finishedBoardTenantPov(game.variant);
    host.replaceChildren();
    const handle = await mountShowcaseBoard(
      host,
      specIdForShowcaseVariant(game.variant),
      game.roomId,
      {
        autoplay: false,
        followEnd: true,
        hideReserve: true,
        loaderForId: apiEventLoader,
        metadataByRoomId: { [game.roomId]: gameMetaForGame(game) },
        namesByRoomId: {
          [game.roomId]: {
            first: finishedSeatName(game, first, displayParticipantName(game, first)),
            second: finishedSeatName(game, second, displayParticipantName(game, second)),
          },
        },
        onLoadError: () => true,
        pov: FINISHED_BOARD_POV,
        revealOnFinish: true,
        // A finished fog game is open to spectators: draw it with the fog off
        // (Fog Xiangqi; Fog Chess reveals through revealOnFinish).
        ...(tenantPov ? { tenantPov } : {}),
      },
    );
    if (!isLive() || !host.isConnected) {
      handle.destroy();
      return null;
    }
    fitFinishedBoard(host);
    // The names were placed for the expected orientation; the mounted board
    // has the final word.
    const tile = host.closest<HTMLElement>('.current-game-finished');
    if (tile) placeFinishedSeats(tile, handle.bottomSeat?.() ?? FINISHED_BOARD_BOTTOM_SEAT);
    return handle;
  } catch (err) {
    console.warn('[current-games] finished board failed', err);
    host.replaceChildren(buildFogTile(game.variant, null));
    return null;
  }
}

// Xiangqi Mahjong: both final hands and the match score from the
// finished-match read, with how the match ended on the centre line (a played
// out match's `tie` reads as the site's Draw). A match the server will not
// show (or a failed read) keeps a plain felt with the variant's name, never
// the misty tile: nothing about it is fog.
async function mountFinishedHands(
  host: HTMLElement,
  game: FeaturedGame,
  isLive: () => boolean,
): Promise<void> {
  let drawn = false;
  try {
    const [{ loadXmjFinal, xmjFinalHandsSvg }, { readStoredXiangqiPieceSet }] = await Promise.all([
      import('./current-games-xmj-card.js'),
      import('./xiangqi-appearance-storage.js'),
    ]);
    const final = await loadXmjFinal(game.roomId);
    if (!isLive() || !host.isConnected) return;
    if (final) {
      const winner = finishedWinnerColor(game.result);
      host.innerHTML = xmjFinalHandsSvg(
        final.view,
        finishedBottomSeatColor(game) === 'west' ? 'west' : 'east',
        winner === 'east' || winner === 'west' ? winner : null,
        readStoredXiangqiPieceSet(),
        t('games.finalHands'),
        terminationLabel(final.reason === 'tie' ? 'draw' : final.reason, XIANGQI_MAHJONG_SPEC_ID) ||
          null,
      );
      drawn = true;
    }
  } catch (err) {
    console.warn('[current-games] finished hands failed', err);
  }
  host.classList.remove('is-loading');
  if (!drawn && host.isConnected) host.replaceChildren(buildHandsFallback(game.variant));
}

// A finished card: the player names above and below the final position, each
// on the side of the board their pieces start from, so a long name gets the
// card's full width, and each ending in that player's score.
export function buildFinishedTile(game: FeaturedGame): HTMLElement {
  const locale = currentLocale();
  const [first, second] = matchupSeats(game);
  const firstName = displayParticipantName(game, first);
  const secondName = displayParticipantName(game, second);
  const matchup = namesMatchupLabel(
    finishedSeatName(game, first, firstName),
    finishedSeatName(game, second, secondName),
  );
  const kind = finishedTileKind(game.variant);
  const tile = document.createElement('a');
  tile.className = 'current-game-finished';
  tile.dataset.roomId = game.roomId;
  tile.dataset.tileKind = kind;
  tile.href = profileGameHref(game);
  // The result words, how it ended and when leave the card face (each seat row
  // carries its score) and stay in the hover title and the accessible name.
  // An empty result has no words: resultLabel would call it a draw.
  const details = [
    game.result ? watchQueueResultLabel(game) : '',
    terminationLabel(game.termination, terminationVariant(game.variant)),
    game.endedAt ? formatGameTime(game.endedAt, locale) : '',
  ].filter((part) => part !== '');
  tile.title = [matchup, ...details].join(' · ');
  tile.setAttribute('aria-label', [t('games.finishedGame', { matchup }), ...details].join(', '));
  const board = document.createElement('div');
  board.className = 'current-game-board';
  setBoardAspect(board, finishedBoardAspect(game.variant));
  if (kind === 'fog') {
    board.append(buildFogTile(game.variant, null));
  } else {
    board.classList.add('is-loading');
  }
  const scores = finishedSeatScores(game.result, first, second);
  tile.append(
    finishedSeatRow(game, 'first', first, firstName, scores.get(first) ?? null),
    board,
    finishedSeatRow(game, 'second', second, secondName, scores.get(second) ?? null),
  );
  stampSeatInkFamily(tile, game.variant);
  placeFinishedSeats(tile, FINISHED_BOARD_BOTTOM_SEAT);
  return tile;
}

// The board box's width over height, read by its aspect-ratio: always the
// board's own, so the box is exactly the board and its height follows its width.
function setBoardAspect(board: HTMLElement, aspect: number): void {
  board.style.setProperty('--finished-board-aspect', String(Math.round(aspect * 10000) / 10000));
}

// The mounted renderer has the final word on its drawn ratio: the box takes
// the board SVG's viewBox, so it fills the card edge to edge. Chessground draws
// in a square box (its only SVG is the arrows layer) and keeps the guess.
function fitFinishedBoard(host: HTMLElement): void {
  const svg = [...host.querySelectorAll<SVGSVGElement>('svg[viewBox]')].find(
    (el) => !el.closest('.cg-wrap') && el.getBoundingClientRect().width > 40,
  );
  const box = svg?.viewBox?.baseVal;
  if (!box || box.width <= 0 || box.height <= 0) return;
  const aspect = box.width / box.height;
  setBoardAspect(host, aspect);
}

// The seat colour whose name sits under the board (placeFinishedSeats).
function finishedBottomSeatColor(game: FeaturedGame): string {
  const [first, second] = matchupSeats(game);
  return FINISHED_BOARD_BOTTOM_SEAT === 'first' ? first : second;
}

function buildHandsFallback(variant: string): HTMLElement {
  const tile = document.createElement('div');
  tile.className = 'current-game-hands-fallback';
  tile.textContent = variantDisplayLabel(variant);
  return tile;
}

function finishedSeatRow(
  game: FeaturedGame,
  seat: BoardSeat,
  color: string,
  name: string,
  score: FinishedSeatScore | null = null,
): HTMLElement {
  const row = document.createElement('span');
  row.className = 'current-game-finished-seat';
  row.dataset.seat = seat;
  row.dataset.color = color;
  // The winner's name reads first; a draw leaves both as they are.
  if (score === '1') row.dataset.outcome = 'won';
  else if (score === '0') row.dataset.outcome = 'lost';
  const fullName = finishedSeatName(game, color, name);
  row.title = fullName;
  const label = document.createElement('span');
  label.className = 'current-game-finished-seat-name';
  // cardSeatName shortens on the English "Level N", so it runs first.
  label.textContent = finishedSeatName(
    game,
    color,
    cardSeatName(name, variantDisplayLabel(game.variant)),
  );
  label.title = fullName;
  if (variantSeatsHaveInk(game.variant)) {
    row.append(
      seatDiscEl(
        seatInkForVariant(game.variant, color, game.firstColor ?? null),
        'current-game-seat-disc',
      ),
    );
  }
  row.append(label);
  // The score at the row's end. The title and accessible name already say the
  // result in words, so the digit is hidden from screen readers.
  if (score) {
    const mark = document.createElement('span');
    mark.className = 'current-game-finished-score';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = score;
    row.append(mark);
  }
  return row;
}

// A finished seat's name with a bot's "Level N" in the visitor's language; an
// account's name is never rewritten.
function finishedSeatName(game: FeaturedGame, color: string, name: string): string {
  const participant = participantForColor(game, color as GameParticipant['color']);
  const bot = participant
    ? participant.subjectType === 'bot' || participant.subjectType === 'engine-version'
    : color === 'white'
      ? !!game.whiteEngineId
      : color === 'black' && !!game.blackEngineId;
  return bot ? localizedBotName(name) : name;
}

// Puts the bottom seat's name under the board and the other one over it.
export function placeFinishedSeats(tile: HTMLElement, bottomSeat: BoardSeat): void {
  const board = tile.querySelector<HTMLElement>(':scope > .current-game-board');
  const rows = (['first', 'second'] as const).map((seat) =>
    tile.querySelector<HTMLElement>(`:scope > .current-game-finished-seat[data-seat="${seat}"]`),
  );
  const [first, second] = rows;
  if (!board || !first || !second) return;
  const [top, bottom] = seatsTopToBottom([first, second], bottomSeat);
  if (board.previousElementSibling !== top) board.before(top);
  if (board.nextElementSibling !== bottom) board.after(bottom);
}
