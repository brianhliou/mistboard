// The one card every framed board sits in.
//
// A game and a study framed side by side in a forum thread should be one
// object with two boards, not two products that happen to rhyme. Before this
// the game embed built a card of its own and the study embed used the article
// widget's, and the two were styled to resemble each other, which is a fork
// that drifts on every change. Now the card is here, once: the title line, a
// seat row above and below the board (disc in the seat's ink, the name, the
// clock where the game has one), the board on its mat, the step controls, the
// score sheet, the result foot, and the credit link. The board is the only
// thing the caller supplies, through a mount that returns the replay handle
// shape every renderer already speaks (jump, ply count, move entries, clock at
// ply, which seat is at the bottom).
//
// The renderers that draw their own compact seat rows (the tenant showcase,
// the chess clock rows) keep drawing them; embed.css hides those inside the
// card and the card's rows take over, fed by the handle's clockAtPly. One row
// component, whatever is underneath it.

import { type EmbedPov, hasOwnKey } from '@mistboard/game';
import '../review/move-list.css';
import { t } from '../i18n/catalog.js';
import { movePieceFamilyForSpec } from '../move-piece-notation.js';
import type { ReplayHandle } from '../replay.js';
import { createMoveList, type MoveList, type MoveListEntry } from '../review/move-list.js';
import { boardAspectForSpec } from '../watch-board-aspect.js';
import { formatClock } from '../web-utils.js';
import { xiangqiNotationChangedEvent } from '../xiangqi-notation.js';
import './embed.css';
import { seatDiscEl } from '../seat-disc.js';

// Below this measured frame width the move list drops under the board. The
// same decision sets the CSS class: viewport media queries miss frame padding.
export const STACK_BELOW_PX = 480;
// Width of the move sheet beside the board. The study widget's floor for the
// same column (articles.css): a move pair at 15px, number included, fits on one
// line. At 168px the shared list truncated every coordinate move to "g3-…".
const RAIL_WIDTH_PX = 226;
// Duck Xiangqi writes a whole turn in one cell (`h10-f10@e10`), which is three
// characters and a separator wider than the coordinate move this floor was cut
// for, so at 226 the sheet ellipsised most of a duck game. Measured against the
// longest turn the board can produce: two 2-digit ranks in the move and a third
// in the duck half, 94px of text plus the cell's 12px of padding, twice, plus
// the 34px number column and the list's own 26px of padding and border.
const DUCK_RAIL_WIDTH_PX = 276;
// Banqi writes the shortest coordinate move (`c3-b3`: one-digit ranks, 37px of
// text at 15px) on the widest board (8x4), so its sheet gives the board 46px.
const BANQI_RAIL_WIDTH_PX = 180;
// The card's own border, left and right (or top and bottom when stacked).
const CARD_BORDER_PX = 2;
// The mat each board sits on (embed.css, .embed-card .embed-board
// padding-inline): the board column is this much wider than the board drawn
// in it, at the same height.
const BOARD_MAT_INLINE_PX = 0;
// Two seat rows (39px each) frame the board, and the step-control row sits
// under the bottom row. Reserved out of the box height so the board never
// pushes them off the bottom.
const SEAT_ROWS_PX = 70;
const CONTROLS_PX = 35;
// In the stacked layout the sheet keeps at least this much height: the result
// foot and three rows of moves (embed.css keeps the same number).
const STACKED_MOVES_MIN_PX = 112;
// Study phones keep four 44px move rows, list padding and the result foot.
// Their control bar is 45px including its border (6px above the desktop bar).
// embed.css keeps these floors; notes add their full wrapped height below.
const STUDY_STACKED_MOVES_MIN_PX = 232;
const STUDY_STACKED_CONTROLS_EXTRA_PX = 6;
// Gap between the card and the credit line (.embed-frame in embed.css).
const FRAME_GAP_PX = 6;

/** Each hand's band, above and below the board, as a share of the board's
 *  width, for the drop variants whose hands ride in the column. The card sizes
 *  the column from one aspect ratio, so the hands scale with the board for that
 *  ratio to hold; embed.css keeps the same numbers, for the study boards
 *  (.fxq-embed-hand, .chx-embed-hand-band) and the game boards
 *  (.showcase-reserve). Fortress: a 62/516 slot plus its gap. Crazyhouse: a
 *  0.085 slot (an on-board disc is 54/552, so a piece in hand reads a size
 *  smaller than one in play, as in the game room) plus the pocket bar's
 *  padding and a gap. */
export const EMBED_HAND_BAND_RATIO: Readonly<Record<string, number>> = {
  'fortress-xiangqi': 0.13,
  'crazyhouse-xiangqi': 0.12,
};

/** The board column's aspect: the board's own, made taller by both hand bands
 *  for a variant that draws them. Cosmetic sizing like boardAspectForSpec, so an
 *  unknown id takes the bare board's ratio. */
export function embedColumnAspect(specId: string | null | undefined): number {
  const board = boardAspectForSpec(specId);
  const hand =
    specId && hasOwnKey(EMBED_HAND_BAND_RATIO, specId) ? (EMBED_HAND_BAND_RATIO[specId] ?? 0) : 0;
  return hand ? 1 / (1 / board + 2 * hand) : board;
}

