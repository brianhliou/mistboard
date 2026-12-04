// The analysis board's phone chrome (#576, #1312): a labelled bottom bar, an
// engine row that mirrors the engine panel while it runs, and a More sheet in
// three groups that carries the menu, the FEN/moves import block and the
// engine card.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { t } from '../i18n/catalog.js';
import {
  type AnalysisPhoneBar,
  type AnalysisPhoneEngine,
  collapseOnPhone,
  createAnalysisPhoneBar,
  type ToolsGroup,
} from './analysis-phone-bar.js';
import type { ReviewMenuItem } from './review-controls.js';

/** A stand-in for engine-panel.ts: the DOM the bar reads, and setOn firing the
 *  panel's onToggle the way the real one does. */
function fakeEngine(supported = true): AnalysisPhoneEngine & { bind(bar: AnalysisPhoneBar): void } {
  const el = document.createElement('section');
  el.className = 'engine-panel';
  el.innerHTML =
    '<span class="engine-panel__eval">–</span><span class="engine-panel__sub">in local browser</span><ol class="engine-panel__lines"></ol>';
  let bar: AnalysisPhoneBar | null = null;
  return {
    el,
    supported,
    setOn: vi.fn((next: boolean) => {
      el.classList.toggle('engine-panel--on', next);
      bar?.setEngineOn(next);
    }),
    bind(b) {
      bar = b;
    },
  };
}

function importBlock(): HTMLElement {
  const el = document.createElement('section');
  el.className = 'review-import';
  const fen = document.createElement('input');
  fen.className = 'review-import__field';
  fen.id = 'review-import-fen';
  fen.value = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w';
  el.append(fen);
  return el;
}

const controllers: AbortController[] = [];
afterEach(() => {
  for (const c of controllers.splice(0)) c.abort();
  document.body.replaceChildren();
});

function mount(
  opts: {
    engine?: ReturnType<typeof fakeEngine> | null;
    items?: ReviewMenuItem[];
    importPanel?: HTMLElement | null;
    metaCard?: HTMLElement | null;
    fixedOrientation?: boolean;
    toolsGroup?: (item: ReviewMenuItem) => ToolsGroup | null;
  } = {},
) {
  const controller = new AbortController();
  controllers.push(controller);
  const engine = opts.engine === undefined ? fakeEngine() : opts.engine;
  const home = document.createElement('div');
  const importPanel = opts.importPanel === undefined ? importBlock() : opts.importPanel;
  if (importPanel) home.append(importPanel);
  if (engine) home.append(engine.el);
  document.body.append(home);
  const onFlip = vi.fn();
  const onBack = vi.fn();
  const onNext = vi.fn();
  const phone = createAnalysisPhoneBar({
    signal: controller.signal,
    engine,
    variantName: 'Xiangqi',
    onFlip: opts.fixedOrientation ? undefined : onFlip,
    onBack,
    onNext,
    toolsItems: () => opts.items ?? [],
    toolsGroup: opts.toolsGroup,
    importPanel,
    metaCard: opts.metaCard ?? null,
  });
  engine?.bind(phone);
  document.body.append(phone.engineBar, phone.bar, phone.sheet);
  const button = (action: string) =>
    phone.bar.querySelector<HTMLButtonElement>(`[data-analysis-bar="${action}"]`)!;
  return { phone, engine, home, importPanel, onFlip, onBack, onNext, button };
}

