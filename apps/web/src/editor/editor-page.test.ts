import { initialStartFen } from '@mistboard/game';
import { afterEach, describe, expect, it } from 'vitest';
import { variantPublicSurfaceEnabled } from '../variant-public-surfaces.js';
import { EDITOR_VARIANTS, type EditorVariantId } from './editor-catalog.js';
import { seededRng } from './editor-deal.js';
import { mountEditorPage } from './editor-page.js';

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

afterEach(() => {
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
    const el = mount('jieqi');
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
    buttonNamed(el, 'Start position').click();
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
        (entry) => entry.id === variant.id || variantPublicSurfaceEnabled(entry.id),
      );
      expect(rows).toHaveLength(offered.length);
      expect(el.querySelector('.editor-board__svg svg'), 'board svg').not.toBeNull();
      expect(el.querySelectorAll('.editor-square').length).toBeGreaterThan(0);
      expect(fenField(el).value).not.toBe('');
      const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
      expect(link.getAttribute('href')).toMatch(new RegExp(`^/analysis/${variant.id}\\?fen=`));
      // Both palettes carry the two colours' pieces.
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

  it('banqi: placing a face-down tile updates the status line and the pool in the FEN', () => {
    const el = mount('banqi');
    const status = el.querySelector<HTMLElement>('.editor-pool__status')!;
    expect(status.textContent).toBe('32 face-down tiles on board, pool has 32 pieces');
    expect(fenField(el).value).toBe(
      'XXXXXXXX/XXXXXXXX/XXXXXXXX/XXXXXXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
    );

    buttonNamed(el, 'Clear board').click();
    expect(status.textContent).toBe('0 face-down tiles on board, pool has 32 pieces');
    expect(status.classList.contains('is-error')).toBe(true);

    // A revealed general leaves the pool; the opening turn is no longer offered.
    palette(el, 'red', 'general').click();
    square(el, 'a1').click();
    expect(fenField(el).value).toBe('8/8/8/G7 r A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1');
    expect(
      el.querySelector<HTMLInputElement>('input[name="editor-turn"][value="-"]')!.disabled,
    ).toBe(true);

    // A face-down tile goes on the board and the count moves toward the pool.
    palette(el, 'none', 'face-down').click();
    square(el, 'b1').click();
    expect(status.textContent).toBe('1 face-down tiles on board, pool has 31 pieces');
    expect(fenField(el).value).toBe('8/8/8/GX6 r A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1');

    // Marking a black soldier captured shrinks the pool.
    const plus = el.querySelector<HTMLButtonElement>(
      '.editor-pool__group[data-color="black"] .editor-pool__row[data-role="soldier"] .editor-stepper__button[aria-label="One more captured"]',
    )!;
    plus.click();
    expect(status.textContent).toBe('1 face-down tiles on board, pool has 30 pieces');
    expect(fenField(el).value).toBe('8/8/8/GX6 r A2E2R2H2C2S5g1a2e2r2h2c2s4 0 1');
  });

  it('jieqi: revealed pieces cannot expand the standard set passed to analysis', () => {
    // A late-game position: one general per side, all other pieces captured.
    // Analysis must not accept a third chariot, and since #1309 the palette
    // cannot paint one: the full set caps the board before the kernel would.
    const el = mount('jieqi', '4k4/9/9/9/9/9/9/9/9/3K5 w R0A0C0P0N0B0r0a0c0p0n0b0 0 1');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(link.getAttribute('aria-disabled')).toBe('false');
    palette(el, 'red', 'chariot').click();
    square(el, 'a5').click();
    square(el, 'b5').click();
    expect(link.getAttribute('aria-disabled')).toBe('false');
    square(el, 'c5').click();
    expect(square(el, 'c5').classList.contains('has-piece')).toBe(false);
    expect(el.querySelector('.editor-notice')!.textContent).toBe(
      'Red Chariot: all 2 in the set are already placed, face up or face down.',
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

  it('jieqi: a face-down brush restores an unknown piece, not a chosen hidden identity', () => {
    const el = mount('jieqi');
    const initial = fenField(el).value;
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    brush(el, 'delete').click();
    square(el, 'a1').click();
    expect(link.getAttribute('aria-disabled')).toBe('true');
    palette(el, 'red', 'face-down').click();
    square(el, 'a1').click();
    expect(fenField(el).value).toBe(initial);
    // Five public fields: identities are sampled from the standard pool only
    // when the parser creates the analysis position's six-field dealt FEN.
    expect(fenField(el).value.split(' ')).toHaveLength(5);
    const analysisFen = new URL(link.href).searchParams.get('fen')!;
    expect(analysisFen.split(' ')).toHaveLength(6);
    expect(link.getAttribute('aria-disabled')).toBe('false');
  });

  // #1308: the deal survives the editor. Before, a six-field ?fen= lost its
  // sixth field on read, and every render re-sampled the unset pieces, so the
  // analysis link changed under the author's hand.
  for (const variant of ['banqi', 'three-kingdoms-banqi', 'jieqi', 'jungle-flip'] as const) {
    it(`${variant}: a dealt ?fen= keeps its deal in the box and the analysis link`, () => {
      const dealt = initialStartFen(variant, () => 0.37)!;
      expect(dealt.split(' ')).toHaveLength(6);
      const el = mount(variant, dealt);
      expect(fenField(el).value).toBe(dealt);
      const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
      expect(new URL(link.href).searchParams.get('fen')).toBe(dealt);
    });
  }

  it('jieqi: the analysis link deals the same pieces from render to render', () => {
    const el = mount('jieqi');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    const before = new URL(link.href).searchParams.get('fen')!;
    // Take a dark piece off and put it back: the position is the same, so the
    // fill for the unset pieces must be too.
    brush(el, 'delete').click();
    square(el, 'a1').click();
    palette(el, 'red', 'face-down').click();
    square(el, 'a1').click();
    buttonNamed(el, 'Flip board').click();
    expect(new URL(link.href).searchParams.get('fen')).toBe(before);
  });

  it('banqi: the analysis link deals the same pieces from render to render', () => {
    const el = mount('banqi');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    const before = new URL(link.href).searchParams.get('fen')!;
    brush(el, 'delete').click();
    square(el, 'a1').click();
    palette(el, 'none', 'face-down').click();
    square(el, 'a1').click();
    expect(fenField(el).value.split(' ')).toHaveLength(5);
    expect(new URL(link.href).searchParams.get('fen')).toBe(before);
  });

  function identityPicker(el: HTMLElement): HTMLElement {
    return el.querySelector<HTMLElement>('.editor-identity')!;
  }

  function choice(el: HTMLElement, color: string, role: string): HTMLButtonElement | null {
    return identityPicker(el).querySelector<HTMLButtonElement>(
      `.editor-identity__choice[data-color="${color}"][data-role="${role}"]`,
    );
  }

  it('banqi: selecting a tile offers the pool and Random; a pick marks the tile', () => {
    const el = mount('banqi');
    expect(identityPicker(el).hidden).toBe(true);
    square(el, 'a1').click();
    expect(identityPicker(el).hidden).toBe(false);
    expect(identityPicker(el).querySelectorAll('.editor-identity__choice')).toHaveLength(14);
    const random = identityPicker(el).querySelector<HTMLButtonElement>('.editor-identity__random')!;
    expect(random.textContent).toBe('Random');
    expect(random.getAttribute('aria-pressed')).toBe('true');

    choice(el, 'red', 'general')!.click();
    expect(identityPicker(el).hidden).toBe(true);
    expect(square(el, 'a1').classList.contains('has-identity')).toBe(true);
    expect(square(el, 'a1').getAttribute('aria-label')).toBe('a1, hidden Red General');
    expect(square(el, 'b1').classList.contains('has-identity')).toBe(false);
    // A flip variant has no "unknown" char, so the box spells the whole deal
    // once anything is set, and the set piece reads back.
    const box = fenField(el).value;
    expect(box.split(' ')).toHaveLength(6);
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(new URL(link.href).searchParams.get('fen')).toBe(box);
    const again = mount('banqi', box);
    expect(square(again, 'a1').classList.contains('has-identity')).toBe(true);
    expect(square(again, 'a1').getAttribute('aria-label')).toBe('a1, hidden Red General');
  });

  it('banqi: an identity is never offered past the pool', () => {
    const el = mount('banqi');
    square(el, 'a1').click();
    choice(el, 'red', 'general')!.click();
    // One red general in the set: the next tile shows it ruled out, with the
    // reason on the choice (#1309), while the tile that holds it may keep it.
    square(el, 'b1').click();
    const taken = choice(el, 'red', 'general')!;
    expect(taken.getAttribute('aria-disabled')).toBe('true');
    expect(taken.title).toBe(
      'Red General: the only one in the set is already placed, face up or face down.',
    );
    taken.click();
    expect(square(el, 'b1').classList.contains('has-identity')).toBe(false);
    expect(choice(el, 'black', 'general')!.getAttribute('aria-disabled')).toBeNull();
    square(el, 'b1').click();
    square(el, 'a1').click();
    expect(choice(el, 'red', 'general')!.getAttribute('aria-pressed')).toBe('true');
    expect(choice(el, 'red', 'general')!.getAttribute('aria-disabled')).toBeNull();
    square(el, 'a1').click();
    // A face-up red general cannot join the named one (#1309): the palette
    // says why and a press places nothing.
    brush(el, 'delete').click();
    square(el, 'h4').click();
    const general = palette(el, 'red', 'general');
    expect(general.getAttribute('aria-disabled')).toBe('true');
    expect(general.title).toBe(
      'Red General: the only one in the set is already placed, face up or face down.',
    );
    general.click();
    expect(general.getAttribute('aria-pressed')).toBe('false');
    expect(el.querySelector('.editor-notice')!.textContent).toBe(
      'Red General: the only one in the set is already placed, face up or face down.',
    );
    expect(square(el, 'a1').classList.contains('has-identity')).toBe(true);
  });

  it('banqi: the full set counts face-up cannons and named ones together (#1309)', () => {
    const el = mount('banqi');
    // One red cannon face-up on a1, one named under b1: both are on the board.
    palette(el, 'red', 'cannon').click();
    square(el, 'a1').click();
    expect(palette(el, 'red', 'cannon').getAttribute('aria-disabled')).toBeNull();
    brush(el, 'pointer').click();
    square(el, 'b1').click();
    choice(el, 'red', 'cannon')!.click();
    const cannon = palette(el, 'red', 'cannon');
    expect(cannon.getAttribute('aria-disabled')).toBe('true');
    expect(cannon.title).toBe(
      'Red Cannon: all 2 in the set are already placed, face up or face down.',
    );
    expect(cannon.getAttribute('aria-label')).toBe(
      'Red Cannon. Red Cannon: all 2 in the set are already placed, face up or face down.',
    );
    square(el, 'c1').click();
    expect(choice(el, 'red', 'cannon')!.getAttribute('aria-disabled')).toBe('true');
    // Removing pieces is still allowed, and frees the slot.
    brush(el, 'delete').click();
    square(el, 'a1').click();
    expect(palette(el, 'red', 'cannon').getAttribute('aria-disabled')).toBeNull();
  });

  it('a pasted FEN past the full set is refused through the FEN error (planted)', () => {
    const el = mount('banqi');
    const before = fenField(el).value;
    // Three red cannons face-up: the set has two.
    const over = before.replace(/^XXX/, 'CCC');
    const field = fenField(el);
    field.value = over;
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const error = el.querySelector<HTMLElement>('.editor-fen__error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('Red Cannon: the set has 2, this FEN has 3.');
    expect(fenField(el).value).toBe(over);
    expect(square(el, 'a1').getAttribute('aria-label')).not.toContain('Cannon');
  });

  // Shuffle (#1309): offered on the untouched start of a dealt variant only; it
  // writes a fresh deal onto every face-down piece and leaves the position.
  function shuffle(el: HTMLElement): HTMLButtonElement | null {
    return el.querySelector<HTMLButtonElement>('button.editor-shuffle');
  }

  for (const variant of ['banqi', 'three-kingdoms-banqi', 'jieqi', 'jungle-flip'] as const) {
    it(`${variant}: Shuffle deals the start again and leaves the position`, () => {
      const el = mount(variant);
      const start = fenField(el).value;
      const button = shuffle(el)!;
      expect(button.hidden).toBe(false);
      expect(button.textContent).toBe('Reshuffle');
      expect(button.title).toBe(
        variant === 'jieqi'
          ? 'Deal again what is under the face-down pieces'
          : 'Mix the face-down pieces again',
      );
      const real = Math.random;
      try {
        Math.random = seededRng(1309);
        button.click();
        const first = fenField(el).value;
        expect(first.split(' ').slice(0, 5)).toEqual(start.split(' ').slice(0, 5));
        expect(first.split(' ')).toHaveLength(6);
        expect(first.split(' ')[5]).not.toContain('?');
        const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
        expect(new URL(link.href).searchParams.get('fen')).toBe(first);
        // Still the start: Shuffle stays, and a second press deals again.
        expect(shuffle(el)!.hidden).toBe(false);
        shuffle(el)!.click();
        const second = fenField(el).value;
        expect(second.split(' ').slice(0, 5)).toEqual(start.split(' ').slice(0, 5));
        expect(second.split(' ')[5]).not.toBe(first.split(' ')[5]);
        expect(new URL(link.href).searchParams.get('fen')).toBe(second);
      } finally {
        Math.random = real;
      }
    });
  }

  it('Shuffle is absent once the position leaves the start', () => {
    const el = mount('banqi');
    expect(shuffle(el)!.hidden).toBe(false);
    // Naming a piece is not a change of position.
    square(el, 'a1').click();
    choice(el, 'red', 'general')!.click();
    expect(shuffle(el)!.hidden).toBe(false);
    // A face-up piece is (planted).
    palette(el, 'red', 'cannon').click();
    square(el, 'b1').click();
    expect(shuffle(el)!.hidden).toBe(true);
    brush(el, 'delete').click();
    square(el, 'b1').click();
    expect(shuffle(el)!.hidden).toBe(true);
    // Back on the start position, it returns.
    buttonNamed(el, 'Start position').click();
    expect(shuffle(el)!.hidden).toBe(false);
    // A removed tile (planted).
    square(el, 'h4').click();
    expect(shuffle(el)!.hidden).toBe(true);
  });

  it('Shuffle is absent with a piece face-up in jieqi, and on a variant with no deal', () => {
    const el = mount('jieqi');
    expect(shuffle(el)!.hidden).toBe(false);
    // A dark piece turned face-up (planted).
    palette(el, 'red', 'chariot').click();
    square(el, 'a1').click();
    expect(shuffle(el)!.hidden).toBe(true);
    expect(shuffle(mount('jungle'))).toBeNull();
    expect(shuffle(mount('xiangqi'))).toBeNull();
  });

  it('a linked FEN past the full set opens the start and says why (planted)', () => {
    const start = mount('banqi');
    const startFen = fenField(start).value;
    const el = mount('banqi', startFen.replace(/^XXX/, 'CCC'));
    expect(fenField(el).value).toBe(startFen);
    const error = el.querySelector<HTMLElement>('.editor-fen__error')!;
    expect(error.hidden).toBe(false);
    expect(error.textContent).toBe('Red Cannon: the set has 2, this FEN has 3.');
  });

  it('banqi: Random clears a set identity', () => {
    const el = mount('banqi');
    square(el, 'c2').click();
    choice(el, 'black', 'cannon')!.click();
    expect(fenField(el).value.split(' ')).toHaveLength(6);
    square(el, 'c2').click();
    identityPicker(el).querySelector<HTMLButtonElement>('.editor-identity__random')!.click();
    expect(square(el, 'c2').classList.contains('has-identity')).toBe(false);
    expect(fenField(el).value.split(' ')).toHaveLength(5);
  });

  it('jieqi: a dark piece is offered only its own colour, and unset pieces stay "?"', () => {
    const el = mount('jieqi');
    square(el, 'a1').click();
    const offered = [
      ...identityPicker(el).querySelectorAll<HTMLButtonElement>('.editor-identity__choice'),
    ];
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.every((button) => button.dataset.color === 'red')).toBe(true);
    choice(el, 'red', 'cannon')!.click();
    const fields = fenField(el).value.split(' ');
    expect(fields).toHaveLength(6);
    expect(fields[5]!.replace(/\?/g, '')).toBe('C');
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(link.getAttribute('aria-disabled')).toBe('false');
    // The hand-off fills the rest, keeping the cannon.
    const handOff = new URL(link.href).searchParams.get('fen')!.split(' ');
    expect(handOff[5]).not.toContain('?');
  });

  // Three Kingdoms banqi joins the editor with banqi's deal handling (#1308):
  // 32 tiles on the 9x5 points, none on the e file or the 3rd rank.
  it('three-kingdoms-banqi: the start deals 32 tiles and a pick round-trips', () => {
    const el = mount('three-kingdoms-banqi');
    const start = fenField(el).value;
    expect(start).toBe(
      'XXXX1XXXX/XXXX1XXXX/9/XXXX1XXXX/XXXX1XXXX - G1A2E2R2H2C2S5g1a2e2r2h2c2s5 0 1',
    );
    expect(el.querySelectorAll('.editor-square')).toHaveLength(45);
    square(el, 'i5').click();
    expect(identityPicker(el).querySelectorAll('.editor-identity__choice')).toHaveLength(14);
    choice(el, 'black', 'cannon')!.click();
    expect(square(el, 'i5').classList.contains('has-identity')).toBe(true);
    const box = fenField(el).value;
    expect(box.split(' ')).toHaveLength(6);
    const link = el.querySelector<HTMLAnchorElement>('.editor-analysis-link')!;
    expect(link.getAttribute('aria-disabled')).toBe('false');
    expect(new URL(link.href).pathname).toBe('/analysis/three-kingdoms-banqi');
    expect(new URL(link.href).searchParams.get('fen')).toBe(box);
    const again = mount('three-kingdoms-banqi', box);
    expect(fenField(again).value).toBe(box);
    expect(square(again, 'i5').getAttribute('aria-label')).toBe('i5, hidden Black Cannon');
  });

  it('the picker is a pointer-brush tool only', () => {
    const el = mount('banqi');
    square(el, 'a1').click();
    expect(identityPicker(el).hidden).toBe(false);
    brush(el, 'delete').click();
    expect(identityPicker(el).hidden).toBe(true);
  });

  it('banqi: the board never flips', () => {
    const el = mount('banqi');
    expect(buttonNamed(el, 'Flip board').disabled).toBe(true);
  });

  it('jieqi: a dark piece on a non-home square is rejected', () => {
    const el = mount('jieqi');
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
    const el = mount('jieqi');
    expect(palette(el, 'red', 'general')).not.toBeNull();
    expect(
      el.querySelectorAll('.editor-palette--bottom .editor-palette__piece[data-role="face-down"]')
        .length,
    ).toBe(1);
  });
});
