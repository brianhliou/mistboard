import type { Locale } from '../i18n/locale.js';
import { prerenderMount } from '../prerender-copy.js';
// /editor/<variant>: the lichess-style board editor. Set up any position by
// hand, watch the FEN and the variant parser's verdict update live, and hand
// the result to the analysis board.
//
// Anatomy (lichess.org/editor): left rail = the variant picker; centre = the
// board with a piece palette for the side at the top above it and the side at
// the bottom below it, plus the pointer / delete brushes; right rail = side to
// move, the variant's extras card if it has one (fog chess: castling rights +
// en passant), start / clear / flip, the FEN field, and the analysis-board
// button. The hidden-piece variants add two modes above the board (#1372):
// Starting deal holds the full set on the start squares, where dragging one
// covered piece onto another swaps what is under them; Free edit is the editor
// every other variant has, plus turning pieces face up and face down. A fixed
// set (Chinese checkers, `spec.fixedSet`) has no palette, delete brush or clear:
// its pieces never leave the board, so the editor only moves them to empty
// points. The address bar follows the position (?fen=, replaced, never pushed)
// so a reload keeps it and the URL is the share link; the start position keeps
// the URL clean, except on a dealt variant, where each start is its own deal.
//
// The board SVG is the variant's render-only renderer, untouched: hit targets
// are a transparent layer of [data-square] buttons laid over it from the
// spec's geometry, so click-to-place and installBoardDrag work the same way on
// every variant. The model is variant-neutral; everything variant-specific
// (grammar, palette, start, render, rules the editor enforces itself) lives in
// the EditorSpec (editor-specs.ts).

import { normalizeStartFen } from '@mistboard/game';
import { buildVariantPicker } from '../analysis-page.js';
import { attachBoardResizeGrip, restoreBoardScale } from '../board-resize.js';
import { chineseCheckersEnabled } from '../feature-flags.js';
import { ffqBanqiOffered } from '../ffq-banqi-access.js';
import { variantDisplayLabel } from '../game-display.js';
import { goOffered } from '../go-access.js';
import { gomokuOffered } from '../gomoku-access.js';
import { type I18nKey, t } from '../i18n/catalog.js';
import { currentLocale } from '../i18n/locale.js';
import {
  type PracticePositionGoal,
  parsePracticePositionParams,
  practicePositionHref,
} from '../practice-position-params.js';
import { analysisHref } from '../review/position-links.js';
import { buildNav } from '../site-shell.js';
import { installBoardDrag } from '../variant-tenant/board-drag.js';
// The intersection boards (xiangqi, dark-xiangqi, jungle, jungle-flip) take
// their board and piece fills from this page-level stylesheet; without it the
// render-only SVG paints black (same contract as the analysis + postgame pages).
import '../live-xiangqi.css';
import './editor.css';
import type { EditorVariantId } from './editor-catalog.js';
import {
  coveredPiece,
  coversFit,
  type DealIdentity,
  dealStart,
  type FullSetLimit,
  fullSetLimit,
  identityOptions,
  isDealStart,
  isDealtSquare,
  nameIdentity,
  offFixedSet,
  overFullSet,
  reshuffled,
  settleDeal,
  shownPiece,
  swapPieces,
} from './editor-deal.js';
import {
  carriedCounters,
  cloneModel,
  DUCK_SUBJECT,
  type EditorColor,
  type EditorModel,
  type EditorPiece,
  type EditorPlacementSubject,
  type EditorTurn,
  type FenCounters,
  readFenCounters,
  samePiece,
  withFenCounters,
} from './editor-model.js';
import {
  COLOR_LABEL_KEY,
  type EditorPaletteEntry,
  type EditorSpec,
  type EditorTokenEntry,
  editorSpec,
} from './editor-specs.js';

/** The dealt variants' two modes; every other variant is always in 'free'. */
type EditorMode = 'deal' | 'free';

// 'duck' is its own brush kind rather than a piece brush carrying a pretend
// piece: it writes model.duck, not model.board, and the duck has no colour and
// no role to pretend with (editor-model.ts).
type Brush =
  | { kind: 'pointer' }
  | { kind: 'delete' }
  | { kind: 'piece'; piece: EditorPiece }
  | { kind: 'duck' };

export interface EditorPageOptions {
  /** Seed position; an unreadable one falls back to the start position. */
  fen?: string | null;
}

// The page heading and the tab title share one string, built after the locale
// chunk loads so the title is in the same language as the editor around it.
export function editorPageTitle(variant: EditorVariantId): string {
  return t('editor.pageTitle', { variant: variantDisplayLabel(variant) });
}

