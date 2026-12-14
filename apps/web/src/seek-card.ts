// An open correspondence seek drawn as a game card (/games, /correspondence):
// the same frame as an in-progress card (seat, board, seat, one quiet line) so
// a seek reads as a game waiting for its second player. The poster's seat is
// above the board, which is the variant's starting position
// (start-position-board.ts), and the seat still to be filled is below it: it
// holds the card's controls (Accept, or your own seek's Copy link and Cancel,
// or a challenge's Accept and Decline), or with no controls a dashed slot that
// says who is missing. Each seat carries the disc of the colour it plays, so
// the side is on the card rather than in the meta line; random colours put a
// disc split between both inks on both seats. Styles live in
// current-games.css, which both pages load.

import { maybeGameSpecForId } from '@mistboard/game';
import { buildHostPhoto } from './correspondence-host.js';
import { seatInkForVariant, variantSeatsHaveInk } from './flip-seat-ink.js';
import {
  displayLiveName,
  type FeaturedGame,
  firstMoverColorName,
  matchupSeats,
  secondMoverColorName,
  variantDisplayLabel,
} from './game-display.js';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { playerNameEl, profileTargetFor } from './profile-link.js';
import { seatDiscEl } from './seat-disc.js';
import type { SeatSide } from './seat-start-view.js';
import { seekUnavailableText } from './seek-accept.js';
import { renderStartPositionSvg } from './start-position-board.js';
import { xiangqiAppearanceChangedEvent } from './theme.js';
import { seatInkFamily } from './variant-seat-label.js';

export type SeekCardSeek = {
  id: string;
  gameSpecId: string;
  daysPerMove: number;
  creatorName: string | null;
  // Profile handle, sent only for an open, non-private account; absent/null
  // means the name renders as plain text (profile-link.ts, fail-closed).
  creatorHandle?: string | null;
  rated?: boolean;
  isHostStanding?: boolean;
  // A standing host seek this player cannot take (the server's reason). The
  // card stays listed, greyed: no way in, a disabled Accept, the reason on it.
  unavailableReason?: string | null;
};

export type SeekCardOptions = {
  // Where the whole card leads; null when an action button is the only way in.
  href: string | null;
  // The card's controls (Accept or a sign-in link, from seek-accept.ts; your
  // own seek's Copy link and Cancel; a challenge's Accept and Decline). They
  // take the empty seat's row, so the card has no button row of its own.
  action?: HTMLElement | null;
  // A line under the meta (an accept error); hidden until it has text.
  status?: HTMLElement | null;
  // A sentence under the meta line (a challenge's move-deadline warning).
  notice?: HTMLElement | null;
  // Who the seek is waiting for (your own seek: "Open seek", "Link challenge",
  // or a directed challenge's recipient). With controls it leads the meta
  // line; without, the dashed empty seat says it ("Waiting for an opponent"
  // by default).
  waiting?: Node | null;
  ariaLabel?: string;
  // Extra meta parts after the terms (an expiry).
  details?: readonly string[];
  // The side the poster asked for ('first', 'second' or 'random'). A picked
  // side turns the board so the seat still to be filled, the one under it, has
  // its colour at the bottom (a fog variant then draws that seat's own start
  // view); random keeps the default orientation and fog tile. Anything else
  // (absent, unknown) draws no disc.
  color?: string | null;
  // The side in words ("You play Black", "random colors"), said in the meta
  // line only for a variant whose seats have no colour to draw (Xiangqi
  // Mahjong's winds), where the discs cannot say it.
  colorLabel?: string | null;
};

type SeekColor = 'first' | 'second' | 'random';

function seekColor(color: string | null | undefined): SeekColor | null {
  return color === 'first' || color === 'second' || color === 'random' ? color : null;
}

function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

// The disc for one seat of a seek: the ink of the side it plays (a flip
// variant's dashed ring, its ink still unbound), or for random colours a disc
// split between both inks. Unlike a game card's disc it is not aria-hidden: the
// meta line no longer says the side, so the disc's label does.
function seekSeatDisc(gameSpecId: string, side: SeatSide | 'random'): HTMLElement {
  const seats = matchupSeats({ variant: gameSpecId } as FeaturedGame);
  if (side === 'random') {
    const split = document.createElement('span');
    split.className = 'current-game-seat-disc current-game-seek-random-disc';
    // A flip variant's seats bind their inks at the flip; the split shows the
    // two inks one of them will get.
    split.append(seatDiscEl(seats[0]), seatDiscEl(seats[1]));
    const label = capitalized(t('challenge.randomColors'));
    split.title = label;
    split.setAttribute('role', 'img');
    split.setAttribute('aria-label', label);
    return split;
  }
  const seat = side === 'first' ? seats[0] : seats[1];
  const disc = seatDiscEl(seatInkForVariant(gameSpecId, seat, null), 'current-game-seat-disc');
  const label =
    side === 'first' ? firstMoverColorName(gameSpecId) : secondMoverColorName(gameSpecId);
  disc.removeAttribute('aria-hidden');
  disc.title = label;
  disc.setAttribute('role', 'img');
  disc.setAttribute('aria-label', label);
  return disc;
}

