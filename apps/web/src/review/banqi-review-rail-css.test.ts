import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// #1446: the Banqi review, study and analysis right column ends on the left
// column's bottom line (or grows with its moves to the viewport when there is
// none beside it) instead of stopping at the short 8x4 board's height.
// Stylesheets are not applied in this environment, so this pins the CSS text,
// as banqi-rail-material-css.test.ts does; the layout itself was read in a
// browser, and banqi-rail-align.test.ts covers the measurement.
const read = (file: string): string => {
  const path = [`src/${file}`, `apps/web/src/${file}`]
    .map((candidate) => resolve(process.cwd(), candidate))
    .find((candidate) => existsSync(candidate));
  return readFileSync(path as string, 'utf8');
};
const css = read('review/banqi-review.css');

function rule(selector: RegExp): string {
  const match = css.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`));
  if (!match?.[1]) throw new Error(`no rule for ${selector.source}`);
  return match[1];
}

describe('banqi review right column', () => {
  it('only applies beside the board, so the phone layout is untouched', () => {
    const body = css.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    expect(body.startsWith('@media (min-width: 800px) {')).toBe(true);
    expect(body.endsWith('}')).toBe(true);
    // One media block: nothing after its closing brace.
    expect(body.match(/@media/g)).toHaveLength(1);
  });

  it('ends the table on the measured left column line, never below the board', () => {
    const table = rule(/\.banqi-review \.review-shell__right \.review-rail-main/);
    // banqi-rail-align.ts sets --banqi-rail-align beside a left column.
    expect(table).toMatch(/(?:^|[;\s])height:\s*var\(--banqi-rail-align,\s*auto\);/);
    expect(table).toMatch(/min-height:\s*var\(--banqi-board-height\);/);
    expect(table).toMatch(/max-height:\s*var\(\s*--banqi-rail-align,/);
  });

  it('falls back to growing down to the viewport with no left column beside it', () => {
    const table = rule(/\.banqi-review \.review-shell__right \.review-rail-main/);
    expect(table).toMatch(
      /--banqi-rail-align,\s*max\(var\(--banqi-board-height\),\s*calc\(100dvh - var\(--banqi-rail-reserve\)\)\)\s*\);/,
    );
  });

  it('measures the board where its width is defined, with the shell formula', () => {
    const cluster = rule(/\.banqi-review \.review-shell__cluster/);
    expect(cluster).toContain(
      '--banqi-board-height: calc(var(--uni-board-width) / var(--uni-board-aspect, 1));',
    );
  });

  it('sizes the move list from its content inside the growing table', () => {
    expect(
      rule(/\.banqi-review \.review-shell__right \.review-rail-main > \.review-moves-card/),
    ).toMatch(/flex:\s*1 1 auto;/);
  });

  it('keeps the board in view under the site nav', () => {
    const board = rule(
      /\.banqi-review \.review-shell__cluster > \.review-shell__center,\s*\.banqi-review \.review-shell__cluster > \.review-shell__gauge/,
    );
    expect(board).toMatch(/position:\s*sticky;/);
    expect(board).toMatch(/align-self:\s*start;/);
  });

  it('leaves the underboard panel and its height cap alone', () => {
    expect(css.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain('underboard');
  });

  it('is loaded by the banqi review module, with the left column measure', () => {
    const module = read('review/banqi-review.ts');
    expect(module).toContain("import './banqi-review.css';");
    expect(module).toContain('attachBanqiRailAlign(root)');
  });
});