export function mountEditorPage(
  root: HTMLElement,
  variant: EditorVariantId,
  options: EditorPageOptions = {},
): void {
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page');
  root.append(buildNav(locale));
  // The same guards as these two games' analysis boards (variant-analysis.ts):
  // the editor must not be the one page that shows a game the site does not.
  if (
    (variant === 'gomoku' && !gomokuOffered()) ||
    (variant === 'ffq-banqi' && !ffqBanqiOffered()) ||
    (variant === 'chinese-checkers' && !chineseCheckersEnabled()) ||
    (variant === 'go' && !goOffered())
  ) {
    const main = document.createElement('main');
    main.className = 'game-shell';
    const title = document.createElement('h1');
    title.textContent = t('replay.variantUnavailable', { variant: variantDisplayLabel(variant) });
    const detail = document.createElement('p');
    detail.textContent = t('replay.routeNotEnabled');
    main.append(title, detail);
    root.append(main);
    return;
  }
  const spec = editorSpec(variant);
  spec.installStyles();
  root.classList.add('editor-route');
  const heading = document.createElement('h1');
  heading.className = 'visually-hidden';
  heading.textContent = editorPageTitle(variant);
  root.append(heading);

  const seed = options.fen ?? new URLSearchParams(window.location.search).get('fen');
  const read = seed ? spec.fromFen(seed) : null;
  // A linked position past the full set (#1309), or off a fixed set, is refused
  // like a pasted one: the editor opens on the start position and says why
  // under the FEN box.
  const fixedSet = spec.fixedSet === true;
  const seedOverFull = read ? setProblem(read) : null;
  const seeded = read && !seedOverFull ? settleDeal(read, spec, Math.random) : null;
  let model = seeded ?? freshStart();
  // The move counters of the position the editor opened with (or last read
  // from the FEN box), and its placement: handed back unchanged when no piece
  // has moved, with the half-move clock reset when one has.
  let counterSeed = seeded && seed ? counterSeedOf(seed, seeded) : null;
  const startFen = spec.toFen(spec.start());
  let brush: Brush = { kind: 'pointer' };
  let selected: string | null = null;
  let draggingFrom: string | null = null;
  let notice: string | null = null;
  let lastPointer: { x: number; y: number } | null = null;
  // A position opens in the mode that fits it: the full start in Starting deal,
  // anything else in Free edit.
  let mode: EditorMode = fittingMode();
  // Going back to Starting deal replaces the position, so it asks first.
  let confirmingDeal = false;

  function setProblem(position: EditorModel): FullSetLimit | null {
    return overFullSet(position, spec) ?? offFixedSet(position, spec);
  }

  // ── Layout ──────────────────────────────────────────────────────────────
  const page = document.createElement('div');
  page.className = 'editor-page';

  const leftRail = document.createElement('aside');
  leftRail.className = 'editor-rail editor-rail--left';
  leftRail.append(buildVariantPicker(variant, '/editor'));

  const centre = document.createElement('section');
  centre.className = 'editor-centre';
  const paletteTop = document.createElement('div');
  paletteTop.className = 'editor-palette editor-palette--top';
  const boardWrap = document.createElement('div');
  boardWrap.className = 'editor-board';
  const boardSlot = document.createElement('div');
  boardSlot.className = 'editor-board-slot';
  boardSlot.append(boardWrap);
  const boardSvg = document.createElement('div');
  boardSvg.className = 'editor-board__svg';
  const hits = document.createElement('div');
  hits.className = 'editor-board__hits';
  boardWrap.append(boardSvg, hits);
  // Desktop shares the analysis/game board resize preference. Phone CSS fits
  // the remaining screen space instead and hides the resize grip.
  restoreBoardScale();
  attachBoardResizeGrip(boardWrap, boardWrap);
  const paletteBottom = document.createElement('div');
  paletteBottom.className = 'editor-palette editor-palette--bottom';
  const paletteStrip = document.createElement('div');
  paletteStrip.className = 'editor-palette-strip';
  paletteStrip.append(paletteTop, paletteBottom);
  const brushes = document.createElement('div');
  brushes.className = 'editor-brushes';
  brushes.setAttribute('aria-label', t('editor.brushes'));
  const toolbar = document.createElement('div');
  toolbar.className = 'editor-toolbar';
  // Reshuffle (#1309) stands where the brushes do in Free edit: it is the one
  // tool Starting deal has beside the drag.
  const shuffleButton = button(t('editor.shuffleDeal'), () => {
    replaceModel(reshuffled(model, spec, Math.random));
  });
  shuffleButton.classList.add('editor-shuffle');
  shuffleButton.title = t(
    spec.id === 'jieqi' ? 'editor.shuffleDealHintJieqi' : 'editor.shuffleDealHint',
  );
  toolbar.append(brushes, ...(spec.dealt ? [shuffleButton] : []));
  const noticeEl = document.createElement('p');
  noticeEl.className = 'editor-notice';
  noticeEl.setAttribute('role', 'status');
  // The hidden-identity picker (#1308): shown while a face-down piece is
  // selected under the pointer brush, below the board on every layout.
  const identityBox = document.createElement('div');
  identityBox.className = 'editor-identity';
  identityBox.hidden = true;
  const modes = spec.dealt ? buildModes() : null;
  // A fixed set's only tool is the move, so the board says how, where the
  // palettes would be.
  const fixedHint = document.createElement('p');
  fixedHint.className = 'editor-modes__hint editor-fixed-hint';
  fixedHint.textContent = t('editor.fixedSetHint');
  centre.append(
    ...(modes ? [modes.box] : []),
    paletteStrip,
    boardSlot,
    ...(spec.fixedSet ? [fixedHint] : []),
    toolbar,
    noticeEl,
    identityBox,
  );

  const rightRail = document.createElement('aside');
  rightRail.className = 'editor-rail editor-rail--right';

  // Side to move.
  const turnCard = card('editor-turn');
  const turnTitle = cardTitle(t('editor.sideToMove'));
  const turnGroup = document.createElement('div');
  turnGroup.className = 'editor-segmented';
  turnGroup.setAttribute('role', 'radiogroup');
  turnGroup.setAttribute('aria-label', t('editor.sideToMove'));
  const turnOptions: EditorTurn[] = [...spec.colors, ...(spec.openingTurn ? (['-'] as const) : [])];
  const turnInputs = new Map<EditorTurn, { input: HTMLInputElement; label: HTMLLabelElement }>();
  for (const turn of turnOptions) {
    const label = document.createElement('label');
    label.className = 'editor-segmented__option';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'editor-turn';
    input.value = turn;
    input.addEventListener('change', () => {
      if (!input.checked) return;
      model.turn = turn;
      update();
    });
    label.append(input, document.createTextNode(turnLabel(turn)));
    turnGroup.append(label);
    turnInputs.set(turn, { input, label });
  }
  turnCard.append(turnTitle, turnGroup);
  // A standing line about what the position string leaves out (Chinese
  // checkers: the move counter, so the deadline counts from this position).
  if (spec.note) {
    const note = document.createElement('p');
    note.className = 'editor-card__note';
    note.textContent = t(spec.note);
    turnCard.append(note);
  }

  // The variant's extras card (fog chess: castling + en passant), if any.
  const extrasHolder = document.createElement('div');
  extrasHolder.className = 'editor-extras';
  extrasHolder.hidden = !spec.extras;

  // Board actions.
  const actions = document.createElement('div');
  actions.className = 'editor-actions';
  const startButton = button(t('editor.startPosition'), () => {
    if (spec.dealt) askForDeal();
    else replaceModel(spec.start());
  });
  const clearButton = button(t('editor.clearBoard'), () => {
    model.board.clear();
    model.captured.clear();
    // An empty board has no duck on it either. `null` is off the board, which is
    // a real state (the opening), not the absence of the field.
    if (model.duck) model.duck.square = null;
    selected = null;
    notice = null;
    update();
  });
  const flipButton = button(t('editor.flipBoard'), () => {
    model.flipped = !model.flipped;
    update();
  });
  // A board whose coordinates never turn has nothing to flip.
  flipButton.hidden = !spec.flippable;
  // A fixed set never empties: nothing to clear.
  clearButton.hidden = fixedSet;
  actions.append(startButton, clearButton, flipButton);

  // FEN field.
  const fenCard = card('editor-fen');
  const fenLabel = document.createElement('label');
  fenLabel.className = 'editor-fen__label';
  fenLabel.textContent = t('editor.fenLabel');
  const fenRow = document.createElement('div');
  fenRow.className = 'editor-fen__row';
  const fenInput = document.createElement('input');
  fenInput.type = 'text';
  fenInput.className = 'editor-fen__field';
  fenInput.spellcheck = false;
  fenInput.autocomplete = 'off';
  fenInput.setAttribute('aria-label', t('editor.fenLabel'));
  fenLabel.htmlFor = 'editor-fen-field';
  fenInput.id = 'editor-fen-field';
  const setButton = button(t('editor.setFen'), () => loadFen(fenInput.value));
  setButton.classList.add('editor-fen__set');
  fenInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      loadFen(fenInput.value);
    }
  });
  const copyButton = button(t('editor.copyFen'), () => {
    void copyText(fenInput.value).then((ok) => {
      if (!ok) {
        fenInput.focus();
        fenInput.select();
        return;
      }
      copyButton.textContent = t('editor.copied');
      window.setTimeout(() => {
        copyButton.textContent = t('editor.copyFen');
      }, 1500);
    });
  });
  copyButton.classList.add('editor-fen__copy');
  fenRow.append(fenInput, setButton);
  const fenError = document.createElement('p');
  fenError.className = 'editor-error editor-fen__error';
  fenError.hidden = true;
  if (seedOverFull) {
    fenError.textContent = overFullMessage(seedOverFull);
    fenError.hidden = false;
  }
  fenCard.append(fenLabel, fenRow, copyButton, fenError);

  // Validation + the analysis-board link.
  const ctaCard = card('editor-cta');
  const analysisLink = document.createElement('a');
  analysisLink.className = 'editor-btn editor-btn--primary editor-analysis-link';
  analysisLink.textContent = t('editor.analysisBoard');
  analysisLink.addEventListener('click', (event) => {
    if (analysisLink.getAttribute('aria-disabled') === 'true') event.preventDefault();
  });
  const validation = document.createElement('p');
  validation.className = 'editor-error editor-validation';
  validation.hidden = true;
  ctaCard.append(analysisLink, validation);

  // Xiangqi only: hand the position to /practice/position and play it out
  // against the engine, as the endgames page does for its own positions. The
  // learner picks the goal and the side; nothing is guessed from the material.
  const practice = variant === 'xiangqi' ? buildPracticeHandOff() : null;
  if (practice) ctaCard.append(practice.box);

  rightRail.append(turnCard, extrasHolder, actions, fenCard, ctaCard);
  // Phones keep the canvas and both palettes on one screen. The existing
  // settings are lent to a modal, preserving their listeners and current state.
  const toolsDialog = document.createElement('dialog');
  toolsDialog.className = 'editor-tools-sheet';
  toolsDialog.id = 'editor-tools-sheet';
  toolsDialog.setAttribute('aria-labelledby', 'editor-tools-title');
  const toolsHeader = document.createElement('header');
  toolsHeader.className = 'editor-tools-sheet__header';
  const toolsTitle = document.createElement('h2');
  toolsTitle.id = 'editor-tools-title';
  toolsTitle.textContent = t('nav.tools');
  const closeTools = button(t('live.roomInfoClose'), () => toolsDialog.close());
  toolsHeader.append(toolsTitle, closeTools);
  const toolsBody = document.createElement('div');
  toolsBody.className = 'editor-tools-sheet__body';
  toolsDialog.append(toolsHeader, toolsBody);
  const mobileActions = document.createElement('div');
  mobileActions.className = 'editor-mobile-actions';
  const toolsButton = button(t('nav.tools'), () => {
    toolsBody.append(rightRail);
    toolsDialog.showModal();
    toolsButton.setAttribute('aria-expanded', 'true');
  });
  toolsButton.classList.add('editor-tools-button');
  toolsButton.setAttribute('aria-controls', toolsDialog.id);
  toolsButton.setAttribute('aria-haspopup', 'dialog');
  toolsButton.setAttribute('aria-expanded', 'false');
  toolsDialog.addEventListener('close', () => {
    page.append(rightRail);
    toolsButton.setAttribute('aria-expanded', 'false');
  });
  toolsDialog.addEventListener('click', (event) => {
    if (event.target !== toolsDialog) return;
    const rect = toolsDialog.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      toolsDialog.close();
  });
  const mobileAnalysisLink = document.createElement('a');
  mobileAnalysisLink.className = 'editor-btn editor-btn--primary editor-mobile-analysis-link';
  mobileAnalysisLink.textContent = t('editor.analysisBoard');
  mobileAnalysisLink.addEventListener('click', (event) => {
    if (mobileAnalysisLink.getAttribute('aria-disabled') === 'true') event.preventDefault();
  });
  const mobileValidation = document.createElement('p');
  mobileValidation.className = 'editor-error editor-mobile-validation';
  mobileValidation.setAttribute('role', 'status');
  mobileValidation.hidden = true;
  mobileActions.append(toolsButton, mobileAnalysisLink);
  toolbar.append(mobileActions);
  centre.append(mobileValidation);
  page.append(leftRail, centre, rightRail);
  root.append(page, toolsDialog);

  // ── Interaction ─────────────────────────────────────────────────────────
  document.addEventListener('pointermove', (event) => {
    lastPointer = { x: event.clientX, y: event.clientY };
  });

  installBoardDrag({
    board: hits,
    ghostSizePx: () => renderedCellPx(),
    onSquareClick: (square) => clickSquare(square),
    canDragFrom: (square) => brush.kind === 'pointer' && canPickUp(square),
    ghostHtml: (square) => {
      const piece = model.board.get(square);
      if (!piece) return null;
      // A swap moves what is under the cover, so that is what the hand holds.
      const held = mode === 'deal' ? shownPiece(piece) : null;
      return spec.ghostSvg(held ? { faceDown: false, ...held } : piece);
    },
    onDragStart: (from) => {
      draggingFrom = from;
      selected = null;
      renderBoard();
    },
    onDrop: (from, to) => {
      draggingFrom = null;
      if (fixedSet) {
        // Nothing leaves the board and nothing is taken: only an empty point
        // takes the piece, and any other drop is a cancel.
        if (to) shiftPiece(from, to);
      } else if (mode === 'deal') {
        // Nothing leaves the board in Starting deal: off a piece is a cancel.
        if (to) swap(from, to);
      } else if (to) {
        movePiece(from, to);
      } else if (!pointerOverBoard()) {
        // Dropped off the board: the piece comes off. Dropping it back where it
        // was (or anywhere over the board with no square under it) is a cancel.
        model.board.delete(from);
      }
      update();
    },
  });

  function canPickUp(square: string): boolean {
    return mode === 'deal' ? isDealtSquare(model, spec, square) : model.board.has(square);
  }

  function swap(from: string, to: string): void {
    if (from === to || !canPickUp(to)) return;
    const next = swapPieces(model, spec, from, to);
    if (next) model = next;
    else notice = t('editor.swapOwnColor');
  }

  function clickSquare(square: string): void {
    if (fixedSet) {
      clickFixed(square);
      update();
      return;
    }
    if (brush.kind === 'piece') {
      placePiece(square, brush.piece);
      update();
      return;
    }
    if (brush.kind === 'duck') {
      placeDuck(square);
      update();
      return;
    }
    if (brush.kind === 'delete') {
      deleteAt(square);
      selected = null;
      update();
      return;
    }
    if (selected) {
      if (mode === 'deal') swap(selected, square);
      else if (selected !== square) movePiece(selected, square);
      selected = null;
      update();
      return;
    }
    if (canPickUp(square)) selected = square;
    update();
  }

  /** A fixed set's tap: a piece is picked up (tapped again, put back), and the
   *  next empty point takes it. Tapping another piece picks that one instead. */
  function clickFixed(square: string): void {
    if (model.board.has(square)) {
      selected = selected === square ? null : square;
      return;
    }
    if (selected) shiftPiece(selected, square);
    selected = null;
  }

  /** Moves a fixed set's piece to an empty point; an occupied one is a no-op,
   *  so the count never changes. */
  function shiftPiece(from: string, to: string): void {
    if (from === to || model.board.has(to)) return;
    movePiece(from, to);
  }

  function placePiece(square: string, piece: EditorPiece, from?: string): boolean {
    if (!allowed(square, piece)) return false;
    // The full set (#1309): a move only re-seats a piece already counted, so
    // only a new piece from the palette is checked. The piece it replaces on
    // `square` leaves the count.
    const limit =
      from === undefined && !piece.faceDown && piece.role
        ? fullSetLimit(model, spec, { color: piece.color, role: piece.role }, [square])
        : null;
    if (limit) {
      notice = fullSetMessage(limit);
      return false;
    }
    // A new cover hides the piece it is put on, or one the board is missing.
    const placed =
      from === undefined && piece.faceDown && spec.dealt
        ? coveredPiece(model, spec, square, piece, Math.random)
        : piece;
    if (!placed) {
      notice = t('editor.nothingLeft');
      return false;
    }
    const standing = model.board.get(square);
    model.board.set(square, placed);
    if (from === undefined && !coversFit(model, spec)) {
      if (standing) model.board.set(square, standing);
      else model.board.delete(square);
      notice = t('editor.nothingLeft');
      return false;
    }
    return true;
  }

  /** There is exactly ONE duck, so painting it is a move, not an addition: the
   *  model holds a single square and setting it is what takes the duck off the
   *  point it was on. Nothing here can produce a second one. */
  function placeDuck(square: string): void {
    if (!model.duck || !allowed(square, DUCK_SUBJECT)) return;
    model.duck.square = square;
  }

  function allowed(square: string, subject: EditorPlacementSubject): boolean {
    const problem = spec.placementProblem(square, subject, model);
    if (!problem) return true;
    notice = t(problem.key, translateParams(problem.params));
    return false;
  }

  /** The delete brush clears the point, whatever is standing on it. The duck is
   *  not in the piece map, so a board-only delete would leave it unremovable. */
  function deleteAt(square: string): void {
    model.board.delete(square);
    if (model.duck?.square === square) model.duck.square = null;
  }

  function movePiece(from: string, to: string): void {
    const piece = model.board.get(from);
    if (!piece) return;
    if (!placePiece(to, piece, from)) return;
    model.board.delete(from);
  }

  function counterSeedOf(
    fen: string,
    position: EditorModel,
  ): { placement: string; counters: FenCounters } | null {
    if (!spec.moveCounters) return null;
    const counters = readFenCounters(fen);
    return counters ? { placement: placementField(spec.toFen(position)), counters } : null;
  }

  function placementField(fen: string): string {
    return fen.trim().split(/\s+/)[0] ?? '';
  }

  /** The editor's FEN for the current position, with the carried counters. */
  function currentFen(): string {
    const fen = spec.toFen(model);
    const counters = carriedCounters(counterSeed, placementField(fen));
    return counters ? withFenCounters(fen, counters) : fen;
  }

  function loadFen(text: string): void {
    const parsed = spec.fromFen(text);
    if (!parsed) {
      fenError.textContent = t('editor.fenUnreadable', { variant: variantDisplayLabel(variant) });
      fenError.hidden = false;
      return;
    }
    const over = setProblem(parsed);
    if (over) {
      fenError.textContent = overFullMessage(over);
      fenError.hidden = false;
      return;
    }
    fenError.hidden = true;
    const next = settleDeal(parsed, spec, Math.random);
    counterSeed = counterSeedOf(text, next);
    replaceModel(next);
  }

  function freshStart(): EditorModel {
    return spec.dealt ? dealStart(spec, Math.random) : spec.start();
  }

  function fittingMode(): EditorMode {
    return isDealStart(model, spec) ? 'deal' : 'free';
  }

  /** A whole new position: it keeps the seat the author looks from, and opens in
   *  the mode that fits it. */
  function replaceModel(next: EditorModel): void {
    next.flipped = model.flipped;
    model = next;
    notice = null;
    setMode(fittingMode());
  }

  function setMode(next: EditorMode): void {
    mode = next;
    confirmingDeal = false;
    selected = null;
    if (mode === 'deal') brush = { kind: 'pointer' };
    update();
  }

  /** Starting deal holds the full start only, so any other position is replaced,
   *  and that is asked for on the page first. */
  function askForDeal(): void {
    if (isDealStart(model, spec)) {
      setMode('deal');
      return;
    }
    confirmingDeal = true;
    update();
    modes?.yes.focus();
  }

  function pointerOverBoard(): boolean {
    if (!lastPointer) return false;
    const rect = boardWrap.getBoundingClientRect();
    return (
      lastPointer.x >= rect.left &&
      lastPointer.x <= rect.right &&
      lastPointer.y >= rect.top &&
      lastPointer.y <= rect.bottom
    );
  }

  function renderedCellPx(): number {
    const box = spec.geometry.viewBox(model.flipped);
    const width = boardWrap.getBoundingClientRect().width || box.width;
    return (spec.geometry.hit / box.width) * width;
  }

  // ── Modes (dealt variants) ──────────────────────────────────────────────
  function buildModes(): {
    box: HTMLElement;
    inputs: Map<EditorMode, HTMLInputElement>;
    hint: HTMLElement;
    confirm: HTMLElement;
    yes: HTMLButtonElement;
  } {
    const box = document.createElement('div');
    box.className = 'editor-modes';
    const group = document.createElement('div');
    group.className = 'editor-segmented';
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', t('editor.mode'));
    const inputs = new Map<EditorMode, HTMLInputElement>();
    for (const [value, key] of [
      ['deal', 'editor.modeDeal'],
      ['free', 'editor.modeFree'],
    ] as const) {
      const label = document.createElement('label');
      label.className = 'editor-segmented__option';
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'editor-mode';
      input.value = value;
      input.addEventListener('change', () => {
        if (!input.checked) return;
        if (value === 'deal') askForDeal();
        else setMode('free');
      });
      label.append(input, document.createTextNode(t(key)));
      group.append(label);
      inputs.set(value, input);
    }
    const hint = document.createElement('p');
    hint.className = 'editor-modes__hint';
    hint.textContent = t('editor.dealHint');
    const confirm = document.createElement('div');
    confirm.className = 'editor-modes__confirm';
    confirm.setAttribute('role', 'alert');
    const message = document.createElement('p');
    message.textContent = t('editor.dealConfirm');
    const yes = button(t('editor.dealConfirmYes'), () => replaceModel(freshStart()));
    const no = button(t('editor.dealConfirmNo'), () => setMode('free'));
    confirm.append(message, yes, no);
    box.append(group, hint, confirm);
    return { box, inputs, hint, confirm, yes };
  }

  function renderMode(): void {
    if (!modes) return;
    // The switch stays on Free edit until the new deal is confirmed.
    for (const [value, input] of modes.inputs) input.checked = value === mode;
    modes.hint.hidden = mode !== 'deal';
    modes.confirm.hidden = !confirmingDeal;
    const deal = mode === 'deal';
    paletteStrip.hidden = deal;
    brushes.hidden = deal;
    shuffleButton.hidden = !deal;
    startButton.hidden = deal;
    clearButton.hidden = deal;
    actions.hidden = deal && !spec.flippable;
    page.dataset.mode = mode;
  }

  // ── Rendering ───────────────────────────────────────────────────────────
  function perspective(): EditorColor {
    return model.flipped ? spec.colors[1] : spec.colors[0];
  }

  function renderBoard(): void {
    const shown = draggingFrom ? cloneModel(model) : model;
    if (draggingFrom) shown.board.delete(draggingFrom);
    // The wrapper's width formula (editor.css) fits the board to the viewport
    // height, which needs the board's aspect ratio in CSS.
    const box = spec.geometry.viewBox(model.flipped);
    boardWrap.style.setProperty('--editor-board-aspect', (box.width / box.height).toFixed(4));
    boardSvg.innerHTML = spec.renderSvg(shown, perspective());
    renderHits();
  }

  function renderHits(): void {
    const box = spec.geometry.viewBox(model.flipped);
    const parts: HTMLElement[] = [];
    const hit = spec.geometry.hit;
    for (const square of squaresOf(spec)) {
      const { x, y } = spec.geometry.center(square, model.flipped);
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'editor-square';
      el.dataset.square = square;
      el.setAttribute('aria-label', square);
      el.style.left = `${((x - hit / 2 - box.minX) / box.width) * 100}%`;
      el.style.top = `${((y - hit / 2 - box.minY) / box.height) * 100}%`;
      el.style.width = `${(hit / box.width) * 100}%`;
      el.style.height = `${(hit / box.height) * 100}%`;
      if (square === selected) el.classList.add('is-selected');
      const piece = model.board.get(square);
      if (piece) el.classList.add('has-piece');
      // The board draws what is under each cover (renderSvg); this names it.
      if (piece?.faceDown && piece.identity) {
        el.setAttribute(
          'aria-label',
          t('editor.squareHidden', { square, piece: identityLabel(piece.identity) }),
        );
      }
      // Its own class, not `has-piece`: that one also means "draggable under the
      // pointer brush", and the duck is not in the piece map to drag.
      if (model.duck?.square === square) el.classList.add('has-duck');
      parts.push(el);
    }
    hits.replaceChildren(...parts);
    hits.dataset.brush = brush.kind;
    if (fixedSet) hits.dataset.fixedSet = selected ? 'holding' : 'idle';
  }

  function renderPalettes(): void {
    // A fixed set has nothing to add and nothing to delete.
    if (fixedSet) {
      paletteStrip.hidden = true;
      brushes.hidden = true;
      return;
    }
    const upper = spec.firstColorOnTop ? !model.flipped : model.flipped;
    const top = upper ? spec.colors[0] : spec.colors[1];
    const bottom = upper ? spec.colors[1] : spec.colors[0];
    fillPalette(paletteTop, top);
    fillPalette(paletteBottom, bottom);
    renderBrushes();
  }

  function fillPalette(container: HTMLElement, color: EditorColor): void {
    container.replaceChildren();
    container.setAttribute('aria-label', t('editor.palette', { color: t(COLOR_LABEL_KEY[color]) }));
    container.dataset.color = color;
    for (const entry of spec.palette(color)) container.append(paletteButton(entry));
  }

  function paletteButton(entry: EditorPaletteEntry): HTMLButtonElement {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'editor-palette__piece';
    const colorName = entry.piece.color ? t(COLOR_LABEL_KEY[entry.piece.color]) : '';
    const label = `${colorName} ${t(entry.labelKey)}`.trim();
    el.setAttribute('aria-label', label);
    el.title = label;
    el.dataset.role = entry.piece.faceDown ? 'face-down' : entry.piece.role;
    el.dataset.color = entry.piece.color ?? 'none';
    el.innerHTML = spec.ghostSvg(entry.piece);
    const active = brush.kind === 'piece' && samePiece(brush.piece, entry.piece);
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) el.classList.add('is-active');
    // The full set is on the board (#1309): the piece cannot be added, and the
    // control says why. aria-disabled rather than disabled, so the reason stays
    // reachable by hover and keyboard.
    const limit =
      !entry.piece.faceDown && entry.piece.role
        ? fullSetLimit(model, spec, { color: entry.piece.color, role: entry.piece.role })
        : null;
    if (limit) {
      const reason = fullSetMessage(limit);
      el.setAttribute('aria-disabled', 'true');
      el.classList.add('is-disabled');
      el.setAttribute('aria-label', `${label}. ${reason}`);
      el.title = reason;
    }
    el.addEventListener('click', () => {
      if (limit && !active) {
        notice = fullSetMessage(limit);
        renderNotice();
        notice = null;
        return;
      }
      // Clicking the active piece again drops back to the pointer.
      brush = active ? { kind: 'pointer' } : { kind: 'piece', piece: entry.piece };
      selected = null;
      renderPalettes();
      renderHits();
      renderIdentity();
    });
    return el;
  }

  function renderBrushes(): void {
    brushes.replaceChildren();
    brushes.append(
      brushButton('pointer', 'editor.brushPointer', pointerIcon()),
      // Both colourless brushes sit on this row rather than in either palette,
      // for the same reason: a palette is one seat's pieces, and neither the
      // face-down tile nor the duck belongs to a seat.
      ...(spec.tileEntry ? [paletteButton(spec.tileEntry)] : []),
      ...(spec.duckEntry ? [duckButton(spec.duckEntry)] : []),
      brushButton('delete', 'editor.brushDelete', deleteIcon()),
    );
  }

  /** The duck brush. Shaped like a palette button (it is a token you paint with,
   *  at token size) but it is not a palette entry: it has no colour and no
   *  piece, so `paletteButton` has nothing to build it from. */
  function duckButton(entry: EditorTokenEntry): HTMLButtonElement {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'editor-palette__piece';
    const label = t(entry.labelKey);
    el.setAttribute('aria-label', label);
    el.title = label;
    el.dataset.role = entry.role;
    el.dataset.color = 'none';
    el.innerHTML = entry.svg();
    const active = brush.kind === 'duck';
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) el.classList.add('is-active');
    el.addEventListener('click', () => {
      brush = active ? { kind: 'pointer' } : { kind: 'duck' };
      selected = null;
      renderPalettes();
      renderHits();
      renderIdentity();
    });
    return el;
  }

  function brushButton(kind: 'pointer' | 'delete', labelKey: I18nKey, icon: string): HTMLElement {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `editor-brush editor-brush--${kind}`;
    el.dataset.brush = kind;
    el.setAttribute('aria-label', t(labelKey));
    el.title = t(labelKey);
    el.innerHTML = icon;
    const active = brush.kind === kind;
    el.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (active) el.classList.add('is-active');
    el.addEventListener('click', () => {
      brush = { kind };
      selected = null;
      renderPalettes();
      renderHits();
      renderIdentity();
    });
    return el;
  }

  function identityLabel(identity: DealIdentity): string {
    return `${t(COLOR_LABEL_KEY[identity.color])} ${t(roleKey(spec, identity.role))}`;
  }

  /** Free edit's panel for the selected piece of a dealt variant: what is under a
   *  covered piece, and the one control that turns a piece over. */
  function renderIdentity(): void {
    const square = selected;
    const piece = square ? model.board.get(square) : undefined;
    identityBox.hidden = true;
    identityBox.replaceChildren();
    if (!spec.dealt || mode !== 'free' || brush.kind !== 'pointer' || !square || !piece) return;
    if (!piece.faceDown) {
      const cover = coverButton(square, piece);
      if (!cover) return;
      identityBox.append(cover);
      identityBox.hidden = false;
      return;
    }
    const title = document.createElement('p');
    title.className = 'editor-identity__title';
    title.textContent = t('editor.hiddenPiece', { square });
    const choices = document.createElement('div');
    choices.className = 'editor-identity__choices';
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', t('editor.hiddenChoices'));
    for (const { identity: choice, limit } of identityOptions(model, spec, square)) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'editor-palette__piece editor-identity__choice';
      el.dataset.color = choice.color;
      el.dataset.role = choice.role;
      const label = identityLabel(choice);
      el.setAttribute('aria-label', label);
      el.title = label;
      el.innerHTML = spec.ghostSvg({ faceDown: false, ...choice });
      const active = piece.identity?.color === choice.color && piece.identity.role === choice.role;
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active) el.classList.add('is-active');
      if (limit) {
        // Every one of this piece is already face-up (#1309). aria-disabled, as
        // on the palette, so the reason shows on hover.
        const reason = fullSetMessage(limit);
        el.setAttribute('aria-disabled', 'true');
        el.classList.add('is-disabled');
        el.setAttribute('aria-label', `${label}. ${reason}`);
        el.title = reason;
      } else {
        el.addEventListener('click', () => pickIdentity(square, choice));
      }
      choices.append(el);
    }
    identityBox.append(title, choices);
    const { identity } = piece;
    if (identity) {
      identityBox.append(turnOverButton('editor.reveal', square, { faceDown: false, ...identity }));
    }
    identityBox.hidden = false;
  }

  /** Turning a face-up piece down, or null when the variant never hides that
   *  piece (jieqi's generals). */
  function coverButton(
    square: string,
    piece: Extract<EditorPiece, { faceDown: false }>,
  ): HTMLButtonElement | null {
    const tile =
      spec.tileEntry?.piece ??
      spec.palette(piece.color).find((entry) => entry.piece.faceDown)?.piece;
    if (!tile || !spec.dealt?.roles.includes(piece.role)) return null;
    const covered = coveredPiece(model, spec, square, tile, Math.random);
    return covered && turnOverButton('editor.cover', square, covered);
  }

  function turnOverButton(labelKey: I18nKey, square: string, next: EditorPiece): HTMLButtonElement {
    const problem = spec.placementProblem(square, next, model);
    const reason = problem && t(problem.key, translateParams(problem.params));
    const el = button(t(labelKey), () => {
      if (reason) {
        notice = reason;
      } else {
        model.board.set(square, next);
        selected = null;
      }
      update();
    });
    el.classList.add('editor-identity__turn');
    if (reason) {
      el.setAttribute('aria-disabled', 'true');
      el.classList.add('is-disabled');
      el.title = reason;
    }
    return el;
  }

  function pickIdentity(square: string, identity: DealIdentity): void {
    nameIdentity(model, spec, square, identity);
    selected = null;
    update();
  }

  function renderTurn(): void {
    if (spec.openingTurn) {
      // The colours are bound by the first piece turned over, so the untouched
      // opening is the full covered start's only turn, and nothing else's.
      const untouched = isDealStart(model, spec);
      if (untouched) model.turn = '-';
      else if (model.turn === '-') model.turn = spec.colors[0];
      for (const [turn, { input, label }] of turnInputs) {
        input.disabled = untouched !== (turn === '-');
        label.title = !input.disabled
          ? ''
          : t(untouched ? 'editor.openingLocked' : 'editor.openingOnlyStart');
      }
    }
    for (const [turn, { input }] of turnInputs) input.checked = model.turn === turn;
  }

  /** Re-renders the variant's extras card. It reconciles the model with the
   *  board (rights the board cannot honour are dropped), so it runs before the
   *  FEN is written. Focus survives the re-render by element id. */
  function renderExtras(): void {
    if (!spec.extras) return;
    const active = document.activeElement;
    const focusId =
      active instanceof HTMLElement && extrasHolder.contains(active) && active.id
        ? active.id
        : null;
    const card = spec.extras(model, update);
    extrasHolder.replaceChildren(...(card ? [card] : []));
    extrasHolder.hidden = card === null;
    if (focusId) {
      const again = document.getElementById(focusId);
      if (again && extrasHolder.contains(again)) again.focus();
    }
  }

  function buildPracticeHandOff(): {
    box: HTMLElement;
    goal: HTMLSelectElement;
    side: HTMLSelectElement;
    link: HTMLAnchorElement;
  } {
    const box = document.createElement('div');
    box.className = 'editor-practice';
    const choice = (
      id: string,
      labelKey: I18nKey,
      options: [string, I18nKey][],
    ): [HTMLLabelElement, HTMLSelectElement] => {
      const label = document.createElement('label');
      label.className = 'editor-practice__label';
      label.htmlFor = id;
      label.textContent = t(labelKey);
      const select = document.createElement('select');
      select.id = id;
      select.className = 'editor-select';
      for (const [value, key] of options) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = t(key);
        select.append(option);
      }
      select.addEventListener('change', () => renderFenAndLink());
      return [label, select];
    };
    const [goalLabel, goal] = choice('editor-practice-goal', 'editor.practiceGoal', [
      ['mate', 'editor.practiceGoalMate'],
      ['draw', 'editor.practiceGoalDraw'],
    ]);
    const [sideLabel, side] = choice('editor-practice-side', 'editor.practiceSide', [
      ['red', 'editor.practiceSideRed'],
      ['black', 'editor.practiceSideBlack'],
    ]);
    const link = document.createElement('a');
    link.className = 'editor-btn editor-practice-link';
    link.textContent = t('editor.practicePlay');
    link.addEventListener('click', (event) => {
      if (link.getAttribute('aria-disabled') === 'true') event.preventDefault();
    });
    box.append(goalLabel, goal, sideLabel, side, link);
    return { box, goal, side, link };
  }

  function canonicalStart(fen: string): { ok: true; fen: string } | { ok: false; error: string } {
    return spec.normalize ? spec.normalize(fen) : normalizeStartFen(spec.id, fen);
  }

  function renderFenAndLink(): string {
    const fen = currentFen();
    fenInput.value = fen;
    const result = canonicalStart(fen);
    const error = result.ok ? null : result.error;
    const canonical = result.ok ? result.fen : null;
    // The href always carries the editor's FEN so the link is inspectable; the
    // control itself is inert until the variant parser accepts the position.
    for (const link of [analysisLink, mobileAnalysisLink]) {
      link.href = analysisHref(variant, canonical ?? fen);
      link.setAttribute('aria-disabled', error ? 'true' : 'false');
      link.classList.toggle('is-disabled', error !== null);
      if (error) link.setAttribute('tabindex', '-1');
      else link.removeAttribute('tabindex');
    }
    validation.hidden = error === null;
    validation.textContent = error ?? '';
    mobileValidation.hidden = error === null;
    mobileValidation.textContent = error ?? '';
    if (practice) {
      const goal = practice.goal.value as PracticePositionGoal;
      const side = practice.side.value === 'black' ? 'black' : 'red';
      const href = practicePositionHref(canonical ?? fen, goal, side);
      practice.link.href = href;
      // The practice page's own reader decides, so a position it would refuse
      // (a finished one included) is never offered as playable here.
      const playable =
        error === null &&
        parsePracticePositionParams(new URL(href, window.location.origin).searchParams).ok;
      practice.link.setAttribute('aria-disabled', playable ? 'false' : 'true');
      practice.link.classList.toggle('is-disabled', !playable);
      if (playable) practice.link.removeAttribute('tabindex');
      else practice.link.setAttribute('tabindex', '-1');
    }
    return fen;
  }

  /** ?fen= follows the position: replaced in place (no history entries), and
   *  removed at the start position so a fresh editor keeps a clean URL. A dealt
   *  variant always keeps it: its start is one deal among many. Slashes stay raw
   *  for a readable share link; URLSearchParams reads either form. */
  function syncUrl(fen: string): void {
    const params = new URLSearchParams(window.location.search);
    params.delete('fen');
    const rest = params.toString();
    const fenPart =
      !spec.dealt && fen === startFen ? '' : `fen=${encodeURIComponent(fen).replace(/%2F/g, '/')}`;
    const query = [rest, fenPart].filter(Boolean).join('&');
    const next = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) window.history.replaceState(window.history.state, '', next);
  }

  function fullSetMessage(limit: FullSetLimit): string {
    const piece = identityLabel(limit.identity);
    // A set with no deal has nothing face up: its pieces are all placed.
    if (!spec.dealt) return t('editor.fullSetPlaced', { piece, max: limit.max });
    return limit.max === 1
      ? t('editor.fullSetOne', { piece })
      : t('editor.fullSetMany', { piece, max: limit.max });
  }

  function overFullMessage(limit: FullSetLimit): string {
    return t('editor.fenOverFullSet', {
      piece: identityLabel(limit.identity),
      max: limit.max,
      count: limit.count,
    });
  }

  function renderNotice(): void {
    noticeEl.textContent = notice ?? '';
    noticeEl.hidden = notice === null;
  }

  function update(): void {
    // Captured pieces are what the board is missing (editor-deal.ts), so every
    // edit works them out again before anything is written.
    model = settleDeal(model, spec, Math.random);
    renderMode();
    renderTurn();
    renderBoard();
    renderIdentity();
    renderPalettes();
    renderExtras();
    syncUrl(renderFenAndLink());
    renderNotice();
    notice = null;
  }

  function turnLabel(turn: EditorTurn): string {
    return turn === '-' ? t('editor.opening') : t(COLOR_LABEL_KEY[turn]);
  }

  function translateParams(params: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(params)) {
      out[name] =
        value === 'red' || value === 'black' || value === 'white' || value === 'blue'
          ? t(COLOR_LABEL_KEY[value])
          : value;
    }
    return out;
  }

  update();
}

