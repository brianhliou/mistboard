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
// button. The address bar follows the position (?fen=, replaced, never pushed)
// so a reload keeps it and the URL is the share link; the start position keeps
// the URL clean.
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
import { variantDisplayLabel } from '../game-display.js';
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
  completeDeal,
  type DealIdentity,
  type FullSetLimit,
  fullSetLimit,
  hasIdentity,
  identityOptions,
  overFullSet,
  repairDeal,
  seededRng,
  setIdentity,
  shuffledDeal,
} from './editor-deal.js';
import {
  capturedKey,
  cloneModel,
  DUCK_SUBJECT,
  type EditorColor,
  type EditorPiece,
  type EditorPlacementSubject,
  type EditorTurn,
  samePiece,
} from './editor-model.js';
import {
  COLOR_LABEL_KEY,
  type EditorPaletteEntry,
  type EditorSpec,
  type EditorTokenEntry,
  editorSpec,
  faceDownCounts,
  poolRows,
} from './editor-specs.js';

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

export function mountEditorPage(
  root: HTMLElement,
  variant: EditorVariantId,
  options: EditorPageOptions = {},
): void {
  const spec = editorSpec(variant);
  spec.installStyles();
  const locale = currentLocale();
  root.replaceChildren();
  root.classList.add('landing-page', 'editor-route');
  root.append(buildNav(locale));
  const heading = document.createElement('h1');
  heading.className = 'visually-hidden';
  heading.textContent = t('editor.pageTitle', { variant: variantDisplayLabel(variant) });
  root.append(heading);

  const seed = options.fen ?? new URLSearchParams(window.location.search).get('fen');
  const read = seed ? spec.fromFen(seed) : null;
  // A linked position past the full set (#1309) is refused like a pasted one:
  // the editor opens on the start position and says why under the FEN box.
  const seedOverFull = read ? overFullSet(read, spec) : null;
  const seeded = seedOverFull ? null : read;
  let model = seeded ?? spec.start();
  const startFen = spec.toFen(spec.start());
  let brush: Brush = { kind: 'pointer' };
  let selected: string | null = null;
  let draggingFrom: string | null = null;
  let notice: string | null = null;
  let lastPointer: { x: number; y: number } | null = null;
  // The dealt variants draw their unset face-down pieces from one seed per page
  // (#1308): the same position gets the same fill on every render, so the
  // analysis link no longer re-deals each time anything re-renders.
  let dealSeed = nextDealSeed();
  // normalizeStartFen samples a five-field deal with Math.random; one answer per
  // FEN text keeps a position that must stay five-field (a jieqi pool holding
  // pieces captured while dark) stable too.
  const canonicalCache = new Map<string, ReturnType<typeof normalizeStartFen>>();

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
  toolbar.append(brushes);
  const noticeEl = document.createElement('p');
  noticeEl.className = 'editor-notice';
  noticeEl.setAttribute('role', 'status');
  // The hidden-identity picker (#1308): shown while a face-down piece is
  // selected under the pointer brush, below the board on every layout.
  const identityBox = document.createElement('div');
  identityBox.className = 'editor-identity';
  identityBox.hidden = true;
  centre.append(paletteStrip, boardSlot, toolbar, noticeEl, identityBox);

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
  const turnInputs = new Map<EditorTurn, HTMLInputElement>();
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
    turnInputs.set(turn, input);
  }
  turnCard.append(turnTitle, turnGroup);

  // The variant's extras card (fog chess: castling + en passant), if any.
  const extrasHolder = document.createElement('div');
  extrasHolder.className = 'editor-extras';
  extrasHolder.hidden = !spec.extras;

  // Board actions.
  const actions = document.createElement('div');
  actions.className = 'editor-actions';
  const startButton = button(t('editor.startPosition'), () => {
    const flipped = model.flipped;
    model = spec.start();
    model.flipped = flipped;
    selected = null;
    notice = null;
    update();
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
  flipButton.disabled = !spec.flippable;
  // Shuffle (#1309): on the untouched start of a dealt variant, deal the hidden
  // pieces again. Every identity is cleared and a fresh random deal is written
  // onto the face-down pieces, so the position stays and the deal (the FEN's
  // sixth field, the picker, the analysis link) changes. Absent (not disabled)
  // on any other position.
  const shuffleButton = button(t('editor.shuffleDeal'), () => {
    model = shuffledDeal(model, spec, Math.random) ?? model;
    dealSeed = nextDealSeed();
    selected = null;
    notice = null;
    update();
  });
  shuffleButton.classList.add('editor-shuffle');
  shuffleButton.title = t(
    spec.id === 'jieqi' ? 'editor.shuffleDealHintJieqi' : 'editor.shuffleDealHint',
  );
  shuffleButton.hidden = true;
  actions.append(startButton, clearButton, flipButton, ...(spec.dealt ? [shuffleButton] : []));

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

  // Hidden-deal bookkeeping (dealt variants only).
  const poolCard = spec.dealt ? card('editor-pool') : null;
  const poolBody = document.createElement('div');
  poolBody.className = 'editor-pool__rows';
  const poolStatus = document.createElement('p');
  poolStatus.className = 'editor-pool__status';
  poolStatus.setAttribute('role', 'status');
  if (poolCard) poolCard.append(cardTitle(t('editor.notOnBoard')), poolBody, poolStatus);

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

  rightRail.append(
    turnCard,
    extrasHolder,
    actions,
    fenCard,
    ...(poolCard ? [poolCard] : []),
    ctaCard,
  );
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
    canDragFrom: (square) => brush.kind === 'pointer' && model.board.has(square),
    ghostHtml: (square) => {
      const piece = model.board.get(square);
      return piece ? spec.ghostSvg(piece) : null;
    },
    onDragStart: (from) => {
      draggingFrom = from;
      selected = null;
      renderBoard();
    },
    onDrop: (from, to) => {
      draggingFrom = null;
      if (to) {
        movePiece(from, to);
      } else if (!pointerOverBoard()) {
        // Dropped off the board: the piece comes off. Dropping it back where it
        // was (or anywhere over the board with no square under it) is a cancel.
        model.board.delete(from);
      }
      update();
    },
  });

  function clickSquare(square: string): void {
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
      if (selected !== square) movePiece(selected, square);
      selected = null;
      update();
      return;
    }
    if (model.board.has(square)) selected = square;
    update();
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
    model.board.set(square, piece);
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

  function loadFen(text: string): void {
    const parsed = spec.fromFen(text);
    if (!parsed) {
      fenError.textContent = t('editor.fenUnreadable', { variant: variantDisplayLabel(variant) });
      fenError.hidden = false;
      return;
    }
    const over = overFullSet(parsed, spec);
    if (over) {
      fenError.textContent = overFullMessage(over);
      fenError.hidden = false;
      return;
    }
    fenError.hidden = true;
    parsed.flipped = model.flipped;
    model = parsed;
    selected = null;
    notice = null;
    update();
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
      // A face-down piece whose identity the author set carries that piece's
      // own art in its corner; an unset one stays plain (drawn at hand-off).
      if (piece?.faceDown && piece.identity) {
        el.classList.add('has-identity');
        el.setAttribute(
          'aria-label',
          t('editor.squareHidden', { square, piece: identityLabel(piece.identity) }),
        );
        const badge = document.createElement('span');
        badge.className = 'editor-square__identity';
        badge.setAttribute('aria-hidden', 'true');
        badge.innerHTML = spec.ghostSvg({ faceDown: false, ...piece.identity });
        el.append(badge);
      }
      // Its own class, not `has-piece`: that one also means "draggable under the
      // pointer brush", and the duck is not in the piece map to drag.
      if (model.duck?.square === square) el.classList.add('has-duck');
      parts.push(el);
    }
    hits.replaceChildren(...parts);
    hits.dataset.brush = brush.kind;
  }

  function renderPalettes(): void {
    const top = model.flipped ? spec.colors[0] : spec.colors[1];
    const bottom = model.flipped ? spec.colors[1] : spec.colors[0];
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

  /** What is under the selected face-down piece: the pieces the pool still has
   *  free plus its own, never more of one than the pool holds, or Random. */
  function renderIdentity(): void {
    const square = selected;
    const piece = square ? model.board.get(square) : undefined;
    if (!spec.dealt || brush.kind !== 'pointer' || !square || !piece?.faceDown) {
      identityBox.hidden = true;
      identityBox.replaceChildren();
      return;
    }
    const title = document.createElement('p');
    title.className = 'editor-identity__title';
    title.textContent = t('editor.hiddenPiece', { square });
    const hint = document.createElement('p');
    hint.className = 'editor-identity__hint';
    hint.textContent = t('editor.hiddenPieceHint');
    const choices = document.createElement('div');
    choices.className = 'editor-identity__choices';
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', t('editor.hiddenChoices'));
    const random = button(t('editor.hiddenRandom'), () => pickIdentity(square, null));
    random.classList.add('editor-identity__random');
    random.setAttribute('aria-pressed', piece.identity ? 'false' : 'true');
    if (!piece.identity) random.classList.add('is-active');
    choices.append(random);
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
        // Every one of this piece is already on the board, face-up or named
        // under another face-down piece (#1309).
        // aria-disabled, as on the palette, so the reason shows on hover.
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
    identityBox.replaceChildren(title, hint, choices);
    identityBox.hidden = false;
  }

  function pickIdentity(square: string, identity: DealIdentity | null): void {
    setIdentity(model, square, identity);
    selected = null;
    update();
  }

  function renderTurn(): void {
    // The untouched opening exists only while every tile is still face-down.
    const openingInput = turnInputs.get('-');
    if (openingInput) {
      const anyRevealed = [...model.board.values()].some((piece) => !piece.faceDown);
      openingInput.disabled = anyRevealed;
      if (anyRevealed && model.turn === '-') model.turn = spec.colors[0];
    }
    for (const [turn, input] of turnInputs) input.checked = model.turn === turn;
  }

  function renderPool(): void {
    if (!poolCard || !spec.dealt) return;
    poolBody.replaceChildren();
    const rows = poolRows(model, spec);
    for (const color of spec.colors) {
      const group = document.createElement('div');
      group.className = 'editor-pool__group';
      group.dataset.color = color;
      const heading = document.createElement('h4');
      heading.className = 'editor-pool__color';
      heading.textContent = t(COLOR_LABEL_KEY[color]);
      const groupHeader = document.createElement('div');
      groupHeader.className = 'editor-pool__header';
      const remainingLabel = document.createElement('span');
      remainingLabel.textContent = t('editor.remaining');
      const capturedLabel = document.createElement('span');
      capturedLabel.textContent = t('editor.captured');
      groupHeader.append(heading, remainingLabel, capturedLabel);
      group.append(groupHeader);
      for (const row of rows.filter((entry) => entry.color === color)) {
        const line = document.createElement('div');
        line.className = 'editor-pool__row';
        line.dataset.role = row.role;
        const name = document.createElement('span');
        name.className = 'editor-pool__role';
        const icon = document.createElement('span');
        icon.className = 'editor-pool__piece';
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = spec.ghostSvg({ faceDown: false, color, role: row.role });
        const roleName = document.createElement('span');
        roleName.textContent = t(roleKey(spec, row.role));
        name.append(icon, roleName);
        const remaining = document.createElement('span');
        remaining.className = 'editor-pool__remaining';
        remaining.title = t('editor.remaining');
        remaining.textContent = String(row.remaining);
        const stepper = document.createElement('span');
        stepper.className = 'editor-stepper';
        stepper.title = t('editor.captured');
        const minus = stepButton('-', t('editor.fewerCaptured'), row.captured <= 0, () =>
          setCaptured(row.color, row.role, row.captured - 1, row.remaining),
        );
        const count = document.createElement('span');
        count.className = 'editor-stepper__count';
        count.textContent = String(row.captured);
        const plus = stepButton('+', t('editor.moreCaptured'), row.captured >= row.remaining, () =>
          setCaptured(row.color, row.role, row.captured + 1, row.remaining),
        );
        stepper.append(minus, count, plus);
        line.append(name, remaining, stepper);
        group.append(line);
      }
      poolBody.append(group);
    }
    const tiles = faceDownCounts(model);
    const pool = rows.reduce((sum, row) => sum + row.pool, 0);
    poolStatus.textContent = t('editor.poolStatus', { tiles: tiles.total, pieces: pool });
  }

  function setCaptured(color: EditorColor, role: string, next: number, max: number): void {
    const value = Math.max(0, Math.min(max, next));
    const key = capturedKey(color, role);
    if (value === 0) model.captured.delete(key);
    else model.captured.set(key, value);
    update();
  }

  /** The editor's own checks, ahead of the variant parser: a pool that does not
   *  match the face-down tiles is a position no parser will accept. */
  function localProblem(): string | null {
    if (!spec.dealt) return null;
    const rows = poolRows(model, spec);
    const tiles = faceDownCounts(model);
    if (spec.grammar.faceDown === 'coloured') {
      for (const color of spec.colors) {
        const onBoard = tiles.byColor[color] ?? 0;
        const pooled = rows
          .filter((row) => row.color === color)
          .reduce((sum, row) => sum + row.pool, 0);
        if (onBoard !== pooled) {
          return t('editor.poolMismatchColor', {
            color: t(COLOR_LABEL_KEY[color]),
            tiles: onBoard,
            pieces: pooled,
          });
        }
      }
      return null;
    }
    const pooled = rows.reduce((sum, row) => sum + row.pool, 0);
    return tiles.total === pooled ? null : t('editor.poolMismatch');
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

  /** The editor's FEN and the FEN the hand-off links carry. With no identity
   *  set, the box keeps the public five fields; the links always carry a full
   *  deal (the set identities plus the seeded fill) so analysis opens on the
   *  exact position the editor shows. Jieqi spells an unset piece `?`, so its
   *  box keeps unset pieces unset; the flip variants cannot, so once any
   *  identity is set their box writes the whole stable deal. */
  function editorFens(): { fen: string; handOff: string } {
    if (!spec.dealt) {
      const fen = spec.toFen(model);
      return { fen, handOff: fen };
    }
    const filled = completeDeal(model, spec, seededRng(dealSeed));
    const fen =
      hasIdentity(model) && filled && !spec.dealt.unknownChar
        ? spec.toFen(filled)
        : spec.toFen(model);
    return { fen, handOff: filled ? spec.toFen(filled) : fen };
  }

  function canonicalStart(fen: string): ReturnType<typeof normalizeStartFen> {
    const cached = canonicalCache.get(fen);
    if (cached) return cached;
    const result = normalizeStartFen(spec.id, fen);
    canonicalCache.set(fen, result);
    return result;
  }

  function renderFenAndLink(): string {
    const { fen, handOff } = editorFens();
    fenInput.value = fen;
    const problem = localProblem();
    const result = canonicalStart(handOff);
    const error = problem ?? (result.ok ? null : result.error);
    const canonical = result.ok && !problem ? result.fen : null;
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
    // The pool status line doubles as the mismatch marker on the dealt variants.
    poolStatus.classList.toggle('is-error', problem !== null);
    return fen;
  }

  /** ?fen= follows the position: replaced in place (no history entries), and
   *  removed at the start position so a fresh editor keeps a clean URL. Slashes
   *  stay raw for a readable share link; URLSearchParams reads either form. */
  function syncUrl(fen: string): void {
    const params = new URLSearchParams(window.location.search);
    params.delete('fen');
    const rest = params.toString();
    const fenPart = fen === startFen ? '' : `fen=${encodeURIComponent(fen).replace(/%2F/g, '/')}`;
    const query = [rest, fenPart].filter(Boolean).join('&');
    const next = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) window.history.replaceState(window.history.state, '', next);
  }

  function fullSetMessage(limit: FullSetLimit): string {
    const piece = identityLabel(limit.identity);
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

  /** Shuffle is offered on the untouched start only: the editor's public FEN
   *  (the five fields, whatever identities are set) is the start's. */
  function renderShuffle(): void {
    if (!spec.dealt) return;
    const publicOf = (fen: string): string => fen.split(' ').slice(0, 5).join(' ');
    shuffleButton.hidden = publicOf(spec.toFen(model)) !== publicOf(startFen);
  }

  function renderNotice(): void {
    noticeEl.textContent = notice ?? '';
    noticeEl.hidden = notice === null;
  }

  function update(): void {
    // An edit can leave an identity the pool no longer holds (a revealed piece
    // placed, a captured count raised); drop it before anything is written.
    repairDeal(model, spec);
    renderTurn();
    renderBoard();
    renderIdentity();
    renderPalettes();
    renderPool();
    renderExtras();
    renderShuffle();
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
        value === 'red' || value === 'black' || value === 'white'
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

/** A fresh seed for the unset pieces' fill; Shuffle draws one per press. */
function nextDealSeed(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'editor-btn';
  el.textContent = label;
  el.addEventListener('click', onClick);
  return el;
}

function stepButton(
  glyph: string,
  label: string,
  disabled: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'editor-stepper__button';
  el.textContent = glyph;
  el.setAttribute('aria-label', label);
  el.disabled = disabled;
  el.addEventListener('click', onClick);
  return el;
}

function squaresOf(spec: EditorSpec): string[] {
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
    heading.textContent = t('editor.pageTitle', { variant: variantDisplayLabel(variant) });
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
    for (const key of ['editor.startPosition', 'editor.clearBoard', 'editor.flipBoard'] as const)
      line(t(key));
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