/** The sheet's floor for a variant, by the width of the notation it writes.
 *  Same shape as boardAspectForSpec: cosmetic sizing, so an unknown id takes
 *  the default rather than throwing. */
export function embedRailWidthPx(specId: string | null | undefined): number {
  if (specId === 'duck-xiangqi') return DUCK_RAIL_WIDTH_PX;
  if (specId === 'banqi') return BANQI_RAIL_WIDTH_PX;
  return RAIL_WIDTH_PX;
}

export type EmbedSeat = {
  name: string;
  /** The ink on the board for this seat ('red', 'black', 'white', 'blue'), or
   *  null for a flip variant whose opening flip has not bound one. */
  ink: string | null;
};

/** The subset of a replay handle the card drives. Every game renderer returns
 *  a superset; the study board returns exactly this. */
export type EmbedBoardHandle = Pick<
  ReplayHandle,
  | 'destroy'
  | 'jumpToPly'
  | 'plyCount'
  | 'moveEntries'
  | 'clockAtPly'
  | 'bottomSeat'
  | 'setFlipped'
  | 'setBoardOverlay'
  | 'playedMoves'
> & {
  /** How the score sheet numbers the line: who moves first from the root and
   *  the root's move number. A board rooted mid-game (a study composition)
   *  supplies it; a game from the opening leaves it off and gets "1." first. */
  moveNumbering?: () => { firstMover: 'a' | 'b'; firstNumber: number };
  /** Show the position after `cursor` moves of the sideline hung off mainline
   *  ply `atPly` (the line the sheet's branch under that move lists). A board
   *  without sidelines leaves this off and the sheet's branches are text. */
  jumpToLine?: (atPly: number, cursor: number) => void;
};

/** Boards drawn one way up by design: a banqi or Three Kingdoms grid, the
 *  flip jungle board and the gomoku and Go gobans have no side to turn toward,
 *  so their cards offer no "Flip board" (#1258). Every other variant flips. */
const EMBED_FIXED_BOARD_SPECS: ReadonlySet<string> = new Set([
  'banqi',
  'three-kingdoms-banqi',
  'jungle-flip',
  'gomoku',
  'go',
]);

/** Whether a card for this variant offers "Flip board". */
export function embedBoardFlips(specId: string): boolean {
  return !EMBED_FIXED_BOARD_SPECS.has(specId);
}

export type EmbedCardOptions = {
  /** The variant on the board. Required so no card can skip the decision
   *  embedBoardFlips makes for it. */
  specId: string;
  /** The line above the card: the event, or the variant and the clock. */
  header: string;
  /** A control beside the header line (a fog game's view picker). It sits in
   *  the header so the board fit, which measures the header, makes room. */
  headerControls?: HTMLElement;
  seats: { first: EmbedSeat; second: EmbedSeat };
  /** "Red wins"; empty for a game without a result. */
  result: string;
  credit: { href: string; text: string };
  /** Board width over height, for fitting the board to the frame. */
  aspect: number;
  /** The move sheet's floor beside the board; embedRailWidthPx of the spec. */
  railWidthPx?: number;
  /** Open on this ply; null means the final position. */
  startPly: number | null;
  /** Stamped on the card so seat-disc-ink.css can colour the family's discs. */
  inkFamily?: string | null;
  /** A problem shown without its answer: the card opens on the start position
   *  with the score sheet, its notes and the result covered by a prompt and a
   *  button. The button, or any step past the start, lifts the cover for good.
   *  Off by default; `?solution=hidden` on a study or line embed. */
  hideSolution?: boolean;
  /** With hideSolution: the header and credit text shown until the reveal, in
   *  place of options.header and options.credit.text (a chapter name that
   *  names the idea). The real ones come back with the sheet. */
  solutionHiddenLabels?: SolutionHiddenLabels;
  /** A pane under the card (a banqi chapter's tablebase). It must keep one
   *  height whatever it shows: the board is fitted to the room it leaves. */
  belowCard?: HTMLElement;
  /** A pane inside the board column, between the bottom seat row and the step
   *  controls (a study chapter's win-chance graph, where the article replay
   *  draws its chart). One fixed height, for belowCard's reason. */
  underBoard?: HTMLElement;
  /** A study's current note moves outside the sheet when stacked. Desktop
   *  keeps the inline notes. The root's comment has no move entry of its own. */
  mobileNotes?: { rootNote?: string };
  mountBoard: (host: HTMLElement, hooks: EmbedBoardHooks) => Promise<EmbedBoardHandle>;
};

/** What the card hands a board at every mount. */
export type EmbedBoardHooks = {
  onPlyChange: (ply: number, maxPly: number) => void;
  /** The reader turned the board over with the menu's "Flip the board": mount
   *  it oriented for the other side. Orientation only; a board whose view is
   *  fixed at mount (a game's fog pane) keeps the view it was given. */
  flipped: boolean;
};

