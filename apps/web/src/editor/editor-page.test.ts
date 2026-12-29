import { FFQ_BANQI_FACE_UP_SQUARES } from '@mistboard/game';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setResolvedAdmin } from '../signed-in-state.js';
import { variantPublicSurfaceEnabled } from '../variant-public-surfaces.js';
import { EDITOR_VARIANTS, type EditorVariantId } from './editor-catalog.js';
import { mountEditorPage } from './editor-page.js';
import { editorSpec } from './editor-specs.js';

// End-to-end wiring (happy-dom): every EDITOR variant mounts a working editor
// (picker, board, FEN field, analysis-board link), and the xiangqi / banqi /
// jieqi flows exercise the brushes, the FEN seed, and the dealt-variant rules
// the editor enforces itself. The editor's list is a subset of the analysis
// catalog (editor-catalog.ts), and its dropdown shows that shorter list: an
// analysis variant with no editor must not be offered a route that 404s.

let root: HTMLElement | null = null;

function mount(variant: EditorVariantId, fen?: string): HTMLElement {
  root = document.createElement('div');
  document.body.append(root);
  mountEditorPage(root, variant, { fen: fen ?? null });
  return root;
}

// Gomoku, Fanfanqi and Chinese checkers sit behind a site flag each, like
// their analysis boards.
beforeEach(() => {
  vi.stubEnv('VITE_GOMOKU_ENABLED', 'true');
  vi.stubEnv('VITE_GO_ENABLED', 'true');
  vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'true');
  vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'true');
  setResolvedAdmin(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  setResolvedAdmin(undefined);
  root?.remove();
  root = null;
  // The editor writes ?fen= into the address bar; a leftover would seed the
  // next test's mount.
  window.history.replaceState(null, '', '/');
});

function fenField(el: HTMLElement): HTMLInputElement {
  return el.querySelector<HTMLInputElement>('.editor-fen__field')!;
}

function square(el: HTMLElement, name: string): HTMLButtonElement {
  return el.querySelector<HTMLButtonElement>(`.editor-square[data-square="${name}"]`)!;
}

function palette(el: HTMLElement, color: string, role: string): HTMLButtonElement {
  return el.querySelector<HTMLButtonElement>(
    `.editor-palette__piece[data-color="${color}"][data-role="${role}"]`,
  )!;
}

function brush(el: HTMLElement, kind: string): HTMLButtonElement {
  return el.querySelector<HTMLButtonElement>(`.editor-brush[data-brush="${kind}"]`)!;
}

function buttonNamed(el: HTMLElement, text: string): HTMLButtonElement {
  const found = [...el.querySelectorAll<HTMLButtonElement>('button.editor-btn')].find(
    (button) => button.textContent === text,
  );
  if (!found) throw new Error(`no button "${text}"`);
  return found;
}

const DEALT = ['banqi', 'three-kingdoms-banqi', 'jieqi', 'jungle-flip', 'ffq-banqi'] as const;

function modeOf(el: HTMLElement): string | undefined {
  const checked = el.querySelector<HTMLInputElement>('input[name="editor-mode"]:checked');
  expect(checked?.value).toBe(el.querySelector<HTMLElement>('.editor-page')!.dataset.mode);
  return checked?.value;
}

function chooseMode(el: HTMLElement, mode: 'deal' | 'free'): void {
  const input = el.querySelector<HTMLInputElement>(`input[name="editor-mode"][value="${mode}"]`)!;
  input.checked = true;
  input.dispatchEvent(new Event('change'));
}

/** Mount a dealt variant and switch it to Free edit. */
function mountFree(variant: EditorVariantId, fen?: string): HTMLElement {
  const el = mount(variant, fen);
  chooseMode(el, 'free');
  expect(modeOf(el)).toBe('free');
  return el;
}

function confirmRow(el: HTMLElement): HTMLElement {
  return el.querySelector<HTMLElement>('.editor-modes__confirm')!;
}

/** What stands on `name`, as the square names it: "a1, hidden Red General". */
function label(el: HTMLElement, name: string): string {
  return square(el, name).getAttribute('aria-label') ?? '';
}

function under(el: HTMLElement, name: string): string {
  return label(el, name).split(', hidden ')[1] ?? '';
}

function fields(el: HTMLElement): string[] {
  return fenField(el).value.split(' ');
}

function sorted(text: string): string {
  return [...text].sort().join('');
}

function shuffle(el: HTMLElement): HTMLButtonElement | null {
  return el.querySelector<HTMLButtonElement>('button.editor-shuffle');
}

function linkFen(el: HTMLElement): string {
  const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
  return new URL(link.href).searchParams.get('fen')!;
}

function live(el: HTMLElement): boolean {
  return el.querySelector('.editor-analysis-link')!.getAttribute('aria-disabled') === 'false';
}

