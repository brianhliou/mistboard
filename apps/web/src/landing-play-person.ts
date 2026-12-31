import { DARK_CHESS_SPEC_ID, XIANGQI_SPEC_ID } from '@mistboard/game/game-specs';
import {
  compactPaceLabel,
  DAYS_PER_MOVE_OPTIONS,
  DEFAULT_DAYS_PER_MOVE,
  TIME_CONTROLS,
} from '@mistboard/game/time-controls';
import { track } from './analytics.js';
import { type InlineAuthSource, loginHrefForCurrentPage } from './auth-redirect.js';
import {
  type StandInBot,
  type StandInControls,
  type StandInState,
  standInBusyLink,
  standInPlayLabel,
  standInText,
} from './bot-stand-in.js';
import {
  buildHostPhoto,
  type HostInfo,
  hostFullName,
  hostOfferedSpecIds,
} from './correspondence-host.js';
import {
  CORRESPONDENCE_NEW_SEEK_PARAM,
  type CorrespondenceGame,
  correspondenceRatedAvailable,
} from './correspondence-model.js';
import { correspondenceEnabled } from './feature-flags.js';
import { localizedBotName, variantDisplayLabel } from './game-display.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { type Locale, localizedHref } from './i18n/locale.js';
import { landingBotOffer } from './landing-bot-policy.js';
import {
  yourMoveGamesInOrder,
  yourMoveMeta,
  yourMoveOpponentLabel,
} from './landing-correspondence-moves.js';
import {
  buildPaceSliders,
  type CustomPace,
  normalizeStoredCustomPace,
  type PaceSliders,
} from './landing-pace-sliders.js';
import {
  daysPerMoveLabel,
  inviteFriendFromPlay,
  joinLobbyFromPlay,
  LANDING_TIME_PRESETS,
  type LandingGameSpecId,
  type LobbyCorrespondenceSeek,
  landingVariantSupportsPve,
  type OpenLobbyRequest,
  openComputerSetupDialog,
  type PlayableEngine,
  postCorrespondenceSeekFromPlay,
} from './landing-play.js';
import {
  button,
  CUSTOM_PACE_ID,
  compactLabel,
  formatClock,
  marker,
  type PaceFamily,
  type PersonMode,
  type PersonPace,
  paceKey,
  panelPersonPaces,
  personPaceIndex,
  readStored,
  type StoredPanel,
  stepper,
  writeStored,
} from './landing-play-panel-parts.js';
import { loadHostOffer } from './play-host-offer.js';
import { openPlayHost } from './play-host-open.js';
import { playerNameEl, profileTargetFor } from './profile-link.js';
import { isCorrespondenceRatedModeEnabled, isRatedModeEnabled } from './rated-flag.js';
import { buildCorrespondenceListDeadlineNotice, buildSeekAcceptAction } from './seek-accept.js';
import { xiangqiAppearanceChangedEvent } from './theme.js';
import { buildUiIcon } from './ui-icon.js';
import { variantTileMarker, variantTileName, variantTileRank } from './variant-tile.js';
import './landing-play-person.css';

// The homepage panel's Play a person tab (decided 2026-12-27): Live or
// Correspondence, the clock and Casual/Rated on one row; one game shown large on
// its opening board with the two ways to play it; the other games in a row
// below. A live search starts in place. Once nobody has come in 15 seconds, a
// casual xiangqi or jieqi search becomes a bot game (bot-stand-in.ts); any other
// offers other games to start while it keeps looking.

/** How many games the row shows before All opens the rest. */
export const PERSON_STRIP_GAMES = 8;
/** The most open games listed over the board; the rest are on /correspondence. */
const ROW_CAP = 3;

const LINE_KEYS: Partial<Record<string, I18nKey>> = {
  xiangqi: 'lobby.personLineXiangqi',
  jieqi: 'lobby.personLineJieqi',
  gomoku: 'lobby.personLineGomoku',
  jungle: 'lobby.personLineJungle',
  banqi: 'lobby.personLineBanqi',
  'ffq-banqi': 'lobby.personLineFfqBanqi',
  go: 'lobby.personLineGo',
  'three-kingdoms-banqi': 'lobby.personLineThreeKingdomsBanqi',
  'duck-xiangqi': 'lobby.personLineDuckXiangqi',
  'crazyhouse-xiangqi': 'lobby.personLineCrazyhouseXiangqi',
  'jungle-flip': 'lobby.personLineJungleFlip',
  'chinese-checkers': 'lobby.personLineChineseCheckers',
  'xiangqi-mahjong': 'lobby.personLineXiangqiMahjong',
};

export type OwnSeek = {
  gameSpecId: string;
  initialMs: number;
  incrementMs: number;
  rated: boolean;
};

export type PersonViewOptions = {
  locale: Locale;
  signedIn: boolean;
  stored: StoredPanel;
  /** Every game the tab can offer, in the site's order. */
  specs: () => LandingGameSpecId[];
  lastPlayed: string | null;
  engines: () => PlayableEngine[];
  /** The game's name, linked to its rules page once that page is live. */
  gameName: (gameSpecId: string, label: string) => HTMLElement;
  /** The bots the 15 s offer can seat for a game, easiest first. */
  botIds: (gameSpecId: string) => readonly string[];
  signInHere: (
    source: InlineAuthSource,
    fallbackHref: string,
    patch?: (state: StoredPanel) => void,
    then?: 'post-seek',
  ) => void;
  joinRequest: (request: OpenLobbyRequest, join: HTMLButtonElement) => void;
  /** A join is under way in a listed row, so the rows stay as drawn. */
  rowsHeld: () => boolean;
  /** The game to open on, when it is not the last played. */
  initialGame?: string;
  liveOffers: () => OpenLobbyRequest[];
  /** The panel hides this from the open games it lists: it is the viewer's own. */
  onOwnSeek: (seek: OwnSeek | null) => void;
  /** A search began, ended or moved on, so the other tab's line can follow. */
  onSearchChange: () => void;
};

