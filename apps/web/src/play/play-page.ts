import './play-page.css';
import { PLAY_PAGES, type PlayPage } from '@mistboard/game/play-pages';
import { defaultEngineTimeControl } from '@mistboard/game/time-controls';
import { isLocalizedAnalysisVariant } from '../analysis-catalog.js';
import { track } from '../analytics.js';
import { registerHrefForCurrentPage } from '../auth-redirect.js';
import { createBotGame, isBotGameInProgressError } from '../bot-play.js';
import { localizedBotName, variantDisplayLabel } from '../game-display.js';
import { rememberGameStartSource } from '../game-start-source.js';
import { t } from '../i18n/catalog.js';
import { currentLocale, type Locale, localizedHref } from '../i18n/locale.js';
import type { LandingBotRung } from '../landing-bot-policy.js';
import { rememberPveEngine } from '../pve-memory.js';
import { playPageRoomId, roomIdFromPath } from '../room-url.js';
import {
  isLikelySignedIn,
  resolvedViewerHandle,
  resolvedViewerName,
  signedInResolvedEvent,
} from '../signed-in-state.js';
import { buildHomeFooter, buildNav } from '../site-shell.js';
import { isVariantMarkerId, renderVariantMarker } from '../variant-markers.js';
import type {
  PageRoomHandle,
  PageRoomStatus,
  TenantPageRoom,
} from '../variant-tenant/deferred-room.js';
import { webVariantTenantForSpecId } from '../variant-tenant/registry.js';
import { openingFrame, otherSeat, type Pace, type PlayOpening } from './opening-frame.js';
import { loadPlayCopy, loadPlayOpening } from './play-assets.js';
import { firstLadder, rungIndex, rungTarget, servedLadder, startingRung } from './play-bots.js';
import { type PlayCopy, taglineFor } from './play-copy.js';
import { buildPlayInvite } from './play-invite.js';
import { askedLevel } from './play-links.js';
import { PLAY_ROUTE_CLASS, playDestination } from './play-parts.js';
import { playPageIsOn, playPageTakesFriends } from './play-switch.js';

// /play/<game>: the game itself, on the board, from the first paint. There is
// one play surface on Mistboard and this is it: the board, the clocks and the
// moves are the live room's own client, given an opening position until the
// visitor's first touch opens a room on the server. The page adds a heading, a
// level, and the words below the board.
//
// Two games open their room at its own address instead, from a Start button
// under a picture of the table (PlayPage.start === 'button'): Mahjong has no
// board to show before the deal, and Fog Chess runs on the older chess client,
// which cannot be mounted inside a page.

/** Where everything the page builds hangs. */
type PlayPageParts = {
  main: HTMLElement;
  /** The live room mounts here. */
  table: HTMLDivElement;
};

export async function mountPlayPage(root: HTMLElement, page: PlayPage): Promise<void> {
  const locale = currentLocale();
  const tenant = webVariantTenantForSpecId(page.gameSpecId);
  if (!playPageIsOn(page.gameSpecId)) {
    const { table } = showPage(root, page, (await loadPlayCopy(page))[locale], locale);
    const panel = buildPanel(page, table, locale, NO_GAME);
    panel.show('off');
    table.append(panel.el);
    return;
  }
  if (page.start === 'button') {
    const [copy, { playPosterSvg }] = await Promise.all([
      loadPlayCopy(page),
      import('./play-poster.js'),
    ]);
    const parts = showPage(root, page, copy[locale], locale);
    startFromButton(page, playPosterSvg(page), parts, locale);
    return;
  }
  if (!tenant?.loadLiveRoomClient) throw new Error(`No live client for ${page.gameSpecId}`);
  const [copy, opening, bootstrap] = await Promise.all([
    loadPlayCopy(page),
    loadPlayOpening(page),
    tenant.loadLiveRoomClient(),
  ]);
  const parts = showPage(root, page, copy[locale], locale);
  startOnBoard(page, opening, parts, bootstrap, locale);
}

