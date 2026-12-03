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
import { EDITOR_VARIANTS, type EditorVariantId } from './editor/editor-catalog.js';
import { chineseCheckersEnabled } from './feature-flags.js';
import { variantDisplayLabel } from './game-display.js';
import { gomokuOffered } from './gomoku-access.js';
import { t } from './i18n/catalog.js';
import { localizedHref } from './i18n/locale.js';
import { renderVariantMarker } from './variant-markers.js';
import { variantPublicSurfaceEnabled } from './variant-public-surfaces.js';
import { variantMiniIdForGameSpec } from './variants.js';

type AnalysisMount = (root: HTMLElement, picker: HTMLElement) => void | Promise<void>;

// Per-variant dynamic imports keep each board/review stack in its own chunk.
// Record over the union: adding a catalog member without a loader is a type
// error, and there is deliberately no default branch.
const LOADERS: Record<AnalysisVariantId, () => Promise<AnalysisMount>> = {
  xiangqi: () => import('./xiangqi-analysis-page.js').then((m) => m.mountXiangqiAnalysisPage),
  banqi: () => variantMount('banqi'),
  jungle: () => variantMount('jungle'),
  'jungle-flip': () => variantMount('jungle-flip'),
  'fortress-xiangqi': () => variantMount('fortress-xiangqi'),
  jieqi: () => variantMount('jieqi'),
  'dark-xiangqi': () => variantMount('dark-xiangqi'),
  'dark-chess': () => variantMount('dark-chess'),
  'duck-xiangqi': () => variantMount('duck-xiangqi'),
  'atomic-xiangqi': () => variantMount('atomic-xiangqi'),
  'crazyhouse-xiangqi': () => variantMount('crazyhouse-xiangqi'),
  gomoku: () => variantMount('gomoku'),
  'chinese-checkers': () => variantMount('chinese-checkers'),
};

function variantMount(id: Exclude<AnalysisVariantId, 'xiangqi'>): Promise<AnalysisMount> {
  return import('./variant-analysis.js').then(
    (m) => (root: HTMLElement, picker: HTMLElement) => m.mountVariantAnalysisPage(root, id, picker),
  );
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
    heading.textContent = t('analysis.pageTitle', { variant: variantDisplayLabel(variant) });
    root.prepend(heading);
  }
}

// The top-left variant dropdown (lichess analysis anatomy): the ONLY element in
// the left rail — [variant marker] [select], one bordered card. Switching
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
  const wrap = document.createElement('label');
  wrap.className = 'analysis-variant-picker';
  const icon = document.createElement('span');
  icon.className = 'analysis-variant-picker__icon';
  const miniId = variantMiniIdForGameSpec(current);
  if (miniId) icon.innerHTML = renderVariantMarker(miniId, { size: 28 });
  const select = document.createElement('select');
  select.className = 'analysis-variant-picker__select';
  select.setAttribute(
    'aria-label',
    t(basePath === '/editor' ? 'editor.variantPicker' : 'analysis.variantPicker'),
  );
  // Unlaunched variants are reachable by direct URL but are NOT offered here.
  // The dropdown is a public surface: listing a variant nobody has been told
  // about, and that has no bot to play it against, advertises it early. The
  // variant the reader is ALREADY on always stays in the list, or the picker
  // would show a selection it does not contain. Gomoku additionally requires
  // its admin/build gate: neither catalog membership nor being current may
  // bypass it, and an admitted admin can find it from any analysis board.
  // Chinese checkers is listed only with its build flag on (#1232).
  const offered = (basePath === '/editor' ? EDITOR_VARIANTS : ANALYSIS_VARIANTS).filter(
    (variant) =>
      variant.id === 'gomoku'
        ? gomokuOffered()
        : variant.id === 'chinese-checkers'
          ? chineseCheckersEnabled()
          : variant.id === current || variantPublicSurfaceEnabled(variant.id),
  );
  for (const variant of offered) {
    const option = document.createElement('option');
    option.value = variant.id;
    option.textContent = variantDisplayLabel(variant.id);
    select.append(option);
  }
  // Select AFTER the options are attached: pre-attach `option.selected = true`
  // is unreliable (jsdom resolves it to the wrong option entirely).
  select.value = current;
  select.addEventListener('change', () => {
    // A Chinese reader picking xiangqi lands on its zh URL; other variants
    // have English URLs only.
    window.location.assign(localizedHref(`${basePath}/${select.value}`));
  });
  wrap.append(icon, select);
  return wrap;
}

export function renderAnalysisShellForPrerender(
  locale: Locale,
  variant: AnalysisVariantId,
): Promise<string> {
  return prerenderMount(locale, (root) => {
    const heading = document.createElement('h1');
    heading.textContent = t('analysis.pageTitle', { variant: variantDisplayLabel(variant) });
    const edit = document.createElement('a');
    edit.textContent = t('analysis.editPosition');
    edit.href = localizedHref(`/editor/${variant}`, locale);
    root.append(heading, buildVariantPicker(variant));
    if (variant === 'xiangqi') root.append(xiangqiImportPanelCopy(locale));
    root.append(edit);
  });
}

// The text a visitor reads in the xiangqi board's FEN + moves boxes on first
// load (tree-review.ts createImportPanel): the FEN box holds the start
// position, the empty moves box shows its hint. Field values and placeholders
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
    line(t('analysis.setPosition')),
    line(t('replay.moves'), t('analysis.pasteGamePlaceholder')),
    line(t('analysis.importMoves')),
    editor,
  );
  return section;
}