// The terms in a game card's order (cardMetaText in current-games.ts): the
// variant, the days per move, and "Rated" only when it is; casual goes unsaid.
export function seekMetaParts(
  seek: Pick<SeekCardSeek, 'gameSpecId' | 'daysPerMove' | 'rated'>,
): string[] {
  const parts = [variantDisplayLabel(seek.gameSpecId), seekTimeText(seek)];
  if (seek.rated) parts.push(t('games.rated'));
  return parts;
}

function seekTimeText(seek: Pick<SeekCardSeek, 'daysPerMove'>): string {
  return seek.daysPerMove === 1
    ? t('games.oneDayPerMove')
    : t('games.daysPerMove', { count: seek.daysPerMove });
}

// The seat a seek's starting board is drawn for. A picked side draws the seat
// still to be filled; random draws the first seat for a fog variant, whose
// start is a seat's own view (seat-start-view.ts: its own pieces and what they
// see, from the public starting position, never a game's state), and no seat
// for the rest, which keep their default side.
export function seekBoardSide(gameSpecId: string, accepter: SeatSide | null): SeatSide | undefined {
  if (accepter) return accepter;
  return maybeGameSpecForId(gameSpecId)?.visibility === 'dark' ? 'first' : undefined;
}

// A start board fills the card's board box and its viewBox centres it. The
// Three Kingdoms board carries an inline height:auto (sized by width on its
// rules page), which left it at the top of the box; dropped here so the
// stylesheet's height applies, as for every other variant.
export function fitStartBoardSvg(svg: SVGSVGElement | null): void {
  if (!svg) return;
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.style.removeProperty('height');
}

// A greyed seek's control: Accept, disabled, in the seat it would take.
function unavailableSeekAction(): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'current-game-seek-accept is-unavailable';
  button.disabled = true;
  button.setAttribute('aria-disabled', 'true');
  button.textContent = t('correspondence.accept');
  return button;
}