function showPage(
  root: HTMLElement,
  page: PlayPage,
  copy: PlayCopy,
  locale: Locale,
): PlayPageParts {
  const parts = buildPlayPage(page, copy, locale);
  document.title = copy.title;
  root.className = PLAY_ROUTE_CLASS;
  root.replaceChildren(buildNav(locale), parts.main, buildHomeFooter(locale));
  return parts;
}

/** The page around the board: everything but the live room itself. */
function buildPlayPage(page: PlayPage, copy: PlayCopy, locale: Locale): PlayPageParts {
  const main = document.createElement('div');
  main.className = 'play-page';
  const table = document.createElement('div');
  table.className = 'play-page__table';
  table.dataset.heading = copy.h1;
  table.dataset.tagline = copy.tagline;
  main.append(table, buildAbout(page, copy, locale));
  return { main, table };
}

/** The game on the page's own board. */
function startOnBoard(
  page: PlayPage,
  opening: PlayOpening,
  { table }: PlayPageParts,
  bootstrap: (page?: TenantPageRoom) => unknown,
  locale: Locale,
): void {
  const { gameSpecId } = page;
  const pace = defaultEngineTimeControl(gameSpecId);
  const paceMs: Pace = { initialMs: pace.initialMs, incrementMs: pace.incrementMs };
  let asked = askedLevel(window.location);
  let ladder = firstLadder(gameSpecId);
  let rung = startingRung(gameSpecId, ladder, asked);
  let botOpens = false;
  let handle: PageRoomHandle | null = null;
  const room = playPageRoomId(window.location);
  let openRoomId = room;
  const frame = () => {
    const viewer = { handle: resolvedViewerHandle(), name: resolvedViewerName() };
    const known =
      viewer.handle && viewer.name ? (viewer as { handle: string; name: string }) : null;
    return openingFrame(gameSpecId, opening, ladder[rung]!, paceMs, known);
  };
  const seatBot = (at: number): void => {
    rung = at;
    handle?.setOpening(frame());
  };
  // Who is visiting is known a moment after the board: their seat takes the name.
  window.addEventListener(signedInResolvedEvent, () => {
    if (resolvedViewerName() && !handle?.started()) handle?.setOpening(frame());
  });

  const panel = buildPanel(page, table, locale, {
    ladder,
    rung,
    onLevel: (at) => {
      asked = null;
      seatBot(at);
    },
    onBotOpens: () => {
      botOpens = true;
      handle?.open();
    },
    onStart: () => handle?.open(),
  });
  if (room) panel.show('playing');

  bootstrap({
    root: table,
    room,
    opening: frame(),
    openRoom: async () => {
      panel.show('opening');
      const url = await createGame(page, ladder[rung]!, paceMs, {
        ...(botOpens ? { preferredColor: otherSeat(opening) as 'black' | 'white' | 'blue' } : {}),
      });
      const id = roomIdFromPath(new URL(url, window.location.origin).pathname);
      if (!id) throw new Error('play_page_room_missing');
      return id;
    },
    onReady: (ready) => {
      handle = ready;
      // The panel lives in the room's left rail, which bootstrap just built.
      table.querySelector('[data-page-panel]')?.replaceChildren(panel.el);
    },
    onRoomOpen: (id) => {
      openRoomId = id;
      panel.show('playing');
    },
    onOpenFailed: (error) => {
      botOpens = false;
      // The one-game-at-a-time ask explains itself; anything else says so here.
      panel.show(isBotGameInProgressError(error) ? 'waiting' : 'failed');
    },
    onStatus: (status, ownMoves) => {
      if (status === 'playing' && ownMoves > 0) keepRoomInAddress(openRoomId);
      panel.status(status);
    },
  });

  // Leaving with a room open and nothing played in it: give the room back, or
  // the next game would be refused for this empty one.
  window.addEventListener('pagehide', () => handle?.abandonUntouched());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && handle?.started() && !playPageRoomId(window.location)) {
      window.location.reload();
    }
  });

  // The levels this server can seat now, once the board is up.
  if (!room) {
    void servedLadder(gameSpecId).then((served) => {
      if (!served || handle?.started()) return;
      const current = ladder[rung];
      ladder = served;
      const same = ladder.findIndex(
        (entry) => entry.botId === current?.botId && entry.engineId === current?.engineId,
      );
      // A level only the server knows about (the ones with a net) can be the
      // one the link asked for.
      const wanted = rungIndex(gameSpecId, ladder, asked);
      if (wanted >= 0) seatBot(wanted);
      else if (same >= 0) rung = same;
      else seatBot(startingRung(gameSpecId, ladder));
      panel.setLadder(ladder, rung);
    });
  }
}