export type EmbedCard = {
  frame: HTMLElement;
  handle: EmbedBoardHandle;
  /** Mount the board again in place and return to the ply it was on: how a
   *  board that fixes its view at mount (a game's fog panes) changes view. */
  remountBoard: () => Promise<void>;
  /** Mount the board again for lines that changed under it (a reader playing
   *  their own moves from a study's tablebase): the sheet is rebuilt from the
   *  new board's moves and the card lands on a mainline ply or a sideline move. */
  reloadLine: (at: { ply: number } | { atPly: number; cursor: number }) => Promise<void>;
  /** Show `cursor` moves into the sideline under mainline ply `atPly`, as a
   *  click on that move in the sheet's branch does. */
  jumpToLine: (atPly: number, cursor: number) => void;
  /** Land on mainline ply `ply`, as the move list or the arrows do (leaves any
   *  sideline). How a pane under the card (a score chart) moves the board. */
  jumpToPly: (ply: number) => void;
  /** Insert cached analysis once it loads, then refit the card and host frame. */
  setUnderBoard: (pane: HTMLElement | null) => void;
  /** Mark moves on the score sheet: a glyph after the move and a note under it (the
   *  stored analysis's "?? … was best."), keyed by ply. Kept across sheet rebuilds. */
  setAnnotations: (byPly: ReadonlyMap<number, EmbedSheetAnnotation>) => void;
};

/** One move's mark on the score sheet. */
export type EmbedSheetAnnotation = {
  luck?: number;
  suffix?: string;
  suffixClass?: string;
  note?: string;
};

/** The sheet's entries with any marks folded in. An entry's own note (a study's comment)
 *  comes first; the analysis note follows it. */
export function annotateEntries(
  entries: readonly MoveListEntry[],
  byPly: ReadonlyMap<number, EmbedSheetAnnotation>,
): MoveListEntry[] {
  return entries.map((entry) => {
    const mark = byPly.get(entry.ply);
    if (!mark) return entry;
    const note = [entry.note, mark.note].filter(Boolean).join(' ');
    return {
      ...entry,
      ...(mark.luck !== undefined ? { luck: mark.luck } : {}),
      ...(mark.suffix ? { suffix: mark.suffix, suffixClass: mark.suffixClass } : {}),
      ...(note ? { note } : {}),
    };
  });
}

/** The segmented first-seat / Truth / second-seat control for a fog game,
 *  truth in the middle as on the review and watch pages. Sits in the header
 *  (EmbedCardOptions.headerControls). */