export function buildSeekCard(seek: SeekCardSeek, givenOptions: SeekCardOptions): HTMLElement {
  const hostStanding = seek.isHostStanding === true;
  const unavailableText = seekUnavailableText(seek);
  // A seek this player cannot take keeps its card but loses every way in: no
  // card-wide link, Accept disabled, and the reason written on the card.
  let options = givenOptions;
  let reason: HTMLElement | null = null;
  if (unavailableText) {
    reason = document.createElement('p');
    reason.className = 'current-game-seek-unavailable';
    reason.textContent = unavailableText;
    reason.title = unavailableText;
    options = { ...givenOptions, href: null, action: unavailableSeekAction(), status: null };
  }
  const article = document.createElement('article');
  article.className = hostStanding
    ? 'current-game-card is-seek is-host-standing'
    : 'current-game-card is-seek';
  article.dataset.kind = 'seek';
  article.dataset.seekId = seek.id;
  if (reason) {
    article.classList.add('is-unavailable');
    article.setAttribute('aria-disabled', 'true');
    // A click or tap anywhere on the card does nothing, the name and badge
    // links included.
    article.addEventListener(
      'click',
      (event) => {
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
  }
  const variant = variantDisplayLabel(seek.gameSpecId);
  // Every seek, the host's standing ones included, names its poster by the
  // name the server sends: the username (decided 2026-12-13).
  const creator = displayLiveName(seek.creatorName, t('games.anonymous'));
  const color = seekColor(options.color);
  const discs = color !== null && variantSeatsHaveInk(seek.gameSpecId);
  // The seat the accepter takes, and the side the board is drawn from.
  const accepter: SeatSide | null =
    color === 'first' ? 'second' : color === 'second' ? 'first' : null;
  const poster: SeatSide | null =
    accepter === null ? null : accepter === 'first' ? 'second' : 'first';
  const family = seatInkFamily(seek.gameSpecId);
  if (discs && family) article.dataset.seatInkFamily = family;

  if (options.href) {
    const open = document.createElement('a');
    open.className = 'current-game-open';
    open.href = options.href;
    open.setAttribute(
      'aria-label',
      options.ariaLabel ?? t('games.seekOpen', { name: creator, variant }),
    );
    article.append(open);
  }

  // The seat still to be filled: the controls when the card has any (the
  // place you would take is where you act), else a dashed slot naming it.
  const empty = document.createElement('div');
  if (discs) empty.append(seekSeatDisc(seek.gameSpecId, accepter ?? 'random'));
  if (options.action) {
    empty.className = 'current-game-seat current-game-seek-slot';
    options.action.classList.add('current-game-seek-action');
    empty.append(options.action);
  } else {
    empty.className = 'current-game-seat is-empty-seat';
    const waitingText = document.createElement('span');
    waitingText.className = 'current-game-seat-who current-game-seat-waiting';
    if (options.waiting) waitingText.append(options.waiting);
    else waitingText.textContent = t('games.seekWaiting');
    empty.append(waitingText);
  }

  const board = document.createElement('div');
  board.className = 'current-game-board is-start';
  const placeholder = document.createElement('div');
  placeholder.className = 'current-game-hidden';
  const label = document.createElement('span');
  label.className = 'current-game-hidden-label';
  label.textContent = variant;
  placeholder.append(label);
  board.append(placeholder);
  if (accepter) board.dataset.perspective = accepter;
  const drawStartBoard = () =>
    renderStartPositionSvg(seek.gameSpecId, seekBoardSide(seek.gameSpecId, accepter))
      .then((svg) => {
        if (!svg || !board.isConnected) return;
        const frame = document.createElement('div');
        frame.className = 'current-game-start-board notranslate';
        frame.setAttribute('translate', 'no');
        frame.setAttribute('aria-hidden', 'true');
        frame.innerHTML = svg;
        fitStartBoardSvg(frame.querySelector('svg'));
        board.replaceChildren(frame);
      })
      .catch((err) => console.warn('[seek-card] start board failed', err));
  void drawStartBoard();
  // The board style and piece set (Lined or Square grid, the piece art) are
  // read when the SVG is drawn, so a change in the appearance menu redraws it,
  // as the game cards beside it do. A card that has left the page drops its
  // listener the next time the event fires.
  const redraw = () => {
    if (!board.isConnected) {
      window.removeEventListener(xiangqiAppearanceChangedEvent, redraw);
      return;
    }
    void drawStartBoard();
  };
  window.addEventListener(xiangqiAppearanceChangedEvent, redraw);

  const seat = document.createElement('div');
  seat.className = 'current-game-seat';
  const who = document.createElement('span');
  who.className = 'current-game-seat-who';
  if (discs) who.append(seekSeatDisc(seek.gameSpecId, poster ?? 'random'));
  // The host's small photo before the name (kept 2026-12-13; it went with the
  // tinted frame for a pass, and the frame stays gone).
  if (hostStanding) who.append(buildHostPhoto(20, 'current-game-host-photo'));
  // The creator's profile link sits above the card-wide .current-game-open
  // overlay (current-games.css), a sibling rather than a child of it, so the two
  // anchors never nest.
  who.append(
    playerNameEl(
      creator,
      profileTargetFor({ handle: seek.creatorHandle }),
      'current-game-seat-name',
    ),
  );
  // A standing host seek is an ordinary seek card plus the photo and "Founder"
  // beside the name, a link to the About page in the page's language (decided
  // 2026-12-13; it sat in a row of its own under the card, and the card had its
  // own tinted frame).
  if (hostStanding) {
    const badge = document.createElement('a');
    badge.className = 'current-game-host-badge';
    badge.href = localizedHref('/about');
    badge.textContent = t('correspondence.hostBadge');
    who.append(badge);
  }
  seat.append(who);

  // The quiet lines under the board: the game, then the time and the rest on
  // a line of their own, so a long variant name and the days both read in full
  // on a phone card (decided 2026-12-13). The terms keep a game card's order,
  // and a hidden " · " between the lines keeps the text one sentence. Your own
  // seek's "who it waits for" leads the first once the controls have taken the
  // empty seat.
  const meta = document.createElement('p');
  meta.className = 'current-game-meta current-game-line';
  const side = !discs && color !== null && options.colorLabel ? [options.colorLabel] : [];
  const [variantTerm, ...rest] = seekMetaParts(seek);
  const game = document.createElement('span');
  game.className = 'current-game-seek-game';
  if (options.action && options.waiting) game.append(options.waiting, ` · ${variantTerm}`);
  else game.textContent = variantTerm ?? '';
  const sep = document.createElement('span');
  sep.className = 'current-game-seek-sep';
  sep.setAttribute('aria-hidden', 'true');
  sep.textContent = ' · ';
  const time = document.createElement('span');
  time.className = 'current-game-seek-time';
  time.textContent = [...rest, ...side, ...(options.details ?? [])].join(' · ');
  meta.append(game, sep, time);
  meta.title = meta.textContent ?? '';

  article.append(seat, board, empty, meta);
  if (reason) article.append(reason);
  if (options.notice) article.append(options.notice);
  if (options.status) article.append(options.status);
  return article;
}
