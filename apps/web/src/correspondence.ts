// /correspondence: the correspondence inbox.
//
// Signed in, top to bottom:
//   top   "Start a game", a full-width bar (variant, days per move, opponent:
//         anyone / a link, your side; one row on a desktop, stacked on a
//         phone). A challenge to one player starts on their profile.
//   main  "Challenges for you" (directed challenges sent to you, Accept /
//         Decline; the bell's challenge row lands here, #incoming), then
//         "Your open seeks" (your own seeks, Copy link / Cancel), "Your move"
//         cards (board, seats, time left on the seat to move, a deadline bar,
//         Play your move), "Waiting on opponent" cards, "Recent opponents"
//         beside the create cards (one row on a desktop, stacked on a phone),
//         "Recently finished" (your games that ended in the last 14 days, as
//         the /games "Just finished" cards: final board, both seats and the
//         score, then a footer with the result, variant, how it ended, your
//         rating, the date and a "New" tag on one that ended since you last
//         looked; four show, Show more builds the rest), and "Open seeks"
//         (other players', with Accept).
// Every list is a grid of the site's game cards (current-games.css).
// Signed out: one line on what correspondence is, the open seeks read-only
// (Accept goes through sign-in to the seek's /challenge page), and sign in /
// create an account. Correspondence needs an account; that stays.
// "Play the host" (2026-10-23): a card under Start a game, shown only while
// GET /api/correspondence/host says the host is on. Signed in it is a variant,
// a side and one button that starts a casual game against the site owner at
// once; signed out it is the same offer with a sign-in link.
//
// Data: GET /api/correspondence/games (the inbox), GET /api/correspondence/seeks
// (the public board), GET /api/correspondence/seeks/mine (your challenges),
// GET /api/correspondence/seeks/incoming (challenges to you),
// GET /api/correspondence/games/finished (recently finished), and
// GET /api/games/current for the boards. That feed is public and already lists
// every correspondence game in play; it carries a board payload only for games
// it calls 'open', so this page draws exactly what any spectator of an
// open-information game already sees (for xiangqi, the same position either
// seat sees) and never a hidden position: Fog Chess keeps the misty tile here
// for its whole life (inboxTileKind fails closed). No new board payload exists
// for this page. A finished game's board is mounted by current-games.ts's
// mountFinishedTileBoard, the /games "Just finished" path: the public event
// stream (/api/games/:id/events, the same for every viewer) replayed to its
// end, so the card shows exactly what /games shows (hidden pieces stay hidden).
//
// Pure logic (grouping, urgency, tiles, seek filter, request body) lives in
// correspondence-model.ts. Browsing seeks also stays on the homepage lobby's
// Correspondence tab; this page shows the same feed.

import { type FirstMoveOwedFailure, renderFirstMoveOwed } from './correspondence-first-move.js';
import {
  buildHostPhoto,
  fetchHostInfo,
  HOST_NAME,
  type HostDeepLink,
  type HostInfo,
  hostDeepLinkGame,
  hostDeepLinkPath,
  hostRefusalText,
  parseHostDeepLink,
  startHostGame,
} from './correspondence-host.js';
import './current-games.css';
import './account-profile.css';
import './landing-play.css';
import './correspondence.css';
import {
  canonicalVariantOrderIndex,
  DAYS_PER_MOVE_OPTIONS,
  DEFAULT_DAYS_PER_MOVE,
  type GameSpecId,
} from '@mistboard/game';
import { trackCorrespondenceSeekPosted } from './analytics.js';
import { loginHrefForCurrentPage, loginHrefWithReferrer } from './auth-redirect.js';
import { openChallengeDialog } from './challenge-dialog.js';
import {
  type CorrespondenceGameType,
  rememberCorrespondenceGameType,
  storedCorrespondenceGameType,
} from './correspondence-game-type.js';
import {
  CORRESPONDENCE_NEW_SEEK_PARAM,
  type CorrespondenceGame,
  type CorrespondenceGamesResponse,
  correspondenceInProgress,
  correspondenceRatedAvailable,
  correspondenceSpecIdsFor,
  deadlineRemainingMs,
  deadlineUrgency,
  type InboxBoardSide,
  type IncomingChallenge,
  inboxBoardSide,
  inboxTileKind,
  indexByRoom,
  type OpenSeek,
  type OutgoingSeek,
  othersSeeks,
  parseStartFormPrefill,
  type SeatBoardView,
  type SeekPreferredColor,
  START_FORM_SEEK_KINDS,
  type StartFormPrefill,
  type StartFormSeekKind,
  seatBoardView,
  seekRequestBody,
  splitInbox,
  variantFact,
  variantFactSpecIds,
} from './correspondence-model.js';
import {
  buildFinishedTile,
  buildSeatRow,
  cardMetaText,
  mountFinishedTileBoard,
  seatOrder,
  seatRowFrame,
  stampSeatInkFamily,
  tickDeadlineClocks,
} from './current-games.js';
import {
  type CurrentGame,
  type CurrentGamePlayer,
  type CurrentGamesResponse,
  liveCardShowsHands,
} from './current-games-model.js';
import type { DarkChessBoardView } from './dark-chess-render.js';
import { payloadFirstColor, seatInkForVariant, variantSeatsHaveInk } from './flip-seat-ink.js';
import { buildFogTile } from './fog-tile.js';
import type { FeaturedGame } from './game-display.js';
import {
  displayLiveName,
  firstMoverColorName,
  matchupSeats,
  namesMatchupLabel,
  participantForColor,
  secondMoverColorName,
  terminationLabel,
  terminationVariant,
  variantDisplayLabel,
} from './game-display.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale, localizedHref } from './i18n/locale.js';
import { isPlainLinkClick, openInlineSignIn } from './inline-sign-in.js';
import type { DarkXiangqiWireView } from './live-dark-xiangqi.js';
import { refreshNotifications } from './notification-nav.js';
import { appendWithNameNode, playerNameEl, profileTargetFor } from './profile-link.js';
import { profileGameUnavailableTag, profileResultTone } from './profile-ui.js';
import { isCorrespondenceRatedModeEnabled, onRatedModeChange } from './rated-flag.js';
import type { ReplayHandle } from './replay.js';
import {
  accepterColorLabel,
  buildCorrespondenceDeadlineNotice,
  buildSeekAcceptAction,
  withCorrespondenceDeadlineNotice,
} from './seek-accept.js';
import { buildSeekCard } from './seek-card.js';
import {
  buildSetupRowSection,
  colorOptionButton,
  landingGameSpecCapabilities,
  type SetupColorPreference,
  startOptionButton,
  updateColorOptionButton,
  variantCardButton,
} from './setup-panel-parts.js';
import { tagShareUrl } from './share-link-tags.js';
import { buildLoadingState, buildNav, buildNotice } from './site-shell.js';
import { renderVariantMarker } from './variant-markers.js';
import { webVariantOfferedInMenu } from './variant-tenant/registry.js';
import { variantMiniIdForGameSpec } from './variants.js';
import { correspondenceSeatClockLabel, formatDayClock } from './web-utils.js';

const TICK_MS = 30_000;
// The "Challenges for you" section's id; the bell's challenge row links to it
// (notification-nav.ts).
const INCOMING_ANCHOR = 'incoming';

type OpenSeeksFeed = { status: 'ok'; seeks: OpenSeek[] } | { status: 'disabled' | 'error' };

export type PageContext = {
  signedIn: boolean;
  isConnected: () => boolean;
  handles: ReplayHandle[];
  tickers: Array<(now: number) => void>;
  /** Which surface the seek cards' Accept reports (analytics); the page's own by default. */
  seekSurface?: CorrespondenceSeekSurface;
  /** Games on your move drawn ahead of the seeks in one grid (the homepage tab). */
  leadGames?: SharedYourMove;
};

/** Your games on your move, with the public feed's boards, for another surface. */
export type SharedYourMove = {
  games: readonly CorrespondenceGame[];
  current: ReadonlyMap<string, CurrentGame>;
};

/** The analytics surface of the page's seek flow: the page itself, or the
 *  homepage play panel's Correspondence tab, which draws the same pieces. */
export type CorrespondenceSeekSurface = 'correspondence' | 'home';

// Sign in without leaving /correspondence (#1321): a success draws the page
// again for the signed-in player in place, a cancel leaves it as it was. Set
// while the page is mounted; a card built anywhere else keeps its plain link.
let redrawSignedIn: (() => void) | null = null;
let pageGeneration = 0;

function signInOnThisPage(link: HTMLAnchorElement, beforeRedraw?: () => void): void {
  link.addEventListener('click', (event) => {
    const redraw = redrawSignedIn;
    if (!redraw || !isPlainLinkClick(event)) return;
    event.preventDefault();
    openInlineSignIn({
      source: 'correspondence',
      fallbackHref: link.href,
      onSignedIn: () => {
        beforeRedraw?.();
        redraw();
      },
    });
  });
}

export async function mountCorrespondence(root: HTMLElement): Promise<void> {
  // A redraw replaces the page: the previous draw's tickers stop with it.
  const generation = ++pageGeneration;
  redrawSignedIn = () => {
    if (root.isConnected) void mountCorrespondence(root);
  };
  root.replaceChildren();
  root.classList.add('landing-page', 'correspondence-page');
  root.append(buildNav(), buildLoadingState(t('correspondence.loadingGames')));

  const [gamesResp, seeksFeed, hostInfo] = await Promise.all([
    fetch('/api/correspondence/games').catch(() => null),
    fetchOpenSeeks(),
    fetchHostInfo(),
  ]);
  if (generation !== pageGeneration) return;

  // ?play=host[&game=<id>]: read on every draw, so the pick survives the
  // inline sign-in's redraw (the address does not change).
  const hostLink = parseHostDeepLink(location.search);
  const ctx: PageContext = {
    signedIn: gamesResp?.status !== 401,
    isConnected: () => root.isConnected && generation === pageGeneration,
    handles: [],
    tickers: [],
  };

  if (gamesResp?.status === 401) {
    const inPlay = correspondenceInProgress(await fetchCurrentList());
    if (generation !== pageGeneration) return;
    root.replaceChildren(buildNav(), buildSignedOut(ctx, seeksFeed, inPlay, hostInfo, hostLink));
    startTicking(ctx);
    return;
  }
  if (!gamesResp?.ok) {
    root.replaceChildren(
      buildNav(),
      buildNotice(t('correspondence.gamesUnavailable'), t('correspondence.gamesUnavailableBody')),
    );
    return;
  }
  const data = (await gamesResp.json()) as CorrespondenceGamesResponse;
  // Boards come from the public current-games feed; only fetched when there is
  // a game to draw, and a failure just leaves the variant placeholder.
  const current = data.games.length > 0 ? await fetchCurrentGames() : new Map();
  if (generation !== pageGeneration) return;

  root.replaceChildren(
    buildNav(),
    buildSignedIn(ctx, data, current, seeksFeed, hostInfo, hostLink),
  );
  startTicking(ctx);
}

// ---------------------------------------------------------------------------
// Signed in
// ---------------------------------------------------------------------------

