import { createInitialStandardXiangqiState, standardXiangqiEngineFen } from '@mistboard/game';
import type { Locale } from './i18n/locale.js';
import { prerenderMount } from './prerender-copy.js';
// Generic /analysis/<variant> entry: builds the variant dropdown (lichess's
// top-left variant select) and dispatches to the variant's analysis mount.
// The catalog (analysis-catalog.ts) is the fail-closed allowlist — main.ts only
// routes here for known slugs; the loader map below must cover every member of
// AnalysisVariantId or the build fails.

import './analysis-picker.css';
import { ANALYSIS_VARIANTS, type AnalysisVariantId } from './analysis-catalog.js';
import { EDITOR_VARIANTS, type EditorVariantId, isEditorVariant } from './editor/editor-catalog.js';
import { chineseCheckersEnabled } from './feature-flags.js';
import { ffqBanqiOffered } from './ffq-banqi-access.js';
import { variantDisplayLabel } from './game-display.js';
import { goOffered } from './go-access.js';
import { gomokuOffered } from './gomoku-access.js';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { renderVariantMarker } from './variant-markers.js';
import { variantPublicSurfaceEnabled } from './variant-public-surfaces.js';
import { variantMiniIdForGameSpec } from './variants.js';
import { xmjAnalysisOffered } from './xiangqi-mahjong-analysis-access.js';

type AnalysisMount = (root: HTMLElement, picker: HTMLElement) => void | Promise<void>;

// Per-variant dynamic imports keep each board/review stack in its own chunk.
// Record over the union: adding a catalog member without a loader is a type
// error, and there is deliberately no default branch.
const LOADERS: Record<AnalysisVariantId, () => Promise<AnalysisMount>> = {
  xiangqi: () => import('./xiangqi-analysis-page.js').then((m) => m.mountXiangqiAnalysisPage),
  banqi: () => variantMount('banqi'),
  'three-kingdoms-banqi': () => variantMount('three-kingdoms-banqi'),
  'ffq-banqi': () => variantMount('ffq-banqi'),
  jungle: () => variantMount('jungle'),
  'jungle-flip': () => variantMount('jungle-flip'),
  'fortress-xiangqi': () => variantMount('fortress-xiangqi'),
  jieqi: () => variantMount('jieqi'),
  'dark-xiangqi': () => variantMount('dark-xiangqi'),
  'dark-chess': () => variantMount('dark-chess'),
  'duck-xiangqi': () => variantMount('duck-xiangqi'),
  'atomic-xiangqi': () => variantMount('atomic-xiangqi'),
  'crazyhouse-xiangqi': () => variantMount('crazyhouse-xiangqi'),
  go: () => variantMount('go'),
  gomoku: () => variantMount('gomoku'),
  'xiangqi-mahjong': () => variantMount('xiangqi-mahjong'),
  'chinese-checkers': () => variantMount('chinese-checkers'),
};

function variantMount(id: Exclude<AnalysisVariantId, 'xiangqi'>): Promise<AnalysisMount> {
  return import('./variant-analysis.js').then(
    (m) => (root: HTMLElement, picker: HTMLElement) => m.mountVariantAnalysisPage(root, id, picker),
  );
}

// The page heading and the tab title share one string, built after the locale
// chunk loads so the title is in the same language as the board around it.
export function analysisPageTitle(variant: AnalysisVariantId): string {
  return t('analysis.pageTitle', { variant: variantDisplayLabel(variant) });
}

export async function mountAnalysisPage(
  root: HTMLElement,
  variant: AnalysisVariantId,
): Promise<void> {
  // Shared visual contract for every standalone analysis board. Review/postgame
  // pages use the same scaffold but keep their own board perimeter treatment.
  root.classList.add('analysis-route');
  const mount = await LOADERS[variant]();
  await mount(root, buildVariantPicker(variant));
  // A gated board may already have an unavailable-page heading.
  if (!root.querySelector('h1')) {
    const heading = document.createElement('h1');
    heading.className = 'visually-hidden';
    heading.textContent = analysisPageTitle(variant);
    root.prepend(heading);
  }
}

