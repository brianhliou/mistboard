import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

// Move lists size from one set of tokens (#1425): theme.css defines
// --move-text-size and the ratios for row, number, disc and gap, and
// `data-piece-notation` on <html> switches them to the Symbols set. A move-row
// rule that types its own px height or font size is the one that stays small
// when Symbols grows every other list, so these guards fail on one.

// A selector names a move row, a move cell or a move number.
const MOVE_SELECTOR =
  /\.(?:review-move-list__(?:row|move|san|number)|xiangqi-move-row(?:__[a-z-]+)?|puzzle-move-(?:item|red|black|number)|move-tree__(?:move|num)|move-row|move-number)(?![\w-])|\.move-list\s+button(?![\w-])/;
const SIZE_PROP = /(?:^|[;\s])(height|min-height|font-size|line-height)\s*:\s*([^;]+)/g;

// Selector (whitespace collapsed) -> why its fixed size is right.
const ALLOWED: Record<string, string> = {
  '.embed-card--study.embed-card--stacked .embed-card-control, .embed-card--study.embed-card--stacked .embed-card-menu-item, .embed-card--study.embed-card--stacked .review-move-list__move, .embed-card--study.embed-card--stacked .review-move-list__line-move':
    'a 44px touch floor shared with the card controls, above any token row height',
  '.game-replay .replay-moves-panel .move-row':
    'the Fog replay list, which never draws pieces (movePieceFamilyForSpec)',
  '.game-replay .replay-moves-panel .move-list button, .game-replay .replay-moves-panel .move-visible, .game-replay .replay-moves-panel .move-placeholder, .game-replay .replay-moves-panel .move-empty':
    'the Fog replay list, which never draws pieces (movePieceFamilyForSpec)',
  '.puzzle-move-item .puzzle-move-cell--right .puzzle-move-mark':
    'the solved check mark, a glyph beside the move, not the move text',
};

type FixedSize = { where: string; selector: string; prop: string; value: string };

/** Move-row rules in a stylesheet that set a size in px without a --move- token. */
function fixedMoveSizes(css: string, where: string): FixedSize[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: FixedSize[] = [];
  for (const match of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    if (!MOVE_SELECTOR.test(selector) || ALLOWED[selector]) continue;
    for (const decl of match[2].matchAll(SIZE_PROP)) {
      const value = decl[2].trim();
      if (!/\d(?:\.\d+)?px/.test(value) || value.includes('var(--move-')) continue;
      found.push({ where, selector, prop: decl[1], value });
    }
  }
  return found;
}

function files(dir: string, ext: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    // Articles hold hand-aligned board literals and their own replay figures.
    if (entry.isDirectory()) return entry.name === 'articles' ? [] : files(path, ext);
    return entry.name.endsWith(ext) ? [path] : [];
  });
}