function buildSignedIn(
  ctx: PageContext,
  data: CorrespondenceGamesResponse,
  current: Map<string, CurrentGame>,
  seeksFeed: OpenSeeksFeed,
  hostInfo: HostInfo | null,
  hostLink: HostDeepLink | null = null,
): HTMLElement {
  // The deadline rule is said once, in the intro, rather than under the seek
  // list: it holds for every game on the page. Chinese runs sentences together.
  const shell = buildShell(
    [t('correspondence.subtitle'), t('correspondence.moveDeadlineList')].join(
      currentLocale().startsWith('zh') ? '' : ' ',
    ),
  );
  // Start a game is a full-width bar under the header, and the card grids below
  // it get the whole width: as a side column the form took a third of the page
  // and left room for three cards a row at 2000px (Brian, 2026-10-08).
  const top = document.createElement('div');
  top.className = 'correspondence-top';
  const main = document.createElement('div');
  main.className = 'correspondence-main';

  // Challenges other players sent you lead the page: they wait on your answer,
  // and the bell's "N challenges waiting for you" lands here (#incoming). Before
  // #528 nothing on the page listed them. Hidden while there are none.
  const incoming = document.createElement('section');
  incoming.className = 'correspondence-section correspondence-incoming';
  incoming.id = INCOMING_ANCHOR;
  incoming.hidden = true;
  main.append(incoming);

  // The page runs by urgency (#1058): challenges to answer, games on your move,
  // games waiting on the opponent, then your own open seeks and challenges,
  // recent opponents, and the create cards. Before it the create cards led and
  // pushed what was waiting on you below the first phone screen.
  const challenges = document.createElement('section');
  challenges.className = 'correspondence-section correspondence-own-seeks';
  challenges.hidden = true;

  const { yourMove, waiting } = splitInbox(data.games);
  // With no games there is nothing waiting on you, so the open seeks lead:
  // a game someone already offered is the quickest way in (2026-11-29; a
  // "No games yet" line used to sit here and said nothing you could act on).
  if (data.games.length > 0) {
    const moveSection = buildSection(t('correspondence.yourMove'), yourMove.length);
    if (yourMove.length === 0) {
      const line = document.createElement('p');
      line.className = 'correspondence-quiet';
      line.textContent = t('correspondence.allCaughtUp');
      moveSection.append(line);
    } else {
      const grid = buildGrid('correspondence-move-grid');
      for (const game of yourMove) {
        grid.append(buildInboxCard(ctx, game, current.get(game.roomId), true));
      }
      moveSection.append(grid);
    }
    main.append(moveSection);
    if (waiting.length > 0) {
      const waitSection = buildSection(t('correspondence.waitingOnOpponent'), waiting.length);
      const grid = buildGrid('correspondence-waiting-grid');
      for (const game of waiting) {
        grid.append(buildInboxCard(ctx, game, current.get(game.roomId), false));
      }
      waitSection.append(grid);
      main.append(waitSection);
    }
  }

  // Your own open seeks and challenges: hidden while you have none.
  main.append(challenges);

  // People you have played, each one press from a new challenge, beside the
  // create cards (Post a seek, Play Brian), which follow what is waiting on
  // you: one row on a desktop, stacked on a phone (correspondence.css). Recent
  // opponents is hidden while there are none, and the create cards take the row.
  const startRow = document.createElement('div');
  startRow.className = 'correspondence-start-row';
  const recent = document.createElement('section');
  recent.className = 'correspondence-section correspondence-recent-opponents';
  recent.hidden = true;
  void renderRecentOpponents(recent);
  const launchers = document.createElement('div');
  launchers.className = 'correspondence-launchers-slot';
  startRow.append(recent, launchers);
  main.append(startRow);

  // Games that ended leave the lists above the moment they end; this says how
  // they ended (Brian, 2026-10-14: a lost game simply vanished from the page).
  // Hidden while there are none.
  const finished = document.createElement('section');
  finished.className = 'correspondence-section correspondence-finished';
  finished.hidden = true;
  main.append(finished);

  void renderFinishedGames(finished, () => {}, { ctx });
  const refreshChallenges = (): void => {
    void renderChallenges(challenges, () => {});
  };
  void renderIncomingChallenges(incoming, () => {}).then(() => {
    // The bell links to /correspondence#incoming; the section is drawn after
    // the page loads, so the browser's own jump to the anchor found nothing.
    if (location.hash === `#${INCOMING_ANCHOR}` && !incoming.hidden && incoming.isConnected) {
      incoming.scrollIntoView({ block: 'start' });
    }
  });
  const seekHost = document.createElement('section');
  seekHost.className = 'correspondence-section';
  renderOpenSeeks(ctx, seekHost, seeksFeed);

  if (seeksFeed.status === 'disabled') {
    const soon = document.createElement('p');
    soon.className = 'correspondence-panel correspondence-quiet-panel';
    soon.textContent = t('lobby.corrComingSoon');
    top.append(soon);
  } else {
    // A link can carry the form's terms (the bell's "post it again" row for a
    // lapsed seek); the form opens in its dialog, set to them.
    const prefill = parseStartFormPrefill(location.search, webVariantOfferedInMenu);
    // A posted seek closes the dialog: it shows up in your seeks at the top of
    // the page, which is the confirmation.
    const seekLauncher = buildSeekLauncher({
      onPosted: (launcher) => {
        refreshChallenges();
        launcher.close();
      },
      prefill,
    });
    const tiles = document.createElement('div');
    tiles.className = 'correspondence-launchers';
    tiles.append(seekLauncher.tile);
    const hostLauncher = hostInfo
      ? buildHostLauncher(hostInfo, { preselect: hostLink?.gameSpecId })
      : null;
    if (hostLauncher) tiles.append(hostLauncher.tile);
    launchers.append(tiles);
    // Open seeks follow your own games, or with none lead the start cards.
    if (data.games.length > 0) main.append(seekHost);
    else startRow.before(seekHost);
    refreshChallenges();
    // ?new=1 (the homepage tab's New seek, after sign-in) opens the dialog
    // once; the param leaves the address so a reload does not reopen it.
    const openNew = takeNewSeekParam();
    if (prefill || openNew) {
      requestAnimationFrame(() => {
        if (seekLauncher.tile.isConnected) seekLauncher.open();
      });
    } else if (hostLauncher && hostInfo && hostLink) {
      // ?play=host: point at the tile; with a game the host offers, open its
      // form with that game picked. A tile whose button is off (you are the
      // host, or the host is full) only gets pointed at.
      spotlightHostCard(hostLauncher.tile);
      const game = hostDeepLinkGame(hostLink.gameSpecId, hostCardSpecIds(hostInfo));
      if (game && !hostLauncher.button.disabled) {
        requestAnimationFrame(() => {
          if (hostLauncher.tile.isConnected) hostLauncher.open();
        });
      }
    }
  }

  // With games, a phone shows the create cards as one compact row
  // (correspondence.css), so they stay below what is waiting on you.
  shell.classList.toggle('has-games', data.games.length > 0);
  // The top bar now holds only the "coming soon" notice.
  if (top.firstChild) shell.append(top);
  shell.append(main);
  return shell;
}

function takeNewSeekParam(): boolean {
  const url = new URL(window.location.href);
  if (url.searchParams.get(CORRESPONDENCE_NEW_SEEK_PARAM) !== '1') return false;
  url.searchParams.delete(CORRESPONDENCE_NEW_SEEK_PARAM);
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return true;
}

function buildShell(subtitle: string): HTMLElement {
  const shell = document.createElement('main');
  shell.className = 'correspondence-shell';
  const header = document.createElement('header');
  header.className = 'correspondence-header';
  const title = document.createElement('h1');
  title.textContent = t('correspondence.heading');
  const sub = document.createElement('p');
  sub.className = 'correspondence-subtitle';
  sub.textContent = subtitle;
  header.append(title, sub);
  shell.append(header);
  return shell;
}

function buildSection(label: string, count: number | null): HTMLElement {
  const section = document.createElement('section');
  section.className = 'correspondence-section';
  const head = document.createElement('div');
  head.className = 'correspondence-section-head';
  const heading = document.createElement('h2');
  heading.textContent = label;
  head.append(heading);
  if (count !== null) {
    const n = document.createElement('span');
    n.className = 'correspondence-count';
    n.textContent = String(count);
    head.append(n);
  }
  section.append(head);
  return section;
}

// ---- Your move / Waiting on opponent ------------------------------------------------

// Every list on the page is a grid of the site's game cards (current-games.css
// .current-game-card, the /games wall and the homepage), so a correspondence
// game looks the same here as everywhere else.
function buildGrid(modifier: string): HTMLElement {
  const grid = document.createElement('div');
  grid.className = `current-games-grid correspondence-grid ${modifier}`;
  return grid;
}

// One of your games as a /games Playing now card (current-games.ts
// seatRowFrame, cardMetaText; the shape is current-games.css's): the
// opponent's seat row on top and yours at the bottom, the board between them
// edge to edge and drawn from your side, the time left as a badge on the seat
// that is to move (amber under a day), and one line under the board with the
// variant and cadence. A "Your move" card adds Play your move. The whole card
// opens the game through the stretched .current-game-open; the opponent's
// profile link sits above it, a sibling, so anchors never nest.
export function buildInboxCard(
  ctx: PageContext,
  game: CorrespondenceGame,
  current: CurrentGame | undefined,
  yourMove: boolean,
): HTMLElement {
  const card = document.createElement('article');
  card.className = 'current-game-card is-slim correspondence-game-card';
  card.classList.toggle('is-your-move', yourMove);
  card.dataset.kind = 'correspondence';
  card.dataset.roomId = game.roomId;

  const opponentName = game.opponentName ?? t('correspondence.opponentFallback');
  const variant = variantDisplayLabel(game.gameSpecId);
  const open = document.createElement('a');
  open.className = 'current-game-open';
  open.href = game.url;
  open.setAttribute(
    'aria-label',
    `${variant}, ${t('correspondence.vsOpponent', { name: opponentName })}`,
  );

  // Each seat's disc is the colour it plays, as on /games: yours is mySeat,
  // the opponent's the other seat of the variant.
  const seats = matchupSeats({ variant: game.gameSpecId } as FeaturedGame);
  const opponentColor =
    current?.players.find((player) => player.color !== game.mySeat)?.color ??
    seats.find((seat) => seat !== game.mySeat) ??
    null;
  const firstColor = payloadFirstColor(current?.payload);
  const ink = (color: string | null): string | null | false =>
    !variantSeatsHaveInk(game.gameSpecId) || !color
      ? false
      : seatInkForVariant(game.gameSpecId, color, firstColor);

  const opponentSeat = seatRowFrame(
    playerNameEl(
      opponentName,
      profileTargetFor({
        handle: game.opponentHandle,
        title: game.opponentTitle,
        flair: game.opponentFlair,
      }),
      'current-game-seat-name',
    ),
    ink(opponentColor),
  );
  const you = document.createElement('span');
  you.className = 'current-game-seat-name';
  you.textContent = t('live.you');
  const mySeat = seatRowFrame(you, ink(game.mySeat));
  const onMove = yourMove ? mySeat : opponentSeat;
  opponentSeat.clock.hidden = true;
  mySeat.clock.hidden = true;
  onMove.clock.hidden = false;
  onMove.clock.classList.add('is-deadline');

  // You at the bottom and the opponent at the top on every card, the board
  // turned to match (buildBoardHost).
  const board = buildBoardHost(ctx, game, current);
  card.append(open, opponentSeat.row, board, mySeat.row);
  stampSeatInkFamily(card, game.gameSpecId);

  const meta = document.createElement('p');
  meta.className = 'current-game-meta current-game-line';
  meta.textContent = cardMetaText({
    gameSpecId: game.gameSpecId,
    rated: game.rated === true,
    timeClass: 'correspondence',
    timeControl: current?.timeControl ?? null,
  });
  meta.title = meta.textContent;
  card.append(meta);

  // The badge is the card's one clock. The exact due time rides on it as a
  // tooltip rather than a second line under the meta: a dated "due" line plus
  // an "Updated" time (any event, not the last move) read as three competing
  // clocks (decided 2026-10-08).
  const due = formatDue(game.dueAt);
  if (due) onMove.clock.title = t('correspondence.dueAt', { when: due });

  if (yourMove) {
    const play = document.createElement('a');
    play.className = 'correspondence-btn correspondence-card-play';
    play.href = game.url;
    play.textContent = t('correspondence.playYourMove');
    card.append(play);
  }

  const tick = (now: number): void => {
    card.dataset.urgency = deadlineUrgency(game.dueAt, now);
    onMove.clock.textContent = correspondenceSeatClockLabel(game.dueAt, now);
  };
  tick(Date.now());
  ctx.tickers.push(tick);
  return card;
}