/** The game behind a picture and a Start button: it opens at its own address. */
function startFromButton(
  page: PlayPage,
  poster: string,
  { table }: PlayPageParts,
  locale: Locale,
): void {
  const pace = defaultEngineTimeControl(page.gameSpecId);
  const paceMs: Pace = { initialMs: pace.initialMs, incrementMs: pace.incrementMs };
  const ladder = firstLadder(page.gameSpecId);
  let rung = startingRung(page.gameSpecId, ladder, askedLevel(window.location));
  const start = (): void => {
    panel.show('opening');
    createGame(page, ladder[rung]!, paceMs)
      .then((url) => window.location.assign(url))
      .catch((error: unknown) =>
        panel.show(isBotGameInProgressError(error) ? 'waiting' : 'failed'),
      );
  };
  const panel = buildPanel(page, table, locale, {
    ladder,
    rung,
    onLevel: (at) => {
      rung = at;
    },
    onBotOpens: start,
    onStart: start,
  });
  table.classList.add('play-page__table--poster');
  const picture = document.createElement('button');
  picture.type = 'button';
  picture.className = 'play-poster';
  picture.setAttribute('aria-label', t('play.page.start', {}, locale));
  picture.innerHTML = poster;
  picture.addEventListener('click', start);
  table.append(panel.el, picture);
}

async function createGame(
  page: PlayPage,
  bot: LandingBotRung,
  timeControl: Pace,
  options: { preferredColor?: 'black' | 'white' | 'blue' } = {},
): Promise<string> {
  const { gameSpecId } = page;
  const url = await createBotGame({ ...rungTarget(bot), gameSpecId, timeControl, ...options });
  const chosen = bot.engineId ?? bot.botId;
  if (chosen) rememberPveEngine(gameSpecId, chosen);
  rememberGameStartSource('play-page');
  return url;
}

/** Once a move is played a reload must come back to this game, not a new one. */
function keepRoomInAddress(room: string | null): void {
  if (!room || playPageRoomId(window.location) === room) return;
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('room', room);
  window.history.replaceState(window.history.state, '', url);
}

// ── The panel beside the board ──────────────────────────────────────────────

type PanelState = 'waiting' | 'opening' | 'playing' | 'failed' | 'off';

/** What the visitor's first touch is, in this game's own word. */
function startNote(page: PlayPage) {
  if (page.start === 'deal') return 'play.page.tapToDeal';
  if (page.start === 'button') return 'play.page.ready';
  switch (page.gameSpecId) {
    case 'banqi':
    case 'jungle-flip':
    case 'three-kingdoms-banqi':
      return 'play.page.flipToStart';
    case 'go':
      return 'play.page.stoneToStart';
    default:
      return 'play.page.moveToStart';
  }
}

type PanelOptions = {
  ladder: readonly LandingBotRung[];
  rung: number;
  onLevel(at: number): void;
  onBotOpens(): void;
  onStart(): void;
};

const NO_GAME: PanelOptions = {
  ladder: [],
  rung: 0,
  onLevel() {},
  onBotOpens() {},
  onStart() {},
};

