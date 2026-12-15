// The profile's Games tab (#1383): the row of counts, each one a filter, the
// list with every game's final board (#682), and "More games". Lichess's
// layout: the board at the left, then how the game was played, who played it,
// how it ended and how it opened.
//
// buildProfileGamePanelRow draws one game on its own, for the "latest game" on
// the Activity tab. The plain one-line row (buildProfileGameRow) stays for the
// bot, engine, correspondence and favorites lists.
import './profile-games-panel.css';
import {
  formatXiangqiMoves,
  type GameSpecId,
  hasOwnKey,
  maybeGameSpecForId,
  officialCorrespondenceDays,
  type XiangqiMove,
} from '@mistboard/game';
import {
  botNameForGame,
  displayParticipantName,
  type FeaturedGame,
  type GameParticipant,
  localizedBotName,
  MISTY_BOT_ID,
  matchupSeats,
  participantForColor,
  seatBotId,
  sourceLabel,
} from './game-display.js';
import { timeControlLabelForGame } from './game-meta.js';
import { type I18nKey, t } from './i18n/catalog.js';
import { currentLocale, LOCALE_META, type Locale } from './i18n/locale.js';
import { buildProfileGameBoard } from './profile-game-board.js';
import {
  hasProfileGamesFilter,
  NO_PROFILE_GAMES_FILTER,
  type ProfileGameCounts,
  type ProfileGamesFilter,
  type ProfileGamesShow,
  type ProfileGamesVariant,
  profileGamesApiParams,
  profileGamesFilterFromSearch,
  profileUrlWithFilter,
  sameProfileGamesFilter,
} from './profile-games-tools.js';
import {
  participantNameDecoration,
  participantProfileTarget,
  playerNameEl,
  seatNameEl,
} from './profile-link.js';
import { attachBotCard } from './profile-summary-card.js';
import { profileGameHref, profileGameSpecLabel, profileGameUnavailableTag } from './profile-ui.js';
import { formatDateTime, timeAgo } from './relative-time.js';
import { buildUiIcon } from './ui-icon.js';
import { renderVariantMarker } from './variant-markers.js';
import { variantMiniIdForRawVariant } from './variants.js';
import { currentXiangqiNotationStyle, xiangqiNotationChangedEvent } from './xiangqi-notation.js';

export const PROFILE_GAMES_PAGE = 15;

// How a game ended ------------------------------------------------------------

type Outcome = 'won' | 'lost' | 'drew' | 'none';
type Ending = Partial<Record<Outcome, I18nKey>>;