// ---- Boards -------------------------------------------------------------------------

// The board, the mist, or the variant placeholder. Your own Fog Chess or Fog
// Xiangqi game draws your seat's fog view (the server's seatBoard, the same
// PlayerView the game room gives your seat, already turned to you) on that
// variant's board. Otherwise an open game mounts the same compact live renderer
// the /games wall uses, fed the public feed's payload and turned to your side
// (inboxBoardSide), and anything hidden keeps the misty tile. The host's
// data-perspective names the side drawn at the bottom.
function buildBoardHost(
  ctx: PageContext,
  game: CorrespondenceGame,
  current: CurrentGame | undefined,
): HTMLElement {
  const host = document.createElement('div');
  host.className = 'current-game-board correspondence-board';
  const seatView = seatBoardView(game);
  if (seatView) {
    const perspective = seatView.view.perspective;
    host.dataset.perspective =
      perspective === 'white' || perspective === 'red' ? 'first' : 'second';
    host.append(buildSeatFogTile(game.gameSpecId));
    void mountSeatBoard(ctx, host, seatView);
    return host;
  }
  const side = inboxBoardSide(game, current);
  host.dataset.perspective = side;
  const kind = inboxTileKind(game.gameSpecId, current);
  if (kind === 'fog') {
    host.append(buildSeatFogTile(game.gameSpecId));
    return host;
  }
  host.append(buildPlaceholderTile(game.gameSpecId));
  if (kind === 'board' && current?.payload) {
    void mountBoard(ctx, host, game.gameSpecId, game.roomId, current, current.payload, side);
  }
  return host;
}

async function mountSeatBoard(
  ctx: PageContext,
  host: HTMLElement,
  seat: SeatBoardView,
): Promise<void> {
  try {
    let svg: string;
    if (seat.kind === 'dark-chess') {
      const { renderDarkChessBoardSvg } = await import('./dark-chess-render.js');
      svg = renderDarkChessBoardSvg(seat.view as unknown as DarkChessBoardView, {
        perspective: seat.view.perspective,
      });
    } else {
      const { renderDarkXiangqiBoardSvg } = await import('./live-dark-xiangqi.js');
      svg = renderDarkXiangqiBoardSvg(
        seat.view as unknown as DarkXiangqiWireView,
        seat.view.perspective,
      );
    }
    if (!ctx.isConnected()) return;
    const board = document.createElement('div');
    board.className = `correspondence-seat-board correspondence-seat-board-${seat.kind}`;
    board.innerHTML = svg;
    board.querySelector('svg')?.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    host.replaceChildren(board);
  } catch (err) {
    console.warn('[correspondence] seat board render failed', err);
  }
}

async function mountBoard(
  ctx: PageContext,
  host: HTMLElement,
  gameSpecId: string,
  roomId: string,
  current: CurrentGame,
  payload: Record<string, unknown>,
  // Your side for an inbox card; omitted (the signed-out showcase) or 'fixed',
  // the renderer keeps its own default side.
  side?: InboxBoardSide,
): Promise<void> {
  const pov = side === 'second' ? 'black' : side === 'first' ? 'white' : null;
  try {
    const { mountShowcaseBoard } = await import('./showcase-board.js');
    if (!ctx.isConnected()) return;
    host.replaceChildren();
    const handle = await mountShowcaseBoard(host, gameSpecId, roomId, {
      autoplay: false,
      hideReserve: !liveCardShowsHands(gameSpecId),
      live: true,
      loadPostgameOverride: async (id) =>
        id === roomId ? { ok: true, postgame: payload } : { ok: false },
      loaderForId: async () => [],
      metadataByRoomId: {},
      namesByRoomId: { [roomId]: seatNames(current) },
      onLoadError: () => true,
      pov: pov ?? 'white',
      // A tenant board turned to you: the same public view (the feed carries no
      // seat's private track), only drawn from your side.
      ...(pov ? { tenantPov: pov } : {}),
    });
    if (!ctx.isConnected()) {
      handle.destroy();
      return;
    }
    ctx.handles.push(handle);
    handle.jumpToPly?.(handle.plyCount?.() ?? 0);
  } catch (err) {
    console.warn('[correspondence] board mount failed', err);
    host.replaceChildren(buildPlaceholderTile(gameSpecId));
  }
}

function seatNames(current: CurrentGame): { first: string; second: string } {
  const [first, second] = current.players;
  return { first: first?.name ?? '', second: second?.name ?? '' };
}

// The /games misty tile (fog-tile.ts), with a note for the seat: the game
// page is where your own side of the fog is.
function buildSeatFogTile(gameSpecId: string): HTMLElement {
  return buildFogTile(gameSpecId, t('correspondence.fogNote'));
}

function buildPlaceholderTile(gameSpecId: string): HTMLElement {
  const tile = document.createElement('div');
  tile.className = 'current-game-hidden';
  const label = document.createElement('span');
  label.className = 'current-game-hidden-label';
  label.textContent = variantDisplayLabel(gameSpecId);
  tile.append(label);
  return tile;
}

// ---- Shared labels ------------------------------------------------------------------

function cadenceLabel(days: number): string {
  return days === 1 ? t('games.oneDayPerMove') : t('games.daysPerMove', { count: days });
}