// The top-left variant dropdown (lichess analysis anatomy): the ONLY element in
// the left rail — [variant marker] [name] [caret], one bordered card. Switching
// navigates to the target board fresh (seeded ?moves= / ?fen= links are
// variant-specific, so the query is dropped deliberately).
//
// The board editor (/editor) shares the picker; it passes its own base path and
// gets its own SHORTER list, because the editor covers a subset of the analysis
// catalog (editor-catalog.ts). Listing an editor-less variant in the editor's
// dropdown would offer the reader a 404. The overloads make the pairing a type
// error rather than a convention: an '/editor' picker only accepts an
// EditorVariantId.
export function buildVariantPicker(current: AnalysisVariantId): HTMLElement;
export function buildVariantPicker(current: AnalysisVariantId, basePath: '/analysis'): HTMLElement;
export function buildVariantPicker(current: EditorVariantId, basePath: '/editor'): HTMLElement;
export function buildVariantPicker(
  current: AnalysisVariantId,
  basePath: '/analysis' | '/editor' = '/analysis',
): HTMLElement {
  // Unlaunched variants are reachable by direct URL but are NOT offered here.
  // The dropdown is a public surface: listing a variant nobody has been told
  // about, and that has no bot to play it against, advertises it early. The
  // variant the reader is ALREADY on always stays in the list, or the picker
  // would show a selection it does not contain. Gomoku additionally requires
  // its admin/build gate: neither catalog membership nor being current may
  // bypass it, and an admitted admin can find it from any analysis board.
  // Fanfanqi likewise requires ffqBanqiOffered() (the build flag, and admin
  // until it is public). Xiangqi Mahjong's board asks xmjAnalysisOffered()
  // (admin only), even on its own page. Chinese Checkers is listed only with
  // its build flag on (#1232), and Go with goOffered() (#1231).
  const offered = (basePath === '/editor' ? EDITOR_VARIANTS : ANALYSIS_VARIANTS).filter(
    (variant) =>
      variant.id === 'gomoku'
        ? gomokuOffered()
        : variant.id === 'ffq-banqi'
          ? ffqBanqiOffered()
          : variant.id === 'xiangqi-mahjong'
            ? xmjAnalysisOffered()
            : variant.id === 'chinese-checkers'
              ? chineseCheckersEnabled()
              : variant.id === 'go'
                ? goOffered()
                : variant.id === current || variantPublicSurfaceEnabled(variant.id),
  );
  return variantPickerDropdown({
    current,
    label: t(basePath === '/editor' ? 'editor.variantPicker' : 'analysis.variantPicker'),
    // The list (13 boards and more for an admin) opens as two columns so it
    // fits a laptop screen without a scroll of its own, on /analysis and
    // /editor alike.
    columns: 2,
    // A Chinese reader stays on the zh URL of the board they pick (every
    // launched analysis board with zh pages has one; the rest fall back to
    // English).
    options: offered.map((variant) => ({
      id: variant.id,
      label: variantDisplayLabel(variant.id),
      href: localizedHref(`${basePath}/${variant.id}`),
    })),
  });
}

let pickerSerial = 0;

// The two-column list is wider than the button and grows to the right. Where
// the button sits on the right of the page (a tablet's stacked layout), that
// would run off the screen, so the list lines up with the button's right edge
// instead. A phone's bottom sheet (position: fixed) spans the screen already.
function alignListEnd(wrap: HTMLElement, list: HTMLElement): void {
  wrap.classList.remove('analysis-variant-picker--align-end');
  if (getComputedStyle(list).position === 'fixed') return;
  const viewportRight = document.documentElement.clientWidth || window.innerWidth;
  if (list.getBoundingClientRect().right > viewportRight - 8) {
    wrap.classList.add('analysis-variant-picker--align-end');
  }
}

/** Rows in each column when `count` options fill `columns` columns top to
 *  bottom, then left to right (reading order stays the catalog order). */
export function pickerRowsPerColumn(count: number, columns: number): number {
  return Math.max(1, Math.ceil(count / Math.max(1, columns)));
}

/** ArrowLeft/ArrowRight in a column-filled list: the same row of the
 *  neighbouring column. Moving right into a shorter last column lands on its
 *  last row; past the first or last column it stays put. */