export type PersonView = {
  el: HTMLElement;
  /** Draws the opening board; the tab is on screen from now on. */
  show(): void;
  setCorrespondence(seeks: readonly LobbyCorrespondenceSeek[], available: boolean): void;
  setYourMove(games: readonly CorrespondenceGame[]): void;
  /** Open games arrived or changed. */
  renderRows(): void;
  /** The rated switch changed: every control redraws. */
  render(): void;
  /** What the search is for, or null when none runs. */
  search(): { label: string; elapsed: string; standIn: string | null } | null;
  stopSearch(): void;
  /** The game shown large. */
  pickedGame(): string;
  /** Post an open game at the picks shown (after a sign-in asked for one). */
  postSeek(): void;
};

type Search = {
  cancel: () => Promise<void>;
  since: number;
  gameSpecId: LandingGameSpecId;
  clock: CustomPace;
  rated: boolean;
  /** Set once nobody has come for 15 seconds. */
  offers: { setTaking(kind: 'bot' | null): void } | null;
  /** The bot that sits down, or is offered, when nobody comes. */
  standIn: { state: StandInState; controls: StandInControls; bot: StandInBot } | null;
};

export function buildPersonView(options: PersonViewOptions): PersonView {
  const { locale, signedIn, stored } = options;
  let mode: PersonMode =
    stored.mode === 'rated' && signedIn && isRatedModeEnabled() ? 'rated' : 'casual';
  let view: PaceFamily =
    stored.personFamily === 'days' && correspondenceEnabled() ? 'days' : 'live';
  let correspondenceOn = correspondenceEnabled();
  let picked: string = options.initialGame ?? options.lastPlayed ?? XIANGQI_SPEC_ID;
  let livePick: string | undefined =
    typeof stored.personPace === 'string' ? stored.personPace : undefined;
  let days: number = DAYS_PER_MOVE_OPTIONS.includes(
    stored.personDays as (typeof DAYS_PER_MOVE_OPTIONS)[number],
  )
    ? stored.personDays!
    : DEFAULT_DAYS_PER_MOVE;
  // Custom's clock opens on the slowest preset, the step it sits beside.
  const slowest = TIME_CONTROLS.at(-1)!;
  let custom: CustomPace = normalizeStoredCustomPace(stored.personCustom) ?? {
    initialMs: slowest.initialMs,
    incrementMs: slowest.incrementMs,
  };
  let lastPreset: string | undefined;
  let expanded = false;
  let shown = false;
  let seeks: readonly LobbyCorrespondenceSeek[] = [];
  let yourMove: CorrespondenceGame[] = [];
  let search: Search | null = null;
  let host: HostInfo | null = null;

  const save = (): void =>
    writeStored((s) => {
      s.mode = mode;
      s.personFamily = view;
      if (livePick) s.personPace = livePick;
      else delete s.personPace;
      s.personDays = days;
      s.personCustom = custom;
      delete s.personPicks;
      delete s.people;
    });

  // Rated correspondence has a switch of its own; off, a days game is casual.
  const ratedOffered = (): boolean =>
    isRatedModeEnabled() && (view === 'live' || isCorrespondenceRatedModeEnabled());
  const modeNow = (): PersonMode => (ratedOffered() ? mode : 'casual');
  const pacesOf = (gameSpecId: LandingGameSpecId, as: PersonMode = modeNow()): PersonPace[] =>
    panelPersonPaces(gameSpecId, as).filter((pace) => pace.kind === view);
  const rank = (gameSpecId: string): number =>
    gameSpecId === options.lastPlayed ? -1 : variantTileRank(gameSpecId);
  const offered = (): LandingGameSpecId[] =>
    options
      .specs()
      .filter((gameSpecId) => pacesOf(gameSpecId).length > 0)
      .sort((a, b) => rank(a) - rank(b));
  /** The game shown large: the pick, or the first one this view offers. */
  const game = (): LandingGameSpecId => {
    // A search shows the game it is for, whatever was picked meanwhile.
    if (search && view === 'live') return search.gameSpecId;
    const list = offered();
    return list.find((id) => id === picked) ?? list[0] ?? (picked as LandingGameSpecId);
  };
  const paceIndex = (paces: readonly PersonPace[]): number =>
    personPaceIndex(paces, view, view === 'days' ? `${days}d` : livePick);
  const isCustom = (pace: PersonPace | undefined): boolean =>
    pace?.kind === 'live' && pace.id === CUSTOM_PACE_ID;
  const clockOf = (pace: PersonPace | undefined): CustomPace | null => {
    if (pace?.kind !== 'live') return null;
    if (pace.id === CUSTOM_PACE_ID) return custom;
    const preset = LANDING_TIME_PRESETS.find((p) => p.id === pace.id);
    return preset ? { initialMs: preset.initialMs, incrementMs: preset.incrementMs } : null;
  };

  // ── The frame ──
  const el = document.createElement('div');
  el.className = 'pp-view pp-view-person';
  el.setAttribute('role', 'tabpanel');
  const top = document.createElement('div');
  top.className = 'ppn-top';
  const families = document.createElement('span');
  families.className = 'ppn-switch';
  families.setAttribute('role', 'group');
  const liveBtn = button('ppn-switch-btn', t('lobby.panelPaceLive', {}, locale));
  liveBtn.dataset.family = 'live';
  const corrBtn = button('ppn-switch-btn', t('lobby.tabCorrespondence', {}, locale));
  corrBtn.dataset.family = 'days';
  const turnBadge = document.createElement('span');
  turnBadge.className = 'pp-badge';
  turnBadge.hidden = true;
  corrBtn.append(turnBadge);
  families.append(liveBtn, corrBtn);
  const terms = document.createElement('span');
  terms.className = 'ppn-terms';
  top.append(families, terms);

  const customSlot = document.createElement('div');
  customSlot.className = 'ppn-custom';
  customSlot.hidden = true;
  // The live search, while the Correspondence view is the one showing.
  const searchBar = document.createElement('div');
  searchBar.className = 'ppn-searchbar';
  searchBar.hidden = true;
  const searchBarText = document.createElement('span');
  const searchBarCancel = button('pp-act', t('setup.cancel', {}, locale));
  searchBarCancel.addEventListener('click', () => stopSearch());
  searchBar.append(searchBarText, searchBarCancel);
  const rows = document.createElement('div');
  rows.className = 'ppn-rows';
  rows.hidden = true;

  const main = document.createElement('div');
  main.className = 'ppn-main';
  const board = document.createElement('div');
  board.className = 'ppn-board';
  board.setAttribute('aria-hidden', 'true');
  const side = document.createElement('div');
  side.className = 'ppn-side';
  const body = document.createElement('div');
  body.className = 'ppn-body';
  // Outlives what is drawn above it: a start that withdraws the search reports
  // here after the offers it was pressed in are gone.
  const status = document.createElement('p');
  status.className = 'ppn-status';
  status.setAttribute('role', 'status');
  side.append(body, status);
  main.append(board, side);

  const strip = document.createElement('div');
  strip.className = 'ppn-strip';
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', t('setup.variant', {}, locale));
  el.append(top, customSlot, searchBar, rows, main, strip);

  // ── The opening board ──
  let boardDrawn: string | null = null;
  const boards = new Map<string, Promise<string | null>>();
  const drawBoard = (): void => {
    const gameSpecId = game();
    if (!shown || boardDrawn === gameSpecId) return;
    boardDrawn = gameSpecId;
    let svg = boards.get(gameSpecId);
    if (!svg) {
      svg = import('./start-position-board.js')
        .then((module) => module.renderStartPositionSvg(gameSpecId))
        .catch(() => null);
      boards.set(gameSpecId, svg);
    }
    void svg.then((markup) => {
      if (boardDrawn !== gameSpecId) return;
      board.innerHTML = markup ?? '';
      const drawn = board.querySelector('svg');
      if (!drawn) {
        // A game that deals its opening has no board to show: its marker.
        board.replaceChildren(variantTileMarker(gameSpecId, 96));
        return;
      }
      drawn.style.removeProperty('height');
      const box = drawn.viewBox?.baseVal;
      const ratio = box && box.width > 0 && box.height > 0 ? box.width / box.height : 0.9;
      board.style.setProperty('--ppn-ratio', String(ratio));
    });
  };
  const redrawBoard = (): void => {
    if (shown && !el.isConnected) {
      window.removeEventListener(xiangqiAppearanceChangedEvent, redrawBoard);
      return;
    }
    boards.clear();
    boardDrawn = null;
    drawBoard();
  };
  window.addEventListener(xiangqiAppearanceChangedEvent, redrawBoard);

  // ── Controls ──
  // A search is for the terms it began with, so changing them ends it.
  const changed = (): void => {
    status.replaceChildren();
    save();
    if (search && view === 'live') stopSearch();
    else render();
  };
  const setView = (next: PaceFamily): void => {
    if (view === next) return;
    view = next;
    status.replaceChildren();
    save();
    render();
  };
  liveBtn.addEventListener('click', () => setView('live'));
  corrBtn.addEventListener('click', () => setView('days'));

  const sliders: PaceSliders = buildPaceSliders({
    locale,
    initial: custom,
    onChange: () => {
      custom = sliders.pace();
      save();
      if (search) stopSearch();
      else renderTerms();
    },
    onBack: () => {
      livePick = lastPreset;
      changed();
      terms.querySelector<HTMLButtonElement>('.pp-step-btn')?.focus({ preventScroll: true });
    },
  });
  const customNote = document.createElement('p');
  customNote.className = 'ppn-custom-note';
  customSlot.append(sliders.element, customNote);

  const modeSelect = (): HTMLElement => {
    const wrap = document.createElement('span');
    wrap.className = 'ppn-mode';
    const select = document.createElement('select');
    select.setAttribute('aria-label', t('setup.gameType', {}, locale));
    for (const value of ['casual', 'rated'] as const) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent =
        value === 'casual' ? t('play.casual', {}, locale) : t('play.rated', {}, locale);
      option.disabled = value === 'rated' && pacesOf(game(), 'rated').length === 0;
      select.append(option);
    }
    select.value = modeNow();
    if (!signedIn) select.title = t('lobby.panelRatedSignIn', {}, locale);
    select.addEventListener('change', () => {
      if (select.value === 'rated' && !signedIn) {
        select.value = 'casual';
        options.signInHere('rated-toggle', loginHrefForCurrentPage(locale, 'rated-toggle'), (s) => {
          s.mode = 'rated';
          s.tab = 'person';
        });
        return;
      }
      mode = select.value === 'rated' ? 'rated' : 'casual';
      changed();
    });
    wrap.append(select);
    return wrap;
  };

  /** The switch says where the tab's count points: games waiting on you, or
   *  else the open ones listed there. */
  const renderSwitchCount = (): void => {
    const count = yourMove.length || seeks.filter((seek) => !seek.isMine).length;
    turnBadge.hidden = count === 0;
    turnBadge.textContent = count > 0 ? String(count) : '';
    turnBadge.title =
      count > 0 && yourMove.length === 0 ? t('lobby.panelOpenGames', {}, locale) : '';
  };

  const renderTerms = (): void => {
    for (const [btn, kind] of [
      [liveBtn, 'live'],
      [corrBtn, 'days'],
    ] as const) {
      btn.classList.toggle('is-active', view === kind);
      btn.setAttribute('aria-pressed', String(view === kind));
    }
    corrBtn.hidden = !correspondenceOn;
    renderSwitchCount();
    const paces = pacesOf(game());
    const pace = paces[paceIndex(paces)];
    const parts: HTMLElement[] = [];
    if (view === 'live' && paces.length > 0) {
      parts.push(
        stepper({
          className: 'ppn-pace',
          count: paces.length,
          index: paceIndex(paces),
          render: (i) => {
            const at = paces[i]!;
            if (at.kind !== 'live') return { text: '' };
            return {
              text: at.id === CUSTOM_PACE_ID ? t('setup.custom', {}, locale) : compactLabel(at.id),
            };
          },
          onChange: (i) => {
            livePick = paceKey(paces[i]!);
            // The stepper repaints itself; only what follows the pace redraws,
            // so the arrow keeps the focus.
            status.replaceChildren();
            save();
            if (search) stopSearch();
            else syncCustom();
          },
          prevLabel: t('lobby.panelFaster', {}, locale),
          nextLabel: t('lobby.panelSlower', {}, locale),
        }),
      );
    }
    // Posting a rated days game needs an account, so a visitor sees no choice.
    if (ratedOffered() && (view === 'live' || signedIn)) parts.push(modeSelect());
    if (view === 'days') {
      const link = document.createElement('a');
      link.className = 'ppn-your-games';
      link.href = localizedHref('/correspondence', locale);
      link.textContent = t('lobby.personYourGames', {}, locale);
      parts.push(link);
    }
    terms.replaceChildren(...parts);
    if (pace?.kind === 'live' && !isCustom(pace)) lastPreset = paceKey(pace);
    syncCustom();
  };
  const syncCustom = (): void => {
    const paces = pacesOf(game());
    const pace = paces[paceIndex(paces)];
    if (pace?.kind === 'live' && !isCustom(pace)) lastPreset = paceKey(pace);
    customSlot.hidden = !isCustom(pace);
    customNote.textContent =
      modeNow() === 'rated'
        ? t('lobby.panelRatedCustom', { speed: sliders.speedLabel() }, locale)
        : '';
    customNote.hidden = customNote.textContent === '';
  };

  // ── Open games, and yours ──
  const row = (parts: {
    gameSpecId: string;
    title: Node | string;
    meta: string;
    action: HTMLElement;
    kind: 'turn' | 'open' | 'yours';
  }): HTMLElement => {
    const line = document.createElement('div');
    line.className = `ppn-row is-${parts.kind}`;
    line.dataset.gameSpec = parts.gameSpecId;
    const text = document.createElement('span');
    text.className = 'pp-tile-text ppn-row-text';
    const title = document.createElement('strong');
    title.append(parts.title);
    const meta = document.createElement('span');
    meta.className = 'ppn-row-meta';
    meta.textContent = parts.meta;
    text.append(title, meta);
    line.append(marker(parts.gameSpecId, variantDisplayLabel(parts.gameSpecId, locale)), text);
    line.append(parts.action);
    return line;
  };
  const turnRow = (at: CorrespondenceGame): HTMLElement => {
    const open = document.createElement('a');
    open.className = 'pp-act ppn-row-act';
    open.href = localizedHref(at.url, locale);
    open.textContent = t('correspondence.yourMove', {}, locale);
    return row({
      gameSpecId: at.gameSpecId,
      title: yourMoveOpponentLabel(at, locale),
      meta: yourMoveMeta(at, Date.now(), locale),
      action: open,
      kind: 'turn',
    });
  };
  const termsLabel = (gameSpecId: string, pace: string, rated: boolean): string =>
    [
      variantDisplayLabel(gameSpecId, locale),
      pace,
      rated ? t('play.rated', {}, locale) : t('play.casual', {}, locale),
    ].join(' · ');
  const seekRow = (seek: LobbyCorrespondenceSeek): HTMLElement => {
    let action: HTMLElement;
    if (seek.isMine) {
      action = document.createElement('span');
      action.className = 'ppn-yours';
      action.textContent = t('lobby.panelYours', {}, locale);
    } else {
      action = buildSeekAcceptAction({
        className: 'pp-act pp-act-join ppn-row-act',
        label: t('play.join', {}, locale),
        locale,
        seek,
        signedIn,
        surface: 'home-panel',
      });
    }
    return row({
      gameSpecId: seek.gameSpecId,
      title: playerNameEl(
        seek.creatorName ?? t('lobby.panelAnonymous', {}, locale),
        profileTargetFor({ handle: seek.creatorHandle }),
        'ppn-row-who',
      ),
      meta: termsLabel(
        seek.gameSpecId,
        daysPerMoveLabel(seek.daysPerMove, locale),
        seek.rated === true,
      ),
      action,
      kind: seek.isMine ? 'yours' : 'open',
    });
  };

  let rowsDrawn = '';
  const renderRows = (): void => {
    if (options.rowsHeld()) return;
    const all: HTMLElement[] = [];
    let notice: HTMLElement | null = null;
    if (view === 'live') {
      // Your move leads here too, so it is seen without opening the other view.
      if (yourMove.length === 1) all.push(turnRow(yourMove[0]!));
      else if (yourMove.length > 1) {
        const see = button('pp-act ppn-row-act', t('lobby.personSeeGames', {}, locale));
        see.addEventListener('click', () => setView('days'));
        all.push(
          row({
            gameSpecId: yourMove[0]!.gameSpecId,
            title: t('lobby.personYourMoveIn', { count: yourMove.length }, locale),
            meta: yourMoveMeta(yourMove[0]!, Date.now(), locale),
            action: see,
            kind: 'turn',
          }),
        );
      }
      for (const request of options.liveOffers()) {
        const gameSpecId = request.gameSpecId ?? DARK_CHESS_SPEC_ID;
        const join = button('pp-act pp-act-join ppn-row-act', t('play.join', {}, locale));
        join.addEventListener('click', () => options.joinRequest(request, join));
        all.push(
          row({
            gameSpecId,
            title: t('lobby.panelPlayerWaiting', {}, locale),
            meta: termsLabel(gameSpecId, formatClock(request.timeControl), request.rated !== false),
            action: join,
            kind: 'open',
          }),
        );
      }
    } else {
      const theirs = seeks.filter((seek) => !seek.isMine);
      const mine = seeks.filter((seek) => seek.isMine);
      all.push(...yourMove.map(turnRow), ...theirs.map(seekRow), ...mine.map(seekRow));
      // Joining one starts a clock in days; say what a miss costs beside it.
      if (yourMove.length < ROW_CAP && theirs.length > 0)
        notice = buildCorrespondenceListDeadlineNotice(locale, 'ppn-deadline');
    }
    const visible = all.length > ROW_CAP + 1 ? all.slice(0, ROW_CAP) : all;
    const more: HTMLElement[] = [];
    if (visible.length < all.length) {
      const link = document.createElement('a');
      link.className = 'ppn-more';
      link.href = localizedHref('/correspondence', locale);
      link.textContent = t('lobby.panelMoreGames', { count: all.length - visible.length }, locale);
      more.push(link);
    }
    // The lobby is read every 3 s: rows that say the same stay put, so a button
    // under the pointer or being pressed is not swapped out.
    const next = document.createElement('div');
    next.append(...visible, ...more, ...(notice ? [notice] : []));
    if (next.innerHTML !== rowsDrawn) {
      rowsDrawn = next.innerHTML;
      rows.replaceChildren(...next.childNodes);
    }
    rows.hidden = all.length === 0;
    const empty = body.querySelector<HTMLElement>('.ppn-empty');
    if (empty) empty.hidden = seeks.some((seek) => !seek.isMine && seek.gameSpecId === game());
  };

  // ── The picked game ──
  const line = (className: string, text: string): HTMLElement => {
    const p = document.createElement('p');
    p.className = className;
    p.textContent = text;
    return p;
  };
  const invite = (
    act: HTMLButtonElement,
    setup: { gameSpecId: LandingGameSpecId; rated: boolean } & (
      | { clock: CustomPace }
      | { daysPerMove: number }
    ),
  ): void => {
    status.replaceChildren();
    void inviteFriendFromPlay(
      act,
      status,
      'clock' in setup
        ? {
            gameSpecId: setup.gameSpecId,
            rated: setup.rated,
            timeControl: setup.clock,
            preferredColor: 'random',
          }
        : {
            gameSpecId: setup.gameSpecId,
            rated: setup.rated,
            daysPerMove: setup.daysPerMove,
            preferredColor: 'random',
          },
      locale,
      () => {
        render();
        options.signInHere('correspondence', loginHrefForCurrentPage(locale, 'correspondence'));
      },
    );
  };
  const renderPick = (): void => {
    const gameSpecId = game();
    const label = variantDisplayLabel(gameSpecId, locale);
    const paces = pacesOf(gameSpecId);
    const heading = document.createElement('h2');
    heading.className = 'ppn-title';
    heading.append(options.gameName(gameSpecId, label));
    const lineKey = LINE_KEYS[gameSpecId];
    const sub = line(
      view === 'days' ? 'ppn-sub is-days' : 'ppn-sub',
      view === 'days'
        ? t('lobby.personCorrLine', {}, locale)
        : options.lastPlayed === gameSpecId
          ? t('lobby.personLastPlayed', {}, locale)
          : lineKey
            ? t(lineKey, {}, locale)
            : '',
    );
    const actions = document.createElement('div');
    actions.className = 'ppn-actions';
    const friend = button('ppn-btn is-outlined', t('lobby.panelInviteFriend', {}, locale));
    if (view === 'live') {
      const find = button('ppn-btn is-filled ppn-find', t('lobby.personFind', {}, locale));
      find.addEventListener('click', () => startSearch(find));
      friend.addEventListener('click', () => {
        const now = pacesOf(game());
        const clock = clockOf(now[paceIndex(now)]);
        if (clock) invite(friend, { gameSpecId, rated: modeNow() === 'rated', clock });
      });
      actions.append(find, friend);
      body.replaceChildren(
        heading,
        sub,
        actions,
        line('ppn-note', t('lobby.personInviteNote', {}, locale)),
      );
      return;
    }
    const chips = document.createElement('div');
    chips.className = 'ppn-days';
    chips.setAttribute('role', 'radiogroup');
    chips.setAttribute('aria-label', t('setup.daysPerMove', {}, locale));
    const at = paces[paceIndex(paces)];
    for (const pace of paces) {
      if (pace.kind !== 'days') continue;
      const chip = button(
        'ppn-day',
        pace.days === 1
          ? t('setup.oneDay', {}, locale)
          : t('setup.days', { count: pace.days }, locale),
      );
      chip.dataset.days = String(pace.days);
      chip.setAttribute('role', 'radio');
      const on = at?.kind === 'days' && at.days === pace.days;
      chip.classList.toggle('is-active', on);
      chip.setAttribute('aria-checked', String(on));
      chip.addEventListener('click', () => {
        days = pace.days;
        save();
        status.replaceChildren();
        for (const other of chips.querySelectorAll<HTMLElement>('.ppn-day')) {
          other.classList.toggle('is-active', other === chip);
          other.setAttribute('aria-checked', String(other === chip));
        }
      });
      chips.append(chip);
    }
    const post = button('ppn-btn is-filled ppn-post', t('lobby.personPost', {}, locale));
    post.addEventListener('click', () => {
      if (signedIn) {
        postSeek();
        return;
      }
      options.signInHere(
        'correspondence',
        localizedHref(`/correspondence?${CORRESPONDENCE_NEW_SEEK_PARAM}=1`, locale),
        undefined,
        'post-seek',
      );
    });
    friend.addEventListener('click', () =>
      invite(friend, { gameSpecId, rated: modeNow() === 'rated', daysPerMove: days }),
    );
    actions.append(post, friend);
    const empty = line(
      'ppn-note ppn-empty',
      t('lobby.personNoOpenGames', { variant: label }, locale),
    );
    body.replaceChildren(heading, sub, chips, actions, empty);
  };
  const postSeek = (): void => {
    const post = body.querySelector<HTMLButtonElement>('.ppn-post');
    if (!post || post.disabled) return;
    const gameSpecId = game();
    status.replaceChildren();
    void postCorrespondenceSeekFromPlay(
      post,
      status,
      days,
      gameSpecId,
      modeNow() === 'rated' &&
        correspondenceRatedAvailable(gameSpecId, isCorrespondenceRatedModeEnabled()),
      locale,
    );
  };

  // ── The search ──
  const elapsed = (since: number): string => {
    const seconds = Math.max(0, Math.floor((Date.now() - since) / 1_000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  let ticker: number | undefined;
  /** What the stand-in bot is about to do; its offer is a row of its own. */
  const standInLine = (): string | null =>
    search?.standIn && search.standIn.state.kind !== 'offer'
      ? standInText(search.standIn.state, search.standIn.bot, locale)
      : null;
  const searchLine = (): string => {
    if (!search) return '';
    const standIn = standInLine();
    if (standIn) return standIn;
    const time = elapsed(search.since);
    return search.offers
      ? t('lobby.personSearchNobody', { time }, locale)
      : t('lobby.personSearchTime', { time }, locale);
  };
  const tick = (): void => {
    if (!search || !el.isConnected) {
      window.clearInterval(ticker);
      return;
    }
    const sub = body.querySelector<HTMLElement>('.ppn-search-line');
    if (sub) sub.textContent = searchLine();
    paintSearchBar();
    options.onSearchChange();
  };
  const searchSummary = (): ReturnType<PersonView['search']> =>
    search
      ? {
          label: `${variantDisplayLabel(search.gameSpecId, locale)} · ${compactPaceLabel(
            search.clock.initialMs,
            search.clock.incrementMs,
          )}`,
          elapsed: elapsed(search.since),
          standIn: standInLine(),
        }
      : null;
  const paintSearchBar = (): void => {
    const at = view === 'days' ? searchSummary() : null;
    searchBar.hidden = at === null;
    searchBarText.textContent = at
      ? [t('lobby.personSearching', {}, locale), at.label, at.standIn ?? at.elapsed].join(' · ')
      : '';
  };
  /** Puts the waiting screen away; the seek itself is already withdrawn. */
  const endSearch = (): void => {
    if (!search) return;
    search = null;
    window.clearInterval(ticker);
    options.onOwnSeek(null);
    render();
    options.onSearchChange();
  };
  const stopSearch = (): void => {
    void search?.cancel();
    endSearch();
  };
  const startSearch = (find: HTMLButtonElement): void => {
    const gameSpecId = game();
    const paces = pacesOf(gameSpecId);
    const clock = clockOf(paces[paceIndex(paces)]);
    if (!clock) return;
    const rated = modeNow() === 'rated';
    status.replaceChildren();
    options.onOwnSeek({ gameSpecId, ...clock, rated });
    // A casual seeker can be offered the computer; a rated one asked for a
    // rated game, which a bot never is.
    const bots = rated || !landingVariantSupportsPve(gameSpecId) ? [] : options.botIds(gameSpecId);
    const policyBot = landingBotOffer(gameSpecId)?.botId;
    const botId = bots.find((id) => id === policyBot) ?? bots[0];
    // The join writes its own waiting text; the screen below says it instead.
    const silent = document.createElement('p');
    const mine: Search = {
      cancel: async () => {},
      since: Date.now(),
      gameSpecId,
      clock,
      rated,
      offers: null,
      standIn: null,
    };
    // Set before the join, which draws its first state before it returns.
    search = mine;
    mine.cancel = joinLobbyFromPlay(
      find,
      { gameSpecId, rated, timeControl: clock, preferredColor: 'random' },
      silent,
      locale,
      undefined,
      {
        startSource: 'panel-person',
        standIn: {
          draw: (state, controls, bot) => {
            if (search !== mine) return;
            const was = mine.standIn?.state.kind;
            mine.standIn = { state, controls, bot };
            // Only the words change with the second, so the buttons stay put.
            if (was === state.kind || !was) tick();
            else {
              if (view === 'live') renderSearch();
              paintSearchBar();
              options.onSearchChange();
            }
          },
        },
        // Any other game this page starts withdraws the seek.
        onWithdrawn: () => {
          if (search === mine) endSearch();
        },
        // The search is over: take its ticket off the server too, or the
        // player could still be matched into a game they are not waiting for.
        onError: (message) => {
          void mine.cancel();
          if (search !== mine) return;
          endSearch();
          status.textContent = message;
        },
        onNobodyYet: (wait) => {
          if (search !== mine) return;
          mine.offers = wait;
          if (view === 'live') renderSearch();
          options.onSearchChange();
          track('lobby_wait_offers_shown', { gameSpecId, rated, host: hostRowFor(gameSpecId) });
        },
        ...(botId ? { botFallback: { botId, gameSpecId, preferredColor: 'random' as const } } : {}),
      },
    );
    // Asked for now, so the offers are whole when they show.
    void loadHostOffer().then((info) => {
      host = info;
      if (search === mine && mine.offers && view === 'live') renderSearch();
    });
    window.clearInterval(ticker);
    ticker = window.setInterval(tick, 1_000);
    render();
    options.onSearchChange();
    body.querySelector<HTMLButtonElement>('.ppn-cancel')?.focus({ preventScroll: true });
  };

  /** Whether the host can be offered here: on, open to this player, not them. */
  const hostRowFor = (gameSpecId: string): boolean =>
    host !== null &&
    host.isHost !== true &&
    host.canPlay !== false &&
    hostOfferedSpecIds(host, [gameSpecId]).length > 0;

  const renderSearch = (): void => {
    if (!search) return;
    const current = search;
    const head = document.createElement('div');
    head.className = 'ppn-search-head';
    const heading = document.createElement('h2');
    heading.className = 'ppn-title ppn-search-title';
    const dot = document.createElement('span');
    dot.className = 'ppn-dot';
    dot.setAttribute('aria-hidden', 'true');
    heading.append(dot, t('lobby.personSearching', {}, locale));
    const cancel = button('ppn-cancel', t('setup.cancel', {}, locale));
    cancel.addEventListener('click', () => {
      stopSearch();
      body.querySelector<HTMLButtonElement>('.ppn-find')?.focus({ preventScroll: true });
    });
    head.append(heading, cancel);
    const hadFocus =
      body.contains(document.activeElement) &&
      document.activeElement?.matches('.ppn-cancel, .ppn-stand-in');
    const said = line('ppn-sub ppn-search-line', searchLine());
    const parts: HTMLElement[] = [head, said];
    const standIn = current.standIn;
    if (standIn) {
      said.id = 'ppn-search-line';
      cancel.setAttribute('aria-describedby', said.id);
      // A countdown read out every second is noise; each other state is said once.
      said.setAttribute('role', standIn.state.kind === 'countdown' ? 'timer' : 'status');
    }
    if (standIn?.state.kind === 'countdown') {
      const keep = button('ppn-btn is-outlined ppn-stand-in', t('lobby.standInKeep', {}, locale));
      keep.addEventListener('click', () => standIn.controls.keepWaiting());
      parts.push(keep);
    } else if (standIn?.state.kind === 'busy') {
      parts.push(standInBusyLink(standIn.state.url, 'ppn-btn is-outlined ppn-stand-in', locale));
    }
    if (current.offers) {
      const wait = current.offers;
      const offer = (
        kind: 'host' | 'computer' | 'stand-in' | 'invite',
        icon: Node,
        title: string,
        sub: string,
        label: string,
        take: (act: HTMLButtonElement) => void,
      ): HTMLElement => {
        const item = document.createElement('div');
        item.className = 'ppn-wait';
        item.dataset.offer = kind;
        const art = document.createElement('span');
        art.className = 'ppn-wait-icon';
        art.setAttribute('aria-hidden', 'true');
        art.append(icon);
        const text = document.createElement('span');
        text.className = 'ppn-wait-text';
        const name = document.createElement('strong');
        name.textContent = title;
        const small = document.createElement('span');
        small.textContent = sub;
        text.append(name, small);
        const act = button('pp-act ppn-wait-act', label);
        act.setAttribute('aria-label', title);
        act.addEventListener('click', () => {
          track('lobby_wait_offer_taken', {
            offer: kind,
            gameSpecId: current.gameSpecId,
            waitMs: Date.now() - current.since,
          });
          // Only a game the computer window starts counts the seek as one a
          // bot took; the search runs on until that game exists.
          wait.setTaking(kind === 'computer' ? 'bot' : null);
          take(act);
        });
        item.append(art, text, act);
        return item;
      };
      const offers: HTMLElement[] = [];
      if (host && hostRowFor(current.gameSpecId)) {
        const info = host;
        offers.push(
          offer(
            'host',
            buildHostPhoto(44, 'ppn-wait-photo'),
            t('correspondence.hostPlay', { name: hostFullName(info) }, locale),
            t('lobby.personWaitHostSub', { days: info.daysPerMove }, locale),
            t('lobby.panelPlay', {}, locale),
            () =>
              void openPlayHost({
                from: 'live-wait',
                locale,
                info,
                gameSpecId: current.gameSpecId,
              }),
          ),
        );
      }
      if (standIn?.state.kind === 'offer') {
        const { bot, controls } = standIn;
        offers.push(
          offer(
            'stand-in',
            variantTileMarker(current.gameSpecId, 34),
            standInPlayLabel(bot, current.rated, locale),
            localizedBotName(bot.name, locale),
            t('lobby.panelPlay', {}, locale),
            () => controls.playNow(),
          ),
        );
      } else if (
        landingVariantSupportsPve(current.gameSpecId) &&
        standIn?.state.kind !== 'starting' &&
        standIn?.state.kind !== 'busy'
      )
        offers.push(
          offer(
            'computer',
            variantTileMarker(current.gameSpecId, 34),
            t('lobby.panelTabComputer', {}, locale),
            t('lobby.personWaitComputerSub', {}, locale),
            t('lobby.panelPlay', {}, locale),
            () => openComputerSetupDialog(options.engines(), locale, current.gameSpecId),
          ),
        );
      offers.push(
        offer(
          'invite',
          buildUiIcon('invite-link'),
          t('lobby.panelInviteFriend', {}, locale),
          t('lobby.personWaitInviteSub', {}, locale),
          t('lobby.personWaitInvite', {}, locale),
          (act) =>
            invite(act, {
              gameSpecId: current.gameSpecId,
              rated: current.rated,
              clock: current.clock,
            }),
        ),
      );
      const list = document.createElement('div');
      list.className = 'ppn-waits';
      list.append(...offers);
      parts.push(list);
    }
    body.replaceChildren(...parts);
    if (hadFocus) cancel.focus({ preventScroll: true });
  };

  // ── The row of games ──
  const tile = (content: Node[], label: string): HTMLButtonElement => {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'ppn-game';
    const name = document.createElement('span');
    name.className = 'ppn-game-name';
    name.textContent = label;
    cell.append(...content, name);
    return cell;
  };
  const renderStrip = (): void => {
    const list = offered();
    const current = game();
    let visible = list;
    const folds = list.length > PERSON_STRIP_GAMES + 1;
    if (folds && !expanded) {
      visible = list.slice(0, PERSON_STRIP_GAMES);
      // A game picked from the full list stays in the row once it folds.
      if (!visible.includes(current)) visible = [...visible.slice(0, -1), current];
    }
    const cells = visible.map((gameSpecId) => {
      const cell = tile([variantTileMarker(gameSpecId, 28)], variantTileName(gameSpecId, locale));
      cell.dataset.gameSpec = gameSpecId;
      const on = gameSpecId === current;
      cell.classList.toggle('is-active', on);
      cell.setAttribute('aria-pressed', String(on));
      cell.addEventListener('click', () => {
        if (game() === gameSpecId) return;
        picked = gameSpecId;
        status.replaceChildren();
        render();
        strip
          .querySelector<HTMLButtonElement>(`[data-game-spec="${gameSpecId}"]`)
          ?.focus({ preventScroll: true });
      });
      return cell;
    });
    if (folds) {
      const glyph = document.createElement('span');
      glyph.className = 'ppn-game-glyph';
      glyph.setAttribute('aria-hidden', 'true');
      glyph.textContent = expanded ? '⌃' : '···';
      const toggle = tile(
        [glyph],
        expanded
          ? t('lobby.personFewer', {}, locale)
          : t('lobby.personAll', { count: list.length }, locale),
      );
      toggle.classList.add('ppn-all');
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.addEventListener('click', () => {
        expanded = !expanded;
        renderStrip();
        strip.querySelector<HTMLButtonElement>('.ppn-all')?.focus({ preventScroll: true });
      });
      cells.push(toggle);
    }
    strip.classList.toggle('is-open', folds && expanded);
    strip.style.setProperty('--ppn-cells', String(cells.length));
    strip.replaceChildren(...cells);
  };

  const render = (): void => {
    const waiting = search !== null && view === 'live';
    el.classList.toggle('is-searching', waiting);
    renderTerms();
    if (waiting) {
      customSlot.hidden = true;
      renderSearch();
    } else renderPick();
    paintSearchBar();
    strip.hidden = waiting;
    if (!waiting) renderStrip();
    drawBoard();
    renderRows();
  };
  render();

  return {
    el,
    show: () => {
      shown = true;
      drawBoard();
    },
    setCorrespondence: (next, available) => {
      seeks = next;
      if (correspondenceOn !== available) {
        correspondenceOn = available;
        if (!available) view = 'live';
        render();
        return;
      }
      renderSwitchCount();
      renderRows();
    },
    setYourMove: (games) => {
      yourMove = yourMoveGamesInOrder(games);
      renderTerms();
      renderRows();
    },
    renderRows,
    render: () => {
      if (readStored().mode === 'rated' && signedIn && isRatedModeEnabled() && !search)
        mode = 'rated';
      if (!isRatedModeEnabled()) mode = 'casual';
      if (!search) render();
      else renderTerms();
    },
    search: searchSummary,
    stopSearch,
    pickedGame: () => game(),
    postSeek,
  };
}