// "Sat 1:30 AM" inside the coming week, else "Oct 8", in the site's locale.
function formatDue(dueAt: string): string {
  const date = new Date(dueAt);
  if (!Number.isFinite(date.getTime())) return '';
  const locale = LOCALE_META[currentLocale()].dateLocale;
  const withinWeek = date.getTime() - Date.now() < 6 * 86_400_000;
  return withinWeek
    ? date.toLocaleString(locale, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(locale, { weekday: 'short', month: 'short', day: 'numeric' });
}

function startTicking(ctx: PageContext): void {
  if (ctx.tickers.length === 0) return;
  const timer = window.setInterval(() => {
    if (!ctx.isConnected()) {
      window.clearInterval(timer);
      for (const handle of ctx.handles) handle.destroy();
      return;
    }
    const now = Date.now();
    for (const tick of ctx.tickers) tick(now);
  }, TICK_MS);
}

// ---------------------------------------------------------------------------
// Start a game
// ---------------------------------------------------------------------------

// A choice drawn as one of the Play a game panel's option groups (landing-play.css):
// a bordered track whose picked option is a green tint with a green ring.
type OptionGroup<T extends string> = {
  root: HTMLElement;
  value: () => T;
  button: (value: T) => HTMLButtonElement | undefined;
  // Select a value programmatically (no onChange), and disable one option.
  select: (value: T) => void;
  setDisabled: (value: T, disabled: boolean) => void;
};

function buildOptionGroup<T extends string>(
  className: string,
  label: string,
  options: readonly { value: T; button: HTMLButtonElement }[],
  initial: T,
  onChange?: (value: T) => void,
): OptionGroup<T> {
  const group = document.createElement('div');
  group.className = className;
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', label);
  // As many equal columns as options (the shared rule is two).
  group.style.gridTemplateColumns = `repeat(${options.length}, minmax(0, 1fr))`;
  let current = initial;
  const buttons = new Map<T, HTMLButtonElement>();
  const paint = (): void => {
    for (const [value, button] of buttons) {
      const on = value === current;
      button.classList.toggle('selected', on);
      button.setAttribute('aria-checked', String(on));
    }
  };
  for (const { value, button } of options) {
    button.dataset.value = value;
    button.addEventListener('click', () => {
      if (current === value) return;
      current = value;
      paint();
      onChange?.(current);
    });
    buttons.set(value, button);
    group.append(button);
  }
  paint();
  return {
    root: group,
    value: () => current,
    button: (value) => buttons.get(value),
    select: (value) => {
      if (!buttons.has(value)) return;
      current = value;
      paint();
    },
    setDisabled: (value, disabled) => {
      const button = buttons.get(value);
      if (button) button.disabled = disabled;
    },
  };
}

// The side a seek asks for, as the piece colour the Play a game side buttons draw.
function seekSideColor(preference: SeekPreferredColor, gameSpecId: string): SetupColorPreference {
  if (preference === 'random') return 'random';
  const capabilities = landingGameSpecCapabilities(gameSpecId as GameSpecId);
  return preference === 'first' ? capabilities.firstColor : capabilities.secondColor;
}

function seekSideLabel(preference: SeekPreferredColor, gameSpecId: string): string {
  if (preference === 'first') return firstMoverColorName(gameSpecId);
  if (preference === 'second') return secondMoverColorName(gameSpecId);
  return t('correspondence.sideRandom');
}

type SeekVariantPicker = { root: HTMLElement; value: () => string };

// The variant, as Play a game picks it: a grid of its tiles, and for a phone one
// row over a native select (its own picker sheet). Post a seek and Play the host
// share it.
function buildSeekVariantPicker(
  specIds: readonly string[],
  initial: string,
  locale: Locale,
  onChange: (specId: string) => void,
): SeekVariantPicker {
  let current = initial;
  const section = document.createElement('div');
  section.className = 'correspondence-seek-variant';
  const grid = document.createElement('div');
  grid.className = 'landing-variant-grid';
  grid.setAttribute('role', 'radiogroup');
  grid.setAttribute('aria-label', t('correspondence.variantLabel'));
  const cards = new Map<string, HTMLButtonElement>();
  const row = document.createElement('label');
  row.className = 'landing-variant-row correspondence-seek-variant-row';
  const rowThumb = document.createElement('span');
  rowThumb.className = 'landing-variant-row-thumb';
  rowThumb.setAttribute('aria-hidden', 'true');
  const rowName = document.createElement('span');
  rowName.className = 'landing-variant-row-name';
  const rowChevron = document.createElement('span');
  rowChevron.className = 'landing-variant-row-chevron';
  rowChevron.setAttribute('aria-hidden', 'true');
  rowChevron.textContent = '›';
  const select = document.createElement('select');
  select.className = 'correspondence-seek-variant-select';
  select.setAttribute('aria-label', t('correspondence.variantLabel'));
  const paint = (): void => {
    for (const [specId, card] of cards) {
      const on = specId === current;
      card.classList.toggle('selected', on);
      card.setAttribute('aria-checked', String(on));
    }
    const label = variantDisplayLabel(current);
    rowName.textContent = label;
    const miniId = variantMiniIdForGameSpec(current as GameSpecId);
    rowThumb.innerHTML = miniId ? renderVariantMarker(miniId, { size: 100, label }) : '';
  };
  const set = (specId: string): void => {
    if (!specIds.includes(specId) || specId === current) return;
    current = specId;
    select.value = specId;
    paint();
    onChange(specId);
  };
  for (const specId of specIds) {
    const card = variantCardButton(specId as GameSpecId, variantDisplayLabel(specId), locale);
    card.addEventListener('click', () => set(specId));
    cards.set(specId, card);
    grid.append(card);
    const option = document.createElement('option');
    option.value = specId;
    option.textContent = variantDisplayLabel(specId);
    select.append(option);
  }
  select.value = current;
  select.addEventListener('change', () => set(select.value));
  row.append(rowThumb, rowName, rowChevron, select);
  section.append(grid, row);
  paint();
  return { root: section, value: () => current };
}

// The side, as Play a game asks it: buttons drawing the variant's own pieces,
// first mover first. relabel() redraws them for a new variant.
function buildSeekSidePicker(
  initial: SeekPreferredColor,
  variant: () => string,
): OptionGroup<SeekPreferredColor> & { relabel: () => void } {
  const choices: readonly SeekPreferredColor[] = ['first', 'random', 'second'];
  const group = buildOptionGroup<SeekPreferredColor>(
    'landing-start-options three',
    t('setup.youPlay'),
    choices.map((value) => ({
      value,
      button: colorOptionButton(
        seekSideColor(value, variant()),
        seekSideLabel(value, variant()),
        false,
      ),
    })),
    initial,
  );
  const relabel = (): void => {
    for (const value of choices) {
      const button = group.button(value);
      if (!button) continue;
      updateColorOptionButton(
        button,
        seekSideColor(value, variant()),
        seekSideLabel(value, variant()),
        variant() as GameSpecId,
      );
    }
  };
  relabel();
  return { ...group, relabel };
}

// The Post a seek form, laid out as the homepage Play a game panel (its open
// layout): the variant grid, then a row per choice with its label beside it,
// and one full-width Post button. On a phone the grid is one row naming the
// variant over a native select, and each label sits above its control.
export function buildStartForm(
  onChanged: () => void,
  prefill: StartFormPrefill | null = null,
  options: { surface?: CorrespondenceSeekSurface } = {},
): HTMLElement {
  const locale = currentLocale();
  const panel = document.createElement('section');
  panel.className = 'correspondence-panel correspondence-seek landing-setup-dialog--open';
  panel.id = 'start';
  const header = document.createElement('div');
  header.className = 'landing-setup-header';
  const heading = document.createElement('h2');
  heading.className = 'landing-setup-title';
  heading.textContent = t('correspondence.startGame');
  header.append(heading);
  const form = document.createElement('form');
  form.className = 'correspondence-seek-form';
  form.noValidate = true;

  // Public specs, plus a playtest variant for an account the menu offers it to,
  // in the canonical shelf order so the tiles sit where Play a game puts them.
  const specIds = [...correspondenceSpecIdsFor(webVariantOfferedInMenu)].sort(
    (a, b) =>
      canonicalVariantOrderIndex(a as GameSpecId) - canonicalVariantOrderIndex(b as GameSpecId),
  );
  let currentVariant = prefill?.gameSpecId ?? specIds[0] ?? 'xiangqi';
  if (!specIds.includes(currentVariant)) currentVariant = specIds[0] ?? currentVariant;
  const variant = buildSeekVariantPicker(specIds, currentVariant, locale, (specId) => {
    currentVariant = specId;
    side.relabel();
    syncRated();
  });

  // Days per move: bare numbers under a "days per move" hint, as Play a game
  // shows correspondence.
  const dayChoices = DAYS_PER_MOVE_OPTIONS.map(String);
  const initialDays = String(prefill?.daysPerMove ?? DEFAULT_DAYS_PER_MOVE);
  const days = buildOptionGroup<string>(
    'landing-time-presets landing-correspondence-presets',
    t('correspondence.daysPerMoveLabel'),
    dayChoices.map((value) => ({ value, button: startOptionButton(value, false) })),
    dayChoices.includes(initialDays) ? initialDays : String(DEFAULT_DAYS_PER_MOVE),
  );

  // Casual or Rated (2026-10-02). Rated writes the variant's own correspondence rating,
  // never a live one. Offered only where correspondenceRatedAvailable says so; anywhere
  // else Rated is shown disabled and the seek posts casual. It opens on the player's
  // last pick, Casual until they make one (correspondence-game-type.ts).
  let wantedGameType: CorrespondenceGameType =
    prefill?.rated === true ? 'rated' : storedCorrespondenceGameType();
  const rated = buildOptionGroup<CorrespondenceGameType>(
    'landing-start-options',
    t('setup.gameType'),
    [
      { value: 'casual', button: startOptionButton(t('play.casual'), false) },
      { value: 'rated', button: startOptionButton(t('play.rated'), false) },
    ],
    wantedGameType,
    (value) => {
      wantedGameType = value;
      rememberCorrespondenceGameType(value);
    },
  );

  // Anyone or A link. A challenge to one player starts from that player's
  // profile (its Challenge button, challenge-dialog.ts), not from a typed
  // handle here: typing a handle was a dead end (Brian, 2026-10-04).
  const kindLabels: Record<StartFormSeekKind, I18nKey> = {
    link: 'correspondence.opponentLink',
    public: 'correspondence.opponentAnyone',
  };
  const kind = buildOptionGroup<StartFormSeekKind>(
    'landing-start-options',
    t('correspondence.opponentLabel'),
    START_FORM_SEEK_KINDS.map((value) => ({
      value,
      button: startOptionButton(t(kindLabels[value]), false),
    })),
    'public',
    () => syncKind(),
  );

  const side = buildSeekSidePicker(prefill?.preferredColor ?? 'random', () => currentVariant);

  const rows = {
    variant: buildSetupRowSection('variant', t('correspondence.variantLabel'), variant.root, () =>
      variantDisplayLabel(currentVariant),
    ),
    opponent: buildSetupRowSection('opponent', t('correspondence.opponentLabel'), kind.root, () =>
      t(kindLabels[kind.value()]),
    ),
    days: buildSetupRowSection('time', t('setup.timeControl'), days.root, () => days.value(), {
      hint: t('setup.dayUnits'),
    }),
    side: buildSetupRowSection('side', t('setup.youPlay'), side.root, () =>
      seekSideLabel(side.value(), currentVariant),
    ),
    gameType: buildSetupRowSection('gameType', t('setup.gameType'), rated.root, () =>
      t(rated.value() === 'rated' ? 'play.rated' : 'play.casual'),
    ),
  };
  rows.variant.wrapper.hidden = specIds.length < 2;

  const syncRated = (): void => {
    // The whole row is absent while rated correspondence is held (flag off).
    rows.gameType.wrapper.hidden = !isCorrespondenceRatedModeEnabled();
    const available = correspondenceRatedAvailable(
      currentVariant,
      isCorrespondenceRatedModeEnabled(),
    );
    rated.setDisabled('rated', !available);
    rated.select(available ? wantedGameType : 'casual');
  };

  syncRated();
  onRatedModeChange(syncRated);

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'landing-setup-start';
  const status = document.createElement('p');
  status.className = 'correspondence-form-status';
  status.setAttribute('role', 'status');
  status.hidden = true;

  const submits: Record<StartFormSeekKind, I18nKey> = {
    link: 'correspondence.createLink',
    public: 'correspondence.postSeek',
  };
  const syncKind = (): void => {
    const value = kind.value();
    submit.textContent = t(submits[value]);
    status.hidden = true;
  };
  syncKind();

  const showStatus = (text: string, isError: boolean): void => {
    status.textContent = text;
    status.classList.toggle('is-error', isError);
    status.hidden = false;
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const seekKind = kind.value();
    const request = seekRequestBody({
      daysPerMove: Number(days.value()),
      gameSpecId: currentVariant,
      kind: seekKind,
      preferredColor: side.value(),
      rated:
        rated.value() === 'rated' &&
        correspondenceRatedAvailable(currentVariant, isCorrespondenceRatedModeEnabled()),
    });
    if (!request.ok) return;
    submit.disabled = true;
    status.hidden = true;
    void fetch('/api/correspondence/seeks', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request.body),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as
          | ({
              challengeUrl?: string | null;
              error?: string;
              limit?: number;
            } & FirstMoveOwedFailure)
          | null;
        submit.disabled = false;
        if (!res.ok) {
          if (renderFirstMoveOwed(status, body)) {
            status.classList.add('is-error');
            return;
          }
          showStatus(postErrorText(body?.error, body?.limit), true);
          return;
        }
        if (res.status === 201) {
          trackCorrespondenceSeekPosted({
            daysPerMove: Number(days.value()),
            gameSpecId: currentVariant,
            kind: seekKind,
            surface: options.surface ?? 'correspondence',
          });
        }
        // A link lands on its challenge page, where the share link and copy
        // button live (the flow this form had before).
        if (seekKind === 'link' && body?.challengeUrl) {
          location.href = body.challengeUrl;
          return;
        }
        showStatus(t('correspondence.seekPosted'), false);
        onChanged();
      })
      .catch(() => {
        submit.disabled = false;
        showStatus(t('correspondence.couldNotPostGame'), true);
      });
  });

  // Decision order, as Play a game: what to play, against whom, then the terms.
  const accordion = document.createElement('div');
  accordion.className = 'landing-setup-accordion';
  accordion.append(
    rows.variant.wrapper,
    rows.opponent.wrapper,
    rows.days.wrapper,
    rows.side.wrapper,
    rows.gameType.wrapper,
  );
  const actions = document.createElement('div');
  actions.className = 'landing-setup-actions';
  actions.append(submit, status);
  form.append(accordion, actions);
  panel.append(header, form);
  return panel;
}

function postErrorText(code: string | undefined, limit: number | undefined): string {
  switch (code) {
    case 'seek_limit_reached':
      return t('correspondence.seekLimitReached', { limit: limit ?? 6 });
    case 'server_draining':
      return t('setup.serverRestartTimeout');
    default:
      return t('correspondence.couldNotPostGame');
  }
}

// ---------------------------------------------------------------------------
// Play the host
// ---------------------------------------------------------------------------

export { fetchHostInfo, type HostInfo } from './correspondence-host.js';

export type HostCardOptions = {
  // Test seam; defaults to a full navigation.
  navigate?: (url: string) => void;
  /** A variant asked for by a ?play=host&game= link; used only when the card offers it. */
  preselect?: string | null;
};

/** The host's variants this build offers, in the canonical shelf order Post a
 *  seek and Play a game use: the card's picker, and what a link may preselect. */
export function hostCardSpecIds(info: HostInfo): string[] {
  const offered = new Set(info.gameSpecIds);
  return correspondenceSpecIdsFor(webVariantOfferedInMenu)
    .filter((id) => offered.has(id))
    .sort(
      (a, b) =>
        canonicalVariantOrderIndex(a as GameSpecId) - canonicalVariantOrderIndex(b as GameSpecId),
    );
}

const SPOTLIGHT_MS = 2400;

/** Scrolls the host card (or tile) into view and rings it briefly, like /feed
 *  marks the entry a link points at. Deferred a frame: the page is built
 *  before it is in the document. */
export function spotlightHostCard(card: HTMLElement): void {
  requestAnimationFrame(() => {
    if (!card.isConnected) return;
    card.scrollIntoView?.({ block: 'center', behavior: 'auto' });
    card.classList.add('is-linked');
    setTimeout(() => card.classList.remove('is-linked'), SPOTLIGHT_MS);
  });
}

