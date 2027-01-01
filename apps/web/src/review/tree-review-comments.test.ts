// Authored study comments must reach VIEWERS, not just the owner's editor box.
// A study on a wide screen prints each note under its move in the move list; a
// review, and a study on the phone strip, marks commented moves with a bubble
// and shows the current node's text in its reading panel. Right-arrow at a
// branch point opens the variation picker (up/down select, right descends).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pinXiangqiNotation, xiangqiNotationChangedEvent } from '../xiangqi-notation.js';
import type { SerializedTree } from './tree-serialize.js';
import { mountXiangqiReview } from './xiangqi-review.js';

const ANNOTATED_TREE: SerializedTree = {
  version: 1,
  root: {
    annotations: { comments: [{ text: 'The intro: a hand-set composition.' }] },
    children: [
      {
        uci: 'h3e3',
        annotations: { comments: [{ text: 'The cannon centralises.' }] },
        children: [{ uci: 'h8e8', children: [] }],
      },
      {
        uci: 'b3e3',
        annotations: { comments: [{ text: 'The other cannon is passive.' }] },
        children: [],
      },
    ],
  },
};

function mount(
  initialTree: SerializedTree = ANNOTATED_TREE,
  study = false,
  editing = false,
): HTMLElement {
  const root = document.createElement('div');
  document.body.append(root);
  mountXiangqiReview(root, {
    ariaLabel: 'Study',
    title: 'Study',
    summary: '',
    moves: [],
    initialTree,
    analysis: null,
    ...(study ? { reviewSurface: 'study' as const } : {}),
    ...(editing
      ? {
          annotationEditing: true,
          aboutTab: { label: 'About', body: document.createElement('div') },
        }
      : {}),
  });
  return root;
}

function key(name: string): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
  );
}

/** Puts the page at phone width for the study strip query; returns a toggle. */
function stubStudyPhone(initial = true): (matches: boolean) => void {
  const listeners = new Set<() => void>();
  const strip = {
    matches: initial,
    media: '(max-width: 600px)',
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) =>
      query === strip.media
        ? strip
        : { matches: false, media: query, addEventListener() {}, removeEventListener() {} },
    ),
  );
  return (matches) => {
    strip.matches = matches;
    for (const listener of listeners) listener();
  };
}

const inlineNotes = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('.move-tree__comment--user, .move-tree__inline-comment--user')].map(
    (el) => el.textContent ?? '',
  );

// These tests locate cells by from-to text; pin coordinate labels so the
// reader's notation default (algebraic) does not become the subject.
beforeEach(() => pinXiangqiNotation('coordinate'));
afterEach(() => {
  pinXiangqiNotation(null);
  vi.unstubAllGlobals();
});