// One sentence per way a game can end and who it went to. A missing cell falls
// back to the plain outcome ("Won"), never to a guess: `draw` in particular
// means an agreement in some games and a move cap or a full board in others.
const ENDINGS: Readonly<Record<string, Ending>> = {
  checkmate: { won: 'profile.endWonCheckmate', lost: 'profile.endLostCheckmate' },
  timeout: {
    won: 'profile.endWonTimeout',
    lost: 'profile.endLostTimeout',
    drew: 'profile.endDrewTimeout',
  },
  resignation: { won: 'profile.endWonResignation', lost: 'profile.endLostResignation' },
  stalemate: {
    won: 'profile.endWonNoMoves',
    lost: 'profile.endLostNoMoves',
    drew: 'profile.endDrewNoMoves',
  },
  'no-legal-moves': {
    won: 'profile.endWonNoMoves',
    lost: 'profile.endLostNoMoves',
    drew: 'profile.endDrewNoMoves',
  },
  points: {
    won: 'profile.endWonPoints',
    lost: 'profile.endLostPoints',
    drew: 'profile.endDrewPoints',
  },
  repetition: {
    won: 'profile.endWonRepetition',
    lost: 'profile.endLostRepetition',
    drew: 'profile.endDrewRepetition',
  },
  abandoned: {
    won: 'profile.endWonAbandonment',
    lost: 'profile.endLostAbandonment',
    drew: 'profile.endDrewAbandonment',
    none: 'profile.endAbandoned',
  },
  abandonment: {
    won: 'profile.endWonAbandonment',
    lost: 'profile.endLostAbandonment',
    drew: 'profile.endDrewAbandonment',
    none: 'profile.endAbandoned',
  },
  'dead-position': {
    won: 'profile.endWonDeadPosition',
    lost: 'profile.endLostDeadPosition',
    drew: 'profile.endDrewDeadPosition',
  },
  'progress-clock': {
    won: 'profile.endWonMoveLimit',
    lost: 'profile.endLostMoveLimit',
    drew: 'profile.endDrewMoveLimit',
  },
  // `chasing` is perpetual CHECK on this site; the chase has its own name.
  chasing: {
    won: 'profile.endWonPerpetualCheck',
    lost: 'profile.endLostPerpetualCheck',
    drew: 'profile.endDrewPerpetualCheck',
  },
  'perpetual-chase': {
    won: 'profile.endWonPerpetualChase',
    lost: 'profile.endLostPerpetualChase',
    drew: 'profile.endDrewPerpetualChase',
  },
  'home-deadline': { won: 'profile.endWonHomeDeadline', lost: 'profile.endLostHomeDeadline' },
  // Two old Jungle names kept by finished games.
  'den-entered': { won: 'profile.endWonDen', lost: 'profile.endLostDen' },
  'pieces-captured': { won: 'profile.endWonCapturedAll', lost: 'profile.endLostCapturedAll' },
  'engine-failure': {
    won: 'profile.endWonEngineFailure',
    lost: 'profile.endLostEngineFailure',
    drew: 'profile.endEngineFailure',
    none: 'profile.endEngineFailure',
  },
  'worker-aborted': { drew: 'profile.endEngineStopped', none: 'profile.endEngineStopped' },
  'server-restarted': { drew: 'profile.endServerRestart', none: 'profile.endServerRestart' },
  truncated: { drew: 'profile.endMoveCap', none: 'profile.endNotFinished' },
};

const CAPTURED_KING: Ending = { won: 'profile.endWonKing', lost: 'profile.endLostKing' };
const CAPTURED_GENERAL: Ending = {
  won: 'profile.endWonGeneral',
  lost: 'profile.endLostGeneral',
};

// `race` is whatever that game races for.
const RACES: Partial<Record<GameSpecId, Ending>> = {
  gomoku: { won: 'profile.endWonFive', lost: 'profile.endLostFive' },
  jungle: { won: 'profile.endWonDen', lost: 'profile.endLostDen' },
  'jungle-flip': { won: 'profile.endWonDen', lost: 'profile.endLostDen' },
  'chinese-checkers': { won: 'profile.endWonHome', lost: 'profile.endLostHome' },
};

const PLAIN_OUTCOME: Readonly<Record<Outcome, I18nKey>> = {
  won: 'profile.endWon',
  lost: 'profile.endLost',
  drew: 'profile.endDrew',
  none: 'profile.endNoResult',
};

function drawEnding(game: FeaturedGame): Ending {
  // Only a game between two live seats can be agreed; an imported or
  // engine-only `draw` is just the recorded score.
  if (game.variant === 'mahjong') return { drew: 'profile.endDrewWall' };
  if (game.variant === 'xiangqi-mahjong') return { drew: 'profile.endDrewPoints' };
  const family = maybeGameSpecForId(game.variant)?.family;
  const agreed =
    (game.mode === 'pvp' || game.mode === 'pve') && (family === 'xiangqi' || family === 'jungle');
  return agreed ? { drew: 'profile.endDrewAgreement' } : {};
}

function endingFor(game: FeaturedGame): Ending {
  const spec = maybeGameSpecForId(game.variant);
  switch (game.termination) {
    case 'draw':
      return drawEnding(game);
    case 'race':
      return (spec && RACES[spec.id]) ?? {};
    case 'king-captured':
    case 'general-captured':
      // Both names have been used by both families, so the piece comes from the
      // game played. An id with no spec is a retired chess variant.
      return spec && spec.family !== 'chess' ? CAPTURED_GENERAL : CAPTURED_KING;
    case 'points':
      if (spec?.id === 'ffq-banqi')
        return {
          won: 'profile.endWonHp',
          lost: 'profile.endLostHp',
          drew: 'profile.endDrewHp',
        };
      break;
  }
  return hasOwnKey(ENDINGS, game.termination) ? ENDINGS[game.termination] : {};
}