export function pickerColumnMove(
  index: number,
  direction: 'left' | 'right',
  count: number,
  rows: number,
): number {
  if (index < 0 || count <= 0) return index;
  const column = Math.floor(index / rows);
  const lastColumn = Math.floor((count - 1) / rows);
  if (direction === 'left') return column > 0 ? index - rows : index;
  return column < lastColumn ? Math.min(index + rows, count - 1) : index;
}

function variantIcon(id: AnalysisVariantId, size: number): HTMLSpanElement {
  const icon = document.createElement('span');
  icon.className = 'analysis-variant-picker__icon';
  icon.setAttribute('aria-hidden', 'true');
  const miniId = variantMiniIdForGameSpec(id);
  if (miniId) {
    icon.innerHTML = renderVariantMarker(miniId, {
      size,
      label: t('analysis.variantMarker', { variant: variantDisplayLabel(id) }),
    });
  }
  return icon;
}

// The picker is a button naming the current variant that opens a styled list
// over a page dimmer (#1292); a native <select> drew the system menu. Each row
// is a link to that variant's board, so middle-click opens a tab and crawlers
// follow it. Keyboard: Enter, Space or ArrowDown opens on the current row;
// arrows, Home and End move; Enter or Space picks; Escape or Tab closes, Escape
// returning focus to the button; in a two-column list ArrowLeft and ArrowRight
// cross columns. A click on the dimmer closes it. Every
// listener lives on the picker's own elements, so a re-mounted board leaves
// nothing behind on the document.
function variantPickerDropdown(opts: {
  current: AnalysisVariantId;
  label: string;
  options: Array<{ id: AnalysisVariantId; label: string; href: string }>;
  columns: number;
}): HTMLElement {
  const listId = `analysis-variant-picker-${++pickerSerial}`;
  const currentLabel = opts.options.find((option) => option.id === opts.current)?.label ?? '';
  const wrap = document.createElement('div');
  wrap.className = 'analysis-variant-picker';
  const columns = Math.min(opts.columns, opts.options.length);
  const rowsPerColumn = pickerRowsPerColumn(opts.options.length, columns);
  if (columns > 1) wrap.classList.add('analysis-variant-picker--columns');

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'analysis-variant-picker__button';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', listId);
  button.setAttribute('aria-label', `${opts.label}: ${currentLabel}`);
  const name = document.createElement('span');
  name.className = 'analysis-variant-picker__label';
  name.textContent = currentLabel;
  const caret = document.createElement('span');
  caret.className = 'analysis-variant-picker__caret';
  caret.setAttribute('aria-hidden', 'true');
  button.append(variantIcon(opts.current, 28), name, caret);

  const dimmer = document.createElement('div');
  dimmer.className = 'analysis-variant-picker__dimmer';
  dimmer.hidden = true;

  const list = document.createElement('div');
  list.className = 'analysis-variant-picker__list';
  list.id = listId;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', opts.label);
  list.hidden = true;
  // The stylesheet lays the rows out top to bottom in this many rows per column.
  list.style.setProperty('--picker-rows', String(rowsPerColumn));
  const rows = opts.options.map((option) => {
    const row = document.createElement('a');
    const isCurrent = option.id === opts.current;
    row.className = isCurrent
      ? 'analysis-variant-picker__option analysis-variant-picker__option--current'
      : 'analysis-variant-picker__option';
    row.href = option.href;
    row.dataset.variant = option.id;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
    row.tabIndex = -1;
    const text = document.createElement('span');
    text.textContent = option.label;
    row.append(variantIcon(option.id, 24), text);
    return row;
  });
  list.append(...rows);

  const isOpen = (): boolean => !list.hidden;
  const focusRow = (index: number): void => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    row?.focus();
    row?.scrollIntoView?.({ block: 'nearest' });
  };
  const open = (): void => {
    list.hidden = false;
    dimmer.hidden = false;
    wrap.classList.add('analysis-variant-picker--open');
    button.setAttribute('aria-expanded', 'true');
    if (columns > 1) alignListEnd(wrap, list);
    focusRow(
      Math.max(
        0,
        rows.findIndex((row) => row.dataset.variant === opts.current),
      ),
    );
  };
  const close = (returnFocus: boolean): void => {
    if (!isOpen()) return;
    list.hidden = true;
    dimmer.hidden = true;
    wrap.classList.remove('analysis-variant-picker--open');
    button.setAttribute('aria-expanded', 'false');
    if (returnFocus) button.focus();
  };

  button.addEventListener('click', () => (isOpen() ? close(true) : open()));
  button.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      open();
    }
    // Enter and Space fire the button's click.
  });
  dimmer.addEventListener('click', () => close(true));
  list.addEventListener('keydown', (event) => {
    const index = rows.indexOf(document.activeElement as HTMLAnchorElement);
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        focusRow(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        focusRow(index - 1);
        break;
      case 'ArrowLeft':
      case 'ArrowRight':
        if (columns < 2) break;
        event.preventDefault();
        focusRow(
          pickerColumnMove(
            index,
            event.key === 'ArrowLeft' ? 'left' : 'right',
            rows.length,
            rowsPerColumn,
          ),
        );
        break;
      case 'Home':
        event.preventDefault();
        focusRow(0);
        break;
      case 'End':
        event.preventDefault();
        focusRow(rows.length - 1);
        break;
      case 'Escape':
        event.preventDefault();
        close(true);
        break;
      case 'Tab':
        close(false);
        break;
      case 'Enter':
      case ' ': {
        const row = rows[index];
        if (!row) break;
        event.preventDefault();
        // Picking the board you are on just closes the list.
        if (row.dataset.variant === opts.current) close(true);
        else window.location.assign(row.href);
        break;
      }
    }
  });
  // A pointer click on a row follows its link; on the current row it closes.
  // The pointer and the keyboard share one highlight: hovering a row focuses it.
  for (const row of rows) {
    row.addEventListener('pointermove', () => {
      if (document.activeElement !== row) row.focus({ preventScroll: true });
    });
    row.addEventListener('click', (event) => {
      if (row.dataset.variant !== opts.current) return;
      event.preventDefault();
      close(true);
    });
  }
  // Focus leaving the picker (a tap elsewhere without the dimmer, a screen
  // reader jump) closes the list.
  wrap.addEventListener('focusout', (event) => {
    const next = event.relatedTarget as Node | null;
    if (next && !wrap.contains(next)) close(false);
  });

  wrap.append(button, dimmer, list);
  return wrap;
}