type Panel = {
  el: HTMLElement;
  show(state: PanelState): void;
  status(status: PageRoomStatus): void;
  setLadder(ladder: readonly LandingBotRung[], rung: number): void;
};

function buildPanel(
  page: PlayPage,
  table: HTMLElement,
  locale: Locale,
  options: PanelOptions,
): Panel {
  const el = document.createElement('div');
  el.className = 'play-panel';
  const head = document.createElement('header');
  head.className = 'play-panel__head';
  const h1 = document.createElement('h1');
  h1.textContent = table.dataset.heading ?? '';
  const tagline = document.createElement('p');
  const setTagline = (): void => {
    tagline.textContent = taglineFor(table.dataset.tagline ?? '', isLikelySignedIn());
  };
  setTagline();
  window.addEventListener(signedInResolvedEvent, setTagline);
  head.append(h1, tagline);

  const setup = document.createElement('div');
  setup.className = 'play-panel__setup';
  const level = document.createElement('label');
  level.className = 'play-panel__level';
  const levelLabel = document.createElement('span');
  levelLabel.textContent = t('play.page.computer', {}, locale);
  const select = document.createElement('select');
  const fill = (ladder: readonly LandingBotRung[], rung: number): void => {
    select.replaceChildren(
      ...ladder.map((entry, index) => {
        const option = document.createElement('option');
        option.value = String(index);
        option.textContent = localizedBotName(entry.name, locale);
        // The attribute, not only the property: the baked page carries it too.
        if (index === rung) option.setAttribute('selected', '');
        return option;
      }),
    );
    select.value = String(rung);
    level.hidden = ladder.length < 2;
  };
  fill(options.ladder, options.rung);
  select.addEventListener('change', () => options.onLevel(Number(select.value)));
  level.append(levelLabel, select);

  // With the opening on the board a move starts the game, and the button is
  // only for sitting on the other side.
  const onBoard = page.start === 'board';
  const start = document.createElement('button');
  start.type = 'button';
  start.className = onBoard ? 'play-panel__second' : 'play-panel__start';
  const startLabel = t(onBoard ? 'play.page.computerFirst' : 'play.page.start', {}, locale);
  start.textContent = startLabel;
  start.addEventListener('click', onBoard ? options.onBotOpens : options.onStart);
  const note = document.createElement('p');
  note.className = 'play-panel__note';
  note.setAttribute('role', 'status');
  const noteText = t(startNote(page), {}, locale);
  note.textContent = noteText;
  setup.append(note, level, start);

  // Not while a game against the computer is on: the setup above is put away
  // then too, and nothing here should walk out of that game.
  const invite = document.createElement('div');
  invite.className = 'play-panel__invite';
  invite.hidden = true;
  const offerInvite = (offered: boolean, again = false): void => {
    if (offered === !invite.hidden && !again) return;
    invite.hidden = !offered;
    invite.replaceChildren(...(offered ? [buildPlayInvite(page, locale)] : []));
  };
  // Back from the friend room, the browser can restore this page as it was
  // left, with the button still pressed.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted && !invite.hidden) offerInvite(true, true);
  });

  const links = document.createElement('p');
  links.className = 'play-panel__links';
  const howTo = document.createElement('a');
  howTo.href = '#how-to-play';
  howTo.textContent = t('play.page.howTo', {}, locale);
  links.append(howTo);

  const after = buildAfterGame(page, locale);
  after.hidden = true;
  el.append(head, setup, invite, links, after);

  const show = (state: PanelState): void => {
    // On the room, not the panel: play-page.css also hides what a room that is
    // not open yet has no use for.
    table.dataset.state = state;
    setup.hidden = state === 'playing';
    select.disabled = state === 'opening';
    start.disabled = state === 'opening';
    start.textContent =
      state === 'opening' && !onBoard ? t('play.page.starting', {}, locale) : startLabel;
    start.hidden = state === 'off';
    offerInvite(
      (state === 'waiting' || state === 'failed') && playPageTakesFriends(page.gameSpecId),
    );
    note.textContent =
      state === 'failed' || state === 'off' ? t(`play.page.${state}`, {}, locale) : noteText;
  };
  show('waiting');
  return {
    el,
    show,
    status: (status) => {
      after.hidden = status !== 'finished';
      offerInvite(status !== 'playing' && playPageTakesFriends(page.gameSpecId));
      if (status === 'finished') track('play_page_finished', { slug: page.slug });
    },
    setLadder: fill,
  };
}