function outcomeOf(game: FeaturedGame): Outcome {
  if (game.result === 'draw') return 'drew';
  if (!game.playerColor || !game.result?.endsWith('-wins')) return 'none';
  return game.result === `${game.playerColor}-wins` ? 'won' : 'lost';
}

/** How the game ended for the profile's player, as one sentence. */
export function profileGameEnding(
  game: FeaturedGame,
  locale: Locale = currentLocale(),
): { text: string; outcome: Outcome } {
  const outcome = outcomeOf(game);
  return { text: t(endingFor(game)[outcome] ?? PLAIN_OUTCOME[outcome], {}, locale), outcome };
}

// One row ---------------------------------------------------------------------

/** "3+2", "2 days a move", or "No clock". */
export function profileGamePace(game: FeaturedGame, locale: Locale = currentLocale()): string {
  const days = officialCorrespondenceDays(game.initialMs, game.incrementMs);
  if (days === 1) return t('profile.oneDayAMove', {}, locale);
  if (days) return t('profile.daysAMove', { count: days }, locale);
  const label = timeControlLabelForGame(game);
  if (!label || label === t('watch.untimed')) return t('profile.noClock', {}, locale);
  return label.replace(/(\d)\s*\+\s*(\d)/, '$1+$2');
}

/** Rated or Casual; a game that could be neither says where it came from. */
function stakesLabel(game: FeaturedGame, locale: Locale): string {
  if (game.mode === 'eve' || game.mode === 'imported' || game.mode === 'manual')
    return sourceLabel(game.mode);
  return t(isRated(game) ? 'play.rated' : 'play.casual', {}, locale);
}

// Only a game between people can be rated: some old games against bots carry
// the column's default `true`.
function isRated(game: FeaturedGame): boolean {
  return game.mode === 'pvp' && game.rated !== false;
}

function span(className: string, text = ''): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

function ratingEl(game: FeaturedGame, participant: GameParticipant | null): HTMLElement | null {
  const before = participant?.ratingBefore;
  if (!isRated(game) || typeof before !== 'number') return null;
  const el = span('pgame-rating', String(Math.round(before)));
  const after = participant?.ratingAfter;
  const change = typeof after === 'number' ? Math.round(after) - Math.round(before) : 0;
  if (change !== 0) {
    el.append(
      ' ',
      span(
        change > 0 ? 'pgame-up' : 'pgame-down',
        change > 0 ? `+${change}` : `−${Math.abs(change)}`,
      ),
    );
  }
  return el;
}

/** A seat's name in a list across games: the row's title already names the game,
 *  so Misty stays "Misty Level 4" here, as in the activity list. */
function listSeatName(game: FeaturedGame, color: GameParticipant['color'], locale: Locale): string {
  const participant = participantForColor(game, color);
  const name = participant?.displayName;
  if (participant?.subjectType === 'bot' && name) {
    const botId = seatBotId(name, { botId: participant.subjectId, isEngine: true });
    if (botId?.startsWith(MISTY_BOT_ID)) {
      return localizedBotName(botNameForGame(botId, name, null), locale);
    }
  }
  return displayParticipantName(game, color, locale);
}

function playerEl(
  game: FeaturedGame,
  color: GameParticipant['color'],
  locale: Locale,
  linked: boolean,
): HTMLElement {
  const participant = participantForColor(game, color);
  const name = listSeatName(game, color, locale);
  const el = document.createElement('div');
  el.className = 'pgame-player';
  const nameEl = linked
    ? playerNameEl(name, participantProfileTarget(participant), 'pgame-name')
    : seatNameEl(name, participantNameDecoration(participant), 'pgame-name');
  if (linked && participant?.subjectType === 'bot' && participant.subjectId) {
    attachBotCard(nameEl, participant.subjectId);
  }
  el.append(nameEl);
  const rating = ratingEl(game, participant);
  if (rating) el.append(rating);
  return el;
}