export function buildHostCard(info: HostInfo, options: HostCardOptions = {}): HTMLElement {
  const navigate =
    options.navigate ??
    ((url: string) => {
      window.location.href = url;
    });
  const name = HOST_NAME;
  const panel = document.createElement('section');
  panel.className = 'correspondence-panel correspondence-start correspondence-host';
  const heading = document.createElement('h2');
  heading.textContent = t('correspondence.hostTitle', { name });
  const body = document.createElement('p');
  body.className = 'correspondence-hint';
  body.textContent = t('correspondence.hostBody', { days: info.daysPerMove });
  const text = document.createElement('div');
  text.className = 'correspondence-host-text';
  text.append(heading, body);
  const intro = document.createElement('div');
  intro.className = 'correspondence-host-intro';
  intro.append(buildHostPhoto(), text);
  panel.append(intro);

  // The server's list is what the host plays; drop anything this build does not
  // offer, in the canonical shelf order Post a seek and Play a game use.
  const specIds = hostCardSpecIds(info);
  // A linked game the host does not offer is ignored: the card is as it was.
  const linkedGame = hostDeepLinkGame(options.preselect, specIds);
  if (!info.signedIn) {
    // Signing in here asks for the host (#1355): the way back is the ?play=host
    // link with the game the form would start on, so the signed-in draw reopens
    // the host form as the deep link does, inline or after a full-page sign-in.
    const resumePath = hostDeepLinkPath(linkedGame ?? specIds[0] ?? null);
    const signIn = document.createElement('a');
    signIn.className = 'correspondence-btn correspondence-host-signin';
    signIn.href = loginHrefWithReferrer(resumePath);
    signIn.textContent = linkedGame
      ? t('correspondence.hostSignInVariant', { variant: variantDisplayLabel(linkedGame) })
      : t('correspondence.hostSignIn');
    signInOnThisPage(signIn, () => history.replaceState(history.state, '', resumePath));
    panel.append(signIn);
    return panel;
  }
  if (info.isHost) {
    const note = document.createElement('p');
    note.className = 'correspondence-quiet';
    note.textContent = t('correspondence.hostIsYou');
    panel.append(note);
    return panel;
  }

  const status = document.createElement('p');
  status.className = 'correspondence-form-status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  const showStatus = (text: string, isError: boolean): void => {
    status.textContent = text;
    status.classList.toggle('is-error', isError);
    status.hidden = false;
  };
  if (specIds.length === 0) return panel;

  // The form is Post a seek's (the Play a game panel's rows, tiles and side
  // pieces), with the opponent and the days already set by the host.
  panel.classList.add('correspondence-seek', 'landing-setup-dialog--open');
  intro.classList.add('landing-setup-header');
  const form = document.createElement('form');
  form.className = 'correspondence-seek-form';
  form.noValidate = true;
  const variant = buildSeekVariantPicker(
    specIds,
    linkedGame ?? specIds[0] ?? 'xiangqi',
    currentLocale(),
    () => side.relabel(),
  );
  const side = buildSeekSidePicker('random', () => variant.value());
  // The days are the host's: said as text where Post a seek asks, not a choice.
  const daysText =
    info.daysPerMove === 1
      ? t('games.oneDayPerMove')
      : t('games.daysPerMove', { count: info.daysPerMove });
  const days = document.createElement('span');
  days.className = 'correspondence-host-days';
  days.textContent = daysText;
  const rows = {
    variant: buildSetupRowSection('variant', t('correspondence.variantLabel'), variant.root, () =>
      variantDisplayLabel(variant.value()),
    ),
    days: buildSetupRowSection('time', t('setup.timeControl'), days, () => daysText),
    side: buildSetupRowSection('side', t('setup.youPlay'), side.root, () =>
      seekSideLabel(side.value(), variant.value()),
    ),
  };
  rows.variant.wrapper.hidden = specIds.length < 2;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'landing-setup-start';
  submit.textContent = t('correspondence.hostPlay', { name });
  if (info.canPlay === false) {
    submit.disabled = true;
    showStatus(hostRefusalText(info.reason ?? undefined, info, undefined), false);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    status.hidden = true;
    void startHostGame(info, { gameSpecId: variant.value(), side: side.value() }).then(
      (outcome) => {
        switch (outcome.kind) {
          case 'started':
            navigate(outcome.url);
            return;
          case 'sign-in':
            // The session lapsed: sign in over the card, then press Play again.
            openInlineSignIn({
              source: 'correspondence',
              fallbackHref: loginHrefForCurrentPage(),
              onSignedIn: () => {
                submit.disabled = false;
              },
              onCancel: () => {
                submit.disabled = false;
              },
            });
            return;
          case 'first-move-owed':
            renderFirstMoveOwed(status, outcome.failure);
            submit.disabled = false;
            status.classList.add('is-error');
            return;
          case 'refused':
            submit.disabled = outcome.capped;
            showStatus(outcome.message, true);
        }
      },
    );
  });

  const accordion = document.createElement('div');
  accordion.className = 'landing-setup-accordion';
  accordion.append(rows.variant.wrapper, rows.days.wrapper, rows.side.wrapper);
  const actions = document.createElement('div');
  actions.className = 'landing-setup-actions';
  // A casual game with the host: the pace and the reminder email, not "Miss one
  // and you lose" (a miss still loses; the deadline email warns first).
  const deadline = buildCorrespondenceDeadlineNotice(info.daysPerMove);
  deadline.textContent = t(
    info.daysPerMove === 1 ? 'correspondence.hostDeadlineDay' : 'correspondence.hostDeadline',
    { days: info.daysPerMove },
  );
  actions.append(deadline, submit, status);
  form.append(accordion, actions);
  panel.append(form);
  return panel;
}

// ---------------------------------------------------------------------------
// Open seeks
// ---------------------------------------------------------------------------

async function fetchOpenSeeks(): Promise<OpenSeeksFeed> {
  const response = await fetch('/api/correspondence/seeks').catch(() => null);
  if (!response) return { status: 'error' };
  if (response.status === 404) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    if (body?.error === 'correspondence_disabled') return { status: 'disabled' };
    return { status: 'error' };
  }
  if (!response.ok) return { status: 'error' };
  const body = (await response.json().catch(() => null)) as { seeks?: OpenSeek[] } | null;
  return { status: 'ok', seeks: Array.isArray(body?.seeks) ? body.seeks : [] };
}

async function fetchCurrentList(): Promise<CurrentGame[]> {
  const response = await fetch('/api/games/current').catch(() => null);
  if (!response?.ok) return [];
  const body = (await response.json().catch(() => null)) as CurrentGamesResponse | null;
  return body?.games ?? [];
}

/** The public current-games feed by room, for the boards on your game cards. */
export async function fetchCurrentGames(): Promise<Map<string, CurrentGame>> {
  return indexByRoom(await fetchCurrentList());
}

function renderOpenSeeks(ctx: PageContext, host: HTMLElement, feed: OpenSeeksFeed): void {
  const seeks = feed.status === 'ok' ? othersSeeks(feed.seeks) : [];
  const lead = ctx.leadGames;
  if (lead && lead.games.length > 0) {
    // Your games on your move lead one grid, the page's own Your move cards,
    // and the open seeks follow them; one heading, the games'. A seek feed
    // that failed leaves just the games.
    const section = buildSection(t('correspondence.yourMove'), lead.games.length);
    host.replaceChildren(...section.childNodes);
    const grid = buildGrid('correspondence-seek-grid');
    for (const game of lead.games) {
      grid.append(buildInboxCard(ctx, game, lead.current.get(game.roomId), true));
    }
    for (const seek of seeks) grid.append(buildOpenSeekCard(ctx, host, seek));
    host.append(grid);
    return;
  }
  const section = buildSection(
    t('correspondence.openSeeks'),
    feed.status === 'ok' ? seeks.length : null,
  );
  host.replaceChildren(...section.childNodes);
  if (feed.status !== 'ok') {
    const line = document.createElement('p');
    line.className = 'correspondence-quiet';
    line.textContent = t('correspondence.openGamesUnavailableBody');
    host.append(line);
    return;
  }
  if (seeks.length === 0) {
    const line = document.createElement('p');
    line.className = 'correspondence-panel correspondence-quiet-panel';
    line.textContent = ctx.signedIn
      ? t('correspondence.noOpenSeeks')
      : t('correspondence.noOpenSeeksSignedOut');
    host.append(line);
    return;
  }
  // Each seek is a game card at its starting position (seek-card.ts), the
  // same frame as the games in progress, rather than a text row.
  const grid = buildGrid('correspondence-seek-grid');
  for (const seek of seeks) grid.append(buildOpenSeekCard(ctx, host, seek));
  host.append(grid);
}

const sharedHandles = new WeakMap<HTMLElement, ReplayHandle[]>();

/** A seek row from GET /api/correspondence/seeks as another surface typed it
 *  (landing-play.ts LobbyCorrespondenceSeek): the same rows, with the side and
 *  age optional. */
export type SharedOpenSeek = Omit<OpenSeek, 'preferredColor' | 'createdAt'> & {
  preferredColor?: SeekPreferredColor;
  createdAt?: string;
};

/** The page's Open seeks section (its heading and count, the seek cards with
 *  Accept, or its empty line) drawn into `host` for another surface: the
 *  homepage play panel's Correspondence tab (2026-12-02). Your own seeks are
 *  left out, as on the page. With `yourMove` games, those lead the grid as the
 *  page's Your move cards, under the Your move heading. */
export function renderSharedOpenSeeks(
  host: HTMLElement,
  feed: { status: 'ok'; seeks: readonly SharedOpenSeek[] } | { status: 'disabled' | 'error' },
  options: {
    signedIn: boolean;
    surface?: CorrespondenceSeekSurface;
    yourMove?: SharedYourMove;
  },
): void {
  // A repaint replaces the cards; their live boards go with them.
  for (const handle of sharedHandles.get(host) ?? []) handle.destroy();
  const ctx: PageContext = {
    signedIn: options.signedIn,
    seekSurface: options.surface,
    isConnected: () => host.isConnected,
    handles: [],
    tickers: [],
    leadGames: options.yourMove,
  };
  sharedHandles.set(host, ctx.handles);
  if (feed.status === 'disabled' && (options.yourMove?.games.length ?? 0) > 0) {
    renderOpenSeeks(ctx, host, { status: 'error' });
    return;
  }
  if (feed.status === 'disabled') {
    const soon = document.createElement('p');
    soon.className = 'correspondence-panel correspondence-quiet-panel';
    soon.textContent = t('lobby.corrComingSoon');
    host.replaceChildren(soon);
    return;
  }
  renderOpenSeeks(
    ctx,
    host,
    feed.status === 'ok'
      ? {
          status: 'ok',
          seeks: feed.seeks.map((seek) => ({
            ...seek,
            preferredColor: seek.preferredColor ?? 'random',
            createdAt: seek.createdAt ?? '',
          })),
        }
      : feed,
  );
}

function buildOpenSeekCard(ctx: PageContext, host: HTMLElement, seek: OpenSeek): HTMLElement {
  const error = document.createElement('p');
  error.className = 'correspondence-row-error correspondence-seek-error';
  error.hidden = true;
  // Accept in place (seek-accept.ts): signed in it goes straight to the room,
  // signed out it signs in and comes back to the seek's /challenge page.
  const accept = buildSeekAcceptAction({
    className: 'correspondence-ghost is-accept',
    // A seek someone else took is gone; re-read the board.
    onGone: () => {
      void fetchOpenSeeks().then((feed) => {
        if (ctx.isConnected()) renderOpenSeeks(ctx, host, feed);
      });
    },
    seek,
    signedIn: ctx.signedIn,
    status: error,
    surface: ctx.seekSurface ?? 'correspondence',
  });
  // Accept sits in your seat under the board; a picked side turns the board to
  // it, and the seat discs say the colours (seek-card.ts).
  return buildSeekCard(seek, {
    action: accept,
    color: seek.preferredColor,
    colorLabel: accepterColorLabel(seek.gameSpecId, seek.preferredColor),
    href: `/challenge/${encodeURIComponent(seek.id)}`,
    status: error,
  });
}

// ---------------------------------------------------------------------------
// Your challenges
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Recent opponents
// ---------------------------------------------------------------------------

export type RecentOpponent = { handle: string; displayName: string };

export function parseRecentOpponents(value: unknown): RecentOpponent[] {
  const list = (value as { opponents?: unknown } | null)?.opponents;
  if (!Array.isArray(list)) return [];
  const out: RecentOpponent[] = [];
  for (const item of list) {
    const handle = (item as { handle?: unknown })?.handle;
    const displayName = (item as { displayName?: unknown })?.displayName;
    if (typeof handle !== 'string' || handle === '') continue;
    out.push({ handle, displayName: typeof displayName === 'string' ? displayName : handle });
  }
  return out;
}

