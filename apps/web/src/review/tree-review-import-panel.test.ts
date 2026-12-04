// The analysis board's FEN + moves boxes (#1291): both apply on Enter, the FEN
// box also when focus leaves it changed, the moves box's Import button shows
// only while the box has focus, and the board's numbered line never writes
// over what the reader is typing.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { numberedLineText } from './move-tree.js';
import { createImportPanel } from './tree-review.js';

type Handlers = Parameters<typeof createImportPanel>[0];

function mount(handlers: Partial<Handlers> = {}) {
  const onImport = vi.fn<Handlers['onImport']>(handlers.onImport ?? (() => null));
  const onImportFen = vi.fn<NonNullable<Handlers['onImportFen']>>(
    handlers.onImportFen ?? (() => null),
  );
  const panel = createImportPanel({ onImport, onImportFen }, { editorLink: false });
  document.body.append(panel.el);
  const importButton = panel.el.querySelector<HTMLButtonElement>('.review-import__button--moves')!;
  const error = panel.el.querySelector<HTMLElement>('.review-import__error')!;
  return { panel, onImport, onImportFen, importButton, error };
}

function press(el: HTMLElement, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  document.body.replaceChildren();
});

describe('import panel: position box', () => {
  it('has no standing buttons beside the boxes', () => {
    const { panel } = mount();
    const visible = [...panel.el.querySelectorAll('button')].filter((b) => !b.hidden);
    expect(visible).toEqual([]);
    expect(panel.el.textContent).not.toContain('Set position');
  });

  it('applies a changed FEN on Enter', () => {
    const { panel, onImportFen } = mount();
    panel.sync({ fen: 'start w', line: '' });
    panel.fenInput.focus();
    panel.fenInput.value = 'other b';
    expect(press(panel.fenInput, 'Enter').defaultPrevented).toBe(true);
    expect(onImportFen).toHaveBeenCalledWith('other b');
  });

  it('applies a changed FEN when focus leaves the box, once', () => {
    const { panel, onImportFen } = mount();
    panel.sync({ fen: 'start w', line: '' });
    panel.fenInput.focus();
    panel.fenInput.value = 'other b';
    press(panel.fenInput, 'Enter');
    panel.fenInput.blur();
    // Enter already applied it; the blur that follows does not apply it again.
    expect(onImportFen).toHaveBeenCalledTimes(1);

    panel.fenInput.focus();
    panel.fenInput.value = 'third w';
    panel.fenInput.blur();
    expect(onImportFen).toHaveBeenLastCalledWith('third w');
    expect(onImportFen).toHaveBeenCalledTimes(2);
  });

  it('leaves the board alone when the mirrored FEN is not changed', () => {
    const { panel, onImportFen } = mount();
    panel.sync({ fen: 'start w', line: '' });
    panel.fenInput.focus();
    press(panel.fenInput, 'Enter');
    panel.fenInput.blur();
    expect(onImportFen).not.toHaveBeenCalled();
  });

  it('shows the error for an invalid FEN on Enter and on blur', () => {
    const { panel, onImportFen, error } = mount({ onImportFen: () => 'Not a FEN.' });
    panel.sync({ fen: 'start w', line: '' });
    panel.fenInput.focus();
    panel.fenInput.value = 'garbage';
    press(panel.fenInput, 'Enter');
    expect(error.textContent).toBe('Not a FEN.');
    error.textContent = '';
    panel.fenInput.blur();
    expect(error.textContent).toBe('Not a FEN.');
    expect(onImportFen).toHaveBeenCalledTimes(2);
    // The bad text stays for the reader to fix until the board moves.
    expect(panel.fenInput.value).toBe('garbage');
  });
});