/** The seats in reading order: the profile's player, then everyone else. */
function seatOrder(game: FeaturedGame): GameParticipant['color'][] {
  // Four named seats (Mahjong) are all opponents but one.
  const seated = game.participants ?? [];
  const seats = seated.length > 2 ? seated.map((seat) => seat.color) : matchupSeats(game);
  const own = game.playerColor;
  if (!own || !seats.includes(own)) return [...seats];
  return [own, ...seats.filter((seat) => seat !== own)];
}

function markerEl(game: FeaturedGame, className: string, size: number): HTMLElement | null {
  const id = variantMiniIdForRawVariant(game.variant);
  if (!id) return null;
  const el = span(className);
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = renderVariantMarker(id, { size });
  return el;
}

const OPENING_NAME: Readonly<Record<string, I18nKey>> = {
  'central-cannon': 'profile.openingCentralCannon',
  'elephant-opening': 'profile.openingElephant',
  'horse-opening': 'profile.openingHorse',
  'pawn-opening': 'profile.openingPawn',
};

// The opening moves follow the viewer's notation setting, which they can change
// while the list is on screen. One listener for the page relabels whatever rows
// are in the document, so a discarded row keeps nothing alive.
const openingMoves = new WeakMap<HTMLElement, readonly XiangqiMove[]>();
let listeningForNotation = false;

function writeOpeningMoves(el: HTMLElement, moves: readonly XiangqiMove[]): void {
  const labels = formatXiangqiMoves(moves, currentXiangqiNotationStyle());
  const text: string[] = [];
  for (let ply = 0; ply < labels.length; ply += 2) {
    text.push([`${ply / 2 + 1}.`, ...labels.slice(ply, ply + 2)].join(' '));
  }
  el.textContent = text.join(' ');
}

function openingMovesEl(moves: readonly XiangqiMove[]): HTMLElement {
  const el = span('pgame-opening-moves');
  openingMoves.set(el, moves);
  writeOpeningMoves(el, moves);
  if (!listeningForNotation) {
    listeningForNotation = true;
    window.addEventListener(xiangqiNotationChangedEvent, () => {
      for (const shown of document.querySelectorAll<HTMLElement>('.pgame-opening-moves')) {
        const its = openingMoves.get(shown);
        if (its) writeOpeningMoves(shown, its);
      }
    });
  }
  return el;
}

/** The opening and the length. Mahjong counts draws and discards, not moves,
 *  so it has no length to give. */
function movesLine(game: FeaturedGame, locale: Locale): HTMLElement | null {
  const line = document.createElement('div');
  line.className = 'pgame-moves';
  const nameKey = game.opening?.name ? OPENING_NAME[game.opening.name] : undefined;
  if (nameKey) {
    const name = document.createElement('strong');
    name.textContent = t(nameKey, {}, locale);
    line.append(name);
  }
  const shown = game.opening?.moves ?? [];
  if (shown.length > 0) line.append(openingMovesEl(shown));
  if (maybeGameSpecForId(game.variant)?.family !== 'mahjong' && game.plyCount > 0) {
    const count = Math.ceil(game.plyCount / 2);
    if (shown.length > 0) line.append(game.plyCount > shown.length ? ' ... ' : ' ');
    line.append(
      span(
        'pgame-length',
        count === 1
          ? t('profile.moveCountOne', {}, locale)
          : t('profile.moveCountMany', { count }, locale),
      ),
    );
  }
  return line.hasChildNodes() ? line : null;
}

/**
 * One finished game: final board, how it was played, who played, how it ended.
 *
 * The whole row opens the game through an overlay link laid under its content,
 * because the opponent's name inside it is a link of its own and one link may
 * not hold another (the same arrangement as buildProfileGameRow). A game that
 * can't be opened has no link and says why.
 */