/** The "Recent opponents" row: a name and a Challenge button per player. */
export function buildRecentOpponents(opponents: readonly RecentOpponent[]): Node[] {
  const section = buildSection(t('correspondence.recentOpponents'), null);
  const list = document.createElement('ul');
  list.className = 'correspondence-recent-list';
  for (const opponent of opponents) {
    const name = opponent.displayName.trim() || opponent.handle;
    const item = document.createElement('li');
    item.className = 'correspondence-recent-item';
    item.append(
      playerNameEl(
        name,
        profileTargetFor({ handle: opponent.handle }),
        'correspondence-recent-name',
      ),
    );
    const challenge = document.createElement('button');
    challenge.type = 'button';
    challenge.className = 'correspondence-recent-challenge';
    challenge.textContent = t('challenge.button');
    challenge.setAttribute('aria-label', `${t('challenge.button')}: ${name}`);
    challenge.addEventListener('click', () => {
      openChallengeDialog({ handle: opponent.handle, displayName: name });
    });
    item.append(challenge);
    list.append(item);
  }
  return [...section.childNodes, list];
}

async function renderRecentOpponents(host: HTMLElement): Promise<void> {
  const resp = await fetch('/api/correspondence/opponents/recent').catch(() => null);
  const opponents = resp?.ok ? parseRecentOpponents(await resp.json().catch(() => null)) : [];
  host.hidden = opponents.length === 0;
  host.replaceChildren(...(opponents.length > 0 ? buildRecentOpponents(opponents) : []));
}

export async function renderChallenges(
  host: HTMLElement,
  onCount?: (count: number) => void,
): Promise<void> {
  const resp = await fetch('/api/correspondence/seeks/mine').catch(() => null);
  if (!resp?.ok) {
    const section = buildSection(t('correspondence.yourChallenges'), null);
    const line = document.createElement('p');
    line.className = 'correspondence-quiet';
    line.textContent = t('correspondence.openGamesUnavailableBody');
    host.replaceChildren(...section.childNodes, line);
    host.hidden = false;
    return;
  }
  const { seeks, limit } = (await resp.json()) as { limit: number; seeks: OutgoingSeek[] };
  onCount?.(seeks.length);
  // Nothing out: the section disappears rather than saying so, since it now
  // sits at the top of the page.
  host.hidden = seeks.length === 0;
  if (seeks.length === 0) {
    host.replaceChildren();
    return;
  }
  const section = buildSection(t('correspondence.yourOpenSeeks'), seeks.length);
  const children: Node[] = [...section.childNodes];
  {
    const grid = buildGrid('correspondence-own-grid');
    const refresh = (): void => {
      void renderChallenges(host, onCount);
    };
    for (const seek of seeks) grid.append(buildOwnSeekCard(seek, refresh));
    children.push(grid);
    // Standing invitations are capped, and hitting it refuses every new game
    // with a 409. Say so before that happens rather than after.
    if (seeks.length >= limit) {
      const note = document.createElement('p');
      note.className = 'correspondence-quiet';
      note.textContent = t('correspondence.seekLimitReached', { limit });
      children.push(note);
    }
  }
  host.replaceChildren(...children);
}

// ---------------------------------------------------------------------------
// Recently finished
// ---------------------------------------------------------------------------

export type FinishedCorrespondenceGame = FeaturedGame & { isNew?: boolean };

/** Finished games shown before Show more: one row of cards on a laptop (five
 * columns at 1280px). */
export const FINISHED_SHOWN = 5;

export type FinishedCorrespondenceResponse = {
  games: FinishedCorrespondenceGame[];
  windowDays: number;
  historyHref: string;
};

// Your correspondence games that ended in the last two weeks, newest first
// (server: routes/correspondence-games.ts, at most 10), drawn as the /games
// "Just finished" cards: the final position between the two players' names,
// each name ending in its score, and the board mounted by the same function
// /games uses (mountFinishedTileBoard), from the game's public event stream.
// The footer line says the result in words, the variant, how it ended, the
// rating change and the date. A game that ended since you last opened the page
// (and not by your own resignation or winning move) carries a "New" tag; the
// page then marks the list seen, so the tag shows once. Hidden when there are
// none, and when the read fails.
export async function renderFinishedGames(
  host: HTMLElement,
  onCount?: (count: number) => void,
  options: {
    ctx?: Pick<PageContext, 'isConnected' | 'handles'>;
    mountBoard?: typeof mountFinishedTileBoard;
  } = {},
): Promise<void> {
  const resp = await fetch('/api/correspondence/games/finished').catch(() => null);
  const body = resp?.ok
    ? ((await resp.json().catch(() => null)) as FinishedCorrespondenceResponse | null)
    : null;
  const games = Array.isArray(body?.games) ? body.games : [];
  onCount?.(games.length);
  host.hidden = games.length === 0;
  if (!body || games.length === 0) {
    host.replaceChildren();
    return;
  }
  const isLive = options.ctx?.isConnected ?? (() => host.isConnected);
  const mountBoard = options.mountBoard ?? mountFinishedTileBoard;
  const section = buildSection(t('correspondence.recentlyFinished'), games.length);
  const grid = buildGrid('correspondence-finished-grid');
  // The first row of cards shows (a game that ended since the last look
  // always does); Show more builds the rest in place, no fetch: the list is at
  // most 10. A card is built only when it shows, so its board loads then.
  const tiles = new Map<string, HTMLElement>();
  const place = (index: number): void => {
    const game = games[index];
    if (!game || tiles.has(game.roomId)) return;
    const tile = buildFinishedCorrespondenceTile(game);
    tiles.set(game.roomId, tile);
    const next = games
      .slice(index + 1)
      .map((later) => tiles.get(later.roomId))
      .find((el) => el !== undefined);
    grid.insertBefore(tile, next ?? null);
    const board = tile.querySelector<HTMLElement>('.current-game-board');
    if (!board) return;
    void mountBoard(board, game, isLive).then((handle) => {
      if (handle) options.ctx?.handles.push(handle);
    });
  };
  const shown = games.filter((game, index) => index < FINISHED_SHOWN || game.isNew === true);
  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'current-games-show-more correspondence-finished-more';
  more.textContent = t('games.showMore');
  more.hidden = shown.length === games.length;
  more.addEventListener('click', () => {
    for (let index = 0; index < games.length; index += 1) place(index);
    more.hidden = true;
  });
  const foot = document.createElement('p');
  foot.className = 'correspondence-quiet correspondence-finished-foot';
  const all = document.createElement('a');
  all.href = localizedHref(body.historyHref);
  all.textContent = t('correspondence.finishedAllGames');
  foot.append(
    document.createTextNode(`${t('correspondence.finishedWindow', { days: body.windowDays })} `),
    all,
  );
  host.replaceChildren(...section.childNodes, grid, more, foot);
  // Placed once the grid is on the page, so each board mounts into a live host.
  games.forEach((game, index) => {
    if (shown.includes(game)) place(index);
  });
  if (games.some((game) => game.isNew === true)) {
    void fetch('/api/notifications/seen', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'correspondence-finished' }),
    })
      // The bell's "game ended" rows read the same watermark: drop them now.
      .then(() => refreshNotifications())
      .catch(() => undefined);
  }
}

// A /games finished card (buildFinishedTile) with one footer line in the inbox
// cards' meta style: the result in words, the variant and how it ended, then
// your rating after the game and the date. A game the server marked
// unopenable keeps its card but is not a link, and the footer says why.
function buildFinishedCorrespondenceTile(game: FinishedCorrespondenceGame): HTMLElement {
  const locale = currentLocale();
  const tile = buildFinishedTile(game);
  const unavailable = profileGameUnavailableTag(game, locale);
  if (unavailable) {
    tile.removeAttribute('href');
    tile.setAttribute('aria-disabled', 'true');
    tile.title = unavailable.title;
  }
  const tone = profileResultTone(game);
  const meta = document.createElement('p');
  meta.className = 'current-game-meta current-game-line correspondence-finished-meta';
  const first = document.createElement('span');
  first.className = 'correspondence-finished-meta-line';
  const result = document.createElement('span');
  result.className = 'correspondence-finished-result';
  result.dataset.tone = tone;
  result.textContent = t(
    tone === 'win' ? 'result.win' : tone === 'loss' ? 'result.loss' : 'result.draw',
  );
  const ending = terminationLabel(game.termination, terminationVariant(game.variant), locale);
  const rest = [variantDisplayLabel(game.variant), ending].filter((part) => part !== '');
  first.append(result, document.createTextNode(` · ${rest.join(' · ')}`));
  if (game.isNew === true) {
    const tag = document.createElement('span');
    tag.className = 'profile-game-new';
    tag.textContent = t('correspondence.finishedNew');
    first.append(tag);
  }
  const second = document.createElement('span');
  second.className = 'correspondence-finished-meta-line';
  second.textContent = [
    finishedRatingLabel(game),
    finishedDateLabel(game.endedAt, locale),
    unavailable?.label ?? '',
  ]
    .filter((part) => part !== '')
    .join(' · ');
  meta.append(first);
  if (second.textContent) meta.append(second);
  tile.append(meta);
  return tile;
}

// Your rating after a rated game and the change ("1523 (+12)", as the review
// header writes it), "Rated" when the game carries no numbers; nothing for a
// casual game.
function finishedRatingLabel(game: FeaturedGame): string {
  if (game.mode !== 'pvp' || game.rated !== true) return '';
  const me = game.playerColor ? participantForColor(game, game.playerColor) : null;
  if (me?.ratingBefore == null || me.ratingAfter == null) return t('games.rated');
  const delta = me.ratingAfter - me.ratingBefore;
  return `${me.ratingAfter} (${delta >= 0 ? '+' : ''}${delta})`;
}

function finishedDateLabel(value: string | undefined, locale: Locale): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
    month: 'short',
    day: 'numeric',
  }).format(date);
}

// ---------------------------------------------------------------------------
// Challenges for you
// ---------------------------------------------------------------------------

// Directed challenges other players sent you, from GET
// /api/correspondence/seeks/incoming: the same live rows the bell counts
// (persistence countIncomingChallenges / listChallengesForUser share one expiry
// filter). Each is a seek card with Accept (straight into the game) and
// Decline. The section shows only while one is waiting; a failed read hides it
// too, since an error line at the top of the page for a list that is usually
// empty says more than it knows.
export async function renderIncomingChallenges(
  host: HTMLElement,
  onCount?: (count: number) => void,
  options: IncomingChallengeOptions = {},
): Promise<void> {
  let challenges = options.challenges;
  if (!challenges) {
    const resp = await fetch('/api/correspondence/seeks/incoming').catch(() => null);
    const body = resp?.ok
      ? ((await resp.json().catch(() => null)) as { challenges?: IncomingChallenge[] } | null)
      : null;
    challenges = Array.isArray(body?.challenges) ? body.challenges : [];
  }
  if (options.isCurrent?.() === false) return;
  onCount?.(challenges.length);
  host.hidden = challenges.length === 0;
  if (challenges.length === 0) {
    host.replaceChildren();
    return;
  }
  const section = buildSection(t('correspondence.challengesForYou'), challenges.length);
  const count = section.querySelector<HTMLElement>('.correspondence-count');
  const grid = buildGrid('correspondence-incoming-grid');
  let left = challenges.length;
  // A declined or vanished challenge leaves the list without a refetch; the
  // last one takes the section with it.
  const remove = (card: HTMLElement): void => {
    if (!card.isConnected) return;
    card.remove();
    left -= 1;
    onCount?.(left);
    if (count) count.textContent = String(left);
    if (left === 0) {
      host.hidden = true;
      host.replaceChildren();
    }
  };
  for (const challenge of challenges) {
    grid.append(buildIncomingChallengeCard(challenge, remove, options));
  }
  host.replaceChildren(...section.childNodes, grid);
}