export function renderAnalysisShellForPrerender(
  locale: Locale,
  variant: AnalysisVariantId,
): Promise<string> {
  return prerenderMount(locale, (root) => {
    const heading = document.createElement('h1');
    heading.textContent = analysisPageTitle(variant);
    root.append(heading, buildVariantPicker(variant));
    if (variant === 'xiangqi') root.append(xiangqiImportPanelCopy(locale));
    // Only a variant with an editor links one: /editor/<slug> 404s otherwise.
    if (isEditorVariant(variant)) {
      const edit = document.createElement('a');
      edit.textContent = t('analysis.editPosition');
      edit.href = localizedHref(`/editor/${variant}`, locale);
      root.append(edit);
    }
  });
}

// The text a visitor reads in the xiangqi board's FEN + moves boxes on first
// load (tree-review.ts createImportPanel): the FEN box holds the start
// position, the empty moves box shows its hint. Both apply on Enter, so there
// is no button text to spell out (the Import button shows only on focus). Field values and placeholders
// are attributes, so inert crawler HTML spells them out as text; the FEN (the
// same engine spelling xiangqi-review.ts mirrors into the box) is the
// board position in notation.
function xiangqiImportPanelCopy(locale: Locale): HTMLElement {
  const section = document.createElement('section');
  const line = (...parts: string[]): HTMLParagraphElement => {
    const p = document.createElement('p');
    p.textContent = parts.join(' ');
    return p;
  };
  const editor = document.createElement('a');
  editor.textContent = t('analysis.openBoardEditor');
  editor.href = localizedHref('/editor/xiangqi', locale);
  section.append(
    line(
      t('analysis.fen'),
      standardXiangqiEngineFen(createInitialStandardXiangqiState('analysis')),
    ),
    line(t('replay.moves'), t('analysis.pasteGamePlaceholder')),
    editor,
  );
  return section;
}