export function buildProfileGamePanelRow(
  game: FeaturedGame,
  opts: {
    /** Width of the board in px; a phone always gets the small one. */
    size?: number;
    /** The Activity tab's "Latest game": no list chrome, and the time says so. */
    latest?: boolean;
    locale?: Locale;
  } = {},
): HTMLElement {
  const locale = opts.locale ?? currentLocale();
  const row = document.createElement('div');
  row.className = 'pgame';
  if (opts.latest) row.classList.add('pgame-latest');
  if (opts.size) row.style.setProperty('--pgame-board', `${opts.size}px`);

  const [first, ...others] = seatOrder(game);
  const ending = profileGameEnding(game, locale);
  const unavailable = profileGameUnavailableTag(game, locale);
  if (unavailable) {
    row.classList.add('pgame-unavailable');
  } else {
    const open = document.createElement('a');
    open.className = 'pgame-open';
    open.href = profileGameHref(game);
    open.setAttribute(
      'aria-label',
      [
        profileGameSpecLabel(game, locale),
        [first, ...others]
          .map((seat) => listSeatName(game, seat, locale))
          .join(` ${t('watch.versus', {}, locale)} `),
        ...(game.playerColor ? [ending.text] : []),
      ].join(', '),
    );
    // First, so it paints under the content; the names are lifted above it.
    row.append(open);
  }

  const board = document.createElement('div');
  board.className = 'pgame-board';
  if (game.finalBoard) {
    const drawn = buildProfileGameBoard(game.finalBoard);
    board.setAttribute('role', 'img');
    board.setAttribute('aria-label', t('profile.finalPosition', {}, locale));
    board.append(drawn);
  } else {
    const blank = document.createElement('div');
    blank.className = 'pgame-no-board';
    const marker = markerEl(game, 'pgame-no-board-marker', 76);
    if (marker) blank.append(marker);
    if (unavailable) blank.append(span('pgame-why', unavailable.title));
    board.append(blank);
  }

  const text = document.createElement('div');
  text.className = 'pgame-text';

  const head = document.createElement('div');
  head.className = 'pgame-head';
  const marker = markerEl(game, 'pgame-marker', 38);
  if (marker) head.append(marker);
  const headText = document.createElement('div');
  const title = document.createElement('h3');
  [
    profileGamePace(game, locale),
    profileGameSpecLabel(game, locale),
    stakesLabel(game, locale),
  ].forEach((part, index) => {
    if (index > 0) title.append(span('pgame-dot', '•'));
    title.append(part);
  });
  headText.append(title);
  if (game.endedAt) {
    const when = document.createElement('time');
    when.className = 'pgame-when';
    when.dateTime = game.endedAt;
    when.title = formatDateTime(game.endedAt);
    const ago = timeAgo(game.endedAt);
    when.textContent = opts.latest ? t('profile.latestGame', { time: ago }, locale) : ago;
    headText.append(when);
  }
  head.append(headText);

  const match = document.createElement('div');
  const versus = document.createElement('div');
  versus.className = 'pgame-versus';
  const right = document.createElement('div');
  right.className = 'pgame-side';
  // The player's own name needs no link on their own page. With no known
  // player (a game shown out of context) both sides get one.
  right.append(...others.map((seat) => playerEl(game, seat, locale, true)));
  const left = document.createElement('div');
  left.className = 'pgame-side';
  left.append(playerEl(game, first, locale, !game.playerColor));
  const swords = span('pgame-swords');
  swords.setAttribute('aria-label', t('watch.versus', {}, locale));
  swords.setAttribute('role', 'img');
  swords.append(buildUiIcon('play-game'));
  versus.append(left, swords, right);
  match.append(versus);
  if (game.playerColor) {
    const result = document.createElement('div');
    result.className = `pgame-result pgame-${ending.outcome}`;
    result.textContent = ending.text;
    match.append(result);
  }

  text.append(head, match);
  // The board's place carries the reason when there is no board to show.
  if (unavailable && game.finalBoard) text.append(span('pgame-why', unavailable.title));
  const moves = movesLine(game, locale);
  if (moves) text.append(moves);

  row.append(board, text);
  return row;
}