/** What a finished game leads to. The room's own panel already offers a
 *  rematch, the next level and the review. */
function buildAfterGame(page: PlayPage, locale: Locale): HTMLElement {
  const box = document.createElement('nav');
  box.className = 'play-panel__after';
  const title = document.createElement('p');
  title.className = 'play-panel__after-title';
  title.textContent = t('play.page.nextTitle', {}, locale);
  box.append(title);
  const variant = variantDisplayLabel(page.gameSpecId, locale);
  box.append(
    ...accountLink(page, 'after', locale),
    ...puzzlesLink(page, 'after', locale),
    destination(page, 'after', locale, {
      cta: 'person',
      href: `/?play=lobby&gameSpecId=${page.gameSpecId}`,
      text: t('play.page.person', {}, locale),
      sub: t('play.page.personSub', { variant }, locale),
    }),
    destination(page, 'after', locale, {
      cta: 'games',
      href: '/play',
      text: t('play.page.otherGames', {}, locale),
      sub: t('play.page.otherGamesSub', { count: PLAY_PAGES.length }, locale),
    }),
  );
  return box;
}

// ── Where the page leads ────────────────────────────────────────────────────

type Destination = { cta: string; href: string; text: string; sub: string };

/** A link out of the page, counted: which one, and from where on the page. */
function destination(
  page: PlayPage,
  from: 'after' | 'below',
  locale: Locale,
  { cta, href, text, sub }: Destination,
): HTMLAnchorElement {
  const a = playDestination(href, text, sub, locale);
  a.addEventListener('click', () => track('play_page_link', { slug: page.slug, cta, from }));
  return a;
}

/** What an account adds, for a visitor without one. */
function accountLink(page: PlayPage, from: 'after' | 'below', locale: Locale) {
  if (isLikelySignedIn()) return [];
  const sub = NO_ANALYSIS.has(page.gameSpecId)
    ? 'play.page.accountPlainSub'
    : 'play.page.accountSub';
  const link = destination(page, from, locale, {
    cta: 'account',
    href: '/register',
    text: t('play.page.account', {}, locale),
    sub: t(sub, {}, locale),
  });
  // Read at the click: by then the address names the game to come back to.
  link.addEventListener('click', () => {
    link.href = registerHrefForCurrentPage(locale);
  });
  return [link];
}

function puzzlesLink(page: PlayPage, from: 'after' | 'below', locale: Locale) {
  if (page.gameSpecId !== 'xiangqi' && page.gameSpecId !== 'jieqi') return [];
  return [
    destination(page, from, locale, {
      cta: 'puzzles',
      href: '/puzzles',
      text: t('play.page.puzzles', {}, locale),
      sub: t('play.page.puzzlesSub', {}, locale),
    }),
  ];
}

/** Under the text: what else the site has for a player of this game. */
function buildFurther(page: PlayPage, locale: Locale): HTMLElement {
  const nav = document.createElement('nav');
  nav.className = 'play-further';
  const h2 = document.createElement('h2');
  h2.textContent = t('play.page.furtherTitle', {}, locale);
  const row = document.createElement('div');
  row.className = 'play-further__row';
  row.append(...puzzlesLink(page, 'below', locale));
  if (isLocalizedAnalysisVariant(page.gameSpecId)) {
    row.append(
      destination(page, 'below', locale, {
        cta: 'analysis',
        href: `/analysis/${page.gameSpecId}`,
        text: t('play.page.analysisBoard', {}, locale),
        sub: t('play.page.analysisBoardSub', {}, locale),
      }),
    );
  }
  row.append(
    destination(page, 'below', locale, {
      cta: 'studies',
      href: '/study',
      text: t('play.page.studies', {}, locale),
      sub: t('play.page.studiesSub', {}, locale),
    }),
    ...accountLink(page, 'below', locale),
  );
  nav.append(h2, row);
  return nav;
}