describe('viewer-visible study comments', () => {
  it('shows no comment box at all in a game without notes', () => {
    const root = mount({
      version: 1,
      root: { children: [{ uci: 'h3e3', children: [{ uci: 'h8e8', children: [] }] }] },
    });
    const panel = root.querySelector<HTMLElement>('.review-comment-panel');
    expect(panel?.hidden).toBe(true);
    key('ArrowLeft');
    expect(panel?.hidden).toBe(true);
    root.remove();
  });

  it('hides the box on an uncommented move of a game with notes, leaving no empty gap', () => {
    const root = mount();
    // Mount lands on h8e8, which has no note; the game has others.
    const panel = root.querySelector<HTMLElement>('.review-comment-panel');
    expect(panel?.hidden).toBe(true);
    // Back one move onto the commented h3e3: the box appears with its note.
    key('ArrowLeft');
    expect(panel?.hidden).toBe(false);
    expect(panel?.textContent).toBe('The cannon centralises.');
    root.remove();
  });

  it('marks commented moves and shows the current node text under the board', () => {
    const root = mount();
    // Two commented MOVES carry bubble markers (the root has no move cell).
    expect(root.querySelectorAll('.review-move-list__comment-marker')).toHaveLength(2);
    // No inline comment text in the list itself.
    expect(root.querySelector('.move-tree__comment--user')).toBeNull();

    // Mount lands on the mainline tip (h8e8, uncommented): panel hidden.
    const panel = root.querySelector<HTMLElement>('.review-comment-panel');
    expect(panel?.hidden).toBe(true);

    // Click the commented move: its text appears in the panel.
    const cell = [...root.querySelectorAll('.review-move-list__move')].find((c) =>
      c.textContent?.includes('h3-e3'),
    ) as HTMLElement;
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(panel?.textContent).toBe('The cannon centralises.');
    expect(panel?.hidden).toBe(false);

    // Step back to the root: the intro shows.
    key('ArrowLeft');
    expect(panel?.textContent).toBe('The intro: a hand-set composition.');
    root.remove();
  });

  it('right-arrow at a branch point opens the picker; up/down select; right descends', () => {
    const root = mount();
    key('Home'); // to the root (two children: h3e3 mainline, b3e3)
    key('ArrowRight');
    const picker = root.querySelector('.review-var-picker');
    expect(picker).not.toBeNull();
    const rows = [...(picker?.querySelectorAll('.review-var-picker__row') ?? [])];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.classList.contains('is-selected')).toBe(true);
    expect(rows[0]?.textContent).toContain('main line');
    expect(rows[1]?.textContent).toContain('The other cannon is passive.');

    key('ArrowDown');
    expect(
      root.querySelectorAll('.review-var-picker__row')[1]?.classList.contains('is-selected'),
    ).toBe(true);

    key('ArrowRight'); // descend the selected variation
    expect(root.querySelector('.review-var-picker')).toBeNull();
    expect(root.querySelector('.review-move-list__move--current')?.textContent).toContain('b3-e3');
    expect(root.querySelector('.review-comment-panel')?.textContent).toBe(
      'The other cannon is passive.',
    );
    root.remove();
  });

  it('left arrow and escape cancel the picker without moving', () => {
    const root = mount();
    key('Home');
    key('ArrowRight');
    expect(root.querySelector('.review-var-picker')).not.toBeNull();
    key('ArrowLeft');
    expect(root.querySelector('.review-var-picker')).toBeNull();
    // Still at the root: right reopens rather than stepping.
    key('ArrowRight');
    expect(root.querySelector('.review-var-picker')).not.toBeNull();
    key('Escape');
    expect(root.querySelector('.review-var-picker')).toBeNull();
    root.remove();
  });

  it('single-continuation nodes step forward without a picker', () => {
    const root = mount();
    key('Home');
    key('ArrowRight'); // picker at the branch point
    key('ArrowRight'); // descend mainline (h3e3, preselected)
    expect(root.querySelector('.review-move-list__move--current')?.textContent).toContain('h3-e3');
    key('ArrowRight'); // h3e3 has ONE child: plain step, no picker
    expect(root.querySelector('.review-var-picker')).toBeNull();
    expect(root.querySelector('.review-move-list__move--current')?.textContent).toContain('h8-e8');
    root.remove();
  });
});