describe('move-list stylesheets', () => {
  it('flag a planted move-row rule with a fixed px size', () => {
    const planted = `
      .review-move-list__move { min-height: 26px; padding: 4px; }
      .xiangqi-move-row__number { font-size: var(--move-text-size); }
      @media (pointer: coarse) { .puzzle-move-item { height: 40px; } }
      .move-list button { font-size: max(13px, calc(var(--move-text-size) * 1)); }`;
    expect(fixedMoveSizes(planted, 'fixture')).toEqual([
      { where: 'fixture', selector: '.review-move-list__move', prop: 'min-height', value: '26px' },
      { where: 'fixture', selector: '.puzzle-move-item', prop: 'height', value: '40px' },
    ]);
  });

  it('size every move row from the tokens', () => {
    const found = files('src', '.css').flatMap((file) =>
      fixedMoveSizes(readFileSync(file, 'utf8'), relative('src', file)),
    );
    expect(found).toEqual([]);
  });

  it('keep the allowlist current', () => {
    const selectors = new Set(
      files('src', '.css').flatMap((file) =>
        [...readFileSync(file, 'utf8').matchAll(/([^{}]+)\{/g)].map((m) =>
          m[1].trim().replace(/\s+/g, ' '),
        ),
      ),
    );
    expect(Object.keys(ALLOWED).filter((selector) => !selectors.has(selector))).toEqual([]);
  });
});

// The Symbols sizes are opt-in per list (#1425): a list grows to 38px rows only
// when it draws pieces, which its builder marks `data-move-icons="on"`
// (markMoveIconList). A Symbols rule without the marker grows every list,
// Go and jieqi included. Blind spot: a rule that keys Symbols on something
// other than `data-piece-notation="symbols"` is not seen.
const SYMBOLS_SELECTOR = /\[data-piece-notation=["']?symbols["']?\]/;
const ICONS_MARKER = /\[data-move-icons=["']?on["']?\]/;

/** Selectors that switch on Symbols without naming the drawn-pieces marker. */
function unmarkedSymbolsRules(css: string): string[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...source.matchAll(/([^{}]+)\{/g)]
    .map((match) => match[1].trim().replace(/\s+/g, ' '))
    .filter((selector) => SYMBOLS_SELECTOR.test(selector) && !ICONS_MARKER.test(selector));
}

describe('Symbols move-list sizes', () => {
  it('flag a planted Symbols rule that skips the marker', () => {
    const planted = `
      :root[data-piece-notation="symbols"] { --move-row-ratio: 2.375; }
      :root[data-piece-notation="symbols"] .move-list:where([data-move-icons="on"]) { --move-text-size: 16px; }
      /* :root[data-piece-notation="symbols"] .in-a-comment { } */`;
    expect(unmarkedSymbolsRules(planted)).toEqual([':root[data-piece-notation="symbols"]']);
  });

  it('apply only to lists marked as drawing pieces', () => {
    const found = files('src', '.css').flatMap((file) =>
      unmarkedSymbolsRules(readFileSync(file, 'utf8')).map((s) => `${relative('src', file)}: ${s}`),
    );
    expect(found).toEqual([]);
  });
});

// Every module that builds move-list rows fills their move cells through
// fillMoveLabel / fillMoveLabelWithSymbol, so a new list gets Symbols, and the
// Symbols sizes, without being remembered. Blind spots: a module that builds
// rows under a class name not in ROW_CLASS, or names the class through a
// variable, is not seen. The tenant live rooms do the second (they pass
// rowClass to variant-tenant/live-client.ts), so that module is named in
// VARIABLE_CLASS_BUILDERS and checked by name.
const ROW_CLASS =
  /className\s*=\s*['"`][^'"`]*\b(?:review-move-list__row|xiangqi-move-row|puzzle-move-item|move-row|chess-replay-move-row)\b/;
const FILLS_LABELS = /\bfillMoveLabel(?:WithSymbol)?\s*\(/;

const VARIABLE_CLASS_BUILDERS = ['variant-tenant/live-client.ts'];

// Module -> why its rows keep plain text.
const PLAIN_TEXT_LISTS: Record<string, string> = {
  'replay-moves-panel.ts': 'the Fog replay: hidden-information moves keep their letters',
  'chess-replay.ts': 'an article figure: its moves print as the article quotes them',
};

/** Whether a module builds move rows without filling cells through the renderer. */
function rowsWithoutRenderer(source: string): boolean {
  return ROW_CLASS.test(source) && !FILLS_LABELS.test(source);
}

// A module that fills move cells marks its list (markMoveIconList), or a list
// that draws pieces keeps Letters sizes around 36px discs.
const MARKS_LIST = /\bmarkMoveIconList\s*\(/;

// Module -> why it fills a cell outside a move list.
const UNLISTED_CELLS: Record<string, string> = {
  'theme-settings-panel.ts': "the gear's one-move preview, not a list",
};

/** Whether a module fills move cells without marking the list they sit in. */
function fillsWithoutMarker(source: string): boolean {
  return FILLS_LABELS.test(source) && !MARKS_LIST.test(source);
}

describe('move-list renderers', () => {
  it('flag a planted list that draws pieces without the marker', () => {
    const planted = `
      list.className = 'puzzle-move-list';
      fillMoveLabel(cell, label, family, side);`;
    expect(fillsWithoutMarker(planted)).toBe(true);
    expect(fillsWithoutMarker(`${planted}\n markMoveIconList(list, family);`)).toBe(false);
  });

  it('mark every list that fills cells through the renderer', () => {
    const fillers = files('src', '.ts')
      .filter((file) => !file.endsWith('.test.ts'))
      .filter((file) => FILLS_LABELS.test(readFileSync(file, 'utf8')))
      .map((file) => relative('src', file));
    expect(fillers).toEqual(
      expect.arrayContaining(['review/move-list.ts', 'variant-tenant/live-client.ts']),
    );
    const missing = fillers.filter(
      (file) =>
        !UNLISTED_CELLS[file] && fillsWithoutMarker(readFileSync(join('src', file), 'utf8')),
    );
    expect(missing).toEqual([]);
    for (const file of Object.keys(UNLISTED_CELLS)) expect(fillers).toContain(file);
  });

  it('flag a planted row builder that writes textContent', () => {
    const planted = `
      const row = document.createElement('li');
      row.className = 'move-row';
      cell.textContent = label;`;
    expect(rowsWithoutRenderer(planted)).toBe(true);
    expect(rowsWithoutRenderer(`${planted}\n fillMoveLabel(cell, label, family, side);`)).toBe(
      false,
    );
  });

  it('fill every move-list row through fillMoveLabel', () => {
    const builders = files('src', '.ts')
      .filter((file) => !file.endsWith('.test.ts'))
      .filter((file) => ROW_CLASS.test(readFileSync(file, 'utf8')))
      .map((file) => relative('src', file));
    // The known renderers, so a lost one shows here too.
    expect(builders).toEqual(
      expect.arrayContaining([
        'review/move-list.ts',
        'review/move-tree.ts',
        'live-move-list.ts',
        'puzzles/move-list.ts',
      ]),
    );
    const missing = builders.filter(
      (file) =>
        !PLAIN_TEXT_LISTS[file] && rowsWithoutRenderer(readFileSync(join('src', file), 'utf8')),
    );
    expect(missing).toEqual([]);
    for (const file of Object.keys(PLAIN_TEXT_LISTS)) expect(builders).toContain(file);
    for (const file of VARIABLE_CLASS_BUILDERS) {
      expect(FILLS_LABELS.test(readFileSync(join('src', file), 'utf8')), file).toBe(true);
    }
  });
});