describe('analysis phone bar', () => {
  it('renders five labelled buttons: More, Engine, Flip, Back, Next', () => {
    const { phone } = mount();
    const buttons = [...phone.bar.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.map((b) => b.dataset.analysisBar)).toEqual([
      'tools',
      'engine',
      'flip',
      'back',
      'next',
    ]);
    // Every button carries visible text, not just an icon.
    expect(buttons.map((b) => b.querySelector('.analysis-phone-bar__label')?.textContent)).toEqual([
      'More',
      'Engine off',
      'Flip',
      'Back',
      'Next',
    ]);
    expect(buttons.every((b) => !b.hidden)).toBe(true);
    // More's three dots are the generated glyph, not a hand-drawn path.
    const dots = buttons[0]?.querySelector('.menu-glyph--more.analysis-phone-bar__icon');
    expect(dots).toBeTruthy();
    expect(buttons[0]?.querySelector('svg')).toBeNull();
    // The sheet heading matches the button.
    expect(buttons[0]?.querySelector('.analysis-phone-bar__label')?.textContent).toBe(
      phone.sheet.querySelector('h2')?.textContent,
    );
  });

  it("names Back and Next as move controls, like the site's other move arrows", () => {
    const { phone } = mount();
    const label = (action: string) =>
      phone.bar.querySelector(`[data-analysis-bar="${action}"]`)?.getAttribute('aria-label');
    expect(label('back')).toBe('Previous move');
    expect(label('next')).toBe('Next move');
  });

  it('Engine toggles the engine and reports it in aria-pressed', () => {
    const { button, engine } = mount();
    const engineButton = button('engine');
    expect(engineButton.getAttribute('aria-pressed')).toBe('false');
    engineButton.click();
    expect(engine?.setOn).toHaveBeenLastCalledWith(true);
    expect(engineButton.getAttribute('aria-pressed')).toBe('true');
    expect(engineButton.textContent).toContain('Engine on');
    engineButton.click();
    expect(engine?.setOn).toHaveBeenLastCalledWith(false);
    expect(engineButton.getAttribute('aria-pressed')).toBe('false');
    expect(engineButton.textContent).toContain('Engine off');
  });

  it('shows the engine bar only while the engine is on, mirroring the panel', () => {
    const { phone, engine, button } = mount();
    expect(phone.engineBar.hidden).toBe(true);
    button('engine').click();
    expect(phone.engineBar.hidden).toBe(false);
    // The panel renders a line; the bar reads eval, best line and depth from it.
    const panel = engine!.el;
    panel.querySelector('.engine-panel__eval')!.textContent = '+0.4';
    panel.querySelector('.engine-panel__sub')!.textContent = 'Depth 18 · 450k nps';
    panel.querySelector('.engine-panel__lines')!.innerHTML =
      '<li class="engine-panel__line"><span class="engine-panel__line-eval">+0.4</span><span class="engine-panel__line-pv">h3-e3 h10-g8 h1-g3</span></li>';
    phone.syncEngine();
    expect(phone.engineBar.querySelector('.analysis-engine-bar__eval')?.textContent).toBe('+0.4');
    expect(phone.engineBar.querySelector('.analysis-engine-bar__pv')?.textContent).toBe(
      'h3-e3 h10-g8 h1-g3',
    );
    expect(phone.engineBar.querySelector('.analysis-engine-bar__depth')?.textContent).toBe(
      'depth 18',
    );
    button('engine').click();
    expect(phone.engineBar.hidden).toBe(true);
  });

  it('hides the Engine button where the browser cannot run the engine', () => {
    const { button, phone } = mount({ engine: fakeEngine(false) });
    expect(button('engine').hidden).toBe(true);
    button('engine').click();
    expect(phone.engineBar.hidden).toBe(true);
  });

  it('hides the Engine button for a variant with no browser engine', () => {
    const { button } = mount({ engine: null });
    expect(button('engine').hidden).toBe(true);
  });

  it('hides Flip on a fixed-orientation board', () => {
    const { phone } = mount({ fixedOrientation: true });
    expect(phone.bar.querySelector('[data-analysis-bar="flip"]')).toBeNull();
  });

  it('lends the engine card to the Display group on every variant and restores it without switching the engine', () => {
    const { phone, button, engine, home } = mount();
    button('engine').click();
    button('tools').click();
    const display = phone.sheet.querySelector<HTMLElement>('[data-tools-group="display"]');
    expect(display?.contains(engine!.el)).toBe(true);
    expect(display?.hidden).toBe(false);
    expect(phone.engineBar.hidden).toBe(false);
    phone.closeTools();
    expect(engine!.el.parentElement).toBe(home);
    expect(button('engine').getAttribute('aria-pressed')).toBe('true');
    expect(engine!.setOn).toHaveBeenCalledTimes(1);
  });

  it('leaves the engine card home where the browser cannot run the engine', () => {
    const { phone, button, engine, home } = mount({ engine: fakeEngine(false) });
    button('tools').click();
    expect(phone.sheet.contains(engine!.el)).toBe(false);
    expect(engine!.el.parentElement).toBe(home);
  });

  it('groups the sheet under Position, This analysis and Display', () => {
    const study: ReviewMenuItem = { label: 'Study', icon: '', onClick: () => {} };
    const clear: ReviewMenuItem = { label: 'Clear moves', icon: '', onClick: () => {} };
    const editor: ReviewMenuItem = { label: 'Board editor', icon: '', onClick: () => {} };
    const arrows: ReviewMenuItem = { label: 'Hide best move arrows', icon: '', onClick: () => {} };
    const explorer: ReviewMenuItem = { label: 'Opening explorer', icon: '', onClick: () => {} };
    const groups = new Map<ReviewMenuItem, ToolsGroup>([
      [study, 'analysis'],
      [clear, 'analysis'],
      [editor, 'position'],
    ]);
    const { phone, button } = mount({
      items: [explorer, study, clear, editor, arrows],
      toolsGroup: (item) => groups.get(item) ?? 'display',
    });
    phone.sync({ sideToMove: 'Red', atStart: true, atEnd: true, editorHref: null });
    button('tools').click();
    const sections = [
      ...phone.sheet.querySelectorAll<HTMLElement>(
        '[data-tools-group]:not([data-tools-group="game"])',
      ),
    ];
    expect(sections.map((section) => section.querySelector('h3')?.textContent)).toEqual([
      'Position',
      'This analysis',
      'Display',
    ]);
    const rows = (section: HTMLElement) =>
      [...section.querySelectorAll('.analysis-tools-sheet__item')].map((row) => row.textContent);
    expect(sections.map(rows)).toEqual([
      ['Board editor'],
      ['Study', 'Clear moves'],
      ['Opening explorer', 'Hide best move arrows'],
    ]);
    // Position carries the import block after its rows, and no line naming
    // the variant and side to move (removed 2026-12-03).
    const position = sections[0]!;
    expect(phone.sheet.querySelector('.analysis-tools-sheet__position')).toBeNull();
    expect(phone.sheet.textContent).not.toContain('Red to move');
    expect(
      position.querySelector('.analysis-tools-sheet__import #review-import-fen'),
    ).not.toBeNull();
  });

  it('a row whose group is null stays out of the sheet', () => {
    const editor: ReviewMenuItem = { label: 'Board editor', icon: '', onClick: () => {} };
    const study: ReviewMenuItem = { label: 'Study', icon: '', onClick: () => {} };
    const { phone, button } = mount({
      items: [editor, study],
      toolsGroup: (item) => (item === editor ? null : 'analysis'),
    });
    button('tools').click();
    expect(
      [...phone.sheet.querySelectorAll('.analysis-tools-sheet__item')].map(
        (row) => row.textContent,
      ),
    ).toEqual(['Study']);
  });

  it('leaves out a group with nothing in it', () => {
    const { phone, button } = mount({
      engine: null,
      items: [{ label: 'Hide best move arrows', icon: '', onClick: () => {} }],
    });
    button('tools').click();
    const hidden = (name: string) =>
      phone.sheet.querySelector<HTMLElement>(`[data-tools-group="${name}"]`)?.hidden;
    expect([hidden('position'), hidden('analysis'), hidden('display')]).toEqual([
      false,
      true,
      false,
    ]);
  });

  it('puts no info row on the page: the bar returns no info element', () => {
    const { phone } = mount();
    expect('info' in phone).toBe(false);
    expect(document.querySelector('.analysis-phone-info')).toBeNull();
  });

  it('Tools opens a sheet that carries the FEN box and the menu items, and gives the FEN box back on close', () => {
    const onStudy = vi.fn();
    const { phone, button, home, importPanel } = mount({
      items: [{ label: 'Study', icon: '<svg></svg>', onClick: onStudy }],
    });
    expect(phone.sheet.hidden).toBe(true);
    button('tools').click();
    expect(phone.sheet.hidden).toBe(false);
    expect(button('tools').getAttribute('aria-expanded')).toBe('true');
    const fen = phone.sheet.querySelector<HTMLInputElement>('#review-import-fen');
    expect(fen?.value).toMatch(/^rnbakabnr/);
    const study = [...phone.sheet.querySelectorAll('.analysis-tools-sheet__item')].find(
      (row) => row.textContent === 'Study',
    ) as HTMLButtonElement;
    study.click();
    expect(onStudy).toHaveBeenCalledOnce();
    // Choosing an item closes the sheet and returns the import block home.
    expect(phone.sheet.hidden).toBe(true);
    expect(importPanel?.parentElement).toBe(home);
  });

  it('lends the variant card to the sheet and puts both blocks back in order', () => {
    const card = document.createElement('label');
    card.className = 'analysis-variant-picker';
    const rail = document.createElement('div');
    const after = document.createElement('span');
    rail.append(card, after);
    document.body.append(rail);
    const { phone, button, home, importPanel } = mount({ metaCard: card });
    button('tools').click();
    expect(phone.sheet.querySelector('.analysis-tools-sheet__meta')?.firstChild).toBe(card);
    expect(phone.sheet.contains(importPanel)).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(card.parentElement).toBe(rail);
    expect(card.nextSibling).toBe(after);
    expect(importPanel?.parentElement).toBe(home);
  });

  it('closes the Tools sheet on Escape', () => {
    const { phone, button } = mount();
    button('tools').click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(phone.sheet.hidden).toBe(true);
  });

  it('Flip, Back and Next call through; Back and Next follow the bounds', () => {
    const { phone, button, onFlip, onBack, onNext } = mount();
    button('flip').click();
    button('back').click();
    button('next').click();
    expect([onFlip, onBack, onNext].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    phone.sync({ sideToMove: 'Red', atStart: true, atEnd: false, editorHref: '/editor/xiangqi' });
    expect(button('back').disabled).toBe(true);
    expect(button('next').disabled).toBe(false);
  });
});

describe('explorer collapsed on a phone', () => {
  function explorer(): HTMLElement {
    const el = document.createElement('section');
    el.className = 'opening-explorer';
    el.innerHTML =
      '<div class="opening-explorer__book"><div class="opening-explorer__head"><span class="opening-explorer__title">Openings</span><button type="button" class="corpus">All</button></div><table><tr><td><button type="button" class="move">h2e2</button></td></tr></table></div>';
    document.body.append(el);
    return el;
  }
  function phoneWidth(matches: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches, media: query }));
  }
  afterEach(() => vi.unstubAllGlobals());

  it('opens as its header row; the first tap opens it, a header tap closes it', () => {
    phoneWidth(true);
    const el = explorer();
    const controller = new AbortController();
    controllers.push(controller);
    collapseOnPhone(el, controller.signal);
    expect(el.hasAttribute('data-phone-collapsed')).toBe(true);
    const onMove = vi.fn();
    el.querySelector('.move')!.addEventListener('click', onMove);
    // The first tap on a row under the fold only opens the table.
    el.querySelector<HTMLButtonElement>('.move')!.click();
    expect(onMove).not.toHaveBeenCalled();
    expect(el.hasAttribute('data-phone-collapsed')).toBe(false);
    el.querySelector<HTMLButtonElement>('.move')!.click();
    expect(onMove).toHaveBeenCalledOnce();
    // A control in the header stays a control.
    el.querySelector<HTMLButtonElement>('.corpus')!.click();
    expect(el.hasAttribute('data-phone-collapsed')).toBe(false);
    el.querySelector<HTMLElement>('.opening-explorer__title')!.click();
    expect(el.hasAttribute('data-phone-collapsed')).toBe(true);
  });

  it('does nothing to clicks above 600px', () => {
    phoneWidth(false);
    const el = explorer();
    const controller = new AbortController();
    controllers.push(controller);
    collapseOnPhone(el, controller.signal);
    const onMove = vi.fn();
    el.querySelector('.move')!.addEventListener('click', onMove);
    el.querySelector<HTMLButtonElement>('.move')!.click();
    expect(onMove).toHaveBeenCalledOnce();
  });
});