describe('editor page', () => {
  it('lends the same settings to Tools and restores them on close without losing edits', () => {
    const el = mount('jieqi');
    const rail = el.querySelector<HTMLElement>('.editor-rail--right')!;
    const field = fenField(el);
    const dialog = el.querySelector<HTMLDialogElement>('.editor-tools-sheet')!;
    buttonNamed(el, 'Tools').click();
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('.editor-rail--right')).toBe(rail);
    expect(fenField(dialog)).toBe(field);
    buttonNamed(el, 'Flip board').click();
    expect(el.querySelector('.editor-palette--bottom')?.getAttribute('data-color')).toBe('black');
    buttonNamed(el, 'Close').click();
    expect(dialog.open).toBe(false);
    // Native close events are queued by browsers; dispatching it also makes
    // the restoration assertion deterministic in happy-dom.
    dialog.dispatchEvent(new Event('close'));
    expect(rail.parentElement).toBe(el.querySelector('.editor-page'));
    expect(fenField(el)).toBe(field);
    expect(buttonNamed(el, 'Tools').getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the phone analysis hand-off and error in sync with the desktop controls', () => {
    const el = mountFree('jieqi');
    const desktop = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    const phone = el.querySelector<HTMLAnchorElement>('.editor-mobile-analysis-link')!;
    expect(phone.href).toBe(desktop.href);
    expect(phone.getAttribute('aria-disabled')).toBe('false');
    brush(el, 'delete').click();
    square(el, 'e1').click();
    expect(phone.getAttribute('aria-disabled')).toBe('true');
    expect(phone.getAttribute('tabindex')).toBe('-1');
    expect(phone.href).toBe(desktop.href);
    expect(el.querySelector<HTMLElement>('.editor-mobile-validation')!.hidden).toBe(false);
    expect(el.querySelector('.editor-mobile-validation')!.textContent).toBe(
      el.querySelector('.editor-validation')!.textContent,
    );
    // A dealt start replaces the board, so it is asked for first.
    buttonNamed(el, 'Start position').click();
    expect(phone.getAttribute('aria-disabled')).toBe('true');
    buttonNamed(el, 'Replace').click();
    expect(phone.getAttribute('aria-disabled')).toBe('false');
    expect(phone.hasAttribute('tabindex')).toBe(false);
    expect(el.querySelector<HTMLElement>('.editor-mobile-validation')!.hidden).toBe(true);
  });

  for (const variant of EDITOR_VARIANTS) {
    it(`mounts the ${variant.id} editor`, () => {
      const el = mount(variant.id);
      const rows = [
        ...el.querySelectorAll<HTMLAnchorElement>('.analysis-variant-picker [role="option"]'),
      ];
      expect(el.querySelector('.analysis-variant-picker__button'), 'variant picker').not.toBeNull();
      expect(
        rows.find((row) => row.getAttribute('aria-selected') === 'true')?.dataset.variant,
      ).toBe(variant.id);
      // Rows link to the editor's own boards, never the analysis board.
      for (const row of rows) expect(row.getAttribute('href')).toMatch(/^\/editor\//);
      // The picker is a public surface: an unlaunched variant is reachable by
      // URL but not offered, except when it is the one you are already on
      // (buildVariantPicker). Duck Xiangqi is the first editor variant that is
      // unlaunched, so the row count is the offered list, not the whole list.
      const offered = EDITOR_VARIANTS.filter(
        (entry) =>
          entry.id === variant.id ||
          entry.id === 'gomoku' ||
          entry.id === 'ffq-banqi' ||
          entry.id === 'chinese-checkers' ||
          variantPublicSurfaceEnabled(entry.id),
      );
      expect(rows).toHaveLength(offered.length);
      expect(el.querySelector('.editor-board__svg svg'), 'board svg').not.toBeNull();
      expect(el.querySelectorAll('.editor-square').length).toBeGreaterThan(0);
      expect(fenField(el).value).not.toBe('');
      const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
      expect(link.getAttribute('href')).toMatch(new RegExp(`^/analysis/${variant.id}\\?fen=`));
      // Both palettes carry the two colours' pieces, except on a fixed set
      // (Chinese checkers), which only moves the pieces it starts with.
      if (editorSpec(variant.id).fixedSet) {
        expect(el.querySelectorAll('.editor-palette__piece')).toHaveLength(0);
        return;
      }
      expect(
        el.querySelectorAll('.editor-palette--top .editor-palette__piece').length,
      ).toBeGreaterThan(0);
      expect(
        el.querySelectorAll('.editor-palette--bottom .editor-palette__piece').length,
      ).toBeGreaterThan(0);
    });
  }

  it('xiangqi: the start position is valid and the analysis link is live', () => {
    const el = mount('xiangqi');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(link.getAttribute('aria-disabled')).toBe('false');
    expect(el.querySelector<HTMLElement>('.editor-validation')!.hidden).toBe(true);
    expect(fenField(el).value).toBe(
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR r - - 0 1',
    );
    expect(decodeURIComponent(link.getAttribute('href')!.split('?fen=')[1]!)).toBe(
      fenField(el).value,
    );
  });

  it('xiangqi: a palette piece then a square places it and the FEN changes', () => {
    const el = mount('xiangqi');
    const before = fenField(el).value;
    palette(el, 'red', 'cannon').click();
    expect(palette(el, 'red', 'cannon').getAttribute('aria-pressed')).toBe('true');
    square(el, 'e5').click();
    const after = fenField(el).value;
    expect(after).not.toBe(before);
    expect(after.split(' ')[0]!.split('/')[5]).toBe('4C4');
    // The brush stays selected: a second square gets the same piece.
    square(el, 'a5').click();
    expect(fenField(el).value.split(' ')[0]!.split('/')[5]).toBe('C3C4');
  });

  it('xiangqi: the delete brush removes a piece', () => {
    const el = mount('xiangqi');
    brush(el, 'delete').click();
    square(el, 'a1').click();
    expect(fenField(el).value.split(' ')[0]!.split('/')[9]).toBe('1NBAKABNR');
    expect(square(el, 'a1').classList.contains('has-piece')).toBe(false);
  });

  it('xiangqi: pointer click-then-click moves a piece', () => {
    const el = mount('xiangqi');
    square(el, 'b3').click();
    expect(square(el, 'b3').classList.contains('is-selected')).toBe(true);
    square(el, 'b5').click();
    const rows = fenField(el).value.split(' ')[0]!.split('/');
    expect(rows[7]).toBe('7C1');
    expect(rows[5]).toBe('1C7');
  });

  it('xiangqi: clear board empties the position and flags it invalid', () => {
    const el = mount('xiangqi');
    buttonNamed(el, 'Clear board').click();
    expect(fenField(el).value).toBe('9/9/9/9/9/9/9/9/9/9 r - - 0 1');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(link.getAttribute('aria-disabled')).toBe('true');
    expect(el.querySelector<HTMLElement>('.editor-validation')!.hidden).toBe(false);
    buttonNamed(el, 'Start position').click();
    expect(link.getAttribute('aria-disabled')).toBe('false');
  });

  it('xiangqi: side to move is written into the FEN', () => {
    const el = mount('xiangqi');
    const black = el.querySelector<HTMLInputElement>('input[name="editor-turn"][value="black"]')!;
    black.checked = true;
    black.dispatchEvent(new Event('change'));
    expect(fenField(el).value.endsWith(' b - - 0 1')).toBe(true);
  });

  it('xiangqi: ?fen= seeds the editor', () => {
    const seed = '4k4/9/9/9/9/9/9/9/9/4K4 b - - 0 1';
    const el = mount('xiangqi', seed);
    expect(fenField(el).value).toBe(seed);
    expect(
      el.querySelector<HTMLInputElement>('input[name="editor-turn"][value="black"]')!.checked,
    ).toBe(true);
  });

  it('xiangqi: a round trip with no piece changed keeps both move counters', () => {
    const seed = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 7 12';
    const el = mount('xiangqi', seed);
    expect(fenField(el).value).toBe(seed);
    expect(linkFen(el)).toBe(seed);
    // Side to move is not a piece change.
    const red = el.querySelector<HTMLInputElement>('input[name="editor-turn"][value="red"]')!;
    red.checked = true;
    red.dispatchEvent(new Event('change'));
    expect(fields(el).slice(-3)).toEqual(['-', '7', '12']);
  });

  it('xiangqi: a piece change keeps the move number and restarts the half-move clock', () => {
    const el = mount(
      'xiangqi',
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 7 12',
    );
    brush(el, 'delete').click();
    square(el, 'a1').click();
    expect(fields(el).slice(-2)).toEqual(['0', '12']);
    expect(linkFen(el).split(' ').slice(-2)).toEqual(['0', '12']);
    // Putting the piece back is the opened placement again: both counters return.
    palette(el, 'red', 'chariot').click();
    square(el, 'a1').click();
    expect(fields(el).slice(-2)).toEqual(['7', '12']);
  });

  it('xiangqi: a FEN typed into the box brings its own counters', () => {
    const el = mount('xiangqi');
    const field = fenField(el);
    field.value = '4k4/9/9/9/9/9/9/9/9/4K4 r - - 3 40';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(fields(el).slice(-2)).toEqual(['3', '40']);
  });

  it('xiangqi: an unreadable ?fen= falls back to the start position', () => {
    const el = mount('xiangqi', 'not a fen');
    expect(fenField(el).value).toBe(
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR r - - 0 1',
    );
  });

  it('xiangqi: the FEN field loads a typed position on Enter and reports garbage inline', () => {
    const el = mount('xiangqi');
    const field = fenField(el);
    field.value = '4k4/9/9/9/9/9/9/9/9/4K4 r - - 0 1';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(el.querySelectorAll('.editor-square.has-piece').length).toBe(2);
    field.value = 'garbage';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    const error = el.querySelector<HTMLElement>('.editor-fen__error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('Could not read');
    // The board is untouched by a failed load.
    expect(el.querySelectorAll('.editor-square.has-piece').length).toBe(2);
  });

  it('jieqi: revealed pieces cannot expand the standard set passed to analysis', () => {
    // A late-game position: one general per side, all other pieces captured.
    // Analysis must not accept a third chariot, and since #1309 the palette
    // cannot paint one: the full set caps the board before the kernel would.
    const el = mount('jieqi', '4k4/9/9/9/9/9/9/9/9/3K5 w R0A0C0P0N0B0r0a0c0p0n0b0 0 1');
    expect(modeOf(el)).toBe('free');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(link.getAttribute('aria-disabled')).toBe('false');
    palette(el, 'red', 'chariot').click();
    square(el, 'a5').click();
    square(el, 'b5').click();
    expect(link.getAttribute('aria-disabled')).toBe('false');
    square(el, 'c5').click();
    expect(square(el, 'c5').classList.contains('has-piece')).toBe(false);
    expect(el.querySelector('.editor-notice')!.textContent).toBe(
      'Red Chariot: all 2 in the set are already face up.',
    );
    expect(link.getAttribute('aria-disabled')).toBe('false');
    expect(palette(el, 'red', 'chariot').getAttribute('aria-disabled')).toBe('true');
    // A move re-seats a counted piece and is never refused by the set.
    brush(el, 'pointer').click();
    square(el, 'a5').click();
    square(el, 'c5').click();
    expect(square(el, 'a5').classList.contains('has-piece')).toBe(false);
    expect(square(el, 'c5').classList.contains('has-piece')).toBe(true);
  });

  // #1308: the deal survives the editor. Before, a six-field ?fen= lost its
  // sixth field on read, and every render re-sampled the unset pieces, so the
  // analysis link changed under the author's hand.
  for (const variant of DEALT) {
    it(`${variant}: a dealt ?fen= keeps its deal in the box and the analysis link`, () => {
      const dealt = fenField(mount(variant)).value;
      root?.remove();
      window.history.replaceState(null, '', '/');
      expect(dealt.split(' ')).toHaveLength(variant === 'ffq-banqi' ? 12 : 6);
      const el = mount(variant, dealt);
      expect(fenField(el).value).toBe(dealt);
      const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
      expect(new URL(link.href).searchParams.get('fen')).toBe(dealt);
    });
  }

  function identityPicker(el: HTMLElement): HTMLElement {
    return el.querySelector<HTMLElement>('.editor-identity')!;
  }

  function choice(el: HTMLElement, color: string, role: string): HTMLButtonElement | null {
    return identityPicker(el).querySelector<HTMLButtonElement>(
      `.editor-identity__choice[data-color="${color}"][data-role="${role}"]`,
    );
  }

  // ── The two modes (#1372) ───────────────────────────────────────────────
  for (const variant of DEALT) {
    describe(`${variant}: the modes`, () => {
      const spec = editorSpec(variant);
      const covered = [...spec.start().board.entries()]
        .filter(([name, piece]) => piece.faceDown && !spec.startFaceUp?.includes(name))
        .map(([name]) => name);

      it('opens on a random full deal with every covered piece named', () => {
        const el = mount(variant);
        expect(modeOf(el)).toBe('deal');
        expect(live(el)).toBe(true);
        expect(linkFen(el)).toBe(fenField(el).value);
        for (const name of covered) expect(under(el, name), name).not.toBe('');
        // The deal is in the address bar, so a reload opens the same one.
        expect(new URLSearchParams(window.location.search).get('fen')).toBe(fenField(el).value);
        // Nothing to place or remove in this mode.
        expect(el.querySelector<HTMLElement>('.editor-palette-strip')!.hidden).toBe(true);
        expect(el.querySelector<HTMLElement>('.editor-brushes')!.hidden).toBe(true);
        expect(confirmRow(el).hidden).toBe(true);
        const other = mount(variant);
        window.history.replaceState(null, '', '/');
        expect(fenField(mount(variant)).value).not.toBe(fenField(other).value);
      });

      it('a swap trades two identities and nothing else', () => {
        const el = mount(variant);
        // Two covered pieces of one ink that hide different pieces.
        const a = covered[0]!;
        const b = covered.find(
          (name) =>
            under(el, name) !== under(el, a) &&
            under(el, name).split(' ')[0] === under(el, a).split(' ')[0],
        )!;
        const before = fields(el);
        const [idA, idB] = [under(el, a), under(el, b)];
        square(el, a).click();
        expect(square(el, a).classList.contains('is-selected')).toBe(true);
        square(el, b).click();
        expect(under(el, a)).toBe(idB);
        expect(under(el, b)).toBe(idA);
        const after = fields(el);
        expect(after.slice(0, -1)).toEqual(before.slice(0, -1));
        expect(after.at(-1)).not.toBe(before.at(-1));
        expect(sorted(after.at(-1)!)).toBe(sorted(before.at(-1)!));
        expect(modeOf(el)).toBe('deal');
        expect(live(el)).toBe(true);
        expect(linkFen(el)).toBe(fenField(el).value);
      });

      it('Reshuffle deals again and leaves the position', () => {
        const el = mount(variant);
        const start = fields(el);
        const button = shuffle(el)!;
        expect(button.hidden).toBe(false);
        expect(button.textContent).toBe('Reshuffle');
        expect(button.title).toBe(
          variant === 'jieqi'
            ? 'Deal again what is under the face-down pieces'
            : 'Mix the face-down pieces again',
        );
        button.click();
        const again = fields(el);
        expect(again.slice(0, -1)).toEqual(start.slice(0, -1));
        expect(again.at(-1)).not.toBe(start.at(-1));
        expect(linkFen(el)).toBe(fenField(el).value);
        expect(modeOf(el)).toBe('deal');
        chooseMode(el, 'free');
        expect(shuffle(el)!.hidden).toBe(true);
      });

      it('switching to Free edit keeps the position, and back on a full start does not ask', () => {
        const el = mount(variant);
        const fen = fenField(el).value;
        chooseMode(el, 'free');
        expect(modeOf(el)).toBe('free');
        expect(fenField(el).value).toBe(fen);
        expect(el.querySelector<HTMLElement>('.editor-palette-strip')!.hidden).toBe(false);
        chooseMode(el, 'deal');
        expect(modeOf(el)).toBe('deal');
        expect(confirmRow(el).hidden).toBe(true);
        expect(fenField(el).value).toBe(fen);
      });

      it('back to Starting deal from another position asks on the page first', () => {
        const native = vi.fn();
        vi.stubGlobal('confirm', native);
        try {
          const el = mountFree(variant);
          brush(el, 'delete').click();
          square(el, covered[0]!).click();
          const edited = fenField(el).value;
          chooseMode(el, 'deal');
          expect(confirmRow(el).hidden).toBe(false);
          expect(confirmRow(el).textContent).toContain('replaces this position');
          // Nothing has changed until it is confirmed.
          expect(modeOf(el)).toBe('free');
          expect(fenField(el).value).toBe(edited);
          buttonNamed(el, 'Keep position').click();
          expect(confirmRow(el).hidden).toBe(true);
          expect(modeOf(el)).toBe('free');
          expect(fenField(el).value).toBe(edited);
          chooseMode(el, 'deal');
          buttonNamed(el, 'Replace').click();
          expect(modeOf(el)).toBe('deal');
          expect(confirmRow(el).hidden).toBe(true);
          expect(square(el, covered[0]!).classList.contains('has-piece')).toBe(true);
          expect(live(el)).toBe(true);
          expect(native).not.toHaveBeenCalled();
        } finally {
          vi.unstubAllGlobals();
        }
      });

      it('a pasted or linked position opens in the mode that fits it', () => {
        const el = mount(variant);
        const full = fenField(el).value;
        chooseMode(el, 'free');
        brush(el, 'delete').click();
        square(el, covered[0]!).click();
        const partial = fenField(el).value;
        const paste = (fen: string): void => {
          fenField(el).value = fen;
          buttonNamed(el, 'Set').click();
        };
        paste(full);
        expect(modeOf(el)).toBe('deal');
        paste(partial);
        expect(modeOf(el)).toBe('free');
        expect(fenField(el).value).toBe(partial);
        expect(modeOf(mount(variant, full))).toBe('deal');
        expect(modeOf(mount(variant, partial))).toBe('free');
        // An unreadable paste moves nothing.
        const again = mount(variant, partial);
        fenField(again).value = 'garbage';
        buttonNamed(again, 'Set').click();
        expect(modeOf(again)).toBe('free');
      });

      it('a removed piece is a captured one, and the same piece comes back', () => {
        const el = mountFree(variant);
        expect(el.querySelector('.editor-pool, .editor-stepper')).toBeNull();
        expect(el.textContent).not.toContain('Not on board');
        const before = fenField(el).value;
        const name = covered[0]!;
        const hidden = under(el, name);
        brush(el, 'delete').click();
        square(el, name).click();
        expect(fenField(el).value).not.toBe(before);
        expect(live(el)).toBe(true);
        expect(linkFen(el)).toBe(fenField(el).value);
        // One piece is missing, so a new cover there can only hide that one.
        const ink = variant === 'jieqi' ? hidden.split(' ')[0]!.toLowerCase() : 'none';
        palette(el, ink, 'face-down').click();
        square(el, name).click();
        expect(under(el, name)).toBe(hidden);
        expect(fields(el).at(-1)).toBe(before.split(' ').at(-1));
      });

      it('turns a covered piece over and back', () => {
        const el = mountFree(variant);
        const name = covered[0]!;
        const hidden = under(el, name);
        const before = fields(el);
        square(el, name).click();
        expect(identityPicker(el).hidden).toBe(false);
        buttonNamed(el, 'Turn face up').click();
        expect(under(el, name)).toBe('');
        expect(square(el, name).classList.contains('has-piece')).toBe(true);
        expect(fields(el).at(-1)).toHaveLength(before.at(-1)!.length - 1);
        expect(live(el)).toBe(true);
        expect(linkFen(el)).toBe(fenField(el).value);
        square(el, name).click();
        buttonNamed(el, 'Turn face down').click();
        expect(under(el, name)).toBe(hidden);
        expect(fields(el)[0]).toBe(before[0]);
        expect(fields(el).at(-1)).toBe(before.at(-1));
      });
    });
  }

  it('jieqi: a red and a black piece do not swap, and the notice says why', () => {
    const el = mount('jieqi');
    const before = fenField(el).value;
    square(el, 'a1').click();
    square(el, 'a10').click();
    expect(fenField(el).value).toBe(before);
    expect(el.querySelector('.editor-notice')!.textContent).toBe(
      'A hidden piece can only swap with one of its own color.',
    );
    // The generals are never dealt, so they are not picked up.
    square(el, 'e1').click();
    expect(square(el, 'e1').classList.contains('is-selected')).toBe(false);
  });

  it('Fanfanqi: opens with four pieces face-up, and they join the swap', () => {
    const hiddenGeneral = (root: HTMLElement): string | undefined =>
      [...root.querySelectorAll<HTMLElement>('.editor-square')]
        .map((hit) => hit.dataset.square!)
        .find(
          (name) => under(root, name) === 'Red General' || under(root, name) === 'Black General',
        );
    // The deal is random, and about one deal in 80 turns both generals face-up;
    // deal again until one is covered. The editor keeps its deal in ?fen=, which
    // the next mount would read back, so clear it first.
    let el = mount('ffq-banqi');
    for (let tries = 0; !hiddenGeneral(el) && tries < 50; tries += 1) {
      el.remove();
      window.history.replaceState(null, '', '/');
      el = mount('ffq-banqi');
    }
    const faceUp = editorSpec('ffq-banqi').startFaceUp!;
    expect(faceUp).toHaveLength(FFQ_BANQI_FACE_UP_SQUARES.length);
    for (const name of faceUp) {
      expect(square(el, name).classList.contains('has-piece'), name).toBe(true);
      expect(under(el, name), name).toBe('');
    }
    const other = hiddenGeneral(el)!;
    const hidden = under(el, other);
    square(el, other).click();
    square(el, faceUp[0]!).click();
    expect(under(el, other)).not.toBe(hidden);
    expect(fields(el)[0]).toContain(hidden === 'Red General' ? 'G' : 'g');
    expect(modeOf(el)).toBe('deal');
    expect(live(el)).toBe(true);
  });

  it('a variant with no deal has no modes and no Reshuffle', () => {
    for (const variant of ['xiangqi', 'jungle', 'gomoku'] as const) {
      const el = mount(variant);
      expect(el.querySelector('.editor-modes'), variant).toBeNull();
      expect(shuffle(el), variant).toBeNull();
      expect(el.querySelector<HTMLElement>('.editor-palette-strip')!.hidden, variant).toBe(false);
      buttonNamed(el, 'Clear board');
    }
  });

  // ── Free edit ───────────────────────────────────────────────────────────
  it('banqi: the pool in the FEN is what the board hides, worked out as it changes', () => {
    const el = mountFree('banqi');
    expect(fields(el).slice(0, 5).join(' ')).toBe(
      'XXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
    );
    buttonNamed(el, 'Clear board').click();
    expect(fenField(el).value).toBe('8/8/8/8 r - 0 1');
    palette(el, 'red', 'general').click();
    square(el, 'a1').click();
    // No cover on the board, so nothing is hidden: the rest is captured.
    expect(fenField(el).value).toBe('8/8/8/G7 r - 0 1');
    expect(
      el.querySelector<HTMLInputElement>('input[name="editor-turn"][value="-"]')!.disabled,
    ).toBe(true);
    palette(el, 'none', 'face-down').click();
    square(el, 'b1').click();
    const hidden = fields(el)[5]!;
    expect(hidden).toHaveLength(1);
    expect(fields(el).slice(0, 5)).toEqual(['8/8/8/GX6', 'r', `${hidden}1`, '0', '1']);
    expect(hidden).not.toBe('G');
  });

  it('banqi: the picker offers every piece and a pick names the tile', () => {
    const el = mountFree('banqi');
    expect(identityPicker(el).hidden).toBe(true);
    square(el, 'a1').click();
    expect(identityPicker(el).hidden).toBe(false);
    expect(identityPicker(el).querySelectorAll('.editor-identity__choice')).toHaveLength(14);
    expect(
      identityPicker(el).querySelectorAll('.editor-identity__choice[aria-pressed="true"]'),
    ).toHaveLength(1);
    const before = fields(el);
    choice(el, 'red', 'general')!.click();
    expect(identityPicker(el).hidden).toBe(true);
    expect(label(el, 'a1')).toBe('a1, hidden Red General');
    // The tile that held it took this one's piece: the set is the same.
    expect(sorted(fields(el)[5]!)).toBe(sorted(before[5]!));
    expect(linkFen(el)).toBe(fenField(el).value);
    const again = mount('banqi', fenField(el).value);
    expect(label(again, 'a1')).toBe('a1, hidden Red General');
  });

  it('banqi: the full set binds the face-up pieces, and the control says why (#1309)', () => {
    const el = mountFree('banqi');
    const cannon = (): HTMLButtonElement => palette(el, 'red', 'cannon');
    expect(cannon().getAttribute('aria-disabled')).toBeNull();
    cannon().click();
    square(el, 'a1').click();
    square(el, 'b1').click();
    const reason = 'Red Cannon: all 2 in the set are already face up.';
    expect(cannon().getAttribute('aria-disabled')).toBe('true');
    expect(cannon().title).toBe(reason);
    expect(cannon().getAttribute('aria-label')).toBe(`Red Cannon. ${reason}`);
    square(el, 'c1').click();
    expect(under(el, 'c1')).not.toBe('');
    expect(el.querySelector('.editor-notice')!.textContent).toBe(reason);
    // Nor can a cover be said to hide a third.
    brush(el, 'pointer').click();
    square(el, 'c1').click();
    const taken = choice(el, 'red', 'cannon')!;
    expect(taken.getAttribute('aria-disabled')).toBe('true');
    expect(taken.title).toBe(reason);
    taken.click();
    expect(under(el, 'c1')).not.toBe('Red Cannon');
    // Removing one frees it.
    brush(el, 'delete').click();
    square(el, 'a1').click();
    expect(cannon().getAttribute('aria-disabled')).toBeNull();
    // A set of one reads as one.
    palette(el, 'red', 'general').click();
    square(el, 'a1').click();
    expect(palette(el, 'red', 'general').title).toBe(
      'Red General: the only one in the set is already face up.',
    );
  });

  it('a cover on an empty square of a full board is refused: no piece is left', () => {
    const el = mountFree('three-kingdoms-banqi');
    const before = fenField(el).value;
    palette(el, 'none', 'face-down').click();
    square(el, 'e3').click();
    expect(fenField(el).value).toBe(before);
    expect(el.querySelector('.editor-notice')!.textContent).toBe(
      'No piece of the set is left to add.',
    );
  });

  it('jieqi: a covered piece is offered only its own color', () => {
    const el = mountFree('jieqi');
    square(el, 'a1').click();
    const offered = [
      ...identityPicker(el).querySelectorAll<HTMLButtonElement>('.editor-identity__choice'),
    ];
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.every((button) => button.dataset.color === 'red')).toBe(true);
    choice(el, 'red', 'cannon')!.click();
    expect(label(el, 'a1')).toBe('a1, hidden Red Cannon');
    expect(live(el)).toBe(true);
  });

  it('jieqi: the generals are never covered', () => {
    const el = mountFree('jieqi');
    square(el, 'e1').click();
    expect(identityPicker(el).hidden).toBe(true);
  });

  // Three Kingdoms banqi: 32 tiles on the 9x5 points, none on the e file or the
  // 3rd rank (#1308).
  it('three-kingdoms-banqi: the start deals 32 tiles and a pick round-trips', () => {
    const el = mountFree('three-kingdoms-banqi');
    expect(fields(el).slice(0, 5).join(' ')).toBe(
      'XXXX1XXXX/XXXX1XXXX/9/XXXX1XXXX/XXXX1XXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
    );
    expect(el.querySelectorAll('.editor-square')).toHaveLength(45);
    square(el, 'i5').click();
    expect(identityPicker(el).querySelectorAll('.editor-identity__choice')).toHaveLength(14);
    choice(el, 'black', 'cannon')!.click();
    const box = fenField(el).value;
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(new URL(link.href).pathname).toBe('/analysis/three-kingdoms-banqi');
    expect(linkFen(el)).toBe(box);
    const again = mount('three-kingdoms-banqi', box);
    expect(fenField(again).value).toBe(box);
    expect(label(again, 'i5')).toBe('i5, hidden Black Cannon');
  });

  it('a pasted FEN past the full set is refused through the FEN error (planted)', () => {
    const el = mount('banqi');
    // Three red cannons face-up: the set has two.
    const over = 'CCCXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX r G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1';
    const before = label(el, 'a4');
    const field = fenField(el);
    field.value = over;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const error = el.querySelector<HTMLElement>('.editor-fen__error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('Red Cannon: the set has 2, this FEN has 3.');
    expect(fenField(el).value).toBe(over);
    expect(label(el, 'a4')).toBe(before);
    expect(modeOf(el)).toBe('deal');
  });

  it('a linked FEN past the full set opens the start and says why (planted)', () => {
    const el = mount(
      'banqi',
      'CCCXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX r G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
    );
    expect(fields(el)[0]).toBe('XXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX');
    expect(modeOf(el)).toBe('deal');
    const error = el.querySelector<HTMLElement>('.editor-fen__error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('Red Cannon: the set has 2, this FEN has 3.');
  });

  it('the picker is a pointer-brush tool only', () => {
    const el = mountFree('banqi');
    square(el, 'a1').click();
    expect(identityPicker(el).hidden).toBe(false);
    brush(el, 'delete').click();
    expect(identityPicker(el).hidden).toBe(true);
  });

  it('banqi: the board never flips, so there is no Flip button', () => {
    const el = mount('banqi');
    expect(buttonNamed(el, 'Flip board').hidden).toBe(true);
    expect(buttonNamed(mount('jieqi'), 'Flip board').hidden).toBe(false);
  });

  it('jieqi: a dark piece on a non-home square is rejected', () => {
    const el = mountFree('jieqi');
    const before = fenField(el).value;
    palette(el, 'red', 'face-down').click();
    square(el, 'e5').click();
    expect(fenField(el).value).toBe(before);
    const notice = el.querySelector<HTMLElement>('.editor-notice')!;
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain('home square');
    // The same brush on a home square is fine (after the delete brush frees it).
    brush(el, 'delete').click();
    square(el, 'a1').click();
    palette(el, 'red', 'face-down').click();
    square(el, 'a1').click();
    expect(fenField(el).value).toBe(before);
    expect(notice.hidden).toBe(true);
  });

  // ── Gomoku ──────────────────────────────────────────────────────────────
  it('gomoku: stones go down, the side to move is kept, and the link carries both', () => {
    const el = mount('gomoku');
    expect(fenField(el).value).toBe(`${Array(15).fill('15').join('/')} b`);
    expect(live(el)).toBe(true);
    el.querySelector<HTMLButtonElement>('.editor-palette--bottom .editor-palette__piece')!.click();
    square(el, 'h8').click();
    expect(square(el, 'h8').classList.contains('has-piece')).toBe(true);
    const white = [...el.querySelectorAll<HTMLInputElement>('input[name="editor-turn"]')].find(
      (input) => input.value === 'white',
    )!;
    white.checked = true;
    white.dispatchEvent(new Event('change'));
    const fen = fenField(el).value;
    expect(fen.split(' ')[1]).toBe('w');
    expect(live(el)).toBe(true);
    expect(linkFen(el)).toBe(fen);
    expect(fenField(mount('gomoku', fen)).value).toBe(fen);
  });

  // ── Go ──────────────────────────────────────────────────────────────────
  it('go: stones go down on points, the side to move is kept, and the link carries both', () => {
    const el = mount('go');
    expect(fenField(el).value).toBe(`${Array(9).fill('9').join('/')} b 0 0,0 7`);
    expect(live(el)).toBe(true);
    // Black moves first, so its palette is listed first; the board has no near side.
    expect(el.querySelector<HTMLElement>('.editor-palette--top')!.dataset.color).toBe('black');
    expect(
      el
        .querySelector<HTMLElement>('.editor-palette--top .editor-palette__piece')!
        .getAttribute('aria-label'),
    ).toBe('Black stone');
    el.querySelector<HTMLButtonElement>('.editor-palette--top .editor-palette__piece')!.click();
    square(el, 'e5').click();
    expect(square(el, 'e5').classList.contains('has-piece')).toBe(true);
    const white = [...el.querySelectorAll<HTMLInputElement>('input[name="editor-turn"]')].find(
      (input) => input.value === 'white',
    )!;
    white.checked = true;
    white.dispatchEvent(new Event('change'));
    const fen = fenField(el).value;
    expect(fen).toBe('9/9/9/9/4B4/9/9/9/9 w 0 0,0 7');
    expect(live(el)).toBe(true);
    expect(linkFen(el)).toBe(fen);
    expect(fenField(mount('go', fen)).value).toBe(fen);
  });

  it('go: a stone left with no liberties holds the links and says why', () => {
    const el = mount('go', '9/9/9/9/9/9/9/B8/WB7 b 0 0,0 7');
    expect(live(el)).toBe(false);
    const validation = el.querySelector<HTMLElement>('.editor-validation')!;
    expect(validation.hidden).toBe(false);
    expect(validation.textContent).toContain('no liberties');
  });

  it('gomoku, Go, Fanfanqi and Chinese checkers say so when the site does not offer them', () => {
    vi.stubEnv('VITE_GOMOKU_ENABLED', 'false');
    vi.stubEnv('VITE_GO_ENABLED', 'false');
    vi.stubEnv('VITE_FFQ_BANQI_ENABLED', 'false');
    vi.stubEnv('VITE_CHINESE_CHECKERS_ENABLED', 'false');
    setResolvedAdmin(false);
    for (const variant of ['gomoku', 'go', 'ffq-banqi', 'chinese-checkers'] as const) {
      const el = mount(variant);
      expect(el.querySelector('.editor-page'), variant).toBeNull();
      expect(el.querySelector('main h1')!.textContent, variant).toContain('unavailable');
    }
  });

  // ── Chinese checkers ────────────────────────────────────────────────────
  describe('chinese-checkers', () => {
    const START = 'B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR/R r';

    it('opens on the start with a hit target on every hole and none off the board', () => {
      const el = mount('chinese-checkers');
      expect(fenField(el).value).toBe(START);
      expect(live(el)).toBe(true);
      expect(el.querySelectorAll('.editor-square')).toHaveLength(49);
      expect(square(el, 'g1')).not.toBeNull();
      expect(square(el, 'a1')).toBeNull();
      // The move-counter note sits under the side to move.
      expect(el.querySelector('.editor-card__note')!.textContent).toBe(
        'Moves count from 1 in this position, so each side has 50 moves to clear its starting corner.',
      );
    });

    function hasPiece(el: HTMLElement, name: string): boolean {
      return square(el, name).classList.contains('has-piece');
    }

    function errorText(el: HTMLElement): string | null {
      const error = el.querySelector<HTMLElement>('.editor-fen__error')!;
      return error.hidden ? null : error.textContent;
    }

    function pasteFen(el: HTMLElement, fen: string): void {
      fenField(el).value = fen;
      buttonNamed(el, 'Set').click();
    }

    /** A pointer drag across the hit layer, as installBoardDrag reads it. */
    function drag(el: HTMLElement, from: string, to: string | null): void {
      const source = square(el, from);
      source.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 0, clientY: 0 }),
      );
      const target = to ? square(el, to) : null;
      const original = document.elementFromPoint;
      document.elementFromPoint = () => target;
      try {
        document.dispatchEvent(new PointerEvent('pointermove', { clientX: 40, clientY: 40 }));
        document.dispatchEvent(new PointerEvent('pointerup', { clientX: 40, clientY: 40 }));
      } finally {
        document.elementFromPoint = original;
      }
    }

    it('has a fixed set: no palette, no delete brush, no clear, and a move hint', () => {
      const el = mount('chinese-checkers');
      expect(el.querySelector<HTMLElement>('.editor-palette-strip')!.hidden).toBe(true);
      expect(el.querySelector<HTMLElement>('.editor-brushes')!.hidden).toBe(true);
      expect(el.querySelectorAll('.editor-palette__piece')).toHaveLength(0);
      expect(el.querySelector('.editor-brush[data-brush="delete"]')).toBeNull();
      expect(buttonNamed(el, 'Clear board').hidden).toBe(true);
      expect(buttonNamed(el, 'Start position').hidden).toBe(false);
      expect(el.querySelector('.editor-fixed-hint')!.textContent).toBe(
        'Drag a piece to any empty hole, or tap the piece and then the hole.',
      );
    });

    it('taps a piece and then an empty hole to move it, and keeps the side to move', () => {
      const el = mount('chinese-checkers');
      square(el, 'g1').click();
      expect(square(el, 'g1').classList.contains('is-selected')).toBe(true);
      square(el, 'd7').click();
      expect(hasPiece(el, 'g1')).toBe(false);
      expect(hasPiece(el, 'd7')).toBe(true);
      expect(el.querySelectorAll('.editor-square.is-selected')).toHaveLength(0);
      const blue = [...el.querySelectorAll<HTMLInputElement>('input[name="editor-turn"]')].find(
        (input) => input.value === 'blue',
      )!;
      blue.checked = true;
      blue.dispatchEvent(new Event('change'));
      const fen = fenField(el).value;
      expect(fen).toBe('B/BB/BBB/BBBB/5/6/3R3/6/5/RRRR/RRR/RR/1 b');
      expect(live(el)).toBe(true);
      expect(linkFen(el)).toBe(fen);
      expect(
        el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!.getAttribute('href'),
      ).toMatch(/^\/analysis\/chinese-checkers\?fen=/);
      expect(fenField(mount('chinese-checkers', fen)).value).toBe(fen);
    });

    it('a tap never takes a piece: on another piece it picks that one up instead', () => {
      const el = mount('chinese-checkers');
      square(el, 'g1').click();
      // Onto a piece of the other side, then onto one of its own.
      square(el, 'a13').click();
      expect(fenField(el).value).toBe(START);
      expect(square(el, 'a13').classList.contains('is-selected')).toBe(true);
      expect(square(el, 'g1').classList.contains('is-selected')).toBe(false);
      // Tapping the held piece again puts it back.
      square(el, 'a13').click();
      expect(el.querySelectorAll('.editor-square.is-selected')).toHaveLength(0);
      // An empty hole with nothing held does nothing.
      square(el, 'd7').click();
      expect(fenField(el).value).toBe(START);
    });

    it('drags a piece to an empty hole; a drop on a piece or off the board is a cancel', () => {
      const el = mount('chinese-checkers');
      drag(el, 'g1', 'd7');
      expect(hasPiece(el, 'g1')).toBe(false);
      expect(hasPiece(el, 'd7')).toBe(true);
      expect(fenField(el).value).toBe('B/BB/BBB/BBBB/5/6/3R3/6/5/RRRR/RRR/RR/1 r');
      const moved = fenField(el).value;
      drag(el, 'd7', 'a13');
      expect(fenField(el).value).toBe(moved);
      drag(el, 'd7', null);
      expect(fenField(el).value).toBe(moved);
      expect(hasPiece(el, 'd7')).toBe(true);
    });

    it('Start position puts the set back', () => {
      const el = mount('chinese-checkers');
      square(el, 'g1').click();
      square(el, 'd7').click();
      expect(fenField(el).value).not.toBe(START);
      buttonNamed(el, 'Start position').click();
      expect(fenField(el).value).toBe(START);
    });

    it('refuses a pasted FEN without ten a side and says why', () => {
      const el = mount('chinese-checkers');
      // Nine Red (one taken off g1). The text stays in the field to fix, and
      // the board and the analysis link keep the last good position.
      const nine = 'B/BB/BBB/BBBB/5/6/7/6/5/RRRR/RRR/RR/1 r';
      pasteFen(el, nine);
      expect(errorText(el)).toBe('Red piece: the set has 10, this FEN has 9.');
      expect(fenField(el).value).toBe(nine);
      expect(hasPiece(el, 'g1')).toBe(true);
      expect(linkFen(el)).toBe(START);
      // Eleven Blue.
      pasteFen(el, 'B/BB/BBB/BBBB/5/6/3B3/6/5/RRRR/RRR/RR/R r');
      expect(errorText(el)).toBe('Blue piece: the set has 10, this FEN has 11.');
      expect(hasPiece(el, 'd7')).toBe(false);
      expect(linkFen(el)).toBe(START);
      // A full set elsewhere is read, and clears the reason.
      pasteFen(el, 'B/BB/BBB/BBBB/5/6/3R3/6/5/RRRR/RRR/RR/1 b');
      expect(errorText(el)).toBeNull();
      expect(fenField(el).value).toBe('B/BB/BBB/BBBB/5/6/3R3/6/5/RRRR/RRR/RR/1 b');
    });

    it('a linked position past or short of ten a side opens the start instead, and says why', () => {
      const eleven = 'B/BB/BBB/BBBB/5/6/3R3/6/5/RRRR/RRR/RR/R r';
      const over = mount('chinese-checkers', eleven);
      expect(fenField(over).value).toBe(START);
      expect(errorText(over)).toBe('Red piece: the set has 10, this FEN has 11.');
      root?.remove();
      const endgame = mount('chinese-checkers', '1/2/3/4/5/6/3R3/6/5/4/3/2/B r');
      expect(fenField(endgame).value).toBe(START);
      expect(errorText(endgame)).toBe('Red piece: the set has 10, this FEN has 1.');
    });
  });

  it('dark-chess: the castling card follows the board and writes the FEN', () => {
    const el = mount('dark-chess');
    const box = (right: string) =>
      el.querySelector<HTMLInputElement>(`.editor-chess input[data-castling="${right}"]`)!;
    for (const right of ['K', 'Q', 'k', 'q']) {
      expect(box(right).checked, right).toBe(true);
      expect(box(right).disabled, right).toBe(false);
    }
    expect(fenField(el).value).toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
    // Unticking a right drops it from the FEN.
    box('K').checked = false;
    box('K').dispatchEvent(new Event('change'));
    expect(fenField(el).value.split(' ')[2]).toBe('Qkq');
    expect(box('K').checked).toBe(false);
    // Moving the white king off e1 disables and clears both white rights.
    square(el, 'e1').click();
    square(el, 'e2').click();
    expect(box('K').disabled).toBe(true);
    expect(box('Q').disabled).toBe(true);
    expect(box('K').checked).toBe(false);
    expect(box('Q').checked).toBe(false);
    expect(box('k').disabled).toBe(false);
    expect(box('k').checked).toBe(true);
    expect(fenField(el).value.split(' ')[2]).toBe('kq');
    // The start position offers no en passant square: the select is inert.
    const select = el.querySelector<HTMLSelectElement>('.editor-chess select.editor-ep')!;
    expect(select.disabled).toBe(true);
    expect([...select.options].map((option) => option.value)).toEqual(['']);
  });

  it('dark-chess: the en passant select offers exactly the legal squares', () => {
    const el = mount('dark-chess', '4k3/8/8/8/4P3/8/8/4K3 b - - 0 1');
    const select = el.querySelector<HTMLSelectElement>('.editor-chess select.editor-ep')!;
    expect(select.disabled).toBe(false);
    expect([...select.options].map((option) => option.value)).toEqual(['', 'e3']);
    select.value = 'e3';
    select.dispatchEvent(new Event('change'));
    expect(fenField(el).value).toBe('4k3/8/8/8/4P3/8/8/4K3 b - e3 0 1');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(link.getAttribute('aria-disabled')).toBe('false');
    // Handing the move to white makes e3 impossible: the square is dropped.
    const white = el.querySelector<HTMLInputElement>('input[name="editor-turn"][value="white"]')!;
    white.checked = true;
    white.dispatchEvent(new Event('change'));
    expect(fenField(el).value).toBe('4k3/8/8/8/4P3/8/8/4K3 w - - 0 1');
    expect(
      [...el.querySelector<HTMLSelectElement>('.editor-chess select.editor-ep')!.options].map(
        (option) => option.value,
      ),
    ).toEqual(['']);
  });

  it('xiangqi: no castling card on a variant without extras', () => {
    const el = mount('xiangqi');
    expect(el.querySelector('.editor-chess')).toBeNull();
    expect(el.querySelector<HTMLElement>('.editor-extras')!.hidden).toBe(true);
  });

  it('the address bar follows the position and a reload restores it', () => {
    window.history.replaceState(null, '', '/editor/xiangqi');
    const el = mount('xiangqi');
    // The start position keeps the URL clean.
    expect(window.location.search).toBe('');
    palette(el, 'red', 'cannon').click();
    square(el, 'e5').click();
    const fen = fenField(el).value;
    expect(new URLSearchParams(window.location.search).get('fen')).toBe(fen);
    expect(window.location.pathname).toBe('/editor/xiangqi');
    // Slashes stay readable in the share link.
    expect(window.location.search).toContain('4C4/');
    buttonNamed(el, 'Start position').click();
    expect(window.location.search).toBe('');
    // Back to the edited position (the cannon brush is still active), then a
    // fresh mount from the bar.
    square(el, 'e5').click();
    expect(fenField(el).value).toBe(fen);
    const url = window.location.href;
    root!.remove();
    window.history.replaceState(null, '', url);
    const again = mount('xiangqi');
    expect(fenField(again).value).toBe(fen);
    expect(
      again.querySelector('.editor-square[data-square="e5"]')!.classList.contains('has-piece'),
    ).toBe(true);
  });

  it('the address bar is replaced, never pushed', () => {
    window.history.replaceState(null, '', '/editor/xiangqi');
    const before = window.history.length;
    const el = mount('xiangqi');
    palette(el, 'red', 'cannon').click();
    square(el, 'e5').click();
    square(el, 'a5').click();
    expect(window.history.length).toBe(before);
  });

  // The duck brush is the only brush on any variant that does not paint a piece.
  // Everything here is about the page keeping that true.
  describe('duck-xiangqi', () => {
    const START = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

    function duckBrush(el: HTMLElement): HTMLButtonElement {
      return el.querySelector<HTMLButtonElement>('.editor-palette__piece[data-role="duck"]')!;
    }

    it('opens with the duck off the board and the brush on the colourless row', () => {
      const el = mount('duck-xiangqi');
      expect(fenField(el).value).toBe(`${START} -`);
      // Colourless: on the brush row, never in either seat's palette.
      expect(el.querySelector('.editor-brushes [data-role="duck"]')).not.toBeNull();
      expect(el.querySelector('.editor-palette [data-role="duck"]')).toBeNull();
      expect(duckBrush(el).dataset.color).toBe('none');
      const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
      expect(link.getAttribute('aria-disabled')).toBe('false');
    });

    it('painting the duck twice MOVES it: there is only ever one', () => {
      const el = mount('duck-xiangqi');
      duckBrush(el).click();
      square(el, 'e6').click();
      expect(fenField(el).value).toBe(`${START} e6`);
      expect(el.querySelectorAll('[data-duck-square]').length).toBe(1);
      // The brush stays selected, so a second point is the same duck landing
      // somewhere else, not a second duck.
      square(el, 'e5').click();
      expect(fenField(el).value).toBe(`${START} e5`);
      expect(el.querySelectorAll('[data-duck-square]').length).toBe(1);
      expect(el.querySelector('[data-duck-square="e5"]')).not.toBeNull();
    });

    it('the duck cannot be painted onto an occupied point', () => {
      const el = mount('duck-xiangqi');
      duckBrush(el).click();
      // a1 holds a red chariot.
      square(el, 'a1').click();
      expect(fenField(el).value).toBe(`${START} -`);
      const notice = el.querySelector<HTMLElement>('.editor-notice')!;
      expect(notice.hidden).toBe(false);
      expect(notice.textContent).toContain('share a point');
    });

    it('a piece cannot be moved onto the duck', () => {
      const el = mount('duck-xiangqi');
      duckBrush(el).click();
      square(el, 'a3').click();
      expect(fenField(el).value).toBe(`${START} a3`);
      // Red's a-file soldier sits on a4; a3 is the duck.
      brush(el, 'pointer').click();
      square(el, 'a4').click();
      square(el, 'a3').click();
      expect(fenField(el).value).toBe(`${START} a3`);
      expect(el.querySelector<HTMLElement>('.editor-notice')!.textContent).toContain(
        'stand on the duck',
      );
    });

    it('the delete brush takes the duck off, and Clear board does too', () => {
      const el = mount('duck-xiangqi');
      duckBrush(el).click();
      square(el, 'e6').click();
      brush(el, 'delete').click();
      square(el, 'e6').click();
      expect(fenField(el).value).toBe(`${START} -`);
      duckBrush(el).click();
      square(el, 'e6').click();
      buttonNamed(el, 'Clear board').click();
      expect(fenField(el).value).toBe('9/9/9/9/9/9/9/9/9/9 w - - 0 1 -');
    });

    it('?fen= seeds the duck from the seventh field', () => {
      const el = mount('duck-xiangqi', `${START} c5`);
      expect(fenField(el).value).toBe(`${START} c5`);
      expect(el.querySelector('[data-duck-square="c5"]')).not.toBeNull();
    });
  });

  it('jieqi: the palette has no dark general', () => {
    const el = mountFree('jieqi');
    expect(palette(el, 'red', 'general')).not.toBeNull();
    expect(
      el.querySelectorAll('.editor-palette--bottom .editor-palette__piece[data-role="face-down"]')
        .length,
    ).toBe(1);
  });
});