describe('study notes in the move list (wide screens)', () => {
  it('prints each note under its move, leaves the introduction to the About tab, with no reading slot', () => {
    const root = mount(ANNOTATED_TREE, true);
    const rows = [...root.querySelectorAll<HTMLElement>('.review-move-list__rows > li')];
    expect(rows[0]?.className).toBe('review-move-list__row');
    expect(rows.some((li) => li.textContent?.includes('The intro'))).toBe(false);
    const note = rows.find((li) => li.textContent === 'The cannon centralises.')!;
    expect(note.classList.contains('move-tree__comment--user')).toBe(true);
    expect(note.previousElementSibling?.textContent).toContain('h3-e3');
    // The variation's note flows inside its line.
    const inline = root.querySelector('.move-tree__variation .move-tree__inline-comment--user');
    expect(inline?.textContent).toBe('The other cannon is passive.');
    expect(inlineNotes(root)).toHaveLength(2);
    expect(root.querySelector('.review-move-list__comment-marker')).toBeNull();
    const panel = root.querySelector<HTMLElement>('.review-comment-panel')!;
    expect(panel.hidden).toBe(true);
    key('ArrowLeft');
    key('Home');
    expect(panel.hidden).toBe(true);
    root.remove();
  });

  it('shows the author typing a note under the move, with no empty box', () => {
    const root = mount(
      { version: 1, root: { children: [{ uci: 'h3e3', children: [] }] } },
      true,
      true,
    );
    const panel = root.querySelector<HTMLElement>('.review-comment-panel')!;
    const editor = root.querySelector<HTMLTextAreaElement>('.annotation-editor__comment')!;
    expect(inlineNotes(root)).toEqual([]);
    editor.value = 'New move note';
    editor.dispatchEvent(new Event('input'));
    expect(inlineNotes(root)).toEqual(['New move note']);
    expect(panel.hidden).toBe(true);
    editor.value = '';
    editor.dispatchEvent(new Event('input'));
    expect(inlineNotes(root)).toEqual([]);
    expect(panel.hidden).toBe(true);
    root.remove();
  });

  it('moves the notes between the list and the slot when the width crosses the phone line', () => {
    const setPhone = stubStudyPhone(false);
    const root = mount(ANNOTATED_TREE, true);
    const panel = root.querySelector<HTMLElement>('.review-comment-panel')!;
    expect(inlineNotes(root)).toHaveLength(2);
    setPhone(true);
    expect(inlineNotes(root)).toEqual([]);
    expect(root.querySelector('.review-move-list__comment-marker')).not.toBeNull();
    expect(panel.hidden).toBe(false);
    setPhone(false);
    expect(inlineNotes(root)).toHaveLength(2);
    expect(panel.hidden).toBe(true);
    root.remove();
  });

  it('scrolls the list so a move and its whole note show when the reader steps onto it', () => {
    const root = mount(ANNOTATED_TREE, true);
    const list = root.querySelector<HTMLElement>('.review-move-list__rows')!;
    // A 100px list over 1000px of rows: move h3-e3 at 300-320, its note 320-400.
    list.style.overflowY = 'auto';
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 100 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
    const box = (top: number, bottom: number): DOMRect =>
      ({ top, bottom, left: 0, right: 200, width: 200, height: bottom - top }) as DOMRect;
    const original = HTMLElement.prototype.getBoundingClientRect;
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const shift = list.scrollTop;
        if (this === list) return box(0, 100);
        if (
          this.classList.contains('review-move-list__move') &&
          this.textContent?.includes('h3-e3')
        )
          return box(300 - shift, 320 - shift);
        if (this.textContent === 'The cannon centralises.') return box(320 - shift, 400 - shift);
        return original.call(this);
      });
    // The revealer cached its scrollers at mount, before the list could scroll.
    window.dispatchEvent(new Event('resize'));
    key('ArrowLeft'); // onto h3-e3
    expect(root.querySelector('.review-move-list__move--current')?.textContent).toContain('h3-e3');
    // The note's bottom sits on the list's bottom, not 80px below the fold.
    expect(list.scrollTop).toBe(300);
    // Stepping back onto it with both in view leaves the list where it is.
    key('ArrowRight');
    key('ArrowLeft');
    expect(list.scrollTop).toBe(300);
    rect.mockRestore();
    root.remove();
  });

  it('keeps a game review on markers and its panel', () => {
    const root = mount(ANNOTATED_TREE, false);
    expect(inlineNotes(root)).toEqual([]);
    expect(root.querySelector('.review-move-list__comment-marker')).not.toBeNull();
    root.remove();
  });
});