// ── Small DOM helpers ─────────────────────────────────────────────────────

function card(className: string): HTMLElement {
  const el = document.createElement('section');
  el.className = `editor-card ${className}`;
  return el;
}

function cardTitle(text: string): HTMLElement {
  const el = document.createElement('h3');
  el.className = 'editor-card__title';
  el.textContent = text;
  return el;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'editor-btn';
  el.textContent = label;
  el.addEventListener('click', onClick);
  return el;
}

function squaresOf(spec: EditorSpec): string[] {
  // A board that is not a full grid (Chinese checkers' star) lists its points.
  if (spec.squares) return [...spec.squares];
  const out: string[] = [];
  for (let rank = 1; rank <= spec.grammar.ranks; rank += 1) {
    for (let file = 0; file < spec.grammar.files; file += 1) {
      out.push(spec.grammar.square(file, rank));
    }
  }
  return out;
}

function roleKey(spec: EditorSpec, role: string): I18nKey {
  for (const color of spec.colors) {
    const entry = spec
      .palette(color)
      .find((item) => !item.piece.faceDown && item.piece.role === role);
    if (entry) return entry.labelKey;
  }
  return 'editor.role.piece';
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function pointerIcon(): string {
  return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 3l12 9-5.2 1.2L15 19l-2.6 1.2-2.2-5.8L6 18z" fill="currentColor"/></svg>';
}

function deleteIcon(): string {
  return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 7h12l-1 13H7z M9 4h6l1 2H8z" fill="currentColor"/></svg>';
}

export function renderEditorShellForPrerender(
  locale: Locale,
  variant: EditorVariantId,
): Promise<string> {
  return prerenderMount(locale, (root) => {
    const spec = editorSpec(variant);
    const heading = document.createElement('h1');
    heading.textContent = editorPageTitle(variant);
    root.append(heading, buildVariantPicker(variant, '/editor'));
    const line = (...parts: string[]): void => {
      const label = document.createElement('p');
      label.textContent = parts.join(' ');
      root.append(label);
    };
    // The visible controls in page order (mountEditorPage). The side-to-move
    // choices and the FEN box's start position are input labels and values,
    // so inert crawler HTML spells them out; the FEN is the board in notation.
    line(
      t('editor.sideToMove'),
      ...[...spec.colors, ...(spec.openingTurn ? (['-'] as const) : [])].map((turn) =>
        turn === '-' ? t('editor.opening') : t(COLOR_LABEL_KEY[turn]),
      ),
    );
    if (spec.note) line(t(spec.note));
    if (spec.dealt) {
      line(t('editor.modeDeal'), t('editor.modeFree'));
      line(t('editor.dealHint'));
      line(t('editor.shuffleDeal'));
    }
    line(t('editor.startPosition'));
    if (!spec.fixedSet) line(t('editor.clearBoard'));
    if (spec.flippable) line(t('editor.flipBoard'));
    line(t('editor.fenLabel'), spec.toFen(spec.start()));
    for (const key of ['editor.setFen', 'editor.copyFen', 'editor.analysisBoard'] as const)
      line(t(key));
    // Xiangqi only: the practice hand-off card (buildPracticeHandOff).
    if (variant === 'xiangqi') {
      line(t('editor.practiceGoal'), t('editor.practiceGoalMate'), t('editor.practiceGoalDraw'));
      line(t('editor.practiceSide'), t('editor.practiceSideRed'), t('editor.practiceSideBlack'));
      line(t('editor.practicePlay'));
    }
  });
}
