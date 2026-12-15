import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { captureRow, combinedCaptureRow } from './capture-render.js';

// Fog chess captured pieces (decided 2026-12-13): every piece is drawn bare,
// repeats of a role overlap as a stack, there is no count badge and no disc,
// and a black piece on the dark theme carries a thin light outline.

describe('captureRow', () => {
  const roles = ['pawn', 'rook', 'pawn', 'queen', 'pawn'] as const;

  it('draws every piece, stacked per role in material order, with no badge', () => {
    const row = captureRow([...roles], 'black')!;
    const stacks = [...row.querySelectorAll<HTMLElement>(':scope > .captures-stack')];
    expect(stacks.map((stack) => stack.getAttribute('aria-label'))).toEqual([
      'black queen',
      'black rook',
      'black pawn x3',
    ]);
    expect(stacks.map((stack) => stack.getAttribute('role'))).toEqual(['img', 'img', 'img']);
    expect(stacks.map((stack) => stack.dataset.count)).toEqual(['1', '1', '3']);
    expect(stacks.map((stack) => stack.querySelectorAll('.captures-piece').length)).toEqual([
      1, 1, 3,
    ]);
    expect(stacks[2]!.querySelectorAll(':scope > .captures-piece > piece.black.pawn')).toHaveLength(
      3,
    );
    expect(row.querySelector('.captures-count-badge')).toBeNull();
    expect(row.querySelector('.has-count')).toBeNull();
  });

  it('labels the stack and hides its pieces from assistive tech', () => {
    const row = captureRow(['knight', 'knight'], 'white')!;
    const pieces = [...row.querySelectorAll('.captures-piece')];
    expect(pieces).toHaveLength(2);
    for (const piece of pieces) {
      expect(piece.classList.contains('cg-wrap')).toBe(true);
      expect(piece.getAttribute('aria-hidden')).toBe('true');
      expect(piece.hasAttribute('aria-label')).toBe(false);
    }
  });

  it('carries no look flag on the row', () => {
    const row = captureRow([...roles], 'white')!;
    expect(row.className).toBe('captures-row');
    expect(Object.keys(row.dataset)).toEqual([]);
  });

  it('returns null for an empty haul', () => {
    expect(captureRow([], 'white')).toBeNull();
    expect(combinedCaptureRow([{ capturedRoles: [], capturedColor: 'black' }])).toBeNull();
  });
});

function cssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing CSS rule for ${selector}`).not.toBeNull();
  return match![1]!;
}

describe('captured piece styles', () => {
  const css = readFileSync(resolve(__dirname, './styles.css'), 'utf8');

  it('overlaps repeats, tighter from four on', () => {
    expect(cssRule(css, '.captures-stack > .captures-piece + .captures-piece')).toContain(
      'margin-left: calc(var(--capture-piece-size) * -0.64);',
    );
    expect(
      cssRule(
        css,
        '.captures-stack:has(> .captures-piece:nth-child(4)) > .captures-piece + .captures-piece',
      ),
    ).toContain('margin-left: calc(var(--capture-piece-size) * -0.72);');
  });

  it('outlines a black piece on the dark theme instead of putting it on a disc', () => {
    const dark = cssRule(
      css,
      ':root[data-effective-theme="dark"] .captures-strip .captures-piece > piece.black',
    );
    expect(dark).toContain('filter: drop-shadow(1px 0 0 rgba(236, 232, 222, 0.95))');
    expect(dark).toContain('drop-shadow(0 -1px 0 rgba(236, 232, 222, 0.95))');
    expect(dark).not.toContain('border-radius');
    expect(dark).not.toContain('background-color');
    expect(dark).not.toContain('box-shadow');
  });
});