// The tab ---------------------------------------------------------------------

type GamesPage = { games: FeaturedGame[]; total: number; gameCounts?: ProfileGameCounts };

export type ProfileGamesPanel = {
  el: HTMLElement;
  /** The rating rail picked a variant (or null for all of them). */
  setVariant(variant: ProfileGamesVariant | null): void;
};

const CELLS: ReadonlyArray<{
  show: ProfileGamesShow | null;
  count: keyof ProfileGameCounts;
  label: I18nKey;
  one?: I18nKey;
}> = [
  { show: null, count: 'all', label: 'profile.countGames', one: 'profile.countGameOne' },
  { show: 'rated', count: 'rated', label: 'profile.countRated' },
  { show: 'win', count: 'wins', label: 'profile.filterWins', one: 'profile.countWinOne' },
  { show: 'loss', count: 'losses', label: 'profile.filterLosses', one: 'profile.countLossOne' },
  { show: 'draw', count: 'draws', label: 'profile.filterDraws', one: 'profile.countDrawOne' },
  { show: 'players', count: 'withPlayers', label: 'profile.countWithPlayers' },
  { show: 'bots', count: 'withBots', label: 'profile.countWithBots' },
];

export function buildProfileGamesPanel(opts: {
  handle: string;
  locale?: Locale;
  filter?: ProfileGamesFilter;
  /** The unfiltered first page and the counts, as the profile route sent them. */
  firstPage: GamesPage;
  isVariant: (value: string) => value is ProfileGamesVariant;
  variantLabel: (variant: ProfileGamesVariant) => string;
  variantMarkerHtml: (variant: ProfileGamesVariant) => string;
  /** The game spec a rating pool plays, for the link to the games search. */
  variantSpecId: (variant: ProfileGamesVariant) => string;
  /** The panel changed the variant itself ("Show every game", or Back). */
  onVariantChange?: (variant: ProfileGamesVariant | null) => void;
}): ProfileGamesPanel {
  const locale = opts.locale ?? currentLocale();
  let filter = opts.filter ?? NO_PROFILE_GAMES_FILTER;
  // Counts follow the variant, the opponent and the dates, not the count that
  // is picked, so moving between counts keeps every number where it was.
  let counts: ProfileGameCounts | null = opts.firstPage.gameCounts ?? null;
  let countsScope = scopeOf(NO_PROFILE_GAMES_FILTER);
  let request = 0;

  const el = document.createElement('section');
  el.className = 'pgames';
  const cells = document.createElement('div');
  cells.className = 'pgames-cells';
  cells.setAttribute('role', 'group');
  cells.setAttribute('aria-label', t('profile.filterGamesLabel', {}, locale));
  const scope = document.createElement('div');
  scope.className = 'pgames-scope';
  const body = document.createElement('div');
  body.className = 'pgames-body';
  el.append(cells, scope, body);

  const drawCells = () => {
    const focused = cells.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.show
      : undefined;
    cells.replaceChildren();
    // Another variant's numbers stay up, dimmed, until its own arrive, so the
    // row doesn't empty and refill under the pointer.
    cells.toggleAttribute('data-stale', counts !== null && countsScope !== scopeOf(filter));
    for (const cell of CELLS) {
      const active = cell.show === filter.show;
      const count = counts?.[cell.count];
      // A count nobody has is not offered, but the one that is on stays: it is
      // what the empty list below is about.
      if (cell.show !== null && !active && !count) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pgames-cell';
      button.dataset.show = cell.show ?? 'all';
      button.setAttribute('aria-pressed', String(active));
      const number = document.createElement('b');
      number.textContent =
        count === undefined ? '–' : count.toLocaleString(LOCALE_META[locale].dateLocale);
      button.append(number, ' ', t((count === 1 && cell.one) || cell.label, {}, locale));
      button.addEventListener('click', () => pick({ ...filter, show: cell.show }));
      cells.append(button);
    }
    const search = document.createElement('a');
    search.className = 'pgames-cell pgames-search';
    const query = new URLSearchParams({ player: opts.handle });
    if (filter.variant) query.set('variant', opts.variantSpecId(filter.variant));
    search.href = `/games/search?${query}`;
    search.append(buildUiIcon('search'), t('profile.countSearch', {}, locale));
    cells.append(search);
    if (focused) cells.querySelector<HTMLElement>(`[data-show="${focused}"]`)?.focus();
  };

  // Names what the list is scoped to besides the counts, with the way out. A
  // silently shortened list reads as missing games.
  const drawScope = () => {
    const parts: string[] = [];
    if (filter.variant) {
      const variant = opts.variantLabel(filter.variant);
      parts.push(t('profile.onlyVariantGames', { variant }, locale));
    }
    if (filter.vs) parts.push(t('profile.filterVs', { handle: filter.vs }, locale));
    const dates = datesLabel(filter, locale);
    if (dates) parts.push(dates);
    scope.hidden = parts.length === 0;
    scope.replaceChildren();
    if (parts.length === 0) return;
    if (filter.variant) {
      const marker = span('pgames-scope-marker');
      marker.setAttribute('aria-hidden', 'true');
      marker.innerHTML = opts.variantMarkerHtml(filter.variant);
      scope.append(marker);
    }
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.textContent = t('profile.showAllGames', {}, locale);
    clear.addEventListener('click', () => pick(NO_PROFILE_GAMES_FILTER));
    scope.append(span('pgames-scope-label', parts.join(' • ')), clear);
  };

  const message = (text: string) => {
    const p = document.createElement('p');
    p.className = 'pgames-empty';
    p.textContent = text;
    return p;
  };

  const emptyText = () => {
    if (!hasProfileGamesFilter(filter)) return t('profile.noAccountGames', {}, locale);
    // Names the variant: a bare "no games" beside the variant rail would read
    // as "this player has never played".
    if (filter.variant && sameProfileGamesFilter(filter, onlyVariant(filter.variant)))
      return t('profile.noVariantGames', { variant: opts.variantLabel(filter.variant) }, locale);
    return t('profile.noFilteredGames', {}, locale);
  };

  const drawGames = (games: FeaturedGame[]) => {
    body.removeAttribute('aria-busy');
    if (games.length === 0) {
      body.replaceChildren(message(emptyText()));
      return;
    }
    const list = document.createElement('ol');
    list.className = 'pgames-list';
    const append = (page: FeaturedGame[]) => {
      for (const game of page) {
        const item = document.createElement('li');
        item.append(buildProfileGamePanelRow(game, { locale }));
        list.append(item);
      }
    };
    append(games);
    body.replaceChildren(list);
    if (games.length === PROFILE_GAMES_PAGE)
      body.append(moreButton(list, games[games.length - 1], append));
  };

  // Pages continue from the last row rather than from a total, which moves as
  // the player finishes games; a short page is the end.
  const moreButton = (
    list: HTMLElement,
    last: FeaturedGame,
    append: (games: FeaturedGame[]) => void,
  ): HTMLElement => {
    const shown = filter;
    let before = cursorAfter(last);
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'pgames-more';
    more.textContent = t('profile.moreGames', {}, locale);
    more.addEventListener('click', async () => {
      more.disabled = true;
      more.textContent = t('profile.loadingMore', {}, locale);
      const page = await fetchGamesPage(opts.handle, shown, before).catch((err) => {
        console.warn(err);
        return null;
      });
      more.disabled = false;
      more.textContent = t('profile.moreGames', {}, locale);
      // Another filter may have replaced the list meanwhile.
      if (!page || list.parentNode !== body) return;
      const firstNew = list.children.length;
      append(page.games);
      const end = page.games[page.games.length - 1];
      if (end) before = cursorAfter(end);
      if (page.games.length < PROFILE_GAMES_PAGE) {
        const hadFocus =
          document.activeElement === more || document.activeElement === document.body;
        more.remove();
        // The button the keyboard was on is gone; carry on from the new games.
        if (hadFocus)
          list.children[firstNew]
            ?.querySelector<HTMLElement>('.pgame-open')
            ?.focus({ preventScroll: true });
      }
    });
    return more;
  };

  const load = async () => {
    const token = ++request;
    drawCells();
    drawScope();
    if (!hasProfileGamesFilter(filter)) {
      counts = opts.firstPage.gameCounts ?? null;
      countsScope = scopeOf(filter);
      drawCells();
      drawGames(opts.firstPage.games);
      return;
    }
    // The old rows stay, dimmed, until the new ones land: the page keeps its
    // height, and the pressed count already says what is coming.
    body.setAttribute('aria-busy', 'true');
    if (!body.hasChildNodes()) body.append(message(t('profile.loadingMore', {}, locale)));
    const page = await fetchGamesPage(opts.handle, filter, null).catch((err) => {
      console.warn(err);
      return null;
    });
    if (token !== request) return;
    if (!page) {
      body.removeAttribute('aria-busy');
      const failed = message(t('profile.gamesLoadFailed', {}, locale));
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.textContent = t('setup.tryAgain', {}, locale);
      retry.addEventListener('click', () => void load());
      failed.append(' ', retry);
      body.replaceChildren(failed);
      return;
    }
    if (page.gameCounts) {
      counts = page.gameCounts;
      countsScope = scopeOf(filter);
    }
    drawCells();
    drawGames(page.games);
  };

  const show = (next: ProfileGamesFilter, tellRail: boolean) => {
    const variantChanged = next.variant !== filter.variant;
    filter = next;
    if (variantChanged && tellRail) opts.onVariantChange?.(next.variant);
    void load();
  };

  // Each change is a page of its own in the history, so Back undoes it.
  const pick = (next: ProfileGamesFilter, tellRail = true) => {
    if (sameProfileGamesFilter(next, filter)) return;
    window.history.pushState(null, '', profileUrlWithFilter(window.location.href, next));
    show(next, tellRail);
  };

  const onPopState = () => {
    if (!el.isConnected) {
      window.removeEventListener('popstate', onPopState);
      return;
    }
    const next = profileGamesFilterFromSearch(window.location.search, opts.isVariant);
    if (!sameProfileGamesFilter(next, filter)) show(next, true);
  };
  window.addEventListener('popstate', onPopState);

  void load();
  return {
    el,
    setVariant: (variant) => pick({ ...filter, variant }, false),
  };
}