describe('study move-note slot (phone strip)', () => {
  beforeEach(() => {
    stubStudyPhone();
  });

  it('reserves an empty band in the right column directly after navigation', () => {
    const root = mount(ANNOTATED_TREE, true);
    const panel = root.querySelector<HTMLElement>('.review-comment-panel')!;
    expect(panel.closest('.review-shell__right')).not.toBeNull();
    expect(panel.previousElementSibling?.classList.contains('review-controls')).toBe(true);
    expect(panel.closest('.review-underboard-stack')).toBeNull();
    expect(panel.dataset.col1Area).toBe('extra');
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toBe('');
    expect(inlineNotes(root)).toEqual([]);
    key('ArrowLeft');
    expect(panel.textContent).toBe('The cannon centralises.');
    key('ArrowRight');
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toBe('');
    root.remove();
  });

  it('reserves nothing for a chapter with only an introduction', () => {
    const root = mount(
      {
        version: 1,
        root: {
          annotations: { comments: [{ text: 'Chapter introduction' }] },
          children: [{ uci: 'h3e3', children: [] }],
        },
      },
      true,
    );
    expect(root.querySelector<HTMLElement>('.review-comment-panel')?.hidden).toBe(true);
    key('Home');
    expect(root.querySelector<HTMLElement>('.review-comment-panel')?.hidden).toBe(true);
    root.remove();
  });

  it('opens the full note in a sheet and restores focus when dismissed', () => {
    const root = mount(ANNOTATED_TREE, true);
    key('ArrowLeft');
    const preview = root.querySelector<HTMLButtonElement>('.study-move-note__preview')!;
    expect(preview).not.toBeNull();
    preview.click();
    const sheet = root.querySelector<HTMLElement>('.study-move-note-sheet')!;
    expect(sheet.hidden).toBe(false);
    expect(sheet.querySelector('.study-move-note-sheet__text')?.textContent).toBe(
      'The cannon centralises.',
    );
    // Review navigation cannot change the current move behind the modal.
    key('ArrowRight');
    expect(preview.textContent).toBe('The cannon centralises.');
    key('Tab');
    expect(document.activeElement).toBe(sheet.querySelector('button'));
    key('Escape');
    expect(sheet.hidden).toBe(true);
    expect(document.activeElement).toBe(preview);
    root.remove();
  });

  it('reserves notes that occur only in a variation', () => {
    const root = mount(
      {
        version: 1,
        root: {
          children: [
            { uci: 'h3e3', children: [] },
            { uci: 'b3e3', annotations: { comments: [{ text: 'Variation note' }] }, children: [] },
          ],
        },
      },
      true,
    );
    const panel = root.querySelector<HTMLElement>('.review-comment-panel')!;
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toBe('');
    key('Home');
    key('ArrowRight');
    key('ArrowDown');
    key('ArrowRight');
    expect(panel.textContent).toBe('Variation note');
    expect(root.querySelector('.review-move-list__comment-marker')).not.toBeNull();
    root.remove();
  });

  it('updates the reservation when the author adds or clears the first move note', () => {
    const root = mount(
      { version: 1, root: { children: [{ uci: 'h3e3', children: [] }] } },
      true,
      true,
    );
    const panel = root.querySelector<HTMLElement>('.review-comment-panel')!;
    const editor = root.querySelector<HTMLTextAreaElement>('.annotation-editor__comment')!;
    expect(panel.hidden).toBe(true);
    editor.value = 'New move note';
    editor.dispatchEvent(new Event('input'));
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toBe('New move note');
    editor.value = '';
    editor.dispatchEvent(new Event('input'));
    expect(panel.hidden).toBe(true);
    root.remove();
  });
});

describe('a grade our analysis wrote on a study move', () => {
  const GRADED: SerializedTree = {
    version: 1,
    root: {
      children: [
        {
          uci: 'h3e3',
          annotations: {
            glyphs: [6],
            comments: [
              {
                text: 'inaccuracy: 6.0 win% given up, eval +4.01 after. The engine wanted the line in the sibling branch.',
              },
            ],
          },
          children: [{ uci: 'h8e8', children: [] }],
        },
        { uci: 'b3e3', children: [] },
      ],
    },
  };

  it('reads as the grade and the better move, in the grade colour, above its line', () => {
    const root = mount(GRADED, true);
    const row = root.querySelector<HTMLElement>('.move-tree__comment');
    expect(row?.textContent).toBe('Inaccuracy. b3-e3 was best.');
    expect(row?.classList.contains('move-tree__comment--inaccuracy')).toBe(true);
    expect(row?.nextElementSibling?.classList.contains('move-tree__variation')).toBe(true);
    expect(root.textContent).not.toContain('sibling branch');
    root.remove();
  });

  it('follows the notation the reader switches to', () => {
    const root = mount(GRADED, true);
    pinXiangqiNotation('algebraic');
    window.dispatchEvent(new CustomEvent(xiangqiNotationChangedEvent));
    expect(root.querySelector('.move-tree__comment')?.textContent).toBe(
      'Inaccuracy. Cbe3 was best.',
    );
    root.remove();
  });

  it('says the same in the phone slot', () => {
    stubStudyPhone();
    const root = mount(GRADED, true);
    key('ArrowLeft');
    expect(root.textContent).toContain('Inaccuracy. b3-e3 was best.');
    expect(root.textContent).not.toContain('sibling branch');
    root.remove();
  });

  it('names no better move when the sentence promises no line', () => {
    const tree = structuredClone(GRADED);
    tree.root.children![0]!.annotations!.comments![0]!.text =
      'blunder: 30.0 win% given up, eval mate in 4 after.';
    const root = mount(tree, true);
    const row = root.querySelector<HTMLElement>('.move-tree__comment--blunder');
    expect(row?.textContent).toBe('Blunder.');
    root.remove();
  });

  it('leaves an author note that mentions a mistake as written', () => {
    const tree = structuredClone(GRADED);
    tree.root.children![0]!.annotations!.comments![0]!.text = 'mistake: Red forgets the horse.';
    const root = mount(tree, true);
    expect(inlineNotes(root)).toEqual(['mistake: Red forgets the horse.']);
    root.remove();
  });
});