describe('import panel: moves box', () => {
  it('applies on plain Enter; Shift+Enter is a newline', () => {
    const { panel, onImport } = mount();
    panel.movesInput.focus();
    panel.movesInput.value = '1. h2e2 h9g7';
    expect(press(panel.movesInput, 'Enter', { shiftKey: true }).defaultPrevented).toBe(false);
    expect(onImport).not.toHaveBeenCalled();
    expect(press(panel.movesInput, 'Enter').defaultPrevented).toBe(true);
    expect(onImport).toHaveBeenCalledWith('1. h2e2 h9g7');
  });

  it('does not apply while an input method is composing', () => {
    const { panel, onImport } = mount();
    panel.movesInput.focus();
    panel.movesInput.value = '炮二平五';
    press(panel.movesInput, 'Enter', { isComposing: true });
    expect(onImport).not.toHaveBeenCalled();
  });

  it('does not re-import the mirrored line on Enter', () => {
    const { panel, onImport } = mount();
    panel.sync({ line: '1. a b' });
    panel.movesInput.focus();
    press(panel.movesInput, 'Enter');
    expect(onImport).not.toHaveBeenCalled();
  });

  it('shows the Import button only while the box or the button has focus', async () => {
    const { panel, onImport, importButton } = mount();
    expect(importButton.hidden).toBe(true);
    panel.movesInput.focus();
    expect(importButton.hidden).toBe(false);
    // Tab onto the button: it stays, and it imports.
    importButton.focus();
    await tick();
    expect(importButton.hidden).toBe(false);
    panel.movesInput.value = 'a1-a2';
    importButton.click();
    expect(onImport).toHaveBeenCalledWith('a1-a2');
    // Focus anywhere else hides it.
    panel.fenInput.focus();
    await tick();
    expect(importButton.hidden).toBe(true);
  });

  it('keeps focus in the box when the button is pressed, so the tap lands', () => {
    const { panel, importButton } = mount();
    panel.movesInput.focus();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    importButton.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('shows an import error inline', () => {
    const { panel, error } = mount({ onImport: () => 'No moves recognized.' });
    panel.movesInput.focus();
    panel.movesInput.value = 'zz';
    press(panel.movesInput, 'Enter');
    expect(error.textContent).toBe('No moves recognized.');
  });
});

describe('import panel: sync from the board', () => {
  it('writes the current FEN and numbered line into unfocused boxes', () => {
    const { panel } = mount();
    panel.sync({ fen: 'f1', line: '1. a b 2. c' });
    expect(panel.fenInput.value).toBe('f1');
    expect(panel.movesInput.value).toBe('1. a b 2. c');
    panel.sync({ fen: 'f2', line: '1. a b' });
    expect(panel.fenInput.value).toBe('f2');
    expect(panel.movesInput.value).toBe('1. a b');
  });

  it('never writes over a box the reader is typing in', () => {
    const { panel, importButton } = mount();
    panel.sync({ fen: 'f1', line: '1. a' });
    panel.movesInput.focus();
    panel.movesInput.value = '1. a b c';
    panel.sync({ fen: 'f2', line: '1. a b' });
    expect(panel.movesInput.value).toBe('1. a b c');
    // Nor while focus sits on its Import button.
    importButton.focus();
    panel.sync({ fen: 'f3', line: '1. a b 2. c' });
    expect(panel.movesInput.value).toBe('1. a b c');

    panel.fenInput.focus();
    panel.fenInput.value = 'typed';
    panel.sync({ fen: 'f4', line: '' });
    expect(panel.fenInput.value).toBe('typed');
    // Once focus leaves, the next board move mirrors again.
    panel.fenInput.blur();
    panel.sync({ fen: 'f5', line: '1. z' });
    expect(panel.fenInput.value).toBe('f5');
    expect(panel.movesInput.value).toBe('1. z');
  });

  it('keeps a read-only FEN box without a handler and leaves it unsynced for no FEN', () => {
    const panel = createImportPanel({ onImport: () => null }, { editorLink: false });
    document.body.append(panel.el);
    expect(panel.fenInput.readOnly).toBe(true);
    panel.fenInput.value = 'kept';
    panel.sync({ line: '1. a' });
    expect(panel.fenInput.value).toBe('kept');
  });
});

describe('numberedLineText', () => {
  it('numbers each first-side move and opens a second-side run with N…', () => {
    expect(numberedLineText([])).toBe('');
    expect(
      numberedLineText([
        { ply: 1, label: 'C2=5' },
        { ply: 2, label: 'h8+7' },
        { ply: 3, label: 'H2+3' },
      ]),
    ).toBe('1. C2=5 h8+7 2. H2+3');
    expect(
      numberedLineText([
        { ply: 4, label: 'x' },
        { ply: 5, label: 'y' },
      ]),
    ).toBe('2… x 3. y');
  });
});