// Someone's challenge to you as a seek card: the challenger on top, the empty
// seat waiting for you at the bottom, the board from your side when the
// challenger picked theirs (random draws the first side), the side you would
// play in the meta and Accept and Decline under it. The card opens the
// challenge's own page.
export type IncomingChallengeOptions = {
  // Test seam for Accept's navigation (seek-accept.ts).
  navigate?: (url: string) => void;
  compact?: boolean;
  isCurrent?: () => boolean;
  // Already read by the caller (the homepage reads first, so it loads this
  // module only when a challenge is waiting).
  challenges?: IncomingChallenge[];
};

export function buildIncomingChallengeCard(
  challenge: IncomingChallenge,
  onRemove: (card: HTMLElement) => void,
  options: IncomingChallengeOptions = {},
): HTMLElement {
  const error = document.createElement('p');
  error.className = 'correspondence-row-error correspondence-seek-error';
  error.hidden = true;

  const actions = document.createElement('div');
  actions.className = 'correspondence-own-actions';
  let card: HTMLElement | null = null;
  const removeCard = (): void => {
    if (card) onRemove(card);
    void refreshNotifications();
  };
  const accept = buildSeekAcceptAction({
    className: 'correspondence-ghost is-accept',
    navigate: options.navigate,
    // Withdrawn, expired or already taken: it cannot be answered any more.
    onGone: removeCard,
    seek: challenge,
    signedIn: true,
    status: error,
    surface: 'correspondence',
    visibility: 'private',
  });
  const decline = document.createElement('button');
  decline.type = 'button';
  decline.className = 'correspondence-ghost is-quiet';
  decline.textContent = t('challenge.decline');
  decline.addEventListener('click', () => {
    decline.disabled = true;
    error.hidden = true;
    void fetch(`/api/correspondence/seeks/${encodeURIComponent(challenge.id)}/decline`, {
      method: 'POST',
    })
      .then((res) => {
        // 404: the challenger withdrew it or it lapsed; gone either way.
        if (res.ok || res.status === 404) {
          removeCard();
          return;
        }
        throw new Error(`decline ${res.status}`);
      })
      .catch(() => {
        decline.disabled = false;
        error.textContent = t('correspondence.couldNotDecline');
        error.hidden = false;
      });
  });
  actions.append(accept, decline);

  const details: string[] = [];
  const side = accepterColorLabel(challenge.gameSpecId, challenge.preferredColor);
  const remaining = challenge.expiresAt
    ? deadlineRemainingMs(challenge.expiresAt, Date.now())
    : null;
  if (remaining !== null && remaining > 0) {
    details.push(t('correspondence.expiresIn', { time: formatDayClock(remaining) }));
  }
  const challenger = displayLiveName(challenge.challengerName, t('games.anonymous'));
  if (options.compact) {
    card = document.createElement('article');
    card.className = 'landing-corr-challenge';
    card.dataset.seekId = challenge.id;
    const who = document.createElement('a');
    who.href = localizedHref(`/challenge/${encodeURIComponent(challenge.id)}`);
    who.textContent = t('correspondence.challengeFrom', {
      name: challenger,
      variant: variantDisplayLabel(challenge.gameSpecId),
    });
    const terms = document.createElement('span');
    terms.className = 'landing-corr-moves-meta';
    terms.textContent = [
      cadenceLabel(challenge.daysPerMove),
      challenge.rated ? t('games.rated') : t('games.casual'),
      ...(side ? [side] : []),
      ...details,
    ].join(' · ');
    card.append(
      who,
      terms,
      withCorrespondenceDeadlineNotice(actions, challenge.daysPerMove),
      error,
    );
    return card;
  }
  card = buildSeekCard(
    {
      creatorHandle: challenge.challengerHandle ?? null,
      creatorName: challenge.challengerName,
      daysPerMove: challenge.daysPerMove,
      gameSpecId: challenge.gameSpecId,
      id: challenge.id,
      rated: challenge.rated === true,
    },
    {
      // Accept and Decline take your seat, under the board; the deadline
      // warning goes under the terms.
      action: actions,
      ariaLabel: t('correspondence.challengeFrom', {
        name: challenger,
        variant: variantDisplayLabel(challenge.gameSpecId),
      }),
      color: challenge.preferredColor,
      colorLabel: side,
      details,
      href: `/challenge/${encodeURIComponent(challenge.id)}`,
      notice: buildCorrespondenceDeadlineNotice(challenge.daysPerMove),
      status: error,
    },
  );
  card.classList.add('is-incoming');
  return card;
}

// Your own seek as a seek card (seek-card.ts, the same card as Open seeks):
// Copy link and Cancel take the empty seat, and the meta line leads with who it
// is waiting for (a directed challenge links its recipient by handle,
// fail-closed).
export function buildOwnSeekCard(seek: OutgoingSeek, onChange: () => void): HTMLElement {
  const variant = variantDisplayLabel(seek.gameSpecId);
  let waiting: Node;
  let ariaLabel: string;
  if (seek.targetName) {
    const who = document.createElement('span');
    who.className = 'correspondence-own-target';
    appendWithNameNode(
      who,
      (token) => t('challenge.sentTo', { name: token }),
      playerNameEl(
        seek.targetHandle ? `@${seek.targetHandle}` : seek.targetName,
        profileTargetFor({ handle: seek.targetHandle }),
        'correspondence-own-target-name',
      ),
    );
    waiting = who;
    ariaLabel = `${variant}, ${who.textContent}`;
  } else {
    const label =
      seek.visibility === 'private'
        ? t('correspondence.linkChallenge')
        : t('correspondence.openSeek');
    waiting = document.createTextNode(label);
    ariaLabel = `${variant}, ${label}`;
  }
  const details: string[] = [];
  const remaining = seek.expiresAt ? deadlineRemainingMs(seek.expiresAt, Date.now()) : null;
  if (remaining !== null && remaining > 0) {
    details.push(t('correspondence.expiresIn', { time: formatDayClock(remaining) }));
  }

  const actions = document.createElement('div');
  actions.className = 'correspondence-own-actions';
  // A link challenge is useless without its link, and the creator may well have
  // lost the tab they copied it from.
  if (seek.challengeUrl) {
    const url = seek.challengeUrl;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'correspondence-ghost';
    copy.textContent = t('correspondence.copyLink');
    copy.addEventListener('click', () => {
      void navigator.clipboard
        ?.writeText(tagShareUrl(`${window.location.origin}${url}`, 'challenge'))
        .then(() => {
          copy.textContent = t('correspondence.linkCopied');
          window.setTimeout(() => {
            copy.textContent = t('correspondence.copyLink');
          }, 2000);
        })
        .catch(() => {});
    });
    actions.append(copy);
  }
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'correspondence-ghost is-quiet';
  cancel.textContent = seek.targetName ? t('challenge.withdraw') : t('correspondence.cancel');
  cancel.addEventListener('click', () => {
    cancel.disabled = true;
    void fetch(`/api/correspondence/seeks/${encodeURIComponent(seek.id)}`, { method: 'DELETE' })
      .then((res) => {
        if (!res.ok && res.status !== 404) throw new Error(`withdraw ${res.status}`);
        onChange();
      })
      .catch(() => {
        cancel.disabled = false;
      });
  });
  actions.append(cancel);
  return buildSeekCard(
    {
      creatorHandle: null,
      creatorName: t('live.you'),
      daysPerMove: seek.daysPerMove,
      gameSpecId: seek.gameSpecId,
      id: seek.id,
      rated: seek.rated === true,
    },
    {
      action: actions,
      ariaLabel,
      details,
      // "You" above the board with your disc, Copy link and Cancel in the
      // seat still to be filled below it, as on everyone else's view of it.
      color: seek.preferredColor,
      colorLabel: seekColorLabel(seek.gameSpecId, seek.preferredColor),
      // A link or directed challenge opens its /challenge page (where the share
      // link lives); a public seek has no page of its own.
      href: seek.challengeUrl,
      waiting,
    },
  );
}

function seekColorLabel(gameSpecId: string, color: SeekPreferredColor): string {
  if (color === 'first')
    return t('correspondence.playsColor', { color: firstMoverColorName(gameSpecId) });
  if (color === 'second')
    return t('correspondence.playsColor', { color: secondMoverColorName(gameSpecId) });
  return t('correspondence.eitherColor');
}

// ---------------------------------------------------------------------------
// Start tiles
// ---------------------------------------------------------------------------

// Two ways to start a game, each a small tile whose form opens in a dialog: as
// two full-width forms they filled the first screen and pushed your games below
// it (Brian, 2026-10-23).
export type Launcher = {
  tile: HTMLElement;
  /** The tile's own button; another surface may take it (and the dialog) out of the tile. */
  button: HTMLButtonElement;
  dialog: HTMLDialogElement;
  open: () => void;
  close: () => void;
};

/** The Post a seek tile and its dialog (the start form). The page's create
 *  card, and since 2026-12-02 the homepage play panel's Correspondence tab,
 *  which takes the button and dialog out of the tile: one flow on both. */
export function buildSeekLauncher(
  options: {
    onPosted?: (launcher: Launcher) => void;
    prefill?: StartFormPrefill | null;
    /** The analytics surface a post reports; the page's own by default. */
    surface?: CorrespondenceSeekSurface;
  } = {},
): Launcher {
  let launcher: Launcher | null = null;
  const startForm = buildStartForm(
    () => {
      if (launcher) options.onPosted?.(launcher);
    },
    options.prefill ?? null,
    { surface: options.surface },
  );
  const formHeading = startForm.querySelector('h2');
  if (formHeading) formHeading.textContent = t('correspondence.seekTileTitle');
  const formStatus = startForm.querySelector<HTMLElement>('.correspondence-form-status');
  launcher = buildLauncher({
    title: t('correspondence.seekTileTitle'),
    body: t('correspondence.seekTileBody'),
    buttonLabel: t('correspondence.seekTileButton'),
    panel: startForm,
    dialogClass: 'correspondence-dialog--setup',
    onOpen: () => {
      if (formStatus) formStatus.hidden = true;
    },
  });
  return launcher;
}

function buildLauncher(opts: {
  title: string;
  body: string;
  buttonLabel: string;
  panel: HTMLElement;
  photo?: boolean;
  disabled?: boolean;
  onOpen?: () => void;
  /** An extra class on the dialog, for a panel with its own layout. */
  dialogClass?: string;
}): Launcher {
  const tile = document.createElement('section');
  tile.className = 'correspondence-panel correspondence-launcher';
  if (opts.photo) tile.append(buildHostPhoto());
  const text = document.createElement('div');
  text.className = 'correspondence-launcher-text';
  const heading = document.createElement('h2');
  heading.textContent = opts.title;
  const body = document.createElement('p');
  body.className = 'correspondence-hint';
  body.textContent = opts.body;
  text.append(heading, body);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'correspondence-btn';
  button.textContent = opts.buttonLabel;
  button.disabled = opts.disabled === true;

  // The dialog lives inside the tile, so it goes when the page re-renders, and
  // closing it keeps the form's choices for the next open.
  const dialog = document.createElement('dialog');
  dialog.className = opts.dialogClass
    ? `correspondence-dialog ${opts.dialogClass}`
    : 'correspondence-dialog';
  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'correspondence-dialog-close';
  closeButton.setAttribute('aria-label', t('correspondence.dialogClose'));
  closeButton.textContent = '\u00d7';
  const close = (): void => {
    if (dialog.open) dialog.close();
  };
  closeButton.addEventListener('click', close);
  // The dialog has no padding of its own, so a click on it is a click on the backdrop.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) close();
  });
  dialog.append(closeButton, opts.panel);

  const open = (): void => {
    opts.onOpen?.();
    if (dialog.open) return;
    // showModal is missing in some test environments; an open dialog still shows the form.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  };
  button.addEventListener('click', open);
  tile.append(text, button, dialog);
  return { tile, button, dialog, open, close };
}