// ── Below the board ─────────────────────────────────────────────────────────

function buildAbout(page: PlayPage, copy: PlayCopy, locale: Locale): HTMLElement {
  const about = document.createElement('article');
  about.className = 'play-about';
  const words = document.createElement('div');
  words.className = 'play-about__text';
  copy.sections.forEach((section, index) => {
    const block = document.createElement('section');
    if (index === 0) block.id = 'how-to-play';
    const h2 = document.createElement('h2');
    h2.textContent = section.heading;
    block.append(h2);
    for (const text of section.body ?? []) block.append(paragraph(text));
    if (section.list) {
      const list = document.createElement('ul');
      list.append(
        ...section.list.map((text) => {
          const item = document.createElement('li');
          item.textContent = text;
          return item;
        }),
      );
      block.append(list);
    }
    if (index === 0) {
      const rules = document.createElement('a');
      rules.className = 'play-about__rules';
      rules.href = localizedHref(`/rules/${page.rulesSlug}`, locale);
      rules.textContent = t(
        'play.page.fullRules',
        { variant: variantDisplayLabel(page.gameSpecId, locale) },
        locale,
      );
      block.append(rules);
    }
    words.append(block);
  });

  const faq = document.createElement('section');
  const faqTitle = document.createElement('h2');
  faqTitle.textContent = t('play.page.questions', {}, locale);
  faq.append(faqTitle);
  for (const { q, a } of [...copy.faq, ...sharedQuestions(page, locale)]) {
    const h3 = document.createElement('h3');
    h3.textContent = q;
    faq.append(h3, paragraph(a));
  }
  words.append(faq);
  about.append(words, buildFurther(page, locale), buildOtherGames(page, locale));
  return about;
}

/** Games whose finished games have no engine analysis to ask for. */
const NO_ANALYSIS: ReadonlySet<string> = new Set(['dark-xiangqi', 'xiangqi-mahjong']);

/** The two questions every game's page answers the same way. */
export function sharedQuestions(page: PlayPage, locale: Locale): PlayCopy['faq'] {
  const variant = variantDisplayLabel(page.gameSpecId, locale);
  return [
    {
      q: t('play.page.accountQ', {}, locale),
      a: t(
        NO_ANALYSIS.has(page.gameSpecId) ? 'play.page.accountPlainA' : 'play.page.accountA',
        {},
        locale,
      ),
    },
    {
      q: t('play.page.friendQ', {}, locale),
      a: t('play.page.friendA', { variant }, locale),
    },
  ];
}

function paragraph(text: string): HTMLParagraphElement {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
}

function buildOtherGames(page: PlayPage, locale: Locale): HTMLElement {
  const section = document.createElement('section');
  section.className = 'play-others';
  const h2 = document.createElement('h2');
  h2.textContent = t('play.page.otherGames', {}, locale);
  const list = document.createElement('ul');
  for (const other of PLAY_PAGES) {
    if (other.slug === page.slug) continue;
    const item = document.createElement('li');
    const a = document.createElement('a');
    a.href = localizedHref(`/play/${other.slug}`, locale);
    const name = variantDisplayLabel(other.gameSpecId, locale);
    a.textContent = name;
    if (isVariantMarkerId(other.gameSpecId)) {
      a.insertAdjacentHTML(
        'afterbegin',
        renderVariantMarker(other.gameSpecId, { size: 22, label: '' }),
      );
    }
    item.append(a);
    list.append(item);
  }
  section.append(h2, list);
  return section;
}