function onlyVariant(variant: ProfileGamesVariant): ProfileGamesFilter {
  return { ...NO_PROFILE_GAMES_FILTER, variant };
}

/** Everything the counts depend on: the filter without the picked count. */
function scopeOf(filter: ProfileGamesFilter): string {
  return JSON.stringify([filter.variant, filter.vs, filter.from, filter.to]);
}

function cursorAfter(game: FeaturedGame): string {
  return JSON.stringify([game.endedAt, game.roomId]);
}

function datesLabel(filter: ProfileGamesFilter, locale: Locale): string | null {
  // Read at UTC midnight so the day printed is the day picked, in any zone.
  const day = (value: string) =>
    new Intl.DateTimeFormat(LOCALE_META[locale].dateLocale, {
      dateStyle: 'medium',
      timeZone: 'UTC',
    }).format(new Date(`${value}T00:00:00.000Z`));
  const from = filter.from && day(filter.from);
  const to = filter.to && day(filter.to);
  if (from && to) return from === to ? from : t('profile.filterDateRange', { from, to }, locale);
  if (from) return t('profile.filterDateFrom', { date: from }, locale);
  if (to) return t('profile.filterDateTo', { date: to }, locale);
  return null;
}

async function fetchGamesPage(
  handle: string,
  filter: ProfileGamesFilter,
  before: string | null,
): Promise<GamesPage> {
  const params = profileGamesApiParams(filter);
  params.set('limit', String(PROFILE_GAMES_PAGE));
  params.set('boards', '1');
  if (before) params.set('before', before);
  const resp = await fetch(`/api/users/${encodeURIComponent(handle)}/games?${params}`);
  if (!resp.ok) throw new Error(`failed to load games: ${resp.status}`);
  return (await resp.json()) as GamesPage;
}