// The host tile says why it cannot start a game (caps, or you are the host)
// on the tile itself, with its button off, rather than inside the dialog.
export function buildHostLauncher(
  info: HostInfo,
  options: Pick<HostCardOptions, 'preselect'> = {},
): Launcher {
  const name = HOST_NAME;
  let body = t('correspondence.hostTileBody', { days: info.daysPerMove });
  if (info.isHost) body = t('correspondence.hostIsYou');
  else if (info.canPlay === false)
    body = hostRefusalText(info.reason ?? undefined, info, undefined);
  return buildLauncher({
    title: t('correspondence.hostPlay', { name }),
    body,
    buttonLabel: t('correspondence.hostTileButton'),
    panel: buildHostCard(info, { preselect: options.preselect }),
    photo: true,
    dialogClass: 'correspondence-dialog--setup',
    disabled: info.isHost === true || info.canPlay === false,
  });
}

// ---------------------------------------------------------------------------
// Signed out
// ---------------------------------------------------------------------------

// Built to sell correspondence: a hero (headline, pitch, Create an account /
// Sign in), then the two ways to start a game (post one for anyone, or play
// the host), the open seeks with Accept through sign-in, every correspondence
// game in play from the public current-games feed, then how it works. The post
// card comes before the host's: with the host card alone the page read as a
// place to play one person (2026-12-10).
function buildSignedOut(
  ctx: PageContext,
  seeksFeed: OpenSeeksFeed,
  inPlay: CurrentGame[],
  hostInfo: HostInfo | null,
  hostLink: HostDeepLink | null = null,
): HTMLElement {
  const shell = document.createElement('main');
  shell.className = 'correspondence-shell is-signed-out';
  shell.append(buildHero());
  const offers = document.createElement('div');
  offers.className = 'correspondence-offers';
  if (seeksFeed.status !== 'disabled') offers.append(buildAnyoneCard());
  if (hostInfo) {
    const card = buildHostCard(hostInfo, { preselect: hostLink?.gameSpecId });
    offers.append(card);
    if (hostLink) spotlightHostCard(card);
  }
  if (offers.firstChild) shell.append(offers);

  const seeks = seeksFeed.status === 'ok' ? othersSeeks(seeksFeed.seeks) : [];
  if (seeksFeed.status === 'disabled') {
    const soon = document.createElement('p');
    soon.className = 'correspondence-panel correspondence-quiet-panel';
    soon.textContent = t('lobby.corrComingSoon');
    shell.append(soon);
  } else if (seeks.length > 0) {
    const seekHost = document.createElement('section');
    seekHost.className = 'correspondence-section correspondence-showcase-seeks';
    renderOpenSeeks(ctx, seekHost, seeksFeed);
    shell.append(seekHost);
  }
  if (inPlay.length > 0) shell.append(buildInPlaySection(ctx, inPlay));
  shell.append(buildHowItWorks());
  return shell;
}

// The games the post card pictures: the family's best known, in shelf order.
const ANYONE_CARD_GAMES: readonly GameSpecId[] = ['xiangqi', 'jieqi', 'banqi', 'jungle'];

// Post a game for anyone, in the host card's shape so the two read as equals.
// The sign-in comes back to this page with the post dialog open (?new=1).
function buildAnyoneCard(): HTMLElement {
  const panel = document.createElement('section');
  panel.className = 'correspondence-panel correspondence-start correspondence-anyone';
  const markers = document.createElement('div');
  markers.className = 'correspondence-anyone-markers';
  markers.setAttribute('aria-hidden', 'true');
  markers.innerHTML = ANYONE_CARD_GAMES.map((id) => {
    const miniId = variantMiniIdForGameSpec(id);
    return miniId ? renderVariantMarker(miniId, { size: 26, label: '' }) : '';
  }).join('');
  const heading = document.createElement('h2');
  heading.textContent = t('correspondence.anyoneTitle');
  const body = document.createElement('p');
  body.className = 'correspondence-hint';
  body.textContent = t('correspondence.anyoneBody');
  const text = document.createElement('div');
  text.className = 'correspondence-host-text';
  text.append(heading, body);
  const intro = document.createElement('div');
  intro.className = 'correspondence-host-intro';
  intro.append(markers, text);

  const newSeekPath = localizedHref(`/correspondence?${CORRESPONDENCE_NEW_SEEK_PARAM}=1`);
  const signIn = document.createElement('a');
  signIn.className = 'correspondence-btn correspondence-host-signin';
  signIn.href = loginHrefWithReferrer(newSeekPath, currentLocale(), 'correspondence');
  signIn.textContent = t('correspondence.anyoneSignIn');
  signInOnThisPage(signIn, () => history.replaceState(history.state, '', newSeekPath));
  panel.append(intro, signIn);
  return panel;
}

function registerHref(): string {
  const params = new URLSearchParams({ tab: 'register', referrer: '/correspondence' });
  return localizedHref(`/account?${params.toString()}`);
}

export function buildAccountActions(): HTMLElement {
  const actions = document.createElement('div');
  actions.className = 'correspondence-signedout-actions';
  const register = document.createElement('a');
  register.className = 'correspondence-btn';
  register.href = registerHref();
  register.textContent = t('correspondence.register');
  const signIn = document.createElement('a');
  signIn.className = 'correspondence-ghost';
  signIn.href = loginHrefForCurrentPage();
  signIn.textContent = t('correspondence.signIn');
  // One email-code form signs in or creates the account, so both open it here.
  signInOnThisPage(register);
  signInOnThisPage(signIn);
  actions.append(register, signIn);
  return actions;
}

function variantFactText(labels: readonly string[]): string {
  const fact = variantFact(labels);
  return fact.kind === 'all'
    ? fact.text
    : t('correspondence.factVariantsMore', { list: fact.shown, count: fact.more });
}

// The signed-out header: a compact strip (headline, pitch and one fact line
// beside the two account buttons) so the games in play below it are the
// picture and start at the fold.
function buildHero(): HTMLElement {
  const hero = document.createElement('section');
  hero.className = 'correspondence-hero';

  const copy = document.createElement('div');
  copy.className = 'correspondence-hero-copy';
  const head = document.createElement('div');
  head.className = 'correspondence-hero-head';
  const eyebrow = document.createElement('p');
  eyebrow.className = 'correspondence-eyebrow';
  eyebrow.textContent = t('correspondence.heading');
  const title = document.createElement('h1');
  title.className = 'correspondence-hero-title';
  title.textContent = t('correspondence.heroTitle');
  head.append(eyebrow, title);
  const pitch = document.createElement('p');
  pitch.className = 'correspondence-hero-pitch';
  pitch.textContent = t('correspondence.heroPitch');
  const facts = document.createElement('p');
  facts.className = 'correspondence-hero-facts';
  facts.textContent = [
    t('correspondence.factDays', { list: DAYS_PER_MOVE_OPTIONS.join(' / ') }),
    variantFactText(variantFactSpecIds().map((specId) => variantDisplayLabel(specId))),
    t('correspondence.factReminders'),
  ].join(' · ');
  copy.append(head, pitch, facts);

  hero.append(copy, buildAccountActions());
  return hero;
}

function showcaseMatchup(game: CurrentGame): string {
  const [first, second] = game.players;
  return namesMatchupLabel(
    displayLiveName(first?.name, t('games.guest'), { ...first, gameSpecId: game.gameSpecId }),
    displayLiveName(second?.name, t('games.guest'), { ...second, gameSpecId: game.gameSpecId }),
  );
}

function buildInPlaySection(ctx: PageContext, games: CurrentGame[]): HTMLElement {
  const section = buildSection(t('correspondence.gamesInProgress'), games.length);
  section.classList.add('correspondence-showcase');
  const grid = buildGrid('correspondence-showcase-grid');
  for (const game of games) grid.append(buildShowcaseCard(ctx, game));
  section.append(grid);
  return section;
}

// A game in progress as the /games Playing now card, built from the same parts
// (current-games.ts seatOrder, buildSeatRow, cardMetaText, tickDeadlineClocks):
// the second mover's seat, the board edge to edge, the first mover's seat with
// the time left to move on whichever seat is to move, and one line with the
// variant and cadence.
function buildShowcaseCard(ctx: PageContext, game: CurrentGame): HTMLElement {
  const card = document.createElement('article');
  card.className = 'current-game-card is-slim correspondence-game-card';
  card.dataset.kind = 'correspondence';
  card.dataset.roomId = game.roomId;
  const open = document.createElement('a');
  open.className = 'current-game-open';
  open.href = game.url;
  open.setAttribute('aria-label', t('games.watchGame', { matchup: showcaseMatchup(game) }));

  const [top, bottom] = seatOrder(game);
  const clockEls: Record<string, HTMLElement> = {};
  const firstColor = payloadFirstColor(game.payload);
  const hasInk = variantSeatsHaveInk(game.gameSpecId);
  const ink = (seat: CurrentGamePlayer | null): string | null | false =>
    !hasInk ? false : seat ? seatInkForVariant(game.gameSpecId, seat.color, firstColor) : null;

  const host = document.createElement('div');
  host.className = 'current-game-board';
  const kind = inboxTileKind(game.gameSpecId, game);
  if (kind === 'fog') {
    host.append(buildFogTile(game.gameSpecId, t('games.inTheFog')));
  } else {
    host.append(buildPlaceholderTile(game.gameSpecId));
    if (kind === 'board' && game.payload) {
      void mountBoard(ctx, host, game.gameSpecId, game.roomId, game, game.payload);
    }
  }
  card.append(
    open,
    buildSeatRow(top, clockEls, ink(top), game.gameSpecId),
    host,
    buildSeatRow(bottom, clockEls, ink(bottom), game.gameSpecId),
  );
  stampSeatInkFamily(card, game.gameSpecId);

  const meta = document.createElement('p');
  meta.className = 'current-game-meta current-game-line';
  meta.textContent = cardMetaText(game);
  meta.title = meta.textContent;
  card.append(meta);

  const deadline = game.deadline;
  const tick = (now: number): void => {
    tickDeadlineClocks(clockEls, deadline, now);
    if (deadline) card.dataset.urgency = deadlineUrgency(deadline.dueAt, now);
  };
  tick(Date.now());
  ctx.tickers.push(tick);
  return card;
}

function buildHowItWorks(): HTMLElement {
  const section = document.createElement('section');
  section.className = 'correspondence-how';
  const heading = document.createElement('h2');
  heading.textContent = t('correspondence.howHeading');
  const list = document.createElement('ol');
  list.className = 'correspondence-steps';
  const steps: Array<[I18nKey, I18nKey]> = [
    ['correspondence.step1Title', 'correspondence.step1Body'],
    ['correspondence.step2Title', 'correspondence.step2Body'],
    ['correspondence.step3Title', 'correspondence.step3Body'],
  ];
  steps.forEach(([titleKey, bodyKey], index) => {
    const item = document.createElement('li');
    item.className = 'correspondence-step';
    const number = document.createElement('span');
    number.className = 'correspondence-step-number';
    number.setAttribute('aria-hidden', 'true');
    number.textContent = String(index + 1);
    const title = document.createElement('h3');
    title.textContent = t(titleKey);
    const body = document.createElement('p');
    body.textContent = t(bodyKey);
    item.append(number, title, body);
    list.append(item);
  });
  section.append(heading, list);
  return section;
}