export function embedPovPicker(
  initial: EmbedPov,
  labels: { first: string; second: string },
  onChange: (pov: EmbedPov) => void,
): HTMLElement {
  const group = document.createElement('div');
  group.className = 'embed-pov';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Board perspective');
  const options: Array<[EmbedPov, string]> = [
    ['white', labels.first],
    ['truth', t('watch.truth')],
    ['black', labels.second],
  ];
  const buttons = options.map(([key, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'embed-pov__button';
    button.dataset.pov = key;
    button.textContent = label;
    button.addEventListener('click', () => {
      for (const other of buttons) {
        const active = other === button;
        other.classList.toggle('active', active);
        other.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      onChange(key);
    });
    const active = key === initial;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active ? 'true' : 'false');
    return button;
  });
  group.append(...buttons);
  return group;
}

/** Board width that fits the box: the narrower of the room beside the move
 *  sheet and the room under the seat rows and controls, at the variant's aspect
 *  ratio. Exported so the arithmetic is testable without a layout engine. */
export function fitBoardWidth(
  frame: { width: number; height: number },
  aspect: number,
  stacked: boolean,
  railWidthPx: number = RAIL_WIDTH_PX,
): number {
  const availableWidth = frame.width - CARD_BORDER_PX - (stacked ? 0 : railWidthPx);
  const reservedHeight =
    SEAT_ROWS_PX + CONTROLS_PX + CARD_BORDER_PX + (stacked ? STACKED_MOVES_MIN_PX : 0);
  const availableHeight = frame.height - reservedHeight;
  return Math.max(
    120,
    Math.floor(Math.min(availableWidth, availableHeight * aspect + BOARD_MAT_INLINE_PX)),
  );
}

/** The box height at which fitBoardWidth is bound by the width alone: the
 *  height a host should give the frame so the board takes the whole width and
 *  nothing below the card is left empty. Inverse of fitBoardWidth. */
export function naturalBoxHeight(
  width: number,
  aspect: number,
  stacked: boolean,
  railWidthPx: number = RAIL_WIDTH_PX,
): number {
  const boardWidth = Math.max(
    120,
    Math.floor(width - CARD_BORDER_PX - (stacked ? 0 : railWidthPx)),
  );
  const reservedHeight =
    SEAT_ROWS_PX + CONTROLS_PX + CARD_BORDER_PX + (stacked ? STACKED_MOVES_MIN_PX : 0);
  return Math.ceil((boardWidth - BOARD_MAT_INLINE_PX) / aspect) + reservedHeight;
}

/** The message a framed card sends its host with the frame height it needs
 *  (embed-autosize.ts listens). `height: null` hands the height back to the
 *  host's own CSS. Studies request their full reading height so a phone's
 *  viewport cap cannot shrink the board to make room for notes. */
export const EMBED_HEIGHT_MESSAGE = 'mistboard:embed-height';
export type EmbedHeightMessage = {
  type: typeof EMBED_HEIGHT_MESSAGE;
  height: number | null;
  fullReadingHeight?: boolean;
};

// Drawn, not typed: the media glyphs and the arrows resolve from different
// fallback fonts, never match in weight, and on some platforms the media pair
// renders as colour emoji.
const ICON = {
  first: '<rect x="3.4" y="4" width="1.7" height="8" rx="0.7"/><path d="M12.6 4.3v7.4L6.5 8z"/>',
  prev: '<path d="M11 4.3v7.4L4.9 8z"/>',
  next: '<path d="M5 4.3v7.4L11.1 8z"/>',
  last: '<rect x="10.9" y="4" width="1.7" height="8" rx="0.7"/><path d="M3.4 4.3v7.4L9.5 8z"/>',
  menu: '<circle cx="8" cy="3.2" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="8" cy="12.8" r="1.5"/>',
} as const;

function control(icon: keyof typeof ICON, label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'embed-card-control';
  button.setAttribute('aria-label', label);
  button.innerHTML =
    '<svg class="embed-card-control-icon" viewBox="0 0 16 16" width="16" height="16" ' +
    `aria-hidden="true" focusable="false" fill="currentColor">${ICON[icon]}</svg>`;
  button.addEventListener('click', onClick);
  return button;
}

type SeatRow = { el: HTMLElement; clock: HTMLElement };

function seatRow(seat: EmbedSeat, side: 'first' | 'second'): SeatRow {
  const el = document.createElement('div');
  el.className = 'embed-card-seat';
  el.dataset.seat = side;
  const disc = seatDiscEl(seat.ink, 'embed-seat-disc');
  const name = document.createElement('span');
  name.className = 'embed-card-seat-name';
  name.textContent = seat.name;
  const clock = document.createElement('span');
  clock.className = 'embed-card-seat-clock';
  el.append(disc, name, clock);
  return { el, clock };
}

/** The neutral header and credit text a hidden-solution card wears. */
export const EMBED_ENGAGEMENT_MESSAGE = 'mistboard-embed-engaged';
export type SolutionHiddenLabels = { header: string; credit: string; prompt?: string };

export async function mountEmbedCard(
  root: HTMLElement,
  options: EmbedCardOptions,
): Promise<EmbedCard> {
  const frame = document.createElement('div');
  frame.className = 'embed-frame';
  const header = document.createElement('div');
  header.className = 'embed-card-header';
  const hiddenLabels = options.hideSolution ? options.solutionHiddenLabels : undefined;
  const headerTitle = document.createElement('span');
  headerTitle.className = 'embed-card-header-title';
  headerTitle.textContent = hiddenLabels?.header ?? options.header;
  if (options.headerControls) {
    header.classList.add('embed-card-header--controls');
    header.append(headerTitle, options.headerControls);
  } else {
    header.append(headerTitle);
  }
  const card = document.createElement('div');
  card.className = 'embed-card';
  if (options.mobileNotes) card.classList.add('embed-card--study');
  if (options.inkFamily) card.dataset.seatInkFamily = options.inkFamily;

  const boardCol = document.createElement('div');
  boardCol.className = 'embed-card-board';
  const seatTop = seatRow(options.seats.second, 'second');
  const seatBottom = seatRow(options.seats.first, 'first');
  const boardHost = document.createElement('div');
  boardHost.className = 'embed-board';
  const controls = document.createElement('div');
  controls.className = 'embed-card-controls';
  const status = document.createElement('span');
  status.className = 'embed-card-status';
  let underBoard = options.underBoard ?? null;
  // Read at each rebuild, never captured: the pane under the board can arrive
  // after the mount (setUnderBoard), and a list made here would drop it at the
  // first flip.
  const boardFoot = (): HTMLElement[] => (underBoard ? [underBoard, controls] : [controls]);
  boardCol.append(seatTop.el, boardHost, seatBottom.el, ...boardFoot());

  const rail = document.createElement('div');
  rail.className = 'embed-card-rail';
  const railInner = document.createElement('div');
  railInner.className = 'embed-card-rail-inner';
  const movesRoot = document.createElement('div');
  movesRoot.className = 'embed-card-moves';
  const resultFoot = document.createElement('div');
  resultFoot.className = 'embed-card-result';
  resultFoot.textContent = options.result;
  railInner.append(movesRoot, resultFoot);
  rail.append(railInner);
  const currentNote = options.mobileNotes ? document.createElement('p') : null;
  if (currentNote) {
    currentNote.className = 'embed-card-current-note';
    currentNote.hidden = true;
    currentNote.setAttribute('aria-live', 'polite');
  }
  card.append(boardCol, ...(currentNote ? [currentNote] : []), rail);

  // The sheet stays built underneath (so it is current the moment it shows),
  // hidden and inert: the moves, a study's comments under them, and the
  // result foot all give the answer away. Stacked on a phone the rail is under
  // the board, so the cover sits where the reader's thumb already is.
  let solutionCover: HTMLElement | null = null;
  // Armed once the card has landed on its start: a renderer that reports its
  // own ply while mounting must not lift the cover before the reader acts.
  let revealOnStep = false;
  const revealSolution = (): void => {
    if (!solutionCover) return;
    solutionCover.remove();
    solutionCover = null;
    rail.classList.remove('embed-card-rail--solution-hidden');
    railInner.inert = false;
    railInner.removeAttribute('aria-hidden');
    renderCurrentNote();
    if (hiddenLabels) {
      headerTitle.textContent = options.header;
      credit.textContent = options.credit.text;
    }
    // Aggregate engagement only, once per actual reveal, to an owned parent.
    // A differently hosted parent cannot receive this target-origin message.
    if (window.parent !== window) {
      try {
        window.parent.postMessage(
          { type: EMBED_ENGAGEMENT_MESSAGE, action: 'solution-revealed' },
          window.location.origin,
        );
      } catch {
        /* A blocked parent must not interrupt showing the solution. */
      }
    }
  };
  if (options.hideSolution) {
    rail.classList.add('embed-card-rail--solution-hidden');
    railInner.inert = true;
    railInner.setAttribute('aria-hidden', 'true');
    solutionCover = document.createElement('div');
    solutionCover.className = 'embed-card-solution-cover';
    const prompt = document.createElement('p');
    prompt.className = 'embed-card-solution-prompt';
    prompt.textContent = hiddenLabels?.prompt ?? t('replay.solutionHidden');
    const show = document.createElement('button');
    show.type = 'button';
    show.className = 'embed-card-solution-show';
    show.textContent = t('replay.showSolution');
    show.addEventListener('click', revealSolution);
    solutionCover.append(prompt, show);
    rail.append(solutionCover);
  }

  const credit = document.createElement('a');
  credit.className = 'embed-credit';
  credit.href = options.credit.href;
  credit.target = '_blank';
  credit.rel = 'noopener';
  credit.textContent = hiddenLabels?.credit ?? options.credit.text;
  const below = options.belowCard ?? null;
  frame.append(header, card, ...(below ? [below] : []), credit);
  root.replaceChildren(frame);
  // The pane under the card and its gap, and the pane under the board, out of
  // the board's room.
  const belowHeight = (): number =>
    (below ? below.offsetHeight + FRAME_GAP_PX : 0) + (underBoard ? underBoard.offsetHeight : 0);

  let handle: EmbedBoardHandle | null = null;
  let moveList: MoveList | null = null;
  let currentPly = 0;
  let maxPly = 0;
  let annotations: ReadonlyMap<number, EmbedSheetAnnotation> = new Map();
  let rowsForBottom: 'first' | 'second' | null = null;
  // The sideline the board is showing, or null for the mainline. Stepping
  // inside a line moves its cursor; stepping back past its first move, or
  // clicking any mainline move, returns to the game.
  let line: { atPly: number; cursor: number; length: number } | null = null;
  /** The menu's "Flip the board": every mount after it is told to turn over. */
  let flipped = false;
  function renderCurrentNote(): void {
    if (!currentNote) return;
    const entry = annotateEntries(handle?.moveEntries?.() ?? [], annotations).find(
      (entry) => entry.ply === (line?.atPly ?? currentPly),
    );
    const text = solutionCover
      ? ''
      : line
        ? (entry?.line?.note ?? '')
        : currentPly === 0
          ? (options.mobileNotes?.rootNote ?? '')
          : (entry?.note ?? '');
    if (currentNote.textContent === text) return;
    currentNote.textContent = text;
    currentNote.hidden = !text;
    fitBoard();
  }
  // --- Branch chooser --------------------------------------------------------
  // Stepping forward onto a move that has a sideline asks which way to go, as
  // the article widget does (xiangqi-replay.ts openFork, same classes): the
  // game's own move first and focused, the sideline under it. Up/down choose,
  // right or Enter takes the choice, left or Escape closes.
  let fork: { el: HTMLElement; at: number; picks: (() => void)[] } | null = null;
  const closeFork = (): void => {
    fork?.el.remove();
    fork = null;
  };
  const openFork = (entry: MoveListEntry): void => {
    closeFork();
    const branch = entry.line;
    if (!branch) return;
    const el = document.createElement('div');
    el.className = 'xq-replay-fork';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', t('review.chooseLine'));
    const title = document.createElement('div');
    title.className = 'xq-replay-fork-title';
    title.textContent = t('review.chooseLine');
    el.append(title);
    const picks = [() => jump(entry.ply), () => jumpLine(entry.ply, 1)];
    const rows = [
      { label: entry.label, mark: entry.suffix, tag: t('review.mainLine') },
      { label: branch.moves[0] ?? '', mark: undefined, tag: branch.tag ?? '' },
    ];
    rows.forEach((row, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `xq-replay-fork-option${i === 0 ? ' is-main' : ''}`;
      const move = document.createElement('span');
      move.className = 'xq-replay-fork-move';
      move.textContent = row.label;
      if (row.mark) {
        const mark = document.createElement('span');
        mark.className = 'xq-replay-fork-mark';
        mark.textContent = row.mark;
        move.append(' ', mark);
      }
      const tag = document.createElement('span');
      tag.className = 'xq-replay-fork-tag';
      tag.textContent = row.tag;
      button.append(move, tag);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        picks[i]?.();
      });
      button.addEventListener('focus', () => {
        if (fork) fork.at = i;
      });
      el.append(button);
    });
    boardHost.append(el);
    fork = { el, at: 0, picks };
    el.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  };
  /** One step forward: inside a sideline, through an open chooser, or on the game. */
  const stepForward = (): void => {
    if (fork) {
      fork.picks[fork.at]?.();
      return;
    }
    if (stepLine(1)) return;
    const next = currentPly + 1;
    const entry =
      handle?.jumpToLine && !solutionCover && next <= maxPly
        ? sheetEntries().find((e) => e.ply === next)
        : undefined;
    if (entry?.line?.moves.length) openFork(entry);
    else jump(next);
  };
  const stepBack = (): void => {
    if (fork) {
      closeFork();
      return;
    }
    if (!stepLine(-1)) jump(currentPly - 1);
  };
  const forkKey = (event: KeyboardEvent): boolean => {
    if (!fork) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const buttons = [...fork.el.querySelectorAll<HTMLButtonElement>('button')];
      const to = (fork.at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[to]?.focus({ preventScroll: true });
      fork.at = to;
    } else if (event.key === 'ArrowRight' || event.key === 'Enter') {
      fork.picks[fork.at]?.();
    } else if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      closeFork();
    } else {
      return false;
    }
    event.preventDefault();
    return true;
  };

  const clampPly = (ply: number): number => Math.max(0, Math.min(maxPly, ply));
  const jump = (ply: number): void => {
    closeFork();
    if (line) {
      line = null;
      moveList?.highlightLine(null);
    }
    const target = clampPly(ply);
    // Stepping forward is asking for the answer.
    if (target > 0 && revealOnStep) revealSolution();
    handle?.jumpToPly?.(target);
    // Leaving a branch can return to the mainline ply already anchored under
    // it. Watch renderers suppress duplicate ply notifications in that case.
    renderCurrentNote();
    status.textContent = maxPly > 0 ? `${target} / ${maxPly}` : '';
  };

  // The rows follow the board: whichever seat the board is drawn for sits
  // under it. Re-ordered only when the answer changes, so a step does not
  // rebuild the column.
  const orientRows = (): void => {
    const bottom = handle?.bottomSeat?.() ?? 'first';
    if (bottom === rowsForBottom) return;
    rowsForBottom = bottom;
    const top = bottom === 'first' ? seatTop : seatBottom;
    const under = bottom === 'first' ? seatBottom : seatTop;
    boardCol.replaceChildren(top.el, boardHost, under.el, ...boardFoot());
  };
  // A clock is a game's; a study has none and the slot stays empty. Tenths
  // only under ten seconds, the way the live clocks show them.
  const renderClocks = (): void => {
    const clock = handle?.clockAtPly?.() ?? null;
    seatBottom.clock.textContent = clock ? formatClock(clock.first, clock.first < 10_000) : '';
    seatTop.clock.textContent = clock ? formatClock(clock.second, clock.second < 10_000) : '';
  };
  const lineLength = (atPly: number): number =>
    handle?.moveEntries?.().find((e) => e.ply === atPly)?.line?.moves.length ?? 0;
  const jumpLine = (atPly: number, cursor: number): void => {
    if (!handle?.jumpToLine) return;
    closeFork();
    const length = lineLength(atPly);
    if (cursor < 1 || cursor > length) return;
    line = { atPly, cursor, length };
    handle.jumpToLine(atPly, cursor);
    moveList?.highlightLine(line);
    renderCurrentNote();
    status.textContent = `${atPly - 1}+${cursor}`;
  };
  const stepLine = (delta: number): boolean => {
    if (!line) return false;
    const next = line.cursor + delta;
    if (next < 1) {
      const back = line.atPly - 1;
      line = null;
      moveList?.highlightLine(null);
      jump(back);
      return true;
    }
    if (next > line.length) return true;
    jumpLine(line.atPly, next);
    return true;
  };

  const onPlyChange = (ply: number, max: number): void => {
    if (ply > 0 && revealOnStep) revealSolution();
    currentPly = ply;
    maxPly = max;
    moveList?.update(ply, jump);
    status.textContent = max > 0 ? `${ply} / ${max}` : '';
    orientRows();
    renderClocks();
    renderCurrentNote();
  };

  // Size the board to the box before the renderer paints, so the first frame
  // is already the right size, and again whenever the host resizes the frame.
  // Measured from the frame, not the card: the card is only as tall as its
  // board column, so its own rect is the answer, not the question.
  // The board's shape: the variant's table value until the renderer has drawn,
  // then the drawn board's own. The table can be off for a renderer that draws
  // a frame round its grid (banqi: 2.0 in the table, 1.82 drawn), and a frame
  // sized by the wrong shape clips the card or leaves space under it.
  let aspect = options.aspect;
  const measureAspect = (): boolean => {
    const r = boardHost.getBoundingClientRect();
    const drawnWidth = r.width - BOARD_MAT_INLINE_PX;
    if (drawnWidth < 50 || r.height < 50) return false;
    const drawn = drawnWidth / r.height;
    if (Math.abs(drawn - aspect) / aspect < 0.005) return false;
    aspect = drawn;
    return true;
  };
  let lastPosted: number | null | undefined;
  const postHeight = (height: number | null): void => {
    if (window.parent === window || height === lastPosted) return;
    lastPosted = height;
    const message: EmbedHeightMessage = {
      type: EMBED_HEIGHT_MESSAGE,
      height,
      ...(options.mobileNotes ? { fullReadingHeight: true } : {}),
    };
    // Only layout information leaves the frame, so any host may read it.
    window.parent.postMessage(message, '*');
  };
  const fitBoard = (): void => {
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0) return;
    const stacked = rect.width < STACK_BELOW_PX;
    card.classList.toggle('embed-card--stacked', stacked);
    const box = {
      width: rect.width,
      // Phone studies read down the page. A short frame must scroll, never
      // trade away board width for a longer note or the four move rows.
      height:
        stacked && options.mobileNotes
          ? Number.POSITIVE_INFINITY
          : rect.height -
            header.offsetHeight -
            credit.offsetHeight -
            2 * FRAME_GAP_PX -
            belowHeight(),
    };
    if (box.height <= 0) {
      // A placeholder iframe may not yet have room for its header and panes.
      // Still ask the parent for the full reading height.
      reportHeight();
      return;
    }
    const boardWidth = fitBoardWidth(box, aspect, stacked, options.railWidthPx);
    boardCol.style.width = `${boardWidth}px`;
    // Beside the board the card is the board plus the sheet at its floor, the
    // article replay's proportions, and centres in whatever the frame has
    // left. It used to ask for a 380px sheet, so a frame bounded by height
    // (the xiangqi rules page at 702x600) handed its spare width to the move
    // list and spread two columns of moves across half the card (Brian,
    // 2026-09-25: "too much space on the right column"). Stacked, the sheet is
    // under the board and the card takes the frame. An explicit width, not a
    // max: with auto margins doing the centring the card is content-sized, and
    // the sheet has no content width of its own (its scroller is out of flow).
    const railWidth = options.railWidthPx ?? RAIL_WIDTH_PX;
    card.style.width = stacked ? '' : `${boardWidth + railWidth + CARD_BORDER_PX}px`;
    reportHeight();
  };
  const studyStackedHeight = (stacked: boolean): number =>
    stacked && options.mobileNotes
      ? STUDY_STACKED_MOVES_MIN_PX -
        STACKED_MOVES_MIN_PX +
        STUDY_STACKED_CONTROLS_EXTRA_PX +
        (currentNote?.offsetHeight ?? 0)
      : 0;
  // Tell the host the frame height that fits this width exactly, so a host that
  // listens (articles, the forum) sizes the frame to the card instead of a
  // hand-set aspect that leaves empty space under it (Brian, 2026-10-03: "big
  // vertical space after the embeds"). The height comes from the same model
  // fitBoardWidth sizes the board by, never from a measurement: a measured card
  // and a modelled one that disagree by a pixel make the host and the card
  // resize each other forever. Stacked study cards also add their note's wrapped
  // height and the room for four touch rows; other stacked cards keep the host's CSS.
  const reportHeight = (): void => {
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0) return;
    const stacked = rect.width < STACK_BELOW_PX;
    // A pane under the card or the board is height the host's phone rule knows
    // nothing about, so a card with one reports its height stacked too.
    if (stacked && !below && !underBoard && !options.mobileNotes) {
      postHeight(null);
      return;
    }
    const box = naturalBoxHeight(rect.width, aspect, stacked, options.railWidthPx);
    // The window beyond the frame element is the frame's own padding.
    const chrome = window.innerHeight - rect.height;
    postHeight(
      Math.ceil(
        box +
          header.offsetHeight +
          credit.offsetHeight +
          2 * FRAME_GAP_PX +
          belowHeight() +
          chrome +
          studyStackedHeight(stacked),
      ),
    );
  };
  fitBoard();
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(fitBoard).observe(frame);
    if (currentNote) new ResizeObserver(fitBoard).observe(currentNote);
  }

  handle = await options.mountBoard(boardHost, { onPlyChange, flipped });
  if (measureAspect()) fitBoard();
  if (typeof ResizeObserver !== 'undefined') {
    // A renderer that paints after its mount resolves settles its height later.
    new ResizeObserver(() => {
      if (measureAspect()) fitBoard();
    }).observe(boardHost);
  }

  // Marks from the stored analysis (setAnnotations), folded into every build of the sheet.
  const sheetEntries = (): MoveListEntry[] =>
    annotateEntries(handle?.moveEntries?.() ?? [], annotations);
  const entries: MoveListEntry[] = sheetEntries();
  maxPly = handle.plyCount?.() ?? entries.length;
  moveList = createMoveList(entries, {
    ...handle.moveNumbering?.(),
    pieceIcons: movePieceFamilyForSpec(options.specId),
  });
  if (handle.jumpToLine) moveList.bindLine(jumpLine);
  movesRoot.append(moveList.el);
  // The sheet is built from entries read once, so a change to what it shows (the
  // notation, or marks arriving) rebuilds it from fresh ones in place.
  const rebuildSheet = (): void => {
    if (!handle) return;
    const fresh = createMoveList(sheetEntries(), {
      ...handle.moveNumbering?.(),
      pieceIcons: movePieceFamilyForSpec(options.specId),
    });
    if (handle.jumpToLine) fresh.bindLine(jumpLine);
    moveList?.el.replaceWith(fresh.el);
    moveList = fresh;
    moveList.update(currentPly, jump);
    if (line) moveList.highlightLine(line);
    renderCurrentNote();
    // The fresh sheet has no scroll position yet: bring the current move back into
    // view once it has been laid out (marks add notes, so the rows moved).
    requestAnimationFrame(() => {
      if (line) moveList?.highlightLine(line);
      else moveList?.update(currentPly, jump);
    });
  };
  // The board relabels itself when the notation changes (a xiangqi study's
  // entries are formatted in the current notation when read).
  window.addEventListener(xiangqiNotationChangedEvent, rebuildSheet);

  // The article replay's bar (xiangqi-replay.ts), so a framed board and a board
  // in a Mistboard post step the same way: back, a menu, forward. The two jumps
  // are rare next to stepping and live in the menu; the ply count is read out
  // to assistive tech but not drawn (Brian, 2026-09-25: three buttons, no
  // count in the middle).
  const menu = document.createElement('div');
  menu.className = 'embed-card-menu';
  menu.hidden = true;
  menu.setAttribute('role', 'menu');
  const menuButton = control('menu', 'More', () => {
    const open = menu.hidden;
    menu.hidden = !open;
    menuButton.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector<HTMLElement>('.embed-card-menu-item')?.focus();
  });
  menuButton.setAttribute('aria-haspopup', 'true');
  menuButton.setAttribute('aria-expanded', 'false');
  const closeMenu = () => {
    menu.hidden = true;
    menuButton.setAttribute('aria-expanded', 'false');
  };
  const menuItem = (label: string, onSelect: () => void) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'embed-card-menu-item';
    item.setAttribute('role', 'menuitem');
    item.textContent = label;
    item.addEventListener('click', () => {
      closeMenu();
      onSelect();
    });
    menu.append(item);
  };
  // The card owns the flip for every variant whose board turns (#1258), so no
  // page builds a flip of its own. A board that can turn over in place does,
  // and only the seat rows are reordered: no refetch, and the board and score
  // sheet stay the same nodes. Any other board is remounted with
  // `hooks.flipped` set, and the rows follow the new handle's bottomSeat.
  if (embedBoardFlips(options.specId)) {
    menuItem(t('review.flipBoard'), () => {
      flipped = !flipped;
      if (handle?.setFlipped) {
        handle.setFlipped(flipped);
        orientRows();
      } else {
        void remountBoard();
      }
    });
  }
  menuItem('Back to the start', () => jump(0));
  menuItem('Jump to the end', () => jump(maxPly));
  document.addEventListener('click', (event) => {
    if (!menu.hidden && !controls.contains(event.target as Node)) closeMenu();
  });
  status.setAttribute('aria-live', 'polite');
  controls.append(
    control('prev', 'Previous move', stepBack),
    menuButton,
    control('next', 'Next move', stepForward),
    status,
    menu,
  );
  document.addEventListener('keydown', (event) => {
    if (forkKey(event)) return;
    if (event.key === 'ArrowLeft') stepBack();
    else if (event.key === 'ArrowRight') stepForward();
    else if (event.key === 'Home') jump(0);
    else if (event.key === 'End') jump(maxPly);
    else if (event.key === 'Escape' && !menu.hidden) closeMenu();
    else return;
    event.preventDefault();
  });

  // Land on the requested ply, or the final position: a finished game's embed
  // opens on its result, and the reader steps back from there.
  // A hidden solution opens on the problem itself, whatever ply was asked for.
  const start = options.hideSolution ? 0 : options.startPly === null ? maxPly : options.startPly;
  if (handle.jumpToPly) jump(start);
  onPlyChange(handle.jumpToPly ? currentPly : clampPly(start), maxPly);
  revealOnStep = true;

  // Serialised, so a second click waits for the first mount rather than
  // racing it into the same host.
  let remounting: Promise<void> = Promise.resolve();
  const remountBoard = (): Promise<void> => {
    remounting = remounting.then(async () => {
      const at = currentPly;
      const inLine = line;
      closeFork();
      handle?.destroy?.();
      handle = await options.mountBoard(boardHost, { onPlyChange, flipped });
      rowsForBottom = null;
      if (handle.jumpToPly) jump(at);
      rebuildSheet();
      onPlyChange(at, maxPly);
      // A flip from inside a sideline lands back on the same move of it.
      if (inLine && handle.jumpToLine) jumpLine(inLine.atPly, inLine.cursor);
    });
    return remounting;
  };
  const reloadLine: EmbedCard['reloadLine'] = (at) => {
    remounting = remounting.then(async () => {
      handle?.destroy?.();
      line = null;
      handle = await options.mountBoard(boardHost, { onPlyChange, flipped });
      rowsForBottom = null;
      maxPly = handle.plyCount?.() ?? sheetEntries().length;
      rebuildSheet();
      if ('atPly' in at) {
        // Land on the position before the reader's move, then step onto it, so
        // the move they just played glides in like any other step.
        if (at.cursor > 1) jumpLine(at.atPly, at.cursor - 1);
        else if (handle.jumpToPly) jump(at.atPly - 1);
        return jumpLine(at.atPly, at.cursor);
      }
      if (handle.jumpToPly) jump(at.ply);
      onPlyChange(handle.jumpToPly ? currentPly : clampPly(at.ply), maxPly);
    });
    return remounting;
  };

  return {
    frame,
    get handle() {
      return handle as EmbedBoardHandle;
    },
    remountBoard,
    reloadLine,
    jumpToLine: jumpLine,
    jumpToPly: (ply) => jump(ply),
    setUnderBoard: (pane) => {
      underBoard?.remove();
      underBoard = pane;
      if (pane) controls.before(pane);
      fitBoard();
    },
    setAnnotations: (byPly) => {
      annotations = byPly;
      rebuildSheet();
    },
  };
}