describe('empty move strip hint', () => {
  it('reads the same in every analysis locale, with no em dash', () => {
    expect(t('analysis.emptyMovesHint', {}, 'en')).toBe('Play a move, or paste a game from More');
    for (const locale of ['en', 'zh-Hans', 'zh-Hant'] as const) {
      const hint = t('analysis.emptyMovesHint', {}, locale);
      expect(hint).not.toContain('\u2014');
      // It names the More button by its own label.
      expect(hint).toContain(t('analysis.barTools', {}, locale));
    }
    // The zh lines are their own text, not the English fallback.
    expect(t('analysis.emptyMovesHint', {}, 'zh-Hans')).toBe('走一步棋，或在“更多”里粘贴棋谱');
    expect(t('analysis.emptyMovesHint', {}, 'zh-Hant')).toBe('走一步棋，或在「更多」裡貼上棋譜');
  });
});

describe('analysis phone bar CSS', () => {
  const css = readFileSync('src/review/analysis-phone-bar.css', 'utf8').replace(/\s+/g, ' ');

  it('shows nothing above 600px: every piece is display none outside the media query', () => {
    const outside = css.slice(0, css.indexOf('@media (max-width: 600px)'));
    expect(outside).toContain(
      '.analysis-phone-bar, .analysis-tools-sheet, .analysis-moves-hint { display: none; }',
    );
    expect(css).not.toContain('analysis-phone-info');
    // The engine bar is shared with the phone game review and has its own sheet.
    const engineCss = readFileSync('src/review/engine-bar.css', 'utf8').replace(/\s+/g, ' ');
    const engineOutside = engineCss.slice(0, engineCss.indexOf('@media (max-width: 600px)'));
    expect(engineOutside).toContain('.analysis-engine-bar { display: none; }');
    expect(engineCss).toContain('.analysis-engine-bar[hidden] { display: none; }');
  });

  it('never moves the board when the engine turns on', () => {
    // Decided 2026-12-03: the one-line engine readout is the row under the
    // move strip, ahead of the engine card, never above the board.
    expect(css).toContain(
      '.review-shell.review-shell--analysis .review-rail-main > .analysis-engine-bar { order: 0;',
    );
    // The row is reserved while the engine is off.
    expect(css).toMatch(
      /\.review-rail-main > \.analysis-engine-bar\[hidden\] \{[^}]*display: flex !important; \}/,
    );
    const mount = readFileSync('src/review/tree-review.ts', 'utf8');
    expect(mount).toContain('railMain.append(phoneBar.engineBar)');
    expect(mount).not.toContain('stageEl.before(phoneBar.engineBar)');
    expect(mount).not.toContain('phoneBar.info');
  });

  it('keeps the engine card out of the page stack on every variant, one line in the sheet', () => {
    expect(css).toContain(
      '.review-shell.review-shell--analysis .review-rail-main > .engine-panel { display: none; }',
    );
    expect(css).not.toContain('has-analysis-engine-tools');
    expect(css).toContain(
      '.analysis-tools-sheet .engine-panel__lines > .engine-panel__line ~ .engine-panel__line { display: none; }',
    );
    // The board draws one arrow on a phone; the stored line count is untouched.
    const mount = readFileSync('src/review/tree-review.ts', 'utf8');
    expect(mount).toContain('engine.engineArrowsFromLines(overlayLines(engineLines))');
    expect(mount).toContain('engine.engineMarkersFromLines(overlayLines(engineLines))');
  });

  it('puts the board editor link under the FEN field and hides the second engine switch', () => {
    expect(css).toMatch(/\.analysis-tools-sheet \.review-import__foot \{\s*order: 1;/);
    expect(css).toMatch(
      /\.analysis-tools-sheet__engine \.engine-panel__switch \{\s*display: none;/,
    );
  });

  it('lays the empty-strip hint over the strip, and collapses the explorer to its header', () => {
    expect(css).toMatch(
      /\.review-move-list__rows:empty \+ \.analysis-moves-hint \{ position: absolute;[^}]*height: 44px;/,
    );
    expect(css).toMatch(
      /\.review-shell--analysis \[data-phone-collapsed\] \{ max-height: 40px; overflow: hidden;/,
    );
    const mount = readFileSync('src/review/tree-review.ts', 'utf8');
    expect(mount).toContain('collapseOnPhone(config.explorer.el, mountAbort.signal)');
    expect(mount).toContain("t('analysis.emptyMovesHint')");
  });

  it("reserves the fixed bar's height at the foot of the page", () => {
    expect(css).toContain(
      '.has-analysis-phone-bar { padding-bottom: calc(68px + env(safe-area-inset-bottom, 0px)); }',
    );
  });

  it('keeps the phone page to one screen: the variant card and import form are hidden inline', () => {
    expect(css).toContain(
      '.has-analysis-phone-bar .review-shell--analysis .review-rail-group, .has-analysis-phone-bar .review-shell--analysis .review-import,',
    );
  });

  it('keeps a variation on the one row of the move strip, on review and study', () => {
    // A wrapping variation stood 168-201px tall inside the 44px strip and showed
    // as two cut-off rows (2026-11-23, an analysed game on a phone).
    const rule =
      '> li.move-tree__variation { flex-wrap: nowrap; align-items: center; max-width: none;';
    expect(css).toContain(`.review-rail-main .review-move-list__rows ${rule}`);
    const studyCss = readFileSync('src/study.css', 'utf8').replace(/\s+/g, ' ');
    expect(studyCss).toContain(
      `.review-shell--study .review-rail-main .review-move-list__rows ${rule}`,
    );
  });

  it('lays the result out side by side in the move strip, on review and study', () => {
    // Score stacked over its label was 60px tall in the same 44px strip.
    const rule = '> li.move-tree__result { display: flex; align-items: baseline;';
    expect(css).toContain(`.review-rail-main .review-move-list__rows ${rule}`);
    const studyCss = readFileSync('src/study.css', 'utf8').replace(/\s+/g, ' ');
    expect(studyCss).toContain(
      `.review-shell--study .review-rail-main .review-move-list__rows ${rule}`,
    );
  });

  it('keeps the hidden attribute winning over its own display rules', () => {
    for (const selector of [
      '.analysis-tools-sheet[hidden]',
      '.analysis-phone-bar__button[hidden]',
    ]) {
      expect(css).toContain(`${selector} { display: none; }`);
    }
  });
});
